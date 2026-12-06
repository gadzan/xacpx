import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "bun:test";

import { runCli } from "../../src/cli";
import { normalizeWorkspacePath } from "../../src/config/workspace-helpers";
import { listAgentTemplates } from "../../src/config/agent-templates";
import { SqliteDbService } from "../../src/threads/db";
import { setLocale, t } from "../../src/i18n";

async function removeTempHome(home: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rm(home, { recursive: true, force: true });
      return;
    } catch (error) {
      // Bun's node:sqlite shim releases Windows handles one event-loop turn
      // after close(); retry briefly instead of failing the test cleanup.
      if (attempt >= 14) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

async function withTempHome<T>(fn: (home: string) => Promise<T>): Promise<T> {
  const home = await mkdtemp(join(tmpdir(), "xacpx-cli-"));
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

async function readConfig(home: string): Promise<any> {
  return JSON.parse(await readFile(join(home, ".xacpx", "config.json"), "utf8"));
}

function openDb(home: string): SqliteDbService {
  const db = new SqliteDbService();
  db.open(join(home, ".xacpx", "xacpx.sqlite"));
  return db;
}

function insertWorkspace(db: SqliteDbService, id = "api"): void {
  db.transaction((session) => session.run(
    "INSERT INTO workspaces (id, name, path, kind, created_at, updated_at) VALUES (?, ?, '/repo/api', 'registered', 'now', 'now')",
    [id, id],
  ));
}

function insertThread(db: SqliteDbService, id: string, workspaceId = "api"): void {
  db.transaction((session) => session.run(
    "INSERT INTO threads (id, kind, title, workspace_id, created_at, updated_at) VALUES (?, 'direct', ?, ?, 'now', 'now')",
    [id, id, workspaceId],
  ));
}

function insertJob(db: SqliteDbService, id: string, name: string, nextRunAt: number): void {
  db.transaction((session) => session.run(
    "INSERT INTO scheduled_jobs (id, name, thread_id, text, trigger_json, next_run_at, enabled, created_at, updated_at) VALUES (?, ?, 'thread', 'check CI', ?, ?, 1, 'now', 'now')",
    [id, name, JSON.stringify({ type: "cron", expression: "0 * * * *" }), nextRunAt],
  ));
}

const stoppedController = {
  getStatus: async () => ({ state: "stopped" as const }),
  start: async () => ({ state: "started" as const, pid: 123 }),
  stop: async () => ({ state: "stopped" as const, detail: "stopped" as const }),
};

test("prints running status", async () => {
  setLocale("zh");
  const lines: string[] = [];
  const code = await runCli(["status"], {
    controller: {
      getStatus: async () => ({
        state: "running", pid: 12345,
        status: { pid: 12345, started_at: "start", heartbeat_at: "heartbeat", config_path: "/cfg", state_path: "/state", app_log: "/app", stdout_log: "/out", stderr_log: "/err" },
      }),
      start: async () => ({ state: "started", pid: 12345 }),
      stop: async () => ({ state: "stopped", detail: "stopped" }),
    },
    print: (line) => lines.push(line),
  });
  expect(code).toBe(0);
  expect(lines).toEqual([t().cli.running, "PID: 12345", "Started: start", "Heartbeat: heartbeat", "Config: /cfg", "State: /state", "App Log: /app", "Stdout: /out", "Stderr: /err"]);
});

test("start on an absent database runs first-use onboarding", async () => {
  await withTempHome(async () => {
    const plans: unknown[] = [];
    const answers = ["", "1"];
    const code = await runCli(["start"], {
      controller: {
        ...stoppedController,
        start: async (options) => { plans.push(options?.firstRunOnboarding); return { state: "started", pid: 123 }; },
      },
      isInteractive: () => true,
      cwd: () => "/repo/backend",
      promptText: async () => answers.shift() ?? "",
      print: () => {},
    });
    expect(code).toBe(0);
    expect(plans).toMatchObject([{ alias: "backend:codex", workspace: "backend", workspaceCwd: "/repo/backend" }]);
  });
});

test("start skips onboarding when SQLite already contains a thread", async () => {
  await withTempHome(async (home) => {
    await runCli(["workspace", "list"], { print: () => {} });
    const db = openDb(home);
    insertWorkspace(db);
    insertThread(db, "existing");
    db.close();
    const plans: unknown[] = [];
    await runCli(["start"], {
      controller: {
        ...stoppedController,
        start: async (options) => { plans.push(options?.firstRunOnboarding); return { state: "started", pid: 123 }; },
      },
      isInteractive: () => true,
      promptText: async () => { throw new Error("must not prompt"); },
      print: () => {},
    });
    expect(plans).toEqual([undefined]);
  });
});

test("workspace list/add sanitize names and use config helpers", async () => {
  setLocale("zh");
  await withTempHome(async (home) => {
    const lines: string[] = [];
    expect(await runCli(["workspace", "add"], { cwd: () => "/repo/my backend!", print: (line) => lines.push(line) })).toBe(0);
    expect(lines).toContain(t().cli.workspaceSaved("my-backend", "/repo/my backend!"));
    expect((await readConfig(home)).workspaces["my-backend"].cwd).toBe("/repo/my backend!");
    lines.length = 0;
    expect(await runCli(["ws", "list"], { print: (line) => lines.push(line) })).toBe(0);
    expect(lines).toContain("- my-backend: /repo/my backend!");
  });
});

test("workspace rm removes config and an unreferenced SQLite workspace row", async () => {
  await withTempHome(async (home) => {
    expect(await runCli(["workspace", "add", "api"], { cwd: () => "/repo/api", print: () => {} })).toBe(0);
    const db = openDb(home);
    insertWorkspace(db);
    db.close();
    const lines: string[] = [];
    expect(await runCli(["workspace", "rm", " api "], { print: (line) => lines.push(line) })).toBe(0);
    expect(lines).toEqual([t().cli.workspaceRemoved("api")]);
    expect((await readConfig(home)).workspaces.api).toBeUndefined();
    const verify = openDb(home);
    expect(verify.transaction((session) => session.get("SELECT id FROM workspaces WHERE id = 'api'"))).toBeUndefined();
    verify.close();
  });
});

test("workspace rm refuses persisted thread/profile references", async () => {
  await withTempHome(async (home) => {
    expect(await runCli(["workspace", "add", "api"], { cwd: () => "/repo/api", print: () => {} })).toBe(0);
    const db = openDb(home);
    insertWorkspace(db);
    insertThread(db, "thread-1");
    db.transaction((session) => session.run(
      "INSERT INTO profiles (id, name, agent, driver, workspace_id, created_at, updated_at) VALUES ('profile-1', 'p', 'codex', 'codex', 'api', 'now', 'now')",
    ));
    db.close();
    const lines: string[] = [];
    expect(await runCli(["workspace", "rm", "api"], { print: (line) => lines.push(line) })).toBe(1);
    expect(lines).toEqual([t().cli.workspaceRemoveStillReferenced("api", "thread-1, profile-1")]);
    expect((await readConfig(home)).workspaces.api.cwd).toBe(normalizeWorkspacePath("/repo/api"));
  });
});

test("workspace rm refuses dedicated workspaces and running daemons", async () => {
  await withTempHome(async (home) => {
    await runCli(["workspace", "list"], { print: () => {} });
    const configPath = join(home, ".xacpx", "config.json");
    const config = await readConfig(home);
    config.workspaces.bot = { cwd: "/bot", dedicated: true };
    await writeFile(configPath, JSON.stringify(config));
    const lines: string[] = [];
    expect(await runCli(["ws", "rm", "bot"], { print: (line) => lines.push(line) })).toBe(1);
    expect(lines).toEqual([t().cli.workspaceDedicatedRemove("bot")]);
    lines.length = 0;
    expect(await runCli(["ws", "rm", "home"], {
      controller: { ...stoppedController, getStatus: async () => ({ state: "running", pid: 1, status: {} as never }) },
      print: (line) => lines.push(line),
    })).toBe(1);
    expect(lines).toEqual([t().cli.workspaceRemoveDaemonRunning]);
  });
});

test("plugin data uses the state directory that owns the active config", async () => {
  await withTempHome(async (home) => {
    const configPath = join(home, "custom-state", "config.json");
    process.env.XACPX_CONFIG = configPath;
    const dataDir = join(home, "custom-state", "plugin-data", "demo");
    await mkdir(dataDir, { recursive: true });
    await writeFile(join(dataDir, "a.json"), "1234");
    const lines: string[] = [];
    expect(await runCli(["plugin", "data", "demo"], { print: (line) => lines.push(line) })).toBe(0);
    expect(lines).toEqual([
      `Data directory: ${dataDir}`,
      "Exists: yes",
      "Files: 1",
      "Bytes: 4",
    ]);
  });
});

test("agent templates and add/list/rm still work", async () => {
  await withTempHome(async (home) => {
    const lines: string[] = [];
    expect(await runCli(["agent", "templates"], { print: (line) => lines.push(line) })).toBe(0);
    expect(lines).toEqual([t().cli.agentTemplatesHeader, ...listAgentTemplates().map((name) => `- ${name}`)]);
    expect(await runCli(["agent", "add", "kimi"], { print: () => {} })).toBe(0);
    expect((await readConfig(home)).agents.kimi).toEqual({ driver: "kimi" });
    expect(await runCli(["agents", "rm", "kimi"], { print: () => {} })).toBe(0);
    expect((await readConfig(home)).agents.kimi).toBeUndefined();
  });
});

test("later list renders SchedulerPlugin jobs sorted by next run", async () => {
  setLocale("zh");
  await withTempHome(async (home) => {
    await runCli(["later", "list"], { print: () => {} });
    const db = openDb(home);
    insertJob(db, "later-job", "Check CI", Date.parse("2026-05-25T12:00:00.000Z"));
    insertJob(db, "disabled-job", "Disabled", Date.parse("2026-05-25T11:00:00.000Z"));
    db.transaction((session) => session.run("UPDATE scheduled_jobs SET enabled = 0 WHERE id = 'disabled-job'"));
    db.close();
    const lines: string[] = [];
    expect(await runCli(["later", "list"], { print: (line) => lines.push(line) })).toBe(0);
    expect(lines[0]).toBe(t().scheduledRender.listHeader);
    expect(lines.join("\n")).toContain("disabled-job | next=2026-05-25T11:00:00.000Z | enabled=false | trigger=0 * * * * | Disabled");
    expect(lines.join("\n")).toContain("later-job | next=2026-05-25T12:00:00.000Z | enabled=true | trigger=0 * * * * | Check CI");
  });
});

test("later list reports no jobs and cancel deletes only existing jobs", async () => {
  setLocale("zh");
  await withTempHome(async (home) => {
    await runCli(["workspace", "list"], { print: () => {} });
    const lines: string[] = [];
    expect(await runCli(["lt", "list"], { print: (line) => lines.push(line) })).toBe(0);
    expect(lines).toEqual([t().scheduledRender.listEmpty]);
    const db = openDb(home);
    insertJob(db, "job-1", "Job", Date.now() + 60_000);
    db.close();
    lines.length = 0;
    expect(await runCli(["later", "cancel", "#JOB-1"], { print: (line) => lines.push(line) })).toBe(0);
    expect(lines).toEqual([t().cli.laterCancelled("job-1")]);
    lines.length = 0;
    expect(await runCli(["lt", "cancel", "job-1"], { print: (line) => lines.push(line) })).toBe(1);
    expect(lines).toEqual([t().cli.laterNotFound("job-1"), t().cli.laterNotFoundHint]);
  });
});

test("later rejects invalid arguments", async () => {
  const lines: string[] = [];
  expect(await runCli(["later"], { print: (line) => lines.push(line) })).toBe(1);
  expect(await runCli(["later", "cancel"], { print: (line) => lines.push(line) })).toBe(1);
  expect(await runCli(["lt", "create"], { print: (line) => lines.push(line) })).toBe(1);
  expect(lines).toHaveLength(3);
});

test("mcp-stdio speaks newline-delimited JSON-RPC through McpPlugin", async () => {
  await withTempHome(async (home) => {
    const requests = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "workspaces.list", arguments: {} } },
      { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "missing.tool", arguments: {} } },
    ];
    const child = Bun.spawn([process.execPath, join(import.meta.dir, "../../src/cli.ts"), "mcp-stdio"], {
      cwd: join(import.meta.dir, "../.."),
      env: { ...process.env, HOME: home, XACPX_CONFIG: join(home, ".xacpx", "config.json"), XACPX_STATE: join(home, ".xacpx", "state.json") },
      stdin: "pipe", stdout: "pipe", stderr: "pipe",
    });
    child.stdin.write(`${requests.map((request) => JSON.stringify(request)).join("\n")}\n`);
    child.stdin.end();
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect(exitCode).toBe(0);
    expect(stderr).toBe("");
    const responses = stdout.trim().split("\n").map((line) => JSON.parse(line));
    expect(responses).toHaveLength(4);
    expect(responses[0]).toMatchObject({ id: 1, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "xacpx" } } });
    expect(responses[1].result.tools).toEqual(expect.arrayContaining([expect.objectContaining({ name: "workspaces.list" })]));
    expect(responses[2].result.isError).not.toBe(true);
    expect(JSON.parse(responses[2].result.content[0].text).workspaces.length).toBeGreaterThan(0);
    expect(responses[3].result.isError).toBe(true);
  });
});

test("doctor options and injected exit code pass through", async () => {
  const received: unknown[] = [];
  expect(await runCli(["doctor", "--verbose", "--smoke", "--agent", "codex", "--workspace", "backend", "--fix"], {
    doctor: async (options) => { received.push(options); return 7; },
  })).toBe(7);
  expect(received).toEqual([{ verbose: true, smoke: true, agent: "codex", workspace: "backend", fix: true }]);
});

test("mcp-stdio subcommand arguments pass through the CLI seam", async () => {
  const calls: string[][] = [];
  expect(await runCli(["mcp-stdio", "--legacy-flag"], { mcpStdio: async (args) => { calls.push(args); return 0; } })).toBe(0);
  expect(calls).toEqual([["--legacy-flag"]]);
});

test("help and unknown commands preserve exit codes", async () => {
  const lines: string[] = [];
  expect(await runCli(["--help"], { print: (line) => lines.push(line) })).toBe(0);
  expect(lines).toEqual(t().cli.helpLines);
  lines.length = 0;
  expect(await runCli(["nope"], { print: (line) => lines.push(line) })).toBe(1);
  expect(lines).toEqual(t().cli.helpLines);
  expect(lines.join("\n")).toContain("mcp-stdio");
});

test("workspace rm with no database still removes config", async () => {
  await withTempHome(async (home) => {
    expect(await runCli(["workspace", "add", "api"], { cwd: () => "/repo/api", print: () => {} })).toBe(0);
    expect(await runCli(["workspace", "rm", "api"], { print: () => {} })).toBe(0);
    expect((await readConfig(home)).workspaces.api).toBeUndefined();
    await expect(access(join(home, ".xacpx", "xacpx.sqlite"))).rejects.toThrow();
  });
});
