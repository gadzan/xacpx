import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import { createPinia, setActivePinia } from "pinia";
import ThreadComposer from "../../components/ThreadComposer.vue";
import { adapterFor } from "../../thread/kind-adapters";
import { createThreadEngine } from "../../thread/store";
import { computeSurroundSelectionEdit, computeToggleInlineCodeEdit } from "../../lib/composer-surround";
import { fakeClient, makeEvent, makeThread } from "./helpers";

const sel = (value: string, needle: string) => {
  const start = value.indexOf(needle);
  return { start, end: start + needle.length };
};

describe("computeSurroundSelectionEdit", () => {
  it("wraps with backticks and keeps the inner text selected", () => {
    const value = "check foo bar";
    const { start, end } = sel(value, "foo");
    const edit = computeSurroundSelectionEdit(value, start, end, "`");
    expect(edit?.value).toBe("check `foo` bar");
    expect(edit?.value.slice(edit.selectionStart, edit.selectionEnd)).toBe("foo");
  });

  it.each([
    ["(", "(foo)", "(", ")"],
    ["[", "[foo]", "[", "]"],
    ["{", "{foo}", "{", "}"],
    ['"', '"foo"', '"', '"'],
  ] as const)("wraps with %s and keeps the selection", (key, expected, open, close) => {
    const value = "a foo b";
    const { start, end } = sel(value, "foo");
    const edit = computeSurroundSelectionEdit(value, start, end, key);
    expect(edit?.value).toBe(`a ${expected} b`);
    expect(edit?.value.slice(edit.selectionStart, edit.selectionEnd)).toBe("foo");
    void open; void close;
  });

  it("returns null for empty or out-of-range selections and unsupported keys", () => {
    expect(computeSurroundSelectionEdit("abc", 1, 1, "`")).toBeNull();
    expect(computeSurroundSelectionEdit("abc", -1, 2, "`")).toBeNull();
    expect(computeSurroundSelectionEdit("abc", 0, 9, "`")).toBeNull();
    expect(computeSurroundSelectionEdit("abc", 0, 2, "'")).toBeNull();
    expect(computeSurroundSelectionEdit("abc", 0, 2, "x")).toBeNull();
  });

  it("escalates single-line backtick content to a double-backtick span with spaces", () => {
    const value = "run a `b` c";
    const { start, end } = sel(value, "a `b`");
    const edit = computeSurroundSelectionEdit(value, start, end, "`");
    expect(edit?.value).toBe("run `` a `b` `` c");
    expect(edit?.value.slice(edit.selectionStart, edit.selectionEnd)).toBe("a `b`");
  });

  it("wraps multi-line selections in a fenced block that out-runs embedded fences", () => {
    const value = "before line1\nline2 after";
    const { start, end } = sel(value, "line1\nline2");
    const edit = computeSurroundSelectionEdit(value, start, end, "`");
    expect(edit?.value).toBe("before ```\nline1\nline2\n``` after");
    expect(edit?.value.slice(edit.selectionStart, edit.selectionEnd)).toBe("line1\nline2");

    const fenced = "x ```\ncode\n``` y";
    const fs = sel(fenced, "```\ncode\n```");
    const boost = computeSurroundSelectionEdit(fenced, fs.start, fs.end, "`");
    expect(boost?.value).toBe("x ````\n```\ncode\n```\n```` y");
  });

  it("refuses the backtick key inside a fenced code block", () => {
    const value = "```\nselect me\n```";
    const { start, end } = sel(value, "select");
    expect(computeSurroundSelectionEdit(value, start, end, "`")).toBeNull();
  });
});

describe("computeToggleInlineCodeEdit", () => {
  it("wraps then unwraps a single-line selection", () => {
    const value = "check foo bar";
    const { start, end } = sel(value, "foo");
    const wrapped = computeToggleInlineCodeEdit(value, start, end);
    expect(wrapped?.value).toBe("check `foo` bar");
    const inner = sel(wrapped!.value, "foo");
    const unwrapped = computeToggleInlineCodeEdit(wrapped!.value, inner.start, inner.end);
    expect(unwrapped?.value).toBe(value);
    expect(unwrapped?.value.slice(unwrapped.selectionStart, unwrapped.selectionEnd)).toBe("foo");
  });

  it("wraps multi-line selections as a fenced block", () => {
    const value = "a line1\nline2 b";
    const { start, end } = sel(value, "line1\nline2");
    const edit = computeToggleInlineCodeEdit(value, start, end);
    expect(edit?.value).toBe("a ```\nline1\nline2\n``` b");
  });

  it("unwraps an equal-length double-backtick hug (P2)", () => {
    const value = "a ``foo`` b";
    const { start, end } = sel(value, "foo");
    const edit = computeToggleInlineCodeEdit(value, start, end);
    expect(edit?.value).toBe("a foo b");
    expect(edit?.value.slice(edit.selectionStart, edit.selectionEnd)).toBe("foo");
  });

  it("round-trips losslessly for backtick-bearing text (wrap, then unwrap)", () => {
    const original = "see a `b` end";
    const { start, end } = sel(original, "a `b`");
    const wrapped = computeToggleInlineCodeEdit(original, start, end);
    expect(wrapped?.value).toBe("see `` a `b` `` end");
    const inner = sel(wrapped!.value, "a `b`");
    const unwrapped = computeToggleInlineCodeEdit(wrapped!.value, inner.start, inner.end);
    expect(unwrapped?.value).toBe(original);
    expect(unwrapped?.value.slice(unwrapped.selectionStart, unwrapped.selectionEnd)).toBe("a `b`");
  });

  it("does not half-unwrap mismatched runs", () => {
    const value = "a ``foo` b";
    const { start, end } = sel(value, "foo");
    const edit = computeToggleInlineCodeEdit(value, start, end);
    // Mismatched hug: falls back to wrapping, never a partial unwrap.
    expect(edit?.value).not.toBe("a `foo b");
    expect(edit?.value).toContain("``foo`");
  });

  it("returns null for empty selections and inside fences", () => {
    expect(computeToggleInlineCodeEdit("abc", 1, 1)).toBeNull();
    const value = "```\ncode\n```";
    const { start, end } = sel(value, "code");
    expect(computeToggleInlineCodeEdit(value, start, end)).toBeNull();
  });
});

// ------------------------------------------------------------------- mounting

const scope = { instanceId: "i1", threadId: "t1" };

function mountComposer(extraProps: Record<string, unknown> = {}) {
  setActivePinia(createPinia());
  localStorage.clear();
  const fake = fakeClient({
    "runtime.capabilities.get": () => ({ models: [], efforts: {}, commands: {} }),
  });
  const store = createThreadEngine(fake.client);
  return mount(ThreadComposer, {
    attachTo: document.body,
    props: {
      adapter: adapterFor("session"),
      store,
      scope,
      draftKey: "i1:t1",
      locale: "en",
      queue: [],
      events: [makeEvent("t1", 1, { payload: { text: "hi", role: "user" } })],
      thread: makeThread({ id: "t1" }) as never,
      ...extraProps,
    },
  });
}

function keydown(init: KeyboardEventInit): KeyboardEvent {
  return new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
}

async function setupSelection(wrapper: ReturnType<typeof mountComposer>, text: string, needle = "foo") {
  const textarea = wrapper.get('[data-test="thread-composer-text"]').element as HTMLTextAreaElement;
  textarea.value = text;
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
  const start = text.indexOf(needle);
  textarea.setSelectionRange(start, start + needle.length);
  textarea.focus();
  return textarea;
}

beforeEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("ThreadComposer surround wiring", () => {
  it("backtick wraps the selection, keeps it selected, prevents default, and syncs the draft", async () => {
    const wrapper = mountComposer();
    const textarea = await setupSelection(wrapper, "check foo bar");
    const event = keydown({ key: "`" });
    textarea.dispatchEvent(event);
    await nextTick();
    expect(event.defaultPrevented).toBe(true);
    expect(textarea.value).toBe("check `foo` bar");
    expect(textarea.value.slice(textarea.selectionStart, textarea.selectionEnd)).toBe("foo");
    expect(wrapper.emitted("send")).toBeUndefined();
  });

  it("Ctrl+E wraps then unwraps inline code", async () => {
    const wrapper = mountComposer();
    const textarea = await setupSelection(wrapper, "check foo bar");
    const wrap = keydown({ key: "e", ctrlKey: true });
    textarea.dispatchEvent(wrap);
    await nextTick();
    expect(wrap.defaultPrevented).toBe(true);
    expect(textarea.value).toBe("check `foo` bar");
    expect(textarea.value.slice(textarea.selectionStart, textarea.selectionEnd)).toBe("foo");

    const unwrap = keydown({ key: "e", ctrlKey: true });
    textarea.dispatchEvent(unwrap);
    await nextTick();
    expect(unwrap.defaultPrevented).toBe(true);
    expect(textarea.value).toBe("check foo bar");
    expect(textarea.value.slice(textarea.selectionStart, textarea.selectionEnd)).toBe("foo");
  });

  it("leaves an empty caret alone for native typing", async () => {
    const wrapper = mountComposer();
    const textarea = wrapper.get('[data-test="thread-composer-text"]').element as HTMLTextAreaElement;
    textarea.value = "check foo bar";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    textarea.setSelectionRange(6, 6);
    textarea.focus();
    const event = keydown({ key: "`" });
    textarea.dispatchEvent(event);
    await nextTick();
    expect(event.defaultPrevented).toBe(false);
    expect(textarea.value).toBe("check foo bar");
  });

  it("does not trigger while composing", async () => {
    const wrapper = mountComposer();
    const textarea = await setupSelection(wrapper, "check foo bar");
    const event = keydown({ key: "`", isComposing: true });
    textarea.dispatchEvent(event);
    await nextTick();
    expect(event.defaultPrevented).toBe(false);
    expect(textarea.value).toBe("check foo bar");
  });

  it("does not trigger while completion is open", async () => {
    const fake = fakeClient({
      "threads.get": () => ({ thread: makeThread({ id: "t1", executionDriver: "codex", workspaceId: "w1" }) }),
      "runtime.capabilities.get": () => ({
        models: [], efforts: {},
        commands: { items: [{ name: "status", description: "Show status", kind: "command", hasInput: false }] },
      }),
    });
    setActivePinia(createPinia());
    localStorage.clear();
    const store = createThreadEngine(fake.client);
    await store.loadThread(scope);
    const wrapper = mount(ThreadComposer, {
      attachTo: document.body,
      props: {
        adapter: adapterFor("session"), store, scope, draftKey: "i1:t1",
        locale: "en", queue: [],
        events: [makeEvent("t1", 1, { payload: { text: "hi", role: "user" } })],
        thread: store.pane(scope)?.thread,
      },
    });
    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    await flushPromises();
    await textarea.setValue("/st");
    await nextTick();
    await flushPromises();
    await nextTick();
    expect(wrapper.find('[data-test="thread-command-menu"]').exists()).toBe(true);
    const el = textarea.element as HTMLTextAreaElement;
    el.setSelectionRange(1, 3);
    el.focus();
    const event = keydown({ key: "`" });
    el.dispatchEvent(event);
    await nextTick();
    expect(el.value).toBe("/st");
    expect(event.defaultPrevented).toBe(false);
  });

  it("does not trigger when disabled", async () => {
    const wrapper = mountComposer({ disabled: true });
    const textarea = await setupSelection(wrapper, "check foo bar");
    const event = keydown({ key: "`" });
    textarea.dispatchEvent(event);
    await nextTick();
    expect(event.defaultPrevented).toBe(false);
    expect(textarea.value).toBe("check foo bar");
  });
});
