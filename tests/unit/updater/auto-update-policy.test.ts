import { describe, expect, it } from "bun:test";

import {
  classifyUpdateRuntime,
  getAutoUpdateBlockReason,
  isHourInAutoUpdateWindow,
  isNewerRelease,
  parseAutoUpdateWindow,
  type AutoUpdateBlockInput,
} from "@ganglion/xacpx-relay-protocol/auto-update";

const NOW = 1_700_000_000_000;

function ready(overrides: Partial<AutoUpdateBlockInput> = {}): AutoUpdateBlockInput {
  return {
    enabled: true,
    runtime: "supported",
    currentVersion: "1.2.3",
    latestVersion: "1.2.4",
    localHour: 12,
    nowMs: NOW,
    busy: false,
    ...overrides,
  };
}

describe("parseAutoUpdateWindow", () => {
  it("accepts legal windows and rejects everything else", () => {
    expect(parseAutoUpdateWindow({ startHour: 23, durationHours: 2 })).toEqual({ startHour: 23, durationHours: 2 });
    expect(parseAutoUpdateWindow({ startHour: 0, durationHours: 24 })).toEqual({ startHour: 0, durationHours: 24 });
    expect(parseAutoUpdateWindow({ startHour: 24, durationHours: 2 })).toBeNull();
    expect(parseAutoUpdateWindow({ startHour: -1, durationHours: 2 })).toBeNull();
    expect(parseAutoUpdateWindow({ startHour: 2.5, durationHours: 2 })).toBeNull();
    expect(parseAutoUpdateWindow({ startHour: 23, durationHours: 0 })).toBeNull();
    expect(parseAutoUpdateWindow({ startHour: 23, durationHours: 25 })).toBeNull();
    expect(parseAutoUpdateWindow({ startHour: "23", durationHours: 2 })).toBeNull();
    expect(parseAutoUpdateWindow(null)).toBeNull();
    expect(parseAutoUpdateWindow("all-day")).toBeNull();
    expect(parseAutoUpdateWindow([23, 2])).toBeNull();
  });
});

describe("isHourInAutoUpdateWindow", () => {
  it("wraps past midnight: 23 + 2h covers 23 and 0 only", () => {
    const window = { startHour: 23, durationHours: 2 };
    expect(isHourInAutoUpdateWindow(23, window)).toBe(true);
    expect(isHourInAutoUpdateWindow(0, window)).toBe(true);
    expect(isHourInAutoUpdateWindow(1, window)).toBe(false);
    expect(isHourInAutoUpdateWindow(22, window)).toBe(false);
  });

  it("a null window allows every hour", () => {
    expect(isHourInAutoUpdateWindow(3, null)).toBe(true);
    expect(isHourInAutoUpdateWindow(3, undefined)).toBe(true);
    expect(isHourInAutoUpdateWindow(3, { startHour: 0, durationHours: 24 })).toBe(true);
  });
});

describe("isNewerRelease", () => {
  it("counts only strictly newer stable releases", () => {
    expect(isNewerRelease("1.2.3", "1.2.4")).toBe(true);
    expect(isNewerRelease("1.2.3", "2.0.0")).toBe(true);
    expect(isNewerRelease("1.2.3", "1.2.3")).toBe(false);
    expect(isNewerRelease("1.2.3", "1.2.2")).toBe(false);
    expect(isNewerRelease("1.2.3", "1.2.4+build.9")).toBe(true);
  });

  it("never counts a prerelease latest as an update", () => {
    expect(isNewerRelease("1.2.3", "1.2.4-beta.1")).toBe(false);
    expect(isNewerRelease("1.2.3", "2.0.0-rc.1")).toBe(false);
  });

  it("rejects unparseable versions", () => {
    expect(isNewerRelease("1.2.3", "latest")).toBe(false);
    expect(isNewerRelease("1.2", "1.2.4")).toBe(false);
    expect(isNewerRelease("", "1.2.4")).toBe(false);
    expect(isNewerRelease("1.2.3", "")).toBe(false);
  });
});

describe("classifyUpdateRuntime", () => {
  it("source-tree entries and direct TS runs are dev", () => {
    expect(classifyUpdateRuntime({ entryPath: "D:/project/xacpx/src/cli.ts" })).toBe("dev");
    expect(classifyUpdateRuntime({ entryPath: "/home/u/xacpx/src/cli.ts", daemonRun: true })).toBe("dev");
    expect(classifyUpdateRuntime({ entryPath: "C:\\project\\xacpx\\src\\cli.ts" })).toBe("dev");
  });

  it("foreground runs without daemon env or supervisor are unsupported", () => {
    expect(classifyUpdateRuntime({
      entryPath: "/usr/lib/node_modules/@ganglion/xacpx/dist/cli.js",
      daemonRun: false,
      supervised: false,
    })).toBe("unsupported");
    expect(classifyUpdateRuntime({ entryPath: "/usr/lib/node_modules/@ganglion/xacpx/dist/cli.js" })).toBe("unsupported");
  });

  it("daemon or supervised packaged entries are supported", () => {
    const entryPath = "/usr/lib/node_modules/@ganglion/xacpx/dist/cli.js";
    expect(classifyUpdateRuntime({ entryPath, daemonRun: true })).toBe("supported");
    expect(classifyUpdateRuntime({ entryPath, supervised: true })).toBe("supported");
  });
});

describe("getAutoUpdateBlockReason", () => {
  it("defaults to disabled and returns reasons in order", () => {
    expect(getAutoUpdateBlockReason(ready({ enabled: undefined }))).toBe("disabled");
    expect(getAutoUpdateBlockReason(ready({ enabled: false, runtime: "dev" }))).toBe("disabled");
    expect(getAutoUpdateBlockReason(ready({ runtime: "dev" }))).toBe("dev");
    expect(getAutoUpdateBlockReason(ready({ runtime: "unsupported" }))).toBe("unsupported");
    expect(getAutoUpdateBlockReason(ready({ latestVersion: "1.2.3" }))).toBe("not-available");
    expect(getAutoUpdateBlockReason(ready({ latestVersion: "1.2.4-beta.1" }))).toBe("not-available");
    expect(getAutoUpdateBlockReason(ready({ latestVersion: null }))).toBe("not-available");
    expect(getAutoUpdateBlockReason(ready({ applying: true }))).toBe("applying");
    expect(getAutoUpdateBlockReason(ready())).toBeNull();
  });

  it("enforces the update window, including past midnight", () => {
    const window = { startHour: 23, durationHours: 2 };
    expect(getAutoUpdateBlockReason(ready({ autoUpdateWindow: window, localHour: 0 }))).toBeNull();
    expect(getAutoUpdateBlockReason(ready({ autoUpdateWindow: window, localHour: 12 }))).toBe("outside-update-window");
    expect(getAutoUpdateBlockReason(ready({ autoUpdateWindow: null, localHour: 12 }))).toBeNull();
  });

  it("fails closed when the busy probe is unknown or failed", () => {
    expect(getAutoUpdateBlockReason(ready({ busy: true }))).toBe("busy");
    expect(getAutoUpdateBlockReason(ready({ busy: "unknown" }))).toBe("busy");
    expect(getAutoUpdateBlockReason(ready({ busy: false, busyProbeFailed: true }))).toBe("busy");
  });

  it("blocks during the default 300s quiet period after last busy", () => {
    expect(getAutoUpdateBlockReason(ready({ lastBusyAtMs: NOW - 60_000 }))).toBe("recent-busy");
    expect(getAutoUpdateBlockReason(ready({ lastBusyAtMs: NOW - 301_000 }))).toBeNull();
    expect(getAutoUpdateBlockReason(ready({
      lastBusyAtMs: NOW - 60_000,
      quietPeriodSeconds: 30,
    }))).toBeNull();
  });

  it("backs off after 3 failures for the same target until nextRetryAt", () => {
    const backedOff = ready({
      failureCount: 3,
      targetVersion: "1.2.4",
      nextRetryAtMs: NOW + 60_000,
    });
    expect(getAutoUpdateBlockReason(backedOff)).toBe("backoff");
    expect(getAutoUpdateBlockReason(ready({
      failureCount: 3,
      targetVersion: "1.2.4",
      nextRetryAtMs: NOW - 1,
    }))).toBeNull();
    expect(getAutoUpdateBlockReason(ready({
      failureCount: 2,
      targetVersion: "1.2.4",
      nextRetryAtMs: NOW + 60_000,
    }))).toBeNull();
    // Failures recorded for a different version do not back off this target.
    expect(getAutoUpdateBlockReason(ready({
      failureCount: 5,
      failureVersion: "1.2.3",
      targetVersion: "1.2.4",
      nextRetryAtMs: NOW + 60_000,
    }))).toBeNull();
  });

  it("checks window before busy and busy before backoff", () => {
    expect(getAutoUpdateBlockReason(ready({
      autoUpdateWindow: { startHour: 23, durationHours: 2 },
      localHour: 12,
      busy: true,
    }))).toBe("outside-update-window");
    expect(getAutoUpdateBlockReason(ready({
      busy: "unknown",
      failureCount: 9,
      nextRetryAtMs: NOW + 60_000,
    }))).toBe("busy");
  });
});
