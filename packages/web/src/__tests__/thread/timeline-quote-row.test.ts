import { beforeEach, describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { flushPromises } from "@vue/test-utils";
import { nextTick } from "vue";
import ThreadTimeline from "../../thread/ThreadTimeline.vue";
import ThreadPane from "../../thread/ThreadPane.vue";
import { buildRowQuoteText } from "../../lib/timeline-quote";
import { createThreadEngine } from "../../thread/store";
import { fakeClient, makeEvent, makeThread, makeTurn } from "./helpers";
import type { ThreadEvent } from "@ganglion/xacpx-relay-protocol";

beforeEach(() => { setActivePinia(createPinia()); });

async function flush() {
  await flushPromises();
  await nextTick();
}

describe("buildRowQuoteText", () => {
  it("returns single-line text unchanged", () => {
    expect(buildRowQuoteText("ship it")).toBe("ship it");
  });

  it("keeps multi-line text and normalizes CRLF/CR to LF", () => {
    expect(buildRowQuoteText("line one\r\nline two\rline three")).toBe("line one\nline two\nline three");
  });

  it("trims surrounding whitespace and returns null for blank input", () => {
    expect(buildRowQuoteText("  padded  ")).toBe("padded");
    expect(buildRowQuoteText("")).toBeNull();
    expect(buildRowQuoteText(" \n\r\n ")).toBeNull();
  });

  it("truncates by code points with an ellipsis, never splitting a surrogate pair", () => {
    const emoji = "😀".repeat(700);
    const out = buildRowQuoteText(emoji)!;
    expect(Array.from(out)).toHaveLength(601);
    expect(out.endsWith("…")).toBe(true);
    // No lone surrogates: strict UTF-8 encoding must round-trip exactly.
    expect(new TextDecoder("utf-8", { fatal: true }).decode(new TextEncoder().encode(out))).toBe(out);
    // Exactly at the limit stays untouched (no ellipsis).
    expect(buildRowQuoteText("a".repeat(600))).toBe("a".repeat(600));
    expect(buildRowQuoteText("a".repeat(601))).toBe(`${"a".repeat(600)}…`);
  });
});

function userEvent(seq: number, text: string): ThreadEvent {
  return makeEvent("t1", seq, { payload: { text, role: "user" }, turnId: `turn-${seq}` }) as ThreadEvent;
}

function assistantEvent(seq: number, turnId: string, text: string): ThreadEvent {
  return makeEvent("t1", seq, {
    kind: "trace", turnId,
    payload: { stream: { type: "prompt.segment", text } },
  }) as ThreadEvent;
}

function settledEvent(seq: number, turnId: string): ThreadEvent {
  return makeEvent("t1", seq, {
    kind: "lifecycle", turnId,
    payload: { action: "turn.settled", status: "completed", turnStatus: "completed" },
  }) as ThreadEvent;
}

describe("ThreadTimeline row quote button", () => {
  const events = [
    userEvent(1, "please ship the release"),
    assistantEvent(2, "turn-1", "Working on it."),
    assistantEvent(3, "turn-1", "Done — released v1.2."),
    settledEvent(4, "turn-1"),
  ];

  it("renders no quote button by default", async () => {
    const wrapper = mount(ThreadTimeline, { props: { events, kind: "session", driver: "codex" } });
    await flush();
    expect(wrapper.find('[data-test="timeline-quote"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="timeline-copy"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it("renders quote on user and merged assistant rows and emits the bounded text", async () => {
    const wrapper = mount(ThreadTimeline, {
      attachTo: document.body,
      props: { events, kind: "session", driver: "codex", canQuote: true },
    });
    await flush();
    const quotes = wrapper.findAll('[data-test="timeline-quote"]');
    expect(quotes).toHaveLength(2);
    expect(quotes[0]!.attributes("aria-label")).toBeTruthy();
    expect(quotes[0]!.attributes("title")).toBeTruthy();
    await quotes[0]!.trigger("click");
    await quotes[1]!.trigger("click");
    const emitted = wrapper.emitted("quote") ?? [];
    // Assistant text follows Copy's composition (turn-parts segments
    // concatenated); every line then gains the `> ` blockquote prefix,
    // exactly like SelectionQuoteButton.formatQuote.
    expect(emitted).toEqual([
      ["> please ship the release\n\n"],
      ["> Working on it.Done — released v1.2.\n\n"],
    ]);
    wrapper.unmount();
  });

  it("does not render quote for an empty message row", async () => {
    const wrapper = mount(ThreadTimeline, {
      props: { events: [userEvent(1, "   ")], kind: "session", canQuote: true },
    });
    await flush();
    expect(wrapper.find('[data-test="timeline-quote"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("never leaks the quote affordance into searchable text or copy text", async () => {
    const wrapper = mount(ThreadTimeline, {
      props: { events, kind: "session", driver: "codex", canQuote: true },
    });
    await flush();
    const timelineText = wrapper.get('[data-test="thread-timeline"]').text();
    expect(timelineText).not.toContain("timeline-quote");
    const emitted = wrapper.emitted("quote") ?? [];
    expect(emitted).toHaveLength(0);
    wrapper.unmount();
  });

  it("emits a code-point-bounded quote for a very long reply", async () => {
    const longText = "x".repeat(5_000);
    const wrapper = mount(ThreadTimeline, {
      attachTo: document.body,
      props: {
        events: [assistantEvent(1, "turn-long", longText), settledEvent(2, "turn-long")],
        kind: "session", driver: "codex", canQuote: true,
      },
    });
    await flush();
    await wrapper.get('[data-test="timeline-quote"]').trigger("click");
    const emitted = (wrapper.emitted("quote") ?? []) as Array<[string]>;
    expect(emitted).toHaveLength(1);
    // 600 code points of text + ellipsis, then `> ` prefix and trailing blank line.
    expect(Array.from(emitted[0]![0])).toHaveLength(601 + 2 + 2);
    expect(emitted[0]![0].startsWith("> ")).toBe(true);
    expect(emitted[0]![0]).toContain("…\n\n");
    wrapper.unmount();
  });
});

function mountPane(events: ThreadEvent[], threadOverrides: Record<string, unknown> = {}) {
  const scope = { instanceId: "i1", threadId: "t1" };
  const thread = makeThread({ id: "t1", title: "T", kind: "session", ...threadOverrides });
  const fake = fakeClient({
    "threads.get": () => ({ thread }),
    "threads.timeline.get": () => ({ events, hasMore: false, clearEpoch: 0, revision: 1 }),
    "interactions.list": () => ({ items: [] }),
    "turns.queue.list": () => ({ items: [] }),
    "runtime.capabilities.get": () => ({ models: [], efforts: {}, commands: {} }),
    "turns.send": () => ({ turn: makeTurn("t1", { id: "turn-new" }), event: makeEvent("t1", 99) }),
  });
  const store = createThreadEngine(fake.client);
  store.ensurePane(scope);
  const seeded = store.pane(scope)!;
  seeded.thread = thread;
  seeded.events = events;
  seeded.timelineLoaded = true;
  const wrapper = mount(ThreadPane, {
    attachTo: document.body,
    props: { scope, store, autoLoad: false },
  });
  return { wrapper, store };
}

describe("ThreadPane quote end to end", () => {
  const events = [
    userEvent(1, "please ship the release"),
    assistantEvent(2, "turn-1", "Done — released."),
    settledEvent(3, "turn-1"),
  ];

  it("inserts the quoted reply into the composer draft", async () => {
    const { wrapper } = mountPane(events);
    await flush();
    const quotes = wrapper.findAll('[data-test="timeline-quote"]');
    // User row first, assistant reply last: quote the reply.
    expect(quotes.length).toBe(2);
    await quotes[quotes.length - 1]!.trigger("click");
    await flush();
    await flush();
    const composer = wrapper.get('[data-test="thread-composer-text"]').element as HTMLTextAreaElement;
    expect(composer.value).toContain("> Done — released.");
    wrapper.unmount();
  });

  it("shows no quote button on an archived thread", async () => {
    const { wrapper } = mountPane(events, { status: "archived" });
    await flush();
    expect(wrapper.find('[data-test="timeline-quote"]').exists()).toBe(false);
    wrapper.unmount();
  });
});
