import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, test } from "bun:test";

import { bootXacpxKernel, type BootedXacpxKernel } from "../../../src/kernel/bootstrap";
import type { RuntimeEngineLike } from "../../../src/kernel/runtime-service";
import type { DbService, DbSession } from "../../../src/threads/db";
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

async function boot(options: { scheduler?: boolean; permissionMode?: "approve-all" | "approve-reads" } = {}): Promise<BootedXacpxKernel> {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-transparent-"));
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
    const db = kernel!.db as unknown as DbService;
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
});
