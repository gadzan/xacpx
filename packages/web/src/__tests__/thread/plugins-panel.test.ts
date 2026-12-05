import { describe, expect, it } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import type { PluginManifest } from "@ganglion/xacpx-relay-protocol";
import PluginsPanel from "../../thread/PluginsPanel.vue";
import { configFromSettings, pluginConfigFields, pluginConfigSchema } from "../../thread/plugin-config";
import { createThreadEngine } from "../../thread/store";
import { fakeClient } from "./helpers";

function manifest(overrides: Partial<PluginManifest> = {}): PluginManifest {
  return {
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
            retries: { type: "integer", title: "Retries" },
            dryRun: { type: "boolean", title: "Dry run" },
            labels: { type: "object", title: "Labels" },
          },
          required: ["mode"],
        },
        output: { type: "object" },
      },
      { name: "plugin.acme.review.run", input: { type: "object" }, output: { type: "object" } },
    ],
    ...overrides,
  };
}

function setup(plugins: PluginManifest[] = [manifest()]) {
  const fake = fakeClient({
    "plugins.list": () => ({ plugins }),
    "plugins.set": (input) => {
      const value = input as { pluginId: string; enabled: boolean };
      return {
        plugin: {
          ...plugins.find((plugin) => plugin.id === value.pluginId)!,
          enabled: value.enabled,
          revision: 2,
        },
      };
    },
    "settings.get": () => ({
      value: { mode: "safe", retries: 2, dryRun: true, labels: { team: "core" } },
    }),
    "settings.update": () => ({ revision: 2 }),
    "plugin.market.catalog": () => ({ plugins: [
      { id: "official", name: "Official", spec: "@ganglion/xacpx-plugin-official", description: "Official plugin" },
    ] }),
    "plugin.market.install": () => ({ plugin: plugins[0] }),
    "plugin.market.reload": () => ({ plugin: plugins[0] }),
    "plugin.market.uninstall": () => ({ ok: true }),
  });
  return { fake, store: createThreadEngine(fake.client) };
}

describe("plugin config schema", () => {
  it("derives form fields only from the dedicated config RPC", () => {
    const plugin = manifest();
    expect(pluginConfigSchema(plugin)?.type).toBe("object");
    expect(pluginConfigFields(plugin)).toEqual([
      { key: "mode", label: "Mode", type: "enum", required: true, options: ["fast", "safe"] },
      { key: "retries", label: "Retries", type: "number", required: false },
      { key: "dryRun", label: "Dry run", type: "boolean", required: false },
      { key: "labels", label: "Labels", type: "json", required: false },
    ]);
    expect(pluginConfigFields(manifest({ rpcs: [{ name: "plugin.acme.review.run", input: {}, output: {} }] }))).toEqual([]);
    expect(configFromSettings({ mode: "safe" })).toEqual({ mode: "safe" });
    expect(configFromSettings(["not", "an", "object"])).toEqual({});
  });
});

describe("PluginsPanel", () => {
  it("lists Cordis blocks, extension capabilities, and hydrated settings", async () => {
    const { store } = setup();
    const wrapper = mount(PluginsPanel, { props: { store, instanceId: "i1" } });
    await flushPromises();
    await flushPromises();

    expect(wrapper.get('[data-test="plugin-card-acme"]').text()).toContain("Acme Review");
    expect(wrapper.get('[data-test="plugin-extensions-acme"]').text()).toContain("plugin.acme.review.run");
    expect((wrapper.get('[data-test="plugin-field-acme-mode"]').element as HTMLSelectElement).value).toBe("safe");
    expect((wrapper.get('[data-test="plugin-field-acme-retries"]').element as HTMLInputElement).value).toBe("2");
    expect((wrapper.get('[data-test="plugin-field-acme-dryRun"]').element as HTMLInputElement).checked).toBe(true);
    expect((wrapper.get('[data-test="plugin-field-acme-labels"]').element as HTMLTextAreaElement).value).toContain('"team": "core"');
  });

  it("toggles a plugin through plugins.set", async () => {
    const { fake, store } = setup();
    const wrapper = mount(PluginsPanel, { props: { store, instanceId: "i1" } });
    await flushPromises();
    await flushPromises();

    await wrapper.get('[data-test="plugin-toggle-acme"]').trigger("click");
    await flushPromises();

    expect(fake.calls.find((call) => call.name === "plugins.set")?.input).toEqual({
      pluginId: "acme",
      enabled: false,
    });
    expect(wrapper.get('[data-test="plugin-toggle-acme"]').attributes("aria-checked")).toBe("false");
  });

  it("submits the dynamic form through plugins.set and settings.update", async () => {
    const { fake, store } = setup();
    const wrapper = mount(PluginsPanel, { props: { store, instanceId: "i1" } });
    await flushPromises();
    await flushPromises();

    await wrapper.get('[data-test="plugin-field-acme-mode"]').setValue("fast");
    await wrapper.get('[data-test="plugin-field-acme-retries"]').setValue("3");
    await wrapper.get('[data-test="plugin-field-acme-dryRun"]').setValue(false);
    await wrapper.get('[data-test="plugin-field-acme-labels"]').setValue('{"team":"platform"}');
    await wrapper.get("form").trigger("submit");
    await flushPromises();

    const config = { mode: "fast", retries: 3, dryRun: false, labels: { team: "platform" } };
    expect(fake.calls.find((call) => call.name === "plugins.set")?.input).toEqual({
      pluginId: "acme",
      enabled: true,
      config,
    });
    expect(fake.calls.find((call) => call.name === "settings.update")?.input).toEqual({
      scope: "instance",
      instanceId: "i1",
      key: "plugin.acme",
      value: config,
    });
    expect(wrapper.find('[data-test="plugin-saved"]').exists()).toBe(true);
  });

  it("installs from the marketplace and from a local directory", async () => {
    const { fake, store } = setup();
    const wrapper = mount(PluginsPanel, { props: { store, instanceId: "i1" } });
    await flushPromises();
    await wrapper.get('[data-test="plugins-tab-market"]').trigger("click");
    await wrapper.get('[data-test="market-npm-spec"]').setValue("@scope/plugin");
    await wrapper.get('[data-test="plugin-market"] form').trigger("submit");
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "plugin.market.install")?.input).toEqual({ kind: "npm", spec: "@scope/plugin" });

    await wrapper.get('[data-test="plugins-tab-local"]').trigger("click");
    await wrapper.get('[data-test="local-plugin-path"]').setValue("D:/plugins/private");
    await wrapper.get('[data-test="plugin-local"] form').trigger("submit");
    await flushPromises();
    expect(fake.calls.filter((call) => call.name === "plugin.market.install").at(-1)?.input).toEqual({ kind: "local", path: "D:/plugins/private" });
  });

  it("reloads, uninstalls, and opens the Agent-guided plugin flow", async () => {
    const { fake, store } = setup();
    const wrapper = mount(PluginsPanel, { props: { store, instanceId: "i1" } });
    await flushPromises();
    await wrapper.get('[data-test="plugin-reload-acme"]').trigger("click");
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "plugin.market.reload")?.input).toEqual({ pluginId: "acme" });
    await wrapper.get('[data-test="plugin-uninstall-acme"]').trigger("click");
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "plugin.market.uninstall")?.input).toEqual({ pluginId: "acme" });

    await wrapper.get('[data-test="plugins-tab-local"]').trigger("click");
    await wrapper.get('[data-test="plugin-create-with-agent"]').trigger("click");
    expect(wrapper.emitted("createWithAgent")).toHaveLength(1);
  });

  it("renders plugins without a config schema without inventing fields", async () => {
    const noConfig = manifest({
      id: "plain",
      name: "Plain",
      rpcs: [{ name: "plugin.plain.review.run", input: { type: "object" }, output: { type: "object" } }],
    });
    const { store } = setup([noConfig]);
    const wrapper = mount(PluginsPanel, { props: { store, instanceId: "i1" } });
    await flushPromises();
    await flushPromises();

    expect(wrapper.get('[data-test="plugin-card-plain"]').text()).toContain("declares no configuration schema");
    expect(wrapper.find('[data-test="plugin-field-plain-mode"]').exists()).toBe(false);
  });
});
