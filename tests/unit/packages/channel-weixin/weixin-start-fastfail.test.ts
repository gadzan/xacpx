import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { MessageChannelRegistry } from "../../../../src/channels/channel-registry";
import { WeixinChannel } from "../../../../packages/channel-weixin/src/index.js";

let stateDir = "";
let previousStateDir: string | undefined;

beforeEach(() => {
  stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "xacpx-im012-weixin-"));
  previousStateDir = process.env.OPENCLAW_STATE_DIR;
  process.env.OPENCLAW_STATE_DIR = stateDir;
});

afterEach(() => {
  if (previousStateDir === undefined) delete process.env.OPENCLAW_STATE_DIR;
  else process.env.OPENCLAW_STATE_DIR = previousStateDir;
  fs.rmSync(stateDir, { recursive: true, force: true });
});

const fakeLogger = {
  info: async () => {},
  error: async () => {},
  debug: async () => {},
  cleanup: async () => {},
  flush: async () => {},
};

function startInput(signal?: AbortSignal) {
  return {
    agent: { chat: async () => ({ text: "ok" }) } as never,
    abortSignal: signal ?? new AbortController().signal,
    quota: {} as never,
    logger: fakeLogger as never,
  };
}

/** Race a promise against a short budget so a hanging start fails fast instead of wedging the suite. */
async function settleWithin<T>(promise: Promise<T>, ms = 1500): Promise<{ settled: true; value: T } | { settled: false }> {
  return Promise.race([
    promise.then((value) => ({ settled: true as const, value })),
    new Promise<{ settled: false }>((resolve) => setTimeout(() => resolve({ settled: false }), ms)),
  ]);
}

test("start without credentials fails fast with pairing guidance and never starts QR login", async () => {
  const channel = new WeixinChannel();
  expect(channel.isLoggedIn()).toBe(false);

  const outcome = await settleWithin(channel.start(startInput()).catch((error: unknown) => error));
  expect(outcome.settled).toBe(true);
  const error = (outcome as { value: unknown }).value;
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).message).toContain("xacpx channel login weixin");
  // No account files were created by a phantom login, and stop stays a no-op.
  expect(channel.isLoggedIn()).toBe(false);
  expect(fs.existsSync(path.join(stateDir, "openclaw-weixin", "accounts"))).toBe(false);
});

test("registry records the unpaired weixin failure and a parallel channel still starts", async () => {
  const weixin = new WeixinChannel();
  let parallelStarted = false;
  const parallel = {
    id: "parallel",
    isLoggedIn: () => true,
    login: async () => "parallel",
    logout: () => {},
    start: async () => { parallelStarted = true; },
    notifyTaskCompletion: async () => {},
    notifyTaskProgress: async () => {},
    sendCoordinatorMessage: async () => {},
  };
  const registry = new MessageChannelRegistry([weixin, parallel as never]);
  const outcome = await settleWithin(registry.startAll(startInput()).catch((error: unknown) => error));
  expect(outcome.settled).toBe(true);
  expect(parallelStarted).toBe(true);
  expect(registry.failedStartupChannelIds()).toEqual(["weixin"]);
});

test("configured account still starts its monitor and stop keeps credentials", async () => {
  const { saveWeixinAccount, registerWeixinAccountId, listWeixinAccountIds } = await import(
    "../../../../packages/channel-weixin/src/weixin/auth/accounts.js"
  );
  saveWeixinAccount("acct-1", { token: "tok-1", baseUrl: "https://example.invalid" });
  registerWeixinAccountId("acct-1");
  const channel = new WeixinChannel();
  expect(channel.isLoggedIn()).toBe(true);

  const controller = new AbortController();
  const started = channel.start(startInput(controller.signal));
  // Give the monitor a tick to enter its poll loop, then stop via signal.
  await new Promise((resolve) => setTimeout(resolve, 50));
  controller.abort();
  const outcome = await settleWithin(started.catch((error: unknown) => error), 3000);
  expect(outcome.settled).toBe(true);
  channel.stop();
  expect(listWeixinAccountIds()).toEqual(["acct-1"]); // index single-element behavior untouched
  expect(fs.existsSync(path.join(stateDir, "openclaw-weixin", "accounts", "acct-1.json"))).toBe(true);
});
