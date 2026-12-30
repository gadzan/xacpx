import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  bootXacpxKernel, type BootedXacpxKernel } from "../../../src/kernel/bootstrap.js";
import type { Context } from "../../../src/kernel/context.js";
import { resolveDirectUtilityConfig } from "../../../src/kernel/plugins/direct-utility-config.js";
import { resolvePredictionDirectConfig } from "../../../src/kernel/plugins/prompt-prediction/prediction-settings.js";
import {
  AUTO_TITLE_MAX_CODE_POINTS,
  AUTO_TITLE_MAX_TOKENS,
  AUTO_TITLE_TIMEOUT_MS,
  buildAutoTitlePrompt,
  createTopicAutoTitle,
  sanitizeAutoTitle,
  smartFallbackTitle,
  type TopicAutoTitleOptions,
} from "../../../src/kernel/plugins/wave3/topic-auto-title.js";
import type { DbService } from "../../../src/threads/db.js";
import type { ThreadAfterTurnEvent } from "../../../src/threads/types.js";
import type { EnginePromptInput } from "../../../src/bridge/engine/runtime-engine-contract.js";
import type { UtilityTextConfig, UtilityTextDeps, UtilityTextOutcome, UtilityTextRequestOptions } from "../../../src/bridge/engine/runtime/utility-text.js";
import type { RuntimeEngineLike } from "../../../src/kernel/runtime-service.js";
import { cleanupRoot, engine, INSTANCE, tempRoot, waitForTerminal } from "./wave3-helpers.js";

const KEY = "sk-TOPIC004-TEST-KEY";
const DIRECT_CONFIG: UtilityTextConfig = {
  transport: "openai-chat",
  baseUrl: "https://api.example.test",
  model: "m1",
  apiKey: KEY,
};

interface RawThread {
  id: string;
  kind: string;
  title: string;
  revision: number;
  archived: boolean;
  clearEpoch: number;
  policy: Record<string, unknown>;
}

interface CapturedCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  rawBody: string;
}

function rawThread(kernel: BootedXacpxKernel, threadId: string): RawThread {
  const threads = (kernel as unknown as {
    threads: { core: { getThread(id: string): RawThread } };
  }).threads;
  return threads.core.getThread(threadId);
}

function autoTitleOf(thread: RawThread): Record<string, unknown> {
  const value = thread.policy.autoTitle;
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

async function waitFor(check: () => boolean | Promise<boolean>, label: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await check()) return;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await Bun.sleep(5);
  }
}

async function waitStable<T>(read: () => T | Promise<T>, stableMs = 120): Promise<T> {
  let previous = await read();
  let since = Date.now();
  const deadline = Date.now() + 3000;
  for (;;) {
    await Bun.sleep(15);
    const next = await read();
    if (JSON.stringify(next) !== JSON.stringify(previous)) {
      previous = next;
      since = Date.now();
    } else if (Date.now() - since >= stableMs) {
      return next;
    }
    if (Date.now() > deadline) return next;
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const textResponse = (text: string): Response => jsonResponse({ choices: [{ message: { content: text } }] });

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (reason?: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function captureFetch(handler: (call: CapturedCall) => Response | Promise<Response>): {
  calls: CapturedCall[];
  fetchImpl: typeof fetch;
} {
  const calls: CapturedCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const rawBody = typeof init?.body === "string" ? init.body : "";
    let body: Record<string, unknown> = {};
    try {
      body = rawBody ? JSON.parse(rawBody) as Record<string, unknown> : {};
    } catch {
      body = {};
    }
    const headers: Record<string, string> = {};
    if (init?.headers && typeof init.headers === "object" && !Array.isArray(init.headers)) {
      for (const [key, value] of Object.entries(init.headers as Record<string, string>)) headers[key.toLowerCase()] = String(value);
    }
    const call: CapturedCall = { url, method: init?.method ?? "GET", headers, body, rawBody };
    calls.push(call);
    return await handler(call);
  }) as typeof fetch;
  return { calls, fetchImpl };
}

function withDirectConfig(topicAutoTitle: TopicAutoTitleOptions): TopicAutoTitleOptions {
  return {
    resolveDirectConfig: () => ({ config: { ...DIRECT_CONFIG }, source: "own" }),
    ...topicAutoTitle,
  };
}

async function bootTopicKernel(root: string, options: {
  createEngine?: () => RuntimeEngineLike;
  topicAutoTitle?: TopicAutoTitleOptions;
} = {}): Promise<BootedXacpxKernel> {
  return await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: root }],
    runtime: { createEngine: options.createEngine ?? (() => engine() as unknown as RuntimeEngineLike) },
    scheduler: { intervalMs: 5 },
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
    ...(options.topicAutoTitle ? { topicAutoTitle: options.topicAutoTitle } : {}),
  });
}

async function makeParent(kernel: BootedXacpxKernel, title = "Topic bot"): Promise<string> {
  const created = await kernel.rpc.dispatch("threads.create", {
    instanceId: INSTANCE, kind: "direct", agent: "codex", workspace: "home", title,
  }) as { thread: { id: string } };
  return created.thread.id;
}

async function makeTopic(kernel: BootedXacpxKernel, parentThreadId: string, title?: string): Promise<string> {
  const created = await kernel.rpc.dispatch("plugin.topic.create", {
    parentThreadId,
    ...(title !== undefined ? { title } : {}),
  }) as { thread: { id: string } };
  return created.thread.id;
}

async function sendCompleted(
  kernel: BootedXacpxKernel,
  threadId: string,
  text: string,
  requestId: string,
  attachments?: Array<Record<string, unknown>>,
): Promise<{ turnId: string }> {
  const sent = await kernel.rpc.dispatch("turns.send", {
    instanceId: INSTANCE, threadId, text, requestId,
    ...(attachments ? { attachments } : {}),
  }) as { turn: { id: string } };
  await waitForTerminal(kernel as never, threadId, sent.turn.id);
  return { turnId: sent.turn.id };
}

async function listTopics(kernel: BootedXacpxKernel, parentThreadId: string): Promise<Array<Record<string, unknown>>> {
  const listed = await kernel.rpc.dispatch("plugin.topics.list", {
    instanceId: INSTANCE, parentThreadId,
  }) as { topics: Array<Record<string, unknown>> };
  return listed.topics;
}

function subscribeRealtime(kernel: BootedXacpxKernel): Array<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = [];
  kernel.rpcGateway.subscribe((event) => events.push(event as unknown as Record<string, unknown>));
  return events;
}

function titleUpdateEvents(events: Array<Record<string, unknown>>, threadId: string): Array<Record<string, unknown>> {
  return events.filter((event) => {
    if (event.type !== "thread.event" || event.threadId !== threadId) return false;
    const rpcEvent = event.event as Record<string, unknown> | undefined;
    const payload = rpcEvent?.payload as Record<string, unknown> | undefined;
    return rpcEvent?.kind === "lifecycle" && payload?.action === "thread.updated";
  });
}

describe("TOPIC-004 L1: sanitizeAutoTitle", () => {
  const table: Array<[string, string, string | null]> = [
    ["plain", "Billing refactor", "Billing refactor"],
    ["quotes+period", "  \"Billing refactor.\"  ", "Billing refactor"],
    ["prefix", "Title: Billing refactor", "Billing refactor"],
    ["heading", "# Release plan", "Release plan"],
    ["bold", "**Launch checklist**", "Launch checklist"],
    ["code fence", "```\nBilling refactor\n```", "Billing refactor"],
    ["multi line", "First line\nSecond line", "First line"],
    ["control chars", "Billing\trefactor\u0000 now", "Billing refactor now"],
    ["final period", "Billing refactor.", "Billing refactor"],
    ["generic topic", "Topic", null],
    ["generic untitled", "  untitled ", null],
    ["url only", "https://example.com/a", null],
    ["punctuation only", "\uff01\uff01\uff01", null],
    ["empty", "", null],
    ["whitespace", "   \n  ", null],
    ["long ascii", "a".repeat(120), "a".repeat(60)],
    ["long emoji", "A" + "\ud83d\ude80".repeat(80), "A" + "\ud83d\ude80".repeat(59)],
  ];
  for (const [name, input, expected] of table) {
    test(name, () => {
      expect(sanitizeAutoTitle(input)).toBe(expected);
    });
  }
});

describe("TOPIC-004 L1: smartFallbackTitle", () => {
  const table: Array<[string, string, string]> = [
    ["english first sentence", "Help me refactor the billing module. It has many edge cases.", "Help me refactor the billing module"],
    ["chinese first sentence", "\u5e2e\u6211\u68c0\u67e5\u4e00\u4e0b\u767b\u5f55\u9875\u4e3a\u4ec0\u4e48\u4e00\u76f4\u62a5\u9519\u3002\u8c22\u8c22", "\u5e2e\u6211\u68c0\u67e5\u4e00\u4e0b\u767b\u5f55\u9875\u4e3a\u4ec0\u4e48\u4e00\u76f4\u62a5\u9519"],
    ["paragraphs", "\u7b2c\u4e00\u884c\n\n\u7b2c\u4e8c\u6bb5\u5185\u5bb9", "\u7b2c\u4e00\u884c \u7b2c\u4e8c\u6bb5\u5185\u5bb9"],
    ["markdown list", "# \u53d1\u5e03\u8ba1\u5212\n\n- \u5148\u8dd1\u56de\u5f52\n- \u518d\u53d1\u5e03", "\u53d1\u5e03\u8ba1\u5212 \u5148\u8dd1\u56de\u5f52 \u518d\u53d1\u5e03"],
    ["long unpunctuated", "a".repeat(400), "a".repeat(AUTO_TITLE_MAX_CODE_POINTS)],
    ["emoji and cjk", "\ud83d\ude80 \u53d1\u5e03\u524d\u68c0\u67e5 \ud83e\uddea \u4e0e\u56de\u5f52\u6d4b\u8bd5", "\ud83d\ude80 \u53d1\u5e03\u524d\u68c0\u67e5 \ud83e\uddea \u4e0e\u56de\u5f52\u6d4b\u8bd5"],
    ["control whitespace", "\u0000\t  \r\n", ""],
    ["punctuation symbols", "\uff1f\uff01\u2026\u2026 ---", ""],
    ["exact limit", "t".repeat(60), "t".repeat(60)],
    ["over limit", "t".repeat(61), "t".repeat(60)],
    ["emoji truncation safe", "\ud83d\ude80".repeat(30) + "\u6c49".repeat(40), "\ud83d\ude80".repeat(30) + "\u6c49".repeat(30)],
    ["markdown link", "Use [the docs](https://example.com/x) please", "Use the docs please"],
    ["code block only", "```js\nconst x = 1\n```", ""],
    ["semicolon sentence", "First part; second part", "First part"],
    ["html tags", "<b>Hello</b> world", "Hello world"],
  ];
  for (const [name, input, expected] of table) {
    test(name, () => {
      expect(smartFallbackTitle(input)).toBe(expected);
      expect(smartFallbackTitle(input)).not.toContain("\n");
    });
  }
});

test("TOPIC-004 L1: buildAutoTitlePrompt is ASCII, bilingual and clips context", () => {
  const prompt = buildAutoTitlePrompt({
    userText: "u".repeat(900),
    assistantText: "a".repeat(900),
  });
  expect(/\p{Script=Han}/u.test(prompt.system)).toBe(false);
  expect(prompt.system).toContain("same language");
  expect(prompt.system).toContain("Do not use quotes, markdown");
  expect(prompt.user).toContain("User message:");
  expect(prompt.user).toContain("Assistant reply:");
  expect(prompt.user).toContain("Title:");
  expect(prompt.user).toContain("u".repeat(400));
  expect(prompt.user).not.toContain("u".repeat(401));
  expect(prompt.user).toContain("a".repeat(400));
  expect(prompt.user).not.toContain("a".repeat(401));
});

test("TOPIC-004 L1: shared direct-config resolution matches prediction semantics", () => {
  const own = { enabled: true, transport: "openai-chat", baseUrl: "https://own.test", model: "own-model", apiKey: "own-key" };
  const auto = { enabled: true, transport: "anthropic", baseUrl: "https://auto.test", model: "auto-model", apiKey: "auto-key" };
  const resolvedOwn = resolveDirectUtilityConfig(own, auto);
  expect(resolvedOwn).toMatchObject({ source: "own", config: { model: "own-model", baseUrl: "https://own.test", timeoutMs: 12_000 } });
  expect(resolvePredictionDirectConfig(own, auto)).toEqual(resolveDirectUtilityConfig(own, auto, 12_000));

  const override = { enabled: false, transport: "openai-chat", model: "override-model" };
  const borrowed = resolveDirectUtilityConfig(override, auto);
  expect(borrowed).toMatchObject({
    source: "shared",
    config: { transport: "anthropic", model: "override-model", baseUrl: "https://auto.test", timeoutMs: 12_000 },
  });
  expect(resolveDirectUtilityConfig(override, auto, AUTO_TITLE_TIMEOUT_MS)?.config.timeoutMs).toBe(4_000);
  expect(resolvePredictionDirectConfig(override, auto)).toEqual(resolveDirectUtilityConfig(override, auto, 12_000));

  const borrowedNoOverride = resolveDirectUtilityConfig({ enabled: false, transport: "openai-chat" }, auto);
  expect(borrowedNoOverride?.config.model).toBe("auto-model");

  expect(resolveDirectUtilityConfig(null, null)).toBeUndefined();
  expect(resolveDirectUtilityConfig({ enabled: true, transport: "openai-chat", model: "no-key" }, null)).toBeUndefined();
  expect(resolveDirectUtilityConfig({ enabled: true, transport: "openai-chat", apiKey: "k" }, { enabled: false })).toBeUndefined();
});

test("B1 manual title create: no marker, no model call across turns", async () => {
  const root = tempRoot("xacpx-topic004-b1-");
  const { calls, fetchImpl } = captureFetch(() => { throw new Error("fetch must not be called"); });
  const kernel = await bootTopicKernel(root, { topicAutoTitle: withDirectConfig({ fetchImpl }) });
  try {
    const parent = await makeParent(kernel);
    const topic = await makeTopic(kernel, parent, "  Quarterly review  ");
    expect(rawThread(kernel, topic).title).toBe("Quarterly review");
    expect(autoTitleOf(rawThread(kernel, topic))).toEqual({});
    expect(rawThread(kernel, topic).revision).toBe(1);

    const listed = await listTopics(kernel, parent);
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      threadId: topic, title: "Quarterly review", revision: 1, autoTitlePending: false, autoTitleUntitled: false,
    });

    const realtime = subscribeRealtime(kernel);
    await sendCompleted(kernel, topic, "First turn text.", "b1-turn-1");
    await sendCompleted(kernel, topic, "Second turn text.", "b1-turn-2");
    await waitStable(() => rawThread(kernel, topic).title);
    expect(rawThread(kernel, topic).title).toBe("Quarterly review");
    expect(calls).toHaveLength(0);
    expect(autoTitleOf(rawThread(kernel, topic))).toEqual({});
    expect(titleUpdateEvents(realtime, topic)).toHaveLength(0);
  } finally {
    await kernel.stop();
    await cleanupRoot(root);
  }
});

test("B2 blank create boundaries persist pending marker and list fields", async () => {
  const root = tempRoot("xacpx-topic004-b2-");
  const kernel = await bootTopicKernel(root, { topicAutoTitle: withDirectConfig({ fetchImpl: captureFetch(() => textResponse("x")).fetchImpl }) });
  try {
    const parent = await makeParent(kernel);
    const omitted = await makeTopic(kernel, parent);
    const empty = await makeTopic(kernel, parent, "");
    const whitespace = await makeTopic(kernel, parent, "   \t ");
    const manual = await makeTopic(kernel, parent, "  Named by hand  ");

    for (const topic of [omitted, empty, whitespace]) {
      const thread = rawThread(kernel, topic);
      expect(thread.title).toBe("Topic");
      expect(thread.revision).toBe(1);
      expect(autoTitleOf(thread)).toEqual({ pending: true, reservedRev: 1 });
    }
    expect(rawThread(kernel, manual).title).toBe("Named by hand");
    expect(autoTitleOf(rawThread(kernel, manual))).toEqual({});

    const listed = await listTopics(kernel, parent);
    const byId = new Map(listed.map((item) => [item.threadId, item]));
    for (const topic of [omitted, empty, whitespace]) {
      expect(byId.get(topic)).toMatchObject({
        title: "Topic", revision: 1, autoTitlePending: true, autoTitleUntitled: false,
      });
    }
    expect(byId.get(manual)).toMatchObject({
      title: "Named by hand", revision: 1, autoTitlePending: false, autoTitleUntitled: false,
    });
  } finally {
    await kernel.stop();
    await cleanupRoot(root);
  }
});

test("B3 first completed turn names the topic from the model and consumes the marker", async () => {
  const root = tempRoot("xacpx-topic004-b3-");
  const { calls, fetchImpl } = captureFetch(() => textResponse("  \"Billing refactor.\"\nSecond line ignored"));
  const kernel = await bootTopicKernel(root, { topicAutoTitle: withDirectConfig({ fetchImpl }) });
  try {
    const parent = await makeParent(kernel);
    const topic = await makeTopic(kernel, parent);
    const realtime = subscribeRealtime(kernel);
    await sendCompleted(kernel, topic, "Help me refactor the billing module. It has many edge cases.", "b3-turn");

    await waitFor(() => rawThread(kernel, topic).title === "Billing refactor", "auto title");
    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.url).toBe("https://api.example.test/v1/chat/completions");
    expect(call.method).toBe("POST");
    expect(call.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(call.body.model).toBe("m1");
    expect(call.body.max_tokens).toBe(64);
    expect(call.body.reasoning_effort).toBe("minimal");
    const messages = call.body.messages as Array<{ role: string; content: string }>;
    expect(messages[0]?.role).toBe("system");
    expect(/\p{Script=Han}/u.test(messages[0]?.content ?? "")).toBe(false);
    expect(messages[0]?.content).toContain("same language");
    expect(messages[1]?.role).toBe("user");
    expect(messages[1]?.content).toContain("Help me refactor the billing module");
    expect(messages[1]?.content).toContain("Assistant reply:");
    expect(messages[1]?.content).not.toContain(KEY);

    const thread = rawThread(kernel, topic);
    expect(thread.title).toBe("Billing refactor");
    expect(autoTitleOf(thread)).toEqual({ pending: false, untitled: false });
    expect(thread.revision).toBeGreaterThan(1);

    const fetched = await kernel.rpc.dispatch("threads.get", { instanceId: INSTANCE, threadId: topic }) as { thread: { title: string } };
    expect(fetched.thread.title).toBe("Billing refactor");
    const listed = await listTopics(kernel, parent);
    expect(listed.find((item) => item.threadId === topic)).toMatchObject({
      title: "Billing refactor", autoTitlePending: false, revision: thread.revision,
    });

    const timeline = await kernel.rpc.dispatch("threads.timeline.get", {
      instanceId: INSTANCE, threadId: topic, limit: 200,
    }) as { events: Array<{ kind: string; payload: unknown }> };
    const lifecycle = timeline.events.filter((event) => event.kind === "lifecycle"
      && (event.payload as Record<string, unknown> | undefined)?.action === "thread.updated");
    expect(lifecycle).toHaveLength(1);
    expect(JSON.stringify(lifecycle[0]?.payload)).toContain("Billing refactor");

    const updates = titleUpdateEvents(realtime, topic);
    expect(updates).toHaveLength(1);
    expect(JSON.stringify(updates[0]?.event)).toContain("Billing refactor");
    expect(JSON.stringify(updates)).not.toContain(KEY);
  } finally {
    await kernel.stop();
    await cleanupRoot(root);
  }
});

test("B4 second/third turns and a kernel restart never rename again", async () => {
  const root = tempRoot("xacpx-topic004-b4-");
  const firstFetch = captureFetch(() => textResponse("Auto title"));
  let kernel = await bootTopicKernel(root, { topicAutoTitle: withDirectConfig({ fetchImpl: firstFetch.fetchImpl }) });
  try {
    const parent = await makeParent(kernel);
    const topic = await makeTopic(kernel, parent);
    await sendCompleted(kernel, topic, "First user message.", "b4-turn-1");
    await waitFor(() => rawThread(kernel, topic).title === "Auto title", "first naming");
    expect(firstFetch.calls).toHaveLength(1);

    const realtime = subscribeRealtime(kernel);
    await sendCompleted(kernel, topic, "Second user message.", "b4-turn-2");
    await sendCompleted(kernel, topic, "Third user message.", "b4-turn-3");
    await waitStable(() => rawThread(kernel, topic).title);
    expect(firstFetch.calls).toHaveLength(1);
    expect(rawThread(kernel, topic).title).toBe("Auto title");
    expect(autoTitleOf(rawThread(kernel, topic))).toEqual({ pending: false, untitled: false });
    expect(titleUpdateEvents(realtime, topic)).toHaveLength(0);

    await kernel.stop();
    const secondFetch = captureFetch(() => textResponse("Should not rename"));
    kernel = await bootTopicKernel(root, { topicAutoTitle: withDirectConfig({ fetchImpl: secondFetch.fetchImpl }) });
    expect(rawThread(kernel, topic).title).toBe("Auto title");
    await sendCompleted(kernel, topic, "Fourth user message.", "b4-turn-4");
    await waitStable(() => rawThread(kernel, topic).title);
    expect(secondFetch.calls).toHaveLength(0);
    expect(rawThread(kernel, topic).title).toBe("Auto title");
  } finally {
    await kernel.stop();
    await cleanupRoot(root);
  }
});

test("B5 no light model config: zero network smart-truncation fallback", async () => {
  const root = tempRoot("xacpx-topic004-b5-");
  const { calls, fetchImpl } = captureFetch(() => { throw new Error("fetch must not be called"); });
  const kernel = await bootTopicKernel(root, { topicAutoTitle: { fetchImpl } });
  try {
    const parent = await makeParent(kernel);
    const topic = await makeTopic(kernel, parent);
    const realtime = subscribeRealtime(kernel);
    await sendCompleted(kernel, topic, "Help me refactor the billing module. It has many edge cases.", "b5-turn");
    await waitFor(() => rawThread(kernel, topic).title === "Help me refactor the billing module", "fallback title");
    expect(calls).toHaveLength(0);
    const thread = rawThread(kernel, topic);
    expect(thread.title.length).toBeLessThanOrEqual(500);
    expect(autoTitleOf(thread)).toEqual({ pending: false, untitled: false });
    const json = JSON.stringify({ events: realtime, policy: thread.policy });
    expect(json).not.toContain("apiKey");
    expect(json).not.toContain("sk-");
    expect(titleUpdateEvents(realtime, topic)).toHaveLength(1);
  } finally {
    await kernel.stop();
    await cleanupRoot(root);
  }
});

test("B6 timeout at 4000ms falls back and a late model response cannot overwrite", async () => {
  const root = tempRoot("xacpx-topic004-b6-");
  const modelResponse = deferred<Response>();
  const timeoutGate = deferred<void>();
  const sleepCalls: number[] = [];
  const { calls, fetchImpl } = captureFetch(() => modelResponse.promise);
  const deps: UtilityTextDeps = {
    sleep: (ms) => {
      sleepCalls.push(ms);
      return timeoutGate.promise;
    },
  };
  const kernel = await bootTopicKernel(root, { topicAutoTitle: withDirectConfig({ fetchImpl, deps }) });
  try {
    const parent = await makeParent(kernel);
    const topic = await makeTopic(kernel, parent);
    const realtime = subscribeRealtime(kernel);
    await sendCompleted(kernel, topic, "Prepare the release checklist. Extra details.", "b6-turn");
    await waitFor(() => calls.length === 1, "model request start");
    expect(sleepCalls).toEqual([4_000]);
    expect(rawThread(kernel, topic).title).toBe("Topic");

    timeoutGate.resolve();
    await waitFor(() => rawThread(kernel, topic).title === "Prepare the release checklist", "timeout fallback");
    expect(titleUpdateEvents(realtime, topic)).toHaveLength(1);

    modelResponse.resolve(textResponse("Late model title"));
    await waitStable(() => ({
      title: rawThread(kernel, topic).title,
      updates: titleUpdateEvents(realtime, topic).length,
      revision: rawThread(kernel, topic).revision,
    }));
    expect(rawThread(kernel, topic).title).toBe("Prepare the release checklist");
    expect(titleUpdateEvents(realtime, topic)).toHaveLength(1);
    expect(autoTitleOf(rawThread(kernel, topic))).toEqual({ pending: false, untitled: false });
  } finally {
    await kernel.stop();
    await cleanupRoot(root);
  }
});

test("B7 fetch failures and malformed responses fall back once without retry", async () => {
  const root = tempRoot("xacpx-topic004-b7-");
  const cases: Array<{ name: string; text: string; expected: string; respond: () => Response }> = [
    { name: "500", text: "Refactor billing module. Extra words.", expected: "Refactor billing module", respond: () => jsonResponse({ error: "boom" }, 500) },
    { name: "401", text: "Check login page. Another sentence.", expected: "Check login page", respond: () => jsonResponse({ error: "unauthorized" }, 401) },
    { name: "429", text: "Review launch plan. More text.", expected: "Review launch plan", respond: () => jsonResponse({ error: "quota" }, 429) },
    { name: "malformed", text: "Prepare release notes. Details.", expected: "Prepare release notes", respond: () => new Response("not json", { status: 200, headers: { "content-type": "application/json" } }) },
    { name: "empty", text: "Audit permissions. Details.", expected: "Audit permissions", respond: () => textResponse("   ") },
    { name: "network", text: "Clean up workspace. Details.", expected: "Clean up workspace", respond: () => { throw new TypeError("network down"); } },
  ];
  let callIndex = 0;
  const { calls, fetchImpl } = captureFetch(() => cases[callIndex++]!.respond());
  const kernel = await bootTopicKernel(root, { topicAutoTitle: withDirectConfig({ fetchImpl }) });
  try {
    const parent = await makeParent(kernel);
    for (const [index, entry] of cases.entries()) {
      const topic = await makeTopic(kernel, parent);
      await sendCompleted(kernel, topic, entry.text, `b7-turn-${index}`);
      await waitFor(() => rawThread(kernel, topic).title === entry.expected, `${entry.name} fallback`);
      const thread = rawThread(kernel, topic);
      expect(thread.title).toBe(entry.expected);
      expect(thread.title).not.toContain("error");
      expect(thread.title).not.toContain("unauthorized");
      expect(autoTitleOf(thread)).toEqual({ pending: false, untitled: false });
      expect(calls.length).toBe(index + 1);
      await sendCompleted(kernel, topic, "Second turn should not retry.", `b7-second-${index}`);
      await waitStable(() => rawThread(kernel, topic).title);
      expect(calls.length).toBe(index + 1);
    }
    expect(calls).toHaveLength(cases.length);
  } finally {
    await kernel.stop();
    await cleanupRoot(root);
  }
});

test("B8 invalid or overlong model output is sanitized or falls back once", async () => {
  const root = tempRoot("xacpx-topic004-b8-");
  const responses = [
    () => textResponse("Topic"),
    () => textResponse("y".repeat(200)),
    () => textResponse("# **A very good title**"),
  ];
  let index = 0;
  const { calls, fetchImpl } = captureFetch(() => responses[index++]!());
  const kernel = await bootTopicKernel(root, { topicAutoTitle: withDirectConfig({ fetchImpl }) });
  try {
    const parent = await makeParent(kernel);
    const generic = await makeTopic(kernel, parent);
    await sendCompleted(kernel, generic, "Use this sentence as fallback. More.", "b8-generic");
    await waitFor(() => rawThread(kernel, generic).title === "Use this sentence as fallback", "generic fallback");

    const long = await makeTopic(kernel, parent);
    await sendCompleted(kernel, long, "Long title topic. More.", "b8-long");
    await waitFor(() => rawThread(kernel, long).title === "y".repeat(60), "long truncation");

    const markdown = await makeTopic(kernel, parent);
    await sendCompleted(kernel, markdown, "Markdown title topic. More.", "b8-markdown");
    await waitFor(() => rawThread(kernel, markdown).title === "A very good title", "markdown cleanup");

    expect(calls).toHaveLength(3);
    expect(autoTitleOf(rawThread(kernel, generic))).toEqual({ pending: false, untitled: false });
    expect(autoTitleOf(rawThread(kernel, long))).toEqual({ pending: false, untitled: false });
  } finally {
    await kernel.stop();
    await cleanupRoot(root);
  }
});

test("B9 end-to-end markdown fallback produces a single-line readable title", async () => {
  const root = tempRoot("xacpx-topic004-b9-");
  const kernel = await bootTopicKernel(root, { topicAutoTitle: { fetchImpl: captureFetch(() => textResponse("x")).fetchImpl } });
  try {
    const parent = await makeParent(kernel);
    const topic = await makeTopic(kernel, parent);
    await sendCompleted(kernel, topic, "# Release plan\n\n- Run regression\n- Publish", "b9-turn");
    await waitFor(() => rawThread(kernel, topic).title === "Release plan Run regression Publish", "markdown fallback");
    const title = rawThread(kernel, topic).title;
    expect(title).not.toContain("\n");
    expect(title).not.toContain("#");
  } finally {
    await kernel.stop();
    await cleanupRoot(root);
  }
});

test("B10 after-turn listener returns under 50ms and the main turn never awaits the model", async () => {
  const root = tempRoot("xacpx-topic004-b10-");
  const requests: Array<{ signal: AbortSignal; options: UtilityTextRequestOptions }> = [];
  const pendingResolvers: Array<(outcome: UtilityTextOutcome) => void> = [];
  const requestText = (_config: UtilityTextConfig, options: UtilityTextRequestOptions): Promise<UtilityTextOutcome> => {
    requests.push({ signal: options.signal, options });
    return new Promise<UtilityTextOutcome>((resolve) => { pendingResolvers.push(resolve); });
  };
  const kernel = await bootTopicKernel(root, {
    topicAutoTitle: {
      resolveDirectConfig: () => ({ config: { ...DIRECT_CONFIG }, source: "own" }),
      requestText,
    },
  });
  try {
    const parent = await makeParent(kernel);
    const first = await makeTopic(kernel, parent);
    const started = Date.now();
    await sendCompleted(kernel, first, "First topic slow model message.", "b10-turn-1");
    const elapsed = Date.now() - started;
    expect(requests).toHaveLength(1);
    expect(elapsed).toBeLessThan(2_000);
    expect(rawThread(kernel, first).title).toBe("Topic");

    // A second turn on the same topic is not blocked and does not start a second request.
    await sendCompleted(kernel, first, "Second turn while pending.", "b10-turn-2");
    expect(requests).toHaveLength(1);

    // Another topic is also not blocked by the pending naming request.
    const second = await makeTopic(kernel, parent);
    await sendCompleted(kernel, second, "Second topic message.", "b10-turn-3");
    expect(requests).toHaveLength(2);

    pendingResolvers[0]!({ kind: "text", text: "First topic title" });
    await waitFor(() => rawThread(kernel, first).title === "First topic title", "first topic title");
    expect(rawThread(kernel, second).title).toBe("Topic");
    pendingResolvers[1]!({ kind: "text", text: "Second topic title" });
    await waitFor(() => rawThread(kernel, second).title === "Second topic title", "second topic title");
  } finally {
    await kernel.stop();
    await cleanupRoot(root);
  }
});

test("B10 listener timing: onAfterTurn itself returns synchronously under 50ms", async () => {
  const root = tempRoot("xacpx-topic004-b10-direct-");
  const kernel = await bootTopicKernel(root);
  try {
    const parent = await makeParent(kernel);
    const topic = await makeTopic(kernel, parent);
    await kernel.plugins.set("plugin-bots", false);
    const { turnId } = await sendCompleted(kernel, topic, "Direct listener timing message.", "b10-direct-turn");
    const requests: UtilityTextRequestOptions[] = [];
    const resolver = deferred<UtilityTextOutcome>();
    const autoTitle = createTopicAutoTitle({
      ctx: kernel as unknown as Context,
      db: kernel.db as unknown as DbService,
      instanceId: () => INSTANCE,
      options: {
        resolveDirectConfig: () => ({ config: { ...DIRECT_CONFIG }, source: "own" }),
        requestText: (_config, options) => {
          requests.push(options);
          return resolver.promise;
        },
      },
    });
    const event: ThreadAfterTurnEvent = {
      threadId: topic,
      turnId,
      workItemId: "wi",
      attemptId: "at",
      memberId: "mb",
      clearEpoch: 0,
      attemptGeneration: 0,
      status: "completed",
      text: "ok",
    };
    const started = performance.now();
    autoTitle.onAfterTurn(event);
    const elapsed = performance.now() - started;
    expect(elapsed).toBeLessThan(50);
    await waitFor(() => requests.length === 1, "request start");
    resolver.resolve({ kind: "text", text: "Direct listener title" });
    await waitFor(() => rawThread(kernel, topic).title === "Direct listener title", "direct listener title");
    autoTitle.dispose();
  } finally {
    await kernel.stop();
    await cleanupRoot(root);
  }
});

test("B11 failed/cancelled/indeterminate turns are ignored; the next completed turn names once", async () => {
  const root = tempRoot("xacpx-topic004-b11-");
  const prompts: EnginePromptInput[] = [];
  const createEngine = () => ({
    start() {},
    async dispose() {},
    async prompt(input: EnginePromptInput) {
      prompts.push(input);
      if (input.text.startsWith("FAIL")) throw new Error("engine failure");
      return { text: "ok" };
    },
    async cancel() { return { cancelled: true, message: "cancelled" }; },
  }) as unknown as RuntimeEngineLike;
  const { calls, fetchImpl } = captureFetch(() => textResponse("Recovered topic title"));
  const kernel = await bootTopicKernel(root, { createEngine, topicAutoTitle: withDirectConfig({ fetchImpl }) });
  try {
    const parent = await makeParent(kernel);
    const topic = await makeTopic(kernel, parent);
    await sendCompleted(kernel, topic, "FAIL this turn.", "b11-fail");
    await waitStable(() => ({ title: rawThread(kernel, topic).title, pending: autoTitleOf(rawThread(kernel, topic)).pending }));
    expect(prompts.length).toBe(1);
    expect(calls).toHaveLength(0);
    expect(rawThread(kernel, topic).title).toBe("Topic");
    expect(autoTitleOf(rawThread(kernel, topic)).pending).toBe(true);

    await kernel.plugins.set("plugin-bots", false);
    const { turnId } = await sendCompleted(kernel, topic, "Synthetic status probe.", "b11-statuses");
    const requestOptions: UtilityTextRequestOptions[] = [];
    const autoTitle = createTopicAutoTitle({
      ctx: kernel as unknown as Context,
      db: kernel.db as unknown as DbService,
      instanceId: () => INSTANCE,
      options: {
        resolveDirectConfig: () => ({ config: { ...DIRECT_CONFIG }, source: "own" }),
        requestText: (_config, options) => {
          requestOptions.push(options);
          return Promise.resolve({ kind: "text", text: "Should not apply" });
        },
      },
    });
    const baseEvent: ThreadAfterTurnEvent = {
      threadId: topic,
      turnId,
      workItemId: "wi",
      attemptId: "at",
      memberId: "mb",
      clearEpoch: 0,
      attemptGeneration: 0,
      status: "completed",
      text: "error text should not name",
    };
    for (const status of ["failed", "cancelled", "indeterminate"] as const) {
      autoTitle.onAfterTurn({ ...baseEvent, status });
    }
    await Bun.sleep(30);
    expect(requestOptions).toHaveLength(0);
    expect(rawThread(kernel, topic).title).toBe("Topic");
    expect(autoTitleOf(rawThread(kernel, topic)).pending).toBe(true);
    autoTitle.dispose();
    await kernel.plugins.set("plugin-bots", true);

    await sendCompleted(kernel, topic, "Please name this topic now.", "b11-recover");
    await waitFor(() => rawThread(kernel, topic).title === "Recovered topic title", "recovered naming");
    expect(calls).toHaveLength(1);
    expect(autoTitleOf(rawThread(kernel, topic))).toEqual({ pending: false, untitled: false });
  } finally {
    await kernel.stop();
    await cleanupRoot(root);
  }
});

test("B12 manual rename during an in-flight model call wins and the late result is discarded", async () => {
  const root = tempRoot("xacpx-topic004-b12-");
  const response = deferred<Response>();
  const { calls, fetchImpl } = captureFetch(() => response.promise);
  const kernel = await bootTopicKernel(root, { topicAutoTitle: withDirectConfig({ fetchImpl }) });
  try {
    const parent = await makeParent(kernel);
    const topic = await makeTopic(kernel, parent);
    await sendCompleted(kernel, topic, "Race rename manual title message.", "b12-turn");
    await waitFor(() => calls.length === 1, "model request start");

    const before = rawThread(kernel, topic);
    const realtime = subscribeRealtime(kernel);
    const updated = await kernel.rpc.dispatch("threads.update", {
      instanceId: INSTANCE, threadId: topic, title: "My manual title", expectedRevision: before.revision,
    }) as { thread: { title: string; revision: number } };
    expect(updated.thread.title).toBe("My manual title");
    expect(autoTitleOf(rawThread(kernel, topic))).toEqual({ pending: false, untitled: false });
    const manualRevision = rawThread(kernel, topic).revision;
    const manualUpdates = titleUpdateEvents(realtime, topic).length;
    expect(manualUpdates).toBe(1);

    response.resolve(textResponse("Late model title"));
    await waitStable(() => ({
      title: rawThread(kernel, topic).title,
      revision: rawThread(kernel, topic).revision,
      updates: titleUpdateEvents(realtime, topic).length,
    }));
    expect(rawThread(kernel, topic).title).toBe("My manual title");
    expect(rawThread(kernel, topic).revision).toBe(manualRevision);
    expect(titleUpdateEvents(realtime, topic)).toHaveLength(manualUpdates);
    expect(JSON.stringify(realtime)).not.toContain("Late model title");
  } finally {
    await kernel.stop();
    await cleanupRoot(root);
  }
});

test("B13 revision drift during modeling discards the model title; later manual title remains final", async () => {
  const root = tempRoot("xacpx-topic004-b13-");
  const firstResponse = deferred<Response>();
  let call = 0;
  const { calls, fetchImpl } = captureFetch(() => {
    call += 1;
    if (call === 1) return firstResponse.promise;
    return textResponse("Model wrote first");
  });
  const kernel = await bootTopicKernel(root, { topicAutoTitle: withDirectConfig({ fetchImpl }) });
  try {
    const parent = await makeParent(kernel);
    const topic = await makeTopic(kernel, parent);
    await sendCompleted(kernel, topic, "Revision drift topic message.", "b13-turn");
    await waitFor(() => calls.length === 1, "model request start");

    // A non-title settings update must bump revision without clearing pending.
    const before = rawThread(kernel, topic);
    await kernel.rpc.dispatch("threads.update", {
      instanceId: INSTANCE, threadId: topic, settings: { permissionMode: "auto" }, expectedRevision: before.revision,
    });
    const drifted = rawThread(kernel, topic);
    expect(drifted.revision).toBe(before.revision + 1);
    expect(autoTitleOf(drifted).pending).toBe(true);

    const realtime = subscribeRealtime(kernel);
    firstResponse.resolve(textResponse("Conflicting model title"));
    await waitStable(() => ({
      title: rawThread(kernel, topic).title,
      pending: autoTitleOf(rawThread(kernel, topic)).pending,
    }));
    expect(rawThread(kernel, topic).title).toBe("Topic");
    expect(autoTitleOf(rawThread(kernel, topic)).pending).toBe(false);
    expect(titleUpdateEvents(realtime, topic)).toHaveLength(0);

    const manualTitleTopic = await makeTopic(kernel, parent);
    await sendCompleted(kernel, manualTitleTopic, "Model first then manual message.", "b13-turn-2");
    await waitFor(() => rawThread(kernel, manualTitleTopic).title === "Model wrote first", "model first");
    const latest = rawThread(kernel, manualTitleTopic);
    await kernel.rpc.dispatch("threads.update", {
      instanceId: INSTANCE, threadId: manualTitleTopic, title: "User intent wins", expectedRevision: latest.revision,
    });
    expect(rawThread(kernel, manualTitleTopic).title).toBe("User intent wins");
  } finally {
    await kernel.stop();
    await cleanupRoot(root);
  }
});

test("B14 archive / delete / clear during an in-flight model call never resurrects a title", async () => {
  const root = tempRoot("xacpx-topic004-b14-");
  const pending: Array<{ resolve: (text: string) => void }> = [];
  const requestText = (_config: UtilityTextConfig, _options: UtilityTextRequestOptions): Promise<UtilityTextOutcome> => {
    return new Promise<UtilityTextOutcome>((resolve) => {
      pending.push({ resolve: (text) => resolve({ kind: "text", text }) });
    });
  };
  const kernel = await bootTopicKernel(root, {
    topicAutoTitle: {
      resolveDirectConfig: () => ({ config: { ...DIRECT_CONFIG }, source: "own" }),
      requestText,
    },
  });
  try {
    const parent = await makeParent(kernel);
    const realtime = subscribeRealtime(kernel);

    const archiveTopicId = await makeTopic(kernel, parent);
    await sendCompleted(kernel, archiveTopicId, "Archive during model request.", "b14-archive");
    await waitFor(() => pending.length === 1, "archive model start");
    await kernel.rpc.dispatch("threads.archive", {
      instanceId: INSTANCE, threadId: archiveTopicId, archived: true, expectedRevision: rawThread(kernel, archiveTopicId).revision,
    });
    pending[0]!.resolve("Archived model title");
    await Bun.sleep(60);
    expect(rawThread(kernel, archiveTopicId).archived).toBe(true);
    expect(rawThread(kernel, archiveTopicId).title).toBe("Topic");
    expect(JSON.stringify(titleUpdateEvents(realtime, archiveTopicId))).not.toContain("Archived model title");

    const deleteTopicId = await makeTopic(kernel, parent);
    await sendCompleted(kernel, deleteTopicId, "Delete during model request.", "b14-delete");
    await waitFor(() => pending.length === 2, "delete model start");
    await kernel.rpc.dispatch("threads.delete", {
      instanceId: INSTANCE, threadId: deleteTopicId, mode: "delete",
    });
    pending[1]!.resolve("Deleted model title");
    await Bun.sleep(60);
    await expect(kernel.rpc.dispatch("threads.get", { instanceId: INSTANCE, threadId: deleteTopicId })).rejects.toThrow();

    const clearTopicId = await makeTopic(kernel, parent);
    await sendCompleted(kernel, clearTopicId, "Clear during model request.", "b14-clear");
    await waitFor(() => pending.length === 3, "clear model start");
    const beforeClear = rawThread(kernel, clearTopicId);
    await kernel.rpc.dispatch("threads.update", {
      instanceId: INSTANCE, threadId: clearTopicId, settings: { clear: true },
    });
    const cleared = rawThread(kernel, clearTopicId);
    expect(cleared.clearEpoch).toBe(beforeClear.clearEpoch + 1);
    const clearedRevision = cleared.revision;
    pending[2]!.resolve("Cleared model title");
    await waitStable(() => rawThread(kernel, clearTopicId).title);
    expect(rawThread(kernel, clearTopicId).title).toBe("Topic");
    expect(rawThread(kernel, clearTopicId).clearEpoch).toBe(cleared.clearEpoch);
    expect(rawThread(kernel, clearTopicId).revision).toBeGreaterThanOrEqual(clearedRevision);
    expect(autoTitleOf(rawThread(kernel, clearTopicId)).pending).toBe(false);
    expect(JSON.stringify(realtime)).not.toContain("Cleared model title");
  } finally {
    await kernel.stop();
    await cleanupRoot(root);
  }
});

test("B15 disabling the plugin aborts/ignores the in-flight model result and does not replay after restart", async () => {
  const root = tempRoot("xacpx-topic004-b15-");
  const signals: AbortSignal[] = [];
  const pendingResolvers: Array<(outcome: UtilityTextOutcome) => void> = [];
  const requestText = (_config: UtilityTextConfig, options: UtilityTextRequestOptions): Promise<UtilityTextOutcome> => {
    signals.push(options.signal);
    return new Promise<UtilityTextOutcome>((resolve) => { pendingResolvers.push(resolve); });
  };
  let kernel = await bootTopicKernel(root, {
    topicAutoTitle: {
      resolveDirectConfig: () => ({ config: { ...DIRECT_CONFIG }, source: "own" }),
      requestText,
    },
  });
  try {
    const parent = await makeParent(kernel);
    const topic = await makeTopic(kernel, parent);
    await sendCompleted(kernel, topic, "Disable plugin during model request.", "b15-turn");
    await waitFor(() => pendingResolvers.length === 1, "model start");
    expect(signals[0]?.aborted).toBe(false);

    await kernel.plugins.set("plugin-bots", false);
    expect(signals[0]?.aborted).toBe(true);
    pendingResolvers[0]!({ kind: "text", text: "Disabled model title" });
    await Bun.sleep(60);
    expect(rawThread(kernel, topic).title).toBe("Topic");
    expect(autoTitleOf(rawThread(kernel, topic)).pending).toBe(true);

    await kernel.plugins.set("plugin-bots", true);
    await Bun.sleep(40);
    expect(rawThread(kernel, topic).title).toBe("Topic");

    await kernel.stop();
    const restart = captureFetch(() => { throw new Error("fetch must not be called after restart"); });
    kernel = await bootTopicKernel(root, { topicAutoTitle: withDirectConfig({ fetchImpl: restart.fetchImpl }) });
    await Bun.sleep(40);
    expect(restart.calls).toHaveLength(0);
    expect(rawThread(kernel, topic).title).toBe("Topic");
  } finally {
    await kernel.stop();
    await cleanupRoot(root);
  }
});

test("B16 attachment-only / empty prompt never calls the model and lands untitled terminal", async () => {
  const root = tempRoot("xacpx-topic004-b16-");
  const attachmentPath = join(root, "release-notes-final.png");
  const secondAttachmentPath = join(root, "diagram.png");
  const payload = "fake image bytes";
  writeFileSync(attachmentPath, payload);
  writeFileSync(secondAttachmentPath, payload);
  const { calls, fetchImpl } = captureFetch(() => { throw new Error("fetch must not be called"); });
  const emptyEngine = () => ({
    start() {},
    async dispose() {},
    async prompt() { return { text: "" }; },
    async cancel() { return { cancelled: true, message: "cancelled" }; },
  }) as unknown as RuntimeEngineLike;
  const kernel = await bootTopicKernel(root, {
    createEngine: emptyEngine,
    topicAutoTitle: withDirectConfig({ fetchImpl }),
  });
  try {
    const parent = await makeParent(kernel);
    const topic = await makeTopic(kernel, parent);
    const realtime = subscribeRealtime(kernel);
    const baseAttachment = {
      filename: "release-notes-final.png",
      mimeType: "image/png",
      size: Buffer.byteLength(payload),
      kind: "image",
      filePath: attachmentPath,
    };
    await sendCompleted(kernel, topic, "   ", "b16-turn", [
      { ...baseAttachment, id: "att-1" },
      { ...baseAttachment, id: "att-2", filename: "diagram.png", filePath: secondAttachmentPath },
    ]);
    await waitFor(() => autoTitleOf(rawThread(kernel, topic)).pending === false, "untitled terminal");
    const thread = rawThread(kernel, topic);
    expect(calls).toHaveLength(0);
    expect(thread.title).toBe("Topic");
    expect(autoTitleOf(thread)).toEqual({ pending: false, untitled: true });
    expect(titleUpdateEvents(realtime, topic)).toHaveLength(1);
    expect(JSON.stringify(realtime)).not.toContain(KEY);

    await sendCompleted(kernel, topic, "Follow-up message after untitled.", "b16-turn-2");
    await waitStable(() => rawThread(kernel, topic).title);
    expect(calls).toHaveLength(0);
    expect(rawThread(kernel, topic).title).toBe("Topic");
  } finally {
    await kernel.stop();
    await cleanupRoot(root);
  }
});

test("B17 duplicate after-turn callbacks trigger a single naming request and single title write", async () => {
  const root = tempRoot("xacpx-topic004-b17-");
  const kernel = await bootTopicKernel(root);
  try {
    const parent = await makeParent(kernel);
    const topic = await makeTopic(kernel, parent);
    await kernel.plugins.set("plugin-bots", false);
    const { turnId } = await sendCompleted(kernel, topic, "Duplicate trigger message.", "b17-turn");
    const realtime = subscribeRealtime(kernel);
    const requests: UtilityTextRequestOptions[] = [];
    const resolver = deferred<UtilityTextOutcome>();
    const autoTitle = createTopicAutoTitle({
      ctx: kernel as unknown as Context,
      db: kernel.db as unknown as DbService,
      instanceId: () => INSTANCE,
      options: {
        resolveDirectConfig: () => ({ config: { ...DIRECT_CONFIG }, source: "own" }),
        requestText: (_config, options) => {
          requests.push(options);
          return resolver.promise;
        },
      },
    });
    const event: ThreadAfterTurnEvent = {
      threadId: topic,
      turnId,
      workItemId: "wi",
      attemptId: "at",
      memberId: "mb",
      clearEpoch: 0,
      attemptGeneration: 0,
      status: "completed",
      text: "ok",
    };
    autoTitle.onAfterTurn(event);
    autoTitle.onAfterTurn(event);
    await waitFor(() => requests.length === 1, "single request");
    await Bun.sleep(20);
    expect(requests).toHaveLength(1);
    resolver.resolve({ kind: "text", text: "Once only" });
    await waitFor(() => rawThread(kernel, topic).title === "Once only", "single write");
    expect(requests).toHaveLength(1);
    expect(titleUpdateEvents(realtime, topic)).toHaveLength(1);
    autoTitle.onAfterTurn(event);
    await Bun.sleep(30);
    expect(requests).toHaveLength(1);
    expect(rawThread(kernel, topic).title).toBe("Once only");
    expect(titleUpdateEvents(realtime, topic)).toHaveLength(1);
    autoTitle.dispose();
  } finally {
    await kernel.stop();
    await cleanupRoot(root);
  }
});

test("B18 settings store resolution: own config wins, otherwise borrows autoReview with override", async () => {
  const root = tempRoot("xacpx-topic004-b18-");
  let responseBody: unknown = { choices: [{ message: { content: "Resolved title" } }] };
  const { calls, fetchImpl } = captureFetch(() => jsonResponse(responseBody));
  const kernel = await bootTopicKernel(root, { topicAutoTitle: { fetchImpl } });
  try {
    await kernel.rpc.dispatch("settings.update", {
      scope: "instance", instanceId: INSTANCE, key: "promptPrediction.direct",
      value: { enabled: true, transport: "openai-chat", baseUrl: "https://api.example.test", model: "own-model", apiKey: KEY },
    });
    await kernel.rpc.dispatch("settings.update", {
      scope: "instance", instanceId: INSTANCE, key: "autoReview.direct",
      value: { enabled: true, transport: "openai-chat", baseUrl: "https://auto-review.example.test", model: "auto-model", apiKey: KEY },
    });
    const parent = await makeParent(kernel);
    const ownTopic = await makeTopic(kernel, parent);
    await sendCompleted(kernel, ownTopic, "Own config message.", "b18-own");
    await waitFor(() => rawThread(kernel, ownTopic).title === "Resolved title", "own config title");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.example.test/v1/chat/completions");
    expect(calls[0]?.body.model).toBe("own-model");
    expect(calls[0]?.body.max_tokens).toBe(AUTO_TITLE_MAX_TOKENS);

    await kernel.rpc.dispatch("settings.update", {
      scope: "instance", instanceId: INSTANCE, key: "promptPrediction.direct",
      value: { enabled: false, model: "override-model" },
    });
    await kernel.rpc.dispatch("settings.update", {
      scope: "instance", instanceId: INSTANCE, key: "autoReview.direct",
      value: { enabled: true, transport: "anthropic", baseUrl: "https://auto-review.example.test", model: "auto-model", apiKey: KEY },
    });
    responseBody = { content: [{ type: "text", text: "Borrowed title" }] };
    const borrowedTopic = await makeTopic(kernel, parent);
    await sendCompleted(kernel, borrowedTopic, "Borrowed config message.", "b18-borrowed");
    await waitFor(() => rawThread(kernel, borrowedTopic).title === "Borrowed title", "borrowed config title");
    expect(calls).toHaveLength(2);
    expect(calls[1]?.url).toBe("https://auto-review.example.test/v1/messages");
    expect(calls[1]?.body.model).toBe("override-model");
    expect(calls[1]?.body.max_tokens).toBe(64);
    expect(JSON.stringify(calls.map((item) => item.rawBody))).not.toContain(KEY);
  } finally {
    await kernel.stop();
    await cleanupRoot(root);
  }
});

test("existing topic list fields remain stable alongside the new incremental fields", async () => {
  const root = tempRoot("xacpx-topic004-list-");
  const kernel = await bootTopicKernel(root);
  try {
    const parent = await makeParent(kernel);
    const manual = await makeTopic(kernel, parent, "Stable list topic");
    const listed = await listTopics(kernel, parent);
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      threadId: manual,
      title: "Stable list topic",
      archived: false,
      activeTurnCount: 0,
      pendingApprovals: 0,
      revision: 1,
      autoTitlePending: false,
      autoTitleUntitled: false,
    });
    expect(typeof listed[0]?.workspaceId).toBe("string");
    expect(typeof listed[0]?.lastActiveAt).toBe("string");
  } finally {
    await kernel.stop();
    await cleanupRoot(root);
  }
});
