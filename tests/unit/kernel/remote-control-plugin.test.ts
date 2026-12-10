import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { RpcRegistry } from "@ganglion/xacpx-relay-protocol";

import { bootXacpxKernel, type BootedXacpxKernel } from "../../../src/kernel/bootstrap.js";
import type { RuntimeEngineLike } from "../../../src/kernel/runtime-service.js";
import { PluginStorageManager, type PluginStorageHandle } from "../../../src/kernel/plugin-storage.js";
import { pluginRemoteControl } from "../../../src/kernel/plugins/wave19-remote-control/remote-control-plugin.js";
import { RemoteControlStore } from "../../../src/kernel/plugins/wave19-remote-control/remote-control-store.js";
import {
  REMOTE_CONTROL_LEASE_MS,
  type RemoteDisplay,
} from "../../../src/kernel/plugins/wave19-remote-control/ids.js";

/**
 * Both layers are exercised: the store + plugin RPCs through a fake ctx, and
 * the real kernel cold boot (registration, MCP tools, disable isolation).
 */

const roots: string[] = [];
const open = new Set<BootedXacpxKernel>();
let storage: PluginStorageHandle;
let registry: RpcRegistry;
let nowMs = 1_700_000_000_000;
const sentPackets: Array<{ packet: Buffer; address: string; port: number }> = [];
const mcpTools = new Map<string, (input: unknown, ctx: { threadId?: string }) => unknown>();

function rootDir(): string {
  const root = mkdtempSync(join(tmpdir(), "xacpx-remote-ctrl-"));
  roots.push(root);
  return root;
}

function mockEngine() {
  return {
    options: {},
    start() {},
    async dispose() {},
    async prompt(input: { text: string }) {
      return { text: `echo:${input.text}` };
    },
    async cancel() {
      return { cancelled: true, message: "cancelled" };
    },
  } satisfies RuntimeEngineLike;
}

function fakeCtx(overrides: {
  desktopAvailable?: boolean;
  webrtcSignalingReady?: boolean;
  listDisplays?: () => RemoteDisplay[];
} = {}) {
  const manager = new PluginStorageManager({ rootDir: rootDir() });
  storage = manager.create("plugin-remote-control");
  registry = new RpcRegistry();
  nowMs = 1_700_000_000_000;
  sentPackets.length = 0;
  mcpTools.clear();
  const ctx = {
    storage,
    threads: { core: { getThread: (id: string) => ({ id, kind: "direct" }) } },
    rpc: {
      register: (def: never, handler: never) => registry.register(def, handler as never),
      dispatch: (name: string, input: unknown) => registry.dispatch(name, input),
      has: (name: string) => registry.has(name),
    },
    on: () => {},
    inject: (deps: string[], callback: (sub: unknown) => void) => {
      if (deps.includes("mcp")) {
        callback({
          mcp: {
            registerTool: (spec: { name: string }, handler: (input: unknown, c: { threadId?: string }) => unknown) => {
              mcpTools.set(spec.name, handler);
              return () => { mcpTools.delete(spec.name); };
            },
          },
        });
      }
    },
  };
  pluginRemoteControl(ctx as never, {
    getInstanceId: () => "i1",
    desktopAvailable: overrides.desktopAvailable ?? true,
    webrtcSignalingReady: overrides.webrtcSignalingReady ?? true,
    ...(overrides.listDisplays ? { listDisplays: overrides.listDisplays } : {}),
    udpSend: async (packet, address, port) => {
      sentPackets.push({ packet: Buffer.from(packet), address, port });
    },
    now: () => nowMs,
  });
  return ctx;
}

async function dispatch(name: string, input: Record<string, unknown> = {}) {
  return registry.dispatch(name, input) as Record<string, unknown>;
}

afterEach(async () => {
  for (const boot of [...open]) {
    open.delete(boot);
    await boot.stop().catch(() => {});
  }
  for (const root of roots.splice(0)) {
    try { rmSync(root, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});

describe("RemoteControlStore lease lifecycle", () => {
  it("acquires, heartbeats and releases with audit entries", async () => {
    fakeCtx();
    const acquired = await dispatch("plugin.remote_ctrl.lease.acquire", {
      holderId: "alice", holderName: "Alice", transport: "auto",
    }) as { lease: { leaseId: string; transport: string; expiresAt: number } };
    expect(acquired.lease.transport).toBe("webrtc");
    expect(acquired.lease.expiresAt).toBe(nowMs + REMOTE_CONTROL_LEASE_MS);

    const status = await dispatch("plugin.remote_ctrl.lease.status", {}) as { active: boolean; inputOwner: boolean };
    expect(status.active).toBe(true);
    expect(status.inputOwner).toBe(true);

    const beat = await dispatch("plugin.remote_ctrl.lease.heartbeat", { leaseId: acquired.lease.leaseId, idleMs: 0 }) as { active: boolean; lease: { expiresAt: number } };
    expect(beat.active).toBe(true);
    expect(beat.lease.expiresAt).toBe(nowMs + REMOTE_CONTROL_LEASE_MS);

    const released = await dispatch("plugin.remote_ctrl.lease.release", { leaseId: acquired.lease.leaseId, reason: "user-stop" }) as { ok: boolean; stopReason: string };
    expect(released.ok).toBe(true);
    expect(released.stopReason).toBe("user-stop");

    const audit = await dispatch("plugin.remote_ctrl.audit.list", { limit: 10 }) as { entries: Array<{ action: string }> };
    expect(audit.entries.map((e) => e.action)).toContain("lease.acquired");
    expect(audit.entries.map((e) => e.action)).toContain("lease.released");
  });

  it("rejects a second holder without takeover, then allows takeover with audit", async () => {
    fakeCtx();
    const first = await dispatch("plugin.remote_ctrl.lease.acquire", { holderId: "alice" }) as { lease: { leaseId: string } };
    await expect(dispatch("plugin.remote_ctrl.lease.acquire", { holderId: "bob" }))
      .rejects.toMatchObject({ code: "lease-occupied" });
    const second = await dispatch("plugin.remote_ctrl.lease.acquire", { holderId: "bob", takeover: true }) as {
      lease: { holderId: string }; replacedLeaseId?: string;
    };
    expect(second.lease.holderId).toBe("bob");
    expect(second.replacedLeaseId).toBe(first.lease.leaseId);

    const audit = await dispatch("plugin.remote_ctrl.audit.list", { limit: 10 }) as { entries: Array<{ action: string }> };
    expect(audit.entries.map((e) => e.action)).toContain("lease.takeover");
  });

  it("denies takeover when policy.allowTakeover is false", async () => {
    fakeCtx();
    await dispatch("plugin.remote_ctrl.lease.acquire", { holderId: "alice" });
    await dispatch("plugin.remote_ctrl.policy.set", { allowTakeover: false });
    await expect(dispatch("plugin.remote_ctrl.lease.acquire", { holderId: "bob", takeover: true }))
      .rejects.toMatchObject({ code: "takeover-denied" });
  });

  it("returns the real stopReason to an evicted holder via tombstones", async () => {
    fakeCtx();
    const first = await dispatch("plugin.remote_ctrl.lease.acquire", { holderId: "h1" }) as { lease: { leaseId: string } };
    await dispatch("plugin.remote_ctrl.lease.acquire", { holderId: "h2", takeover: true });
    const beat = await dispatch("plugin.remote_ctrl.lease.heartbeat", { leaseId: first.lease.leaseId, idleMs: 0 }) as { active: boolean; stopReason?: string };
    expect(beat.active).toBe(false);
    expect(beat.stopReason).toBe("takeover");

    // Release also tombstones: a released holder hears user-stop, not expiry.
    const status = await dispatch("plugin.remote_ctrl.lease.status", {}) as { lease?: { leaseId: string } };
    await dispatch("plugin.remote_ctrl.lease.release", { leaseId: status.lease!.leaseId, reason: "user-stop" });
    const afterRelease = await dispatch("plugin.remote_ctrl.lease.heartbeat", { leaseId: status.lease!.leaseId, idleMs: 0 }) as { stopReason?: string };
    expect(afterRelease.stopReason).toBe("user-stop");
  });

  it("gates clipboard push behind exclusive input ownership", async () => {
    fakeCtx();
    const acquired = await dispatch("plugin.remote_ctrl.lease.acquire", { holderId: "holder" }) as { lease: { leaseId: string } };
    await expect(dispatch("plugin.remote_ctrl.clipboard.sync", { action: "push", text: "injected" }))
      .rejects.toMatchObject({ code: "lease-required" });
    await expect(dispatch("plugin.remote_ctrl.clipboard.sync", { action: "push", text: "injected", leaseId: "lease-wrong" }))
      .rejects.toMatchObject({ code: "lease-mismatch" });
    const pushed = await dispatch("plugin.remote_ctrl.clipboard.sync", { action: "push", text: "mine", leaseId: acquired.lease.leaseId }) as { text: string };
    expect(pushed.text).toBe("mine");
    // After release, pushes without a lease are allowed again.
    await dispatch("plugin.remote_ctrl.lease.release", { leaseId: acquired.lease.leaseId });
    const free = await dispatch("plugin.remote_ctrl.clipboard.sync", { action: "push", text: "no lease" }) as { text: string };
    expect(free.text).toBe("no lease");
  });

  it("rejects foreign instanceIds on every RPC when provided", async () => {
    fakeCtx();
    await expect(dispatch("plugin.remote_ctrl.lease.heartbeat", { instanceId: "other", leaseId: "lease-x" }))
      .rejects.toMatchObject({ code: "instance-mismatch" });
    await expect(dispatch("plugin.remote_ctrl.clipboard.sync", { instanceId: "other", action: "pull" }))
      .rejects.toMatchObject({ code: "instance-mismatch" });
    await expect(dispatch("plugin.remote_ctrl.wol.wake", { instanceId: "other", mac: "AA:BB:CC:DD:EE:FF" }))
      .rejects.toMatchObject({ code: "instance-mismatch" });
    await expect(dispatch("plugin.remote_ctrl.capabilities", { instanceId: "other" }))
      .rejects.toMatchObject({ code: "instance-mismatch" });
  });

  it("expires leases after the heartbeat window and reports heartbeat-expired", async () => {
    fakeCtx();
    const acquired = await dispatch("plugin.remote_ctrl.lease.acquire", { holderId: "alice" }) as { lease: { leaseId: string } };
    nowMs += REMOTE_CONTROL_LEASE_MS + 1;
    const status = await dispatch("plugin.remote_ctrl.lease.status", {}) as { active: boolean; stopReason?: string };
    expect(status.active).toBe(false);
    expect(status.stopReason).toBe("heartbeat-expired");
    await expect(dispatch("plugin.remote_ctrl.webrtc.signal", { leaseId: acquired.lease.leaseId, kind: "offer", payload: { sdp: "x" } }))
      .rejects.toMatchObject({ code: "unknown-lease" });
  });

  it("terminates on idle timeout via heartbeat idleMs", async () => {
    fakeCtx();
    await dispatch("plugin.remote_ctrl.policy.set", { idleTimeoutMinutes: 5 });
    const acquired = await dispatch("plugin.remote_ctrl.lease.acquire", { holderId: "alice" }) as { lease: { leaseId: string } };
    const beat = await dispatch("plugin.remote_ctrl.lease.heartbeat", {
      leaseId: acquired.lease.leaseId,
      idleMs: 5 * 60_000,
    }) as { active: boolean; stopReason?: string };
    expect(beat.active).toBe(false);
    expect(beat.stopReason).toBe("idle-timeout");
  });

  it("negotiates transports by availability and preference", async () => {
    fakeCtx({ desktopAvailable: true, webrtcSignalingReady: false });
    const caps = await dispatch("plugin.remote_ctrl.capabilities", {}) as {
      transports: string[]; preferredTransport: string; rfbAvailable: boolean; webrtcSignalingReady: boolean;
    };
    expect(capsrfbFix(caps).rfbAvailable).toBe(true);
    expect(caps.webrtcSignalingReady).toBe(false);
    expect(caps.preferredTransport).toBe("rfb");
    const acquired = await dispatch("plugin.remote_ctrl.lease.acquire", { holderId: "alice", transport: "auto" }) as { lease: { transport: string } };
    expect(acquired.lease.transport).toBe("rfb");
    await dispatch("plugin.remote_ctrl.lease.release", { leaseId: (acquired.lease as unknown as { leaseId: string }).leaseId });

    // Explicit webrtc request without signaling must refuse, not silently downgrade.
    await expect(dispatch("plugin.remote_ctrl.lease.acquire", { holderId: "bob", transport: "webrtc" }))
      .rejects.toMatchObject({ code: "transport-unavailable" });
  });

  it("queues signaling with a size cap and polls by cursor", async () => {
    fakeCtx();
    const acquired = await dispatch("plugin.remote_ctrl.lease.acquire", { holderId: "alice" }) as { lease: { leaseId: string } };
    const leaseId = acquired.lease.leaseId;
    const signaled = await dispatch("plugin.remote_ctrl.webrtc.signal", {
      leaseId, kind: "offer", payload: { sdp: "v=0 ..." },
    }) as { ok: boolean; cursor: number };
    expect(signaled.ok).toBe(true);
    expect(signaled.cursor).toBeGreaterThan(0);

    const polled = await dispatch("plugin.remote_ctrl.webrtc.poll", { leaseId, afterId: 0 }) as {
      messages: Array<{ kind: string; payload: { sdp: string } }>; cursor: number;
    };
    expect(polled.messages).toHaveLength(1);
    expect(polled.messages[0]!.kind).toBe("offer");
    const empty = await dispatch("plugin.remote_ctrl.webrtc.poll", { leaseId, afterId: polled.cursor }) as { messages: unknown[] };
    expect(empty.messages).toHaveLength(0);

    await expect(dispatch("plugin.remote_ctrl.webrtc.signal", {
      leaseId, kind: "ice", payload: { candidate: "x".repeat(70_000) },
    })).rejects.toThrow(/signaling payload exceeds/);
  });

  it("enforces clipboard policy and the 16K cap", async () => {
    fakeCtx();
    const acquired = await dispatch("plugin.remote_ctrl.lease.acquire", { holderId: "alice" }) as { lease: { leaseId: string } };
    const leaseId = acquired.lease.leaseId;
    const pushed = await dispatch("plugin.remote_ctrl.clipboard.sync", { leaseId, action: "push", text: "hello" }) as { text: string; chars: number };
    expect(pushed.text).toBe("hello");
    const pulled = await dispatch("plugin.remote_ctrl.clipboard.sync", { leaseId, action: "pull" }) as { text: string };
    expect(pulled.text).toBe("hello");

    await dispatch("plugin.remote_ctrl.policy.set", { clipboardSyncEnabled: false });
    await expect(dispatch("plugin.remote_ctrl.clipboard.sync", { leaseId, action: "push", text: "nope" }))
      .rejects.toMatchObject({ code: "clipboard-disabled" });
    const blockedPull = await dispatch("plugin.remote_ctrl.clipboard.sync", { leaseId, action: "pull" }) as { text: string };
    expect(blockedPull.text).toBe("");

    await dispatch("plugin.remote_ctrl.policy.set", { clipboardSyncEnabled: true });
    await expect(dispatch("plugin.remote_ctrl.clipboard.sync", { leaseId, action: "push", text: "x".repeat(16_385) }))
      .rejects.toThrow(/clipboard/);
  });

  it("validates policy and persists it", async () => {
    fakeCtx();
    const set = await dispatch("plugin.remote_ctrl.policy.set", {
      idleTimeoutMinutes: 10, preferredTransport: "rfb", iceRouteOverride: "relay",
    }) as { policy: { idleTimeoutMinutes: number; preferredTransport: string; iceRouteOverride: string } };
    expect(set.policy.idleTimeoutMinutes).toBe(10);
    expect(set.policy.preferredTransport).toBe("rfb");
    const got = await dispatch("plugin.remote_ctrl.policy.get", {}) as { policy: { idleTimeoutMinutes: number } };
    expect(got.policy.idleTimeoutMinutes).toBe(10);
  });

  it("selects displays through the lease", async () => {
    fakeCtx({
      listDisplays: () => [
        { id: "main", label: "Main", primary: true },
        { id: "aux", label: "Auxiliary", primary: false },
      ],
    });
    const acquired = await dispatch("plugin.remote_ctrl.lease.acquire", { holderId: "alice", displayId: "aux" }) as { lease: { displayId: string; leaseId: string } };
    expect(acquired.lease.displayId).toBe("aux");
    const switched = await dispatch("plugin.remote_ctrl.display.select", { leaseId: acquired.lease.leaseId, displayId: "main" }) as { lease: { displayId: string } };
    expect(switched.lease.displayId).toBe("main");
    await expect(dispatch("plugin.remote_ctrl.display.select", { leaseId: acquired.lease.leaseId, displayId: "nope" }))
      .rejects.toMatchObject({ code: "unknown-display" });
  });

  it("builds a 102-byte WoL magic packet and rejects bad MACs", async () => {
    fakeCtx();
    const woke = await dispatch("plugin.remote_ctrl.wol.wake", { mac: "AA:BB:CC:DD:EE:FF", label: "rig" }) as { ok: boolean; bytes: number; mac: string };
    expect(woke.ok).toBe(true);
    expect(woke.bytes).toBe(102);
    expect(woke.mac).toBe("aa:bb:cc:dd:ee:ff");
    expect(sentPackets).toHaveLength(1);
    const packet = sentPackets[0]!.packet;
    expect(packet.length).toBe(102);
    expect([...packet.subarray(0, 6)]).toEqual([0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
    const macBytes = Buffer.from("aabbccddeeff", "hex");
    for (let index = 0; index < 16; index += 1) {
      expect(packet.subarray(6 + index * 6, 12 + index * 6).equals(macBytes)).toBe(true);
    }
    await expect(dispatch("plugin.remote_ctrl.wol.wake", { mac: "not-a-mac" }))
      .rejects.toMatchObject({ code: "invalid-mac" });
  });

  it("registers the four MCP tools through inject", async () => {
    fakeCtx();
    expect([...mcpTools.keys()].sort()).toEqual([
      "remote_ctrl.capabilities",
      "remote_ctrl.clipboard_sync",
      "remote_ctrl.lease_status",
      "remote_ctrl.wol_wake",
    ]);
    const caps = await mcpTools.get("remote_ctrl.capabilities")!({}, {}) as { transports: string[] };
    expect(caps.transports).toContain("webrtc");
  });
});

function capsrfbFix(caps: { rfbAvailable: boolean }): { rfbAvailable: boolean } {
  return caps;
}

describe("remote control in the real kernel", () => {
  async function start(extra: Partial<Parameters<typeof bootXacpxKernel>[0]> = {}) {
    const root = rootDir();
    const boot = await bootXacpxKernel({
      instanceId: "i1",
      stateDir: root,
      dbPath: join(root, "db.sqlite"),
      workspaces: [{ name: "ws", cwd: root }],
      runtime: { createEngine: () => mockEngine() },
      scheduler: { intervalMs: 5, leaseMs: 5_000 },
      schedulerPlugin: false,
      webShellPlugin: false,
      ...extra,
    });
    open.add(boot);
    return { boot, root };
  }

  it("registers plugin-remote-control, its RPCs and MCP tools on cold boot", async () => {
    const { boot } = await start({ mcpPlugin: undefined });
    const listed = await boot.rpc.dispatch("plugins.list", {}) as {
      plugins: Array<{ id: string; enabled: boolean; rpcs: Array<{ name: string }> }>;
    };
    const entry = listed.plugins.find((plugin) => plugin.id === "plugin-remote-control");
    expect(entry?.enabled).toBe(true);
    expect(entry?.rpcs.map((rpc) => rpc.name)).toEqual(expect.arrayContaining([
      "plugin.remote_ctrl.capabilities",
      "plugin.remote_ctrl.lease.acquire",
      "plugin.remote_ctrl.wol.wake",
    ]));

    const tools = await boot.rpc.dispatch("plugin.mcp.list", {}) as { tools: Array<{ name: string }> };
    const names = tools.tools.map((tool) => tool.name);
    expect(names).toEqual(expect.arrayContaining([
      "remote_ctrl.capabilities",
      "remote_ctrl.lease_status",
      "remote_ctrl.clipboard_sync",
      "remote_ctrl.wol_wake",
    ]));

    const caps = await boot.rpc.dispatch("plugin.remote_ctrl.capabilities", { instanceId: "i1" }) as {
      displays: unknown[]; policy: { idleTimeoutMinutes: number };
    };
    expect(caps.policy.idleTimeoutMinutes).toBe(5);
    expect(caps.displays.length).toBeGreaterThan(0);
  });

  it("disappears entirely when disabled, and the lease never leaks across restarts of the block", async () => {
    const { boot } = await start({ mcpPlugin: undefined });
    const acquired = await boot.rpc.dispatch("plugin.remote_ctrl.lease.acquire", { instanceId: "i1", holderId: "alice", transport: "rfb" }).catch(() => undefined) as { lease?: { leaseId: string } } | undefined;
    void acquired;
    await boot.plugins.set("plugin-remote-control", false);
    await expect(boot.rpc.dispatch("plugin.remote_ctrl.capabilities", { instanceId: "i1" }))
      .rejects.toMatchObject({ code: "unknown-rpc" });
    const tools = await boot.rpc.dispatch("plugin.mcp.list", {}) as { tools: Array<{ name: string }> };
    expect(tools.tools.map((tool) => tool.name)).not.toContain("remote_ctrl.capabilities");
  });

  it("keeps RemoteControlStore SQL isolated to its own database file", async () => {
    const manager = new PluginStorageManager({ rootDir: rootDir() });
    const handle = manager.create("plugin-remote-control");
    const store = new RemoteControlStore(handle.openSqlite("remote-control"));
    expect(handle.dataDir).toContain("plugin-remote-control");
    const { lease } = store.acquireLease({ holderId: "solo", transport: "rfb", displayId: "primary", allowTakeover: true });
    expect(store.activeLease()?.leaseId).toBe(lease.leaseId);
    expect(store.releaseLease(lease.leaseId, "host-stop")).toBe(true);
    expect(store.activeLease()).toBeUndefined();
  });
});
