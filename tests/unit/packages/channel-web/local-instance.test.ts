import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startLocalWebServer, type LocalWebServer } from "../../../../packages/channel-web/src/server";
import type { WebChannelConfig } from "../../../../packages/channel-web/src/config";
import { createNoopAppLogger } from "../../../../src/logging/app-logger";
import { bootXacpxKernel, type BootedXacpxKernel } from "../../../../src/kernel/bootstrap";

const resources: Array<{ boot: BootedXacpxKernel; dir: string; server?: LocalWebServer }> = [];

afterEach(async () => {
  while (resources.length > 0) {
    const entry = resources.pop()!;
    await entry.server?.close();
    await entry.boot.stop();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        rmSync(entry.dir, { recursive: true, force: true });
        break;
      } catch {
        await Bun.sleep(25);
      }
    }
  }
});

test("paired channel-web exposes the kernel instance and accepts the local alias", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-web-instance-"));
  const kernel = await bootXacpxKernel({
    instanceId: "paired-uuid",
    stateDir: root,
    dbPath: join(root, "kernel.sqlite"),
    workspaces: [{ name: "ws", cwd: root }],
    marketPlugin: false,
    schedulerPlugin: false,
    mcpPlugin: false,
    webShellPlugin: false,
    channelBridge: { logger: createNoopAppLogger() },
  });
  resources.push({ boot: kernel, dir: root });

  const config: WebChannelConfig = {
    host: "127.0.0.1",
    port: 0,
    name: "Local machine",
    terminal: { enabled: false },
  };
  const server = await startLocalWebServer({
    config,
    port: 0,
    rpcGateway: kernel.rpcGateway,
    getInstanceId: () => kernel.getInstanceId(),
  });
  resources[resources.length - 1]!.server = server;
  const origin = `http://127.0.0.1:${server.port}`;

  try {
    const configResponse = await fetch(`${origin}/api/config`);
    expect(await configResponse.json()).toMatchObject({ defaultInstanceId: "paired-uuid" });

    const instancesResponse = await fetch(`${origin}/api/instances`);
    expect(await instancesResponse.json()).toEqual({
      instances: [{ id: "paired-uuid", name: "Local machine", online: true }],
    });

    const localAlias = await fetch(`${origin}/api/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "workspaces.list", input: { instanceId: "local" } }),
    });
    expect(await localAlias.json()).toMatchObject({
      ok: true,
      data: { workspaces: [{ name: "ws", cwd: root }] },
    });

    const realId = await fetch(`${origin}/api/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "workspaces.list", input: { instanceId: "paired-uuid" } }),
    });
    expect(await realId.json()).toMatchObject({
      ok: true,
      data: { workspaces: [{ name: "ws", cwd: root }] },
    });

    const discovered = await kernel.rpc.dispatch("remote.instances.list", { includeOffline: true }) as {
      instances: Array<{ instanceId: string; online: boolean; capabilities: string[] }>;
    };
    expect(discovered.instances).toHaveLength(1);
    expect(discovered.instances[0]).toMatchObject({ instanceId: "paired-uuid", online: true });
    expect(discovered.instances[0]!.capabilities).toContain("workspace:ws");

    const created = await kernel.rpc.dispatch("threads.create", {
      instanceId: "paired-uuid",
      kind: "direct",
      workspace: "ws",
      agent: "alpha",
      title: "Nested target thread",
    }) as { thread: { id: string } };
    const switched = await fetch(`${origin}/api/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "threads.switch.set",
        input: {
          instanceId: "paired-uuid",
          threadId: created.thread.id,
          target: { agent: "alpha", executionInstanceId: "local" },
        },
      }),
    });
    expect(await switched.json()).toMatchObject({
      ok: true,
      data: { thread: { switchTarget: { executionInstanceId: "paired-uuid" } } },
    });
  } finally {
    await server.close();
    resources[resources.length - 1]!.server = undefined;
  }
});

test("capabilities.terminal reflects actual kernel and web terminal availability", async () => {
  const rootDisabled = mkdtempSync(join(tmpdir(), "xacpx-web-term-off-"));
  const kernelDisabled = await bootXacpxKernel({
    instanceId: "term-off",
    stateDir: rootDisabled,
    dbPath: join(rootDisabled, "kernel.sqlite"),
    workspaces: [{ name: "ws", cwd: rootDisabled }],
    terminal: { enabled: false },
    marketPlugin: false,
    schedulerPlugin: false,
    mcpPlugin: false,
    webShellPlugin: false,
    channelBridge: { logger: createNoopAppLogger() },
  });
  resources.push({ boot: kernelDisabled, dir: rootDisabled });

  const serverDisabled = await startLocalWebServer({
    config: { host: "127.0.0.1", port: 0, name: "NoTerm", terminal: { enabled: true } },
    port: 0,
    rpcGateway: kernelDisabled.rpcGateway,
    getInstanceId: () => kernelDisabled.getInstanceId(),
    terminalEnabled: kernelDisabled.terminal.enabled,
  });
  resources[resources.length - 1]!.server = serverDisabled;

  expect(kernelDisabled.terminal.enabled).toBe(false);
  const cfgDisabled = await (await fetch(`http://127.0.0.1:${serverDisabled.port}/api/config`)).json() as {
    capabilities: { terminal: boolean };
  };
  expect(cfgDisabled.capabilities.terminal).toBe(false);
  const listDisabled = await kernelDisabled.rpc.dispatch("remote.instances.list", { includeOffline: true }) as {
    instances: Array<{ capabilities: string[] }>;
  };
  expect(listDisabled.instances[0]!.capabilities).not.toContain("terminal");

  const rootEnabled = mkdtempSync(join(tmpdir(), "xacpx-web-term-on-"));
  const kernelEnabled = await bootXacpxKernel({
    instanceId: "term-on",
    stateDir: rootEnabled,
    dbPath: join(rootEnabled, "kernel.sqlite"),
    workspaces: [{ name: "ws", cwd: rootEnabled }],
    terminal: { enabled: true },
    marketPlugin: false,
    schedulerPlugin: false,
    mcpPlugin: false,
    webShellPlugin: false,
    channelBridge: { logger: createNoopAppLogger() },
  });
  resources.push({ boot: kernelEnabled, dir: rootEnabled });

  const serverEnabled = await startLocalWebServer({
    config: { host: "127.0.0.1", port: 0, name: "WithTerm", terminal: { enabled: true } },
    port: 0,
    rpcGateway: kernelEnabled.rpcGateway,
    getInstanceId: () => kernelEnabled.getInstanceId(),
    terminalEnabled: kernelEnabled.terminal.enabled,
  });
  resources[resources.length - 1]!.server = serverEnabled;

  expect(kernelEnabled.terminal.enabled).toBe(true);
  const cfgEnabled = await (await fetch(`http://127.0.0.1:${serverEnabled.port}/api/config`)).json() as {
    capabilities: { terminal: boolean };
  };
  expect(cfgEnabled.capabilities.terminal).toBe(true);
  const listEnabled = await kernelEnabled.rpc.dispatch("remote.instances.list", { includeOffline: true }) as {
    instances: Array<{ capabilities: string[] }>;
  };
  expect(listEnabled.instances[0]!.capabilities).toContain("terminal");
});
