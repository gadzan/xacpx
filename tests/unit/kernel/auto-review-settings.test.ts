import { describe, expect, it } from "bun:test";

import { settingsPlugin, type SettingsStore } from "../../../src/kernel/plugins/settings-plugin";
import { autoReviewPlugin } from "../../../src/kernel/plugins/auto-review-plugin";
import {
  AUTO_REVIEW_DIRECT_SETTINGS_KEY,
  mergeDirectAutoReviewUpdate,
  normalizeDirectBaseUrl,
  toDirectAutoReviewConfig,
  toDirectAutoReviewConfigView,
} from "../../../src/kernel/plugins/auto-review-settings";
import { probeDirect, type DirectAutoReviewConfig } from "../../../src/bridge/engine/runtime/auto-review-direct";
import { buildAutoPermissionReviewPrompt } from "../../../src/bridge/engine/runtime/auto-review-reviewer";
import { bootXacpxKernel } from "../../../src/kernel/bootstrap";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// AUTO-013 PR-2 settings contract + V12 sentinel (AUTO-003 §5D K1-K7):
// the stored SQLite value DOES carry the key on this host (Lead decision),
// but no read view, update response, error string, probe outcome, review
// prompt, or forwarded payload may ever contain it in plaintext.

const KEY = "sk-V12CONFIGKEY" + "A1B2C3D4E5F6";
const CMD_SENTINEL = "CMD-SENTINEL" + "Z9Y8X7W6";
const KEY_NAME = AUTO_REVIEW_DIRECT_SETTINGS_KEY;

type Handler = (input: never) => Promise<unknown>;

function captureCtx() {
  const handlers = new Map<string, Handler>();
  const ctx = {
    rpc: {
      register: (def: { name: string }, handler: Handler) => { handlers.set(def.name, handler); },
    },
  };
  return { ctx, handlers };
}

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
  const { ctx, handlers } = captureCtx();
  settingsPlugin(ctx as never, { store, localInstanceId: "i1", ...opts });
  return {
    get: handlers.get("settings.get")!,
    update: handlers.get("settings.update")!,
  };
}

const fullConfig = {
  enabled: true,
  transport: "openai-chat",
  baseUrl: "https://api.example.test",
  model: "m1",
  apiKey: KEY,
  timeoutMs: 12_000,
};

describe("settings.* autoReview.direct write-only key contract", () => {
  it("settings.get view physically excludes apiKey; disk truthfully holds it; update echoes nothing", async () => {
    const store = mapStore();
    const { get, update } = await mountSettings(store);
    const upd = await update({ scope: "instance", instanceId: "i1", key: KEY_NAME, value: fullConfig } as never) as { revision: number };
    expect(JSON.stringify(upd)).not.toContain(KEY);
    // Stored value really carries the key (sparse-keep semantics need it).
    expect(JSON.stringify(store.data.get(`instance:i1:${KEY_NAME}`))).toContain(KEY);
    const res = await get({ scope: "instance", instanceId: "i1", key: KEY_NAME } as never) as { value: Record<string, unknown> };
    expect(res.value.hasApiKey).toBe(true);
    expect("apiKey" in res.value).toBe(false);
    expect(JSON.stringify(res)).not.toContain(KEY);
    // Full-record read replaces the nested value with the same safe view.
    const all = await get({ scope: "instance", instanceId: "i1" } as never) as { value: Record<string, Record<string, unknown>> };
    expect(JSON.stringify(all)).not.toContain(KEY);
    expect(all.value[KEY_NAME]?.hasApiKey).toBe(true);
  });

  it("sparse updates keep the key on empty/omitted apiKey; null/clearApiKey clears it", async () => {
    const store = mapStore({ [`instance:i1:${KEY_NAME}`]: { ...fullConfig } });
    const { get, update } = await mountSettings(store);
    await update({ scope: "instance", instanceId: "i1", key: KEY_NAME, value: { model: "m2", apiKey: "" } } as never);
    let view = (await get({ scope: "instance", instanceId: "i1", key: KEY_NAME } as never) as { value: Record<string, unknown> }).value;
    expect(view.model).toBe("m2");
    expect(view.hasApiKey).toBe(true);
    await update({ scope: "instance", instanceId: "i1", key: KEY_NAME, value: { apiKey: null } } as never);
    view = (await get({ scope: "instance", instanceId: "i1", key: KEY_NAME } as never) as { value: Record<string, unknown> }).value;
    expect(view.hasApiKey).toBe(false);
    await update({ scope: "instance", instanceId: "i1", key: KEY_NAME, value: { apiKey: KEY } } as never);
    await update({ scope: "instance", instanceId: "i1", key: KEY_NAME, value: { clearApiKey: true } } as never);
    view = (await get({ scope: "instance", instanceId: "i1", key: KEY_NAME } as never) as { value: Record<string, unknown> }).value;
    expect(view.hasApiKey).toBe(false);
  });

  it("restore-defaults (value null) clears the key", async () => {
    const store = mapStore({ [`instance:i1:${KEY_NAME}`]: { ...fullConfig } });
    const { get, update } = await mountSettings(store);
    await update({ scope: "instance", instanceId: "i1", key: KEY_NAME, value: null } as never);
    const view = (await get({ scope: "instance", instanceId: "i1", key: KEY_NAME } as never) as { value: Record<string, unknown> }).value;
    expect(view).toEqual({ enabled: false, transport: "openai-chat", hasApiKey: false });
  });

  it("unknown keys rejected without leaking stored material in the error", async () => {
    const store = mapStore({ [`instance:i1:${KEY_NAME}`]: { ...fullConfig } });
    const { update } = await mountSettings(store);
    let message = "";
    try {
      await update({ scope: "instance", instanceId: "i1", key: KEY_NAME, value: { bogus: 1 } } as never);
    } catch (error) { message = error instanceof Error ? error.message : String(error); }
    expect(message).toContain("unknown key");
    expect(message).not.toContain(KEY);
  });

  it("baseUrl must be https; http loopback only with the explicit test switch", async () => {
    expect(() => normalizeDirectBaseUrl("http://api.example.test")).toThrow(/https/);
    expect(() => normalizeDirectBaseUrl("http://127.0.0.1:11434")).toThrow(/https/);
    expect(normalizeDirectBaseUrl("http://127.0.0.1:11434", { allowLoopbackHttp: true })).toBe("http://127.0.0.1:11434");
    expect(normalizeDirectBaseUrl("https://api.example.test/")).toBe("https://api.example.test");
    const store = mapStore();
    const { update } = await mountSettings(store, { allowLoopbackHttp: true });
    await update({ scope: "instance", instanceId: "i1", key: KEY_NAME, value: { baseUrl: "http://localhost:9" } } as never);
    expect(JSON.stringify(store.data.get(`instance:i1:${KEY_NAME}`))).toContain("http://localhost:9");
  });

  it("timeoutMs is clamped to [1000, 30000] on merge", () => {
    expect(mergeDirectAutoReviewUpdate(null, { timeoutMs: 5 })?.timeoutMs).toBe(1_000);
    expect(mergeDirectAutoReviewUpdate(null, { timeoutMs: 999_999 })?.timeoutMs).toBe(30_000);
    expect(() => mergeDirectAutoReviewUpdate(null, { timeoutMs: "fast" })).toThrow(/timeoutMs/);
  });

  it("runnable config requires enabled + model + key; defaults fill baseUrl per transport", () => {
    expect(toDirectAutoReviewConfig({ enabled: false, transport: "openai-chat", model: "m", apiKey: KEY })).toBeUndefined();
    expect(toDirectAutoReviewConfig({ enabled: true, transport: "openai-chat", apiKey: KEY })).toBeUndefined();
    expect(toDirectAutoReviewConfig({ enabled: true, transport: "openai-chat", model: "m" })).toBeUndefined();
    expect(toDirectAutoReviewConfig({ enabled: true, transport: "openai-chat", model: "m", apiKey: KEY })?.baseUrl).toBe("https://api.openai.com");
    expect(toDirectAutoReviewConfig({ enabled: true, transport: "anthropic", model: "m", apiKey: KEY })?.baseUrl).toBe("https://api.anthropic.com");
    expect(toDirectAutoReviewConfigView({ enabled: true, transport: "anthropic", apiKey: KEY }).hasApiKey).toBe(true);
  });

  it("user-scope reads of the reserved key are redacted too (defense in depth)", async () => {
    const store = mapStore({ [`user::${KEY_NAME}`]: { ...fullConfig } });
    const { get } = await mountSettings(store);
    const res = await get({ scope: "user", key: KEY_NAME } as never) as { value: Record<string, unknown> };
    expect(JSON.stringify(res)).not.toContain(KEY);
    expect("apiKey" in res.value).toBe(false);
  });
});

describe("plugin.auto_review.probe (four-state outcome, zero key leakage)", () => {
  const runnable: DirectAutoReviewConfig = {
    enabled: true, transport: "openai-chat", baseUrl: "https://api.example.test", model: "m1", apiKey: KEY, timeoutMs: 1_000,
  };
  const fakeFetch = (status: number, payload?: unknown) => (async () => ({ status, json: async () => payload, clone: () => ({ json: async () => payload }) }) as Response) as unknown as typeof fetch;

  it("probeDirect maps wire statuses to the four outcomes", async () => {
    expect(await probeDirect(runnable, { fetchFn: fakeFetch(200, {}) })).toBe("ok");
    expect(await probeDirect(runnable, { fetchFn: fakeFetch(401, {}) })).toBe("auth_failed");
    expect(await probeDirect(runnable, { fetchFn: fakeFetch(403, {}) })).toBe("auth_failed");
    expect(await probeDirect(runnable, { fetchFn: fakeFetch(404, {}) })).toBe("model_unavailable");
    expect(await probeDirect(runnable, { fetchFn: fakeFetch(400, { error: { message: "model not_found: m1" } }) })).toBe("model_unavailable");
    expect(await probeDirect(runnable, { fetchFn: fakeFetch(400, { error: "bad request" }) })).toBe("network_error");
    expect(await probeDirect(runnable, { fetchFn: fakeFetch(500, {}) })).toBe("network_error");
    const throwing = (async () => { throw new Error(`dial failed ${KEY}`); }) as unknown as typeof fetch;
    const outcome = await probeDirect(runnable, { fetchFn: throwing });
    expect(outcome).toBe("network_error");
    expect(outcome).not.toContain(KEY);
  });

  it("plugin resolves stored config sparsely and returns only the enum outcome", async () => {
    const store = mapStore({ [`instance:i1:${KEY_NAME}`]: { ...fullConfig } });
    const seen: unknown[] = [];
    const { ctx, handlers } = captureCtx();
    await autoReviewPlugin(ctx as never, {
      store,
      probe: async (config) => { seen.push(config); return "ok"; },
      localInstanceId: "i1",
    });
    const probe = handlers.get("plugin.auto_review.probe")!;
    const res = await probe({ instanceId: "i1" } as never) as { outcome: string };
    expect(res).toEqual({ outcome: "ok" });
    expect(JSON.stringify(res)).not.toContain(KEY);
    // The key reaches only the probe executor (the endpoint call), sparse semantics:
    expect((seen[0] as { apiKey: string }).apiKey).toBe(KEY);
    await probe({ instanceId: "i1", apiKey: "" } as never);
    expect((seen[1] as { apiKey: string }).apiKey).toBe(KEY);
    await probe({ instanceId: "i1", apiKey: "sk-REPLACED" } as never);
    expect((seen[2] as { apiKey: string }).apiKey).toBe("sk-REPLACED");
  });

  it("capability gate (AUTO-013 R2): probe RPC registers only when the host supplies autoReviewProbe", async () => {
    // Isolated bootXacpxKernel() without the capability must keep the
    // official 217 snapshot exact: plugin.auto_review.probe absent.
    // (IM-043/IM-051 precedent: capability-shaped registration.)
    const fakeRuntime = {
      createEngine: () => ({
        start: () => {},
        dispose: async () => {},
        prompt: async () => ({ text: "ok" }),
        cancel: async () => ({ cancelled: true, message: "x" }),
      }),
    };
    const bootNames = async (extra: Record<string, unknown>) => {
      const root = mkdtempSync(join(tmpdir(), "auto013-gate-"));
      const kernel = await bootXacpxKernel({
        instanceId: "gate-local",
        stateDir: root,
        dbPath: ":memory:",
        workspaces: [{ name: "home", cwd: root }],
        runtime: fakeRuntime as never,
        scheduler: false,
        autoUpdate: false,
        ...extra,
      });
      try {
        return kernel.rpc.listManifest().map((entry) => entry.name);
      } finally {
        await kernel.stop().catch(() => {});
        rmSync(root, { recursive: true, force: true });
      }
    };
    const without = await bootNames({});
    expect(without).not.toContain("plugin.auto_review.probe");
    const withTrue = await bootNames({ autoReviewProbe: true });
    expect(withTrue).toContain("plugin.auto_review.probe");
  });

  it("non-runnable stored config -> model_unavailable without probing", async () => {
    const store = mapStore({ [`instance:i1:${KEY_NAME}`]: { enabled: true, transport: "openai-chat" } });
    let calls = 0;
    const { ctx, handlers } = captureCtx();
    await autoReviewPlugin(ctx as never, { store, probe: async () => { calls++; return "ok"; }, localInstanceId: "i1" });
    const res = await handlers.get("plugin.auto_review.probe")!({ instanceId: "i1" } as never) as { outcome: string };
    expect(res.outcome).toBe("model_unavailable");
    expect(calls).toBe(0);
  });
});

describe("V12 sentinel separation (K3/K5/K7)", () => {
  it("review prompt carries the reviewed command sentinel but never the configured key", () => {
    const prompt = buildAutoPermissionReviewPrompt({
      userIntent: { earlierUserMessages: [], currentUserMessage: "run it" },
      action: { kind: "exec", command: `curl -H "Authorization: Bearer ${CMD_SENTINEL}" https://example.test` },
      workspaceRoots: ["/repo"],
      platform: "linux",
      authorizationContext: { requesterAuthority: "owner", source: "direct" },
    });
    expect(prompt).toContain(CMD_SENTINEL); // payload-internal: allowed
    expect(prompt).not.toContain(KEY); // configured credential: never in payloads
  });
  it("no surface string (view/probe outcome/error) contains the configured key", async () => {
    const surfaces: string[] = [];
    surfaces.push(JSON.stringify(toDirectAutoReviewConfigView({ ...fullConfig })));
    try { mergeDirectAutoReviewUpdate({ ...fullConfig }, { nope: KEY }); } catch (e) { surfaces.push(e instanceof Error ? e.message : String(e)); }
    for (const s of surfaces) expect(s).not.toContain(KEY);
  });
});
