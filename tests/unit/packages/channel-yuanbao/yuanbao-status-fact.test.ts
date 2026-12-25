import { expect, test } from "bun:test";

import { YuanbaoChannel } from "../../../../packages/channel-yuanbao/src/index";
import { YuanbaoConnectionFactTracker } from "../../../../packages/channel-yuanbao/src/connection-fact";
import type {
  YuanbaoConnectionFact,
  YuanbaoGateway,
} from "../../../../packages/channel-yuanbao/src/types";
import { buildChannelStatusSnapshot } from "../../../../src/channels/channel-status";
import type { ChatAgent } from "../../../../src/channels/types";

function createNoopQuota() {
  return {
    onInbound() {},
    reserveMidSegment: () => true,
    reserveFinal: () => true,
    finalRemaining: () => 4,
    hasPendingFinal: () => false,
    drainPendingFinalUpToBudget: () => [],
    prependPendingFinal() {},
    enqueuePendingFinal() {},
    clearPendingFinal() {},
  };
}

function createNoopLogger() {
  return {
    info: async () => {},
    error: async () => {},
    debug: async () => {},
    cleanup: async () => {},
    flush: async () => {},
  } as never;
}

const agent: ChatAgent = {
  async chat() {
    return { text: "ok" };
  },
};

const singleConfig = {
  appKey: "yb_key",
  appSecret: "yb_secret",
  botId: "bot_001",
};

const multiConfig = {
  appKey: "base_key",
  appSecret: "base_secret",
  botId: "bot_base",
  defaultAccount: "acct-a",
  accounts: {
    "acct-a": {},
    "acct-b": { appKey: "key_b", appSecret: "secret_b", botId: "bot_b" },
  },
};

// --- Tracker: pure mapping of observed WS lifecycle events (IM-022) ---

test("tracker: no observation yet means no fact (row stays unknown)", () => {
  const tracker = new YuanbaoConnectionFactTracker();
  expect(tracker.get("acct-a")).toBeUndefined();
  tracker.onState("acct-a", "connecting");
  tracker.onState("acct-a", "authenticating");
  // A handshake in progress is not a connection outcome: still unobserved.
  expect(tracker.get("acct-a")).toBeUndefined();
});

test("tracker: connected, then a reconnect cycle, is reported step by step", () => {
  const tracker = new YuanbaoConnectionFactTracker();
  tracker.onState("acct-a", "connected");
  expect(tracker.get("acct-a")).toEqual({ state: "connected" });

  tracker.onState("acct-a", "reconnecting");
  expect(tracker.get("acct-a")).toEqual({ state: "reconnecting" });

  // Mid-handshake during the reconnect attempt keeps the last outcome.
  tracker.onState("acct-a", "connecting");
  tracker.onState("acct-a", "authenticating");
  expect(tracker.get("acct-a")).toEqual({ state: "reconnecting" });

  tracker.onState("acct-a", "connected");
  expect(tracker.get("acct-a")).toEqual({ state: "connected" });
});

test("tracker: terminal disconnected carries only the agreed safe code", () => {
  const tracker = new YuanbaoConnectionFactTracker();
  tracker.onState("acct-a", "connected");
  tracker.onState("acct-a", "disconnected");
  expect(tracker.get("acct-a")).toEqual({ state: "disconnected", errorCode: "disconnected" });
});

test("tracker: kickout is a sticky conflict until the next connected", () => {
  const tracker = new YuanbaoConnectionFactTracker();
  tracker.onState("acct-a", "connected");
  tracker.onKickout("acct-a");
  expect(tracker.get("acct-a")).toEqual({ state: "conflict", errorCode: "conflict_duplicate" });

  // The socket close that usually follows a kickout must not downgrade it.
  tracker.onClose("acct-a", 1006);
  tracker.onState("acct-a", "disconnected");
  expect(tracker.get("acct-a")).toEqual({ state: "conflict", errorCode: "conflict_duplicate" });

  tracker.onState("acct-a", "connected");
  expect(tracker.get("acct-a")).toEqual({ state: "connected" });
});

test("tracker: close code 4014 (same-user conflict, no reconnect) is a conflict", () => {
  const tracker = new YuanbaoConnectionFactTracker();
  tracker.onClose("acct-a", 4014);
  expect(tracker.get("acct-a")).toEqual({ state: "conflict", errorCode: "conflict_duplicate" });
  tracker.onState("acct-a", "disconnected");
  expect(tracker.get("acct-a")).toEqual({ state: "conflict", errorCode: "conflict_duplicate" });
});

test("tracker: an ordinary close alone records nothing (reconnect state follows)", () => {
  const tracker = new YuanbaoConnectionFactTracker();
  tracker.onClose("acct-a", 1006);
  expect(tracker.get("acct-a")).toBeUndefined();
  tracker.onState("acct-a", "reconnecting");
  expect(tracker.get("acct-a")).toEqual({ state: "reconnecting" });
});

test("tracker: accounts never cross-talk, and clear is scoped", () => {
  const tracker = new YuanbaoConnectionFactTracker();
  tracker.onState("acct-a", "connected");
  tracker.onKickout("acct-b");
  expect(tracker.get("acct-a")).toEqual({ state: "connected" });
  expect(tracker.get("acct-b")).toEqual({ state: "conflict", errorCode: "conflict_duplicate" });

  tracker.clearAccount("acct-a");
  expect(tracker.get("acct-a")).toBeUndefined();
  expect(tracker.get("acct-b")).toEqual({ state: "conflict", errorCode: "conflict_duplicate" });

  tracker.clear();
  expect(tracker.get("acct-b")).toBeUndefined();
});

// --- Channel: getStatusFact over a simulated gateway (IM-022) ---

function createFakeGateway(initial?: Record<string, YuanbaoConnectionFact>) {
  const facts = new Map<string, YuanbaoConnectionFact>(Object.entries(initial ?? {}));
  const gateway: YuanbaoGateway = {
    start: async () => {},
    sendText: async () => {},
    stop: () => facts.clear(),
    getConnectionFact: (accountId: string) => facts.get(accountId),
  };
  return { gateway, facts };
}

async function startChannel(channel: YuanbaoChannel): Promise<void> {
  await channel.start({
    agent,
    abortSignal: new AbortController().signal,
    quota: createNoopQuota(),
    logger: createNoopLogger(),
  });
}

test("channel: no gateway observation yet stays unknown (null and named)", async () => {
  const { gateway } = createFakeGateway();
  const channel = new YuanbaoChannel(singleConfig, { createGateway: () => gateway });

  expect(channel.getStatusFact?.(null)).toBeUndefined();
  await startChannel(channel);
  expect(channel.getStatusFact?.(null)).toBeUndefined();
  expect(channel.getStatusFact?.("default")).toBeUndefined();
});

test("channel: observed connection is reported per account, verification untouched", async () => {
  const { gateway } = createFakeGateway({ default: { state: "connected" } });
  const channel = new YuanbaoChannel(singleConfig, { createGateway: () => gateway });
  await startChannel(channel);

  expect(channel.getStatusFact?.(null)).toEqual({ connection: { state: "connected" } });
  expect(channel.getStatusFact?.("default")).toEqual({ connection: { state: "connected" } });
  const fact = channel.getStatusFact?.(null);
  expect(fact && "lastVerification" in fact).toBe(false);
});

test("channel: a gateway without a fact source stays honestly unknown", async () => {
  const bareGateway: YuanbaoGateway = {
    start: async () => {},
    sendText: async () => {},
  };
  const channel = new YuanbaoChannel(singleConfig, { createGateway: () => bareGateway });
  await startChannel(channel);
  expect(channel.getStatusFact?.(null)).toBeUndefined();
  expect(channel.getStatusFact?.("default")).toBeUndefined();
});

test("channel: dual accounts report independently; ghost and disabled stay unknown", async () => {
  const { gateway } = createFakeGateway({
    "acct-a": { state: "connected" },
    "acct-b": { state: "disconnected", errorCode: "disconnected" },
  });
  const channel = new YuanbaoChannel(multiConfig, { createGateway: () => gateway });
  await startChannel(channel);

  expect(channel.getStatusFact?.("acct-a")).toEqual({ connection: { state: "connected" } });
  expect(channel.getStatusFact?.("acct-b")).toEqual({
    connection: { state: "disconnected", errorCode: "disconnected" },
  });
  // null resolves to the configured default account, never a guessed peer.
  expect(channel.getStatusFact?.(null)).toEqual({ connection: { state: "connected" } });
  expect(channel.getStatusFact?.("ghost")).toBeUndefined();
  channel.logout();
});

test("channel: a disabled account reports no fact even if a stray observation exists", async () => {
  const { gateway } = createFakeGateway({
    "acct-a": { state: "connected" },
    "acct-b": { state: "connected" },
  });
  const channel = new YuanbaoChannel(
    { ...multiConfig, accounts: { "acct-a": {}, "acct-b": { enabled: false } } },
    { createGateway: () => gateway },
  );
  await startChannel(channel);
  expect(channel.getStatusFact?.("acct-b")).toBeUndefined();
  expect(channel.getStatusFact?.("acct-a")).toEqual({ connection: { state: "connected" } });
});

test("channel: logout (disable/stop path) drops the fact instead of stale connected", async () => {
  const { gateway } = createFakeGateway({ default: { state: "connected" } });
  const channel = new YuanbaoChannel(singleConfig, { createGateway: () => gateway });
  await startChannel(channel);
  expect(channel.getStatusFact?.(null)).toEqual({ connection: { state: "connected" } });

  channel.logout();
  expect(channel.getStatusFact?.(null)).toBeUndefined();
});

test("snapshot: the B1 builder lights connection only rows from the channel fact", async () => {
  const { gateway } = createFakeGateway({ default: { state: "conflict", errorCode: "conflict_duplicate" } });
  const channel = new YuanbaoChannel(singleConfig, { createGateway: () => gateway });
  await startChannel(channel);

  const fact = channel.getStatusFact?.(null);
  const snapshot = buildChannelStatusSnapshot({
    channels: [{ id: "yuanbao", type: "yuanbao", enabled: true, options: singleConfig }],
    runtimeFacts: new Map(fact ? [["yuanbao", fact]] : []),
  });
  const row = snapshot.channels.find((c) => c.type === "yuanbao");
  expect(row?.connection).toEqual({ state: "conflict", errorCode: "conflict_duplicate" });
  // Connection never masquerades as a verification verdict.
  expect(row?.verification).toEqual({ state: "unverified" });
});
