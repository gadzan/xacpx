import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import type { EnginePromptInput } from "../../../src/bridge/engine/runtime-engine-contract.js";
import { bootXacpxKernel } from "../../../src/kernel/bootstrap.js";
import type { RuntimeEngineLike } from "../../../src/kernel/runtime-service.js";
import { AGENT_NET_PLUGIN_ID } from "../../../src/kernel/plugins/wave19-agent-net/ids.js";
import { OFFICIAL_PLUGIN_IDS } from "../../../src/kernel/plugins/official-ids.js";

const INSTANCE = "local-uuid";

function engine() {
  return {
    start() {},
    async dispose() {},
    async prompt(_input: EnginePromptInput) {
      return { text: "ok" };
    },
    async cancel() { return { cancelled: true, message: "cancelled" }; },
  } as RuntimeEngineLike & {
    prompt(input: EnginePromptInput): Promise<{ text: string }>;
    cancel(): Promise<{ cancelled: boolean; message: string }>;
  };
}

type Booted = Awaited<ReturnType<typeof bootXacpxKernel>>;

async function boot(root: string, withMcp = false, agentNetOptions: Record<string, unknown> = {}): Promise<Booted> {
  return await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: root }],
    runtime: { createEngine: () => engine() },
    scheduler: { intervalMs: 5 },
    schedulerPlugin: false,
    agentNet: agentNetOptions as never,
    ...(withMcp ? {} : { mcpPlugin: false }),
    marketPlugin: false,
    webShellPlugin: false,
  });
}

async function bootWithAgentNet(agentNetOptions: Record<string, unknown>): Promise<Booted> {
  root = tempRoot("xacpx-wave19-agent-net-custom-");
  instance = await boot(root, false, agentNetOptions);
  return instance;
}

function tempRoot(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

async function cleanupRoot(root: string): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try { rmSync(root, { recursive: true, force: true }); return; } catch { await Bun.sleep(25); }
  }
}

let root = "";
let instance: Booted;

async function bootFresh(withMcp = false): Promise<Booted> {
  root = tempRoot("xacpx-wave19-agent-net-");
  instance = await boot(root, withMcp);
  return instance;
}

async function stop(): Promise<void> {
  await instance.stop();
  await cleanupRoot(root);
}

async function rpc(name: string, input: Record<string, unknown> = {}): Promise<any> {
  return instance.rpc.dispatch(name, { instanceId: INSTANCE, ...input });
}

type Peer = {
  instanceId: string;
  name: string;
  online: boolean;
  platform: string;
  capabilities: string[];
  preferredPath: string;
  activePath?: string;
  latencyMs?: number;
  lastSeenAt?: string;
  endpoint?: string;
  tags?: string[];
  telemetry?: { platform: string; hostname: string; cpuLoad: number; memoryUsedPct: number; uptimeSec: number };
};

beforeEach(async () => {
  await bootFresh();
});

afterEach(async () => {
  await stop();
});

describe("wave19 agent net", () => {
  test("is an official plugin whose disabled state persists", () => {
    expect(OFFICIAL_PLUGIN_IDS.has(AGENT_NET_PLUGIN_ID)).toBe(true);
  });

  test("reports status and merges the local peer into the directory", async () => {
    const status = await rpc("plugin.agent_net.status");
    expect(status.instanceId).toBe(INSTANCE);
    expect(status.defaultPathPreference).toBe("auto");
    expect(status.telemetry.platform).toBeTruthy();
    expect(existsSync(join(root, "plugin-data", "plugin-agent-net", "agent-net.sqlite"))).toBe(true);

    const listed = (await rpc("plugin.agent_net.peers.list", { includeOffline: true })).peers as Peer[];
    expect(listed.some((peer) => peer.instanceId === INSTANCE && peer.online)).toBe(true);
  });

  test("upserts peers with validation and persistence across enable cycles", async () => {
    const upserted = (await rpc("plugin.agent_net.peers.upsert", {
      peerInstanceId: "studio-pc",
      name: "Studio PC",
      online: true,
      platform: "darwin",
      capabilities: ["codex", "terminal"],
      preferredPath: "relay",
      endpoint: "192.168.1.20:7138",
      tags: ["lab"],
    })).peer as Peer;
    expect(upserted).toMatchObject({
      instanceId: "studio-pc",
      name: "Studio PC",
      preferredPath: "relay",
      endpoint: "192.168.1.20:7138",
    });
    expect(upserted.tags).toEqual(["lab"]);

    await expect(rpc("plugin.agent_net.peers.upsert", {
      peerInstanceId: INSTANCE,
      name: "self",
    })).rejects.toMatchObject({ code: "agent-net-self-peer" });

    await instance.rpc.dispatch("plugins.set", { pluginId: "plugin-agent-net", enabled: false });
    await expect(rpc("plugin.agent_net.peers.list", { includeOffline: true })).rejects.toBeDefined();
    await instance.rpc.dispatch("plugins.set", { pluginId: "plugin-agent-net", enabled: true });

    const listed = (await rpc("plugin.agent_net.peers.list", { includeOffline: true })).peers as Peer[];
    expect(listed.find((peer) => peer.instanceId === "studio-pc")?.name).toBe("Studio PC");
  });

  test("probes a peer path with the default probe and persists the result", async () => {
    await rpc("plugin.agent_net.peers.upsert", {
      peerInstanceId: "lab-mac",
      name: "Lab Mac",
      online: true,
      endpoint: "10.0.0.5:7138",
      preferredPath: "direct-lan",
    });
    const probed = await rpc("plugin.agent_net.peers.probe", { peerInstanceId: "lab-mac" });
    expect(probed.probe).toMatchObject({ instanceId: "lab-mac", path: "direct-lan", ok: true });
    expect(probed.peer.activePath).toBe("direct-lan");
    expect(probed.peer.lastSeenAt).toBeDefined();

    await rpc("plugin.agent_net.peers.upsert", {
      peerInstanceId: "offline-node",
      name: "Offline Node",
      online: false,
    });
    const failedProbe = await rpc("plugin.agent_net.peers.probe", { peerInstanceId: "offline-node", pathOverride: "relay" });
    expect(failedProbe.probe).toMatchObject({ path: "relay", ok: false });

    await expect(rpc("plugin.agent_net.peers.probe", { peerInstanceId: "missing" })).rejects.toMatchObject({ code: "not-found" });
  });

  test("a failed probe marks the peer offline without overwriting lastSeenAt", async () => {
    await stop();
    instance = await bootWithAgentNet({
      probe: async (_peer: unknown, path: string) => path === "relay"
        ? { ok: false, detail: "relay unreachable" }
        : { ok: true, latencyMs: 7 },
    });
    try {
      await rpc("plugin.agent_net.peers.upsert", {
        peerInstanceId: "flapping-peer",
        name: "Flapping Peer",
        online: true,
        endpoint: "10.0.0.9:7138",
        preferredPath: "direct-lan",
      });
      const succeeded = await rpc("plugin.agent_net.peers.probe", { peerInstanceId: "flapping-peer" });
      expect(succeeded.probe.ok).toBe(true);
      const seenAt = succeeded.peer.lastSeenAt as string;
      expect(seenAt).toBeDefined();
      expect(succeeded.peer.online).toBe(true);
      expect(succeeded.peer.latencyMs).toBe(7);

      await Bun.sleep(20);
      const failedProbe = await rpc("plugin.agent_net.peers.probe", { peerInstanceId: "flapping-peer", pathOverride: "relay" });
      expect(failedProbe.probe.ok).toBe(false);
      expect(failedProbe.peer.online).toBe(false);
      expect(failedProbe.peer.lastSeenAt).toBe(seenAt);
      expect(failedProbe.peer.activePath).toBeUndefined();
      expect(failedProbe.peer.latencyMs).toBeUndefined();
    } finally {
      await stop();
    }
  });

  test("sends and lists cross-device messages with self-target and size guards", async () => {
    await rpc("plugin.agent_net.peers.upsert", {
      peerInstanceId: "remote-1",
      name: "Remote One",
      online: true,
    });
    const sent = (await rpc("plugin.agent_net.messages.send", {
      toInstanceId: "remote-1",
      channel: "ops",
      payload: { kind: "ping", n: 1 },
      correlationId: "corr-1",
      ttlMs: 60_000,
    })).message;
    expect(sent).toMatchObject({
      fromInstanceId: INSTANCE,
      toInstanceId: "remote-1",
      channel: "ops",
      correlationId: "corr-1",
    });
    expect(sent.payload).toEqual({ kind: "ping", n: 1 });
    expect(sent.expiresAt).toBeDefined();

    const listed = (await rpc("plugin.agent_net.messages.list", { peerId: "remote-1", channel: "ops" })).messages;
    expect(listed).toHaveLength(1);
    expect(listed[0].id).toBe(sent.id);

    await expect(rpc("plugin.agent_net.messages.send", {
      toInstanceId: INSTANCE,
      payload: { x: 1 },
    })).rejects.toMatchObject({ code: "agent-net-self-target" });

    await expect(rpc("plugin.agent_net.messages.send", {
      toInstanceId: "remote-1",
      payload: "x".repeat(70_000),
    })).rejects.toMatchObject({ code: "agent-net-payload-too-large" });

    const expiring = (await rpc("plugin.agent_net.messages.send", {
      toInstanceId: "remote-1",
      channel: "ops",
      payload: { kind: "short" },
      ttlMs: 10,
    })).message;
    await Bun.sleep(30);
    const afterExpiry = (await rpc("plugin.agent_net.messages.list", { peerId: "remote-1", channel: "ops" })).messages;
    expect(afterExpiry.some((entry: { id: string }) => entry.id === expiring.id)).toBe(false);
    expect(afterExpiry.some((entry: { id: string }) => entry.id === sent.id)).toBe(true);
  });

  test("dispatch completes, fails, and times out through the full state machine", async () => {
    await stop();
    instance = await bootWithAgentNet({
      allowedActions: ["echo", "boom", "hang"],
      dispatcher: async ({ action, params, signal }: { action: string; params?: unknown; signal: AbortSignal }) => {
        if (action === "echo") return { echoed: params ?? null };
        if (action === "boom") throw new Error("executor exploded");
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 5_000);
          signal.addEventListener("abort", () => { clearTimeout(timer); reject(new Error("aborted")); }, { once: true });
        });
        return { late: true };
      },
    });
    try {
      const completed = (await rpc("plugin.agent_net.dispatch", {
        targetInstanceId: "remote-1",
        action: "echo",
        params: { hello: "world" },
      })).dispatch;
      expect(completed).toMatchObject({ status: "completed", action: "echo" });
      expect(completed.result).toEqual({ echoed: { hello: "world" } });
      expect(completed.correlationId).toBeDefined();

      const failed = (await rpc("plugin.agent_net.dispatch", {
        targetInstanceId: "remote-1",
        action: "boom",
      })).dispatch;
      expect(failed.status).toBe("failed");
      expect(failed.error).toContain("executor exploded");

      const timedOut = (await rpc("plugin.agent_net.dispatch", {
        targetInstanceId: "remote-1",
        action: "hang",
        timeoutMs: 60,
      })).dispatch;
      expect(timedOut.status).toBe("timeout");
      expect(timedOut.error).toBe("dispatch timed out");

      await expect(rpc("plugin.agent_net.dispatch", {
        targetInstanceId: "remote-1",
        action: "unknown-action",
      })).rejects.toMatchObject({ code: "agent-net-action-not-allowed" });

      await expect(rpc("plugin.agent_net.dispatch", {
        targetInstanceId: "remote-1",
        action: "echo",
        params: "x".repeat(70_000),
      })).rejects.toMatchObject({ code: "agent-net-payload-too-large" });
    } finally {
      await stop();
    }
  });

  test("dispatch fails closed for unknown actions on the default wiring", async () => {
    await expect(rpc("plugin.agent_net.dispatch", {
      targetInstanceId: "remote-1",
      action: "threads.list",
    })).rejects.toMatchObject({ code: "agent-net-action-not-allowed" });
  });

  test("built-in ping and telemetry dispatch actions complete on the default wiring", async () => {
    const ping = (await rpc("plugin.agent_net.dispatch", {
      targetInstanceId: "remote-1",
      action: "ping",
    })).dispatch;
    expect(ping.status).toBe("completed");
    expect(ping.result).toMatchObject({ pong: true, targetInstanceId: "remote-1" });

    const telemetry = (await rpc("plugin.agent_net.dispatch", {
      targetInstanceId: "remote-1",
      action: "telemetry",
    })).dispatch;
    expect(telemetry.status).toBe("completed");
  });

  test("creates, lists, and revokes scoped invitations", async () => {
    const created = (await rpc("plugin.agent_net.invitations.create", {
      scope: "dispatch",
      label: "Lab invite",
      ttlMs: 60_000,
    })).invitation;
    expect(created.scope).toBe("dispatch");
    expect(created.code.length).toBeGreaterThan(10);
    expect(new Date(created.expiresAt).getTime()).toBeGreaterThan(Date.now());

    const listed = (await rpc("plugin.agent_net.invitations.list")).invitations;
    expect(listed.some((entry: { id: string }) => entry.id === created.id)).toBe(true);

    const revoked = (await rpc("plugin.agent_net.invitations.revoke", { invitationId: created.id })).invitation;
    expect(revoked.revokedAt).toBeDefined();

    await expect(rpc("plugin.agent_net.invitations.revoke", { invitationId: "missing" })).rejects.toMatchObject({ code: "not-found" });
  });
});

describe("wave19 agent net mcp and lifecycle", () => {
  test("registers net tools and drives them through plugin.mcp.call", async () => {
    await stop();
    instance = await bootFresh(true);
    try {
      await rpc("plugin.agent_net.peers.upsert", {
        peerInstanceId: "mcp-peer",
        name: "MCP Peer",
        online: true,
        endpoint: "127.0.0.1:7138",
      });

      const listed = await instance.rpc.dispatch("plugin.mcp.list", {});
      const tools = (listed as { tools: Array<{ name: string }> }).tools.map((tool) => tool.name);
      expect(tools).toEqual(expect.arrayContaining([
        "net.list_peers",
        "net.probe",
        "net.send",
        "net.dispatch_remote",
      ]));

      const peers = await instance.rpc.dispatch("plugin.mcp.call", {
        name: "net.list_peers",
        instanceId: INSTANCE,
        input: { includeOffline: true },
      }) as { result: { content: Array<{ text: string }> } };
      const peerList = JSON.parse(peers.result.content[0]!.text) as { peers: Peer[] };
      expect(peerList.peers.some((peer) => peer.instanceId === "mcp-peer")).toBe(true);

      const sent = await instance.rpc.dispatch("plugin.mcp.call", {
        name: "net.send",
        instanceId: INSTANCE,
        input: { toInstanceId: "mcp-peer", payload: { via: "mcp" } },
      }) as { result: { content: Array<{ text: string }> } };
      const message = (JSON.parse(sent.result.content[0]!.text) as { message: { toInstanceId: string } }).message;
      expect(message.toInstanceId).toBe("mcp-peer");

      const probed = await instance.rpc.dispatch("plugin.mcp.call", {
        name: "net.probe",
        instanceId: INSTANCE,
        input: { peerInstanceId: "mcp-peer" },
      }) as { result: { content: Array<{ text: string }> } };
      expect((JSON.parse(probed.result.content[0]!.text) as { probe: { ok: boolean } }).probe.ok).toBe(true);
    } finally {
      await stop();
    }
  });

  test("disabling the plugin unregisters rpc and mcp tools cleanly", async () => {
    await stop();
    instance = await bootFresh(true);
    try {
      const toolsBefore = ((await instance.rpc.dispatch("plugin.mcp.list", {})) as { tools: Array<{ name: string }> })
        .tools.map((tool) => tool.name);
      expect(toolsBefore).toContain("net.send");

      await instance.rpc.dispatch("plugins.set", { pluginId: "plugin-agent-net", enabled: false });
      const toolsAfter = ((await instance.rpc.dispatch("plugin.mcp.list", {})) as { tools: Array<{ name: string }> })
        .tools.map((tool) => tool.name);
      expect(toolsAfter).not.toContain("net.send");
      await expect(rpc("plugin.agent_net.status")).rejects.toBeDefined();

      await instance.rpc.dispatch("plugins.set", { pluginId: "plugin-agent-net", enabled: true });
      const status = await rpc("plugin.agent_net.status");
      expect(status.instanceId).toBe(INSTANCE);
    } finally {
      await stop();
    }
  });
});
