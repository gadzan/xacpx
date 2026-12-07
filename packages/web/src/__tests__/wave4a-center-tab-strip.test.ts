import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import CenterTabStrip from "../components/CenterTabStrip.vue";
import type { CenterTabDisplay } from "../lib/center-tabs";

const tabs: CenterTabDisplay[] = [
  { id: "chat", kind: "chat", title: "Chat", closable: false },
  { id: "file:a.ts", kind: "file", title: "a.ts", path: "a.ts", closable: true, dirty: true },
  { id: "diff:b.ts", kind: "diff", title: "b.ts", path: "b.ts", closable: true },
  { id: "view:board", kind: "view", title: "Board", closable: true },
];

function mountStrip(activeId = "file:a.ts") {
  return mount(CenterTabStrip, { props: { tabs, activeId } });
}

describe("CenterTabStrip", () => {
  it("renders session, file, diff and plugin-view tabs with the active state", () => {
    const wrapper = mountStrip();
    expect(wrapper.findAll(".center-tab")).toHaveLength(4);
    expect(wrapper.get('[data-test="center-tab-file"]').classes()).toContain("active");
    expect(wrapper.find('[data-test="center-tab-dirty"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="center-tab-chat"] [data-test="center-tab-close"]').exists()).toBe(false);
  });

  it("selects a tab on click and closes it from the close button", async () => {
    const wrapper = mountStrip();
    await wrapper.get('[data-test="center-tab-diff"] .center-tab-main').trigger("click");
    expect(wrapper.emitted("select")?.[0]).toEqual(["diff:b.ts"]);

    const close = wrapper.get('[data-test="center-tab-file"] [data-test="center-tab-close"]');
    await close.trigger("click");
    expect(wrapper.emitted("close")?.[0]).toEqual(["file:a.ts"]);
  });

  it("closes a tab with the middle mouse button", async () => {
    const wrapper = mountStrip();
    await wrapper.get('[data-test="center-tab-diff"]').trigger("auxclick", { button: 1 });
    expect(wrapper.emitted("close")?.[0]).toEqual(["diff:b.ts"]);
  });

  it("closes a closable tab with Delete from the keyboard", async () => {
    const wrapper = mountStrip();
    await wrapper.get('[data-test="center-tab-view"]').trigger("keydown", { key: "Delete" });
    expect(wrapper.emitted("close")?.[0]).toEqual(["view:board"]);
  });

  it("closes with the Ctrl/Alt+W shortcut", async () => {
    const wrapper = mountStrip();
    await wrapper.get('[data-test="center-tab-diff"]').trigger("keydown", { key: "w", ctrlKey: true });
    expect(wrapper.emitted("close")?.[0]).toEqual(["diff:b.ts"]);
  });

  it("reorders a dragged tab before its drop target", async () => {
    const wrapper = mountStrip();
    await wrapper.get('[data-test="center-tab-view"]').trigger("dragstart");
    await wrapper.get('[data-test="center-tab-file"]').trigger("dragover");
    await wrapper.get('[data-test="center-tab-file"]').trigger("drop");
    expect(wrapper.emitted("reorder")?.[0]).toEqual(["view:board", "file:a.ts"]);
  });

  it("does not emit a busy or invalid middle-click close", async () => {
    const wrapper = mountStrip();
    await wrapper.get('[data-test="center-tab-chat"]').trigger("auxclick", { button: 0 });
    await wrapper.get('[data-test="center-tab-chat"]').trigger("auxclick", { button: 1 });
    expect(wrapper.emitted("close")).toBeUndefined();
  });
});
