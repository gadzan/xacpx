import { createInterface } from "node:readline";
import { readFile } from "node:fs/promises";
import { statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";



import {
  normalizeBridgeAgentEnvList,
  normalizeBridgeByteLimit,
  normalizeBridgeNonInteractivePermissions,
  normalizeBridgePermissionMode,
  normalizeBridgePermissionPolicy,
  normalizeBridgeQueueOwnerTtlSeconds,
  normalizeBridgeSessionInitTimeoutMs,
} from "./bridge-env";
import { BridgeServer } from "./bridge-server";
import { BridgeRuntime } from "./bridge-runtime";
import { EngineRouter } from "./engine/engine-router";
import { SessionEngineBinding } from "./engine/session-engine-binding";
import { RuntimeEngine, defaultWorkerEntryCandidates } from "./engine/runtime-engine";
import { coreEnv } from "../runtime/core-env";
import { coreHomeDir } from "../runtime/core-home";
import { resolveAcpxHomeDir } from "../transport/acpx-session-files";
import { defaultAcpStateDir } from "../acp/acp-session-store";
import { createAcpxAgentRegistryLoader } from "../transport/agent-registry";
import { ensurePrivateRuntimeDir } from "../daemon/private-runtime-dir";
import { createQueueOwnerAdapterContext } from "../transport/queue-owner-adapter-context";
import { probeWindowsProcessIdentity } from "../process/windows-process-tree";
import { setLocale, resolveLocale } from "../i18n";
import type { NonInteractivePermissions, PermissionMode } from "../config/types";
import { ensureAgentOverlays, parseAgentOverlayEntries } from "../transport/acpx-agent-overlay";
import { ELICITATION_RPC_TIMEOUT_MS } from "../interactions/elicitation-interaction-broker.js";
import type { ResolveElicitationRequestParams } from "../transport/acpx-bridge/acpx-bridge-protocol";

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
  queueOwnerTtlSeconds: number | undefined;
  acpxMaxIncomingMessageBytes: number | undefined;
  acpxTerminalMaxOutputBytes: number | undefined;
  agentEnvAllow?: string[];
  agentEnvBlock?: string[];
}

/**
 * Resolve the bridge-wide config shared by the CLI and Runtime engines.
 * Resolved ONCE at startup (runBridgeMain) so the two engines cannot drift
 * (e.g. queueOwnerTtlSeconds honored by CLI but silently defaulted by
 * Runtime). The env reader is injectable for wiring tests.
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
    queueOwnerTtlSeconds: normalizeBridgeQueueOwnerTtlSeconds(
      readEnv("BRIDGE_QUEUE_OWNER_TTL_SECONDS"),
    ),
    acpxMaxIncomingMessageBytes: normalizeBridgeByteLimit(readEnv("BRIDGE_ACPX_MAX_MESSAGE_BYTES")),
    acpxTerminalMaxOutputBytes: normalizeBridgeByteLimit(readEnv("BRIDGE_ACPX_TERMINAL_MAX_OUTPUT_BYTES")),
    agentEnvAllow: normalizeBridgeAgentEnvList(readEnv("BRIDGE_AGENT_ENV_ALLOW")),
    agentEnvBlock: normalizeBridgeAgentEnvList(readEnv("BRIDGE_AGENT_ENV_BLOCK")),
  };
}

export async function runBridgeMain(): Promise<void> {
  // The console hands the bridge the exact overlay entries it needs; re-provisioning
  // here is idempotent and keeps standalone bridge invocations consistent.
  // Shared bridge config is resolved ONCE at startup (see
  // resolveBridgeSharedConfig) so the CLI and Runtime engines cannot drift.
  const bridgeConfig = resolveBridgeSharedConfig();
  const overlaysEnv = coreEnv("BRIDGE_AGENT_OVERLAYS");
  if (overlaysEnv) {
    await ensureAgentOverlays(parseAgentOverlayEntries(overlaysEnv));
    // The full argv list must not leak into the environment of the acpx/agent
    // children this bridge spawns (or hit Windows env-block size limits).
    delete process.env.XACPX_BRIDGE_AGENT_OVERLAYS;
  }
  let server: BridgeServer;
  const cliRuntime = new BridgeRuntime(coreEnv("BRIDGE_ACPX_COMMAND") ?? "acpx", undefined, undefined, {
      loadAgentRegistry: createAcpxAgentRegistryLoader(),
      permissionMode: bridgeConfig.permissionMode,
      nonInteractivePermissions: bridgeConfig.nonInteractivePermissions,
      permissionPolicy: bridgeConfig.permissionPolicy,
      queueOwnerTtlSeconds: bridgeConfig.queueOwnerTtlSeconds,
      acpxMaxIncomingMessageBytes: bridgeConfig.acpxMaxIncomingMessageBytes,
      acpxTerminalMaxOutputBytes: bridgeConfig.acpxTerminalMaxOutputBytes,
      sessionInitTimeoutMs: normalizeBridgeSessionInitTimeoutMs(
        coreEnv("BRIDGE_SESSION_INIT_TIMEOUT_MS"),
      ),
      createAdapterContext: ({ id, sessionKey, agentCommand }) => createQueueOwnerAdapterContext({
        id,
        sessionKey,
        agentCommand,
        launcherIdentity: async () => {
          if (process.platform !== "win32") return { pid: process.pid, creationDate: "0" };
          const identity = await probeWindowsProcessIdentity(process.pid);
          if (identity.status !== "found") throw new Error("bridge launcher identity is unavailable");
          return { pid: process.pid, creationDate: identity.identity.creationDate };
        },
        requestDaemon: (method, params) => server.requestDaemon(method, params as never),
        readCurrentGeneration: readBridgeGeneration,
      }),
    });
  // The CLI lane needs no wrapper: BridgeRuntime is itself the cli engine
  // (readonly kind = "cli").
  const cliEngine = cliRuntime;
  // Explicit production wiring (Activation-E/F/G): RuntimeEngine is now
  // instantiated alongside the CLI runtime and fronted by EngineRouter.
  // transport.engine selects the executor: "cli" pins CLI, "runtime" is
  // strict Runtime, and "auto" picks Runtime for eligible new sessions
  // (bridge transport + eligible permission/shape/record) else CLI.
  // engine=runtime strict mode works because the Router has a real
  // RuntimeEngine to route to.
  let engine: BridgeRuntime | EngineRouter = cliEngine;
  try {
    const workerEntry = defaultWorkerEntryCandidates().find((p) => {
      try { return statSync(p).isFile(); } catch { return false; }
    });
    if (workerEntry) {
      // The ACP session store is xacpx-owned: one record per logical session,
      // never the legacy `~/.acpx/sessions` tree.
      const bridgeStateDir = coreEnv("BRIDGE_STATE_DIR") ?? defaultAcpStateDir();
      // Queue journals and worker fences are xacpx-private coordination state:
      // they live under the xacpx-owned durable root, never inside upstream
      // acpx internals next to the sessions dir.
      const durableRoot = coreEnv("BRIDGE_RUNTIME_DURABLE_DIR") ?? join(coreHomeDir(homedir()), "runtime");
      // The durable root holds message journals + ownership fences whose only
      // access control is filesystem permissions: keep it user-private 0700
      // like the daemon runtime dir. Best-effort so a chmod failure never
      // bricks bridge startup; new subdirs are mkdir 0700 on write.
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
      const runtimeEngine = new RuntimeEngine({
        stateDir: bridgeStateDir,
        permissionMode: bridgeConfig.permissionMode,
        nonInteractivePermissions: bridgeConfig.nonInteractivePermissions,
        permissionPolicy: bridgeConfig.permissionPolicy,
        queueOwnerTtlSeconds: bridgeConfig.queueOwnerTtlSeconds,
        acpxMaxIncomingMessageBytes: bridgeConfig.acpxMaxIncomingMessageBytes,
        acpxTerminalMaxOutputBytes: bridgeConfig.acpxTerminalMaxOutputBytes,
        // Agent-child env policy (acpx 0.21). Absent on both sides keeps
        // upstream's inherit-everything default.
        ...(bridgeConfig.agentEnvAllow !== undefined ? { agentEnvAllow: bridgeConfig.agentEnvAllow } : {}),
        ...(bridgeConfig.agentEnvBlock !== undefined ? { agentEnvBlock: bridgeConfig.agentEnvBlock } : {}),
        durableRootDir: durableRoot,
        queueDir,
        fenceDir,
        // Human interaction capability arrives as spawn env from the daemon,
        // which derives it from the channel registry's true capability probe
        // (some channel implements requestPermission) — the same fact source
        // as every daemon-side gate. Per-request fail-closed still covers
        // unsupported channels; this flag only means escalation MAY be
        // Runtime-routed somewhere.
        permissionInteractionCapable: coreEnv("BRIDGE_PERMISSION_INTERACTION_CAPABLE") === "1",
        // M1/G9: separate, truthful Elicitation capability derived from the
        // same daemon-side registry probe the permission flag uses. Never
        // inferred from permission support.
        elicitationInteractionCapable: coreEnv("BRIDGE_ELICITATION_FORM_CAPABLE") === "1",
        onPermissionRequest: async (payload) => {
          try {
            const result = await server.requestDaemon("resolvePermissionRequest", payload as unknown as import("../transport/acpx-bridge/acpx-bridge-protocol").ResolvePermissionRequestParams, { timeoutMs: 125_000 });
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
          // Request-scoped cancellation end-to-end: the worker tells us the
          // agent withdrew this elicitation/create, we carry the abort into
          // `requestDaemon`, which sends the bridge `cancelRpcId` frame, which
          // makes the daemon drop its pending bridge RPC. The broker then sees
          // its own cancel and unwinds instead of sitting out the broker
          // deadline with the renderer still live.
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
      const binding = new SessionEngineBinding();
      engine = new EngineRouter(binding, cliEngine, runtimeEngine);
      try {
        console.error("[bridge] RuntimeEngine wired; queue priming available on daemon request");
      } catch {}
    }
  } catch (e) {
    try { console.error(`[bridge] RuntimeEngine not available, falling back to cli-only: ${e instanceof Error ? e.message : String(e)}`); } catch {}
  }
  server = new BridgeServer(engine as unknown as BridgeRuntime);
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

async function readBridgeGeneration(): Promise<string | null> {
  const path = coreEnv("BRIDGE_GENERATION_FILE");
  if (!path) return null;
  try {
    const value = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    return typeof value.generationId === "string" && value.terminating !== true ? value.generationId : null;
  } catch {
    return null;
  }
}

if (import.meta.main) {
  setLocale(resolveLocale({ configLanguage: process.env.XACPX_LANG }));
  await runBridgeMain();
}
