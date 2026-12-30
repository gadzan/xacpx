import { expect, test } from "bun:test";
import { resolve } from "node:path";

import {
  buildPrebuildPlan,
  buildTestPlan,
  collectTests,
  isSerialTestStep,
  partitionTestPlan,
  resolveTestConcurrency,
} from "../../../scripts/run-tests-lib.mjs";

test("collects test files recursively in sorted order", () => {
  const tree = {
    "b.test.ts": "file",
    alpha: {
      "c.test.ts": "file",
      "ignore.ts": "file",
    },
    beta: {
      nested: {
        "a.test.ts": "file",
      },
    },
  };

  expect(collectTests("tests/unit", walkTree(tree))).toEqual([
    resolve("tests/unit/alpha/c.test.ts"),
    resolve("tests/unit/b.test.ts"),
    resolve("tests/unit/beta/nested/a.test.ts"),
  ]);
});

test("builds a test plan with typecheck before unit tests", () => {
  expect(buildTestPlan("tests/unit", () => [
    resolve("tests/unit/a.test.ts"),
    resolve("tests/unit/b.test.ts"),
  ])).toEqual([
    { command: "node", args: ["./node_modules/typescript/bin/tsc", "--noEmit"] },
    { command: "node", args: ["./scripts/lint-acpx-imports.mjs"] },
    { command: "bun", args: ["test", resolve("tests/unit/a.test.ts")] },
    { command: "bun", args: ["test", resolve("tests/unit/b.test.ts")] },
  ]);
});

test("builds a deduplicated prebuild plan in dependency order", () => {
  const plan = buildPrebuildPlan();
  const commands = plan.map((step) => [step.command, ...step.args].join(" "));

  expect(
    plan.filter((step) => step.command === "bun" && step.args.join(" ") === "run build:relay-protocol"),
  ).toHaveLength(1);
  for (const forbidden of ["build:control-bridge", "build:plugin-api", "build:channel-relay"]) {
    expect(commands.some((command) => command.includes(forbidden))).toBe(false);
  }

  const relayIndex = plan.findIndex(
    (step) => step.command === "bun" && step.args.join(" ") === "run build:relay-protocol",
  );
  const pluginApiTypesIndex = plan.findIndex(
    (step) =>
      step.command === "node" &&
      step.args.includes("tsconfig.plugin-api.json") &&
      step.args.includes("-p"),
  );
  const pluginApiBundleIndex = plan.findIndex(
    (step) =>
      step.command === "bun" &&
      step.args[0] === "build" &&
      step.args.includes("./src/plugin-api.ts") &&
      step.args.includes("--outdir") &&
      step.args.includes("./dist") &&
      step.args.includes("--external") &&
      step.args.includes("node-pty"),
  );
  const controlBridgeSteps = plan
    .map((step, index) => ({ step, index }))
    .filter(({ step }) => step.args.some((arg) => arg.includes("packages/control-bridge")));
  const channelRelaySteps = plan
    .map((step, index) => ({ step, index }))
    .filter(({ step }) => step.args.some((arg) => arg.includes("packages/channel-relay")));

  expect(relayIndex).toBeGreaterThanOrEqual(0);
  expect(pluginApiTypesIndex).toBeGreaterThan(relayIndex);
  expect(pluginApiBundleIndex).toBeGreaterThan(pluginApiTypesIndex);
  expect(controlBridgeSteps.map(({ step }) => step.command)).toEqual(["node", "bun", "node"]);
  expect(controlBridgeSteps[0].step.args[0]).toBe("-e");
  expect(controlBridgeSteps[1].step.args).toContain("./packages/control-bridge/src/index.ts");
  expect(controlBridgeSteps[2].step.args).toContain("packages/control-bridge/tsconfig.json");
  expect(controlBridgeSteps[0].index).toBeGreaterThan(pluginApiBundleIndex);
  expect(controlBridgeSteps[1].index).toBeGreaterThan(controlBridgeSteps[0].index);
  expect(controlBridgeSteps[2].index).toBeGreaterThan(controlBridgeSteps[1].index);

  expect(channelRelaySteps.map(({ step }) => step.command)).toEqual(["node", "bun", "node"]);
  expect(channelRelaySteps[0].step.args[0]).toBe("-e");
  expect(channelRelaySteps[1].step.args).toContain("./packages/channel-relay/src/index.ts");
  expect(channelRelaySteps[1].step.args).toContain("./packages/channel-relay/src/terminal.ts");
  expect(channelRelaySteps[2].step.args).toContain("packages/channel-relay/tsconfig.json");
  expect(channelRelaySteps[0].index).toBeGreaterThan(controlBridgeSteps[2].index);
  expect(channelRelaySteps[1].index).toBeGreaterThan(channelRelaySteps[0].index);
  expect(channelRelaySteps[2].index).toBeGreaterThan(channelRelaySteps[1].index);
});

test("resolves test concurrency with explicit overrides, fallbacks, and serial roots", () => {
  expect(resolveTestConcurrency("tests/unit", "", 8)).toBe(4);
  expect(resolveTestConcurrency("tests/unit", "", 2)).toBe(2);
  expect(resolveTestConcurrency("tests/unit", "", 1)).toBe(1);
  expect(resolveTestConcurrency("tests/unit", "2", 8)).toBe(2);
  expect(resolveTestConcurrency("tests/unit", "12", 8)).toBe(12);
  expect(resolveTestConcurrency("tests/unit", "1", 8)).toBe(1);
  expect(resolveTestConcurrency("--macos", "8", 8)).toBe(1);
  expect(resolveTestConcurrency("--macos", "", 8)).toBe(1);
  expect(resolveTestConcurrency("tests/compat", "8", 8)).toBe(1);
  expect(resolveTestConcurrency("tests/compat", "1", 8)).toBe(1);

  for (const invalid of ["", "0", "-1", "1.5", "abc", "2x"]) {
    expect(resolveTestConcurrency("tests/unit", invalid, 8)).toBe(4);
    expect(resolveTestConcurrency("tests/unit", invalid, 2)).toBe(2);
  }
});

test("partitions unit and macOS plans without dropping steps", () => {
  const unitPlan = buildTestPlan("tests/unit", () => [
    resolve("tests/unit/a.test.ts"),
    resolve("tests/unit/b.test.ts"),
  ]);
  const unitParts = partitionTestPlan(unitPlan);

  expect(unitParts.preflight).toEqual([
    { command: "node", args: ["./node_modules/typescript/bin/tsc", "--noEmit"] },
    { command: "node", args: ["./scripts/lint-acpx-imports.mjs"] },
  ]);
  expect(unitParts.tests).toEqual([
    { command: "bun", args: ["test", resolve("tests/unit/a.test.ts")] },
    { command: "bun", args: ["test", resolve("tests/unit/b.test.ts")] },
  ]);
  expect(unitParts.tail).toEqual([]);
  expect([...unitParts.preflight, ...unitParts.tests, ...unitParts.tail]).toEqual(unitPlan);

  const macosPlan = buildTestPlan("--macos");
  const macosParts = partitionTestPlan(macosPlan);

  expect(macosParts.preflight).toEqual(macosPlan.slice(0, 2));
  expect(macosParts.tests).toEqual(macosPlan.slice(2, -1));
  expect(macosParts.tests.every((step) => step.command === "bun" && step.args[0] === "test")).toBe(true);
  expect(macosParts.tail).toEqual([{ command: "node", args: ["./scripts/smoke-terminal-conpty.mjs"] }]);
  expect(macosParts.preflight.length + macosParts.tests.length + macosParts.tail.length).toBe(
    macosPlan.length,
  );
  expect([...macosParts.preflight, ...macosParts.tests, ...macosParts.tail]).toEqual(macosPlan);
});

test("isolates the timing-sensitive scheduler suite from the concurrent pool", () => {
  expect(
    isSerialTestStep({
      command: "bun",
      args: ["test", resolve("tests/unit/threads/cordis-scheduler.test.ts")],
    }),
  ).toBe(true);
  expect(
    isSerialTestStep({
      command: "bun",
      args: ["test", resolve("tests/unit/threads/cordis-integration.test.ts")],
    }),
  ).toBe(false);
  expect(isSerialTestStep({ command: "node", args: ["./scripts/lint-acpx-imports.mjs"] })).toBe(false);
});

function walkTree(tree: Record<string, unknown>) {
  return (path: string) => {
    const node = resolveNode(tree, path);
    if (!node || typeof node !== "object") {
      throw new Error(`missing directory: ${path}`);
    }

    return Object.keys(node)
      .sort()
      .map((name) => ({
        name,
        isDirectory: typeof node[name] === "object",
      }));
  };
}

function resolveNode(tree: Record<string, unknown>, path: string): Record<string, unknown> | null {
  const parts = path.split(/[/\\\\]/).filter(Boolean).slice(2);
  let current: unknown = tree;

  for (const part of parts) {
    if (!current || typeof current !== "object" || !(part in current)) {
      return null;
    }
    current = (current as Record<string, unknown>)[part];
  }

  return current && typeof current === "object" ? (current as Record<string, unknown>) : null;
}
