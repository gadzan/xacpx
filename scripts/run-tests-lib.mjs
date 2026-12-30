import { readdirSync, statSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join, resolve } from "node:path";

export function collectTests(rootDir, listEntries = defaultListEntries) {
  return walk(rootDir, listEntries).map((file) => resolve(file));
}

// Files exercising native filesystem, locking, process, and SQLite behavior.
const MACOS_TEST_FILES = [
  "tests/unit/adapters/adapter-locks.test.ts",
  "tests/unit/bootstrap.test.ts",
  "tests/unit/bridge/engine/runtime/runtime-in-process.test.ts",
  "tests/unit/config/config-store.test.ts",
  "tests/unit/kernel/workspace-fs.test.ts",
  "tests/unit/daemon/runtime-consumer-lock.test.ts",
  "tests/unit/packages/channel-relay/terminal-registry-lock-recovery.test.ts",
  "tests/unit/packages/channel-relay/terminal-registry-store.test.ts",
  "tests/unit/process/file-lock.test.ts",
  "tests/unit/process/ipc-guard.test.ts",
];

export function buildPrebuildPlan() {
  return [
    // Build the shared protocol package exactly once. The high-level package
    // build scripts each invoke this too, so run their primitives directly
    // instead of nesting the shared prebuild several times.
    { command: "bun", args: ["run", "build:relay-protocol"] },
    {
      command: "node",
      args: ["./node_modules/typescript/bin/tsc", "-p", "tsconfig.plugin-api.json"],
    },
    {
      command: "bun",
      args: [
        "build",
        "./src/plugin-api.ts",
        "--outdir",
        "./dist",
        "--target",
        "node",
        "--external",
        "node-pty",
      ],
    },
    {
      command: "node",
      args: [
        "-e",
        "require('node:fs').rmSync('packages/control-bridge/dist',{recursive:true,force:true})",
      ],
    },
    {
      command: "bun",
      args: [
        "build",
        "./packages/control-bridge/src/index.ts",
        "--outdir",
        "./packages/control-bridge/dist",
        "--target",
        "node",
        "--external",
        "xacpx",
        "--external",
        "@ganglion/xacpx-relay-protocol",
      ],
    },
    {
      command: "node",
      args: ["./node_modules/typescript/bin/tsc", "-p", "packages/control-bridge/tsconfig.json"],
    },
    {
      command: "node",
      args: [
        "-e",
        "require('node:fs').rmSync('packages/channel-relay/dist',{recursive:true,force:true})",
      ],
    },
    {
      command: "bun",
      args: [
        "build",
        "./packages/channel-relay/src/index.ts",
        "./packages/channel-relay/src/terminal.ts",
        "--outdir",
        "./packages/channel-relay/dist",
        "--target",
        "node",
        "--external",
        "xacpx",
        "--external",
        "ws",
        "--external",
        "@ganglion/xacpx-relay-protocol",
        "--external",
        "@ganglion/xacpx-control-bridge",
      ],
    },
    {
      command: "node",
      args: ["./node_modules/typescript/bin/tsc", "-p", "packages/channel-relay/tsconfig.json"],
    },
  ];
}

export function resolveTestConcurrency(
  rootDir,
  rawValue = process.env.RUN_TESTS_CONCURRENCY,
  cpuCount = availableParallelism(),
) {
  if (rootDir === "--macos" || rootDir === "tests/compat") {
    return 1;
  }

  const value = typeof rawValue === "string" ? rawValue.trim() : "";
  if (/^[1-9]\d*$/.test(value)) {
    const parsed = Number(value);
    if (Number.isSafeInteger(parsed) && parsed > 0) {
      return parsed;
    }
  }

  return Math.max(1, Math.min(4, cpuCount));
}

export function buildTestPlan(rootDir, collect = collectTests) {
  const files = rootDir === "--macos" ? MACOS_TEST_FILES.map((file) => resolve(file)) : collect(rootDir);
  return [
    {
      command: "node",
      args: ["./node_modules/typescript/bin/tsc", "--noEmit"],
    },
    // G13 (plan §61): only runtime-adapter.ts may import acpx/runtime — no
    // private acpx/dist or acpx/src imports anywhere in src.
    {
      command: "node",
      args: ["./scripts/lint-acpx-imports.mjs"],
    },
    ...files.map((file) => ({
      command: "bun",
      args: ["test", file],
    })),
    ...(rootDir === "--macos" ? [{ command: "node", args: ["./scripts/smoke-terminal-conpty.mjs"] }] : []),
  ];
}

export function partitionTestPlan(plan) {
  const preflight = plan.slice(0, 2);
  const tests = [];
  const tail = [];

  for (const step of plan.slice(2)) {
    if (step.command === "bun" && step.args?.[0] === "test") {
      tests.push(step);
    } else {
      tail.push(step);
    }
  }

  return { preflight, tests, tail };
}

// This scheduler suite runs with a 5ms tick and a 20ms lease. Under a full
// concurrent pool, CPU contention can let a lease expire mid-test and produce
// timing flakes, so it runs by itself instead of in the pool.
const SERIAL_TEST_FILES = new Set([resolve("tests/unit/threads/cordis-scheduler.test.ts")]);

export function isSerialTestStep(step) {
  return (
    step.command === "bun" &&
    step.args?.[0] === "test" &&
    typeof step.args[1] === "string" &&
    SERIAL_TEST_FILES.has(resolve(step.args[1]))
  );
}

function walk(dir, listEntries) {
  const files = [];

  for (const entry of listEntries(dir)) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory) {
      files.push(...walk(fullPath, listEntries));
      continue;
    }

    if (entry.name.endsWith(".test.ts")) {
      files.push(fullPath);
    }
  }

  return files;
}

function defaultListEntries(dir) {
  return readdirSync(dir)
    .sort()
    .map((name) => {
      const fullPath = join(dir, name);
      return {
        name,
        isDirectory: statSync(fullPath).isDirectory(),
      };
    });
}
