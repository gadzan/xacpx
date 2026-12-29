import { CORE_RPCS, RpcError, type JsonValue } from "@ganglion/xacpx-relay-protocol";

import type { KernelPlugin } from "./shared.js";
import { assertLocalInstance } from "./shared.js";
import {
  AUTO_REVIEW_DIRECT_SETTINGS_KEY,
  mergeDirectAutoReviewUpdate,
  toDirectAutoReviewConfigView,
} from "./auto-review-settings.js";
import {
  PREDICTION_DIRECT_SETTINGS_KEY,
  PREDICTION_GENERAL_SETTINGS_KEY,
  mergePredictionDirectUpdate,
  mergePredictionGeneralUpdate,
  toPredictionDirectConfigView,
  toPredictionGeneralView,
} from "./prompt-prediction/prediction-settings.js";

export type SettingsScope = "user" | "instance";

export interface SettingsStore {
  get(scope: SettingsScope, instanceId: string | undefined, key?: string): Promise<unknown>;
  /** Returns the new revision. `expectedRevision` is enforced by the store. */
  update(
    scope: SettingsScope,
    instanceId: string | undefined,
    key: string,
    value: unknown,
    expectedRevision?: number,
  ): Promise<number>;
}

export interface SettingsPluginOptions {
  localInstanceId?: string;
  store?: SettingsStore;
  /** Explicit test switch: permit http loopback autoReview.direct base URLs. */
  allowLoopbackHttp?: boolean;
}

interface StoredValue {
  value: unknown;
  revision: number;
}

function memoryStore(): SettingsStore {
  const buckets = new Map<string, Map<string, StoredValue>>();
  const bucket = (scope: SettingsScope, instanceId: string | undefined): Map<string, StoredValue> => {
    const id = `${scope}:${scope === "instance" ? instanceId ?? "" : "*"}`;
    let values = buckets.get(id);
    if (!values) {
      values = new Map();
      buckets.set(id, values);
    }
    return values;
  };
  return {
    async get(scope, instanceId, key) {
      const values = bucket(scope, instanceId);
      if (key !== undefined) return values.get(key)?.value ?? null;
      return Object.fromEntries([...values].map(([entryKey, entry]) => [entryKey, entry.value]));
    },
    async update(scope, instanceId, key, value, expectedRevision) {
      const values = bucket(scope, instanceId);
      const current = values.get(key);
      if (expectedRevision !== undefined && current?.revision !== expectedRevision) {
        throw new RpcError("stale-settings", "settings changed since they were read");
      }
      const revision = (current?.revision ?? 0) + 1;
      values.set(key, { value, revision });
      return revision;
    },
  };
}

/** User/instance scoped key-value settings with optimistic revision checks. */
export const settingsPlugin: KernelPlugin<SettingsPluginOptions> = (ctx, options = {}) => {
  const store = options.store ?? memoryStore();

  const isDirectKey = (scope: SettingsScope, key: string | undefined): boolean =>
    scope === "instance" && (key === AUTO_REVIEW_DIRECT_SETTINGS_KEY || key === PREDICTION_DIRECT_SETTINGS_KEY);

  const isGeneralKey = (scope: SettingsScope, key: string | undefined): boolean =>
    scope === "instance" && key === PREDICTION_GENERAL_SETTINGS_KEY;

  ctx.rpc.register(CORE_RPCS["settings.get"], async (input) => {
    assertLocalInstance(input.instanceId, options.localInstanceId);
    const raw = await store.get(input.scope, input.instanceId, input.key);
    // Read redaction applies at ANY scope for this reserved key: the stored
    // shape carries a write-only credential and must never echo, even if a
    // caller persisted it under the user scope by mistake.
    if (input.key === AUTO_REVIEW_DIRECT_SETTINGS_KEY) {
      // PR-2: the read view physically excludes apiKey (hasApiKey only).
      return { value: toDirectAutoReviewConfigView(raw) as unknown as JsonValue };
    }
    if (input.key === PREDICTION_DIRECT_SETTINGS_KEY) {
      // PRED-004: same write-only credential discipline as autoReview.direct.
      return { value: toPredictionDirectConfigView(raw) as unknown as JsonValue };
    }
    if (input.key === PREDICTION_GENERAL_SETTINGS_KEY) {
      return { value: toPredictionGeneralView(raw) as unknown as JsonValue };
    }
    if (input.key === undefined && raw && typeof raw === "object" && !Array.isArray(raw)) {
      const all = { ...(raw as Record<string, unknown>) };
      if (AUTO_REVIEW_DIRECT_SETTINGS_KEY in all) {
        all[AUTO_REVIEW_DIRECT_SETTINGS_KEY] = toDirectAutoReviewConfigView(all[AUTO_REVIEW_DIRECT_SETTINGS_KEY]);
      }
      if (PREDICTION_DIRECT_SETTINGS_KEY in all) {
        all[PREDICTION_DIRECT_SETTINGS_KEY] = toPredictionDirectConfigView(all[PREDICTION_DIRECT_SETTINGS_KEY]);
      }
      if (PREDICTION_GENERAL_SETTINGS_KEY in all) {
        all[PREDICTION_GENERAL_SETTINGS_KEY] = toPredictionGeneralView(all[PREDICTION_GENERAL_SETTINGS_KEY]);
      }
      return { value: all as JsonValue };
    }
    return { value: raw as JsonValue };
  });

  ctx.rpc.register(CORE_RPCS["settings.update"], async (input) => {
    assertLocalInstance(input.instanceId, options.localInstanceId);
    if (isGeneralKey(input.scope, input.key)) {
      const previous = await store.get(input.scope, input.instanceId, input.key);
      const merged = mergePredictionGeneralUpdate(previous, input.value);
      return {
        revision: await store.update(
          input.scope, input.instanceId, input.key,
          merged ?? { enabled: true, fallbackToAcp: false, allowLoopbackHttp: false },
          input.expectedRevision,
        ),
      };
    }
    if (isDirectKey(input.scope, input.key)) {
      const previous = await store.get(input.scope, input.instanceId, input.key);
      // M-1 (PRED-004 R2): prediction.general.allowLoopbackHttp is the
      // user-facing loopback switch; a same-request general update has
      // already landed above, so read the effective general view here.
      let allowLoopbackHttp = options.allowLoopbackHttp === true;
      if (!allowLoopbackHttp && input.key === PREDICTION_DIRECT_SETTINGS_KEY) {
        const general = await store.get(input.scope, input.instanceId, PREDICTION_GENERAL_SETTINGS_KEY);
        allowLoopbackHttp = toPredictionGeneralView(general).allowLoopbackHttp === true;
      }
      const merged = input.key === PREDICTION_DIRECT_SETTINGS_KEY
        ? mergePredictionDirectUpdate(previous, input.value, { allowLoopbackHttp })
        : mergeDirectAutoReviewUpdate(previous, input.value, {
            allowLoopbackHttp: options.allowLoopbackHttp === true,
          });
      if (merged === null) {
        // Restore defaults: clear the key (store the disabled empty shape
        // so revision semantics stay uniform; no secret material remains).
        return {
          revision: await store.update(
            input.scope, input.instanceId, input.key,
            { enabled: false, transport: "openai-chat" },
            input.expectedRevision,
          ),
        };
      }
      return {
        revision: await store.update(
          input.scope,
          input.instanceId,
          input.key,
          merged,
          input.expectedRevision,
        ),
      };
    }
    return {
      revision: await store.update(
        input.scope,
        input.instanceId,
        input.key,
        input.value,
        input.expectedRevision,
      ),
    };
  });
};
settingsPlugin.inject = ["rpc"];
