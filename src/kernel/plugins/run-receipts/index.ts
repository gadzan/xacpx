import type { Context } from "../../context.js";
import type { KernelPluginDefinition } from "../../plugin-host.js";
import { runReceiptsPlugin, type RunReceiptsPluginOptions } from "./run-receipts-plugin.js";

export {
  OFFICIAL_RUN_RECEIPTS_PLUGIN_IDS,
  RUN_RECEIPT_STATUSES,
  RUN_RECEIPTS_PLUGIN_ID,
  MAX_REPORT_CHARS,
} from "./ids.js";
export type {
  RunReceipt,
  RunReport,
  RunReceiptStatus,
  RunReceiptTaskScope,
  RunReceiptTaskVerifier,
  RunReceiptTestProvider,
  RunReceiptTestProviderInput,
  RunReceiptTestProviderResult,
  RunReceiptWorkspaceSnapshot,
} from "./ids.js";
export { runReceiptsPlugin, type RunReceiptsPluginOptions } from "./run-receipts-plugin.js";
export { RunReceiptStore } from "./run-receipts-store.js";

export interface OfficialRunReceiptsPluginsOptions {
  getInstanceId?: () => string;
  provider?: RunReceiptsPluginOptions["provider"];
  verifyTask?: RunReceiptsPluginOptions["verifyTask"];
  stepKey?: RunReceiptsPluginOptions["stepKey"];
}

export function officialRunReceiptsPluginDefinitions(
  options: OfficialRunReceiptsPluginsOptions,
): KernelPluginDefinition[] {
  const receipts = Object.assign(
    (ctx: Context) => runReceiptsPlugin(ctx, {
      getInstanceId: options.getInstanceId,
      ...(options.provider ? { provider: options.provider } : {}),
      ...(options.verifyTask ? { verifyTask: options.verifyTask } : {}),
      ...(options.stepKey ? { stepKey: options.stepKey } : {}),
    }),
    { inject: runReceiptsPlugin.inject },
  );
  return [{
    id: "plugin-run-receipts",
    name: "Run Receipts",
    version: "1.0.0",
    component: receipts,
    rpcPrefixes: ["plugin.run-receipts."],
  }];
}
