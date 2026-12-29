import { describe, expect, it } from "bun:test";

import { settingsPlugin, type SettingsStore } from "../../../src/kernel/plugins/settings-plugin";
import {
  AUTO_REVIEW_DIRECT_SETTINGS_KEY,
} from "../../../src/kernel/plugins/auto-review-settings";
import {
  PREDICTION_DIRECT_SETTINGS_KEY,
  PREDICTION_GENERAL_SETTINGS_KEY,
  mergePredictionDirectUpdate,
  mergePredictionGeneralUpdate,
  resolvePredictionDirectConfig,
  toPredictionDirectConfigView,
  toPredictionDirectRunnable,
  toPredictionGeneralView,
} from "../../../src/kernel/plugins/prompt-prediction/prediction-settings";

// PRED-003 B3.9: prediction settings resolution priority, sparse key
// semantics, timeout pin, and zero-plaintext-key sentinel discipline.

const KEY = "sk-PREDKEY" + "777";
const SHARED_KEY = "sk-SHAREDKEY" + "888";

type Handler = (input: never) => Promise<unknown>;

function mapStore(seed: Record<string, unknown> = {}): SettingsStore & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>(Object.entries(seed));
  const store: SettingsStore & { data: Map<string, unknown> } = {
    data,
    async get(scope, instanceId, key) {
      const prefix = `${scope}:${instanceId ?? ""}:`;
      if (key !== undefined) return data.get(prefix + key) ?? null;
      const out: Record<string, unknown> = {};
      for (const [k, v] of data) if (k.startsWith(prefix)) out[k.slice(prefix.length)] = v;
      return out;
    },
    async update(scope, instanceId, key, value) {
      data.set(`${scope}:${instanceId ?? ""}:${key}`, value);
      return 1;
    },
  };
  return store;
}

async function mountSettings(store: SettingsStore, opts: { allowLoopbackHttp?: boolean } = {}) {
  const handlers = new Map<string, Handler>();
  const ctx = { rpc: { register: (def: { name: string }, handler: Handler) => { handlers.set(def.name, handler); } } };
  settingsPlugin(ctx as never, { store, localInstanceId: "i1", ...opts });
  return { get: handlers.get("settings.get")!, update: handlers.get("settings.update")! };
}

const ownConfig = {
  enabled: true,
  transport: "anthropic",
  baseUrl: "https://api.example.test",
  model: "own-model",
  apiKey: KEY,
};
const autoConfig = {
  enabled: true,
  transport: "openai-chat",
  baseUrl: "https://shared.example.test",
  model: "shared-model",
  apiKey: SHARED_KEY,
  timeoutMs: 30_000,
};

describe("promptPrediction.direct resolved config (own > shared)", () => {
  it("own enabled+complete wins with its quadruple", () => {
    const resolved = resolvePredictionDirectConfig(ownConfig, autoConfig);
    expect(resolved?.source).toBe("own");
    expect(resolved?.config).toMatchObject({ transport: "anthropic", model: "own-model", apiKey: KEY });
  });

  it("shared borrow: prediction model override wins, timeout pinned to 12000", () => {
    const resolved = resolvePredictionDirectConfig({ enabled: false, transport: "openai-chat", model: "override-model" }, autoConfig);
    expect(resolved?.source).toBe("shared");
    expect(resolved?.config).toMatchObject({ transport: "openai-chat", model: "override-model", apiKey: SHARED_KEY, timeoutMs: 12_000 });
  });

  it("shared borrow without override keeps the source model; neither runnable -> undefined", () => {
    expect(resolvePredictionDirectConfig(null, autoConfig)?.config.model).toBe("shared-model");
    expect(resolvePredictionDirectConfig({ enabled: true, transport: "openai-chat" }, { enabled: false })).toBeUndefined();
    expect(resolvePredictionDirectConfig(undefined, undefined)).toBeUndefined();
  });

  it("own timeout clamps to 12000 max / 1000 min and defaults to 12000", () => {
    expect(toPredictionDirectRunnable({ ...ownConfig, timeoutMs: 99_000 })?.timeoutMs).toBe(12_000);
    expect(toPredictionDirectRunnable({ ...ownConfig, timeoutMs: 5 })?.timeoutMs).toBe(1_000);
    expect(toPredictionDirectRunnable(ownConfig)?.timeoutMs).toBe(12_000);
  });
});

describe("promptPrediction.direct merge/view contract", () => {
  it("sparse update keeps key on empty/omitted; null/clearApiKey clears; unknown keys rejected", () => {
    const prev = mergePredictionDirectUpdate(null, ownConfig);
    expect(mergePredictionDirectUpdate(prev, { model: "m2" })?.apiKey).toBe(KEY);
    expect(mergePredictionDirectUpdate(prev, { apiKey: "" })?.apiKey).toBe(KEY);
    expect(mergePredictionDirectUpdate(prev, { clearApiKey: true })?.apiKey).toBeUndefined();
    expect(mergePredictionDirectUpdate(prev, { apiKey: null })?.apiKey).toBeUndefined();
    expect(() => mergePredictionDirectUpdate(prev, { nope: 1 })).toThrow(/unknown key/);
    expect(mergePredictionDirectUpdate(prev, null)).toBeNull();
  });

  it("https enforced unless loopback test switch; timeout clamps on merge", () => {
    expect(() => mergePredictionDirectUpdate(null, { baseUrl: "http://example.test/v1" })).toThrow(/https/);
    expect(mergePredictionDirectUpdate(null, { baseUrl: "http://127.0.0.1:9" }, { allowLoopbackHttp: true })?.baseUrl)
      .toBe("http://127.0.0.1:9");
    expect(mergePredictionDirectUpdate(null, { timeoutMs: 60_000 })?.timeoutMs).toBe(12_000);
  });

  it("read view physically excludes apiKey (sentinel absent everywhere)", () => {
    const view = toPredictionDirectConfigView({ ...ownConfig, timeoutMs: 60_000 });
    expect(view).not.toHaveProperty("apiKey");
    expect(view).toMatchObject({ enabled: true, transport: "anthropic", model: "own-model", timeoutMs: 12_000, hasApiKey: true });
    expect(JSON.stringify(view)).not.toContain(KEY);
    expect(toPredictionDirectConfigView(null)).toEqual({ enabled: false, transport: "openai-chat", hasApiKey: false });
  });
});

describe("promptPrediction.general contract", () => {
  it("defaults enabled=true fallbackToAcp=false allowLoopbackHttp=false", () => {
    expect(toPredictionGeneralView(null)).toEqual({ enabled: true, fallbackToAcp: false, allowLoopbackHttp: false });
    expect(toPredictionGeneralView({ fallbackToAcp: true })).toEqual({ enabled: true, fallbackToAcp: true, allowLoopbackHttp: false });
  });
  it("sparse merge validates booleans and rejects unknown keys; null restores", () => {
    expect(mergePredictionGeneralUpdate(null, { fallbackToAcp: true })).toEqual({ fallbackToAcp: true });
    expect(() => mergePredictionGeneralUpdate(null, { enabled: "yes" })).toThrow(/boolean/);
    expect(() => mergePredictionGeneralUpdate(null, { nope: true })).toThrow(/unknown key/);
    expect(mergePredictionGeneralUpdate(null, null)).toBeNull();
  });
});

describe("M-1: general.allowLoopbackHttp gates loopback direct baseUrl", () => {
  const loopbackDirect = {
    enabled: true,
    transport: "openai-chat",
    baseUrl: "http://127.0.0.1:9999",
    model: "m1",
    apiKey: KEY,
  };

  it("general=true (prior update) allows loopback direct save", async () => {
    const store = mapStore();
    const { update } = await mountSettings(store);
    await update({ scope: "instance", instanceId: "i1", key: PREDICTION_GENERAL_SETTINGS_KEY, value: { allowLoopbackHttp: true } } as never);
    await update({ scope: "instance", instanceId: "i1", key: PREDICTION_DIRECT_SETTINGS_KEY, value: loopbackDirect } as never);
    const stored = store.data.get(`instance:i1:${PREDICTION_DIRECT_SETTINGS_KEY}`) as { baseUrl?: string };
    expect(stored.baseUrl).toBe("http://127.0.0.1:9999");
  });

  it("default general (no flag) still rejects loopback direct", async () => {
    const store = mapStore();
    const { update } = await mountSettings(store);
    await expect(update({ scope: "instance", instanceId: "i1", key: PREDICTION_DIRECT_SETTINGS_KEY, value: loopbackDirect } as never))
      .rejects.toThrow(/must use https:\/\//);
  });

  it("https direct always allowed regardless of the flag", async () => {
    const store = mapStore();
    const { update } = await mountSettings(store);
    await update({ scope: "instance", instanceId: "i1", key: PREDICTION_DIRECT_SETTINGS_KEY, value: { ...loopbackDirect, baseUrl: "https://api.example.test" } } as never);
    const stored = store.data.get(`instance:i1:${PREDICTION_DIRECT_SETTINGS_KEY}`) as { baseUrl?: string };
    expect(stored.baseUrl).toBe("https://api.example.test");
  });
});

describe("settings.* integration: redacted reads, sparse writes, no sentinel leakage", () => {
  it("settings.get/update for promptPrediction.direct never echo the key", async () => {
    const store = mapStore();
    const { get, update } = await mountSettings(store);
    await update({ scope: "instance", instanceId: "i1", key: PREDICTION_DIRECT_SETTINGS_KEY, value: ownConfig } as never);
    const stored = store.data.get(`instance:i1:${PREDICTION_DIRECT_SETTINGS_KEY}`) as { apiKey?: string };
    expect(stored.apiKey).toBe(KEY); // disk truthfully holds it
    const read = await get({ scope: "instance", instanceId: "i1", key: PREDICTION_DIRECT_SETTINGS_KEY } as never) as { value: unknown };
    expect(JSON.stringify(read)).not.toContain(KEY);
    expect(read.value).toMatchObject({ hasApiKey: true, model: "own-model" });
    // Sparse update without apiKey keeps the stored key.
    await update({ scope: "instance", instanceId: "i1", key: PREDICTION_DIRECT_SETTINGS_KEY, value: { model: "m2" } } as never);
    const stored2 = store.data.get(`instance:i1:${PREDICTION_DIRECT_SETTINGS_KEY}`) as { apiKey?: string; model?: string };
    expect(stored2).toMatchObject({ apiKey: KEY, model: "m2" });
    // All-keys view redacts both direct keys.
    await update({ scope: "instance", instanceId: "i1", key: AUTO_REVIEW_DIRECT_SETTINGS_KEY, value: autoConfig } as never);
    const all = await get({ scope: "instance", instanceId: "i1" } as never) as { value: Record<string, unknown> };
    const serialized = JSON.stringify(all);
    expect(serialized).not.toContain(KEY);
    expect(serialized).not.toContain(SHARED_KEY);
  });

  it("settings.get for promptPrediction.general fills defaults; update validates", async () => {
    const store = mapStore();
    const { get, update } = await mountSettings(store);
    const read = await get({ scope: "instance", instanceId: "i1", key: PREDICTION_GENERAL_SETTINGS_KEY } as never) as { value: unknown };
    expect(read.value).toEqual({ enabled: true, fallbackToAcp: false, allowLoopbackHttp: false });
    await update({ scope: "instance", instanceId: "i1", key: PREDICTION_GENERAL_SETTINGS_KEY, value: { fallbackToAcp: true } } as never);
    const read2 = await get({ scope: "instance", instanceId: "i1", key: PREDICTION_GENERAL_SETTINGS_KEY } as never) as { value: unknown };
    expect(read2.value).toEqual({ enabled: true, fallbackToAcp: true, allowLoopbackHttp: false });
    await expect(update({ scope: "instance", instanceId: "i1", key: PREDICTION_GENERAL_SETTINGS_KEY, value: { nope: 1 } } as never))
      .rejects.toThrow(/unknown key/);
  });
});
