import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parseConfig } from "../../../src/config/load-config";
import { bootXacpxKernel } from "../../../src/kernel/bootstrap";
import type { BridgeRuntime } from "../../../src/kernel/channel-bridge";
import type { Agent } from "../../../src/channels/chat-agent";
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

test("files.writeEnabled=false is wired from config into the files plugin", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-files-policy-"));
  const path = join(root, "guarded.txt");
  writeFileSync(path, "original");
  const config = parseConfig({
    transport: {},
    agents: { codex: { driver: "codex" } },
    workspaces: { ws: { cwd: root } },
    files: { writeEnabled: false },
  });
  const boot = await bootXacpxKernel({
    dbPath: join(root, "xacpx.sqlite"),
    stateDir: root,
    instanceId: "i1",
    config,
    runtime: { createEngine: () => engine() },
  });

  try {
    expect(await boot.rpc.dispatch("files.read", { instanceId: "i1", path })).toMatchObject({ content: "original" });
    await expect(boot.rpc.dispatch("files.write", { instanceId: "i1", path, content: "blocked" }))
      .rejects.toMatchObject({ code: "files-write-disabled" });
    expect(readFileSync(path, "utf8")).toBe("original");
  } finally {
    await boot.stop();
    await removeTemp(root);
  }
});

test("ownerIds restricts privileged channel commands while the Web command RPC stays trusted", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-owner-policy-"));
  const config = parseConfig({
    transport: {},
    agents: { codex: { driver: "codex" } },
    workspaces: { ws: { cwd: root } },
    channel: { ownerIds: ["owner"] },
    channels: [{ id: "fake", type: "fake", enabled: true, ownerIds: ["channel-owner"] }],
  });
  let agent: Agent | undefined;
  const runtime: BridgeRuntime = {
    id: "fake",
    async start(input) { agent = input.agent; },
  };
  const boot = await bootXacpxKernel({
    dbPath: join(root, "xacpx.sqlite"),
    stateDir: root,
    instanceId: "i1",
    config,
    workspaces: [{ name: "ws", cwd: root }],
    runtime: { createEngine: () => engine() },
    channelRuntimes: [runtime],
  });

  const chat = async (text: string, senderId: string) => await agent!.chat({
    accountId: "account-1",
    conversationId: "chat-1",
    text,
    metadata: { channel: "fake", senderId },
  });

  try {
    expect((await chat("/plugins", "intruder")).text).toContain("Only configured owners");
    expect((await chat("/plugins", "owner")).text).toContain("plugin-router  enabled");
    expect((await chat("/plugins", "channel-owner")).text).toContain("plugin-router  enabled");

    expect((await chat("/thread new direct Demo", "intruder")).text).toContain("Created direct thread");
    const threads = await boot.rpc.dispatch("threads.list", { instanceId: "i1" }) as { items: Array<{ id: string; title: string }> };
    const thread = threads.items.find((item) => item.title === "Demo")!;
    expect(thread).toBeDefined();
    expect(await boot.rpc.dispatch("plugin.commands.exec", {
      instanceId: "i1",
      threadId: thread.id,
      text: "/plugins",
    })).toMatchObject({ handled: true, reply: expect.stringContaining("plugin-router  enabled") });
    expect((await chat("/thread delete confirm", "intruder")).text).toContain("Only configured owners");
    expect((await chat("/thread delete confirm", "owner")).text).toContain("Deleted thread");
  } finally {
    await boot.stop();
    await removeTemp(root);
  }
});

test("an empty ownerIds list keeps commands open", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-owner-empty-"));
  const config = parseConfig({
    transport: {},
    agents: { codex: { driver: "codex" } },
    workspaces: { ws: { cwd: root } },
    channel: { ownerIds: [] },
  });
  const boot = await bootXacpxKernel({
    dbPath: join(root, "xacpx.sqlite"),
    stateDir: root,
    instanceId: "i1",
    config,
    runtime: { createEngine: () => engine() },
  });

  try {
    expect(await boot.commands.execute("/plugins", { instanceId: "i1", senderId: "anyone" }))
      .toMatchObject({ text: expect.stringContaining("plugin-router  enabled") });
  } finally {
    await boot.stop();
    await removeTemp(root);
  }
});
