import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";

import { bootXacpxKernel, type BootedXacpxKernel } from "../../../src/kernel/bootstrap";
import type { RuntimeEngineLike } from "../../../src/kernel/runtime-service";
import { createTeamToolsHttpEndpoint } from "../../../src/kernel/team-tools-http";
import type { TeamService } from "../../../src/kernel/team/team-service";
import type { DbService, DbSession } from "../../../src/threads/db";
import type { PluginSqliteDb } from "../../../src/kernel/plugin-storage";
import { createRoutedTeamDb } from "../../../src/kernel/team/team-db";
import type { DirectedDeliveryInput, DirectedDeliveryResult } from "../../../src/threads/types";
import type { RealtimeEvent } from "@ganglion/xacpx-relay-protocol";

const INSTANCE = "local-team-transparent";
const MOCK_AGENT = resolve(import.meta.dir, "../../fixtures/mock-acp-team-tools-agent.mjs");

let root = "";
let kernel: BootedXacpxKernel | undefined;

async function cleanup(dir: string): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try { rmSync(dir, { recursive: true, force: true }); return; } catch { await Bun.sleep(25); }
  }
}

/** Wave 2B: team tables live in plugin-team's SQLite file. Tests seed and
 *  read them through the same routed facade production uses, backed by a
 *  second bun:sqlite connection to the plugin file. */
function teamFileAdapter(dir: string): PluginSqliteDb {
  const path = join(dir, "plugin-data", "plugin-team", "team.sqlite");
  let raw: Database | undefined;
  const open = (): Database => {
    raw ??= new Database(path);
    raw.exec("PRAGMA busy_timeout = 5000");
    return raw;
  };
  return {
    name: "team",
    path,
    exec: (sql) => open().exec(sql),
    run: (sql, params = []) => { open().prepare(sql).run(...(params as never[])); },
    get: (sql, params = []) => (open().prepare(sql).get(...(params as never[])) as never) ?? undefined,
    all: (sql, params = []) => open().prepare(sql).all(...(params as never[])) as never,
    transaction: (fn) => {
      const db = open();
      db.exec("BEGIN IMMEDIATE");
      try { const result = fn(); db.exec("COMMIT"); return result; }
      catch (error) { try { db.exec("ROLLBACK"); } catch { /* ignore */ } throw error; }
    },
    close: () => { raw?.close(); raw = undefined; },
  };
}

/** Profile row for a team member thread. Wave 2B split the databases, so
 *  the old cross-domain JOIN becomes two routed reads. */
function memberProfileColumns(db: DbService, memberId: string): { agent: string; model: string | null; effort: string | null } & { name?: string } | undefined {
  return db.transaction((session) => {
    const row = session.get<{ member_thread_id: string }>("SELECT member_thread_id FROM team_members WHERE id = ?", [memberId]);
    if (!row) return undefined;
    const profile = session.get<{
      name: string;
      agent: string;
      model: string | null;
      effort: string | null;
    }>("SELECT p.name, p.agent, p.model, p.effort FROM members m JOIN profiles p ON p.id = m.profile_id WHERE m.thread_id = ?", [row.member_thread_id]);
    if (!profile) return undefined;
    // Callers assert exact shapes (`toEqual`) for the three columns the old
    // JOIN selected; only the name-including call site keeps `name`.
    return profile.name === "Builder"
      ? profile
      : { agent: profile.agent, model: profile.model, effort: profile.effort };
  }, "deferred");
}

function routedDb(): DbService {
  return createRoutedTeamDb(kernel!.db as unknown as DbService, teamFileAdapter(root));
}

function fakeEngine(): RuntimeEngineLike {
  return {
    start() {},
    async dispose() {},
    async prompt() { return { text: "ok" }; },
    async cancel() { return { cancelled: true, message: "cancelled" }; },
  } as unknown as RuntimeEngineLike;
}

afterEach(async () => {
  if (kernel) { await kernel.stop(); kernel = undefined; }
  if (root) { await cleanup(root); root = ""; }
});

function trace(traceFile: string): Array<Record<string, unknown>> {
  if (!existsSync(traceFile)) return [];
  return readFileSync(traceFile, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
}

async function waitFor<T>(read: () => T | undefined | Promise<T | undefined>, label: string, timeoutMs = 12_000): Promise<T> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await read();
    if (value !== undefined) return value;
    await Bun.sleep(10);
  }
  throw new Error(`timed out waiting for ${label}; trace=${JSON.stringify(trace(tracePath), null, 2).slice(0, 4000)}`);
}

let tracePath = "";

async function boot(options: { scheduler?: boolean; permissionMode?: "approve-all" | "approve-reads"; root?: string } = {}): Promise<BootedXacpxKernel> {
  root = options.root ?? mkdtempSync(join(tmpdir(), "xacpx-team-transparent-"));
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  tracePath = join(root, "trace.jsonl");
  const useRealRuntime = options.scheduler !== false;
  kernel = await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: home }],
    config: {
      agents: { mock: { driver: "mock", argv: [process.execPath, MOCK_AGENT, tracePath] } },
      transport: {},
      channel: { ownerIds: [] },
      channels: [],
    } as never,
    ...(useRealRuntime
      ? {
          runtime: {
            stateDir: join(root, "acp-sessions"),
            durableRootDir: root,
            queueDir: join(root, "runtime-queue"),
            permissionMode: options.permissionMode ?? "approve-all",
            sessionInitTimeoutMs: 15_000,
            idleTtlMs: 60_000,
          },
        }
      : { runtime: { createEngine: () => fakeEngine() } }),
    scheduler: options.scheduler === false ? false : { intervalMs: 5, leaseMs: 5_000, maxConcurrent: 4 },
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
    autoUpdate: false,
  });
  return kernel;
}

async function createLead(title = "Lead", kind: "group" | "session" = "group"): Promise<string> {
  const created = await kernel!.rpc.dispatch("threads.create", {
    instanceId: INSTANCE,
    kind,
    agent: "mock",
    workspace: "home",
    title,
  }) as { thread: { id: string } };
  return created.thread.id;
}

async function sendTurn(threadId: string, text: string, requestId: string): Promise<string> {
  const result = await kernel!.rpc.dispatch("turns.send", {
    instanceId: INSTANCE,
    threadId,
    text,
    requestId,
  }) as { turn: { id: string } };
  return result.turn.id;
}

async function waitTurnTerminal(threadId: string, runId: string): Promise<{ turn: { state: string }; attempts: Array<{ id: string }> }> {
  return await waitFor(async () => {
    const result = await kernel!.rpc.dispatch("turns.runs.get", {
      instanceId: INSTANCE, threadId, runId,
    }) as { turn: { state: string }; attempts: Array<{ id: string }> };
    return result.turn.state === "terminal" ? result : undefined;
  }, `turn ${threadId}/${runId}`) as Promise<{ turn: { state: string }; attempts: Array<{ id: string }> }>;
}

describe("transparent team protocol and kernel service", () => {
  test("members are visible session threads; attach/detach keep threads and enforce ownership", async () => {
    await boot({ scheduler: false });
    const lead = await createLead("Lead A");
    const otherLead = await createLead("Lead B");
    const partner = await createLead("Existing Partner", "session");

    const created = await kernel!.rpc.dispatch("team.members.create", {
      instanceId: INSTANCE,
      leadThreadId: lead,
      label: "Builder",
      agent: "mock",
    }) as { member: { id: string; kind: string; label: string; memberThreadId: string; instanceId: string; leadThreadId: string }; thread: { id: string; kind: string; usage?: string; title?: string } };
    expect(created.member.kind).toBe("worker");
    expect(created.member.label).toBe("Builder");
    expect(created.member.instanceId).toBe(INSTANCE);
    expect(created.member.leadThreadId).toBe(lead);
    expect(created.thread.id).toBe(created.member.memberThreadId);
    expect(created.thread.kind).toBe("session");
    expect(created.thread.usage).not.toBe("team-internal");
    expect(created.thread.title).toBe("Builder");

    const visible = await kernel!.rpc.dispatch("threads.list", { instanceId: INSTANCE, limit: 50 }) as { items: Array<{ id: string; usage?: string }> };
    expect(visible.items.map((item) => item.id)).toContain(created.thread.id);
    expect(visible.items.find((item) => item.id === created.thread.id)?.usage).not.toBe("team-internal");

    const attached = await kernel!.rpc.dispatch("team.members.attach", {
      instanceId: INSTANCE, leadThreadId: lead, memberThreadId: partner, label: "Partner",
    }) as { member: { id: string; kind: string; label: string }; alreadyMember: boolean };
    expect(attached.alreadyMember).toBe(false);
    expect(attached.member.kind).toBe("partner");
    expect(attached.member.label).toBe("Partner");

    const again = await kernel!.rpc.dispatch("team.members.attach", {
      instanceId: INSTANCE, leadThreadId: lead, memberThreadId: partner,
    }) as { member: { id: string }; alreadyMember: boolean };
    expect(again.alreadyMember).toBe(true);
    expect(again.member.id).toBe(attached.member.id);

    await expect(kernel!.rpc.dispatch("team.members.attach", {
      instanceId: INSTANCE, leadThreadId: otherLead, memberThreadId: partner,
    })).rejects.toMatchObject({ code: "team-member-conflict" });
    await expect(kernel!.rpc.dispatch("team.members.attach", {
      instanceId: INSTANCE, leadThreadId: lead, memberThreadId: lead,
    })).rejects.toMatchObject({ code: "team-self-attach" });

    const group = await kernel!.rpc.dispatch("threads.create", {
      instanceId: INSTANCE, kind: "group", agent: "mock", workspace: "home", title: "Group Partner",
    }) as { thread: { id: string } };
    await expect(kernel!.rpc.dispatch("team.members.attach", {
      instanceId: INSTANCE, leadThreadId: lead, memberThreadId: group.thread.id,
    })).rejects.toMatchObject({ code: "team-member-kind-unsupported" });

    const archived = await kernel!.rpc.dispatch("threads.create", {
      instanceId: INSTANCE, kind: "session", agent: "mock", workspace: "home", title: "Archived Partner",
    }) as { thread: { id: string } };
    await kernel!.rpc.dispatch("threads.archive", { instanceId: INSTANCE, threadId: archived.thread.id, archived: true });
    await expect(kernel!.rpc.dispatch("team.members.attach", {
      instanceId: INSTANCE, leadThreadId: lead, memberThreadId: archived.thread.id,
    })).rejects.toMatchObject({ code: "team-member-archived" });

    // A legacy team-internal thread must never become a visible member.
    const internal = await kernel!.rpc.dispatch("threads.create", {
      instanceId: INSTANCE, kind: "session", agent: "mock", workspace: "home", title: "Internal",
    }) as { thread: { id: string } };
    const db = routedDb();
    db.transaction((session: DbSession) => session.run("UPDATE threads SET usage = 'team-internal' WHERE id = ?", [internal.thread.id]), "immediate");
    await expect(kernel!.rpc.dispatch("team.members.attach", {
      instanceId: INSTANCE, leadThreadId: lead, memberThreadId: internal.thread.id,
    })).rejects.toMatchObject({ code: "team-member-internal" });

    const detached = await kernel!.rpc.dispatch("team.members.detach", {
      instanceId: INSTANCE, leadThreadId: lead, memberThreadId: created.thread.id,
    }) as { detached: boolean };
    expect(detached.detached).toBe(true);
    const detachedAgain = await kernel!.rpc.dispatch("team.members.detach", {
      instanceId: INSTANCE, leadThreadId: lead, memberThreadId: created.thread.id,
    }) as { detached: boolean };
    expect(detachedAgain.detached).toBe(false);
    const memberThread = await kernel!.rpc.dispatch("threads.get", { instanceId: INSTANCE, threadId: created.thread.id }) as { thread: { id: string; status: string } };
    expect(memberThread.thread.id).toBe(created.thread.id);
    expect(memberThread.thread.status).toBe("active");

    const listed = await kernel!.rpc.dispatch("team.members.list", { instanceId: INSTANCE, leadThreadId: lead }) as { members: Array<{ memberThreadId: string }> };
    expect(listed.members.map((member) => member.memberThreadId)).toEqual([partner]);

    await expect(kernel!.rpc.dispatch("team.members.list", { instanceId: "other-instance", leadThreadId: lead }))
      .rejects.toMatchObject({ code: "team-instance-mismatch" });
  });

  test("dispatch is idempotent per requestId, rejects conflicts, and records per-member receipts", async () => {
    await boot({ scheduler: false });
    const lead = await createLead();
    const worker = await kernel!.rpc.dispatch("team.members.create", {
      instanceId: INSTANCE, leadThreadId: lead, label: "Worker", agent: "mock",
    }) as { member: { memberThreadId: string } };
    const partner = await createLead("Partner", "session");
    await kernel!.rpc.dispatch("team.members.attach", {
      instanceId: INSTANCE, leadThreadId: lead, memberThreadId: partner,
    });

    const first = await kernel!.rpc.dispatch("team.members.dispatch", {
      instanceId: INSTANCE,
      leadThreadId: lead,
      memberThreadIds: [worker.member.memberThreadId, partner],
      text: "  inspect the repo  ",
      requestId: "dispatch-1",
    }) as { dispatches: Array<{ id: string; memberThreadId: string; source: string; status: string; memberTurnId?: string; promptPreview: string; deliveryRequestId: string }> };
    expect(first.dispatches).toHaveLength(2);
    const byMember = new Map(first.dispatches.map((dispatch) => [dispatch.memberThreadId, dispatch]));
    expect(byMember.get(worker.member.memberThreadId)).toMatchObject({
      source: "user_mention", status: "delivered", promptPreview: "inspect the repo",
    });
    expect(byMember.get(worker.member.memberThreadId)?.memberTurnId).toBeTruthy();
    expect(byMember.get(partner)?.memberTurnId).toBeTruthy();
    expect(byMember.get(worker.member.memberThreadId)?.deliveryRequestId).not.toBe(byMember.get(partner)?.deliveryRequestId);

    const replay = await kernel!.rpc.dispatch("team.members.dispatch", {
      instanceId: INSTANCE,
      leadThreadId: lead,
      memberThreadIds: [worker.member.memberThreadId, partner],
      text: "inspect the repo",
      requestId: "dispatch-1",
    }) as { dispatches: Array<{ id: string; memberTurnId?: string }> };
    expect(new Set(replay.dispatches.map((d) => d.id))).toEqual(new Set(first.dispatches.map((d) => d.id)));
    expect(new Set(replay.dispatches.map((d) => d.memberTurnId))).toEqual(new Set(first.dispatches.map((d) => d.memberTurnId)));

    await expect(kernel!.rpc.dispatch("team.members.dispatch", {
      instanceId: INSTANCE,
      leadThreadId: lead,
      memberThreadIds: [worker.member.memberThreadId],
      text: "different text",
      requestId: "dispatch-1",
    })).rejects.toMatchObject({ code: "team-idempotency-conflict" });

    await expect(kernel!.rpc.dispatch("team.members.dispatch", {
      instanceId: INSTANCE,
      leadThreadId: lead,
      memberThreadIds: [lead],
      text: "not a member",
      requestId: "dispatch-2",
    })).rejects.toMatchObject({ code: "team-member-not-in-team" });

    const listed = await kernel!.rpc.dispatch("team.dispatches.list", {
      instanceId: INSTANCE, leadThreadId: lead, limit: 10,
    }) as { dispatches: Array<{ id: string }> };
    expect(listed.dispatches.map((d) => d.id)).toEqual(expect.arrayContaining(first.dispatches.map((d) => d.id)));
  });

  test("dispatch serializes same-requestId callers, keeps one Lead bubble, and recovers a missing or failed attempt", async () => {
    await boot({ scheduler: false });
    const lead = await createLead();
    const worker = await kernel!.rpc.dispatch("team.members.create", {
      instanceId: INSTANCE, leadThreadId: lead, label: "Worker", agent: "mock",
    }) as { member: { memberThreadId: string } };
    const memberThreadId = worker.member.memberThreadId;
    const db = routedDb();
    const leadDispatchMessages = (requestId: string): Array<{ id: number; teamDispatchIds?: string[] }> => db.transaction((session: DbSession) => {
      return session.all<{ id: number; payload_json: string }>(
        "SELECT id, payload_json FROM events WHERE thread_id = ? AND kind = 'message' ORDER BY seq ASC",
        [lead],
      ).flatMap((row) => {
        const payload = JSON.parse(row.payload_json) as { metadata?: { source?: string; teamDispatchRequestId?: string; teamDispatchIds?: string[] } };
        return payload.metadata?.source === "team-dispatch" && payload.metadata.teamDispatchRequestId === requestId
          ? [{ id: row.id, teamDispatchIds: payload.metadata.teamDispatchIds }]
          : [];
      });
    }, "deferred");
    const requestBody = {
      instanceId: INSTANCE,
      leadThreadId: lead,
      memberThreadIds: [memberThreadId],
      text: "inspect concurrently",
      requestId: "dispatch-race",
    };
    const concurrent = await Promise.all([
      kernel!.rpc.dispatch("team.members.dispatch", requestBody),
      kernel!.rpc.dispatch("team.members.dispatch", requestBody),
      kernel!.rpc.dispatch("team.members.dispatch", requestBody),
    ]) as Array<{ dispatches: Array<{ id: string; memberTurnId?: string }> }>;
    const dispatchIds = new Set(concurrent.flatMap((result) => result.dispatches.map((dispatch) => dispatch.id)));
    expect(dispatchIds.size).toBe(1);
    expect(new Set(concurrent.flatMap((result) => result.dispatches.map((dispatch) => dispatch.memberTurnId))).size).toBe(1);
    expect(leadDispatchMessages("dispatch-race")).toHaveLength(1);
    expect(leadDispatchMessages("dispatch-race")[0]?.teamDispatchIds).toEqual([...dispatchIds]);

    const sequentialRetry = await kernel!.rpc.dispatch("team.members.dispatch", requestBody) as { dispatches: Array<{ id: string }> };
    expect(sequentialRetry.dispatches.map((dispatch) => dispatch.id)).toEqual([...dispatchIds]);
    expect(leadDispatchMessages("dispatch-race")).toHaveLength(1);

    // Simulate a crash after the receipts persisted but before the Lead bubble was written.
    db.transaction((session: DbSession) => {
      session.run("DELETE FROM events WHERE thread_id = ? AND kind = 'message' AND payload_json LIKE ?", [
        lead, '%"teamDispatchRequestId":"dispatch-race"%',
      ]);
    }, "immediate");
    expect(leadDispatchMessages("dispatch-race")).toHaveLength(0);
    const recovered = await kernel!.rpc.dispatch("team.members.dispatch", requestBody) as { dispatches: Array<{ id: string }> };
    expect(recovered.dispatches.map((dispatch) => dispatch.id)).toEqual([...dispatchIds]);
    expect(leadDispatchMessages("dispatch-race")).toHaveLength(1);
    await kernel!.rpc.dispatch("team.members.dispatch", requestBody);
    expect(leadDispatchMessages("dispatch-race")).toHaveLength(1);

    // A request that failed before any receipt existed can be retried after the member joins.
    const latePartner = await createLead("Late Partner", "session");
    const failedRequest = {
      instanceId: INSTANCE,
      leadThreadId: lead,
      memberThreadIds: [latePartner],
      text: "join then retry",
      requestId: "dispatch-retry-after-failure",
    };
    await expect(kernel!.rpc.dispatch("team.members.dispatch", failedRequest))
      .rejects.toMatchObject({ code: "team-member-not-in-team" });
    expect(leadDispatchMessages("dispatch-retry-after-failure")).toHaveLength(0);
    await kernel!.rpc.dispatch("team.members.attach", {
      instanceId: INSTANCE, leadThreadId: lead, memberThreadId: latePartner,
    });
    const retried = await kernel!.rpc.dispatch("team.members.dispatch", failedRequest) as { dispatches: Array<{ id: string; memberThreadId: string }> };
    expect(retried.dispatches).toHaveLength(1);
    expect(retried.dispatches[0]?.memberThreadId).toBe(latePartner);
    expect(leadDispatchMessages("dispatch-retry-after-failure")).toHaveLength(1);
  });

  test("Lead MCP tools run on a local unrestricted session, dispatch to a real member thread, and return the result to the Lead", async () => {
    await boot();
    const lead = await createLead("Transparent Lead");
    const events: RealtimeEvent[] = [];
    kernel!.rpcGateway.subscribe((event) => events.push(event));
    const leadTurnId = await sendTurn(lead, "RUN_TEAM_FLOW:Worker One", "lead-flow-1");

    await waitTurnTerminal(lead, leadTurnId);
    const members = await waitFor(async () => {
      const result = await kernel!.rpc.dispatch("team.members.list", { instanceId: INSTANCE, leadThreadId: lead }) as {
        members: Array<{ id: string; label: string; kind: string; memberThreadId: string }>;
        dispatches: Array<{ id: string; memberThreadId: string; status: string; resultSummary?: string; memberTurnId?: string; source: string }>;
      };
      return result.members.length === 1 ? result : undefined;
    }, "member creation");
    expect(members.members[0]).toMatchObject({ label: "Worker One", kind: "worker" });
    const workerThreadId = members.members[0]!.memberThreadId;
    const tracePathLocal = join(root, "trace.jsonl");
    const entries = trace(tracePathLocal);
    const listedTools = entries.find((entry) => entry.event === "team-tools-list");
    expect(listedTools?.tools).toEqual(["list_members", "create_worker", "attach_partner", "send_to_member", "read_member"]);
    expect(entries.some((entry) => entry.event === "prompt" && String(entry.text).includes("RUN_TEAM_FLOW"))).toBe(true);

    const completed = await waitFor(async () => {
      const result = await kernel!.rpc.dispatch("team.dispatches.list", { instanceId: INSTANCE, leadThreadId: lead, limit: 10 }) as {
        dispatches: Array<{ id: string; memberThreadId: string; status: string; resultSummary?: string; memberTurnId?: string; source: string }>;
      };
      return result.dispatches[0]?.status === "completed" ? result.dispatches[0] : undefined;
    }, "completed dispatch", 15_000);
    expect(completed.memberThreadId).toBe(workerThreadId);
    expect(completed.source).toBe("lead_tool");
    expect(completed.resultSummary).toContain("member-done:");
    expect(completed.memberTurnId).toBeTruthy();
    const laterEntries = trace(join(root, "trace.jsonl"));
    expect(laterEntries.some((entry) => entry.event === "prompt" && String(entry.text).includes("worker-task:"))).toBe(true);

    const workerRuns = await kernel!.rpc.dispatch("turns.runs.get", {
      instanceId: INSTANCE, threadId: workerThreadId, runId: completed.memberTurnId!,
    }) as { turn: { state: string }; attempts: Array<{ id: string }> };
    expect(workerRuns.turn.state).toBe("terminal");

    const workerTimeline = await kernel!.rpc.dispatch("threads.timeline.get", {
      instanceId: INSTANCE, threadId: workerThreadId, afterSeq: 0, limit: 100,
    }) as { events: Array<{ kind: string; payload?: unknown }> };
    const workerMessage = workerTimeline.events.find((event) => event.kind === "message");
    expect((workerMessage?.payload as { metadata?: { fromLead?: { leadThreadId?: string; dispatchId?: string } } })?.metadata?.fromLead).toMatchObject({
      leadThreadId: lead, dispatchId: completed.id,
    });

    // The reversed result arrives in the Lead's real timeline as a message from the member and starts a Lead turn.
    const leadTimeline = await waitFor(async () => {
      const page = await kernel!.rpc.dispatch("threads.timeline.get", {
        instanceId: INSTANCE, threadId: lead, afterSeq: 0, limit: 200,
      }) as { events: Array<{ kind: string; payload?: unknown; turnId?: string }> };
      return page.events.some((event) => {
        const metadata = (event.payload as { metadata?: { speaker?: { dispatchId?: string } } })?.metadata;
        return event.kind === "message" && metadata?.speaker?.dispatchId === completed.id;
      }) ? page : undefined;
    }, "reverse delivery");
    const reverse = leadTimeline.events.find((event) => {
      const metadata = (event.payload as { metadata?: { speaker?: { dispatchId?: string } } })?.metadata;
      return event.kind === "message" && metadata?.speaker?.dispatchId === completed.id;
    });
    expect((reverse?.payload as { text?: string })?.text).toContain("member-done:");
    expect((reverse?.payload as { metadata?: { speaker?: { kind?: string; label?: string; status?: string; memberThreadId?: string } } })?.metadata?.speaker).toMatchObject({
      kind: "member", label: "Worker One", status: "completed", memberThreadId: workerThreadId,
    });

    // Dispatch receipt realtime events are emitted on the Lead thread; terminal status is final.
    await waitFor(() => {
      const receiptEvents = events.filter((event) => event.type === "thread.event"
        && (event as { threadId?: string }).threadId === lead
        && (event as { event?: { kind?: string; payload?: { action?: string; dispatch?: { id?: string; status?: string } } } }).event?.kind === "lifecycle"
        && (event as { event?: { payload?: { action?: string; dispatch?: { id?: string; status?: string } } } }).event?.payload?.action === "team.dispatch.updated"
        && (event as { event?: { payload?: { dispatch?: { id?: string; status?: string } } } }).event?.payload?.dispatch?.id === completed.id
        && (event as { event?: { payload?: { dispatch?: { status?: string } } } }).event?.payload?.dispatch?.status === "completed");
      return receiptEvents.length > 0 ? true : undefined;
    }, "terminal dispatch event");

    const final = await kernel!.rpc.dispatch("team.dispatches.list", { instanceId: INSTANCE, leadThreadId: lead, limit: 10 }) as {
      dispatches: Array<{ id: string; status: string; resultSummary?: string }>;
    };
    expect(final.dispatches.find((entry) => entry.id === completed.id)?.status).toBe("completed");

    const visible = await kernel!.rpc.dispatch("threads.list", { instanceId: INSTANCE, limit: 50 }) as { items: Array<{ id: string; usage?: string; kind: string }> };
    expect(visible.items.find((item) => item.id === workerThreadId)).toMatchObject({ kind: "session" });
    expect(visible.items.find((item) => item.id === workerThreadId)?.usage).not.toBe("team-internal");
  });

  test("Lead attach_partner tool dispatches to an existing conversation and returns its result", async () => {
    await boot();
    const existing = await createLead("Existing Partner", "session");
    const lead = await createLead("Lead Attach");
    const leadTurnId = await sendTurn(lead, `ATTACH_TEAM_PARTNER:${existing}`, "lead-attach-1");
    await waitTurnTerminal(lead, leadTurnId);

    const completed = await waitFor(async () => {
      const result = await kernel!.rpc.dispatch("team.dispatches.list", { instanceId: INSTANCE, leadThreadId: lead, limit: 10 }) as {
        dispatches: Array<{ id: string; memberThreadId: string; status: string; resultSummary?: string; source: string }>;
      };
      return result.dispatches[0]?.status === "completed" ? result.dispatches[0] : undefined;
    }, "partner dispatch", 15_000);
    expect(completed.memberThreadId).toBe(existing);
    expect(completed.source).toBe("lead_tool");
    expect(completed.resultSummary).toContain("partner-done:");

    const members = await kernel!.rpc.dispatch("team.members.list", { instanceId: INSTANCE, leadThreadId: lead }) as {
      members: Array<{ kind: string; label: string; memberThreadId: string }>;
    };
    expect(members.members).toEqual([expect.objectContaining({ kind: "partner", label: "Partner One", memberThreadId: existing })]);

    const leadTimeline = await waitFor(async () => {
      const page = await kernel!.rpc.dispatch("threads.timeline.get", {
        instanceId: INSTANCE, threadId: lead, afterSeq: 0, limit: 200,
      }) as { events: Array<{ kind: string; payload?: unknown }> };
      return page.events.some((event) => event.kind === "message"
        && (event.payload as { metadata?: { speaker?: { dispatchId?: string } } })?.metadata?.speaker?.dispatchId === completed.id)
        ? page : undefined;
    }, "partner reverse delivery");
    const reverse = leadTimeline.events.find((event) => event.kind === "message"
      && (event.payload as { metadata?: { speaker?: { dispatchId?: string } } })?.metadata?.speaker?.dispatchId === completed.id);
    expect((reverse?.payload as { text?: string })?.text).toContain("partner-done:");
    expect((reverse?.payload as { metadata?: { speaker?: { memberKind?: string } } })?.metadata?.speaker?.memberKind).toBe("partner");
  });

  test("detach with stopActiveTurn cancels an active member turn without deleting the thread", async () => {
    await boot();
    const lead = await createLead("Lead Detach");
    const created = await kernel!.rpc.dispatch("team.members.create", {
      instanceId: INSTANCE, leadThreadId: lead, label: "Slow Worker", agent: "mock",
    }) as { member: { memberThreadId: string } };
    const worker = created.member.memberThreadId;
    const dispatched = await kernel!.rpc.dispatch("team.members.dispatch", {
      instanceId: INSTANCE, leadThreadId: lead, memberThreadIds: [worker],
      text: "worker-task: HOLD_WORKER", requestId: "hold-1",
    }) as { dispatches: Array<{ id: string; memberTurnId: string }> };
    const dispatchId = dispatched.dispatches[0]!.id;
    const turnId = dispatched.dispatches[0]!.memberTurnId;
    await waitFor(() => trace(join(root, "trace.jsonl")).some((entry) => entry.event === "worker-hold") ? true : undefined, "worker hold");

    const detached = await kernel!.rpc.dispatch("team.members.detach", {
      instanceId: INSTANCE, leadThreadId: lead, memberThreadId: worker, stopActiveTurn: true,
    }) as { detached: boolean; stoppedTurnId?: string };
    expect(detached.detached).toBe(true);
    expect(detached.stoppedTurnId).toBe(turnId);
    const run = await waitTurnTerminal(worker, turnId);
    expect(run.turn.state).toBe("terminal");
    const timeline = await kernel!.rpc.dispatch("threads.timeline.get", {
      instanceId: INSTANCE, threadId: worker, afterSeq: 0, limit: 100,
    }) as { events: Array<{ kind: string; payload?: { turnStatus?: string; action?: string; dispatch?: { id?: string; status?: string } } }> };
    const cancelled = timeline.events.some((event) => event.kind === "lifecycle" && event.payload?.action === "turn.cancelled");
    expect(cancelled).toBe(true);
    const thread = await kernel!.rpc.dispatch("threads.get", { instanceId: INSTANCE, threadId: worker }) as { thread: { status: string } };
    expect(thread.thread.status).toBe("active");
    await waitFor(async () => {
      const result = await kernel!.rpc.dispatch("team.dispatches.list", { instanceId: INSTANCE, leadThreadId: lead, limit: 10 }) as {
        dispatches: Array<{ id: string; status: string }>;
      };
      return result.dispatches.find((entry) => entry.id === dispatchId)?.status === "stopped" ? true : undefined;
    }, "stopped dispatch status");
  });

  test("dispatch reports needs_approval while a member waits for permission, then running and completed", async () => {
    await boot();
    const lead = await createLead("Lead Approval");
    const created = await kernel!.rpc.dispatch("team.members.create", {
      instanceId: INSTANCE, leadThreadId: lead, label: "Approval Worker", agent: "mock",
    }) as { member: { memberThreadId: string } };
    const worker = created.member.memberThreadId;
    const events: RealtimeEvent[] = [];
    kernel!.rpcGateway.subscribe((event) => events.push(event));
    await kernel!.rpc.dispatch("threads.update", {
      instanceId: INSTANCE, threadId: worker, settings: { permissionMode: "default" },
    });
    const dispatched = await kernel!.rpc.dispatch("team.members.dispatch", {
      instanceId: INSTANCE, leadThreadId: lead, memberThreadIds: [worker],
      text: "worker-task: REQUEST_PERMISSION", requestId: "perm-1",
    }) as { dispatches: Array<{ id: string; memberTurnId: string; status: string }> };
    const dispatchId = dispatched.dispatches[0]!.id;

    const waiting = await waitFor(async () => {
      const result = await kernel!.rpc.dispatch("team.dispatches.list", { instanceId: INSTANCE, leadThreadId: lead, limit: 10 }) as {
        dispatches: Array<{ id: string; status: string }>;
      };
      return result.dispatches.find((entry) => entry.id === dispatchId)?.status === "needs_approval" ? true : undefined;
    }, "needs_approval dispatch status");
    expect(waiting).toBe(true);

    const open = await waitFor(async () => {
      const result = await kernel!.rpc.dispatch("interactions.list", { instanceId: INSTANCE, limit: 50 }) as {
        interactions: Array<{ id: string; kind: string; status: string; threadId: string }>;
      };
      const found = result.interactions.find((entry) => entry.threadId === worker && entry.status === "open");
      return found ?? undefined;
    }, "open permission interaction");
    expect(open.kind).toBe("permission");
    expect(events.some((event) => event.type === "interaction.updated"
      && event.interaction.threadId === worker
      && event.interaction.teamMember === true)).toBe(true);
    await kernel!.rpc.dispatch("interactions.respond", {
      instanceId: INSTANCE, interactionId: open.id, answer: "allow_once",
    });
    await waitFor(async () => {
      const result = await kernel!.rpc.dispatch("team.dispatches.list", { instanceId: INSTANCE, leadThreadId: lead, limit: 10 }) as {
        dispatches: Array<{ id: string; status: string; resultSummary?: string }>;
      };
      const entry = result.dispatches.find((item) => item.id === dispatchId);
      return entry?.status === "completed" ? entry : undefined;
    }, "completed after permission", 15_000);
    const final = await kernel!.rpc.dispatch("team.dispatches.list", { instanceId: INSTANCE, leadThreadId: lead, limit: 10 }) as {
      dispatches: Array<{ id: string; status: string; resultSummary?: string }>;
    };
    expect(final.dispatches.find((entry) => entry.id === dispatchId)?.resultSummary).toContain("member-done:permission:");
    const workerTimeline = await kernel!.rpc.dispatch("threads.timeline.get", {
      instanceId: INSTANCE, threadId: worker, afterSeq: 0, limit: 100,
    }) as { events: Array<{ kind: string; payload?: { action?: string; teamMember?: boolean } }> };
    const settled = workerTimeline.events.find((event) => event.kind === "lifecycle" && event.payload?.action === "turn.settled");
    expect(settled?.payload?.teamMember).toBe(true);
  });

  test("remote execution threads fail closed for team operations", async () => {
    await boot({ scheduler: false });
    const remote = await kernel!.rpc.dispatch("threads.create", {
      instanceId: INSTANCE, kind: "group", agent: "mock", workspace: "home", title: "Remote Lead",
      executionInstanceId: "other-instance",
    }) as { thread: { id: string } };
    await expect(kernel!.rpc.dispatch("team.members.list", { instanceId: INSTANCE, leadThreadId: remote.thread.id }))
      .rejects.toMatchObject({ code: "team-remote-unsupported" });
    await expect(kernel!.rpc.dispatch("team.members.create", {
      instanceId: INSTANCE, leadThreadId: remote.thread.id, label: "Worker", agent: "mock",
    })).rejects.toMatchObject({ code: "team-remote-unsupported" });
  });

  test("a failed member turn marks the receipt failed and returns the failure to the Lead", async () => {
    await boot();
    const lead = await createLead("Lead Failure");
    const leadTurnId = await sendTurn(lead, "RUN_TEAM_FAIL_FLOW:Broken Worker", "lead-fail-1");
    await waitTurnTerminal(lead, leadTurnId);
    const failed = await waitFor(async () => {
      const result = await kernel!.rpc.dispatch("team.dispatches.list", { instanceId: INSTANCE, leadThreadId: lead, limit: 10 }) as {
        dispatches: Array<{ id: string; status: string; error?: string; memberThreadId: string }>;
      };
      return result.dispatches[0]?.status === "failed" ? result.dispatches[0] : undefined;
    }, "failed dispatch", 15_000);
    expect(failed.error).toBeTruthy();
    const leadTimeline = await waitFor(async () => {
      const page = await kernel!.rpc.dispatch("threads.timeline.get", { instanceId: INSTANCE, threadId: lead, afterSeq: 0, limit: 200 }) as {
        events: Array<{ kind: string; payload?: unknown }>;
      };
      return page.events.find((event) => event.kind === "message"
        && (event.payload as { metadata?: { speaker?: { dispatchId?: string } } })?.metadata?.speaker?.dispatchId === failed.id);
    }, "failure reverse delivery");
    expect((leadTimeline.payload as { text?: string })?.text).toContain("Task failed:");
    expect((leadTimeline.payload as { metadata?: { speaker?: { status?: string } } })?.metadata?.speaker?.status).toBe("failed");
    const members = await kernel!.rpc.dispatch("team.members.list", { instanceId: INSTANCE, leadThreadId: lead }) as { members: Array<{ label: string }> };
    expect(members.members.map((member) => member.label)).toContain("Broken Worker");
    const workerTimeline = await kernel!.rpc.dispatch("threads.timeline.get", {
      instanceId: INSTANCE, threadId: failed.memberThreadId, afterSeq: 0, limit: 100,
    }) as { events: Array<{ kind: string; payload?: { action?: string; turnStatus?: string; teamMember?: boolean } }> };
    const failedEvent = workerTimeline.events.find((event) => event.kind === "lifecycle"
      && event.payload?.action === "turn.settled" && event.payload?.turnStatus === "failed");
    expect(failedEvent?.payload?.teamMember).toBe(true);
  });

  test("turns.queue.cancel cancels a queued member turn, emits the frame, and delivers one idempotent reply", async () => {
    await boot();
    const lead = await createLead("Lead Queue");
    const leadTurnId = await sendTurn(lead, "RUN_TEAM_QUEUE_FLOW:Queue Worker", "lead-queue-1");
    await waitTurnTerminal(lead, leadTurnId);
    await waitFor(() => trace(join(root, "trace.jsonl")).some((entry) => entry.event === "worker-hold") ? true : undefined, "worker hold");
    const dispatches = await waitFor(async () => {
      const result = await kernel!.rpc.dispatch("team.dispatches.list", { instanceId: INSTANCE, leadThreadId: lead, limit: 10 }) as {
        dispatches: Array<{ id: string; memberThreadId: string; memberTurnId?: string; status: string; source: string }>;
      };
      return result.dispatches.length === 2 && result.dispatches.every((entry) => entry.memberTurnId) ? result.dispatches : undefined;
    }, "two queued dispatches");
    const worker = dispatches[0]!.memberThreadId;
    const queuedItem = await waitFor(async () => {
      const result = await kernel!.rpc.dispatch("turns.queue.list", { instanceId: INSTANCE, threadId: worker }) as {
        items: Array<{ id: string; turnId: string; status: string }>;
      };
      return result.items.find((item) => item.state === "queued") ?? undefined;
    }, "queued member turn");
    const queuedDispatch = dispatches.find((entry) => entry.memberTurnId === queuedItem.turnId)!;
    expect(queuedDispatch).toBeTruthy();
    expect(queuedDispatch.source).toBe("lead_tool");

    const events: RealtimeEvent[] = [];
    kernel!.rpcGateway.subscribe((event) => events.push(event));
    await kernel!.rpc.dispatch("turns.queue.cancel", { instanceId: INSTANCE, threadId: worker, queueItemId: queuedItem.id });
    await waitFor(() => events.some((event) => event.type === "thread.event"
      && (event as { threadId?: string }).threadId === worker
      && (event as { event?: { kind?: string; payload?: { action?: string } } }).event?.kind === "lifecycle"
      && (event as { event?: { payload?: { action?: string } } }).event?.payload?.action === "turn.queue.cancelled")
      ? true : undefined, "queue cancelled realtime frame");
    const stopped = await waitFor(async () => {
      const result = await kernel!.rpc.dispatch("team.dispatches.list", { instanceId: INSTANCE, leadThreadId: lead, limit: 10 }) as {
        dispatches: Array<{ id: string; status: string }>;
      };
      const entry = result.dispatches.find((item) => item.id === queuedDispatch.id);
      return entry?.status === "stopped" ? entry : undefined;
    }, "stopped queued dispatch");
    expect(stopped.status).toBe("stopped");

    const replies = async (): Promise<Array<{ text?: string; metadata?: { speaker?: { dispatchId?: string; status?: string } } }>> => {
      const page = await kernel!.rpc.dispatch("threads.timeline.get", {
        instanceId: INSTANCE, threadId: lead, afterSeq: 0, limit: 200,
      }) as { events: Array<{ kind: string; payload?: { text?: string; metadata?: { speaker?: { dispatchId?: string; status?: string } } } }> };
      return page.events
        .filter((event) => event.kind === "message" && event.payload?.metadata?.speaker?.dispatchId === queuedDispatch.id)
        .map((event) => event.payload!);
    };
    await waitFor(async () => (await replies()).length === 1 ? true : undefined, "one stopped reply");
    const reply = (await replies())[0]!;
    expect(reply.text).toContain("Task stopped:");
    expect(reply.metadata?.speaker?.status).toBe("stopped");

    // Repeated lists/read self-heal paths must never deliver the reply twice.
    await kernel!.rpc.dispatch("team.members.list", { instanceId: INSTANCE, leadThreadId: lead });
    await kernel!.rpc.dispatch("team.dispatches.list", { instanceId: INSTANCE, leadThreadId: lead, limit: 10 });
    await Bun.sleep(100);
    expect((await replies()).length).toBe(1);
  });

  test("startup sweep reconciles terminal member turns and returns one idempotent reply after restart", async () => {
    await boot({ scheduler: false });
    const lead = await createLead("Lead Restart");
    const created = await kernel!.rpc.dispatch("team.members.create", {
      instanceId: INSTANCE, leadThreadId: lead, label: "Restart Worker", agent: "mock",
    }) as { member: { memberThreadId: string } };
    const worker = created.member.memberThreadId;
    const dispatched = await kernel!.rpc.dispatch("team.members.dispatch", {
      instanceId: INSTANCE, leadThreadId: lead, memberThreadIds: [worker],
      text: "worker-task: restart sweep", requestId: "restart-1",
    }) as { dispatches: Array<{ id: string; memberTurnId: string; status: string }> };
    const dispatch = dispatched.dispatches[0]!;
    const db = routedDb();
    db.transaction((session: DbSession) => {
      session.run("UPDATE turns SET status = 'cancelled' WHERE id = ?", [dispatch.memberTurnId]);
      session.run("UPDATE work_items SET status = 'cancelled' WHERE turn_id = ?", [dispatch.memberTurnId]);
      session.run("UPDATE team_dispatches SET source = 'lead_tool' WHERE id = ?", [dispatch.id]);
    }, "immediate");
    const existingRoot = root;
    await kernel!.stop();
    kernel = undefined;

    await boot({ root: existingRoot });
    const stopped = await waitFor(async () => {
      const result = await kernel!.rpc.dispatch("team.dispatches.list", { instanceId: INSTANCE, leadThreadId: lead, limit: 10 }) as {
        dispatches: Array<{ id: string; status: string }>;
      };
      return result.dispatches.find((entry) => entry.id === dispatch.id)?.status === "stopped" ? true : undefined;
    }, "restart sweep stopped dispatch");
    expect(stopped).toBe(true);
    const replies = async (): Promise<number> => {
      const page = await kernel!.rpc.dispatch("threads.timeline.get", {
        instanceId: INSTANCE, threadId: lead, afterSeq: 0, limit: 200,
      }) as { events: Array<{ kind: string; payload?: { metadata?: { speaker?: { dispatchId?: string; status?: string } } } }> };
      return page.events.filter((event) => event.kind === "message"
        && event.payload?.metadata?.speaker?.dispatchId === dispatch.id
        && event.payload?.metadata?.speaker?.status === "stopped").length;
    };
    await waitFor(async () => (await replies()) === 1 ? true : undefined, "restart stopped reply");
    await kernel!.rpc.dispatch("team.members.list", { instanceId: INSTANCE, leadThreadId: lead });
    await kernel!.rpc.dispatch("team.dispatches.list", { instanceId: INSTANCE, leadThreadId: lead, limit: 10 });
    await Bun.sleep(100);
    expect(await replies()).toBe(1);
  });

  test("graceful stop cancels an active member dispatch and restart returns one idempotent reply", async () => {
    await boot();
    const lead = await createLead("Lead Graceful Stop");
    const leadTurnId = await sendTurn(lead, "RUN_TEAM_HOLD_FLOW:Graceful Worker", "lead-stop-1");
    await waitTurnTerminal(lead, leadTurnId);
    await waitFor(() => trace(join(root, "trace.jsonl")).some((entry) => entry.event === "worker-hold") ? true : undefined, "graceful worker hold");
    const dispatch = await waitFor(async () => {
      const result = await kernel!.rpc.dispatch("team.dispatches.list", { instanceId: INSTANCE, leadThreadId: lead, limit: 10 }) as {
        dispatches: Array<{ id: string; status: string; source: string }>;
      };
      return result.dispatches[0]?.source === "lead_tool" && result.dispatches[0]?.status === "running"
        ? result.dispatches[0] : undefined;
    }, "running lead_tool dispatch");
    const existingRoot = root;
    await kernel!.stop();
    kernel = undefined;

    await boot({ root: existingRoot });
    const replies = async (): Promise<number> => {
      const page = await kernel!.rpc.dispatch("threads.timeline.get", {
        instanceId: INSTANCE, threadId: lead, afterSeq: 0, limit: 200,
      }) as { events: Array<{ kind: string; payload?: { metadata?: { speaker?: { dispatchId?: string; status?: string } } } }> };
      return page.events.filter((event) => event.kind === "message"
        && event.payload?.metadata?.speaker?.dispatchId === dispatch.id
        && event.payload?.metadata?.speaker?.status === "stopped").length;
    };
    const stopped = await waitFor(async () => {
      const result = await kernel!.rpc.dispatch("team.dispatches.list", { instanceId: INSTANCE, leadThreadId: lead, limit: 10 }) as {
        dispatches: Array<{ id: string; status: string }>;
      };
      return result.dispatches.find((entry) => entry.id === dispatch.id)?.status === "stopped" ? true : undefined;
    }, "graceful stop dispatch stopped");
    expect(stopped).toBe(true);
    await waitFor(async () => (await replies()) === 1 ? true : undefined, "graceful stop stopped reply");
    await kernel!.rpc.dispatch("team.members.list", { instanceId: INSTANCE, leadThreadId: lead });
    await Bun.sleep(100);
    expect(await replies()).toBe(1);
  });

  test("listDispatches and read_member self-heal terminal member turns from the database", async () => {
    await boot();
    const lead = await createLead("Lead Heal");
    const firstWorker = await kernel!.rpc.dispatch("team.members.create", {
      instanceId: INSTANCE, leadThreadId: lead, label: "Heal One", agent: "mock",
    }) as { member: { memberThreadId: string } };
    const firstDispatch = await kernel!.rpc.dispatch("team.members.dispatch", {
      instanceId: INSTANCE, leadThreadId: lead, memberThreadIds: [firstWorker.member.memberThreadId],
      text: "worker-task: HOLD_WORKER heal one", requestId: "heal-1",
    }) as { dispatches: Array<{ id: string; memberTurnId: string }> };
    await waitFor(() => trace(join(root, "trace.jsonl")).some((entry) => entry.event === "worker-hold" && String(entry.text).includes("heal one")) ? true : undefined, "first hold");
    const firstTurn = firstDispatch.dispatches[0]!;
    const db = routedDb();
    db.transaction((session: DbSession) => {
      session.run("UPDATE turns SET status = 'cancelled' WHERE id = ?", [firstTurn.memberTurnId]);
      session.run("UPDATE work_items SET status = 'cancelled' WHERE turn_id = ?", [firstTurn.memberTurnId]);
    }, "immediate");
    const listed = await kernel!.rpc.dispatch("team.dispatches.list", { instanceId: INSTANCE, leadThreadId: lead, limit: 10 }) as {
      dispatches: Array<{ id: string; status: string }>;
    };
    expect(listed.dispatches.find((entry) => entry.id === firstTurn.id)?.status).toBe("stopped");

    const secondWorker = await kernel!.rpc.dispatch("team.members.create", {
      instanceId: INSTANCE, leadThreadId: lead, label: "Heal Two", agent: "mock",
    }) as { member: { memberThreadId: string } };
    const secondDispatch = await kernel!.rpc.dispatch("team.members.dispatch", {
      instanceId: INSTANCE, leadThreadId: lead, memberThreadIds: [secondWorker.member.memberThreadId],
      text: "worker-task: HOLD_WORKER heal two", requestId: "heal-2",
    }) as { dispatches: Array<{ id: string; memberTurnId: string }> };
    await waitFor(() => trace(join(root, "trace.jsonl")).some((entry) => entry.event === "worker-hold" && String(entry.text).includes("heal two")) ? true : undefined, "second hold");
    const secondTurn = secondDispatch.dispatches[0]!;
    db.transaction((session: DbSession) => {
      session.run("UPDATE turns SET status = 'cancelled' WHERE id = ?", [secondTurn.memberTurnId]);
      session.run("UPDATE work_items SET status = 'cancelled' WHERE turn_id = ?", [secondTurn.memberTurnId]);
    }, "immediate");
    const readTurnId = await sendTurn(lead, `READ_TEAM_MEMBER:${secondWorker.member.memberThreadId}`, "lead-read-heal");
    await waitTurnTerminal(lead, readTurnId);
    const readEntry = await waitFor(() => trace(join(root, "trace.jsonl")).find((entry) => entry.event === "team-tool"
      && entry.label === "read-heal" && entry.tool === "read_member")
      ?? undefined, "read_member self-heal");
    const readResult = readEntry.result as { json?: { dispatches?: Array<{ id?: string; status?: string }> } };
    expect(readResult.json?.dispatches?.find((entry) => entry.id === secondTurn.id)?.status).toBe("stopped");
    const healed = await kernel!.rpc.dispatch("team.dispatches.list", { instanceId: INSTANCE, leadThreadId: lead, limit: 10 }) as {
      dispatches: Array<{ id: string; status: string }>;
    };
    expect(healed.dispatches.find((entry) => entry.id === secondTurn.id)?.status).toBe("stopped");
  });

  test("detach with stopActiveTurn cancels active and queued member team turns", async () => {
    await boot();
    const lead = await createLead("Lead Detach Queue");
    const created = await kernel!.rpc.dispatch("team.members.create", {
      instanceId: INSTANCE, leadThreadId: lead, label: "Queued Worker", agent: "mock",
    }) as { member: { memberThreadId: string } };
    const worker = created.member.memberThreadId;
    const first = await kernel!.rpc.dispatch("team.members.dispatch", {
      instanceId: INSTANCE, leadThreadId: lead, memberThreadIds: [worker],
      text: "worker-task: HOLD_WORKER first", requestId: "detach-1",
    }) as { dispatches: Array<{ id: string; memberTurnId: string }> };
    const second = await kernel!.rpc.dispatch("team.members.dispatch", {
      instanceId: INSTANCE, leadThreadId: lead, memberThreadIds: [worker],
      text: "worker-task: HOLD_WORKER second", requestId: "detach-2",
    }) as { dispatches: Array<{ id: string; memberTurnId: string }> };
    const firstTurn = first.dispatches[0]!;
    const secondTurn = second.dispatches[0]!;
    await waitFor(() => trace(join(root, "trace.jsonl")).some((entry) => entry.event === "worker-hold" && String(entry.text).includes("first")) ? true : undefined, "first hold");
    const queued = await waitFor(async () => {
      const result = await kernel!.rpc.dispatch("turns.queue.list", { instanceId: INSTANCE, threadId: worker }) as {
        items: Array<{ id: string; turnId: string; status: string }>;
      };
      return result.items.find((item) => item.turnId === secondTurn.memberTurnId && item.state === "queued") ?? undefined;
    }, "queued second turn");

    const detached = await kernel!.rpc.dispatch("team.members.detach", {
      instanceId: INSTANCE, leadThreadId: lead, memberThreadId: worker, stopActiveTurn: true,
    }) as { detached: boolean; stoppedTurnId?: string };
    expect(detached.detached).toBe(true);
    expect(detached.stoppedTurnId).toBe(firstTurn.memberTurnId);
    await waitTurnTerminal(worker, firstTurn.memberTurnId);
    await waitTurnTerminal(worker, secondTurn.memberTurnId);
    const queueAfter = await kernel!.rpc.dispatch("turns.queue.list", { instanceId: INSTANCE, threadId: worker }) as { items: unknown[] };
    expect(queueAfter.items).toEqual([]);
    const dispatches = await waitFor(async () => {
      const result = await kernel!.rpc.dispatch("team.dispatches.list", { instanceId: INSTANCE, leadThreadId: lead, limit: 10 }) as {
        dispatches: Array<{ id: string; status: string }>;
      };
      const byId = new Map(result.dispatches.map((entry) => [entry.id, entry.status]));
      return byId.get(firstTurn.id) === "stopped" && byId.get(secondTurn.id) === "stopped" ? result.dispatches : undefined;
    }, "both detached dispatches stopped");
    expect(dispatches.filter((entry) => entry.id === firstTurn.id || entry.id === secondTurn.id).map((entry) => entry.status)).toEqual(["stopped", "stopped"]);
    await Bun.sleep(150);
    const prompts = trace(join(root, "trace.jsonl")).filter((entry) => entry.event === "prompt");
    expect(prompts.some((entry) => String(entry.text).includes("second"))).toBe(false);
    expect(queued.state).toBe("queued");
  });

  test("deleting a member thread cascades team_members but preserves dispatch history", async () => {
    await boot({ scheduler: false });
    const lead = await createLead("Lead Delete Cascade");
    const first = await kernel!.rpc.dispatch("team.members.create", {
      instanceId: INSTANCE, leadThreadId: lead, label: "Deleted Worker", agent: "mock",
    }) as { member: { memberThreadId: string } };
    const firstThread = await kernel!.rpc.dispatch("threads.get", { instanceId: INSTANCE, threadId: first.member.memberThreadId }) as {
      thread: { id: string; revision: number };
    };
    await kernel!.rpc.dispatch("threads.delete", {
      instanceId: INSTANCE, threadId: first.member.memberThreadId, mode: "delete", expectedRevision: firstThread.thread.revision,
    });
    const afterDelete = await kernel!.rpc.dispatch("team.members.list", { instanceId: INSTANCE, leadThreadId: lead }) as {
      members: Array<{ memberThreadId: string }>;
    };
    expect(afterDelete.members.map((member) => member.memberThreadId)).not.toContain(first.member.memberThreadId);
    expect(afterDelete.members).toEqual([]);

    const second = await kernel!.rpc.dispatch("team.members.create", {
      instanceId: INSTANCE, leadThreadId: lead, label: "History Worker", agent: "mock",
    }) as { member: { memberThreadId: string } };
    const dispatched = await kernel!.rpc.dispatch("team.members.dispatch", {
      instanceId: INSTANCE, leadThreadId: lead, memberThreadIds: [second.member.memberThreadId],
      text: "worker-task: history", requestId: "history-1",
    }) as { dispatches: Array<{ id: string; memberTurnId: string }> };
    const dispatch = dispatched.dispatches[0]!;
    await kernel!.rpc.dispatch("turns.cancel", { instanceId: INSTANCE, threadId: second.member.memberThreadId, runId: dispatch.memberTurnId });
    const secondThread = await kernel!.rpc.dispatch("threads.get", { instanceId: INSTANCE, threadId: second.member.memberThreadId }) as {
      thread: { id: string; revision: number };
    };
    await kernel!.rpc.dispatch("threads.delete", {
      instanceId: INSTANCE, threadId: second.member.memberThreadId, mode: "delete", expectedRevision: secondThread.thread.revision,
    });
    const afterSecondDelete = await kernel!.rpc.dispatch("team.members.list", { instanceId: INSTANCE, leadThreadId: lead }) as {
      members: Array<{ memberThreadId: string }>;
      dispatches: Array<{ id: string; memberThreadId: string }>;
    };
    expect(afterSecondDelete.members).toEqual([]);
    expect(afterSecondDelete.dispatches.find((entry) => entry.id === dispatch.id)?.memberThreadId).toBe(second.member.memberThreadId);
  });

  test("directed turns fall back to the thread switchTarget model and effort", async () => {
    await boot();
    const partner = await createLead("Model Partner", "session");
    await kernel!.rpc.dispatch("threads.switch.set", {
      instanceId: INSTANCE, threadId: partner,
      target: { agent: "mock", model: "mock-model", effort: "high" },
    });
    const lead = await createLead("Lead Model");
    await kernel!.rpc.dispatch("team.members.attach", {
      instanceId: INSTANCE, leadThreadId: lead, memberThreadId: partner,
    });
    const dispatched = await kernel!.rpc.dispatch("team.members.dispatch", {
      instanceId: INSTANCE, leadThreadId: lead, memberThreadIds: [partner],
      text: "partner-task: model fallback", requestId: "model-1",
    }) as { dispatches: Array<{ id: string; memberTurnId: string }> };
    const turnId = dispatched.dispatches[0]!.memberTurnId;
    await waitTurnTerminal(partner, turnId);
    const entries = trace(join(root, "trace.jsonl"));
    expect(entries.find((entry) => entry.event === "prompt" && String(entry.text).includes("partner-task: model fallback"))).toBeTruthy();
    expect(entries.some((entry) => entry.event === "session/set_model" && entry.modelId === "mock-model")).toBe(true);
    expect(entries.some((entry) => entry.event === "session/set_config_option" && entry.configId === "effort" && entry.value === "high")).toBe(true);
  });

  test("member threads cannot recurse into child teams or receive team MCP tools", async () => {
    await boot();
    const lead = await createLead("Lead Recursion");
    const created = await kernel!.rpc.dispatch("team.members.create", {
      instanceId: INSTANCE, leadThreadId: lead, label: "Member Worker", agent: "mock",
    }) as { member: { memberThreadId: string } };
    const worker = created.member.memberThreadId;
    const workerTurn = await sendTurn(worker, "RUN_TEAM_FLOW:Grandchild Worker", "worker-recursion-1");
    await waitTurnTerminal(worker, workerTurn);
    const entries = trace(join(root, "trace.jsonl"));
    const workerPrompt = entries.find((entry) => entry.event === "prompt" && String(entry.text).includes("RUN_TEAM_FLOW:Grandchild"));
    expect(workerPrompt).toBeTruthy();
    expect(Array.isArray(workerPrompt?.mcpServers)
      ? (workerPrompt!.mcpServers as Array<{ name?: string }>).some((server) => server?.name === "team")
      : false).toBe(false);
    expect(entries.some((entry) => entry.event === "team-tool" && entry.tool === "list_members" && entry.ok === false)
      || entries.some((entry) => entry.event === "team-tool" && entry.tool === "create_worker" && entry.ok === false)).toBe(true);
    const childMembers = await kernel!.rpc.dispatch("team.members.list", { instanceId: INSTANCE, leadThreadId: worker }) as {
      members: unknown[];
      dispatches: unknown[];
    };
    expect(childMembers.members).toEqual([]);
    expect(childMembers.dispatches).toEqual([]);
  });

  test("threadInternal settlement marker and team-internal hidden list filter remain intact", async () => {
    await boot();
    const hidden = await createLead("Hidden Internal", "session");
    const db = routedDb();
    db.transaction((session: DbSession) => session.run("UPDATE threads SET usage = 'team-internal' WHERE id = ?", [hidden]), "immediate");
    const hiddenTurn = await sendTurn(hidden, "hello hidden", "hidden-1");
    await waitTurnTerminal(hidden, hiddenTurn);
    const timeline = await kernel!.rpc.dispatch("threads.timeline.get", {
      instanceId: INSTANCE, threadId: hidden, afterSeq: 0, limit: 100,
    }) as { events: Array<{ kind: string; payload?: { threadInternal?: boolean } }> };
    const settled = timeline.events.find((event) => event.kind === "lifecycle"
      && (event.payload as { action?: string })?.action === "turn.settled");
    expect(settled?.payload?.threadInternal).toBe(true);
    expect((settled?.payload as { teamMember?: boolean })?.teamMember).toBeUndefined();
    const visible = await kernel!.rpc.dispatch("threads.list", { instanceId: INSTANCE, limit: 100 }) as {
      items: Array<{ id: string; usage?: string }>;
    };
    expect(visible.items.map((thread) => thread.id)).not.toContain(hidden);
    const internalList = await kernel!.rpc.dispatch("threads.list", { instanceId: INSTANCE, limit: 100, usage: "team-internal" }) as {
      items: Array<{ id: string }>;
    };
    expect(internalList.items.map((thread) => thread.id)).toContain(hidden);
  });

  test("terminal lead_tool dispatches retry missing replies after restart and read self-heal without duplicates", async () => {
    await boot({ scheduler: false });
    const lead = await createLead("Lead Reply Retry");
    const created = await kernel!.rpc.dispatch("team.members.create", {
      instanceId: INSTANCE, leadThreadId: lead, label: "Retry Worker", agent: "mock",
    }) as { member: { memberThreadId: string } };
    const worker = created.member.memberThreadId;
    const dispatched = await kernel!.rpc.dispatch("team.members.dispatch", {
      instanceId: INSTANCE, leadThreadId: lead, memberThreadIds: [worker],
      text: "worker-task: reply retry", requestId: "reply-retry-1",
    }) as { dispatches: Array<{ id: string; memberTurnId: string }> };
    const dispatch = dispatched.dispatches[0]!;
    const initialDb = routedDb();
    initialDb.transaction((session: DbSession) => {
      session.run("UPDATE turns SET status = 'completed' WHERE id = ?", [dispatch.memberTurnId]);
      session.run("UPDATE work_items SET status = 'completed' WHERE turn_id = ?", [dispatch.memberTurnId]);
      session.run("UPDATE team_dispatches SET source = 'lead_tool', status = 'completed', result_summary = 'crash recovered reply', reply_delivered_at = NULL WHERE id = ?", [dispatch.id]);
    }, "immediate");
    const existingRoot = root;
    await kernel!.stop();
    kernel = undefined;

    await boot({ root: existingRoot });
    const db = routedDb();
    const replies = async (): Promise<Array<{ text?: string; metadata?: { speaker?: { dispatchId?: string; status?: string } } }>> => {
      const page = await kernel!.rpc.dispatch("threads.timeline.get", {
        instanceId: INSTANCE, threadId: lead, afterSeq: 0, limit: 200,
      }) as { events: Array<{ kind: string; payload?: { text?: string; metadata?: { speaker?: { dispatchId?: string; status?: string } } } }> };
      return page.events.filter((event) => event.kind === "message"
        && event.payload?.metadata?.speaker?.dispatchId === dispatch.id)
        .map((event) => event.payload!);
    };
    await waitFor(async () => (await replies()).length === 1 ? true : undefined, "terminal reply retried after restart");
    expect((await replies())[0]?.text).toContain("crash recovered reply");
    expect((await replies())[0]?.metadata?.speaker?.status).toBe("completed");
    const deliveredAt = (): string | null | undefined => db.transaction((session: DbSession) => session.get<{ reply_delivered_at: string | null }>(
      "SELECT reply_delivered_at FROM team_dispatches WHERE id = ?", [dispatch.id],
    )?.reply_delivered_at, "deferred");
    await waitFor(() => deliveredAt() ? true : undefined, "terminal reply delivered timestamp");

    // Simulate a crash after delivery but before reply_delivered_at was stored,
    // then a transient delivery failure during read-time self-heal.
    const port = (kernel as unknown as {
      threads?: { directedDelivery?: { deliver: (input: DirectedDeliveryInput) => Promise<DirectedDeliveryResult> } };
    }).threads?.directedDelivery;
    expect(port).toBeTruthy();
    const originalDeliver = port!.deliver.bind(port);
    let failures = 1;
    port!.deliver = async (input) => {
      if (failures > 0) {
        failures -= 1;
        throw new Error("simulated reply delivery failure");
      }
      return originalDeliver(input);
    };
    try {
      db.transaction((session: DbSession) => session.run(
        "UPDATE team_dispatches SET reply_delivered_at = NULL WHERE id = ?", [dispatch.id],
      ), "immediate");
      await kernel!.rpc.dispatch("team.dispatches.list", { instanceId: INSTANCE, leadThreadId: lead, limit: 10 });
      await Bun.sleep(80);
      expect((await replies()).length).toBe(1);
      expect(deliveredAt()).toBeNull();
      await kernel!.rpc.dispatch("team.dispatches.list", { instanceId: INSTANCE, leadThreadId: lead, limit: 10 });
      await waitFor(() => deliveredAt() ? true : undefined, "self-heal reply delivered timestamp");
      expect((await replies()).length).toBe(1);
      await kernel!.rpc.dispatch("team.members.list", { instanceId: INSTANCE, leadThreadId: lead });
      await kernel!.rpc.dispatch("team.dispatches.list", { instanceId: INSTANCE, leadThreadId: lead, limit: 10 });
      await Bun.sleep(80);
      expect((await replies()).length).toBe(1);
    } finally {
      port!.deliver = originalDeliver;
    }
  });

  test("detach with stopActiveTurn also cancels an active direct turn on the member thread", async () => {
    await boot();
    const lead = await createLead("Lead Direct Detach");
    const created = await kernel!.rpc.dispatch("team.members.create", {
      instanceId: INSTANCE, leadThreadId: lead, label: "Direct Worker", agent: "mock",
    }) as { member: { memberThreadId: string } };
    const worker = created.member.memberThreadId;
    const directTurnId = await sendTurn(worker, "HOLD_WORKER direct user turn", "detach-direct-1");
    await waitFor(() => trace(join(root, "trace.jsonl")).some((entry) => entry.event === "worker-hold"
      && String(entry.text).includes("direct user turn")) ? true : undefined, "direct worker hold");
    const detached = await kernel!.rpc.dispatch("team.members.detach", {
      instanceId: INSTANCE, leadThreadId: lead, memberThreadId: worker, stopActiveTurn: true,
    }) as { detached: boolean; stoppedTurnId?: string };
    expect(detached.detached).toBe(true);
    expect(detached.stoppedTurnId).toBe(directTurnId);
    const db = routedDb();
    await waitFor(() => {
      const status = db.transaction((session: DbSession) => session.get<{ status: string }>(
        "SELECT status FROM turns WHERE id = ?", [directTurnId],
      )?.status, "deferred");
      return status === "cancelled" ? true : undefined;
    }, "direct turn cancelled");
    const thread = await kernel!.rpc.dispatch("threads.get", { instanceId: INSTANCE, threadId: worker }) as {
      thread: { id: string; archived?: boolean };
    };
    expect(thread.thread.id).toBe(worker);
    expect(thread.thread.archived).not.toBe(true);
    const members = await kernel!.rpc.dispatch("team.members.list", { instanceId: INSTANCE, leadThreadId: lead }) as { members: unknown[] };
    expect(members.members).toEqual([]);
  });

  test("turns.queue.cancel succeeds when a settlement listener throws", async () => {
    await boot({ scheduler: false });
    const lead = await createLead("Lead Cancel Catch");
    const turnId = await sendTurn(lead, "queued cancel listener failure", "cancel-listener-1");
    const db = routedDb();
    const queued = db.transaction((session: DbSession) => session.get<{ id: string }>(
      "SELECT id FROM work_items WHERE turn_id = ? ORDER BY created_at, id LIMIT 1", [turnId],
    ), "deferred");
    expect(queued).toBeTruthy();
    let listenerCalled = false;
    const dispose = kernel!.on("thread/work-item.settled", () => {
      listenerCalled = true;
      throw new Error("settlement listener failure");
    });
    try {
      const result = await kernel!.rpc.dispatch("turns.queue.cancel", {
        instanceId: INSTANCE, threadId: lead, queueItemId: queued!.id,
      }) as { ok: boolean };
      expect(result.ok).toBe(true);
      expect(listenerCalled).toBe(true);
    } finally {
      dispose();
    }
    const statuses = db.transaction((session: DbSession) => ({
      workItem: session.get<{ status: string }>("SELECT status FROM work_items WHERE id = ?", [queued!.id])?.status,
      turn: session.get<{ status: string }>("SELECT status FROM turns WHERE id = ?", [turnId])?.status,
    }), "deferred");
    expect(statuses.workItem).toBe("cancelled");
    expect(statuses.turn).toBe("cancelled");
  });

  test("restricted sessions never receive the team MCP endpoint", async () => {
    await boot({ permissionMode: "approve-reads" });
    const lead = await createLead("Restricted Lead");
    const leadTurnId = await sendTurn(lead, "RUN_TEAM_FLOW:Denied Worker", "lead-restricted-1");
    await waitTurnTerminal(lead, leadTurnId);
    const entries = trace(join(root, "trace.jsonl"));
    const leadPrompt = entries.find((entry) => entry.event === "prompt" && String(entry.text).includes("RUN_TEAM_FLOW"));
    expect(leadPrompt).toBeTruthy();
    expect(Array.isArray(leadPrompt?.mcpServers) ? (leadPrompt!.mcpServers as Array<{ name?: string }>).some((server) => server?.name === "team") : false).toBe(false);
    const members = await kernel!.rpc.dispatch("team.members.list", { instanceId: INSTANCE, leadThreadId: lead }) as { members: unknown[] };
    expect(members.members).toEqual([]);
  });

  test("lists built-in roles and keeps them immutable", async () => {
    await boot({ scheduler: false });
    const listed = await kernel!.rpc.dispatch("team.templates.list", { instanceId: INSTANCE }) as {
      roles: Array<{ id: string; name: string; description: string; prompt: string; readOnly: boolean; builtin: boolean }>;
      presets: unknown[];
    };
    expect(listed.presets).toEqual([]);
    expect(listed.roles.map((role) => role.id)).toEqual([
      "developer", "reviewer", "tester", "designer", "researcher",
    ]);
    for (const role of listed.roles) {
      expect(role.builtin).toBe(true);
      expect(role.description.length).toBeGreaterThan(10);
      expect(role.prompt.length).toBeGreaterThanOrEqual(250);
      expect(role.prompt.length).toBeLessThanOrEqual(700);
    }
    expect(listed.roles.filter((role) => role.readOnly).map((role) => role.id)).toEqual(["reviewer", "researcher"]);

    await expect(kernel!.rpc.dispatch("team.templates.mutate", {
      instanceId: INSTANCE, kind: "role", id: "developer", name: "Changed",
      prompt: "Changed prompt", readOnly: false,
    })).rejects.toMatchObject({ code: "team-role-builtin-immutable" });
    await expect(kernel!.rpc.dispatch("team.templates.remove", {
      instanceId: INSTANCE, kind: "role", id: "reviewer",
    })).rejects.toMatchObject({ code: "team-role-builtin-immutable" });
    const unchanged = await kernel!.rpc.dispatch("team.templates.list", { instanceId: INSTANCE }) as {
      roles: Array<{ id: string; name: string; prompt: string }>;
    };
    expect(unchanged.roles.find((role) => role.id === "developer")).toMatchObject({
      name: "Developer", prompt: listed.roles[0]!.prompt,
    });
  });

  test("custom role templates support CRUD, name conflicts, and durable member snapshots", async () => {
    await boot({ scheduler: false });
    const lead = await createLead("Lead Roles");
    const created = await kernel!.rpc.dispatch("team.templates.mutate", {
      instanceId: INSTANCE, kind: "role", name: "Security reviewer", description: "Checks risk",
      prompt: "Review every change for concrete security defects and cite evidence.", readOnly: true,
      defaultAgent: "mock", defaultModel: "role-model", defaultEffort: "high",
    }) as { role: { id: string; name: string; builtin: boolean; readOnly: boolean; defaultAgent?: string } };
    expect(created.role.id).toMatch(/^trpl_/);
    expect(created.role).toMatchObject({
      name: "Security reviewer", builtin: false, readOnly: true, defaultAgent: "mock",
    });

    await expect(kernel!.rpc.dispatch("team.templates.mutate", {
      instanceId: INSTANCE, kind: "role", name: "Reviewer", prompt: "Conflict", readOnly: true,
    })).rejects.toMatchObject({ code: "team-role-name-conflict" });
    await expect(kernel!.rpc.dispatch("team.templates.mutate", {
      instanceId: INSTANCE, kind: "role", name: "security reviewer", prompt: "Duplicate", readOnly: false,
    })).rejects.toMatchObject({ code: "team-role-name-conflict" });
    await expect(kernel!.rpc.dispatch("team.templates.mutate", {
      instanceId: INSTANCE, kind: "role", id: "trpl_missing", name: "Missing", prompt: "Missing", readOnly: false,
    })).rejects.toMatchObject({ code: "team-role-template-not-found" });

    const updated = await kernel!.rpc.dispatch("team.templates.mutate", {
      instanceId: INSTANCE, kind: "role", id: created.role.id, name: "Application security",
      description: "Updated", prompt: "Inspect input validation and secrets handling with concrete line references.",
      readOnly: true, defaultAgent: "mock", defaultModel: "role-model-2", defaultEffort: "low",
    }) as { role: { id: string; name: string; defaultModel?: string; defaultEffort?: string } };
    expect(updated.role.name).toBe("Application security");
    expect(updated.role.defaultModel).toBe("role-model-2");
    expect(updated.role.defaultEffort).toBe("low");

    const worker = await kernel!.rpc.dispatch("team.members.create", {
      instanceId: INSTANCE, leadThreadId: lead, label: "Sec", roleTemplateId: created.role.id,
    }) as {
      member: { id: string; memberThreadId: string; roleTemplateId?: string; roleName?: string; readOnly?: boolean };
      thread: { id: string; title?: string };
    };
    expect(worker.member).toMatchObject({
      roleTemplateId: created.role.id, roleName: "Application security", readOnly: true,
    });
    const db = routedDb();
    const profile = memberProfileColumns(db, worker.member.id);
    expect(profile).toEqual({ agent: "mock", model: "role-model-2", effort: "low" });

    const removed = await kernel!.rpc.dispatch("team.templates.remove", {
      instanceId: INSTANCE, kind: "role", id: created.role.id,
    }) as { removed: boolean };
    expect(removed.removed).toBe(true);
    const removedAgain = await kernel!.rpc.dispatch("team.templates.remove", {
      instanceId: INSTANCE, kind: "role", id: created.role.id,
    }) as { removed: boolean };
    expect(removedAgain.removed).toBe(false);
    const listed = await kernel!.rpc.dispatch("team.members.list", {
      instanceId: INSTANCE, leadThreadId: lead,
    }) as { members: Array<{ memberThreadId: string; roleTemplateId?: string; roleName?: string; readOnly?: boolean }> };
    expect(listed.members.find((member) => member.memberThreadId === worker.thread.id)).toMatchObject({
      roleTemplateId: created.role.id, roleName: "Application security", readOnly: true,
    });
    const snapshot = db.transaction((session) => session.get<{ role_name: string | null; role_prompt: string | null; role_read_only: number }>(
      "SELECT role_name, role_prompt, role_read_only FROM team_members WHERE id = ?", [worker.member.id],
    ), "deferred");
    expect(snapshot?.role_name).toBe("Application security");
    expect(snapshot?.role_prompt).toBe("Inspect input validation and secrets handling with concrete line references.");
    expect(snapshot?.role_read_only).toBe(1);
  });

  test("team presets snapshot resolved slots, reject duplicate names, and honor limits", async () => {
    await boot({ scheduler: false });
    const created = await kernel!.rpc.dispatch("team.templates.mutate", {
      instanceId: INSTANCE, kind: "preset", name: "Release team", description: "Ship safely",
      slots: [
        { label: "Dev", roleTemplateId: "developer", agent: "mock", model: "m1", effort: "high" },
        { roleName: "Inline review", rolePrompt: "Review the release notes.", readOnly: true },
      ],
    }) as { preset: { id: string; name: string; slots: Array<Record<string, unknown>> } };
    expect(created.preset.id).toMatch(/^tprs_/);
    expect(created.preset.slots).toHaveLength(2);
    expect(created.preset.slots[0]).toMatchObject({
      label: "Dev", roleTemplateId: "developer", roleName: "Developer",
      rolePrompt: expect.stringContaining("Read the relevant code"), readOnly: false,
      agent: "mock", model: "m1", effort: "high",
    });
    expect(created.preset.slots[1]).toMatchObject({
      roleName: "Inline review", rolePrompt: "Review the release notes.", readOnly: true,
    });
    expect(created.preset.slots[1]?.roleTemplateId).toBeUndefined();

    await expect(kernel!.rpc.dispatch("team.templates.mutate", {
      instanceId: INSTANCE, kind: "preset", name: "release team",
      slots: [{ roleTemplateId: "reviewer" }],
    })).rejects.toMatchObject({ code: "team-preset-invalid" });
    await expect(kernel!.rpc.dispatch("team.templates.mutate", {
      instanceId: INSTANCE, kind: "preset", name: "Broken",
      slots: [{ roleTemplateId: "trpl_missing" }],
    })).rejects.toMatchObject({ code: "team-role-template-not-found" });

    const updated = await kernel!.rpc.dispatch("team.templates.mutate", {
      instanceId: INSTANCE, kind: "preset", id: created.preset.id, name: "Release team v2",
      description: "Updated", slots: [{ roleTemplateId: "tester" }],
    }) as { preset: { id: string; name: string; slots: Array<Record<string, unknown>> } };
    expect(updated.preset.name).toBe("Release team v2");
    expect(updated.preset.slots[0]).toMatchObject({ roleTemplateId: "tester", roleName: "Tester", readOnly: false });

    const db = routedDb();
    db.transaction((session) => {
      const timestamp = "2026-01-01T00:00:00.000Z";
      for (let index = 0; index < 200; index += 1) {
        session.run(
          `INSERT INTO team_presets(id, name, description, slots_json, created_at, updated_at)
           VALUES (?, ?, '', '[]', ?, ?)`,
          [`tprs_fill_${index}`, `Preset fill ${index}`, timestamp, timestamp],
        );
      }
    }, "immediate");
    await expect(kernel!.rpc.dispatch("team.templates.mutate", {
      instanceId: INSTANCE, kind: "preset", name: "Over limit", slots: [{ roleTemplateId: "developer" }],
    })).rejects.toMatchObject({ code: "team-preset-limit" });

    const removed = await kernel!.rpc.dispatch("team.templates.remove", {
      instanceId: INSTANCE, kind: "preset", id: created.preset.id,
    }) as { removed: boolean };
    expect(removed.removed).toBe(true);
  });

  test("team templates enforce the 200 custom role limit", async () => {
    await boot({ scheduler: false });
    const db = routedDb();
    db.transaction((session) => {
      const timestamp = "2026-01-01T00:00:00.000Z";
      for (let index = 0; index < 200; index += 1) {
        session.run(
          `INSERT INTO team_role_templates(
             id, name, description, prompt, read_only, default_agent, default_model, default_effort, created_at, updated_at
           ) VALUES (?, ?, '', 'Prompt', 0, NULL, NULL, NULL, ?, ?)`,
          [`trpl_fill_${index}`, `Role fill ${index}`, timestamp, timestamp],
        );
      }
    }, "immediate");
    await expect(kernel!.rpc.dispatch("team.templates.mutate", {
      instanceId: INSTANCE, kind: "role", name: "Over limit", prompt: "Prompt", readOnly: false,
    })).rejects.toMatchObject({ code: "team-role-limit" });
  });

  test("create and attach persist role snapshots and requestId replay never creates a second thread", async () => {
    await boot({ scheduler: false });
    const lead = await createLead("Lead Idempotent");
    const worker = await kernel!.rpc.dispatch("team.members.create", {
      instanceId: INSTANCE, leadThreadId: lead, label: "Builder", agent: "mock",
      model: "worker-model", effort: "medium", roleTemplateId: "developer", requestId: "worker-request-1",
    }) as {
      member: { id: string; memberThreadId: string; label: string; roleTemplateId?: string; roleName?: string; readOnly?: boolean };
      thread: { id: string; title?: string };
    };
    expect(worker.member).toMatchObject({
      label: "Builder", roleTemplateId: "developer", roleName: "Developer", readOnly: false,
    });
    expect(worker.thread.title).toBe("Builder");
    const db = routedDb();
    const profile = memberProfileColumns(db, worker.member.id);
    expect(profile).toEqual({ name: "Builder", agent: "mock", model: "worker-model", effort: "medium" });

    const countsBefore = db.transaction((session) => ({
      threads: session.get<{ count: number }>("SELECT COUNT(*) AS count FROM threads")!.count,
      members: session.get<{ count: number }>("SELECT COUNT(*) AS count FROM team_members")!.count,
    }), "deferred");
    const replayed = await kernel!.rpc.dispatch("team.members.create", {
      instanceId: INSTANCE, leadThreadId: lead, label: "Builder", agent: "mock",
      model: "worker-model", effort: "medium", roleTemplateId: "developer", requestId: "worker-request-1",
    }) as { member: { id: string; memberThreadId: string }; thread: { id: string } };
    expect(replayed.member.id).toBe(worker.member.id);
    expect(replayed.thread.id).toBe(worker.thread.id);
    const countsAfter = db.transaction((session) => ({
      threads: session.get<{ count: number }>("SELECT COUNT(*) AS count FROM threads")!.count,
      members: session.get<{ count: number }>("SELECT COUNT(*) AS count FROM team_members")!.count,
    }), "deferred");
    expect(countsAfter).toEqual(countsBefore);

    const partner = await kernel!.rpc.dispatch("threads.create", {
      instanceId: INSTANCE, kind: "session", agent: "mock", workspace: "home", title: "Partner Thread",
    }) as { thread: { id: string } };
    const attached = await kernel!.rpc.dispatch("team.members.attach", {
      instanceId: INSTANCE, leadThreadId: lead, memberThreadId: partner.thread.id,
      label: "Partner", roleTemplateId: "reviewer",
    }) as { member: { id: string; roleTemplateId?: string; roleName?: string; readOnly?: boolean }; alreadyMember: boolean };
    expect(attached.alreadyMember).toBe(false);
    expect(attached.member).toMatchObject({
      roleTemplateId: "reviewer", roleName: "Reviewer", readOnly: true,
    });
    const attachedAgain = await kernel!.rpc.dispatch("team.members.attach", {
      instanceId: INSTANCE, leadThreadId: lead, memberThreadId: partner.thread.id,
    }) as { member: { id: string; roleName?: string }; alreadyMember: boolean };
    expect(attachedAgain.alreadyMember).toBe(true);
    expect(attachedAgain.member).toMatchObject({ id: attached.member.id, roleName: "Reviewer" });
  });

  test("preset slots snapshot role defaults and survive source template edit and delete", async () => {
    await boot({ scheduler: false });
    const lead = await createLead("Lead Preset Snapshot");
    const createdRole = await kernel!.rpc.dispatch("team.templates.mutate", {
      instanceId: INSTANCE, kind: "role", name: "Preset Role", description: "Preset snapshot role",
      prompt: "Original preset role prompt.", readOnly: true,
      defaultAgent: "mock", defaultModel: "preset-model", defaultEffort: "high",
    }) as { role: { id: string } };
    const createdPreset = await kernel!.rpc.dispatch("team.templates.mutate", {
      instanceId: INSTANCE, kind: "preset", name: "Snapshot team",
      slots: [{ label: "Slot A", roleTemplateId: createdRole.role.id }],
    }) as { preset: { id: string; slots: Array<Record<string, unknown>> } };
    const originalSlot = createdPreset.preset.slots[0]!;
    expect(originalSlot).toMatchObject({
      label: "Slot A", roleTemplateId: createdRole.role.id, roleName: "Preset Role",
      rolePrompt: "Original preset role prompt.", readOnly: true,
      agent: "mock", model: "preset-model", effort: "high",
    });
    const slotInput = {
      label: originalSlot.label as string,
      roleTemplateId: originalSlot.roleTemplateId as string,
      roleName: originalSlot.roleName as string,
      rolePrompt: originalSlot.rolePrompt as string,
      readOnly: originalSlot.readOnly as boolean,
      agent: originalSlot.agent as string,
      model: originalSlot.model as string,
      effort: originalSlot.effort as string,
    };
    const db = routedDb();
    const profileOf = (memberId: string) => memberProfileColumns(db, memberId);

    await kernel!.rpc.dispatch("team.templates.mutate", {
      instanceId: INSTANCE, kind: "role", id: createdRole.role.id, name: "Edited Role",
      description: "Edited", prompt: "Edited prompt.", readOnly: false,
      defaultAgent: "mock", defaultModel: "edited-model", defaultEffort: "low",
    });
    const afterEdit = await kernel!.rpc.dispatch("team.members.create", {
      instanceId: INSTANCE, leadThreadId: lead, ...slotInput,
    }) as { member: { id: string; roleTemplateId?: string; roleName?: string; readOnly?: boolean } };
    expect(afterEdit.member).toMatchObject({
      roleTemplateId: createdRole.role.id, roleName: "Preset Role", readOnly: true,
    });
    expect(profileOf(afterEdit.member.id)).toEqual({ agent: "mock", model: "preset-model", effort: "high" });

    const removed = await kernel!.rpc.dispatch("team.templates.remove", {
      instanceId: INSTANCE, kind: "role", id: createdRole.role.id,
    }) as { removed: boolean };
    expect(removed.removed).toBe(true);

    const afterDelete = await kernel!.rpc.dispatch("team.members.create", {
      instanceId: INSTANCE, leadThreadId: lead, ...slotInput, label: "Slot B",
    }) as { member: { id: string; roleTemplateId?: string; roleName?: string; readOnly?: boolean } };
    expect(afterDelete.member).toMatchObject({
      roleTemplateId: createdRole.role.id, roleName: "Preset Role", readOnly: true,
    });
    expect(profileOf(afterDelete.member.id)).toEqual({ agent: "mock", model: "preset-model", effort: "high" });

    const copied = await kernel!.rpc.dispatch("team.templates.mutate", {
      instanceId: INSTANCE, kind: "preset", name: "Snapshot team copy", slots: [slotInput],
    }) as { preset: { slots: Array<Record<string, unknown>> } };
    expect(copied.preset.slots[0]).toEqual(originalSlot);

    await expect(kernel!.rpc.dispatch("team.members.create", {
      instanceId: INSTANCE, leadThreadId: lead, roleTemplateId: createdRole.role.id,
    })).rejects.toMatchObject({ code: "team-role-template-not-found" });
    await expect(kernel!.rpc.dispatch("team.templates.mutate", {
      instanceId: INSTANCE, kind: "preset", name: "Broken deleted role",
      slots: [{ roleTemplateId: createdRole.role.id }],
    })).rejects.toMatchObject({ code: "team-role-template-not-found" });
  });

  test("preset save with mixed inline shape freezes live template defaults and survives edit and delete", async () => {
    await boot({ scheduler: false });
    const lead = await createLead("Lead Mixed Preset Snapshot");
    const createdRole = await kernel!.rpc.dispatch("team.templates.mutate", {
      instanceId: INSTANCE, kind: "role", name: "Mixed Role", description: "Mixed shape role",
      prompt: "Original mixed prompt.", readOnly: true,
      defaultAgent: "mock", defaultModel: "mixed-model", defaultEffort: "high",
    }) as { role: { id: string } };
    const createdPreset = await kernel!.rpc.dispatch("team.templates.mutate", {
      instanceId: INSTANCE, kind: "preset", name: "Mixed snapshot team",
      slots: [{
        label: "Mixed slot", roleTemplateId: createdRole.role.id,
        roleName: "Mixed Role", rolePrompt: "Original mixed prompt.", readOnly: true,
      }],
    }) as { preset: { id: string; slots: Array<Record<string, unknown>> } };
    const frozenSlot = createdPreset.preset.slots[0]!;
    expect(frozenSlot).toEqual({
      label: "Mixed slot", roleTemplateId: createdRole.role.id,
      roleName: "Mixed Role", rolePrompt: "Original mixed prompt.", readOnly: true,
      agent: "mock", model: "mixed-model", effort: "high",
    });

    await kernel!.rpc.dispatch("team.templates.mutate", {
      instanceId: INSTANCE, kind: "role", id: createdRole.role.id, name: "Edited Mixed Role",
      description: "Edited", prompt: "Edited mixed prompt.", readOnly: false,
      defaultAgent: "mock", defaultModel: "edited-model", defaultEffort: "low",
    });
    const removed = await kernel!.rpc.dispatch("team.templates.remove", {
      instanceId: INSTANCE, kind: "role", id: createdRole.role.id,
    }) as { removed: boolean };
    expect(removed.removed).toBe(true);

    const created = await kernel!.rpc.dispatch("team.members.create", {
      instanceId: INSTANCE, leadThreadId: lead, label: "Mixed Worker",
      roleTemplateId: frozenSlot.roleTemplateId as string,
      roleName: frozenSlot.roleName as string,
      rolePrompt: frozenSlot.rolePrompt as string,
      readOnly: frozenSlot.readOnly as boolean,
      agent: frozenSlot.agent as string,
      model: frozenSlot.model as string,
      effort: frozenSlot.effort as string,
    }) as { member: { id: string; roleTemplateId?: string; roleName?: string; readOnly?: boolean } };
    expect(created.member).toMatchObject({
      roleTemplateId: createdRole.role.id, roleName: "Mixed Role", readOnly: true,
    });
    const db = routedDb();
    const profile = memberProfileColumns(db, created.member.id);
    expect(profile).toEqual({ agent: "mock", model: "mixed-model", effort: "high" });
    const roleSnapshot = db.transaction((session) => session.get<{ role_prompt: string | null; role_name: string | null; role_read_only: number }>(
      "SELECT role_prompt, role_name, role_read_only FROM team_members WHERE id = ?", [created.member.id],
    ), "deferred");
    expect(roleSnapshot).toEqual({
      role_prompt: "Original mixed prompt.", role_name: "Mixed Role", role_read_only: 1,
    });
  });

  test("saved inline preset snapshots do not drift when the live template later gains defaults", async () => {
    await boot({ scheduler: false });
    const lead = await createLead("Lead Inline Preset Drift");
    const createdRole = await kernel!.rpc.dispatch("team.templates.mutate", {
      instanceId: INSTANCE, kind: "role", name: "Drift Role", description: "Drift role",
      prompt: "Initial drift prompt.", readOnly: false, defaultAgent: "mock",
    }) as { role: { id: string } };
    const createdPreset = await kernel!.rpc.dispatch("team.templates.mutate", {
      instanceId: INSTANCE, kind: "preset", name: "Inline drift team",
      slots: [{
        label: "Drift slot", roleTemplateId: createdRole.role.id,
        roleName: "Drift Role", rolePrompt: "Initial drift prompt.", readOnly: false,
      }],
    }) as { preset: { slots: Array<Record<string, unknown>> } };
    const savedSlot = createdPreset.preset.slots[0]!;
    expect(savedSlot).toEqual({
      label: "Drift slot", roleTemplateId: createdRole.role.id,
      roleName: "Drift Role", rolePrompt: "Initial drift prompt.", readOnly: false,
      agent: "mock",
    });
    expect(savedSlot).not.toHaveProperty("model");

    await kernel!.rpc.dispatch("team.templates.mutate", {
      instanceId: INSTANCE, kind: "role", id: createdRole.role.id, name: "Drift Role",
      description: "Drift role", prompt: "Initial drift prompt.", readOnly: false,
      defaultAgent: "mock", defaultModel: "drifted",
    });
    const created = await kernel!.rpc.dispatch("team.members.create", {
      instanceId: INSTANCE, leadThreadId: lead, label: "Drift Worker",
      roleTemplateId: savedSlot.roleTemplateId as string,
      roleName: savedSlot.roleName as string,
      rolePrompt: savedSlot.rolePrompt as string,
      readOnly: savedSlot.readOnly as boolean,
      agent: savedSlot.agent as string,
    }) as { member: { id: string } };
    const db = routedDb();
    const profile = memberProfileColumns(db, created.member.id);
    expect(profile?.model ?? null).toBeNull();
    const roleSnapshot = db.transaction((session) => session.get<{ role_prompt: string | null }>(
      "SELECT role_prompt FROM team_members WHERE id = ?", [created.member.id],
    ), "deferred");
    expect(roleSnapshot?.role_prompt).toBe("Initial drift prompt.");

    const direct = await kernel!.rpc.dispatch("team.members.create", {
      instanceId: INSTANCE, leadThreadId: lead, label: "Direct Drift Worker",
      roleTemplateId: createdRole.role.id,
    }) as { member: { id: string } };
    const directProfile = memberProfileColumns(db, direct.member.id);
    expect(directProfile?.model).toBe("drifted");
  });

  test("built-in read-only roles reject same-request readOnly downgrade through RPC and MCP", async () => {
    await boot({ scheduler: false });
    const lead = await createLead("Lead Readonly");
    await expect(kernel!.rpc.dispatch("team.members.create", {
      instanceId: INSTANCE, leadThreadId: lead, label: "Downgraded",
      roleTemplateId: "reviewer", readOnly: false,
    })).rejects.toMatchObject({ code: "team-role-builtin-immutable" });
    const partner = await kernel!.rpc.dispatch("threads.create", {
      instanceId: INSTANCE, kind: "session", agent: "mock", workspace: "home", title: "RO Partner",
    }) as { thread: { id: string } };
    await expect(kernel!.rpc.dispatch("team.members.attach", {
      instanceId: INSTANCE, leadThreadId: lead, memberThreadId: partner.thread.id,
      roleTemplateId: "reviewer", readOnly: false,
    })).rejects.toMatchObject({ code: "team-role-builtin-immutable" });
    await expect(kernel!.rpc.dispatch("team.members.create", {
      instanceId: INSTANCE, leadThreadId: lead, label: "Downgraded inline",
      roleTemplateId: "researcher", roleName: "Researcher", rolePrompt: "Inspect the evidence.", readOnly: false,
    })).rejects.toMatchObject({ code: "team-role-builtin-immutable" });

    const team = (kernel as unknown as { get(name: string, strict?: boolean): unknown }).get("team", false) as TeamService;
    const context = {
      instanceId: INSTANCE, leadThreadId: lead, leadMemberId: "mb_lead",
      leadTurnId: "tu_lead", leadAttemptId: "at_lead", sessionKey: `${lead}:mb_lead`,
    };
    const endpoint = await createTeamToolsHttpEndpoint({
      binding: {
        bindingId: "team-tools:test-readonly",
        authorize: () => ({ ok: true as const, context }),
        callTool: async (name, args, ctx) => (team as unknown as {
          executeTool(name: string, args: Record<string, unknown>, context: typeof ctx): Promise<unknown>;
        }).executeTool(name, args as Record<string, unknown>, ctx),
      },
    });
    try {
      const call = async (id: number, name: string, args: Record<string, unknown>) => {
        const headers: Record<string, string> = { "content-type": "application/json" };
        for (const header of endpoint.headers) headers[header.name] = header.value;
        const response = await fetch(endpoint.url, {
          method: "POST", headers,
          body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }),
        });
        return await response.json() as { result?: { isError?: boolean; content?: Array<{ text?: string }> } };
      };
      const createResult = await call(1, "create_worker", { label: "MCP downgrade", roleTemplateId: "reviewer", readOnly: false });
      expect(createResult.result?.isError).toBe(true);
      expect(createResult.result?.content?.[0]?.text).toContain("team-role-builtin-immutable");
      const attachResult = await call(2, "attach_partner", { memberThreadId: partner.thread.id, roleTemplateId: "reviewer", readOnly: false });
      expect(attachResult.result?.isError).toBe(true);
      expect(attachResult.result?.content?.[0]?.text).toContain("team-role-builtin-immutable");
    } finally {
      await endpoint.close();
    }
  });

  test("create worker cleans up orphan thread and profile when team_members insert fails", async () => {
    await boot({ scheduler: false });
    const lead = await createLead("Lead Cleanup");
    const db = routedDb();
    const counts = () => db.transaction((session) => ({
      threads: session.get<{ count: number }>("SELECT COUNT(*) AS count FROM threads")!.count,
      profiles: session.get<{ count: number }>("SELECT COUNT(*) AS count FROM profiles")!.count,
      members: session.get<{ count: number }>("SELECT COUNT(*) AS count FROM members")!.count,
      events: session.get<{ count: number }>("SELECT COUNT(*) AS count FROM events")!.count,
      teamMembers: session.get<{ count: number }>("SELECT COUNT(*) AS count FROM team_members")!.count,
    }), "deferred");
    const before = counts();
    db.transaction((session) => {
      session.run("CREATE TRIGGER fail_team_member_insert BEFORE INSERT ON team_members BEGIN SELECT RAISE(ABORT, 'forced team_members insert failure'); END");
    }, "immediate");
    try {
      await expect(kernel!.rpc.dispatch("team.members.create", {
        instanceId: INSTANCE, leadThreadId: lead, label: "Orphan", agent: "mock", requestId: "orphan-request",
      })).rejects.toThrow(/forced team_members insert failure/);
    } finally {
      db.transaction((session) => { session.run("DROP TRIGGER IF EXISTS fail_team_member_insert"); }, "immediate");
    }
    expect(counts()).toEqual(before);
  });
});
