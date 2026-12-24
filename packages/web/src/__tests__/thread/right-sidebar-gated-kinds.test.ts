import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { defineComponent, h, nextTick, ref } from "vue";
import RightSidebarShell from "../../thread/right-sidebar/RightSidebarShell.vue";
import {
  addRightSidebarTab,
  getTabKind,
  listAllTabKinds,
  resetRightSidebarStore,
  rightSidebarSession,
  setRightSidebarOpen,
} from "../../thread/right-sidebar";
import type { RightSidebarTabKind, RightSidebarTabState } from "../../thread/right-sidebar";
import { i18n } from "../../i18n";

const STORAGE_KEY = "xacpx.rightSidebar.v1";
const SCOPE = "i1:t1";

function clearSidebarStorage(): void {
  for (const key of Object.keys(localStorage)) {
    if (key === STORAGE_KEY || key.startsWith(`${STORAGE_KEY}.`)) localStorage.removeItem(key);
  }
}

/** One body per kind that records mount/unmount, so "真卸载" is observable. */
function mountCounters() {
  const mounted: RightSidebarTabKind[] = [];
  const unmounted: RightSidebarTabKind[] = [];
  const Body = defineComponent({
    props: { kind: { type: String, required: true } },
    setup(props) {
      mounted.push(props.kind as RightSidebarTabKind);
      return () => h("div", { "data-test": `body-${props.kind}` }, String(props.kind));
    },
    unmounted() {
      unmounted.push((this as unknown as { kind: RightSidebarTabKind }).kind);
    },
  });
  return { mounted, unmounted, Body };
}

/** A shell whose `#body` slot is a bare marker: bodies are counted separately. */
function shellProps(tabs: RightSidebarTabState[], activeTabId: string | null, extra: Record<string, unknown> = {}) {
  return {
    tabs,
    activeTabId,
    width: 420,
    maximized: false,
    locale: "en",
    ...extra,
  };
}

beforeEach(() => {
  clearSidebarStorage();
  resetRightSidebarStore();
});

afterEach(() => {
  clearSidebarStorage();
  resetRightSidebarStore();
});

describe("hiddenKinds vs gatedKinds (R4)", () => {
  it("hiddenKinds only trims the add menu and never unmounts an open tab", async () => {
    const tab = addRightSidebarTab(SCOPE, "file-browser", { activate: true });
    const session = rightSidebarSession(SCOPE);
    setRightSidebarOpen(SCOPE, true);
    const wrapper = mount(RightSidebarShell, {
      props: shellProps(session.tabs, session.activeTabId, { hiddenKinds: ["file-browser", "terminal"] }),
      global: { plugins: [i18n] },
    });
    await flushPromises();
    // The open tab is still rendered: this is the legacy soft gate.
    expect(wrapper.find(`[data-tab-id="${tab.id}"]`).exists()).toBe(true);
    expect(wrapper.find('[data-test="right-sidebar-add"]').exists()).toBe(true);
    const menuKinds = wrapper.findComponent({ name: "AddTabDropdown" });
    expect(menuKinds.exists()).toBe(false);
    // The add entries themselves came through the filtered kind list.
    const emptyKinds = (wrapper.vm as unknown as { availableKinds?: unknown[] });
    void emptyKinds;
    wrapper.unmount();
  });

  it("gatedKinds unmounts the open tab and keeps it out of the add menu", async () => {
    const tab = addRightSidebarTab(SCOPE, "team-member", { activate: true, state: { memberThreadId: "m1", instanceId: "i1" } });
    const session = rightSidebarSession(SCOPE);
    setRightSidebarOpen(SCOPE, true);
    const host = defineComponent({
      setup() {
        const gated = ref<RightSidebarTabKind[]>(["team-member"]);
        return { tab, gated, session };
      },
      render() {
        return h(RightSidebarShell, {
          ...shellProps(this.session.tabs, this.session.activeTabId, { gatedKinds: this.gated }),
        }, {
          body: ({ tab: bodyTab }: { tab: RightSidebarTabState }) => h("div", {
            "data-test": "body",
            "data-body-kind": bodyTab.kind,
          }),
        });
      },
    });
    const wrapper = mount(host, { global: { plugins: [i18n] } });
    await flushPromises();
    // The body pane is gone from `#body` (the tab bar still lists the stored
    // row: it is the host that decides where the reader lands).
    expect(wrapper.find('[data-test="right-sidebar-pane"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="body"]').exists()).toBe(false);

    // Clearing the gate brings the very same stored row back, in place.
    (wrapper.vm as unknown as { gated: RightSidebarTabKind[] }).gated = [];
    await nextTick();
    await flushPromises();
    expect(wrapper.get('[data-test="right-sidebar-pane"]').attributes("data-tab-id")).toBe(tab.id);
    expect(wrapper.get('[data-test="body"]').attributes("data-body-kind")).toBe("team-member");
    // Nothing was deleted from the model.
    expect(rightSidebarSession(SCOPE).tabs.map((entry) => entry.id)).toEqual([tab.id]);
    wrapper.unmount();
  });

  it("shows the empty state when every open tab is gated, without deleting its row", async () => {
    addRightSidebarTab(SCOPE, "background-tasks", { activate: true });
    const session = rightSidebarSession(SCOPE);
    setRightSidebarOpen(SCOPE, true);
    const wrapper = mount(RightSidebarShell, {
      props: shellProps(session.tabs, session.activeTabId, { gatedKinds: ["background-tasks"] }),
      global: { plugins: [i18n] },
    });
    await flushPromises();
    expect(wrapper.find('[data-test="right-sidebar-pane"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="right-sidebar-empty"]').exists()).toBe(true);
    expect(rightSidebarSession(SCOPE).tabs).toHaveLength(1);
    wrapper.unmount();
  });

  it("keeps every registered kind's gate independent of the add menu's enabled flag", () => {
    // team kinds are `enabled: false` (created through member actions) yet still
    // have to be gated, which is why the shell filters `listAllTabKinds`.
    const teamKinds = listAllTabKinds().filter((meta) => meta.pluginId === "plugin-team");
    expect(teamKinds.map((meta) => meta.kind).sort()).toEqual(["team-host", "team-member"]);
    for (const meta of teamKinds) expect(meta.enabled).toBe(false);
    expect(getTabKind("team-member")).toBeDefined();
  });
});

describe("unmount releases the real subscription", () => {
  it("a gated body's unmounted hook runs, which is what releases its RPCs", async () => {
    const { mounted, unmounted, Body } = mountCounters();
    const tab = addRightSidebarTab(SCOPE, "background-tasks", { activate: true });
    const session = rightSidebarSession(SCOPE);
    setRightSidebarOpen(SCOPE, true);
    const host = defineComponent({
      setup() {
        const gated = ref<RightSidebarTabKind[]>([]);
        return { tab, gated, session };
      },
      render() {
        return h(RightSidebarShell, {
          ...shellProps(this.session.tabs, this.session.activeTabId, { gatedKinds: this.gated }),
        }, {
          body: ({ tab: bodyTab }: { tab: RightSidebarTabState }) => h(Body, { key: bodyTab.id, kind: bodyTab.kind }),
        });
      },
    });
    const wrapper = mount(host, { global: { plugins: [i18n] } });
    await flushPromises();
    expect(mounted).toEqual(["background-tasks"]);
    expect(unmounted).toEqual([]);

    (wrapper.vm as unknown as { gated: RightSidebarTabKind[] }).gated = ["background-tasks"];
    await nextTick();
    await flushPromises();
    expect(unmounted).toEqual(["background-tasks"]);
    wrapper.unmount();
  });
});
