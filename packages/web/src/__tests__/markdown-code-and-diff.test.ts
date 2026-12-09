import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import StreamMarkdown from "../components/StreamMarkdown.vue";
import streamSource from "../components/StreamMarkdown.vue?raw";
import { markdownSourceToPlainText, renderMarkdown } from "../lib/render-markdown";
import { decodeMermaidSource } from "../lib/mermaid-source";
import { openLightbox } from "../lib/use-image-lightbox";

vi.mock("../lib/use-image-lightbox", () => ({ openLightbox: vi.fn() }));

beforeEach(() => setActivePinia(createPinia()));

function parse(html: string): HTMLElement {
  const host = document.createElement("div");
  host.innerHTML = html;
  return host;
}

function stubClipboard(): ReturnType<typeof vi.fn> {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  return writeText;
}

const DIFF_SOURCE = [
  "```diff",
  "diff --git a/a.ts b/a.ts",
  "--- a/a.ts",
  "+++ b/a.ts",
  "@@ -1,2 +1,2 @@",
  "-old",
  "+new",
  " context",
  "```",
].join("\n");

describe("fenced code block shell", () => {
  it("wraps a plain fence in a shell with a language label and a copy button", () => {
    const root = parse(renderMarkdown("```ts\nconst a = 1;\n```"));
    const block = root.querySelector(".md-code-block");

    expect(block).not.toBeNull();
    expect(block!.querySelector(".md-code-lang")!.textContent).toBe("ts");
    const button = block!.querySelector("button.md-code-copy")!;
    // The sanitized button survives DOMPurify, inert until a host reveals it.
    expect(button.hasAttribute("data-md-copy")).toBe(true);
    expect(button.hasAttribute("hidden")).toBe(true);
    expect(block!.querySelector("pre code")!.textContent).toBe("const a = 1;\n");
  });

  it("leaves a fence without a language unlabeled", () => {
    const root = parse(renderMarkdown("```\nplain\n```"));
    const block = root.querySelector(".md-code-block")!;

    expect(block.querySelector(".md-code-lang")).toBeNull();
    expect(block.querySelector("button.md-code-copy")).not.toBeNull();
  });

  it("keeps mermaid fences on their own placeholder path", () => {
    const root = parse(renderMarkdown("```mermaid\ngraph TD;\nA-->B;\n```"));
    const block = root.querySelector("pre.mermaid-block")!;

    expect(root.querySelector(".md-code-block")).toBeNull();
    expect(decodeMermaidSource(block.getAttribute("data-mermaid") ?? "")).toBe("graph TD;\nA-->B;\n");
    expect(block.querySelector("code")!.textContent).toBe("graph TD;\nA-->B;\n");
  });

  it("still escapes code content and strips unsafe markup", () => {
    const root = parse(renderMarkdown("```html\n<script>alert(1)</script>\n```"));
    expect(root.querySelector("script")).toBeNull();
    expect(root.querySelector("pre code")!.textContent).toBe("<script>alert(1)</script>\n");

    const link = parse(renderMarkdown("[x](javascript:alert(1))"));
    expect(link.querySelector("a")).toBeNull();

    const image = parse(renderMarkdown('<img src=x onerror="alert(1)">'));
    expect(image.querySelector("img")).toBeNull();
  });

  it("keeps the plaintext projection free of the header", () => {
    const plain = markdownSourceToPlainText("```ts\nconst a = 1;\n```");

    expect(plain).toBe("const a = 1;\n");
    expect(plain).not.toContain("Copy");
  });
});

describe("diff and patch fences", () => {
  it("classifies adds, deletes, hunk headers and file headers", () => {
    const root = parse(renderMarkdown(DIFF_SOURCE));
    const rows = Array.from(root.querySelectorAll("pre.md-diff .md-diff-line"));

    expect(rows.map((row) => row.className.replace("md-diff-line ", ""))).toEqual([
      "md-diff-file",
      "md-diff-file",
      "md-diff-file",
      "md-diff-hunk",
      "md-diff-del",
      "md-diff-add",
      "md-diff-ctx",
    ]);
  });

  it("keeps the raw diff text for copy", () => {
    const root = parse(renderMarkdown(DIFF_SOURCE));

    expect(root.querySelector("pre.md-diff")!.textContent).toBe([
      "diff --git a/a.ts b/a.ts",
      "--- a/a.ts",
      "+++ b/a.ts",
      "@@ -1,2 +1,2 @@",
      "-old",
      "+new",
      " context",
    ].join("\n"));
  });

  it("treats a patch fence the same way", () => {
    const root = parse(renderMarkdown("```patch\n@@ -1 +1 @@\n-a\n+b\n```"));

    expect(root.querySelector("pre.md-diff")).not.toBeNull();
    expect(root.querySelectorAll(".md-diff-add")).toHaveLength(1);
    expect(root.querySelectorAll(".md-diff-del")).toHaveLength(1);
    expect(root.querySelector(".md-diff-hunk")!.textContent).toBe("@@ -1 +1 @@");
  });

  it("renders an empty diff fence without a phantom row", () => {
    const root = parse(renderMarkdown("```diff\n```"));

    expect(root.querySelector("pre.md-diff")).not.toBeNull();
    expect(root.querySelectorAll(".md-diff-line")).toHaveLength(0);
  });
});

describe("StreamMarkdown copy button", () => {
  it("reveals a labeled button and copies only the code", async () => {
    const writeText = stubClipboard();
    const wrapper = mount(StreamMarkdown, { props: { text: "```ts\nconst a = 1;\n```" } });
    await nextTick();

    const button = wrapper.get("button.md-code-copy");
    expect(button.attributes("hidden")).toBeUndefined();
    expect(button.text()).toBe("Copy");

    await button.trigger("click");
    await flushPromises();

    expect(writeText).toHaveBeenCalledWith("const a = 1;\n");
    expect(wrapper.get("button.md-code-copy").text()).toBe("Copied");
    expect(wrapper.get("button.md-code-copy").attributes("data-md-copied")).toBe("");
  });

  it("reverts the copied label after the feedback window", async () => {
    vi.useFakeTimers();
    try {
      stubClipboard();
      const wrapper = mount(StreamMarkdown, { props: { text: "```ts\nx\n```" } });
      await nextTick();

      await wrapper.get("button.md-code-copy").trigger("click");
      await vi.advanceTimersByTimeAsync(0);
      expect(wrapper.get("button.md-code-copy").text()).toBe("Copied");

      await vi.advanceTimersByTimeAsync(1800);
      expect(wrapper.get("button.md-code-copy").text()).toBe("Copy");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the delegated handler across a streaming re-render", async () => {
    const writeText = stubClipboard();
    const wrapper = mount(StreamMarkdown, { props: { text: "```ts\nfirst\n```", streaming: true } });
    await nextTick();

    await wrapper.setProps({ text: "```ts\nsecond\n```" });
    await new Promise((resolve) => setTimeout(resolve, 40));
    await nextTick();

    await wrapper.get("button.md-code-copy").trigger("click");
    await flushPromises();

    expect(writeText).toHaveBeenCalledWith("second\n");
  });

  it("drops the feedback timer when the component goes away", async () => {
    vi.useFakeTimers();
    try {
      stubClipboard();
      const wrapper = mount(StreamMarkdown, { props: { text: "```ts\nx\n```" } });
      await nextTick();
      const button = wrapper.get("button.md-code-copy").element;

      await wrapper.get("button.md-code-copy").trigger("click");
      await vi.advanceTimersByTimeAsync(0);
      expect(button.textContent).toBe("Copied");

      wrapper.unmount();
      expect(button.textContent).toBe("Copy");
      await vi.advanceTimersByTimeAsync(5000);
      expect(button.textContent).toBe("Copy");
    } finally {
      vi.useRealTimers();
    }
  });

  it("never opens the image lightbox from a copy click", async () => {
    stubClipboard();
    const wrapper = mount(StreamMarkdown, {
      props: { text: "![shot](https://example.com/a.png)\n\n```ts\nx\n```" },
    });
    await nextTick();

    await wrapper.get("button.md-code-copy").trigger("click");
    await flushPromises();
    expect(openLightbox).not.toHaveBeenCalled();

    await wrapper.get("img").trigger("click");
    expect(openLightbox).toHaveBeenCalledTimes(1);
  });
});

describe("markdown clickability styling", () => {
  it("keeps links underlined and inline code free of button cues", () => {
    expect(streamSource).toMatch(/\.stream-md a \{[\s\S]*?text-decoration:\s*underline;/);

    const inlineCode = /\.stream-md code \{([\s\S]*?)\}/.exec(streamSource)![1]!;
    expect(inlineCode).not.toMatch(/border:/);
    expect(inlineCode).not.toMatch(/text-decoration/);
  });

  it("gives the copy button a comfortable coarse-pointer target", () => {
    expect(streamSource).toMatch(/@media \(pointer: coarse\)[\s\S]*?\.md-code-copy \{[\s\S]*?min-height: 40px;/);
    expect(streamSource).toMatch(/\.md-code-head \{[\s\S]*?user-select:\s*none;/);
    expect(streamSource).toMatch(/\.md-code-copy\[hidden\] \{[\s\S]*?display:\s*none;/);
    expect(streamSource).toContain(".md-diff-add");
    expect(streamSource).toContain(".md-diff-del");
  });

  it("falls back to execCommand copy when navigator.clipboard is missing or rejects", async () => {
    const origClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const origExec = document.execCommand;
    const execSpy = vi.fn(() => true);
    document.execCommand = execSpy;
    try {
      Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
      const wrapper = mount(StreamMarkdown, {
        props: { text: "```ts\nconst ok = 1;\n```" },
        attachTo: document.body,
      });
      await nextTick();
      await wrapper.get("button[data-md-copy]").trigger("click");
      await flushPromises();
      expect(execSpy).toHaveBeenCalledWith("copy");
      expect(wrapper.get("button[data-md-copy]").attributes("data-md-copied")).toBe("");
      wrapper.unmount();

      execSpy.mockClear();
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
        configurable: true,
      });
      const wrapper2 = mount(StreamMarkdown, {
        props: { text: "```ts\nconst ok = 2;\n```" },
        attachTo: document.body,
      });
      await nextTick();
      await wrapper2.get("button[data-md-copy]").trigger("click");
      await flushPromises();
      expect(execSpy).toHaveBeenCalledWith("copy");
      expect(wrapper2.get("button[data-md-copy]").attributes("data-md-copied")).toBe("");
      wrapper2.unmount();
    } finally {
      document.execCommand = origExec;
      if (origClipboard) Object.defineProperty(navigator, "clipboard", origClipboard);
    }
  });
});
