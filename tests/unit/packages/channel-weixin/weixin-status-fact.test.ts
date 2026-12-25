/**
 * IM-023: real getUpdates outcomes map to per-account getStatusFact.
 *
 * Each case runs in a fresh child process (weixin-status-fact-child.ts) with
 * an isolated HOME/state dir and loopback-only gateway. That keeps sibling
 * tests' module mocks and account indexes out of this file and guarantees no
 * real QR flow or external gateway is ever reachable, regardless of batch order.
 */
import { expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const childScript = path.join(import.meta.dir, "weixin-status-fact-child.ts");
const repoRoot = path.resolve(import.meta.dir, "../../../..");

async function runScenario(scenario: string): Promise<any> {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "xacpx-im023-status-"));
  try {
    const proc = Bun.spawn({
      cmd: [process.execPath, childScript, scenario],
      cwd: repoRoot,
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        HOME: stateDir,
        OPENCLAW_STATE_DIR: stateDir,
        CLAWDBOT_STATE_DIR: stateDir,
        OPENCLAW_CONFIG: path.join(stateDir, "openclaw.json"),
      },
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (exitCode !== 0) {
      throw new Error(`child scenario ${scenario} exited ${exitCode}\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`);
    }
    const line = stdout.split("\n").find((entry) => entry.startsWith("PROBE_RESULT="));
    if (!line) throw new Error(`child scenario ${scenario} emitted no result\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`);
    return JSON.parse(line.slice("PROBE_RESULT=".length));
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
}

test("waiting stays unknown, first real getUpdates success lights only that account, stop clears facts", async () => {
  const result = await runScenario("channel-wait-success-stop");
  // Configured credentials and login state never light connection or verification.
  expect(result.before).toEqual({ loggedIn: true, acctA: null, acctB: null, nullFact: null });
  // First poll in flight, no success observed yet: still unknown.
  expect(result.waiting).toEqual({ acctA: null, acctB: null, nullFact: null });
  expect(result.afterSuccess.connected).toEqual({ connection: { state: "connected" } });
  expect(result.afterSuccess.lastVerification).toBeNull();
  expect(result.afterSuccess.acctB).toBeNull();
  expect(result.afterSuccess.nullFact).toEqual({ connection: { state: "connected" } });
  expect(result.afterStop).toEqual({ acctA: null, nullFact: null });
  expect(result.requestsAtStop).toBe(2);
  expect(result.requestsLater).toBe(2);
});

test("repeated getUpdates failures report reconnecting with backoff retryAt, then success recovers", async () => {
  const result = await runScenario("failures-recover");
  expect(result.initial).toBeNull();
  expect(result.first.connection.state).toBe("reconnecting");
  expect(result.first.connection.errorCode).toBe("disconnected");
  expect(result.first.connection.retryAt).toBeGreaterThanOrEqual(result.firstAt);
  expect(result.backoff.connection.state).toBe("reconnecting");
  expect(result.backoff.connection.errorCode).toBe("disconnected");
  expect(result.backoff.connection.retryAt).toBeGreaterThan(result.first.connection.retryAt + 40);
  expect(result.recovered).toEqual({ connection: { state: "connected" } });
  expect(result.lastVerification).toBeNull();
});

test("thrown network failures report reconnecting network_unreachable then recover", async () => {
  const result = await runScenario("network-recover");
  expect(result.failed.connection.state).toBe("reconnecting");
  expect(result.failed.connection.errorCode).toBe("network_unreachable");
  expect(result.failed.connection.retryAt).toBeGreaterThan(result.failedAt);
  expect(result.connected).toEqual({ connection: { state: "connected" } });
});

test("platform -14 pause is explicit and recovery waits for a fresh success before connected", async () => {
  const result = await runScenario("pause-recover");
  expect(result.paused.connection.state).toBe("disconnected");
  expect(result.paused.connection.errorCode).toBe("auth_rejected");
  expect(result.paused.connection.retryAt).toBeGreaterThan(result.pausedAt + 30 * 60_000);
  expect(result.afterRecovery).toBeNull();
  expect(result.beforeFreshSuccess).toBeNull();
  expect(result.recovered).toEqual({ connection: { state: "connected" } });
});

test("two accounts keep independent facts and null never guesses between them", async () => {
  const result = await runScenario("two-accounts");
  expect(result.whileBothWaiting).toBeNull();
  expect(result.afterOne.one).toEqual({ connection: { state: "connected" } });
  expect(result.afterOne.two).toBeNull();
  expect(result.afterOne.nullFact).toBeNull();
  expect(result.two.connection.state).toBe("reconnecting");
  expect(result.two.connection.errorCode).toBe("disconnected");
  expect(result.oneStill).toEqual({ connection: { state: "connected" } });
  expect(result.other).toBeNull();
});

test("platform pause recovery that switches accounts clears the old account fact and starts new unknown", async () => {
  const result = await runScenario("pause-switch-recover");
  expect(result.pausedOld.connection.state).toBe("disconnected");
  expect(result.pausedOld.connection.errorCode).toBe("auth_rejected");
  expect(result.oldAfterSwitch).toBeNull();
  expect(result.newBeforeSuccess).toBeNull();
  expect(result.newConnected).toEqual({ connection: { state: "connected" } });
  expect(result.oldFinal).toBeNull();
});
