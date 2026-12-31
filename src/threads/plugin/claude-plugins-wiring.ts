import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { ClaudeLocalPluginRef } from "../../acp/native-acp-runtime";

export type { ClaudeLocalPluginRef };
import { ClaudePluginStore, resolveEffectiveClaudePlugins } from "../../claude-plugins/index";
import type { InstalledPluginsRegistry, ResolveEffectiveClaudePluginsQuery } from "../../claude-plugins/index";
import { coreHomeDir } from "../../runtime/core-home";

/** Kernel plugin id that owns the Claude plugin domain (CP-012). */
export const CLAUDE_PLUGINS_KERNEL_PLUGIN_ID = "plugin-claude-plugins";

export interface ClaudePluginResolution {
  claudePlugins?: readonly ClaudeLocalPluginRef[];
  claudePluginsFingerprint?: string;
  claudePluginStateRoot?: string;
}

export interface ResolveClaudePluginsInput {
  driver?: string;
  agent?: string;
  workspaceId?: string;
  botId?: string;
  readOnly?: boolean;
  remoteExecution?: boolean;
  coreHome?: string;
  runtimeRoot?: string;
  /** Explicit plugin state root override (wins over coreHome/runtimeRoot derivation). */
  claudePluginStateRoot?: string;
  ctx?: unknown;
}

export type ClaudePluginsResolver = (
  input: ResolveClaudePluginsInput,
) => Promise<ClaudePluginResolution> | ClaudePluginResolution;

interface PluginHostLike {
  has?(id: string): boolean;
  list?(): readonly { id: string; enabled?: boolean }[];
}

function ctxGet(ctx: unknown, name: string): unknown {
  if (!ctx || typeof ctx !== "object") return undefined;
  const get = (ctx as { get?: unknown }).get;
  if (typeof get !== "function") return undefined;
  // A throwing get() propagates: the caller fail-closes (CP-014 R2 P3).
  return (get as (key: string, required: boolean) => unknown).call(ctx, name, false);
}

/**
 * True only when the kernel explicitly reports the Claude plugin domain as
 * registered-but-disabled. Unknown host (or unmounted service) allows
 * resolution so isolated unit tests and partial kernels keep working.
 */
export function claudePluginsDomainDisabled(ctx: unknown): boolean {
  let host: PluginHostLike | undefined;
  try {
    host = ctxGet(ctx, "plugins") as PluginHostLike | undefined;
  } catch {
    // CP-014 R2 P3: a present-but-throwing plugins service fail-closes.
    return true;
  }
  if (!host) return false;
  try {
    if (typeof host.has === "function" && host.has(CLAUDE_PLUGINS_KERNEL_PLUGIN_ID)) {
      if (typeof host.list === "function") {
        const entry = host.list().find((plugin) => plugin.id === CLAUDE_PLUGINS_KERNEL_PLUGIN_ID);
        if (entry) return entry.enabled !== true;
      }
      return false;
    }
    if (typeof host.list === "function") {
      const entry = host.list().find((plugin) => plugin.id === CLAUDE_PLUGINS_KERNEL_PLUGIN_ID);
      if (entry) return entry.enabled !== true;
    }
  } catch {
    return true;
  }
  return false;
}

export function claudePluginStateRootFor(coreHome?: string, runtimeRoot?: string): string {
  if (coreHome) return join(coreHome, "claude-plugins");
  // bootstrap passes runtimeRoot = stateDir (= <xacpxHome>), matching
  // ClaudePluginStore's join(home, "claude-plugins") exactly (CP-014 R2 P1-1).
  if (runtimeRoot) return join(runtimeRoot, "claude-plugins");
  return join(coreHomeDir(homedir()), "claude-plugins");
}

/**
 * Production resolver (CP-014 PR-2B). Pure read path: a missing
 * `claude-plugins` directory returns empty without creating anything, so
 * cold sessions keep their exact pre-existing identity and env hash.
 */
export async function resolveClaudePluginsForSession(
  input: ResolveClaudePluginsInput,
  seams: {
    store?: ClaudePluginStore;
    readRegistry?: (rootDir: string) => Promise<InstalledPluginsRegistry | undefined>;
  } = {},
): Promise<ClaudePluginResolution> {
  const driver = input.driver ?? input.agent;
  if (driver !== "claude") return {};
  if (input.remoteExecution === true) return {};
  if (claudePluginsDomainDisabled(input.ctx)) return {};

  const stateRoot = input.claudePluginStateRoot ?? claudePluginStateRootFor(input.coreHome, input.runtimeRoot);
  let registry: InstalledPluginsRegistry | undefined;
  if (seams.readRegistry) {
    registry = await seams.readRegistry(stateRoot);
  } else if (seams.store) {
    registry = resolve(seams.store.rootDir) === resolve(stateRoot)
      ? await seams.store.getInstalledRegistry()
      : await new ClaudePluginStore({ xacpxHome: dirname(stateRoot) }).getInstalledRegistry();
  } else {
    if (!existsSync(join(stateRoot, "installed.json"))) return {};
    registry = await new ClaudePluginStore({ xacpxHome: dirname(stateRoot) }).getInstalledRegistry();
  }
  if (!registry) return {};

  const query: ResolveEffectiveClaudePluginsQuery = {
    ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
    ...(input.botId ? { botId: input.botId } : {}),
    ...(input.readOnly === true ? { readOnly: true } : {}),
  };
  const effective = resolveEffectiveClaudePlugins(registry, query);
  if (effective.plugins.length === 0) return {};
  return {
    claudePlugins: effective.plugins.map((plugin) => ({ type: "local" as const, path: plugin.installPath })),
    claudePluginsFingerprint: effective.fingerprint,
    claudePluginStateRoot: stateRoot,
  };
}

/** Default seam used by scheduler/transport when no custom resolver is injected. */
export const defaultClaudePluginsResolver: ClaudePluginsResolver = (input) => resolveClaudePluginsForSession(input);

/** Bot binding identity for a thread: topic threads inherit the parent Bot. */
export function botBindingIdForThread(thread: { id: string; parentThreadId?: string }): string {
  const parent = thread.parentThreadId;
  return typeof parent === "string" && parent.length > 0 ? parent : thread.id;
}

/** Read-only verdict shared by scheduler wiring (fail-closed). */
export function isReadOnlyClaudeResolution(input: {
  permissionMode?: string;
  threadPermissionMode?: string;
  autoReviewSession?: boolean;
  executionPolicy?: string;
}): boolean {
  if (input.autoReviewSession === true) return true;
  if (input.executionPolicy) return true;
  if (input.threadPermissionMode === "plan") return true;
  return input.permissionMode === "approve-reads" || input.permissionMode === "deny-all";
}
