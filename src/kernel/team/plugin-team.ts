import {
  RpcError,
  type TeamRemoteCallRequest,
  type TeamRemoteEventRequest,
  type TeamRemoteHost as TeamRemoteHostContract,
  type TeamRemoteLinkClosedEvent,
  type TeamRemoteOpenRequest,
  type TeamRemoteSender,
  type TeamRemoteTransport,
} from "@ganglion/xacpx-relay-protocol";

import { symbols } from "cordis";

import type { AppConfig } from "../../config/types";
import type { Context } from "../context";
import type { KernelPluginDefinition } from "../plugin-host";
import type { PluginSqliteDb } from "../plugin-storage";
import { REMOTE_PLUGIN_ID, TEAM_PLUGIN_ID, TEAM_REMOTE_PLUGIN_ID } from "../plugins/official-ids";
import type { DbService } from "../../threads/db";
import type { ThreadsPlugin } from "../../threads/plugin/threads-plugin";
import { ensureTeamPluginSchema, migrateLegacyTeamTables } from "./team-db";
import { TeamRemoteHost } from "./team-remote-host";
import { TeamService } from "./team-service";

/**
 * Wave 2B (ARCH-003 D1/D8): transparent team becomes two first-class
 * official plugins instead of bootstrap direct mounts (G-S2).
 *
 * - `plugin-team` owns TeamService, the nine `team.*` RPCs under their
 *   original names, the HTTP team-tools surface (via the "team" service),
 *   role-prompt injection, the read-only role permission gate, lifecycle
 *   hooks, and its own SQLite file with the lossless legacy migration.
 * - `plugin-team-remote` owns TeamRemoteHost (B-side member execution) and
 *   the A-side transport hot-binding: the relay channel may announce a
 *   transport before the plugin is enabled (held pending and applied on
 *   init) and stopping the plugin unbinds the transport again, leaving
 *   local `plugin-team` fully usable on its own (E3).
 */

/** Cordis root-context symbol: the kernel's root context carries it. */
const ContextRoot = symbols.root;

/** Pending/live A-side transport shared between bootstrap wiring and the
 *  plugin-team-remote fiber. Created once per kernel boot. */
export interface TeamRemoteBinding {
  bind(transport: TeamRemoteTransport): void;
  /** Drop the pending transport (CR-017 P3-3): stale announcements must
   *  not resurrect on the next enable; the relay channel re-binds live. */
  unbind(): void;
  peek(): TeamRemoteTransport | undefined;
  subscribe(listener: (transport: TeamRemoteTransport) => void): () => void;
}

export function createTeamRemoteBinding(): TeamRemoteBinding {
  let current: TeamRemoteTransport | undefined;
  const listeners = new Set<(transport: TeamRemoteTransport) => void>();
  return {
    unbind() {
      current = undefined;
    },
    bind(transport) {
      current = transport;
      for (const listener of [...listeners]) listener(transport);
    },
    peek: () => current,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

/** Cross-plugin holders: plugin-team-remote runs under a different storage
 *  identity, so the shared handles (team database, TeamService instance)
 *  are published here by plugin-team and consumed under its hard
 *  dependency. All cleared on dispose; per-boot objects, never globals. */
export interface TeamPluginHolders {
  teamDb?: PluginSqliteDb;
  teamService?: TeamService;
  remoteHost?: TeamRemoteHost;
  pendingSender?: TeamRemoteSender;
}

/**
 * Stable delegating proxy for the relay channel's B-side host reference.
 * The channel captures `teamRemoteHost` once at start; plugins enable after
 * kernel setup and can be disabled at runtime, so the channel talks to
 * this proxy and the proxy forwards to the live host (or fails closed /
 * queues the sender while plugin-team-remote is absent).
 */
export function createTeamRemoteHostProxy(holders: TeamPluginHolders): TeamRemoteHostContract {
  const unavailable = (): never => {
    throw new RpcError("team-remote-unavailable", "plugin-team-remote is not enabled on this instance");
  };
  const host = (): TeamRemoteHost | undefined => holders.remoteHost;
  return {
    setSender(sender) {
      const live = host();
      if (live) live.setSender(sender);
      else holders.pendingSender = sender;
    },
    handleOpen(request: TeamRemoteOpenRequest) {
      const live = host();
      if (!live?.handleOpen) return unavailable();
      return live.handleOpen(request);
    },
    handleCall(request: TeamRemoteCallRequest) {
      const live = host();
      if (!live?.handleCall) return unavailable();
      return live.handleCall(request);
    },
    handleEvent(request: TeamRemoteEventRequest) {
      // The live host subscribes to kernel events itself; it may not expose
      // a handleEvent method at all, which the contract allows.
      return (host() as TeamRemoteHostContract | undefined)?.handleEvent?.(request);
    },
    onLinkClosed(event: TeamRemoteLinkClosedEvent) {
      (host() as TeamRemoteHostContract | undefined)?.onLinkClosed?.(event);
    },
    onDisconnected() {
      return (host() as TeamRemoteHostContract | undefined)?.onDisconnected?.();
    },
    dispose() {
      return host()?.dispose?.();
    },
    // flushOutbox/sweepExpiredLinks are not on the relay-protocol contract
    // (channel-relay never calls them), but bootstrap wiring and host
    // tests drive them directly on the exposed host.
    flushOutbox() {
      const live = host();
      if (live) live.flushOutbox();
    },
    sweepExpiredLinks() {
      const live = host();
      if (live) live.sweepExpiredLinks();
    },
    // Test/host probe parity with the pre-plugin exposed host: report
    // whether the live host's outbox timer is armed.
    get timer() {
      const live = host() as unknown as { timer?: unknown } | undefined;
      return live?.timer;
    },
  } as TeamRemoteHostContract & { flushOutbox(): void; sweepExpiredLinks(): void };
}

export interface OfficialTeamPluginsOptions {
  getInstanceId: () => string;
  config?: AppConfig;
  isTeamRemoteEnabled: () => boolean;
  linkTtlDays?: number;
  binding: TeamRemoteBinding;
  holders: TeamPluginHolders;
}

/**
 * plugin-team component. The body runs while the plugin fiber is still
 * LOADING (before its own child service activates), so nothing here may
 * read the TeamService instance synchronously: the provider/align wiring
 * waits in `ctx.inject(["team"], …)`, which Cordis fires once the child
 * fiber is ACTIVE and `ctx.get("team")` resolves (verified by probe:
 * synchronous gets stay undefined; the inject callback sees the live
 * service). The runtime tools host reads `ctx.get("team", false)` per
 * call and resolves it the same way. Do NOT add "team" to this
 * component's inject: the fiber would wait on its own child service
 * and never activate the body at all.
 */
function teamPluginComponent(ctx: Context, options: OfficialTeamPluginsOptions): void {
  if (!ctx.storage) throw new RpcError("plugin-storage-unavailable", "plugin-team requires plugin storage");
  const teamDb = ctx.storage.openSqlite("team");
  ensureTeamPluginSchema(teamDb);
  // Lossless搬迁 must finish before TeamService reconciles dispatches.
  migrateLegacyTeamTables(ctx.db as unknown as DbService, teamDb);
  options.holders.teamDb = teamDb;
  // Cordis isolates service names per plugin fiber: a child TeamService
  // created under this scoped context registers "team" only in this
  // plugin's isolate table, invisible to the runtime tools host on the
  // root context. Construct it on the ROOT context instead (the same
  // pattern kernelExtensions uses: a root fiber's service, visible to
  // every plugin via ctx.get). The mount is registered as an effect of
  // this plugin fiber, so disabling plugin-team tears the root fiber
  // down with it.
  const rootCtx = (ctx as unknown as { [ContextRoot]: Context })[ContextRoot] ?? ctx;
  const teamFiber = rootCtx.plugin(TeamService, {
    getInstanceId: options.getInstanceId,
    teamDb,
    ...(options.config ? { config: options.config } : {}),
    isTeamRemoteEnabled: options.isTeamRemoteEnabled,
  });
  // The root fiber is NOT a child of this plugin fiber, so bind its
  // teardown to this component's dispose: without this, disabling
  // plugin-team would close its storage while the service (and its
  // RPC registrations) kept answering against a closed database.
  ctx.effect(() => () => { void teamFiber.dispose(); }, "plugin-team-service-fiber");
  ctx.inject(["team"], (subCtx) => {
    const service = subCtx.get("team") as TeamService;
    options.holders.teamService = service;
    service.alignInstanceId(options.getInstanceId());
    try {
      service.sweepOrphanMembers();
    } catch (error) {
      subCtx.logger.warn(`team orphan-member sweep failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    const threads = subCtx.threads as unknown as ThreadsPlugin;
    const removeProvider = threads.registerTeamProvider({
      isMemberThread: (threadId) => service.isTeamMemberThread(threadId),
      applyRolePermission: (threadId, override, runtimeConfig) =>
        service.applyTeamRolePermission(threadId, override, runtimeConfig),
    });
    subCtx.effect(() => () => {
      removeProvider();
      if (options.holders.teamService === service) options.holders.teamService = undefined;
    }, "plugin-team-provider");
  });
  ctx.effect(() => () => {
    if (options.holders.teamDb === teamDb) options.holders.teamDb = undefined;
  }, "plugin-team-db-holder");
}

/** plugin-team-remote component: injects the live "team" service (hard
 *  dependency), so the body only runs once plugin-team is ACTIVE and
 *  both the shared database handle and TeamService are published. */
function teamRemotePluginComponent(ctx: Context, options: OfficialTeamPluginsOptions): void {
  {
    const teamDb = options.holders.teamDb;
    if (!teamDb) {
      throw new Error("plugin-team-remote requires plugin-team's team database; enable plugin-team first");
    }
    const host = new TeamRemoteHost({
      ctx,
      db: ctx.db as unknown as DbService,
      teamDb,
      threads: ctx.threads as unknown as ThreadsPlugin,
      getInstanceId: options.getInstanceId,
      enabled: options.isTeamRemoteEnabled,
      ...(options.config ? { config: options.config } : {}),
      ...(options.linkTtlDays !== undefined ? { linkTtlDays: options.linkTtlDays } : {}),
    });
    options.holders.remoteHost = host;
    if (options.holders.pendingSender) {
      const sender = options.holders.pendingSender;
      options.holders.pendingSender = undefined;
      host.setSender(sender);
    }
    const applyTransport = (transport: TeamRemoteTransport): void => {
      options.holders.teamService?.setRemoteTransport(transport);
      host.flushOutbox();
    };
    const unsubscribe = options.binding.subscribe(applyTransport);
    const pending = options.binding.peek();
    if (pending) applyTransport(pending);
    ctx.effect(() => () => {
      unsubscribe();
      options.binding.unbind();
      options.holders.teamService?.clearRemoteTransport();
      if (options.holders.remoteHost === host) options.holders.remoteHost = undefined;
      void host.dispose();
    }, "plugin-team-remote-host");
  }
}

/** Wave 2B definitions, registered in bootstrap stage 2 alongside the
 *  capability blocks so `plugin-remote` is enabled before its dependent. */
export function officialTeamPluginDefinitions(options: OfficialTeamPluginsOptions): KernelPluginDefinition[] {
  return [
    {
      id: TEAM_PLUGIN_ID,
      name: "Team",
      version: "1.0.0",
      component: Object.assign((ctx: Context) => teamPluginComponent(ctx, options), {
        inject: ["db", "threads"],
      }),
      rpcPrefixes: ["team."],
    },
    {
      id: TEAM_REMOTE_PLUGIN_ID,
      name: "Team Remote",
      version: "1.0.0",
      component: Object.assign((ctx: Context) => teamRemotePluginComponent(ctx, options), {
        // "team" (plugin-team's live service): the body must run only
        // after plugin-team is ACTIVE so holders.teamDb/teamService exist.
        inject: ["db", "threads", "team"],
      }),
      requires: [TEAM_PLUGIN_ID, REMOTE_PLUGIN_ID],
    },
  ];
}
