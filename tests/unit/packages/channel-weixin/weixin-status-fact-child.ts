/**
 * Child probe for IM-023 status facts. Runs the real weixin code in a fresh
 * process with an isolated HOME/state dir and loopback-only gateway so sibling
 * tests' module mocks and account indexes cannot leak in or reach the network.
 */
import http from "node:http";

import { WeixinChannel } from "../../../../packages/channel-weixin/src/index.js";
import {
  registerWeixinAccountId,
  saveWeixinAccount,
} from "../../../../packages/channel-weixin/src/weixin/auth/accounts.js";
import { monitorWeixinProvider } from "../../../../packages/channel-weixin/src/weixin/monitor/monitor.js";

class LoopbackGateway {
  private readonly server: http.Server;
  private readonly pending: http.ServerResponse[] = [];
  private readonly requests: Array<{ url: string; body: string }> = [];
  url = "";

  constructor() {
    this.server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => { body += String(chunk); });
      req.on("end", () => {
        this.requests.push({ url: req.url ?? "", body });
        this.pending.push(res);
      });
    });
  }

  async listen(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    const address = this.server.address();
    if (!address || typeof address === "string") throw new Error("gateway listen failed");
    this.url = `http://127.0.0.1:${address.port}`;
  }

  requestCount(): number {
    return this.requests.length;
  }

  async waitForRequests(count: number, timeoutMs = 4000): Promise<void> {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (this.requests.length >= count && this.pending.length >= 1) return;
      await Bun.sleep(5);
    }
    throw new Error(`timed out waiting for request ${count}`);
  }

  respondNext(payload: unknown): void {
    const res = this.pending.shift();
    if (!res) throw new Error("no pending request to respond to");
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(payload));
  }

  destroyNext(): void {
    const res = this.pending.shift();
    if (!res) throw new Error("no pending request to destroy");
    res.destroy();
  }

  async close(): Promise<void> {
    for (const res of this.pending.splice(0)) res.destroy();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

const successPayload = { ret: 0, errcode: 0, msgs: [], get_updates_buf: "", longpolling_timeout_ms: 0 };
const noopLog = () => {};
const fakeLogger = {
  info: async () => {},
  error: async () => {},
  debug: async () => {},
  warn: async () => {},
  cleanup: async () => {},
  flush: async () => {},
};
const agent = { chat: async () => ({ text: "" }) } as never;

function saveAccount(accountId: string, token: string, baseUrl: string): void {
  saveWeixinAccount(accountId, { token, baseUrl });
}

async function waitForFact(
  channel: WeixinChannel,
  accountId: string | null,
  predicate: (fact: ReturnType<WeixinChannel["getStatusFact"]>) => boolean,
  label: string,
  timeoutMs = 3000,
): Promise<ReturnType<WeixinChannel["getStatusFact"]>> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const fact = channel.getStatusFact(accountId);
    if (predicate(fact)) return fact;
    await Bun.sleep(5);
  }
  throw new Error(`timed out waiting for ${label}; fact=${JSON.stringify(channel.getStatusFact(accountId))}`);
}

async function scenarioChannelWaitSuccessStop() {
  const gateway = new LoopbackGateway();
  await gateway.listen();
  try {
    saveAccount("acct-a", "tok-a", gateway.url);
    registerWeixinAccountId("acct-a");
    saveAccount("acct-b", "tok-b", gateway.url);

    const channel = new WeixinChannel();
    const before = {
      loggedIn: channel.isLoggedIn(),
      acctA: channel.getStatusFact("acct-a") ?? null,
      acctB: channel.getStatusFact("acct-b") ?? null,
      nullFact: channel.getStatusFact(null) ?? null,
    };

    const ac = new AbortController();
    const startPromise = channel.start({
      agent,
      abortSignal: ac.signal,
      logger: fakeLogger,
    } as never);
    await gateway.waitForRequests(1);
    const waiting = {
      acctA: channel.getStatusFact("acct-a") ?? null,
      acctB: channel.getStatusFact("acct-b") ?? null,
      nullFact: channel.getStatusFact(null) ?? null,
    };

    gateway.respondNext(successPayload);
    const connected = await waitForFact(channel, "acct-a", (fact) => fact?.connection?.state === "connected", "connected");
    const afterSuccess = {
      connected,
      acctB: channel.getStatusFact("acct-b") ?? null,
      nullFact: channel.getStatusFact(null) ?? null,
      lastVerification: connected?.lastVerification ?? null,
    };

    await gateway.waitForRequests(2);
    channel.stop("test");
    const afterStop = {
      acctA: channel.getStatusFact("acct-a") ?? null,
      nullFact: channel.getStatusFact(null) ?? null,
    };
    await startPromise;
    const requestsAtStop = gateway.requestCount();
    await Bun.sleep(30);
    return {
      before,
      waiting,
      afterSuccess,
      afterStop,
      requestsAtStop,
      requestsLater: gateway.requestCount(),
    };
  } finally {
    await gateway.close();
  }
}

async function scenarioFailuresRecover() {
  const gateway = new LoopbackGateway();
  await gateway.listen();
  try {
    saveAccount("acct-f", "tok-f", gateway.url);
    const channel = new WeixinChannel();
    const ac = new AbortController();
    const monitor = monitorWeixinProvider({
      baseUrl: gateway.url,
      cdnBaseUrl: "http://127.0.0.1:1",
      token: "tok-f",
      accountId: "acct-f",
      agent,
      abortSignal: ac.signal,
      log: noopLog,
      retryDelayMs: 25,
      backoffDelayMs: 90,
    });
    try {
      await gateway.waitForRequests(1);
      const initial = channel.getStatusFact("acct-f") ?? null;
      const firstAt = Date.now();
      gateway.respondNext({ ret: 1, errcode: -1, errmsg: "busy" });
      const first = await waitForFact(channel, "acct-f", (fact) => fact?.connection?.state === "reconnecting", "first retry");
      const firstRetryAt = first?.connection?.retryAt ?? 0;

      await gateway.waitForRequests(2);
      gateway.respondNext({ ret: 1, errcode: -1, errmsg: "busy" });
      await gateway.waitForRequests(3);
      gateway.respondNext({ ret: 1, errcode: -1, errmsg: "busy" });
      const backoff = await waitForFact(
        channel,
        "acct-f",
        (fact) => fact?.connection?.state === "reconnecting" && (fact.connection.retryAt ?? 0) > firstRetryAt + 40,
        "backoff retry",
      );

      await gateway.waitForRequests(4);
      gateway.respondNext(successPayload);
      const recovered = await waitForFact(channel, "acct-f", (fact) => fact?.connection?.state === "connected", "recovered");
      return {
        initial,
        firstAt,
        first,
        backoff,
        recovered,
        lastVerification: recovered?.lastVerification ?? null,
      };
    } finally {
      ac.abort();
      await monitor.catch(() => {});
    }
  } finally {
    await gateway.close();
  }
}

async function scenarioNetworkRecover() {
  const gateway = new LoopbackGateway();
  await gateway.listen();
  try {
    saveAccount("acct-n", "tok-n", gateway.url);
    const channel = new WeixinChannel();
    const ac = new AbortController();
    const monitor = monitorWeixinProvider({
      baseUrl: gateway.url,
      cdnBaseUrl: "http://127.0.0.1:1",
      token: "tok-n",
      accountId: "acct-n",
      agent,
      abortSignal: ac.signal,
      log: noopLog,
      retryDelayMs: 20,
      backoffDelayMs: 50,
    });
    try {
      await gateway.waitForRequests(1);
      gateway.destroyNext();
      const failed = await waitForFact(channel, "acct-n", (fact) => fact?.connection?.state === "reconnecting", "network failure");
      const failedAt = Date.now();
      await gateway.waitForRequests(2);
      gateway.respondNext(successPayload);
      const connected = await waitForFact(channel, "acct-n", (fact) => fact?.connection?.state === "connected", "network recovery");
      return { failed, failedAt, connected };
    } finally {
      ac.abort();
      await monitor.catch(() => {});
    }
  } finally {
    await gateway.close();
  }
}

async function scenarioPauseRecover() {
  const gateway = new LoopbackGateway();
  await gateway.listen();
  try {
    saveAccount("acct-p", "stale-token", gateway.url);
    const channel = new WeixinChannel();
    const ac = new AbortController();
    const monitor = monitorWeixinProvider({
      baseUrl: gateway.url,
      cdnBaseUrl: "http://127.0.0.1:1",
      token: "stale-token",
      accountId: "acct-p",
      agent,
      abortSignal: ac.signal,
      log: noopLog,
      credentialRecoveryPollIntervalMs: 10,
    });
    try {
      await gateway.waitForRequests(1);
      gateway.respondNext({ ret: 0, errcode: -14, errmsg: "session expired" });
      const paused = await waitForFact(channel, "acct-p", (fact) => fact?.connection?.state === "disconnected", "paused");
      const pausedAt = Date.now();

      saveAccount("acct-p", "fresh-token", gateway.url);
      const afterRecovery = await waitForFact(channel, "acct-p", (fact) => fact === undefined, "unknown after credential recovery");
      await gateway.waitForRequests(2);
      const beforeFreshSuccess = channel.getStatusFact("acct-p") ?? null;
      gateway.respondNext(successPayload);
      const recovered = await waitForFact(channel, "acct-p", (fact) => fact?.connection?.state === "connected", "recovered after pause");
      return { paused, pausedAt, afterRecovery: afterRecovery ?? null, beforeFreshSuccess, recovered };
    } finally {
      ac.abort();
      await monitor.catch(() => {});
    }
  } finally {
    await gateway.close();
  }
}

async function scenarioTwoAccounts() {
  const gatewayA = new LoopbackGateway();
  const gatewayB = new LoopbackGateway();
  await gatewayA.listen();
  await gatewayB.listen();
  try {
    saveAccount("acct-one", "tok-one", gatewayA.url);
    saveAccount("acct-two", "tok-two", gatewayB.url);
    const channel = new WeixinChannel();
    const acA = new AbortController();
    const acB = new AbortController();
    const monA = monitorWeixinProvider({
      baseUrl: gatewayA.url, cdnBaseUrl: "http://127.0.0.1:1", token: "tok-one", accountId: "acct-one",
      agent, abortSignal: acA.signal, log: noopLog,
    });
    const monB = monitorWeixinProvider({
      baseUrl: gatewayB.url, cdnBaseUrl: "http://127.0.0.1:1", token: "tok-two", accountId: "acct-two",
      agent, abortSignal: acB.signal, log: noopLog,
    });
    try {
      await gatewayA.waitForRequests(1);
      await gatewayB.waitForRequests(1);
      const whileBothWaiting = channel.getStatusFact(null) ?? null;
      gatewayA.respondNext(successPayload);
      const one = await waitForFact(channel, "acct-one", (fact) => fact?.connection?.state === "connected", "one connected");
      const afterOne = {
        one,
        two: channel.getStatusFact("acct-two") ?? null,
        nullFact: channel.getStatusFact(null) ?? null,
      };
      gatewayB.respondNext({ ret: 1, errcode: -1 });
      const two = await waitForFact(channel, "acct-two", (fact) => fact?.connection?.state === "reconnecting", "two reconnecting");
      return {
        whileBothWaiting,
        afterOne,
        two,
        oneStill: channel.getStatusFact("acct-one") ?? null,
        other: channel.getStatusFact("acct-other") ?? null,
      };
    } finally {
      acA.abort();
      acB.abort();
      await Promise.all([monA.catch(() => {}), monB.catch(() => {})]);
    }
  } finally {
    await gatewayA.close();
    await gatewayB.close();
  }
}


async function scenarioPauseSwitchRecover() {
  const gateway = new LoopbackGateway();
  await gateway.listen();
  try {
    saveAccount("acct-old", "stale-token", gateway.url);
    registerWeixinAccountId("acct-old");
    const channel = new WeixinChannel();
    const ac = new AbortController();
    const monitor = monitorWeixinProvider({
      baseUrl: gateway.url,
      cdnBaseUrl: "http://127.0.0.1:1",
      token: "stale-token",
      accountId: "acct-old",
      agent,
      abortSignal: ac.signal,
      log: noopLog,
      credentialRecoveryPollIntervalMs: 10,
    });
    try {
      await gateway.waitForRequests(1);
      gateway.respondNext({ ret: 0, errcode: -14, errmsg: "session expired" });
      const pausedOld = await waitForFact(channel, "acct-old", (fact) => fact?.connection?.state === "disconnected", "old paused");

      saveAccount("acct-new", "fresh-token", gateway.url);
      registerWeixinAccountId("acct-new");
      const oldAfterSwitch = await waitForFact(channel, "acct-old", (fact) => fact === undefined, "old cleared after switch");
      await gateway.waitForRequests(2);
      const newBeforeSuccess = channel.getStatusFact("acct-new") ?? null;
      gateway.respondNext(successPayload);
      const newConnected = await waitForFact(channel, "acct-new", (fact) => fact?.connection?.state === "connected", "new connected");
      return {
        pausedOld,
        oldAfterSwitch: oldAfterSwitch ?? null,
        newBeforeSuccess,
        newConnected,
        oldFinal: channel.getStatusFact("acct-old") ?? null,
      };
    } finally {
      ac.abort();
      await monitor.catch(() => {});
    }
  } finally {
    await gateway.close();
  }
}

const scenario = process.argv[2];
const handlers: Record<string, () => Promise<unknown>> = {
  "channel-wait-success-stop": scenarioChannelWaitSuccessStop,
  "failures-recover": scenarioFailuresRecover,
  "network-recover": scenarioNetworkRecover,
  "pause-recover": scenarioPauseRecover,
  "pause-switch-recover": scenarioPauseSwitchRecover,
  "two-accounts": scenarioTwoAccounts,
};
const handler = handlers[scenario ?? ""];
if (!handler) {
  console.error(`unknown scenario: ${scenario}`);
  process.exit(2);
}
const result = await handler();
console.log(`PROBE_RESULT=${JSON.stringify(result)}`);
