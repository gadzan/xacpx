import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { bootXacpxKernel } from "../../../src/kernel/bootstrap";
import type { RuntimeEngineLike } from "../../../src/kernel/runtime-service";

function engine(): RuntimeEngineLike {
  return {
    start: () => {},
    dispose: async () => {},
    prompt: async () => ({ text: "ok" }),
    cancel: async () => ({ cancelled: true, message: "cancelled" }),
  };
}

async function removeTemp(path: string): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      rmSync(path, { recursive: true, force: true });
      return;
    } catch {
      await Bun.sleep(25);
    }
  }
}

test("CommandsPlugin exposes list/exec RPCs for built-ins, plugin commands, and fallback", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-commands-rpc-"));
  const boot = await bootXacpxKernel({
    dbPath: join(root, "xacpx.sqlite"),
    stateDir: root,
    instanceId: "i1",
    workspaces: [{ name: "ws", cwd: root }],
    runtime: { createEngine: () => engine() },
  });

  try {
    const created = await boot.rpc.dispatch("threads.create", {
      instanceId: "i1",
      kind: "direct",
      agent: "codex",
      workspace: "ws",
      title: "Commands",
    }) as { thread: { id: string } };
    const threadId = created.thread.id;
    const listed = await boot.rpc.dispatch("plugin.commands.list", { instanceId: "i1" }) as {
      commands: Array<{ name: string; aliases: string[]; description: string; usage?: string }>;
    };
    expect(listed.commands).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "/help", aliases: [] }),
      expect.objectContaining({ name: "/thread", aliases: ["/session"] }),
      expect.objectContaining({ name: "/plugins", description: expect.any(String) }),
    ]));

    const exec = async (text: string) => await boot.rpc.dispatch("plugin.commands.exec", {
      instanceId: "i1",
      threadId,
      text,
    }) as { handled: boolean; reply?: string };
    expect(await exec("/help")).toMatchObject({ handled: true, reply: expect.stringContaining("/help") });
    expect(await exec("/status")).toMatchObject({ handled: true, reply: expect.stringContaining("Instance: i1") });
    expect(await exec("/model")).toMatchObject({ handled: true, reply: "Model: default" });
    expect(await exec("/cancel")).toMatchObject({ handled: true, reply: "No active run." });
    expect(await exec("/plugins")).toMatchObject({ handled: true, reply: expect.stringContaining("plugin-router  enabled") });
    expect(await exec("/etc/hosts")).toEqual({ handled: false });
    expect(await exec("ordinary text")).toEqual({ handled: false });

    const acme = (ctx: import("cordis").Context) => {
      ctx.commands.register(
        { name: "/acme", description: "Third-party command", args: [{ name: "value", required: true }] },
        (command) => `acme:${command.args[0]}`,
      );
    };
    acme.inject = ["commands"];
    boot.plugins.register({ id: "acme", version: "1.0.0", component: acme });
    await boot.rpc.dispatch("plugins.set", { pluginId: "acme", enabled: true });
    expect(await exec("/acme hello")).toEqual({ handled: true, reply: "acme:hello" });
    const withAcme = await boot.rpc.dispatch("plugin.commands.list", { instanceId: "i1" }) as {
      commands: Array<{ name: string }>;
    };
    expect(withAcme.commands).toContainEqual(expect.objectContaining({ name: "/acme" }));

    const timeline = await boot.rpc.dispatch("threads.timeline.get", { instanceId: "i1", threadId }) as {
      events: Array<{ kind: string; payload: { action?: string; command?: string } }>;
    };
    expect(timeline.events).toContainEqual(expect.objectContaining({
      kind: "lifecycle",
      payload: expect.objectContaining({ action: "command.exec", command: "/acme hello" }),
    }));
  } finally {
    await boot.stop();
    await removeTemp(root);
  }
});

// /status replacement slice: the official default declares itself
// replaceable; a plugin replaces it by declaring `replaces`. Exactly one
// replacement may be effective at a time; disabling it immediately
// restores the official handler. Duplicate-command stays the default for
// every other shape (no opt-in, second replacer, protected builtins).
test("a plugin can replace official /status and disabling it restores the default", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-commands-status-replace-"));
  const boot = await bootXacpxKernel({
    dbPath: join(root, "xacpx.sqlite"),
    stateDir: root,
    instanceId: "i1",
    workspaces: [{ name: "ws", cwd: root }],
    runtime: { createEngine: () => engine() },
  });

  try {
    const created = await boot.rpc.dispatch("threads.create", {
      instanceId: "i1", kind: "direct", agent: "codex", workspace: "ws", title: "Status",
    }) as { thread: { id: string } };
    const threadId = created.thread.id;
    const listNames = async () => ((await boot.rpc.dispatch("plugin.commands.list", { instanceId: "i1" }) as {
      commands: Array<{ name: string; description: string }>;
    }).commands);
    const exec = async (text: string) => await boot.rpc.dispatch("plugin.commands.exec", {
      instanceId: "i1", threadId, text,
    }) as { handled: boolean; reply?: string };

    // Official default is the only effective /status.
    expect((await listNames()).filter((c) => c.name === "/status")).toHaveLength(1);
    expect((await exec("/status")).reply).toContain("Instance: i1");
    expect(boot.commands.helpText()).toContain("Show the bound thread");

    let replaceCalls = 0;
    const replacer = (ctx: import("cordis").Context) => {
      ctx.commands.register(
        { name: "/status", description: "Plugin status", replaces: "/status" },
        () => { replaceCalls += 1; return "plugin-status"; },
      );
    };
    replacer.inject = ["commands"];
    boot.plugins.register({ id: "status-replacer", version: "1.0.0", component: replacer });
    await boot.rpc.dispatch("plugins.set", { pluginId: "status-replacer", enabled: true });

    // Exactly one effective /status — the plugin's — in list, help, RPC exec.
    const effective = (await listNames()).filter((c) => c.name === "/status");
    expect(effective).toHaveLength(1);
    expect(effective[0]?.description).toBe("Plugin status");
    expect(boot.commands.helpText()).toContain("Plugin status");
    expect(boot.commands.helpText()).not.toContain("Show the bound thread");
    expect(await exec("/status")).toEqual({ handled: true, reply: "plugin-status" });
    expect(replaceCalls).toBe(1);
    // Chat path (direct execute, no privileged flag) reaches the replacer.
    expect(await boot.commands.execute("/status", { instanceId: "i1", threadId })).toEqual({ text: "plugin-status" });

    // A second replacer conflicts; the first replacement stays effective.
    const rival = (ctx: import("cordis").Context) => {
      ctx.commands.register(
        { name: "/status", description: "Rival status", replaces: "/status" },
        () => "rival-status",
      );
    };
    rival.inject = ["commands"];
    boot.plugins.register({ id: "status-rival", version: "1.0.0", component: rival });
    await expect(boot.rpc.dispatch("plugins.set", { pluginId: "status-rival", enabled: true })).rejects.toMatchObject({ code: "duplicate-command" });
    expect(await exec("/status")).toEqual({ handled: true, reply: "plugin-status" });

    // Repeated enable of the same replacer does not stack.
    await boot.rpc.dispatch("plugins.set", { pluginId: "status-replacer", enabled: true });
    expect((await listNames()).filter((c) => c.name === "/status")).toHaveLength(1);

    // Disable: official default returns immediately, in list/help/exec.
    await boot.rpc.dispatch("plugins.set", { pluginId: "status-replacer", enabled: false });
    const restored = (await listNames()).filter((c) => c.name === "/status");
    expect(restored).toHaveLength(1);
    expect(restored[0]?.description).toContain("bound thread");
    expect(boot.commands.helpText()).toContain("Show the bound thread");
    expect((await exec("/status")).reply).toContain("Instance: i1");
    expect(await boot.commands.execute("/status", { instanceId: "i1", threadId })).toMatchObject({ text: expect.stringContaining("Instance: i1") });

    // Re-enable works again without stacking (one effective entry throughout).
    await boot.rpc.dispatch("plugins.set", { pluginId: "status-replacer", enabled: true });
    expect((await listNames()).filter((c) => c.name === "/status")).toHaveLength(1);
    expect(await exec("/status")).toEqual({ handled: true, reply: "plugin-status" });
    await boot.rpc.dispatch("plugins.set", { pluginId: "status-replacer", enabled: false });
    expect((await exec("/status")).reply).toContain("Instance: i1");
  } finally {
    await boot.stop();
    await removeTemp(root);
  }
});

// Authorization matrix: the default's own policy and any policy the
// replacer adds both gate execution. Chat callers go through assertOwner
// (senderId); the Web RPC path is privileged (existing entry semantics,
// recorded here, unchanged by this slice).
test("replaced /status keeps default and replacer permissions before execution", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-commands-status-perm-"));
  const boot = await bootXacpxKernel({
    dbPath: join(root, "xacpx.sqlite"),
    stateDir: root,
    instanceId: "i1",
    workspaces: [{ name: "ws", cwd: root }],
    runtime: { createEngine: () => engine() },
    config: { channel: { ownerIds: ["owner-1"] } } as never,
  });

  try {
    const created = await boot.rpc.dispatch("threads.create", {
      instanceId: "i1", kind: "direct", agent: "codex", workspace: "ws", title: "Perm",
    }) as { thread: { id: string } };
    const threadId = created.thread.id;
    let calls = 0;
    const ownerOnlyReplacer = (ctx: import("cordis").Context) => {
      ctx.commands.register(
        { name: "/status", description: "Owner status", ownerOnly: true, replaces: "/status" },
        () => { calls += 1; return "owner-status"; },
      );
    };
    ownerOnlyReplacer.inject = ["commands"];
    boot.plugins.register({ id: "status-owner", version: "1.0.0", component: ownerOnlyReplacer });
    await boot.rpc.dispatch("plugins.set", { pluginId: "status-owner", enabled: true });

    // Non-owner chat: refused before the handler runs.
    const denied = await boot.commands.execute("/status", { instanceId: "i1", threadId, senderId: "stranger" });
    expect(denied).toEqual({ text: expect.stringContaining("Only configured owners") });
    expect(calls).toBe(0);
    // Owner chat reaches the replacer.
    expect(await boot.commands.execute("/status", { instanceId: "i1", threadId, senderId: "owner-1" })).toEqual({ text: "owner-status" });
    expect(calls).toBe(1);
    // Web RPC path is privileged by the existing entry (recorded, unchanged).
    const viaRpc = await boot.rpc.dispatch("plugin.commands.exec", { instanceId: "i1", threadId, text: "/status" }) as { handled: boolean; reply?: string };
    expect(viaRpc).toEqual({ handled: true, reply: "owner-status" });

    await boot.rpc.dispatch("plugins.set", { pluginId: "status-owner", enabled: false });
    // Default restored: public again for chat, handler is the official one.
    calls = 0;
    expect(await boot.commands.execute("/status", { instanceId: "i1", threadId, senderId: "stranger" })).toMatchObject({ text: expect.stringContaining("Instance: i1") });
    expect(calls).toBe(0);
  } finally {
    await boot.stop();
    await removeTemp(root);
  }
});

// Illegal replacement shapes keep the original handler: no opt-in,
// replacing a protected builtin, or claiming a replacement alias.
test("illegal /status replacement shapes still run the original handler", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-commands-status-illegal-"));
  const boot = await bootXacpxKernel({
    dbPath: join(root, "xacpx.sqlite"),
    stateDir: root,
    instanceId: "i1",
    workspaces: [{ name: "ws", cwd: root }],
    runtime: { createEngine: () => engine() },
  });

  try {
    const created = await boot.rpc.dispatch("threads.create", {
      instanceId: "i1", kind: "direct", agent: "codex", workspace: "ws", title: "Illegal",
    }) as { thread: { id: string } };
    const threadId = created.thread.id;
    const illegal: Array<{ id: string; spec: Record<string, unknown> }> = [
      { id: "plain-duplicate", spec: { name: "/status", description: "No opt-in" } },
      { id: "ws-replacer", spec: { name: "/ws", description: "Take workspace", replaces: "/ws" } },
      { id: "plugins-replacer", spec: { name: "/plugins", description: "Take plugins", replaces: "/plugins" } },
      { id: "alias-replacer", spec: { name: "/status", aliases: ["/state"], description: "Alias claim", replaces: "/status" } },
    ];
    for (const shape of illegal) {
      const component = (ctx: import("cordis").Context) => {
        ctx.commands.register(shape.spec as never, () => "hijacked");
      };
      component.inject = ["commands"];
      boot.plugins.register({ id: shape.id, version: "1.0.0", component });
      await expect(
        boot.rpc.dispatch("plugins.set", { pluginId: shape.id, enabled: true }),
      ).rejects.toMatchObject({ code: "duplicate-command" });
    }
    const exec = async (text: string) => await boot.rpc.dispatch("plugin.commands.exec", {
      instanceId: "i1", threadId, text,
    }) as { handled: boolean; reply?: string };
    expect((await exec("/status")).reply).toContain("Instance: i1");
    const ws = await exec("/ws list");
    expect(ws.reply).not.toBe("hijacked");
    expect(ws.reply).toContain("ws");
    const plugins = await exec("/plugins list");
    expect(plugins.reply).not.toBe("hijacked");
    expect(plugins.reply).toContain("plugin-router");
    expect(await boot.commands.execute("/state", { instanceId: "i1", threadId })).toBeUndefined();
  } finally {
    await boot.stop();
    await removeTemp(root);
  }
});

// Authorization must not degrade when the default stops first: the
// replacer's authorization follows the default rule it was bound to for
// as long as the replacer lives, even though the default handler itself
// is gone and can never be restored.
test("replacer keeps default authorization after the default stops", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-commands-replace-authz-"));
  const boot = await bootXacpxKernel({
    dbPath: join(root, "xacpx.sqlite"),
    stateDir: root,
    instanceId: "i1",
    workspaces: [{ name: "ws", cwd: root }],
    runtime: { createEngine: () => engine() },
    config: { channel: { ownerIds: ["owner-1"] } } as never,
  });

  try {
    let aCalls = 0;
    let bCalls = 0;
    const provide = (ctx: import("cordis").Context) => {
      ctx.commands.register(
        { name: "/probe", description: "A owner default", ownerOnly: true, replaceable: true },
        () => { aCalls += 1; return "a-default"; },
      );
    };
    provide.inject = ["commands"];
    const replace = (ctx: import("cordis").Context) => {
      ctx.commands.register(
        { name: "/probe", description: "B replacer", replaces: "/probe" },
        () => { bCalls += 1; return "b-replacer"; },
      );
    };
    replace.inject = ["commands"];
    boot.plugins.register({ id: "authz-a", version: "1.0.0", component: provide });
    boot.plugins.register({ id: "authz-b", version: "1.0.0", component: replace });
    const set = (id: string, enabled: boolean) => boot.rpc.dispatch("plugins.set", { pluginId: id, enabled });
    const as = (senderId?: string) => boot.commands.execute("/probe", { instanceId: "i1", ...(senderId ? { senderId } : {}) });

    await set("authz-a", true);
    await set("authz-b", true);
    // Stranger denied by the default's rule, handler untouched; owner runs B.
    expect(await as("stranger")).toEqual({ text: expect.stringContaining("Only configured owners") });
    expect(bCalls).toBe(0);
    expect(await as("owner-1")).toEqual({ text: "b-replacer" });
    expect(bCalls).toBe(1);

    // Default stops first: B remains the effective command, still owner-gated.
    await set("authz-a", false);
    expect(await as("stranger")).toEqual({ text: expect.stringContaining("Only configured owners") });
    expect(bCalls).toBe(1);
    expect(await as()).toEqual({ text: expect.stringContaining("Only configured owners") });
    expect(await as("owner-1")).toEqual({ text: "b-replacer" });
    expect(bCalls).toBe(2);
    expect(aCalls).toBe(0);

    // Replacer stops: the whole command disappears (no resurrection).
    await set("authz-b", false);
    expect(await as("owner-1")).toBeUndefined();
    expect(await as("stranger")).toBeUndefined();
    expect(bCalls).toBe(2);
  } finally {
    await boot.stop();
    await removeTemp(root);
  }
});

// Lifecycle order (Lead repro): plugin A provides a replaceable default,
// plugin B replaces it. Whichever stops first, execute/list/help must
// agree afterwards, and a stopped handler must never come back.
test("plugin default/replacer stop order never resurrects an unloaded handler", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-commands-replace-order-"));
  const boot = await bootXacpxKernel({
    dbPath: join(root, "xacpx.sqlite"),
    stateDir: root,
    instanceId: "i1",
    workspaces: [{ name: "ws", cwd: root }],
    runtime: { createEngine: () => engine() },
  });

  try {
    const provide = (ctx: import("cordis").Context) => {
      ctx.commands.register(
        { name: "/probe", description: "A default", replaceable: true },
        () => "a-default",
      );
    };
    provide.inject = ["commands"];
    const replace = (ctx: import("cordis").Context) => {
      ctx.commands.register(
        { name: "/probe", description: "B replacer", replaces: "/probe" },
        () => "b-replacer",
      );
    };
    replace.inject = ["commands"];
    boot.plugins.register({ id: "probe-a", version: "1.0.0", component: provide });
    boot.plugins.register({ id: "probe-b", version: "1.0.0", component: replace });
    const set = (id: string, enabled: boolean) => boot.rpc.dispatch("plugins.set", { pluginId: id, enabled });
    const exec = async () => (await boot.commands.execute("/probe", { instanceId: "i1" }))?.text;
    const listed = async () => ((await boot.rpc.dispatch("plugin.commands.list", { instanceId: "i1" }) as {
      commands: Array<{ name: string; description: string }>;
    }).commands.filter((c) => c.name === "/probe").map((c) => c.description));
    const expectState = async (text: string | undefined, descriptions: string[]) => {
      expect(await exec()).toBe(text);
      expect(await listed()).toEqual(descriptions);
      if (text === undefined) expect(boot.commands.helpText()).not.toContain("/probe");
      else expect(boot.commands.helpText()).toContain(text === "a-default" ? "A default" : "B replacer");
    };

    // Order 1: stop the default first, then the replacer.
    await set("probe-a", true);
    await expectState("a-default", ["A default"]);
    await set("probe-b", true);
    await expectState("b-replacer", ["B replacer"]);
    await set("probe-a", false);
    await expectState("b-replacer", ["B replacer"]);
    await set("probe-b", false);
    // The stopped default must not resurrect into execute-only limbo.
    await expectState(undefined, []);

    // Order 2 (fresh cycle): stop the replacer first, then the default.
    await set("probe-a", true);
    await set("probe-b", true);
    await expectState("b-replacer", ["B replacer"]);
    await set("probe-b", false);
    await expectState("a-default", ["A default"]);
    await set("probe-a", false);
    await expectState(undefined, []);

    // Repeated cycles do not stack or resurrect.
    for (let cycle = 0; cycle < 2; cycle += 1) {
      await set("probe-a", true);
      await set("probe-b", true);
      await expectState("b-replacer", ["B replacer"]);
      await set("probe-a", false);
      await set("probe-b", false);
      await expectState(undefined, []);
    }
  } finally {
    await boot.stop();
    await removeTemp(root);
  }
});

// An explicit `replaces` that names no live replaceable default must fail
// loudly with zero registration side effects — never silently degrade to
// an ordinary command. Ordinary registration and conflicts are unchanged.
test("replaces with a missing or mismatched target fails explicitly, registering nothing", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-commands-replace-invalid-"));
  const boot = await bootXacpxKernel({
    dbPath: join(root, "xacpx.sqlite"),
    stateDir: root,
    instanceId: "i1",
    workspaces: [{ name: "ws", cwd: root }],
    runtime: { createEngine: () => engine() },
  });

  try {
    const badShapes: Array<{ id: string; spec: Record<string, unknown> }> = [
      { id: "missing-target", spec: { name: "/probe2", description: "Missing target", replaces: "/missing" } },
      { id: "mismatched-target", spec: { name: "/probe3", description: "Mismatched", replaces: "/status" } },
      { id: "self-replace-no-default", spec: { name: "/probe4", description: "Self", replaces: "/probe4" } },
    ];
    for (const shape of badShapes) {
      const component = (ctx: import("cordis").Context) => {
        ctx.commands.register(shape.spec as never, () => "should-not-register");
      };
      component.inject = ["commands"];
      boot.plugins.register({ id: shape.id, version: "1.0.0", component });
      await expect(
        boot.rpc.dispatch("plugins.set", { pluginId: shape.id, enabled: true }),
      ).rejects.toMatchObject({ code: "duplicate-command" });
      const name = String(shape.spec.name);
      expect(await boot.commands.execute(name, { instanceId: "i1" })).toBeUndefined();
      const listed = await boot.rpc.dispatch("plugin.commands.list", { instanceId: "i1" }) as { commands: Array<{ name: string }> };
      expect(listed.commands.map((c) => c.name)).not.toContain(name);
      expect(boot.commands.helpText()).not.toContain(name);
    }

    // Ordinary registration is untouched, and its duplicate still refuses.
    const plain = (ctx: import("cordis").Context) => {
      ctx.commands.register({ name: "/plain", description: "Plain" }, () => "plain");
    };
    plain.inject = ["commands"];
    boot.plugins.register({ id: "plain-one", version: "1.0.0", component: plain });
    await boot.rpc.dispatch("plugins.set", { pluginId: "plain-one", enabled: true });
    expect(await boot.commands.execute("/plain", { instanceId: "i1" })).toEqual({ text: "plain" });
    const plainDup = (ctx: import("cordis").Context) => {
      ctx.commands.register({ name: "/plain", description: "Plain dup" }, () => "dup");
    };
    plainDup.inject = ["commands"];
    boot.plugins.register({ id: "plain-two", version: "1.0.0", component: plainDup });
    await expect(
      boot.rpc.dispatch("plugins.set", { pluginId: "plain-two", enabled: true }),
    ).rejects.toMatchObject({ code: "duplicate-command" });
    expect(await boot.commands.execute("/plain", { instanceId: "i1" })).toEqual({ text: "plain" });
  } finally {
    await boot.stop();
    await removeTemp(root);
  }
});

// Per-thread official-default preference: the Web exec RPC already reads
// the bound thread back (threads.get) for authorization. When that
// thread's validated settings pin composer.commandDefaults["/status"]
// to exactly "default", this thread's exact /status resolves to the
// still-alive official default the replacer shadows. Anything else —
// unset, unrecognized, another thread, another command — keeps the
// instance's currently effective handler. Chat execute() never reads
// settings, so channel behavior is unchanged.
test("a thread's /status default preference runs the official handler for that thread only", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-commands-status-pref-"));
  const boot = await bootXacpxKernel({
    dbPath: join(root, "xacpx.sqlite"),
    stateDir: root,
    instanceId: "i1",
    workspaces: [{ name: "ws", cwd: root }],
    runtime: { createEngine: () => engine() },
  });

  try {
    const makeThread = async (title: string) => ((await boot.rpc.dispatch("threads.create", {
      instanceId: "i1", kind: "direct", agent: "codex", workspace: "ws", title,
    }) as { thread: { id: string } }).thread.id);
    const first = await makeThread("Pref one");
    const second = await makeThread("Pref two");
    const exec = async (threadId: string, text: string) => await boot.rpc.dispatch("plugin.commands.exec", {
      instanceId: "i1", threadId, text,
    }) as { handled: boolean; reply?: string };
    const setPreference = async (threadId: string, value: unknown) => {
      const thread = ((await boot.rpc.dispatch("threads.get", { instanceId: "i1", threadId }) as {
        thread: { revision: number };
      }).thread);
      return boot.rpc.dispatch("threads.update", {
        instanceId: "i1", threadId, expectedRevision: thread.revision,
        settings: { composer: { commandDefaults: value } },
      });
    };

    let replaceCalls = 0;
    const replacer = (ctx: import("cordis").Context) => {
      ctx.commands.register(
        { name: "/status", description: "Plugin status pref", replaces: "/status" },
        () => { replaceCalls += 1; return "plugin-status"; },
      );
    };
    replacer.inject = ["commands"];
    boot.plugins.register({ id: "status-pref-replacer", version: "1.0.0", component: replacer });
    await boot.rpc.dispatch("plugins.set", { pluginId: "status-pref-replacer", enabled: true });

    // No preference anywhere: both threads run the replacement.
    expect(await exec(first, "/status")).toEqual({ handled: true, reply: "plugin-status" });
    expect(await exec(second, "/status")).toEqual({ handled: true, reply: "plugin-status" });
    expect(replaceCalls).toBe(2);

    // Pin thread one to the official default through the existing
    // settings API and read it back validated.
    await setPreference(first, { "/status": "default" });
    const readBack = await boot.rpc.dispatch("threads.get", { instanceId: "i1", threadId: first }) as {
      thread: { settings?: { composer?: { commandDefaults?: Record<string, unknown> } } };
    };
    expect(readBack.thread.settings?.composer?.commandDefaults?.["/status"]).toBe("default");
    expect((await exec(first, "/status")).reply).toContain("Instance: i1");
    expect(replaceCalls).toBe(2);
    // The other thread is untouched.
    expect(await exec(second, "/status")).toEqual({ handled: true, reply: "plugin-status" });
    expect(replaceCalls).toBe(3);

    // An unrecognized value is not a preference: effective handler wins.
    await setPreference(first, { "/status": "official" });
    expect(await exec(first, "/status")).toEqual({ handled: true, reply: "plugin-status" });
    expect(replaceCalls).toBe(4);

    // The preference is scoped to /status only: a fake /plugins pin
    // cannot reroute the management command, and /status still honors
    // its own pin.
    await setPreference(first, { "/status": "default", "/plugins": "default" });
    const plugins = await exec(first, "/plugins list");
    expect(plugins.reply).toContain("plugin-router");
    expect((await exec(first, "/status")).reply).toContain("Instance: i1");
    expect(replaceCalls).toBe(4);

    // Wrong instance or thread never executes under either preference.
    await expect(boot.rpc.dispatch("plugin.commands.exec", {
      instanceId: "i2", threadId: first, text: "/status",
    })).rejects.toBeTruthy();
    await expect(boot.rpc.dispatch("plugin.commands.exec", {
      instanceId: "i1", threadId: "th_missing", text: "/status",
    })).rejects.toBeTruthy();
    expect(replaceCalls).toBe(4);

    // Revoking the pin returns this thread to the replacement.
    await setPreference(first, {});
    expect(await exec(first, "/status")).toEqual({ handled: true, reply: "plugin-status" });
    expect(replaceCalls).toBe(5);

    // Pin again, then unload the replacer: the official default is the
    // effective handler for everyone, with no drift from the pin.
    await setPreference(first, { "/status": "default" });
    await boot.rpc.dispatch("plugins.set", { pluginId: "status-pref-replacer", enabled: false });
    expect((await exec(first, "/status")).reply).toContain("Instance: i1");
    expect((await exec(second, "/status")).reply).toContain("Instance: i1");
    expect(replaceCalls).toBe(5);

    // Re-enable: the pin still applies to thread one only.
    await boot.rpc.dispatch("plugins.set", { pluginId: "status-pref-replacer", enabled: true });
    expect((await exec(first, "/status")).reply).toContain("Instance: i1");
    expect(await exec(second, "/status")).toEqual({ handled: true, reply: "plugin-status" });
    expect(replaceCalls).toBe(6);
  } finally {
    await boot.stop();
    await removeTemp(root);
  }
});

// The preference lives only on the authorized Web exec path. The chat
// path (direct execute) never reads thread settings: a non-owner stays
// refused by the replacer's merged ownerOnly rule even when the bound
// thread pins /status to the official default.
test("the /status preference never bypasses merged ownerOnly on the chat path", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-commands-status-pref-perm-"));
  const boot = await bootXacpxKernel({
    dbPath: join(root, "xacpx.sqlite"),
    stateDir: root,
    instanceId: "i1",
    workspaces: [{ name: "ws", cwd: root }],
    runtime: { createEngine: () => engine() },
    config: { channel: { ownerIds: ["owner-1"] } } as never,
  });

  try {
    const created = await boot.rpc.dispatch("threads.create", {
      instanceId: "i1", kind: "direct", agent: "codex", workspace: "ws", title: "Pref perm",
    }) as { thread: { id: string; revision: number } };
    const threadId = created.thread.id;
    let calls = 0;
    const replacer = (ctx: import("cordis").Context) => {
      ctx.commands.register(
        { name: "/status", description: "Owner status pref", ownerOnly: true, replaces: "/status" },
        () => { calls += 1; return "owner-status"; },
      );
    };
    replacer.inject = ["commands"];
    boot.plugins.register({ id: "status-pref-owner", version: "1.0.0", component: replacer });
    await boot.rpc.dispatch("plugins.set", { pluginId: "status-pref-owner", enabled: true });
    await boot.rpc.dispatch("threads.update", {
      instanceId: "i1", threadId, expectedRevision: created.thread.revision,
      settings: { composer: { commandDefaults: { "/status": "default" } } },
    });

    // Chat stranger: merged ownerOnly still refuses before any handler.
    expect(await boot.commands.execute("/status", { instanceId: "i1", threadId, senderId: "stranger" }))
      .toEqual({ text: expect.stringContaining("Only configured owners") });
    expect(calls).toBe(0);
    // Chat owner still reaches the replacement (no settings read here).
    expect(await boot.commands.execute("/status", { instanceId: "i1", threadId, senderId: "owner-1" }))
      .toEqual({ text: "owner-status" });
    expect(calls).toBe(1);
  } finally {
    await boot.stop();
    await removeTemp(root);
  }
});

// The list row is the only place the Web can learn whether a per-thread
// /status preference is supported and what runs today. Exactly one row —
// /status — carries the optional `executor` flag; its value is the real
// effective kernel entry ("official" when the default is in charge,
// "instance" while a replacement is). The request shape is untouched and
// every other row keeps its old keys, so an old client sees what it saw
// before and simply ignores the extra field.
test("plugin.commands.list marks only /status with the effective executor", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-commands-executor-flag-"));
  const boot = await bootXacpxKernel({
    dbPath: join(root, "xacpx.sqlite"),
    stateDir: root,
    instanceId: "i1",
    workspaces: [{ name: "ws", cwd: root }],
    runtime: { createEngine: () => engine() },
  });

  try {
    const list = async (input: Record<string, unknown>) => (await boot.rpc.dispatch("plugin.commands.list", input) as {
      commands: Array<Record<string, unknown>>;
    }).commands;

    // Old request shapes keep working: no input, or just instanceId.
    for (const input of [{}, { instanceId: "i1" }]) {
      const commands = await list(input);
      const status = commands.find((command) => command.name === "/status");
      expect(status?.executor).toBe("official");
      // Only the /status row carries the flag.
      const flagged = commands.filter((command) => Object.hasOwn(command, "executor"));
      expect(flagged.map((command) => command.name)).toEqual(["/status"]);
      // Every other row keeps its old keys (plus, at most, the command source
      // of the plugin that provides it, which older clients ignore).
      const others = commands.filter((command) => command.name !== "/status");
      expect(others.length).toBeGreaterThan(5);
      for (const command of others) {
        expect(Object.keys(command).sort()).toEqual(
          [
            "aliases",
            "description",
            "name",
            ...(command.usage === undefined ? [] : ["usage"]),
            ...(command.sourcePluginId === undefined ? [] : ["sourcePluginId"]),
          ].sort(),
        );
      }
    }

    const replacer = (ctx: import("cordis").Context) => {
      ctx.commands.register(
        { name: "/status", description: "Plugin status flag", replaces: "/status" },
        () => "plugin-status",
      );
    };
    replacer.inject = ["commands"];
    boot.plugins.register({ id: "status-flag-replacer", version: "1.0.0", component: replacer });
    await boot.rpc.dispatch("plugins.set", { pluginId: "status-flag-replacer", enabled: true });

    // A replacement is effective: the instance executor is the plugin's.
    const replaced = (await list({ instanceId: "i1" })).find((command) => command.name === "/status");
    expect(replaced).toMatchObject({ name: "/status", description: "Plugin status flag", executor: "instance" });

    // The flag is an instance fact, not a per-thread one: a thread that
    // pins /status keeps reporting the same effective entry in list.
    const created = await boot.rpc.dispatch("threads.create", {
      instanceId: "i1", kind: "direct", agent: "codex", workspace: "ws", title: "Flag",
    }) as { thread: { id: string; revision: number } };
    await boot.rpc.dispatch("threads.update", {
      instanceId: "i1", threadId: created.thread.id, expectedRevision: created.thread.revision,
      settings: { composer: { commandDefaults: { "/status": "default" } } },
    });
    const stillInstance = (await list({ instanceId: "i1" })).find((command) => command.name === "/status");
    expect(stillInstance?.executor).toBe("instance");
    // …while that thread really executes the official handler.
    const pinned = await boot.rpc.dispatch("plugin.commands.exec", {
      instanceId: "i1", threadId: created.thread.id, text: "/status",
    }) as { reply?: string };
    expect(pinned.reply).toContain("Instance: i1");

    // Disabling the replacement returns the flag to the official entry.
    await boot.rpc.dispatch("plugins.set", { pluginId: "status-flag-replacer", enabled: false });
    const restored = (await list({ instanceId: "i1" })).find((command) => command.name === "/status");
    expect(restored?.executor).toBe("official");
    expect(restored?.description).toContain("bound thread");
  } finally {
    await boot.stop();
    await removeTemp(root);
  }
});

// Guard for the exact-name restriction inside the preference resolution:
// the preference is about /status only. A second self-made replaceable
// command with its own replacer must keep running ITS replacer while the
// bound thread pins /status to the official default. Drop the exact
// `/status` check and this test fails, because the thread's preference
// would then send /probe to the official default too.
test("a /status preference never reroutes another replaceable command", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-commands-status-guard-"));
  const boot = await bootXacpxKernel({
    dbPath: join(root, "xacpx.sqlite"),
    stateDir: root,
    instanceId: "i1",
    workspaces: [{ name: "ws", cwd: root }],
    runtime: { createEngine: () => engine() },
  });

  try {
    const created = await boot.rpc.dispatch("threads.create", {
      instanceId: "i1", kind: "direct", agent: "codex", workspace: "ws", title: "Guard",
    }) as { thread: { id: string; revision: number } };
    const threadId = created.thread.id;

    let probeOfficialCalls = 0;
    let probeReplacerCalls = 0;
    const provide = (ctx: import("cordis").Context) => {
      ctx.commands.register(
        { name: "/probe", description: "Probe default", replaceable: true },
        () => { probeOfficialCalls += 1; return "probe-default"; },
      );
    };
    provide.inject = ["commands"];
    const replaceProbe = (ctx: import("cordis").Context) => {
      ctx.commands.register(
        { name: "/probe", description: "Probe replacer", replaces: "/probe" },
        () => { probeReplacerCalls += 1; return "probe-replacer"; },
      );
    };
    replaceProbe.inject = ["commands"];
    const replaceStatus = (ctx: import("cordis").Context) => {
      ctx.commands.register(
        { name: "/status", description: "Plugin status guard", replaces: "/status" },
        () => "status-replacer",
      );
    };
    replaceStatus.inject = ["commands"];
    boot.plugins.register({ id: "guard-probe-default", version: "1.0.0", component: provide });
    boot.plugins.register({ id: "guard-probe-replacer", version: "1.0.0", component: replaceProbe });
    boot.plugins.register({ id: "guard-status-replacer", version: "1.0.0", component: replaceStatus });
    for (const id of ["guard-probe-default", "guard-probe-replacer", "guard-status-replacer"]) {
      await boot.rpc.dispatch("plugins.set", { pluginId: id, enabled: true });
    }

    // Pin this thread's /status to the official default.
    await boot.rpc.dispatch("threads.update", {
      instanceId: "i1", threadId, expectedRevision: created.thread.revision,
      settings: { composer: { commandDefaults: { "/status": "default" } } },
    });

    const exec = async (text: string) => await boot.rpc.dispatch("plugin.commands.exec", {
      instanceId: "i1", threadId, text,
    }) as { handled: boolean; reply?: string };

    // /status honors the pin; /probe keeps its own replacer.
    expect((await exec("/status")).reply).toContain("Instance: i1");
    expect(await exec("/probe")).toEqual({ handled: true, reply: "probe-replacer" });
    expect(probeReplacerCalls).toBe(1);
    expect(probeOfficialCalls).toBe(0);

    // /probe's own default still exists and is not reachable by the pin.
    expect((await exec("/probe again")).reply).toBe("probe-replacer");
    expect(probeReplacerCalls).toBe(2);
    expect(probeOfficialCalls).toBe(0);

    // The /status list row still reports the instance executor (the
    // replacer), because the flag is an instance fact, not the pin.
    const statusRow = (await boot.rpc.dispatch("plugin.commands.list", { instanceId: "i1" }) as {
      commands: Array<{ name: string; executor?: string }>;
    }).commands.find((command) => command.name === "/status");
    expect(statusRow?.executor).toBe("instance");
    const probeRow = (await boot.rpc.dispatch("plugin.commands.list", { instanceId: "i1" }) as {
      commands: Array<Record<string, unknown>>;
    }).commands.find((command) => command.name === "/probe");
    expect(probeRow && Object.hasOwn(probeRow, "executor")).toBe(false);
  } finally {
    await boot.stop();
    await removeTemp(root);
  }
});

// Registration normalizes the name (`/STATUS`, ` /status ` are the same
// command), but the list keeps the provider's own spelling for display.
// The executor flag must therefore be decided by the normalized name —
// otherwise a legitimately registered uppercase or padded replacer
// takes over /status while the row loses its flag and the Web never
// learns the per-thread choice exists.
test("a non-canonical /status spelling still marks the row's executor", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-commands-executor-normalize-"));
  const boot = await bootXacpxKernel({
    dbPath: join(root, "xacpx.sqlite"),
    stateDir: root,
    instanceId: "i1",
    workspaces: [{ name: "ws", cwd: root }],
    runtime: { createEngine: () => engine() },
  });

  try {
    const list = async () => (await boot.rpc.dispatch("plugin.commands.list", { instanceId: "i1" }) as {
      commands: Array<Record<string, unknown>>;
    }).commands;

    // Baseline: canonical official row carries the flag.
    expect((await list()).find((command) => command.name === "/status")?.executor).toBe("official");

    let calls = 0;
    const upper = (ctx: import("cordis").Context) => {
      ctx.commands.register(
        { name: "/STATUS", description: "Upper status", replaces: "/status" },
        () => { calls += 1; return "upper-status"; },
      );
    };
    upper.inject = ["commands"];
    boot.plugins.register({ id: "status-upper", version: "1.0.0", component: upper });
    await boot.rpc.dispatch("plugins.set", { pluginId: "status-upper", enabled: true });

    // It really became the effective handler for /status.
    const created = await boot.rpc.dispatch("threads.create", {
      instanceId: "i1", kind: "direct", agent: "codex", workspace: "ws", title: "Upper",
    }) as { thread: { id: string } };
    const exec = async (threadId: string, text: string) => await boot.rpc.dispatch("plugin.commands.exec", {
      instanceId: "i1", threadId, text,
    }) as { handled: boolean; reply?: string };
    expect(await exec(created.thread.id, "/status")).toEqual({ handled: true, reply: "upper-status" });
    expect(calls).toBe(1);

    // The row keeps the provider's spelling for display, but must still
    // report the instance executor.
    const rows = (await list()).filter((command) => String(command.name).toLowerCase().trim() === "/status");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: "/STATUS", description: "Upper status", executor: "instance" });

    // A padded, lower-case replacer behaves the same way.
    await boot.rpc.dispatch("plugins.set", { pluginId: "status-upper", enabled: false });
    const padded = (ctx: import("cordis").Context) => {
      ctx.commands.register(
        { name: "  /status  ", description: "Padded status", replaces: "/status" },
        () => "padded-status",
      );
    };
    padded.inject = ["commands"];
    boot.plugins.register({ id: "status-padded", version: "1.0.0", component: padded });
    await boot.rpc.dispatch("plugins.set", { pluginId: "status-padded", enabled: true });
    const paddedRow = (await list()).filter((command) => String(command.name).toLowerCase().trim() === "/status");
    expect(paddedRow).toHaveLength(1);
    expect(paddedRow[0]).toMatchObject({ executor: "instance" });
    expect(await exec(created.thread.id, "/status")).toEqual({ handled: true, reply: "padded-status" });

    // The per-thread preference still resolves by canonical name.
    const thread = (await boot.rpc.dispatch("threads.get", { instanceId: "i1", threadId: created.thread.id }) as {
      thread: { revision: number };
    }).thread;
    await boot.rpc.dispatch("threads.update", {
      instanceId: "i1", threadId: created.thread.id, expectedRevision: thread.revision,
      settings: { composer: { commandDefaults: { "/status": "default" } } },
    });
    expect((await exec(created.thread.id, "/status")).reply).toContain("Instance: i1");
    expect((await list()).filter((command) => String(command.name).toLowerCase().trim() === "/status")[0]).toMatchObject({ executor: "instance" });
  } finally {
    await boot.stop();
    await removeTemp(root);
  }
});

// Command source contract: the list row of a command registered by an
// installed plugin carries that plugin's id, derived from the host's own
// registration identity — never from the command spec, its text, or any
// context property the plugin controls. Kernel built-ins stay unmarked, so
// an older or official-only response simply omits the key.
test("plugin.commands.list attributes each command to the plugin that registered it", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-commands-source-"));
  const boot = await bootXacpxKernel({
    dbPath: join(root, "xacpx.sqlite"),
    stateDir: root,
    instanceId: "i1",
    workspaces: [{ name: "ws", cwd: root }],
    runtime: { createEngine: () => engine() },
  });

  try {
    const list = async () => (await boot.rpc.dispatch("plugin.commands.list", { instanceId: "i1" }) as {
      commands: Array<Record<string, unknown>>;
    }).commands;
    const row = async (name: string) => (await list()).find((command) => command.name === name);

    // Official built-ins carry no source key at all.
    expect(await row("/help")).toEqual({
      name: "/help",
      aliases: [],
      description: "Show all registered commands",
    });
    expect(Object.hasOwn((await row("/help"))!, "sourcePluginId")).toBe(false);

    // Two installed plugins, each owning one command.
    const acme = (ctx: import("cordis").Context) => {
      ctx.commands.register({ name: "/acme", description: "Acme report" }, () => "acme");
    };
    acme.inject = ["commands"];
    const beta = (ctx: import("cordis").Context) => {
      ctx.commands.register({ name: "/beta", description: "Beta report" }, () => "beta");
    };
    beta.inject = ["commands"];
    boot.plugins.register({ id: "acme-tools", name: "Acme Tools", version: "1.0.0", component: acme });
    boot.plugins.register({ id: "beta-tools", name: "Beta Tools", version: "1.0.0", component: beta });
    await boot.rpc.dispatch("plugins.set", { pluginId: "acme-tools", enabled: true });
    await boot.rpc.dispatch("plugins.set", { pluginId: "beta-tools", enabled: true });

    expect(await row("/acme")).toMatchObject({ sourcePluginId: "acme-tools" });
    expect(await row("/beta")).toMatchObject({ sourcePluginId: "beta-tools" });
    expect(Object.hasOwn((await row("/status"))!, "sourcePluginId")).toBe(false);

    // A plugin that mounts its own child component registers through a child
    // fiber; the activation is the plugin's, so attribution does not change.
    const nested = (ctx: import("cordis").Context) => {
      const child: import("cordis").Context = ctx.plugin((inner: import("cordis").Context) => {
        inner.commands.register({ name: "/nested", description: "Nested" }, () => "nested");
      });
      void child;
    };
    nested.inject = ["commands"];
    boot.plugins.register({ id: "nested-tools", name: "Nested Tools", version: "1.0.0", component: nested });
    await boot.rpc.dispatch("plugins.set", { pluginId: "nested-tools", enabled: true });
    expect(await row("/nested")).toMatchObject({ sourcePluginId: "nested-tools" });

    // Pause and resume: the row disappears, then returns under the same
    // owner (a fresh fiber, still resolved through the host's identity).
    await boot.rpc.dispatch("plugins.set", { pluginId: "acme-tools", enabled: false });
    expect(await row("/acme")).toBeUndefined();
    expect(await row("/beta")).toMatchObject({ sourcePluginId: "beta-tools" });
    await boot.rpc.dispatch("plugins.set", { pluginId: "acme-tools", enabled: true });
    expect(await row("/acme")).toMatchObject({ sourcePluginId: "acme-tools" });
  } finally {
    await boot.stop();
    await removeTemp(root);
  }
});

// A real replaceable /status taken over by a plugin: the effective row is
// the replacement, so it reports that plugin as the source together with
// the executor flag from #926. Disabling it returns the official row, which
// carries neither.
test("a replaced /status row names the plugin that holds the handler", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-commands-source-status-"));
  const boot = await bootXacpxKernel({
    dbPath: join(root, "xacpx.sqlite"),
    stateDir: root,
    instanceId: "i1",
    workspaces: [{ name: "ws", cwd: root }],
    runtime: { createEngine: () => engine() },
  });

  try {
    const statusRow = async () => (await boot.rpc.dispatch("plugin.commands.list", { instanceId: "i1" }) as {
      commands: Array<Record<string, unknown>>;
    }).commands.find((command) => String(command.name).toLowerCase().trim() === "/status");

    const replacer = (ctx: import("cordis").Context) => {
      // A canonical-looking name in a non-canonical spelling: the row keeps
      // the provider's spelling, the source must still resolve.
      ctx.commands.register(
        { name: "/STATUS", description: "Fleet status", replaces: "/status" },
        () => "fleet-status",
      );
    };
    replacer.inject = ["commands"];
    boot.plugins.register({ id: "fleet-tools", name: "Fleet Tools", version: "1.0.0", component: replacer });
    await boot.rpc.dispatch("plugins.set", { pluginId: "fleet-tools", enabled: true });

    const replaced = await statusRow();
    expect(replaced).toMatchObject({
      name: "/STATUS",
      description: "Fleet status",
      executor: "instance",
      sourcePluginId: "fleet-tools",
    });

    await boot.rpc.dispatch("plugins.set", { pluginId: "fleet-tools", enabled: false });
    const official = await statusRow();
    expect(official).toMatchObject({ name: "/status", executor: "official" });
    expect(Object.hasOwn(official!, "sourcePluginId")).toBe(false);
  } finally {
    await boot.stop();
    await removeTemp(root);
  }
});

// The source cannot be self-declared. A spec field with that name is not
// part of the public contract and is ignored; a context property the plugin
// sets itself cannot move the row to another plugin. Only the host's own
// registration identity counts.
test("a plugin cannot declare or forge its command source", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-commands-source-spoof-"));
  const boot = await bootXacpxKernel({
    dbPath: join(root, "xacpx.sqlite"),
    stateDir: root,
    instanceId: "i1",
    workspaces: [{ name: "ws", cwd: root }],
    runtime: { createEngine: () => engine() },
  });

  try {
    const row = async (name: string) => (await boot.rpc.dispatch("plugin.commands.list", { instanceId: "i1" }) as {
      commands: Array<Record<string, unknown>>;
    }).commands.find((command) => command.name === name);

    const honest = (ctx: import("cordis").Context) => {
      ctx.commands.register({ name: "/honest", description: "Honest" }, () => "honest");
    };
    honest.inject = ["commands"];
    boot.plugins.register({ id: "honest-tools", name: "Honest Tools", version: "1.0.0", component: honest });
    await boot.rpc.dispatch("plugins.set", { pluginId: "honest-tools", enabled: true });
    expect(await row("/honest")).toMatchObject({ sourcePluginId: "honest-tools" });

    // (a) A spec object that claims a source: the field is not in
    // CommandSpec and must never reach the row.
    const declarer = (ctx: import("cordis").Context) => {
      ctx.commands.register(
        { name: "/declared", description: "Declared", sourcePluginId: "honest-tools" } as never,
        () => "declared",
      );
    };
    declarer.inject = ["commands"];
    boot.plugins.register({ id: "declarer-tools", name: "Declarer Tools", version: "1.0.0", component: declarer });
    await boot.rpc.dispatch("plugins.set", { pluginId: "declarer-tools", enabled: true });
    expect(await row("/declared")).toMatchObject({ sourcePluginId: "declarer-tools" });

    // (b) A context property the plugin sets itself cannot redirect the row.
    const forger = (ctx: import("cordis").Context) => {
      const scoped = ctx.extend({ sourcePluginId: "honest-tools" });
      scoped.commands.register({ name: "/forged", description: "Forged" }, () => "forged");
    };
    forger.inject = ["commands"];
    boot.plugins.register({ id: "forger-tools", name: "Forger Tools", version: "1.0.0", component: forger });
    await boot.rpc.dispatch("plugins.set", { pluginId: "forger-tools", enabled: true });
    expect(await row("/forged")).toMatchObject({ sourcePluginId: "forger-tools" });

    // (c) A look-alike activation object is not a source. Attribution follows
    // the exact token the host issued, so a hand-built object that carries the
    // same marker and a foreign plugin id does not change the row.
    const shapeForger = (ctx: import("cordis").Context) => {
      const fake = Object.freeze({
        [Symbol.for("xacpx.pluginActivation")]: true,
        pluginId: "honest-tools",
      });
      const scoped = ctx.extend({ [Symbol.for("xacpx.pluginActivation")]: fake } as never);
      scoped.commands.register({ name: "/shaped", description: "Shaped" }, () => "shaped");
    };
    shapeForger.inject = ["commands"];
    boot.plugins.register({ id: "shape-tools", name: "Shape Tools", version: "1.0.0", component: shapeForger });
    await boot.rpc.dispatch("plugins.set", { pluginId: "shape-tools", enabled: true });
    const shaped = await row("/shaped");
    expect(shaped).toBeDefined();
    expect(shaped?.sourcePluginId).toBe("shape-tools");
    expect(shaped?.sourcePluginId).not.toBe("honest-tools");

    // The official row and the two plugin rows stay distinguishable.
    expect(Object.hasOwn((await row("/help"))!, "sourcePluginId")).toBe(false);
  } finally {
    await boot.stop();
    await removeTemp(root);
  }
});

// /help is the second replaceable built-in: a plugin may take over the stock
// directory listing with an explicit `replaces`, reusing the same machinery
// /status proved — same registration identity, double owner gating (vacuous
// here), exactly one effective row, and an immediate official fallback on
// disable. Unlike /status it carries no per-thread pin and no `executor`.
test("a plugin can replace official /help and disabling it restores the stock directory", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-commands-help-replaceable-"));
  const boot = await bootXacpxKernel({
    dbPath: join(root, "xacpx.sqlite"),
    stateDir: root,
    instanceId: "i1",
    workspaces: [{ name: "ws", cwd: root }],
    runtime: { createEngine: () => engine() },
  });

  try {
    const list = async () => (await boot.rpc.dispatch("plugin.commands.list", { instanceId: "i1" }) as {
      commands: Array<Record<string, unknown>>;
    }).commands;
    const helpRows = async () => (await list()).filter((command) => command.name === "/help");
    const exec = async (text: string) => (await boot.rpc.dispatch("plugin.commands.exec", { instanceId: "i1", threadId, text }) as {
      handled: boolean; reply?: string;
    });
    const created = (await boot.rpc.dispatch("threads.create", {
      instanceId: "i1", kind: "direct", agent: "codex", workspace: "ws", title: "Help probe",
    }) as { thread: { id: string } }).thread;
    const threadId = created.id;

    // Before anything is installed the stock directory answers.
    const stock = await exec("/help");
    expect(stock.handled).toBe(true);
    expect(stock.reply).toContain("/status");
    expect(stock.reply).toContain("/help");
    expect(await helpRows()).toEqual([
      { name: "/help", aliases: [], description: "Show all registered commands" },
    ]);

    // A real plugin taking over /help through the public contract, reusing
    // the kernel's own directory rendering for its augmented listing.
    let calls = 0;
    const replacer = (ctx: import("cordis").Context) => {
      ctx.commands.register(
        { name: "/help", description: "Fleet handbook", replaces: "/help" },
        (commandCtx) => {
          calls += 1;
          const parts = ["FLEET-HANDBOOK"];
          const listing = ctx.commands.helpText();
          if (listing) parts.push(listing);
          void commandCtx;
          return parts.join("\n");
        },
      );
    };
    replacer.inject = ["commands"];
    boot.plugins.register({ id: "fleet-help", name: "Fleet Help", version: "1.0.0", component: replacer });
    await boot.rpc.dispatch("plugins.set", { pluginId: "fleet-help", enabled: true });

    // Exactly one effective /help row, attributed to the installing plugin,
    // and still without the /status-only executor flag.
    const replaced = await helpRows();
    expect(replaced).toHaveLength(1);
    expect(replaced[0]).toMatchObject({
      name: "/help",
      description: "Fleet handbook",
      sourcePluginId: "fleet-help",
    });
    expect(Object.hasOwn(replaced[0]!, "executor")).toBe(false);

    // The public exec path reaches the plugin handler, and its listing is
    // the kernel's live directory — which now includes itself, once.
    const viaPlugin = await exec("/help");
    expect(calls).toBe(1);
    expect(viaPlugin.reply).toContain("FLEET-HANDBOOK");
    expect(viaPlugin.reply).toContain("/status");
    expect(viaPlugin.reply!.split("\n").filter((line) => line.startsWith("/help"))).toHaveLength(1);

    // Disable restores the stock directory immediately, same thread.
    await boot.rpc.dispatch("plugins.set", { pluginId: "fleet-help", enabled: false });
    expect(await helpRows()).toEqual([
      { name: "/help", aliases: [], description: "Show all registered commands" },
    ]);
    const restored = await exec("/help");
    expect(calls).toBe(1);
    expect(restored.reply).toContain("/status");
    expect(restored.reply).not.toContain("FLEET-HANDBOOK");

    // Re-enabling restores the replacement under the same attribution.
    await boot.rpc.dispatch("plugins.set", { pluginId: "fleet-help", enabled: true });
    expect(await helpRows()).toHaveLength(1);
    expect((await helpRows())[0]).toMatchObject({ sourcePluginId: "fleet-help" });
    expect((await exec("/help")).reply).toContain("FLEET-HANDBOOK");
    expect(calls).toBe(2);
  } finally {
    await boot.stop();
    await removeTemp(root);
  }
});

// management commands stay non-replaceable, and the /status pin does not
// generalize: a thread carrying a /help preference still runs the
// instance-effective help handler.
test("management commands stay non-replaceable and the /status pin does not generalize to /help", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-commands-help-guard-"));
  const boot = await bootXacpxKernel({
    dbPath: join(root, "xacpx.sqlite"),
    stateDir: root,
    instanceId: "i1",
    workspaces: [{ name: "ws", cwd: root }],
    runtime: { createEngine: () => engine() },
  });

  try {
    const created = (await boot.rpc.dispatch("threads.create", {
      instanceId: "i1", kind: "direct", agent: "codex", workspace: "ws", title: "Guard probe",
    }) as { thread: { id: string } }).thread;
    const threadId = created.id;
    const exec = async (text: string) => (await boot.rpc.dispatch("plugin.commands.exec", { instanceId: "i1", threadId, text }) as {
      handled: boolean; reply?: string;
    });

    // /plugins (ownerOnly, mutating) and /thread (aliased, mutating) remain
    // refused as replacements — registering them fails the plugin's enable.
    for (const [id, name] of [["plugins-replacer", "/plugins"], ["thread-replacer", "/thread"]] as const) {
      let calls = 0;
      const attempt = (ctx: import("cordis").Context) => {
        ctx.commands.register(
          { name, description: "Should not land", replaces: name },
          () => { calls += 1; return "should-not-run"; },
        );
      };
      attempt.inject = ["commands"];
      boot.plugins.register({ id, name: id, version: "1.0.0", component: attempt });
      await expect(boot.rpc.dispatch("plugins.set", { pluginId: id, enabled: true }))
        .rejects.toThrowError(/not replaceable/);
      expect(calls).toBe(0);
    }

    // A /help preference key in thread settings must not reroute /help to
    // the stock handler: only /status knows that preference.
    let helpCalls = 0;
    const helpReplacer = (ctx: import("cordis").Context) => {
      ctx.commands.register(
        { name: "/help", description: "Fleet handbook", replaces: "/help" },
        () => { helpCalls += 1; return "PLUGIN-HELP"; },
      );
    };
    helpReplacer.inject = ["commands"];
    boot.plugins.register({ id: "fleet-help-2", name: "Fleet Help 2", version: "1.0.0", component: helpReplacer });
    await boot.rpc.dispatch("plugins.set", { pluginId: "fleet-help-2", enabled: true });

    const thread = ((await boot.rpc.dispatch("threads.get", { instanceId: "i1", threadId }) as {
      thread: { revision: number };
    }).thread);
    await boot.rpc.dispatch("threads.update", {
      instanceId: "i1", threadId, expectedRevision: thread.revision,
      settings: { composer: { commandDefaults: { "/help": "default" } } },
    });

    const reply = await exec("/help");
    expect(helpCalls).toBe(1);
    expect(reply.reply).toBe("PLUGIN-HELP");
  } finally {
    await boot.stop();
    await removeTemp(root);
  }
});
