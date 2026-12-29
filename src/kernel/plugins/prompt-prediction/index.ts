import type { KernelPluginDefinition } from "../../plugin-host.js";
import { PROMPT_PREDICTION_PLUGIN_ID } from "../official-ids.js";
import { promptPredictionPlugin, type PromptPredictionPluginOptions } from "./prediction-plugin.js";

export { PROMPT_PREDICTION_PLUGIN_ID } from "../official-ids.js";
export {
  promptPredictionPlugin,
  readPredictionThreadFromDb,
  type PredictionThreadReader,
  type PredictionThreadSnapshot,
  type PromptPredictionPluginOptions,
  type PromptPredictionProbeFn,
} from "./prediction-plugin.js";
export {
  PREDICTION_DIRECT_SETTINGS_KEY,
  PREDICTION_GENERAL_SETTINGS_KEY,
} from "./prediction-settings.js";

/** Official fragment definition for the 12th domain (single-fragment domain). */
export function officialPromptPredictionPluginDefinitions(
  options: PromptPredictionPluginOptions,
): KernelPluginDefinition[] {
  const component = Object.assign(
    (ctx: Parameters<typeof promptPredictionPlugin>[0]) => promptPredictionPlugin(ctx, options),
    { inject: promptPredictionPlugin.inject },
  );
  return [
    {
      id: PROMPT_PREDICTION_PLUGIN_ID,
      name: "Prompt prediction",
      version: "1.0.0",
      component,
      rpcPrefixes: ["plugin.prompt_prediction."],
    },
  ];
}
