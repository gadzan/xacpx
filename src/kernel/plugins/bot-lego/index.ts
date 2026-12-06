import type { KernelPluginDefinition } from "../../plugin-host.js";
import type { Context } from "../../context.js";
import { GROUP_PLUGIN_ID, MEMORY_PLUGIN_ID, PERSONA_BOT_PLUGIN_ID, ROUTER_PLUGIN_ID, TOPIC_PLUGIN_ID } from "./ids.js";
import { pluginGroup } from "./group.js";
import { pluginMemory } from "./memory.js";
import { pluginPersonaBot } from "./persona-bot.js";
import { pluginRouter } from "./router.js";
import { pluginTopic } from "./topic.js";

export { BUILTIN_PLUGIN_STATE_FILE, loadBuiltinPluginState, persistBuiltinPluginEnabled } from "./state.js";
export {
  GROUP_PLUGIN_ID,
  MEMORY_PLUGIN_ID,
  OFFICIAL_BOT_PLUGIN_IDS,
  PERSONA_BOT_PLUGIN_ID,
  ROUTER_PLUGIN_ID,
  TOPIC_PLUGIN_ID,
} from "./ids.js";
export type { OfficialBotPluginConfig } from "./shared.js";

export interface OfficialBotPluginsOptions {
  getInstanceId?: () => string;
}

/** The five official blocks are ordinary PluginHost entries, not hidden built-ins. */
export function officialBotPluginDefinitions(options: OfficialBotPluginsOptions = {}): KernelPluginDefinition[] {
  const config = { getInstanceId: options.getInstanceId };
  const persona = Object.assign((ctx: Context) => pluginPersonaBot(ctx, config), { inject: pluginPersonaBot.inject });
  const memory = Object.assign((ctx: Context) => pluginMemory(ctx, config), { inject: pluginMemory.inject });
  const group = Object.assign((ctx: Context) => pluginGroup(ctx, config), { inject: pluginGroup.inject });
  const topic = Object.assign((ctx: Context) => pluginTopic(ctx, config), { inject: pluginTopic.inject });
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
  ];
}
