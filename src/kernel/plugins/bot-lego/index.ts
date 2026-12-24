import type { KernelPluginDefinition } from "../../plugin-host.js";
import type { Context } from "../../context.js";
import { BOT_CAPABILITIES_PLUGIN_ID, GROUP_PLUGIN_ID, MEMORY_PLUGIN_ID, PERSONA_BOT_PLUGIN_ID, ROUTER_PLUGIN_ID, TOPIC_PLUGIN_ID } from "./ids.js";
import { pluginBotCapabilities } from "./bot-capabilities.js";
import { pluginGroup } from "./group.js";
import { pluginMemory } from "./memory.js";
import { pluginPersonaBot } from "./persona-bot.js";
import { pluginRouter } from "./router.js";
import { pluginTopic } from "./topic.js";
import { SCHEDULER_PLUGIN_ID } from "../scheduler-plugin.js";

export { BUILTIN_PLUGIN_STATE_FILE, loadBuiltinPluginState, loadBuiltinPluginStateSnapshot, persistBuiltinPluginEnabled } from "./state.js";
export {
  BOT_CAPABILITIES_PLUGIN_ID,
  GROUP_PLUGIN_ID,
  MEMORY_PLUGIN_ID,
  OFFICIAL_BOT_PLUGIN_IDS,
  PERSONA_BOT_PLUGIN_ID,
  ROUTER_PLUGIN_ID,
  TOPIC_PLUGIN_ID,
} from "./ids.js";
export type { OfficialBotPluginConfig } from "./shared.js";
import type { OfficialBotPluginConfig } from "./shared.js";
export { BUILTIN_BOT_PACKS, BotCapabilitiesStore, type BotCapabilityPack, type BotRoutineItem, type BotTodoItem, type BotTodoStatus } from "./bot-capabilities-store.js";

export interface OfficialBotPluginsOptions {
  getInstanceId?: () => string;
  /** Directory holding the capabilities SQLite file; defaults to core home / ephemeral storage. */
  stateDir?: string;
}

/** The official blocks are ordinary PluginHost entries, not hidden built-ins. */
export function officialBotPluginDefinitions(options: OfficialBotPluginsOptions = {}): KernelPluginDefinition[] {
  const config: OfficialBotPluginConfig & { stateDir?: string } = { getInstanceId: options.getInstanceId, stateDir: options.stateDir };
  const persona = Object.assign((ctx: Context) => pluginPersonaBot(ctx, config), { inject: pluginPersonaBot.inject });
  const memory = Object.assign((ctx: Context) => pluginMemory(ctx, config), { inject: pluginMemory.inject });
  const group = Object.assign((ctx: Context) => pluginGroup(ctx, config), { inject: pluginGroup.inject });
  const topic = Object.assign((ctx: Context) => pluginTopic(ctx, config), { inject: pluginTopic.inject });
  const capabilities = Object.assign((ctx: Context) => pluginBotCapabilities(ctx, config), { inject: pluginBotCapabilities.inject });
  return [
    { id: ROUTER_PLUGIN_ID, name: "Router", version: "1.0.0", component: pluginRouter },
    {
      id: PERSONA_BOT_PLUGIN_ID,
      name: "Persona Bot",
      version: "1.0.0",
      component: persona,
      rpcPrefixes: ["plugin.persona_bot."],
    },
    {
      id: MEMORY_PLUGIN_ID,
      name: "Memory",
      version: "1.0.0",
      component: memory,
      rpcPrefixes: ["plugin.memory."],
    },
    {
      id: GROUP_PLUGIN_ID,
      name: "Group",
      version: "1.0.0",
      component: group,
      rpcPrefixes: ["plugin.group."],
    },
    {
      id: TOPIC_PLUGIN_ID,
      name: "Topic",
      version: "1.0.0",
      component: topic,
      rpcPrefixes: ["plugin.topic."],
    },
    {
      id: BOT_CAPABILITIES_PLUGIN_ID,
      name: "Bot Capabilities",
      version: "1.0.0",
      component: capabilities,
      rpcPrefixes: ["plugin.bot_caps."],
      // It projects routines and memory into a turn, but both lookups already
      // degrade to "not available" when those blocks are absent or disabled.
      optionalRequires: [SCHEDULER_PLUGIN_ID, MEMORY_PLUGIN_ID],
    },
  ];
}
