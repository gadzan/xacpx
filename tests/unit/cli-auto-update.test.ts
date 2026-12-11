// tests/unit/cli-auto-update.test.ts
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "bun:test";

import { runCli } from "../../src/cli";

async function removeTempHome(home: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rm(home, { recursive: true, force: true });
      return;
    } catch (error) {
      if (attempt >= 14) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

async function withTempHome<T>(fn: (home: string) => Promise<T>): Promise<T> {
  const home = await mkdtemp(join(tmpdir(), "xacpx-auto-update-cli-"));
  const previous = { HOME: process.env.HOME, XACPX_CONFIG: process.env.XACPX_CONFIG, XACPX_STATE: process.env.XACPX_STATE };
  process.env.HOME = home;
  delete process.env.XACPX_CONFIG;
  delete process.env.XACPX_STATE;
  try {
    return await fn(home);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await removeTempHome(home);
  }
}

async function seedConfig(home: string, extra: Record<string, unknown> = {}): Promise<string> {
  const dir = join(home, ".xacpx");
  await mkdir(dir, { recursive: true });
  const configPath = join(dir, "config.json");
  const config = {
    transport: { type: "acpx-bridge" },
    agents: { codex: { driver: "codex" } },
    workspaces: { api: { cwd: "/repo/api" } },
    language: "en",
    customField: "keep-me",
    ...extra,
  };
  await writeFile(configPath, JSON.stringify(config, null, 2));
  return configPath;
}

async function readRawConfig(configPath: string): Promise<any> {
  return JSON.parse(await readFile(configPath, "utf8"));
}

test("status defaults to off and reports config without fabricating runtime state", async () => {
  await withTempHome(async (home) => {
    const configPath = await seedConfig(home);
    const lines: string[] = [];
    const code = await runCli(["auto-update", "status"], { print: (line) => lines.push(line) });
    expect(code).toBe(0);
    const text = lines.join("\n");
    expect(text).toContain("Idle auto-update");
    expect(text).toContain("enabled: no");
    expect(text).toContain("window: all day");
    // No daemon was started for this: runtime state must say so honestly.
    expect(text.toLowerCase()).toContain("daemon");
    const raw = await readRawConfig(configPath);
    expect(raw.autoUpdate).toBeUndefined();
  });
});

test("enable persists, preserves other fields, and hot-reloads next status read", async () => {
  await withTempHome(async (home) => {
    const configPath = await seedConfig(home);
    const lines: string[] = [];
    const enabled = await runCli(["auto-update", "enable"], { print: (line) => lines.push(line) });
    expect(enabled).toBe(0);
    let raw = await readRawConfig(configPath);
    expect(raw.autoUpdate.enabled).toBe(true);
    expect(raw.customField).toBe("keep-me");
    expect(raw.agents).toEqual({ codex: { driver: "codex" } });
    expect(raw.workspaces).toEqual({ api: { cwd: "/repo/api" } });

    lines.length = 0;
    const statusCode = await runCli(["auto-update", "status"], { print: (line) => lines.push(line) });
    expect(statusCode).toBe(0);
    expect(lines.join("\n")).toContain("enabled: yes");

    lines.length = 0;
    const disabled = await runCli(["auto-update", "disable"], { print: (line) => lines.push(line) });
    expect(disabled).toBe(0);
    raw = await readRawConfig(configPath);
    expect(raw.autoUpdate.enabled).toBe(false);
    expect(raw.customField).toBe("keep-me");
  });
});

test("window accepts 03:00+2h, cross-midnight, and rejects malformed values", async () => {
  await withTempHome(async (home) => {
    const configPath = await seedConfig(home);
    const print = () => {};
    expect(await runCli(["auto-update", "enable", "--window", "03:00+2h"], { print })).toBe(0);
    let raw = await readRawConfig(configPath);
    expect(raw.autoUpdate.window).toEqual({ startHour: 3, durationHours: 2 });

    expect(await runCli(["auto-update", "enable", "--window", "23:00+3h"], { print })).toBe(0);
    raw = await readRawConfig(configPath);
    expect(raw.autoUpdate.window).toEqual({ startHour: 23, durationHours: 3 });

    const bad = ["24:00+2h", "03:00+0h", "03:00+25h", "3pm+2h", "03:00", "03:60+2h", ""];
    for (const value of bad) {
      expect(await runCli(["auto-update", "enable", "--window", value], { print })).toBe(1);
    }
    raw = await readRawConfig(configPath);
    expect(raw.autoUpdate.window).toEqual({ startHour: 23, durationHours: 3 });
    expect(raw.autoUpdate.enabled).toBe(true);
  });
});

test("disable always works, including when auto-update was never configured", async () => {
  await withTempHome(async (home) => {
    const configPath = await seedConfig(home);
    const lines: string[] = [];
    const code = await runCli(["auto-update", "disable"], { print: (line) => lines.push(line) });
    expect(code).toBe(0);
    const raw = await readRawConfig(configPath);
    expect(raw.autoUpdate.enabled).toBe(false);
    expect(raw.customField).toBe("keep-me");
    expect(lines.join("\n")).toContain("disabled");
  });
});

test("status with a running daemon reports pid and honest unavailable runtime when CLI version differs", async () => {
  await withTempHome(async (home) => {
    await seedConfig(home, { autoUpdate: { enabled: true, window: null, quietPeriodSeconds: 300 } });
    const lines: string[] = [];
    const code = await runCli(["auto-update", "status"], {
      controller: {
        getStatus: async () => ({ state: "running", pid: 4242, status: { pid: 4242, started_at: "s", heartbeat_at: "h", config_path: "c", state_path: "s", app_log: "a", stdout_log: "o", stderr_log: "e" } } as never),
        start: async () => ({ state: "started", pid: 4242 } as never),
        stop: async () => ({ state: "stopped", detail: "stopped" } as never),
      },
      print: (line) => lines.push(line),
    });
    expect(code).toBe(0);
    const text = lines.join("\n");
    expect(text).toContain("daemon: running (pid 4242)");
    expect(text).toContain("running version: unavailable");
    expect(text).toContain("runtime: unavailable");
    expect(text).toContain("block reason: unavailable");
    // No guessed daemon version may be printed from this CLI's own build.
    expect(text).not.toContain("block reason: not-available");
  });
});

test("status reports indeterminate when the daemon query fails, never stopped", async () => {
  await withTempHome(async (home) => {
    await seedConfig(home);
    const lines: string[] = [];
    const code = await runCli(["auto-update", "status"], {
      controller: {
        getStatus: async () => { throw new Error("status io broke"); },
        start: async () => ({ state: "started", pid: 1 } as never),
        stop: async () => ({ state: "stopped", detail: "stopped" } as never),
      },
      print: (line) => lines.push(line),
    });
    expect(code).toBe(0);
    const text = lines.join("\n");
    expect(text).toContain("daemon: indeterminate");
    expect(text).toContain("status io broke");
    expect(text).not.toContain("daemon: stopped");
  });
});

test("status is read-only and does not initialize a missing config", async () => {
  await withTempHome(async (home) => {
    // Deliberately no seeded config file at all.
    const lines: string[] = [];
    const code = await runCli(["auto-update", "status"], { print: (line) => lines.push(line) });
    expect(code).toBe(0);
    expect(lines.join("\n")).toContain("enabled: no");
    const { existsSync } = await import("node:fs");
    expect(existsSync(join(home, ".xacpx", "config.json"))).toBe(false);
  });
});

test("enable preserves unknown raw fields inside autoUpdate through the locked patch path", async () => {
  await withTempHome(async (home) => {
    const configPath = await seedConfig(home, {
      autoUpdate: { enabled: false, quietPeriodSeconds: 120, customFutureField: "keep-raw", nested: { a: 1 } },
    });
    expect(await runCli(["auto-update", "enable"], { print: () => {} })).toBe(0);
    let raw = await readRawConfig(configPath);
    expect(raw.autoUpdate.enabled).toBe(true);
    expect(raw.autoUpdate.quietPeriodSeconds).toBe(120);
    expect(raw.autoUpdate.customFutureField).toBe("keep-raw");
    expect(raw.autoUpdate.nested).toEqual({ a: 1 });
    // And the reverse: disabling must not clobber another field written between calls.
    raw.autoUpdate.enabled = true;
    const { writeFile: wf } = await import("node:fs/promises");
    await wf(configPath, JSON.stringify(raw, null, 2));
    expect(await runCli(["auto-update", "disable"], { print: () => {} })).toBe(0);
    raw = await readRawConfig(configPath);
    expect(raw.autoUpdate.enabled).toBe(false);
    expect(raw.autoUpdate.customFutureField).toBe("keep-raw");
    expect(raw.autoUpdate.quietPeriodSeconds).toBe(120);
  });
});

test("enable keeps an existing quiet period and only changes what was asked", async () => {
  await withTempHome(async (home) => {
    const configPath = await seedConfig(home, {
      autoUpdate: { enabled: false, window: { startHour: 1, durationHours: 5 }, quietPeriodSeconds: 120 },
    });
    expect(await runCli(["auto-update", "enable"], { print: () => {} })).toBe(0);
    const raw = await readRawConfig(configPath);
    expect(raw.autoUpdate).toEqual({ enabled: true, window: { startHour: 1, durationHours: 5 }, quietPeriodSeconds: 120 });
  });
});
