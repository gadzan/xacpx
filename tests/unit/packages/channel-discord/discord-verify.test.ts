import { beforeAll, expect, test } from "bun:test";

import { DiscordChannel } from "../../../../packages/channel-discord/src/channel";
import type { DiscordClientLike } from "../../../../packages/channel-discord/src/discord-client";
import { registerKnownChannelId } from "../../../../src/channels/channel-scope";
import type { ChannelStartInput } from "xacpx/plugin-api";

beforeAll(() => {
  registerKnownChannelId("discord");
});

function makeLogger() {
  return {
    info: async () => {},
    warn: async () => {},
    error: async () => {},
    debug: async () => {},
    cleanup: async () => {},
    flush: async () => {},
  } as never;
}

function makeStartInput(abort: AbortController): ChannelStartInput {
  return {
    logger: makeLogger(),
    abortSignal: abort.signal,
    agent: null,
    activeTurns: null,
    sessions: null,
    quota: null,
    locale: "en",
  } as unknown as ChannelStartInput;
}

interface FakeDiscordClient extends DiscordClientLike {
  verifyWithTokenCalls: string[];
  ready: boolean;
}

function makeClient(overrides: Partial<FakeDiscordClient> = {}): FakeDiscordClient {
  const client: FakeDiscordClient = {
    verifyWithTokenCalls: [],
    ready: true,
    start: async () => ({ botUserId: "bot1", botTag: "Bot#0001" }),
    probeBot: async () => ({ botUserId: "bot1", botTag: "Bot#0001" }),
    sendMessage: async () => ({ messageId: "m1" }),
    editMessage: async () => {},
    deleteMessage: async () => {},
    startTyping: async () => () => {},
    addReaction: async () => {},
    destroy: async () => {},
    verifyWithToken: async (token: string) => {
      client.verifyWithTokenCalls.push(token);
      return { botUserId: "bot1" };
    },
    ...overrides,
  };
  (client as unknown as { isReady: () => boolean }).isReady = () => client.ready;
  return client;
}

async function waitFor(cond: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error("waitFor timed out");
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

function verifyOpts(signal?: AbortSignal, timeoutMs = 5000) {
  return { signal: signal ?? new AbortController().signal, timeoutMs };
}

test("explicit verify uses the stored token REST identity and records verified", async () => {
  const client = makeClient();
  const abort = new AbortController();
  const ch = new DiscordChannel({ token: "fake-token" }, { createClient: () => client });
  const startPromise = ch.start(makeStartInput(abort));
  try {
    await waitFor(() => ch.getStatusFact?.("default")?.connection?.state === "connected");
    // Startup alone records no verdict (IM-013): only explicit verifies do.
    expect(ch.getStatusFact?.("default")?.lastVerification).toBeUndefined();
    const outcome = await ch.verifyAccount!(null, verifyOpts());
    expect(outcome).toEqual({ status: "verified" });
    expect(client.verifyWithTokenCalls).toContain("fake-token");
    expect(ch.getStatusFact?.("default")?.lastVerification?.result).toBe("verified");
  } finally {
    abort.abort();
    await ch.stop("shutdown").catch(() => {});
    await startPromise.catch(() => {});
  }
});

test("startup login records no verdict; isReady alone lights connection", async () => {
  const client = makeClient();
  const abort = new AbortController();
  const ch = new DiscordChannel({ token: "fake-token" }, { createClient: () => client });
  const startPromise = ch.start(makeStartInput(abort));
  try {
    await waitFor(() => ch.getStatusFact?.("default")?.connection?.state === "connected");
    // IM-013: connecting is not verifying — startup leaves verification
    // untouched until an explicit probe completes.
    expect(ch.getStatusFact?.("default")?.lastVerification).toBeUndefined();
    expect(await ch.verifyAccount!(null, verifyOpts())).toEqual({ status: "verified" });
    expect(ch.getStatusFact?.("default")?.lastVerification?.result).toBe("verified");
    client.ready = false;
    expect(ch.getStatusFact?.("default")?.connection).toEqual({ state: "disconnected" });
    client.ready = true;
    expect(ch.getStatusFact?.("default")?.connection).toEqual({ state: "connected" });
  } finally {
    abort.abort();
    await ch.stop("shutdown").catch(() => {});
    await startPromise.catch(() => {});
  }
});

test("401 probe records auth_rejected; startup alone recorded none", async () => {
  const err = Object.assign(new Error("401 Unauthorized"), { status: 401 });
  const client = makeClient({
    verifyWithToken: async () => { throw err; },
  });
  const abort = new AbortController();
  const ch = new DiscordChannel({ token: "bad-token" }, { createClient: () => client });
  const startPromise = ch.start(makeStartInput(abort));
  try {
    await waitFor(() => ch.getStatusFact?.("default")?.connection?.state === "connected");
    expect(ch.getStatusFact?.("default")?.lastVerification).toBeUndefined();
    const outcome = await ch.verifyAccount!(null, verifyOpts());
    expect(outcome).toEqual({ status: "failed", errorCode: "auth_rejected" });
    expect(ch.getStatusFact?.("default")?.lastVerification).toMatchObject({ result: "failed", errorCode: "auth_rejected" });
  } finally {
    abort.abort();
    await ch.stop("shutdown").catch(() => {});
    await startPromise.catch(() => {});
  }
});

test("network failure and timeout stay distinct; cancel records nothing", async () => {
  let mode: "network" | "timeout" | "hang" = "network";
  const client = makeClient({
    verifyWithToken: async (_token: string, opts?: { signal?: AbortSignal }) => {
      if (mode === "network") throw Object.assign(new Error("ECONNREFUSED"), { status: 503 });
      if (mode === "timeout") throw Object.assign(new Error("request timed out"), { name: "AbortError" });
      // Hang like a stalled fetch: settles only when aborted. The channel's
      // own deadline/cancel must win the race against it.
      return await new Promise<{ botUserId: string }>((resolve, reject) => {
        const timer = setTimeout(() => resolve({ botUserId: "late" }), 60_000);
        if (typeof timer.unref === "function") timer.unref();
        opts?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
      });
    },
  });
  const abort = new AbortController();
  const ch = new DiscordChannel({ token: "fake-token" }, { createClient: () => client });
  const startPromise = ch.start(makeStartInput(abort));
  try {
    await waitFor(() => ch.getStatusFact?.("default")?.connection?.state === "connected");
    expect(ch.getStatusFact?.("default")?.lastVerification).toBeUndefined();
    expect(await ch.verifyAccount!(null, verifyOpts())).toEqual({ status: "failed", errorCode: "network_unreachable" });
    mode = "timeout";
    expect(await ch.verifyAccount!(null, verifyOpts())).toEqual({ status: "failed", errorCode: "timeout" });

    mode = "hang";
    const verifiedAtBefore = ch.getStatusFact?.("default")?.lastVerification;
    const controller = new AbortController();
    const slowTimeout = ch.verifyAccount!(null, { signal: controller.signal, timeoutMs: 30 });
    expect(await slowTimeout).toEqual({ status: "failed", errorCode: "timeout" });
    // The timeout probe COMPLETED (with a failure verdict), so it may
    // replace the stored fact; only the cancel below must not.
    const factAfterTimeout = ch.getStatusFact?.("default")?.lastVerification;
    expect(factAfterTimeout).toMatchObject({ result: "failed", errorCode: "timeout" });
    const cancelController = new AbortController();
    const cancelling = ch.verifyAccount!(null, { signal: cancelController.signal, timeoutMs: 60_000 });
    cancelController.abort();
    expect(await cancelling).toEqual({ status: "cancelled" });
    expect(ch.getStatusFact?.("default")?.lastVerification).toEqual(factAfterTimeout);
    void verifiedAtBefore;
  } finally {
    abort.abort();
    await ch.stop("shutdown").catch(() => {});
    await startPromise.catch(() => {});
  }
});

test("two configured accounts verify independently and never cross facts", async () => {
  const byAccount = new Map<string, FakeDiscordClient>();
  const ch = new DiscordChannel(
    { accounts: { a: { token: "tok-a" }, b: { token: "tok-b" } } },
    {
      identifyStaggerMs: 0,
      createClient: (account) => {
        const client = makeClient({
          verifyWithToken: async (token: string) => {
            client.verifyWithTokenCalls.push(token);
            if (token === "tok-b") throw Object.assign(new Error("401"), { status: 401 });
            return { botUserId: `bot-${account.accountId}` };
          },
        });
        byAccount.set(account.accountId, client);
        return client;
      },
    },
  );
  const abort = new AbortController();
  const startPromise = ch.start(makeStartInput(abort));
  try {
    await waitFor(() => ch.getStatusFact?.("a")?.connection?.state === "connected" && ch.getStatusFact?.("b")?.connection?.state === "connected");
    expect(ch.getStatusFact?.("a")?.lastVerification).toBeUndefined();
    expect(ch.getStatusFact?.("b")?.lastVerification).toBeUndefined();
    expect(await ch.verifyAccount!("a", verifyOpts())).toEqual({ status: "verified" });
    expect(await ch.verifyAccount!("b", verifyOpts())).toEqual({ status: "failed", errorCode: "auth_rejected" });
    expect(ch.getStatusFact?.("a")?.lastVerification?.result).toBe("verified");
    expect(ch.getStatusFact?.("b")?.lastVerification).toMatchObject({ result: "failed", errorCode: "auth_rejected" });
    expect(byAccount.get("a")!.verifyWithTokenCalls).toEqual(["tok-a"]);
    expect(byAccount.get("b")!.verifyWithTokenCalls).toEqual(["tok-b"]);
  } finally {
    abort.abort();
    await ch.stop("shutdown").catch(() => {});
    await startPromise.catch(() => {});
  }
});

test("stop and logout clear connection and verification facts", async () => {
  const client = makeClient();
  const abort = new AbortController();
  const ch = new DiscordChannel({ token: "fake-token" }, { createClient: () => client });
  const startPromise = ch.start(makeStartInput(abort));
  try {
    await waitFor(() => ch.getStatusFact?.("default")?.connection?.state === "connected");
    expect(await ch.verifyAccount!(null, verifyOpts())).toEqual({ status: "verified" });
    await ch.stop("shutdown");
    expect(ch.getStatusFact?.("default")?.connection).toBeUndefined();
    expect(ch.getStatusFact?.("default")?.lastVerification).toBeUndefined();
  } finally {
    abort.abort();
    await startPromise.catch(() => {});
  }
});
