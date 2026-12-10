import { defineRpc, RpcError, s, type JsonValue } from "@ganglion/xacpx-relay-protocol";
import { createSocket, type Socket } from "node:dgram";

import type { Context } from "../../context.js";
import { assertLocalInstance } from "../shared.js";
import {
  CLIPBOARD_MAX_CHARS,
  RemoteControlStore,
  SIGNALING_PAYLOAD_MAX_CHARS,
} from "./remote-control-store.js";
import {
  DEFAULT_REMOTE_CONTROL_POLICY,
  REMOTE_CONTROL_STOP_REASONS,
  type RemoteControlPolicy,
  type RemoteDisplay,
  type RemoteTransport,
  type RemoteTransportPreference,
} from "./ids.js";

/**
 * Official remote-control block: Cindy-grade control plane (12s lease + 5s
 * heartbeat + exclusive input ownership + takeover + idle/privacy guards)
 * over pluggable transports — WebRTC preferred, RFB fallback when no native
 * WebRTC host is present. The thin RFB proxy itself stays in desktop-plugin.
 */

export type UdpSender = (packet: Buffer, address: string, port: number) => Promise<void>;

export interface RemoteControlPluginOptions {
  getInstanceId?: () => string;
  /** Whether a native RFB/VNC host exists on this machine (desktop host). */
  desktopAvailable?: boolean;
  /** Whether a WebRTC signaling host is wired (native host or signaling session). */
  webrtcSignalingReady?: boolean;
  /** Display enumeration seam; defaults to a single primary display. */
  listDisplays?: () => RemoteDisplay[] | Promise<RemoteDisplay[]>;
  /** UDP sender seam for Wake-on-LAN; defaults to a real broadcast socket. */
  udpSend?: UdpSender;
  now?: () => number;
}

const DEFAULT_DISPLAY: RemoteDisplay = { id: "primary", label: "Primary display", primary: true };
const instanceIdField = s.string().min(1).max(200).optional();
const MAC_RE = /^([0-9a-fA-F]{2}[:-]){5}([0-9a-fA-F]{2})$/;

const displaySchema = s.object({
  id: s.string(),
  label: s.string(),
  width: s.number().int().min(0).optional(),
  height: s.number().int().min(0).optional(),
  primary: s.boolean(),
});
const idleTimeoutSchema = s.union(
  s.literal(0), s.literal(1), s.literal(5), s.literal(10), s.literal(15), s.literal(30),
);
const policySchema = s.object({
  idleTimeoutMinutes: idleTimeoutSchema,
  clipboardSyncEnabled: s.boolean(),
  privacyScreenEnabled: s.boolean(),
  awayGuardEnabled: s.boolean(),
  allowTakeover: s.boolean(),
  preferredTransport: s.enum("auto", "webrtc", "rfb"),
  iceRouteOverride: s.enum("auto", "direct", "relay"),
});
const leaseSchema = s.object({
  leaseId: s.string(),
  holderId: s.string(),
  holderName: s.string().optional(),
  transport: s.enum("webrtc", "rfb"),
  displayId: s.string(),
  acquiredAt: s.string(),
  expiresAt: s.number().int(),
  lastHeartbeatAt: s.number().int(),
  lastActivityAt: s.number().int(),
  inputOwner: s.boolean(),
});
const stopReasonSchema = s.enum(...REMOTE_CONTROL_STOP_REASONS);

const capabilitiesRpc = defineRpc(
  "plugin.remote_ctrl.capabilities",
  "remote-control",
  s.object({ instanceId: instanceIdField }),
  s.object({
    instanceId: s.string(),
    transports: s.array(s.enum("webrtc", "rfb")).max(2),
    preferredTransport: s.enum("webrtc", "rfb"),
    rfbAvailable: s.boolean(),
    webrtcSignalingReady: s.boolean(),
    displays: s.array(displaySchema).max(32),
    policy: policySchema,
  }),
);
const policyGetRpc = defineRpc(
  "plugin.remote_ctrl.policy.get",
  "remote-control",
  s.object({ instanceId: instanceIdField }),
  s.object({ policy: policySchema }),
);
const policySetRpc = defineRpc(
  "plugin.remote_ctrl.policy.set",
  "remote-control",
  s.object({
    instanceId: instanceIdField,
    idleTimeoutMinutes: idleTimeoutSchema.optional(),
    clipboardSyncEnabled: s.boolean().optional(),
    privacyScreenEnabled: s.boolean().optional(),
    awayGuardEnabled: s.boolean().optional(),
    allowTakeover: s.boolean().optional(),
    preferredTransport: s.enum("auto", "webrtc", "rfb").optional(),
    iceRouteOverride: s.enum("auto", "direct", "relay").optional(),
  }),
  s.object({ policy: policySchema }),
);
const leaseAcquireRpc = defineRpc(
  "plugin.remote_ctrl.lease.acquire",
  "remote-control",
  s.object({
    instanceId: instanceIdField,
    holderId: s.string().min(1).max(200),
    holderName: s.string().max(200).optional(),
    transport: s.enum("auto", "webrtc", "rfb").optional(),
    displayId: s.string().min(1).max(200).optional(),
    takeover: s.boolean().optional(),
  }),
  s.object({ lease: leaseSchema, replacedLeaseId: s.string().optional() }),
);
const leaseHeartbeatRpc = defineRpc(
  "plugin.remote_ctrl.lease.heartbeat",
  "remote-control",
  s.object({
    instanceId: instanceIdField,
    leaseId: s.string().min(1).max(200),
    rttMs: s.number().min(0).optional(),
    idleMs: s.number().min(0).optional(),
  }),
  s.object({
    active: s.boolean(),
    lease: leaseSchema.optional(),
    stopReason: stopReasonSchema.optional(),
  }),
);
const leaseReleaseRpc = defineRpc(
  "plugin.remote_ctrl.lease.release",
  "remote-control",
  s.object({
    instanceId: instanceIdField,
    leaseId: s.string().min(1).max(200),
    reason: stopReasonSchema.optional(),
  }),
  s.object({ ok: s.literal(true), stopReason: stopReasonSchema }),
);
const leaseStatusRpc = defineRpc(
  "plugin.remote_ctrl.lease.status",
  "remote-control",
  s.object({ instanceId: instanceIdField }),
  s.object({
    active: s.boolean(),
    lease: leaseSchema.optional(),
    inputOwner: s.boolean(),
    stopReason: stopReasonSchema.optional(),
  }),
);
const webrtcSignalRpc = defineRpc(
  "plugin.remote_ctrl.webrtc.signal",
  "remote-control",
  s.object({
    instanceId: instanceIdField,
    leaseId: s.string().min(1).max(200),
    kind: s.enum("offer", "answer", "ice"),
    payload: s.json(),
  }),
  s.object({ ok: s.literal(true), cursor: s.number().int().min(0) }),
);
const webrtcPollRpc = defineRpc(
  "plugin.remote_ctrl.webrtc.poll",
  "remote-control",
  s.object({
    instanceId: instanceIdField,
    leaseId: s.string().min(1).max(200),
    afterId: s.number().int().min(0).optional(),
    limit: s.number().int().min(1).max(500).optional(),
  }),
  s.object({
    messages: s.array(s.object({ id: s.number().int(), kind: s.string(), payload: s.json() })).max(500),
    cursor: s.number().int().min(0),
  }),
);
const displaySelectRpc = defineRpc(
  "plugin.remote_ctrl.display.select",
  "remote-control",
  s.object({
    instanceId: instanceIdField,
    leaseId: s.string().min(1).max(200),
    displayId: s.string().min(1).max(200),
  }),
  s.object({ lease: leaseSchema }),
);
const clipboardSyncRpc = defineRpc(
  "plugin.remote_ctrl.clipboard.sync",
  "remote-control",
  s.object({
    instanceId: instanceIdField,
    leaseId: s.string().min(1).max(200).optional(),
    action: s.enum("push", "pull"),
    text: s.string().max(CLIPBOARD_MAX_CHARS + 1).optional(),
  }),
  s.object({ text: s.string(), chars: s.number().int().min(0) }),
);
const wolWakeRpc = defineRpc(
  "plugin.remote_ctrl.wol.wake",
  "remote-control",
  s.object({
    instanceId: instanceIdField,
    mac: s.string().min(1).max(32),
    broadcastAddress: s.string().max(64).optional(),
    port: s.number().int().min(1).max(65_535).optional(),
    label: s.string().max(120).optional(),
  }),
  s.object({ ok: s.literal(true), mac: s.string(), bytes: s.number().int().min(0) }),
);
const auditListRpc = defineRpc(
  "plugin.remote_ctrl.audit.list",
  "remote-control",
  s.object({ instanceId: instanceIdField, limit: s.number().int().min(1).max(500).optional() }),
  s.object({
    entries: s.array(s.object({ id: s.string(), at: s.string(), action: s.string(), detail: s.string() })).max(500),
  }),
);

function buildMagicPacket(mac: string): Buffer {
  const hex = mac.replace(/[:-]/g, "");
  const macBytes = Buffer.from(hex, "hex");
  if (macBytes.length !== 6) throw new RpcError("invalid-mac", `invalid MAC address: ${mac}`);
  const packet = Buffer.alloc(102);
  packet.fill(0xff, 0, 6);
  for (let index = 0; index < 16; index += 1) {
    macBytes.copy(packet, 6 + index * 6);
  }
  return packet;
}

function normalizeMac(mac: string): string {
  const hex = mac.replace(/[:-]/g, "").toLowerCase();
  return hex.match(/.{2}/g)?.join(":") ?? mac;
}

function defaultUdpSend(packet: Buffer, address: string, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket: Socket = createSocket("udp4");
    socket.once("error", (error) => {
      socket.close();
      reject(error);
    });
    socket.bind(() => {
      socket.setBroadcast(true);
      socket.send(packet, port, address, (error) => {
        socket.close();
        if (error) reject(error);
        else resolve();
      });
    });
  });
}

function pickTransport(
  preference: RemoteTransportPreference,
  requested: "auto" | "webrtc" | "rfb" | undefined,
  flags: { rfbAvailable: boolean; webrtcSignalingReady: boolean },
): RemoteTransport {
  const want = requested && requested !== "auto" ? requested : preference === "auto" ? undefined : preference;
  if (want === "rfb") {
    if (!flags.rfbAvailable) throw new RpcError("transport-unavailable", "RFB transport is not available on this host");
    return "rfb";
  }
  if (want === "webrtc") {
    if (!flags.webrtcSignalingReady) throw new RpcError("transport-unavailable", "WebRTC signaling is not ready on this host");
    return "webrtc";
  }
  if (flags.webrtcSignalingReady) return "webrtc";
  if (flags.rfbAvailable) return "rfb";
  throw new RpcError("transport-unavailable", "no remote-control transport is available on this host");
}

function preferredTransportOf(policy: RemoteControlPolicy, flags: { rfbAvailable: boolean; webrtcSignalingReady: boolean }): RemoteTransport {
  try {
    return pickTransport(policy.preferredTransport, "auto", flags);
  } catch {
    return flags.webrtcSignalingReady ? "webrtc" : "rfb";
  }
}

export function pluginRemoteControl(ctx: Context, config: RemoteControlPluginOptions = {}): void {
  if (!ctx.storage) throw new RpcError("plugin-storage-unavailable", "remote control requires plugin storage");
  const store = new RemoteControlStore(ctx.storage.openSqlite("remote-control"), { now: config.now });
  const localInstanceId = () => config.getInstanceId?.() ?? "local";
  const udpSend = config.udpSend ?? defaultUdpSend;

  const flags = () => ({
    rfbAvailable: config.desktopAvailable === true,
    webrtcSignalingReady: config.webrtcSignalingReady === true,
  });

  const displays = async (): Promise<RemoteDisplay[]> => {
    if (!config.listDisplays) return [{ ...DEFAULT_DISPLAY }];
    const listed = await config.listDisplays();
    return listed.length > 0 ? listed : [{ ...DEFAULT_DISPLAY }];
  };

  ctx.rpc.register(capabilitiesRpc, async (input) => {
    assertLocalInstance(input.instanceId, localInstanceId());
    const policy = store.getPolicy();
    const { rfbAvailable, webrtcSignalingReady } = flags();
    const transports: RemoteTransport[] = [
      ...(webrtcSignalingReady ? (["webrtc"] as const) : []),
      ...(rfbAvailable ? (["rfb"] as const) : []),
    ];
    return {
      instanceId: localInstanceId(),
      transports,
      preferredTransport: preferredTransportOf(policy, flags()),
      rfbAvailable,
      webrtcSignalingReady,
      displays: (await displays()).map((display) => ({
        id: display.id,
        label: display.label,
        ...(display.width !== undefined ? { width: display.width } : {}),
        ...(display.height !== undefined ? { height: display.height } : {}),
        primary: display.primary === true,
      })),
      policy,
    };
  });
  ctx.rpc.register(policyGetRpc, async (input) => {
    assertLocalInstance(input.instanceId, localInstanceId());
    return { policy: store.getPolicy() };
  });
  ctx.rpc.register(policySetRpc, async (input) => {
    assertLocalInstance(input.instanceId, localInstanceId());
    const { instanceId: _instanceId, ...patch } = input;
    return { policy: store.setPolicy(patch) };
  });
  ctx.rpc.register(leaseAcquireRpc, async (input) => {
    assertLocalInstance(input.instanceId, localInstanceId());
    const policy = store.getPolicy();
    const transport = pickTransport(policy.preferredTransport, input.transport, flags());
    const available = await displays();
    const displayId = input.displayId && available.some((display) => display.id === input.displayId)
      ? input.displayId
      : (available.find((display) => display.primary)?.id ?? available[0]?.id ?? DEFAULT_DISPLAY.id);
    const { lease, replacedLeaseId } = store.acquireLease({
      holderId: input.holderId,
      holderName: input.holderName,
      transport,
      displayId,
      takeover: input.takeover,
      allowTakeover: policy.allowTakeover,
    });
    return { lease, ...(replacedLeaseId ? { replacedLeaseId } : {}) };
  });
  ctx.rpc.register(leaseHeartbeatRpc, async (input) => {
    assertLocalInstance(input.instanceId, localInstanceId());
    const result = store.heartbeat(input.leaseId, { rttMs: input.rttMs, idleMs: input.idleMs });
    if (!result.lease) {
      return { active: false, stopReason: result.stopReason ?? "heartbeat-expired" };
    }
    return { active: true, lease: result.lease };
  });
  ctx.rpc.register(leaseReleaseRpc, async (input) => {
    assertLocalInstance(input.instanceId, localInstanceId());
    const reason = (input.reason ?? "user-stop") as (typeof REMOTE_CONTROL_STOP_REASONS)[number];
    store.releaseLease(input.leaseId, reason);
    return { ok: true as const, stopReason: reason };
  });
  ctx.rpc.register(leaseStatusRpc, async (input) => {
    assertLocalInstance(input.instanceId, localInstanceId());
    const expired = store.expireLeaseIfStale();
    const lease = store.activeLease();
    return {
      active: lease !== undefined,
      ...(lease ? { lease } : {}),
      inputOwner: lease !== undefined,
      ...(expired && !lease ? { stopReason: expired.stopReason } : {}),
    };
  });
  ctx.rpc.register(webrtcSignalRpc, async (input) => {
    assertLocalInstance(input.instanceId, localInstanceId());
    const lease = store.findLease(input.leaseId);
    if (!lease) throw new RpcError("unknown-lease", `lease "${input.leaseId}" is not active`);
    store.touchActivity(input.leaseId);
    store.enqueueSignal(input.leaseId, input.kind, input.payload);
    return { ok: true as const, cursor: store.signalCursor(input.leaseId) };
  });
  ctx.rpc.register(webrtcPollRpc, async (input) => {
    assertLocalInstance(input.instanceId, localInstanceId());
    const messages = store.pollSignals(input.leaseId, input.afterId ?? 0, input.limit ?? 100);
    return {
      messages: messages.map((message) => ({ id: message.id, kind: message.kind, payload: message.payload as JsonValue })),
      cursor: store.signalCursor(input.leaseId),
    };
  });
  ctx.rpc.register(displaySelectRpc, async (input) => {
    assertLocalInstance(input.instanceId, localInstanceId());
    const available = await displays();
    if (!available.some((display) => display.id === input.displayId)) {
      throw new RpcError("unknown-display", `display "${input.displayId}" is not available`);
    }
    const lease = store.setLeaseDisplay(input.leaseId, input.displayId);
    if (!lease) throw new RpcError("unknown-lease", `lease "${input.leaseId}" is not active`);
    return { lease };
  });
  ctx.rpc.register(clipboardSyncRpc, async (input) => {
    assertLocalInstance(input.instanceId, localInstanceId());
    // Exclusive input ownership gates clipboard injection: while a lease is
    // active only its holder may push. Pull stays available to observers.
    const holder = store.activeLease();
    if (input.action === "push" && holder) {
      if (!input.leaseId) {
        throw new RpcError("lease-required", "clipboard push requires the active leaseId while a remote-control lease is held");
      }
      if (input.leaseId !== holder.leaseId) {
        throw new RpcError("lease-mismatch", "clipboard push leaseId does not match the active lease");
      }
    }
    if (input.leaseId) {
      const lease = store.findLease(input.leaseId);
      if (!lease) throw new RpcError("unknown-lease", `lease "${input.leaseId}" is not active`);
      store.touchActivity(input.leaseId);
    }
    const policy = store.getPolicy();
    if (input.action === "push") {
      if (!policy.clipboardSyncEnabled) throw new RpcError("clipboard-disabled", "clipboard sync is disabled by policy");
      const text = input.text ?? "";
      if (text.length > CLIPBOARD_MAX_CHARS) {
        throw new RpcError("clipboard-too-large", `clipboard text exceeds ${CLIPBOARD_MAX_CHARS} characters`);
      }
      store.setClipboard(text);
      return { text, chars: text.length };
    }
    const text = policy.clipboardSyncEnabled ? store.getClipboard() : "";
    return { text, chars: text.length };
  });
  ctx.rpc.register(wolWakeRpc, async (input) => {
    assertLocalInstance(input.instanceId, localInstanceId());
    if (!MAC_RE.test(input.mac.trim())) throw new RpcError("invalid-mac", `invalid MAC address: ${input.mac}`);
    const normalized = normalizeMac(input.mac.trim());
    const packet = buildMagicPacket(normalized);
    await udpSend(packet, input.broadcastAddress?.trim() || "255.255.255.255", input.port ?? 9);
    store.audit("wol.wake", `mac=${normalized}${input.label ? ` label=${input.label}` : ""}`);
    return { ok: true as const, mac: normalized, bytes: packet.length };
  });
  ctx.rpc.register(auditListRpc, async (input) => {
    assertLocalInstance(input.instanceId, localInstanceId());
    return { entries: store.listAudit(input.limit ?? 100) };
  });

  ctx.inject(["mcp"], (sub) => {
    const mcp = (sub as unknown as {
      mcp: { registerTool: (spec: { name: string; description: string; inputSchema?: Record<string, unknown> }, handler: (input: unknown, context: { threadId?: string }) => unknown) => () => void };
    }).mcp;
    const recordOf = (value: unknown): Record<string, unknown> =>
      typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
    const str = (value: unknown, fallback = ""): string => (typeof value === "string" ? value : fallback);
    mcp.registerTool(
      {
        name: "remote_ctrl.capabilities",
        description: "Report remote-control transports, displays and policy for this host.",
        inputSchema: { type: "object", properties: { instanceId: { type: "string" } } },
      },
      async (input) => {
        const record = recordOf(input);
        return ctx.rpc.dispatch("plugin.remote_ctrl.capabilities", { instanceId: str(record.instanceId) || undefined });
      },
    );
    mcp.registerTool(
      {
        name: "remote_ctrl.lease_status",
        description: "Report the active remote-control lease and input ownership.",
        inputSchema: { type: "object", properties: { instanceId: { type: "string" } } },
      },
      async (input) => {
        const record = recordOf(input);
        return ctx.rpc.dispatch("plugin.remote_ctrl.lease.status", { instanceId: str(record.instanceId) || undefined });
      },
    );
    mcp.registerTool(
      {
        name: "remote_ctrl.clipboard_sync",
        description: "Push or pull the shared clipboard (16KB cap, policy-gated).",
        inputSchema: {
          type: "object",
          properties: { leaseId: { type: "string" }, action: { type: "string", enum: ["push", "pull"] }, text: { type: "string" } },
          required: ["action"],
        },
      },
      async (input) => {
        const record = recordOf(input);
        return ctx.rpc.dispatch("plugin.remote_ctrl.clipboard.sync", {
          leaseId: str(record.leaseId) || undefined,
          action: record.action === "pull" ? "pull" : "push",
          text: str(record.text),
        });
      },
    );
    mcp.registerTool(
      {
        name: "remote_ctrl.wol_wake",
        description: "Send a Wake-on-LAN magic packet to a MAC address.",
        inputSchema: {
          type: "object",
          properties: {
            mac: { type: "string" },
            broadcastAddress: { type: "string" },
            port: { type: "number" },
            label: { type: "string" },
          },
          required: ["mac"],
        },
      },
      async (input) => {
        const record = recordOf(input);
        return ctx.rpc.dispatch("plugin.remote_ctrl.wol.wake", {
          mac: str(record.mac),
          broadcastAddress: str(record.broadcastAddress) || undefined,
          port: typeof record.port === "number" ? record.port : undefined,
          label: str(record.label) || undefined,
        });
      },
    );
  });
}

// `storage` is provided directly on the scoped context by the plugin host, not
// by a Cordis service, so it stays out of inject (which would block activation).
pluginRemoteControl.inject = ["rpc", "threads"] as const;

export { DEFAULT_REMOTE_CONTROL_POLICY };
