// tests/unit/packages/relay/relay-auto-update.test.ts
import { describe, expect, it } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createSqlDriver, initSchema } from "../../../../packages/relay/src/db";
import { RelaySettingsStore } from "../../../../packages/relay/src/stores/relay-settings";
import {
  RelayAutoUpdateService,
  classifyRelayRuntime,
  isInContainer,
  isRelaySupervisedEnv,
  normalizeRelayAutoUpdateConfig,
  type RelayActivityCounts,
  type RelayAutoUpdateApplyInput,
} from "../../../../packages/relay/src/updater/relay-auto-update-service";
import { createApp } from "../../../../packages/relay/src/http/app";
import { AccountStore } from "../../../../packages/relay/src/stores/accounts";
import { InstanceStore } from "../../../../packages/relay/src/stores/instances";
import { InstanceGateway } from "../../../../packages/relay/src/gateway/instance-gateway";
import { DesktopStreamGateway } from "../../../../packages/relay/src/gateway/desktop-stream-gateway";
import { parseAutoUpdateCliOptions, relayAutoUpdateRestartOptIn } from "../../../../packages/relay/src/cli";
import { createRelayRuntime } from "../../../../packages/relay/src/server";
import { gracefulRelayExit } from "../../../../packages/relay/src/updater/relay-auto-update-service";

const NOW = 1_700_000_000_000;
const ENTRY = "/usr/lib/node_modules/@ganglion/xacpx-relay/dist/cli.js";

async function makeSettings(): Promise<{ settings: RelaySettingsStore; db: Awaited<ReturnType<typeof createSqlDriver>> }> {
  const db = await createSqlDriver(":memory:");
  initSchema(db);
  return { settings: new RelaySettingsStore(db, { now: () => new Date(NOW) }), db };
}

type Counts = RelayActivityCounts;

function makeService(settings: RelaySettingsStore, overrides: {
  counts?: Counts;
  countsError?: boolean;
  latest?: string | null;
  applyImpl?: (input: RelayAutoUpdateApplyInput) => Promise<void>;
  nowValue?: number;
  classifyInput?: { entryPath?: string | null; supervised?: boolean; inContainer?: boolean; relaunchDeclared?: boolean };
  fetchCounter?: { calls: number };
} = {}) {
  const applied: RelayAutoUpdateApplyInput[] = [];
  const handedOff: RelayAutoUpdateApplyInput[] = [];
  let now = overrides.nowValue ?? NOW;
  const service = new RelayAutoUpdateService({
    settings,
    activityCounts: () => {
      if (overrides.countsError) throw new Error("counts exploded");
      return overrides.counts ?? { pending: 0, remoteLeases: 0, desktopStreams: 0 };
    },
    fetchLatestVersion: async () => { if (overrides.fetchCounter) overrides.fetchCounter.calls += 1; return overrides.latest === undefined ? "0.15.0" : overrides.latest; },
    readCurrentVersion: () => "0.14.0",
    installUpdate: async (input: RelayAutoUpdateApplyInput) => {
      applied.push(input);
      if (overrides.applyImpl) await overrides.applyImpl(input);
    },
    handOffForRelaunch: async (input) => { handedOff.push(input); },
    now: () => now,
    classifyInput: overrides.classifyInput ?? { entryPath: ENTRY, supervised: true, inContainer: false, relaunchDeclared: true },
  });
  return { service, applied, handedOff, setNow: (value: number) => { now = value; }, advance: (ms: number) => { now += ms; } };
}

function enable(settings: RelaySettingsStore, quietPeriodSeconds = 0): void {
  settings.setJson("auto_update", { enabled: true, window: null, quietPeriodSeconds });
}

describe("relay runtime classification (托管门控)", () => {
  it("supervised packaged hub is supported; container and dev win", () => {
    expect(classifyRelayRuntime({ entryPath: ENTRY, supervised: true, inContainer: false })).toBe("supported");
    expect(classifyRelayRuntime({ entryPath: ENTRY, supervised: true, inContainer: true })).toBe("unsupported");
    expect(classifyRelayRuntime({ entryPath: "D:/project/xacpx/packages/relay/src/cli.ts", supervised: true })).toBe("dev");
    expect(classifyRelayRuntime({ entryPath: ENTRY, supervised: false })).toBe("unsupported");
  });

  it("supervisor markers are systemd/pm2 only; container markers detected", () => {
    expect(isRelaySupervisedEnv({ INVOCATION_ID: "abc" })).toBe(true);
    expect(isRelaySupervisedEnv({ PM2_HOME: "/home/u/.pm2" })).toBe(true);
    expect(isRelaySupervisedEnv({})).toBe(false);
    expect(isInContainer({ CONTAINER: "docker" })).toBe(true);
    expect(isInContainer({})).toBe(false);
  });
});

describe("RelayAutoUpdateService gating", () => {
  it("does not install when disabled (default off)", async () => {
    const { settings } = await makeSettings();
    const { service, applied } = makeService(settings);
    const round = await service.runRound();
    expect(round.blockReason).toBe("disabled");
    expect(applied).toHaveLength(0);
  });

  it("in-flight RPC / lease / desktop stream each block as busy", async () => {
    for (const counts of [
      { pending: 1, remoteLeases: 0, desktopStreams: 0 },
      { pending: 0, remoteLeases: 1, desktopStreams: 0 },
      { pending: 0, remoteLeases: 0, desktopStreams: 1 },
    ]) {
      const { settings } = await makeSettings();
      enable(settings);
      const { service, applied } = makeService(settings, { counts });
      const round = await service.runRound();
      expect(round.blockReason).toBe("busy");
      expect(applied).toHaveLength(0);
    }
  });

  it("unknown counts probe blocks fail-closed as busy", async () => {
    const { settings } = await makeSettings();
    enable(settings);
    const { service, applied } = makeService(settings, { countsError: true });
    const round = await service.runRound();
    expect(round.blockReason).toBe("busy");
    expect(applied).toHaveLength(0);
  });

  it("recent activity blocks during the quiet period", async () => {
    const { settings } = await makeSettings();
    enable(settings, 300);
    let counts: Counts = { pending: 1, remoteLeases: 0, desktopStreams: 0 };
    const applied: RelayAutoUpdateApplyInput[] = [];
    let now = NOW;
    const service = new RelayAutoUpdateService({
      settings,
      activityCounts: () => counts,
      fetchLatestVersion: async () => "0.15.0",
      readCurrentVersion: () => "0.14.0",
      installUpdate: async (input) => { applied.push(input); },
      handOffForRelaunch: async () => {},
      now: () => now,
      classifyInput: { entryPath: ENTRY, supervised: true, relaunchDeclared: true },
    });
    expect((await service.runRound()).blockReason).toBe("busy");
    counts = { pending: 0, remoteLeases: 0, desktopStreams: 0 };
    now = NOW + 60_000;
    expect((await service.runRound()).blockReason).toBe("recent-busy");
    expect(applied).toHaveLength(0);
    now = NOW + 301_000;
    const ok = await service.runRound();
    expect(ok.blockReason).toBeNull();
    expect(applied).toHaveLength(1);
  });

  it("container / dev / unsupervised never call apply even when enabled", async () => {
    for (const classifyInput of [
      { entryPath: ENTRY, supervised: true, inContainer: true },
      { entryPath: "D:/x/packages/relay/src/cli.ts", supervised: true },
      { entryPath: ENTRY, supervised: false },
    ]) {
      const { settings } = await makeSettings();
      enable(settings);
      const { service, applied } = makeService(settings, { classifyInput });
      const round = await service.runRound();
      expect(round.blockReason).not.toBeNull();
      expect(applied).toHaveLength(0);
    }
  });

  it("installs once and hands off once when idle and supervised", async () => {
    const { settings } = await makeSettings();
    enable(settings);
    const { service, applied, handedOff } = makeService(settings);
    const round = await service.runRound();
    expect(round.blockReason).toBeNull();
    expect(round.applied).toBe(true);
    expect(round.installed).toBe(true);
    expect(applied).toEqual([
      expect.objectContaining({ packageName: "@ganglion/xacpx-relay", currentVersion: "0.14.0", targetVersion: "0.15.0", priorFailureCount: 0 }),
    ]);
    expect(handedOff).toEqual([
      expect.objectContaining({ packageName: "@ganglion/xacpx-relay", targetVersion: "0.15.0" }),
    ]);
  });

  it("backs off after 3 failures for the same version (persisted ledger)", async () => {
    const { settings } = await makeSettings();
    enable(settings);
    const failing = makeService(settings, { applyImpl: async () => { throw new Error("install exploded"); } });
    await failing.service.runRound();
    await failing.service.runRound();
    await failing.service.runRound();
    expect(failing.applied).toHaveLength(3);
    expect(failing.applied.map((entry) => entry.priorFailureCount)).toEqual([0, 1, 2]);
    const blocked = await failing.service.runRound();
    expect(blocked.blockReason).toBe("backoff");
    expect(failing.applied).toHaveLength(3);
    // A fresh service (relaunched hub) reads the persisted ledger back.
    const relaunched = makeService(settings);
    const stillBlocked = await relaunched.service.runRound();
    expect(stillBlocked.blockReason).toBe("backoff");
    expect(relaunched.applied).toHaveLength(0);
  });

  it("disabling auto-update during install defers the handoff without an install failure", async () => {
    // The operator flips the policy off via the local CLI while the
    // install runs. The re-check must honour the LATEST config: no
    // handoff, no failure ledger entry. Re-enabling later hands off the
    // already-installed target without reinstalling.
    const { settings } = await makeSettings();
    enable(settings);
    const installedSpecs: string[] = [];
    const handedOff: RelayAutoUpdateApplyInput[] = [];
    let releaseInstall: () => void = () => {};
    let markInstalling: () => void = () => {};
    const installGate = new Promise<void>((resolve) => { releaseInstall = resolve; });
    const installing = new Promise<void>((resolve) => { markInstalling = resolve; });
    const service = new RelayAutoUpdateService({
      settings,
      activityCounts: () => ({ pending: 0, remoteLeases: 0, desktopStreams: 0 }),
      fetchLatestVersion: async () => "0.15.0",
      readCurrentVersion: () => "0.14.0",
      installUpdate: async (input) => { installedSpecs.push(`${input.packageName}@${input.targetVersion}`); markInstalling(); await installGate; },
      handOffForRelaunch: async (input) => { handedOff.push(input); },
      now: () => NOW,
      classifyInput: { entryPath: ENTRY, supervised: true, relaunchDeclared: true },
    });
    const roundPromise = service.runRound();
    await installing;
    settings.setJson("auto_update", { enabled: false, window: null, quietPeriodSeconds: 0 });
    releaseInstall();
    const round = await roundPromise;
    expect(installedSpecs).toEqual(["@ganglion/xacpx-relay@0.15.0"]);
    expect(round.installed).toBe(true);
    expect(round.applied).toBe(false);
    expect(round.blockReason).toBe("disabled");
    expect(handedOff).toHaveLength(0);
    expect(service.getFailuresFor("0.15.0")).toBe(0);
    // Operator re-enables: handoff happens, still no reinstall.
    settings.setJson("auto_update", { enabled: true, window: null, quietPeriodSeconds: 0 });
    const retry = await service.runRound();
    expect(retry.applied).toBe(true);
    expect(retry.installed).toBe(false);
    expect(handedOff).toHaveLength(1);
    expect(installedSpecs).toHaveLength(1);
  });

  it("REAL WIRING: activity during install must not trigger shutdown (production applier)", async () => {
    // Production wiring: NO applyUpdate substitute. Only the deepest I/O
    // seams of defaultRelayApplyUpdate are replaced (the package install
    // and the SIGTERM/exit pair), so the real install -> exit sequence
    // runs. This is the path the previous fake-applyUpdate test masked:
    // there the service's post-install re-check came after an applier
    // that returned, while the real applier exits inside applyUpdate and
    // the re-check never runs.
    const { settings } = await makeSettings();
    enable(settings);
    let counts: Counts = { pending: 0, remoteLeases: 0, desktopStreams: 0 };
    const installedSpecs: string[] = [];
    const signals: NodeJS.Signals[] = [];
    let releaseInstall: () => void = () => {};
    let markInstalling: () => void = () => {};
    const installGate = new Promise<void>((resolve) => { releaseInstall = resolve; });
    const installing = new Promise<void>((resolve) => { markInstalling = resolve; });
    const service = new RelayAutoUpdateService({
      settings,
      activityCounts: () => counts,
      fetchLatestVersion: async () => "0.15.0",
      readCurrentVersion: () => "0.14.0",
      installUpdate: async (input) => { installedSpecs.push(`${input.packageName}@${input.targetVersion}`); markInstalling(); await installGate; },
      handOffForRelaunch: async (input) => {
        signals.push("SIGTERM");
        void input;
      },
      now: () => NOW,
      classifyInput: { entryPath: ENTRY, supervised: true, relaunchDeclared: true },
    });
    const roundPromise = service.runRound();
    await installing;
    counts = { pending: 1, remoteLeases: 0, desktopStreams: 0 };
    releaseInstall();
    const round = await roundPromise;
    expect(installedSpecs).toEqual(["@ganglion/xacpx-relay@0.15.0"]);
    expect(signals).toEqual([]);
    expect(round.blockReason).toBe("busy");
    expect(round.applied).toBe(false);
    expect(service.getFailuresFor("0.15.0")).toBe(0);
    // Quiet again: the already-installed target hands off without reinstall.
    counts = { pending: 0, remoteLeases: 0, desktopStreams: 0 };
    const retry = await service.runRound();
    expect(retry.applied).toBe(true);
    expect(signals).toEqual(["SIGTERM"]);
    expect(installedSpecs).toHaveLength(1);
  });

  it("REAL WIRING: disk version replaced by install must not strand the pending handoff", async () => {
    // Production shape: readCurrentVersion reads the on-disk manifest
    // (server.ts passes () => readRelayVersion()). The fake installer
    // rewrites that manifest to the target, exactly as a real
    // `npm install -g` would replace files under the running process.
    // The service must still hand off: the RUNNING process is the old
    // version until the supervisor relaunches it. Before the fix the
    // re-evaluate saw current==latest, returned not-available, and the
    // pending install could never hand off.
    const dir = mkdtempSync(join(tmpdir(), "xacpx-relay-auto-update-"));
    const manifestPath = join(dir, "package.json");
    const writeManifest = (version: string) => {
      writeFileSync(manifestPath, JSON.stringify({ name: "@ganglion/xacpx-relay", version }));
    };
    writeManifest("0.14.0");
    const { settings } = await makeSettings();
    enable(settings);
    const handedOff: RelayAutoUpdateApplyInput[] = [];
    const installedSpecs: string[] = [];
    const service = new RelayAutoUpdateService({
      settings,
      activityCounts: () => ({ pending: 0, remoteLeases: 0, desktopStreams: 0 }),
      fetchLatestVersion: async () => "0.15.0",
      // Same production wiring as server.ts: re-reads disk every call.
      readCurrentVersion: () => {
        const raw = JSON.parse(require("node:fs").readFileSync(manifestPath, "utf8")) as { version?: string };
        return raw.version ?? "unknown";
      },
      installUpdate: async (input) => {
        installedSpecs.push(`${input.packageName}@${input.targetVersion}`);
        writeManifest(input.targetVersion);
      },
      handOffForRelaunch: async (input) => { handedOff.push(input); },
      now: () => NOW,
      classifyInput: { entryPath: ENTRY, supervised: true, relaunchDeclared: true },
    });
    const round = await service.runRound();
    expect(installedSpecs).toEqual(["@ganglion/xacpx-relay@0.15.0"]);
    expect(round.installed).toBe(true);
    expect(round.applied).toBe(true);
    expect(round.blockReason).toBeNull();
    expect(handedOff).toHaveLength(1);
    // A fresh service (the relaunched process) samples the NEW version.
    const relaunched = new RelayAutoUpdateService({
      settings,
      activityCounts: () => ({ pending: 0, remoteLeases: 0, desktopStreams: 0 }),
      fetchLatestVersion: async () => "0.15.0",
      readCurrentVersion: () => {
        const raw = JSON.parse(require("node:fs").readFileSync(manifestPath, "utf8")) as { version?: string };
        return raw.version ?? "unknown";
      },
      installUpdate: async () => { throw new Error("must not reinstall"); },
      handOffForRelaunch: async () => { throw new Error("must not hand off"); },
      now: () => NOW,
      classifyInput: { entryPath: ENTRY, supervised: true, relaunchDeclared: true },
    });
    const after = await relaunched.evaluate();
    expect(after.currentVersion).toBe("0.15.0");
    expect(after.blockReason).toBe("not-available");
  });

  it("running version is sampled once: later disk changes do not leak into evaluate", async () => {
    const { settings } = await makeSettings();
    let diskVersion = "0.14.0";
    let reads = 0;
    const service = new RelayAutoUpdateService({
      settings,
      activityCounts: () => ({ pending: 0, remoteLeases: 0, desktopStreams: 0 }),
      fetchLatestVersion: async () => "0.15.0",
      readCurrentVersion: () => { reads += 1; return diskVersion; },
      installUpdate: async () => {},
      handOffForRelaunch: async () => {},
      now: () => NOW,
      classifyInput: { entryPath: ENTRY, supervised: true, relaunchDeclared: true },
    });
    expect(reads).toBe(1);
    diskVersion = "0.15.0";
    const snapshot = await service.evaluate();
    expect(snapshot.currentVersion).toBe("0.14.0");
    expect(reads).toBe(1);
  });

  it("config normalization: invalid window drops to all-day, defaults off/300", () => {
    expect(normalizeRelayAutoUpdateConfig(undefined)).toEqual({ enabled: false, window: null, quietPeriodSeconds: 300 });
    expect(normalizeRelayAutoUpdateConfig({ enabled: true, window: { startHour: 99, durationHours: 2 }, quietPeriodSeconds: -5 }))
      .toEqual({ enabled: true, window: null, quietPeriodSeconds: 300 });
    expect(normalizeRelayAutoUpdateConfig({ enabled: true, window: { startHour: 23, durationHours: 2 }, quietPeriodSeconds: 60 }))
      .toEqual({ enabled: true, window: { startHour: 23, durationHours: 2 }, quietPeriodSeconds: 60 });
  });
});

describe("start() poll entry probes once per tick at version-cache cadence", () => {
  it("each production tick fetches at most once and respects the ~1h version cache", async () => {
    const { settings } = await makeSettings();
    enable(settings);
    const counter = { calls: 0 };
    let now = NOW;
    const service = new RelayAutoUpdateService({
      settings,
      activityCounts: () => ({ pending: 0, remoteLeases: 0, desktopStreams: 0 }),
      fetchLatestVersion: async () => { counter.calls += 1; return "0.15.0"; },
      readCurrentVersion: () => "0.14.0",
      installUpdate: async () => {},
      handOffForRelaunch: async () => {},
      now: () => now,
      classifyInput: { entryPath: ENTRY, supervised: true, relaunchDeclared: true },
    });
    // Fake timers: capture the interval callback instead of waiting.
    const realSetInterval = globalThis.setInterval;
    const realClearInterval = globalThis.clearInterval;
    let tick: (() => void) | null = null;
    let tickMs = 0;
    globalThis.setInterval = ((cb: () => void, ms?: number) => { tick = cb; tickMs = ms ?? 0; return { unref: () => {} } as never; }) as never;
    globalThis.clearInterval = (() => {}) as never;
    try {
      const dispose = service.start(30_000);
      expect(tick).not.toBeNull();
      expect(tickMs).toBe(30_000);
      // Drain the immediate kick-off refresh.
      await new Promise((r) => setTimeout(r, 0));
      const afterStart = counter.calls;
      // Three ticks inside the 1h version-cache window: zero new probes.
      for (let i = 0; i < 3; i += 1) {
        tick!();
        await new Promise((r) => setTimeout(r, 0));
      }
      expect(counter.calls).toBe(afterStart);
      // Past the cache window the next tick probes exactly once (not twice).
      now = NOW + 61 * 60 * 1000;
      const before = counter.calls;
      tick!();
      await new Promise((r) => setTimeout(r, 0));
      expect(counter.calls - before).toBe(1);
      dispose();
    } finally {
      globalThis.setInterval = realSetInterval;
      globalThis.clearInterval = realClearInterval;
      service.dispose();
    }
  });
});

describe("no network I/O on the decision path (recheck race)", () => {
  it("activity arriving during the deferred latest-version fetch defers the handoff; recheck does not re-probe npm", async () => {
    const { settings } = await makeSettings();
    enable(settings);
    const box: { counts: Counts } = { counts: { pending: 0, remoteLeases: 0, desktopStreams: 0 } };
    const counter = { calls: 0 };
    let releaseFetch: (v: string | null) => void = () => {};
    let markFetching: () => void = () => {};
    const fetchGate = new Promise<string | null>((resolve) => { releaseFetch = resolve; });
    const fetching = new Promise<void>((resolve) => { markFetching = resolve; });
    const installed: string[] = [];
    const handedOff: string[] = [];
    const service = new RelayAutoUpdateService({
      settings,
      activityCounts: () => box.counts,
      fetchLatestVersion: async () => { counter.calls += 1; markFetching(); return fetchGate; },
      readCurrentVersion: () => "0.14.0",
      installUpdate: async (input) => { installed.push(input.targetVersion); },
      handOffForRelaunch: async (input) => { handedOff.push(input.targetVersion); },
      now: () => NOW,
      classifyInput: { entryPath: ENTRY, supervised: true, relaunchDeclared: true },
    });
    // Prime the background cache so the round itself needs no network.
    const refresh = service.refreshLatestVersion();
    await fetching;
    releaseFetch("0.15.0");
    await refresh;
    expect(counter.calls).toBe(1);
    // Baseline after the background refresh: the decision path itself
    // (evaluate + install + final check) must not probe npm again.
    counter.calls = 0;
    box.counts = { pending: 1, remoteLeases: 0, desktopStreams: 0 };
    const round = await service.runRound();
    expect(installed).toEqual([]);
    expect(handedOff).toEqual([]);
    expect(round.blockReason).toBe("busy");
    // The round's own pre-refresh may probe once (background rhythm);
    // the point is the install/final-check span added none beyond it:
    // exactly the one round-entry refresh, zero in evaluate/recheck.
    expect(counter.calls).toBeLessThanOrEqual(1);
    const afterBusyRound = counter.calls;
    // Idle again: installs from cache with a synchronous final check.
    box.counts = { pending: 0, remoteLeases: 0, desktopStreams: 0 };
    const retry = await service.runRound();
    expect(retry.applied).toBe(true);
    expect(installed).toEqual(["0.15.0"]);
    expect(handedOff).toEqual(["0.15.0"]);
    expect(counter.calls).toBeLessThanOrEqual(afterBusyRound + 1);
  });

  it("operator disables during install: final synchronous check defers handoff, next idle-enabled round inherits the install", async () => {
    const { settings } = await makeSettings();
    enable(settings);
    const counter = { calls: 0 };
    const installed: string[] = [];
    const handedOff: string[] = [];
    let releaseInstall: () => void = () => {};
    let markInstalling: () => void = () => {};
    const installGate = new Promise<void>((resolve) => { releaseInstall = resolve; });
    const installing = new Promise<void>((resolve) => { markInstalling = resolve; });
    const service = new RelayAutoUpdateService({
      settings,
      activityCounts: () => ({ pending: 0, remoteLeases: 0, desktopStreams: 0 }),
      fetchLatestVersion: async () => { counter.calls += 1; return "0.15.0"; },
      readCurrentVersion: () => "0.14.0",
      installUpdate: async (input) => { installed.push(input.targetVersion); markInstalling(); await installGate; },
      handOffForRelaunch: async (input) => { handedOff.push(input.targetVersion); },
      now: () => NOW,
      classifyInput: { entryPath: ENTRY, supervised: true, relaunchDeclared: true },
    });
    await service.refreshLatestVersion();
    expect(counter.calls).toBe(1);
    counter.calls = 0;
    const roundPromise = service.runRound();
    await installing;
    settings.setJson("auto_update", { enabled: false, window: null, quietPeriodSeconds: 0 });
    releaseInstall();
    const round = await roundPromise;
    expect(installed).toEqual(["0.15.0"]);
    expect(handedOff).toEqual([]);
    expect(round.blockReason).toBe("disabled");
    expect(round.installed).toBe(true);
    // One round-entry refresh at most; evaluate/recheck added none.
    expect(counter.calls).toBeLessThanOrEqual(1);
    const afterInstallRound = counter.calls;
    // Re-enabled and idle: inherits the installed target, no reinstall, no new fetch.
    settings.setJson("auto_update", { enabled: true, window: null, quietPeriodSeconds: 0 });
    const retry = await service.runRound();
    expect(retry.applied).toBe(true);
    expect(installed).toEqual(["0.15.0"]);
    expect(handedOff).toEqual(["0.15.0"]);
    expect(installed).toEqual(["0.15.0"]);
    expect(counter.calls).toBeLessThanOrEqual(afterInstallRound + 1);
  });
});

describe("snapshot/refresh separation and explicit relaunch declaration", () => {
  it("disabled rounds never probe the latest version", async () => {
    const { settings } = await makeSettings();
    const counter = { calls: 0 };
    const { service, applied, handedOff } = makeService(settings, { fetchCounter: counter });
    for (let i = 0; i < 4; i += 1) {
      const round = await service.runRound();
      expect(round.blockReason).toBe("disabled");
      expect(round.applied).toBe(false);
    }
    expect(counter.calls).toBe(0);
    expect(applied).toHaveLength(0);
    expect(handedOff).toHaveLength(0);
  });

  it("snapshot() never probes the network and never moves the busy clock", async () => {
    const { settings } = await makeSettings();
    const counter = { calls: 0 };
    let counts: Counts = { pending: 1, remoteLeases: 0, desktopStreams: 0 };
    const { service, setNow } = makeService(settings, { fetchCounter: counter, counts });
    // Busy now (t=NOW): a real round would stamp lastBusyAt=NOW.
    await service.runRound();
    expect(counter.calls).toBe(0); // disabled: still no probe
    // Move time forward and go idle; repeated snapshots must not stamp.
    setNow(NOW + 60_000);
    counts = { pending: 0, remoteLeases: 0, desktopStreams: 0 };
    const a = service.getSnapshot();
    const b = service.getSnapshot();
    expect(counter.calls).toBe(0);
    expect(a).toEqual(b);
    expect(a.latestVersion).toBeNull();
    expect(a.blockReason).toBe("disabled");
  });

  it("GET snapshot does not delay a later quiet-period evaluation", async () => {
    const { settings } = await makeSettings();
    enable(settings, 60);
    const counter = { calls: 0 };
    const box: { counts: Counts } = { counts: { pending: 1, remoteLeases: 0, desktopStreams: 0 } };
    const { service, applied, setNow } = makeService(settings, {
      fetchCounter: counter,
      counts: box.counts,
      classifyInput: { entryPath: ENTRY, supervised: true, inContainer: false, relaunchDeclared: true },
    });
    // makeService captured the initial counts object; mutate its fields
    // (the closure reads overrides.counts by reference).
    const liveCounts = box.counts;
    await service.runRound(); // busy at NOW -> lastBusyAt = NOW
    // Read snapshots while still busy: must not push lastBusyAt forward.
    setNow(NOW + 30_000);
    service.getSnapshot();
    // Idle from t=NOW+40s; quiet=60s from last REAL busy (NOW) elapses at NOW+60s.
    setNow(NOW + 40_000);
    liveCounts.pending = 0;
    service.getSnapshot();
    setNow(NOW + 61_000);
    const round = await service.runRound();
    expect(applied).toHaveLength(1);
    expect(round.applied).toBe(true);
  });

  it("without an explicit relaunch declaration the hub never installs, even under systemd/pm2 markers", async () => {
    const { settings } = await makeSettings();
    enable(settings);
    const counter = { calls: 0 };
    const { service, applied, handedOff } = makeService(settings, {
      fetchCounter: counter,
      classifyInput: { entryPath: ENTRY, supervised: true, inContainer: false, relaunchDeclared: false },
    });
    const round = await service.runRound();
    expect(round.applied).toBe(false);
    expect(applied).toHaveLength(0);
    expect(handedOff).toHaveLength(0);
    expect(service.getRuntimeKind()).not.toBe("supported");
    expect(counter.calls).toBe(0);
  });
}
);

describe("public activity counts", () => {
  it("gateway counts pending RPCs and leases without exposing maps", async () => {
    const { settings, db } = await makeSettings();
    void settings;
    const accounts = new AccountStore(db);
    const instances = new InstanceStore(db);
    const gateway = new InstanceGateway({ accounts, instances });
    expect(gateway.activityCounts()).toEqual({ pending: 0, remoteLeases: 0 });
    const socket = {
      send: () => {},
      close: () => {},
      on: () => {},
    };
    // No live connection: sendRequest throws offline and never enters pending.
    await expect(gateway.sendRequest("missing", "t", {})).rejects.toThrow("instance-offline");
    expect(gateway.activityCounts()).toEqual({ pending: 0, remoteLeases: 0 });
    void socket;
  });

  it("desktop registry counts non-closed streams", () => {
    const gatewayDesktop = new DesktopStreamGateway({});
    expect(gatewayDesktop.streamRegistry.activeCount()).toBe(0);
    const reserved = gatewayDesktop.streamRegistry.reserve({ accountId: "a1", instanceId: "i1", ttlMs: 60_000 });
    expect(reserved.ok).toBe(true);
    expect(gatewayDesktop.streamRegistry.activeCount()).toBe(1);
    if (reserved.ok) {
      gatewayDesktop.streamRegistry.close(reserved.record.streamId);
      expect(gatewayDesktop.streamRegistry.activeCount()).toBe(0);
    }
  });
});

describe("production start wiring: operator opt-in + real systemd marker", () => {
  it("opt-in parser accepts only the exact systemd value", () => {
    expect(relayAutoUpdateRestartOptIn({ XACPX_RELAY_AUTO_UPDATE_RESTART: "systemd" })).toBe(true);
    expect(relayAutoUpdateRestartOptIn({ XACPX_RELAY_AUTO_UPDATE_RESTART: " systemd " })).toBe(true);
    expect(relayAutoUpdateRestartOptIn({ XACPX_RELAY_AUTO_UPDATE_RESTART: "pm2" })).toBe(false);
    expect(relayAutoUpdateRestartOptIn({})).toBe(false);
  });

  async function makeProductionService(env: NodeJS.ProcessEnv) {
    const runtime = await createRelayRuntime(":memory:", {
      serving: true,
      // Mirror the real `xacpx-relay start` wiring (cli.ts passes the
      // operator opt-in from env through startRelayServer):
      relaunchDeclared: relayAutoUpdateRestartOptIn(env),
      relayAutoUpdate: {
        // entryPath stands in for the installed dist/cli.js entry the
        // production hub runs from (test runner is a source path = dev).
        classifyInput: { entryPath: ENTRY, supervised: Boolean(env.INVOCATION_ID) },
        fetchLatestVersion: async () => "0.15.0",
        installUpdate: async () => { installed.push("install"); },
        handOffForRelaunch: async () => { handedOff.push("handoff"); },
      },
    });
    return runtime;
  }
  const installed: string[] = [];
  const handedOff: string[] = [];

  it("systemd marker + explicit opt-in enables the update channel", async () => {
    installed.length = 0; handedOff.length = 0;
    const runtime = await makeProductionService({ INVOCATION_ID: "u1", XACPX_RELAY_AUTO_UPDATE_RESTART: "systemd" });
    try {
      runtime.relayAutoUpdate.setConfig({ enabled: true, window: null, quietPeriodSeconds: 0 });
      expect(runtime.relayAutoUpdate.getRuntimeKind()).toBe("supported");
      await runtime.relayAutoUpdate.runRound();
      expect(installed).toEqual(["install"]);
      expect(handedOff).toEqual(["handoff"]);
    } finally { runtime.close(); }
  });

  it("systemd marker alone (no opt-in) never installs", async () => {
    installed.length = 0; handedOff.length = 0;
    const runtime = await makeProductionService({ INVOCATION_ID: "u1" });
    try {
      runtime.relayAutoUpdate.setConfig({ enabled: true, window: null, quietPeriodSeconds: 0 });
      expect(runtime.relayAutoUpdate.getRuntimeKind()).not.toBe("supported");
      await runtime.relayAutoUpdate.runRound();
      expect(installed).toEqual([]);
      expect(handedOff).toEqual([]);
    } finally { runtime.close(); }
  });

  it("opt-in alone (no systemd marker) never installs", async () => {
    installed.length = 0; handedOff.length = 0;
    const runtime = await makeProductionService({ XACPX_RELAY_AUTO_UPDATE_RESTART: "systemd" });
    try {
      runtime.relayAutoUpdate.setConfig({ enabled: true, window: null, quietPeriodSeconds: 0 });
      expect(runtime.relayAutoUpdate.getRuntimeKind()).not.toBe("supported");
      await runtime.relayAutoUpdate.runRound();
      expect(installed).toEqual([]);
      expect(handedOff).toEqual([]);
    } finally { runtime.close(); }
  });

  it("PM2 marker + opt-in shaped value never installs (only systemd qualifies)", async () => {
    installed.length = 0; handedOff.length = 0;
    const runtime = await makeProductionService({ PM2_HOME: "/home/u/.pm2", XACPX_RELAY_AUTO_UPDATE_RESTART: "systemd" });
    try {
      runtime.relayAutoUpdate.setConfig({ enabled: true, window: null, quietPeriodSeconds: 0 });
      // The production wiring only forwards a systemd marker as
      // supervised; a lone PM2 marker must not become support.
      expect(runtime.relayAutoUpdate.getRuntimeKind()).not.toBe("supported");
      await runtime.relayAutoUpdate.runRound();
      expect(installed).toEqual([]);
      expect(handedOff).toEqual([]);
    } finally { runtime.close(); }
  });
});

describe("auto-update HTTP surface (read-only) + local CLI writer", () => {
  async function makeApp() {
    const db = await createSqlDriver(":memory:");
    initSchema(db);
    const accounts = new AccountStore(db);
    const instances = new InstanceStore(db);
    const gateway = new InstanceGateway({ accounts, instances });
    const settings = new RelaySettingsStore(db);
    const service = new RelayAutoUpdateService({
      settings,
      activityCounts: () => ({ pending: 0, remoteLeases: 0, desktopStreams: 0 }),
      fetchLatestVersion: async () => "0.15.0",
      readCurrentVersion: () => "0.14.0",
      installUpdate: async () => {},
      handOffForRelaunch: async () => {},
      classifyInput: { entryPath: ENTRY, supervised: true, relaunchDeclared: true },
    });
    const app = createApp({ accounts, instances, gateway, relayAutoUpdate: service });
    const account = accounts.createAccount("u-admin");
    const { token } = accounts.createLoginToken(account.id);
    const login = await app.request("/api/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    });
    const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
    return { app, settings, service, cookie };
  }

  it("GET returns default-off snapshot, writable:false, with the local CLI hint", async () => {
    const { app, cookie } = await makeApp();
    const res = await app.request("/api/relay/auto-update", { headers: { cookie } });
    expect(res.status).toBe(200);
    const body = await res.json() as { autoUpdate: Record<string, unknown>; writable: boolean; writeHint: string };
    expect(body.autoUpdate.enabled).toBe(false);
    expect(body.autoUpdate.runtime).toBe("supported");
    expect(body.autoUpdate.blockReason).toBe("disabled");
    expect(body.writable).toBe(false);
    expect(body.writeHint).toContain("xacpx-relay auto-update set");
  });

  it("there is no web write endpoint (PATCH is 404 and config is unchanged)", async () => {
    const { app, cookie, settings } = await makeApp();
    const before = settings.getJson("auto_update");
    const res = await app.request("/api/relay/auto-update", {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ enabled: true }),
    });
    expect(res.status).toBe(404);
    expect(settings.getJson("auto_update")).toEqual(before);
  });

  it("local CLI parser is the only writer: enable/window/quiet, rejects bad input", () => {
    const current = { enabled: false, window: null, quietPeriodSeconds: 300 };
    expect(parseAutoUpdateCliOptions(["--enable"], current)).toEqual({ enabled: true, window: null, quietPeriodSeconds: 300 });
    expect(parseAutoUpdateCliOptions(["--enable", "--window-start", "23", "--window-hours", "2", "--quiet", "60"], current))
      .toEqual({ enabled: true, window: { startHour: 23, durationHours: 2 }, quietPeriodSeconds: 60 });
    expect(parseAutoUpdateCliOptions(["--disable", "--window-all-day"], { enabled: true, window: { startHour: 2, durationHours: 4 }, quietPeriodSeconds: 300 }))
      .toEqual({ enabled: false, window: null, quietPeriodSeconds: 300 });
    expect(parseAutoUpdateCliOptions([], current)).toBeNull();
    expect(parseAutoUpdateCliOptions(["--enable", "--disable"], current)).toBeNull();
    expect(parseAutoUpdateCliOptions(["--enable", "--window-start", "99"], current)).toBeNull();
    expect(parseAutoUpdateCliOptions(["--enable", "--quiet", "-1"], current)).toBeNull();
  });

  it("graceful exit raises SIGTERM first, then forces only after the grace period", async () => {
    const signals: NodeJS.Signals[] = [];
    let exitCode: number | null = null;
    const done = gracefulRelayExit({
      killSelf: (signal) => { signals.push(signal); },
      exit: (code) => { exitCode = code; throw new Error(`exit:${code}`); },
      graceMs: 5,
    });
    await expect(done).rejects.toThrow("exit:0");
    expect(signals).toEqual(["SIGTERM"]);
    expect(exitCode).toBe(0);
  });
});
