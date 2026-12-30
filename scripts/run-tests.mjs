import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { performance } from "node:perf_hooks";

import {
  buildPrebuildPlan,
  buildTestPlan,
  isSerialTestStep,
  partitionTestPlan,
  resolveTestConcurrency,
} from "./run-tests-lib.mjs";

const root = process.argv[2] ?? "tests/unit";

// Per-step wall-clock cap. A single hung test file (e.g. a leaked socket/handle
// that never lets the process exit) otherwise wedges the whole run until the CI
// job timeout — burning ~30min and hiding which file is at fault. Fail the step
// here instead, naming the command, so CI fails fast and points at the culprit.
// Declared before the first runStep() call below (const is not hoisted).
// tests/compat spawns real acpx processes with a mock ACP agent (ensure, prompt,
// cancel, close per transport); the full file legitimately runs past the unit
// budget, so it gets its own larger cap.
const STEP_TIMEOUT_MS = Number(
  process.env.RUN_TESTS_STEP_TIMEOUT_MS ?? (root === "tests/compat" ? 600_000 : 180_000),
);

const REQUIRED_PREBUILD_OUTPUTS = [
  "dist/plugin-api.d.ts",
  "dist/plugin-api.js",
  "packages/control-bridge/dist/index.js",
  "packages/control-bridge/dist/index.d.ts",
  "packages/channel-relay/dist/index.js",
  "packages/channel-relay/dist/index.d.ts",
  "packages/channel-relay/dist/terminal.js",
  "packages/channel-relay/dist/terminal.d.ts",
];

for (const step of buildPrebuildPlan()) {
  const result = await runStep(step, { capture: false });
  if (!result.ok) {
    reportFailures([result]);
    process.exit(1);
  }
}

const missingOutputs = REQUIRED_PREBUILD_OUTPUTS.filter((file) => !existsSync(file));
if (missingOutputs.length > 0) {
  process.stderr.write(
    `[run-tests] PREBUILD ERROR: required outputs are missing after prebuild:\n${missingOutputs
      .map((file) => `  - ${file}`)
      .join("\n")}\n`,
  );
  process.exit(1);
}

const plan = buildTestPlan(root);
const { preflight, tests, tail } = partitionTestPlan(plan);
const concurrentTests = tests.filter((step) => !isSerialTestStep(step));
const serialTests = tests.filter((step) => isSerialTestStep(step));
const concurrency = resolveTestConcurrency(root);

for (const step of preflight) {
  const result = await runStep(step, { capture: true });
  if (!result.ok) {
    reportFailures([result]);
    process.exit(1);
  }
}

const failures = [];
let firstFailure = false;

const recordResult = (result) => {
  if (!result.ok) {
    firstFailure = true;
    failures.push(result);
  }
};

let nextIndex = 0;
const workerCount = Math.min(concurrency, concurrentTests.length);
const workers = Array.from({ length: workerCount }, async () => {
  while (!firstFailure) {
    const index = nextIndex;
    if (index >= concurrentTests.length) {
      return;
    }
    nextIndex += 1;
    const result = await runStep(concurrentTests[index], { capture: true, order: index });
    recordResult(result);
  }
});

await Promise.all(workers);

if (failures.length > 0) {
  reportFailures(failures);
  process.exit(1);
}

for (const [index, step] of serialTests.entries()) {
  const result = await runStep(step, { capture: true, order: tests.length + index });
  if (!result.ok) {
    reportFailures([result]);
    process.exit(1);
  }
}

if (root === "tests/unit") {
  const webResult = await runStep(
    { command: "bun", args: ["run", "test:web"] },
    { capture: true, order: tests.length },
  );
  if (!webResult.ok) {
    reportFailures([webResult]);
    process.exit(1);
  }
  process.stdout.write("[run-tests] web tests passed\n");
}

for (const step of tail) {
  const result = await runStep(step, { capture: true });
  if (!result.ok) {
    reportFailures([result]);
    process.exit(1);
  }
}

process.stdout.write(
  `[run-tests] ${tests.length} backend test file(s) passed (concurrency ${concurrency})\n`,
);
if (tail.length > 0) {
  process.stdout.write(`[run-tests] ${tail.length} tail step(s) passed\n`);
}

function runStep(step, { capture, order = null }) {
  return new Promise((resolve) => {
    const started = performance.now();
    const detached = process.platform !== "win32";
    let child;

    try {
      child = spawn(step.command, step.args, {
        stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
        detached,
        ...(process.platform === "win32" ? { shell: true } : {}),
      });
    } catch (error) {
      resolve({
        step,
        order,
        ok: false,
        code: null,
        signal: null,
        timedOut: false,
        spawnError: error,
        durationMs: Math.round(performance.now() - started),
        timeoutMs: STEP_TIMEOUT_MS,
        captured: capture,
        stdout: "",
        stderr: "",
      });
      return;
    }

    const stdoutChunks = [];
    const stderrChunks = [];
    let timedOut = false;
    let settled = false;
    let spawnError = null;
    let killTimer = null;

    if (capture) {
      child.stdout.on("data", (chunk) => {
        stdoutChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      child.stderr.on("data", (chunk) => {
        stderrChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
    }

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child, "SIGTERM", detached);
      killTimer = setTimeout(() => {
        killProcessTree(child, "SIGKILL", detached);
      }, 5_000);
      killTimer.unref?.();
    }, STEP_TIMEOUT_MS);
    timer.unref?.();

    const finish = (code, signal) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      if (killTimer) {
        clearTimeout(killTimer);
      }

      resolve({
        step,
        order,
        ok: !timedOut && !spawnError && signal == null && code === 0,
        code,
        signal,
        timedOut,
        spawnError,
        durationMs: Math.round(performance.now() - started),
        timeoutMs: STEP_TIMEOUT_MS,
        captured: capture,
        stdout: capture ? Buffer.concat(stdoutChunks).toString("utf8") : "",
        stderr: capture ? Buffer.concat(stderrChunks).toString("utf8") : "",
      });
    };

    child.on("close", finish);
    child.on("error", (error) => {
      spawnError = error;
      finish(null, null);
    });
  });
}

function reportFailures(results) {
  const ordered = [...results].sort(
    (a, b) =>
      (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER),
  );

  for (const result of ordered) {
    process.stderr.write(`\n[run-tests] FAILED: ${formatCommand(result.step)}\n`);
    process.stderr.write(`  reason: ${formatReason(result)}\n`);
    process.stderr.write(`  duration: ${result.durationMs}ms\n`);

    if (result.captured) {
      process.stderr.write("--- stdout ---\n");
      process.stderr.write(result.stdout);
      if (result.stdout.length > 0 && !result.stdout.endsWith("\n")) {
        process.stderr.write("\n");
      }
      process.stderr.write("--- stderr ---\n");
      process.stderr.write(result.stderr);
      if (result.stderr.length > 0 && !result.stderr.endsWith("\n")) {
        process.stderr.write("\n");
      }
    }
  }
}

function killProcessTree(child, signal, detached) {
  if (detached && child.pid) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      /* fall through to the direct child kill */
    }
  }
  try {
    child.kill(signal);
  } catch {
    /* already gone */
  }
}

function formatCommand(step) {
  return [step.command, ...step.args].join(" ");
}

function formatReason(result) {
  if (result.timedOut) {
    return `timeout after ${result.timeoutMs}ms`;
  }
  if (result.spawnError) {
    return `spawn error: ${result.spawnError.message}`;
  }
  if (result.signal) {
    return `signal ${result.signal}`;
  }
  return `exit code ${result.code ?? "unknown"}`;
}
