import { beforeEach, describe, expect, it } from "vitest";
import { nextTick } from "vue";
import { mount } from "@vue/test-utils";
import ThreadComposer from "../../components/ThreadComposer.vue";
import { adapterFor } from "../../thread/kind-adapters";
import {
  LONG_PASTE_CHAR_THRESHOLD,
  LONG_PASTE_LINE_THRESHOLD,
  composeTextWithPastedSnippets,
  countPasteLines,
  createPastedTextSnippet,
  isLongPasteText,
  parsePastedDraft,
  pastedSnippetPreview,
  serializePastedDraft,
} from "../../lib/pasted-text";

function linesOf(count: number, prefix = "log line"): string {
  return Array.from({ length: count }, (_, i) => `${prefix} ${i + 1}`).join("\n");
}

function dispatchPaste(target: Element, plain: string): Event {
  const event = new Event("paste", { bubbles: true, cancelable: true }) as Event & {
    clipboardData: { files: File[]; getData: (type: string) => string };
  };
  Object.defineProperty(event, "clipboardData", {
    value: {
      files: [],
      getData: (type: string) => (type === "text/plain" ? plain : ""),
    },
  });
  target.dispatchEvent(event);
  return event;
}

describe("pasted-text helpers", () => {
  it("counts lines across LF, CRLF, CR, and empty strings", () => {
    expect(countPasteLines("")).toBe(0);
    expect(countPasteLines("single")).toBe(1);
    expect(countPasteLines("a\nb\nc")).toBe(3);
    expect(countPasteLines("a\r\nb\r\nc")).toBe(3);
    expect(countPasteLines("a\rb\rc")).toBe(3);
  });

  it("triggers long-paste detection only at the line or character threshold", () => {
    expect(isLongPasteText(linesOf(LONG_PASTE_LINE_THRESHOLD - 1))).toBe(false);
    expect(isLongPasteText(linesOf(LONG_PASTE_LINE_THRESHOLD))).toBe(true);
    expect(isLongPasteText("x".repeat(LONG_PASTE_CHAR_THRESHOLD - 1))).toBe(false);
    expect(isLongPasteText("x".repeat(LONG_PASTE_CHAR_THRESHOLD))).toBe(true);
    expect(isLongPasteText("")).toBe(false);
  });

  it("composes typed text before pasted snippets while keeping mention indices stable", () => {
    const snippetA = createPastedTextSnippet("stack A", "s1");
    const snippetB = createPastedTextSnippet("stack B", "s2");
    expect(composeTextWithPastedSnippets("", [snippetA])).toBe("stack A");
    expect(composeTextWithPastedSnippets("   ", [snippetA, snippetB])).toBe("stack A\n\nstack B");
    expect(composeTextWithPastedSnippets("@alice inspect this:", [snippetA])).toBe(
      "@alice inspect this:\n\nstack A",
    );
    expect(composeTextWithPastedSnippets("check:\n", [snippetA])).toBe("check:\n\nstack A");
    expect(composeTextWithPastedSnippets("check:\n\n", [snippetA])).toBe("check:\n\nstack A");
  });

  it("extracts a clean first non-empty preview line and round-trips draft storage safely", () => {
    expect(pastedSnippetPreview("\n  \n  Error: boom   at line 1\nsecond")).toBe("Error: boom at line 1");
    const snippet = createPastedTextSnippet(linesOf(26), "p-1");
    const serialized = serializePastedDraft([snippet]);
    expect(serialized).not.toBeNull();
    const parsed = parsePastedDraft(serialized);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({ id: "p-1", text: snippet.text, lines: 26, chars: snippet.text.length });
    expect(parsePastedDraft("{bad json")).toEqual([]);
  });
});

describe("ThreadComposer pasted text chips", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("leaves short plain-text pastes untouched in the textarea", async () => {
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("session"), draftKey: "t-short", locale: "zh" },
    });
    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    const event = dispatchPaste(textarea.element, linesOf(5));
    await nextTick();
    expect(event.defaultPrevented).toBe(false);
    expect(wrapper.find('[data-test="composer-pasted-snippets"]').exists()).toBe(false);
  });

  it("collapses long pastes into a previewable chip even without attachments plugin, and composes on send", async () => {
    const longLog = linesOf(30, "TRACE");
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("session"), draftKey: "t-long", locale: "zh" },
    });
    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    const event = dispatchPaste(textarea.element, longLog);
    await nextTick();

    expect(event.defaultPrevented).toBe(true);
    expect((textarea.element as HTMLTextAreaElement).value).toBe("");
    expect(wrapper.find('[data-test="composer-pasted-snippets"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="pasted-snippet-meta"]').text()).toContain("30 行");

    // Send button is enabled solely from the collapsed snippet.
    const sendButton = wrapper.get('[data-test="thread-composer-send"]');
    expect((sendButton.element as HTMLButtonElement).disabled).toBe(false);

    // Toggle inline preview open and closed.
    await wrapper.get('[data-test="pasted-snippet-toggle"]').trigger("click");
    expect(wrapper.get('[data-test="pasted-snippet-preview"]').text()).toContain("TRACE 30");
    await wrapper.get('[data-test="pasted-snippet-toggle"]').trigger("click");
    expect(wrapper.find('[data-test="pasted-snippet-preview"]').exists()).toBe(false);

    // Type an instruction and submit: composed payload carries both.
    await textarea.setValue("请帮我定位根因");
    await wrapper.get("form").trigger("submit");
    await nextTick();

    const emitted = wrapper.emitted("send");
    expect(emitted).toHaveLength(1);
    expect(emitted![0]![0]).toEqual({ text: `请帮我定位根因\n\n${longLog}` });
    expect(wrapper.find('[data-test="composer-pasted-snippets"]').exists()).toBe(false);
  });

  it("supports expanding a chip inline into the textarea and removing a chip", async () => {
    const longLog = linesOf(25, "STEP");
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("session"), draftKey: "t-inline", locale: "en" },
    });
    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    await textarea.setValue("Prefix: ");
    dispatchPaste(textarea.element, longLog);
    await nextTick();

    expect(wrapper.get('[data-test="pasted-snippet-meta"]').text()).toContain("25 lines");
    await wrapper.get('[data-test="pasted-snippet-inline"]').trigger("click");
    await nextTick();

    expect(wrapper.find('[data-test="composer-pasted-snippets"]').exists()).toBe(false);
    expect((textarea.element as HTMLTextAreaElement).value).toContain("Prefix: ");
    expect((textarea.element as HTMLTextAreaElement).value).toContain("STEP 25");

    // Paste again, then remove it: textarea stays intact and send state updates.
    await textarea.setValue("");
    dispatchPaste(textarea.element, longLog);
    await nextTick();
    expect(wrapper.find('[data-test="composer-pasted-snippets"]').exists()).toBe(true);
    await wrapper.get('[data-test="pasted-snippet-remove"]').trigger("click");
    await nextTick();
    expect(wrapper.find('[data-test="composer-pasted-snippets"]').exists()).toBe(false);
    expect((wrapper.get('[data-test="thread-composer-send"]').element as HTMLButtonElement).disabled).toBe(true);
  });

  it("isolates pasted snippet drafts across thread switches and ignores pastes when disabled", async () => {
    const longLog = linesOf(28, "THREAD-A");
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("session"), draftKey: "thread-a", locale: "en" },
    });
    dispatchPaste(wrapper.get('[data-test="thread-composer-text"]').element, longLog);
    await nextTick();
    expect(wrapper.find('[data-test="composer-pasted-snippets"]').exists()).toBe(true);

    // Switch to thread-b: thread-a's chip must not leak.
    await wrapper.setProps({ draftKey: "thread-b" });
    await nextTick();
    expect(wrapper.find('[data-test="composer-pasted-snippets"]').exists()).toBe(false);

    // Disabled thread-b ignores long paste.
    await wrapper.setProps({ disabled: true });
    const disabledEvent = dispatchPaste(wrapper.get('[data-test="thread-composer-text"]').element, longLog);
    await nextTick();
    expect(disabledEvent.defaultPrevented).toBe(false);
    expect(wrapper.find('[data-test="composer-pasted-snippets"]').exists()).toBe(false);

    // Switch back to thread-a: persisted chip returns intact.
    await wrapper.setProps({ draftKey: "thread-a", disabled: false });
    await nextTick();
    expect(wrapper.get('[data-test="pasted-snippet-meta"]').text()).toContain("28 lines");
  });

  it("supports multiple collapsed snippets in order and skips single-line slash command pastes", async () => {
    const first = linesOf(24, "FIRST");
    const second = "A".repeat(LONG_PASTE_CHAR_THRESHOLD);
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("session"), draftKey: "t-multi", locale: "en" },
    });
    const textarea = wrapper.get('[data-test="thread-composer-text"]');

    // Slash command single-line paste stays literal in the textarea.
    await textarea.setValue("/ask ");
    const slashEvent = dispatchPaste(textarea.element, second);
    await nextTick();
    expect(slashEvent.defaultPrevented).toBe(false);
    expect(wrapper.find('[data-test="composer-pasted-snippets"]').exists()).toBe(false);

    // Normal prompt collapses two snippets in paste order.
    await textarea.setValue("Compare both:");
    dispatchPaste(textarea.element, first);
    dispatchPaste(textarea.element, second);
    await nextTick();

    const chips = wrapper.findAll('[data-test="pasted-snippet-toggle"]');
    expect(chips).toHaveLength(2);
    await wrapper.get("form").trigger("submit");
    await nextTick();

    const emitted = wrapper.emitted("send");
    expect(emitted).toHaveLength(1);
    expect(emitted![0]![0]).toEqual({ text: `Compare both:\n\n${first}\n\n${second}` });
  });
});
