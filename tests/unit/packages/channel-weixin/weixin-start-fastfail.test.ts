/**
 * IM-012 (B3a) regression, rework round.
 *
 * Why processes: the previous in-process version read the shared
 * OPENCLAW_STATE_DIR account index, so in a whole-directory batch run
 * other tests' `stale-acct` leaked in, isLoggedIn() flipped true, and
 * the monitor happily polled the REAL ilink gateway. Each case below
 * therefore runs the real channel code in a FRESH child process
 * (weixin-start-fastfail-child.ts) with its own state dir, over a
 * loopback-only gateway this file serves. No test in this file can
 * reach a real gateway or emit a QR, in any batch order.
 *
 * Assertions never swallow rejection: the configured case requires
 * start() to still be pending with a poll observed before abort, and
 * to resolve (not reject) after abort.
 */
import { expect, test } from "bun:test";
import { createServer, type Server } from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const childScript = path.join(import.meta.dir, "weixin-start-fastfail-child.ts");
const repoRoot = path.resolve(import.meta.dir, "../../../..");

interface ProbeResult {
  mode: string;
  loginCalls?: number;
  settled?: boolean;
  resolved?: boolean;
  rejected?: boolean;
  message?: string;
  loggedInBefore?: boolean;
  loggedInAfter?: boolean;
  accountsDirExists?: boolean;
  sawPoll?: boolean;
  hashBefore?: string;
  hashAfter?: string | null;
  stillLoggedIn?: boolean;
}

async function runChild(mode: "unpaired" | "configured", env: Record<string, string>): Promise<ProbeResult> {
  const proc = Bun.spawn({
    cmd: [process.execPath, childScript, mode],
    cwd: repoRoot,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, ...env },
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (exitCode !== 0) {
    throw new Error(`child probe ${mode} exited ${exitCode}\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`);
  }
  const line = stdout.split("\n").find((entry) => entry.startsWith("PROBE_RESULT="));
  if (!line) throw new Error(`child probe ${mode} emitted no result\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`);
  return JSON.parse(line.slice("PROBE_RESULT=".length)) as ProbeResult;
}

function makeStateDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "xacpx-im012-child-"));
}

/** Loopback gateway answering getupdates with an empty, healthy long-poll. */
async function serveGateway(): Promise<{ base: string; polls: () => number; close: () => Promise<void> }> {
  let polls = 0;
  const server: Server = createServer((req, res) => {
    const url = req.url ?? "";
    if (url.includes("getupdates")) {
      polls += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ret: 0, msgs: [], get_updates_buf: "" }));
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ ret: -1, errmsg: "not-found" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("loopback gateway has no port");
  return {
    base: `http://127.0.0.1:${address.port}`,
    polls: () => polls,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test("unpaired start fails fast, never calls login (child process, counting stub)", async () => {
  const stateDir = makeStateDir();
  try {
    const result = await runChild("unpaired", { OPENCLAW_STATE_DIR: stateDir });
    // The stub locks the old behavior: pre-fix code records loginCalls=1
    // (verified against a5484ddc channel.ts: implicit await login()).
    expect(result.loggedInBefore).toBe(false);
    expect(result.loginCalls).toBe(0);
    expect(result.settled).toBe(true);
    expect(result.resolved).toBe(false);
    expect(result.rejected).toBe(true);
    expect(result.message).toContain("xacpx channel login weixin");
    expect(result.loggedInAfter).toBe(false);
    expect(result.accountsDirExists).toBe(false);
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("configured account polls the loopback gateway, aborts cleanly, credentials untouched", async () => {
  const stateDir = makeStateDir();
  const readyFile = path.join(stateDir, "poll-seen.flag");
  const gateway = await serveGateway();
  // Bridge: the child watches readyFile, so flip it on the first poll.
  const watcher = setInterval(() => {
    if (gateway.polls() > 0 && !fs.existsSync(readyFile)) fs.writeFileSync(readyFile, "1");
  }, 10);
  try {
    const result = await runChild("configured", {
      OPENCLAW_STATE_DIR: stateDir,
      IM012_GATEWAY_BASE: gateway.base,
      IM012_READY_FILE: readyFile,
    });
    // Observation, not swallowing: a normal poll really happened...
    expect(result.sawPoll).toBe(true);
    expect(gateway.polls()).toBeGreaterThan(0);
    // ...start did NOT reject early (no catch-to-value masking)...
    expect(result.rejected).toBeNull();
    // ...and after abort it settled by resolving normally.
    expect(result.resolved).toBe(true);
    // Credentials and single-element index survive start/stop intact.
    expect(result.hashAfter).toBe(result.hashBefore);
    expect(result.stillLoggedIn).toBe(true);
  } finally {
    clearInterval(watcher);
    await gateway.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("registry records the unpaired failure and a parallel channel still starts", async () => {
  // Real channel + real registry, still in a fresh child process with
  // its own empty state dir (no stub weixin): the fixed channel fails
  // fast, the registry records exactly ["weixin"], and the parallel
  // channel's start ran. startAll itself must NOT reject here — one
  // of two channels failing is a recorded partial failure, not a
  // daemon failure (registry throws only when ALL channels fail).
  const stateDir = makeStateDir();
  try {
    const result = await runChild("registry", { OPENCLAW_STATE_DIR: stateDir }) as ProbeResult & {
      parallelStarted?: boolean;
      failed?: string[];
      startAllRejected?: boolean;
    };
    expect(result.parallelStarted).toBe(true);
    expect(result.failed).toEqual(["weixin"]);
    expect(result.startAllRejected).toBe(false);
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});
