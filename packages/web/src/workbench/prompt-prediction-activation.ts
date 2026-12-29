import type { BuiltInPluginActivation } from "../thread/plugin-ui";
import { PLUGIN_ID } from "../thread/plugin-gate";
import type { GhostSuggestionContext } from "../lib/composer-ghost";

/**
 * Official front-end face of `plugin-prompt-prediction` (PRED-008): a
 * zero-privilege ghost provider. The activation registers data + RPC
 * callbacks only; the composer host owns election, sequencing, timers
 * and the DOM, so a hot-disable (fiber dispose) removes the suggestion
 * with no residue. Generation itself stays behind the backend fences:
 * every call carries the thread fingerprint and any drift answers null.
 */
interface PredictionGetResult {
  prediction: string | null;
  revision?: number;
  retryable?: boolean;
}

function fingerprint(ctx: GhostSuggestionContext): Record<string, unknown> {
  return {
    ...(ctx.instanceId ? { instanceId: ctx.instanceId } : {}),
    threadId: ctx.threadId,
    revision: ctx.revision,
    clearEpoch: ctx.clearEpoch,
    agent: ctx.agent,
    ...(ctx.workspaceId ? { workspaceId: ctx.workspaceId } : {}),
  };
}

export function promptPredictionActivations(): BuiltInPluginActivation[] {
  return [
    {
      id: "prompt-prediction-ui",
      name: "Prompt prediction",
      pluginId: PLUGIN_ID.promptPrediction,
      activate: (ui) => {
        ui.registerComposerGhostSuggestion({
          id: "prompt-prediction",
          suggest: async (ctx) => {
            const result = await ui.rpc<PredictionGetResult>("plugin.prompt_prediction.get", {
              ...fingerprint(ctx),
              ...(ctx.cacheOnly ? { cacheOnly: true } : {}),
            });
            return {
              prediction: typeof result?.prediction === "string" ? result.prediction : null,
              retryable: result?.retryable === true,
            };
          },
          onDismiss: (ctx) => {
            void ui.rpc("plugin.prompt_prediction.dismiss", fingerprint(ctx)).catch(() => undefined);
          },
          onCancel: (ctx) => {
            void ui.rpc("plugin.prompt_prediction.cancel", fingerprint(ctx)).catch(() => undefined);
          },
        });
      },
    },
  ];
}
