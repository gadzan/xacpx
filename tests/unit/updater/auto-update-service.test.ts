import { describe, expect, it } from "bun:test";

import type { AppConfig } from "../../../src/config/types.js";
import { AutoUpdateService, buildHelperPayload, type AutoUpdateApplyInput } from "../../../src/updater/auto-update-service.js";
import { runHelper } from "../../../src/updater/auto-update-helper.js";

const NOW = 1_700_000_000_000;
const ENTRY = "/usr/lib/node_modules/@ganglion/xacpx/dist/cli.js";

function config(enabled = true, quietPeriodSeconds = 0): AppConfig {
  return {
    autoUpdate: { enabled, quietPeriodSeconds },
  } as AppConfig;
}

function makeService(overrides: {
  enabled?: boolean;
  busy?: boolean;
  snapshotError?: boolean;
  latest?: string | null;
  applyImpl?: (input: AutoUpdateApplyInput) => Promise<void>;
  now?: number;
  classifyInput?: { entryPath?: string | null; daemonRun?: boolean; supervised?: boolean };
  /** Simulated helper outcome file contents (what the relaunched daemon reads). */
  helperResult?: { targetVersion: string; status: "succeeded" | "failed"; failureCount: number; nextRetryAtMs: number | null; updatedAtMs: number } | null;
} = {}) {
  const applied: AutoUpdateApplyInput[] = [];
  let now = overrides.now ?? NOW;
  let helperResult = overrides.helperResult ?? null;
  const service = new AutoUpdateService({
    loadConfig: async () => config(overrides.enabled ?? true),
    activitySnapshot: () => {
      if (overrides.snapshotError) throw new Error("probe exploded");
      return { busy: overrides.busy ?? false };
    },
    fetchLatestVersion: async () => overrides.latest === undefined ? "1.2.4" : overrides.latest,
    readCurrentVersion: () => "1.2.3",
    applyUpdate: async (input: AutoUpdateApplyInput) => {
      applied.push(input);
      if (overrides.applyImpl) await overrides.applyImpl(input);
    },
    now: () => now,
    classifyInput: overrides.classifyInput ?? { entryPath: ENTRY, daemonRun: true, supervised: false },
    cliEntryPath: ENTRY,
    execPath: "/usr/bin/node",
    cwd: "/tmp",
    daemonPid: 4242,
    resultFile: "/fake/runtime/auto-update-result.json",
    readResultFile: () => helperResult ? { ...helperResult, currentVersion: "1.2.3" } : null,
  });
  return {
    service,
    applied,
    advance: (ms: number) => { now += ms; },
    setHelperResult: (value: typeof helperResult) => { helperResult = value; },
  };
}

describe("AutoUpdateService", () => {
  it("does not install when disabled by default", async () => {
    const { service, applied } = makeService({ enabled: false });
    const round = await service.runRound();
    expect(round.blockReason).toBe("disabled");
    expect(applied).toHaveLength(0);
  });

  it("does not install while the runtime is busy", async () => {
    const { service, applied } = makeService({ busy: true });
    const round = await service.runRound();
    expect(round.blockReason).toBe("busy");
    expect(applied).toHaveLength(0);
  });

  it("does not install when the busy probe fails (unknown)", async () => {
    const { service, applied } = makeService({ snapshotError: true });
    const round = await service.runRound();
    expect(round.blockReason).toBe("busy");
    expect(applied).toHaveLength(0);
  });

  it("does not install when the policy blocks for any other reason", async () => {
    const { service, applied } = makeService({ latest: "1.2.3" });
    const round = await service.runRound();
    expect(round.blockReason).toBe("not-available");
    expect(applied).toHaveLength(0);
  });

  it("calls applyUpdate exactly once when the policy returns null", async () => {
    const { service, applied } = makeService();
    const round = await service.runRound();
    expect(round.blockReason).toBeNull();
    expect(round.applied).toBe(true);
    expect(applied).toHaveLength(1);
    expect(applied[0]).toMatchObject({
      packageName: "@ganglion/xacpx",
      currentVersion: "1.2.3",
      targetVersion: "1.2.4",
      daemonPid: 4242,
    });
    // A second successful round must not re-apply the same version twice in
    // this test's fake world the version stays newer, but applying flag and
    // ledger reset keep it to one call per round.
    const second = await makeService().service.runRound();
    expect(second.applied).toBe(true);
  });

  it("stops trying the same version after 3 failures (backoff)", async () => {
    const { service, applied, advance } = makeService({
      applyImpl: async () => { throw new Error("install exploded"); },
    });
    await service.runRound();
    await service.runRound();
    await service.runRound();
    expect(applied).toHaveLength(3);
    const blocked = await service.runRound();
    expect(blocked.blockReason).toBe("backoff");
    expect(blocked.applied).toBe(false);
    expect(applied).toHaveLength(3);
    // After the backoff delay the policy allows a retry again.
    advance(2 * 60 * 60 * 1000);
    const retried = await service.runRound();
    expect(retried.blockReason).toBeNull();
    expect(applied).toHaveLength(4);
  });

  it("reads a failed helper result file back and stops calling apply on round 4", async () => {
    // The fake applier simulates the real helper exiting 1: it leaves a
    // failed outcome in the result file (failureCount growing per attempt),
    // and the relaunched daemon's next evaluate() folds it into the ledger.
    let helperAttempt = 0;
    const { service, applied, setHelperResult } = makeService({
      applyImpl: async () => {
        helperAttempt += 1;
        setHelperResult({
          targetVersion: "1.2.4",
          status: "failed",
          failureCount: helperAttempt,
          nextRetryAtMs: helperAttempt >= 3 ? NOW + 60 * 60 * 1000 : null,
          updatedAtMs: NOW + helperAttempt * 1000,
        });
      },
    });
    await service.runRound(); // attempt 1 -> result file: failed x1
    await service.runRound(); // attempt 2 (reads back x1, still allowed)
    await service.runRound(); // attempt 3 (reads back x2, still allowed)
    expect(applied).toHaveLength(3);
    const fourth = await service.runRound(); // reads back x3 -> backoff
    expect(fourth.blockReason).toBe("backoff");
    expect(fourth.applied).toBe(false);
    expect(applied).toHaveLength(3);
  });

  it("does not treat a spawned helper as success (no ledger clear on handoff)", async () => {
    const { service, applied, setHelperResult } = makeService({
      applyImpl: async () => {
        // Handoff spawned fine, but the helper later failed: result file says so.
        setHelperResult({ targetVersion: "1.2.4", status: "failed", failureCount: 1, nextRetryAtMs: null, updatedAtMs: NOW + 5000 });
      },
    });
    const first = await service.runRound();
    expect(first.applied).toBe(true);
    // Next round must still be allowed (1 failure < 3) but the ledger kept
    // the failure instead of clearing it as a spawn-success would.
    const second = await service.runRound();
    expect(second.blockReason).toBeNull();
    expect(applied).toHaveLength(2);
  });

  it("classifies runtime once from the process boundary inputs", async () => {
    const dev = makeService({
      classifyInput: { entryPath: "D:/project/xacpx/src/cli.ts", daemonRun: true },
    }).service;
    expect(dev.getRuntimeKind()).toBe("dev");
    const round = await dev.runRound();
    expect(round.blockReason).toBe("dev");
  });
});

const APPLY_INPUT: AutoUpdateApplyInput = {
  packageName: "@ganglion/xacpx",
  currentVersion: "1.2.3",
  targetVersion: "1.2.4",
  daemonPid: 4242,
  cliEntryPath: ENTRY,
  execPath: "/usr/bin/node",
  cwd: "/tmp",
  env: {},
  resultFile: "/fake/runtime/auto-update-result.json",
  priorFailureCount: 0,
};

describe("runHelper ordering", () => {
  it("real payload carries currentVersion; stops first, installs, launches, writes succeeded", async () => {
    const payload = buildHelperPayload(APPLY_INPUT);
    expect(payload.currentVersion).toBe("1.2.3");
    expect(payload.targetVersion).toBe("1.2.4");
    const order: string[] = [];
    const results: unknown[] = [];
    await runHelper(payload, {
      stopProcess: async (pid) => { order.push(`stop:${pid}`); },
      installPackage: async (spec) => { order.push(`install:${spec}`); },
      launchDaemon: async () => { order.push("launch"); return 9999; },
      writeResult: async (result) => { results.push(result); },
      log: () => {},
    });
    expect(order).toEqual(["stop:4242", "install:@ganglion/xacpx@1.2.4", "launch"]);
    expect(results).toEqual([
      expect.objectContaining({ targetVersion: "1.2.4", currentVersion: "1.2.3", status: "succeeded", failureCount: 0 }),
    ]);
  });

  it("real payload rolls back to currentVersion on install failure and writes failed result", async () => {
    const payload = buildHelperPayload(APPLY_INPUT);
    const order: string[] = [];
    const results: unknown[] = [];
    let installs = 0;
    await expect(runHelper(payload, {
      stopProcess: async () => { order.push("stop"); },
      installPackage: async (spec) => {
        installs += 1;
        order.push(`install:${spec}`);
        if (installs === 1) throw new Error("boom");
      },
      launchDaemon: async () => { order.push("launch"); return 9999; },
      writeResult: async (result) => { results.push(result); },
      priorFailureCount: 2,
      log: () => {},
    })).rejects.toThrow("boom");
    expect(order).toEqual(["stop", "install:@ganglion/xacpx@1.2.4", "install:@ganglion/xacpx@1.2.3", "launch"]);
    expect(results).toEqual([
      expect.objectContaining({ targetVersion: "1.2.4", status: "failed", failureCount: 3 }),
    ]);
    expect((results[0] as { nextRetryAtMs: number | null }).nextRetryAtMs).toBeGreaterThan(Date.now());
  });
});
