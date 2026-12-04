import { expect, mock, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildApp } from "../../src/main";
import { bootXacpxKernel, type BootedXacpxKernel } from "../../src/kernel/index";
import { MessageChannelRegistry } from "../../src/channels/channel-registry";
import type { ChannelStartInput } from "../../src/channels/types";

const fakeEngine = () => ({
  start: () => undefined,
  dispose: async () => undefined,
});

test("buildApp boots the kernel, serves core RPCs, and injects the gateway into channel start", async () => {
  const dir = await mkdtemp(join(tmpdir(), "xacpx-main-rpc-"));
  const configPath = join(dir, "config.json");
  const statePath = join(dir, "state.json");
  await writeFile(configPath, JSON.stringify({
    transport: { type: "acpx-bridge" },
    agents: { codex: { driver: "codex" } },
    workspaces: { backend: { cwd: dir } },
  }));

  let injected: ChannelStartInput["rpcGateway"];
  const registry = new MessageChannelRegistry([{
    id: "web",
    start: async (input: ChannelStartInput) => { injected = input.rpcGateway; },
    stop: async () => undefined,
  } as never]);

  let booted: BootedXacpxKernel | undefined;
  const app = await buildApp({ configPath, statePath }, {
    createRuntimeTransport: async () => ({
      ensureSession: async () => undefined,
      prompt: async () => ({ text: "ok" }),
      cancel: async () => ({ cancelled: true, message: "cancelled" }),
      hasSession: async () => true,
      listSessions: async () => [],
    }),
    channel: registry as never,
    bootKernel: async (options) => {
      booted = await bootXacpxKernel({
        ...options,
        dbPath: ":memory:",
        runtime: { createEngine: fakeEngine },
      });
      return booted;
    },
  });

  try {
    expect(app.kernel).toBe(booted);
    expect(app.kernel!.rpcGateway).toBe(booted!.rpcGateway);

    const rpc = async (name: string, input: unknown) =>
      await app.kernel!.rpcGateway.handle({ name, input });
    expect(await rpc("plugins.list", {})).toMatchObject({ ok: true });
    expect(await rpc("runtime.health.get", { instanceId: "local" })).toMatchObject({
      ok: true,
      data: { status: { instanceId: "local", online: true } },
    });
    expect(await rpc("threads.list", { instanceId: "local" })).toMatchObject({ ok: true });
    expect(await rpc("threads.create", { instanceId: "local", kind: "direct", title: "wired" }))
      .toMatchObject({ ok: true, data: { thread: { title: "wired" } } });

    await registry.startAll({
      agent: { chat: async () => ({ text: "" }) },
      abortSignal: new AbortController().signal,
      logger: app.logger,
    });
    expect(injected).toBe(app.kernel!.rpcGateway);

    const throughChannel = await injected!.handle({ name: "plugins.list", input: {} });
    expect(throughChannel).toMatchObject({ ok: true });
  } finally {
    await app.dispose();
    // Idempotent shutdown: a second stop must not throw or re-open SQLite.
    await app.kernel!.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("the booted kernel takes the paired relay instance id and dispose stops it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "xacpx-main-rpc-relay-"));
  const configPath = join(dir, "config.json");
  const statePath = join(dir, "state.json");
  await writeFile(configPath, JSON.stringify({
    transport: { type: "acpx-bridge" },
    agents: { codex: { driver: "codex" } },
    workspaces: {},
  }));
  await mkdir(join(dir, "relay"), { recursive: true });
  await writeFile(join(dir, "relay", "credential.json"), JSON.stringify({
    instanceId: "inst_paired",
    credential: "c",
    relayUrl: "wss://relay.example",
  }));

  let instanceId: string | undefined;
  const stop = mock(async () => undefined);
  const app = await buildApp({ configPath, statePath }, {
    createRuntimeTransport: async () => ({
      ensureSession: async () => undefined,
      prompt: async () => ({ text: "ok" }),
      cancel: async () => ({ cancelled: true, message: "cancelled" }),
      hasSession: async () => true,
      listSessions: async () => [],
    }),
    channel: new MessageChannelRegistry([]) as never,
    bootKernel: async (options) => {
      instanceId = options.instanceId;
      return {
        rpcGateway: { handle: async () => ({ ok: true, data: {} }), subscribe: () => () => undefined },
        stop,
      } as unknown as BootedXacpxKernel;
    },
  });

  try {
    expect(instanceId).toBe("inst_paired");
    await app.dispose();
    expect(stop).toHaveBeenCalledTimes(1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
