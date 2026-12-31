import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { expect, test } from "bun:test";

import { checkBridge } from "../../../src/doctor/checks/bridge-check";
import { checkSqlite } from "../../../src/doctor/checks/sqlite-check";
import { main as doctorMain } from "../../../src/doctor/index";
import { runDoctor } from "../../../src/doctor/doctor";
import type { DoctorCheckResult } from "../../../src/doctor/doctor-types";
import { checkConfig } from "../../../src/doctor/checks/config-check";
import { checkDaemon } from "../../../src/doctor/checks/daemon-check";
import { checkRuntime } from "../../../src/doctor/checks/runtime-check";
import { DaemonStatusStore } from "../../../src/daemon/daemon-status";
import { SqliteDbService } from "../../../src/threads/db";

async function createTempHome(): Promise<string> {
  return await mkdtemp(join(tmpdir(), "xacpx-doctor-"));
}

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

async function writeConfig(home: string, contents: string): Promise<string> {
  const configDir = join(home, ".xacpx");
  await mkdir(configDir, { recursive: true });
  const configPath = join(configDir, "config.json");
  await writeFile(configPath, contents, "utf8");
  return configPath;
}

function check(id: string, severity: DoctorCheckResult["severity"] = "pass"): DoctorCheckResult {
  return { id, label: id, severity, summary: `${id} ${severity}` };
}

function stubs(): NonNullable<Parameters<typeof runDoctor>[1]> {
  return {
    checkConfig: async () => check("config"),
    checkRuntime: async () => check("runtime"),
    checkLogs: (async () => check("logs", "skip")) as never,
    checkDaemon: async () => check("daemon"),
    checkOrphans: (async () => check("orphans", "skip")) as never,
    checkAntigravity: (async () => check("antigravity", "skip")) as never,
    checkBridge: async () => check("bridge"),
    checkPlugins: (async () => check("plugins", "skip")) as never,
    checkClaudePlugins: async () => check("claude-plugins", "skip"),
    checkSqlite: async () => check("sqlite", "skip"),
  };
}

test("config check passes for a valid config file", async () => {
  const home = await createTempHome();
  try {
    const configPath = await writeConfig(home, JSON.stringify({
      transport: { type: "acpx-bridge" },
      agents: { codex: { driver: "codex" } },
      workspaces: { backend: { cwd: "/tmp" } },
    }));
    const result = await checkConfig({
      resolveRuntimePaths: () => ({ configPath, statePath: join(home, ".xacpx", "state.json") }),
    });
    expect(result.severity).toBe("pass");
    expect(result.metadata?.configPath).toBe(configPath);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("config check fails with config path detail when parsing fails", async () => {
  const home = await createTempHome();
  try {
    const configPath = await writeConfig(home, "{");
    const result = await checkConfig({
      resolveRuntimePaths: () => ({ configPath, statePath: join(home, ".xacpx", "state.json") }),
    });
    expect(result.severity).toBe("fail");
    expect(result.details).toContain(`config path: ${configPath}`);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("runtime check passes on a fresh install when runtime paths are creatable", async () => {
  const home = await createTempHome();
  try {
    const result = await checkRuntime({ home, probe: createRuntimeProbe({ directories: [home] }), platform: "win32" });
    expect(result.severity).toBe("pass");
    expect(result.details?.join("\n") ?? "").toContain(join(home, ".xacpx", "runtime"));
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("daemon check passes when daemon status is running", async () => {
  const home = await createTempHome();
  const runtimeDir = join(home, ".xacpx", "runtime");
  const pid = 12345;
  try {
    await mkdir(runtimeDir, { recursive: true });
    await writeFile(join(runtimeDir, "daemon.pid"), `${pid}\n`, "utf8");
    await new DaemonStatusStore(join(runtimeDir, "status.json")).save({
      pid,
      started_at: "2026-04-07T00:00:00.000Z",
      heartbeat_at: "2026-04-07T00:01:00.000Z",
      config_path: "/cfg",
      state_path: "/state",
      app_log: "/app",
      stdout_log: "/out",
      stderr_log: "/err",
    });
    expect((await checkDaemon({ home, isProcessRunning: (currentPid) => currentPid === pid })).severity).toBe("pass");
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("bridge check reports the in-process runtime configuration", async () => {
  const result = await checkBridge({
    verbose: true,
    loadConfig: async () => ({ transport: { type: "acpx-bridge", permissionMode: "approve-all", nonInteractivePermissions: "deny" } }) as never,
  });
  expect(result.severity).toBe("pass");
  expect(result.label).toBe("Runtime");
  expect(result.details?.join("\n") ?? "").toContain("native ACP runtime (in-process)");
});

test("bridge check fails when runtime configuration cannot be loaded", async () => {
  const result = await checkBridge({ loadConfig: async () => { throw new Error("config exploded"); } });
  expect(result.severity).toBe("fail");
  expect(result.details?.join("\n") ?? "").toContain("config exploded");
});

test("sqlite check skips an absent database without creating it", async () => {
  const home = await createTempHome();
  try {
    const dbPath = join(home, "xacpx.sqlite");
    expect(await checkSqlite({ dbPath })).toMatchObject({ id: "sqlite", severity: "skip" });
    await expect(access(dbPath)).rejects.toThrow();
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("sqlite check opens a valid database and reports corruption", async () => {
  const home = await createTempHome();
  try {
    const dbPath = join(home, "xacpx.sqlite");
    const db = new SqliteDbService();
    db.open(dbPath);
    db.transaction((session) => session.run("INSERT INTO workspaces (id, name, path, kind, created_at, updated_at) VALUES ('ws', 'ws', '/tmp', 'registered', 'now', 'now')"));
    db.close();
    // Bun's node:sqlite shim releases WAL handles one event-loop turn after close().
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(await checkSqlite({ dbPath })).toMatchObject({ severity: "pass", summary: "database integrity check passed" });
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    await rm(`${dbPath}-wal`, { force: true });
    await rm(`${dbPath}-shm`, { force: true });
    await writeFile(dbPath, "not sqlite");
    expect(await checkSqlite({ dbPath })).toMatchObject({ severity: "fail" });
  } finally {
    await removeTempHome(home);
  }
});

test("doctor runs baseline checks in stable order without legacy orchestration checks", async () => {
  const calls: string[] = [];
  const createCheck = (id: string) => async () => {
    calls.push(id);
    return check(id);
  };
  const result = await runDoctor({}, {
    loadConfig: async () => ({}) as never,
    checkConfig: createCheck("config"),
    checkRuntime: createCheck("runtime"),
    checkLogs: createCheck("logs") as never,
    checkDaemon: createCheck("daemon"),
    checkOrphans: createCheck("orphans") as never,
    checkAntigravity: createCheck("antigravity") as never,
    checkBridge: createCheck("bridge"),
    checkPlugins: createCheck("plugins") as never,
    checkClaudePlugins: createCheck("claude-plugins"),
    checkSqlite: createCheck("sqlite"),
  });
  expect(calls).toEqual(["config", "runtime", "logs", "daemon", "orphans", "antigravity", "bridge", "plugins", "claude-plugins", "sqlite"]);
  expect(result.report.checks.map((entry) => entry.id)).toEqual([...calls, "smoke"]);
  expect(result.report.checks.at(-1)).toMatchObject({ id: "smoke", severity: "skip" });
});

test("doctor honors injected home for config, runtime, daemon and sqlite paths", async () => {
  const home = "/tmp/xacpx-alt-home";
  const seen: Record<string, string | undefined> = {};
  await runDoctor({}, {
    ...stubs(),
    home,
    checkConfig: async (options) => { seen.config = options.resolveRuntimePaths?.().configPath; return check("config"); },
    checkRuntime: async (options) => { seen.home = options.home; seen.runtimeConfig = options.configPath; return check("runtime"); },
    checkDaemon: async (options) => { seen.daemonHome = options.home; seen.daemonConfig = options.configPath; return check("daemon"); },
    checkSqlite: async (options) => { seen.db = options.dbPath; return check("sqlite"); },
  });
  expect(seen).toEqual({
    config: join(home, ".xacpx", "config.json"),
    home,
    runtimeConfig: join(home, ".xacpx", "config.json"),
    daemonHome: home,
    daemonConfig: join(home, ".xacpx", "config.json"),
    db: join(home, ".xacpx", "xacpx.sqlite"),
  });
});

test("doctor runs the smoke check only when requested", async () => {
  let calls = 0;
  const checkSmoke = async () => { calls += 1; return check("smoke", "warn"); };
  const without = await runDoctor({}, { ...stubs(), checkSmoke });
  expect(calls).toBe(0);
  expect(without.report.checks.at(-1)).toMatchObject({ severity: "skip" });
  const withSmoke = await runDoctor({ smoke: true }, { ...stubs(), checkSmoke });
  expect(calls).toBe(1);
  expect(withSmoke.report.checks.at(-1)).toMatchObject({ severity: "warn" });
});

test("doctor returns exit code 1 when any check fails", async () => {
  const result = await runDoctor({}, { ...stubs(), checkRuntime: async () => check("runtime", "fail") });
  expect(result.exitCode).toBe(1);
  expect(result.output).toContain("Summary: PASS 3, WARN 0, FAIL 1, SKIP 7");
});

test("doctor does not run fixes unless --fix is set", async () => {
  let ran = false;
  const result = await runDoctor({}, {
    ...stubs(),
    checkRuntime: async () => ({
      ...check("runtime", "fail"),
      fixes: [{ id: "runtime.repair", title: "repair", run: async () => { ran = true; return { ok: true, message: "fixed" }; } }],
    }),
  });
  expect(ran).toBe(false);
  expect(result.exitCode).toBe(1);
});

test("doctor applies fixes, records withheld fixes and reruns only affected checks", async () => {
  let runtimeCalls = 0;
  let daemonCalls = 0;
  const result = await runDoctor({ fix: true }, {
    ...stubs(),
    checkRuntime: async () => {
      runtimeCalls += 1;
      return runtimeCalls === 1 ? {
        ...check("runtime", "fail"),
        fixes: [{ id: "runtime.repair", title: "repair runtime", run: async () => ({ ok: true, message: "repaired" }) }],
      } : check("runtime");
    },
    checkDaemon: async () => {
      daemonCalls += 1;
      return {
        ...check("daemon", "warn"),
        fixes: [{ id: "daemon.clear", title: "clear daemon", withheld: "stop first", run: async () => ({ ok: true, message: "unused" }) }],
      };
    },
  });
  expect(runtimeCalls).toBe(2);
  expect(daemonCalls).toBe(1);
  expect(result.report.repairs).toEqual([
    { checkId: "runtime", fixId: "runtime.repair", title: "repair runtime", status: "applied", message: "repaired" },
    { checkId: "daemon", fixId: "daemon.clear", title: "clear daemon", status: "skipped", message: "stop first" },
  ]);
  expect(result.exitCode).toBe(0);
});

test("doctor captures throwing fixes as failed", async () => {
  const result = await runDoctor({ fix: true }, {
    ...stubs(),
    checkRuntime: async () => ({
      ...check("runtime", "fail"),
      fixes: [{ id: "runtime.repair", title: "repair", run: async () => { throw new Error("boom"); } }],
    }),
  });
  expect(result.report.repairs?.[0]).toMatchObject({ status: "failed", message: "boom" });
  expect(result.exitCode).toBe(1);
});

test("doctor index prints rendered output", async () => {
  const lines: string[] = [];
  const exitCode = await doctorMain({}, {
    runDoctor: async () => ({ report: { checks: [] }, output: ["PASS Config: ok"], exitCode: 0 }),
    print: (line) => lines.push(line),
  });
  expect(exitCode).toBe(0);
  expect(lines).toEqual(["PASS Config: ok"]);
});

function createRuntimeProbe(options: { directories: string[]; deniedAccess?: string[] }) {
  const directories = new Set(options.directories);
  const deniedAccess = new Set(options.deniedAccess ?? []);
  return {
    async stat(path: string) {
      if (directories.has(path)) return { isDirectory: () => true };
      throw createErrno("ENOENT", path);
    },
    async access(path: string, mode: number) {
      expect(mode).toBe(constants.W_OK);
      if (!directories.has(path) || deniedAccess.has(path)) throw createErrno("EACCES", path);
    },
  };
}

function createErrno(code: string, path: string): NodeJS.ErrnoException {
  const error = new Error(`${code}: ${path}`) as NodeJS.ErrnoException;
  error.code = code;
  return error;
}
