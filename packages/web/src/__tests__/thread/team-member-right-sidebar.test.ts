import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { h, nextTick } from "vue";
import TabBar from "../../thread/right-sidebar/TabBar.vue";
import AddTabDropdown from "../../thread/right-sidebar/AddTabDropdown.vue";
import EmptyState from "../../thread/right-sidebar/EmptyState.vue";
import RightSidebarShell from "../../thread/right-sidebar/RightSidebarShell.vue";
import { getTabKind, listTabKinds } from "../../thread/right-sidebar/registry";
import {
  addOrFocusTeamMemberTab,
  addRightSidebarTab,
  closeRightSidebarTab,
  resetRightSidebarStore,
  rightSidebarSession,
  setRightSidebarAccount,
} from "../../thread/right-sidebar";
import type { RightSidebarTabState, TeamMemberTabInfo } from "../../thread/right-sidebar";
import type { TeamMemberState } from "../../thread/team-client";
import { i18n } from "../../i18n";

const STORAGE_KEY = "xacpx.rightSidebar.v1";

function clearSidebarStorage(): void {
  for (const key of Object.keys(localStorage)) {
    if (key === STORAGE_KEY || key.startsWith(`${STORAGE_KEY}.`)) localStorage.removeItem(key);
  }
}

function memberState(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    leadThreadId: "t1",
    memberThreadId: "m1",
    instanceId: "i1",
    kind: "worker",
    label: "Ada",
    ...overrides,
  };
}

function memberInfo(overrides: Partial<TeamMemberTabInfo> = {}): TeamMemberTabInfo {
  return {
    leadThreadId: "t1",
    memberThreadId: "m1",
    instanceId: "i1",
    kind: "worker",
    label: "Ada",
    status: "running",
    driver: "codex",
    ...overrides,
  };
}

function tab(id: string, kind: RightSidebarTabState["kind"], extra: Partial<RightSidebarTabState> = {}): RightSidebarTabState {
  return { id, kind, state: {}, ...extra };
}

function mountBar(props: Record<string, unknown> = {}) {
  return mount(TabBar, {
    attachTo: document.body,
    props: {
      tabs: [
        tab("m1-tab", "team-member", { title: "Ada", state: memberState() }),
        tab("term", "terminal", { title: "Ship" }),
      ],
      activeTabId: "m1-tab",
      locale: "en",
      maximized: false,
      ...props,
    },
  });
}

beforeEach(() => {
  clearSidebarStorage();
  resetRightSidebarStore();
});

afterEach(() => {
  document.body.innerHTML = "";
  clearSidebarStorage();
  resetRightSidebarStore();
  i18n.global.locale.value = "en";
  vi.restoreAllMocks();
});

describe("team-member right-sidebar store", () => {
  it("drops retired team tabs and migrates a bound split-thread tab into team-member", () => {
    const key = `${STORAGE_KEY}.v2.local`;
    localStorage.setItem(key, JSON.stringify({
      version: 2,
      width: 420,
      sessions: {
        "i1:t1": {
          open: true,
          activeTabId: "split-bound",
          tabs: [
            { id: "team-1", kind: "team", state: {} },
            { id: "split-bound", kind: "split-thread", title: "Review", state: { instanceId: "i1", threadId: "t2" } },
            { id: "split-unbound", kind: "split-thread", title: "Bad", state: {} },
            { id: "file", kind: "file-browser", state: {} },
          ],
        },
      },
    }));
    resetRightSidebarStore();
    setRightSidebarAccount("local");
    const session = rightSidebarSession("i1:t1");
    expect(session.tabs.map((entry) => entry.kind)).toEqual(["team-member", "file-browser"]);
    expect(session.activeTabId).toBe("split-bound");
    const migrated = session.tabs[0]!;
    expect(migrated.id).toBe("split-bound");
    expect(migrated.title).toBe("Review");
    expect(migrated.state).toEqual({
      leadThreadId: "t1",
      memberThreadId: "t2",
      instanceId: "i1",
      kind: "partner",
      label: "Review",
    });
    const written = JSON.parse(localStorage.getItem(key)!) as {
      sessions: Record<string, { tabs: Array<{ kind: string }> }>;
    };
    expect(written.sessions["i1:t1"]!.tabs.map((entry) => entry.kind)).toEqual(["team-member", "file-browser"]);
  });

  it("drops an unbound split-thread tab and closes a session emptied by the migration", () => {
    const key = `${STORAGE_KEY}.v2.local`;
    localStorage.setItem(key, JSON.stringify({
      version: 2,
      width: 420,
      sessions: {
        "i1:t2": {
          open: true,
          activeTabId: "split-unbound",
          tabs: [{ id: "split-unbound", kind: "split-thread", state: {} }],
        },
      },
    }));
    resetRightSidebarStore();
    setRightSidebarAccount("local");
    const session = rightSidebarSession("i1:t2");
    expect(session.tabs).toEqual([]);
    expect(session.activeTabId).toBeNull();
    expect(session.open).toBe(false);
  });

  it("opens one member tab per member conversation and closing a tab never touches the member", () => {
    const first = addOrFocusTeamMemberTab("i1:t1", {
      leadThreadId: "t1",
      memberThreadId: "m1",
      instanceId: "i1",
      kind: "worker",
      label: "Ada",
    });
    const again = addOrFocusTeamMemberTab("i1:t1", {
      leadThreadId: "t1",
      memberThreadId: "m1",
      instanceId: "i1",
      kind: "worker",
      label: "Ada",
    });
    expect(again.id).toBe(first.id);
    expect(rightSidebarSession("i1:t1").tabs).toHaveLength(1);
    expect(closeRightSidebarTab("i1:t1", first.id)?.kind).toBe("team-member");
    expect(rightSidebarSession("i1:t1").tabs).toEqual([]);
  });
});

describe("team-member tab bar", () => {
  it("renders avatar, five-state badge, full accessible label and member close tooltip", () => {
    const wrapper = mountBar({ members: [memberInfo()] });
    const tabEl = wrapper.get('[data-test="right-sidebar-tab"][data-kind="team-member"]');
    expect(tabEl.attributes("aria-label")).toBe("Ada · Worker · Running");
    expect(tabEl.attributes("title")).toBe("Ada · Worker · Running");
    expect(tabEl.find('[data-test="right-sidebar-tab-member-avatar"]').exists()).toBe(true);
    expect(tabEl.get('[data-test="right-sidebar-tab-member-status"]').attributes("data-state")).toBe("running");
    const close = tabEl.get('[data-test="right-sidebar-tab-close"]');
    expect(close.attributes("title")).toBe("Close tab (member keeps running)");
    expect(close.attributes("aria-label")).toBe("Close tab (member keeps running)");
    expect(wrapper.get('[data-test="right-sidebar-tab"][data-kind="terminal"]').find('[data-test="right-sidebar-tab-member-status"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("renders the distinct state marks for every member state", async () => {
    const states: TeamMemberState[] = ["needs_approval", "failed", "running", "completed", "idle"];
    for (const state of states) {
      const wrapper = mountBar({ members: [memberInfo({ status: state })] });
      const status = wrapper.get('[data-test="right-sidebar-tab-member-status"]');
      expect(status.attributes("data-state")).toBe(state);
      if (state === "running") expect(status.find(".run-ring").exists()).toBe(true);
      else expect(status.find("svg").exists()).toBe(true);
      wrapper.unmount();
    }
  });

  it("uses roving tabindex with arrows, Home/End and Enter/Space activation", async () => {
    const tabs = [
      tab("a", "file-browser", { title: "Files" }),
      tab("b", "terminal", { title: "Ship" }),
      tab("c", "side-chat", { title: "Chat" }),
    ];
    const wrapper = mountBar({ tabs, activeTabId: "a" });
    await nextTick();
    const tabEls = () => wrapper.findAll('[data-test="right-sidebar-tab"]');
    expect(tabEls().map((el) => el.attributes("tabindex"))).toEqual(["0", "-1", "-1"]);

    await tabEls()[0]!.trigger("keydown", { key: "ArrowRight" });
    await nextTick();
    expect(document.activeElement).toBe(tabEls()[1]!.element);
    expect(tabEls().map((el) => el.attributes("tabindex"))).toEqual(["-1", "0", "-1"]);

    await tabEls()[1]!.trigger("keydown", { key: "End" });
    await nextTick();
    expect(document.activeElement).toBe(tabEls()[2]!.element);
    await tabEls()[2]!.trigger("keydown", { key: "Home" });
    await nextTick();
    expect(document.activeElement).toBe(tabEls()[0]!.element);
    await tabEls()[0]!.trigger("keydown", { key: "ArrowLeft" });
    await nextTick();
    expect(document.activeElement).toBe(tabEls()[2]!.element);

    await tabEls()[2]!.trigger("keydown", { key: "Enter" });
    expect(wrapper.emitted("activate")?.[0]).toEqual(["c"]);
    await tabEls()[1]!.trigger("keydown", { key: " " });
    expect(wrapper.emitted("activate")?.[1]).toEqual(["b"]);
    wrapper.unmount();
  });

  it("moves focus to the right neighbor, then left neighbor, then add button after closing", async () => {
    const tabs = [
      tab("a", "file-browser", { title: "Files" }),
      tab("b", "terminal", { title: "Ship" }),
      tab("c", "side-chat", { title: "Chat" }),
    ];
    const wrapper = mountBar({ tabs, activeTabId: "b" });
    await nextTick();
    await wrapper.findAll('[data-test="right-sidebar-tab-close"]')[1]!.trigger("click");
    expect(wrapper.emitted("close")?.[0]).toEqual(["b"]);
    await wrapper.setProps({ tabs: [tabs[0], tabs[2]], activeTabId: "c" });
    await flushPromises();
    expect(document.activeElement).toBe(wrapper.findAll('[data-test="right-sidebar-tab"]')[1]!.element);

    await wrapper.findAll('[data-test="right-sidebar-tab-close"]')[1]!.trigger("click");
    await wrapper.setProps({ tabs: [tabs[0]], activeTabId: "a" });
    await flushPromises();
    expect(document.activeElement).toBe(wrapper.get('[data-test="right-sidebar-tab"]').element);

    await wrapper.get('[data-test="right-sidebar-tab-close"]').trigger("click");
    await wrapper.setProps({ tabs: [], activeTabId: null });
    await flushPromises();
    expect(document.activeElement).toBe(wrapper.get('[data-test="right-sidebar-add"]').element);
    wrapper.unmount();
  });

  it("closes the tab from the close button with Enter or Space instead of activating it", async () => {
    const wrapper = mountBar();
    await nextTick();
    const close = wrapper.get('[data-test="right-sidebar-tab-close"]');
    (close.element as HTMLElement).focus();
    await close.trigger("keydown", { key: "Enter" });
    expect(wrapper.emitted("close")?.[0]).toEqual(["m1-tab"]);
    expect(wrapper.emitted("activate")).toBeUndefined();
    await close.trigger("keydown", { key: " " });
    expect(wrapper.emitted("close")).toHaveLength(2);
    expect(wrapper.emitted("activate")).toBeUndefined();
    wrapper.unmount();
  });

  it("focuses the right neighbor, then left neighbor, then add after external active-tab removal", async () => {
    const tabs = [
      tab("a", "file-browser", { title: "Files" }),
      tab("b", "terminal", { title: "Ship" }),
      tab("c", "side-chat", { title: "Chat" }),
    ];
    const wrapper = mountBar({ tabs, activeTabId: "b" });
    await nextTick();
    const tabEls = () => wrapper.findAll('[data-test="right-sidebar-tab"]');
    (tabEls()[1]!.element as HTMLElement).focus();
    await wrapper.setProps({ tabs: [tabs[0], tabs[2]], activeTabId: "c" });
    await flushPromises();
    await nextTick();
    expect(document.activeElement).toBe(tabEls()[1]!.element);

    (tabEls()[1]!.element as HTMLElement).focus();
    await wrapper.setProps({ tabs: [tabs[0]], activeTabId: "a" });
    await flushPromises();
    await nextTick();
    expect(document.activeElement).toBe(tabEls()[0]!.element);

    (tabEls()[0]!.element as HTMLElement).focus();
    await wrapper.setProps({ tabs: [], activeTabId: null });
    await flushPromises();
    await nextTick();
    expect(document.activeElement).toBe(wrapper.get('[data-test="right-sidebar-add"]').element);
    wrapper.unmount();
  });

  it("focuses a neighboring tab when the active pane holding focus is removed externally", async () => {
    const tabs = [
      tab("a", "file-browser", { title: "Files" }),
      tab("b", "team-member", { title: "Ada", state: memberState() }),
    ];
    const wrapper = mount(RightSidebarShell, {
      attachTo: document.body,
      props: { tabs, activeTabId: "b", width: 420, maximized: false, locale: "en" },
      slots: { body: () => h("button", { "data-test": "pane-button" }, "Pane") },
    });
    await flushPromises();
    await nextTick();
    const panes = wrapper.findAll('[data-test="right-sidebar-pane"]');
    expect(panes).toHaveLength(2);
    const button = panes[1]!.get('[data-test="pane-button"]');
    (button.element as HTMLElement).focus();
    expect(document.activeElement).toBe(button.element);
    await wrapper.setProps({ tabs: [tabs[0]], activeTabId: "a" });
    await flushPromises();
    await nextTick();
    expect(document.activeElement).toBe(wrapper.get('[data-test="right-sidebar-tab"]').element);
    wrapper.unmount();
  });

  it("focuses a neighboring tab when the active tab disappears while focus is in the detach dialog layer", async () => {
    const tabs = [
      tab("a", "file-browser", { title: "Files" }),
      tab("b", "team-member", { title: "Ada", state: memberState() }),
    ];
    const layer = document.createElement("div");
    layer.className = "team-detach-layer";
    const dialogButton = document.createElement("button");
    layer.appendChild(dialogButton);
    document.body.appendChild(layer);
    dialogButton.focus();
    const wrapper = mountBar({ tabs, activeTabId: "b" });
    await nextTick();
    await wrapper.setProps({ tabs: [tabs[0]], activeTabId: "a" });
    await flushPromises();
    await nextTick();
    expect(document.activeElement).toBe(wrapper.get('[data-test="right-sidebar-tab"]').element);
    wrapper.unmount();
    layer.remove();
  });

  it("offers move left/right and close actions in the tab menu", async () => {
    const tabs = [
      tab("a", "file-browser", { title: "Files" }),
      tab("b", "terminal", { title: "Ship" }),
      tab("c", "side-chat", { title: "Chat" }),
    ];
    const wrapper = mountBar({ tabs, activeTabId: "b" });
    await wrapper.findAll('[data-test="right-sidebar-tab"]')[1]!.trigger("contextmenu", { clientX: 40, clientY: 12 });
    for (const id of ["move-left", "move-right", "close", "close-others", "close-all"]) {
      expect(wrapper.find(`[data-test="right-sidebar-menu-${id}"]`).exists()).toBe(true);
    }
    await wrapper.get('[data-test="right-sidebar-menu-move-right"]').trigger("click");
    expect(wrapper.emitted("reorder")?.[0]).toEqual([{ from: 1, to: 2 }]);
    expect(wrapper.find('[data-test="right-sidebar-tab-menu"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("groups the add menu into Members and Tools, offers hidden members and emits member actions", async () => {
    const wrapper = mountBar({
      members: [
        memberInfo({ memberThreadId: "m1", label: "Ada" }),
        memberInfo({ memberThreadId: "m2", label: "Lin", status: "idle" }),
      ],
      canCreateMember: false,
      createMemberReason: "No agent is configured",
    });
    await wrapper.get('[data-test="right-sidebar-add"]').trigger("click");
    const menu = wrapper.get('[data-test="right-sidebar-add-menu"]');
    expect(menu.find('[data-test="right-sidebar-add-group-members"]').exists()).toBe(true);
    expect(menu.find('[data-test="right-sidebar-add-group-tools"]').exists()).toBe(true);
    expect(menu.find('[data-test="right-sidebar-add-create-worker"]').exists()).toBe(true);
    expect(menu.find('[data-test="right-sidebar-add-pick-member"]').exists()).toBe(true);
    expect(menu.find('[data-test="right-sidebar-add-reopen-m2"]').exists()).toBe(true);
    expect(menu.find('[data-test="right-sidebar-add-reopen-m1"]').exists()).toBe(false);
    expect(menu.find('[data-test="right-sidebar-add-no-agents"]').text()).toContain("No agent is configured");
    expect(menu.find('[data-test="right-sidebar-add-team"]').exists()).toBe(false);
    expect(menu.find('[data-test="right-sidebar-add-split-thread"]').exists()).toBe(false);
    for (const kind of ["file-browser", "review", "terminal", "background-tasks", "side-chat"]) {
      expect(menu.find(`[data-test="right-sidebar-add-${kind}"]`).exists()).toBe(true);
    }
    expect(wrapper.get('[data-test="right-sidebar-add-create-worker"]').attributes("disabled")).toBeDefined();
    await wrapper.get('[data-test="right-sidebar-add-create-worker"]').trigger("click");
    expect(wrapper.emitted("create-worker")).toBeUndefined();

    await wrapper.setProps({ canCreateMember: true });
    await wrapper.get('[data-test="right-sidebar-add-create-worker"]').trigger("click");
    expect(wrapper.emitted("create-worker")).toHaveLength(1);

    await wrapper.get('[data-test="right-sidebar-add"]').trigger("click");
    await wrapper.get('[data-test="right-sidebar-add-pick-member"]').trigger("click");
    expect(wrapper.emitted("pick-member")).toHaveLength(1);

    await wrapper.get('[data-test="right-sidebar-add"]').trigger("click");
    await wrapper.get('[data-test="right-sidebar-add-reopen-m2"]').trigger("click");
    expect(wrapper.emitted("reopen-member")?.[0]?.[0]).toMatchObject({ memberThreadId: "m2", label: "Lin" });

    await wrapper.setProps({ canCreateMember: false });
    await wrapper.get('[data-test="right-sidebar-add"]').trigger("click");
    await wrapper.get('[data-test="right-sidebar-add-configure-agents"]').trigger("click");
    expect(wrapper.emitted("configure-agents")).toHaveLength(1);
    wrapper.unmount();
  });

  it("omits member actions from the add menu while no conversation is open", async () => {
    const wrapper = mountBar({ hasScope: false });
    await wrapper.get('[data-test="right-sidebar-add"]').trigger("click");
    const menu = wrapper.get('[data-test="right-sidebar-add-menu"]');
    expect(menu.find('[data-test="right-sidebar-add-group-members"]').exists()).toBe(false);
    expect(menu.find('[data-test="right-sidebar-add-create-worker"]').exists()).toBe(false);
    expect(menu.find('[data-test="right-sidebar-add-pick-member"]').exists()).toBe(false);
    expect(menu.find('[data-test="right-sidebar-add-terminal"]').exists()).toBe(true);
    wrapper.unmount();
  });
});

describe("team-member empty state and shell wiring", () => {
  it("shows the member-first empty state with no-agent reason and tool shortcuts", async () => {
    const wrapper = mount(EmptyState, {
      props: {
        kinds: listTabKinds(),
        locale: "en",
        canCreateMember: false,
        createMemberReason: "Install an agent first",
      },
    });
    expect(wrapper.get('[data-test="right-sidebar-empty-title"]').text()).toBe("Bring partners into this conversation");
    expect(wrapper.get('[data-test="right-sidebar-empty-create-worker"]').text()).toContain("New Worker");
    expect(wrapper.get('[data-test="right-sidebar-empty-create-worker"]').attributes("disabled")).toBeDefined();
    expect(wrapper.get('[data-test="right-sidebar-empty-pick-member"]').text()).toContain("Add an existing partner");
    expect(wrapper.get('[data-test="right-sidebar-empty-no-agents"]').text()).toContain("Install an agent first");
    await wrapper.get('[data-test="right-sidebar-empty-configure-agents"]').trigger("click");
    expect(wrapper.emitted("configure-agents")).toHaveLength(1);
    await wrapper.get('[data-test="right-sidebar-empty-pick-member"]').trigger("click");
    expect(wrapper.emitted("pick-member")).toHaveLength(1);
    await wrapper.get('[data-test="right-sidebar-empty-terminal"]').trigger("click");
    expect(wrapper.emitted("pick")?.[0]).toEqual(["terminal"]);
    wrapper.unmount();
  });

  it("hides member actions in the empty state when no scope is open", () => {
    const wrapper = mount(EmptyState, { props: { kinds: listTabKinds(), locale: "en", hasScope: false } });
    expect(wrapper.find('[data-test="right-sidebar-empty-members"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="right-sidebar-empty-terminal"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it("forwards member props and events through RightSidebarShell", async () => {
    const wrapper = mount(RightSidebarShell, {
      props: {
        tabs: [],
        activeTabId: null,
        width: 420,
        maximized: false,
        locale: "en",
        teamMembers: [memberInfo()],
        canCreateMember: false,
        createMemberReason: "No agent",
      },
    });
    await wrapper.get('[data-test="right-sidebar-empty-pick-member"]').trigger("click");
    expect(wrapper.emitted("pick-member")).toHaveLength(1);
    await wrapper.get('[data-test="right-sidebar-empty-configure-agents"]').trigger("click");
    expect(wrapper.emitted("configure-agents")).toHaveLength(1);
    wrapper.unmount();
  });
});

describe("team-member visual contract", () => {
  it("keeps regular surfaces shadow-free, uses semantic tokens and exposes the data-test contract", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const read = (path: string): string => readFileSync(resolve(process.cwd(), "src/thread/right-sidebar", path), "utf8");
    const sources = {
      tabBar: read("TabBar.vue"),
      addMenu: read("AddTabDropdown.vue"),
      empty: read("EmptyState.vue"),
      status: read("TeamMemberStatusIcon.vue"),
      member: read("tabs/TeamMemberTabBody.vue"),
      dialog: read("tabs/TeamMemberDetachDialog.vue"),
      picker: read("tabs/TeamPartnerPicker.vue"),
      receipt: read("tabs/TeamDispatchReceipt.vue"),
    };
    for (const source of [sources.empty, sources.status, sources.picker, sources.receipt]) {
      // UI-051: only the explicit none on the converged search focus may
      // carry the box-shadow property; no real shadow may ship.
      for (const line of source.split("\n").filter((l) => l.includes("box-shadow"))) {
        expect(line).toContain("box-shadow: none");
      }
    }
    for (const source of [sources.tabBar, sources.addMenu, sources.member, sources.dialog]) {
      // UI-039: the add menu floats and rides --shadow-pop; the other
      // right-sidebar surfaces stay on the press token or none.
      if (source !== sources.addMenu) expect(source).not.toMatch(/--shadow-(card|pop|dialog|btn|float)/);
      const shadowLines = source.split("\n").filter((line) => line.includes("box-shadow"));
      expect(shadowLines.length).toBeGreaterThan(0);
      // UI-023: the active tab capsule is explicitly shadow-free; every
      // other shadow line stays on the shared press token (add menu: pop).
      const allowed = source === sources.addMenu
        ? /var\(--shadow-pop\)|box-shadow: none;/
        : /var\(--shadow-press\)|box-shadow: none;/;
      for (const line of shadowLines) expect(line).toMatch(allowed);
    }
    const all = Object.values(sources).join("\n");
    for (const token of [
      "var(--surface)",
      "var(--raised)",
      "var(--hairline)",
      "var(--c-run)",
      "var(--c-warn)",
      "var(--c-danger-text)",
      "var(--c-fg-muted)",
    ]) {
      expect(all).toContain(token);
    }
    for (const id of [
      "right-sidebar-tab-bar",
      "right-sidebar-tab",
      "right-sidebar-tab-close",
      "right-sidebar-tab-member-avatar",
      "right-sidebar-tab-member-status",
      "right-sidebar-add",
      "right-sidebar-add-group-members",
      "right-sidebar-add-group-tools",
      "right-sidebar-add-create-worker",
      "right-sidebar-add-pick-member",
      "right-sidebar-add-reopen-",
      "right-sidebar-tab-menu",
      "right-sidebar-menu-move-left",
      "right-sidebar-menu-move-right",
      "right-sidebar-menu-close",
      "right-sidebar-menu-close-others",
      "right-sidebar-menu-close-all",
      "right-sidebar-empty-title",
      "right-sidebar-empty-create-worker",
      "right-sidebar-empty-pick-member",
      "right-sidebar-empty-no-agents",
      "right-sidebar-empty-configure-agents",
      "right-sidebar-empty-tools",
      "team-member-tab",
      "team-member-header",
      "team-member-avatar",
      "team-member-name",
      "team-member-status",
      "team-member-type",
      "team-member-open-main",
      "team-member-menu",
      "team-member-menu-list",
      "team-member-menu-stop",
      "team-member-menu-detach",
      "team-member-error",
      "team-member-unavailable",
      "team-member-pane",
      "team-member-detach-dialog",
      "team-member-detach-cancel",
      "team-member-detach-keep",
      "team-member-detach-stop",
      "team-member-detach-error",
      "team-partner-picker",
      "team-partner-title",
      "team-partner-close",
      "team-partner-search",
      "team-partner-error",
      "team-partner-loading",
      "team-partner-group-partners",
      "team-partner-group-sessions",
      "team-partner-option-",
      "team-partner-member-badge",
      "team-partner-option-status",
      "team-partner-empty",
      "team-dispatch-receipt",
      "team-dispatch-receipt-header",
      "team-dispatch-receipt-avatar",
      "team-dispatch-receipt-member",
      "team-dispatch-receipt-status",
      "team-dispatch-receipt-inspect",
      "team-dispatch-receipt-preview",
      "team-dispatch-receipt-summary",
      "team-dispatch-receipt-toggle-summary",
      "team-dispatch-receipt-error",
    ]) {
      expect(all).toContain(id);
    }
    expect(sources.tabBar).toContain("max-width: 9em");
    expect(sources.tabBar).toContain("width: 24px");
    expect(sources.tabBar).toContain("width: 44px");
    expect(sources.member).toContain("min-height: 40px");
    expect(sources.picker).toContain("min-height: 56px");
    expect(sources.receipt).toContain("min-height: 6rem");
    expect(sources.receipt).toContain("140ms");
    expect(sources.status).toContain("member-run-breathe");
    expect(sources.status).toContain("prefers-reduced-motion: reduce");
    expect(sources.dialog).toContain("rgb(var(--c-danger))");
    expect(getTabKind("team-member")?.category).toBe("member");
  });
});
