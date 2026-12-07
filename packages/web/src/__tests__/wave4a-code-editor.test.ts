import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import { nextTick } from "vue";
import CodeEditor from "../components/CodeEditor.vue";

describe("CodeEditor", () => {
  it("mounts read-only and emits document changes while editable", async () => {
    const wrapper = mount(CodeEditor, {
      props: { modelValue: "const a = 1;\n", filename: "a.ts", editable: false },
    });
    const editor = wrapper.vm as unknown as {
      view: { state: { doc: { toString(): string } }; dispatch(transaction: unknown): void } | null;
      openSearch(): void;
      scrollToLine(line: number): void;
    };
    expect(editor.view?.state.doc.toString()).toBe("const a = 1;\n");
    expect(wrapper.find(".cm-editor").exists()).toBe(true);

    await wrapper.setProps({ editable: true });
    editor.view?.dispatch({ changes: { from: 0, insert: "// edited\n" } });
    await nextTick();
    expect(wrapper.emitted("update:modelValue")?.at(-1)?.[0]).toContain("// edited");
  });

  it("replaces external content without a feedback loop", async () => {
    const wrapper = mount(CodeEditor, {
      props: { modelValue: "one\n", filename: "notes.txt", editable: true },
    });
    const editor = wrapper.vm as unknown as {
      view: { state: { doc: { toString(): string } } } | null;
    };
    await wrapper.setProps({ modelValue: "two\n" });
    expect(editor.view?.state.doc.toString()).toBe("two\n");
  });

  it("exposes search and line jumping", async () => {
    const wrapper = mount(CodeEditor, {
      props: { modelValue: "a\nb\nc\n", filename: "a.txt", editable: true, line: 3, lineRev: 1 },
    });
    const editor = wrapper.vm as unknown as { openSearch(): void; scrollToLine(line: number): void };
    expect(() => editor.openSearch()).not.toThrow();
    expect(() => editor.scrollToLine(2)).not.toThrow();
  });
});
