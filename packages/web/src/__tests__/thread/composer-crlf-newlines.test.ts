import { beforeEach, describe, expect, it } from "vitest";
import { nextTick } from "vue";
import { mount, type VueWrapper } from "@vue/test-utils";
import ThreadComposer from "../../components/ThreadComposer.vue";
import { adapterFor } from "../../thread/kind-adapters";
import {
  computeTextareaListBackspace,
  computeTextareaListContinuation,
  matchListPrefix,
  normalizeComposerNewlines,
} from "../../lib/composer-list";

const DRAFT_KEY = "xacpx.thread.draft:local.t-crlf";

function domText(value: string): string {
  return value.replace(/\r\n?/g, "\n");
}

function linesOf(count: number, prefix = "- log line"): string {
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

function mountComposer(): VueWrapper {
  return mount(ThreadComposer, {
    props: { adapter: adapterFor("session"), draftKey: "t-crlf", locale: "en" },
  });
}

function valueOf(wrapper: VueWrapper): string {
  return (wrapper.get('[data-test="thread-composer-text"]').element as HTMLTextAreaElement).value;
}

async function shiftEnterAtEnd(wrapper: VueWrapper): Promise<void> {
  const textarea = wrapper.get('[data-test="thread-composer-text"]');
  const element = textarea.element as HTMLTextAreaElement;
  element.setSelectionRange(element.value.length, element.value.length);
  await textarea.trigger("keydown", { key: "Enter", shiftKey: true });
  await nextTick();
}

async function backspaceAtEnd(wrapper: VueWrapper): Promise<void> {
  const textarea = wrapper.get('[data-test="thread-composer-text"]');
  const element = textarea.element as HTMLTextAreaElement;
  element.setSelectionRange(element.value.length, element.value.length);
  await textarea.trigger("keydown", { key: "Backspace" });
  await nextTick();
}

describe("composer newline normalization", () => {
  it("folds CRLF and lone CR into the LF the textarea reports", () => {
    expect(normalizeComposerNewlines("a\r\nb\rc\nd")).toBe("a\nb\nc\nd");
    expect(normalizeComposerNewlines("a\nb")).toBe("a\nb");
    expect(normalizeComposerNewlines("")).toBe("");
  });
});

describe("list continuation on a CRLF model", () => {
  const model = "- log line 1\r\n- log line 28";

  it("continues at the DOM end instead of splitting the last line", () => {
    const edit = computeTextareaListContinuation(model, domText(model).length, domText(model).length);
    expect(edit).not.toBeNull();
    expect(edit!.insertText).toBe("\n- ");
    expect(edit!.value).toBe("- log line 1\n- log line 28\n- ");
    expect(edit!.value.endsWith("28\n- ")).toBe(true);
    expect(edit!.value).not.toContain("\r");
  });

  it("keeps the tail intact when the caret sits mid-line", () => {
    const dom = domText(model);
    const caret = dom.indexOf("line 28") + "line ".length;
    const edit = computeTextareaListContinuation(model, caret, caret);
    expect(edit!.value).toBe("- log line 1\n- log line \n- 28");
    expect(edit!.value).not.toContain("\r");
  });

  it("exits an empty CRLF item by removing only its prefix", () => {
    const withItem = "hello\r\n- ";
    const dom = domText(withItem);
    const edit = computeTextareaListContinuation(withItem, dom.length, dom.length);
    expect(edit).toMatchObject({ value: "hello\n", caret: 6, insertText: "" });
  });

  it("clears an empty CRLF item with one Backspace", () => {
    const withItem = "hello\r\n- ";
    const dom = domText(withItem);
    const edit = computeTextareaListBackspace(withItem, dom.length, dom.length);
    expect(edit).toMatchObject({ value: "hello\n", caret: 6, insertText: "" });
  });
});

describe("ordered-list prefix bounds", () => {
  it("keeps matching a ten-digit number after 999999999. continues once", () => {
    const first = matchListPrefix("999999999. first");
    expect(first?.nextPrefix).toBe("1000000000. ");
    const next = matchListPrefix("1000000000. second");
    expect(next?.nextPrefix).toBe("1000000001. ");
  });

  it("keeps matching a three-digit CJK number after 99、 continues once", () => {
    const first = matchListPrefix("99、项目");
    expect(first?.nextPrefix).toBe("100、");
    const next = matchListPrefix("100、下一项");
    expect(next?.nextPrefix).toBe("101、");
  });

  it("leaves a number too wide to increment as literal text", () => {
    expect(matchListPrefix("1234567890123456. not a list")).toBeNull();
  });
});

describe("ThreadComposer keeps the model LF-only", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("restores a CRLF draft as LF and continues the list at the end", async () => {
    localStorage.setItem(DRAFT_KEY, "- log line 1\r\n- log line 28");
    const wrapper = mountComposer();
    await nextTick();

    expect(valueOf(wrapper)).toBe("- log line 1\n- log line 28");
    await shiftEnterAtEnd(wrapper);
    expect(valueOf(wrapper)).toBe("- log line 1\n- log line 28\n- ");

    await backspaceAtEnd(wrapper);
    // Clearing the empty item removes its prefix and leaves the line break.
    expect(valueOf(wrapper)).toBe("- log line 1\n- log line 28\n");

    expect(localStorage.getItem(DRAFT_KEY)).not.toContain("\r");
    wrapper.unmount();
  });

  it("inlines a 30-line CRLF paste without CR and continues from its last item", async () => {
    const wrapper = mountComposer();
    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    await textarea.setValue("Prefix:\n");
    const pasted = Array.from({ length: 30 }, (_, i) => `- STEP ${i + 1}`).join("\r\n");
    expect(dispatchPaste(textarea.element, pasted).defaultPrevented).toBe(true);
    await nextTick();

    await wrapper.get('[data-test="pasted-snippet-inline"]').trigger("click");
    await nextTick();

    const value = valueOf(wrapper);
    expect(value).not.toContain("\r");
    expect(value).toBe(`Prefix:\n${linesOf(30, "- STEP")}`);
    expect(value.endsWith("- STEP 30")).toBe(true);

    await shiftEnterAtEnd(wrapper);
    expect(valueOf(wrapper)).toBe(`${value}\n- `);
    expect(localStorage.getItem(DRAFT_KEY)).not.toContain("\r");
    wrapper.unmount();
  });
});
