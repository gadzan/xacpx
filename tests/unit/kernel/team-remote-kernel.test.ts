import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, test } from "bun:test";
import {
  TEAM_TUNNEL,
  type TeamCallInput,
  type TeamEventInput,
  type TeamOpenLinkInput,
  type TeamRemoteEventRequest,
  type TeamRemoteLinkClosedEvent,
  type TeamRemoteSender,
  type TeamRemoteTransport,
} from "@ganglion/xacpx-relay-protocol";

import { bootXacpxKernel, type BootedXacpxKernel } from "../../../src/kernel/bootstrap";
import { teamRemoteLinkId } from "../../../src/kernel/team/team-remote-host";
import type { RuntimeEngineLike } from "../../../src/kernel/runtime-service";
import type { EnginePromptInput } from "../../../src/bridge/engine/runtime-engine-contract";

const A_ID = "instance-alpha";
const B_ID = "instance-beta";
const MOCK_AGENT = resolve(import.meta.dir, "../../fixtures/mock-acp-team-tools-agent.mjs");

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    try { await cleanup(); } catch { /* best effort */ }
  }
});

function fakeEngine(prompts?: EnginePromptInput[]): RuntimeEngineLike {
  return {
    start() {},
    async dispose() {},
    async ensureSession() {},
    currentPermissionMode: () => "approve-all",
    async prompt(input: EnginePromptInput) {
      prompts?.push(input);
      return { text: "ok" };
    },
    async cancel() { return { cancelled: true, message: "cancelled" }; },
  } as unknown as RuntimeEngineLike;
}

function codedError(code: string, message: string): Error & { code: string } {
  const error = new Error(message);
  (error as Error & { code: string }).code = code;
  return error as Error & { code: string };
}

interface PairOptions {
  real?: boolean;
  bScheduler?: boolean;
  bPrompts?: EnginePromptInput[];
  teamRemote?: boolean;
  linkTtlDays?: number;
  extraWorkspace?: boolean;
  bReal?: boolean;
}

interface KernelPair {
  a: BootedXacpxKernel;
  b: BootedXacpxKernel;
  root: string;
  link: MemoryTeamLink;
}

class MemoryTeamLink {
  readonly openSubs = new Set<() => void>();
  readonly aEventListeners = new Set<(event: TeamRemoteEventRequest) => void>();
  readonly aLinkClosedListeners = new Set<(event: TeamRemoteLinkClosedEvent) => void>();
  connected = true;
  bSenderReady = true;
  failAck = false;
  readonly bEventLog: Array<{ event: string; payload: unknown; linkId: string }> = [];
  readonly callLog: Array<{ method: string; payload: unknown }> = [];
  bHost!: BootedXacpxKernel["teamRemoteHost"];

  readonly aTransport: TeamRemoteTransport = {
    openLink: async (input: TeamOpenLinkInput) => {
      if (!this.connected) throw codedError("relay-offline", "relay-offline");
      if (input.targetInstanceId !== B_ID) throw codedError("TARGET_OFFLINE", "target instance is offline");
      return await this.bHost.handleOpen({
        linkId: input.linkId,
        leadThreadId: input.leadThreadId,
        sourceInstanceId: A_ID,
        targetInstanceId: input.targetInstanceId,
        ...(input.sourceCoreVersion ? { sourceCoreVersion: input.sourceCoreVersion } : {}),
      });
    },
    call: async <T = unknown>(input: TeamCallInput): Promise<T> => {
      if (!this.connected) throw codedError("relay-offline", "relay-offline");
      this.callLog.push({ method: input.method, payload: input.payload });
      if (input.method === "ack" && this.failAck) throw codedError("relay-offline", "ack failed");
      return await this.bHost.handleCall({
        linkId: input.linkId,
        method: input.method as Parameters<typeof this.bHost.handleCall>[0]["method"],
        payload: input.payload,
        sourceInstanceId: A_ID,
      }) as T;
    },
    sendEvent: (_input: TeamEventInput) => {},
    onEvent: (listener) => {
      this.aEventListeners.add(listener);
      return () => this.aEventListeners.delete(listener);
    },
    onLinkClosed: (listener) => {
      this.aLinkClosedListeners.add(listener);
      return () => this.aLinkClosedListeners.delete(listener);
    },
    isConnected: () => this.connected,
  };

  readonly bSender: TeamRemoteSender = {
    sendRequest: async () => { throw codedError("team-remote-unsupported", "unexpected request from B host"); },
    sendEvent: (type, payload) => {
      if (type !== TEAM_TUNNEL.TEAM_EVENT) return;
      if (!this.bSenderReady) throw codedError("relay-offline", "relay-offline");
      const frame = payload as { linkId?: unknown; event?: unknown; payload?: unknown };
      if (typeof frame.linkId !== "string" || typeof frame.event !== "string") return;
      this.bEventLog.push({ event: frame.event, payload: frame.payload, linkId: frame.linkId });
      this.emitFromB(frame.event, frame.payload, frame.linkId);
    },
    isReady: () => this.bSenderReady,
  };

  emitFromB(event: string, payload: unknown, linkId?: string): void {
    const eventPayload = (payload && typeof payload === "object" ? payload : {}) as Record<string, unknown>;
    const resolvedLinkId = linkId ?? teamRemoteLinkId(A_ID, String(eventPayload.leadThreadId ?? ""), B_ID);
    const frame: TeamRemoteEventRequest = {
      linkId: resolvedLinkId,
      event,
      payload,
      sourceInstanceId: B_ID,
    };
    for (const listener of [...this.aEventListeners]) listener(frame);
  }

  closeA(): void {
    for (const listener of [...this.aLinkClosedListeners]) {
      listener({ linkId: "all", reason: "closed" });
    }
  }
}

async function bootInstance(options: {
  instanceId: string;
  dir: string;
  root: string;
  real: boolean;
  scheduler: boolean;
  prompts?: EnginePromptInput[];
  extraWorkspace?: boolean;
  agentsTrace: string;
}): Promise<BootedXacpxKernel> {
  const home = join(options.dir, "home");
  const other = join(options.dir, "other");
  mkdirSync(home, { recursive: true });
  if (options.extraWorkspace) mkdirSync(other, { recursive: true });
  const workspaces = [{ name: "home", cwd: home }];
  if (options.extraWorkspace) workspaces.push({ name: "other", cwd: other });
  const config = {
    agents: { mock: { driver: "mock", argv: [process.execPath, MOCK_AGENT, options.agentsTrace] } },
    transport: {},
    channel: { ownerIds: [] },
    channels: [],
  } as never;
  const kernel = await bootXacpxKernel({
    instanceId: options.instanceId,
    stateDir: options.dir,
    dbPath: join(options.dir, "xacpx.sqlite"),
    workspaces,
    config,
    teamRemote: { enabled: true, ...(options.linkTtlDays !== undefined ? { linkTtlDays: options.linkTtlDays } : {}) },
    ...(options.real
      ? {
          runtime: {
            stateDir: join(options.dir, "acp-sessions"),
            durableRootDir: options.dir,
            queueDir: join(options.dir, "runtime-queue"),
            permissionMode: "approve-all",
            sessionInitTimeoutMs: 15_000,
            idleTtlMs: 60_000,
          },
        }
      : { runtime: { createEngine: () => fakeEngine(options.prompts) } }),
    scheduler: options.scheduler
      ? { intervalMs: 5, leaseMs: 5_000, maxConcurrent: 4 }
      : false,
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
    autoUpdate: false,
  });
  return kernel;
}

async function bootPair(options: PairOptions = {}): Promise<KernelPair> {
  const root = mkdtempSync(join(tmpdir(), "xacpx-team-remote-"));
  const aDir = join(root, "a");
  const bDir = join(root, "b");
  mkdirSync(aDir, { recursive: true });
  mkdirSync(bDir, { recursive: true });
  const aTrace = join(root, "trace-a.jsonl");
  const bTrace = join(root, "trace-b.jsonl");
  const realA = options.real === true;
  const realB = options.bReal ?? realA;
  const a = await bootInstance({
    instanceId: A_ID,
    dir: aDir,
    root,
    real: realA,
    scheduler: realA,
    extraWorkspace: options.extraWorkspace,
    ...(options.linkTtlDays !== undefined ? { linkTtlDays: options.linkTtlDays } : {}),
    agentsTrace: aTrace,
  });
  const b = await bootInstance({
    instanceId: B_ID,
    dir: bDir,
    root,
    real: realB,
    scheduler: options.bScheduler ?? realB,
    ...(options.bPrompts ? { prompts: options.bPrompts } : {}),
    extraWorkspace: options.extraWorkspace,
    ...(options.linkTtlDays !== undefined ? { linkTtlDays: options.linkTtlDays } : {}),
    agentsTrace: bTrace,
  });
  const link = new MemoryTeamLink();
  link.bHost = b.teamRemoteHost;
  b.teamRemoteHost.setSender(link.bSender);
  a.setTeamRemoteTransport(link.aTransport);
  const close = async () => {
    await a.stop().catch(() => {});
    await b.stop().catch(() => {});
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try { rmSync(root, { recursive: true, force: true }); return; } catch { await Bun.sleep(25); }
    }
  };
  cleanups.push(close);
  return { a, b, root, link };
}

async function createLead(kernel: BootedXacpxKernel, instanceId: string, title = "Lead"): Promise<string> {
  const created = await kernel.rpc.dispatch("threads.create", {
    instanceId,
    kind: "group",
    agent: "mock",
    workspace: "home",
    title,
  }) as { thread: { id: string } };
  return created.thread.id;
}

function eventReason(entry: { payload: unknown }): string {
  const payload = entry.payload && typeof entry.payload === "object" ? entry.payload as Record<string, unknown> : {};
  return typeof payload.reason === "string" ? payload.reason : "";
}

async function waitFor<T>(
  read: () => T | undefined | Promise<T | undefined>,
  label: string,
  timeoutMs = 15_000,
): Promise<T> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await read();
    if (value !== undefined) return value;
    await Bun.sleep(15);
  }
  throw new Error(`timed out waiting for ${label}`);
}

describe("remote team kernel", () => {
  test("remote members create and attach on the target only, replay idempotently, and honor workspaceId", async () => {
    const { a, b } = await bootPair({ extraWorkspace: true });
    const lead = await createLead(a, A_ID, "Remote Lead");

    const local = await a.rpc.dispatch("team.members.create", {
      instanceId: A_ID, leadThreadId: lead, label: "Local Worker", agent: "mock",
    }) as { member: { memberInstanceId?: string; memberThreadId: string } };
    expect(local.member.memberInstanceId).toBe(A_ID);
    await expect(a.rpc.dispatch("team.members.create", {
      instanceId: A_ID, leadThreadId: lead, label: "Bad Workspace", agent: "mock", workspaceId: "ws_x",
    })).rejects.toMatchObject({ code: "team-invalid-options" });

    const spaces = await b.rpc.dispatch("workspaces.list", { instanceId: B_ID }) as {
      workspaces: Array<{ id: string; name: string }>;
    };
    const other = spaces.workspaces.find((workspace) => workspace.name === "other");
    expect(other).toBeTruthy();

    const created = await a.rpc.dispatch("team.members.create", {
      instanceId: A_ID,
      leadThreadId: lead,
      label: "Remote Worker",
      agent: "mock",
      memberInstanceId: B_ID,
      workspaceId: other!.id,
      requestId: "remote-create-1",
    }) as {
      member: { id: string; memberInstanceId?: string; memberThreadId: string; kind: string; label: string };
      thread: { id: string; kind: string; workspaceId?: string };
    };
    expect(created.member.memberInstanceId).toBe(B_ID);
    expect(created.member.kind).toBe("worker");
    expect(created.thread.kind).toBe("session");
    expect(created.thread.workspaceId).toBe(other!.id);
    const remoteThreadId = created.member.memberThreadId;
    expect(created.thread.id).toBe(remoteThreadId);

    const onB = await b.rpc.dispatch("threads.get", { instanceId: B_ID, threadId: remoteThreadId }) as {
      thread: { id: string; kind: string; workspaceId?: string; title?: string };
    };
    expect(onB.thread).toMatchObject({ id: remoteThreadId, kind: "session", workspaceId: other!.id, title: "Remote Worker" });
    await expect(a.rpc.dispatch("threads.get", { instanceId: A_ID, threadId: remoteThreadId }))
      .rejects.toThrow(/thread not found/);

    const replay = await a.rpc.dispatch("team.members.create", {
      instanceId: A_ID,
      leadThreadId: lead,
      label: "Remote Worker",
      agent: "mock",
      memberInstanceId: B_ID,
      workspaceId: other!.id,
      requestId: "remote-create-1",
    }) as { member: { id: string; memberThreadId: string; memberInstanceId?: string }; thread: { id: string } };
    expect(replay.member.id).toBe(created.member.id);
    expect(replay.member.memberThreadId).toBe(remoteThreadId);
    expect(replay.member.memberInstanceId).toBe(B_ID);
    expect(replay.thread.id).toBe(remoteThreadId);

    const onBMatches = await b.rpc.dispatch("threads.list", { instanceId: B_ID, limit: 100 }) as {
      items: Array<{ id: string; title?: string }>;
    };
    expect(onBMatches.items.filter((item) => item.title === "Remote Worker")).toHaveLength(1);

    // B-side thread is recognized as a team member by the target kernel and
    // cannot be pulled into a second local team.
    const bLead = await createLead(b, B_ID, "B Local Lead");
    const bPartner = await b.rpc.dispatch("threads.create", {
      instanceId: B_ID, kind: "session", agent: "mock", workspace: "home", title: "B Partner",
    }) as { thread: { id: string } };
    await expect(b.rpc.dispatch("team.members.attach", {
      instanceId: B_ID, leadThreadId: bLead, memberThreadId: remoteThreadId,
    })).rejects.toMatchObject({ code: "team-member-conflict" });

    const attached = await a.rpc.dispatch("team.members.attach", {
      instanceId: A_ID,
      leadThreadId: lead,
      memberThreadId: bPartner.thread.id,
      memberInstanceId: B_ID,
      label: "Remote Partner",
      roleTemplateId: "researcher",
    }) as { member: { id: string; kind: string; memberInstanceId?: string; roleTemplateId?: string }; alreadyMember: boolean };
    expect(attached.alreadyMember).toBe(false);
    expect(attached.member.kind).toBe("partner");
    expect(attached.member.memberInstanceId).toBe(B_ID);
    expect(attached.member.roleTemplateId).toBe("researcher");

    const attachedAgain = await a.rpc.dispatch("team.members.attach", {
      instanceId: A_ID,
      leadThreadId: lead,
      memberThreadId: bPartner.thread.id,
      memberInstanceId: B_ID,
      label: "Renamed Partner",
    }) as { member: { id: string; label: string }; alreadyMember: boolean };
    expect(attachedAgain.alreadyMember).toBe(true);
    expect(attachedAgain.member.id).toBe(attached.member.id);
    expect(attachedAgain.member.label).toBe("Renamed Partner");

    const otherLead = await createLead(a, A_ID, "Other Lead");
    await expect(a.rpc.dispatch("team.members.attach", {
      instanceId: A_ID, leadThreadId: otherLead, memberThreadId: bPartner.thread.id, memberInstanceId: B_ID,
    })).rejects.toMatchObject({ code: "team-member-conflict" });

    const listed = await a.rpc.dispatch("team.members.list", { instanceId: A_ID, leadThreadId: lead }) as {
      members: Array<{ memberThreadId: string; memberInstanceId?: string }>;
    };
    expect(listed.members).toEqual(expect.arrayContaining([
      expect.objectContaining({ memberThreadId: local.member.memberThreadId, memberInstanceId: A_ID }),
      expect.objectContaining({ memberThreadId: remoteThreadId, memberInstanceId: B_ID }),
      expect.objectContaining({ memberThreadId: bPartner.thread.id, memberInstanceId: B_ID }),
    ]));
  }, 30_000);

  test("remote team is disabled by default and unavailable targets fail closed without local fallback", async () => {
    const root = mkdtempSync(join(tmpdir(), "xacpx-team-remote-disabled-"));
    const dir = join(root, "a");
    mkdirSync(dir, { recursive: true });
    const home = join(dir, "home");
    mkdirSync(home, { recursive: true });
    const kernel = await bootXacpxKernel({
      instanceId: A_ID,
      stateDir: dir,
      dbPath: join(dir, "xacpx.sqlite"),
      workspaces: [{ name: "home", cwd: home }],
      config: {
        agents: { mock: { driver: "mock" } },
        transport: {},
        channel: { ownerIds: [] },
        channels: [],
      } as never,
      runtime: { createEngine: () => fakeEngine() },
      scheduler: false,
      schedulerPlugin: false,
      mcpPlugin: false,
      marketPlugin: false,
      webShellPlugin: false,
      autoUpdate: false,
    });
    cleanups.push(async () => {
      await kernel.stop().catch(() => {});
      for (let attempt = 0; attempt < 20; attempt += 1) {
        try { rmSync(root, { recursive: true, force: true }); return; } catch { await Bun.sleep(25); }
      }
    });
    const lead = await createLead(kernel, A_ID, "Disabled Lead");
    const beforeThreads = await kernel.rpc.dispatch("threads.list", { instanceId: A_ID, limit: 100 }) as {
      items: Array<{ id: string }>;
    };
    await expect(kernel.rpc.dispatch("team.members.create", {
      instanceId: A_ID, leadThreadId: lead, label: "Remote", agent: "mock", memberInstanceId: B_ID,
    })).rejects.toMatchObject({ code: "team-remote-disabled" });
    const afterThreads = await kernel.rpc.dispatch("threads.list", { instanceId: A_ID, limit: 100 }) as {
      items: Array<{ id: string }>;
    };
    expect(afterThreads.items.map((item) => item.id)).toEqual(beforeThreads.items.map((item) => item.id));
    const listed = await kernel.rpc.dispatch("team.members.list", { instanceId: A_ID, leadThreadId: lead }) as {
      members: unknown[];
    };
    expect(listed.members).toEqual([]);

    const { a, link } = await bootPair();
    const lead2 = await createLead(a, A_ID, "Transport Lead");
    link.connected = false;
    const before = await a.rpc.dispatch("threads.list", { instanceId: A_ID, limit: 100 }) as { items: Array<{ id: string }> };
    await expect(a.rpc.dispatch("team.members.create", {
      instanceId: A_ID, leadThreadId: lead2, label: "Offline", agent: "mock", memberInstanceId: B_ID,
    })).rejects.toMatchObject({ code: "team-remote-unavailable" });
    await expect(a.rpc.dispatch("team.members.create", {
      instanceId: A_ID, leadThreadId: lead2, label: "Unknown", agent: "mock", memberInstanceId: "instance-missing",
    })).rejects.toMatchObject({ code: "team-remote-unavailable" });
    const after = await a.rpc.dispatch("threads.list", { instanceId: A_ID, limit: 100 }) as { items: Array<{ id: string }> };
    expect(after.items.map((item) => item.id)).toEqual(before.items.map((item) => item.id));
    const members = await a.rpc.dispatch("team.members.list", { instanceId: A_ID, leadThreadId: lead2 }) as { members: unknown[] };
    expect(members.members).toEqual([]);

    link.connected = true;
    const remoteMember = await a.rpc.dispatch("team.members.create", {
      instanceId: A_ID, leadThreadId: lead2, label: "Offline Target", agent: "mock", memberInstanceId: B_ID,
    }) as { member: { memberThreadId: string } };
    const localMember = await a.rpc.dispatch("team.members.create", {
      instanceId: A_ID, leadThreadId: lead2, label: "Local Safe", agent: "mock",
    }) as { member: { memberThreadId: string } };
    const beforeOfflineThreads = await a.rpc.dispatch("threads.list", { instanceId: A_ID, limit: 100 }) as {
      items: Array<{ id: string }>;
    };
    link.connected = false;
    await expect(a.rpc.dispatch("team.members.dispatch", {
      instanceId: A_ID,
      leadThreadId: lead2,
      memberThreadIds: [remoteMember.member.memberThreadId],
      text: "must not run locally",
      requestId: "offline-remote-dispatch",
    })).rejects.toMatchObject({ code: "team-remote-unavailable" });
    const afterOfflineThreads = await a.rpc.dispatch("threads.list", { instanceId: A_ID, limit: 100 }) as {
      items: Array<{ id: string }>;
    };
    expect(afterOfflineThreads.items.map((item) => item.id)).toEqual(beforeOfflineThreads.items.map((item) => item.id));
    const noReceipts = await a.rpc.dispatch("team.dispatches.list", {
      instanceId: A_ID, leadThreadId: lead2, limit: 100,
    }) as { dispatches: unknown[] };
    expect(noReceipts.dispatches).toEqual([]);

    const localDispatch = await a.rpc.dispatch("team.members.dispatch", {
      instanceId: A_ID,
      leadThreadId: lead2,
      memberThreadIds: [localMember.member.memberThreadId],
      text: "local still works while relay is offline",
      requestId: "offline-local-dispatch",
    }) as { dispatches: Array<{ status: string; memberThreadId: string; memberInstanceId?: string }> };
    expect(localDispatch.dispatches).toHaveLength(1);
    expect(localDispatch.dispatches[0]).toMatchObject({
      status: "delivered",
      memberThreadId: localMember.member.memberThreadId,
      memberInstanceId: A_ID,
    });
    const receiptsAfterLocal = await a.rpc.dispatch("team.dispatches.list", {
      instanceId: A_ID, leadThreadId: lead2, limit: 100,
    }) as { dispatches: Array<{ memberThreadId: string; status: string }> };
    expect(receiptsAfterLocal.dispatches).toHaveLength(1);
    expect(receiptsAfterLocal.dispatches[0]).toMatchObject({
      memberThreadId: localMember.member.memberThreadId,
      status: "delivered",
    });
  }, 30_000);

  test("browserless remote dispatch survives an offline outbox and delivers the member reply back to the Lead", async () => {
    const { a, b, link } = await bootPair({ real: true });
    const lead = await createLead(a, A_ID, "Remote Lead");
    link.bSenderReady = false;

    const sent = await a.rpc.dispatch("turns.send", {
      instanceId: A_ID,
      threadId: lead,
      text: "RUN_TEAM_REMOTE_FLOW:instance-beta:Remote One",
      requestId: "remote-lead-turn-1",
    }) as { turn: { id: string } };
    await waitFor(async () => {
      const run = await a.rpc.dispatch("turns.runs.get", {
        instanceId: A_ID, threadId: lead, runId: sent.turn.id,
      }) as { turn: { state: string } };
      return run.turn.state === "terminal" ? true : undefined;
    }, "Lead remote flow turn", 20_000);

    const onB = await waitFor(async () => {
      const listed = await b.rpc.dispatch("threads.list", { instanceId: B_ID, limit: 100 }) as {
        items: Array<{ id: string; title?: string }>;
      };
      return listed.items.find((item) => item.title === "Remote One");
    }, "remote worker thread on B", 20_000);
    const memberThreadId = onB.id;

    await waitFor(async () => {
      const timeline = await b.rpc.dispatch("threads.timeline.get", {
        instanceId: B_ID, threadId: memberThreadId, limit: 200,
      }) as { events: Array<{ kind: string; payload?: { action?: string; text?: string } }> };
      const settled = timeline.events.some((event) => event.kind === "lifecycle" && event.payload?.action === "turn.settled");
      return settled ? true : undefined;
    }, "B worker turn settlement", 20_000);

    const dispatch = await waitFor(async () => {
      const listed = await a.rpc.dispatch("team.dispatches.list", {
        instanceId: A_ID, leadThreadId: lead, limit: 20,
      }) as { dispatches: Array<{ id: string; source: string; status: string; memberThreadId: string; memberInstanceId?: string; memberTurnId?: string; resultSummary?: string }> };
      return listed.dispatches.find((entry) => entry.memberThreadId === memberThreadId);
    }, "A dispatch receipt", 10_000);
    expect(dispatch.source).toBe("lead_tool");
    expect(dispatch.memberInstanceId).toBe(B_ID);
    expect(dispatch.memberTurnId).toBeTruthy();
    expect(dispatch.status).not.toBe("completed");
    expect(dispatch.status).not.toBe("failed");

    link.bSenderReady = true;
    b.teamRemoteHost.flushOutbox();

    const completed = await waitFor(async () => {
      const listed = await a.rpc.dispatch("team.dispatches.list", {
        instanceId: A_ID, leadThreadId: lead, limit: 20,
      }) as { dispatches: Array<{ id: string; status: string; resultSummary?: string; memberTurnId?: string }> };
      const row = listed.dispatches.find((entry) => entry.id === dispatch.id);
      return row?.status === "completed" ? row : undefined;
    }, "A completion after outbox flush", 20_000);
    expect(completed.resultSummary).toContain("member-done:");

    const reverse = await waitFor(async () => {
      const page = await a.rpc.dispatch("threads.timeline.get", {
        instanceId: A_ID, threadId: lead, afterSeq: 0, limit: 200,
      }) as { events: Array<{ kind: string; payload?: { text?: string; metadata?: { speaker?: { dispatchId?: string; memberInstanceId?: string; label?: string; status?: string } } } }> };
      return page.events.find((event) => {
        const speaker = event.payload?.metadata?.speaker;
        return event.kind === "message" && speaker?.dispatchId === dispatch.id;
      });
    }, "reverse member message on A Lead", 20_000);
    expect(reverse.payload?.text).toContain("member-done:");
    expect(reverse.payload?.metadata?.speaker).toMatchObject({
      label: "Remote One",
      status: "completed",
      memberInstanceId: B_ID,
    });

    await waitFor(async () => {
      const page = await a.rpc.dispatch("threads.timeline.get", {
        instanceId: A_ID, threadId: lead, afterSeq: 0, limit: 200,
      }) as { events: Array<{ kind: string; payload?: { action?: string; result?: { text?: string } } }> };
      return page.events.some((event) => event.kind === "lifecycle"
        && event.payload?.action === "turn.settled"
        && typeof event.payload.result?.text === "string"
        && event.payload.result.text.includes("lead-received:")) ? true : undefined;
    }, "Lead received reply turn output", 20_000);

    const listed = await a.rpc.dispatch("team.dispatches.list", {
      instanceId: A_ID, leadThreadId: lead, limit: 20,
    }) as { dispatches: Array<{ id: string; status: string; resultSummary?: string }> };
    expect(listed.dispatches.filter((entry) => entry.id === dispatch.id)).toHaveLength(1);
    expect(listed.dispatches[0]?.status).toBe("completed");
  }, 60_000);

  test("out-of-order events and lost acks never regress or duplicate the Lead reply", async () => {
    const { a, link } = await bootPair({ real: true });
    const lead = await createLead(a, A_ID, "Stubborn Lead");
    link.failAck = true;
    const sent = await a.rpc.dispatch("turns.send", {
      instanceId: A_ID,
      threadId: lead,
      text: "RUN_TEAM_REMOTE_FLOW:instance-beta:Stubborn One",
      requestId: "remote-stubborn-1",
    }) as { turn: { id: string } };
    await waitFor(async () => {
      const run = await a.rpc.dispatch("turns.runs.get", {
        instanceId: A_ID, threadId: lead, runId: sent.turn.id,
      }) as { turn: { state: string } };
      return run.turn.state === "terminal" ? true : undefined;
    }, "Stubborn Lead turn", 20_000);
    const completed = await waitFor(async () => {
      const listed = await a.rpc.dispatch("team.dispatches.list", {
        instanceId: A_ID, leadThreadId: lead, limit: 20,
      }) as { dispatches: Array<{ id: string; status: string; memberThreadId: string; resultSummary?: string }> };
      return listed.dispatches.find((row) => row.status === "completed");
    }, "stubborn dispatch completion", 20_000);
    const reverse = await waitFor(async () => {
      const page = await a.rpc.dispatch("threads.timeline.get", {
        instanceId: A_ID, threadId: lead, afterSeq: 0, limit: 200,
      }) as { events: Array<{ kind: string; payload?: { text?: string; metadata?: { speaker?: { dispatchId?: string } } } }> };
      return page.events.find((event) => event.kind === "message"
        && event.payload?.metadata?.speaker?.dispatchId === completed.id);
    }, "stubborn reverse reply", 20_000);
    expect(reverse.payload?.text).toContain("member-done:");

    const linkId = teamRemoteLinkId(A_ID, lead, B_ID);
    // Older and duplicate wire revisions must be ignored by the source.
    link.emitFromB("dispatch.status", {
      dispatchId: completed.id,
      leadThreadId: lead,
      memberThreadId: completed.memberThreadId,
      status: "running",
      revision: 1,
    }, linkId);
    link.emitFromB("dispatch.status", {
      dispatchId: completed.id,
      leadThreadId: lead,
      memberThreadId: completed.memberThreadId,
      status: "completed",
      revision: 999,
      resultSummary: "tampered duplicate",
    }, linkId);
    await Bun.sleep(150);
    const afterSynthetic = await a.rpc.dispatch("team.dispatches.list", {
      instanceId: A_ID, leadThreadId: lead, limit: 20,
    }) as { dispatches: Array<{ id: string; status: string; resultSummary?: string }> };
    const stateAfterSynthetic = afterSynthetic.dispatches.find((row) => row.id === completed.id)!;
    expect(stateAfterSynthetic.status).toBe("completed");
    expect(stateAfterSynthetic.resultSummary).toContain("member-done:");

    // The first ack failed, so B must still own the unacked outbox row.
    const countStatusEvents = () => link.bEventLog.filter((entry) => entry.event === "dispatch.status").length;
    const beforeRetry = countStatusEvents();
    expect(beforeRetry).toBeGreaterThanOrEqual(1);
    await Bun.sleep(1_150);
    link.failAck = false;
    link.bHost.flushOutbox();
    expect(countStatusEvents()).toBeGreaterThan(beforeRetry);
    await Bun.sleep(250);
    const countReplies = async () => {
      const page = await a.rpc.dispatch("threads.timeline.get", {
        instanceId: A_ID, threadId: lead, afterSeq: 0, limit: 200,
      }) as { events: Array<{ kind: string; payload?: { metadata?: { speaker?: { dispatchId?: string } } } }> };
      return page.events.filter((event) => event.kind === "message"
        && event.payload?.metadata?.speaker?.dispatchId === completed.id).length;
    };
    expect(await countReplies()).toBe(1);
    const afterRetry = countStatusEvents();
    // The retry acked; a later flush after the backoff window sends nothing.
    await Bun.sleep(1_150);
    link.bHost.flushOutbox();
    expect(countStatusEvents()).toBe(afterRetry);
    expect(await countReplies()).toBe(1);
    const final = await a.rpc.dispatch("team.dispatches.list", {
      instanceId: A_ID, leadThreadId: lead, limit: 20,
    }) as { dispatches: Array<{ id: string; status: string; resultSummary?: string }> };
    const finalRow = final.dispatches.find((row) => row.id === completed.id)!;
    expect(finalRow.status).toBe("completed");
    expect(finalRow.resultSummary).toContain("member-done:");
  }, 60_000);

  test("target archive and delete emit durable member.unavailable notices and reject later dispatches", async () => {
    const { a, b, link } = await bootPair();
    const lead = await createLead(a, A_ID, "Notice Lead");

    const makeRemote = async (label: string, requestId: string) => {
      const created = await a.rpc.dispatch("team.members.create", {
        instanceId: A_ID,
        leadThreadId: lead,
        label,
        agent: "mock",
        memberInstanceId: B_ID,
        requestId,
      }) as { member: { memberThreadId: string } };
      return created.member.memberThreadId;
    };

    const toArchive = await makeRemote("Archive Me", "notice-archive");
    const archiveRevision = await b.rpc.dispatch("threads.get", { instanceId: B_ID, threadId: toArchive }) as {
      thread: { revision: number };
    };
    const ackBeforeArchive = link.callLog.filter((entry) => entry.method === "ack").length;
    await b.rpc.dispatch("threads.archive", {
      instanceId: B_ID, threadId: toArchive, archived: true, expectedRevision: archiveRevision.thread.revision,
    });
    await waitFor(() => {
      const notices = link.bEventLog.filter((entry) => entry.event === "member.unavailable");
      return notices.length >= 1 ? true : undefined;
    }, "archive member.unavailable outbox event");
    const archiveNotice = link.bEventLog.find((entry) => entry.event === "member.unavailable");
    expect((archiveNotice?.payload as { reason?: string })?.reason).toBe("member-thread-archived");
    await waitFor(() => {
      const acks = link.callLog.filter((entry) => entry.method === "ack").length;
      return acks > ackBeforeArchive ? true : undefined;
    }, "archive unavailable ack");

    await expect(a.rpc.dispatch("team.members.dispatch", {
      instanceId: A_ID,
      leadThreadId: lead,
      memberThreadIds: [toArchive],
      text: "should be rejected",
      requestId: "notice-archive-dispatch",
    })).rejects.toMatchObject({ code: "team-member-archived" });
    const afterArchiveReject = await a.rpc.dispatch("team.dispatches.list", {
      instanceId: A_ID, leadThreadId: lead, limit: 50,
    }) as { dispatches: Array<{ memberThreadId: string; promptPreview: string }> };
    expect(afterArchiveReject.dispatches.some((row) => row.promptPreview === "should be rejected")).toBe(false);

    const toDelete = await makeRemote("Delete Me", "notice-delete");
    const deleteRevision = await b.rpc.dispatch("threads.get", { instanceId: B_ID, threadId: toDelete }) as {
      thread: { revision: number };
    };
    const ackBeforeDelete = link.callLog.filter((entry) => entry.method === "ack").length;
    await b.rpc.dispatch("threads.delete", {
      instanceId: B_ID, threadId: toDelete, mode: "delete", expectedRevision: deleteRevision.thread.revision,
    });
    await waitFor(() => {
      const notices = link.bEventLog.filter((entry) => eventReason(entry) === "member-thread-deleted");
      return notices.length >= 1 ? true : undefined;
    }, "delete member.unavailable outbox event");
    await waitFor(() => {
      const acks = link.callLog.filter((entry) => entry.method === "ack").length;
      return acks > ackBeforeDelete ? true : undefined;
    }, "delete unavailable ack");
    await expect(b.rpc.dispatch("threads.get", { instanceId: B_ID, threadId: toDelete })).rejects.toThrow(/thread not found/);
    await expect(a.rpc.dispatch("team.members.dispatch", {
      instanceId: A_ID,
      leadThreadId: lead,
      memberThreadIds: [toDelete],
      text: "should also be rejected",
      requestId: "notice-delete-dispatch",
    })).rejects.toMatchObject({ code: "team-member-not-in-team" });
    const afterDeleteReject = await a.rpc.dispatch("team.dispatches.list", {
      instanceId: A_ID, leadThreadId: lead, limit: 50,
    }) as { dispatches: Array<{ memberThreadId: string; promptPreview: string }> };
    expect(afterDeleteReject.dispatches.some((row) => row.promptPreview === "should also be rejected")).toBe(false);

    const pendingMember = await makeRemote("Pending Member", "notice-pending");
    const pending = await a.rpc.dispatch("team.members.dispatch", {
      instanceId: A_ID,
      leadThreadId: lead,
      memberThreadIds: [pendingMember],
      text: "still pending on A",
      requestId: "notice-pending-dispatch",
    }) as { dispatches: Array<{ id: string; status: string }> };
    expect(pending.dispatches[0]!.status).toBe("delivered");
    link.emitFromB("member.unavailable", {
      leadThreadId: lead,
      memberThreadId: pendingMember,
      reason: "member-thread-deleted",
    });
    const failed = await waitFor(async () => {
      const listed = await a.rpc.dispatch("team.dispatches.list", {
        instanceId: A_ID, leadThreadId: lead, limit: 50,
      }) as { dispatches: Array<{ id: string; status: string; error?: string }> };
      const row = listed.dispatches.find((entry) => entry.id === pending.dispatches[0]!.id);
      return row?.status === "failed" ? row : undefined;
    }, "pending dispatch failed by member.unavailable");
    expect(failed.error).toContain("member-thread-deleted");
  }, 30_000);

  test("deleting a remote member or its Lead cleans local rows and detaches the linked target thread", async () => {
    const { a, b } = await bootPair();
    const lead = await createLead(a, A_ID, "Cleanup Lead");
    const local = await a.rpc.dispatch("team.members.create", {
      instanceId: A_ID, leadThreadId: lead, label: "Local Member", agent: "mock",
    }) as { member: { memberThreadId: string } };
    const remoteThreadId = (await a.rpc.dispatch("team.members.create", {
      instanceId: A_ID, leadThreadId: lead, label: "Remote Member", agent: "mock", memberInstanceId: B_ID,
    }) as { member: { memberThreadId: string } }).member.memberThreadId;

    const localRevision = await a.rpc.dispatch("threads.get", { instanceId: A_ID, threadId: local.member.memberThreadId }) as {
      thread: { revision: number };
    };
    await a.rpc.dispatch("threads.delete", {
      instanceId: A_ID, threadId: local.member.memberThreadId, mode: "delete", expectedRevision: localRevision.thread.revision,
    });
    const afterLocalDelete = await a.rpc.dispatch("team.members.list", { instanceId: A_ID, leadThreadId: lead }) as {
      members: Array<{ memberThreadId: string; memberInstanceId?: string }>;
    };
    expect(afterLocalDelete.members.map((member) => member.memberThreadId)).toEqual([remoteThreadId]);
    expect(afterLocalDelete.members[0]?.memberInstanceId).toBe(B_ID);

    const leadRevision = await a.rpc.dispatch("threads.get", { instanceId: A_ID, threadId: lead }) as {
      thread: { revision: number };
    };
    await a.rpc.dispatch("threads.delete", {
      instanceId: A_ID, threadId: lead, mode: "delete", expectedRevision: leadRevision.thread.revision,
    });
    await expect(a.rpc.dispatch("threads.get", { instanceId: A_ID, threadId: lead })).rejects.toThrow(/thread not found/);
    // The durable cleanup queue detaches the remote link; the B-side thread stays.
    const newLead = await createLead(a, A_ID, "Reattach Lead");
    const reattached = await waitFor(async () => {
      try {
        const result = await a.rpc.dispatch("team.members.attach", {
          instanceId: A_ID, leadThreadId: newLead, memberThreadId: remoteThreadId, memberInstanceId: B_ID, label: "Reattached",
        }) as { member: { memberThreadId: string; memberInstanceId?: string }; alreadyMember: boolean };
        return result.alreadyMember === false ? result : undefined;
      } catch (error) {
        if (error && typeof error === "object" && "code" in error && error.code === "team-member-conflict") return undefined;
        throw error;
      }
    }, "remote cleanup detach on B");
    expect(reattached.member.memberInstanceId).toBe(B_ID);
    const stillOnB = await b.rpc.dispatch("threads.get", { instanceId: B_ID, threadId: remoteThreadId }) as {
      thread: { id: string };
    };
    expect(stillOnB.thread.id).toBe(remoteThreadId);

    // Explicit detach with stopActiveTurn cancels the remote turn and removes the link.
    const detachMember = (await a.rpc.dispatch("team.members.create", {
      instanceId: A_ID, leadThreadId: newLead, label: "Detach Me", agent: "mock", memberInstanceId: B_ID,
    }) as { member: { memberThreadId: string } }).member.memberThreadId;
    const pending = await a.rpc.dispatch("team.members.dispatch", {
      instanceId: A_ID,
      leadThreadId: newLead,
      memberThreadIds: [detachMember],
      text: "hold me",
      requestId: "detach-remote-1",
    }) as { dispatches: Array<{ id: string; status: string }> };
    expect(pending.dispatches[0]!.status).toBe("delivered");
    const detached = await a.rpc.dispatch("team.members.detach", {
      instanceId: A_ID, leadThreadId: newLead, memberThreadId: detachMember, stopActiveTurn: true,
    }) as { detached: boolean; stoppedTurnId?: string };
    expect(detached.detached).toBe(true);
    expect(detached.stoppedTurnId).toBeTruthy();
    const listed = await a.rpc.dispatch("team.dispatches.list", {
      instanceId: A_ID, leadThreadId: newLead, limit: 50,
    }) as { dispatches: Array<{ id: string; status: string }> };
    expect(listed.dispatches.find((row) => row.id === pending.dispatches[0]!.id)?.status).toBe("stopped");
    const newLead2 = await createLead(a, A_ID, "Reattach After Detach");
    const attachAgain = await a.rpc.dispatch("team.members.attach", {
      instanceId: A_ID, leadThreadId: newLead2, memberThreadId: detachMember, memberInstanceId: B_ID, label: "Detached Partner",
    }) as { alreadyMember: boolean; member: { memberInstanceId?: string } };
    expect(attachAgain.alreadyMember).toBe(false);
    expect(attachAgain.member.memberInstanceId).toBe(B_ID);
  }, 30_000);

  test("target sweeps expired links, fails pending receipts, and releases the thread for reattach", async () => {
    const { a, b } = await bootPair({ linkTtlDays: 0.000001 });
    const lead = await createLead(a, A_ID, "TTL Lead");
    const remoteThreadId = (await a.rpc.dispatch("team.members.create", {
      instanceId: A_ID, leadThreadId: lead, label: "Expiring", agent: "mock", memberInstanceId: B_ID,
    }) as { member: { memberThreadId: string } }).member.memberThreadId;
    const dispatched = await a.rpc.dispatch("team.members.dispatch", {
      instanceId: A_ID, leadThreadId: lead, memberThreadIds: [remoteThreadId],
      text: "expires with the link", requestId: "ttl-dispatch-1",
    }) as { dispatches: Array<{ id: string; status: string }> };
    expect(dispatched.dispatches[0]!.status).toBe("delivered");
    await Bun.sleep(250);
    b.teamRemoteHost.sweepExpiredLinks();
    const failed = await waitFor(async () => {
      const listed = await a.rpc.dispatch("team.dispatches.list", {
        instanceId: A_ID, leadThreadId: lead, limit: 50,
      }) as { dispatches: Array<{ id: string; status: string; error?: string }> };
      const row = listed.dispatches.find((entry) => entry.id === dispatched.dispatches[0]!.id);
      return row?.status === "failed" ? row : undefined;
    }, "TTL failed dispatch");
    expect(failed.error).toMatch(/link-expired|link expired/);

    const detached = await a.rpc.dispatch("team.members.detach", {
      instanceId: A_ID, leadThreadId: lead, memberThreadId: remoteThreadId,
    }) as { detached: boolean };
    expect(detached.detached).toBe(true);
    const newLead = await createLead(a, A_ID, "TTL Reattach Lead");
    const reattached = await a.rpc.dispatch("team.members.attach", {
      instanceId: A_ID, leadThreadId: newLead, memberThreadId: remoteThreadId, memberInstanceId: B_ID, label: "After TTL",
    }) as { alreadyMember: boolean; member: { memberThreadId: string; memberInstanceId?: string } };
    expect(reattached.alreadyMember).toBe(false);
    expect(reattached.member.memberThreadId).toBe(remoteThreadId);
    expect(reattached.member.memberInstanceId).toBe(B_ID);
  }, 30_000);

  test("remote role snapshot injects the prompt and read-only permission on the target", async () => {
    const prompts: EnginePromptInput[] = [];
    const { a, b } = await bootPair({ real: false, bScheduler: true, bPrompts: prompts });
    const lead = await createLead(a, A_ID, "Role Lead");
    const created = await a.rpc.dispatch("team.members.create", {
      instanceId: A_ID,
      leadThreadId: lead,
      label: "Remote Reviewer",
      agent: "mock",
      memberInstanceId: B_ID,
      roleTemplateId: "reviewer",
    }) as { member: { memberThreadId: string; roleTemplateId?: string; readOnly?: boolean } };
    expect(created.member.roleTemplateId).toBe("reviewer");
    expect(created.member.readOnly).toBe(true);
    const memberThreadId = created.member.memberThreadId;

    const dispatched = await a.rpc.dispatch("team.members.dispatch", {
      instanceId: A_ID,
      leadThreadId: lead,
      memberThreadIds: [memberThreadId],
      text: "Inspect the patch",
      requestId: "remote-role-dispatch-1",
    }) as { dispatches: Array<{ id: string; memberTurnId?: string }> };
    expect(dispatched.dispatches).toHaveLength(1);
    const firstDispatch = dispatched.dispatches[0]!;

    const completed = await waitFor(async () => {
      const result = await a.rpc.dispatch("team.dispatches.list", {
        instanceId: A_ID, leadThreadId: lead, limit: 20,
      }) as { dispatches: Array<{ id: string; status: string; resultSummary?: string; memberInstanceId?: string }> };
      const row = result.dispatches.find((entry) => entry.id === firstDispatch.id);
      return row?.status === "completed" ? row : undefined;
    }, "remote role dispatch completion");
    expect(completed.memberInstanceId).toBe(B_ID);
    expect(completed.resultSummary).toBe("ok");

    expect(prompts).toHaveLength(1);
    const prompt = prompts[0]!;
    expect(prompt.text.startsWith("[TEAM ROLE — Reviewer (read-only)]\n")).toBe(true);
    expect(prompt.text.endsWith("\n[END TEAM ROLE]\n\nInspect the patch")).toBe(true);
    expect(prompt.permissionMode).toBe("approve-reads");
    expect(prompt.permissionPolicy).toEqual({
      autoApprove: ["read", "search"],
      defaultAction: "deny",
    });

    const timeline = await b.rpc.dispatch("threads.timeline.get", {
      instanceId: B_ID, threadId: memberThreadId, limit: 50,
    }) as { events: Array<{ kind: string; payload?: { text?: string } }> };
    expect(timeline.events.find((event) => event.kind === "message")?.payload?.text).toBe("Inspect the patch");

    const replayed = await a.rpc.dispatch("team.members.dispatch", {
      instanceId: A_ID,
      leadThreadId: lead,
      memberThreadIds: [memberThreadId],
      text: "Inspect the patch",
      requestId: "remote-role-dispatch-1",
    }) as { dispatches: Array<{ id: string; memberTurnId?: string }> };
    expect(replayed.dispatches).toHaveLength(1);
    expect(replayed.dispatches[0]!.id).toBe(firstDispatch.id);
    expect(replayed.dispatches[0]!.memberTurnId).toBe(firstDispatch.memberTurnId);
    await expect(a.rpc.dispatch("team.members.dispatch", {
      instanceId: A_ID,
      leadThreadId: lead,
      memberThreadIds: [memberThreadId],
      text: "Different task",
      requestId: "remote-role-dispatch-1",
    })).rejects.toMatchObject({ code: "team-idempotency-conflict" });
    const bTimeline = await b.rpc.dispatch("threads.timeline.get", {
      instanceId: B_ID, threadId: memberThreadId, limit: 100,
    }) as { events: Array<{ kind: string; payload?: { text?: string } }> };
    expect(bTimeline.events.filter((event) => event.kind === "message").map((event) => event.payload?.text))
      .toEqual(["Inspect the patch"]);
  }, 30_000);
});
