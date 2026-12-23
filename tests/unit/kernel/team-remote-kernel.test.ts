import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, expect, test } from "bun:test";

import type {
  TeamCallInput,
  TeamEventInput,
  TeamRemoteEventRequest,
  TeamRemoteLinkClosedEvent,
  TeamRemoteOpenRequest,
  TeamRemoteSender,
  TeamRemoteTransport,
} from "@ganglion/xacpx-relay-protocol";
import { TEAM_TUNNEL } from "@ganglion/xacpx-relay-protocol";

import { bootXacpxKernel, type BootedXacpxKernel } from "../../../src/kernel/bootstrap";

const ALPHA = "alpha-instance";
const BETA = "beta-instance";
const MOCK_AGENT = resolve(import.meta.dir, "../../fixtures/mock-acp-team-tools-agent.mjs");

let rootA = "";
let rootB = "";
let kernelA: BootedXacpxKernel | undefined;
let kernelB: BootedXacpxKernel | undefined;

afterEach(async () => {
  await kernelA?.stop();
  await kernelB?.stop();
  kernelA = undefined;
  kernelB = undefined;
  for (const dir of [rootA, rootB]) {
    if (!dir) continue;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try { rmSync(dir, { recursive: true, force: true }); break; } catch { await Bun.sleep(25); }
    }
  }
  rootA = "";
  rootB = "";
});

async function boot(instanceId: string): Promise<{ kernel: BootedXacpxKernel; root: string }> {
  const root = mkdtempSync(join(tmpdir(), `xacpx-team-remote-${instanceId}-`));
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  const tracePath = join(root, "trace.jsonl");
  const kernel = await bootXacpxKernel({
    instanceId,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: home }],
    config: {
      agents: { mock: { driver: "mock", argv: [process.execPath, MOCK_AGENT, tracePath] } },
      transport: {},
      channel: { ownerIds: [] },
      channels: [],
      teamRemote: { enabled: true, linkTtlDays: 7 },
    } as never,
    runtime: {
      stateDir: join(root, "acp-sessions"),
      durableRootDir: root,
      queueDir: join(root, "runtime-queue"),
      permissionMode: "approve-all",
      sessionInitTimeoutMs: 15_000,
      idleTtlMs: 60_000,
    },
    scheduler: { intervalMs: 5, leaseMs: 5_000, maxConcurrent: 4 },
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
    autoUpdate: false,
  });
  return { kernel, root };
}

async function waitFor<T>(read: () => T | undefined | Promise<T | undefined>, label: string, timeoutMs = 20_000): Promise<T> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await read();
    if (value !== undefined) return value;
    await Bun.sleep(25);
  }
  throw new Error(`timed out waiting for ${label}`);
}

function agentTransport(): {
  transport: TeamRemoteTransport;
  emitToAlpha: (event: TeamRemoteEventRequest) => void;
  emitClosed: (event: TeamRemoteLinkClosedEvent) => void;
} {
  const listeners = new Set<(event: TeamRemoteEventRequest) => void>();
  const closedListeners = new Set<(event: TeamRemoteLinkClosedEvent) => void>();
  const host = () => {
    const value = kernelB?.teamRemoteHost;
    if (!value) throw new Error("beta host missing");
    return value;
  };
  const transport: TeamRemoteTransport = {
    async openLink(input) {
      if (input.targetInstanceId !== BETA) {
        throw Object.assign(new Error("target offline"), { code: "TARGET_OFFLINE" });
      }
      const request: TeamRemoteOpenRequest = {
        linkId: input.linkId,
        leadThreadId: input.leadThreadId,
        sourceInstanceId: ALPHA,
        targetInstanceId: BETA,
      };
      return await host().handleOpen?.(request);
    },
    async call<T = unknown>(input: TeamCallInput): Promise<T> {
      const result = await host().handleCall?.({
        linkId: input.linkId,
        method: input.method as never,
        payload: input.payload,
        sourceInstanceId: ALPHA,
      });
      return result as T;
    },
    sendEvent(_input: TeamEventInput) { /* A never sends outbox events in this test. */ },
    onEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onLinkClosed(listener) {
      closedListeners.add(listener);
      return () => closedListeners.delete(listener);
    },
    isConnected() { return true; },
  };
  const sender: TeamRemoteSender = {
    async sendRequest<T>() { return { ok: true } as T; },
    sendEvent(type, payload) {
      if (type !== TEAM_TUNNEL.TEAM_EVENT) return;
      const frame = payload as TeamRemoteEventRequest;
      for (const listener of [...listeners]) listener({ ...frame, sourceInstanceId: BETA });
    },
    isReady() { return true; },
  };
  return {
    transport,
    emitToAlpha: (event) => { for (const listener of [...listeners]) listener(event); },
    emitClosed: (event) => { for (const listener of [...closedListeners]) listener(event); },
  };
}

test("alpha creates, dispatches to beta, receives terminal status and detaches; fail-closed for unknown targets", async () => {
  const a = await boot(ALPHA);
  rootA = a.root;
  kernelA = a.kernel;
  const b = await boot(BETA);
  rootB = b.root;
  kernelB = b.kernel;
  expect(kernelB.teamRemoteHost).toBeDefined();

  const wire = agentTransport();
  // Beta's outbox pushes status events back through this sender.
  kernelB.teamRemoteHost!.setSender({
    async sendRequest<T>() { return { ok: true } as T; },
    sendEvent(type, payload) {
      if (type !== TEAM_TUNNEL.TEAM_EVENT) return;
      wire.emitToAlpha({ ...(payload as TeamRemoteEventRequest), sourceInstanceId: BETA });
    },
    isReady() { return true; },
  });
  kernelA.setTeamRemoteTransport?.(wire.transport);

  const lead = (await kernelA.rpc.dispatch("threads.create", {
    instanceId: ALPHA, kind: "group", agent: "mock", workspace: "home", title: "Alpha Lead",
  }) as { thread: { id: string } }).thread.id;

  await expect(kernelA.rpc.dispatch("team.members.create", {
    instanceId: ALPHA,
    leadThreadId: lead,
    label: "Beta Worker",
    agent: "mock",
    memberInstanceId: "missing-instance",
  })).rejects.toMatchObject({ code: "team-remote-unavailable" });

  const created = await kernelA.rpc.dispatch("team.members.create", {
    instanceId: ALPHA,
    leadThreadId: lead,
    label: "Beta Worker",
    agent: "mock",
    memberInstanceId: BETA,
  }) as { member: { id: string; memberThreadId: string; memberInstanceId: string } };
  expect(created.member.memberInstanceId).toBe(BETA);
  expect(created.member.memberThreadId).toStartWith("th_");

  const catalog = await wire.transport.call<{ instanceId: string; agents: string[] }>({
    linkId: "catalog-link",
    method: "catalog",
    payload: {},
  });
  expect(catalog.instanceId).toBe(BETA);
  expect(catalog.agents).toContain("mock");

  const dispatched = await kernelA.rpc.dispatch("team.members.dispatch", {
    instanceId: ALPHA,
    leadThreadId: lead,
    memberThreadIds: [created.member.memberThreadId],
    text: "remote-task: finish this",
    requestId: "remote-1",
  }) as { dispatches: Array<{ id: string; status: string; memberTurnId: string; memberInstanceId: string }> };
  expect(dispatched.dispatches[0]?.memberInstanceId).toBe(BETA);

  const terminal = await waitFor(async () => {
    const list = await kernelA.rpc.dispatch("team.dispatches.list", {
      instanceId: ALPHA, leadThreadId: lead,
    }) as { dispatches: Array<{ id: string; status: string; replyDeliveredAt?: string }> };
    const row = list.dispatches.find((entry) => entry.id === dispatched.dispatches[0]!.id);
    return row && (row.status === "completed" || row.status === "failed") ? row : undefined;
  }, "alpha terminal dispatch");
  expect(terminal.status).toBe("completed");

  await kernelB.rpc.dispatch("threads.delete", {
    instanceId: BETA,
    threadId: created.member.memberThreadId,
    mode: "delete",
    expectedRevision: ((await kernelB.rpc.dispatch("threads.get", {
      instanceId: BETA, threadId: created.member.memberThreadId,
    })) as { thread: { revision: number } }).thread.revision,
  });
  await waitFor(async () => {
    const list = await kernelA.rpc.dispatch("team.members.list", {
      instanceId: ALPHA, leadThreadId: lead,
    }) as { members: Array<{ memberThreadId: string }> };
    return list.members.length === 0 ? true : undefined;
  }, "beta unavailable notification");
});
