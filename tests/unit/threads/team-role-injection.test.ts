import { afterEach, describe, expect, test } from "bun:test";

import type { EnginePromptInput } from "../../../src/bridge/engine/runtime-engine-contract";
import type { XacpxKernel } from "../../../src/kernel/context";
import { createXacpxKernel } from "../../../src/kernel/index";
import { TeamService } from "../../../src/kernel/team/team-service";
import { TEAM_PLUGIN_SCHEMA } from "../../../src/kernel/team/team-db";
import { applyTeamRolePermission, READ_ONLY_PERMISSION } from "../../../src/kernel/team/team-roles";
import type { DbService, DbSession } from "../../../src/threads/db";
import { DbPlugin } from "../../../src/threads/plugin/db-plugin";
import { DefaultRouterPlugin } from "../../../src/threads/plugin/default-router-plugin";
import { MAX_HOOK_INPUT_CHARS, ThreadsPlugin } from "../../../src/threads/plugin/threads-plugin";
import type { ThreadTurnBeforeEvent } from "../../../src/threads/types";

const INSTANCE = "i1";
const open: XacpxKernel[] = [];

afterEach(async () => {
  await Promise.all(open.splice(0).map((kernel) => kernel.stop()));
});

interface CapturedEngine {
  prompts: EnginePromptInput[];
  mode: { permissionMode: string };
}

async function boot(): Promise<{ kernel: XacpxKernel; prompts: EnginePromptInput[]; mode: { permissionMode: string } }> {
  const captured: CapturedEngine = { prompts: [], mode: { permissionMode: "approve-all" } };
  const engine = {
    start: () => {},
    dispose: async () => {},
    ensureSession: async () => {},
    currentPermissionMode: () => captured.mode.permissionMode,
    prompt: async (input: EnginePromptInput) => {
      captured.prompts.push(input);
      return { text: "done" };
    },
    cancel: async () => ({ cancelled: true, message: "cancelled" }),
  };
  const config = {
    agents: { mock: { driver: "mock" } },
    transport: {},
    channel: { ownerIds: [] },
    channels: [],
  };
  const kernel = await createXacpxKernel({
    runtime: { createEngine: () => engine },
    setup: async (ctx) => {
      await ctx.plugin(DbPlugin, { path: ":memory:" });
      // Wave 2B: TeamService mounted directly (no plugin-team file here)
      // reads team tables from the core connection — isolated mounts keep
      // the legacy shape, so create the plugin schema in this database.
      (ctx.db as unknown as DbService).transaction(
        (session) => session.exec(TEAM_PLUGIN_SCHEMA.replace(/REFERENCES threads\(id\) ON DELETE CASCADE/g, "")),
        "immediate",
      );
      await ctx.plugin(ThreadsPlugin, {
        instanceId: INSTANCE,
        config: config as never,
        scheduler: { intervalMs: 5, leaseMs: 5_000 },
      });
      await ctx.plugin(TeamService, { getInstanceId: () => INSTANCE, config: config as never });
      await ctx.plugin(DefaultRouterPlugin);
    },
  });
  open.push(kernel);
  return { kernel, prompts: captured.prompts, mode: captured.mode };
}

async function createWorker(kernel: XacpxKernel, options: { roleTemplateId?: string; roleName?: string; rolePrompt?: string; readOnly?: boolean }): Promise<{ lead: string; worker: string; memberId: string }> {
  const lead = await kernel.rpc.dispatch("threads.create", {
    instanceId: INSTANCE, kind: "group", agent: "mock", title: "Lead",
  }) as { thread: { id: string } };
  const created = await kernel.rpc.dispatch("team.members.create", {
    instanceId: INSTANCE, leadThreadId: lead.thread.id, label: "Worker", agent: "mock", ...options,
  }) as { member: { id: string; memberThreadId: string } };
  return { lead: lead.thread.id, worker: created.member.memberThreadId, memberId: created.member.id };
}

async function sendAndWait(kernel: XacpxKernel, threadId: string, text: string, requestId: string): Promise<void> {
  const sent = await kernel.rpc.dispatch("turns.send", {
    instanceId: INSTANCE, threadId, text, requestId,
  }) as { turn: { id: string } };
  for (let index = 0; index < 400; index += 1) {
    const run = await kernel.rpc.dispatch("turns.runs.get", {
      instanceId: INSTANCE, threadId, runId: sent.turn.id,
    }) as { turn: { state: string } };
    if (run.turn.state === "terminal") return;
    await Bun.sleep(5);
  }
  throw new Error("turn did not become terminal");
}

function dbOf(kernel: XacpxKernel): DbService {
  return (kernel as unknown as { db: DbService }).db;
}

function latestAnnotations(kernel: XacpxKernel, workItemId?: string): Record<string, unknown> {
  return dbOf(kernel).transaction((db: DbSession) => {
    const row = workItemId
      ? db.get<{ result_json: string | null }>("SELECT result_json FROM attempts WHERE work_item_id = ? ORDER BY rowid DESC LIMIT 1", [workItemId])
      : db.get<{ result_json: string | null }>("SELECT result_json FROM attempts WHERE result_json IS NOT NULL ORDER BY rowid DESC LIMIT 1");
    if (!row?.result_json) return {};
    try {
      const parsed = JSON.parse(row.result_json) as { annotations?: Record<string, unknown> };
      return parsed.annotations ?? {};
    } catch {
      return {};
    }
  }, "deferred");
}

describe("team role prompt injection", () => {
  test("wraps the reviewer prompt while the visible user message stays unchanged", async () => {
    const { kernel, prompts } = await boot();
    const { worker } = await createWorker(kernel, { roleTemplateId: "reviewer" });
    await sendAndWait(kernel, worker, "Inspect the patch", "role-wrap-1");

    expect(prompts).toHaveLength(1);
    const prompt = prompts[0]!;
    expect(prompt.text.startsWith("[TEAM ROLE — Reviewer (read-only)]\n")).toBe(true);
    expect(prompt.text).toContain("\n[END TEAM ROLE]\n\nInspect the patch");
    expect(prompt.text.endsWith("\n\nInspect the patch")).toBe(true);
    expect(prompt.permissionMode).toBe("approve-reads");
    expect(prompt.permissionPolicy).toEqual({ autoApprove: ["read", "search"], defaultAction: "deny" });

    const annotations = latestAnnotations(kernel);
    expect(annotations.teamRoleInjected).toBe(true);
    expect(annotations.teamRole).toEqual({
      templateId: "reviewer", name: "Reviewer", readOnly: true,
    });
    expect(annotations.text).toBe(prompt.text);

    const timeline = await kernel.rpc.dispatch("threads.timeline.get", {
      instanceId: INSTANCE, threadId: worker, limit: 50,
    }) as { events: Array<{ kind: string; payload?: { text?: string } }> };
    expect(timeline.events.find((event) => event.kind === "message")?.payload?.text).toBe("Inspect the patch");
    const rawEvent = dbOf(kernel).transaction((db) => db.get<{ payload_json: string }>(
      "SELECT payload_json FROM events WHERE thread_id = ? AND kind = 'message' ORDER BY seq LIMIT 1", [worker],
    ), "deferred");
    expect(JSON.parse(rawEvent!.payload_json)).toMatchObject({ text: "Inspect the patch" });
  });

  test("respects the hook input budget by truncating the role prompt and skipping when no room remains", async () => {
    const { kernel } = await boot();
    const { worker } = await createWorker(kernel, { roleTemplateId: "developer" });
    const header = "[TEAM ROLE — Developer]\n";
    const footer = "\n[END TEAM ROLE]\n\n";
    const original = "x".repeat(MAX_HOOK_INPUT_CHARS - header.length - footer.length - 10);
    const partial: ThreadTurnBeforeEvent = {
      threadId: worker, turnId: "turn-partial", workItemId: "work-partial", attemptId: "attempt-partial",
      memberId: "member-partial", clearEpoch: 0, attemptGeneration: 1,
      input: { text: original },
      profile: { id: "p1", name: "Worker", agent: "mock" },
      annotations: {},
    };
    kernel.emit("thread/turn.before", partial);
    expect(partial.input.text.length).toBeLessThanOrEqual(MAX_HOOK_INPUT_CHARS);
    expect(partial.input.text.startsWith(header)).toBe(true);
    expect(partial.input.text.endsWith(footer + original)).toBe(true);
    expect(partial.annotations).toEqual({
      teamRoleInjected: true,
      teamRole: { templateId: "developer", name: "Developer", readOnly: false },
    });
    const injectedLength = partial.input.text.length - original.length - header.length - footer.length;
    expect(injectedLength).toBe(10);

    const huge = "y".repeat(MAX_HOOK_INPUT_CHARS);
    const skipped: ThreadTurnBeforeEvent = {
      threadId: worker, turnId: "turn-skip", workItemId: "work-skip", attemptId: "attempt-skip",
      memberId: "member-skip", clearEpoch: 0, attemptGeneration: 1,
      input: { text: huge },
      profile: { id: "p1", name: "Worker", agent: "mock" },
      annotations: {},
    };
    kernel.emit("thread/turn.before", skipped);
    expect(skipped.input.text).toBe(huge);
    expect(skipped.annotations).toEqual({ teamRoleSkipped: true });
  });

  test("reinjects after clear and stops after detach", async () => {
    const { kernel, prompts } = await boot();
    const { lead, worker } = await createWorker(kernel, { roleTemplateId: "tester" });
    await sendAndWait(kernel, worker, "first request", "role-clear-1");
    await kernel.rpc.dispatch("threads.update", {
      instanceId: INSTANCE, threadId: worker, settings: { clear: true },
    });
    await sendAndWait(kernel, worker, "second request", "role-clear-2");
    expect(prompts).toHaveLength(2);
    expect(prompts[0]!.text).toContain("[TEAM ROLE — Tester]\n");
    expect(prompts[0]!.text.endsWith("\n\nfirst request")).toBe(true);
    expect(prompts[1]!.text).toContain("[TEAM ROLE — Tester]\n");
    expect(prompts[1]!.text.endsWith("\n\nsecond request")).toBe(true);

    const detached = await kernel.rpc.dispatch("team.members.detach", {
      instanceId: INSTANCE, leadThreadId: lead, memberThreadId: worker,
    }) as { detached: boolean };
    expect(detached.detached).toBe(true);
    await sendAndWait(kernel, worker, "after detach", "role-clear-3");
    expect(prompts).toHaveLength(3);
    expect(prompts[2]!.text).toBe("after detach");
    const annotations = latestAnnotations(kernel);
    expect(annotations.teamRoleInjected).toBeUndefined();
    expect(annotations.teamRole).toBeUndefined();
  });

  test("reattaching a built-in role by template id keeps the kernel prompt identical", async () => {
    const { kernel, prompts } = await boot();
    const { lead, worker } = await createWorker(kernel, { roleTemplateId: "reviewer" });
    await sendAndWait(kernel, worker, "first review", "role-reattach-1");
    const detached = await kernel.rpc.dispatch("team.members.detach", {
      instanceId: INSTANCE, leadThreadId: lead, memberThreadId: worker,
    }) as { detached: boolean };
    expect(detached.detached).toBe(true);
    const attached = await kernel.rpc.dispatch("team.members.attach", {
      instanceId: INSTANCE,
      leadThreadId: lead,
      memberThreadId: worker,
      label: "Worker",
      roleTemplateId: "reviewer",
      roleName: "Reviewer",
      readOnly: true,
    }) as { member: { roleName?: string; readOnly?: boolean } };
    expect(attached.member).toMatchObject({ roleName: "Reviewer", readOnly: true });
    await sendAndWait(kernel, worker, "second review", "role-reattach-2");
    expect(prompts).toHaveLength(2);
    const bodyOf = (text: string): string => text.split("\n[END TEAM ROLE]\n\n")[0]!;
    expect(bodyOf(prompts[1]!.text)).toBe(bodyOf(prompts[0]!.text));
    expect(prompts[1]!.text.startsWith("[TEAM ROLE — Reviewer (read-only)]\n")).toBe(true);
    expect(prompts[1]!.text).toContain("Act strictly read-only");
    expect(prompts[1]!.text).not.toContain("You are the Reviewer on this team");
    expect(prompts[1]!.permissionMode).toBe("approve-reads");
    expect(prompts[1]!.permissionPolicy).toEqual({ autoApprove: ["read", "search"], defaultAction: "deny" });
  });

  test("forces the read-only tuple for every other permission mode and leaves free workers alone", async () => {
    const { kernel, prompts, mode } = await boot();
    const { worker } = await createWorker(kernel, { roleTemplateId: "researcher" });
    const expectedTuple = {
      permissionMode: READ_ONLY_PERMISSION.permissionMode,
      permissionPolicy: READ_ONLY_PERMISSION.permissionPolicy,
    };
    const modes = ["bypassPermissions", "acceptEdits", "plan", "default"] as const;
    for (const [index, permissionMode] of modes.entries()) {
      await kernel.rpc.dispatch("threads.update", {
        instanceId: INSTANCE, threadId: worker, settings: { permissionMode },
      });
      await sendAndWait(kernel, worker, `mode ${permissionMode}`, `role-perm-${index}`);
      expect(prompts.at(-1)).toMatchObject(expectedTuple);
    }
    await kernel.rpc.dispatch("threads.update", {
      instanceId: INSTANCE, threadId: worker, settings: { permissionMode: "bogus" },
    });
    mode.permissionMode = "approve-all";
    await sendAndWait(kernel, worker, "runtime approve-all", "role-perm-approve-all");
    expect(prompts.at(-1)).toMatchObject(expectedTuple);

    const free = await createWorker(kernel, {});
    await kernel.rpc.dispatch("threads.update", {
      instanceId: INSTANCE, threadId: free.worker, settings: { permissionMode: "bypassPermissions" },
    });
    await sendAndWait(kernel, free.worker, "free worker", "role-perm-free");
    expect(prompts.at(-1)?.permissionMode).toBe("approve-all");
    expect(prompts.at(-1)?.permissionPolicy).toBeUndefined();
  });

  test("never widens deny-all when enforcing a read-only role", async () => {
    const { kernel, prompts, mode } = await boot();
    const { worker } = await createWorker(kernel, { roleTemplateId: "reviewer" });
    const explicitDeny = { permissionMode: "deny-all" as const, permissionPolicy: { defaultAction: "deny" } };
    const direct = dbOf(kernel).transaction((db) => ({
      explicit: applyTeamRolePermission(db, worker, explicitDeny, { permissionMode: "approve-all" }),
      runtimeDeny: applyTeamRolePermission(db, worker, undefined, { permissionMode: "deny-all" }),
      runtimeDenyString: applyTeamRolePermission(db, worker, undefined, "deny-all"),
      runtimeDenyBypass: applyTeamRolePermission(db, worker, { permissionMode: "bypassPermissions" }, { permissionMode: "deny-all" }),
      runtimeDenyDefault: applyTeamRolePermission(db, worker, { permissionMode: "default" }, { permissionMode: "deny-all" }),
      runtimeDenyBypassString: applyTeamRolePermission(db, worker, { permissionMode: "bypassPermissions" }, "deny-all"),
    }), "deferred");
    expect(direct.explicit).toBe(explicitDeny);
    expect(direct.runtimeDeny).toEqual({ permissionMode: "deny-all" });
    expect(direct.runtimeDenyString).toEqual({ permissionMode: "deny-all" });
    expect(direct.runtimeDenyBypass).toEqual({ permissionMode: "deny-all" });
    expect(direct.runtimeDenyDefault).toEqual({ permissionMode: "deny-all" });
    expect(direct.runtimeDenyBypassString).toEqual({ permissionMode: "deny-all" });

    mode.permissionMode = "deny-all";
    await sendAndWait(kernel, worker, "deny all runtime", "role-deny-runtime");
    expect(prompts.at(-1)?.permissionMode).toBe("deny-all");
    expect(prompts.at(-1)?.permissionPolicy).toBeUndefined();

    for (const [index, permissionMode] of (["bypassPermissions", "default"] as const).entries()) {
      await kernel.rpc.dispatch("threads.update", {
        instanceId: INSTANCE, threadId: worker, settings: { permissionMode },
      });
      await sendAndWait(kernel, worker, `deny runtime override ${permissionMode}`, `role-deny-override-${index}`);
      expect(prompts.at(-1)?.permissionMode).toBe("deny-all");
      expect(prompts.at(-1)?.permissionPolicy).toBeUndefined();
    }
  });
});
