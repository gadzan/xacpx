import { describe, expect, it } from "bun:test";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { promptPredictionGetRpc } from "@ganglion/xacpx-relay-protocol";

import { bootXacpxKernel } from "../../../src/kernel/bootstrap";
import type { SettingsStore } from "../../../src/kernel/plugins/settings-plugin";
import {
  promptPredictionPlugin,
  type PredictionThreadSnapshot,
} from "../../../src/kernel/plugins/prompt-prediction/prediction-plugin";
import { engine } from "./wave3-helpers";

// PRED-003 §2.2/2.3 (B2.1-B2.14, B3.2-B3.10): prediction gating, cache,
// single-concurrency, stop ledger, retry discipline, breaker, ACP
// fallback admission, hot-disable residue, and real-boot wiring.

const KEY = "sk-PREDPLUGIN" + "31337";
const INSTANCE = "i1";

type Handler = (input: never) => Promise<unknown>;

function captureCtx() {
  const handlers = new Map<string, Handler>();
  const cleanups: Array<() => void> = [];
  const ctx = {
    rpc: { register: (def: { name: string }, handler: Handler) => { handlers.set(def.name, handler); } },
    effect: (fn: () => unknown) => {
      const cleanup = fn();
      if (typeof cleanup === "function") cleanups.push(cleanup as () => void);
    },
  };
  return {
    ctx,
    handlers,
    dispose: () => { for (const cleanup of cleanups.reverse()) cleanup(); },
  };
}

function mapStore(seed: Record<string, unknown> = {}): SettingsStore & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>(Object.entries(seed));
  return {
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
}

const ownSeed = {
  [`instance:${INSTANCE}:promptPrediction.direct`]: {
    enabled: true,
    transport: "openai-chat",
    baseUrl: "https://api.example.test",
    model: "m1",
    apiKey: KEY,
  },
};

function baseSnapshot(over: Partial<PredictionThreadSnapshot> = {}): PredictionThreadSnapshot {
  return {
    threadId: "t1",
    kind: "session",
    archived: false,
    workspaceId: "ws1",
    workspacePath: "/tmp/ws",
    revision: 20,
    clearEpoch: 0,
    agent: "codex",
    hasPendingTurn: false,
    materialSeq: 10,
    messages: [
      { role: "user", text: "fix the parser" },
      { role: "assistant", text: "Parser fixed and tests pass." },
    ],
    ...over,
  };
}

interface Deferred<T> { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void }
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
const textResponse = (text: string) => jsonResponse({ choices: [{ message: { content: text } }] });

type FetchStep = Response | Deferred<Response>;

function mount(opts: {
  snapshots?: Map<string, PredictionThreadSnapshot>;
  steps?: FetchStep[];
  seed?: Record<string, unknown>;
  acpReviewer?: { review: (prompt: string, signal: AbortSignal) => Promise<string> };
  probe?: (config: never) => Promise<string>;
  fallbackFetch?: () => Response;
  sleepImpl?: (ms: number) => Promise<void>;
} = {}) {
  const { ctx, handlers, dispose } = captureCtx();
  const snapshots = opts.snapshots ?? new Map([["t1", baseSnapshot()]]);
  const store = mapStore({ ...ownSeed, ...(opts.seed ?? {}) });
  const steps = [...(opts.steps ?? [])];
  const calls: Array<{ url: string; body: string }> = [];
  const sleeps: number[] = [];
  let nowMs = 1_000_000;
  const fetchFn = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    calls.push({ url: String(url), body: String(init?.body ?? "") });
    const step = steps.shift();
    if (step === undefined) return opts.fallbackFetch?.() ?? textResponse("next step");
    if (step instanceof Promise) return step;
    if ("promise" in step && step.promise instanceof Promise) return step.promise;
    return step;
  };
  promptPredictionPlugin(ctx as never, {
    store,
    readThread: (threadId: string) => snapshots.get(threadId),
    localInstanceId: INSTANCE,
    ...(opts.acpReviewer ? { acpReviewer: opts.acpReviewer } : {}),
    ...(opts.probe ? { probe: opts.probe as never } : {}),
    deps: {
      fetchFn: fetchFn as never,
      sleep: opts.sleepImpl ?? (async (ms: number) => { sleeps.push(ms); if (ms >= 12_000) await new Promise<void>(() => {}); }),
      now: () => nowMs,
    },
  });
  return {
    store,
    snapshots,
    calls,
    sleeps,
    dispose,
    advanceNow: (ms: number) => { nowMs += ms; },
    get: handlers.get("plugin.prompt_prediction.get")!,
    cancel: handlers.get("plugin.prompt_prediction.cancel")!,
    dismiss: handlers.get("plugin.prompt_prediction.dismiss")!,
    probeHandler: handlers.get("plugin.prompt_prediction.probe"),
    handlers,
  };
}

const getInput = (over: Record<string, unknown> = {}): never => ({
  instanceId: INSTANCE,
  threadId: "t1",
  revision: 20,
  clearEpoch: 0,
  agent: "codex",
  ...over,
} as never);

type GetResult = { prediction: string | null; revision: number; retryable?: boolean };
const callGet = async (m: ReturnType<typeof mount>, over: Record<string, unknown> = {}): Promise<GetResult> =>
  m.get(getInput(over)) as Promise<GetResult>;

describe("prediction get: schema boundary (B2.1)", () => {
  it("relay schema rejects missing/invalid fields and unknown keys before the handler", () => {
    expect(() => promptPredictionGetRpc.input.parse({ threadId: "t", revision: 1, clearEpoch: 0, agent: "a" })).not.toThrow();
    expect(() => promptPredictionGetRpc.input.parse({ revision: 1, clearEpoch: 0, agent: "a" })).toThrow();
    expect(() => promptPredictionGetRpc.input.parse({ threadId: "t", revision: -1, clearEpoch: 0, agent: "a" })).toThrow();
    expect(() => promptPredictionGetRpc.input.parse({ threadId: "t", revision: 1.5, clearEpoch: 0, agent: "a" })).toThrow();
    expect(() => promptPredictionGetRpc.input.parse({ threadId: "t", revision: 1, clearEpoch: 0, agent: "a", bogus: 1 })).toThrow();
    expect(() => promptPredictionGetRpc.input.parse({ threadId: "t", revision: 1, clearEpoch: 0, agent: "a", cacheOnly: "yes" })).toThrow();
  });

  it("foreign instanceId is rejected by assertLocalInstance (B2.2)", async () => {
    const m = mount();
    await expect(callGet(m, { instanceId: "someone-else" })).rejects.toMatchObject({ code: "instance-mismatch" });
    expect(m.calls).toHaveLength(0);
  });
});

describe("prediction get: row gates (B2.3-B2.5)", () => {
  const nullCases: Array<[string, (snap: PredictionThreadSnapshot) => PredictionThreadSnapshot, Record<string, unknown>]> = [
    ["revision drift", (s) => ({ ...s, revision: 21 }), {}],
    ["clearEpoch drift", (s) => ({ ...s, clearEpoch: 1 }), {}],
    ["agent drift", (s) => ({ ...s, agent: "claude" }), {}],
    ["workspace drift via input", (s) => s, { workspaceId: "ws-other" }],
    ["archived", (s) => ({ ...s, archived: true }), {}],
    ["group kind excluded", (s) => ({ ...s, kind: "group" }), {}],
    ["topic kind excluded", (s) => ({ ...s, kind: "topic" }), {}],
    ["team-internal usage excluded", (s) => ({ ...s, usage: "team-internal" }), {}],
    ["remote execution excluded", (s) => ({ ...s, executionInstanceId: "other-instance" }), {}],
    ["tail is user", (s) => ({ ...s, messages: [...s.messages, { role: "user", text: "again?" }] }), {}],
    ["no agent on row", (s) => ({ ...s, agent: undefined }), {}],
  ];
  for (const [name, mutate, over] of nullCases) {
    it(`${name} -> null with zero model calls`, async () => {
      const m = mount({ snapshots: new Map([["t1", mutate(baseSnapshot())]]) });
      expect(await callGet(m, over)).toEqual({ prediction: null, revision: 20 });
      expect(m.calls).toHaveLength(0);
    });
  }

  it("missing thread -> null, zero calls", async () => {
    const m = mount({ snapshots: new Map() });
    expect(await callGet(m)).toEqual({ prediction: null, revision: 20 });
    expect(m.calls).toHaveLength(0);
  });

  it("pending turn -> null + retryable, zero calls (B2.10)", async () => {
    const m = mount({ snapshots: new Map([["t1", baseSnapshot({ hasPendingTurn: true })]]) });
    expect(await callGet(m)).toEqual({ prediction: null, revision: 20, retryable: true });
    expect(m.calls).toHaveLength(0);
  });

  it("general.enabled=false -> null, zero calls", async () => {
    const m = mount({ seed: { [`instance:${INSTANCE}:promptPrediction.general`]: { enabled: false } } });
    expect(await callGet(m)).toEqual({ prediction: null, revision: 20 });
    expect(m.calls).toHaveLength(0);
  });
});

describe("prediction get: happy path, cache, dedupe (B2.6-B2.9)", () => {
  it("generates once; repeat and cacheOnly reads serve cache without paying", async () => {
    const m = mount({ steps: [textResponse("Ship it")] });
    expect(await callGet(m)).toEqual({ prediction: "Ship it", revision: 20 });
    expect(m.calls).toHaveLength(1);
    // Wire pins: prediction budget and reasoning disabled.
    const body = JSON.parse(m.calls[0]!.body) as Record<string, unknown>;
    expect(body.max_tokens).toBe(96);
    expect(body.temperature).toBe(0);
    expect(body.reasoning_effort).toBe("minimal");
    expect(m.calls[0]!.body).not.toContain(KEY);
    expect(await callGet(m)).toEqual({ prediction: "Ship it", revision: 20 });
    expect(await callGet(m, { cacheOnly: true })).toEqual({ prediction: "Ship it", revision: 20 });
    expect(m.calls).toHaveLength(1);
  });

  it("cacheOnly miss returns null immediately and does not create a generation", async () => {
    const m = mount({ steps: [textResponse("later")] });
    expect(await callGet(m, { cacheOnly: true })).toEqual({ prediction: null, revision: 20 });
    expect(m.calls).toHaveLength(0);
    expect(await callGet(m)).toEqual({ prediction: "later", revision: 20 });
    expect(m.calls).toHaveLength(1);
  });

  it("concurrent same-fingerprint gets share one in-flight promise (model called once)", async () => {
    const gate = deferred<Response>();
    const m = mount({ steps: [gate] });
    const first = callGet(m);
    const second = callGet(m);
    gate.resolve(textResponse("shared"));
    expect(await first).toEqual({ prediction: "shared", revision: 20 });
    expect(await second).toEqual({ prediction: "shared", revision: 20 });
    expect(m.calls).toHaveLength(1);
  });

  it("old-revision query never returns a newer cached prediction", async () => {
    const m = mount({ steps: [textResponse("rev20")] });
    await callGet(m);
    // Row still at rev20; a rev19 ask must not be served the rev20 cache.
    m.snapshots.set("t1", baseSnapshot({ revision: 19 }));
    expect(await callGet(m, { revision: 19, cacheOnly: true })).toEqual({ prediction: null, revision: 19 });
    expect(m.calls).toHaveLength(1);
  });

  it("invalid model output is cleaned to null, paid once, and null is cached", async () => {
    const m = mount({ steps: [textResponse("A\nB")] });
    expect(await callGet(m)).toEqual({ prediction: null, revision: 20 });
    expect(m.calls).toHaveLength(1);
    expect(await callGet(m, { cacheOnly: true })).toEqual({ prediction: null, revision: 20 });
    expect(m.calls).toHaveLength(1);
  });
});

describe("prediction get: single-concurrency gate (B3.6, Lead fast-return)", () => {
  it("different thread while busy -> immediate null+retryable, no queue, no second fetch", async () => {
    const gate = deferred<Response>();
    const snapshots = new Map([
      ["t1", baseSnapshot()],
      ["t2", baseSnapshot({ threadId: "t2" })],
    ]);
    const m = mount({ snapshots, steps: [gate, textResponse("t2 later")] });
    const first = callGet(m);
    const busy = await callGet(m, { threadId: "t2" });
    expect(busy).toEqual({ prediction: null, revision: 20, retryable: true });
    gate.resolve(textResponse("t1 done"));
    expect(await first).toEqual({ prediction: "t1 done", revision: 20 });
    expect(m.calls).toHaveLength(1);
    // After settle the second thread may generate.
    expect(await callGet(m, { threadId: "t2" })).toEqual({ prediction: "t2 later", revision: 20 });
    expect(m.calls).toHaveLength(2);
  });
});

describe("prediction stop ledger (B2.12)", () => {
  it("cancel(rev) blocks that revision forever; newer revision unaffected; monotonic", async () => {
    const m = mount({ steps: [textResponse("rev21")] });
    await m.cancel(getInput());
    expect(await callGet(m)).toEqual({ prediction: null, revision: 20 });
    expect(m.calls).toHaveLength(0);
    // Lower cancel never lowers the watermark.
    await m.cancel(getInput({ revision: 19 }));
    expect(await callGet(m)).toEqual({ prediction: null, revision: 20 });
    // Next real turn (rev21) generates.
    m.snapshots.set("t1", baseSnapshot({ revision: 21 }));
    expect(await callGet(m, { revision: 21 })).toEqual({ prediction: "rev21", revision: 21 });
    expect(m.calls).toHaveLength(1);
  });

  it("dismiss raises the same watermark", async () => {
    const m = mount();
    await m.dismiss(getInput());
    expect(await callGet(m)).toEqual({ prediction: null, revision: 20 });
    expect(m.calls).toHaveLength(0);
  });

  it("cancel during flight discards the late result", async () => {
    const gate = deferred<Response>();
    const m = mount({ steps: [gate] });
    const pending = callGet(m);
    await m.cancel(getInput());
    gate.resolve(textResponse("too late"));
    expect(await pending).toEqual({ prediction: null, revision: 20 });
  });

  it("cancel on thread A does not affect thread B", async () => {
    const snapshots = new Map([["t1", baseSnapshot()], ["t2", baseSnapshot({ threadId: "t2" })]]);
    const m = mount({ snapshots, steps: [textResponse("b")] });
    await m.cancel(getInput());
    expect(await callGet(m, { threadId: "t2" })).toEqual({ prediction: "b", revision: 20 });
  });
});

describe("prediction transport outcomes (B3.2-B3.5)", () => {
  it("401/402/429: exactly one fetch, no retry timer, silent null", async () => {
    for (const status of [401, 402, 429]) {
      const m = mount({ steps: [jsonResponse({ error: "x" }, status)] });
      expect(await callGet(m)).toEqual({ prediction: null, revision: 20 });
      expect(m.calls).toHaveLength(1);
      expect(m.sleeps.filter((ms) => ms === 1500)).toHaveLength(0);
    }
  });

  it("5xx transient: one retry after 1500ms, then success", async () => {
    const m = mount({ steps: [jsonResponse({}, 503), textResponse("retried")] });
    expect(await callGet(m)).toEqual({ prediction: "retried", revision: 20 });
    expect(m.calls).toHaveLength(2);
    expect(m.sleeps.filter((ms) => ms === 1500)).toHaveLength(1);
  });

  it("5xx twice -> silent null after exactly two fetches", async () => {
    const m = mount({ steps: [jsonResponse({}, 500), jsonResponse({}, 500)] });
    expect(await callGet(m)).toEqual({ prediction: null, revision: 20 });
    expect(m.calls).toHaveLength(2);
  });

  it("quota/auth breaker: opens after 3 consecutive failures, half-open trial after 60s", async () => {
    const m = mount({
      steps: [
        jsonResponse({}, 401), jsonResponse({}, 429), jsonResponse({}, 402),
        textResponse("recovered"),
      ],
    });
    for (const threadId of ["t1", "t2", "t3"]) {
      m.snapshots.set(threadId, baseSnapshot({ threadId }));
      expect(await callGet(m, { threadId })).toEqual({ prediction: null, revision: 20 });
    }
    expect(m.calls).toHaveLength(3);
    m.snapshots.set("t4", baseSnapshot({ threadId: "t4" }));
    expect(await callGet(m, { threadId: "t4" })).toEqual({ prediction: null, revision: 20 });
    expect(m.calls).toHaveLength(3); // breaker open: no fetch
    m.advanceNow(61_000);
    // t4's null is cached per fingerprint; the half-open trial uses t5.
    m.snapshots.set("t5", baseSnapshot({ threadId: "t5" }));
    expect(await callGet(m, { threadId: "t5" })).toEqual({ prediction: "recovered", revision: 20 });
    expect(m.calls).toHaveLength(4);
  });
});

describe("prediction drift rechecks (B2.11)", () => {
  it("beforeDispatch: row drift between material build and dispatch prevents the fetch", async () => {
    const snapshots = new Map([["t1", baseSnapshot()]]);
    let reads = 0;
    const counting = {
      get: (id: string) => {
        reads += 1;
        const snap = snapshots.get(id);
        // Reads: 1 handler gate, 2 generation material, 3 beforeDispatch.
        return reads >= 3 && snap ? { ...snap, agent: "claude" } : snap;
      },
    };
    const { ctx, handlers } = captureCtx();
    let fetches = 0;
    promptPredictionPlugin(ctx as never, {
      store: mapStore(ownSeed),
      readThread: counting.get,
      localInstanceId: INSTANCE,
      deps: {
        fetchFn: (async () => { fetches += 1; return textResponse("x"); }) as never,
        sleep: async (ms: number) => { if (ms >= 12_000) await new Promise<void>(() => {}); },
      },
    });
    const result = await handlers.get("plugin.prompt_prediction.get")!(getInput()) as GetResult;
    expect(result).toEqual({ prediction: null, revision: 20 });
    expect(fetches).toBe(0);
  });

  it("final recheck: drift after a successful reply discards it", async () => {
    const snapshots = new Map([["t1", baseSnapshot()]]);
    const m = mount({
      snapshots,
      steps: [new Response(JSON.stringify({ choices: [{ message: { content: "late" } }] }), { status: 200 })],
    });
    // Flip the row agent inside the fetch: final recheck must reject.
    const original = snapshots.get("t1")!;
    const promise = callGet(m);
    snapshots.set("t1", { ...original, agent: "claude" });
    expect(await promise).toEqual({ prediction: null, revision: 20 });
  });
});

describe("prediction ACP fallback admission (B3.7)", () => {
  const fallbackOn = { [`instance:${INSTANCE}:promptPrediction.general`]: { enabled: true, fallbackToAcp: true, allowLoopbackHttp: false } };

  it("default off: direct 401 -> null, ACP never called", async () => {
    let acpCalls = 0;
    const m = mount({
      steps: [jsonResponse({}, 401)],
      acpReviewer: { review: async () => { acpCalls += 1; return "acp"; } },
    });
    expect(await callGet(m)).toEqual({ prediction: null, revision: 20 });
    expect(acpCalls).toBe(0);
  });

  it("on + direct 401 -> exactly one ACP call carrying the prediction prompt", async () => {
    const prompts: string[] = [];
    const m = mount({
      seed: fallbackOn,
      steps: [jsonResponse({}, 401)],
      acpReviewer: { review: async (prompt: string) => { prompts.push(prompt); return "ACP suggestion"; } },
    });
    expect(await callGet(m)).toEqual({ prediction: "ACP suggestion", revision: 20 });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("<recent_conversation>");
    expect(prompts[0]).not.toContain(KEY);
  });

  it("on + transient 5xx (after retry) -> no ACP downgrade", async () => {
    let acpCalls = 0;
    const m = mount({
      seed: fallbackOn,
      steps: [jsonResponse({}, 503), jsonResponse({}, 503)],
      acpReviewer: { review: async () => { acpCalls += 1; return "acp"; } },
    });
    expect(await callGet(m)).toEqual({ prediction: null, revision: 20 });
    expect(m.calls).toHaveLength(2);
    expect(acpCalls).toBe(0);
  });

  it("on + no direct config -> ACP once; ACP failure -> silent null", async () => {
    const prompts: string[] = [];
    const noDirect = mount({
      seed: { ...fallbackOn, [`instance:${INSTANCE}:promptPrediction.direct`]: { enabled: false } },
      acpReviewer: { review: async (prompt: string) => { prompts.push(prompt); throw new Error("acp down"); } },
    });
    expect(await callGet(noDirect)).toEqual({ prediction: null, revision: 20 });
    expect(prompts).toHaveLength(1);
    expect(noDirect.calls).toHaveLength(0);
  });
});

describe("prediction probe registration + dispose (B2.14, B3.9-B3.10 component level)", () => {
  it("no probe capability -> probe RPC absent; with capability -> four-state only", async () => {
    const without = mount();
    expect(without.probeHandler).toBeUndefined();
    const seen: unknown[] = [];
    const withProbe = mount({
      probe: (async (config: unknown) => { seen.push(config); return "ok"; }) as never,
    });
    expect(withProbe.probeHandler).toBeDefined();
    const result = await withProbe.probeHandler!({ instanceId: INSTANCE } as never) as { outcome: string };
    expect(result).toEqual({ outcome: "ok" });
    expect(JSON.stringify(result)).not.toContain(KEY);
    expect(seen[0]).toMatchObject({ model: "m1", apiKey: KEY });
  });

  it("probe with no runnable config -> model_unavailable without probing", async () => {
    let probes = 0;
    const m = mount({
      seed: { [`instance:${INSTANCE}:promptPrediction.direct`]: { enabled: false } },
      probe: (async () => { probes += 1; return "ok"; }) as never,
    });
    const result = await m.probeHandler!({ instanceId: INSTANCE } as never) as { outcome: string };
    expect(result).toEqual({ outcome: "model_unavailable" });
    expect(probes).toBe(0);
  });

  it("dispose mid-flight: late result discarded, later gets stay null with no new fetch", async () => {
    const gate = deferred<Response>();
    const m = mount({ steps: [gate] });
    const pending = callGet(m);
    for (let i = 0; i < 200 && m.calls.length === 0; i += 1) await Bun.sleep(1);
    expect(m.calls).toHaveLength(1);
    m.dispose();
    gate.resolve(textResponse("zombie"));
    expect(await pending).toEqual({ prediction: null, revision: 20 });
    expect(await callGet(m)).toEqual({ prediction: null, revision: 20 });
    expect(m.calls).toHaveLength(1);
  });
});

describe("prediction R2 gates (B-1/M-2/M-3/M-4)", () => {
  it("B-1: stoppedByCancel snapshot fences get with zero fetch, even cacheOnly", async () => {
    const m = mount({ snapshots: new Map([["t1", baseSnapshot({ stoppedByCancel: true })]]) });
    expect(await callGet(m)).toEqual({ prediction: null, revision: 20 });
    expect(await callGet(m, { cacheOnly: true })).toEqual({ prediction: null, revision: 20 });
    expect(m.calls).toHaveLength(0);
    // Next real material (newer materialSeq, no longer stopped) recovers.
    m.snapshots.set("t1", baseSnapshot({ materialSeq: 11 }));
    expect(await callGet(m)).toEqual({ prediction: "next step", revision: 20 });
    expect(m.calls).toHaveLength(1);
  });

  it("M-2: workspacePath drift invalidates cached prediction (no second fetch)", async () => {
    const m = mount({ steps: [textResponse("first")] });
    expect(await callGet(m)).toEqual({ prediction: "first", revision: 20 });
    expect(m.calls).toHaveLength(1);
    m.snapshots.set("t1", baseSnapshot({ workspacePath: "/tmp/other-ws" }));
    expect(await callGet(m, { cacheOnly: true })).toEqual({ prediction: null, revision: 20 });
    // A fresh non-cacheOnly get also refuses the stale path context row
    // only via full recheck; with a new path row it must regenerate.
    expect(await callGet(m)).toEqual({ prediction: "next step", revision: 20 });
    expect(m.calls).toHaveLength(2);
  });

  it("M-3: material-only drift beforeDispatch -> null+retryable, zero fetch", async () => {
    const snapshots = new Map([["t1", baseSnapshot()]]);
    let reads = 0;
    const counting = {
      get: (id: string) => {
        reads += 1;
        const snap = snapshots.get(id);
        // Reads: 1 handler gate, 2 generation material, 3 beforeDispatch.
        return reads >= 3 && snap ? { ...snap, materialSeq: snap.materialSeq + 1 } : snap;
      },
    };
    const { ctx, handlers } = captureCtx();
    let fetches = 0;
    promptPredictionPlugin(ctx as never, {
      store: mapStore(ownSeed),
      readThread: counting.get,
      localInstanceId: INSTANCE,
      deps: {
        fetchFn: (async () => { fetches += 1; return textResponse("x"); }) as never,
        sleep: async (ms: number) => { if (ms >= 12_000) await new Promise<void>(() => {}); },
      },
    });
    const result = await handlers.get("plugin.prompt_prediction.get")!(getInput()) as GetResult;
    expect(result).toEqual({ prediction: null, revision: 20, retryable: true });
    expect(fetches).toBe(0);
  });

  it("M-4: 400/404/405/422 -> single fetch, zero 1500ms retry sleeps", async () => {
    for (const status of [400, 404, 405, 422]) {
      const m = mount({ steps: [jsonResponse({ error: "x" }, status)] });
      expect(await callGet(m)).toEqual({ prediction: null, revision: 20 });
      expect(m.calls).toHaveLength(1);
      expect(m.sleeps.filter((ms) => ms === 1500)).toHaveLength(0);
    }
  });
});

describe("prediction R3 cache material fencing", () => {
  it("M-3 retryable is never cached: second get regenerates and cacheOnly then hits", async () => {
    // First generation drifts material at beforeDispatch (reads 1 gate,
    // 2 material, 3 beforeDispatch), so it must return retryable:true
    // with zero fetch and leave nothing cached. Once material is stable
    // the very next get must fetch for real.
    const snapshots = new Map([["t1", baseSnapshot()]]);
    let reads = 0;
    let driftOnce = true;
    const counting = {
      get: (id: string) => {
        reads += 1;
        const snap = snapshots.get(id);
        if (driftOnce && reads >= 3) {
          driftOnce = false;
          return snap ? { ...snap, materialSeq: snap.materialSeq + 1 } : snap;
        }
        return snap;
      },
    };
    const { ctx, handlers } = captureCtx();
    let fetches = 0;
    promptPredictionPlugin(ctx as never, {
      store: mapStore(ownSeed),
      readThread: counting.get,
      localInstanceId: INSTANCE,
      deps: {
        fetchFn: (async () => { fetches += 1; return textResponse("recovered prediction"); }) as never,
        sleep: async (ms: number) => { if (ms >= 12_000) await new Promise<void>(() => {}); },
      },
    });
    const get = handlers.get("plugin.prompt_prediction.get")!;
    const first = await get(getInput()) as GetResult;
    expect(first).toEqual({ prediction: null, revision: 20, retryable: true });
    expect(fetches).toBe(0);
    const second = await get(getInput()) as GetResult;
    expect(second).toEqual({ prediction: "recovered prediction", revision: 20 });
    expect(fetches).toBe(1);
    const cached = await get(getInput({ cacheOnly: true })) as GetResult;
    expect(cached).toEqual({ prediction: "recovered prediction", revision: 20 });
    expect(fetches).toBe(1);
  });

  it("multi-turn same revision: advanced materialSeq never replays stale cache", async () => {
    const m = mount({ steps: [textResponse("PRED-1"), textResponse("PRED-2")] });
    expect(await callGet(m)).toEqual({ prediction: "PRED-1", revision: 20 });
    expect(m.calls).toHaveLength(1);
    // Same revision/clearEpoch/agent/workspace, next real turn advanced material.
    m.snapshots.set("t1", baseSnapshot({
      materialSeq: 25,
      messages: [
        { role: "user", text: "fix the parser" },
        { role: "assistant", text: "Parser fixed." },
        { role: "user", text: "now add tests" },
        { role: "assistant", text: "Tests added and green." },
      ],
    }));
    expect(await callGet(m)).toEqual({ prediction: "PRED-2", revision: 20 });
    expect(m.calls).toHaveLength(2);
    expect(m.calls[1]!.body).toContain("Tests added and green.");
    expect(await callGet(m, { cacheOnly: true })).toEqual({ prediction: "PRED-2", revision: 20 });
    expect(m.calls).toHaveLength(2);
  });
});

describe("prediction R4 join recheck fencing", () => {
  it("cache-hit final recheck: material advanced after entry read -> retryable + eviction", async () => {
    // Reader advances material only on the cache-hit FINAL recheck:
    // reads 1..N for the seeding generation (gate/material/
    // beforeDispatch/final) all see seq 10; once flipped, the entry
    // snapshot of the second get still reads seq 10 (cache hit) while
    // its final recheck (`again`) reads seq 11. R3 compared the cached
    // fingerprint against the entry-time fp (always equal) and replayed
    // the stale prediction; R4 must compare against `again`.
    const snapshots = new Map([["t1", baseSnapshot()]]);
    // `readsSinceArm`: 0 = entry read (seq 10, cache hit), 1 = final
    // recheck (`again`, seq 11), >=2 = stays at 11 until disarmed.
    let readsSinceArm = -1;
    const reader = (id: string) => {
      const snap = snapshots.get(id);
      if (readsSinceArm >= 0) {
        readsSinceArm += 1;
        if (readsSinceArm >= 2 && snap) return { ...snap, materialSeq: snap.materialSeq + 1 };
      }
      return snap;
    };
    const { ctx, handlers } = captureCtx();
    let fetches = 0;
    promptPredictionPlugin(ctx as never, {
      store: mapStore(ownSeed),
      readThread: reader,
      localInstanceId: INSTANCE,
      deps: {
        fetchFn: (async () => { fetches += 1; return textResponse(fetches === 1 ? "cached-one" : "fresh-two"); }) as never,
        sleep: async (ms: number) => { if (ms >= 12_000) await new Promise<void>(() => {}); },
      },
    });
    const get = handlers.get("plugin.prompt_prediction.get")!;
    expect(await get(getInput()) as GetResult).toEqual({ prediction: "cached-one", revision: 20 });
    expect(fetches).toBe(1);
    // Arm: the second get's entry read still sees seq 10 (cache hit);
    // only its final recheck read advances to seq 11.
    readsSinceArm = 0;
    const hit = await get(getInput()) as GetResult;
    expect(hit).toEqual({ prediction: null, revision: 20, retryable: true });
    expect(fetches).toBe(1);
    // Evicted: with material stable again the next get regenerates.
    readsSinceArm = -1;
    const againGets = await get(getInput()) as GetResult;
    expect(againGets).toEqual({ prediction: "fresh-two", revision: 20 });
    expect(fetches).toBe(2);
  });

  it("inFlight join final recheck: material advanced after join -> retryable, never stale", async () => {
    // The first caller owns the generation; its own final recheck is
    // not under test here — the joiner must perform its OWN recheck
    // after awaiting the shared promise. To isolate the join path we
    // advance material only after the underlying fetch has resolved
    // (so the generation can finish from the first caller's snapshot)
    // but before the joiner resumes: the joiner's post-await read then
    // sees the newer material and must fence to retryable.
    const gate = deferred<Response>();
    const m = mount({ steps: [gate] });
    const first = callGet(m);
    // Let the first caller reach the fetch (beforeDispatch read done).
    for (let i = 0; i < 200 && m.calls.length === 0; i += 1) await Bun.sleep(1);
    expect(m.calls).toHaveLength(1);
    const joined = callGet(m);
    gate.resolve(textResponse("joined"));
    // Advance material the moment the fetch resolves, racing the
    // joiner's continuation: either outcome (owner fences too, or the
    // joiner fences on its own recheck) must never yield stale text to
    // the joiner without a recheck — assert retryable specifically.
    const original = m.snapshots.get("t1")!;
    m.snapshots.set("t1", { ...original, materialSeq: original.materialSeq + 1 });
    const [firstResult, joinedResult] = await Promise.all([first, joined]);
    void firstResult;
    expect(joinedResult).toEqual({ prediction: null, revision: 20, retryable: true });
  });
});

describe("prediction real boot wiring (B3.10)", () => {
  async function bootPrediction(extra: Record<string, unknown> = {}) {
    const root = mkdtempSync(join(tmpdir(), "xacpx-pred004-"));
    const fetchBodies: string[] = [];
    const kernel = await bootXacpxKernel({
      instanceId: "pred-local",
      stateDir: root,
      dbPath: ":memory:",
      workspaces: [{ name: "home", cwd: root }],
      runtime: {
        createEngine: () => engine(async (_input, emit) => {
          emit({ type: "prompt.segment", text: "Implemented the parser." });
          return { text: "Implemented the parser." };
        }),
      } as never,
      scheduler: { intervalMs: 5 },
      schedulerPlugin: false,
      autoUpdate: false,
      webShellPlugin: false,
      mcpPlugin: false,
      promptPrediction: {
        deps: {
          fetchFn: (async (_url: string, init?: RequestInit) => {
            fetchBodies.push(String(init?.body ?? ""));
            return textResponse("Add a regression test for it");
          }) as never,
        },
      },
      ...extra,
    });
    return { kernel, root, fetchBodies };
  }

  it("default boot: 12th domain enabled with 3 RPCs; probe capability-gated; hot-disable reclaims; market refuses uninstall", async () => {
    const { kernel, root } = await bootPrediction();
    try {
      const names = kernel.rpc.listManifest().map((entry) => entry.name);
      expect(names).toContain("plugin.prompt_prediction.get");
      expect(names).toContain("plugin.prompt_prediction.cancel");
      expect(names).toContain("plugin.prompt_prediction.dismiss");
      expect(names).not.toContain("plugin.prompt_prediction.probe");
      const listed = await kernel.rpc.dispatch("plugins.list", {}) as { plugins: Array<{ id: string; enabled: boolean }> };
      expect(listed.plugins.find((p) => p.id === "plugin-prompt-prediction")?.enabled).toBe(true);
      // Market protection: official domains cannot be uninstalled.
      await expect(kernel.rpc.dispatch("plugin.market.uninstall", {
        instanceId: "pred-local", pluginId: "plugin-prompt-prediction",
      })).rejects.toMatchObject({ code: "builtin-plugin-protected" });
      // Hot-disable: RPCs vanish from the manifest.
      await kernel.rpc.dispatch("plugins.set", { pluginId: "plugin-prompt-prediction", enabled: false });
      const after = kernel.rpc.listManifest().map((entry) => entry.name);
      expect(after).not.toContain("plugin.prompt_prediction.get");
      await expect(kernel.rpc.dispatch("plugin.prompt_prediction.get", {
        instanceId: "pred-local", threadId: "t", revision: 1, clearEpoch: 0, agent: "codex",
      })).rejects.toThrow();
      // Re-enable restores registration cleanly.
      await kernel.rpc.dispatch("plugins.set", { pluginId: "plugin-prompt-prediction", enabled: true });
      expect(kernel.rpc.listManifest().map((entry) => entry.name)).toContain("plugin.prompt_prediction.get");
    } finally {
      await kernel.stop().catch(() => {});
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("promptPredictionProbe:true registers the probe RPC", async () => {
    const { kernel, root } = await bootPrediction({ promptPredictionProbe: true });
    try {
      expect(kernel.rpc.listManifest().map((entry) => entry.name)).toContain("plugin.prompt_prediction.probe");
    } finally {
      await kernel.stop().catch(() => {});
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("B-1 real kernel: turns.cancel fences prediction (fetch=0); next completed turn recovers", async () => {
    const root = mkdtempSync(join(tmpdir(), "xacpx-pred004-b1-"));
    const fetchBodies: string[] = [];
    let engineMode: "hang" | "complete" = "hang";
    let releaseHang: (() => void) | undefined;
    const kernel = await bootXacpxKernel({
      instanceId: "pred-local",
      stateDir: root,
      dbPath: ":memory:",
      workspaces: [{ name: "home", cwd: root }],
      runtime: {
        createEngine: () => engine(async (_input, emit) => {
          emit({ type: "prompt.segment", text: "partial assistant reply" });
          if (engineMode === "hang") {
            await new Promise<void>((resolve) => { releaseHang = resolve; });
          }
          return { text: "partial assistant reply" };
        }),
      } as never,
      scheduler: { intervalMs: 5 },
      schedulerPlugin: false,
      autoUpdate: false,
      webShellPlugin: false,
      mcpPlugin: false,
      promptPrediction: {
        deps: {
          fetchFn: (async (_url: string, init?: RequestInit) => {
            fetchBodies.push(String(init?.body ?? ""));
            return textResponse("SHOULD_NOT_HAPPEN");
          }) as never,
        },
      },
    });
    try {
      await kernel.rpc.dispatch("settings.update", {
        scope: "instance", instanceId: "pred-local", key: "promptPrediction.direct",
        value: { enabled: true, transport: "openai-chat", baseUrl: "https://api.example.test", model: "m1", apiKey: KEY },
      });
      const created = await kernel.rpc.dispatch("threads.create", {
        instanceId: "pred-local", kind: "direct", agent: "codex", title: "Stop probe",
      }) as { thread: { id: string } };
      const threadId = created.thread.id;
      const sent = await kernel.rpc.dispatch("turns.send", {
        instanceId: "pred-local", threadId, text: "hello", requestId: "pred004-b1-turn",
      }) as { turn: { id: string } };
      // Wait until the segment event landed (engine is hanging mid-turn).
      for (let i = 0; i < 400; i += 1) {
        const timeline = await kernel.rpc.dispatch("threads.timeline.get", {
          instanceId: "pred-local", threadId, limit: 50,
        }) as { events: Array<{ payload?: { stream?: { type?: string } } }> };
        if (timeline.events.some((e) => e.payload?.stream?.type === "prompt.segment")) break;
        if (i === 399) throw new Error("segment never landed");
        await Bun.sleep(10);
      }
      await kernel.rpc.dispatch("turns.cancel", { instanceId: "pred-local", threadId, runId: sent.turn.id });
      releaseHang?.();
      for (let i = 0; i < 400; i += 1) {
        const run = await kernel.rpc.dispatch("turns.runs.get", {
          instanceId: "pred-local", threadId, runId: sent.turn.id,
        }) as { turn: { state: string } };
        if (run.turn.state === "terminal") break;
        if (i === 399) throw new Error("cancelled turn did not reach terminal");
        await Bun.sleep(10);
      }
      const got = await kernel.rpc.dispatch("threads.get", { instanceId: "pred-local", threadId }) as {
        thread: { revision: number; clearEpoch: number; workspaceId: string };
      };
      const blocked = await kernel.rpc.dispatch("plugin.prompt_prediction.get", {
        instanceId: "pred-local", threadId,
        revision: got.thread.revision, clearEpoch: got.thread.clearEpoch,
        agent: "codex", workspaceId: got.thread.workspaceId,
      }) as { prediction: string | null };
      expect(blocked.prediction).toBeNull();
      expect(fetchBodies).toHaveLength(0);
      // Next real completed turn recovers generation.
      engineMode = "complete";
      const sent2 = await kernel.rpc.dispatch("turns.send", {
        instanceId: "pred-local", threadId, text: "again", requestId: "pred004-b1-turn2",
      }) as { turn: { id: string } };
      for (let i = 0; i < 400; i += 1) {
        const run = await kernel.rpc.dispatch("turns.runs.get", {
          instanceId: "pred-local", threadId, runId: sent2.turn.id,
        }) as { turn: { state: string } };
        if (run.turn.state === "terminal") break;
        if (i === 399) throw new Error("second turn did not reach terminal");
        await Bun.sleep(10);
      }
      const got2 = await kernel.rpc.dispatch("threads.get", { instanceId: "pred-local", threadId }) as {
        thread: { revision: number; clearEpoch: number; workspaceId: string };
      };
      const recovered = await kernel.rpc.dispatch("plugin.prompt_prediction.get", {
        instanceId: "pred-local", threadId,
        revision: got2.thread.revision, clearEpoch: got2.thread.clearEpoch,
        agent: "codex", workspaceId: got2.thread.workspaceId,
      }) as { prediction: string | null };
      expect(recovered.prediction).toBe("SHOULD_NOT_HAPPEN");
      expect(fetchBodies).toHaveLength(1);
    } finally {
      releaseHang?.();
      await kernel.stop().catch(() => {});
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("R3 real kernel: multi-turn same revision regenerates; cancel never replays stale cache", async () => {
    const root = mkdtempSync(join(tmpdir(), "xacpx-pred004-r3-"));
    const fetchBodies: string[] = [];
    const replies = ["PRED-1", "PRED-2", "PRED-3"];
    let hangNext = false;
    let releaseHang: (() => void) | undefined;
    const kernel = await bootXacpxKernel({
      instanceId: "pred-local",
      stateDir: root,
      dbPath: ":memory:",
      workspaces: [{ name: "home", cwd: root }],
      runtime: {
        createEngine: () => engine(async (input, emit) => {
          const text = String(input.text ?? input.prompt ?? "");
          emit({ type: "prompt.segment", text: `reply to: ${text}` });
          if (hangNext) await new Promise<void>((resolve) => { releaseHang = resolve; });
          return { text: `reply to: ${text}` };
        }),
      } as never,
      scheduler: { intervalMs: 5 },
      schedulerPlugin: false,
      autoUpdate: false,
      webShellPlugin: false,
      mcpPlugin: false,
      promptPrediction: {
        deps: {
          fetchFn: (async (_url: string, init?: RequestInit) => {
            fetchBodies.push(String(init?.body ?? ""));
            return textResponse(replies[fetchBodies.length - 1] ?? "PRED-X");
          }) as never,
        },
      },
    });
    const waitTerminal = async (threadId: string, runId: string): Promise<void> => {
      for (let i = 0; i < 400; i += 1) {
        const run = await kernel.rpc.dispatch("turns.runs.get", {
          instanceId: "pred-local", threadId, runId,
        }) as { turn: { state: string } };
        if (run.turn.state === "terminal") return;
        if (i === 399) throw new Error("turn did not reach terminal");
        await Bun.sleep(10);
      }
    };
    const predict = async (threadId: string): Promise<{ prediction: string | null; revision: number }> => {
      const got = await kernel.rpc.dispatch("threads.get", { instanceId: "pred-local", threadId }) as {
        thread: { revision: number; clearEpoch: number; workspaceId: string };
      };
      return kernel.rpc.dispatch("plugin.prompt_prediction.get", {
        instanceId: "pred-local", threadId,
        revision: got.thread.revision, clearEpoch: got.thread.clearEpoch,
        agent: "codex", workspaceId: got.thread.workspaceId,
      }) as Promise<{ prediction: string | null; revision: number }>;
    };
    try {
      await kernel.rpc.dispatch("settings.update", {
        scope: "instance", instanceId: "pred-local", key: "promptPrediction.direct",
        value: { enabled: true, transport: "openai-chat", baseUrl: "https://api.example.test", model: "m1", apiKey: KEY },
      });
      const created = await kernel.rpc.dispatch("threads.create", {
        instanceId: "pred-local", kind: "direct", agent: "codex", title: "Multi-turn probe",
      }) as { thread: { id: string } };
      const threadId = created.thread.id;
      const send = async (text: string, requestId: string): Promise<string> => {
        const sent = await kernel.rpc.dispatch("turns.send", {
          instanceId: "pred-local", threadId, text, requestId,
        }) as { turn: { id: string } };
        return sent.turn.id;
      };
      // Turn 1 completes -> PRED-1 (fetch=1).
      await waitTerminal(threadId, await send("first question", "pred004-r3-t1"));
      expect(await predict(threadId)).toMatchObject({ prediction: "PRED-1" });
      expect(fetchBodies).toHaveLength(1);
      // Turn 2 completes (revision may stay flat; materialSeq advances)
      // -> must regenerate PRED-2 with Turn 2 content in the request.
      await waitTerminal(threadId, await send("second question", "pred004-r3-t2"));
      expect(await predict(threadId)).toMatchObject({ prediction: "PRED-2" });
      expect(fetchBodies).toHaveLength(2);
      expect(fetchBodies[1]).toContain("second question");
      // Turn 3 is cancelled mid-flight -> get fences to null, no fetch.
      hangNext = true;
      const run3 = await send("third question", "pred004-r3-t3");
      for (let i = 0; i < 400; i += 1) {
        const timeline = await kernel.rpc.dispatch("threads.timeline.get", {
          instanceId: "pred-local", threadId, limit: 50,
        }) as { events: Array<{ payload?: { stream?: { type?: string } } }> };
        if (timeline.events.some((e) => e.payload?.stream?.type === "prompt.segment" && String((e.payload.stream as { text?: string }).text ?? "").includes("third"))) break;
        if (i === 399) throw new Error("third segment never landed");
        await Bun.sleep(10);
      }
      await kernel.rpc.dispatch("turns.cancel", { instanceId: "pred-local", threadId, runId: run3 });
      releaseHang?.();
      hangNext = false;
      await waitTerminal(threadId, run3);
      expect(await predict(threadId)).toMatchObject({ prediction: null });
      expect(fetchBodies).toHaveLength(2);
      // Turn 4 completes -> fresh PRED-3, never the stale PRED-2/CACHED value.
      await waitTerminal(threadId, await send("fourth question", "pred004-r3-t4"));
      expect(await predict(threadId)).toMatchObject({ prediction: "PRED-3" });
      expect(fetchBodies).toHaveLength(3);
      expect(fetchBodies[2]).toContain("fourth question");
    } finally {
      releaseHang?.();
      await kernel.stop().catch(() => {});
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("end-to-end on a real thread row: settings redaction + generation over seeded timeline", async () => {
    const { kernel, root, fetchBodies } = await bootPrediction();
    try {
      await kernel.rpc.dispatch("settings.update", {
        scope: "instance", instanceId: "pred-local", key: "promptPrediction.direct",
        value: { enabled: true, transport: "openai-chat", baseUrl: "https://api.example.test", model: "m1", apiKey: KEY },
      });
      const view = await kernel.rpc.dispatch("settings.get", {
        scope: "instance", instanceId: "pred-local", key: "promptPrediction.direct",
      }) as { value: unknown };
      expect(JSON.stringify(view)).not.toContain(KEY);
      expect(view.value).toMatchObject({ hasApiKey: true, model: "m1" });

      const created = await kernel.rpc.dispatch("threads.create", {
        instanceId: "pred-local", kind: "direct", agent: "codex", title: "Parser work",
      }) as { thread: { id: string } };
      const threadId = created.thread.id;
      const sent = await kernel.rpc.dispatch("turns.send", {
        instanceId: "pred-local", threadId, text: "fix the parser", requestId: "pred-004-turn",
      }) as { turn: { id: string } };
      for (let i = 0; i < 400; i += 1) {
        const run = await kernel.rpc.dispatch("turns.runs.get", {
          instanceId: "pred-local", threadId, runId: sent.turn.id,
        }) as { turn: { state: string } };
        if (run.turn.state === "terminal") break;
        if (i === 399) throw new Error("turn did not reach terminal");
        await Bun.sleep(10);
      }
      const got = await kernel.rpc.dispatch("threads.get", { instanceId: "pred-local", threadId }) as {
        thread: { revision: number; clearEpoch: number; workspaceId: string };
      };
      const result = await kernel.rpc.dispatch("plugin.prompt_prediction.get", {
        instanceId: "pred-local",
        threadId,
        revision: got.thread.revision,
        clearEpoch: got.thread.clearEpoch,
        agent: "codex",
        workspaceId: got.thread.workspaceId,
      }) as { prediction: string | null };
      expect(result.prediction).toBe("Add a regression test for it");
      expect(fetchBodies).toHaveLength(1);
      expect(fetchBodies[0]).toContain("Implemented the parser.");
      expect(fetchBodies[0]).not.toContain(KEY);
    } finally {
      await kernel.stop().catch(() => {});
      rmSync(root, { recursive: true, force: true });
    }
  });
});
