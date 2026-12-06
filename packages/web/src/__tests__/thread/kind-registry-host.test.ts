import { computed } from "vue";
import { describe, expect, it, vi } from "vitest";
import { flushPromises } from "@vue/test-utils";
import { KIND_ADAPTERS, type ThreadKindAdapter } from "../../thread/kind-adapters";
import { PluginUIHost, type WebPluginManifest, type WorkbenchUI } from "../../thread/plugin-ui";
import { createThreadEngine } from "../../thread/store";
import { fakeClient } from "./helpers";

const { kind: _kind, ...groupAdapter } = KIND_ADAPTERS.group;
const { kind: _sessionKind, ...sessionAdapter } = KIND_ADAPTERS.session;

function manifest(): WebPluginManifest {
  return {
    id: "kind-plugin",
    name: "Kind plugin",
    version: "1.0.0",
    enabled: true,
    revision: 1,
    webRevision: 1,
    webAssetUrl: "/api/plugins/kind-plugin/web/asset.js",
    rpcs: [],
  };
}

function setup(
  loadModule: (url: string) => Promise<{ activate?: (ui: WorkbenchUI) => void | Promise<void> }>,
  safeMode = false,
) {
  const fake = fakeClient({
    "plugins.list": () => ({ plugins: [manifest()] }),
    "plugin.market.catalog": () => ({ plugins: [] }),
  });
  const store = createThreadEngine(fake.client);
  const host = new PluginUIHost({
    store,
    safeMode,
    getState: () => ({ safeMode, activeScope: null, activeView: null, locale: "en", theme: "dark" }),
    loadModule,
  });
  return { host };
}

function presentation(title: string): Omit<ThreadKindAdapter, "kind"> {
  return { ...sessionAdapter, fallbackTitle: title };
}

describe("PluginUIHost Thread kinds", () => {
  it("activates plugin adapters and live-falls back when the plugin is disabled", async () => {
    const { host } = setup(async () => ({
      activate(ui) {
        ui.registerThreadKind({
          kind: "group",
          adapter: { ...groupAdapter, fallbackTitle: "Crew" },
          priority: 10,
        });
      },
    }));
    await host.refresh();

    const title = computed(() => host.adapterFor("group").fallbackTitle);
    const createLabels = computed(() => host.creatableKinds.value.map((entry) => entry.label));
    expect(title.value).toBe("Crew");
    expect(host.kindRegistry.hasCustomProvider("group")).toBe(true);
    expect(createLabels.value).toEqual(["Session", "Direct", "Group"]);

    await host.sync([]);
    await flushPromises();
    expect(title.value).toBe("Group");
    expect(host.kindRegistry.hasCustomProvider("group")).toBe(false);
    expect(createLabels.value).toEqual(["Session", "Direct", "Group"]);
    host.dispose();
  });

  it("applies plugin creation labels and hidden entries, then restores built-ins", async () => {
    const { host } = setup(async () => ({
      activate(ui) {
        ui.registerThreadKind({
          kind: "direct",
          adapter: presentation("Direct"),
          create: { label: "New bot" },
          priority: 5,
        });
        ui.registerThreadKind({
          kind: "session",
          adapter: presentation("Session"),
          create: false,
          priority: 5,
        });
      },
    }));
    await host.refresh();
    expect(host.creatableKinds.value).toEqual([
      { kind: "direct", label: "New bot", pluginId: "kind-plugin" },
      { kind: "group", label: "Group", pluginId: "builtin" },
    ]);

    await host.sync([]);
    expect(host.creatableKinds.value.map((entry) => entry.label)).toEqual(["Session", "Direct", "Group"]);
    host.dispose();
  });

  it("returns an idempotent unregister function to plugins", async () => {
    let unregister: (() => void) | undefined;
    const { host } = setup(async () => ({
      activate(ui) {
        unregister = ui.registerThreadKind({
          kind: "session",
          adapter: presentation("Temporary"),
          priority: 5,
        });
      },
    }));
    await host.refresh();
    expect(host.adapterFor("session").fallbackTitle).toBe("Temporary");
    unregister?.();
    unregister?.();
    expect(host.adapterFor("session").fallbackTitle).toBe("Session");
    host.dispose();
  });

  it("ignores every plugin kind in safe mode", async () => {
    const loadModule = vi.fn();
    const { host } = setup(loadModule, true);
    await host.refresh();
    expect(loadModule).not.toHaveBeenCalled();
    expect(host.adapterFor("group").fallbackTitle).toBe("Group");
    expect(host.creatableKinds.value.map((entry) => entry.label)).toEqual(["Session", "Direct", "Group"]);
    host.dispose();
  });
});
