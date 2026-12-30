import type { Context } from "../../context.js";
import type { KernelPluginDefinition } from "../../plugin-host.js";
import { botLifecyclePlugin, type BotLifecyclePluginOptions } from "./bot-lifecycle-plugin.js";
import { groupOrchestratorPlugin, type GroupOrchestratorPluginOptions } from "./group-orchestrator-plugin.js";
import { topicManagerPlugin, type TopicManagerPluginOptions } from "./topic-manager-plugin.js";
import type { TopicAutoTitleOptions } from "./topic-auto-title.js";
import type { SettingsStore } from "../settings-plugin.js";
import { tracePlugin, type TracePluginOptions } from "./trace-plugin.js";
import {
  BOT_LIFECYCLE_PLUGIN_ID, GROUP_ORCHESTRATOR_PLUGIN_ID, TOPIC_MANAGER_PLUGIN_ID, TRACE_PLUGIN_ID, WORKTREE_PLUGIN_ID,
} from "./ids.js";
import { worktreePlugin, type WorktreePluginOptions } from "./worktree-plugin.js";
import { USAGE_PLUGIN_ID } from "../capabilities/ids.js";

export {
  BOT_LIFECYCLE_PLUGIN_ID, GROUP_ORCHESTRATOR_PLUGIN_ID, OFFICIAL_WAVE3_PLUGIN_IDS, TOPIC_MANAGER_PLUGIN_ID,
  TRACE_PLUGIN_ID, WORKTREE_PLUGIN_ID,
} from "./ids.js";

export interface OfficialWave3PluginsOptions {
  getInstanceId?: () => string;
  stateDir: string;
  /** Settings store backing the shared lightweight direct-model config. */
  store?: SettingsStore;
  /** TOPIC-004 auto-title seams. */
  autoTitle?: TopicAutoTitleOptions;
}

/** Wave 3 lifecycle, orchestration, topic, worktree and trace blocks. */
export function officialWave3PluginDefinitions(options: OfficialWave3PluginsOptions): KernelPluginDefinition[] {
  const common = { getInstanceId: options.getInstanceId, stateDir: options.stateDir };
  const botLifecycle = Object.assign(
    (ctx: Context) => botLifecyclePlugin(ctx, common satisfies BotLifecyclePluginOptions),
    { inject: botLifecyclePlugin.inject },
  );
  const groupOrchestrator = Object.assign(
    (ctx: Context) => groupOrchestratorPlugin(ctx, common satisfies GroupOrchestratorPluginOptions),
    { inject: groupOrchestratorPlugin.inject },
  );
  const topicManagerOptions: TopicManagerPluginOptions = {
    ...common,
    ...(options.store ? { store: options.store } : {}),
    ...(options.autoTitle ? { autoTitle: options.autoTitle } : {}),
  };
  const topicManager = Object.assign(
    (ctx: Context) => topicManagerPlugin(ctx, topicManagerOptions),
    { inject: topicManagerPlugin.inject },
  );
  const worktree = Object.assign(
    (ctx: Context) => worktreePlugin(ctx, common satisfies WorktreePluginOptions),
    { inject: worktreePlugin.inject },
  );
  const trace = Object.assign(
    (ctx: Context) => tracePlugin(ctx, common satisfies TracePluginOptions),
    { inject: tracePlugin.inject },
  );
  return [
    {
      id: BOT_LIFECYCLE_PLUGIN_ID, name: "Bot Lifecycle", version: "1.0.0", component: botLifecycle,
      rpcPrefixes: ["plugin.bots."],
    },
    {
      id: GROUP_ORCHESTRATOR_PLUGIN_ID, name: "Group Orchestrator", version: "1.0.0", component: groupOrchestrator,
      rpcPrefixes: ["plugin.groups."],
    },
    {
      id: TOPIC_MANAGER_PLUGIN_ID, name: "Topic Manager", version: "1.0.0", component: topicManager,
      rpcPrefixes: ["plugin.topics."],
      // Deleting a topic also cleans up its bound worktree; without that block
      // the topic still deletes, the worktree is simply left on disk.
      optionalRequires: [WORKTREE_PLUGIN_ID],
    },
    {
      id: WORKTREE_PLUGIN_ID, name: "Worktree", version: "1.0.0", component: worktree,
      rpcPrefixes: ["plugin.worktree."],
    },
    {
      id: TRACE_PLUGIN_ID, name: "Trace", version: "1.0.0", component: trace,
      rpcPrefixes: ["plugin.trace."],
      // Trace enriches its detail with token usage when that block is present.
      optionalRequires: [USAGE_PLUGIN_ID],
    },
  ];
}
