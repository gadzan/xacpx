import { describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { reactive } from "vue";
import CommandPalette from "../../components/CommandPalette.vue";
import { PluginUIHost, PLUGIN_UI_HOST_KEY, type WebPluginManifest, type WorkbenchUI } from "../../thread/plugin-ui";
import { createThreadEngine } from "../../thread/store";
import { fakeClient, makeThread } from "./helpers";

const scope = { instanceId: "i1", threadId: "t1" };

function manifest(overrides: Partial<WebPluginManifest> = {}): WebPluginManifest {
  return {
    id: "commands-ui",
    name: "Commands UI",
    version: "1.0.0",
    enabled: true,
    revision: 1,
    webRevision: 1,
    webAssetUrl: "/plugin.js",
    rpcs: [],
    ...overrides,
  };
}

function setup(options: { safeMode?: boolean; activate?: (ui: WorkbenchUI) => void } = {}) {
  const state = reactive({ safeMode: options.safeMode ?? false, activeScope: scope as typeof scope | null, activeView: null as string | null, locale: "en", theme: "dark" as "dark" | "light" });
  const fake = fakeClient({
    "remote.instances.list": () => ({ instances: [{ instanceId: "i1", online: true, capabilities: [], name: "Local" }] }),
    "threads.list": () => ({ items: [makeThread({ id: "t1", title: "Existing thread" })] }),
  });
  const store = createThreadEngine(fake.client);
  const host = new PluginUIHost({
    store,
    safeMode: options.safeMode ?? false,
    getState: () => state,
    loadModule: async () => ({ activate: options.activate ?? (() => {}) }),
  });
  return { state, fake, store, host };
}

describe("PluginUIHost.registerCommand", () => {
  it("registers, sorts, filters, runs and removes commands by entry identity", async () => {
    const run = vi.fn();
    let unregister: (() => void) | undefined;
    const { host, state } = setup({
      activate(ui) {
        unregister = ui.registerCommand({
          id: "ship",
          label: "Ship release",
          description: "Deploy the current branch",
          keywords: ["deploy", "production"],
          category: "Release",
          shortcut: "Ctrl+Enter",
          priority: 20,
          when: (next) => next.activeScope !== null,
          run,
        });
        ui.registerCommand({ id: "low", label: "Low priority", priority: 1, run: () => {} });
        ui.registerCommand({ id: "hidden", label: "Hidden", when: () => false, run: () => {} });
        ui.registerCommand({ id: "broken-when", label: "Broken predicate", when: () => { throw new Error("predicate boom"); }, run: () => {} });
      },
    });
    await host.sync([manifest()]);

    expect(host.commands.value).toHaveLength(4);
    expect(host.visibleCommands(state).map((command) => command.id)).toEqual(["ship", "low"]);
    state.activeScope = null;
    expect(host.visibleCommands(state).map((command) => command.id)).toEqual(["low"]);
    state.activeScope = scope;

    const ship = host.commands.value.find((command) => command.id === "ship")!;
    await expect(host.runCommand(ship, { state })).resolves.toBe(true);
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ state }));

    unregister!();
    expect(host.commands.value.some((command) => command.id === "ship")).toBe(false);
    await host.sync([]);
    expect(host.commands.value).toEqual([]);
    host.dispose();
  });

  it("replaces a duplicate id from the same plugin and isolates command failures", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const first = vi.fn();
    const second = vi.fn();
    const { host, state } = setup({
      activate(ui) {
        ui.registerCommand({ id: "same", label: "First", run: first });
        ui.registerCommand({ id: "same", label: "Second", run: second });
        ui.registerCommand({ id: "throws", label: "Throws", run: () => { throw new Error("command boom"); } });
        ui.registerCommand({ id: "bad-when", label: "Bad when", when: () => { throw new Error("when boom"); }, run: () => {} });
      },
    });
    await host.sync([manifest()]);

    expect(host.commands.value.filter((command) => command.id === "same")).toHaveLength(1);
    expect(host.visibleCommands(state).some((command) => command.id === "bad-when")).toBe(false);
    expect(warn).toHaveBeenCalled();

    const same = host.commands.value.find((command) => command.id === "same")!;
    await host.runCommand(same, { state });
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);

    const throws = host.commands.value.find((command) => command.id === "throws")!;
    await expect(host.runCommand(throws, { state })).resolves.toBe(false);
    expect(host.toasts.value.some((toast) => toast.tone === "error" && toast.text.includes("Throws"))).toBe(true);
    expect(error).toHaveBeenCalled();
    warn.mockRestore();
    error.mockRestore();
    host.dispose();
  });

  it("rejects registration in safe mode and after the owner is disposed", async () => {
    const loadModule = vi.fn();
    const safe = setup({ safeMode: true, activate: () => {} });
    safe.host.dispose();
    const safeHost = new PluginUIHost({
      store: safe.store,
      safeMode: true,
      getState: () => safe.state,
      loadModule,
    });
    await safeHost.sync([manifest()]);
    expect(loadModule).not.toHaveBeenCalled();
    expect(safeHost.commands.value).toEqual([]);
    safeHost.dispose();

    let uiRef: WorkbenchUI | undefined;
    const active = setup({ activate(ui) { uiRef = ui; } });
    await active.host.sync([manifest()]);
    active.host.dispose();
    expect(() => uiRef!.registerCommand({ id: "late", label: "Late", run: () => {} })).not.toThrow();
    expect(active.host.commands.value).toEqual([]);
  });
});

describe("CommandPalette plugin commands", () => {
  it("merges built-in threads with searchable plugin commands, shortcuts and when filtering", async () => {
    const run = vi.fn();
    const { host, state, store } = setup({
      activate(ui) {
        ui.registerCommand({
          id: "ship",
          label: "Ship release",
          description: "Deploy the current branch",
          keywords: ["deploy", "production"],
          category: "Release",
          shortcut: "Ctrl+Enter",
          priority: 20,
          when: (next) => next.activeScope !== null,
          run,
        });
        ui.registerCommand({ id: "low", label: "Low priority", priority: 1, run: () => {} });
        ui.registerCommand({ id: "hidden", label: "Hidden", when: () => false, run: () => {} });
      },
    });
    await host.sync([manifest()]);
    const wrapper = mount(CommandPalette, {
      props: { store },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    await flushPromises();
    await flushPromises();

    expect(wrapper.findAll('[data-test="command-palette-row"]')).toHaveLength(3);
    expect(wrapper.get('[data-plugin-command="commands-ui:ship"]').text()).toContain("Ctrl+Enter");
    expect(wrapper.get('[data-plugin-command="commands-ui:ship"]').text()).toContain("Deploy the current branch");

    await wrapper.get('[data-test="command-palette-input"]').setValue("deploy");
    expect(wrapper.findAll('[data-test="command-palette-row"]')).toHaveLength(1);
    await wrapper.get('[data-plugin-command="commands-ui:ship"]').trigger("click");
    expect(run).toHaveBeenCalledTimes(1);
    expect(wrapper.emitted("close")).toHaveLength(1);

    state.activeScope = null;
    await wrapper.get('[data-test="command-palette-input"]').setValue("");
    expect(wrapper.find('[data-plugin-command="commands-ui:ship"]').exists()).toBe(false);
    wrapper.unmount();
    host.dispose();
  });

  it("keeps the palette usable when a plugin command throws", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { host, store } = setup({
      activate(ui) {
        ui.registerCommand({ id: "throws", label: "Throws", run: () => { throw new Error("command boom"); } });
      },
    });
    await host.sync([manifest()]);
    const wrapper = mount(CommandPalette, {
      props: { store },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    await flushPromises();
    await expect(wrapper.get('[data-plugin-command="commands-ui:throws"]').trigger("click")).resolves.not.toThrow();
    await flushPromises();
    expect(wrapper.emitted("close")).toHaveLength(1);
    expect(host.toasts.value.some((toast) => toast.tone === "error")).toBe(true);
    error.mockRestore();
    wrapper.unmount();
    host.dispose();
  });
});
