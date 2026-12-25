import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { CORE_RPC_NAMES, channelStatusListRpc, channelStatusVerifyRpc } from "@ganglion/xacpx-relay-protocol";

import { buildChannelStatusSnapshot } from "../../../src/channels/channel-status";
import { createChannelVerifyRegistry, verifyChannelAccount, type ChannelVerifyDeps, type ChannelVerifyOps } from "../../../src/channels/channel-verify";
import type { ChannelCliProvider } from "../../../src/channels/cli/provider";
import type { ChannelRuntimeStatusFact, ChannelVerifyOutcome, MessageChannelRuntime } from "../../../src/channels/types";
import type { ChannelRuntimeConfig } from "../../../src/config/types";
import { channelStatusPlugin } from "../../../src/kernel/plugins/channel-status-plugin";
import { bootXacpxKernel } from "../../../src/kernel/bootstrap";
import { discordCliProvider } from "../../../packages/channel-discord/src/discord-provider";
import { feishuCliProvider } from "../../../packages/channel-feishu/src/feishu-provider";

const FAKE_SECRET = "FAKESECRETVALUE-im018";

interface FakeVerifyRuntime extends MessageChannelRuntime {
  verifyCalls: Array<{ accountId: string | null; timeoutMs: number }>;
  facts: Map<string, ChannelRuntimeStatusFact>;
  nextOutcome: ChannelVerifyOutcome | Error;
}

function fakeRuntime(id: string, outcome: ChannelVerifyOutcome | Error = { status: "verified" }): FakeVerifyRuntime {
  const runtime = {
    id,
    verifyCalls: [] as FakeVerifyRuntime["verifyCalls"],
    facts: new Map<string, ChannelRuntimeStatusFact>(),
    nextOutcome: outcome,
    isLoggedIn: () => true,
    login: async () => id,
    logout: () => {},
    start: async () => {},
    notifyTaskCompletion: async () => {},
    notifyTaskProgress: async () => {},
    sendCoordinatorMessage: async () => {},
    getStatusFact: (accountId: string | null) => runtime.facts.get(accountId ?? id),
    verifyAccount: async (accountId: string | null, opts: { signal: AbortSignal; timeoutMs: number }) => {
      runtime.verifyCalls.push({ accountId, timeoutMs: opts.timeoutMs });
      const next = runtime.nextOutcome;
      if (next instanceof Error) throw next;
      // Mirror the real channels: only completed probes record a fact;
      // a cancelled probe records nothing.
      if (next.status === "verified") {
        runtime.facts.set(accountId ?? id, { lastVerification: { result: "verified", at: 4242 } });
      } else if (next.status === "failed") {
        runtime.facts.set(accountId ?? id, { lastVerification: { result: "failed", at: 4242, errorCode: next.errorCode } });
      }
      return next;
    },
  };
  return runtime as unknown as FakeVerifyRuntime;
}

function snapshotRow(
  channels: ChannelRuntimeConfig[],
  runtimes: MessageChannelRuntime[],
  type: string,
  accountId: string | null = null,
) {
  const facts = new Map<string, ChannelRuntimeStatusFact>();
  for (const runtime of runtimes) {
    const fact = runtime.getStatusFact?.(accountId);
    if (fact) facts.set(accountId === null ? type : `${type}:${accountId}`, fact);
  }
  const snapshot = buildChannelStatusSnapshot({
    channels,
    registeredTypes: new Set(runtimes.map((runtime) => runtime.id)),
    providers: new Map<string, ChannelCliProvider>([
      ["discord", discordCliProvider],
      ["feishu", feishuCliProvider],
    ]),
    runtimeFacts: facts,
    now: 9000,
  });
  const row = snapshot.channels.find((candidate) => candidate.type === type && candidate.accountId === accountId);
  expect(row, `row ${type}/${accountId}`).toBeDefined();
  return row!;
}

const discordConfig: ChannelRuntimeConfig[] = [
  { id: "discord", type: "discord", enabled: true, options: { token: "fake-token" } },
];
const feishuConfig: ChannelRuntimeConfig[] = [
  { id: "feishu", type: "feishu", enabled: true, options: { appId: "cli_x", appSecret: "fake-secret" } },
];

function depsFor(
  channels: ChannelRuntimeConfig[],
  runtimes: MessageChannelRuntime[],
  extra: Partial<ChannelVerifyDeps> = {},
): ChannelVerifyDeps {
  return {
    channels,
    runtimes,
    providers: new Map<string, ChannelCliProvider>([
      ["discord", discordCliProvider],
      ["feishu", feishuCliProvider],
    ]),
    now: () => 7777,
    ...extra,
  };
}

test("verify RPC is plugin-namespaced and outside the 59 core RPCs", () => {
  expect(channelStatusVerifyRpc.name).toBe("plugin.channel_status.verify");
  expect(channelStatusListRpc.name).toBe("plugin.channel_status.list");
  expect([...CORE_RPC_NAMES]).not.toContain("plugin.channel_status.verify");
  expect(CORE_RPC_NAMES.length).toBe(59);
});

test("verified outcome passes through and lands only on the verified account row", async () => {
  const discord = fakeRuntime("discord");
  const result = await verifyChannelAccount(depsFor(discordConfig, [discord]), { type: "discord" });
  expect(result).toEqual({ type: "discord", accountId: null, outcome: "verified", verifiedAt: 7777 });
  expect(discord.verifyCalls).toHaveLength(1);
  expect(discord.verifyCalls[0]!.accountId).toBeNull();
  expect(discord.verifyCalls[0]!.timeoutMs).toBeGreaterThan(0);
  const row = snapshotRow(discordConfig, [discord], "discord");
  expect(row.verification).toEqual({ state: "verified", verifiedAt: 4242 });
  // A verified probe never implies a live connection.
  expect(row.connection).toEqual({ state: "unknown" });
});

test("auth / network / timeout failures stay distinct and desensitized", async () => {
  const cases: Array<{ providerCode: string; outcome: string; errorCode: string }> = [
    { providerCode: "auth_rejected", outcome: "auth_rejected", errorCode: "auth_rejected" },
    { providerCode: "auth_failed", outcome: "auth_rejected", errorCode: "auth_failed" },
    { providerCode: "timeout", outcome: "timeout", errorCode: "timeout" },
    { providerCode: "network_unreachable", outcome: "network_unreachable", errorCode: "network_unreachable" },
    { providerCode: `token=${FAKE_SECRET} boom`, outcome: "network_unreachable", errorCode: "network_unreachable" },
  ];
  for (const expected of cases) {
    const discord = fakeRuntime("discord", { status: "failed", errorCode: expected.providerCode });
    const result = await verifyChannelAccount(depsFor(discordConfig, [discord]), { type: "discord" });
    expect(result.outcome).toBe(expected.outcome);
    expect(result.errorCode).toBe(expected.errorCode);
    expect(JSON.stringify(result)).not.toContain(FAKE_SECRET);
  }
});

test("cancelled probe never overwrites the previous verification", async () => {
  const discord = fakeRuntime("discord");
  const first = await verifyChannelAccount(depsFor(discordConfig, [discord]), { type: "discord" });
  expect(first.outcome).toBe("verified");
  discord.nextOutcome = { status: "cancelled" };
  const second = await verifyChannelAccount(depsFor(discordConfig, [discord]), { type: "discord" });
  expect(second).toEqual({ type: "discord", accountId: null, outcome: "cancelled" });
  const row = snapshotRow(discordConfig, [discord], "discord");
  expect(row.verification).toEqual({ state: "verified", verifiedAt: 4242 });
});

test("already-aborted signal cancels before any probe runs", async () => {
  const discord = fakeRuntime("discord");
  const controller = new AbortController();
  controller.abort();
  const result = await verifyChannelAccount(depsFor(discordConfig, [discord]), { type: "discord" }, { signal: controller.signal });
  expect(result.outcome).toBe("cancelled");
  expect(discord.verifyCalls).toHaveLength(0);
});

test("disabled and unconfigured accounts are rejected without probing", async () => {
  const channels: ChannelRuntimeConfig[] = [{
    id: "discord", type: "discord", enabled: true,
    options: { accounts: { main: { token: "tok" }, off: { token: "tok2", enabled: false } } },
  }];
  const discord = fakeRuntime("discord");
  const deps = depsFor(channels, [discord]);
  expect((await verifyChannelAccount(deps, { type: "discord", accountId: "off" })).outcome).toBe("disabled");
  expect((await verifyChannelAccount(deps, { type: "discord", accountId: "ghost" })).outcome).toBe("not_configured");
  expect((await verifyChannelAccount(deps, { type: "discord" })).outcome).toBe("account_required");
  expect(discord.verifyCalls).toHaveLength(0);

  const bare = fakeRuntime("discord");
  const unconfigured = await verifyChannelAccount(
    depsFor([{ id: "discord", type: "discord", enabled: true, options: {} }], [bare]),
    { type: "discord" },
  );
  expect(unconfigured.outcome).toBe("not_configured");
  expect(bare.verifyCalls).toHaveLength(0);

  const absent = await verifyChannelAccount(depsFor([], [fakeRuntime("discord")]), { type: "discord" });
  expect(absent.outcome).toBe("not_configured");
});

test("unsupported types and runtimes without the probe stay unsupported", async () => {
  const yuanbaoConfig: ChannelRuntimeConfig[] = [
    { id: "yuanbao", type: "yuanbao", enabled: true, options: { token: "tok", botId: "b1" } },
  ];
  const yuanbao = fakeRuntime("yuanbao");
  const unsupported = await verifyChannelAccount(depsFor(yuanbaoConfig, [yuanbao]), { type: "yuanbao" });
  expect(unsupported.outcome).toBe("unsupported");
  expect(yuanbao.verifyCalls).toHaveLength(0); // first batch: feishu/discord only, even if a runtime could probe

  const feishuNoProbe: MessageChannelRuntime = {
    id: "feishu",
    isLoggedIn: () => true,
    login: async () => "ok",
    logout: () => {},
    start: async () => {},
    notifyTaskCompletion: async () => {},
    notifyTaskProgress: async () => {},
    sendCoordinatorMessage: async () => {},
  };
  const noRuntime = await verifyChannelAccount(depsFor(feishuConfig, [feishuNoProbe]), { type: "feishu" });
  expect(noRuntime.outcome).toBe("unsupported");
});

test("a throwing runtime probe surfaces as a desensitized network failure", async () => {
  const discord = fakeRuntime("discord", new Error(`gateway exploded token=${FAKE_SECRET}`));
  const result = await verifyChannelAccount(depsFor(discordConfig, [discord]), { type: "discord" });
  expect(result.outcome).toBe("network_unreachable");
  expect(JSON.stringify(result)).not.toContain(FAKE_SECRET);
});

test("machine A verification never touches machine B runtime or rows", async () => {
  const machineA = fakeRuntime("discord");
  const machineB = fakeRuntime("discord", { status: "failed", errorCode: "auth_rejected" });
  const result = await verifyChannelAccount(depsFor(discordConfig, [machineA]), { type: "discord" });
  expect(result.outcome).toBe("verified");
  expect(machineB.verifyCalls).toHaveLength(0);
  expect(snapshotRow(discordConfig, [machineB], "discord").verification).toEqual({ state: "unverified" });
});

test("plugin registers cancel only when the host supplies a cancel service", async () => {
  const registered: string[] = [];
  const ctx = { rpc: { register: (def: { name: string }) => { registered.push(def.name); } } };
  await channelStatusPlugin(ctx as never, {
    snapshot: () => ({ generatedAt: 1, channels: [], channelErrors: {} }),
  });
  expect(registered).toEqual(["plugin.channel_status.list"]);
  registered.length = 0;
  await channelStatusPlugin(ctx as never, {
    snapshot: () => ({ generatedAt: 1, channels: [], channelErrors: {} }),
    verify: async () => ({ type: "discord", accountId: null, outcome: "unsupported" }),
  });
  // verify without cancelVerify: cancel must NOT be advertised at all
  // (the frontend shows only capabilities that really exist).
  expect(registered).toEqual(["plugin.channel_status.list", "plugin.channel_status.verify"]);
  registered.length = 0;
  await channelStatusPlugin(ctx as never, {
    snapshot: () => ({ generatedAt: 1, channels: [], channelErrors: {} }),
    verify: async () => ({ type: "discord", accountId: null, outcome: "unsupported" }),
    cancelVerify: () => true,
  });
  expect(registered).toEqual(["plugin.channel_status.list", "plugin.channel_status.verify", "plugin.channel_status.cancel"]);
});

function removeTempHome(path: string): void {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try { rmSync(path, { recursive: true, force: true }); return; } catch { Bun.sleepSync(25); }
  }
}

test("booted kernel serves verify bound to the local instance; caller tokens never reach the probe", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "xacpx-im018-kernel-"));
  const discord = fakeRuntime("discord");
  const kernel = await bootXacpxKernel({
    dbPath: path.join(root, "xacpx.sqlite"),
    stateDir: root,
    instanceId: "inst-a",
    workspaces: [{ name: "ws", cwd: root }],
    officialPlugins: "minimal",
    channelStatus: () => ({ generatedAt: 1, channels: [], channelErrors: {} }),
    channelVerify: (request, opts) => verifyChannelAccount(depsFor(discordConfig, [discord]), request, opts),
  });
  try {
    const ok = await kernel.rpc.dispatch("plugin.channel_status.verify", { instanceId: "inst-a", type: "discord" });
    expect(ok).toMatchObject({ type: "discord", accountId: null, outcome: "verified" });
    expect(discord.verifyCalls).toHaveLength(1);
    // Another machine's id is rejected before the probe runs.
    await expect(kernel.rpc.dispatch("plugin.channel_status.verify", { instanceId: "inst-other", type: "discord" })).rejects.toThrow();
    expect(discord.verifyCalls).toHaveLength(1);
    // Credentials never travel in the request body: the strict schema rejects the key.
    const rejected = await kernel.rpc.dispatch("plugin.channel_status.verify", {
      instanceId: "inst-a", type: "discord", token: FAKE_SECRET,
    }).catch((error: unknown) => error);
    expect(rejected).toBeInstanceOf(Error);
    expect(String(rejected)).not.toContain(FAKE_SECRET);
    expect(discord.verifyCalls).toHaveLength(1);
  } finally {
    await kernel.stop();
    removeTempHome(root);
  }

  const bare = await bootXacpxKernel({
    dbPath: path.join(root, "xacpx.sqlite"),
    stateDir: root,
    instanceId: "inst-a",
    workspaces: [{ name: "ws", cwd: root }],
    officialPlugins: "minimal",
  });
  try {
    await expect(bare.rpc.dispatch("plugin.channel_status.verify", { type: "discord" })).rejects.toThrow();
    await expect(bare.rpc.dispatch("plugin.channel_status.cancel", { type: "discord", operationId: "op-boot" })).rejects.toThrow();
  } finally {
    await bare.stop();
    removeTempHome(root);
  }
  removeTempHome(root);
});

test("booted kernel without a cancel service does not register cancel", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "xacpx-im018d-kernel-"));
  const discord = fakeRuntime("discord");
  const kernel = await bootXacpxKernel({
    dbPath: path.join(root, "xacpx.sqlite"),
    stateDir: root,
    instanceId: "inst-a",
    workspaces: [{ name: "ws", cwd: root }],
    officialPlugins: "minimal",
    channelStatus: () => ({ generatedAt: 1, channels: [], channelErrors: {} }),
    // verify present, cancel absent: production dual entry (verify works,
    // cancel honestly unregistered) even though an operationId is passed.
    channelVerify: (request, opts) => verifyChannelAccount(depsFor(discordConfig, [discord]), request, opts),
  });
  try {
    const ok = await kernel.rpc.dispatch("plugin.channel_status.verify", { instanceId: "inst-a", type: "discord", operationId: "op-nocancel" });
    expect(ok).toMatchObject({ outcome: "verified", operationId: "op-nocancel" });
    await expect(kernel.rpc.dispatch("plugin.channel_status.cancel", { instanceId: "inst-a", type: "discord", operationId: "op-nocancel" })).rejects.toThrow();
  } finally {
    await kernel.stop();
    removeTempHome(root);
  }
});

function hangRuntime(id: string): FakeVerifyRuntime & { started: Promise<void>; sawAbort: () => boolean } {
  let sawAbort = false;
  let releaseStart: () => void = () => {};
  const started = new Promise<void>((resolve) => { releaseStart = resolve; });
  const runtime = fakeRuntime(id) as FakeVerifyRuntime & { started: Promise<void>; sawAbort: () => boolean };
  runtime.verifyAccount = async (accountId: string | null, opts: { signal: AbortSignal; timeoutMs: number }) => {
    runtime.verifyCalls.push({ accountId, timeoutMs: opts.timeoutMs });
    releaseStart();
    return await new Promise<ChannelVerifyOutcome>((resolve) => {
      const timer = setTimeout(() => resolve({ status: "verified" }), 60_000);
      if (typeof timer.unref === "function") timer.unref();
      opts.signal.addEventListener("abort", () => { sawAbort = true; resolve({ status: "cancelled" }); }, { once: true });
    });
  };
  (runtime as unknown as { started: Promise<void> }).started = started;
  runtime.sawAbort = () => sawAbort;
  return runtime;
}

test("explicit cancel by operation id stops the in-flight probe and records nothing", async () => {
  const ops: ChannelVerifyOps = createChannelVerifyRegistry();
  const discord = hangRuntime("discord");
  // Seed a completed verdict that the cancel must not overwrite.
  discord.facts.set("discord", { lastVerification: { result: "verified", at: 1111 } });
  const pending = verifyChannelAccount(depsFor(discordConfig, [discord]), { type: "discord", operationId: "op-1" }, { ops });
  await discord.started;
  expect(ops.cancel({ type: "discord", accountId: null, operationId: "op-1" })).toBe(true);
  const result = await pending;
  expect(result).toEqual({ type: "discord", accountId: null, outcome: "cancelled", operationId: "op-1" });
  expect(discord.sawAbort()).toBe(true);
  expect(discord.facts.get("discord")?.lastVerification).toEqual({ result: "verified", at: 1111 });
  // The operation is forgotten once settled: a late duplicate cancel is a no-op.
  expect(ops.cancel({ type: "discord", accountId: null, operationId: "op-1" })).toBe(false);
});

test("cancel is bound to the same type/account/operation and never crosses accounts", async () => {
  const ops: ChannelVerifyOps = createChannelVerifyRegistry();
  const channels: ChannelRuntimeConfig[] = [{
    id: "discord", type: "discord", enabled: true,
    options: { accounts: { a: { token: "tok-a" }, b: { token: "tok-b" } } },
  }];
  const discord = hangRuntime("discord");
  const pending = verifyChannelAccount(depsFor(channels, [discord]), { type: "discord", accountId: "a", operationId: "op-a" }, { ops });
  await discord.started;
  expect(ops.cancel({ type: "discord", accountId: "b", operationId: "op-a" })).toBe(false);
  expect(ops.cancel({ type: "discord", accountId: "a", operationId: "op-other" })).toBe(false);
  expect(ops.cancel({ type: "feishu", accountId: "a", operationId: "op-a" })).toBe(false);
  expect(discord.sawAbort()).toBe(false);
  expect(ops.cancel({ type: "discord", accountId: "a", operationId: "op-a" })).toBe(true);
  expect(await pending).toMatchObject({ outcome: "cancelled", accountId: "a" });
});

test("a duplicate live operation id for the same account is rejected, not silently replaced", async () => {
  const ops: ChannelVerifyOps = createChannelVerifyRegistry();
  const discord = hangRuntime("discord");
  const first = verifyChannelAccount(depsFor(discordConfig, [discord]), { type: "discord", operationId: "op-x" }, { ops });
  await discord.started;
  const dup = await verifyChannelAccount(depsFor(discordConfig, [discord]), { type: "discord", operationId: "op-x" }, { ops });
  expect(dup.outcome).toBe("cancelled");
  expect(discord.verifyCalls).toHaveLength(1);
  expect(ops.cancel({ type: "discord", accountId: null, operationId: "op-x" })).toBe(true);
  expect((await first).outcome).toBe("cancelled");
});

test("booted kernel: verify returns operationId and cancel stops the real probe", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "xacpx-im018c-kernel-"));
  const discord = hangRuntime("discord");
  // Same wiring as src/main.ts: one registry shared by verify and cancel.
  const ops: ChannelVerifyOps = createChannelVerifyRegistry();
  const kernel = await bootXacpxKernel({
    dbPath: path.join(root, "xacpx.sqlite"),
    stateDir: root,
    instanceId: "inst-a",
    workspaces: [{ name: "ws", cwd: root }],
    officialPlugins: "minimal",
    channelStatus: () => ({ generatedAt: 1, channels: [], channelErrors: {} }),
    channelVerify: (request, opts) => verifyChannelAccount(depsFor(discordConfig, [discord]), request, { ...opts, ops }),
    channelCancelVerify: (request) => ops.cancel({
      type: request.type,
      accountId: request.accountId ?? null,
      operationId: request.operationId,
    }),
  });
  try {
    const pending = kernel.rpc.dispatch("plugin.channel_status.verify", { instanceId: "inst-a", type: "discord", operationId: "op-boot" });
    await discord.started;
    // A foreign instance can never cancel this instance's probe.
    await expect(kernel.rpc.dispatch("plugin.channel_status.cancel", { instanceId: "inst-other", type: "discord", operationId: "op-boot" })).rejects.toThrow();
    expect(discord.sawAbort()).toBe(false);
    const cancelled = await kernel.rpc.dispatch("plugin.channel_status.cancel", { instanceId: "inst-a", type: "discord", operationId: "op-boot" });
    expect(cancelled).toMatchObject({ type: "discord", accountId: null, operationId: "op-boot", cancelled: true });
    expect(discord.sawAbort()).toBe(true);
    expect(await pending).toMatchObject({ type: "discord", outcome: "cancelled", operationId: "op-boot" });
    expect(discord.sawAbort()).toBe(true);
    const again = await kernel.rpc.dispatch("plugin.channel_status.cancel", { instanceId: "inst-a", type: "discord", operationId: "op-boot" });
    expect(again).toMatchObject({ cancelled: false });
  } finally {
    await kernel.stop();
    removeTempHome(root);
  }
});

test("feishu verified probe still reports connection unknown in the snapshot", async () => {
  const feishu = fakeRuntime("feishu");
  const result = await verifyChannelAccount(depsFor(feishuConfig, [feishu]), { type: "feishu" });
  expect(result.outcome).toBe("verified");
  const row = snapshotRow(feishuConfig, [feishu], "feishu");
  expect(row.verification.state).toBe("verified");
  expect(row.connection).toEqual({ state: "unknown" });
});
