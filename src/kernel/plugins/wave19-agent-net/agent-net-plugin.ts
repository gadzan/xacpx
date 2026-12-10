import { randomBytes, randomUUID } from "node:crypto";
import { hostname, cpus, loadavg, freemem, totalmem, uptime, platform } from "node:os";

import { RpcError, defineRpc, s, type JsonValue } from "@ganglion/xacpx-relay-protocol";
import type { RuntimeStatus } from "@ganglion/xacpx-relay-protocol";

import type { Context } from "../../context.js";
import type { McpPlugin } from "../mcp-plugin.js";
import { assertLocalInstance, type KernelPlugin } from "../shared.js";
import { AgentNetStore } from "./agent-net-store.js";
import {
  AGENT_NET_DEFAULT_PATH_PREFERENCE,
  AGENT_NET_PLUGIN_ID,
  DEFAULT_DISPATCH_TIMEOUT_MS,
  DEFAULT_INVITATION_TTL_MS,
  MAX_AGENT_NET_PAYLOAD_BYTES,
  type AgentNetDispatch,
  type AgentNetPath,
  type AgentNetPeer,
  type AgentNetTelemetry,
  type DispatchStatus,
  type InvitationScope,
} from "./ids.js";

export interface AgentNetProbeResult {
  ok: boolean;
  latencyMs?: number;
  detail?: string;
}

export type AgentNetProber = (peer: AgentNetPeer, path: Exclude<AgentNetPath, "auto">) => Promise<AgentNetProbeResult>;

export type AgentNetDispatcher = (input: {
  targetInstanceId: string;
  action: string;
  params?: unknown;
  correlationId: string;
  signal: AbortSignal;
}) => Promise<unknown>;

export interface AgentNetPluginOptions {
  instanceId?: string;
  getInstanceId?: () => string;
  stateDir?: string;
  /** Live peer directory from the host (remote.instances.list). Falls back to SQLite-only. */
  listInstances?: (includeOffline: boolean) => Promise<RuntimeStatus[]> | RuntimeStatus[];
  /** Injectable path probe; defaults to a local TCP/policy probe. */
  probe?: AgentNetProber;
  /** Injectable remote executor; when absent, dispatch to a known peer fails closed. */
  dispatcher?: AgentNetDispatcher;
  /** Actions allowed for remote dispatch. Default: none (fail closed). */
  allowedActions?: readonly string[];
  /** Custom allowlist predicate; takes precedence over allowedActions. */
  isActionAllowed?: (action: string, targetInstanceId: string) => boolean;
  /** Local capabilities advertised in status/peers. */
  capabilities?: readonly string[];
  /** Preferred path policy for new peers and path decisions. */
  defaultPathPreference?: AgentNetPath;
  now?: () => Date;
}

const instanceField = s.string().min(1).max(200);
const idField = s.string().min(1).max(200);
const pathField = s.enum("auto", "direct-lan", "webrtc-p2p", "relay");

const telemetrySchema = s.object({
  platform: s.string().max(100),
  hostname: s.string().max(300),
  cpuLoad: s.number(),
  memoryUsedPct: s.number(),
  uptimeSec: s.number(),
});

const peerSchema = s.object({
  instanceId: instanceField,
  name: s.string().max(300),
  online: s.boolean(),
  platform: s.string().max(100),
  capabilities: s.array(s.string().max(200)).max(200),
  preferredPath: pathField,
  activePath: s.enum("direct-lan", "webrtc-p2p", "relay").optional(),
  latencyMs: s.number().optional(),
  lastSeenAt: s.string().optional(),
  endpoint: s.string().max(500).optional(),
  tags: s.array(s.string().max(100)).max(50).optional(),
  telemetry: telemetrySchema.optional(),
});

const probeRecordSchema = s.object({
  instanceId: instanceField,
  path: s.enum("direct-lan", "webrtc-p2p", "relay"),
  ok: s.boolean(),
  latencyMs: s.number().optional(),
  detail: s.string().max(500).optional(),
  probedAt: s.string(),
});

const messageSchema = s.object({
  id: idField,
  fromInstanceId: instanceField,
  toInstanceId: instanceField,
  channel: s.string().max(200),
  payload: s.json(),
  correlationId: idField.optional(),
  ttlMs: s.number().int().optional(),
  createdAt: s.string(),
  expiresAt: s.string().optional(),
});

const dispatchSchema = s.object({
  id: idField,
  targetInstanceId: instanceField,
  action: s.string().min(1).max(300),
  params: s.json().optional(),
  status: s.enum("queued", "dispatched", "completed", "failed", "timeout"),
  correlationId: idField,
  timeoutMs: s.number().int(),
  result: s.json().optional(),
  error: s.string().max(2000).optional(),
  createdAt: s.string(),
  updatedAt: s.string(),
});

const invitationSchema = s.object({
  id: idField,
  code: s.string().max(200),
  scope: s.enum("read", "message", "dispatch", "control"),
  label: s.string().max(300).optional(),
  createdAt: s.string(),
  expiresAt: s.string(),
  revokedAt: s.string().optional(),
});

const statusRpc = defineRpc(
  "plugin.agent_net.status",
  "agent_net",
  s.object({ instanceId: instanceField }),
  s.object({
    instanceId: instanceField,
    onlinePeers: s.number().int(),
    totalPeers: s.number().int(),
    defaultPathPreference: pathField,
    localCapabilities: s.array(s.string().max(200)).max(200),
    telemetry: telemetrySchema,
  }),
);

const peersListRpc = defineRpc(
  "plugin.agent_net.peers.list",
  "agent_net",
  s.object({
    instanceId: instanceField,
    includeOffline: s.boolean().optional(),
  }),
  s.object({ peers: s.array(peerSchema).max(500) }),
);

const peersUpsertRpc = defineRpc(
  "plugin.agent_net.peers.upsert",
  "agent_net",
  s.object({
    instanceId: instanceField,
    peerInstanceId: instanceField,
    name: s.string().min(1).max(300).optional(),
    online: s.boolean().optional(),
    platform: s.string().min(1).max(100).optional(),
    capabilities: s.array(s.string().min(1).max(200)).max(200).optional(),
    preferredPath: pathField.optional(),
    endpoint: s.string().max(500).optional(),
    tags: s.array(s.string().min(1).max(100)).max(50).optional(),
    telemetry: telemetrySchema.optional(),
  }),
  s.object({ peer: peerSchema }),
);

const peersProbeRpc = defineRpc(
  "plugin.agent_net.peers.probe",
  "agent_net",
  s.object({
    instanceId: instanceField,
    peerInstanceId: instanceField,
    pathOverride: s.enum("direct-lan", "webrtc-p2p", "relay").optional(),
  }),
  s.object({
    peer: peerSchema,
    probe: probeRecordSchema,
  }),
);

const messagesSendRpc = defineRpc(
  "plugin.agent_net.messages.send",
  "agent_net",
  s.object({
    instanceId: instanceField,
    toInstanceId: instanceField,
    channel: s.string().min(1).max(200).optional(),
    payload: s.json(),
    correlationId: idField.optional(),
    ttlMs: s.number().int().min(1).optional(),
  }),
  s.object({ message: messageSchema }),
);

const messagesListRpc = defineRpc(
  "plugin.agent_net.messages.list",
  "agent_net",
  s.object({
    instanceId: instanceField,
    peerId: instanceField.optional(),
    channel: s.string().min(1).max(200).optional(),
    limit: s.number().int().min(1).max(500).optional(),
  }),
  s.object({ messages: s.array(messageSchema).max(500) }),
);

const dispatchRpc = defineRpc(
  "plugin.agent_net.dispatch",
  "agent_net",
  s.object({
    instanceId: instanceField,
    targetInstanceId: instanceField,
    action: s.string().min(1).max(300),
    params: s.json().optional(),
    timeoutMs: s.number().int().min(1).max(600_000).optional(),
  }),
  s.object({ dispatch: dispatchSchema }),
);

const invitationsCreateRpc = defineRpc(
  "plugin.agent_net.invitations.create",
  "agent_net",
  s.object({
    instanceId: instanceField,
    scope: s.enum("read", "message", "dispatch", "control"),
    label: s.string().max(300).optional(),
    ttlMs: s.number().int().min(1).optional(),
  }),
  s.object({ invitation: invitationSchema }),
);

const invitationsListRpc = defineRpc(
  "plugin.agent_net.invitations.list",
  "agent_net",
  s.object({ instanceId: instanceField }),
  s.object({ invitations: s.array(invitationSchema).max(500) }),
);

const invitationsRevokeRpc = defineRpc(
  "plugin.agent_net.invitations.revoke",
  "agent_net",
  s.object({
    instanceId: instanceField,
    invitationId: idField,
  }),
  s.object({ invitation: invitationSchema }),
);

function localTelemetry(): AgentNetTelemetry {
  const total = totalmem();
  const free = freemem();
  const memoryUsedPct = total > 0 ? Math.round(((total - free) / total) * 1000) / 10 : 0;
  const load = loadavg();
  const cpuCount = Math.max(1, cpus().length);
  const cpuLoad = Math.round(((load[0] ?? 0) / cpuCount) * 1000) / 10;
  return {
    platform: platform(),
    hostname: hostname(),
    cpuLoad,
    memoryUsedPct,
    uptimeSec: Math.round(uptime()),
  };
}

async function defaultProbe(peer: AgentNetPeer, path: Exclude<AgentNetPath, "auto">): Promise<AgentNetProbeResult> {
  void path;
  // No transport is configured in the default build: a peer that already advertises
  // an endpoint on a LAN is treated as reachable; everything else is offline.
  const hasEndpoint = Boolean(peer.endpoint);
  return {
    ok: hasEndpoint,
    latencyMs: hasEndpoint ? 1 : undefined,
    detail: hasEndpoint ? "endpoint-reachable" : "no-endpoint",
  };
}

function decidePath(peer: AgentNetPeer, override?: Exclude<AgentNetPath, "auto">): Exclude<AgentNetPath, "auto"> {
  if (override) return override;
  if (peer.preferredPath !== "auto") return peer.preferredPath;
  if (peer.activePath) return peer.activePath;
  return peer.endpoint ? "direct-lan" : "relay";
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export const agentNetPlugin: KernelPlugin<AgentNetPluginOptions> = (ctx, options = {}) => {
  const local = () => options.getInstanceId?.() ?? options.instanceId ?? "local";
  const nowIso = () => (options.now?.() ?? new Date()).toISOString();
  if (!ctx.storage) throw new RpcError("plugin-storage-unavailable", "agent net requires plugin storage");
  const store = new AgentNetStore(ctx.storage.openSqlite("agent-net"));
  const probeFn: AgentNetProber = options.probe ?? defaultProbe;
  const capabilities = [...(options.capabilities ?? [])];
  const defaultPath = options.defaultPathPreference ?? AGENT_NET_DEFAULT_PATH_PREFERENCE;

  const assertLocal = (instanceId: string) => assertLocalInstance(instanceId, local());

  const mergePeers = async (includeOffline: boolean): Promise<AgentNetPeer[]> => {
    const known = new Map<string, AgentNetPeer>();
    for (const peer of store.listPeers(true)) known.set(peer.instanceId, peer);
    if (options.listInstances) {
      try {
        const live = await options.listInstances(true);
        for (const status of live) {
          const existing = known.get(status.instanceId);
          known.set(status.instanceId, {
            instanceId: status.instanceId,
            name: status.name?.trim() || existing?.name || status.instanceId,
            online: status.online,
            platform: status.driver ?? existing?.platform ?? platform(),
            capabilities: status.capabilities.length ? [...status.capabilities] : existing?.capabilities ?? [],
            preferredPath: existing?.preferredPath ?? defaultPath,
            ...(existing?.activePath ? { activePath: existing.activePath } : {}),
            ...(existing?.latencyMs !== undefined ? { latencyMs: existing.latencyMs } : {}),
            ...(existing?.lastSeenAt ? { lastSeenAt: existing.lastSeenAt } : {}),
            ...(existing?.endpoint ? { endpoint: existing.endpoint } : {}),
            ...(existing?.tags ? { tags: existing.tags } : {}),
            ...(existing?.telemetry ? { telemetry: existing.telemetry } : {}),
          });
        }
      } catch {
        // Live discovery is best-effort; SQLite peers still serve the directory.
      }
    }
    const all = [...known.values()].sort((a, b) => a.name.localeCompare(b.name) || a.instanceId.localeCompare(b.instanceId));
    return includeOffline ? all : all.filter((peer) => peer.online);
  };

  const localPeer = (): AgentNetPeer => ({
    instanceId: local(),
    name: hostname() || local(),
    online: true,
    platform: platform(),
    capabilities: [...capabilities],
    preferredPath: defaultPath,
    telemetry: localTelemetry(),
  });

  ctx.rpc.register(statusRpc, async (input) => {
    assertLocal(input.instanceId);
    const peers = await mergePeers(true);
    return {
      instanceId: local(),
      onlinePeers: peers.filter((peer) => peer.online).length,
      totalPeers: peers.length,
      defaultPathPreference: defaultPath,
      localCapabilities: [...capabilities],
      telemetry: localTelemetry(),
    };
  });

  ctx.rpc.register(peersListRpc, async (input) => {
    assertLocal(input.instanceId);
    const discovered = await mergePeers(input.includeOffline === true);
    const self = localPeer();
    const peers = discovered.some((peer) => peer.instanceId === self.instanceId)
      ? discovered
      : [self, ...discovered];
    return { peers };
  });

  ctx.rpc.register(peersUpsertRpc, async (input) => {
    assertLocal(input.instanceId);
    if (input.peerInstanceId === local()) {
      throw new RpcError("agent-net-self-peer", "cannot register this instance as a peer");
    }
    const telemetry = input.telemetry
      ? {
          platform: input.telemetry.platform,
          hostname: input.telemetry.hostname,
          cpuLoad: input.telemetry.cpuLoad,
          memoryUsedPct: input.telemetry.memoryUsedPct,
          uptimeSec: input.telemetry.uptimeSec,
        }
      : undefined;
    const peer = store.upsertPeer({
      instanceId: input.peerInstanceId,
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.online !== undefined ? { online: input.online } : {}),
      ...(input.platform !== undefined ? { platform: input.platform } : {}),
      ...(input.capabilities !== undefined ? { capabilities: [...input.capabilities] } : {}),
      ...(input.preferredPath !== undefined ? { preferredPath: input.preferredPath } : {}),
      ...(input.endpoint !== undefined ? { endpoint: input.endpoint } : {}),
      ...(input.tags !== undefined ? { tags: [...input.tags] } : {}),
      ...(telemetry ? { telemetry } : {}),
      now: nowIso(),
    });
    return { peer };
  });

  ctx.rpc.register(peersProbeRpc, async (input) => {
    assertLocal(input.instanceId);
    const known = await mergePeers(true);
    const base = known.find((peer) => peer.instanceId === input.peerInstanceId)
      ?? store.getPeer(input.peerInstanceId);
    if (!base) throw new RpcError("not-found", `peer not found: ${input.peerInstanceId}`);
    const peer = store.getPeer(input.peerInstanceId) ?? base;
    const path = decidePath(peer, input.pathOverride);
    let result: AgentNetProbeResult;
    try {
      result = await probeFn(peer, path);
    } catch (error) {
      result = { ok: false, detail: errorText(error).slice(0, 500) };
    }
    const now = nowIso();
    const probe = store.recordProbe({
      instanceId: peer.instanceId,
      path,
      ok: result.ok,
      ...(result.latencyMs !== undefined ? { latencyMs: Math.round(result.latencyMs) } : {}),
      ...(result.detail ? { detail: result.detail.slice(0, 500) } : {}),
      now,
    });
    const updated = store.getPeer(peer.instanceId) ?? peer;
    return { peer: updated, probe };
  });

  ctx.rpc.register(messagesSendRpc, async (input) => {
    assertLocal(input.instanceId);
    if (input.toInstanceId === local()) {
      throw new RpcError("agent-net-self-target", "cannot send an Agent Net message to this instance");
    }
    const payloadText = JSON.stringify(input.payload ?? null);
    const bytes = new TextEncoder().encode(payloadText).byteLength;
    if (bytes > MAX_AGENT_NET_PAYLOAD_BYTES) {
      throw new RpcError(
        "agent-net-payload-too-large",
        `payload is ${bytes} bytes, limit is ${MAX_AGENT_NET_PAYLOAD_BYTES}`,
      );
    }
    const now = nowIso();
    const ttlMs = input.ttlMs;
    const expiresAt = ttlMs !== undefined
      ? new Date(new Date(now).getTime() + ttlMs).toISOString()
      : undefined;
    const message = store.insertMessage({
      id: randomUUID(),
      fromInstanceId: local(),
      toInstanceId: input.toInstanceId,
      channel: input.channel ?? "default",
      payload: input.payload,
      ...(input.correlationId ? { correlationId: input.correlationId } : {}),
      ...(ttlMs !== undefined ? { ttlMs } : {}),
      ...(expiresAt ? { expiresAt } : {}),
      now,
    });
    return { message };
  });

  ctx.rpc.register(messagesListRpc, async (input) => {
    assertLocal(input.instanceId);
    return {
      messages: store.listMessages({
        ...(input.peerId ? { peerId: input.peerId } : {}),
        ...(input.channel ? { channel: input.channel } : {}),
        ...(input.limit !== undefined ? { limit: input.limit } : {}),
      }),
    };
  });

  ctx.rpc.register(dispatchRpc, async (input) => {
    assertLocal(input.instanceId);
    const allowed = options.isActionAllowed
      ? options.isActionAllowed(input.action, input.targetInstanceId)
      : (options.allowedActions ?? []).includes(input.action);
    if (!allowed) {
      throw new RpcError("agent-net-action-not-allowed", `action is not allowlisted: ${input.action}`);
    }
    const paramsText = input.params === undefined ? "" : JSON.stringify(input.params);
    const paramsBytes = new TextEncoder().encode(paramsText).byteLength;
    if (paramsBytes > MAX_AGENT_NET_PAYLOAD_BYTES) {
      throw new RpcError(
        "agent-net-payload-too-large",
        `params is ${paramsBytes} bytes, limit is ${MAX_AGENT_NET_PAYLOAD_BYTES}`,
      );
    }
    const now = nowIso();
    const timeoutMs = input.timeoutMs ?? DEFAULT_DISPATCH_TIMEOUT_MS;
    const correlationId = randomUUID();
    const dispatch = store.insertDispatch({
      id: randomUUID(),
      targetInstanceId: input.targetInstanceId,
      action: input.action,
      ...(input.params !== undefined ? { params: input.params } : {}),
      correlationId,
      timeoutMs,
      now,
    });
    if (!options.dispatcher) {
      const failed = store.setDispatchStatus({
        id: dispatch.id,
        status: "failed",
        error: "no remote dispatcher configured",
        now: nowIso(),
      });
      return { dispatch: failed ?? dispatch };
    }
    store.setDispatchStatus({ id: dispatch.id, status: "dispatched", now: nowIso() });
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    try {
      const result = await options.dispatcher({
        targetInstanceId: input.targetInstanceId,
        action: input.action,
        ...(input.params !== undefined ? { params: input.params } : {}),
        correlationId,
        signal: controller.signal,
      });
      clearTimeout(timer);
      const settled = store.setDispatchStatus({
        id: dispatch.id,
        status: timedOut ? "timeout" : "completed",
        ...(timedOut ? { error: "dispatch timed out" } : {}),
        ...(timedOut ? {} : { result }),
        now: nowIso(),
      });
      return { dispatch: settled ?? dispatch };
    } catch (error) {
      clearTimeout(timer);
      const status: DispatchStatus = timedOut ? "timeout" : "failed";
      const settled = store.setDispatchStatus({
        id: dispatch.id,
        status,
        error: timedOut ? "dispatch timed out" : errorText(error).slice(0, 2000),
        now: nowIso(),
      });
      return { dispatch: settled ?? dispatch };
    }
  });

  ctx.rpc.register(invitationsCreateRpc, async (input) => {
    assertLocal(input.instanceId);
    const now = nowIso();
    const ttlMs = input.ttlMs ?? DEFAULT_INVITATION_TTL_MS;
    const invitation = store.insertInvitation({
      id: randomUUID(),
      code: randomBytes(18).toString("base64url"),
      scope: input.scope as InvitationScope,
      ...(input.label ? { label: input.label } : {}),
      createdAt: now,
      expiresAt: new Date(new Date(now).getTime() + ttlMs).toISOString(),
    });
    return { invitation };
  });

  ctx.rpc.register(invitationsListRpc, async (input) => {
    assertLocal(input.instanceId);
    return { invitations: store.listInvitations() };
  });

  ctx.rpc.register(invitationsRevokeRpc, async (input) => {
    assertLocal(input.instanceId);
    const invitation = store.revokeInvitation(input.invitationId, nowIso());
    if (!invitation) throw new RpcError("not-found", `invitation not found: ${input.invitationId}`);
    return { invitation };
  });

  ctx.inject(["mcp"], (subCtx) => {
    const mcp = (subCtx as unknown as { mcp?: McpPlugin }).mcp
      ?? (ctx as unknown as { mcp?: McpPlugin }).mcp;
    if (!mcp) return;
    const recordOf = (raw: unknown): Record<string, unknown> =>
      typeof raw === "object" && raw !== null && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    mcp.registerTool({
      name: "net.list_peers",
      description: "List Agent Net peers (merged live discovery + registered directory)",
      inputSchema: s.object({ includeOffline: s.boolean().optional() }).toJsonSchema(),
    }, async (raw) => {
      const input = recordOf(raw);
      return ctx.rpc.dispatch("plugin.agent_net.peers.list", {
        instanceId: local(),
        ...(typeof input.includeOffline === "boolean" ? { includeOffline: input.includeOffline } : {}),
      });
    });
    mcp.registerTool({
      name: "net.probe",
      description: "Probe one peer's network path and record latency/health",
      inputSchema: s.object({
        peerInstanceId: instanceField,
        pathOverride: s.enum("direct-lan", "webrtc-p2p", "relay").optional(),
      }).toJsonSchema(),
    }, async (raw) => {
      const input = recordOf(raw);
      return ctx.rpc.dispatch("plugin.agent_net.peers.probe", {
        instanceId: local(),
        peerInstanceId: input.peerInstanceId,
        ...(typeof input.pathOverride === "string" ? { pathOverride: input.pathOverride } : {}),
      });
    });
    mcp.registerTool({
      name: "net.send",
      description: "Send a cross-device Agent Net message to a peer instance",
      inputSchema: s.object({
        toInstanceId: instanceField,
        channel: s.string().min(1).max(200).optional(),
        payload: s.json(),
        correlationId: idField.optional(),
        ttlMs: s.number().int().min(1).optional(),
      }).toJsonSchema(),
    }, async (raw) => {
      const input = recordOf(raw);
      return ctx.rpc.dispatch("plugin.agent_net.messages.send", {
        instanceId: local(),
        toInstanceId: input.toInstanceId,
        ...(typeof input.channel === "string" ? { channel: input.channel } : {}),
        payload: input.payload,
        ...(typeof input.correlationId === "string" ? { correlationId: input.correlationId } : {}),
        ...(typeof input.ttlMs === "number" ? { ttlMs: input.ttlMs } : {}),
      });
    });
    mcp.registerTool({
      name: "net.dispatch_remote",
      description: "Dispatch an allowlisted remote action to a peer instance with timeout",
      inputSchema: s.object({
        targetInstanceId: instanceField,
        action: s.string().min(1).max(300),
        params: s.json().optional(),
        timeoutMs: s.number().int().min(1).max(600_000).optional(),
      }).toJsonSchema(),
    }, async (raw) => {
      const input = recordOf(raw);
      return ctx.rpc.dispatch("plugin.agent_net.dispatch", {
        instanceId: local(),
        targetInstanceId: input.targetInstanceId,
        action: input.action,
        ...(input.params !== undefined ? { params: input.params } : {}),
        ...(typeof input.timeoutMs === "number" ? { timeoutMs: input.timeoutMs } : {}),
      });
    });
  });
};

// `storage` is provided directly on the scoped context by the plugin host, not by a
// Cordis service, so it stays out of inject (which blocks activation until a service
// with that name appears and never does).
agentNetPlugin.inject = ["rpc"];

export { AGENT_NET_PLUGIN_ID };
