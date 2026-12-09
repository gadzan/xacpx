import { describe, expect, it } from "bun:test";
import { resolveThreadPermissionOverride } from "../../../src/threads/plugin/turn-scheduler";
import { configFromRaw, RuntimePermissionResolver } from "../../../src/bridge/engine/runtime/runtime-permission-resolver";
import { RuntimeEngine } from "../../../src/bridge/engine/runtime-engine";

function evalMode(
  mode: string | undefined,
  kind: "read" | "search" | "edit" | "write" | "delete" | "move" | "execute",
): "allow_once" | "reject_once" | "needs_interaction" {
  const override = resolveThreadPermissionOverride(mode ? { permissionMode: mode } : undefined);
  const cfg = configFromRaw(1, {
    permissionMode: override?.permissionMode ?? "approve-all",
    ...(override?.permissionPolicy !== undefined ? { permissionPolicy: override.permissionPolicy } : {}),
  });
  const resolver = new RuntimePermissionResolver();
  const req = {
    sessionId: "s1",
    inferredKind: kind,
    raw: { toolCall: { title: `${kind} tool`, kind, name: kind } },
  } as unknown as Parameters<RuntimePermissionResolver["evaluate"]>[1];
  return resolver.evaluate(cfg, req, { interactiveAvailable: true }).outcome;
}

describe("resolveThreadPermissionOverride", () => {
  it("inherits daemon defaults when thread setting is absent or unknown", () => {
    expect(resolveThreadPermissionOverride(undefined)).toBeUndefined();
    expect(resolveThreadPermissionOverride({})).toBeUndefined();
    expect(resolveThreadPermissionOverride({ permissionMode: "unknown" })).toBeUndefined();
  });

  it("maps default mode to read auto-approve and interactive escalation for edits/execute", () => {
    expect(evalMode("default", "read")).toBe("allow_once");
    expect(evalMode("default", "search")).toBe("allow_once");
    expect(evalMode("default", "edit")).toBe("needs_interaction");
    expect(evalMode("default", "execute")).toBe("needs_interaction");
  });

  it("maps acceptEdits mode to auto-approve reads/edits while escalating delete, move, and execute", () => {
    expect(evalMode("acceptEdits", "read")).toBe("allow_once");
    expect(evalMode("acceptEdits", "edit")).toBe("allow_once");
    expect(evalMode("acceptEdits", "write")).toBe("allow_once");
    expect(evalMode("acceptEdits", "delete")).toBe("needs_interaction");
    expect(evalMode("acceptEdits", "move")).toBe("needs_interaction");
    expect(evalMode("acceptEdits", "execute")).toBe("needs_interaction");
  });

  it("maps plan mode to read-only analysis that denies file edits and execution", () => {
    expect(evalMode("plan", "read")).toBe("allow_once");
    expect(evalMode("plan", "search")).toBe("allow_once");
    expect(evalMode("plan", "edit")).toBe("reject_once");
    expect(evalMode("plan", "execute")).toBe("reject_once");
  });

  it("maps bypassPermissions mode to approve-all", () => {
    expect(evalMode("bypassPermissions", "read")).toBe("allow_once");
    expect(evalMode("bypassPermissions", "edit")).toBe("allow_once");
    expect(evalMode("bypassPermissions", "execute")).toBe("allow_once");
  });
});

describe("RuntimeEngine warm-session per-thread permission generation gating", () => {
  it("routes interactive permission requests on a warm session upgraded to G+1 and still fences stale G", async () => {
    let interactiveCalls = 0;
    const engine = new RuntimeEngine({
      stateDir: "/tmp/xacpx-perm-test",
      permissionMode: "approve-all",
      permissionInteractionCapable: true,
      onPermissionRequest: async () => {
        interactiveCalls += 1;
        return { outcome: "allow_once" };
      },
    });
    const fakeSession = {
      alive: true,
      ref: { generation: "wg-1", logicalSessionId: "s-warm" },
      request: async () => ({ generation: 1, accepted: true }),
    };
    const internal = engine as unknown as {
      manager: { get: (k: string) => unknown };
      sessionPermissionState: WeakMap<object, { signature: string; generation: number; permissionMode: string; permissionPolicy?: unknown }>;
      handlePermissionRequest: (payload: Record<string, unknown>) => Promise<{ outcome: string }>;
    };
    internal.manager = { get: (k: string) => (k === "s-warm" ? fakeSession : undefined) };
    // Simulate a warm session switched from global generation 0 to thread-scoped generation 1 ("default" -> approve-reads).
    internal.sessionPermissionState.set(fakeSession, {
      signature: JSON.stringify(["approve-reads", null]),
      generation: 1,
      permissionMode: "approve-reads",
    });

    const stale = await internal.handlePermissionRequest({
      logicalSessionId: "s-warm",
      sessionKey: "s-warm",
      requestId: "req-stale",
      toolCallId: "tc-1",
      kind: "execute",
      title: "bash",
      policyGeneration: 0,
      workerGeneration: "wg-1",
    });
    expect(stale.outcome).toBe("reject_once");
    expect(interactiveCalls).toBe(0);

    const current = await internal.handlePermissionRequest({
      logicalSessionId: "s-warm",
      sessionKey: "s-warm",
      requestId: "req-live",
      toolCallId: "tc-2",
      kind: "execute",
      title: "bash",
      policyGeneration: 1,
      workerGeneration: "wg-1",
    });
    expect(current.outcome).toBe("allow_once");
    expect(interactiveCalls).toBe(1);
  });

  it("enforces session-scoped permissionMode/policy in the non-interactive fallback path", async () => {
    const engine = new RuntimeEngine({
      stateDir: "/tmp/xacpx-perm-test-fallback",
      permissionMode: "approve-all",
    });
    const fakeSession = {
      alive: true,
      ref: { generation: "wg-2", logicalSessionId: "s-plan" },
    };
    const internal = engine as unknown as {
      manager: { get: (k: string) => unknown };
      sessionPermissionState: WeakMap<object, { signature: string; generation: number; permissionMode: string; permissionPolicy?: unknown }>;
      handlePermissionRequest: (payload: Record<string, unknown>) => Promise<{ outcome: string }>;
    };
    internal.manager = { get: (k: string) => (k === "s-plan" ? fakeSession : undefined) };
    const planOverride = resolveThreadPermissionOverride({ permissionMode: "plan" })!;
    internal.sessionPermissionState.set(fakeSession, {
      signature: JSON.stringify([planOverride.permissionMode, planOverride.permissionPolicy ?? null]),
      generation: 1,
      permissionMode: planOverride.permissionMode!,
      permissionPolicy: planOverride.permissionPolicy,
    });

    const readRes = await internal.handlePermissionRequest({
      logicalSessionId: "s-plan",
      sessionKey: "s-plan",
      requestId: "req-read",
      toolCallId: "tc-read",
      kind: "read",
      title: "read_file",
      policyGeneration: 1,
      workerGeneration: "wg-2",
    });
    const editRes = await internal.handlePermissionRequest({
      logicalSessionId: "s-plan",
      sessionKey: "s-plan",
      requestId: "req-edit",
      toolCallId: "tc-edit",
      kind: "edit",
      title: "edit_file",
      policyGeneration: 1,
      workerGeneration: "wg-2",
    });
    expect(readRes.outcome).toBe("allow_once");
    expect(editRes.outcome).toBe("reject_once");
  });
});
