import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import ClaudePluginsSection from "../components/settings/ClaudePluginsSection.vue";
import BotEditPanel from "../components/BotEditPanel.vue";
import WorkspacesManager from "../components/WorkspacesManager.vue";
import { createThreadEngine } from "../thread/store";
import { fakeClient, deferred, makeThread, makeWorkspace } from "./thread/helpers";
import { i18n } from "../i18n";
import en from "../i18n/messages/en";
import zh from "../i18n/messages/zh-CN";
import {
  auditChecklist,
  auditNeedsConfirmation,
  compatibilityBadge,
  normalizeClaudeAudit,
  parseMarketplaceSourceInput,
  resolvePluginBinding,
  type ClaudeCapabilityAudit,
  type ClaudeCatalogItem,
  type ClaudeLocalScan,
  type ClaudeMarketplaceRecord,
  type InstalledClaudePlugin,
} from "../lib/claude-plugins";
import {
  defaultPluginHandlers,
  makeAuditHigh,
  makeAuditLow,
  makeCatalogItem,
  makeInstalledPlugin,
  type PluginHandlersOptions,
} from "./thread/claude-plugins-fixtures";

const wrappers: Array<{ unmount(): void }> = [];

function track<T extends { unmount(): void }>(wrapper: T): T {
  wrappers.push(wrapper);
  return wrapper;
}

beforeEach(() => {
  setActivePinia(createPinia());
  document.body.innerHTML = "";
});

afterEach(() => {
  while (wrappers.length) wrappers.pop()?.unmount();
  document.body.innerHTML = "";
  i18n.global.locale.value = "en";
  vi.unstubAllGlobals();
});

function mountSection(
  handlers: Record<string, (input: unknown, routing?: { instanceId?: string }) => unknown>,
  props: Record<string, unknown> = {},
) {
  const fake = fakeClient(handlers);
  const store = createThreadEngine(fake.client);
  const wrapper = track(mount(ClaudePluginsSection, {
    props: { store, ...props },
    attachTo: document.body,
  }));
  return { fake, store, wrapper };
}

async function settle(): Promise<void> {
  await flushPromises();
  await nextTick();
  await flushPromises();
}

describe("Claude plugin helpers", () => {
  it("validates audit shape and drops fields outside the declared contract", () => {
    expect(normalizeClaudeAudit({})).toBeNull();
    const raw = {
      ...makeAuditHigh(),
      mcpServers: [{ ...makeAuditHigh().mcpServers[0], env: { API_TOKEN: "sk-secret" } }],
    };
    const audit = normalizeClaudeAudit(raw);
    expect(audit).not.toBeNull();
    expect(JSON.stringify(audit)).not.toContain("sk-secret");
    expect(audit?.mcpServers[0]?.envKeys).toEqual(["API_TOKEN"]);
    expect(auditNeedsConfirmation(audit)).toBe(true);
    expect(auditNeedsConfirmation(makeAuditLow())).toBe(false);
    expect(auditChecklist(makeAuditHigh()).map((item) => item.id)).toEqual(["hook-0", "mcp-0", "mod"]);
    expect(compatibilityBadge(makeAuditHigh())).toBe("pane-ui");
    expect(compatibilityBadge(makeAuditLow())).toBe("native");
    expect(compatibilityBadge(null, { mod: true })).toBe("pane-ui");
  });

  it("resolves bot > workspace > instance precedence and parses marketplace sources", () => {
    const bindings = { instanceEnabled: true, workspaces: { w1: false }, bots: { b1: true } };
    expect(resolvePluginBinding(bindings, "bot", "b1", "w1")).toEqual({ explicit: true, effective: true, source: "bot" });
    expect(resolvePluginBinding(bindings, "bot", "b2", "w1")).toEqual({ explicit: false, effective: false, source: "workspace" });
    expect(resolvePluginBinding(bindings, "workspace", "w1")).toEqual({ explicit: true, effective: false, source: "workspace" });
    expect(resolvePluginBinding(bindings, "instance")).toEqual({ explicit: true, effective: true, source: "instance" });
    expect(parseMarketplaceSourceInput("owner/repo", "main")).toEqual({ source: "github", repo: "owner/repo", ref: "main" });
    expect(parseMarketplaceSourceInput("https://git.example/x.git")).toEqual({ source: "git", url: "https://git.example/x.git" });
    expect(parseMarketplaceSourceInput("/tmp/plugins")).toEqual({ source: "local", path: "/tmp/plugins" });
  });

  it("keeps Claude plugin catalog keys symmetric across en and zh-CN", () => {
    const shape = (value: unknown): unknown => {
      if (value !== null && typeof value === "object") {
        return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, shape(child)]));
      }
      return typeof value;
    };
    expect(shape(en.claudePlugins)).toEqual(shape(zh.claudePlugins));
  });
});

describe("ClaudePluginsSection loading and layout", () => {
  it("loads marketplaces, catalog, scan and installed cards with compatibility badges", async () => {
    const high = makeAuditHigh();
    const low = makeAuditLow();
    const installedHigh = makeInstalledPlugin({ key: "high@official", name: "High plugin", audit: high });
    const options: PluginHandlersOptions = {
      marketplaces: [{ id: "official", name: "Official", source: { source: "github", repo: "org/repo" } }],
      catalog: [
        makeCatalogItem({ key: "high@official", name: "High plugin", installed: true, riskLevel: "high" }),
        makeCatalogItem({ key: "low@official", name: "Low plugin", riskLevel: "low" }),
      ],
      installed: { "high@official": installedHigh },
      audits: { "high@official": high, "low@official": low },
    };
    const { fake, wrapper } = mountSection(defaultPluginHandlers(options), { relay: true, instanceId: "i1" });
    await settle();
    expect(fake.calls.map((call) => call.name)).toEqual(expect.arrayContaining([
      "plugin.claude_plugins.marketplaces.list",
      "plugin.claude_plugins.catalog",
      "plugin.claude_plugins.local_claude.scan",
      "plugin.claude_plugins.inspect",
    ]));
    expect(fake.calls.find((call) => call.name === "plugin.claude_plugins.catalog")?.routing).toEqual({ instanceId: "i1" });
    const card = wrapper.get('[data-test="claude-plugin-card-high@official"]');
    expect(card.classes()).toContain("claude-plugin-card");
    expect(card.text()).toContain("High plugin");
    expect(card.get('[data-test="claude-compat-high@official"]').text()).toBe("Pane UI included");
    expect(card.get('[data-test="claude-risk-high@official"]').text()).toBe("High risk");
    expect(card.get('[data-test="claude-effective-high@official"]').text()).toContain("Effective in this session");
    expect(card.get('[data-test="claude-effective-high@official"]').text()).toContain("Disabled · Global default");
    expect(wrapper.find(".claude-plugin-grid").exists()).toBe(true);
    expect(wrapper.find('[data-test="claude-plugins-toolbar"]').exists()).toBe(true);
  });

  it("switches to marketplace discovery, filters by search and component, and sorts installed", async () => {
    const options: PluginHandlersOptions = {
      catalog: [
        makeCatalogItem({ key: "a@official", name: "Alpha skills", components: { skills: ["a"], hooks: false, mod: false } }),
        makeCatalogItem({ key: "b@official", name: "Beta hooks", components: { hooks: true, mod: true, mcpServers: ["docs"] } }),
      ],
    };
    const { wrapper } = mountSection(defaultPluginHandlers(options));
    await settle();
    await wrapper.get('[data-test="claude-view-discover"]').trigger("click");
    await nextTick();
    expect(wrapper.find('[data-test="claude-catalog-grid"]').exists()).toBe(true);
    expect(wrapper.findAll('[data-test^="claude-catalog-card-"]')).toHaveLength(2);
    await wrapper.get('[data-test="claude-plugin-search"]').setValue("beta");
    await nextTick();
    expect(wrapper.findAll('[data-test^="claude-catalog-card-"]')).toHaveLength(1);
    expect(wrapper.find('[data-test="claude-catalog-card-b@official"]').exists()).toBe(true);
    await wrapper.get('[data-test="claude-plugin-search"]').setValue("");
    await wrapper.get('[data-test="claude-filter-hooks"]').trigger("click");
    await nextTick();
    expect(wrapper.find('[data-test="claude-catalog-card-b@official"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="claude-catalog-card-a@official"]').exists()).toBe(false);
  });

  it("issues zero RPCs on a relay until a machine is picked", async () => {
    const { fake, wrapper } = mountSection(defaultPluginHandlers({}), { relay: true, instanceId: "" });
    await settle();
    expect(fake.calls).toHaveLength(0);
    expect(wrapper.find('[data-test="claude-plugins-pick-machine"]').exists()).toBe(true);
  });

  it("drops a late response from the previous machine after switching", async () => {
    const gateA = deferred<{ items: ClaudeCatalogItem[] }>();
    const gateB = deferred<{ items: ClaudeCatalogItem[] }>();
    const handlers = defaultPluginHandlers({});
    handlers["plugin.claude_plugins.catalog"] = (_input, routing) => routing?.instanceId === "i-b" ? gateB.promise : gateA.promise;
    const { wrapper } = mountSection(handlers, { relay: true, instanceId: "i-a" });
    await nextTick();
    await wrapper.setProps({ instanceId: "i-b" });
    await nextTick();
    gateB.resolve({ items: [makeCatalogItem({ key: "b@official", name: "B plugin" })] });
    await settle();
    expect(wrapper.find('[data-test="claude-view-discover"]').exists()).toBe(true);
    await wrapper.get('[data-test="claude-view-discover"]').trigger("click");
    await nextTick();
    expect(wrapper.find('[data-test="claude-catalog-card-b@official"]').exists()).toBe(true);
    gateA.resolve({ items: [makeCatalogItem({ key: "a@official", name: "A plugin" })] });
    await settle();
    expect(wrapper.find('[data-test="claude-catalog-card-b@official"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="claude-catalog-card-a@official"]').exists()).toBe(false);
  });
});

describe("ClaudePluginsSection audit guard", () => {
  it("blocks high-risk installation until every group is checked, never leaks secret values", async () => {
    const high = makeAuditHigh();
    const options: PluginHandlersOptions = {
      catalog: [makeCatalogItem({ key: "high@official", name: "High plugin", riskLevel: "high", source: { source: "github", repo: "org/high" } })],
      audits: { "high@official": high },
    };
    const { fake, wrapper } = mountSection(defaultPluginHandlers(options));
    await settle();
    await wrapper.get('[data-test="claude-view-discover"]').trigger("click");
    await nextTick();
    await wrapper.get('[data-test="claude-install-high@official"]').trigger("click");
    await settle();
    const dialog = document.body.querySelector<HTMLElement>('[data-test="claude-audit-dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("High plugin");
    expect(dialog?.textContent).toContain("${API_TOKEN}");
    expect(dialog?.textContent).not.toContain("sk-secret");
    const confirm = dialog!.querySelector<HTMLButtonElement>('[data-test="claude-audit-confirm"]')!;
    expect(confirm.disabled).toBe(true);
    const checks = Array.from(dialog!.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
    expect(checks.length).toBe(3);
    checks[0]!.click();
    await nextTick();
    expect(confirm.disabled).toBe(true);
    checks[1]!.click();
    checks[2]!.click();
    await nextTick();
    expect(confirm.disabled).toBe(false);
    confirm.click();
    await settle();
    const installCall = fake.calls.find((call) => call.name === "plugin.claude_plugins.install");
    expect(installCall?.input).toEqual({
      source: { source: "github", repo: "org/high" },
      enable: false,
      acknowledgeRisk: true,
    });
  });

  it("installs low-risk plugins directly disabled without opening an audit dialog", async () => {
    const options: PluginHandlersOptions = {
      catalog: [makeCatalogItem({ key: "low@official", name: "Low plugin", riskLevel: "low" })],
      audits: { "low@official": makeAuditLow() },
    };
    const { fake, wrapper } = mountSection(defaultPluginHandlers(options));
    await settle();
    await wrapper.get('[data-test="claude-view-discover"]').trigger("click");
    await nextTick();
    await wrapper.get('[data-test="claude-install-low@official"]').trigger("click");
    await settle();
    expect(document.body.querySelector('[data-test="claude-audit-dialog"]')).toBeNull();
    const installCall = fake.calls.find((call) => call.name === "plugin.claude_plugins.install");
    expect(installCall?.input).toEqual({ source: { source: "github", repo: "org/example" }, enable: false });
  });

  it("guards double clicks while inspection or installation is in flight", async () => {
    const inspectGate = deferred<{ audit: ClaudeCapabilityAudit }>();
    const installGate = deferred<{ plugin: InstalledClaudePlugin }>();
    const high = makeAuditHigh();
    const options: PluginHandlersOptions = {
      catalog: [makeCatalogItem({ key: "high@official", name: "High plugin", riskLevel: "high", source: { source: "github", repo: "org/high" } })],
      audits: { "high@official": high },
    };
    const handlers = defaultPluginHandlers(options);
    handlers["plugin.claude_plugins.inspect"] = (input) => {
      if ((input as { key?: string }).key === "high@official") return inspectGate.promise;
      return { audit: high };
    };
    handlers["plugin.claude_plugins.install"] = () => installGate.promise;
    const { fake, wrapper } = mountSection(handlers);
    await settle();
    await wrapper.get('[data-test="claude-view-discover"]').trigger("click");
    await nextTick();
    const button = wrapper.get('[data-test="claude-install-high@official"]');
    await button.trigger("click");
    await button.trigger("click");
    expect(fake.calls.filter((call) => call.name === "plugin.claude_plugins.inspect").filter((call) => (call.input as { key?: string }).key === "high@official")).toHaveLength(1);
    inspectGate.resolve({ audit: high });
    await settle();
    const dialog = document.body.querySelector('[data-test="claude-audit-dialog"]')!;
    for (const checkbox of Array.from(dialog.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))) checkbox.click();
    await nextTick();
    dialog.querySelector<HTMLButtonElement>('[data-test="claude-audit-confirm"]')!.click();
    await nextTick();
    await nextTick();
    const installButton = wrapper.get('[data-test="claude-install-high@official"]');
    expect(installButton.attributes("data-busy")).toBe("true");
    installGate.resolve({ plugin: makeInstalledPlugin({ key: "high@official", name: "High plugin", audit: high }) });
    await settle();
    expect(fake.calls.filter((call) => call.name === "plugin.claude_plugins.install")).toHaveLength(1);
  });

  it("opens the audit dialog with disabled confirmation when audit fields are missing", async () => {
    const installed = makeInstalledPlugin({ key: "broken@official", name: "Broken plugin", audit: null });
    const options: PluginHandlersOptions = {
      catalog: [makeCatalogItem({ key: "broken@official", name: "Broken plugin", installed: true })],
      installed: { "broken@official": installed },
      audits: {},
    };
    const { fake, wrapper } = mountSection(defaultPluginHandlers(options));
    await settle();
    const toggle = wrapper.get('[data-test="claude-plugin-toggle-broken@official"]');
    await toggle.trigger("click");
    await settle();
    const dialog = document.body.querySelector<HTMLElement>('[data-test="claude-audit-dialog"]')!;
    expect(dialog.querySelector('[data-test="claude-audit-unavailable"]')).not.toBeNull();
    expect(dialog.querySelector<HTMLButtonElement>('[data-test="claude-audit-confirm"]')!.disabled).toBe(true);
    expect(fake.calls.some((call) => call.name === "plugin.claude_plugins.bindings.set")).toBe(false);
  });

  it("requires audit confirmation before enabling high-risk plugins, low-risk toggles directly", async () => {
    const high = makeAuditHigh();
    const low = makeAuditLow();
    const highPlugin = makeInstalledPlugin({ key: "high@official", name: "High plugin", audit: high });
    const lowPlugin = makeInstalledPlugin({ key: "low@official", name: "Low plugin", audit: low });
    const options: PluginHandlersOptions = {
      marketplaces: [],
      catalog: [
        makeCatalogItem({ key: "high@official", name: "High plugin", installed: true }),
        makeCatalogItem({ key: "low@official", name: "Low plugin", installed: true }),
      ],
      installed: { "high@official": highPlugin, "low@official": lowPlugin },
      audits: { "high@official": high, "low@official": low },
    };
    const { fake, wrapper } = mountSection(defaultPluginHandlers(options));
    await settle();
    await wrapper.get('[data-test="claude-plugin-toggle-low@official"]').trigger("click");
    await settle();
    const lowCall = fake.calls.find((call) => call.name === "plugin.claude_plugins.bindings.set");
    expect(lowCall?.input).toEqual({ key: "low@official", scope: "instance", enabled: true });

    await wrapper.get('[data-test="claude-plugin-toggle-high@official"]').trigger("click");
    await settle();
    const dialog = document.body.querySelector('[data-test="claude-audit-dialog"]')!;
    expect(dialog).not.toBeNull();
    const buttons = dialog.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    for (const checkbox of Array.from(buttons)) checkbox.click();
    await nextTick();
    dialog.querySelector<HTMLButtonElement>('[data-test="claude-audit-confirm"]')!.click();
    await settle();
    const highCall = fake.calls.filter((call) => call.name === "plugin.claude_plugins.bindings.set").at(-1);
    expect(highCall?.input).toEqual({ key: "high@official", scope: "instance", enabled: true, acknowledgeRisk: true });
  });

  it("surfaces update riskEscalated and asks for re-enable confirmation", async () => {
    const high = makeAuditHigh();
    const plugin = makeInstalledPlugin({ key: "high@official", name: "High plugin", audit: high, bindings: { instanceEnabled: true, workspaces: {}, bots: {} } });
    const options: PluginHandlersOptions = {
      catalog: [makeCatalogItem({ key: "high@official", name: "High plugin", installed: true })],
      installed: { "high@official": plugin },
      audits: { "high@official": high },
      updateResult: { plugin: makeInstalledPlugin({ key: "high@official", name: "High plugin", audit: high }), riskEscalated: true },
    };
    const { fake, wrapper } = mountSection(defaultPluginHandlers(options));
    await settle();
    await wrapper.get('[data-test="claude-plugin-update-high@official"]').trigger("click");
    await settle();
    expect(fake.calls.some((call) => call.name === "plugin.claude_plugins.update")).toBe(true);
    expect(wrapper.find('[data-test="claude-risk-escalated-notice"]').exists()).toBe(true);
    const dialog = document.body.querySelector('[data-test="claude-audit-escalated"]')!;
    expect(dialog).not.toBeNull();
    const auditDialog = document.body.querySelector('[data-test="claude-audit-dialog"]')!;
    for (const checkbox of Array.from(auditDialog.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))) checkbox.click();
    await nextTick();
    auditDialog.querySelector<HTMLButtonElement>('[data-test="claude-audit-confirm"]')!.click();
    await settle();
    const bindCall = fake.calls.find((call) => call.name === "plugin.claude_plugins.bindings.set");
    expect(bindCall?.input).toEqual({ key: "high@official", scope: "instance", enabled: true, acknowledgeRisk: true });
  });
});

describe("ClaudePluginsSection scopes and local import", () => {
  it("shows effective scope precedence from a Bot deep link and posts scoped bindings", async () => {
    const low = makeAuditLow();
    const plugin = makeInstalledPlugin({
      key: "low@official",
      name: "Low plugin",
      audit: low,
      bindings: { instanceEnabled: true, workspaces: { w1: false }, bots: { "bot-1": true } },
    });
    const options: PluginHandlersOptions = {
      catalog: [makeCatalogItem({ key: "low@official", name: "Low plugin", installed: true })],
      installed: { "low@official": plugin },
      audits: { "low@official": low },
    };
    const handlers = defaultPluginHandlers(options);
    handlers["plugin.claude_plugins.bindings.set"] = (input) => ({
      plugin: makeInstalledPlugin({ ...plugin, bindings: { instanceEnabled: true, workspaces: { w1: false }, bots: { "bot-1": false } } }),
    });
    const { fake, wrapper } = mountSection(handlers, {
      initialScope: "bot",
      initialTarget: "bot-1",
      initialWorkspaceId: "w1",
    });
    await settle();
    const effective = wrapper.get('[data-test="claude-effective-low@official"]').text();
    expect(effective).toContain("Effective in this session");
    expect(effective).toContain("Enabled · Bot override");
    await wrapper.get('[data-test="claude-plugin-toggle-low@official"]').trigger("click");
    await settle();
    expect(fake.calls.find((call) => call.name === "plugin.claude_plugins.bindings.set")?.input).toEqual({
      key: "low@official",
      scope: "bot",
      enabled: false,
      botId: "bot-1",
    });
    await wrapper.get('[data-test="claude-scope-instance"]').trigger("click");
    await nextTick();
    expect(wrapper.get('[data-test="claude-effective-low@official"]').text()).toContain("Enabled · Global default");
  });

  it("locks every binding and keeps the read-only notice visible when readOnly", async () => {
    const low = makeAuditLow();
    const options: PluginHandlersOptions = {
      catalog: [makeCatalogItem({ key: "low@official", name: "Low plugin", installed: true })],
      installed: { "low@official": makeInstalledPlugin({ key: "low@official", name: "Low plugin", audit: low }) },
      audits: { "low@official": low },
    };
    const { fake, wrapper } = mountSection(defaultPluginHandlers(options), { readOnly: true });
    await settle();
    expect(wrapper.find('[data-test="claude-readonly-notice"]').exists()).toBe(true);
    const toggle = wrapper.get('[data-test="claude-plugin-toggle-low@official"]');
    expect(toggle.attributes("disabled")).toBeDefined();
    await toggle.trigger("click");
    await settle();
    expect(fake.calls.some((call) => call.name === "plugin.claude_plugins.bindings.set")).toBe(false);
  });

  it("shows the local import guide only when scan finds items, defaults low risk on and high risk off, and copies local source", async () => {
    const low = makeAuditLow();
    const high = makeAuditHigh();
    const scan: ClaudeLocalScan = {
      marketplaces: [{ id: "local-m" }],
      plugins: [
        { key: "local-low@local", name: "Local low", installPath: "/tmp/claude/low" },
        { key: "local-high@local", name: "Local high", installPath: "/tmp/claude/high" },
      ],
      warnings: [],
    };
    const options: PluginHandlersOptions = {
      localScan: scan,
      audits: {},
      inspectByPath: { "/tmp/claude/low": low, "/tmp/claude/high": high },
    };
    const { fake, wrapper } = mountSection(defaultPluginHandlers(options));
    await settle();
    expect(wrapper.find('[data-test="claude-local-import-guide"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="claude-local-import-guide"]').text()).toContain("2 local Claude plugin");
    await wrapper.get('[data-test="claude-local-import-open"]').trigger("click");
    await settle();
    const dialog = document.body.querySelector<HTMLElement>('[data-test="claude-local-import-dialog"]')!;
    expect(dialog.textContent).toContain("~/.claude");
    expect(dialog.textContent).not.toContain("sk-secret");
    const lowCheck = dialog.querySelector<HTMLInputElement>('[data-test="claude-local-import-check-local-low@local"]')!;
    const highCheck = dialog.querySelector<HTMLInputElement>('[data-test="claude-local-import-check-local-high@local"]')!;
    expect(lowCheck.checked).toBe(true);
    expect(highCheck.checked).toBe(false);
    highCheck.click();
    await nextTick();
    dialog.querySelector<HTMLButtonElement>('[data-test="claude-local-import-confirm"]')!.click();
    await settle();
    const installs = fake.calls.filter((call) => call.name === "plugin.claude_plugins.install");
    expect(installs.map((call) => call.input)).toEqual([
      expect.objectContaining({ source: { source: "local", path: "/tmp/claude/low" }, enable: false }),
      expect.objectContaining({ source: { source: "local", path: "/tmp/claude/high" }, enable: false, acknowledgeRisk: true }),
    ]);
    expect(installs[0]?.input).not.toHaveProperty("acknowledgeRisk");
  });

  it("hides the local guide when scan has nothing to import", async () => {
    const { wrapper } = mountSection(defaultPluginHandlers({}));
    await settle();
    expect(wrapper.find('[data-test="claude-local-import-guide"]').exists()).toBe(false);
  });
});

describe("ClaudePluginsSection marketplaces", () => {
  it("adds, syncs and removes marketplaces through the scoped RPCs", async () => {
    const marketplaces: ClaudeMarketplaceRecord[] = [
      { id: "official", name: "Official", source: { source: "github", repo: "org/repo" } },
      { id: "local-m", name: "Local M", source: { source: "local", path: "/tmp/market" } },
    ];
    const options: PluginHandlersOptions = { marketplaces };
    const { fake, wrapper } = mountSection(defaultPluginHandlers(options));
    await settle();
    await wrapper.get('[data-test="claude-view-discover"]').trigger("click");
    await nextTick();
    expect(wrapper.find('[data-test="claude-marketplace-official"]').exists()).toBe(true);
    await wrapper.get('[data-test="claude-marketplace-sync-all"]').trigger("click");
    await settle();
    expect(fake.calls.find((call) => call.name === "plugin.claude_plugins.marketplaces.sync")?.input).toEqual({});
    await wrapper.get('[data-test="claude-marketplace-add-toggle"]').trigger("click");
    await nextTick();
    await wrapper.get('[data-test="claude-marketplace-add-source"]').setValue("owner/new");
    await wrapper.get('[data-test="claude-marketplace-add-id"]').setValue("new-id");
    await wrapper.get('[data-test="claude-marketplace-add-ref"]').setValue("main");
    await wrapper.get('[data-test="claude-marketplace-add-form"]').trigger("submit");
    await settle();
    expect(fake.calls.find((call) => call.name === "plugin.claude_plugins.marketplaces.add")?.input).toEqual({
      source: { source: "github", repo: "owner/new", ref: "main" },
      ref: "main",
      id: "new-id",
    });
    const remove = wrapper.get('[data-test="claude-marketplace-remove-local-m"]');
    await remove.trigger("click");
    await nextTick();
    expect(fake.calls.some((call) => call.name === "plugin.claude_plugins.marketplaces.remove")).toBe(false);
    await remove.trigger("click");
    await settle();
    expect(fake.calls.find((call) => call.name === "plugin.claude_plugins.marketplaces.remove")?.input).toEqual({ marketplaceId: "local-m" });
  });
});

describe("Claude plugin deep links", () => {
  it("builds workspace and Bot deep links with the machine and scope target", async () => {
    const thread = makeThread({ id: "t1", kind: "direct", title: "Helper", workspaceId: "w1", executionDriver: "claude" });
    const fake = fakeClient({
      "remote.agents.list": () => ({ agents: [] }),
      "runtime.models.get": () => ({ models: [] }),
      "runtime.capabilities.get": () => ({ models: [], efforts: {}, commands: {} }),
      "workspaces.list": () => ({ workspaces: [makeWorkspace("w1", { name: "App", cwd: "/repo/app" })] }),
      "plugin.bots.update": () => ({ bot: {} }),
    });
    const store = createThreadEngine(fake.client);
    const scope = { instanceId: "i1", threadId: "t1" };
    store.ensurePane(scope);
    store.pane(scope)!.thread = thread;
    const bot = track(mount(BotEditPanel, { props: { scope, store, thread } }));
    await flushPromises();
    const botHref = bot.get('[data-test="bot-claude-plugins-link"]').attributes("href")!;
    const botParams = new URL(botHref, "http://localhost").searchParams;
    expect(botParams.get("panel")).toBe("plugins");
    expect(botParams.get("segment")).toBe("claude");
    expect(botParams.get("claudeScope")).toBe("bot");
    expect(botParams.get("claudeTarget")).toBe("t1");
    expect(botParams.get("claudeWorkspace")).toBe("w1");
    expect(botParams.get("instance")).toBe("i1");

    const workspaceFake = fakeClient({ "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }) });
    const workspaceStore = createThreadEngine(workspaceFake.client);
    const manager = track(mount(WorkspacesManager, { props: { store: workspaceStore, instanceId: "i1" } }));
    await settle();
    const wsHref = manager.get('[data-test="workspace-claude-plugins-w1"]').attributes("href")!;
    const wsParams = new URL(wsHref, "http://localhost").searchParams;
    expect(wsParams.get("panel")).toBe("plugins");
    expect(wsParams.get("segment")).toBe("claude");
    expect(wsParams.get("claudeScope")).toBe("workspace");
    expect(wsParams.get("claudeTarget")).toBe("w1");
    expect(wsParams.get("instance")).toBe("i1");
  });
});
