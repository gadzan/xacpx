import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { buildExportFilename, formatThreadMarkdown } from "../../thread/export-markdown";
import ThreadHeader from "../../thread/ThreadHeader.vue";
import ThreadPane from "../../thread/ThreadPane.vue";
import MobileSessionDetailsSheet from "../../components/MobileSessionDetailsSheet.vue";
import { PLUGIN_UI_HOST_KEY, PluginUIHost } from "../../thread/plugin-ui";
import { createThreadEngine } from "../../thread/store";
import { KIND_ADAPTERS } from "../../thread/kind-adapters";
import { adapterFor } from "../../thread/kind-adapters";
import { modalLayers } from "../../lib/mobile-back";
import { fakeClient, makeEvent, makeThread } from "./helpers";
import type { ThreadEvent } from "@ganglion/xacpx-relay-protocol";

const wrappers: VueWrapper[] = [];
const HERE = dirname(fileURLToPath(import.meta.url));
const readThread = (name: string) => readFileSync(join(HERE, "../../thread", name), "utf8");
const AT = new Date("2026-12-13T10:00:00.000Z");

// ------------------------------------------------------- real kernel shapes
// kind:"message" is only the user question. Assistant replies settle as
// kind:"lifecycle" { action:"turn.settled", result:{ text } } toRpcEvent-
// mapped; streams arrive as kind:"trace" prompt.segment shards.
function ev(seq: number, payload: Record<string, unknown>, extra: Record<string, unknown> = {}): ThreadEvent {
  return makeEvent("t1", seq, { id: `e${seq}`, payload: payload as never, ...extra }) as unknown as ThreadEvent;
}
const user = (seq: number, text: string, extraPayload: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  ev(seq, { text, ...extraPayload }, { kind: "message", actor: "human", ...extra });
const settled = (seq: number, text: string, extra: Record<string, unknown> = {}) =>
  ev(seq, { action: "turn.settled", result: { text } }, { kind: "lifecycle", ...extra });
const shard = (seq: number, text: string, extra: Record<string, unknown> = {}) =>
  ev(seq, { stream: { type: "prompt.segment", text } }, { kind: "trace", ...extra });
const commandExec = (seq: number, reply: string, extra: Record<string, unknown> = {}) =>
  ev(seq, { action: "command.exec", command: "/status", reply }, { kind: "lifecycle", actor: "human", ...extra });

// ---------------------------------------------------------------- pure model

describe("formatThreadMarkdown", () => {
  it("exports a real kernel-shaped Q&A: question, settled reply, no trace duplication", () => {
    const { markdown, messageCount } = formatThreadMarkdown({
      title: "Ship the release",
      events: [
        user(1, "How do I cut a release?", {}, { turnId: "turn-1" }),
        shard(2, "Run `bun run build`:", { turnId: "turn-1", workItemId: "wi-1" }),
        shard(3, "\n\n```sh\nbun run build\n```", { turnId: "turn-1", workItemId: "wi-1" }),
        settled(4, "Run `bun run build`:\n\n```sh\nbun run build\n```", { turnId: "turn-1", workItemId: "wi-1" }),
      ],
      locale: "en",
      exportedAt: AT,
    });
    expect(messageCount).toBe(2);
    expect(markdown).toContain("# Ship the release");
    expect(markdown).toContain("Exported at 2026-12-13T10:00:00.000Z · 2 messages");
    expect(markdown).toContain("## You\n\nHow do I cut a release?");
    expect(markdown).toContain("## Assistant\n\nRun `bun run build`:");
    expect(markdown).toContain("```sh\nbun run build\n```");
    // Settled text wins exactly once — shards are not re-exported.
    expect(markdown.split("Run `bun run build`").length - 1).toBe(1);
    expect(markdown.indexOf("## You")).toBeLessThan(markdown.indexOf("## Assistant"));
  });

  it("assembles unsettled replies from trace shards", () => {
    const { markdown, messageCount } = formatThreadMarkdown({
      title: "T",
      events: [
        user(1, "Working?", {}, { turnId: "turn-9" }),
        shard(2, "Still ", { turnId: "turn-9", workItemId: "wi-9" }),
        shard(3, "thinking…", { turnId: "turn-9", workItemId: "wi-9" }),
      ],
      locale: "en",
      exportedAt: AT,
    });
    expect(messageCount).toBe(2);
    expect(markdown).toContain("## Assistant\n\nStill thinking…");
  });

  it("exports command.exec receipts with the triggering command quoted", () => {
    const { markdown, messageCount } = formatThreadMarkdown({
      title: "T",
      events: [user(1, "/status", {}, { turnId: "turn-2" }), commandExec(2, "Instance: local\nThread: t1")],
      locale: "en",
      exportedAt: AT,
    });
    expect(messageCount).toBe(2);
    expect(markdown).toContain("## Assistant\n\n> /status\n\nInstance: local\nThread: t1");
  });

  it("keeps command receipts compatible when the payload carries no command text", () => {
    const noCommand = ev(1, { action: "command.exec", reply: "reply only" }, { kind: "lifecycle", actor: "human" });
    const blankCommand = ev(2, { action: "command.exec", command: "  ", reply: "second reply" }, { kind: "lifecycle", actor: "human" });
    const { markdown } = formatThreadMarkdown({ title: "T", events: [noCommand, blankCommand], locale: "en", exportedAt: AT });
    expect(markdown).toContain("## Assistant\n\nreply only");
    expect(markdown).toContain("## Assistant\n\nsecond reply");
    expect(markdown).not.toContain("> \n");
  });

  it("takes the latest settled text when the same agent key settles twice", () => {
    const events = [
      user(1, "Retry this", {}, { turnId: "turn-r" }),
      settled(2, "stale first result", { turnId: "turn-r", workItemId: "wi-r" }),
      settled(3, "latest retry result", { turnId: "turn-r", workItemId: "wi-r" }),
    ];
    const { markdown, messageCount } = formatThreadMarkdown({ title: "T", events, locale: "en", exportedAt: AT });
    expect(messageCount).toBe(2);
    expect(markdown).toContain("## Assistant\n\nlatest retry result");
    expect(markdown).not.toContain("stale first result");
  });

  it("dedupes double-settled multi-member turns and exports in seq order", () => {
    const events = [
      settled(3, "Ada second settle", { turnId: "turn-g", memberId: "m-ada" }),
      user(1, "Group question", {}, { turnId: "turn-g" }),
      settled(2, "Ada first settle", { turnId: "turn-g", memberId: "m-ada" }),
      settled(4, "Ben answer", { turnId: "turn-g", memberId: "m-ben" }),
    ];
    const { markdown, messageCount } = formatThreadMarkdown({
      title: "T",
      events,
      members: [{ id: "m-ada", name: "Ada" }, { id: "m-ben", name: "Ben" }],
      locale: "en",
      exportedAt: AT,
    });
    expect(messageCount).toBe(3);
    expect(markdown).toContain("## Ada\n\nAda second settle");
    expect(markdown).toContain("## Ben\n\nBen answer");
    expect(markdown).not.toContain("Ada first settle");
    expect(markdown.indexOf("## You")).toBeLessThan(markdown.indexOf("## Ada"));
    expect(markdown.indexOf("## Ada")).toBeLessThan(markdown.indexOf("## Ben"));
  });

  it("exports revised queued prompts but never rewrites assistant text", () => {
    const { markdown, messageCount } = formatThreadMarkdown({
      title: "T",
      events: [
        user(1, "original queued prompt", {}, { turnId: "turn-1" }),
        settled(2, "settled answer", { turnId: "turn-1" }),
        ev(3, { action: "message.revised", text: "edited final prompt" }, { kind: "lifecycle", turnId: "turn-1" }),
      ],
      locale: "en",
      exportedAt: AT,
    });
    expect(messageCount).toBe(2);
    expect(markdown).toContain("## You\n\nedited final prompt");
    expect(markdown).not.toContain("original queued prompt");
    expect(markdown).toContain("## Assistant\n\nsettled answer");
  });

  it("marks scheduler-dispatched user messages in both locales", () => {
    const events = [user(1, "Nightly summary", { metadata: { source: "scheduler" } })];
    expect(formatThreadMarkdown({ title: "T", events, locale: "en", exportedAt: AT }).markdown)
      .toContain("## You (Scheduled)\n\nNightly summary");
    expect(formatThreadMarkdown({ title: "T", events, locale: "zh", exportedAt: AT }).markdown)
      .toContain("## 我（定时任务）\n\nNightly summary");
  });

  it("resolves agent member names by memberId, falling back to Assistant/助手", () => {
    const named = settled(1, "Hello from Ada", { turnId: "turn-1", memberId: "m-ada" });
    const unnamed = settled(2, "Hello anon", { turnId: "turn-2" });
    const en = formatThreadMarkdown({ title: "T", events: [named, unnamed], members: [{ id: "m-ada", name: "Ada" }], locale: "en", exportedAt: AT });
    expect(en.markdown).toContain("## Ada\n\nHello from Ada");
    expect(en.markdown).toContain("## Assistant\n\nHello anon");
    const zh = formatThreadMarkdown({ title: "T", events: [unnamed], locale: "zh", exportedAt: AT });
    expect(zh.markdown).toContain("## 助手\n\nHello anon");
  });

  it("still exports non-own message rows (legacy shapes)", () => {
    const legacy = ev(1, { text: "legacy assistant text", role: "assistant" }, { kind: "message" });
    const { markdown, messageCount } = formatThreadMarkdown({ title: "T", events: [legacy], locale: "en", exportedAt: AT });
    expect(messageCount).toBe(1);
    expect(markdown).toContain("## Assistant\n\nlegacy assistant text");
  });

  it("skips lifecycle/trace noise, thoughts, tool events and empty bodies", () => {
    const { markdown, messageCount } = formatThreadMarkdown({
      title: "T",
      events: [
        ev(1, { action: "turn.started" }, { kind: "lifecycle" }),
        ev(2, { stream: { type: "prompt.thought", text: "hidden reasoning" } }, { kind: "trace" }),
        ev(3, { stream: { type: "prompt.tool_event", event: { title: "ran ls" } } }, { kind: "trace" }),
        user(4, "   \n  "),
        ev(5, {}, { kind: "message", actor: "human" }),
        user(6, "Real question"),
      ],
      locale: "en",
      exportedAt: AT,
    });
    expect(messageCount).toBe(1);
    expect(markdown).toContain("## You\n\nReal question");
    expect(markdown).not.toContain("hidden reasoning");
    expect(markdown).not.toContain("ran ls");
  });

  it("returns messageCount 0 with just a header for an empty thread", () => {
    const { markdown, messageCount } = formatThreadMarkdown({ title: "Empty", events: [], locale: "en", exportedAt: AT });
    expect(messageCount).toBe(0);
    expect(markdown).toContain("# Empty");
    expect(markdown).not.toContain("## ");
  });

  it("uses Chinese headings and meta in zh", () => {
    const { markdown } = formatThreadMarkdown({
      title: "发布",
      events: [user(1, "问题"), settled(2, "回答", { turnId: "turn-1" })],
      locale: "zh",
      exportedAt: AT,
    });
    expect(markdown).toContain("# 发布");
    expect(markdown).toContain("导出于 2026-12-13T10:00:00.000Z · 共 2 条消息");
    expect(markdown).toContain("## 我\n\n问题");
    expect(markdown).toContain("## 助手\n\n回答");
  });
});

describe("buildExportFilename", () => {
  it("strips illegal characters and collapses whitespace", () => {
    expect(buildExportFilename('a<b>:c"d/e\\f|g?h*i')).toBe("a b c d e f g h i.md");
    expect(buildExportFilename("  spaced   out  ")).toBe("spaced out.md");
    expect(buildExportFilename("trail...   ")).toBe("trail.md");
  });

  it("truncates by code point without splitting emoji or leaving a dot tail", () => {
    const out = buildExportFilename("😀".repeat(100));
    const base = out.slice(0, -3);
    expect(Array.from(base)).toHaveLength(80);
    for (let i = 0; i < base.length; i++) {
      const code = base.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff) expect(base.charCodeAt(i + 1)).toBeGreaterThanOrEqual(0xdc00);
      if (code >= 0xdc00 && code <= 0xdfff) expect(base.charCodeAt(i - 1)).toBeGreaterThanOrEqual(0xd800);
    }
    const dotted = buildExportFilename(`${"a".repeat(79)}..xyz`);
    expect(dotted.endsWith("..md")).toBe(false);
    expect(dotted).toBe(`${"a".repeat(79)}.md`);
  });

  it("guards Windows reserved device names", () => {
    expect(buildExportFilename("CON")).toBe("CON_.md");
    expect(buildExportFilename("con.txt")).toBe("con.txt_.md");
    expect(buildExportFilename("lpt1")).toBe("lpt1_.md");
    expect(buildExportFilename("COM9")).toBe("COM9_.md");
    expect(buildExportFilename("console")).toBe("console.md");
  });

  it("falls back to the id, then to conversation", () => {
    expect(buildExportFilename("", "th_123")).toBe("th_123.md");
    expect(buildExportFilename("///")).toBe("conversation.md");
    expect(buildExportFilename("")).toBe("conversation.md");
  });
});

// ------------------------------------------------------------------- wiring

function track<T extends VueWrapper>(wrapper: T): T {
  wrappers.push(wrapper);
  return wrapper;
}
function makeHeader(locale = "en") {
  const host = document.createElement("div");
  document.body.appendChild(host);
  return track(mount(ThreadHeader, {
    props: {
      scope: { instanceId: "i1", threadId: "t1" },
      store: createThreadEngine(fakeClient({}).client),
      thread: makeThread({ id: "t1", title: "Ship the release" }),
      adapter: adapterFor("session"),
      locale,
    },
    attachTo: host,
  }));
}

beforeEach(() => {
  setActivePinia(createPinia());
  modalLayers.value = [];
});
afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
  modalLayers.value = [];
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("ThreadHeader export entry", () => {
  it("renders the export item in the more menu and emits export-markdown", async () => {
    const wrapper = makeHeader("en");
    await wrapper.get('[data-test="thread-more-toggle"]').trigger("click");
    const item = document.querySelector<HTMLElement>('[data-test="thread-export-markdown"]');
    expect(item).not.toBeNull();
    expect(item!.textContent).toContain("Export Markdown");
    item!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(wrapper.emitted("export-markdown")).toHaveLength(1);
  });

  it("shows the Chinese label in zh", async () => {
    const wrapper = makeHeader("zh");
    await wrapper.get('[data-test="thread-more-toggle"]').trigger("click");
    expect(document.querySelector('[data-test="thread-export-markdown"]')?.textContent).toContain("导出 Markdown");
  });

  it("renders the copy item next to export and emits copy-markdown", async () => {
    const wrapper = makeHeader("en");
    await wrapper.get('[data-test="thread-more-toggle"]').trigger("click");
    const item = document.querySelector<HTMLElement>('[data-test="thread-copy-markdown"]');
    expect(item).not.toBeNull();
    expect(item!.textContent).toContain("Copy as Markdown");
    item!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(wrapper.emitted("copy-markdown")).toHaveLength(1);
  });

  it("shows the Chinese copy label in zh", async () => {
    const wrapper = makeHeader("zh");
    await wrapper.get('[data-test="thread-more-toggle"]').trigger("click");
    expect(document.querySelector('[data-test="thread-copy-markdown"]')?.textContent).toContain("复制为 Markdown");
  });

  it("caps the menu height so coarse rows cannot push Delete off-screen", () => {
    const header = readThread("ThreadHeader.vue");
    expect(header).toContain("max-height: calc(100dvh - 2rem);");
    expect(header).toContain("overflow-y: auto;");
    expect(header).toContain(".thread-more-item { min-height: 2.75rem; }");
  });
});

describe("MobileSessionDetailsSheet export entry (runtime)", () => {
  it("renders the export row and emits the conversation action on click", async () => {
    const thread = makeThread({ id: "t1", title: "Ship", kind: "session" });
    const fake = fakeClient({
      "plugin.desktop_stream.status": () => ({ available: false }),
    });
    const store = createThreadEngine(fake.client);
    store.ensurePane({ instanceId: "i1", threadId: "t1" }).thread = thread as never;
    const host = document.createElement("div");
    document.body.appendChild(host);
    const wrapper = track(mount(MobileSessionDetailsSheet, {
      attachTo: host,
      props: {
        store,
        scope: { instanceId: "i1", threadId: "t1" },
        thread,
        adapter: KIND_ADAPTERS.session,
        driver: "codex",
        members: [],
        usage: null,
        usageSource: "none",
        inboxCount: 0,
        locale: "en",
      },
    }));
    await nextTick();
    // The sheet teleports to <body>; query the document, not the wrapper tree.
    const rowEl = document.querySelector<HTMLElement>('[data-test="thread-export-markdown"]');
    expect(rowEl).not.toBeNull();
    expect(rowEl!.textContent).toContain("Export Markdown");
    rowEl!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await nextTick();
    expect(wrapper.emitted("conversation")?.[0]).toEqual(["export-markdown"]);
  });

  it("renders the copy row and emits the copy conversation action", async () => {
    const thread = makeThread({ id: "t1", title: "Ship", kind: "session" });
    const fake = fakeClient({ "plugin.desktop_stream.status": () => ({ available: false }) });
    const store = createThreadEngine(fake.client);
    store.ensurePane({ instanceId: "i1", threadId: "t1" }).thread = thread as never;
    const host = document.createElement("div");
    document.body.appendChild(host);
    const wrapper = track(mount(MobileSessionDetailsSheet, {
      attachTo: host,
      props: {
        store,
        scope: { instanceId: "i1", threadId: "t1" },
        thread,
        adapter: KIND_ADAPTERS.session,
        driver: "codex",
        members: [],
        usage: null,
        usageSource: "none",
        inboxCount: 0,
        locale: "en",
      },
    }));
    await nextTick();
    const row = document.querySelector<HTMLElement>('[data-test="thread-copy-markdown"]');
    expect(row).not.toBeNull();
    expect(row!.textContent).toContain("Copy as Markdown");
    row!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await nextTick();
    expect(wrapper.emitted("conversation")?.[0]).toEqual(["copy-markdown"]);
  });
});

describe("ThreadPane export runtime", () => {
  function mountPaneWith(events: ThreadEvent[], hasMore: boolean) {
    const thread = makeThread({ id: "t1", title: "Release notes", kind: "session" });
    const fake = fakeClient({
      "threads.get": () => ({ thread }),
      "threads.timeline.get": () => ({ events, hasMore, clearEpoch: 0, revision: 1 }),
      "remote.instances.list": () => ({ instances: [] }),
      "plugin.persona_bot.presets": () => ({ presets: [] }),
    });
    const store = createThreadEngine(fake.client);
    const scope = { instanceId: "i1", threadId: "t1" };
    const paneState = store.ensurePane(scope);
    paneState.thread = thread as never;
    paneState.events = events;
    paneState.hasMore = hasMore;
    const toasts: string[] = [];
    const hostObject = new PluginUIHost({ getState: () => ({}) } as never);
    hostObject.toast = (message: string) => { toasts.push(message); };
    const wrapper = track(mount(ThreadPane, {
      attachTo: document.body,
      props: { scope, store, autoLoad: false, locale: "en" },
      global: { provide: { [PLUGIN_UI_HOST_KEY as symbol]: hostObject } },
    }));
    return { wrapper, toasts, store };
  }

  it("downloads via Blob + mounted anchor, revokes on a timeout, and toasts the count", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const createObjectURL = vi.fn(() => "blob:export-url");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { ...URL, createObjectURL, revokeObjectURL });
    const clicks: string[] = [];
    const originalCreate = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(((tag: string) => {
      const el = originalCreate(tag);
      if (tag === "a") el.click = () => { clicks.push((el as HTMLAnchorElement).download); };
      return el;
    }) as typeof document.createElement);
    const events = [
      user(1, "EXPORTPROBE question", {}, { turnId: "turn-1" }),
      settled(2, "EXPORTPROBE answer", { turnId: "turn-1" }),
    ];
    const { wrapper, toasts } = mountPaneWith(events, false);
    await flushPromises();
    await nextTick();
    await wrapper.get('[data-test="thread-more-toggle"]').trigger("click");
    const item = document.querySelector<HTMLElement>('[data-test="thread-export-markdown"]');
    expect(item).not.toBeNull();
    item!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(clicks).toEqual(["Release notes.md"]);
    expect(revokeObjectURL).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:export-url");
    expect(toasts).toContain("Exported 2 messages");
    vi.useRealTimers();
  });

  it("toasts the loaded-only wording when older history remains", async () => {
    const createObjectURL = vi.fn(() => "blob:export-url");
    vi.stubGlobal("URL", { ...URL, createObjectURL, revokeObjectURL: vi.fn() });
    const originalCreate = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(((tag: string) => {
      const el = originalCreate(tag);
      if (tag === "a") el.click = () => undefined;
      return el;
    }) as typeof document.createElement);
    const { wrapper, toasts } = mountPaneWith([user(1, "Only page question")], true);
    await flushPromises();
    await nextTick();
    await wrapper.get('[data-test="thread-more-toggle"]').trigger("click");
    document.querySelector<HTMLElement>('[data-test="thread-export-markdown"]')!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(toasts).toContain("Exported 1 loaded messages");
  });

  it("toasts instead of downloading when there is nothing to export", async () => {
    const createObjectURL = vi.fn(() => "blob:export-url");
    vi.stubGlobal("URL", { ...URL, createObjectURL, revokeObjectURL: vi.fn() });
    const { wrapper, toasts } = mountPaneWith([], false);
    await flushPromises();
    await nextTick();
    await wrapper.get('[data-test="thread-more-toggle"]').trigger("click");
    document.querySelector<HTMLElement>('[data-test="thread-export-markdown"]')!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(toasts).toContain("No messages to export yet");
  });

  async function clickCopy(wrapper: ReturnType<typeof mountPaneWith>["wrapper"]) {
    await flushPromises();
    await nextTick();
    await wrapper.get('[data-test="thread-more-toggle"]').trigger("click");
    document.querySelector<HTMLElement>('[data-test="thread-copy-markdown"]')!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await flushPromises();
    await nextTick();
  }

  function stubClipboard(writeText: ReturnType<typeof vi.fn>) {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  }

  it("copies the full formatted markdown and toasts the count", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    stubClipboard(writeText);
    const events = [
      user(1, "COPYPROBE question", {}, { turnId: "turn-1" }),
      settled(2, "COPYPROBE answer", { turnId: "turn-1" }),
    ];
    const { wrapper, toasts } = mountPaneWith(events, false);
    await clickCopy(wrapper);
    expect(writeText).toHaveBeenCalledTimes(1);
    const copied = String(writeText.mock.calls[0]?.[0]);
    expect(copied).toContain("# Release notes");
    expect(copied).toContain("COPYPROBE question");
    expect(copied).toContain("COPYPROBE answer");
    expect(toasts).toContain("Copied 2 messages");
  });

  it("names the loaded-page limit when older history remains", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    stubClipboard(writeText);
    const { wrapper, toasts } = mountPaneWith([user(1, "Only page question")], true);
    await clickCopy(wrapper);
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(toasts).toContain("Copied 1 loaded messages");
  });

  it("shows the empty toast and never touches the clipboard for an empty thread", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    stubClipboard(writeText);
    const { wrapper, toasts } = mountPaneWith([], false);
    await clickCopy(wrapper);
    expect(writeText).not.toHaveBeenCalled();
    expect(toasts).toContain("No messages to export yet");
  });

  it("falls back to execCommand and reports failure honestly when both paths fail", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    stubClipboard(writeText);
    Object.defineProperty(document, "execCommand", {
      configurable: true,
      value: vi.fn(() => false),
    });
    const { wrapper, toasts } = mountPaneWith([user(1, "Copy me not")], false);
    await clickCopy(wrapper);
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(document.execCommand).toHaveBeenCalledWith("copy");
    expect(toasts).toContain("Copy failed — select the conversation and copy manually");
    expect(toasts.some((toast) => toast.includes("Copied"))).toBe(false);
  });
});
