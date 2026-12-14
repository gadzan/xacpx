import { describe, expect, it } from "bun:test";

import type { AppConfig } from "../../../src/config/types.js";
import { AutoUpdateService, AUTO_UPDATE_VERSION_CHECK_INTERVAL_MS, buildHelperPayload, type AutoUpdateApplyInput } from "../../../src/updater/auto-update-service.js";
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
  versionCheckIntervalMs?: number;
} = {}) {
  const applied: AutoUpdateApplyInput[] = [];
  let fetchCalls = 0;
  let now = overrides.now ?? NOW;
  let helperResult = overrides.helperResult ?? null;
  const service = new AutoUpdateService({
    loadConfig: async () => config(overrides.enabled ?? true),
    activitySnapshot: () => {
      if (overrides.snapshotError) throw new Error("probe exploded");
      return { busy: overrides.busy ?? false };
    },
    fetchLatestVersion: async () => { fetchCalls += 1; return overrides.latest === undefined ? "1.2.4" : overrides.latest; },
    ...(overrides.versionCheckIntervalMs !== undefined ? { versionCheckIntervalMs: overrides.versionCheckIntervalMs } : {}),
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
    fetchCalls: () => fetchCalls,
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

  it("real helper payload记账连续失败：四轮后 backoff 且不再 apply", async () => {
    // 用 buildHelperPayload 产生的真实 payload 跑 runHelper（安装替身始终
    // 失败，不真 install、不停本机 daemon），把 helper 写出的结果文件喂回
    // 同一个 service——failureCount 只能由 payload 里的 priorFailureCount
    // 递增，测试不得伪造 failureCount。
    let stamp = NOW;
    const written: Array<{ failureCount: number; priorFailureCount: number }> = [];
    let serviceRef: { setHelperResult: (value: never) => void } | undefined;
    const harness = makeService({
      applyImpl: async (input) => {
        const payload = buildHelperPayload(input);
        stamp += 1000;
        try {
          await runHelper(payload, {
            stopProcess: async () => {},
            installPackage: async () => { throw new Error("install exploded"); },
            launchDaemon: async () => 9999,
            writeResult: async (result) => {
              written.push({ failureCount: result.failureCount, priorFailureCount: payload.priorFailureCount });
              // 下一轮 daemon 启动时读到的正是 helper 写出的这份结果。
              (serviceRef as unknown as { setHelperResult: (value: unknown) => void } | undefined)?.setHelperResult(result);
            },
            now: () => stamp,
            log: () => {},
          });
        } catch {
          // helper exit(1) 的替身：结果已写入 resultFile，服务下一轮读回。
        }
      },
    });
    serviceRef = harness as never;
    const { service, applied } = harness;
    for (let round = 1; round <= 4; round += 1) {
      const outcome = await service.runRound();
      if (round === 4) {
        expect(outcome.blockReason).toBe("backoff");
        expect(outcome.applied).toBe(false);
      } else {
        expect(outcome.applied).toBe(true);
      }
    }
    expect(applied).toHaveLength(3);
    expect(written).toEqual([
      { failureCount: 1, priorFailureCount: 0 },
      { failureCount: 2, priorFailureCount: 1 },
      { failureCount: 3, priorFailureCount: 2 },
    ]);
    expect(applied.map((entry) => entry.priorFailureCount)).toEqual([0, 1, 2]);
  });

  it("does not treat a spawned helper as success (real payload failure kept in ledger)", async () => {
    let stamp = NOW;
    let serviceRef: { setHelperResult: (value: unknown) => void } | undefined;
    const harness = makeService({
      applyImpl: async (input) => {
        const payload = buildHelperPayload(input);
        stamp += 1000;
        try {
          await runHelper(payload, {
            stopProcess: async () => {},
            installPackage: async () => { throw new Error("install exploded"); },
            launchDaemon: async () => 9999,
            writeResult: async (result) => { serviceRef?.setHelperResult(result); },
            now: () => stamp,
            log: () => {},
          });
        } catch {}
      },
    });
    serviceRef = harness as never;
    const { service, applied } = harness;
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

  it("never probes the latest version while disabled (zero npm view spawns)", async () => {
    const { service, applied, fetchCalls } = makeService({ enabled: false });
    for (let i = 0; i < 3; i += 1) {
      const round = await service.runRound();
      expect(round.blockReason).toBe("disabled");
    }
    // The RPC read path shares the same gate: evaluating while disabled
    // must not spawn a probe either.
    await service.evaluate();
    expect(fetchCalls()).toBe(0);
    expect(applied).toHaveLength(0);
  });

  it("never probes the latest version in dev or unsupported runtimes", async () => {
    const dev = makeService({
      classifyInput: { entryPath: "D:/project/xacpx/src/cli.ts", daemonRun: true },
    });
    expect(dev.service.getRuntimeKind()).toBe("dev");
    for (let i = 0; i < 3; i += 1) {
      expect((await dev.service.runRound()).blockReason).toBe("dev");
    }
    expect(dev.fetchCalls()).toBe(0);
    expect(dev.applied).toHaveLength(0);

    const unsupported = makeService({
      classifyInput: { entryPath: ENTRY, daemonRun: false, supervised: false },
    });
    expect(unsupported.service.getRuntimeKind()).toBe("unsupported");
    for (let i = 0; i < 3; i += 1) {
      expect((await unsupported.service.runRound()).blockReason).toBe("unsupported");
    }
    expect(unsupported.fetchCalls()).toBe(0);
    expect(unsupported.applied).toHaveLength(0);
  });

  it("probes at most once per version-check window when enabled and supported", async () => {
    const { service, fetchCalls, advance } = makeService();
    await service.runRound();
    advance(30_000);
    await service.runRound();
    advance(30_000);
    await service.runRound();
    expect(fetchCalls()).toBe(1);
    // Still inside the 1h window: cached latest is reused, no new probe.
    advance(AUTO_UPDATE_VERSION_CHECK_INTERVAL_MS - 61_000);
    await service.runRound();
    expect(fetchCalls()).toBe(1);
    // Crossing the window boundary allows exactly one more probe.
    advance(1_000);
    await service.runRound();
    expect(fetchCalls()).toBe(2);
  });

  it("honours an injected versionCheckIntervalMs", async () => {
    const { service, fetchCalls, advance } = makeService({ versionCheckIntervalMs: 10_000 });
    await service.runRound();
    advance(9_000);
    await service.runRound();
    expect(fetchCalls()).toBe(1);
    advance(1_000);
    await service.runRound();
    expect(fetchCalls()).toBe(2);
  });

  it("throttles a null (offline/failed) probe the same way", async () => {
    const { service, applied, fetchCalls, advance } = makeService({ latest: null });
    for (let i = 0; i < 3; i += 1) {
      const round = await service.runRound();
      expect(round.blockReason).toBe("not-available");
      advance(30_000);
    }
    expect(fetchCalls()).toBe(1);
    expect(applied).toHaveLength(0);
    advance(AUTO_UPDATE_VERSION_CHECK_INTERVAL_MS);
    await service.runRound();
    expect(fetchCalls()).toBe(2);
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

  it("stop failures are ledgered through real read-back rounds until backoff, with zero install/launch", async () => {
    // Same topology as the install-failure four-round test: the helper's
    // written result is fed back into the service, and failureCount only
    // advances via the payload's priorFailureCount. Here stopProcess is
    // the failing step — install and launch must never be reached.
    let stamp = NOW;
    const written: Array<{ failureCount: number; priorFailureCount: number }> = [];
    let installs = 0;
    let launches = 0;
    let serviceRef: { setHelperResult: (value: never) => void } | undefined;
    const harness = makeService({
      applyImpl: async (input) => {
        const payload = buildHelperPayload(input);
        stamp += 1000;
        try {
          await runHelper(payload, {
            stopProcess: async () => { throw new Error("daemon pid 4242 did not stop"); },
            installPackage: async () => { installs += 1; },
            launchDaemon: async () => { launches += 1; return 9999; },
            writeResult: async (result) => {
              written.push({ failureCount: result.failureCount, priorFailureCount: payload.priorFailureCount });
              (serviceRef as unknown as { setHelperResult: (value: unknown) => void } | undefined)?.setHelperResult(result);
            },
            now: () => stamp,
            log: () => {},
          });
        } catch {
          // helper exit(1) substitute: the failed result is already written.
        }
      },
    });
    serviceRef = harness as never;
    const { service, applied } = harness;
    for (let round = 1; round <= 4; round += 1) {
      const outcome = await service.runRound();
      if (round === 4) {
        expect(outcome.blockReason).toBe("backoff");
        expect(outcome.applied).toBe(false);
      } else {
        expect(outcome.applied).toBe(true);
      }
    }
    expect(applied).toHaveLength(3);
    expect(installs).toBe(0);
    expect(launches).toBe(0);
    expect(written).toEqual([
      { failureCount: 1, priorFailureCount: 0 },
      { failureCount: 2, priorFailureCount: 1 },
      { failureCount: 3, priorFailureCount: 2 },
    ]);
    expect(applied.map((entry) => entry.priorFailureCount)).toEqual([0, 1, 2]);
  });

  it("real payload rolls back to currentVersion on install failure and writes failed result", async () => {
    const payload = buildHelperPayload({ ...APPLY_INPUT, priorFailureCount: 2 });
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
      log: () => {},
    })).rejects.toThrow("boom");
    expect(order).toEqual(["stop", "install:@ganglion/xacpx@1.2.4", "install:@ganglion/xacpx@1.2.3", "launch"]);
    expect(results).toEqual([
      expect.objectContaining({ targetVersion: "1.2.4", status: "failed", failureCount: 3 }),
    ]);
    expect((results[0] as { nextRetryAtMs: number | null }).nextRetryAtMs).toBeGreaterThan(Date.now());
  });
});
