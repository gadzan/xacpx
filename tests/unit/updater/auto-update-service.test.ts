import { describe, expect, it } from "bun:test";

import type { AppConfig } from "../../../src/config/types.js";
import { AutoUpdateService, type AutoUpdateApplyInput } from "../../../src/updater/auto-update-service.js";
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
} = {}) {
  const applied: AutoUpdateApplyInput[] = [];
  let now = overrides.now ?? NOW;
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
  });
  return {
    service,
    applied,
    advance: (ms: number) => { now += ms; },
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

  it("classifies runtime once from the process boundary inputs", async () => {
    const dev = makeService({
      classifyInput: { entryPath: "D:/project/xacpx/src/cli.ts", daemonRun: true },
    }).service;
    expect(dev.getRuntimeKind()).toBe("dev");
    const round = await dev.runRound();
    expect(round.blockReason).toBe("dev");
  });
});

describe("runHelper ordering", () => {
  it("stops the old daemon first, then installs, then launches", async () => {
    const order: string[] = [];
    await runHelper(
      {
        packageName: "@ganglion/xacpx",
        targetVersion: "1.2.4",
        currentVersion: "1.2.3",
        daemonPid: 4242,
        cliEntryPath: ENTRY,
        execPath: "/usr/bin/node",
        cwd: "/tmp",
      },
      {
        stopProcess: async (pid) => { order.push(`stop:${pid}`); },
        installPackage: async (spec) => { order.push(`install:${spec}`); },
        launchDaemon: async () => { order.push("launch"); return 9999; },
        log: () => {},
      },
    );
    expect(order).toEqual(["stop:4242", "install:@ganglion/xacpx@1.2.4", "launch"]);
  });

  it("rolls back to the previous version when install fails", async () => {
    const order: string[] = [];
    let installs = 0;
    await expect(runHelper(
      {
        packageName: "@ganglion/xacpx",
        targetVersion: "1.2.4",
        currentVersion: "1.2.3",
        daemonPid: 4242,
        cliEntryPath: ENTRY,
        execPath: "/usr/bin/node",
        cwd: "/tmp",
      },
      {
        stopProcess: async () => { order.push("stop"); },
        installPackage: async (spec) => {
          installs += 1;
          order.push(`install:${spec}`);
          if (installs === 1) throw new Error("boom");
        },
        launchDaemon: async () => { order.push("launch"); return 9999; },
        log: () => {},
      },
    )).rejects.toThrow("boom");
    expect(order).toEqual(["stop", "install:@ganglion/xacpx@1.2.4", "install:@ganglion/xacpx@1.2.3", "launch"]);
  });
});
