import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { ref } from "vue";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PluginManifest, ThreadEvent } from "@ganglion/xacpx-relay-protocol";
import PluginsPanel from "../../thread/PluginsPanel.vue";
import PluginTimelineCard from "../../components/PluginTimelineCard.vue";
import { createThreadEngine } from "../../thread/store";
import type { PluginUIHost, TimelineCardContext, TimelineCardMatch } from "../../thread/plugin-ui";
import { fakeClient, deferred } from "./helpers";

const HERE = dirname(fileURLToPath(import.meta.url));
const readComponent = (name: string) => readFileSync(join(HERE, "../../components", name), "utf8");
const readPanel = readFileSync(join(HERE, "../../thread/PluginsPanel.vue"), "utf8");
const select = (id: string) => `[data-test="${id}"]`;

afterEach(() => {
  vi.unstubAllGlobals();
});

function manifest(overrides: Partial<PluginManifest> & { loadError?: string } = {}): PluginManifest {
  const base: PluginManifest = {
    id: "acme",
    name: "Acme Review",
    version: "1.2.0",
    enabled: true,
    revision: 1,
    rpcs: [
      {
        name: "plugin.acme.config",
        input: {
          type: "object",
          properties: {
            mode: { type: "string", title: "Mode", enum: ["fast", "safe"] },
            labels: { type: "object", title: "Labels" },
          },
          required: ["mode"],
        },
        output: { type: "object" },
      },
      { name: "plugin.acme.review.run", input: { type: "object" }, output: { type: "object" } },
    ],
  };
  return { ...base, ...overrides };
}

function setupPanel(
  plugins: PluginManifest[],
  overrides: Record<string, (input: unknown) => unknown> = {},
) {
  const fake = fakeClient({
    "plugins.list": () => ({ plugins }),
    "plugin.market.catalog": () => ({ plugins: [] }),
    "settings.get": () => ({ value: { mode: "safe", labels: { team: "core" } } }),
    "settings.update": () => ({ revision: 2 }),
    "plugins.set": (input) => {
      const value = input as { pluginId: string; enabled: boolean; config?: unknown };
      const current = plugins.find((plugin) => plugin.id === value.pluginId)!;
      return { plugin: { ...current, enabled: value.enabled, revision: 2 } };
    },
    "plugin.market.reload": () => ({ plugin: plugins[0] }),
    "plugin.market.uninstall": () => ({ ok: true }),
    ...overrides,
  });
  return { fake, store: createThreadEngine(fake.client) };
}

async function mountPanel(plugins: PluginManifest[], overrides: Record<string, (input: unknown) => unknown> = {}) {
  const { fake, store } = setupPanel(plugins, overrides);
  const wrapper = mount(PluginsPanel, { props: { store, instanceId: "i1" } });
  await flushPromises();
  await flushPromises();
  return { wrapper, fake, store };
}

describe("PluginsPanel Cindy-grade overview", () => {
  it("groups enabled, disabled and failed plugins with live filter counts", async () => {
    const { wrapper } = await mountPanel([
      manifest({ id: "acme", name: "Acme Review" }),
      manifest({ id: "beta", name: "Beta Notes", enabled: false }),
      manifest({ id: "gamma", name: "Gamma Broken", loadError: "Cannot load entry point" }),
      manifest({ id: "plugin-router", name: "Router" }),
    ]);

    expect(wrapper.get(select("plugin-filter-all")).text()).toContain("4");
    expect(wrapper.get(select("plugin-filter-enabled")).text()).toContain("2");
    expect(wrapper.get(select("plugin-filter-disabled")).text()).toContain("1");
    expect(wrapper.get(select("plugin-filter-error")).text()).toContain("1");
    expect(wrapper.get(select("plugin-group-error")).text()).toContain("Gamma Broken");
    expect(wrapper.get(select("plugin-group-enabled")).text()).toContain("Router");

    await wrapper.get(select("plugin-filter-error")).trigger("click");
    expect(wrapper.find(select("plugin-card-acme")).exists()).toBe(false);
    expect(wrapper.find(select("plugin-card-gamma")).exists()).toBe(true);
    expect(wrapper.get(select("plugin-status-gamma")).text()).toContain("Load failed");

    await wrapper.get(select("plugin-filter-clear")).trigger("click");
    expect(wrapper.find(select("plugin-card-acme")).exists()).toBe(true);
    expect(wrapper.get(select("plugin-filter-all")).attributes("aria-pressed")).toBe("true");
  });

  it("searches names, IDs and capabilities and clears an empty filter", async () => {
    const { wrapper } = await mountPanel([
      manifest({ id: "acme", name: "Acme Review" }),
      manifest({ id: "beta", name: "Beta Notes", enabled: false }),
    ]);
    const search = wrapper.get(select("plugin-search"));
    await search.setValue("review.run");
    expect(wrapper.find(select("plugin-card-acme")).exists()).toBe(true);
    expect(wrapper.find(select("plugin-card-beta")).exists()).toBe(false);

    await search.setValue("no-such-plugin");
    expect(wrapper.get(select("plugin-filter-empty")).text()).toContain("No plugins match");
    await wrapper.get(select("plugin-filter-empty-clear")).trigger("click");
    expect(wrapper.find(select("plugin-card-beta")).exists()).toBe(true);
  });

  it("keeps filtering stable during IME composition", async () => {
    const { wrapper } = await mountPanel([
      manifest({ id: "acme", name: "Acme Review" }),
      manifest({ id: "beta", name: "Beta Notes", enabled: false }),
    ]);
    const input = wrapper.get(select("plugin-search"));
    await input.trigger("compositionstart");
    await input.setValue("not-yet-applied");
    expect(wrapper.find(select("plugin-card-acme")).exists()).toBe(true);
    expect(wrapper.find(select("plugin-filter-empty")).exists()).toBe(false);
    await input.trigger("compositionend");
    expect(wrapper.get(select("plugin-filter-empty")).text()).toContain("not-yet-applied");
  });

  it("shows a card with source, status, description and long-value wrapping", async () => {
    const { wrapper } = await mountPanel([
      manifest({ id: "acme", name: "Acme Review", version: "1.2.0" }),
    ]);
    const card = wrapper.get(select("plugin-card-acme"));
    expect(card.get(select("plugin-source-acme")).text()).toBe("External");
    expect(card.get(select("plugin-status-acme")).text()).toContain("Enabled");
    expect(card.text()).toContain("Installed from the market");
    expect(readPanel).toContain("overflow-wrap: anywhere");
    expect(readPanel).toContain("min-width: 0");
    expect(readPanel).toContain("word-break: break-word");
  });

  it("keeps the IME-safe search and 44px controls in the mobile treatment", () => {
    expect(readPanel).toContain("@media (max-width: 1023px), (pointer: coarse)");
    expect(readPanel).toContain("min-height: 2.75rem");
    expect(readPanel).toContain("plugin-search-clear");
    expect(readPanel).toContain("plugin-row-error");
  });
});

describe("PluginsPanel row safety and response ownership", () => {
  it("locks only the busy row and lets another plugin toggle", async () => {
    const acmeGate = deferred<{ plugin: PluginManifest }>();
    const { wrapper } = await mountPanel([
      manifest({ id: "acme", name: "Acme Review" }),
      manifest({ id: "beta", name: "Beta Notes" }),
    ], {
      "plugins.set": (input) => {
        const value = input as { pluginId: string; enabled: boolean };
        const current = value.pluginId === "acme" ? manifest({ id: "acme", name: "Acme Review" }) : manifest({ id: "beta", name: "Beta Notes" });
        if (value.pluginId === "acme") return acmeGate.promise;
        return { plugin: { ...current, enabled: value.enabled, revision: 2 } };
      },
    });

    await wrapper.get(select("plugin-toggle-acme")).trigger("click");
    expect(wrapper.get(select("plugin-toggle-acme")).attributes("disabled")).toBeDefined();
    await wrapper.get(select("plugin-toggle-beta")).trigger("click");
    await flushPromises();
    expect(wrapper.get(select("plugin-toggle-beta")).attributes("aria-checked")).toBe("false");
    expect(wrapper.get(select("plugin-toggle-acme")).attributes("aria-checked")).toBe("true");

    acmeGate.resolve({ plugin: manifest({ id: "acme", name: "Acme Review", enabled: false }) });
    await flushPromises();
    expect(wrapper.get(select("plugin-toggle-acme")).attributes("aria-checked")).toBe("false");
    expect(wrapper.get(select("plugin-toggle-acme")).attributes("disabled")).toBeUndefined();
  });

  it("rolls a failed toggle back in place and retries from the same card", async () => {
    let attempts = 0;
    const { wrapper } = await mountPanel([
      manifest({ id: "acme", name: "Acme Review" }),
    ], {
      "plugins.set": (input) => {
        attempts += 1;
        if (attempts === 1) throw new Error("Plugin host is offline");
        const value = input as { pluginId: string; enabled: boolean };
        return { plugin: manifest({ id: "acme", name: "Acme Review", enabled: value.enabled }) };
      },
    });

    await wrapper.get(select("plugin-toggle-acme")).trigger("click");
    await flushPromises();
    expect(wrapper.get(select("plugin-toggle-acme")).attributes("aria-checked")).toBe("true");
    expect(wrapper.get(select("plugin-row-error-acme")).text()).toContain("Plugin host is offline");
    expect(wrapper.find(select("plugin-retry-acme")).exists()).toBe(true);

    await wrapper.get(select("plugin-retry-acme")).trigger("click");
    await flushPromises();
    expect(wrapper.get(select("plugin-toggle-acme")).attributes("aria-checked")).toBe("false");
    expect(wrapper.find(select("plugin-row-error-acme")).exists()).toBe(false);
    expect(attempts).toBe(2);
  });

  it("discards a settings response from the previous instance", async () => {
    const first = deferred<{ value: unknown }>();
    const second = deferred<{ value: unknown }>();
    const fake = fakeClient({
      "plugins.list": () => ({ plugins: [manifest()] }),
      "plugin.market.catalog": () => ({ plugins: [] }),
      "settings.get": (input) => (input as { instanceId: string }).instanceId === "i1" ? first.promise : second.promise,
      "settings.update": () => ({ revision: 2 }),
      "plugins.set": () => ({ plugin: manifest() }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(PluginsPanel, { props: { store, instanceId: "i1" } });
    await flushPromises();
    await wrapper.setProps({ instanceId: "i2" });
    await flushPromises();
    second.resolve({ value: { mode: "safe" } });
    await flushPromises();
    expect((wrapper.get(select("plugin-field-acme-mode")).element as HTMLSelectElement).value).toBe("safe");
    first.resolve({ value: { mode: "fast" } });
    await flushPromises();
    expect((wrapper.get(select("plugin-field-acme-mode")).element as HTMLSelectElement).value).toBe("safe");
  });
});

function timelineContext(overrides: Partial<TimelineCardContext> = {}): TimelineCardContext {
  return {
    state: { safeMode: false, activeScope: null, activeView: null, locale: "en", theme: "light" },
    event: { id: "event-1", seq: 1, threadId: "t1", kind: "tool_event", actor: "codex", payload: {}, createdAt: "2026-01-01T00:00:00.000Z" } as unknown as ThreadEvent,
    part: { title: "Deploy preview", summary: "Running the release job", status: "running" },
    streamType: "prompt.tool_event",
    ...overrides,
  };
}

function timelineHost(render: (el: HTMLElement) => void | (() => void)): PluginUIHost {
  return {
    revision: ref(1),
    renderTimelineCard: (_card: TimelineCardMatch, el: HTMLElement) => render(el),
  } as unknown as PluginUIHost;
}

function mountTimeline(render: (el: HTMLElement) => void | (() => void), context = timelineContext()) {
  const card: TimelineCardMatch = { id: "job-card", pluginId: "acme", render: () => undefined };
  return mount(PluginTimelineCard, { props: { host: timelineHost(render), card, context } });
}

describe("PluginTimelineCard Cindy-grade card chrome", () => {
  it("adds a host header, source and status only when the plugin has no header", async () => {
    const wrapper = mountTimeline((el) => {
      el.innerHTML = '<div class="job-body">Plugin process</div>';
    });
    await flushPromises();
    expect(wrapper.get(select("plugin-timeline-header")).text()).toContain("Deploy preview");
    expect(wrapper.get(select("plugin-timeline-header")).text()).toContain("Running the release job");
    expect(wrapper.get(select("plugin-timeline-source")).text()).toBe("acme");
    expect(wrapper.get(select("plugin-timeline-status")).text()).toContain("Running");
    expect(wrapper.text()).toContain("Plugin process");
  });

  it("respects a plugin-owned header instead of duplicating it", async () => {
    const wrapper = mountTimeline((el) => {
      el.innerHTML = '<header class="plugin-card-header"><h3>Own deployment card</h3></header><div>Body</div>';
    });
    await flushPromises();
    expect(wrapper.find(select("plugin-timeline-header")).exists()).toBe(false);
    expect(wrapper.text()).toContain("Own deployment card");
    expect(wrapper.get(select("plugin-timeline-card")).attributes("data-plugin")).toBe("acme");
  });

  it("renders pending and error statuses without changing the plugin cleanup contract", async () => {
    const cleanup = vi.fn();
    const wrapper = mountTimeline((el) => {
      el.innerHTML = "<div>Waiting for approval</div>";
      return cleanup;
    }, timelineContext({ part: { title: "Approval", status: "pending" } }));
    await flushPromises();
    expect(wrapper.get(select("plugin-timeline-status")).text()).toContain("Needs confirmation");
    wrapper.unmount();
    expect(cleanup).toHaveBeenCalledTimes(1);

    const errors = mountTimeline((el) => {
      el.innerHTML = "<div>Failed job</div>";
    }, timelineContext({ part: { title: "Failed job", status: "failed" } }));
    await flushPromises();
    expect(errors.get(select("plugin-timeline-status")).text()).toContain("Error");
  });

  it("contains long plugin text, JSON and actions inside the timeline width", () => {
    const timeline = readComponent("PluginTimelineCard.vue");
    expect(timeline).toContain("overflow-wrap: anywhere");
    expect(timeline).toContain("word-break: break-word");
    expect(timeline).toContain("overflow-x: auto");
    expect(timeline).toContain("max-width: 100%");
    expect(timeline).toContain("@media (max-width: 1023px), (pointer: coarse)");
    expect(timeline).toContain("min-height: 2.75rem");
    expect(timeline).toContain("[data-plugin-card-actions]");
    expect(timeline).toContain("plugin-card-actions");
  });
});
