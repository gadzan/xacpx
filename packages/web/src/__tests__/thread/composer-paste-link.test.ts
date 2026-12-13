import { describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { nextTick } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { beforeEach } from "vitest";
import ThreadComposer from "../../components/ThreadComposer.vue";
import { adapterFor } from "../../thread/kind-adapters";
import { createThreadEngine } from "../../thread/store";
import { computePasteUrlLinkEdit, parseHttpUrl } from "../../lib/composer-paste-link";
import { fakeClient, makeEvent, makeThread } from "./helpers";

const URL_OK = "https://example.com/a_(b)";

describe("parseHttpUrl", () => {
  it("accepts bare http/https urls and trims surrounding whitespace", () => {
    expect(parseHttpUrl("https://example.com/x")).toBe("https://example.com/x");
    expect(parseHttpUrl("  http://example.com  ")).toBe("http://example.com");
  });

  it("rejects dangerous schemes, prose, and whitespace-bearing text", () => {
    expect(parseHttpUrl("javascript:alert(1)")).toBeNull();
    expect(parseHttpUrl("data:text/html,<b>x</b>")).toBeNull();
    expect(parseHttpUrl("file:///etc/passwd")).toBeNull();
    expect(parseHttpUrl("ftp://example.com/x")).toBeNull();
    expect(parseHttpUrl("just some words")).toBeNull();
    expect(parseHttpUrl("https://example.com/a b")).toBeNull();
    expect(parseHttpUrl("https://example.com/a\nhttps://b.example")).toBeNull();
    expect(parseHttpUrl("")).toBeNull();
    expect(parseHttpUrl("   ")).toBeNull();
    expect(parseHttpUrl("example.com/no-scheme")).toBeNull();
  });
});

describe("computePasteUrlLinkEdit", () => {
  it("links a selected phrase and lands the caret after the link", () => {
    const value = "check the docs please";
    const start = value.indexOf("docs");
    const edit = computePasteUrlLinkEdit(value, start, start + 4, "https://example.com/page");
    expect(edit).not.toBeNull();
    expect(edit!.value).toBe("check the [docs](https://example.com/page) please");
    expect(edit!.value[edit!.caret]).toBe(" ");
    expect(edit!.caret).toBe(edit!.value.indexOf(" please"));
  });

  it("keeps selection edge spaces outside the brackets", () => {
    const edit = computePasteUrlLinkEdit("a [x] b", 2, 5, "https://example.com");
    // selection is "[x]" here; use a spaced selection directly:
    const spaced = computePasteUrlLinkEdit("say  foo  now", 4, 10, "https://example.com");
    expect(spaced?.insertText).toBe(" [foo](https://example.com)  ");
    expect(spaced?.value).toBe("say  [foo](https://example.com)  now");
    expect(edit).not.toBeNull();
  });

  it("percent-encodes parentheses and escapes label brackets", () => {
    const paren = computePasteUrlLinkEdit("see wiki", 4, 8, URL_OK);
    expect(paren?.value).toBe("see [wiki](https://example.com/a_%28b%29)");
    const bracket = computePasteUrlLinkEdit("open [a] now", 5, 8, "https://example.com");
    expect(bracket?.value).toBe("open [\\[a\\]](https://example.com) now");
  });

  it("escapes backslashes before brackets so a trailing backslash cannot eat the closing bracket", () => {
    const win = "open C:\\foo\\ now";
    const ws = win.indexOf("C:");
    const winEdit = computePasteUrlLinkEdit(win, ws, ws + "C:\\foo\\".length, "https://example.com");
    expect(winEdit?.value).toBe("open [C:\\\\foo\\\\](https://example.com) now");
    const combo = "see a[b]\\c end";
    const cs = combo.indexOf("a[");
    const comboEdit = computePasteUrlLinkEdit(combo, cs, cs + "a[b]\\c".length, "https://example.com");
    expect(comboEdit?.value).toBe("see [a\\[b\\]\\\\c](https://example.com) end");
  });

  it("returns null for empty, out-of-range, or whitespace-only selections", () => {
    expect(computePasteUrlLinkEdit("abc", 1, 1, URL_OK)).toBeNull();
    expect(computePasteUrlLinkEdit("abc", -1, 2, URL_OK)).toBeNull();
    expect(computePasteUrlLinkEdit("abc", 0, 9, URL_OK)).toBeNull();
    expect(computePasteUrlLinkEdit("a   b", 1, 4, URL_OK)).toBeNull();
  });

  it("returns null across lines and for invalid pasted content", () => {
    expect(computePasteUrlLinkEdit("one\ntwo", 0, 7, URL_OK)).toBeNull();
    expect(computePasteUrlLinkEdit("select me", 0, 9, "not a url")).toBeNull();
    expect(computePasteUrlLinkEdit("select me", 0, 9, "javascript:alert(1)")).toBeNull();
    expect(computePasteUrlLinkEdit("select me", 0, 9, "two words here")).toBeNull();
  });

  it("returns null when the selection is itself a URL (replace, don't nest)", () => {
    const value = "open https://old.example/x now";
    const start = value.indexOf("https://old.example/x");
    expect(computePasteUrlLinkEdit(value, start, start + "https://old.example/x".length, "https://new.example/y")).toBeNull();
  });

  it("returns null for existing markdown links, fenced code, inline code, and slash commands", () => {
    const link = "see [docs](https://example.com) end";
    const ls = link.indexOf("docs");
    expect(computePasteUrlLinkEdit(link, ls, ls + 4, URL_OK)).toBeNull();

    const fenced = "```\nselect me\n```";
    const fs = fenced.indexOf("select");
    expect(computePasteUrlLinkEdit(fenced, fs, fs + 6, URL_OK)).toBeNull();

    const inline = "run `select me` now";
    const is = inline.indexOf("select");
    expect(computePasteUrlLinkEdit(inline, is, is + 6, URL_OK)).toBeNull();

    expect(computePasteUrlLinkEdit("/status", 0, 7, URL_OK)).toBeNull();
  });

  it("links the same phrase outside inline code when backticks are balanced", () => {
    const value = "`code` select me";
    const start = value.indexOf("select");
    const edit = computePasteUrlLinkEdit(value, start, start + 6, "https://example.com");
    expect(edit?.value).toBe("`code` [select](https://example.com) me");
  });
});

// ------------------------------------------------------------------- mounting

const scope = { instanceId: "i1", threadId: "t1" };

function setupStore() {
  const fake = fakeClient({
    "runtime.capabilities.get": () => ({ models: [], efforts: {}, commands: {} }),
  });
  return { fake, store: createThreadEngine(fake.client) };
}

function mountComposer(extraProps: Record<string, unknown> = {}) {
  setActivePinia(createPinia());
  localStorage.clear();
  const { store } = setupStore();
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

function pasteEvent(text: string, files: File[] = []): ClipboardEvent {
  const event = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
  Object.defineProperty(event, "clipboardData", {
    configurable: true,
    value: {
      files,
      getData: (type: string) => (type === "text/plain" ? text : ""),
    },
  });
  return event;
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("ThreadComposer paste-url-link wiring", () => {
  it("links the selection, prevents default, and syncs value and draft", async () => {
    const wrapper = mountComposer();
    const textarea = wrapper.get('[data-test="thread-composer-text"]').element as HTMLTextAreaElement;
    textarea.value = "check the docs";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    const start = textarea.value.indexOf("docs");
    textarea.setSelectionRange(start, start + 4);
    textarea.focus();
    const event = pasteEvent(URL_OK);
    textarea.dispatchEvent(event);
    await nextTick();
    expect(event.defaultPrevented).toBe(true);
    expect(textarea.value).toBe("check the [docs](https://example.com/a_%28b%29)");
    expect(textarea.selectionStart).toBe(textarea.value.length);
    expect(wrapper.emitted("send")).toBeUndefined();
  });

  it("leaves native paste alone with no selection or a non-URL paste", async () => {
    const wrapper = mountComposer();
    const textarea = wrapper.get('[data-test="thread-composer-text"]').element as HTMLTextAreaElement;
    textarea.value = "check the docs";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    textarea.setSelectionRange(6, 6);
    textarea.focus();
    const noSelection = pasteEvent(URL_OK);
    textarea.dispatchEvent(noSelection);
    await nextTick();
    expect(noSelection.defaultPrevented).toBe(false);

    const start = textarea.value.indexOf("docs");
    textarea.setSelectionRange(start, start + 4);
    const prose = pasteEvent("just some words");
    textarea.dispatchEvent(prose);
    await nextTick();
    expect(prose.defaultPrevented).toBe(false);
    expect(textarea.value).toBe("check the docs");
  });

  it("does nothing when disabled", async () => {
    const wrapper = mountComposer({ disabled: true });
    const textarea = wrapper.get('[data-test="thread-composer-text"]').element as HTMLTextAreaElement;
    textarea.value = "check the docs";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    const start = textarea.value.indexOf("docs");
    textarea.setSelectionRange(start, start + 4);
    textarea.focus();
    const event = pasteEvent(URL_OK);
    textarea.dispatchEvent(event);
    await nextTick();
    expect(event.defaultPrevented).toBe(false);
    expect(textarea.value).toBe("check the docs");
  });

  it("still routes file pastes to attachments", async () => {
    vi.stubGlobal("URL", { ...URL, createObjectURL: vi.fn(() => "blob:fake"), revokeObjectURL: vi.fn() });
    const wrapper = mountComposer();
    const textarea = wrapper.get('[data-test="thread-composer-text"]').element as HTMLTextAreaElement;
    textarea.value = "check the docs";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    const start = textarea.value.indexOf("docs");
    textarea.setSelectionRange(start, start + 4);
    textarea.focus();
    const file = new File(["x"], "shot.png", { type: "image/png" });
    const event = pasteEvent(URL_OK, [file]);
    textarea.dispatchEvent(event);
    await nextTick();
    expect(event.defaultPrevented).toBe(true);
    expect(textarea.value).toBe("check the docs");
  });
});
