import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { flushPromises, mount } from "@vue/test-utils";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse, compileStyle } from "@vue/compiler-sfc";

import UsageBody from "../../components/UsageBody.vue";
import TranscriptJumpLatest from "../../components/TranscriptJumpLatest.vue";
import TopicSwitcher from "../../components/TopicSwitcher.vue";
import PermissionSelector from "../../components/PermissionSelector.vue";
import ReasoningPanel from "../../components/ReasoningPanel.vue";
import PlanPanel from "../../components/PlanPanel.vue";
import ToolCallPanel from "../../components/ToolCallPanel.vue";
import ThreadComposer from "../../components/ThreadComposer.vue";
import { createThreadEngine } from "../../thread/store";
import { adapterFor } from "../../thread/kind-adapters";
import { fakeClient, makeThread } from "./helpers";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (name: string) => readFileSync(join(HERE, "../../components", name), "utf8");

const COMPONENTS: Array<{ name: string; source: string }> = [
  "ThreadComposer.vue",
  "TranscriptJumpLatest.vue",
  "UsageBody.vue",
  "ToastHost.vue",
  "ToolCallPanel.vue",
  "ReasoningPanel.vue",
  "PlanPanel.vue",
  "PermissionSelector.vue",
  "TopicSwitcher.vue",
  "FileTreeNode.vue",
  "GitChangesPanel.vue",
].map((name) => ({ name, source: read(name) }));

/** The compiled scoped CSS: what actually ships, not the source order. */
function compiledCss(source: string): string {
  const { descriptor } = parse(source);
  const style = descriptor.styles[0];
  if (!style) return "";
  return compileStyle({ source: style.content, filename: "x.vue", id: "data-v-test", scoped: true }).code;
}

beforeEach(() => { setActivePinia(createPinia()); });
afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("one micro-motion language across the eleven components", () => {
  it("leaves no legacy curve in any of the eleven files", () => {
    for (const { name, source } of COMPONENTS) {
      expect(source, name).not.toContain("cubic-bezier(0.2, 0.8, 0.2, 1)");
      expect(source, name).not.toMatch(/cubic-bezier\(\s*\.32,\s*\.72/);
      expect(source, name).not.toMatch(/transition:[^;]*\bease-out\b/);
    }
  });

  it("turns every fold and chevron on the same fast spring", () => {
    for (const name of ["ToolCallPanel.vue", "ReasoningPanel.vue", "PlanPanel.vue", "FileTreeNode.vue", "GitChangesPanel.vue", "PermissionSelector.vue", "TopicSwitcher.vue"]) {
      const source = COMPONENTS.find((component) => component.name === name)!.source;
      expect(source, name).toContain("var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1))");
    }
    for (const name of ["ToolCallPanel.vue", "ReasoningPanel.vue"]) {
      const source = COMPONENTS.find((component) => component.name === name)!.source;
      expect(source, name).toContain("var(--dur-base, 180ms)");
    }
  });

  it("answers a press on the micro duration without touching centred transforms", () => {
    expect(read("ThreadComposer.vue")).toContain(".thread-composer-icon-button:active:not(:disabled)");
    expect(read("PermissionSelector.vue")).toContain(".perm-trigger:active:not(:disabled)");
    expect(read("TopicSwitcher.vue")).toContain(".topic-switcher-trigger:active");
    expect(read("GitChangesPanel.vue")).toContain(".git-row-action:active:not(:disabled)");
    expect(read("ThreadComposer.vue")).not.toContain(".thread-composer-resize:active");
  });
});

describe("reduced motion really wins the cascade", () => {
  it("places the reduce block after every animation and breakpoint rule in the compiled CSS", () => {
    for (const { name, source } of COMPONENTS) {
      const css = compiledCss(source);
      if (!css) throw new Error(`${name} has no scoped style`);
      const reduce = css.lastIndexOf("prefers-reduced-motion: reduce");
      expect(reduce, `${name} must declare a reduce block`).toBeGreaterThan(-1);
      const tail = css.slice(reduce)
        .replace(/animation:\s*none\s*;/g, "")
        .replace(/transition:\s*none\s*;/g, "")
        .replace(/transition:\s*opacity[^;]*;/g, "")
        .replace(/will-change:\s*auto\s*;/g, "");
      expect(tail, `${name} tail`).not.toContain("animation:");
      expect(tail, `${name} tail`).not.toContain("transition:");
    }
  });

  it("keeps the guard last in the source too, after every max-width block", () => {
    for (const { name, source } of COMPONENTS) {
      const reduce = source.lastIndexOf("prefers-reduced-motion: reduce");
      const breakpoint = source.lastIndexOf("@media (max-width");
      const coarse = source.lastIndexOf("(pointer: coarse)");
      expect(reduce, name).toBeGreaterThan(-1);
      expect(reduce, `${name} vs max-width`).toBeGreaterThan(breakpoint);
      expect(reduce, `${name} vs pointer:coarse`).toBeGreaterThan(coarse);
    }
  });
});

describe("UsageBody keeps the meter on the compositor and its numbers still", () => {
  const usage = {
    inputTokens: 1200, outputTokens: 340, cachedReadTokens: 0, cachedWriteTokens: 0,
    thoughtTokens: 0, totalTokens: 1540, contextTokens: 1540, contextWindow: 20000,
    percent: 7.7,
  };

  it("carries no width animation and fixes the digits with tabular numbers", () => {
    const source = read("UsageBody.vue");
    expect(source).toContain("font-variant-numeric: tabular-nums");
    expect(source).not.toMatch(/transition:[^}]*\bwidth\b/);
    expect(source).toContain("transform-origin: left center");
  });

  it("renders the fill as a scaleX of the real percentage", async () => {
    const wrapper = mount(UsageBody, { props: { usage } });
    await flushPromises();
    const fill = wrapper.get(".usage-popover-meter-fill");
    expect(fill.attributes("style")).toContain("scaleX(0.077)");
    expect(wrapper.get('[data-test="usage-percent"]').text()).toContain("7.7%");
    wrapper.unmount();
  });
});

describe("TranscriptJumpLatest lifts and settles on the compositor", () => {
  it("marks the pill settling while the toast leaves and clears it after", async () => {
    const host = document.createElement("div");
    host.className = "global-toast-host";
    const toast = document.createElement("div");
    toast.className = "global-toast";
    host.append(toast);
    document.body.append(host);

    const wrapper = mount(TranscriptJumpLatest, { props: { visible: true, locale: "en" }, attachTo: document.body });
    await flushPromises();
    expect(wrapper.get('[data-test="jump-latest"]').classes()).not.toContain("is-settling");

    toast.remove();
    await vi.waitFor(() => expect(wrapper.get('[data-test="jump-latest"]').classes()).toContain("is-settling"));
    await vi.waitFor(() => expect(wrapper.get('[data-test="jump-latest"]').classes()).not.toContain("is-settling"));
    wrapper.unmount();
    host.remove();
  });

  it("never transitions bottom and keeps the lifted bottom as a one-off layout move", () => {
    const source = read("TranscriptJumpLatest.vue");
    expect(source).not.toContain("bottom 220ms");
    expect(source).not.toContain("transition: bottom");
    expect(source).toContain("bottom: calc(4.75rem");
    expect(source).toContain(".jump-latest.is-settling");
    expect(source).toContain("@keyframes jump-latest-settle");
    expect(source).toContain("transform: translateY(-4rem)");
    expect(source).toContain("animation: jump-latest-lift 220ms var(--ease);");
    expect(source).toContain("transform: translateY(4rem)");
    const liftIndex = source.indexOf("animation: jump-latest-lift 220ms var(--ease);");
    const reduceIndex = source.indexOf("body:has(.global-toast-host .global-toast) .jump-latest { animation: none; }");
    expect(reduceIndex).toBeGreaterThan(liftIndex);
  });
});

describe("PermissionSelector and TopicSwitcher menus still behave", () => {
  it("opinions: opens the permission menu and emits the choice", async () => {
    const wrapper = mount(PermissionSelector, {
      props: { modelValue: "default", locale: "en" },
      attachTo: document.body,
    });
    await wrapper.get('[data-test="composer-permission-trigger"]').trigger("click");
    await flushPromises();
    const menu = document.querySelector('[data-test="composer-permission-menu"]');
    expect(menu).not.toBeNull();
    expect(menu?.getAttribute("class")).toContain("perm-popover");

    const option = wrapper.findAll('[data-test="permission-option"]').find((node) => node.attributes("data-permission-mode") === "bypassPermissions");
    await option!.trigger("click");
    await flushPromises();
    expect(wrapper.emitted("update:modelValue")?.at(-1)).toEqual(["bypassPermissions"]);
    wrapper.unmount();
  });

  it("topics: opens the panel and reports the expanded trigger", async () => {
    const fake = fakeClient({});
    const store = createThreadEngine(fake.client);
    const scope = { instanceId: "i1", threadId: "t1" };
    const wrapper = mount(TopicSwitcher, {
      props: { store, scope, thread: makeThread({ id: "t1", title: "Parent conversation" }), locale: "en" },
      attachTo: document.body,
    });
    await wrapper.get('[data-test="topic-switcher-trigger"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="topic-switcher-trigger"]').attributes("aria-expanded")).toBe("true");
    expect(wrapper.find('[data-test="topic-switcher-panel"]').exists()).toBe(true);
    wrapper.unmount();
  });
});

describe("fold cards and the composer keep working", () => {
  it("reasoning: toggles its body on the shared fold", async () => {
    const wrapper = mount(ReasoningPanel, { props: { reasoning: "thinking out loud", status: "completed" } });
    expect(wrapper.find('[data-test="reasoning-body"]').exists()).toBe(false);
    await wrapper.get("button").trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="reasoning-body"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it("plan: marks the completed step with its status icon", async () => {
    const wrapper = mount(PlanPanel, {
      props: { entries: [{ content: "Ship it", status: "completed" }, { content: "Next", status: "pending" }] },
    });
    await flushPromises();
    expect(wrapper.find('[data-test="plan-status-completed"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it("tools: renders the step rows", async () => {
    const wrapper = mount(ToolCallPanel, {
      props: { steps: [{ toolCallId: "c1", title: "bash", kind: "execute", status: "success" }] },
    });
    await flushPromises();
    expect(wrapper.find(".work-chevron").exists()).toBe(true);
    wrapper.unmount();
  });

  it("composer: keeps the send and stop affordances through streaming", async () => {
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("session"), locale: "en" },
      attachTo: document.body,
    });
    await flushPromises();
    expect(wrapper.find('[data-test="thread-composer-send"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="thread-composer-send"]').find(".thread-composer-send-icon").exists()).toBe(true);
    wrapper.unmount();

    const streaming = mount(ThreadComposer, {
      props: { adapter: adapterFor("group"), streaming: true, locale: "en" },
      attachTo: document.body,
    });
    await flushPromises();
    expect(streaming.find('[data-test="thread-composer-stop"]').exists()).toBe(true);
    expect(streaming.find('[data-test="thread-composer-stop-all"]').exists()).toBe(true);
    streaming.unmount();
  });
});
