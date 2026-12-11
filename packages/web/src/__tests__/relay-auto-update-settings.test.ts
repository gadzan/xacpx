// packages/web/src/__tests__/relay-auto-update-settings.test.ts
// Wave 29 phase 3: Relay settings card shows the hub idle auto-update
// status. The hub has no admin role, so the web surface is read-only:
// state/reason/window/versions plus the trusted local CLI hint. There is
// no switch, input, or save button — writes happen only via
// `xacpx-relay auto-update set` on the hub machine.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { flushPromises, mount } from "@vue/test-utils";
import { createMemoryHistory, createRouter } from "vue-router";
import SettingsView from "../views/SettingsView.vue";
import { useAuthStore } from "../stores/auth";

vi.mock("../lib/use-confirm", () => ({ confirm: vi.fn(async () => true) }));
vi.mock("../lib/session-tail-cache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/session-tail-cache")>()),
  clearTailCache: vi.fn(async () => {}),
}));

const CONFIG = {
  hostMode: "relay",
  auth: { required: true, mode: "token" },
  capabilities: { multiInstance: true, pairing: true, invites: true, webPush: false, relayUpdate: true, agentDirectory: true, terminal: true, desktop: false },
  defaultInstanceId: "local",
};

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as unknown as Response;
}
function rpcEnvelope(data: unknown): Response {
  return { ok: true, status: 200, json: async () => ({ ok: true, data }) } as unknown as Response;
}

const requests: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
let autoUpdateAnswer: Record<string, unknown> = {
  enabled: false,
  window: { startHour: 2, durationHours: 4 },
  quietPeriodSeconds: 300,
  runtime: "supported",
  blockReason: "disabled",
  currentVersion: "0.14.0",
  latestVersion: "0.15.0",
  failureCount: 0,
};
const WRITE_HINT = "xacpx-relay auto-update set --enable/--disable";

function installFetch(): void {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : undefined;
    requests.push({ url, method, body });
    if (url === "/api/config") return json(CONFIG);
    if (url === "/api/version") return json({ current: "0.14.0", latest: "0.15.0", updateAvailable: true });
    if (url === "/api/relay/auto-update" && method === "GET") {
      return json({ autoUpdate: autoUpdateAnswer, writable: false, writeHint: WRITE_HINT });
    }
    if (url === "/api/rpc") {
      const probe = typeof body?.name === "string" &&
        (body.name.startsWith("plugin.agent_net.") || body.name.startsWith("plugin.remote_ctrl.") || body.name.startsWith("plugin.usage."));
      if (probe) return json({ ok: false, error: "unknown rpc" }, 404);
      if (body?.name === "remote.instances.list") return rpcEnvelope({ instances: [{ instanceId: "studio", name: "Studio", online: true, capabilities: [] }] });
      if (body?.name === "workspaces.list") return rpcEnvelope({ workspaces: [] });
      if (body?.name === "threads.list") return rpcEnvelope({ items: [] });
      if (body?.name === "remote.agents.list") return rpcEnvelope({});
      if (body?.name === "plugins.list") return rpcEnvelope({ plugins: [] });
      if (body?.name === "plugins.set") return rpcEnvelope({ plugin: {} });
      return json({ ok: true, data: {} });
    }
    return json({});
  }));
}

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/settings", component: { template: "<div />" } },
      { path: "/login", component: { template: "<div />" } },
      { path: "/", component: { template: "<div />" } },
    ],
  });
}

async function mountSettings() {
  useAuthStore().account = { username: "owner" };
  const router = makeRouter();
  await router.push("/settings");
  await router.isReady();
  const wrapper = mount(SettingsView, { global: { plugins: [router] } });
  await flushPromises();
  await wrapper.get('[data-test="settings-nav-general"]').trigger("click");
  await flushPromises();
  return wrapper;
}

beforeEach(() => {
  setActivePinia(createPinia());
  requests.length = 0;
  autoUpdateAnswer = {
    enabled: false,
    window: { startHour: 2, durationHours: 4 },
    quietPeriodSeconds: 300,
    runtime: "supported",
    blockReason: "disabled",
    currentVersion: "0.14.0",
    latestVersion: "0.15.0",
    failureCount: 0,
  };
  installFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("SettingsView relay auto-update (read-only)", () => {
  it("shows Off state, reason, window/quiet and the local CLI hint; no write controls", async () => {
    const wrapper = await mountSettings();
    expect(wrapper.find('[data-test="relay-auto-update"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="relay-auto-update-state"]').text()).toBe("Off");
    expect(wrapper.get('[data-test="relay-auto-update-reason"]').text()).toContain("off");
    expect(wrapper.get('[data-test="relay-auto-window"]').text()).toContain("2:00 +4h");
    expect(wrapper.get('[data-test="relay-auto-quiet"]').text()).toContain("300s");
    expect(wrapper.get('[data-test="relay-auto-update-readonly"]').text()).toContain("xacpx-relay auto-update set");
    expect(wrapper.find('[data-test="relay-auto-update-switch"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="relay-auto-save"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="relay-auto-window-start"]').exists()).toBe(false);
    expect(requests.some((entry) => entry.method === "PATCH")).toBe(false);
  });

  it("dev runtime explains why it is unavailable", async () => {
    autoUpdateAnswer = { ...autoUpdateAnswer, runtime: "dev", blockReason: "dev" };
    const wrapper = await mountSettings();
    expect(wrapper.get('[data-test="relay-auto-update-unsupported"]').text()).toContain("dev");
  });

  it("unsupported runtime explains the systemd Restart=on-success requirement", async () => {
    autoUpdateAnswer = { ...autoUpdateAnswer, runtime: "unsupported", blockReason: "unsupported" };
    const wrapper = await mountSettings();
    expect(wrapper.get('[data-test="relay-auto-update-unsupported"]').text()).toContain("Restart=on-success");
  });

  it("enabled hub shows On without any write path", async () => {
    autoUpdateAnswer = { ...autoUpdateAnswer, enabled: true, blockReason: "busy" };
    const wrapper = await mountSettings();
    expect(wrapper.get('[data-test="relay-auto-update-state"]').text()).toBe("On");
    expect(wrapper.get('[data-test="relay-auto-update-reason"]').text()).toContain("busy");
    expect(requests.some((entry) => entry.method === "PATCH")).toBe(false);
  });
});
