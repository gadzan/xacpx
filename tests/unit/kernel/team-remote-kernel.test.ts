import { Database } from "bun:sqlite";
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
import { MAX_REMOTE_OUTBOX_ROWS, teamRemoteLinkId } from "../../../src/kernel/team/team-remote-host";
import type { RuntimeEngineLike } from "../../../src/kernel/runtime-service";
import type { EnginePromptInput } from "../../../src/bridge/engine/runtime-engine-contract";
import type { DbService } from "../../../src/threads/db";
import type { PluginSqliteDb } from "../../../src/kernel/plugin-storage";
import { createRoutedTeamDb } from "../../../src/kernel/team/team-db";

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

type TestAgentMap = Record<string, { driver: string; model?: string; argv?: string[]; command?: string }>;

interface PairOptions {
  real?: boolean;
  bScheduler?: boolean;
  bPrompts?: EnginePromptInput[];
  bAgents?: TestAgentMap;
  bEngine?: RuntimeEngineLike;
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
  agents?: TestAgentMap;
  engine?: RuntimeEngineLike;
}): Promise<BootedXacpxKernel> {
  const home = join(options.dir, "home");
  const other = join(options.dir, "other");
  mkdirSync(home, { recursive: true });
  if (options.extraWorkspace) mkdirSync(other, { recursive: true });
  const workspaces = [{ name: "home", cwd: home }];
  if (options.extraWorkspace) workspaces.push({ name: "other", cwd: other });
  const config = {
    agents: options.agents ?? { mock: { driver: "mock", argv: [process.execPath, MOCK_AGENT, options.agentsTrace] } },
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
    ...(options.engine
      ? { runtime: { createEngine: () => options.engine! } }
      : options.real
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
  kernelDirs.set(kernel, options.dir);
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
    ...(options.bAgents ? { agents: options.bAgents } : {}),
    ...(options.bEngine ? { engine: options.bEngine } : {}),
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

/** Wave 2B: team tables live in plugin-team's SQLite file; seed/read via
 *  the routed facade over a second connection to that file. */
let teamDbCache: { dir: string; conn: Database | undefined } | undefined;
function teamFileConn(dir: string): Database {
  if (teamDbCache?.dir !== dir) { teamDbCache?.conn?.close(); teamDbCache = { dir, conn: undefined }; }
  teamDbCache.conn ??= new Database(join(dir, "plugin-data", "plugin-team", "team.sqlite"));
  teamDbCache.conn.exec("PRAGMA busy_timeout = 5000");
  return teamDbCache.conn;
}
const kernelDirs = new WeakMap<BootedXacpxKernel, string>();
function teamDbFor(kernel: BootedXacpxKernel): PluginSqliteDb {
  // bootInstance records each kernel's stateDir here; see its return.
  const resolvedDir = kernelDirs.get(kernel) ?? "";
  return {
    name: "team", path: "",
    exec: (sql) => teamFileConn(resolvedDir).exec(sql),
    run: (sql, params = []) => { teamFileConn(resolvedDir).prepare(sql).run(...(params as never[])); },
    get: (sql, params = []) => (teamFileConn(resolvedDir).prepare(sql).get(...(params as never[])) as never) ?? undefined,
    all: (sql, params = []) => teamFileConn(resolvedDir).prepare(sql).all(...(params as never[])) as never,
    transaction: (fn) => {
      const db = teamFileConn(resolvedDir);
      db.exec("BEGIN IMMEDIATE");
      try { const result = fn(); db.exec("COMMIT"); return result; }
      catch (error) { try { db.exec("ROLLBACK"); } catch { /* ignore */ } throw error; }
    },
    close: () => {},
  };
}
function kernelDb(kernel: BootedXacpxKernel): DbService {
  return createRoutedTeamDb((kernel as unknown as { threads: { db: DbService } }).threads.db, teamDbFor(kernel));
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
    expect(link.bEventLog.some((entry) => {
      if (entry.event !== "dispatch.status") return false;
      const payload = entry.payload as { dispatchId?: string; memberTurnId?: string };
      return payload.dispatchId === dispatch.id && payload.memberTurnId === dispatch.memberTurnId;
    })).toBe(true);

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
    await waitFor(() => kernelDb(b).transaction((db) => {
      const row = db.get<{ count: number }>(
        "SELECT COUNT(*) AS count FROM team_remote_outbox WHERE dispatch_id = ?", [dispatch.id],
      );
      return row?.count === 0 ? true : undefined;
    }, "deferred"), "B outbox row deletion after ack", 10_000);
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
    const cleanupRows = kernelDb(a).transaction((db) => db.get<{ count: number }>(
      "SELECT COUNT(*) AS count FROM team_remote_cleanup",
    ), "deferred");
    expect(cleanupRows?.count).toBe(0);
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

  test("rejected archive and delete run no lifecycle hooks and keep local and remote team state", async () => {
    const { a, b, link } = await bootPair();
    const lead = await createLead(a, A_ID, "Blocked Lead");
    const localId = (await a.rpc.dispatch("team.members.create", {
      instanceId: A_ID, leadThreadId: lead, label: "Local Member", agent: "mock",
    }) as { member: { memberThreadId: string } }).member.memberThreadId;
    const remoteId = (await a.rpc.dispatch("team.members.create", {
      instanceId: A_ID, leadThreadId: lead, label: "Remote Member", agent: "mock", memberInstanceId: B_ID,
    }) as { member: { memberThreadId: string } }).member.memberThreadId;
    await a.rpc.dispatch("turns.send", {
      instanceId: A_ID, threadId: lead, text: "hold lead active", requestId: "blocked-lead-turn",
    });
    const rev = await a.rpc.dispatch("threads.get", { instanceId: A_ID, threadId: lead }) as { thread: { revision: number } };
    const unavailableBefore = link.bEventLog.filter((entry) => entry.event === "member.unavailable").length;

    await expect(a.rpc.dispatch("threads.archive", {
      instanceId: A_ID, threadId: lead, archived: true, expectedRevision: rev.thread.revision,
    })).rejects.toThrow(/active work/);
    await expect(a.rpc.dispatch("threads.delete", {
      instanceId: A_ID, threadId: lead, mode: "delete", expectedRevision: rev.thread.revision,
    })).rejects.toThrow(/active work/);
    const membersAfterLeadReject = await a.rpc.dispatch("team.members.list", {
      instanceId: A_ID, leadThreadId: lead,
    }) as { members: Array<{ memberThreadId: string; memberInstanceId?: string }> };
    expect(membersAfterLeadReject.members.map((member) => member.memberThreadId)).toEqual(
      expect.arrayContaining([localId, remoteId]),
    );
    expect(kernelDb(a).transaction((db) => db.get<{ count: number }>(
      "SELECT COUNT(*) AS count FROM team_remote_cleanup",
    ), "deferred")?.count).toBe(0);
    expect(link.callLog.filter((entry) => entry.method === "member.detach")).toHaveLength(0);
    expect(link.bEventLog.filter((entry) => entry.event === "member.unavailable")).toHaveLength(unavailableBefore);

    const dispatched = await a.rpc.dispatch("team.members.dispatch", {
      instanceId: A_ID,
      leadThreadId: lead,
      memberThreadIds: [remoteId],
      text: "hold remote active",
      requestId: "blocked-remote-dispatch",
    }) as { dispatches: Array<{ id: string; status: string }> };
    expect(dispatched.dispatches[0]!.status).toBe("delivered");
    const bRev = await b.rpc.dispatch("threads.get", { instanceId: B_ID, threadId: remoteId }) as { thread: { revision: number } };
    await expect(b.rpc.dispatch("threads.archive", {
      instanceId: B_ID, threadId: remoteId, archived: true, expectedRevision: bRev.thread.revision,
    })).rejects.toThrow(/active work/);
    await expect(b.rpc.dispatch("threads.delete", {
      instanceId: B_ID, threadId: remoteId, mode: "delete", expectedRevision: bRev.thread.revision,
    })).rejects.toThrow(/active work/);
    expect(link.bEventLog.filter((entry) => entry.event === "member.unavailable")).toHaveLength(unavailableBefore);
    const bStillThere = await b.rpc.dispatch("threads.get", { instanceId: B_ID, threadId: remoteId }) as { thread: { id: string } };
    expect(bStillThere.thread.id).toBe(remoteId);
    const remoteRow = kernelDb(b).transaction((db) => db.get<{ status: string }>(
      "SELECT status FROM team_remote_dispatches WHERE dispatch_id = ?", [dispatched.dispatches[0]!.id],
    ), "deferred");
    expect(remoteRow?.status).toBe("delivered");
  }, 30_000);

  test("detach-only delete on the target keeps a remote link and lets the active dispatch finish", async () => {
    let releasePrompt!: () => void;
    const gate = new Promise<void>((resolve) => { releasePrompt = resolve; });
    const prompts: EnginePromptInput[] = [];
    const engine = {
      start() {},
      async dispose() {},
      async ensureSession() {},
      currentPermissionMode: () => "approve-all",
      async prompt(input: EnginePromptInput) {
        prompts.push(input);
        await gate;
        return { text: "done after detach" };
      },
      async cancel() { return { cancelled: true, message: "cancelled" }; },
    } as unknown as RuntimeEngineLike;
    const { a, b, link } = await bootPair({ bScheduler: true, bEngine: engine });
    const lead = await createLead(a, A_ID, "Detach Mode Lead");
    const remoteId = (await a.rpc.dispatch("team.members.create", {
      instanceId: A_ID, leadThreadId: lead, label: "Detach Mode Worker", agent: "mock", memberInstanceId: B_ID,
    }) as { member: { memberThreadId: string } }).member.memberThreadId;
    const dispatched = await a.rpc.dispatch("team.members.dispatch", {
      instanceId: A_ID,
      leadThreadId: lead,
      memberThreadIds: [remoteId],
      text: "wait behind the gate",
      requestId: "detach-mode-dispatch",
    }) as { dispatches: Array<{ id: string; status: string }> };
    await waitFor(() => prompts.length === 1 ? true : undefined, "B prompt started");
    const bRev = await b.rpc.dispatch("threads.get", { instanceId: B_ID, threadId: remoteId }) as { thread: { revision: number } };
    await b.rpc.dispatch("threads.delete", {
      instanceId: B_ID, threadId: remoteId, mode: "detach", expectedRevision: bRev.thread.revision,
    });
    expect(link.bEventLog.filter((entry) => entry.event === "member.unavailable")).toHaveLength(0);
    const active = await a.rpc.dispatch("team.dispatches.list", {
      instanceId: A_ID, leadThreadId: lead, limit: 20,
    }) as { dispatches: Array<{ id: string; status: string }> };
    expect(["delivered", "running"]).toContain(active.dispatches.find((row) => row.id === dispatched.dispatches[0]!.id)?.status);
    releasePrompt();
    const completed = await waitFor(async () => {
      const listed = await a.rpc.dispatch("team.dispatches.list", {
        instanceId: A_ID, leadThreadId: lead, limit: 20,
      }) as { dispatches: Array<{ id: string; status: string; resultSummary?: string }> };
      const row = listed.dispatches.find((entry) => entry.id === dispatched.dispatches[0]!.id);
      return row?.status === "completed" ? row : undefined;
    }, "detach mode dispatch completion", 10_000);
    expect(completed.resultSummary).toBe("done after detach");
    expect(link.bEventLog.filter((entry) => entry.event === "member.unavailable")).toHaveLength(0);
    const stillOnB = await b.rpc.dispatch("threads.get", { instanceId: B_ID, threadId: remoteId }) as {
      thread: { id: string };
    };
    expect(stillOnB.thread.id).toBe(remoteId);
  }, 30_000);

  test("target worker selection fails closed for unknown or missing agents", async () => {
    const { a, b } = await bootPair({ bAgents: {} });
    const lead = await createLead(a, A_ID, "No Agent Lead");
    await expect(a.rpc.dispatch("team.members.create", {
      instanceId: A_ID, leadThreadId: lead, label: "Unknown Agent", agent: "mock", memberInstanceId: B_ID,
    })).rejects.toMatchObject({ code: "team-agent-unavailable" });
    await expect(a.rpc.dispatch("team.members.create", {
      instanceId: A_ID, leadThreadId: lead, label: "Default Agent", memberInstanceId: B_ID,
    })).rejects.toMatchObject({ code: "team-no-agent-available" });
    const members = await a.rpc.dispatch("team.members.list", { instanceId: A_ID, leadThreadId: lead }) as {
      members: unknown[];
    };
    expect(members.members).toEqual([]);
    const bThreads = await b.rpc.dispatch("threads.list", { instanceId: B_ID, limit: 100 }) as { items: unknown[] };
    expect(bThreads.items).toEqual([]);

    const custom = await bootPair({ bAgents: { custom: { driver: "codex" } } });
    const customLead = await createLead(custom.a, A_ID, "Custom Agent Lead");
    await expect(custom.a.rpc.dispatch("team.members.create", {
      instanceId: A_ID, leadThreadId: customLead, label: "Unknown", agent: "mock", memberInstanceId: B_ID,
    })).rejects.toMatchObject({ code: "team-agent-unavailable" });
    const created = await custom.a.rpc.dispatch("team.members.create", {
      instanceId: A_ID, leadThreadId: customLead, label: "Default Custom", memberInstanceId: B_ID,
    }) as { member: { memberThreadId: string; memberInstanceId?: string } };
    expect(created.member.memberInstanceId).toBe(B_ID);
    const profile = kernelDb(custom.b).transaction((db) => db.get<{ agent: string }>(
      `SELECT p.agent FROM members m JOIN profiles p ON p.id = m.profile_id
       WHERE m.thread_id = ? LIMIT 1`,
      [created.member.memberThreadId],
    ), "deferred");
    expect(profile?.agent).toBe("custom");
  }, 30_000);

  test("dispatch replay heals an existing remote receipt missing member_turn_id", async () => {
    const { a, b } = await bootPair();
    const lead = await createLead(a, A_ID, "Heal Lead");
    const remoteId = (await a.rpc.dispatch("team.members.create", {
      instanceId: A_ID, leadThreadId: lead, label: "Heal Worker", agent: "mock", memberInstanceId: B_ID,
    }) as { member: { memberThreadId: string } }).member.memberThreadId;
    const first = await a.rpc.dispatch("team.members.dispatch", {
      instanceId: A_ID,
      leadThreadId: lead,
      memberThreadIds: [remoteId],
      text: "heal this receipt",
      requestId: "heal-dispatch-1",
    }) as { dispatches: Array<{ id: string; memberTurnId?: string }> };
    const dispatchId = first.dispatches[0]!.id;
    const memberTurnId = first.dispatches[0]!.memberTurnId!;
    expect(memberTurnId).toBeTruthy();
    kernelDb(a).transaction((db) => db.run(
      "UPDATE team_dispatches SET member_turn_id = NULL WHERE id = ?", [dispatchId],
    ), "immediate");
    kernelDb(b).transaction((db) => db.run(
      "UPDATE team_remote_dispatches SET member_turn_id = NULL WHERE dispatch_id = ?", [dispatchId],
    ), "immediate");
    const retried = await a.rpc.dispatch("team.members.dispatch", {
      instanceId: A_ID,
      leadThreadId: lead,
      memberThreadIds: [remoteId],
      text: "heal this receipt",
      requestId: "heal-dispatch-1",
    }) as { dispatches: Array<{ id: string; memberTurnId?: string }> };
    expect(retried.dispatches).toHaveLength(1);
    expect(retried.dispatches[0]!.id).toBe(dispatchId);
    expect(retried.dispatches[0]!.memberTurnId).toBe(memberTurnId);
    const aRow = kernelDb(a).transaction((db) => db.get<{ member_turn_id: string | null }>(
      "SELECT member_turn_id FROM team_dispatches WHERE id = ?", [dispatchId],
    ), "deferred");
    const bRow = kernelDb(b).transaction((db) => db.get<{ member_turn_id: string | null }>(
      "SELECT member_turn_id FROM team_remote_dispatches WHERE dispatch_id = ?", [dispatchId],
    ), "deferred");
    expect(aRow?.member_turn_id).toBe(memberTurnId);
    expect(bRow?.member_turn_id).toBe(memberTurnId);
    const bTimeline = await b.rpc.dispatch("threads.timeline.get", {
      instanceId: B_ID, threadId: remoteId, limit: 100,
    }) as { events: Array<{ kind: string; payload?: { text?: string } }> };
    expect(bTimeline.events.filter((event) => event.kind === "message"
      && event.payload?.text === "heal this receipt")).toHaveLength(1);
  }, 30_000);

  test("reconcile with more than 200 historical rows targets requested ids and backfills memberTurnId", async () => {
    const { a, b, link } = await bootPair();
    const lead = await createLead(a, A_ID, "History Lead");
    const remoteId = (await a.rpc.dispatch("team.members.create", {
      instanceId: A_ID, leadThreadId: lead, label: "History Worker", agent: "mock", memberInstanceId: B_ID,
    }) as { member: { memberThreadId: string } }).member.memberThreadId;
    const targetId = "tdp_history_target";
    const targetTurnId = "turn_backfilled_history";
    const baseMs = Date.parse("2026-01-01T00:00:00.000Z");
    const at = (ms: number) => new Date(ms).toISOString();
    const targetTime = at(baseMs + 1_000_000);
    kernelDb(a).transaction((db) => {
      for (let i = 0; i < 205; i += 1) {
        const created = at(baseMs + i * 1_000);
        db.run(
          `INSERT INTO team_dispatches(
             id, instance_id, member_instance_id, lead_thread_id, member_thread_id, source,
             lead_turn_id, member_turn_id, request_id, request_fingerprint, delivery_request_id,
             prompt_preview, status, result_summary, error, reply_delivered_at, remote_revision,
             created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, 'lead_tool', NULL, NULL, ?, ?, ?, 'filler', 'delivered', NULL, NULL, NULL, 0, ?, ?)`,
          [`tdp_history_${i}`, A_ID, B_ID, lead, remoteId, `req-hist-${i}`, `fp-hist-${i}`, `del-hist-${i}`, created, created],
        );
      }
      db.run(
        `INSERT INTO team_dispatches(
           id, instance_id, member_instance_id, lead_thread_id, member_thread_id, source,
           lead_turn_id, member_turn_id, request_id, request_fingerprint, delivery_request_id,
           prompt_preview, status, result_summary, error, reply_delivered_at, remote_revision,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, 'lead_tool', NULL, NULL, 'req-hist-target', 'fp-hist-target', 'del-hist-target',
           'target', 'delivered', NULL, NULL, NULL, 0, ?, ?)`,
        [targetId, A_ID, B_ID, lead, remoteId, targetTime, targetTime],
      );
    }, "immediate");
    kernelDb(b).transaction((db) => {
      for (let i = 0; i < 205; i += 1) {
        const created = at(baseMs + i * 1_000);
        db.run(
          `INSERT INTO team_remote_dispatches(
             dispatch_id, source_instance_id, lead_thread_id, member_thread_id, delivery_request_id,
             request_id, source, member_turn_id, status, result_summary, error, revision, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, 'lead_tool', NULL, 'completed', 'old', NULL, 1, ?, ?)`,
          [`b_history_${i}`, A_ID, lead, remoteId, `b-del-${i}`, `b-req-${i}`, created, created],
        );
      }
      db.run(
        `INSERT INTO team_remote_dispatches(
           dispatch_id, source_instance_id, lead_thread_id, member_thread_id, delivery_request_id,
           request_id, source, member_turn_id, status, result_summary, error, revision, created_at, updated_at
         ) VALUES (?, ?, ?, ?, 'del-hist-target', 'req-hist-target', 'lead_tool', ?, 'running', NULL, NULL, 3, ?, ?)`,
        [targetId, A_ID, lead, remoteId, targetTurnId, targetTime, targetTime],
      );
    }, "immediate");

    const targeted = await b.teamRemoteHost.handleCall({
      linkId: teamRemoteLinkId(A_ID, lead, B_ID),
      method: "reconcile",
      payload: { leadThreadId: lead, memberThreadId: remoteId, dispatchIds: [targetId] },
      sourceInstanceId: A_ID,
    }) as { dispatches: Array<{ dispatchId: string; memberTurnId?: string }> };
    expect(targeted.dispatches.map((row) => row.dispatchId)).toEqual([targetId]);
    expect(targeted.dispatches[0]?.memberTurnId).toBe(targetTurnId);

    await a.rpc.dispatch("team.dispatches.list", { instanceId: A_ID, leadThreadId: lead, limit: 20 });
    const backfilled = await waitFor(async () => {
      const listed = await a.rpc.dispatch("team.dispatches.list", {
        instanceId: A_ID, leadThreadId: lead, limit: 20,
      }) as { dispatches: Array<{ id: string; status: string; memberTurnId?: string }> };
      const row = listed.dispatches.find((entry) => entry.id === targetId);
      return row?.status === "running" && row.memberTurnId === targetTurnId ? row : undefined;
    }, "A-side targeted reconcile backfill", 10_000);
    expect(backfilled.memberTurnId).toBe(targetTurnId);
    const reconcilePayloads = link.callLog
      .filter((entry) => entry.method === "reconcile")
      .map((entry) => entry.payload as { dispatchIds?: string[] });
    expect(reconcilePayloads.some((payload) => Array.isArray(payload.dispatchIds)
      && payload.dispatchIds.includes(targetId))).toBe(true);
  }, 30_000);

  test("deleting a local thread with a remote member's id keeps the remote member row", async () => {
    const { a, b } = await bootPair();
    const lead = await createLead(a, A_ID, "Shadow Lead");
    const remoteId = (await a.rpc.dispatch("team.members.create", {
      instanceId: A_ID, leadThreadId: lead, label: "Shadowed Remote", agent: "mock", memberInstanceId: B_ID,
    }) as { member: { memberThreadId: string } }).member.memberThreadId;
    kernelDb(a).transaction((db) => {
      const workspace = db.get<{ id: string }>(
        "SELECT id FROM workspaces WHERE kind <> 'dedicated' ORDER BY created_at ASC, id ASC LIMIT 1",
      )!;
      const timestamp = new Date().toISOString();
      db.run(
        `INSERT INTO threads(
           id, kind, usage, parent_thread_id, title, workspace_id, archived, queue_paused, clear_epoch,
           next_seq, revision, policy_json, created_at, updated_at
         ) VALUES (?, 'session', 'chat', NULL, 'Shadow Local', ?, 0, 0, 0, 0, 1, '{}', ?, ?)`,
        [remoteId, workspace.id, timestamp, timestamp],
      );
    }, "immediate");
    const revision = await a.rpc.dispatch("threads.get", { instanceId: A_ID, threadId: remoteId }) as {
      thread: { revision: number };
    };
    await a.rpc.dispatch("threads.delete", {
      instanceId: A_ID, threadId: remoteId, mode: "delete", expectedRevision: revision.thread.revision,
    });
    const afterDelete = await a.rpc.dispatch("team.members.list", { instanceId: A_ID, leadThreadId: lead }) as {
      members: Array<{ memberThreadId: string; memberInstanceId?: string }>;
    };
    expect(afterDelete.members.find((member) => member.memberThreadId === remoteId)?.memberInstanceId).toBe(B_ID);
    await expect(a.rpc.dispatch("threads.get", { instanceId: A_ID, threadId: remoteId }))
      .rejects.toThrow(/thread not found/);
    const stillOnB = await b.rpc.dispatch("threads.get", { instanceId: B_ID, threadId: remoteId }) as {
      thread: { id: string };
    };
    expect(stillOnB.thread.id).toBe(remoteId);
  }, 30_000);

  test("target outbox timer follows link activity and pending rows stay bounded", async () => {
    const { a, b, link } = await bootPair();
    // Wave 2B: BootXacpxKernel.teamRemoteHost is a delegating proxy; the
    // live host's timer is inspected through the proxy's forwarding API.
    const timerOf = () => (b.teamRemoteHost as unknown as { timer?: unknown }).timer;
    expect(timerOf()).toBeUndefined();
    const lead = await createLead(a, A_ID, "Timer Lead");
    const remoteId = (await a.rpc.dispatch("team.members.create", {
      instanceId: A_ID, leadThreadId: lead, label: "Timer Worker", agent: "mock", memberInstanceId: B_ID,
    }) as { member: { memberThreadId: string } }).member.memberThreadId;
    expect(timerOf()).toBeDefined();
    await a.rpc.dispatch("team.members.detach", {
      instanceId: A_ID, leadThreadId: lead, memberThreadId: remoteId,
    });
    expect(timerOf()).toBeUndefined();
    const db = kernelDb(b);
    db.transaction((tx) => {
      const timestamp = new Date().toISOString();
      for (let i = 0; i < MAX_REMOTE_OUTBOX_ROWS + 50; i += 1) {
        tx.run(
          `INSERT INTO team_remote_outbox(
             source_instance_id, lead_thread_id, member_thread_id, kind, dispatch_id,
             payload_json, created_at, attempts, next_attempt_at, acked_at
           ) VALUES (?, ?, ?, 'dispatch.status', ?, '{}', ?, 0, ?, NULL)`,
          [A_ID, lead, "th_cap_member", `cap_${i}`, timestamp, timestamp],
        );
      }
    }, "immediate");
    link.bSenderReady = false;
    b.teamRemoteHost.flushOutbox();
    const count = db.transaction((tx) => tx.get<{ count: number }>(
      "SELECT COUNT(*) AS count FROM team_remote_outbox",
    ), "deferred");
    expect(count?.count).toBe(MAX_REMOTE_OUTBOX_ROWS);
  }, 30_000);
});
