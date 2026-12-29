import { describe, expect, it } from "bun:test";

import {
  extractUtilityText,
  probeUtilityText,
  requestUtilityText,
  type UtilityTextConfig,
} from "../../../../../src/bridge/engine/runtime/utility-text";

// PRED-004 PR-1 (B3.1-B3.4): the shared utility-text transport extracted
// from auto-review-direct. Wire shapes, status normalization, the hard
// timeout guard, and the beforeDispatch drift seam.

const KEY = "sk-UTILITYKEY" + "42";
const openaiConfig: UtilityTextConfig = {
  transport: "openai-chat",
  baseUrl: "https://api.example.test/",
  model: "m1",
  apiKey: KEY,
};
const anthropicConfig: UtilityTextConfig = { ...openaiConfig, transport: "anthropic" };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const openaiOk = (text: string) => jsonResponse({ choices: [{ message: { content: text } }] });
const anthropicOk = (text: string) => jsonResponse({ content: [{ type: "text", text }] });

interface CapturedCall { url: string; init: RequestInit }

function captureFetch(make: (call: CapturedCall) => Response | Promise<Response>) {
  const calls: CapturedCall[] = [];
  const fetchFn = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const call = { url: String(url), init: init ?? {} };
    calls.push(call);
    return make(call);
  };
  return { calls, fetchFn };
}

const signal = () => new AbortController().signal;

describe("utility-text wire shapes (B3.1)", () => {
  it("openai-chat: POST /v1/chat/completions, Bearer only in header, parameterized body", async () => {
    const { calls, fetchFn } = captureFetch(() => openaiOk("hello"));
    const outcome = await requestUtilityText(
      openaiConfig,
      { system: "SYS", user: "USR", maxTokens: 96, temperature: 0, disableReasoning: true, signal: signal() },
      { fetchFn },
    );
    expect(outcome).toEqual({ kind: "text", text: "hello" });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://api.example.test/v1/chat/completions");
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers.authorization).toBe(`Bearer ${KEY}`);
    const body = JSON.parse(String(calls[0]!.init.body)) as Record<string, unknown>;
    expect(body.model).toBe("m1");
    expect(body.max_tokens).toBe(96);
    expect(body.temperature).toBe(0);
    expect(body.reasoning_effort).toBe("minimal");
    expect(body.messages).toEqual([
      { role: "system", content: "SYS" },
      { role: "user", content: "USR" },
    ]);
    expect(String(calls[0]!.init.body)).not.toContain(KEY);
  });

  it("anthropic: POST /v1/messages, x-api-key + version header, system field, never reasoning fields", async () => {
    const { calls, fetchFn } = captureFetch(() => anthropicOk("hi"));
    const outcome = await requestUtilityText(
      anthropicConfig,
      { system: "SYS", user: "USR", maxTokens: 96, temperature: 0, disableReasoning: true, signal: signal() },
      { fetchFn },
    );
    expect(outcome).toEqual({ kind: "text", text: "hi" });
    expect(calls[0]!.url).toBe("https://api.example.test/v1/messages");
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers["x-api-key"]).toBe(KEY);
    expect(headers["anthropic-version"]).toBe("2023-06-01");
    const body = JSON.parse(String(calls[0]!.init.body)) as Record<string, unknown>;
    expect(body.system).toBe("SYS");
    expect(body.max_tokens).toBe(96);
    expect(body.messages).toEqual([{ role: "user", content: "USR" }]);
    expect(body.reasoning_effort).toBeUndefined();
    expect(body.temperature).toBeUndefined();
  });

  it("extractUtilityText joins anthropic text blocks and rejects malformed shapes", () => {
    expect(extractUtilityText("anthropic", {
      content: [{ type: "text", text: "a" }, { type: "tool_use" }, { type: "text", text: "b" }],
    })).toBe("ab");
    expect(extractUtilityText("anthropic", { content: [] })).toBeUndefined();
    expect(extractUtilityText("openai-chat", { choices: [] })).toBeUndefined();
    expect(extractUtilityText("openai-chat", { choices: [{ message: { content: 42 } }] })).toBeUndefined();
    expect(extractUtilityText("openai-chat", null)).toBeUndefined();
  });
});

describe("utility-text status normalization (B3.2)", () => {
  const cases: Array<[number, unknown]> = [
    [401, { kind: "configuration_unavailable" }],
    [403, { kind: "configuration_unavailable" }],
    [402, { kind: "quota_exhausted" }],
    [429, { kind: "quota_exhausted" }],
    [408, { kind: "transient", failure: "http_error" }],
    [500, { kind: "transient", failure: "http_error" }],
    [503, { kind: "transient", failure: "http_error" }],
    // M-4 (PRED-004 R2): deterministic 4xx are configuration failures, never transient.
    [400, { kind: "configuration_unavailable" }],
    [404, { kind: "configuration_unavailable" }],
    [405, { kind: "configuration_unavailable" }],
    [422, { kind: "configuration_unavailable" }],
  ];
  for (const [status, expected] of cases) {
    it(`HTTP ${status} -> ${JSON.stringify(expected)} in exactly one call`, async () => {
      const { calls, fetchFn } = captureFetch(() => jsonResponse({ error: "x" }, status));
      const outcome = await requestUtilityText(
        openaiConfig,
        { system: "S", user: "U", signal: signal() },
        { fetchFn },
      );
      expect(outcome).toEqual(expected);
      expect(calls).toHaveLength(1);
    });
  }

  it("network rejection -> transient network; malformed JSON and empty content are transient too (B3.4)", async () => {
    const rejecting = captureFetch(() => { throw new Error("boom"); });
    expect(await requestUtilityText(openaiConfig, { system: "S", user: "U", signal: signal() }, { fetchFn: rejecting.fetchFn }))
      .toEqual({ kind: "transient", failure: "network" });
    const malformed = captureFetch(() => new Response("not json", { status: 200 }));
    expect(await requestUtilityText(openaiConfig, { system: "S", user: "U", signal: signal() }, { fetchFn: malformed.fetchFn }))
      .toEqual({ kind: "transient", failure: "malformed" });
    const empty = captureFetch(() => openaiOk("   "));
    expect(await requestUtilityText(openaiConfig, { system: "S", user: "U", signal: signal() }, { fetchFn: empty.fetchFn }))
      .toEqual({ kind: "transient", failure: "empty_response" });
  });
});

describe("utility-text guards (B3.3, B2.11 seam)", () => {
  it("beforeDispatch=false aborts without issuing any request", async () => {
    const { calls, fetchFn } = captureFetch(() => openaiOk("never"));
    const outcome = await requestUtilityText(
      openaiConfig,
      { system: "S", user: "U", signal: signal(), beforeDispatch: () => false },
      { fetchFn },
    );
    expect(outcome).toEqual({ kind: "aborted" });
    expect(calls).toHaveLength(0);
  });

  it("hard timeout guard wins against a fetch that ignores abort and never resolves", async () => {
    let releaseSleep: (() => void) | undefined;
    const sleep = () => new Promise<void>((resolve) => { releaseSleep = resolve; });
    const fetchFn = () => new Promise<Response>(() => {});
    const pending = requestUtilityText(
      openaiConfig,
      { system: "S", user: "U", timeoutMs: 50, signal: signal() },
      { fetchFn: fetchFn as never, sleep },
    );
    releaseSleep?.();
    expect(await pending).toEqual({ kind: "transient", failure: "timeout" });
  });

  it("outer abort surfaces as transient timeout (legacy auto-review mapping)", async () => {
    const controller = new AbortController();
    const fetchFn = (_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      if (init?.signal?.aborted) { reject(new Error("aborted")); return; }
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    });
    const pending = requestUtilityText(
      openaiConfig,
      { system: "S", user: "U", signal: controller.signal },
      { fetchFn: fetchFn as never, sleep: () => new Promise<void>(() => {}) },
    );
    controller.abort();
    expect(await pending).toEqual({ kind: "transient", failure: "timeout" });
  });
});

describe("probeUtilityText four-state contract", () => {
  const run = (make: () => Response | Promise<Response>) =>
    probeUtilityText(openaiConfig, { fetchFn: captureFetch(make).fetchFn });
  it("200 ok / 401 auth_failed / 404 model_unavailable / network error", async () => {
    expect(await run(() => openaiOk("OK"))).toBe("ok");
    expect(await run(() => jsonResponse({}, 401))).toBe("auth_failed");
    expect(await run(() => jsonResponse({}, 404))).toBe("model_unavailable");
    expect(await run(() => { throw new Error("down"); })).toBe("network_error");
  });
  it("400 naming an unknown model -> model_unavailable", async () => {
    expect(await run(() => jsonResponse({ error: { message: "model not_found: m1" } }, 400))).toBe("model_unavailable");
  });
});
