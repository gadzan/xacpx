import { expect, test } from "bun:test";

import { FeishuChannel } from "../../../../packages/channel-feishu/src/channel";
import type { FeishuLarkClient } from "../../../../packages/channel-feishu/src/lark-client";

const FAKE_SECRET = "FAKESECRETVALUE-im018";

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
    warn: async () => {},
    error: async () => {},
    debug: async () => {},
    cleanup: async () => {},
    flush: async () => {},
  } as never;
}

function makeClient(probeBot: () => Promise<{ botOpenId?: string; botName?: string }>): FeishuLarkClient {
  return {
    sdk: { im: { message: { reply: async () => ({ data: {} }), create: async () => ({ data: {} }) } } } as never,
    probeBot,
    getChatOwner: async () => undefined,
    startWS: async () => {},
    stop: () => {},
  };
}

const feishuConfig = {
  appId: "cli_test",
  appSecret: "secret_test",
  domain: "feishu",
  requireMention: true,
  textMessageFormat: "text" as const,
  dedupTtlMs: 43_200_000,
  dedupMaxEntries: 5000,
};

function verifyOpts(signal?: AbortSignal, timeoutMs = 5000) {
  return { signal: signal ?? new AbortController().signal, timeoutMs };
}

async function startedChannel(probeBot: FeishuLarkClient["probeBot"]) {
  const channel = new FeishuChannel(feishuConfig, { createClient: () => makeClient(probeBot) });
  const abort = new AbortController();
  const startPromise = channel.start({
    agent: { chat: async () => ({ text: "" }) } as never,
    abortSignal: abort.signal,
    quota: createNoopQuota() as never,
    logger: createNoopLogger(),
  });
  return { channel, abort, startPromise };
}

test("startup probe success records verified; connection stays unknown", async () => {
  const { channel, abort, startPromise } = await startedChannel(async () => ({ botOpenId: "ou_bot" }));
  try {
    const deadline = Date.now() + 3000;
    while (channel.getStatusFact?.("default")?.lastVerification?.result !== "verified") {
      if (Date.now() > deadline) throw new Error("startup verification not recorded");
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    const fact = channel.getStatusFact?.("default");
    expect(fact?.lastVerification?.result).toBe("verified");
    // WS start has no observable ready event: ping success is never connected.
    expect(fact?.connection).toBeUndefined();
  } finally {
    abort.abort();
    await channel.stop("shutdown").catch(() => {});
    await startPromise.catch(() => {});
  }
});

test("explicit verify reuses ping: verified / auth / network / timeout / cancel", async () => {
  let mode: "ok" | "auth" | "network" | "hang" = "ok";
  const { channel, abort, startPromise } = await startedChannel(async () => {
    if (mode === "ok") return { botOpenId: "ou_bot" };
    if (mode === "auth") throw Object.assign(new Error(`401 invalid app secret ${FAKE_SECRET}`), { status: 401 });
    if (mode === "network") throw Object.assign(new Error("ECONNREFUSED"), { status: 503 });
    return await new Promise<{ botOpenId?: string }>((resolve) => {
      const timer = setTimeout(() => resolve({ botOpenId: "late" }), 60_000);
      if (typeof timer.unref === "function") timer.unref();
    });
  });
  try {
    // Let the startup probe (mode=ok) settle.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await channel.verifyAccount!("default", verifyOpts())).toEqual({ status: "verified" });
    expect(channel.getStatusFact?.("default")?.connection).toBeUndefined();

    mode = "auth";
    expect(await channel.verifyAccount!("default", verifyOpts())).toEqual({ status: "failed", errorCode: "auth_rejected" });
    expect(channel.getStatusFact?.("default")?.lastVerification).toMatchObject({ result: "failed", errorCode: "auth_rejected" });
    expect(JSON.stringify(channel.getStatusFact?.("default"))).not.toContain(FAKE_SECRET);

    mode = "network";
    expect(await channel.verifyAccount!("default", verifyOpts())).toEqual({ status: "failed", errorCode: "network_unreachable" });

    mode = "hang";
    const factBefore = channel.getStatusFact?.("default")?.lastVerification;
    expect(await channel.verifyAccount!("default", { signal: new AbortController().signal, timeoutMs: 30 })).toEqual({ status: "failed", errorCode: "timeout" });
    // The timeout probe COMPLETED (failure verdict recorded); only the
    // cancel below must leave the stored fact untouched.
    const factAfterTimeout = channel.getStatusFact?.("default")?.lastVerification;
    expect(factAfterTimeout).toMatchObject({ result: "failed", errorCode: "timeout" });
    void factBefore;
    const controller = new AbortController();
    const cancelling = channel.verifyAccount!("default", { signal: controller.signal, timeoutMs: 60_000 });
    controller.abort();
    expect(await cancelling).toEqual({ status: "cancelled" });
    expect(channel.getStatusFact?.("default")?.lastVerification).toEqual(factAfterTimeout);
  } finally {
    abort.abort();
    await channel.stop("shutdown").catch(() => {});
    await startPromise.catch(() => {});
  }
});

test("startup probe failure records the desensitized code without blocking start", async () => {
  const { channel, abort, startPromise } = await startedChannel(async () => {
    throw Object.assign(new Error("401 bad credentials token=TOPSECRETVALUE"), { status: 401 });
  });
  try {
    const deadline = Date.now() + 3000;
    while (channel.getStatusFact?.("default")?.lastVerification === undefined) {
      if (Date.now() > deadline) throw new Error("startup failure not recorded");
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    const fact = channel.getStatusFact?.("default");
    expect(fact?.lastVerification).toMatchObject({ result: "failed", errorCode: "auth_rejected" });
    expect(JSON.stringify(fact)).not.toContain("TOPSECRETVALUE");
    expect(fact?.connection).toBeUndefined();
  } finally {
    abort.abort();
    await channel.stop("shutdown").catch(() => {});
    await startPromise.catch(() => {});
  }
});

test("two accounts verify independently; stop clears facts", async () => {
  const channel = new FeishuChannel(
    { accounts: { a: { appId: "cli_a", appSecret: "s1" }, b: { appId: "cli_b", appSecret: "s2" } } },
    {
      createClient: (account) => makeClient(async () => {
        if (account.accountId === "b") throw Object.assign(new Error("network down"), { status: 503 });
        return { botOpenId: "ou_a" };
      }),
    },
  );
  const abort = new AbortController();
  const startPromise = channel.start({
    agent: { chat: async () => ({ text: "" }) } as never,
    abortSignal: abort.signal,
    quota: createNoopQuota() as never,
    logger: createNoopLogger(),
  });
  try {
    const deadline = Date.now() + 3000;
    while (channel.getStatusFact?.("a")?.lastVerification === undefined || channel.getStatusFact?.("b")?.lastVerification === undefined) {
      if (Date.now() > deadline) throw new Error("both startup facts not recorded");
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    expect(channel.getStatusFact?.("a")?.lastVerification?.result).toBe("verified");
    expect(channel.getStatusFact?.("b")?.lastVerification).toMatchObject({ result: "failed", errorCode: "network_unreachable" });
    expect(await channel.verifyAccount!("a", verifyOpts())).toEqual({ status: "verified" });
    expect(await channel.verifyAccount!("b", verifyOpts())).toEqual({ status: "failed", errorCode: "network_unreachable" });
    expect(channel.getStatusFact?.("a")?.lastVerification?.result).toBe("verified");
    expect(channel.getStatusFact?.("a")?.connection).toBeUndefined();
    await channel.stop("shutdown");
    expect(channel.getStatusFact?.("a")).toBeUndefined();
    expect(channel.getStatusFact?.("b")).toBeUndefined();
  } finally {
    abort.abort();
    await startPromise.catch(() => {});
  }
});
