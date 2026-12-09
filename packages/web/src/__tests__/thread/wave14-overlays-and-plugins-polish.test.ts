import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PluginManifest } from "@ganglion/xacpx-relay-protocol";
import SubagentTraceDialog from "../../components/SubagentTraceDialog.vue";
import ThreadTraceDrawer from "../../thread/ThreadTraceDrawer.vue";
import PluginsPanel from "../../thread/PluginsPanel.vue";
import Tooltip from "../../components/Tooltip.vue";
import { PLUGIN_UI_HOST_KEY, type PluginUIHost } from "../../thread/plugin-ui";
import { createThreadEngine } from "../../thread/store";
import { modalLayers } from "../../lib/mobile-back";
import { fakeClient, makeThread, makeEvent } from "./helpers";
import type { ThreadTracePage } from "../../thread/store";

const HERE = dirname(fileURLToPath(import.meta.url));
const readSource = (file: string) => readFileSync(join(HERE, "../..", file), "utf8");
const scope = { instanceId: "i1", threadId: "t1" };
const wrappers: VueWrapper[] = [];

function track<T extends VueWrapper>(wrapper: T): T {
  wrappers.push(wrapper);
  return wrapper;
}

afterEach(() => {
  while (wrappers.length) wrappers.pop()?.unmount();
  modalLayers.value = [];
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function mountSubagent(
  handlers: Parameters<typeof fakeClient>[0],
  attachTo?: HTMLElement,
  locale = "en",
) {
  const fake = fakeClient(handlers);
  const store = createThreadEngine(fake.client);
  store.setRecentNamespace("relay:alice");
  const wrapper = mount(SubagentTraceDialog, {
    props: { open: true, store, scope, thread: makeThread({ id: "t1", kind: "group" }), turnId: "turn-1", locale },
    ...(attachTo ? { attachTo } : {}),
  });
  return { fake, wrapper: track(wrapper) };
}

function subagent(id: string, status: string, steps: Array<{ toolCallId: string }> = []) {
  return {
    toolCallId: id,
    title: id,
    status,
    depth: 1,
    steps: steps.map((step) => ({ ...step, isSubagent: false, toolName: "Read", kind: "read", status: "completed", summary: step.toolCallId })),
  };
}

describe("SubagentTraceDialog boundaries", () => {
  it("keeps pending and queued subagents in their own queued status instead of running", async () => {
    const { wrapper } = mountSubagent({
      "plugin.trace.subagents": () => ({
        subagents: [subagent("pending", "pending"), subagent("queued", "queued")],
        sessions: [],
      }),
    });
    await flushPromises();

    expect(wrapper.get('[data-test="subagent-trace-status"]').attributes("data-status")).toBe("queued");
    expect(wrapper.get('[data-test="subagent-trace-status"]').text()).toBe("Queued");
    expect(wrapper.find('[data-test="subagent-trace-filter-running"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="subagent-trace-filter-queued"]').text()).toContain("Queued");
    expect(wrapper.get('[data-test="subagent-trace-filter-queued"]').text()).toContain("2");

    await wrapper.get('[data-test="subagent-trace-filter-queued"]').trigger("click");
    expect(wrapper.findAll('[data-test="subagent-step-card"]')).toHaveLength(2);
  });

  it("uses the localized queued wording in Chinese", async () => {
    const { wrapper } = mountSubagent({
      "plugin.trace.subagents": () => ({ subagents: [subagent("queued", "queued")], sessions: [] }),
    }, undefined, "zh");
    await flushPromises();

    expect(wrapper.get('[data-test="subagent-trace-status"]').text()).toBe("排队中");
    expect(wrapper.get('[data-test="subagent-trace-filter-queued"]').text()).toContain("排队中");
  });

  it("pulls forward Tab focus back into the panel when focus drifted outside", async () => {
    const { wrapper } = mountSubagent({
      "plugin.trace.subagents": () => ({ subagents: [], sessions: [] }),
    }, document.body);
    await flushPromises();
    expect(document.activeElement?.getAttribute("data-test")).toBe("subagent-trace-close");

    const outside = document.createElement("button");
    outside.setAttribute("data-test", "outside");
    document.body.appendChild(outside);
    outside.focus();

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    await nextTick();
    expect(wrapper.get('[data-test="subagent-trace-panel"]').element.contains(document.activeElement)).toBe(true);
    expect(document.activeElement?.getAttribute("data-test")).toBe("subagent-trace-close");
    outside.remove();
  });

  it("keeps a manually expanded step open after the status filter remounts its card", async () => {
    const { wrapper } = mountSubagent({
      "plugin.trace.subagents": () => ({
        subagents: [
          subagent("running", "running", [{ toolCallId: "step-running" }]),
          subagent("done", "done", [{ toolCallId: "step-done" }]),
        ],
        sessions: [],
      }),
    });
    await flushPromises();

    const detailsFor = (id: string) => wrapper.get(`[data-test="subagent-step-${id}"]`).element.querySelector("details") as HTMLDetailsElement;
    const runningDetails = detailsFor("step-running");
    runningDetails.querySelector("summary")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    await nextTick();
    expect(runningDetails.open).toBe(true);

    await wrapper.get('[data-test="subagent-trace-filter-done"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="subagent-trace-filter-all"]').trigger("click");
    await flushPromises();
    await nextTick();
    expect(detailsFor("step-running").open).toBe(true);

    await wrapper.get('[data-test="subagent-trace-collapse"]').trigger("click");
    expect(detailsFor("step-running").open).toBe(false);
  });
});

function tracePage(): ThreadTracePage {
  return {
    events: [makeEvent("t1", 1, { kind: "trace", payload: { stream: { type: "prompt.segment", text: "hello" } } })],
    hasMore: false,
    recordingState: "complete",
  };
}

function mountThreadTrace() {
  const wrapper = mount(ThreadTraceDrawer, {
    props: { open: true, trace: tracePage(), kind: "session", locale: "en", title: "Long export title" },
    attachTo: document.body,
    global: { stubs: { ThreadTimeline: { template: '<div data-test="thread-timeline-stub" />' } } },
  });
  return track(wrapper);
}

describe("ThreadTraceDrawer modal and narrow header", () => {
  it("uses the shared modal layer for Escape and restores focus after closing", async () => {
    const opener = document.createElement("button");
    opener.setAttribute("data-test", "trace-opener");
    document.body.appendChild(opener);
    opener.focus();

    const wrapper = mountThreadTrace();
    await flushPromises();
    await nextTick();
    expect(document.activeElement?.getAttribute("data-test")).toBe("thread-trace-close");

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await flushPromises();
    expect(wrapper.emitted("close")).toHaveLength(1);

    await wrapper.setProps({ open: false });
    await nextTick();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it("keeps the top-layer ladder and has a narrow-header wrap plus a real reduced-motion rule", () => {
    const source = readSource("thread/ThreadTraceDrawer.vue");
    expect(source).toContain("useModalA11y");
    expect(source).toContain("z-index: 60");
    expect(source).toContain("@media (max-width: 360px)");
    expect(source).toContain("white-space: normal");
    expect(source).toContain("overflow-wrap: anywhere");
    expect(source).toContain("@media (prefers-reduced-motion: reduce)");
    expect(source).toContain(".thread-trace-close { transition: none; }");
    expect(source).not.toContain(".thread-trace, .thread-trace-error, .thread-trace-retry { transition: none; animation: none; }");
  });
});

function manifest(overrides: Partial<PluginManifest> = {}): PluginManifest {
  return {
    id: "acme",
    name: "Acme Review",
    version: "1.0.0",
    enabled: true,
    revision: 1,
    rpcs: [
      {
        name: "plugin.acme.config",
        input: { type: "object", properties: { mode: { type: "string", title: "Mode" } }, required: [] },
        output: { type: "object" },
      },
    ],
    ...overrides,
  };
}

function mountPlugins(plugins: PluginManifest[], refresh?: () => Promise<void>) {
  const fake = fakeClient({
    "plugins.list": () => ({ plugins }),
    "plugins.set": (input) => {
      const value = input as { pluginId: string; enabled: boolean };
      return { plugin: { ...plugins.find((plugin) => plugin.id === value.pluginId)!, enabled: value.enabled, revision: 2 } };
    },
    "settings.get": () => ({ value: { mode: "safe" } }),
    "settings.update": () => ({ revision: 2 }),
    "plugin.market.catalog": () => ({ plugins: [] }),
  });
  const store = createThreadEngine(fake.client);
  const host = refresh ? { refresh } as unknown as PluginUIHost : null;
  const wrapper = mount(PluginsPanel, {
    props: { store, instanceId: "i1" },
    ...(host ? { global: { provide: { [PLUGIN_UI_HOST_KEY]: host } } } : {}),
  });
  return { fake, wrapper: track(wrapper) };
}

describe("PluginsPanel save and search boundaries", () => {
  it("reports a host refresh failure separately while keeping the saved confirmation", async () => {
    const { fake, wrapper } = mountPlugins([manifest()], async () => { throw new Error("host reload failed"); });
    await flushPromises();
    await flushPromises();

    await wrapper.get("form").trigger("submit");
    await flushPromises();

    expect(fake.calls.find((call) => call.name === "plugins.set")?.input).toMatchObject({ pluginId: "acme" });
    expect(wrapper.find('[data-test="plugin-saved"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="plugin-row-error-acme"]').text()).toContain("host reload failed");
    expect(wrapper.find('[data-test="plugin-retry-acme"]').exists()).toBe(true);
  });

  it("resets IME composition on blur so a mid-composition focus loss does not freeze search", async () => {
    const { wrapper } = mountPlugins([
      manifest({ id: "acme", name: "Acme Review" }),
      manifest({ id: "beta", name: "Beta Notes" }),
    ]);
    await flushPromises();
    await flushPromises();

    const input = wrapper.get('[data-test="plugin-search"]');
    await input.trigger("compositionstart");
    await input.setValue("Beta");
    expect(wrapper.find('[data-test="plugin-card-acme"]').exists()).toBe(true);
    await input.trigger("blur");
    await nextTick();
    expect(wrapper.find('[data-test="plugin-card-acme"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="plugin-card-beta"]').exists()).toBe(true);
  });
});

function mountTooltip(text: string) {
  const wrapper = mount(Tooltip, {
    props: { text },
    slots: { default: '<button type="button" data-test="tip-trigger">?</button>' },
    attachTo: document.body,
  });
  return track(wrapper);
}

describe("Tooltip focus/Escape boundaries", () => {
  it("keeps a focused tooltip visible when the pointer leaves and closes it on focusout", async () => {
    const wrapper = mountTooltip("Focused hint");
    const trigger = wrapper.get('[data-test="tip-trigger"]');
    (trigger.element as HTMLElement).focus();
    await nextTick();
    expect(document.body.querySelector('[data-test="tooltip"]')).not.toBeNull();

    await wrapper.get('[data-test="tooltip-anchor"]').trigger("pointerleave", { pointerType: "mouse" });
    await nextTick();
    expect(document.body.querySelector('[data-test="tooltip"]')).not.toBeNull();

    (trigger.element as HTMLElement).blur();
    await nextTick();
    expect(document.body.querySelector('[data-test="tooltip"]')).toBeNull();
  });

  it("closes every visible tooltip with one Escape and does not strand a sibling", async () => {
    vi.useFakeTimers();
    const first = mountTooltip("First hint");
    const second = mountTooltip("Second hint");
    await first.get('[data-test="tooltip-anchor"]').trigger("pointerenter", { pointerType: "mouse" });
    await second.get('[data-test="tooltip-anchor"]').trigger("pointerenter", { pointerType: "mouse" });
    vi.advanceTimersByTime(300);
    await nextTick();
    expect(document.body.querySelectorAll('[data-test="tooltip"]')).toHaveLength(2);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await nextTick();
    expect(document.body.querySelectorAll('[data-test="tooltip"]')).toHaveLength(0);
  });
});
