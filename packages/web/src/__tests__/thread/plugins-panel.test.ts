import { afterEach, describe, expect, it, vi } from "vitest";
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

function response(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as Response;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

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
    expect(fake.calls.find((call) => call.name === "plugin.market.install")?.routing).toEqual({ instanceId: "i1" });

    await wrapper.get('[data-test="plugins-tab-local"]').trigger("click");
    await wrapper.get('[data-test="local-plugin-path"]').setValue("D:/plugins/private");
    await wrapper.get('[data-test="plugin-local"] form').trigger("submit");
    await flushPromises();
    expect(fake.calls.filter((call) => call.name === "plugin.market.install").at(-1)?.input).toEqual({ kind: "local", path: "D:/plugins/private" });
  });

  it("marks official built-ins and hides their destructive actions", async () => {
    const { store } = setup([
      manifest({ id: "plugin-router", name: "Router" }),
      manifest({ id: "acme", name: "Acme Review" }),
    ]);
    const wrapper = mount(PluginsPanel, { props: { store, instanceId: "i1" } });
    await flushPromises();

    expect(wrapper.get('[data-test="plugin-card-plugin-router"] [data-test="plugin-builtin-badge"]').text()).toBe("Built-in");
    expect(wrapper.find('[data-test="plugin-reload-plugin-router"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="plugin-uninstall-plugin-router"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="plugin-builtin-badge"]').text()).toBe("Built-in");
    expect(wrapper.find('[data-test="plugin-reload-acme"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="plugin-uninstall-acme"]').exists()).toBe(true);
  });

  it("reloads, uninstalls, and opens the Agent-guided plugin flow", async () => {
    const { fake, store } = setup();
    const wrapper = mount(PluginsPanel, { props: { store, instanceId: "i1" } });
    await flushPromises();
    await wrapper.get('[data-test="plugin-reload-acme"]').trigger("click");
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "plugin.market.reload")?.input).toEqual({ pluginId: "acme" });
    expect(fake.calls.find((call) => call.name === "plugin.market.reload")?.routing).toEqual({ instanceId: "i1" });
    await wrapper.get('[data-test="plugin-uninstall-acme"]').trigger("click");
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "plugin.market.uninstall")?.input).toEqual({ pluginId: "acme" });
    expect(fake.calls.find((call) => call.name === "plugin.market.uninstall")?.routing).toEqual({ instanceId: "i1" });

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

  it("hides the Web Shell tab until the host advertises the capability", async () => {
    const { store } = setup();
    const wrapper = mount(PluginsPanel, { props: { store, instanceId: "i1" } });
    await flushPromises();
    expect(wrapper.find('[data-test="plugins-tab-web-shell"]').exists()).toBe(false);
    await wrapper.setProps({ webShellEnabled: true });
    expect(wrapper.find('[data-test="plugins-tab-web-shell"]').exists()).toBe(true);
  });

  it("manages a local custom Web Shell from the Plugin Center", async () => {
    const rpcBodies: Array<{ name: string; input: Record<string, unknown> }> = [];
    let directory = "D:/custom-web";
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/config") return response({ hostMode: "local" });
      const body = JSON.parse(String(init?.body)) as { name: string; input: Record<string, unknown> };
      rpcBodies.push(body);
      if (body.name === "plugin.web_shell.activate") directory = String(body.input.dir);
      if (body.name === "plugin.web_shell.scaffold") return response({ ok: true, data: { dir: "D:/scaffolded" } });
      return response({ ok: true, data: { mode: "custom", activeDir: directory } });
    });
    vi.stubGlobal("fetch", fetch);
    const open = vi.fn();
    vi.stubGlobal("open", open);

    const { store } = setup();
    const wrapper = mount(PluginsPanel, { props: { store, instanceId: "i1", webShellEnabled: true, hostMode: "local" } });
    await flushPromises();
    await wrapper.get('[data-test="plugins-tab-web-shell"]').trigger("click");
    await flushPromises();

    expect(wrapper.get('[data-test="web-shell-mode"]').text()).toBe("Custom directory");
    expect(wrapper.get('[data-test="web-shell-directory"]').text()).toBe("D:/custom-web");

    await wrapper.get('[data-test="web-shell-directory-input"]').setValue("D:/next-web");
    await wrapper.get('[data-test="web-shell-activate"]').trigger("click");
    await flushPromises();
    expect(rpcBodies.find((body) => body.name === "plugin.web_shell.activate")?.input).toEqual({ dir: "D:/next-web" });

    await wrapper.get('[data-test="web-shell-scaffold"]').trigger("click");
    await flushPromises();
    expect(rpcBodies.find((body) => body.name === "plugin.web_shell.scaffold")?.input).toEqual({ name: "next-web", template: "minimal" });
    expect((wrapper.get('[data-test="web-shell-directory-input"]').element as HTMLInputElement).value).toBe("D:/scaffolded");

    await wrapper.get('[data-test="web-shell-preview"]').trigger("click");
    await flushPromises();
    expect(rpcBodies.some((body) => body.name === "plugin.web_shell.preview")).toBe(true);
    expect(open).toHaveBeenCalledWith("/__preview/", "_blank", "noopener,noreferrer");

    await wrapper.get('[data-test="web-shell-reset"]').trigger("click");
    await flushPromises();
    expect(rpcBodies.some((body) => body.name === "plugin.web_shell.reset")).toBe(true);
    expect(wrapper.emitted("createWebShellWithAgent")).toBeUndefined();
    await wrapper.get('[data-test="web-shell-create-with-agent"]').trigger("click");
    expect(wrapper.emitted("createWebShellWithAgent")).toHaveLength(1);
  });

  it("configures a missing Relay preview target before opening the preview", async () => {
    let previewMode = "none";
    const calls: Array<{ method: string; url: string; body?: string }> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? init.body : undefined;
      calls.push({ method, url, body });
      if (url === "/api/config") return response({ hostMode: "relay" });
      if (url === "/api/instances") return response({ ok: true, data: { instances: [
        { id: "i1", name: "Laptop", online: true },
      ] } });
      if (url === "/api/account/web-shell" && method === "PUT") {
        const input = JSON.parse(String(body)) as { previewMode?: string; previewInstanceId?: string };
        previewMode = input.previewMode ?? previewMode;
        return response({ mode: "builtin", previewMode, previewInstanceId: input.previewInstanceId });
      }
      return response({ mode: "builtin", previewMode, bundleFiles: 0 });
    }));
    const previewWindow = { opener: {}, location: { href: "" } };
    const open = vi.fn(() => previewWindow);
    vi.stubGlobal("open", open);

    const { store } = setup();
    const wrapper = mount(PluginsPanel, { props: { store, instanceId: "i1", webShellEnabled: true, hostMode: "relay" } });
    await flushPromises();
    await wrapper.get('[data-test="plugins-tab-web-shell"]').trigger("click");
    await flushPromises();

    await wrapper.get('[data-test="web-shell-preview"]').trigger("click");
    await flushPromises();
    const put = calls.find((call) => call.method === "PUT" && call.url === "/api/account/web-shell");
    expect(JSON.parse(String(put?.body))).toEqual({ previewMode: "instance", previewInstanceId: "i1" });
    expect(open).toHaveBeenCalledWith("about:blank", "_blank");
    expect(previewWindow.location.href).toBe("/__preview/");
  });

  it("manages a per-account Relay custom Web Shell", async () => {
    let selected = "i1";
    let mode = "instance";
    const calls: Array<{ method: string; url: string; body?: string }> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({ method, url, body: typeof init?.body === "string" ? init.body : undefined });
      if (url === "/api/config") return response({ hostMode: "relay" });
      if (url === "/api/instances") return response({ ok: true, data: { instances: [
        { id: "i1", name: "Laptop", online: true },
        { id: "i2", name: "Desktop", online: true },
        { id: "i3", name: "Offline", online: false },
      ] } });
      if (url === "/api/account/web-shell" && method === "PUT") {
        selected = JSON.parse(String(init?.body)).instanceId;
        mode = "instance";
        return response({ mode, instanceId: selected });
      }
      if (url === "/api/account/web-shell" && method === "DELETE") {
        mode = "builtin";
        return response({ mode });
      }
      return response({ mode, instanceId: selected });
    }));
    const open = vi.fn();
    vi.stubGlobal("open", open);

    const { store } = setup();
    const wrapper = mount(PluginsPanel, { props: { store, instanceId: "i1", webShellEnabled: true, hostMode: "relay" } });
    await flushPromises();
    await wrapper.get('[data-test="plugins-tab-web-shell"]').trigger("click");
    await flushPromises();

    expect(wrapper.get('[data-test="web-shell-panel"]').text()).toContain("private to your Relay account");
    expect(wrapper.get('[data-test="web-shell-instance"]').findAll("option")).toHaveLength(2);
    await wrapper.get('[data-test="web-shell-instance"]').setValue("i2");
    await flushPromises();
    const put = calls.find((call) => call.method === "PUT");
    expect(JSON.parse(String(put?.body))).toEqual({ mode: "instance", instanceId: "i2" });
    expect(wrapper.get('[data-test="web-shell-mode"]').text()).toBe("Bound to one of my online machines");

    await wrapper.get('[data-test="web-shell-preview"]').trigger("click");
    await flushPromises();
    expect(open).toHaveBeenCalledWith("/__preview/", "_blank", "noopener,noreferrer");

    await wrapper.get('[data-test="web-shell-reset"]').trigger("click");
    await flushPromises();
    expect(calls.some((call) => call.method === "DELETE" && call.url === "/api/account/web-shell")).toBe(true);
    expect(wrapper.get('[data-test="web-shell-mode"]').text()).toBe("Built-in workbench");
  });
});
