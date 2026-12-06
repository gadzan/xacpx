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
