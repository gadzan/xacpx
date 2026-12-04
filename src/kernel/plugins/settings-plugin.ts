import { CORE_RPCS, RpcError, type JsonValue } from "@ganglion/xacpx-relay-protocol";

import type { KernelPlugin } from "./shared.js";
import { assertLocalInstance } from "./shared.js";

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

  ctx.rpc.register(CORE_RPCS["settings.get"], async (input) => {
    assertLocalInstance(input.instanceId, options.localInstanceId);
    return { value: await store.get(input.scope, input.instanceId, input.key) as JsonValue };
  });

  ctx.rpc.register(CORE_RPCS["settings.update"], async (input) => {
    assertLocalInstance(input.instanceId, options.localInstanceId);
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
