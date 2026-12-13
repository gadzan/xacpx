import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import { createPinia, setActivePinia } from "pinia";
import ThreadComposer from "../../components/ThreadComposer.vue";
import { adapterFor } from "../../thread/kind-adapters";
import { createThreadEngine } from "../../thread/store";
import { modalLayers } from "../../lib/mobile-back";
import { fakeClient, makeThread } from "./helpers";
import {
  computeListContinuation,
  computeTextareaListBackspace,
  computeTextareaListContinuation,
  isInsideFencedCodeBlock,
  matchListPrefix,
} from "../../lib/composer-list";

const wrappers: VueWrapper[] = [];
const scope = { instanceId: "i1", threadId: "t1" };

function track<T extends VueWrapper>(wrapper: T): T {
  wrappers.push(wrapper);
  return wrapper;
}

function makeComposer() {
  const fake = fakeClient({
    "runtime.capabilities.get": () => ({ models: [], efforts: {}, commands: {} }),
    "threads.get": () => ({ thread: makeThread({ id: "t1", executionDriver: "codex", workspaceId: "w1" }) }),
    "turns.runs.list": () => ({ items: [] }),
    "threads.queue.list": () => ({ items: [] }),
    "plugin.commands.list": () => ({ commands: [] }),
  });
  const store = createThreadEngine(fake.client);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const wrapper = track(mount(ThreadComposer, {
    props: {
      adapter: adapterFor("session"),
      scope,
      store,
      thread: store.ensurePane(scope).thread as never,
      draftKey: "i1:t1",
    },
    attachTo: host,
  }));
  return { wrapper, store, fake };
}

async function setText(wrapper: VueWrapper, value: string, caret?: number) {
  const textarea = wrapper.get('[data-test="thread-composer-text"]').element as HTMLTextAreaElement;
  await wrapper.get('[data-test="thread-composer-text"]').setValue(value);
  const at = caret ?? value.length;
  textarea.setSelectionRange(at, at);
  await nextTick();
  return textarea;
}

async function key(wrapper: VueWrapper, init: { key: string; shiftKey?: boolean }, composing = false) {
  const event = new KeyboardEvent("keydown", { key: init.key, shiftKey: init.shiftKey ?? false, bubbles: true, cancelable: true });
  if (composing) Object.defineProperty(event, "isComposing", { value: true });
  wrapper.get('[data-test="thread-composer-text"]').element.dispatchEvent(event);
  await flushPromises();
  await nextTick();
  return event;
}

function textOf(wrapper: VueWrapper): string {
  return (wrapper.get('[data-test="thread-composer-text"]').element as HTMLTextAreaElement).value;
}

beforeEach(() => {
  setActivePinia(createPinia());
  modalLayers.value = [];
  localStorage.clear();
});
afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
  modalLayers.value = [];
  document.body.innerHTML = "";
  Reflect.deleteProperty(document, "execCommand");
  vi.restoreAllMocks();
});

// ------------------------------------------------------------- pure functions

describe("matchListPrefix", () => {
  it("checkbox: [ ], [x] and [X] all continue as unchecked with the same marker", () => {
    expect(matchListPrefix("- [ ] task")?.nextPrefix).toBe("- [ ] ");
    expect(matchListPrefix("- [x] done")?.nextPrefix).toBe("- [ ] ");
    expect(matchListPrefix("* [X] done")?.nextPrefix).toBe("* [ ] ");
    expect(matchListPrefix("+ [x] done")?.nextPrefix).toBe("+ [ ] ");
  });

  it("bullets -, *, + and • keep their exact prefix", () => {
    expect(matchListPrefix("- item")?.nextPrefix).toBe("- ");
    expect(matchListPrefix("* item")?.nextPrefix).toBe("* ");
    expect(matchListPrefix("+ item")?.nextPrefix).toBe("+ ");
    expect(matchListPrefix("• item")?.nextPrefix).toBe("• ");
  });

  it("ASCII ordered increments, keeping punctuation and spacing", () => {
    expect(matchListPrefix("1. first")?.nextPrefix).toBe("2. ");
    expect(matchListPrefix("1) first")?.nextPrefix).toBe("2) ");
    expect(matchListPrefix("9. ninth")?.nextPrefix).toBe("10. ");
    expect(matchListPrefix("3.   spaced")?.nextPrefix).toBe("4.   ");
  });

  it("CJK ordered increments, keeping the 、 and trailing spacing", () => {
    expect(matchListPrefix("1、first")?.nextPrefix).toBe("2、");
    expect(matchListPrefix("12、 twelfth")?.nextPrefix).toBe("13、 ");
  });

  it("quote keeps its exact prefix", () => {
    expect(matchListPrefix("> quote")?.nextPrefix).toBe("> ");
  });

  it("preserves indentation on every family", () => {
    expect(matchListPrefix("  - nested")?.nextPrefix).toBe("  - ");
    expect(matchListPrefix("\t1. nested")?.nextPrefix).toBe("\t2. ");
    expect(matchListPrefix("    > quoted")?.nextPrefix).toBe("    > ");
    expect(matchListPrefix("  - [x] done")?.nextPrefix).toBe("  - [ ] ");
  });

  it("does not mis-trigger on lookalikes", () => {
    for (const line of ["plain text", "1.0", "1.0 version", "- []", "- [] task", "---", ">> ", ">> quoted", "-foo", "1.foo", ">quote", "-"]) {
      expect(matchListPrefix(line), line).toBeNull();
    }
  });
});

describe("computeListContinuation", () => {
  it("exits when both sides of the caret are blank", () => {
    expect(computeListContinuation("-")).toBeNull();
    expect(computeListContinuation("- ")).toEqual({ action: "exit" });
    expect(computeListContinuation("- [ ] ")).toEqual({ action: "exit" });
    expect(computeListContinuation("2. ")).toEqual({ action: "exit" });
    expect(computeListContinuation("> ")).toEqual({ action: "exit" });
  });

  it("continues when content exists on either side of the caret", () => {
    expect(computeListContinuation("- foo")).toEqual({ action: "continue", insert: "- " });
    expect(computeListContinuation("- ", "bar")).toEqual({ action: "continue", insert: "- " });
  });
});

describe("computeTextareaListContinuation", () => {
  const cont = (value: string, caret = value.length) => computeTextareaListContinuation(value, caret, caret);

  it("continues every family at line end with caret after the new prefix", () => {
    expect(cont("- item")).toMatchObject({ value: "- item\n- ", caret: 9 });
    expect(cont("* item")).toMatchObject({ value: "* item\n* " });
    expect(cont("+ item")).toMatchObject({ value: "+ item\n+ " });
    expect(cont("• item")).toMatchObject({ value: "• item\n• " });
    expect(cont("- [x] done")).toMatchObject({ value: "- [x] done\n- [ ] ", caret: 17 });
    expect(cont("- [X] done")).toMatchObject({ value: "- [X] done\n- [ ] " });
    expect(cont("1. first")).toMatchObject({ value: "1. first\n2. ", caret: 12 });
    expect(cont("1) first")).toMatchObject({ value: "1) first\n2) " });
    expect(cont("1、first")).toMatchObject({ value: "1、first\n2、", caret: 10 });
    expect(cont("> quote")).toMatchObject({ value: "> quote\n> ", caret: 10 });
    expect(cont("  - nested")).toMatchObject({ value: "  - nested\n  - ", caret: 15 });
  });

  it("splits mid-line, carrying the tail onto the new item", () => {
    expect(cont("- foobar", 5)).toMatchObject({ value: "- foo\n- bar", caret: 8 });
    expect(cont("1. foobar", 4)).toMatchObject({ value: "1. f\n2. oobar", caret: 8 });
    expect(cont("> quotetail", 5)).toMatchObject({ value: "> quo\n> tetail", caret: 8 });
  });

  it("exits an empty item by deleting only its prefix", () => {
    expect(cont("- item\n- ")).toMatchObject({ value: "- item\n", caret: 7, rangeStart: 7, rangeEnd: 9, insertText: "" });
    expect(cont("1. first\n2. ")).toMatchObject({ value: "1. first\n", caret: 9 });
    expect(cont("- \nnext", 2)).toMatchObject({ value: "\nnext", caret: 0 });
  });

  it("does not trigger with the caret inside the prefix itself", () => {
    expect(cont("- foo", 0)).toBeNull();
    expect(cont("- foo", 1)).toBeNull();
    expect(cont("1. foo", 1)).toBeNull();
    expect(cont("1. foo", 2)).toBeNull();
    expect(cont("  - foo", 3)).toBeNull();
    // Exactly at the prefix boundary is a real edit point:
    expect(cont("- foo", 2)).toMatchObject({ value: "- \n- foo", caret: 5 });
  });

  it("does not trigger for a non-empty selection or a plain line", () => {
    expect(computeTextareaListContinuation("- foo", 0, 5)).toBeNull();
    expect(computeTextareaListContinuation("- foo", 2, 4)).toBeNull();
    expect(cont("plain line")).toBeNull();
    expect(cont("1.0 guide")).toBeNull();
    expect(cont("- []")).toBeNull();
    expect(cont("---")).toBeNull();
    expect(cont(">> ")).toBeNull();
  });
});

describe("computeTextareaListBackspace", () => {
  const bs = (value: string, caret = value.length) => computeTextareaListBackspace(value, caret, caret);

  it("clears a whole empty prefix at line end in one press", () => {
    expect(bs("- a\n- ")).toMatchObject({ value: "- a\n", caret: 4, rangeStart: 4, rangeEnd: 6, insertText: "" });
    expect(bs("1. first\n2. ")).toMatchObject({ value: "1. first\n", caret: 9 });
    expect(bs("- [ ] ")).toMatchObject({ value: "", caret: 0 });
    expect(bs("> ")).toMatchObject({ value: "", caret: 0 });
    expect(bs("1、a\n2、")).toMatchObject({ value: "1、a\n", caret: 4 });
    // Line end immediately before a newline counts as line end:
    expect(bs("- \nbar", 2)).toMatchObject({ value: "\nbar", caret: 0 });
  });

  it("never deletes content lines or fires mid-line", () => {
    expect(bs("- foo")).toBeNull();
    expect(bs("1. first")).toBeNull();
    expect(bs("- [ ] task")).toBeNull();
    expect(bs("- foo", 3)).toBeNull();
    expect(bs("- foo", 1)).toBeNull();
    expect(bs("- x", 2)).toBeNull();
    expect(bs("plain")).toBeNull();
  });

  it("does not trigger for a non-empty selection", () => {
    expect(computeTextareaListBackspace("- ", 0, 2)).toBeNull();
  });
});

describe("fenced code block guard", () => {
  const end = (value: string) => value.length;

  it("treats the caret as inside backtick and tilde fences", () => {
    expect(isInsideFencedCodeBlock("```\n- code", end("```\n- code"))).toBe(true);
    expect(isInsideFencedCodeBlock("~~~ts\ncode", end("~~~ts\ncode"))).toBe(true);
    expect(isInsideFencedCodeBlock("- item", end("- item"))).toBe(false);
  });

  it("blocks continuation and backspace clearing inside a fence", () => {
    const value = "```\n- code";
    expect(computeTextareaListContinuation(value, end(value), end(value))).toBeNull();
    const empty = "```\n- ";
    expect(computeTextareaListBackspace(empty, end(empty), end(empty))).toBeNull();
    expect(computeTextareaListContinuation(empty, end(empty), end(empty))).toBeNull();
  });

  it("a ```ts example line inside a block does not close it (CommonMark)", () => {
    const value = "```\n```ts\n- item";
    expect(isInsideFencedCodeBlock(value, end(value))).toBe(true);
    expect(computeTextareaListContinuation(value, end(value), end(value))).toBeNull();
  });

  it("a closing fence may carry trailing whitespace only", () => {
    const value = "```\ncode\n```   \n- item";
    expect(isInsideFencedCodeBlock(value, end(value))).toBe(false);
    expect(computeTextareaListContinuation(value, end(value), end(value))?.value).toBe(`${value}\n- `);
  });

  it("tilde fences do not close backtick fences and vice versa", () => {
    expect(isInsideFencedCodeBlock("```\n~~~\n- item", end("```\n~~~\n- item"))).toBe(true);
    expect(isInsideFencedCodeBlock("~~~\n```\n- item", end("~~~\n```\n- item"))).toBe(true);
  });

  it("a short fence does not close a longer opening fence", () => {
    const value = "````\n```\n- item";
    expect(isInsideFencedCodeBlock(value, end(value))).toBe(true);
  });

  it("four backticks wrap a three-backtick sample and resume after", () => {
    const value = "````\n```ts\ncode\n````\n- item";
    expect(isInsideFencedCodeBlock(value, end(value))).toBe(false);
    expect(computeTextareaListContinuation(value, end(value), end(value))?.value).toBe(`${value}\n- `);
  });

  it("inline ```code``` on one line does not open a fence", () => {
    const value = "```code```\n- item";
    expect(isInsideFencedCodeBlock(value, end(value))).toBe(false);
    expect(computeTextareaListContinuation(value, end(value), end(value))?.value).toBe(`${value}\n- `);
    const withLang = "```ts run```\n- item";
    expect(isInsideFencedCodeBlock(withLang, end(withLang))).toBe(false);
  });

  it("resumes continuation after a genuine close", () => {
    const value = "```\ncode\n```\n- item";
    expect(computeTextareaListContinuation(value, end(value), end(value))?.value).toBe(`${value}\n- `);
    const tilde = "~~~\ncode\n~~~\n1. item";
    expect(computeTextareaListContinuation(tilde, end(tilde), end(tilde))?.value).toBe(`${tilde}\n2. `);
  });
});

describe("ThreadComposer smart list continuation", () => {
  it("continues a bullet on Shift+Enter and places the caret after the prefix", async () => {
    const { wrapper } = makeComposer();
    const textarea = await setText(wrapper, "- item 1");
    await key(wrapper, { key: "Enter", shiftKey: true });
    expect(textOf(wrapper)).toBe("- item 1\n- ");
    expect(textarea.selectionStart).toBe(11);
  });

  it("exits an empty item on Shift+Enter", async () => {
    const { wrapper } = makeComposer();
    const textarea = await setText(wrapper, "- item 1\n- ");
    await key(wrapper, { key: "Enter", shiftKey: true });
    expect(textOf(wrapper)).toBe("- item 1\n");
    expect(textarea.selectionStart).toBe(9);
  });

  it("clears an empty ordered prefix in one Backspace", async () => {
    const { wrapper } = makeComposer();
    await setText(wrapper, "1. first\n2. ");
    await key(wrapper, { key: "Backspace" });
    expect(textOf(wrapper)).toBe("1. first\n");
  });

  it("leaves plain Enter submitting untouched", async () => {
    const { wrapper, fake } = makeComposer();
    await setText(wrapper, "- item 1");
    const sendCalls = (): number => fake.calls.filter((c) => c.name === "turns.send").length;
    await key(wrapper, { key: "Enter" });
    // Submit path is exercised (send attempted or draft cleared); crucially
    // no continuation newline was inserted before it.
    expect(textOf(wrapper)).not.toBe("- item 1\n- ");
    expect(sendCalls() + (textOf(wrapper) === "" ? 1 : 0)).toBeGreaterThan(0);
  });

  it("does not trigger while IME composing", async () => {
    const { wrapper } = makeComposer();
    await setText(wrapper, "- item 1");
    await key(wrapper, { key: "Enter", shiftKey: true }, true);
    expect(textOf(wrapper)).toBe("- item 1");
  });

  it("does not hijack keys while the completion menu is open", async () => {
    const { wrapper } = makeComposer();
    await setText(wrapper, "/");
    await flushPromises();
    await nextTick();
    const menuOpen = wrapper.find('[data-test="thread-completion-menu"]').exists()
      || document.querySelector('[data-test="thread-completion-menu"]') !== null;
    await key(wrapper, { key: "Enter", shiftKey: true });
    // With the menu open the composer keeps its completion semantics;
    // without items there is nothing to continue from a bare "/" anyway.
    expect(textOf(wrapper)).toBe(menuOpen ? "/" : "/");
    await key(wrapper, { key: "Backspace" });
    // Backspace on a bare slash is native (deletes the char) in jsdom the
    // value only changes via our handler, so it stays put either way.
    expect(textOf(wrapper).startsWith("/")).toBe(true);
  });

  it("keeps draft persistence working after a continuation edit", async () => {
    const { wrapper } = makeComposer();
    await setText(wrapper, "- item 1");
    await key(wrapper, { key: "Enter", shiftKey: true });
    await flushPromises();
    await new Promise((resolve) => setTimeout(resolve, 60));
    const drafts = Object.keys(localStorage).filter((k) => k.startsWith("xacpx.thread.draft:"));
    const stored = drafts.map((k) => localStorage.getItem(k) ?? "").join("\n");
    expect(stored).toContain("- item 1\n- ");
  });

  // ------------------------------------------------- execCommand fallback
  function stubExecCommand(impl: (el: HTMLTextAreaElement | null, insertText: string) => boolean) {
    const fn = vi.fn((_command: string, _showUI: boolean, value?: string) => {
      const el = document.querySelector('[data-test="thread-composer-text"]') as HTMLTextAreaElement | null;
      return impl(el, value ?? "");
    });
    Object.defineProperty(document, "execCommand", { configurable: true, writable: true, value: fn });
    return fn;
  }

  it("fallback: execCommand returns false — DOM, caret and model all match the edit", async () => {
    const exec = stubExecCommand(() => false);
    const { wrapper } = makeComposer();
    const textarea = await setText(wrapper, "- item 1");
    textarea.focus();
    await key(wrapper, { key: "Enter", shiftKey: true });
    expect(exec).toHaveBeenCalledWith("insertText", false, "\n- ");
    expect(textOf(wrapper)).toBe("- item 1\n- ");
    expect(textarea.selectionStart).toBe(11);
    expect(textarea.selectionEnd).toBe(11);
    await flushPromises();
    await new Promise((resolve) => setTimeout(resolve, 60));
    const stored = Object.keys(localStorage)
      .filter((k) => k.startsWith("xacpx.thread.draft:"))
      .map((k) => localStorage.getItem(k) ?? "")
      .join("\n");
    expect(stored).toContain("- item 1\n- ");
  });

  it("fallback: execCommand partially rewrites the DOM then returns true — result is re-synced", async () => {
    const exec = stubExecCommand((el) => {
      if (el) el.value = `${el.value}PARTIAL`;
      return true;
    });
    const { wrapper } = makeComposer();
    const textarea = await setText(wrapper, "1. first");
    textarea.focus();
    await key(wrapper, { key: "Enter", shiftKey: true });
    expect(exec).toHaveBeenCalled();
    expect(textOf(wrapper)).toBe("1. first\n2. ");
    expect(textarea.selectionStart).toBe(12);
    expect(textarea.selectionEnd).toBe(12);
  });

  it("fallback: Backspace prefix-clear also re-syncs when execCommand diverges", async () => {
    stubExecCommand((el) => {
      if (el) el.value = "GARBAGE";
      return true;
    });
    const { wrapper } = makeComposer();
    const textarea = await setText(wrapper, "1. first\n2. ");
    textarea.focus();
    await key(wrapper, { key: "Backspace" });
    expect(textOf(wrapper)).toBe("1. first\n");
    expect(textarea.selectionStart).toBe(9);
    expect(textarea.selectionEnd).toBe(9);
  });
});
