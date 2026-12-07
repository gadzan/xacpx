import { afterEach, expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import {
  desktopPlugin,
  filesPlugin,
  remotePlugin,
  runtimePlugin,
  settingsPlugin,
  terminalPlugin,
  workspacesPlugin,
  type WorkspaceRecord,
} from "../../../src/kernel/index.js";
import { createXacpxKernel } from "../../../src/kernel/index.js";
import type { TerminalService } from "../../../src/kernel/ports/terminal-service.js";

const execFileAsync = promisify(execFile);
const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function kernelWithFakeRuntime() {
  return await createXacpxKernel({
    runtime: {
      createEngine: () => ({ start: () => {}, dispose: async () => {} }),
    },
  });
}

async function tempWorkspace(): Promise<{ root: string; ref: { name: string; cwd: string } }> {
  const root = await mkdtemp(join(tmpdir(), "xacpx-files-plugin-"));
  roots.push(root);
  return { root, ref: { name: "ws", cwd: root } };
}

function missingRpc(kernel: Awaited<ReturnType<typeof kernelWithFakeRuntime>>, name: string): void {
  expect(kernel.rpc.has(name)).toBe(false);
}

test("runtime plugin projects models, capabilities and health, then unloads", async () => {
  const kernel = await kernelWithFakeRuntime();
  const fiber = await kernel.plugin(runtimePlugin, {
    instanceId: "local",
    driver: "codex",
    capabilities: ["turns"],
    probe: async () => ({
      ok: true,
      models: [{ modelId: "gpt-5", name: "GPT-5", source: "config" }],
      efforts: ["low", "high"],
      currentEffort: "low",
      effortKnown: true,
    }),
    commands: [{ name: "review" }],
    status: () => ({ instanceId: "local", online: true, capabilities: ["turns"], driver: "codex" }),
  });

  try {
    await expect(kernel.rpc.dispatch("runtime.models.get", {
      instanceId: "local", agent: "codex", workspace: "ws",
    })).resolves.toEqual({ models: [{ modelId: "gpt-5", name: "GPT-5", source: "config" }] });
    await expect(kernel.rpc.dispatch("runtime.capabilities.get", {
      instanceId: "local", agent: "codex", workspace: "ws",
    })).resolves.toMatchObject({
      efforts: { available: ["low", "high"], current: "low", known: true },
      commands: { items: [{ name: "review" }] },
    });
    await expect(kernel.rpc.dispatch("runtime.health.get", { instanceId: "local" }))
      .resolves.toEqual({ status: { instanceId: "local", online: true, capabilities: ["turns"], driver: "codex" } });
  } finally {
    await fiber.dispose();
    missingRpc(kernel, "runtime.models.get");
    await kernel.stop();
  }
});

test("remote plugin filters unconfirmed drivers instead of borrowing local ones", async () => {
  const kernel = await kernelWithFakeRuntime();
  const fiber = await kernel.plugin(remotePlugin, {
    listInstances: () => [
      { instanceId: "remote", name: "Remote PC", online: true, capabilities: [] },
      { instanceId: "offline", online: false, capabilities: [] },
    ],
    listAgents: async () => [
      { name: "agent-a", driver: "codex" },
      { name: "agent-b" },
    ],
  });

  try {
    await expect(kernel.rpc.dispatch("remote.instances.list", {})).resolves.toEqual({
      instances: [{ instanceId: "remote", name: "Remote PC", online: true, capabilities: [] }],
    });
    await expect(kernel.rpc.dispatch("remote.agents.list", { executionInstanceId: "remote" }))
      .resolves.toEqual({ agents: [{ name: "agent-a", driver: "codex" }] });
  } finally {
    await fiber.dispose();
    missingRpc(kernel, "remote.agents.list");
    await kernel.stop();
  }
});

test("remote plugin serves localAgents only for the local instance and fails closed for remote targets", async () => {
  const kernel = await kernelWithFakeRuntime();
  const fiber = await kernel.plugin(remotePlugin, {
    localInstance: () => ({ instanceId: "local-uuid", online: true, capabilities: ["workspace:xacpx"] }),
    localAgents: () => [
      { name: "codex", driver: "codex", workspaces: ["xacpx"], configured: true, installed: "builtin", modelCandidates: ["gpt-5"] },
      { name: "broken-no-driver" },
    ],
  });

  try {
    await expect(kernel.rpc.dispatch("remote.agents.list", { executionInstanceId: "local-uuid" }))
      .resolves.toEqual({ agents: [{ name: "codex", driver: "codex", workspaces: ["xacpx"], configured: true, installed: "builtin", modelCandidates: ["gpt-5"] }] });
    await expect(kernel.rpc.dispatch("remote.agents.list", { executionInstanceId: "other-machine" }))
      .rejects.toThrow(/remote agent discovery is unavailable/);
  } finally {
    await fiber.dispose();
    await kernel.stop();
  }
});

test("workspaces plugin projects records and applies create/rename/remove mutations", async () => {
  const kernel = await kernelWithFakeRuntime();
  const records: WorkspaceRecord[] = [{ id: "w1", name: "alpha", cwd: "/tmp/alpha" }];
  const fiber = await kernel.plugin(workspacesPlugin, {
    localInstanceId: "local",
    list: () => records,
    create: ({ name, cwd }) => {
      const record = { id: "w2", name, cwd };
      records.push(record);
      return record;
    },
    rename: (workspaceId, name) => {
      const record = records.find((entry) => entry.id === workspaceId)!;
      record.name = name;
      return record;
    },
    remove: async (workspaceId) => {
      const index = records.findIndex((entry) => entry.id === workspaceId);
      records.splice(index, 1);
    },
  });

  try {
    await expect(kernel.rpc.dispatch("workspaces.list", { instanceId: "local" })).resolves.toMatchObject({
      workspaces: [{ id: "w1", name: "alpha", cwd: "/tmp/alpha", kind: "registered", status: "active" }],
    });
    await expect(kernel.rpc.dispatch("workspaces.mutate", {
      instanceId: "local", action: "create", name: "beta", cwd: "/tmp/beta",
    })).resolves.toMatchObject({ workspace: { id: "w2", name: "beta" } });
    await expect(kernel.rpc.dispatch("workspaces.mutate", {
      instanceId: "local", action: "rename", workspaceId: "w2", name: "gamma",
    })).resolves.toMatchObject({ workspace: { id: "w2", name: "gamma" } });
    await expect(kernel.rpc.dispatch("workspaces.mutate", {
      instanceId: "local", action: "remove", workspaceId: "w2",
    })).resolves.toMatchObject({ workspace: { id: "w2", name: "gamma" } });
    expect(records.map((entry) => entry.id)).toEqual(["w1"]);
  } finally {
    await fiber.dispose();
    missingRpc(kernel, "workspaces.mutate");
    await kernel.stop();
  }
});

test("files plugin reads, writes with the stale token, and rejects escapes", async () => {
  const { root, ref } = await tempWorkspace();
  const file = join(root, "note.txt");
  await writeFile(file, "one");
  await execFileAsync("git", ["init", "-q"], { cwd: root });
  const kernel = await kernelWithFakeRuntime();
  const fiber = await kernel.plugin(filesPlugin, { localInstanceId: "local", workspaces: () => [ref] });

  try {
    const read = await kernel.rpc.dispatch("files.read", { instanceId: "local", path: file }) as {
      content: string;
      revision: number;
    };
    expect(read.content).toBe("one");
    expect(Number.isInteger(read.revision)).toBe(true);

    await expect(kernel.rpc.dispatch("files.write", {
      instanceId: "local", path: file, content: "two", expectedRevision: read.revision,
    })).resolves.toMatchObject({ path: file });
    expect(await readFile(file, "utf8")).toBe("two");

    await new Promise((resolve) => setTimeout(resolve, 10));
    await writeFile(file, "external");
    await expect(kernel.rpc.dispatch("files.write", {
      instanceId: "local", path: file, content: "stale", expectedRevision: read.revision,
    })).rejects.toMatchObject({ code: "stale-write" });

    await expect(kernel.rpc.dispatch("files.read", { instanceId: "local", path: join(tmpdir(), "outside.txt") }))
      .rejects.toMatchObject({ code: "path-outside-workspace" });

    const created = join(root, "new.txt");
    await expect(kernel.rpc.dispatch("files.write", {
      instanceId: "local", path: created, content: "fresh",
    })).resolves.toMatchObject({ path: created });
    expect(await readFile(created, "utf8")).toBe("fresh");

    await expect(kernel.rpc.dispatch("files.diff", { instanceId: "local", workspace: "ws" }))
      .resolves.toHaveProperty("diff");
  } finally {
    await fiber.dispose();
    missingRpc(kernel, "files.read");
    await kernel.stop();
  }
});

test("terminal plugin closes every live PTY when its fiber unloads", async () => {
  const closed: string[] = [];
  const writes: string[] = [];
  const terminal: TerminalService = {
    create: () => ({ terminalId: "t1" }),
    attach: () => ({ ok: false }),
    write: (_id, data) => { writes.push(data); },
    resize: () => {},
    close: (id) => { closed.push(id); },
    disposeAll: () => {},
  };
  const kernel = await kernelWithFakeRuntime();
  const fiber = await kernel.plugin(terminalPlugin, { localInstanceId: "local", terminal, cwd: "/tmp" });

  try {
    await expect(kernel.rpc.dispatch("terminal.open", { instanceId: "local", cols: 100, rows: 30 }))
      .resolves.toMatchObject({ terminalId: "t1", cols: 100, rows: 30 });
    await expect(kernel.rpc.dispatch("terminal.input", {
      instanceId: "local", terminalId: "t1", dataBase64: Buffer.from("echo hi\n").toString("base64"),
    })).resolves.toEqual({ ok: true });
    expect(writes).toEqual(["echo hi\n"]);
    await expect(kernel.rpc.dispatch("terminal.resize", {
      instanceId: "local", terminalId: "t1", cols: 80, rows: 24,
    })).resolves.toEqual({ ok: true });
  } finally {
    await fiber.dispose();
    expect(closed).toEqual(["t1"]);
    missingRpc(kernel, "terminal.open");
    await kernel.stop();
  }
});

test("desktop plugin releases every live stream when its fiber unloads", async () => {
  const closed: string[] = [];
  const kernel = await kernelWithFakeRuntime();
  const fiber = await kernel.plugin(desktopPlugin, {
    localInstanceId: "local",
    host: {
      open: () => ({ streamId: "s1", wsPath: "/desktop/s1", expiresAt: 1, security: "token" }),
      close: async (streamId) => { closed.push(streamId); },
    },
  });

  try {
    await expect(kernel.rpc.dispatch("desktop.open", { instanceId: "local" }))
      .resolves.toMatchObject({ streamId: "s1", security: "token" });
  } finally {
    await fiber.dispose();
    expect(closed).toEqual(["s1"]);
    missingRpc(kernel, "desktop.open");
    await kernel.stop();
  }
});

test("settings plugin scopes values and rejects a stale revision", async () => {
  const kernel = await kernelWithFakeRuntime();
  const fiber = await kernel.plugin(settingsPlugin, { localInstanceId: "local" });

  try {
    await expect(kernel.rpc.dispatch("settings.update", {
      scope: "user", key: "theme", value: "dark",
    })).resolves.toEqual({ revision: 1 });
    await expect(kernel.rpc.dispatch("settings.get", { scope: "user", key: "theme" }))
      .resolves.toEqual({ value: "dark" });
    await expect(kernel.rpc.dispatch("settings.get", { scope: "user" }))
      .resolves.toEqual({ value: { theme: "dark" } });
    await expect(kernel.rpc.dispatch("settings.update", {
      scope: "instance", instanceId: "local", key: "theme", value: "light", expectedRevision: 0,
    })).rejects.toMatchObject({ code: "stale-settings" });
  } finally {
    await fiber.dispose();
    missingRpc(kernel, "settings.get");
    await kernel.stop();
  }
});

test("unloaded blocks leave no RPC behind, and reload registers them again", async () => {
  const kernel = await kernelWithFakeRuntime();
  const options = { localInstanceId: "local" };
  const first = await kernel.plugin(settingsPlugin, options);
  await first.dispose();
  expect(kernel.rpc.has("settings.get")).toBe(false);
  const second = await kernel.plugin(settingsPlugin, options);
  expect(kernel.rpc.has("settings.get")).toBe(true);
  await second.dispose();
  await kernel.stop();
});
