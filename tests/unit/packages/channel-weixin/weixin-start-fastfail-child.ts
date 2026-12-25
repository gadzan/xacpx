/**
 * IM-012 rework child probe. Runs in a FRESH process (spawned by
 * weixin-start-fastfail.test.ts) so module-level state and the
 * OPENCLAW_STATE_DIR/account index can never leak across the batch.
 *
 * Modes (argv[2]):
 *  - "unpaired": no credentials on disk. Overrides the weixin login
 *    export with a counting stub BEFORE importing the channel, then
 *    calls start(). On the pre-fix code this records loginCalls=1
 *    (the implicit QR pairing); on the fixed code start() must fail
 *    fast with the pairing guidance and loginCalls stays 0. The stub
 *    never touches the network and never emits a QR.
 *  - "configured": writes one account pointing at a loopback gateway
 *    the parent test serves, starts, waits until the gateway has seen
 *    a getUpdates poll, aborts, and reports settled + whether start
 *    rejected (it must NOT) + the account file hash before/after.
 *
 * Output: one JSON line on stdout prefixed with PROBE_RESULT=.
 */
import { mock } from "bun:test";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const mode = process.argv[2];
const stateDir = process.env.OPENCLAW_STATE_DIR ?? "";
const gatewayBase = process.env.IM012_GATEWAY_BASE ?? "";
const readyFile = process.env.IM012_READY_FILE ?? "";

function emit(payload: Record<string, unknown>): void {
  process.stdout.write(`PROBE_RESULT=${JSON.stringify(payload)}\n`);
}

const logger = {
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
    logger: logger as never,
  };
}

async function bounded<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_resolve, reject) => setTimeout(() => reject(new Error(`probe timeout after ${ms}ms`)), ms)),
  ]);
}

if (mode === "unpaired") {
  // Counting stand-in for the QR login entry point, installed with
  // mock.module on the exact module the channel imports its login
  // binding from (weixin/index) BEFORE the channel module loads, so in
  // a fresh process the channel's binding IS this stub. It never
  // touches the network and never emits a QR. Everything else the
  // channel imports from that module is forwarded to the real
  // implementations loaded first.
  const realWeixin = await import("../../../../packages/channel-weixin/src/weixin/index.js");
  let loginCalls = 0;
  mock.module("../../../../packages/channel-weixin/src/weixin/index.ts", () => ({
    ...realWeixin,
    login: async () => {
      loginCalls += 1;
      return "stub-account";
    },
  }));
  const { WeixinChannel } = await import("../../../../packages/channel-weixin/src/index.js");
  const channel = new WeixinChannel();
  const loggedInBefore = channel.isLoggedIn();
  let outcome: Record<string, unknown> = { settled: false };
  try {
    const raced = await bounded(
      channel.start(startInput()).then(
        () => ({ kind: "resolved" as const }),
        (error: unknown) => ({ kind: "rejected" as const, error }),
      ),
      4000,
    );
    outcome = raced.kind === "resolved"
      ? { settled: true, resolved: true }
      : {
          settled: true,
          resolved: false,
          rejected: true,
          message: raced.error instanceof Error ? raced.error.message : String(raced.error),
        };
  } catch (error) {
    outcome = { settled: false, timeout: true, message: error instanceof Error ? error.message : String(error) };
  }
  const accountsDir = path.join(stateDir, "openclaw-weixin", "accounts");
  emit({
    mode,
    loggedInBefore,
    loginCalls,
    ...outcome,
    loggedInAfter: channel.isLoggedIn(),
    accountsDirExists: fs.existsSync(accountsDir),
  });
  process.exit(0);
}

if (mode === "registry") {
  const { MessageChannelRegistry } = await import("../../../../src/channels/channel-registry.js");
  const { WeixinChannel } = await import("../../../../packages/channel-weixin/src/index.js");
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
  const registry = new MessageChannelRegistry([new WeixinChannel(), parallel] as never);
  const input = startInput();
  let startAllRejected = false;
  try {
    await bounded(registry.startAll(input as never), 5000);
  } catch {
    startAllRejected = true;
  }
  emit({
    mode,
    parallelStarted,
    failed: registry.failedStartupChannelIds(),
    startAllRejected,
  });
  process.exit(0);
}

if (mode === "configured") {
  const { saveWeixinAccount, registerWeixinAccountId } = await import(
    "../../../../packages/channel-weixin/src/weixin/auth/accounts.js"
  );
  saveWeixinAccount("acct-1", { token: "tok-im012", baseUrl: gatewayBase });
  registerWeixinAccountId("acct-1");
  const accountFile = path.join(stateDir, "openclaw-weixin", "accounts", "acct-1.json");
  const hashOf = () => createHash("sha256").update(fs.readFileSync(accountFile)).digest("hex");
  const hashBefore = hashOf();
  const { WeixinChannel } = await import("../../../../packages/channel-weixin/src/index.js");
  const channel = new WeixinChannel();
  const controller = new AbortController();
  let rejected: string | null = null;
  let resolved = false;
  const started = channel.start(startInput(controller.signal)).then(
    () => { resolved = true; },
    (error: unknown) => { rejected = error instanceof Error ? error.message : String(error); },
  );
  // Wait until the loopback gateway reports at least one getUpdates poll
  // (parent touches readyFile), with a hard budget.
  let sawPoll = false;
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (readyFile && fs.existsSync(readyFile)) { sawPoll = true; break; }
    if (rejected) break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  controller.abort();
  await bounded(started, 5000).catch(() => {});
  channel.stop();
  emit({
    mode,
    gatewayBase,
    sawPoll,
    rejected,
    resolved,
    hashBefore,
    hashAfter: fs.existsSync(accountFile) ? hashOf() : null,
    stillLoggedIn: channel.isLoggedIn(),
  });
  process.exit(0);
}

emit({ mode, error: "unknown mode" });
process.exit(2);
