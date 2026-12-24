import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TransitionGroup, nextTick } from "vue";
import composerSource from "../../components/ThreadComposer.vue?raw";
import { flushPromises, mount } from "@vue/test-utils";
import WorkbenchShell from "../../thread/WorkbenchShell.vue";
import ThreadTimeline from "../../thread/ThreadTimeline.vue";
import ThreadPane from "../../thread/ThreadPane.vue";
import ThreadComposer from "../../components/ThreadComposer.vue";
import ToastHost from "../../components/ToastHost.vue";
import TeamDispatchReceipt from "../../thread/right-sidebar/tabs/TeamDispatchReceipt.vue";
import WindowTabStrip from "../../components/WindowTabStrip.vue";
import {
  addRightSidebarTab,
  resetRightSidebarStore,
  rightSidebarSession,
  setRightSidebarAccount,
} from "../../thread/right-sidebar";
import { createThreadEngine } from "../../thread/store";
import { PluginUIHost } from "../../thread/plugin-ui";
import { modalLayers } from "../../lib/mobile-back";
import { clearAllCenterTabs } from "../../lib/center-tabs";
import type { TeamDispatch, TeamMember } from "../../thread/team-client";
import { clearAllTeamWorkerDrafts } from "../../thread/team-role-storage";
import type { ThreadEvent } from "@ganglion/xacpx-relay-protocol";
import { createPinia, setActivePinia } from "pinia";
import { i18n } from "../../i18n";
import {
  deferred,
  fakeClient,
  makeEvent,
  makeRuntimeStatus,
  makeThread,
  makeWorkspace,
  officialPluginManifests,
} from "./helpers";

const STORAGE_KEY = "xacpx.rightSidebar.v1";
const NOW = "2026-12-04T00:00:00.000Z";
const LEAD_SCOPE = { instanceId: "i1", threadId: "lead-1" };

const MEMBER: TeamMember = {
  id: "tm-1",
  instanceId: "i1",
  leadThreadId: "lead-1",
  memberThreadId: "member-1",
  kind: "worker",
  label: "Ada",
  createdAt: NOW,
  updatedAt: NOW,
};

function makeDispatch(overrides: Partial<TeamDispatch> = {}): TeamDispatch {
  return {
    id: "dispatch-1",
    instanceId: "i1",
    leadThreadId: "lead-1",
    memberThreadId: "member-1",
    source: "user_mention",
    deliveryRequestId: "delivery-1",
    promptPreview: "inspect the diff",
    status: "running",
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function clearSidebarStorage(): void {
  for (const key of Object.keys(localStorage)) {
    if (key === STORAGE_KEY || key.startsWith(`${STORAGE_KEY}.`)) localStorage.removeItem(key);
  }
}

function baseHandlers(overrides: Record<string, (input: unknown) => unknown> = {}) {
  return {
    "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1")] }),
    "threads.list": () => ({
      items: [
        makeThread({ id: "lead-1", title: "Lead One" }),
        makeThread({ id: "lead-2", title: "Lead Two" }),
        makeThread({ id: "member-1", title: "Ada" }),
      ],
    }),
    "threads.get": (input: unknown) => {
      const { threadId } = input as { threadId: string };
      return { thread: makeThread({ id: threadId, title: threadId === "lead-1" ? "Lead One" : threadId === "lead-2" ? "Lead Two" : "Ada" }) };
    },
    "threads.timeline.get": () => ({ events: [], hasMore: false, clearEpoch: 0, revision: 1 }),
    "interactions.list": () => ({ interactions: [] }),
    "plugin.collab.list": () => ({ envelopes: [] }),
    "team.members.list": () => ({ members: [], dispatches: [] }),
    "team.dispatches.list": () => ({ dispatches: [] }),
    "team.members.dispatch": () => ({ dispatches: [makeDispatch()] }),
    "team.members.detach": () => ({ detached: true }),
    "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    "plugins.list": () => ({ plugins: officialPluginManifests() }),
    "runtime.models.get": () => ({ models: [], efforts: { available: ["low"], current: "low", known: true }, commands: {} }),
    "runtime.capabilities.get": () => ({ models: [], efforts: { available: ["low"], current: "low", known: true }, commands: {} }),
    "turns.queue.list": () => ({ items: [] }),
    ...overrides,
  };
}

async function mountShell(
  handlerOverrides: Record<string, (input: unknown) => unknown> = {},
  options: { panes?: Array<{ instanceId: string; threadId: string }>; width?: number } = {},
) {
  window.innerWidth = options.width ?? 1024;
  const fake = fakeClient(baseHandlers(handlerOverrides));
  const store = createThreadEngine(fake.client);
  for (const id of ["lead-1", "lead-2", "member-1"]) {
    store.ensurePane({ instanceId: "i1", threadId: id }).thread = makeThread({ id, title: id === "lead-1" ? "Lead One" : id === "lead-2" ? "Lead Two" : "Ada" });
  }
  const wrapper = mount(WorkbenchShell, {
    props: {
      store,
      initialPanes: options.panes ?? [LEAD_SCOPE],
      autoLoad: false,
    },
    attachTo: document.body,
  });
  await flushPromises();
  await flushPromises();
  return { fake, store, wrapper };
}

async function waitForFocus(predicate: (active: Element | null) => boolean, timeoutMs = 2_000): Promise<Element | null> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    await flushPromises();
    if (predicate(document.activeElement)) return document.activeElement;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  return document.activeElement;
}

beforeEach(() => {
  setActivePinia(createPinia());
  clearSidebarStorage();
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith("xacpx.team.") || key.includes("xacpx.thread.draft:")) localStorage.removeItem(key);
  }
  clearAllTeamWorkerDrafts();
  resetRightSidebarStore();
  clearAllCenterTabs();
  modalLayers.value = [];
  window.innerWidth = 1024;
  document.body.innerHTML = "";
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
  i18n.global.locale.value = "en";
});

afterEach(() => {
  clearSidebarStorage();
  resetRightSidebarStore();
  clearAllCenterTabs();
  modalLayers.value = [];
  window.innerWidth = 1024;
  document.body.innerHTML = "";
  i18n.global.locale.value = "en";
  vi.restoreAllMocks();
});

describe("transparent team rework regressions", () => {
  it("degrades missing or truncated dispatch ids in the timeline and receipt without throwing", async () => {
    const events: ThreadEvent[] = [
      makeEvent("lead-1", 1, {
        payload: {
          text: "@Ada inspect the diff",
          role: "user",
          metadata: { teamDispatchIds: ["missing-dispatch", "dispatch-1", ""] },
        } as never,
      }),
    ];
    const wrapper = mount(ThreadTimeline, {
      props: {
        events,
        kind: "session",
        locale: "en",
        teamMembers: [MEMBER],
        teamDispatches: [makeDispatch()],
      },
    });
    await flushPromises();
    expect(wrapper.findAll('[data-test="team-dispatch-receipt"]')).toHaveLength(2);
    expect(wrapper.findAll('[data-test="team-dispatch-receipt-unavailable"]')).toHaveLength(1);
    expect(wrapper.get('[data-test="team-dispatch-receipt-unavailable"]').text()).toBe("Dispatch details are unavailable.");
    wrapper.unmount();

    const direct = mount(TeamDispatchReceipt, {
      props: { dispatch: null, locale: "en" },
    });
    expect(direct.get('[data-test="team-dispatch-receipt-unavailable"]').text()).toBe("Dispatch details are unavailable.");
    direct.unmount();
  });

  it("emits the returned dispatch immediately and keeps the draft blocked when @member dispatch carries attachments", async () => {
    const dispatch = makeDispatch();
    const fake = fakeClient(baseHandlers({
      "team.members.dispatch": () => ({ dispatches: [dispatch] }),
    }));
    const store = createThreadEngine(fake.client);
    const scope = LEAD_SCOPE;
    store.ensurePane(scope).thread = makeThread({ id: "lead-1", title: "Lead One" });
    const wrapper = mount(ThreadPane, {
      props: {
        scope,
        store,
        autoLoad: false,
        locale: "en",
        teamLead: true,
        teamMembers: [MEMBER],
      },
      attachTo: document.body,
    });
    await flushPromises();
    const composer = wrapper.findComponent(ThreadComposer);
    composer.vm.$emit("send", { text: "@Ada inspect the diff" });
    await flushPromises();
    expect(wrapper.emitted("team-dispatched")?.[0]).toEqual([[dispatch]]);
    expect(fake.calls.find((call) => call.name === "team.members.dispatch")?.input).toMatchObject({
      memberThreadIds: ["member-1"],
      text: "inspect the diff",
    });
    expect(fake.calls.some((call) => call.name === "threads.timeline.get")).toBe(true);

    const attachment = {
      id: "att-1",
      filename: "notes.txt",
      mimeType: "text/plain",
      sizeBytes: 5,
      size: 5,
      kind: "file" as const,
    };
    const before = fake.calls.filter((call) => call.name === "team.members.dispatch").length;
    composer.vm.$emit("send", { text: "@Ada inspect with file", attachments: [attachment] });
    await flushPromises();
    expect(fake.calls.filter((call) => call.name === "team.members.dispatch")).toHaveLength(before);
    expect(wrapper.get('[data-test="thread-pane-error"]').text()).toContain("Remove attachments");
    wrapper.unmount();
  });

  it("never persists team-host tabs and drops stale team-host tabs during hydrate", async () => {
    const key = `${STORAGE_KEY}.v2.local`;
    localStorage.setItem(key, JSON.stringify({
      version: 2,
      width: 420,
      sessions: {
        "i1:lead-1": {
          tabs: [
            { id: "host-1", kind: "team-host", title: "Host", state: {} },
            {
              id: "member-tab",
              kind: "team-member",
              title: "Ada",
              state: {
                leadThreadId: "lead-1",
                memberThreadId: "member-1",
                instanceId: "i1",
                kind: "worker",
                label: "Ada",
              },
            },
          ],
          activeTabId: "host-1",
          open: true,
          width: 420,
          maximized: false,
        },
      },
    }));
    setRightSidebarAccount("local");
    const session = rightSidebarSession("i1:lead-1");
    expect(session.tabs.map((tab) => tab.kind)).toEqual(["team-member"]);
    expect(session.activeTabId).toBe("member-tab");
    const rewritten = JSON.parse(localStorage.getItem(key)!) as {
      sessions: Record<string, { tabs: Array<{ kind: string }> }>;
    };
    expect(rewritten.sessions["i1:lead-1"]?.tabs.map((tab) => tab.kind)).toEqual(["team-member"]);

    addRightSidebarTab("i1:lead-1", "team-host", { title: "Host", state: { leadThreadId: "lead-1", instanceId: "i1", label: "Lead One" } });
    const afterHost = JSON.parse(localStorage.getItem(key)!) as {
      sessions: Record<string, { tabs: Array<{ kind: string }> }>;
    };
    expect(afterHost.sessions["i1:lead-1"]?.tabs.some((tab) => tab.kind === "team-host")).toBe(false);
  });

  it("exits mainSwap when switching or closing desktop windows and restores the member tab", async () => {
    const { wrapper } = await mountShell({
      "team.members.list": () => ({ members: [MEMBER], dispatches: [] }),
    }, { panes: [LEAD_SCOPE, { instanceId: "i1", threadId: "member-1" }] });
    await wrapper.get('[data-test="workbench-team-toggle"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="team-member-open-main"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="right-sidebar-team-host"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="right-sidebar-team-member"]').exists()).toBe(false);

    // Inspecting the member already swapped into the main pane locates that pane
    // instead of opening a second member tab or dropping the host return affordance.
    wrapper.get('[data-test="right-sidebar-team-host"]').findComponent(ThreadPane).vm.$emit("inspect-team-dispatch", makeDispatch());
    await flushPromises();
    expect(rightSidebarSession("i1:lead-1").tabs.some((tab) => tab.kind === "team-host")).toBe(true);
    expect(rightSidebarSession("i1:lead-1").tabs.some((tab) => tab.kind === "team-member")).toBe(false);
    expect(document.activeElement).toBe(wrapper.get('[data-test="workbench-pane-0"] [data-test="thread-composer-text"]').element);

    // Simulate selecting the other desktop window tab.
    const strip = wrapper.findComponent(WindowTabStrip);
    strip.vm.$emit("select", "i1:member-1");
    await flushPromises();
    expect(wrapper.find('[data-test="right-sidebar-team-host"]').exists()).toBe(false);
    expect(rightSidebarSession("i1:lead-1").tabs.some((tab) => tab.kind === "team-host")).toBe(false);
    expect(rightSidebarSession("i1:lead-1").tabs.some((tab) => tab.kind === "team-member")).toBe(true);

    strip.vm.$emit("select", "i1:lead-1");
    await flushPromises();
    await wrapper.get('[data-test="team-member-open-main"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="right-sidebar-team-host"]').exists()).toBe(true);
    // Closing the other window also exits mainSwap before removing that window.
    strip.vm.$emit("close", "i1:member-1");
    await flushPromises();
    expect(wrapper.find('[data-test="right-sidebar-team-host"]').exists()).toBe(false);
    expect(rightSidebarSession("i1:lead-1").tabs.some((tab) => tab.kind === "team-host")).toBe(false);
    expect(rightSidebarSession("i1:lead-1").tabs.some((tab) => tab.kind === "team-member")).toBe(true);
    wrapper.unmount();
  });

  it("resolves cross-session team notifications against the target Lead before opening the member", async () => {
    const otherMember: TeamMember = {
      ...MEMBER,
      id: "tm-2",
      leadThreadId: "lead-2",
      memberThreadId: "member-2",
      label: "Grace",
    };
    const pending = deferred<{ members: TeamMember[]; dispatches: TeamDispatch[] }>();
    const { fake, wrapper } = await mountShell({
      "team.members.list": (input) => {
        const leadThreadId = (input as { leadThreadId: string }).leadThreadId;
        if (leadThreadId === "lead-2") return pending.promise;
        return { members: [MEMBER], dispatches: [] };
      },
    }, { width: 390 });
    const toast = wrapper.findComponent(ToastHost);
    toast.vm.$emit("open-team", {
      scope: { instanceId: "i1", threadId: "lead-2" },
      memberThreadId: "member-2",
      target: "member",
    });
    await flushPromises();
    expect(fake.calls.some((call) => call.name === "team.members.list"
      && (call.input as { leadThreadId: string }).leadThreadId === "lead-2")).toBe(true);
    // Old Lead data is cleared while the target Lead's members are still loading.
    expect(document.querySelector('[data-test="mobile-team-layer"]')).toBeNull();
    pending.resolve({ members: [otherMember], dispatches: [] });
    await flushPromises();
    await flushPromises();
    const layer = document.querySelector<HTMLElement>('[data-test="mobile-team-layer"]');
    expect(layer).not.toBeNull();
    expect(layer!.querySelector('[data-test="mobile-team-title"]')?.textContent).toContain("Grace");
    expect(layer!.textContent).not.toContain("Ada");
    wrapper.unmount();
  });

  it("clears the previous Lead's team on context switch and failure, and never shows old members as loading resolves", async () => {
    const pending = deferred<{ members: TeamMember[]; dispatches: TeamDispatch[] }>();
    const { wrapper } = await mountShell({
      "team.members.list": (input) => {
        const leadThreadId = (input as { leadThreadId: string }).leadThreadId;
        if (leadThreadId === "lead-2") return pending.promise;
        return { members: [MEMBER], dispatches: [makeDispatch()] };
      },
    });
    await wrapper.get('[data-test="workbench-team-toggle"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="right-sidebar-team-member"]').text()).toContain("Ada");
    // Switch to another Lead while its list request is still pending.
    await wrapper.get('[data-test="thread-row-lead-2"] .thread-row-main').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="right-sidebar-team-member"]').exists()).toBe(false);
    pending.reject(new Error("team list failed"));
    await flushPromises();
    await flushPromises();
    expect(wrapper.find('[data-test="right-sidebar-team-member"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="team-member-name"]').exists()).toBe(false);
    expect(rightSidebarSession("i1:lead-2").tabs.some((tab) => tab.kind === "team-member")).toBe(false);
    wrapper.unmount();
  });

  it("suppresses duplicate member toasts and hides ordinary toasts during the mobile member layer", async () => {
    const fake = fakeClient(baseHandlers());
    const store = createThreadEngine(fake.client);
    const host = new PluginUIHost({
      store,
      safeMode: false,
      getState: () => ({ safeMode: false, activeScope: null, activeView: null, locale: "en", theme: "dark" }),
    });
    const wrapper = mount(ToastHost, {
      props: {
        store,
        host,
        locale: "en",
        activeScope: null,
        activeTeamMemberIds: ["member-1"],
        teamMemberThreadIds: ["member-1", "member-2"],
      },
      attachTo: document.body,
    });
    await flushPromises();
    const settled = (threadId: string, seq: number) => ({
      type: "thread.event" as const,
      instanceId: "i1",
      threadId,
      seq,
      event: {
        id: `event-${threadId}-${seq}`,
        threadId,
        seq,
        kind: "lifecycle",
        payload: { action: "turn.settled", turnTerminal: true, turnStatus: "completed" },
        turnId: `turn-${threadId}`,
        createdAt: NOW,
      },
    });
    fake.emit(settled("member-1", 1) as never);
    fake.emit(settled("member-2", 1) as never);
    await nextTick();
    expect(host.toasts.value).toHaveLength(0);

    fake.emit({
      type: "thread.event",
      instanceId: "i1",
      threadId: "member-1",
      seq: 2,
      event: {
        id: "event-member-1-2",
        threadId: "member-1",
        seq: 2,
        kind: "lifecycle",
        payload: {
          action: "team.dispatch.updated",
          dispatch: makeDispatch({ status: "completed" }),
        },
        createdAt: NOW,
      },
    } as never);
    await nextTick();
    expect(host.toasts.value).toHaveLength(0);

    fake.emit(settled("lead-1", 5) as never);
    await nextTick();
    expect(host.toasts.value).toHaveLength(1);
    await wrapper.setProps({ hideTeamToasts: true });
    await nextTick();
    expect(wrapper.find('[data-test="global-toast-host"]').exists()).toBe(false);
    wrapper.unmount();
    host.dispose();
  });

  it("wires the mobile member layer into modalLayers, closes on Escape, and contains Tab focus", async () => {
    const { wrapper } = await mountShell({
      "team.members.list": () => ({ members: [MEMBER], dispatches: [] }),
    }, { width: 390 });
    await wrapper.get('[data-test="mobile-team-open"]').trigger("click");
    await flushPromises();
    const layer = document.querySelector<HTMLElement>('[data-test="mobile-team-layer"]');
    expect(layer).not.toBeNull();
    expect(modalLayers.value.some((entry) => entry.id === "mobile-team-layer")).toBe(true);
    const first = Array.from(layer!.querySelectorAll<HTMLButtonElement>("button")).find((button) => !button.disabled);
    expect(first).toBeTruthy();
    first!.focus();
    const tab = new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true });
    window.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(true);
    expect(layer!.contains(document.activeElement)).toBe(true);

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await flushPromises();
    expect(document.querySelector('[data-test="mobile-team-layer"]')).toBeNull();
    expect(modalLayers.value.some((entry) => entry.id === "mobile-team-layer")).toBe(false);
    wrapper.unmount();
  });
  it("keeps dispatch receipts after a member is detached", async () => {
    let members: TeamMember[] = [MEMBER];
    const dispatch = makeDispatch({ status: "completed" });
    const { store, wrapper } = await mountShell({
      "team.members.list": () => ({ members: [...members], dispatches: [dispatch] }),
      "team.members.detach": () => {
        members = [];
        return { detached: true };
      },
    });
    const pane = store.ensurePane(LEAD_SCOPE);
    pane.events = [makeEvent("lead-1", 1, {
      payload: {
        text: "@Ada inspect the diff",
        role: "user",
        metadata: { teamDispatchIds: [dispatch.id] },
      } as never,
    })];
    await nextTick();
    await wrapper.get('[data-test="workbench-team-toggle"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="workbench-pane-0"]').find('[data-test="team-dispatch-receipt"]').exists()).toBe(true);
    const memberTab = wrapper.get('[data-test="right-sidebar-team-member"]');
    await memberTab.get('[data-test="team-member-menu"]').trigger("click");
    await memberTab.get('[data-test="team-member-menu-detach"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(rightSidebarSession("i1:lead-1").tabs.some((tab) => tab.kind === "team-member")).toBe(false);
    const receipt = wrapper.find('[data-test="workbench-pane-0"] [data-test="team-dispatch-receipt"]');
    expect(receipt.exists()).toBe(true);
    expect(receipt.text()).toContain("inspect the diff");
    wrapper.unmount();
  });


  it("keeps the composer grid and action row strictly within the container width", () => {
    expect(composerSource).toMatch(/\.thread-composer-inner\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
    expect(composerSource).toMatch(/\.thread-composer-inner\s*\{[^}]*min-width:\s*0/);
    expect(composerSource).toMatch(/\.thread-composer-surface\s*\{[^}]*max-width:\s*100%/);
    expect(composerSource).toMatch(/\.thread-composer-actions\s*\{[^}]*min-width:\s*0[^}]*max-width:\s*100%/s);
  });

  it("focuses the new worker composer after empty-state creation on desktop and mobile", async () => {
    for (const width of [1440, 390]) {
      let created: TeamMember | null = null;
      const { wrapper } = await mountShell({
        "team.members.list": () => ({ members: created ? [created] : [], dispatches: [] }),
        "team.members.create": () => {
          created = {
            ...MEMBER,
            id: "tm-new",
            memberThreadId: "member-new",
            label: "New Worker",
          };
          return { member: created, thread: makeThread({ id: "member-new", title: "New Worker" }) };
        },
      }, { width, panes: [LEAD_SCOPE] });
      if (width === 390) {
        await wrapper.get('[data-test="mobile-team-open"]').trigger("click");
        await flushPromises();
        document.querySelector<HTMLElement>('[data-test="mobile-team-create-worker"]')!.click();
      } else {
        await wrapper.get('[data-test="workbench-team-toggle"]').trigger("click");
        await flushPromises();
        await wrapper.get('[data-test="right-sidebar-empty-create-worker"]').trigger("click");
      }
      await flushPromises();
      await flushPromises();
      document.querySelector<HTMLElement>('[data-test="new-worker-create"]')!.click();
      const focused = await waitForFocus((active) => active?.getAttribute("data-test") === "thread-composer-text");
      expect(focused?.getAttribute("data-test")).toBe("thread-composer-text");
      if (width === 390) {
        expect(focused?.closest('[data-test="mobile-team-layer"]')).not.toBeNull();
      } else {
        expect(focused?.closest('[data-test="right-sidebar-team-member"]')).not.toBeNull();
      }
      wrapper.unmount();
      document.body.innerHTML = "";
    }
  });

  it("opens the New Worker panel from the empty state and + menu, and closes it without losing focus", async () => {
    const { wrapper, fake } = await mountShell({
      "remote.agents.list": () => ({ agents: [{ name: "codex", driver: "codex", configured: true }] }),
      "team.templates.list": () => ({ roles: [], presets: [] }),
      "team.members.create": () => ({
        member: { ...MEMBER, id: "tm-new", memberThreadId: "member-new", label: "Developer" },
        thread: makeThread({ id: "member-new", title: "Developer" }),
      }),
    });
    await wrapper.get('[data-test="workbench-team-toggle"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="right-sidebar-empty-create-worker"]').trigger("click");
    await flushPromises();
    expect(document.querySelector('[data-test="new-worker-panel"]')).not.toBeNull();
    expect(fake.calls.some((call) => call.name === "team.templates.list")).toBe(true);
    expect(document.activeElement?.getAttribute("data-test")).toBe("new-worker-task");
    const close = document.querySelector<HTMLButtonElement>('[data-test="new-worker-close"]')!;
    close.click();
    await flushPromises();
    expect(document.querySelector('[data-test="new-worker-panel"]')).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.getAttribute("data-test")).toBe("right-sidebar-empty-create-worker");

    const add = wrapper.get('[data-test="right-sidebar-add"]');
    await add.trigger("click");
    await wrapper.get('[data-test="right-sidebar-add-presets"]').trigger("click");
    await flushPromises();
    expect(document.querySelector('[data-test="team-preset-panel"]')).not.toBeNull();
    expect(document.querySelector('[data-test="team-preset-card-delivery-team"]')).not.toBeNull();
    wrapper.unmount();
    document.body.innerHTML = "";
  });

  it("does not let a stale member list overwrite members upserted during preset apply", async () => {
    let current: TeamMember[] = [];
    let delayLists = false;
    const pendingLists: Array<{ resolve: () => void }> = [];
    const { wrapper } = await mountShell({
      "team.members.list": () => {
        const snapshot = [...current];
        if (!delayLists) return { members: snapshot, dispatches: [] };
        const gate = deferred<void>();
        pendingLists.push({ resolve: () => gate.resolve() });
        return gate.promise.then(() => ({ members: snapshot, dispatches: [] }));
      },
      "team.members.create": (input: unknown) => {
        const body = input as Record<string, unknown>;
        const index = current.length + 1;
        const member: TeamMember = {
          ...MEMBER,
          id: `tm-${index}`,
          memberThreadId: `member-${index}`,
          label: String(body.label ?? `Worker ${index}`),
          ...(typeof body.roleTemplateId === "string" ? { roleTemplateId: body.roleTemplateId } : {}),
          ...(typeof body.roleName === "string" ? { roleName: body.roleName } : {}),
          ...(typeof body.readOnly === "boolean" ? { readOnly: body.readOnly } : {}),
        };
        current = [...current, member];
        return { member, thread: makeThread({ id: member.memberThreadId, title: member.label }) };
      },
      "team.templates.list": () => ({ roles: [], presets: [] }),
    });
    await wrapper.get('[data-test="workbench-team-toggle"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="right-sidebar-add"]').trigger("click");
    await wrapper.get('[data-test="right-sidebar-add-presets"]').trigger("click");
    await flushPromises();
    expect(document.querySelector('[data-test="team-preset-panel"]')).not.toBeNull();

    delayLists = true;
    document.querySelector<HTMLButtonElement>('[data-test="team-preset-create"]')!.click();
    await flushPromises();
    await flushPromises();
    expect(current).toHaveLength(3);
    expect(pendingLists.length).toBeGreaterThanOrEqual(3);

    // Resolve newest first, then the stale older snapshots last: they must not clobber the newer list.
    delayLists = false;
    for (let index = pendingLists.length - 1; index >= 0; index -= 1) {
      pendingLists[index]!.resolve();
      await flushPromises();
    }
    expect(wrapper.get('[data-test="workbench-team-toggle"]').attributes("aria-label")).toContain("3 members");
    const done = document.querySelector<HTMLButtonElement>('[data-test="team-preset-done"]');
    expect(done).not.toBeNull();
    done!.click();
    await flushPromises();
    expect(wrapper.get('[data-test="workbench-team-toggle"]').attributes("aria-label")).toContain("3 members");
    wrapper.unmount();
    document.body.innerHTML = "";
  });

  it("shows the save-team entry only with a role-bearing Worker and saves the team preset", async () => {
    const roleMember: TeamMember = {
      ...MEMBER,
      roleTemplateId: "developer",
      roleName: "Developer",
      readOnly: false,
    };
    const { wrapper, fake } = await mountShell({
      "team.members.list": () => ({ members: [roleMember], dispatches: [] }),
      "team.templates.list": () => ({ roles: [], presets: [] }),
      "team.templates.mutate": (input: unknown) => ({ preset: { id: "p-new", name: (input as { name: string }).name, description: "", slots: [] } }),
    });
    await wrapper.get('[data-test="workbench-team-toggle"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="right-sidebar-add"]').trigger("click");
    expect(document.querySelector('[data-test="right-sidebar-add-save-preset"]')).not.toBeNull();
    await wrapper.get('[data-test="right-sidebar-add-save-preset"]').trigger("click");
    await flushPromises();
    expect(document.querySelector('[data-test="team-save-panel"]')).not.toBeNull();
    expect(document.querySelector('[data-test="team-save-name"]')).toBeTruthy();
    const nameInput = document.querySelector<HTMLInputElement>('[data-test="team-save-name"]')!;
    expect(nameInput.value).toBe("Developer");
    document.querySelector<HTMLButtonElement>('[data-test="team-save-submit"]')!.click();
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "team.templates.mutate")?.input).toMatchObject({
      kind: "preset",
      name: "Developer",
    });
    wrapper.unmount();
    document.body.innerHTML = "";
  });

  it("shows role metadata and opens the read-only role dialog from the member menu, returning focus to the trigger", async () => {
    const roleMember: TeamMember = {
      ...MEMBER,
      roleTemplateId: "reviewer",
      roleName: "Reviewer",
      readOnly: true,
    };
    const { wrapper } = await mountShell({
      "team.members.list": () => ({ members: [roleMember], dispatches: [] }),
      "team.templates.list": () => ({ roles: [], presets: [] }),
    });
    await wrapper.get('[data-test="workbench-team-toggle"]').trigger("click");
    await flushPromises();
    const memberTab = wrapper.get('[data-test="right-sidebar-team-member"]');
    expect(memberTab.get('[data-test="team-member-type"]').text()).toBe("Reviewer");
    expect(memberTab.get('[data-test="team-member-readonly"]').text()).toBe("Read-only");
    const trigger = memberTab.get('[data-test="team-member-menu"]');
    const triggerEl = trigger.element as HTMLButtonElement;
    await trigger.trigger("click");
    await memberTab.get('[data-test="team-member-menu-role"]').trigger("click");
    await flushPromises();
    const dialog = document.querySelector<HTMLElement>('[data-test="team-member-role-info-dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog!.querySelector('[data-test="team-member-role-info-role"]')?.textContent).toBe("Reviewer");
    expect(document.querySelector('[data-test="team-member-role-info-close"]')).toBe(document.activeElement);
    document.querySelector<HTMLButtonElement>('[data-test="team-member-role-info-close"]')!.click();
    await flushPromises();
    expect(document.querySelector('[data-test="team-member-role-info-dialog"]')).toBeNull();
    expect(document.activeElement).toBe(triggerEl);
    wrapper.unmount();
    document.body.innerHTML = "";
  });

  it("restores a failed initial task into the new member composer and surfaces the error", async () => {
    let createdMember: TeamMember | null = null;
    const { wrapper } = await mountShell({
      "remote.agents.list": () => ({ agents: [{ name: "codex", driver: "codex", configured: true }] }),
      "team.templates.list": () => ({ roles: [], presets: [] }),
      "team.members.list": () => ({ members: createdMember ? [createdMember] : [], dispatches: [] }),
      "team.members.create": () => {
        createdMember = { ...MEMBER, id: "tm-new", memberThreadId: "member-new", label: "Developer" };
        return {
          member: createdMember,
          thread: makeThread({ id: "member-new", title: "Developer" }),
        };
      },
      "turns.send": () => { throw new Error("send offline"); },
    });
    await wrapper.get('[data-test="workbench-team-toggle"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="right-sidebar-empty-create-worker"]').trigger("click");
    await flushPromises();
    const task = document.querySelector<HTMLTextAreaElement>('[data-test="new-worker-task"]')!;
    task.value = "Ship the fix";
    task.dispatchEvent(new Event("input", { bubbles: true }));
    await nextTick();
    document.querySelector<HTMLButtonElement>('[data-test="new-worker-create"]')!.click();
    await flushPromises();
    await flushPromises();
    const focused = await waitForFocus((active) => active?.getAttribute("data-test") === "thread-composer-text");
    expect(focused).not.toBeNull();
    const composer = document.querySelector<HTMLTextAreaElement>('[data-test="right-sidebar-team-member"] [data-test="thread-composer-text"]');
    expect(composer?.value).toBe("Ship the fix");
    expect(document.body.textContent).toContain("Worker created, but the first task failed to send");
    wrapper.unmount();
    document.body.innerHTML = "";
  });

  it("shows role metadata and the role dialog in the mobile member list, and returns focus to row actions", async () => {
    const roleMember: TeamMember = {
      ...MEMBER,
      roleTemplateId: "reviewer",
      roleName: "Reviewer",
      readOnly: true,
    };
    const { wrapper } = await mountShell({
      "team.members.list": () => ({ members: [roleMember], dispatches: [] }),
      "team.templates.list": () => ({ roles: [], presets: [] }),
    }, { width: 390 });
    await wrapper.get('[data-test="mobile-team-open"]').trigger("click");
    await flushPromises();
    document.querySelector<HTMLButtonElement>('[data-test="mobile-team-title"]')!.click();
    await flushPromises();
    const row = document.querySelector<HTMLElement>('[data-test="mobile-team-list-row"]')!;
    expect(row.textContent).toContain("Idle · Reviewer · Read-only");
    document.querySelector<HTMLButtonElement>('[data-test="mobile-team-add"]')!.click();
    await nextTick();
    expect(document.querySelector('[data-test="mobile-team-presets"]')).not.toBeNull();
    expect(document.querySelector('[data-test="mobile-team-save-preset"]')).not.toBeNull();
    const moreEl = document.querySelector<HTMLButtonElement>('[data-test="mobile-team-list-row-more"]')!;
    moreEl.click();
    await nextTick();
    document.querySelector<HTMLButtonElement>('[data-test="mobile-team-list-role-info"]')!.click();
    await flushPromises();
    expect(document.querySelector('[data-test="team-member-role-info-dialog"]')).not.toBeNull();
    expect(document.querySelector('[data-test="team-member-role-info-role"]')?.textContent).toBe("Reviewer");
    expect(document.querySelector('[data-test="team-member-role-info-boundary"]')?.textContent).toContain("not OS-level read-only");
    document.querySelector<HTMLButtonElement>('[data-test="team-member-role-info-close"]')!.click();
    await flushPromises();
    expect(document.activeElement).toBe(moreEl);
    wrapper.unmount();
    document.body.innerHTML = "";
  });

  it("suppresses host-marked team member turns and interactions without relying on local Lead membership", async () => {
    const fake = fakeClient(baseHandlers());
    const store = createThreadEngine(fake.client);
    const host = new PluginUIHost({
      store,
      safeMode: false,
      getState: () => ({ safeMode: false, activeScope: null, activeView: null, locale: "en", theme: "dark" }),
    });
    const wrapper = mount(ToastHost, {
      props: { store, host, locale: "en", activeScope: null },
      attachTo: document.body,
    });
    await flushPromises();
    fake.emit({
      type: "thread.event",
      instanceId: "i1",
      threadId: "cross-lead-member",
      seq: 1,
      event: {
        id: "event-cross-1",
        threadId: "cross-lead-member",
        seq: 1,
        kind: "lifecycle",
        payload: { action: "turn.settled", turnTerminal: true, turnStatus: "completed", teamMember: true },
        turnId: "turn-cross",
        createdAt: NOW,
      },
    } as never);
    fake.emit({
      type: "interaction.updated",
      interaction: {
        id: "interaction-cross",
        instanceId: "i1",
        threadId: "cross-lead-member",
        kind: "permission",
        status: "open",
        prompt: "Allow?",
        teamMember: true,
        createdAt: NOW,
      },
    } as never);
    await nextTick();
    expect(host.toasts.value).toHaveLength(0);

    fake.emit({
      type: "interaction.updated",
      interaction: {
        id: "interaction-ordinary",
        instanceId: "i1",
        threadId: "ordinary-thread",
        kind: "permission",
        status: "open",
        prompt: "Allow?",
        createdAt: NOW,
      },
    } as never);
    await nextTick();
    expect(host.toasts.value).toHaveLength(1);
    wrapper.unmount();
    host.dispose();
  });

  it("disables ordinary toast leave transitions while the mobile member layer is open", async () => {
    const fake = fakeClient(baseHandlers());
    const store = createThreadEngine(fake.client);
    const host = new PluginUIHost({
      store,
      safeMode: false,
      getState: () => ({ safeMode: false, activeScope: null, activeView: null, locale: "en", theme: "dark" }),
    });
    const wrapper = mount(ToastHost, {
      props: { store, host, locale: "en", activeScope: null },
      attachTo: document.body,
    });
    await flushPromises();
    host.toast("ordinary toast", { tone: "success", duration: 6_000 });
    await nextTick();
    expect(document.querySelector('[data-test="global-toast-host"]')).not.toBeNull();
    await wrapper.setProps({ hideTeamToasts: true });
    await nextTick();
    expect(wrapper.findComponent(TransitionGroup).props("css")).toBe(false);
    expect(document.querySelectorAll('[data-test="global-toast"]')).toHaveLength(0);
    await wrapper.setProps({ hideTeamToasts: false });
    await nextTick();
    expect(wrapper.findComponent(TransitionGroup).props("css")).toBe(true);
    expect(document.querySelectorAll('[data-test="global-toast"]')).toHaveLength(1);
    wrapper.unmount();
    host.dispose();
  });

  it("restores focus to the mobile member menu trigger after detach cancel and Escape", async () => {
    const { store, wrapper } = await mountShell({
      "team.members.list": () => ({ members: [MEMBER, { ...MEMBER, id: "tm-2", memberThreadId: "member-2", label: "Vio" }], dispatches: [] }),
      "threads.timeline.get": (input) => {
        const { threadId } = input as { threadId: string };
        const events = ["member-1", "member-2"].includes(threadId)
          ? [makeEvent(threadId, 1, { kind: "lifecycle", turnId: `turn-${threadId}`, payload: { action: "turn.started" } } as never)]
          : [];
        return { events, hasMore: false, clearEpoch: 0, revision: 1, nextSeq: events.length };
      },
    }, { width: 390 });
    store.data.activeTurns["i1:member-1"] = {
      scope: { instanceId: "i1", threadId: "member-1" },
      turnId: "turn-1",
      state: "running",
    } as never;
    await wrapper.get('[data-test="mobile-team-open"]').trigger("click");
    await flushPromises();
    document.querySelector<HTMLElement>('[data-test="mobile-team-more"]')!.click();
    await nextTick();
    document.querySelector<HTMLElement>('[data-test="mobile-team-menu"] [data-test="mobile-team-detach"]')!.click();
    await flushPromises();
    expect(document.querySelector('[data-test="team-member-detach-dialog"]')).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await flushPromises();
    expect(document.querySelector('[data-test="team-member-detach-dialog"]')).toBeNull();
    expect(document.activeElement?.getAttribute("data-test")).toBe("mobile-team-more");

    document.querySelector<HTMLElement>('[data-test="mobile-team-more"]')!.click();
    await nextTick();
    document.querySelector<HTMLElement>('[data-test="mobile-team-menu"] [data-test="mobile-team-detach"]')!.click();
    await flushPromises();
    document.querySelector<HTMLButtonElement>('[data-test="team-member-detach-cancel"]')!.click();
    await flushPromises();
    expect(document.querySelector('[data-test="team-member-detach-dialog"]')).toBeNull();
    expect(document.activeElement?.getAttribute("data-test")).toBe("mobile-team-more");
    wrapper.unmount();
  });

  it("visits and renders the remaining member after detaching the active mobile member", async () => {
    let members: TeamMember[] = [MEMBER, { ...MEMBER, id: "tm-2", memberThreadId: "member-2", label: "Vio" }];
    const { store, wrapper } = await mountShell({
      "team.members.list": () => ({ members: [...members], dispatches: [] }),
      "threads.timeline.get": (input) => {
        const { threadId } = input as { threadId: string };
        const events = ["member-1", "member-2"].includes(threadId)
          ? [makeEvent(threadId, 1, { kind: "lifecycle", turnId: `turn-${threadId}`, payload: { action: "turn.started" } } as never)]
          : [];
        return { events, hasMore: false, clearEpoch: 0, revision: 1, nextSeq: events.length };
      },
      "team.members.detach": (input) => {
        const id = (input as { memberThreadId: string }).memberThreadId;
        members = members.filter((member) => member.memberThreadId !== id);
        return { detached: true };
      },
    }, { width: 390 });
    for (const memberThreadId of ["member-1", "member-2"]) {
      store.data.activeTurns[`i1:${memberThreadId}`] = {
        scope: { instanceId: "i1", threadId: memberThreadId },
        turnId: `turn-${memberThreadId}`,
        state: "running",
      } as never;
    }
    await wrapper.get('[data-test="mobile-team-open"]').trigger("click");
    await flushPromises();
    const before = Array.from(document.querySelectorAll<HTMLElement>('[data-test="mobile-team-pane"]'))
      .find((pane) => pane.style.display !== "none")?.dataset.memberId;
    expect(before).toBeTruthy();
    const remaining = before === "member-1" ? "member-2" : "member-1";
    document.querySelector<HTMLElement>('[data-test="mobile-team-more"]')!.click();
    await nextTick();
    document.querySelector<HTMLElement>('[data-test="mobile-team-menu"] [data-test="mobile-team-detach"]')!.click();
    await flushPromises();
    document.querySelector<HTMLButtonElement>('[data-test="team-member-detach-keep"]')!.click();
    await flushPromises();
    await flushPromises();
    expect(document.querySelector('[data-test="mobile-team-title"]')?.textContent).toContain(remaining === "member-2" ? "Vio" : "Ada");
    const panes = Array.from(document.querySelectorAll<HTMLElement>('[data-test="mobile-team-pane"]'))
      .filter((pane) => pane.style.display !== "none");
    expect(panes.map((pane) => pane.dataset.memberId)).toEqual([remaining]);
    expect(document.querySelectorAll('[data-test="mobile-team-layer"] [data-test="thread-composer-text"]')).toHaveLength(1);
    wrapper.unmount();
  });

  it("shows one partner picker title in the desktop sheet and mobile picker, and Escape returns", async () => {
    for (const width of [1440, 390]) {
      const { wrapper } = await mountShell({
        "team.members.list": () => ({ members: [], dispatches: [] }),
      }, { width });
      if (width === 390) {
        await wrapper.get('[data-test="mobile-team-open"]').trigger("click");
        await flushPromises();
        document.querySelector<HTMLButtonElement>('[data-test="mobile-team-empty"] [data-test="mobile-team-pick-member"]')!.click();
      } else {
        await wrapper.get('[data-test="workbench-team-toggle"]').trigger("click");
        await flushPromises();
        await wrapper.get('[data-test="right-sidebar-empty-pick-member"]').trigger("click");
      }
      await flushPromises();
      await flushPromises();
      expect(document.querySelectorAll('[data-test="team-partner-picker"]')).toHaveLength(1);
      expect(document.querySelectorAll('[data-test="team-partner-title"]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-test="team-partner-close"]')).toHaveLength(0);
      if (width === 390) {
        const barTitle = document.querySelector<HTMLElement>('[data-test="mobile-team-layer"] .mobile-team-bar-title');
        expect(barTitle?.textContent).toBe("Add an existing partner");
        expect(document.querySelector('[data-test="mobile-team-back"]')).not.toBeNull();
      } else {
        const sheetTitle = document.querySelector<HTMLElement>('[data-test="team-partner-picker-sheet"] .mobile-sheet-header h2');
        expect(sheetTitle?.textContent).toBe("Add an existing partner");
        expect(document.querySelectorAll('[data-test="team-partner-picker-sheet"] [data-test="sheet-close"]')).toHaveLength(1);
      }
      const search = document.querySelector<HTMLInputElement>('[data-test="team-partner-search"]')!;
      search.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      await flushPromises();
      await flushPromises();
      if (width === 390) {
        expect(document.querySelector('[data-test="team-partner-picker"]')).toBeNull();
        expect(document.querySelector('[data-test="mobile-team-list"]')).not.toBeNull();
        expect(document.activeElement?.getAttribute("data-test")).toBe("mobile-team-back");
      } else {
        expect(document.querySelector('[data-test="team-partner-picker"]')).toBeNull();
        expect(document.querySelector('[data-test="team-partner-picker-sheet"]')).toBeNull();
      }
      wrapper.unmount();
      document.body.innerHTML = "";
    }
  });

  it("hides the duplicate mobile add footer in the empty state and focuses back when opening an existing member", async () => {
    const empty = await mountShell({ "team.members.list": () => ({ members: [], dispatches: [] }) }, { width: 390 });
    await empty.wrapper.get('[data-test="mobile-team-open"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(document.querySelector('[data-test="mobile-team-empty"]')).not.toBeNull();
    expect(document.querySelector('[data-test="mobile-team-add"]')).toBeNull();
    expect(document.querySelector('.mobile-team-list-footer')).toBeNull();
    expect(document.activeElement?.getAttribute("data-test")).toBe("mobile-team-back");
    empty.wrapper.unmount();
    document.body.innerHTML = "";

    const populated = await mountShell({ "team.members.list": () => ({ members: [MEMBER], dispatches: [] }) }, { width: 390 });
    await populated.wrapper.get('[data-test="mobile-team-open"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(document.activeElement?.getAttribute("data-test")).toBe("mobile-team-back");
    const titleButton = document.querySelector<HTMLButtonElement>('[data-test="mobile-team-title"]');
    expect(titleButton).not.toBeNull();
    titleButton!.click();
    await flushPromises();
    expect(document.querySelector('.mobile-team-list-footer')).not.toBeNull();
    expect(document.querySelector('[data-test="mobile-team-add"]')).not.toBeNull();
    populated.wrapper.unmount();
    document.body.innerHTML = "";
  });

  it("restores the role snapshot on undo and adopts the server-returned member", async () => {
    const roleMember: TeamMember = {
      ...MEMBER,
      roleTemplateId: "reviewer",
      roleName: "Reviewer",
      readOnly: true,
    };
    const restoredMember: TeamMember = {
      ...roleMember,
      roleName: "Senior Reviewer",
      readOnly: true,
    };
    let members: TeamMember[] = [roleMember];
    const attachInputs: Array<Record<string, unknown>> = [];
    const { wrapper } = await mountShell({
      "team.members.list": () => ({ members: [...members], dispatches: [] }),
      "team.members.detach": () => { members = []; return { detached: true }; },
      "team.members.attach": (input) => {
        attachInputs.push(input as Record<string, unknown>);
        members = [restoredMember];
        return { member: restoredMember, alreadyMember: false };
      },
    });
    await wrapper.get('[data-test="workbench-team-toggle"]').trigger("click");
    await flushPromises();
    const mp = wrapper.get('[data-test="right-sidebar-team-member"]');
    await mp.get('[data-test="team-member-menu"]').trigger("click");
    await mp.get('[data-test="team-member-menu-detach"]').trigger("click");
    await flushPromises();
    await flushPromises();
    const action = document.querySelector<HTMLButtonElement>('[data-test="global-toast-host"] [data-test="global-toast-action"]');
    expect(action).not.toBeNull();
    action!.click();
    await flushPromises();
    await flushPromises();
    await waitForFocus((active) => active?.getAttribute("data-test") === "right-sidebar-tab"
      && active?.getAttribute("aria-selected") === "true");
    expect(attachInputs[0]).toMatchObject({
      memberThreadId: "member-1",
      roleTemplateId: "reviewer",
      roleName: "Reviewer",
      readOnly: true,
    });
    expect(attachInputs[0]).not.toHaveProperty("rolePrompt");
    expect(document.querySelector('[data-test="team-member-type"]')?.textContent).toBe("Senior Reviewer");
    expect(document.querySelector('[data-test="team-member-readonly"]')).not.toBeNull();
    wrapper.unmount();
    document.body.innerHTML = "";
  });

  it("returns to Lead with a working undo after detaching the last mobile member", async () => {
    let members: TeamMember[] = [MEMBER];
    const { store, wrapper } = await mountShell({
      "team.members.list": () => ({ members: [...members], dispatches: [] }),
      "threads.timeline.get": (input) => {
        const { threadId } = input as { threadId: string };
        const events = threadId === "member-1"
          ? [makeEvent(threadId, 1, { kind: "lifecycle", turnId: "turn-member-1", payload: { action: "turn.started" } } as never)]
          : [];
        return { events, hasMore: false, clearEpoch: 0, revision: 1, nextSeq: events.length };
      },
      "team.members.detach": () => { members = []; return { detached: true }; },
      "team.members.attach": () => { members = [MEMBER]; return { member: MEMBER, alreadyMember: false }; },
    }, { width: 390 });
    await wrapper.get('[data-test="mobile-team-open"]').trigger("click");
    await flushPromises();
    await flushPromises();
    store.data.activeTurns["i1:member-1"] = {
      scope: { instanceId: "i1", threadId: "member-1" },
      turnId: "turn-1",
      state: "running",
    } as never;
    await nextTick();
    document.querySelector<HTMLElement>('[data-test="mobile-team-more"]')!.click();
    await nextTick();
    document.querySelector<HTMLElement>('[data-test="mobile-team-menu"] [data-test="mobile-team-detach"]')!.click();
    await flushPromises();
    expect(document.querySelector('[data-test="team-member-detach-dialog"]')).not.toBeNull();
    document.querySelector<HTMLButtonElement>('[data-test="team-member-detach-keep"]')!.click();
    await flushPromises();
    await flushPromises();
    expect(document.querySelector('[data-test="mobile-team-layer"]')).toBeNull();
    const toast = document.querySelector<HTMLElement>('[data-test="global-toast-host"] [data-test="global-toast"]');
    expect(toast?.textContent).toContain("Ada");
    expect(toast?.textContent).toContain("Undo");
    const undo = document.querySelector<HTMLButtonElement>('[data-test="global-toast-host"] [data-test="global-toast-action"]');
    expect(undo).not.toBeNull();
    expect(document.activeElement?.getAttribute("data-test")).toBe("mobile-team-open");
    undo!.click();
    await flushPromises();
    await flushPromises();
    expect(document.querySelector('[data-test="mobile-team-layer"]')).not.toBeNull();
    expect(document.querySelector('[data-test="mobile-team-title"]')?.textContent).toContain("Ada");
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.getAttribute("data-test")).toBe("mobile-team-back");
    wrapper.unmount();
    document.body.innerHTML = "";
  });

  it("lands focus on a real right-sidebar control after closing or detaching the last member, and returns to the restored tab on undo", async () => {
    const closed = await mountShell({ "team.members.list": () => ({ members: [MEMBER], dispatches: [] }) });
    await closed.wrapper.get('[data-test="workbench-team-toggle"]').trigger("click");
    await flushPromises();
    await closed.wrapper.get('[data-test="right-sidebar-tab-close"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.getAttribute("data-test")).toBe("right-sidebar-add");
    expect(document.querySelector('[data-test="right-sidebar-empty"]')).not.toBeNull();
    expect(rightSidebarSession("i1:lead-1").open).toBe(true);
    closed.wrapper.unmount();
    document.body.innerHTML = "";

    let members: TeamMember[] = [MEMBER];
    const detached = await mountShell({
      "team.members.list": () => ({ members: [...members], dispatches: [] }),
      "team.members.detach": () => { members = []; return { detached: true }; },
      "team.members.attach": () => { members = [MEMBER]; return { member: MEMBER, alreadyMember: false }; },
    });
    await detached.wrapper.get('[data-test="workbench-team-toggle"]').trigger("click");
    await flushPromises();
    const mp = detached.wrapper.get('[data-test="right-sidebar-team-member"]');
    await mp.get('[data-test="team-member-menu"]').trigger("click");
    await mp.get('[data-test="team-member-menu-detach"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.getAttribute("data-test")).toBe("right-sidebar-add");
    expect(document.querySelector('[data-test="right-sidebar-empty"]')).not.toBeNull();
    const action = document.querySelector<HTMLButtonElement>('[data-test="global-toast-host"] [data-test="global-toast-action"]');
    expect(action).not.toBeNull();
    action!.click();
    await flushPromises();
    await flushPromises();
    const restored = await waitForFocus((active) => active?.getAttribute("data-test") === "right-sidebar-tab"
      && active?.getAttribute("aria-selected") === "true");
    expect(restored?.textContent).toContain("Ada");
    expect(document.activeElement).not.toBe(document.body);
    detached.wrapper.unmount();
    document.body.innerHTML = "";
  });

  it("moves focus to a real control after confirming a desktop running-member detach with no other members", async () => {
    let members: TeamMember[] = [MEMBER];
    const { store, wrapper } = await mountShell({
      "team.members.list": () => ({ members: [...members], dispatches: [] }),
      "threads.timeline.get": (input) => {
        const { threadId } = input as { threadId: string };
        const events = threadId === "member-1"
          ? [makeEvent(threadId, 1, { kind: "lifecycle", turnId: "turn-member-1", payload: { action: "turn.started" } } as never)]
          : [];
        return { events, hasMore: false, clearEpoch: 0, revision: 1, nextSeq: events.length };
      },
      "team.members.detach": () => { members = []; return { detached: true }; },
    });
    await wrapper.get('[data-test="workbench-team-toggle"]').trigger("click");
    await flushPromises();
    store.data.activeTurns["i1:member-1"] = {
      scope: { instanceId: "i1", threadId: "member-1" },
      turnId: "turn-1",
      state: "running",
    } as never;
    await nextTick();
    const mp = wrapper.get('[data-test="right-sidebar-team-member"]');
    await mp.get('[data-test="team-member-menu"]').trigger("click");
    await mp.get('[data-test="team-member-menu-detach"]').trigger("click");
    await flushPromises();
    expect(document.querySelector('[data-test="team-member-detach-dialog"]')).not.toBeNull();
    document.querySelector<HTMLButtonElement>('[data-test="team-member-detach-keep"]')!.click();
    await flushPromises();
    await flushPromises();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.getAttribute("data-test")).toBe("right-sidebar-add");
    expect(document.querySelector('[data-test="right-sidebar-empty"]')).not.toBeNull();
    wrapper.unmount();
    document.body.innerHTML = "";
  });
});
