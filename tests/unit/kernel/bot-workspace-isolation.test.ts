import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "bun:test";

import { ConfigStore } from "../../../src/config/config-store";
import { parseConfig } from "../../../src/config/load-config";
import { bootXacpxKernel } from "../../../src/kernel/bootstrap";
import { cleanupRoot, createThread, INSTANCE, tempRoot } from "./wave3-helpers";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length > 0) await cleanupRoot(roots.pop()!);
});

function root() {
  const value = tempRoot("xacpx-bot-workspace-isolation-");
  roots.push(value);
  return value;
}

function managedRoot(base: string): string {
  return join(base, "plugin-data", "plugin-bot-lifecycle", "workspaces");
}

function workspaceRows(instance: Awaited<ReturnType<typeof bootXacpxKernel>>) {
  return instance.threads.db.transaction((session) => session.all<{ id: string; name: string; path: string; kind: string }>(
    "SELECT id, name, path, kind FROM workspaces ORDER BY name",
  ), "deferred");
}

test("a new Bot workspace lives only in SQLite and stays private end to end", async () => {
  const base = root();
  const instance = await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir: base,
    dbPath: join(base, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: base }],
    config: parseConfig({ transport: { type: "acpx-bridge" }, agents: { codex: { driver: "codex" } }, workspaces: {} }),
    runtime: {
      createEngine: () => ({
        start() {},
        async dispose() {},
        async prompt() { return { text: "ok" }; },
        async cancel() { return { cancelled: true, message: "cancelled" }; },
      }),
    },
    scheduler: { intervalMs: 5 },
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
  });
  try {
    const bot = await createThread(instance, { kind: "direct", title: "Private workspace bot", botId: "private-bot" });
    const allocated = await instance.rpc.dispatch("plugin.bots.allocateWorkspace", {
      instanceId: INSTANCE, threadId: bot,
    }) as { workspace: { id: string; name: string; cwd: string } };
    expect(allocated.workspace.cwd.startsWith(managedRoot(base))).toBe(true);
    const again = await instance.rpc.dispatch("plugin.bots.allocateWorkspace", {
      instanceId: INSTANCE, threadId: bot,
    }) as { workspace: { id: string; cwd: string } };
    expect(again.workspace).toMatchObject({ id: allocated.workspace.id, cwd: allocated.workspace.cwd });

    const rows = workspaceRows(instance);
    const privateRow = rows.find((row) => row.id === allocated.workspace.id)!;
    expect(privateRow).toMatchObject({ kind: "dedicated", path: allocated.workspace.cwd });
    expect(rows.find((row) => row.id === "home")!.kind).toBe("registered");

    const listed = (await instance.rpc.dispatch("workspaces.list", {
      instanceId: INSTANCE,
    }) as { workspaces: Array<{ id: string; kind: string }> }).workspaces;
    expect(listed.map((workspace) => workspace.id)).toEqual(["home"]);
    expect(listed[0]!.kind).toBe("registered");
    expect(listed.map((workspace) => workspace.id)).not.toContain(allocated.workspace.id);

    const remote = (await instance.rpc.dispatch("remote.agents.list", {
      executionInstanceId: INSTANCE,
    }) as { agents: Array<{ name: string; workspaces?: string[] }> }).agents;
    expect(remote.map((agent) => agent.name)).toContain("codex");
    for (const agent of remote) {
      expect(agent.workspaces ?? []).not.toContain(allocated.workspace.name);
      expect(agent.workspaces ?? []).toContain("home");
    }

    await expect(instance.rpc.dispatch("threads.create", {
      instanceId: INSTANCE, kind: "session", agent: "codex", title: "Intruder", workspace: allocated.workspace.id,
    })).rejects.toMatchObject({ code: "dedicated-workspace-restricted" });
    await expect(instance.rpc.dispatch("threads.create", {
      instanceId: INSTANCE, kind: "direct", agent: "codex", botId: "other-bot", title: "Other bot", workspace: allocated.workspace.id,
    })).rejects.toMatchObject({ code: "dedicated-workspace-restricted" });

    const topic = await createThread(instance, {
      kind: "topic", title: "Owned child", workspace: allocated.workspace.id, parentThreadId: bot,
    });
    const topicThread = (await instance.rpc.dispatch("threads.get", {
      instanceId: INSTANCE, threadId: topic,
    }) as { thread: { workspaceId: string } }).thread;
    expect(topicThread.workspaceId).toBe(allocated.workspace.id);

    await expect(instance.rpc.dispatch("workspaces.mutate", {
      instanceId: INSTANCE, action: "rename", workspaceId: allocated.workspace.id, name: "hijacked",
    })).rejects.toMatchObject({ code: "dedicated-workspace-restricted" });
    await expect(instance.rpc.dispatch("workspaces.mutate", {
      instanceId: INSTANCE, action: "remove", workspaceId: allocated.workspace.id,
    })).rejects.toMatchObject({ code: "dedicated-workspace-restricted" });
    await expect(instance.rpc.dispatch("workspaces.mutate", {
      instanceId: INSTANCE, action: "create", name: "sneaky", cwd: join(managedRoot(base), "sneaky"),
    })).rejects.toMatchObject({ code: "dedicated-workspace-restricted" });
    await expect(instance.rpc.dispatch("workspaces.mutate", {
      instanceId: INSTANCE, action: "create", name: "root-leak", cwd: managedRoot(base),
    })).rejects.toMatchObject({ code: "dedicated-workspace-restricted" });

    writeFileSync(join(allocated.workspace.cwd, "note.txt"), "private file", "utf8");
    const privateProfiles = instance.threads.db.transaction((session) => session.all<{ id: string }>(
      "SELECT id FROM profiles WHERE workspace_id = ?", [allocated.workspace.id],
    ), "deferred");
    expect(privateProfiles.length).toBeGreaterThan(0);
    const file = await instance.rpc.dispatch("files.read", {
      instanceId: INSTANCE, path: join(allocated.workspace.cwd, "note.txt"),
    }) as { content: string };
    expect(file.content).toBe("private file");

    const removed = await instance.rpc.dispatch("plugin.bots.remove", {
      instanceId: INSTANCE, threadId: bot, topics: "delete", deleteWorkspace: true,
    }) as { workspaceDeleted: boolean };
    expect(removed.workspaceDeleted).toBe(true);
    expect(existsSync(allocated.workspace.cwd)).toBe(false);
    expect(workspaceRows(instance).map((row) => row.id)).not.toContain(allocated.workspace.id);
    expect(instance.threads.db.transaction((session) => session.all<{ id: string }>(
      "SELECT id FROM profiles WHERE workspace_id = ?", [allocated.workspace.id],
    ), "deferred")).toEqual([]);
  } finally {
    await instance.stop();
  }
});

test("historical bot-* directories under legacy plugins workspace roots are isolated without deleting files", async () => {
  const base = root();
  const legacyRoot = join(base, "plugins", "plugin-bot-lifecycle", "workspaces");
  const legacyBot = join(legacyRoot, "bot-legacy");
  mkdirSync(legacyBot, { recursive: true });
  writeFileSync(join(legacyBot, "keep.txt"), "do not delete", "utf8");

  const first = await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir: base,
    dbPath: join(base, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: base }],
    scheduler: { intervalMs: 5 }, schedulerPlugin: false, mcpPlugin: false, marketPlugin: false, webShellPlugin: false,
  });
  first.threads.db.transaction((session) => {
    const timestamp = new Date().toISOString();
    session.run(
      `INSERT INTO workspaces (id, name, path, kind, created_at, updated_at)
       VALUES ('bot-legacy', 'bot-legacy', ?, 'registered', ?, ?)`,
      [legacyBot.replaceAll("\\", "/"), timestamp, timestamp],
    );
  }, "immediate");
  await first.stop();

  const second = await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir: base,
    dbPath: join(base, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: base }],
    scheduler: { intervalMs: 5 }, schedulerPlugin: false, mcpPlugin: false, marketPlugin: false, webShellPlugin: false,
  });
  try {
    expect(workspaceRows(second).find((row) => row.id === "bot-legacy")).toMatchObject({ kind: "dedicated" });
    const listed = (await second.rpc.dispatch("workspaces.list", { instanceId: INSTANCE }) as { workspaces: Array<{ id: string }> }).workspaces;
    expect(listed.map((workspace) => workspace.id)).toEqual(["home"]);
    expect(existsSync(join(legacyBot, "keep.txt"))).toBe(true);
  } finally {
    await second.stop();
  }
});

test("startup migrates leaked config and registered bot workspaces out of the public catalog", async () => {
  const base = root();
  const managed = managedRoot(base);
  const flagged = join(base, "flagged-bot-workspace");
  mkdirSync(managed, { recursive: true });
  mkdirSync(flagged, { recursive: true });
  mkdirSync(join(managed, "legacy"), { recursive: true });

  const first = await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir: base,
    dbPath: join(base, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: base }],
    scheduler: { intervalMs: 5 },
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
  });
  first.threads.db.transaction((session) => {
    const timestamp = new Date().toISOString();
    session.run(
      `INSERT INTO workspaces (id, name, path, kind, created_at, updated_at)
       VALUES ('legacy', 'legacy', ?, 'registered', ?, ?)`,
      [join(managed, "legacy"), timestamp, timestamp],
    );
    session.run(
      `INSERT INTO workspaces (id, name, path, kind, created_at, updated_at)
       VALUES ('marked', 'marked', ?, 'registered', ?, ?)`,
      [join(base, "marked"), timestamp, timestamp],
    );
    session.run(
      `INSERT INTO threads (id, kind, title, workspace_id, policy_json, created_at, updated_at)
       VALUES ('bot-marked', 'direct', 'Marker Bot', 'marked', ?, ?, ?)`,
      [JSON.stringify({ settings: { botWorkspace: { managed: true, workspaceId: "marked", path: join(base, "marked") } } }), timestamp, timestamp],
    );
  }, "immediate");
  await first.stop();

  const configPath = join(base, "config.json");
  const configStore = new ConfigStore(configPath);
  await configStore.upsertWorkspace("home", base);
  await configStore.upsertWorkspace("legacy", join(managed, "legacy"));
  await configStore.upsertWorkspace("flagged", flagged, "old leak", { dedicated: true });
  await configStore.upsertWorkspace("root-leak", managed);
  await configStore.upsertWorkspace("bot-config", join(base, "plugins", "plugin-bot-lifecycle", "workspaces", "bot-config"));
  await configStore.upsertWorkspace("marked", join(base, "marked"));
  const config = await configStore.load();

  const second = await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir: base,
    dbPath: join(base, "xacpx.sqlite"),
    config,
    configStore,
    runtime: {
      createEngine: () => ({
        start() {},
        async dispose() {},
        async prompt() { return { text: "ok" }; },
        async cancel() { return { cancelled: true, message: "cancelled" }; },
      }),
    },
    scheduler: { intervalMs: 5 },
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
  });
  try {
    const rows = workspaceRows(second);
    expect(rows.find((row) => row.id === "legacy")).toMatchObject({ kind: "dedicated" });
    expect(rows.find((row) => row.id === "flagged")).toMatchObject({ kind: "dedicated", path: flagged.replaceAll("\\", "/") });
    expect(rows.find((row) => row.id === "root-leak")).toMatchObject({ kind: "dedicated", path: managed.replaceAll("\\", "/") });
    expect(rows.find((row) => row.id === "bot-config")).toMatchObject({ kind: "dedicated" });
    expect(rows.find((row) => row.id === "marked")).toMatchObject({ kind: "dedicated" });
    expect(rows.find((row) => row.id === "home")).toMatchObject({ kind: "registered", path: base.replaceAll("\\", "/") });

    const listed = (await second.rpc.dispatch("workspaces.list", {
      instanceId: INSTANCE,
    }) as { workspaces: Array<{ id: string }> }).workspaces;
    expect(listed.map((workspace) => workspace.id)).toEqual(["home"]);

    const reloaded = await configStore.load();
    expect(Object.keys(reloaded.workspaces)).toEqual(["home"]);

    await expect(second.rpc.dispatch("threads.create", {
      instanceId: INSTANCE, kind: "session", agent: "codex", title: "Reuse", workspace: "legacy",
    })).rejects.toMatchObject({ code: "dedicated-workspace-restricted" });
    await expect(second.rpc.dispatch("workspaces.mutate", {
      instanceId: INSTANCE, action: "rename", workspaceId: "legacy", name: "renamed",
    })).rejects.toMatchObject({ code: "dedicated-workspace-restricted" });
    await expect(second.rpc.dispatch("workspaces.mutate", {
      instanceId: INSTANCE, action: "remove", workspaceId: "legacy",
    })).rejects.toMatchObject({ code: "dedicated-workspace-restricted" });
  } finally {
    await second.stop();
  }
});

test("startup preserves a public workspace whose name collides with a managed botWorkspace ref pointing elsewhere", async () => {
  const base = root();
  const botPrivateDir = join(managedRoot(base), "collision-bot");
  mkdirSync(botPrivateDir, { recursive: true });

  const first = await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir: base,
    dbPath: join(base, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: base }],
    scheduler: { intervalMs: 5 },
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
  });
  first.threads.db.transaction((session) => {
    const timestamp = new Date().toISOString();
    session.run(
      `INSERT INTO threads (id, kind, title, workspace_id, policy_json, created_at, updated_at)
       VALUES ('bot-collision', 'direct', 'Collision Bot', 'home', ?, ?, ?)`,
      [JSON.stringify({ settings: { botWorkspace: { managed: true, workspaceId: "home", name: "home", path: botPrivateDir } } }), timestamp, timestamp],
    );
  }, "immediate");
  await first.stop();

  const configPath = join(base, "config.json");
  const configStore = new ConfigStore(configPath);
  await configStore.upsertWorkspace("home", base);
  const config = await configStore.load();

  const second = await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir: base,
    dbPath: join(base, "xacpx.sqlite"),
    config,
    configStore,
    scheduler: { intervalMs: 5 },
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
  });
  try {
    expect(workspaceRows(second).find((row) => row.id === "home")).toMatchObject({
      kind: "registered",
      path: base.replaceAll("\\", "/"),
    });
    const listed = (await second.rpc.dispatch("workspaces.list", {
      instanceId: INSTANCE,
    }) as { workspaces: Array<{ id: string; kind: string }> }).workspaces;
    expect(listed.map((workspace) => workspace.id)).toEqual(["home"]);
    const reloaded = await configStore.load();
    expect(Object.keys(reloaded.workspaces)).toEqual(["home"]);
  } finally {
    await second.stop();
  }
});
