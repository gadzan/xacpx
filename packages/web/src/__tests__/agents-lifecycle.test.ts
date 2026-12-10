import { afterEach, describe, expect, it } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import AgentsManager from "../components/AgentsManager.vue";
import { createThreadEngine } from "../thread/store";
import { fakeClient } from "./thread/helpers";

const mounted: VueWrapper[] = [];

type Handler = (input: unknown) => unknown;

function record(partial: Record<string, unknown>): Record<string, unknown> {
  return {
    driver: "codex",
    name: "codex",
    configured: true,
    status: "ready",
    source: "npm-global",
    installedVersion: "1.2.3",
    updateAvailable: false,
    executable: true,
    lastScannedAt: "2026-01-01T00:00:00Z",
    diagnostics: [],
    ...partial,
  };
}

function npmSpec(driver: string, packageName: string): Record<string, unknown> {
  return {
    driver,
    manager: "npm",
    packageName,
    installCmd: ["npm", "install", "-g", packageName],
    upgradeCmd: ["npm", "install", "-g", `${packageName}@latest`],
  };
}

function makeManager(handlers: Record<string, Handler> = {}) {
  const fake = fakeClient({
    "plugin.admin.agents.list": () => ({
      agents: [
        { name: "Codex", driver: "codex" },
        { name: "Claude", driver: "claude" },
        { name: "Gemini", driver: "gemini" },
        { name: "Qwen", driver: "qwen" },
        { name: "Kimi", driver: "kimi" },
      ],
      templates: [],
      catalog: [],
    }),
    "remote.agents.list": () => ({ agents: [] }),
    ...handlers,
  });
  const wrapper = mount(AgentsManager, {
    attachTo: document.body,
    props: { store: createThreadEngine(fake.client), instanceId: "i1", locale: "en" },
  });
  mounted.push(wrapper);
  return { wrapper, fake };
}

async function settle(): Promise<void> {
  await flushPromises();
  await nextTick();
  await flushPromises();
}

afterEach(() => {
  while (mounted.length) mounted.pop()?.unmount();
  document.body.replaceChildren();
});

describe("agent lifecycle badges and actions", () => {
  it("renders real lifecycle badges and one-click install/upgrade, with buttons re-enabled after each write", async () => {
    const records = [
      record({ driver: "codex", name: "Codex", status: "ready", installedVersion: "1.2.3" }),
      record({ driver: "claude", name: "claude", status: "outdated", installedVersion: "2.0.0", latestVersion: "2.1.0", updateAvailable: true, packageSpec: npmSpec("claude", "@anthropic-ai/claude-code") }),
      record({ driver: "gemini", name: "gemini", status: "not-installed", source: "unknown", installedVersion: undefined, executable: false, packageSpec: npmSpec("gemini", "@google/gemini-cli"), binaryPath: "/usr/local/bin/gemini" }),
      record({ driver: "qwen", name: "qwen", status: "broken", installedVersion: "0.9.0" }),
      record({ driver: "kimi", name: "kimi", status: "ready", source: "uvx-builtin", installedVersion: "3.0.0" }),
    ];
    let upgradeCalls = 0;
    let installCalls = 0;
    let upgradedDone = false;
    let installDone = false;
    const upgraded = record({ driver: "claude", name: "claude", status: "ready", installedVersion: "2.1.0", latestVersion: "2.1.0", updateAvailable: false, packageSpec: npmSpec("claude", "@anthropic-ai/claude-code") });
    const installed = record({ driver: "gemini", name: "gemini", status: "ready", source: "npm-global", installedVersion: "4.0.0", packageSpec: npmSpec("gemini", "@google/gemini-cli") });
    const currentRecords = () => records.map((r) => r.driver === "claude" && upgradedDone ? upgraded : r.driver === "gemini" && installDone ? installed : r);
    const job = (driver: string, action: string) => ({
      id: `job-${driver}-${action}`,
      driver,
      action,
      status: "succeeded",
      command: ["npm", "install", "-g", driver],
      outputTail: "done",
      startedAt: "2026-01-01T00:00:00Z",
      finishedAt: "2026-01-01T00:01:00Z",
    });
    const { wrapper, fake } = makeManager({
      "plugin.agent_lifecycle.scan": () => ({ items: records, scannedAt: "2026-01-01T00:00:00Z", cached: false }),
      "plugin.agent_lifecycle.status": () => ({ items: currentRecords(), activeJobs: [], recentJobs: [] }),
      "plugin.agent_lifecycle.upgrade": () => { upgradeCalls += 1; upgradedDone = true; return { ok: true, job: job("claude", "upgrade"), record: upgraded }; },
      "plugin.agent_lifecycle.install": () => { installCalls += 1; installDone = true; return { ok: true, job: job("gemini", "install"), record: installed }; },
    });

    await settle();
    expect(wrapper.get('[data-test="agents-status-Codex"]').text()).toContain("Ready");
    expect(wrapper.get('[data-test="agents-status-Codex"]').text()).toContain("v1.2.3");
    expect(wrapper.get('[data-test="agents-status-Claude"]').text()).toContain("Update available");
    expect(wrapper.get('[data-test="agents-status-Claude"]').text()).toContain("v2.0.0 → v2.1.0");
    expect(wrapper.get('[data-test="agents-status-Gemini"]').text()).toContain("Not installed");
    expect(wrapper.get('[data-test="agents-status-Qwen"]').text()).toContain("Broken");
    expect(wrapper.get('[data-test="agents-status-Kimi"]').text()).toContain("Built-in (npx/uvx)");
    expect(wrapper.get('[data-test="agents-summary-ready"]').text()).toContain("2 ready");
    expect(wrapper.get('[data-test="agents-summary-upgradable"]').text()).toContain("1 upgradable");
    expect(wrapper.get('[data-test="agents-summary-not-installed"]').text()).toContain("1 not installed");
    expect(wrapper.get('[data-test="agents-row-Gemini"]').text()).toContain("/usr/local/bin/gemini");

    const upgrade = wrapper.get('[data-test="agents-upgrade-Claude"]');
    expect(upgrade.text()).toContain("Upgrade");
    await upgrade.trigger("click");
    await settle();
    expect(fake.calls.filter((entry) => entry.name === "plugin.agent_lifecycle.upgrade").at(-1)?.input).toEqual({ driver: "claude" });
    expect(wrapper.get('[data-test="agents-status-Claude"]').text()).toContain("Ready");
    expect(wrapper.get('[data-test="agents-status-Claude"]').text()).toContain("v2.1.0");
    // The upgrade button unmounts once the record is current; busy is fully released.
    expect(wrapper.find('[data-test="agents-upgrade-Claude"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="agents-doctor-Claude"]').attributes("disabled")).toBeUndefined();

    // Second click really fires a second RPC.
    await wrapper.get('[data-test="agents-install-Gemini"]').trigger("click");
    await settle();
    expect(installCalls).toBe(1);
    expect(fake.calls.filter((entry) => entry.name === "plugin.agent_lifecycle.install").at(-1)?.input).toEqual({ driver: "gemini" });
    expect(wrapper.find('[data-test="agents-install-Gemini"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="agents-doctor-Gemini"]').attributes("disabled")).toBeUndefined();
    expect(upgradeCalls).toBe(1);
  });

  it("checks updates with force and surfaces the offline fallback", async () => {
    const { wrapper, fake } = makeManager({
      "plugin.agent_lifecycle.scan": () => ({ items: [record({})], scannedAt: "2026-01-01T00:00:00Z", cached: true }),
      "plugin.agent_lifecycle.status": () => ({ items: [record({})], activeJobs: [], recentJobs: [] }),
      "plugin.agent_lifecycle.checkUpdates": () => ({ items: [record({})], checkedAt: "2026-01-01T00:02:00Z", offlineFallback: true }),
    });

    await settle();
    await wrapper.get('[data-test="agents-lifecycle-check"]').trigger("click");
    await settle();
    expect(fake.calls.filter((entry) => entry.name === "plugin.agent_lifecycle.checkUpdates").at(-1)?.input).toEqual({ force: true });
    expect(wrapper.find('[data-test="agents-lifecycle-offline"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="agents-lifecycle-offline"]').text()).toContain("offline");
  });

  it("expands Doctor diagnostics with levels, hints, suggested action and last command output", async () => {
    const { wrapper, fake } = makeManager({
      "plugin.agent_lifecycle.scan": () => ({ items: [record({ status: "broken", installedVersion: "1.0.0" })], scannedAt: "2026-01-01T00:00:00Z", cached: false }),
      "plugin.agent_lifecycle.status": () => ({
        items: [record({ status: "broken", installedVersion: "1.0.0" })],
        activeJobs: [],
        recentJobs: [{ id: "j1", driver: "codex", action: "install", status: "failed", command: ["npm", "install", "-g", "@openai/codex"], outputTail: "npm ERR! network", startedAt: "2026-01-01T00:00:00Z" }],
      }),
      "plugin.agent_lifecycle.doctor": () => ({
        driver: "codex",
        healthy: false,
        record: record({ status: "broken", installedVersion: "1.0.0" }),
        checks: [
          { code: "binary", level: "error", message: "Binary not executable", hint: "Reinstall the package" },
          { code: "version", level: "warn", message: "Version unreadable" },
          { code: "path", level: "ok", message: "PATH contains the binary" },
        ],
        suggestedAction: "install",
      }),
    });

    await settle();
    const doctor = wrapper.get('[data-test="agents-doctor-Codex"]');
    await doctor.trigger("click");
    await settle();
    expect(fake.calls.filter((entry) => entry.name === "plugin.agent_lifecycle.doctor").at(-1)?.input).toEqual({ driver: "codex" });
    expect(wrapper.get('[data-test="agents-doctor-suggested-Codex"]').text()).toContain("Suggested: install");
    const checks = wrapper.findAll('[data-test="agents-doctor-check-Codex"]');
    expect(checks).toHaveLength(3);
    expect(checks[0]!.text()).toContain("Binary not executable");
    expect(checks[0]!.text()).toContain("Reinstall the package");
    expect(checks[1]!.text()).toContain("Version unreadable");
    expect(wrapper.get('[data-test="agents-last-command-Codex"]').text()).toContain("npm ERR! network");
    expect(doctor.attributes("disabled")).toBeUndefined();

    // Collapse again without a second doctor RPC.
    const before = fake.calls.filter((entry) => entry.name === "plugin.agent_lifecycle.doctor").length;
    await doctor.trigger("click");
    await settle();
    expect(wrapper.find('[data-test="agents-doctor-panel-Codex"]').exists()).toBe(false);
    expect(fake.calls.filter((entry) => entry.name === "plugin.agent_lifecycle.doctor")).toHaveLength(before);
  });

  it("degrades silently to the existing manager when the lifecycle plugin is missing", async () => {
    const { wrapper } = makeManager({
      "plugin.agent_lifecycle.scan": () => { throw new Error("unknown rpc: plugin.agent_lifecycle.scan"); },
      "plugin.agent_lifecycle.status": () => { throw new Error("unknown rpc"); },
      "plugin.agent_lifecycle.checkUpdates": () => { throw new Error("unknown rpc"); },
    });

    await settle();
    expect(wrapper.find('[data-test="agents-lifecycle-summary"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="agents-lifecycle-check"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="agents-row-Codex"]').exists()).toBe(true);
    expect(wrapper.text()).not.toContain("Failed to load");
    // Existing edit/remove flow untouched.
    expect(wrapper.find('[data-test="agents-edit-Codex"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="agents-remove-Codex"]').exists()).toBe(true);
  });
});
