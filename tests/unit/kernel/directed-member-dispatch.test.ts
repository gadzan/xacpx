import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";

import type { EnginePromptInput } from "../../../src/bridge/engine/runtime-engine-contract.js";
import { bootXacpxKernel } from "../../../src/kernel/bootstrap.js";
import type { RuntimeEngineLike } from "../../../src/kernel/runtime-service.js";

const INSTANCE = "local-directed";

type Booted = Awaited<ReturnType<typeof bootXacpxKernel>>;
type PromptHandler = (input: EnginePromptInput) => Promise<{ text: string }> | { text: string };

interface DirectedDeliveryPort {
  deliver(input: {
    instanceId: string;
    threadId: string;
    memberId: string;
    text: string;
    requestId: string;
    source?: string;
  }): Promise<{ turnId: string; workItemId: string; memberId: string; replayed: boolean }>;
}

function engine(handler: PromptHandler): RuntimeEngineLike {
  return {
    start() {},
    async dispose() {},
    async prompt(input: EnginePromptInput) { return await handler(input); },
    async cancel() { return { cancelled: true, message: "cancelled" }; },
  } as unknown as RuntimeEngineLike;
}

let root = "";
let kernel: Booted;
let dbPath = "";
const prompts: string[] = [];
const promptIdentities: Array<{
  agent: string;
  model?: string;
  effort?: string;
  driver?: string;
  permissionMode?: string;
  permissionPolicy?: unknown;
  text: string;
}> = [];

async function bootAt(stateDir: string, handler: PromptHandler, options: { scheduler?: false | { intervalMs?: number } } = {}): Promise<Booted> {
  dbPath = join(stateDir, "xacpx.sqlite");
  return await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir,
    dbPath,
    workspaces: [{ name: "home", cwd: stateDir }],
    runtime: { createEngine: () => engine(handler) },
    scheduler: options.scheduler === false ? false : options.scheduler ?? { intervalMs: 5 },
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
  });
}

async function bootWith(handler: PromptHandler, options: { scheduler?: false | { intervalMs?: number } } = {}): Promise<void> {
  prompts.length = 0;
  promptIdentities.length = 0;
  root = mkdtempSync(join(tmpdir(), "xacpx-directed-"));
  kernel = await bootAt(root, async (input) => {
    prompts.push(input.text);
    promptIdentities.push({
      agent: input.agent, model: input.model, effort: input.effort, driver: input.driver,
      permissionMode: input.permissionMode, permissionPolicy: input.permissionPolicy,
      text: input.text,
    });
    return await handler(input);
  }, options);
}

async function cleanup(): Promise<void> {
  if (!root || !root.startsWith(tmpdir())) return;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try { rmSync(root, { recursive: true, force: true }); return; } catch { await Bun.sleep(25); }
  }
}

function rows<T>(sql: string, params: Array<string | number | null> = []): T[] {
  const db = new Database(dbPath);
  try {
    return db.query(sql).all(...params) as T[];
  } finally {
    db.close();
  }
}

function exec(sql: string, params: Array<string | number | null> = []): void {
  const db = new Database(dbPath);
  try {
    db.run(sql, params);
  } finally {
    db.close();
  }
}

async function rpc<T = unknown>(name: string, input: Record<string, unknown>): Promise<T> {
  return await kernel.rpc.dispatch(name, { instanceId: INSTANCE, ...input }) as T;
}

async function createGroup(title: string): Promise<{ threadId: string; leadMemberId: string }> {
  const created = await rpc<{ thread: { id: string } }>("threads.create", {
    kind: "group", agent: "claude", workspace: "home", title,
  });
  const threadId = created.thread.id;
  const lead = rows<{ id: string }>("SELECT id FROM members WHERE thread_id = ? AND role = 'lead'", [threadId])[0]!;
  return { threadId, leadMemberId: lead.id };
}

async function addMember(threadId: string, botId: string, role: "lead" | "member" | "observer" = "member"): Promise<string> {
  const added = await rpc<{ member: { id: string } }>("participants.mutate", {
    threadId, action: "add", botId, role,
  });
  return added.member.id;
}

function delivery(): DirectedDeliveryPort {
  const port = (kernel as unknown as { threads?: { directedDelivery?: DirectedDeliveryPort } }).threads?.directedDelivery;
  if (!port) throw new Error("directed delivery port is not mounted");
  return port;
}

function workItems(turnId: string): Array<{ id: string; member_id: string; status: string; round: number }> {
  return rows("SELECT id, member_id, status, round FROM work_items WHERE turn_id = ? ORDER BY round, created_at, id", [turnId]);
}

function turnRow(turnId: string): { status: string } | undefined {
  return rows<{ status: string }>("SELECT status FROM turns WHERE id = ?", [turnId])[0];
}

const TERMINAL = ["completed", "failed", "cancelled", "indeterminate"];

async function waitForItem(turnId: string, status: string): Promise<void> {
  for (let attempt = 0; attempt < 600; attempt += 1) {
    if (workItems(turnId).some((item) => item.status === status)) return;
    await Bun.sleep(10);
  }
  throw new Error(`turn ${turnId} did not reach item status ${status}`);
}

async function waitTurnSettled(turnId: string): Promise<void> {
  for (let attempt = 0; attempt < 600; attempt += 1) {
    const turn = turnRow(turnId);
    const items = workItems(turnId);
    if (turn && TERMINAL.includes(turn.status) && items.length > 0 && items.every((item) => TERMINAL.includes(item.status))) return;
    await Bun.sleep(10);
  }
  throw new Error(`turn ${turnId} did not settle`);
}


describe("host directed member dispatch", () => {
  afterEach(async () => {
    if (kernel) {
      await kernel.stop();
      kernel = undefined as unknown as Booted;
    }
    if (root) {
      await cleanup();
      root = "";
    }
    dbPath = "";
    prompts.length = 0;
    promptIdentities.length = 0;
  });

  test("reproduction: collab auto-return into a group is misrouted by @codex, duplicate names and multiple leads", async () => {
    await bootWith(async (input) => {
      if (input.text.includes("case-codex")) return { text: "@codex delegated result" };
      if (input.text.includes("case-same")) return { text: "@same delegated result" };
      if (input.text.includes("case-leads")) return { text: "plain delegated result" };
      return { text: "ack" };
    });
    const runReturn = async (sourceThreadId: string, task: string, correlationId: string): Promise<Array<{ member_id: string; status: string }>> => {
      const target = await rpc<{ thread: { id: string } }>("threads.create", {
        kind: "direct", botId: `worker-${correlationId}`, workspace: "home", title: `Worker ${correlationId}`,
      });
      const delegated = await rpc<{ envelope: { id: string } }>("plugin.collab.delegate", {
        sourceThreadId, targetThreadId: target.thread.id, task, autoReturn: true, correlationId,
      });
      // Poll through the real RPC for the return envelope carrying the source turn id.
      let returnTurnId: string | undefined;
      for (let attempt = 0; attempt < 600 && !returnTurnId; attempt += 1) {
        const list = await rpc<{ envelopes: Array<{ parentEnvelopeId?: string; targetTurnId?: string }> }>("plugin.collab.list", {
          correlationId, limit: 20,
        });
        const child = list.envelopes.find((entry) => entry.parentEnvelopeId === delegated.envelope.id);
        if (child?.targetTurnId) returnTurnId = child.targetTurnId;
        if (!returnTurnId) await Bun.sleep(10);
      }
      if (!returnTurnId) throw new Error("auto-return turn was not created");
      await waitTurnSettled(returnTurnId);
      return rows<{ member_id: string; status: string }>(
        "SELECT member_id, status FROM work_items WHERE turn_id = ? AND status != 'cancelled' ORDER BY member_id",
        [returnTurnId],
      );
    };

    // @codex: the result mentions codex, so the Lead is skipped and codex receives the return.
    const g1 = await createGroup("Group codex");
    const codex = await addMember(g1.threadId, "codex");
    const codexRouted = await runReturn(g1.threadId, "case-codex", "corr-codex");
    expect(codexRouted.map((row) => row.member_id)).toEqual([codex]);
    expect(codexRouted.some((row) => row.member_id === g1.leadMemberId)).toBe(false);

    // Duplicate display names: one @same selects both members.
    const g2 = await createGroup("Group same");
    const sameA = await addMember(g2.threadId, "same-a");
    const sameB = await addMember(g2.threadId, "same-b");
    exec("UPDATE profiles SET name = 'same' WHERE id IN ('same-a', 'same-b')");
    const sameRouted = await runReturn(g2.threadId, "case-same", "corr-same");
    expect(sameRouted.map((row) => row.member_id)).toEqual([sameA, sameB].sort());

    // Multiple lead-role members: a plain result fans out to every lead.
    const g3 = await createGroup("Group leads");
    const secondLead = await addMember(g3.threadId, "lead-two", "lead");
    const leadRouted = await runReturn(g3.threadId, "case-leads", "corr-leads");
    expect(leadRouted.map((row) => row.member_id)).toEqual([g3.leadMemberId, secondLead].sort());
  });

  test("directed delivery reaches only the verified host target despite @text, roundtable and same-agent peers", async () => {
    await bootWith(async (input) => ({ text: `ack:${input.text}` }));
    const group = await createGroup("Directed lead");
    const codex = await addMember(group.threadId, "codex");
    await rpc("threads.create", {
      kind: "direct", botId: "codex-2", agent: "codex", workspace: "home", title: "Same agent peer",
    });
    const codex2 = await addMember(group.threadId, "codex-2");
    await rpc("plugin.groups.update", {
      threadId: group.threadId, roundtable: { enabled: true, rounds: 3 },
    });

    const leadMarker = "LEAD-REPORT-MARKER";
    const first = await delivery().deliver({
      instanceId: INSTANCE,
      threadId: group.threadId,
      memberId: group.leadMemberId,
      text: `@codex ${leadMarker}`,
      requestId: "directed-lead-1",
      source: "team",
    });
    expect(first.memberId).toBe(group.leadMemberId);
    expect(first.replayed).toBe(false);
    await waitTurnSettled(first.turnId);
    const leadWork = workItems(first.turnId);
    expect(leadWork).toHaveLength(1);
    expect(leadWork[0]).toMatchObject({ id: first.workItemId, member_id: group.leadMemberId, round: 1, status: "completed" });
    // The initiating Lead receives the report containing "@" exactly once.
    expect(prompts).toHaveLength(1);
    expect(prompts.filter((text) => text.includes(leadMarker))).toHaveLength(1);

    const second = await delivery().deliver({
      instanceId: INSTANCE,
      threadId: group.threadId,
      memberId: codex2,
      text: "@codex same-agent report",
      requestId: "directed-codex2-1",
      source: "team",
    });
    await waitTurnSettled(second.turnId);
    expect(workItems(second.turnId).map((row) => [row.member_id, row.round])).toEqual([[codex2, 1]]);
    expect(codex2).not.toBe(codex);
    expect(workItems(first.turnId).map((row) => row.member_id)).toEqual([group.leadMemberId]);
  });

  test("invalid, disabled and bot-disabled targets are rejected without fallback; public RPC cannot choose a target", async () => {
    await bootWith(async () => ({ text: "ok" }));
    const group = await createGroup("Invalid targets");
    const memberA = await addMember(group.threadId, "member-a");
    const other = await createGroup("Other group");
    const foreign = await addMember(other.threadId, "foreign-bot");

    await expect(delivery().deliver({
      instanceId: INSTANCE, threadId: group.threadId, memberId: foreign, text: "x", requestId: "bad-foreign", source: "team",
    })).rejects.toMatchObject({ code: "invalid-target-member" });
    await expect(delivery().deliver({
      instanceId: INSTANCE, threadId: group.threadId, memberId: "mb_missing", text: "x", requestId: "bad-missing", source: "team",
    })).rejects.toMatchObject({ code: "invalid-target-member" });

    await rpc("participants.mutate", {
      threadId: group.threadId, action: "update", participantId: memberA, enabled: false,
    });
    await expect(delivery().deliver({
      instanceId: INSTANCE, threadId: group.threadId, memberId: memberA, text: "x", requestId: "bad-disabled", source: "team",
    })).rejects.toMatchObject({ code: "invalid-target-member" });
    await rpc("participants.mutate", {
      threadId: group.threadId, action: "update", participantId: memberA, enabled: true,
    });

    const botThread = await rpc<{ thread: { id: string } }>("threads.create", {
      kind: "direct", botId: "bot-off", agent: "codex", workspace: "home", title: "Disabled bot",
    });
    await rpc("plugin.bots.setDisabled", { threadId: botThread.thread.id, disabled: true });
    const botMember = await addMember(group.threadId, "bot-off");
    await expect(delivery().deliver({
      instanceId: INSTANCE, threadId: group.threadId, memberId: botMember, text: "x", requestId: "bad-bot", source: "team",
    })).rejects.toMatchObject({ code: "bot-disabled" });

    expect(rows("SELECT id FROM turns WHERE thread_id = ?", [group.threadId])).toEqual([]);
    expect(prompts).toEqual([]);

    // Public client RPC has no memberId/directed target entry.
    await expect(rpc("turns.send", {
      threadId: group.threadId, text: "hello", requestId: "public-direct", directedMemberId: group.leadMemberId,
    })).rejects.toThrow(/unknown key/);
  });

  test("directed delivery is idempotent and a persisted target survives a restart route", async () => {
    await bootWith(async () => ({ text: "ok" }), { scheduler: false });
    const group = await createGroup("Persisted target");
    await addMember(group.threadId, "codex");
    await rpc("plugin.groups.update", {
      threadId: group.threadId, roundtable: { enabled: true, rounds: 3 },
    });

    const first = await delivery().deliver({
      instanceId: INSTANCE, threadId: group.threadId, memberId: group.leadMemberId,
      text: "@codex persisted report", requestId: "persist-1", source: "team",
    });
    const replay = await delivery().deliver({
      instanceId: INSTANCE, threadId: group.threadId, memberId: group.leadMemberId,
      text: "@codex persisted report", requestId: "persist-1", source: "team",
    });
    expect(replay).toEqual({ ...first, replayed: true });
    expect(rows("SELECT id FROM turns WHERE thread_id = ?", [group.threadId])).toHaveLength(1);
    await expect(delivery().deliver({
      instanceId: INSTANCE, threadId: group.threadId, memberId: group.leadMemberId,
      text: "@codex changed body", requestId: "persist-1", source: "team",
    })).rejects.toMatchObject({ code: "idempotency-conflict" });
    expect(rows("SELECT id FROM turns WHERE thread_id = ?", [group.threadId])).toHaveLength(1);

    // Restart before routing: the persisted turn keeps the single host target.
    await kernel.stop();
    kernel = await bootAt(root, async () => ({ text: "ok" }), { scheduler: false });
    const core = (kernel as unknown as { threads: { core: { route(turnId: string): Promise<unknown> } } }).threads.core;
    await core.route(first.turnId);
    expect(workItems(first.turnId).map((row) => [row.member_id, row.round])).toEqual([[group.leadMemberId, 1]]);
  });

  test("a persisted target that becomes invalid is rejected by routing with no fallback or auto-created member", async () => {
    await bootWith(async () => ({ text: "ok" }), { scheduler: false });
    const group = await createGroup("Invalid persisted target");
    const target = await addMember(group.threadId, "member-target");
    await rpc("plugin.groups.update", {
      threadId: group.threadId, roundtable: { enabled: true, rounds: 3 },
    });
    const delivered = await delivery().deliver({
      instanceId: INSTANCE, threadId: group.threadId, memberId: target,
      text: "@codex invalid-later", requestId: "invalid-later-1", source: "team",
    });
    await rpc("participants.mutate", {
      threadId: group.threadId, action: "update", participantId: target, enabled: false,
    });
    const beforeMembers = rows<{ id: string }>("SELECT id FROM members WHERE thread_id = ? ORDER BY id", [group.threadId]);
    const core = (kernel as unknown as { threads: { core: { route(turnId: string): Promise<unknown> } } }).threads.core;
    await expect(core.route(delivered.turnId)).rejects.toThrow(/member is disabled/);
    expect(rows<{ id: string }>("SELECT id FROM members WHERE thread_id = ? ORDER BY id", [group.threadId])).toEqual(beforeMembers);
    expect(workItems(delivered.turnId).map((row) => row.member_id)).toEqual([target]);
  });

  test("busy B1 queues B2 for the same member while C runs in parallel", async () => {
    let releaseB1!: () => void;
    const gate = new Promise<void>((resolve) => { releaseB1 = resolve; });
    let markB1Started!: () => void;
    const b1Started = new Promise<void>((resolve) => { markB1Started = resolve; });
    await bootWith(async (input) => {
      if (input.text.endsWith("B1")) {
        markB1Started();
        await gate;
      }
      return { text: `done:${input.text}` };
    });
    const group = await createGroup("Busy group");
    const memberB = await addMember(group.threadId, "member-b");
    const memberC = await addMember(group.threadId, "member-c");

    const b1 = await delivery().deliver({
      instanceId: INSTANCE, threadId: group.threadId, memberId: memberB, text: "B1", requestId: "busy-b1", source: "team",
    });
    await b1Started;
    const b2 = await delivery().deliver({
      instanceId: INSTANCE, threadId: group.threadId, memberId: memberB, text: "B2", requestId: "busy-b2", source: "team",
    });
    const c1 = await delivery().deliver({
      instanceId: INSTANCE, threadId: group.threadId, memberId: memberC, text: "C1", requestId: "busy-c1", source: "team",
    });

    await waitTurnSettled(c1.turnId);
    expect(workItems(b1.turnId)[0]!.status).toBe("running");
    expect(workItems(b2.turnId)[0]!.status).toBe("queued");
    expect(prompts.some((text) => text.endsWith("B2"))).toBe(false);
    expect(rows<{ status: string }>("SELECT status FROM work_items WHERE turn_id = ?", [c1.turnId])[0]!.status).toBe("completed");

    releaseB1();
    await waitTurnSettled(b1.turnId);
    await waitTurnSettled(b2.turnId);
    const b1Index = prompts.findIndex((text) => text.endsWith("B1"));
    const b2Index = prompts.findIndex((text) => text.endsWith("B2"));
    expect(b1Index).toBeGreaterThanOrEqual(0);
    expect(b2Index).toBeGreaterThan(b1Index);
  });

  test("an enabled observer is not a qualified directed target and receives no task", async () => {
    await bootWith(async () => ({ text: "should not run" }));
    const group = await createGroup("Observer target");
    const observer = await addMember(group.threadId, "observer-bot", "observer");
    const outcome = await delivery().deliver({
      instanceId: INSTANCE, threadId: group.threadId, memberId: observer,
      text: "observer direct", requestId: "observer-1", source: "team",
    }).then(
      async (result) => {
        await waitTurnSettled(result.turnId);
        return { result, prompts: [...prompts], promptIdentities: [...promptIdentities] };
      },
      (error) => ({ error: error as { code?: string; message?: string } }),
    );
    expect(outcome).toMatchObject({ error: { code: "member-not-qualified" } });
    expect(rows("SELECT id FROM turns WHERE thread_id = ?", [group.threadId])).toEqual([]);
    expect(prompts).toEqual([]);
  });

  test("a directed target demoted to observer between accept and route is rejected at routing", async () => {
    await bootWith(async () => ({ text: "should not run" }), { scheduler: false });
    const group = await createGroup("Demoted target");
    const target = await addMember(group.threadId, "demote-bot");
    const delivered = await delivery().deliver({
      instanceId: INSTANCE, threadId: group.threadId, memberId: target,
      text: "demote me", requestId: "demote-1", source: "team",
    });
    // Real role-update path: the member is demoted after accept, before route.
    await rpc("plugin.groups.update", {
      threadId: group.threadId, members: [{ participantId: target, role: "observer" }],
    });
    const role = rows<{ role: string }>("SELECT role FROM members WHERE id = ?", [target])[0];
    expect(role?.role).toBe("observer");
    const core = (kernel as unknown as { threads: { core: { route(turnId: string): Promise<unknown> } } }).threads.core;
    await expect(core.route(delivered.turnId)).rejects.toThrow(/observer|not a working member|not qualified/i);
    expect(workItems(delivered.turnId).map((row) => row.member_id)).toEqual([target]);
    expect(prompts).toEqual([]);
  });

  test("directed delivery pins final runtime input agent/model/effort to the target member while preserving thread permissions and execution location", async () => {
    await bootWith(async () => ({ text: "ok" }));
    const group = await createGroup("Agent mismatch");
    const codex = await addMember(group.threadId, "codex");
    exec("UPDATE profiles SET model = 'member-model', effort = 'low' WHERE id = 'codex'");
    await rpc("threads.update", {
      threadId: group.threadId, settings: { permissionMode: "plan" },
    });
    await rpc("threads.switch.set", {
      threadId: group.threadId,
      target: { agent: "claude", model: "thread-model", effort: "high", executionInstanceId: "remote-node" },
    });
    const delivered = await delivery().deliver({
      instanceId: INSTANCE, threadId: group.threadId, memberId: codex,
      text: "execute as codex", requestId: "agent-mismatch-1", source: "team",
    });
    await waitTurnSettled(delivered.turnId);
    expect(workItems(delivered.turnId).map((row) => row.member_id)).toEqual([codex]);
    expect(promptIdentities).toHaveLength(1);
    expect(promptIdentities[0]).toMatchObject({
      agent: "codex",
      model: "member-model",
      effort: "low",
      driver: undefined,
      permissionMode: "approve-reads",
      permissionPolicy: { autoApprove: ["read", "search"], defaultAction: "deny" },
      text: "execute as codex",
    });
  });

  test("a directed target demoted to observer after routing but before claim never executes", async () => {
    let releaseB1!: () => void;
    const gate = new Promise<void>((resolve) => { releaseB1 = resolve; });
    let markB1Started!: () => void;
    const b1Started = new Promise<void>((resolve) => { markB1Started = resolve; });
    await bootWith(async (input) => {
      if (input.text.endsWith("B1")) {
        markB1Started();
        await gate;
      }
      return { text: `done:${input.text}` };
    });
    const group = await createGroup("Post-route observer");
    const target = await addMember(group.threadId, "post-route-bot");
    const b1 = await delivery().deliver({
      instanceId: INSTANCE, threadId: group.threadId, memberId: target,
      text: "B1", requestId: "post-observer-1", source: "team",
    });
    await b1Started;
    const b2 = await delivery().deliver({
      instanceId: INSTANCE, threadId: group.threadId, memberId: target,
      text: "B2", requestId: "post-observer-2", source: "team",
    });
    await waitForItem(b2.turnId, "queued");
    await rpc("plugin.groups.update", {
      threadId: group.threadId, members: [{ participantId: target, role: "observer" }],
    });
    releaseB1();
    await waitTurnSettled(b1.turnId);
    await waitTurnSettled(b2.turnId);
    const b2Turn = turnRow(b2.turnId);
    expect(b2Turn?.status).toBe("failed");
    expect(workItems(b2.turnId).map((row) => row.member_id)).toEqual([target]);
    expect(prompts.filter((text) => text.endsWith("B2"))).toEqual([]);
    expect(promptIdentities.find((entry) => entry.text.endsWith("B2"))).toBeUndefined();
  });

  test("ordinary human @-mention routing and replies stay unchanged", async () => {
    await bootWith(async () => ({ text: "ok" }));
    const group = await createGroup("Ordinary group");
    const codex = await addMember(group.threadId, "codex");

    const sent = await rpc<{ turn: { id: string } }>("turns.send", {
      threadId: group.threadId, text: "@codex ordinary mention", requestId: "ordinary-1",
    });
    await waitTurnSettled(sent.turn.id);
    const items = workItems(sent.turn.id).filter((item) => item.status !== "cancelled");
    expect(items.map((item) => item.member_id)).toEqual([codex]);
  });
});
