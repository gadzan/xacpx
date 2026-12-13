import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { nextTick } from "vue";
import { flushPromises } from "@vue/test-utils";
import ToolStepDetail from "../../components/ToolStepDetail.vue";
import { extractToolCommandText, extractToolOutputText } from "../../lib/tool-step-copy";
import type { ToolStepView } from "../../lib/turn-parts";
import { deferred } from "./helpers";

function step(overrides: Partial<ToolStepView> = {}): ToolStepView {
  return {
    toolCallId: "call-1",
    title: "Bash",
    kind: "execute",
    status: "success",
    ...overrides,
  };
}

async function flush() {
  await flushPromises();
  await nextTick();
}

const originalClipboard = navigator.clipboard;
const execCommandDescriptor = Object.getOwnPropertyDescriptor(document, "execCommand");

function stubClipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
}

function stubExecCommand(impl: (command: string) => boolean) {
  Object.defineProperty(document, "execCommand", {
    configurable: true,
    writable: true,
    value: impl,
  });
}

beforeEach(() => {
  stubClipboard(async () => {});
  stubExecCommand(() => false);
});

afterEach(() => {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: originalClipboard });
  if (execCommandDescriptor) Object.defineProperty(document, "execCommand", execCommandDescriptor);
  else Reflect.deleteProperty(document, "execCommand");
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("extractToolCommandText", () => {
  it("returns a bare string input verbatim", () => {
    expect(extractToolCommandText(step({ rawInput: "bun test" }))).toBe("bun test");
  });

  it("reads command/cmd/script/input string fields", () => {
    expect(extractToolCommandText(step({ rawInput: { command: "rg x" } }))).toBe("rg x");
    expect(extractToolCommandText(step({ rawInput: { cmd: "ls -la" } }))).toBe("ls -la");
    expect(extractToolCommandText(step({ rawInput: { script: "echo hi" } }))).toBe("echo hi");
    expect(extractToolCommandText(step({ rawInput: { input: "cat a.txt" } }))).toBe("cat a.txt");
  });

  it("returns null for blank or non-command input", () => {
    expect(extractToolCommandText(step({ rawInput: "   " }))).toBeNull();
    expect(extractToolCommandText(step({ rawInput: { command: "  " } }))).toBeNull();
    expect(extractToolCommandText(step({ rawInput: { path: "a.txt", content: "hello" } }))).toBeNull();
    expect(extractToolCommandText(step({ rawInput: ["bun", "test"] }))).toBeNull();
    expect(extractToolCommandText(step({ rawInput: { command: 42 } }))).toBeNull();
    expect(extractToolCommandText(step({}))).toBeNull();
  });
});

describe("extractToolOutputText", () => {
  it("returns plain string output and content fallback", () => {
    expect(extractToolOutputText(step({ rawOutput: "done\n" }))).toBe("done\n");
    expect(extractToolOutputText(step({ content: "from content" }))).toBe("from content");
    // rawOutput wins over content when both are present.
    expect(extractToolOutputText(step({ rawOutput: "raw", content: "content" }))).toBe("raw");
  });

  it("joins string arrays and ACP text parts", () => {
    expect(extractToolOutputText(step({ rawOutput: ["line1", "line2"] }))).toBe("line1\nline2");
    expect(extractToolOutputText(step({
      rawOutput: [{ type: "text", text: "part a" }, { type: "text", text: "part b" }],
    }))).toBe("part a\npart b");
  });

  it("reads stdout/stderr/output/text fields as readable text, not JSON", () => {
    expect(extractToolOutputText(step({ rawOutput: { stdout: "out", stderr: "warn" } }))).toBe("out\nwarn");
    expect(extractToolOutputText(step({ rawOutput: { stdout: "only out" } }))).toBe("only out");
    expect(extractToolOutputText(step({ rawOutput: { output: "the output" } }))).toBe("the output");
    expect(extractToolOutputText(step({ rawOutput: { text: "the text" } }))).toBe("the text");
  });

  it("pretty-prints other objects as JSON", () => {
    expect(extractToolOutputText(step({ rawOutput: { matched: 3, files: ["a"] } })))
      .toBe(JSON.stringify({ matched: 3, files: ["a"] }, null, 2));
  });

  it("falls back to error alone, and appends an error missing from the output", () => {
    expect(extractToolOutputText(step({ status: "error", error: "boom" }))).toBe("boom");
    expect(extractToolOutputText(step({ status: "error", rawOutput: "partial", error: "boom" })))
      .toBe("partial\nboom");
    // Already included in the output: copied once, not duplicated.
    expect(extractToolOutputText(step({ status: "error", rawOutput: "partial boom tail", error: "boom" })))
      .toBe("partial boom tail");
  });

  it("returns null when everything is empty", () => {
    expect(extractToolOutputText(step({}))).toBeNull();
    expect(extractToolOutputText(step({ rawOutput: "  " }))).toBeNull();
    expect(extractToolOutputText(step({ rawOutput: [], error: " " }))).toBeNull();
  });

  it("falls back to content when rawOutput extracts blank", () => {
    expect(extractToolOutputText(step({ rawOutput: "", content: "from content" }))).toBe("from content");
    expect(extractToolOutputText(step({ rawOutput: [], content: "from content" }))).toBe("from content");
    // A real raw output still wins over content.
    expect(extractToolOutputText(step({ rawOutput: "real", content: "from content" }))).toBe("real");
  });

  it("treats an empty object as empty output, never a literal {}", () => {
    expect(extractToolOutputText(step({ rawOutput: {} }))).toBeNull();
    expect(extractToolOutputText(step({ rawOutput: {}, content: "from content" }))).toBe("from content");
  });

  it("does not prefix a whitespace-only output before the error", () => {
    expect(extractToolOutputText(step({ status: "error", rawOutput: "  ", error: "boom" }))).toBe("boom");
  });
});

function mountStep(value: ToolStepView, props: Record<string, unknown> = {}) {
  return mount(ToolStepDetail, {
    attachTo: document.body,
    props: { step: value, locale: "en", ...props },
  });
}

describe("ToolStepDetail one-click copy", () => {
  it("hides copy buttons while hydrating", async () => {
    const wrapper = mountStep(step({ rawInput: { command: "bun test" }, rawOutput: "ok" }), { hydrating: true });
    await flush();
    expect(wrapper.find('[data-test="tool-step-copy-command"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="tool-step-copy-output"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("shows no copy buttons when neither command nor output exists", async () => {
    const wrapper = mountStep(step({ status: "running" }));
    await flush();
    expect(wrapper.find('[data-test="tool-step-copy-command"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="tool-step-copy-output"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("copies the full output while it is collapsed, with the copied state", async () => {
    const written: string[] = [];
    stubClipboard(async (text) => { written.push(text); });
    const longOutput = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join("\n");
    const wrapper = mountStep(step({ rawOutput: longOutput }));
    await flush();
    // Output starts collapsed (needs-collapse); the copy must still be whole.
    expect(wrapper.find('[data-test="tool-output-toggle"]').exists()).toBe(true);
    const button = wrapper.get('[data-test="tool-step-copy-output"]');
    expect(button.attributes("aria-label")).toBe("Copy output");
    await button.trigger("click");
    await flush();
    expect(written).toEqual([longOutput]);
    expect(wrapper.get('[data-test="tool-step-copy-output"]').text()).toContain("Copied");
    wrapper.unmount();
  });

  it("copies command and output independently", async () => {
    const written: string[] = [];
    stubClipboard(async (text) => { written.push(text); });
    const wrapper = mountStep(step({
      rawInput: { command: "bun run build" },
      rawOutput: { stdout: "built", stderr: "warn" },
    }));
    await flush();
    await wrapper.get('[data-test="tool-step-copy-command"]').trigger("click");
    await flush();
    expect(written).toEqual(["bun run build"]);
    expect(wrapper.get('[data-test="tool-step-copy-command"]').text()).toContain("Copied");
    await wrapper.get('[data-test="tool-step-copy-output"]').trigger("click");
    await flush();
    expect(written).toEqual(["bun run build", "built\nwarn"]);
    wrapper.unmount();
  });

  it("falls back to the textarea path when the async clipboard rejects and cleans up", async () => {
    stubClipboard(async () => { throw new Error("denied"); });
    let areaValue: string | null = null;
    stubExecCommand((command) => {
      if (command !== "copy") return false;
      const area = document.querySelector("textarea");
      areaValue = area?.value ?? null;
      return true;
    });
    const wrapper = mountStep(step({ rawInput: { command: "make deploy" } }));
    await flush();
    await wrapper.get('[data-test="tool-step-copy-command"]').trigger("click");
    await flush();
    expect(areaValue).toBe("make deploy");
    expect(wrapper.get('[data-test="tool-step-copy-command"]').text()).toContain("Copied");
    expect(document.querySelectorAll("textarea")).toHaveLength(0);
    wrapper.unmount();
  });

  it("shows the honest failure state when both clipboard paths fail", async () => {
    stubClipboard(async () => { throw new Error("denied"); });
    stubExecCommand(() => false);
    const wrapper = mountStep(step({ rawOutput: "some output" }));
    await flush();
    await wrapper.get('[data-test="tool-step-copy-output"]').trigger("click");
    await flush();
    const text = wrapper.get('[data-test="tool-step-copy-output"]').text();
    expect(text).toContain("Copy failed");
    expect(text).not.toContain("Copied");
    wrapper.unmount();
  });

  it("resets the copied state and timer when the step changes", async () => {
    vi.useFakeTimers();
    stubClipboard(async () => {});
    const first = step({ toolCallId: "call-1", rawOutput: "first output" });
    const wrapper = mountStep(first);
    await flush();
    await wrapper.get('[data-test="tool-step-copy-output"]').trigger("click");
    await vi.waitFor(() => expect(wrapper.get('[data-test="tool-step-copy-output"]').text()).toContain("Copied"));
    await wrapper.setProps({ step: step({ toolCallId: "call-2", title: "Read", rawOutput: "second output" }) });
    await nextTick();
    const label = wrapper.get('[data-test="tool-step-copy-output"]').text();
    expect(label).toContain("Copy output");
    expect(label).not.toContain("Copied");
    // The old timer must not fire into the new step's state.
    vi.advanceTimersByTime(2_000);
    await nextTick();
    expect(wrapper.get('[data-test="tool-step-copy-output"]').text()).toContain("Copy output");
    wrapper.unmount();
  });

  it("ignores a late clipboard settle after the step switches mid-copy", async () => {
    const pending = deferred<void>();
    stubClipboard(() => pending.promise);
    const wrapper = mountStep(step({ toolCallId: "call-1", rawOutput: "first output" }));
    await flush();
    // Start the copy; the clipboard promise stays in flight.
    void wrapper.get('[data-test="tool-step-copy-output"]').trigger("click");
    await flush();
    // Switch steps while the old copy is still pending: epoch advances.
    await wrapper.setProps({ step: step({ toolCallId: "call-2", title: "Read", rawOutput: "second output" }) });
    await nextTick();
    pending.resolve(undefined);
    await flush();
    const label = wrapper.get('[data-test="tool-step-copy-output"]').text();
    expect(label).toContain("Copy output");
    expect(label).not.toContain("Copied");
    expect(label).not.toContain("Copy failed");
    wrapper.unmount();
  });

  it("uses Chinese captions in the zh locale", async () => {
    const wrapper = mountStep(step({ rawInput: { command: "bun test" }, rawOutput: "通过" }), { locale: "zh" });
    await flush();
    expect(wrapper.get('[data-test="tool-step-copy-command"]').attributes("aria-label")).toBe("复制命令");
    expect(wrapper.get('[data-test="tool-step-copy-output"]').attributes("aria-label")).toBe("复制输出");
    wrapper.unmount();
  });
});
