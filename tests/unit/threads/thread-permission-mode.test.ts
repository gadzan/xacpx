import { describe, expect, it } from "bun:test";
import { resolveThreadPermissionOverride } from "../../../src/threads/plugin/turn-scheduler";
import { configFromRaw, RuntimePermissionResolver } from "../../../src/bridge/engine/runtime/runtime-permission-resolver";

function evalMode(
  mode: string | undefined,
  kind: "read" | "search" | "edit" | "write" | "execute",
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

  it("maps acceptEdits mode to auto-approve reads and file edits while escalating execute", () => {
    expect(evalMode("acceptEdits", "read")).toBe("allow_once");
    expect(evalMode("acceptEdits", "edit")).toBe("allow_once");
    expect(evalMode("acceptEdits", "write")).toBe("allow_once");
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
