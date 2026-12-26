import { describe, expect, it } from "bun:test";
import * as nodePath from "node:path";
import { configFromRaw, RuntimePermissionResolver, type RuntimePermissionRequest } from "../../../../../src/bridge/engine/runtime/runtime-permission-resolver";
import { resolveThreadPermissionOverride } from "../../../../../src/threads/plugin/turn-scheduler";

// AUTO-004 PR-1 wiring: the `auto` gear maps onto the approve-reads baseline
// tuple plus the explicit thread gear, and the resolver inserts Tier-1 at
// level 4.5 — below autoDeny/autoApprove/escalate/defaultAction, always.
const WS = nodePath.resolve("tests/fixtures/auto004-workspace");

function autoReq(raw: unknown, inferredKind?: string): RuntimePermissionRequest {
  return { sessionId: "s", raw, inferredKind } as unknown as RuntimePermissionRequest;
}

function autoConfig(extra?: { permissionPolicy?: Record<string, unknown> }) {
  const override = resolveThreadPermissionOverride({ permissionMode: "auto" });
  return configFromRaw(7, {
    permissionMode: override?.permissionMode ?? "deny-all",
    ...(override?.permissionPolicy !== undefined ? { permissionPolicy: override.permissionPolicy } : {}),
    ...(extra?.permissionPolicy !== undefined ? { permissionPolicy: extra.permissionPolicy } : {}),
    threadPermissionMode: override?.threadPermissionMode,
  });
}

const resolver = new RuntimePermissionResolver();

describe("resolveThreadPermissionOverride: auto gear", () => {
  it("maps auto onto approve-reads baseline plus the explicit gear", () => {
    expect(resolveThreadPermissionOverride({ permissionMode: "auto" })).toEqual({
      permissionMode: "approve-reads",
      threadPermissionMode: "auto",
    });
  });
  it("keeps the other four gears byte-identical (acceptEdits preserved)", () => {
    expect(resolveThreadPermissionOverride({ permissionMode: "default" })).toEqual({ permissionMode: "approve-reads" });
    expect(resolveThreadPermissionOverride({ permissionMode: "acceptEdits" })).toEqual({
      permissionMode: "approve-reads",
      permissionPolicy: { autoApprove: ["read", "search", "edit", "write"] },
    });
    expect(resolveThreadPermissionOverride({ permissionMode: "bypassPermissions" })).toEqual({ permissionMode: "approve-all" });
    const plan = resolveThreadPermissionOverride({ permissionMode: "plan" });
    expect(plan?.permissionMode).toBe("approve-reads");
    expect(plan?.threadPermissionMode).toBeUndefined();
  });
  it("absent or unknown settings still inherit (no gear invented here)", () => {
    expect(resolveThreadPermissionOverride(undefined)).toBeUndefined();
    expect(resolveThreadPermissionOverride({ permissionMode: "unknown" })).toBeUndefined();
  });
});

describe("configFromRaw: thread gear passthrough", () => {
  it("keeps a valid gear and drops an invalid one", () => {
    expect(configFromRaw(1, { permissionMode: "approve-reads", threadPermissionMode: "auto" }).threadPermissionMode).toBe("auto");
    expect(configFromRaw(1, { permissionMode: "approve-reads", threadPermissionMode: "bogus" }).threadPermissionMode).toBeUndefined();
    expect(configFromRaw(1, { permissionMode: "approve-reads" }).threadPermissionMode).toBeUndefined();
  });
});

describe("resolver Tier-1 insertion under the auto gear", () => {
  const readReq = () => autoReq({ toolCall: { title: "Read file", kind: "read", rawInput: { path: nodePath.join(WS, "src/a.ts") } } }, "read");
  const editAction = { kind: "file-write" as const, path: nodePath.join(WS, "src/a.ts"), resolvedPath: nodePath.join(WS, "src/a.ts"), resolvedWritableRoots: [WS] };
  const credAction = { kind: "read" as const, path: nodePath.join(WS, ".env") };
  const grayExec = { kind: "exec" as const, command: "npm test", cwd: WS };

  it("safe read/edit auto-approve with zero model involvement", () => {
    expect(resolver.evaluate(autoConfig(), readReq(), { interactiveAvailable: true, workspaceRoots: [WS] })).toEqual({ outcome: "allow_once" });
    expect(
      resolver.evaluate(autoConfig(), autoReq({ toolCall: { title: "Write", kind: "edit" } }, "edit"), {
        interactiveAvailable: true,
        autoReviewAction: editAction,
        workspaceRoots: [WS],
      }),
    ).toEqual({ outcome: "allow_once" });
  });

  it("red line escalates with the verdict marker and never needs_auto_review", () => {
    const decided = resolver.evaluate(autoConfig(), autoReq({ toolCall: { title: "Read", kind: "read" } }, "read"), {
      interactiveAvailable: true,
      autoReviewAction: credAction,
      workspaceRoots: [WS],
    });
    expect(decided).toEqual({ outcome: "needs_interaction", autoReviewVerdict: "prompt-each-time" });
    expect(
      resolver.evaluate(autoConfig(), autoReq({ toolCall: { title: "Read", kind: "read" } }, "read"), {
        interactiveAvailable: false,
        autoReviewAction: credAction,
        workspaceRoots: [WS],
      }),
    ).toEqual({ outcome: "reject_once" });
  });

  it("gray zone returns the needs_auto_review marker for the session layer", () => {
    const decided = resolver.evaluate(autoConfig(), autoReq({ toolCall: { title: "Run command", kind: "execute" } }, "execute"), {
      interactiveAvailable: true,
      autoReviewAction: grayExec,
      workspaceRoots: [WS],
    });
    expect(decided.outcome).toBe("needs_auto_review");
    if (decided.outcome === "needs_auto_review") expect(decided.action).toBe(grayExec);
  });

  it("level 1 autoDeny still beats Tier-1 approval", () => {
    const cfg = autoConfig({ permissionPolicy: { autoDeny: ["*"] } });
    expect(
      resolver.evaluate(cfg, readReq(), { interactiveAvailable: true, workspaceRoots: [WS] }),
    ).toEqual({ outcome: "reject_once" });
  });

  it("level 3 escalate still beats Tier-1 (auto never overrides escalate)", () => {
    const cfg = autoConfig({ permissionPolicy: { escalate: ["*"] } });
    expect(
      resolver.evaluate(cfg, readReq(), { interactiveAvailable: true, autoReviewAction: editAction, workspaceRoots: [WS] }),
    ).toEqual({ outcome: "needs_interaction" });
  });

  it("level 4 defaultAction deny still beats Tier-1 approval", () => {
    const cfg = autoConfig({ permissionPolicy: { defaultAction: "deny" } });
    expect(
      resolver.evaluate(cfg, readReq(), { interactiveAvailable: true, autoReviewAction: editAction, workspaceRoots: [WS] }),
    ).toEqual({ outcome: "reject_once" });
  });

  it("without a normalized action the auto gear falls back to the baseline tuple", () => {
    expect(resolver.evaluate(autoConfig(), readReq(), { interactiveAvailable: true, workspaceRoots: [WS] })).toEqual({ outcome: "allow_once" });
    expect(
      resolver.evaluate(autoConfig(), autoReq({ toolCall: { title: "Write", kind: "edit" } }, "edit"), {
        interactiveAvailable: true,
        workspaceRoots: [WS],
      }),
    ).toEqual({ outcome: "needs_interaction" });
  });

  it("non-auto gears ignore the action entirely (legacy behavior preserved)", () => {
    const cfg = configFromRaw(1, { permissionMode: "deny-all" });
    expect(
      resolver.evaluate(cfg, readReq(), { interactiveAvailable: true, autoReviewAction: editAction, workspaceRoots: [WS] }),
    ).toEqual({ outcome: "reject_once" });
  });

  it("resolve() never mints needs_auto_review", () => {
    const req = autoReq({ toolCall: { title: "Run command", kind: "execute" } }, "execute");
    expect(resolver.resolve(autoConfig(), req)).toEqual({ outcome: "reject_once" });
  });
});
