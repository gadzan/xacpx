import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { api } from "../api/client";
import { i18n } from "../i18n";
import { useDirectBotsStore } from "../stores/direct-bots";
import { useDirectComposerStore } from "../stores/direct-composer";
import { useComposerStore } from "../stores/composer";
import Input from "../components/ConversationPromptInput.vue";
import type { ConversationCompletions, PromptAttachmentRef } from "@ganglion/xacpx-relay-protocol";
let wrappers: Array<ReturnType<typeof mount>> = [];
function ready(
  scope = { conversationId: "c1", topicId: "t1", botId: "b1" },
): ConversationCompletions {
  return {
    version: 1,
    scope,
    revision: "r1",
    commands: {
      status: "ready",
      items: [{ name: "review", description: "adapter" }, { name: "reload" }],
    },
    mentions: {
      status: "ready",
      items: [
        {
          handle: "agent:n:b2",
          displayName: "同名",
          agent: "codex",
          workspace: "backend",
        },
        {
          handle: "agent:n:b3",
          displayName: "同名",
          agent: "claude",
          workspace: "frontend",
        },
      ],
    },
  };
}
function seed() {
  const s = useDirectBotsStore();
  s.instanceId = "i1";
  s.selectedBotId = "b1";
  s.activeConversationId = "c1";
  s.activeTopicId = "t1";
  s.topicReady = true;
  s.botsByInstance.i1 = [
    {
      id: "b1",
      name: "A",
      agent: "codex",
      workspace: "backend",
      enabled: true,
      updatedAt: "now",
      profileRevision: 1,
    },
  ];
  return s;
}
function input(props = {}, mockSend = true) {
  if (mockSend) vi.spyOn(useDirectBotsStore(), "sendPrompt").mockResolvedValue("accepted");
  const w = mount(Input, {
    props,
    global: { plugins: [i18n] },
    attachTo: document.body,
  });
  wrappers.push(w);
  return w;
}
beforeEach(() => {
  setActivePinia(createPinia());
  seed();
  vi.spyOn(api, "rpc").mockResolvedValue(ready());
});
afterEach(() => {
  wrappers.forEach((w) => w.unmount());
  wrappers = [];
  vi.restoreAllMocks();
});
describe("Direct completion", () => {
  it("queries first slash without sending, owns Enter/Tab and exposes a listbox", async () => {
    const w = input(),
      t = w.get("textarea");
    await t.setValue("/re");
    await flushPromises();
    expect(api.rpc).toHaveBeenCalledWith(
      "i1",
      "control.conversation.completions.get",
      { conversationId: "c1", topicId: "t1" },
    );
    expect(w.find('[role="listbox"]').exists()).toBe(true);
    expect(t.attributes("aria-expanded")).toBe("true");
    await t.trigger("keydown", { key: "ArrowDown" });
    await t.trigger("keydown", { key: "Tab" });
    expect((t.element as HTMLTextAreaElement).value).toBe("/reload ");
    expect(useDirectBotsStore().sendPrompt).not.toHaveBeenCalled();
    await t.trigger("keydown", { key: "Enter" });
    expect(useDirectBotsStore().sendPrompt).toHaveBeenCalledWith("/reload ", [], []);
  });
  it("reopens the mention menu after a committed slash dismissed it", async () => {
    const w = input(),
      t = w.get("textarea");
    // Tab commits the first match and marks the menu dismissed.
    await t.setValue("/re");
    await flushPromises();
    await t.trigger("keydown", { key: "Tab" });
    expect((t.element as HTMLTextAreaElement).value).toBe("/review ");
    // A fresh `@` in a new draft must reopen the menu: the dismissal belongs to
    // the committed token, not to the composer.
    await t.setValue("😀 @");
    await flushPromises();
    expect(w.find('[role="listbox"]').exists()).toBe(true);
    expect(t.attributes("aria-expanded")).toBe("true");
  });
  it("slash mode sends no mention query even when the token also looks like a mention", async () => {
    const w = input(),
      t = w.get("textarea");
    await t.setValue("/(@x");
    await flushPromises();
    for (const call of vi.mocked(api.rpc).mock.calls)
      expect(call[2]).not.toHaveProperty("query");
    expect(api.rpc).toHaveBeenCalledWith("i1", "control.conversation.completions.get", { conversationId: "c1", topicId: "t1" });
  });
  it("cold-bot mention mode does not re-poll and keeps pages loaded via more", async () => {
    vi.useFakeTimers();
    try {
      const many = (from: number, n: number) =>
        Array.from({ length: n }, (_, i) => ({ handle: "agent:n:m" + (from + i), displayName: "M" + (from + i), agent: "codex", workspace: "backend" }));
      vi.mocked(api.rpc).mockImplementation(async (_i, _t, payload) => {
        const cursor = (payload as { cursor?: number }).cursor ?? 0;
        return {
          ...ready(),
          commands: { status: "loading", items: [] },
          mentions: { status: "ready", items: many(cursor, 8), ...(cursor === 0 ? { nextCursor: 8 } : {}) },
        };
      });
      const w = input(),
        t = w.get("textarea");
      await t.setValue("@");
      await flushPromises();
      expect(w.text()).toContain("M0");
      const more = w.findAll("button").find((b) => b.text() === i18n.global.t("bot.prompt.moreCompletions"));
      expect(more).toBeDefined();
      await more!.trigger("click");
      await flushPromises();
      expect(w.text()).toContain("M8");
      const calls = vi.mocked(api.rpc).mock.calls.length;
      await vi.advanceTimersByTimeAsync(5000);
      await flushPromises();
      expect(vi.mocked(api.rpc).mock.calls.length).toBe(calls);
      expect(w.text()).toContain("M8");
    } finally {
      vi.useRealTimers();
    }
  });
  it("slash mode still re-polls while commands are loading", async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(api.rpc).mockResolvedValue({ ...ready(), commands: { status: "loading", items: [] } });
      const w = input(),
        t = w.get("textarea");
      await t.setValue("@a /");
      await t.setValue("/");
      await flushPromises();
      const calls = vi.mocked(api.rpc).mock.calls.length;
      await vi.advanceTimersByTimeAsync(1600);
      await flushPromises();
      expect(vi.mocked(api.rpc).mock.calls.length).toBeGreaterThan(calls);
    } finally {
      vi.useRealTimers();
    }
  });
  it("chooses duplicate names by handle with mouse/touch click and edit removes identity", async () => {
    const w = input(),
      t = w.get("textarea");
    const sendPrompt = vi.mocked(useDirectBotsStore().sendPrompt);
    sendPrompt.mockResolvedValue("uncertain");
    await t.setValue("😀 @");
    await flushPromises();
    const choices = w.findAll('[role="option"]');
    expect(choices).toHaveLength(2);
    expect(choices[0]?.text()).toContain("backend");
    await choices[1]!.trigger("click");
    await t.trigger("keydown", { key: "Enter" });
    expect(sendPrompt).toHaveBeenLastCalledWith("😀 @同名 ", [
      { range: [3, 6], handle: "agent:n:b3" },
    ], []);
    expect((t.element as HTMLTextAreaElement).value).toBe("😀 @同名 ");
    await t.setValue("😀 @修改 ");
    await t.trigger("keydown", { key: "Enter" });
    expect(sendPrompt).toHaveBeenLastCalledWith("😀 @修改 ", [], []);
  });
  it("keeps rejected/uncertain drafts and isolates accepted clearing across scope switches", async () => {
    let resolve!: (s: "accepted" | "rejected" | "uncertain" | "orphaned") => void;
    const w = input(),
      t = w.get("textarea"),
      s = useDirectBotsStore();
    vi.mocked(s.sendPrompt).mockImplementation(
      () =>
        new Promise<"accepted" | "rejected" | "uncertain" | "orphaned">((r) => {
          resolve = r;
        }),
    );
    await t.setValue("  first  ");
    await t.trigger("keydown", { key: "Enter" });
    // While the send is in flight the composer is sending-disabled; resolve
    // first, then move scopes (an accepted clear must not clobber the new
    // scope's draft, and the cleared scope must stay cleared).
    resolve("accepted");
    await flushPromises();
    expect((t.element as HTMLTextAreaElement).value).toBe("");
    s.activeTopicId = "t2";
    await flushPromises();
    await t.setValue("second");
    s.activeTopicId = "t1";
    await flushPromises();
    expect((t.element as HTMLTextAreaElement).value).toBe("");
    s.activeTopicId = "t2";
    await flushPromises();
    expect((t.element as HTMLTextAreaElement).value).toBe("second");
  });
  it("IME cannot commit or send; unavailable menus hold Enter until dismissed", async () => {
    vi.mocked(api.rpc).mockResolvedValue({
      ...ready(),
      commands: { status: "unavailable", items: [] },
    });
    const w = input(),
      t = w.get("textarea");
    await t.setValue("/");
    await flushPromises();
    await t.trigger("compositionstart");
    await t.trigger("keydown", { key: "Enter", isComposing: false });
    expect(useDirectBotsStore().sendPrompt).not.toHaveBeenCalled();
    await t.trigger("compositionend");
    await t.trigger("keydown", { key: "Enter" });
    expect(useDirectBotsStore().sendPrompt).not.toHaveBeenCalled();
    await t.trigger("keydown", { key: "Escape" });
    await t.trigger("keydown", { key: "Enter" });
    expect(useDirectBotsStore().sendPrompt).toHaveBeenCalledWith("/", [], []);
  });
  it("scope drafts survive unmount and raw typed names carry no refs", async () => {
    const w = input(),
      t = w.get("textarea");
    await t.setValue("raw @同名 ");
    w.unmount();
    wrappers = [];
    const next = input();
    await flushPromises();
    expect((next.get("textarea").element as HTMLTextAreaElement).value).toBe(
      "raw @同名 ",
    );
    expect(
      useDirectComposerStore().get(JSON.stringify(["i1", "c1", "t1", "b1"]))
        .mentions,
    ).toEqual([]);
  });
  it("sends a staged image with empty text and clears the chip once the prompt is durable", async () => {
    const w = input();
    const composer = useComposerStore();
    composer.bindInstance("i1", JSON.stringify(["direct", "i1", "c1", "t1", "b1"]));
    composer.pending.push({
      id: "local-1",
      uploadId: "u1",
      filename: "shot.png",
      mimeType: "image/png",
      size: 3,
      kind: "image",
      filePath: "/uploads/u1/shot.png",
      status: "ready",
    });
    await w.vm.$nextTick();
    const send = w.get('[data-test="send-prompt-button"]');
    expect(send.attributes("disabled")).toBeUndefined();
    await send.trigger("click");
    await flushPromises();
    expect(useDirectBotsStore().sendPrompt).toHaveBeenCalledWith("", [], [
      expect.objectContaining({ id: "u1", filePath: "/uploads/u1/shot.png", kind: "image" }),
    ]);
    expect(composer.pending).toHaveLength(0);
  });
  it("routes a media-only first message to topic creation and consumes the staged draft", async () => {
    const s = useDirectBotsStore();
    s.activeConversationId = null;
    s.activeTopicId = null;
    const composer = useComposerStore();
    composer.bindInstance("i1", JSON.stringify(["direct", "i1", null, null, "b1"]));
    const stagedScope = JSON.stringify(["direct", "i1", null, null, "b1"]);
    composer.pending.push({
      id: "local-1",
      uploadId: "u1",
      filename: "shot.png",
      mimeType: "image/png",
      size: 3,
      kind: "image",
      filePath: "/uploads/u1/shot.png",
      status: "ready",
    });
    let promptPayload: { text?: string; media?: PromptAttachmentRef[] } | undefined;
    vi.mocked(api.rpc).mockImplementation(async (_instance, type, payload) => {
      if (type === "control.conversations.list") return { conversations: [{ id: "c1" }] } as never;
      if (type === "control.topics.create") return { topic: { id: "t1" } } as never;
      if (type === "control.conversation.history") return { conversationId: "c1", topicId: "t1", messages: [], hasMoreBefore: false, hasMoreAfter: false } as never;
      if (type === "control.conversation.runs.list") return { runs: [] } as never;
      if (type === "control.conversation.trace.get") return { events: [] } as never;
      if (type === "control.conversation.prompt") { promptPayload = payload as never; return {} as never; }
      return ready() as never;
    });
    const w = input({}, false);
    await w.get('[data-test="send-prompt-button"]').trigger("click");
    await flushPromises();
    expect(promptPayload?.media).toHaveLength(1);
    expect(composer.pending).toHaveLength(0);
  });
});

it("clears an identical reference draft on durable WS acceptance even when HTTP loses its response", async () => {
  const s = useDirectBotsStore();
  let fail!: (error: Error) => void;
  vi.mocked(api.rpc).mockImplementation(async (_instance, type) => {
    if (type === "control.conversation.prompt")
      return await new Promise((_resolve, reject) => {
        fail = reject;
      });
    return ready() as never;
  });
  const w = input({}, false),
    t = w.get("textarea");
  await t.setValue("😀 @");
  await flushPromises();
  await w.get('[role="option"]').trigger("click");
  await t.trigger("keydown", { key: "Enter" });
  await flushPromises();
  const requestId = s.currentDraftRequestId!;
  expect(requestId).toBeTruthy();
  s.applyEvent({
    kind: "control-event",
    instanceId: "i1",
    event: {
      type: "conversation-run-changed",
      run: {
        id: "r1",
        conversationId: "c1",
        topicId: "t1",
        requestMessageId: "m1",
        requestId,
        mode: "explicit",
        state: "queued",
        profileRevision: 1,
        createdAt: "now",
      },
    },
  } as never);
  fail(new Error("response lost"));
  await flushPromises();
  expect((t.element as HTMLTextAreaElement).value).toBe("");
  expect(
    useDirectComposerStore().get(JSON.stringify(["i1", "c1", "t1", "b1"]))
      .mentions,
  ).toEqual([]);
  expect(s.promptError).toBeNull();
});

it("refuses a restored reference draft through an old Hub without sending or losing identity", async () => {
  const s = useDirectBotsStore();
  const refs = [{ range: [0, 3] as [number, number], handle: "agent:n:b2" }];
  const scopeKey = JSON.stringify(["i1", "c1", "t1", "b1"]);
  useDirectComposerStore().set(scopeKey, "@同名 ", refs);
  const prompt = vi.fn();
  let supported = false;
  let unknownType = false;
  vi.mocked(api.rpc).mockImplementation(async (_instance, type) => {
    if (type === "control.conversation.completions.get") return (supported ? { ...ready(), mentions: { status: 'unavailable', items: [] } } : unknownType ? { error: { code: 'unknown-type', message: 'old Hub' } } : { version: 0 }) as never;
    if (type === "control.conversation.prompt") { prompt(); return { error: { code: "test-rejected", message: "retry" } } as never; }
    return {} as never;
  });
  expect(await s.sendPrompt("@同名 ", refs)).toBe("rejected");
  expect(prompt).not.toHaveBeenCalled();
  expect(s.promptError).toBe("connectorOutdated");
  expect(useDirectComposerStore().get(scopeKey)).toEqual({ text: "@同名 ", mentions: refs });
  const requestId = s.currentDraftRequestId;
  unknownType = true;
  expect(await s.sendPrompt("@同名 ", refs)).toBe("rejected");
  expect(prompt).not.toHaveBeenCalled();
  expect(s.promptError).toBe("connectorOutdated");
  supported = true;
  await s.sendPrompt("@同名 ", refs);
  expect(prompt).toHaveBeenCalledTimes(1);
  expect(s.currentDraftRequestId).toBe(requestId);
});

it("mention rows badge bot vs session targets; missing targetKind reads as bot", async () => {
  vi.mocked(api.rpc).mockResolvedValue({
    ...ready(),
    mentions: {
      status: "ready",
      items: [
        { handle: "agent:n:b1", displayName: "Helper", agent: "codex", workspace: "backend", targetKind: "bot" },
        { handle: "agent:n:s1", displayName: "Runner", agent: "claude", workspace: "frontend", targetKind: "session", sessionAlias: "runner" },
        // Missing targetKind reads as bot (back-compat with pre-M2 hubs).
        { handle: "agent:n:legacy", displayName: "Legacy", agent: "codex", workspace: "backend" },
      ],
    },
  });
  const w = input(),
    t = w.get("textarea");
  const sendPrompt = vi.mocked(useDirectBotsStore().sendPrompt);
  sendPrompt.mockResolvedValue("uncertain");
  await t.setValue("@");
  await flushPromises();
  const choices = w.findAll('[role="option"]');
  expect(choices).toHaveLength(3);
  expect(choices[0]?.text()).toContain("Bot");
  expect(choices[0]?.text()).toContain("codex · backend");
  expect(choices[0]?.find("svg").exists()).toBe(true);
  expect(choices[1]?.text()).toContain("Session");
  expect(choices[1]?.text()).toContain("claude · frontend");
  expect(choices[1]?.find("svg").exists()).toBe(true);
  expect(choices[2]?.text()).toContain("Bot");
  // Selection submits the canonical handle unchanged.
  await choices[1]!.trigger("click");
  await t.trigger("keydown", { key: "Enter" });
  expect(sendPrompt).toHaveBeenLastCalledWith("@Runner ", [{ range: [0, 7], handle: "agent:n:s1" }], []);
  expect((t.element as HTMLTextAreaElement).value).toBe("@Runner ");
});

describe("ConversationPromptInput explicit scope", () => {
  it("resolves completions against the scope, not the selection", async () => {
    seed();
    const w = input({
      scope: { instanceId: "i1", conversationId: "c1", topicId: "t2", botId: "b1" },
      scopeReady: true,
    });
    const t = w.get("textarea");
    await t.setValue("/re");
    await flushPromises();
    expect(api.rpc).toHaveBeenCalledWith(
      "i1",
      "control.conversation.completions.get",
      { conversationId: "c1", topicId: "t2" },
    );
  });

  it("stays blocked until scopeReady, even with a complete scope", async () => {
    seed();
    const deliver = vi.fn().mockResolvedValue("accepted");
    const w = input({
      deliver,
      scope: { instanceId: "i1", conversationId: "c1", topicId: "t2", botId: "b1" },
    });
    const t = w.get("textarea");
    await t.setValue("hi");
    await t.trigger("keydown", { key: "Enter" });
    expect(deliver).not.toHaveBeenCalled();
  });

  it("sends through the scoped default deliver without a deliver prop", async () => {
    seed();
    (api.rpc as ReturnType<typeof vi.fn>).mockImplementation(async (_instanceId: unknown, method: unknown) => {
      if (method === "control.conversation.prompt") {
        return {
          message: {
            id: "m2", conversationId: "c1", topicId: "t1", seq: 2, role: "user",
            content: "hi scoped", createdAt: "2026-01-01T00:00:01.000Z",
          },
          run: {
            id: "r1", conversationId: "c1", topicId: "t1", requestMessageId: "m2",
            requestId: "req1", mode: "explicit", state: "running", profileRevision: 1,
            createdAt: "2026-01-01T00:00:01.000Z", startedAt: "2026-01-01T00:00:01.000Z",
          },
          memberTurn: null,
        };
      }
      return ready();
    });
    const w = input({
      scope: { instanceId: "i1", conversationId: "c1", topicId: "t1", botId: "b1" },
      scopeReady: true,
    });
    const t = w.get("textarea");
    await t.setValue("hi scoped");
    await t.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(api.rpc).toHaveBeenCalledWith(
      "i1",
      "control.conversation.prompt",
      expect.objectContaining({ conversationId: "c1", topicId: "t1", text: "hi scoped" }),
    );
    // The scoped run is tracked per-topic; the selection stays clean.
    const store = useDirectBotsStore();
    expect(store.activeRunForTopic("i1", "c1", "t1")?.id).toBe("r1");
    expect(store.activeRun).toBeNull();
  });
});
