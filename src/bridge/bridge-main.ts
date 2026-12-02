import { createInterface } from "node:readline";
import { statSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

import {
  normalizeBridgeAgentEnvList,
  normalizeBridgeByteLimit,
  normalizeBridgeNonInteractivePermissions,
  normalizeBridgePermissionMode,
  normalizeBridgePermissionPolicy,
} from "./bridge-env";
import { BridgeServer } from "./bridge-server";
import { RuntimeEngine, defaultWorkerEntryCandidates } from "./engine/runtime-engine";
import { coreEnv } from "../runtime/core-env";
import { coreHomeDir } from "../runtime/core-home";
import { defaultAcpStateDir } from "../acp/acp-session-store";
import { ensurePrivateRuntimeDir } from "../daemon/private-runtime-dir";
import { setLocale, resolveLocale } from "../i18n";
import type { NonInteractivePermissions, PermissionMode } from "../config/types";
import { ELICITATION_RPC_TIMEOUT_MS } from "../interactions/elicitation-interaction-broker.js";
import type { ResolveElicitationRequestParams } from "../transport/bridge/bridge-protocol";

type BridgeInput = AsyncIterable<string> & {
  close(): void;
};

type BridgeWriter = (chunk: string) => boolean | void;

type BridgeLineHandler = {
  handleLine(line: string, writeLine?: (line: string) => void): Promise<string | null>;
  handleDisconnect?(error?: Error): void;
};

export async function processBridgeInput(options: {
  input: BridgeInput;
  server: BridgeLineHandler;
  write: BridgeWriter;
}): Promise<void> {
  const pendingWrites = new Set<Promise<void>>();
  let firstError: unknown;

  for await (const line of options.input) {
    const pendingWrite = (async () => {
      const response = await options.server.handleLine(line, (chunk) => {
        options.write(chunk);
      });
      if (response !== null) options.write(response);
    })();
    const observedPendingWrite = pendingWrite.catch((error) => {
      if (firstError === undefined) {
        firstError = error;
        options.input.close();
      }
    });

    pendingWrites.add(pendingWrite);
    void observedPendingWrite.finally(() => {
      pendingWrites.delete(pendingWrite);
    });
  }

  options.server.handleDisconnect?.();
  await Promise.allSettled(pendingWrites);

  if (firstError !== undefined) {
    throw firstError;
  }
}

export interface BridgeSharedConfig {
  permissionMode: PermissionMode;
  nonInteractivePermissions: NonInteractivePermissions;
  permissionPolicy: string | undefined;
  acpxMaxIncomingMessageBytes: number | undefined;
  acpxTerminalMaxOutputBytes: number | undefined;
  agentEnvAllow?: string[];
  agentEnvBlock?: string[];
}

/**
 * Resolve the bridge-wide config. Resolved ONCE at startup so the engine, the
 * capability probe and the permission bridge cannot drift. The env reader is
 * injectable for wiring tests.
 */
export function resolveBridgeSharedConfig(
  readEnv: (name: string) => string | undefined = coreEnv,
): BridgeSharedConfig {
  return {
    permissionMode: normalizeBridgePermissionMode(readEnv("BRIDGE_PERMISSION_MODE")),
    nonInteractivePermissions: normalizeBridgeNonInteractivePermissions(
      readEnv("BRIDGE_NON_INTERACTIVE_PERMISSIONS"),
    ),
    permissionPolicy: normalizeBridgePermissionPolicy(readEnv("BRIDGE_PERMISSION_POLICY")),
    acpxMaxIncomingMessageBytes: normalizeBridgeByteLimit(readEnv("BRIDGE_ACPX_MAX_MESSAGE_BYTES")),
    acpxTerminalMaxOutputBytes: normalizeBridgeByteLimit(readEnv("BRIDGE_ACPX_TERMINAL_MAX_OUTPUT_BYTES")),
    agentEnvAllow: normalizeBridgeAgentEnvList(readEnv("BRIDGE_AGENT_ENV_ALLOW")),
    agentEnvBlock: normalizeBridgeAgentEnvList(readEnv("BRIDGE_AGENT_ENV_BLOCK")),
  };
}

export async function runBridgeMain(): Promise<void> {
  const bridgeConfig = resolveBridgeSharedConfig();
  const workerEntry = defaultWorkerEntryCandidates().find((path) => {
    try { return statSync(path).isFile(); } catch { return false; }
  });
  if (!workerEntry) {
    throw new Error(
      "the native runtime worker entry is missing from this build; reinstall xacpx (dist/bridge/engine/runtime/runtime-worker-main.js)",
    );
  }

  // The ACP session store is xacpx-owned: one record per logical session, never
  // the legacy `~/.acpx/sessions` tree.
  const bridgeStateDir = coreEnv("BRIDGE_STATE_DIR") ?? defaultAcpStateDir();
  // Queue journals and worker fences are xacpx-private coordination state: they
  // live under the xacpx-owned durable root. The durable root holds message
  // journals + ownership fences whose only access control is filesystem
  // permissions, so keep it user-private 0700 like the daemon runtime dir.
  const durableRoot = coreEnv("BRIDGE_RUNTIME_DURABLE_DIR") ?? join(coreHomeDir(homedir()), "runtime");
  try {
    await ensurePrivateRuntimeDir(durableRoot);
  } catch {}
  const queueDir = coreEnv("BRIDGE_RUNTIME_QUEUE_DIR") ?? join(durableRoot, "runtime-queue");
  const fenceDir = coreEnv("BRIDGE_RUNTIME_FENCE_DIR") ?? join(durableRoot, "worker-fences");
  try {
    await ensurePrivateRuntimeDir(queueDir);
  } catch {}
  try {
    await ensurePrivateRuntimeDir(fenceDir);
  } catch {}

  let server: BridgeServer;
  const engine = new RuntimeEngine({
    stateDir: bridgeStateDir,
    permissionMode: bridgeConfig.permissionMode,
    nonInteractivePermissions: bridgeConfig.nonInteractivePermissions,
    permissionPolicy: bridgeConfig.permissionPolicy,
    acpxMaxIncomingMessageBytes: bridgeConfig.acpxMaxIncomingMessageBytes,
    acpxTerminalMaxOutputBytes: bridgeConfig.acpxTerminalMaxOutputBytes,
    ...(bridgeConfig.agentEnvAllow !== undefined ? { agentEnvAllow: bridgeConfig.agentEnvAllow } : {}),
    ...(bridgeConfig.agentEnvBlock !== undefined ? { agentEnvBlock: bridgeConfig.agentEnvBlock } : {}),
    durableRootDir: durableRoot,
    queueDir,
    fenceDir,
    // Human interaction capability arrives as spawn env from the daemon, which
    // derives it from the channel registry's true capability probe (some
    // channel implements requestPermission) — the same fact source as every
    // daemon-side gate. Per-request fail-closed still covers unsupported
    // channels; this flag only means escalation MAY be routed somewhere.
    permissionInteractionCapable: coreEnv("BRIDGE_PERMISSION_INTERACTION_CAPABLE") === "1",
    // M1/G9: separate, truthful Elicitation capability derived from the same
    // daemon-side registry probe the permission flag uses. Never inferred from
    // permission support.
    elicitationInteractionCapable: coreEnv("BRIDGE_ELICITATION_FORM_CAPABLE") === "1",
    onPermissionRequest: async (payload) => {
      try {
        const result = await server.requestDaemon("resolvePermissionRequest", payload as unknown as import("../transport/bridge/bridge-protocol").ResolvePermissionRequestParams, { timeoutMs: 125_000 });
        const outcome = (result as { outcome?: unknown })?.outcome;
        if (outcome === "allow_once" || outcome === "allow_always" || outcome === "reject_once" || outcome === "reject_always" || outcome === "cancel") {
          return { outcome };
        }
        return { outcome: "reject_once" };
      } catch {
        return { outcome: "reject_once" };
      }
    },
    onElicitationRequest: async (payload, signal?: AbortSignal) => {
      // Request-scoped cancellation end-to-end: the worker tells us the agent
      // withdrew this elicitation/create, we carry the abort into
      // `requestDaemon`, which sends the bridge `cancelRpcId` frame, which makes
      // the daemon drop its pending bridge RPC. The broker then sees its own
      // cancel and unwinds instead of sitting out the broker deadline with the
      // renderer still live.
      try {
        const decision = await server.requestDaemon<{ action?: unknown }, "resolveElicitationRequest">("resolveElicitationRequest", payload as unknown as ResolveElicitationRequestParams, { timeoutMs: ELICITATION_RPC_TIMEOUT_MS, ...(signal ? { signal } : {}) });
        if (
          decision
          && typeof decision === "object"
          && (decision.action === "accept" || decision.action === "decline" || decision.action === "cancel")
        ) {
          return decision as { action: "accept" | "decline" | "cancel" };
        }
        return { action: "cancel" };
      } catch {
        return { action: "cancel" };
      }
    },
  });
  server = new BridgeServer(engine);
  const input = createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  await processBridgeInput({
    input,
    server,
    write: (chunk) => {
      process.stdout.write(chunk);
    },
  });
}

if (import.meta.main) {
  setLocale(resolveLocale({ configLanguage: process.env.XACPX_LANG }));
  await runBridgeMain();
}
