import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, mock, test } from "bun:test";

import type { EnginePromptInput } from "../../../src/bridge/engine/runtime-engine-contract.js";
import { bootXacpxKernel } from "../../../src/kernel/bootstrap.js";
import type { DesktopHost } from "../../../src/kernel/plugins/desktop-plugin.js";
import { OFFICIAL_PLUGIN_IDS } from "../../../src/kernel/plugins/official-ids.js";
import type { RuntimeEngineLike } from "../../../src/kernel/runtime-service.js";
import { createTerminalService, type PtyHandle } from "../../../src/kernel/ports/terminal-service.js";

const INSTANCE = "wave2a-local";
const CAPABILITY_DOMAINS = ["files.read", "files.write", "files.diff", "terminal.open", "terminal.input", "terminal.resize", "terminal.close", "desktop.open", "desktop.close", "workspaces.list", "workspaces.mutate", "remote.instances.list", "remote.agents.list"] as const;
const CAPABILITY_PLUGIN_IDS = ["plugin-files", "plugin-terminal", "plugin-desktop", "plugin-workspaces", "plugin-remote"] as const;

function mockEngine() {
  const prompts: EnginePromptInput[] = [];
  const engine = {
    prompts,
    start() {},
    async dispose() {},
    async prompt(input: EnginePromptInput, onEvent?: (event: unknown) => void) {
      prompts.push(input);
      onEvent?.({ type: "text_delta", text: `echo:${input.text}` });
      return { text: `echo:${input.text}` };
    },
    async cancel() { return { cancelled: true, message: "cancelled" } as const; },
  };
  return engine as typeof engine & RuntimeEngineLike;
}

async function bootRelay(root: string, extra: Record<string, unknown> = {}) {
  const engine = mockEngine();
  const boot = await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: root }],
    runtime: { createEngine: () => engine },
    scheduler: { intervalMs: 5 },
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
    ...extra,
  });
  return { boot, engine };
}

async function waitForTerminal<T>(read: () => Promise<T | undefined>, label: string): Promise<T> {
  for (let index = 0; index < 300; index += 1) {
    const value = await read();
    if (value !== undefined) return value;
    await Bun.sleep(10);
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function cleanup(roots: string[]): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try { for (const root of roots) rmSync(root, { recursive: true, force: true }); return; } catch { await Bun.sleep(25); }
  }
}

/** E0: minimal boot registers no optional official capability plugins, yet the microkernel still creates threads, runs a turn, and persists/restores. */
test("E0 minimal kernel boots an empty shell that still chats and persists", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-wave2a-e0-"));
  const { boot, engine } = await bootRelay(root, { officialPlugins: false });
  try {
    const listed = await boot.rpc.dispatch("plugins.list", {}) as {
      plugins: Array<{ id: string; enabled: boolean }>;
    };
    const official = listed.plugins.filter((plugin) => OFFICIAL_PLUGIN_IDS.has(plugin.id));
    expect(official).toHaveLength(0);
    expect(listed.plugins.some((plugin) => plugin.id === "plugin-scheduler")).toBe(false);
    for (const id of CAPABILITY_PLUGIN_IDS) {
      expect(listed.plugins.some((plugin) => plugin.id === id)).toBe(false);
    }
    const manifest = boot.rpc.listManifest().map((entry) => entry.name);
    for (const rpc of CAPABILITY_DOMAINS) expect(manifest).not.toContain(rpc);

    await expect(boot.rpc.dispatch("files.read", { instanceId: INSTANCE, path: join(root, "x.txt") }))
      .rejects.toMatchObject({ code: "unknown-rpc" });
    await expect(boot.rpc.dispatch("terminal.open", { instanceId: INSTANCE }))
      .rejects.toMatchObject({ code: "unknown-rpc" });
    await expect(boot.rpc.dispatch("desktop.open", { instanceId: INSTANCE }))
      .rejects.toMatchObject({ code: "unknown-rpc" });
    await expect(boot.rpc.dispatch("workspaces.list", { instanceId: INSTANCE }))
      .rejects.toMatchObject({ code: "unknown-rpc" });
    await expect(boot.rpc.dispatch("remote.instances.list", {}))
      .rejects.toMatchObject({ code: "unknown-rpc" });

    // The microkernel still does its job: create, converse, persist.
    const created = await boot.rpc.dispatch("threads.create", {
      instanceId: INSTANCE, kind: "direct", agent: "codex", workspace: "home", title: "E0 shell",
    }) as { thread: { id: string } };
    const sent = await boot.rpc.dispatch("turns.send", {
      instanceId: INSTANCE, threadId: created.thread.id, text: "hello shell", requestId: "e0-turn-1",
    }) as { turn: { id: string } };
    const terminal = await waitForTerminal(async () => {
      const run = await boot.rpc.dispatch("turns.runs.get", {
        instanceId: INSTANCE, threadId: created.thread.id, runId: sent.turn.id,
      }) as { turn: { state: string } };
      return run.turn.state === "terminal" ? run : undefined;
    }, "E0 turn settle");
    expect(terminal.turn.state).toBe("terminal");
    expect(engine.prompts.at(-1)?.text).toBe("hello shell");
    expect(existsSync(join(root, "xacpx.sqlite"))).toBe(true);
  } finally {
    await boot.stop();
  }

  // Restore from the same durable database: the thread is still there.
  const restored = await bootRelay(root, { officialPlugins: false });
  try {
    const listed = await restored.boot.rpc.dispatch("threads.list", { instanceId: INSTANCE }) as {
      items: Array<{ title?: string }>;
    };
    expect(listed.items.some((thread) => thread.title === "E0 shell")).toBe(true);
  } finally {
    await restored.boot.stop();
    await cleanup([root]);
  }
});

/** E0 list form: an explicit subset registers exactly those official ids. */
test("E0 subset selection registers exactly the chosen official plugins", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-wave2a-e0-subset-"));
  const { boot } = await bootRelay(root, { officialPlugins: ["plugin-usage"] });
  try {
    const listed = await boot.rpc.dispatch("plugins.list", {}) as {
      plugins: Array<{ id: string; enabled: boolean }>;
    };
    const official = listed.plugins.filter((plugin) => OFFICIAL_PLUGIN_IDS.has(plugin.id));
    expect(official.map((plugin) => plugin.id)).toEqual(["plugin-usage"]);
    expect(official[0]?.enabled).toBe(true);
    const manifest = boot.rpc.listManifest().map((entry) => entry.name);
    expect(manifest).toContain("plugin.usage.get");
    for (const rpc of CAPABILITY_DOMAINS) expect(manifest).not.toContain(rpc);
  } finally {
    await boot.stop();
    await cleanup([root]);
  }
});

/** E2/E4: disabling each capability block reclaims its resources and unregisters its RPCs; re-enabling restores them. */
test("E2/E4 capability blocks reclaim resources on disable and restore on enable", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-wave2a-e2-"));
  let dataCb: ((d: string) => void) = () => {};
  let exitCb: ((e: { exitCode: number }) => void) = () => {};
  const kill = mock(() => {});
  const pty: PtyHandle = {
    onData: (cb) => { dataCb = cb; },
    onExit: (cb) => { exitCb = cb; },
    write: mock(() => {}),
    resize: mock(() => {}),
    kill,
  };
  const spawn = mock(() => pty);
  const terminalService = createTerminalService({
    idleTimeoutSeconds: () => 900,
    spawn: spawn as never,
    platform: "linux",
  });
  const closedStreams: string[] = [];
  let closeAllCalls = 0;
  const desktopHost: DesktopHost = {
    open: async () => ({ streamId: "stream-1", wsPath: "/desktop/stream-1", expiresAt: Date.now() + 60_000, security: "none" as const }),
    close: async (streamId: string) => { closedStreams.push(streamId); },
    closeAll: async () => { closeAllCalls += 1; },
  };
  const { boot } = await bootRelay(root, {
    terminal: { enabled: true, service: terminalService },
    desktop: { host: desktopHost },
  });
  try {
    const listed = await boot.rpc.dispatch("plugins.list", {}) as {
      plugins: Array<{ id: string; enabled: boolean; rpcs: Array<{ name: string }> }>;
    };
    const byId = new Map(listed.plugins.map((plugin) => [plugin.id, plugin]));
    for (const id of CAPABILITY_PLUGIN_IDS) {
      expect(OFFICIAL_PLUGIN_IDS.has(id)).toBe(true);
      expect(byId.get(id)?.enabled).toBe(true);
    }
    expect(byId.get("plugin-files")!.rpcs.map((rpc) => rpc.name)).toContain("files.read");
    expect(byId.get("plugin-terminal")!.rpcs.map((rpc) => rpc.name)).toContain("terminal.open");
    expect(byId.get("plugin-desktop")!.rpcs.map((rpc) => rpc.name)).toContain("desktop.open");
    expect(byId.get("plugin-workspaces")!.rpcs.map((rpc) => rpc.name)).toContain("workspaces.list");
    expect(byId.get("plugin-remote")!.rpcs.map((rpc) => rpc.name)).toContain("remote.instances.list");
    // Default boot must stay at the full 217-ish surface: capability RPCs present.
    const manifest = boot.rpc.listManifest().map((entry) => entry.name);
    for (const rpc of CAPABILITY_DOMAINS) expect(manifest).toContain(rpc);

    // Open live resources: one PTY, one desktop stream.
    const openedTerminal = await boot.rpc.dispatch("terminal.open", { instanceId: INSTANCE, cols: 80, rows: 24 }) as { terminalId: string };
    expect(spawn).toHaveBeenCalledTimes(1);
    const openedDesktop = await boot.rpc.dispatch("desktop.open", { instanceId: INSTANCE }) as { streamId: string };
    expect(openedDesktop.streamId).toBe("stream-1");

    // Disable terminal: PTY killed, RPC gone. Re-enable restores.
    await boot.plugins.set("plugin-terminal", false);
    expect(kill).toHaveBeenCalled();
    await expect(boot.rpc.dispatch("terminal.open", { instanceId: INSTANCE }))
      .rejects.toMatchObject({ code: "unknown-rpc" });
    await boot.plugins.set("plugin-terminal", true);
    await expect(boot.rpc.dispatch("terminal.open", { instanceId: INSTANCE, cols: 80, rows: 24 }))
      .resolves.toMatchObject({ cols: 80, rows: 24 });

    // Disable desktop: streams reclaimed via closeAll, RPC gone. Re-enable restores.
    await boot.plugins.set("plugin-desktop", false);
    expect(closeAllCalls).toBeGreaterThan(0);
    await expect(boot.rpc.dispatch("desktop.open", { instanceId: INSTANCE }))
      .rejects.toMatchObject({ code: "unknown-rpc" });
    await boot.plugins.set("plugin-desktop", true);
    await expect(boot.rpc.dispatch("desktop.open", { instanceId: INSTANCE }))
      .resolves.toMatchObject({ streamId: "stream-1" });

    // Disable files / workspaces / remote: RPCs gone, workspace table untouched.
    await boot.plugins.set("plugin-files", false);
    await expect(boot.rpc.dispatch("files.read", { instanceId: INSTANCE, path: join(root, "x.txt") }))
      .rejects.toMatchObject({ code: "unknown-rpc" });
    await boot.plugins.set("plugin-files", true);

    await boot.plugins.set("plugin-workspaces", false);
    await expect(boot.rpc.dispatch("workspaces.list", { instanceId: INSTANCE }))
      .rejects.toMatchObject({ code: "unknown-rpc" });
    // Threads still resolve their workspace without the management block.
    const created = await boot.rpc.dispatch("threads.create", {
      instanceId: INSTANCE, kind: "direct", agent: "codex", workspace: "home", title: "no workspaces block",
    }) as { thread: { id: string } };
    expect(created.thread.id).toBeTruthy();
    await boot.plugins.set("plugin-workspaces", true);
    await expect(boot.rpc.dispatch("workspaces.list", { instanceId: INSTANCE }))
      .resolves.toMatchObject({ workspaces: expect.arrayContaining([expect.objectContaining({ name: "home" })]) });

    // Wave 2B: plugin-team-remote hard-requires plugin-remote, so the
    // plain disable is refused while it is up; cascade stops it first.
    await expect(boot.plugins.set("plugin-remote", false))
      .rejects.toMatchObject({ code: "plugin-dependency-active" });
    await boot.plugins.set("plugin-remote", false, undefined, { cascade: true });
    await expect(boot.rpc.dispatch("remote.instances.list", {}))
      .rejects.toMatchObject({ code: "unknown-rpc" });
    await boot.plugins.set("plugin-remote", true);
    await boot.plugins.set("plugin-team-remote", true);
    await expect(boot.rpc.dispatch("remote.instances.list", { includeOffline: true }))
      .resolves.toMatchObject({ instances: expect.arrayContaining([expect.objectContaining({ instanceId: INSTANCE })]) });
    void closedStreams;
    void dataCb;
    void exitCb;
    void openedTerminal;
  } finally {
    await boot.stop();
    await cleanup([root]);
  }
});

/** Hot-switch: setInstanceId re-targets capability blocks in place; live PTY/desktop sessions survive and new requests use the new id. */
test("setInstanceId hot-switch keeps terminal/desktop sessions and re-targets RPCs", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-wave2a-hot-"));
  const kill = mock(() => {});
  const pty: PtyHandle = {
    onData: () => {},
    onExit: () => {},
    write: mock(() => {}),
    resize: mock(() => {}),
    kill,
  };
  const spawn = mock(() => pty);
  const terminalService = createTerminalService({
    idleTimeoutSeconds: () => 900,
    spawn: spawn as never,
    platform: "linux",
  });
  let closeAllCalls = 0;
  const desktopHost: DesktopHost = {
    open: async () => ({ streamId: "hot-stream", wsPath: "/desktop/hot", expiresAt: Date.now() + 60_000, security: "none" as const }),
    close: async () => {},
    closeAll: async () => { closeAllCalls += 1; },
  };
  const { boot } = await bootRelay(root, {
    terminal: { enabled: true, service: terminalService },
    desktop: { host: desktopHost },
  });
  try {
    const terminal = await boot.rpc.dispatch("terminal.open", { instanceId: INSTANCE, cols: 80, rows: 24 }) as { terminalId: string };
    const desktop = await boot.rpc.dispatch("desktop.open", { instanceId: INSTANCE }) as { streamId: string };
    expect(desktop.streamId).toBe("hot-stream");

    await boot.setInstanceId("paired-uuid");

    // Sessions were NOT reclaimed by the identity switch.
    expect(kill).not.toHaveBeenCalled();
    expect(closeAllCalls).toBe(0);
    // The still-open PTY accepts input under the new identity; the old id is refused.
    await expect(boot.rpc.dispatch("terminal.input", {
      instanceId: "paired-uuid", terminalId: terminal.terminalId,
      dataBase64: Buffer.from("ls\n", "utf8").toString("base64"),
    })).resolves.toMatchObject({ ok: true });
    await expect(boot.rpc.dispatch("terminal.input", {
      instanceId: INSTANCE, terminalId: terminal.terminalId,
      dataBase64: Buffer.from("ls\n", "utf8").toString("base64"),
    })).rejects.toMatchObject({ code: "instance-mismatch" });
    // Files/workspaces read under the new identity too.
    await expect(boot.rpc.dispatch("workspaces.list", { instanceId: "paired-uuid" }))
      .resolves.toMatchObject({ workspaces: expect.arrayContaining([expect.objectContaining({ name: "home" })]) });
    await expect(boot.rpc.dispatch("files.read", { instanceId: "paired-uuid", path: join(root, "missing.txt") }))
      .rejects.toMatchObject({ code: "not-found" });
  } finally {
    await boot.stop();
    await cleanup([root]);
  }
});
