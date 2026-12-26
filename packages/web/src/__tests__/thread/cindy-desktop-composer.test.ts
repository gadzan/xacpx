import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import PermissionSelector from "../../components/PermissionSelector.vue";
import ThreadSwitchControl from "../../thread/ThreadSwitchControl.vue";
import ThreadPane from "../../thread/ThreadPane.vue";
import { createThreadEngine } from "../../thread/store";
import { pushModal } from "../../lib/mobile-back";
import { fakeClient, makeRuntimeStatus, makeThread } from "./helpers";

const mounted: VueWrapper[] = [];

afterEach(() => {
  while (mounted.length) mounted.pop()?.unmount();
  document.body.replaceChildren();
  window.innerWidth = 1280;
});

async function settle(): Promise<void> {
  await flushPromises();
  await nextTick();
}

describe("PermissionSelector (Cindy desktop parity)", () => {
  it("opens upward with all 5 modes, Chinese descriptions, keyboard nav, and emits selection", async () => {
    const wrapper = mount(PermissionSelector, {
      attachTo: document.body,
      props: { modelValue: "bypassPermissions", locale: "zh" },
    });
    mounted.push(wrapper);

    const trigger = wrapper.get('[data-test="composer-permission-trigger"]');
    expect(trigger.attributes("data-permission-mode")).toBe("bypassPermissions");
    await trigger.trigger("click");
    await settle();

    const menu = wrapper.get('[data-test="composer-permission-menu"]');
    const options = menu.findAll('[data-test="permission-option"]');
    expect(options).toHaveLength(5);
    expect(options.map((o) => o.attributes("data-permission-mode"))).toEqual([
      "default",
      "acceptEdits",
      "plan",
      "auto",
      "bypassPermissions",
    ]);
    expect(menu.text()).toContain("默认权限");
    expect(menu.text()).toContain("允许编辑");
    expect(menu.text()).toContain("计划模式");
    expect(menu.text()).toContain("完全访问");
    expect(options[4]!.attributes("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(options[4]!.element);

    // ArrowDown wraps back to first option ("default").
    await menu.get('[role="listbox"]').trigger("keydown", { key: "ArrowDown" });
    expect(document.activeElement).toBe(options[0]!.element);

    // Selecting "plan" emits update and closes the menu.
    await options[2]!.trigger("click");
    await settle();
    expect(wrapper.emitted("update:modelValue")).toEqual([["plan"]]);
    expect(wrapper.find('[data-test="composer-permission-menu"]').exists()).toBe(false);
    expect(document.activeElement).toBe(trigger.element);
  });

  it("respects topmost modalLayers for Escape and outside pointerdown", async () => {
    const wrapper = mount(PermissionSelector, {
      attachTo: document.body,
      props: { modelValue: "default", locale: "en" },
    });
    mounted.push(wrapper);

    await wrapper.get('[data-test="composer-permission-trigger"]').trigger("click");
    await settle();
    expect(wrapper.find('[data-test="composer-permission-menu"]').exists()).toBe(true);

    const releaseUpper = pushModal({ id: "upper-modal", close: vi.fn() });
    try {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
      document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      await settle();
      expect(wrapper.find('[data-test="composer-permission-menu"]').exists()).toBe(true);
    } finally {
      releaseUpper();
    }

    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    await settle();
    expect(wrapper.find('[data-test="composer-permission-menu"]').exists()).toBe(false);
  });

  it("opens a mobile bottom sheet below 1024px", async () => {
    window.innerWidth = 390;
    const wrapper = mount(PermissionSelector, {
      attachTo: document.body,
      props: { modelValue: "default", locale: "zh" },
    });
    mounted.push(wrapper);

    await wrapper.get('[data-test="composer-permission-trigger"]').trigger("click");
    await settle();
    expect(document.querySelector('[data-test="composer-permission-sheet"]')).not.toBeNull();
  });
});

describe("ThreadSwitchControl Cindy inline effort trigger", () => {
  it("renders localized Chinese effort after a dot separator and raw effort in English", () => {
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1", { online: true })] }),
    });
    const store = createThreadEngine(fake.client);
    const scope = { instanceId: "i1", threadId: "t1" };
    const thread = makeThread({ id: "t1", workspaceId: "w1", executionDriver: "codex" });

    const zhWrapper = mount(ThreadSwitchControl, {
      props: {
        store,
        scope,
        thread,
        agent: "codex",
        executionInstanceId: "i1",
        model: "google/gemini-4-neon",
        effort: "high",
        locale: "zh",
      },
    });
    mounted.push(zhWrapper);
    expect(zhWrapper.get('[data-test="thread-switch-trigger"]').text()).toContain("gemini-4-neon");
    expect(zhWrapper.get('[data-test="thread-switch-effort-badge"]').text()).toContain("高");

    const enWrapper = mount(ThreadSwitchControl, {
      props: {
        store,
        scope,
        thread,
        agent: "codex",
        executionInstanceId: "i1",
        model: "google/gemini-4-neon",
        effort: "high",
        locale: "en",
      },
    });
    mounted.push(enWrapper);
    expect(enWrapper.get('[data-test="thread-switch-effort-badge"]').text()).toContain("high");
  });
});

describe("ThreadPane Cindy desktop composer layout and footer", () => {
  it("persists permission mode via threads.update and renders workspace + circular usage ring in footer", async () => {
    const thread = makeThread({
      id: "t1",
      kind: "session",
      workspaceId: "ws-xacpx",
      executionDriver: "codex",
      revision: 3,
      settings: { existingFlag: true },
    });
    const updates: unknown[] = [];
    const fake = fakeClient({
      "threads.get": () => ({
        thread,
        members: [],
        turns: [],
        interactions: [],
        policy: null,
      }),
      "threads.timeline.get": () => ({
        events: [
          {
            id: "ev-usage",
            threadId: "t1",
            seq: 1,
            clearEpoch: 0,
            kind: "trace",
            actor: "runtime",
            createdAt: "2026-12-09T10:00:00Z",
            payload: { stream: { type: "prompt.usage", contextTokens: 16_000, contextWindow: 100_000 } },
          },
        ],
        hasMore: false,
        clearEpoch: 0,
        revision: 3,
      }),
      "workspaces.list": () => ({
        workspaces: [{ id: "ws-xacpx", name: "xacpx", cwd: "D:/project/xacpx", status: "active", revision: 1, createdAt: "2026-12-09T00:00:00Z", updatedAt: "2026-12-09T00:00:00Z" }],
      }),
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1", { online: true })] }),
      "threads.update": (input) => {
        updates.push(input);
        const body = input as { settings?: Record<string, unknown> };
        return {
          thread: { ...thread, revision: 4, settings: body.settings ?? thread.settings },
        };
      },
    });

    const store = createThreadEngine(fake.client);
    const scope = { instanceId: "i1", threadId: "t1" };
    await store.loadInstanceWorkspaces("i1");
    const wrapper = mount(ThreadPane, {
      attachTo: document.body,
      props: { scope, store, locale: "zh", autoLoad: true },
    });
    mounted.push(wrapper);
    await store.loadTimeline(scope);
    await settle();

    // Footer renders workspace chip on the left and SVG circular usage ring on the right.
    const footer = wrapper.get('[data-test="composer-footer"]');
    expect(footer.get('[data-test="composer-workspace-chip"]').text()).toContain("xacpx");
    const usageButton = footer.get('[data-test="thread-usage"]');
    expect(usageButton.find("svg.thread-pane-usage-ring").exists()).toBe(true);
    expect(usageButton.get('[data-test="thread-usage-percent"]').text()).toBe("16%");

    // Permission selector sits inside the composer leading area and persists via threads.update.
    await wrapper.get('[data-test="composer-permission-trigger"]').trigger("click");
    await settle();
    await wrapper.get('[data-test="permission-option"][data-permission-mode="acceptEdits"]').trigger("click");
    await settle();

    expect(updates).toEqual([
      {
        instanceId: "i1",
        threadId: "t1",
        expectedRevision: 3,
        settings: { existingFlag: true, permissionMode: "acceptEdits" },
      },
    ]);
    expect(wrapper.get('[data-test="composer-permission-trigger"]').attributes("data-permission-mode")).toBe("acceptEdits");
  });
});
