import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { flushPromises, mount } from "@vue/test-utils";
import { createMemoryHistory, createRouter, type Router } from "vue-router";
import InviteView from "../../views/InviteView.vue";
import LoginView from "../../views/LoginView.vue";
import SettingsView from "../../views/SettingsView.vue";
import { useAuthStore } from "../../stores/auth";
import { useThemeStore } from "../../stores/theme";
import { useThreadStore } from "../../thread/store";
import { deferred } from "./helpers";

vi.mock("../../lib/use-confirm", () => ({ confirm: vi.fn(async () => true) }));
// The cache clear is exercised through its UI only; the real IndexedDB write would
// outlive a fake-timer test and keep its promise pending forever.
vi.mock("../../lib/session-tail-cache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/session-tail-cache")>()),
  clearTailCache: vi.fn(async () => {}),
}));

import { confirm } from "../../lib/use-confirm";

const CONFIG = {
  hostMode: "relay",
  auth: { required: true, mode: "token" },
  capabilities: { multiInstance: true, pairing: true, invites: true, webPush: false, relayUpdate: false, agentDirectory: true, terminal: true, desktop: false },
  defaultInstanceId: "local",
};

const LOCAL_CONFIG = {
  ...CONFIG,
  hostMode: "local",
  auth: { required: false, mode: "none" },
};

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as unknown as Response;
}

/** Per-test answers for the endpoints these three views call. Each entry is a
 *  function so a test can stall, fail, or resolve it mid-flight. */
const api = {
  config: (): Response | Promise<Response> => json(CONFIG),
  login: (): Response | Promise<Response> => json({ username: "owner" }),
  redeem: (): Response | Promise<Response> => json({ token: "invite-token", username: "guest" }),
  version: (): Response | Promise<Response> => json({ current: "1.0.0", latest: null, updateAvailable: false }),
  logout: (): Response | Promise<Response> => json({}),
  instances: (): Response | Promise<Response> => json({ ok: true, data: { instances: [{ instanceId: "studio", name: "Studio", online: true, capabilities: [] }] } }),
};

const requests: Array<{ url: string; body?: Record<string, unknown> }> = [];

function installFetch(): void {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : undefined;
    requests.push({ url, body });
    if (url === "/api/config") return api.config();
    if (url === "/api/login") return api.login();
    if (url === "/api/logout") return api.logout();
    if (url === "/api/invites/redeem") return api.redeem();
    if (url === "/api/version") return api.version();
    if (url === "/api/rpc") {
      if (body?.name === "remote.instances.list") return api.instances();
      if (body?.name === "workspaces.list") return json({ ok: true, data: { workspaces: [] } });
      if (body?.name === "threads.list") return json({ ok: true, data: { items: [] } });
      return json({ ok: true, data: {} });
    }
    return json({});
  }));
}

function makeRouter(): Router {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/login", name: "login", component: { template: "<div />" } },
      { path: "/invite/:code", name: "invite", component: { template: "<div />" } },
      { path: "/settings", name: "settings", component: { template: "<div />" } },
      { path: "/__rescue", name: "rescue", component: { template: "<div />" } },
      { path: "/", name: "dashboard", component: { template: "<div />" } },
    ],
  });
}

async function mountAt(view: typeof LoginView, path: string) {
  const router = makeRouter();
  await router.push(path);
  await router.isReady();
  const wrapper = mount(view, { global: { plugins: [router] } });
  await flushPromises();
  return { wrapper, router };
}

/** Switch the runtime host description before the view reads it on mount. */
function runtimeConfig(next: typeof CONFIG): void {
  api.config = () => json(next);
}

function callsTo(url: string): number {
  return requests.filter((entry) => entry.url === url).length;
}

beforeEach(() => {
  setActivePinia(createPinia());
  requests.length = 0;
  api.config = () => json(CONFIG);
  api.login = () => json({ username: "owner" });
  api.redeem = () => json({ token: "invite-token", username: "guest" });
  api.version = () => json({ current: "1.0.0", latest: null, updateAvailable: false });
  api.logout = () => json({});
  api.instances = () => json({ ok: true, data: { instances: [{ instanceId: "studio", name: "Studio", online: true, capabilities: [] }] } });
  vi.mocked(confirm).mockResolvedValue(true);
  installFetch();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function stubClipboard(writeText: ((value: string) => Promise<void>) | null): void {
  Object.defineProperty(navigator, "clipboard", { value: writeText ? { writeText } : undefined, configurable: true });
}

describe("LoginView", () => {
  it("keeps the submit shortcut out of an IME composition", async () => {
    const { wrapper } = await mountAt(LoginView, "/login");
    const input = wrapper.get('[data-test="token-input"]').element;

    input.dispatchEvent(new CompositionEvent("compositionstart"));
    const composing = new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true });
    input.dispatchEvent(composing);
    expect(composing.defaultPrevented).toBe(true);

    input.dispatchEvent(new CompositionEvent("compositionend"));
    const plain = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    input.dispatchEvent(plain);
    expect(plain.defaultPrevented).toBe(false);
  });

  it("locks the form while a sign-in is in flight and never re-posts", async () => {
    const gate = deferred<Response>();
    api.login = () => gate.promise;
    const { wrapper } = await mountAt(LoginView, "/login");

    await wrapper.get('[data-test="token-input"]').setValue("secret-token");
    await wrapper.get('[data-test="login-window"]').trigger("submit");
    await wrapper.get('[data-test="login-window"]').trigger("submit");
    await flushPromises();

    expect(callsTo("/api/login")).toBe(1);
    expect(wrapper.get('[data-test="login-window"]').attributes("aria-busy")).toBe("true");
    expect(wrapper.get('[data-test="signin"]').attributes("disabled")).toBeDefined();
    expect(wrapper.get('[data-test="token-input"]').attributes("disabled")).toBeDefined();

    gate.resolve(json({ username: "owner" }));
    await flushPromises();
    expect(wrapper.get('[data-test="login-window"]').attributes("aria-busy")).toBe("false");
  });

  it("shows the failure in place, keeps the typed token, and clears it on the next edit", async () => {
    api.login = () => json({ error: "invalid-token" }, 401);
    const { wrapper } = await mountAt(LoginView, "/login");

    await wrapper.get('[data-test="token-input"]').setValue("stale-token");
    await wrapper.get('[data-test="login-window"]').trigger("submit");
    await flushPromises();

    const alert = wrapper.get('[data-test="login-error"]');
    expect(alert.attributes("role")).toBe("alert");
    expect(alert.text()).toContain("invalid");
    expect((wrapper.get('[data-test="token-input"]').element as HTMLInputElement).value).toBe("stale-token");

    await wrapper.get('[data-test="token-input"]').setValue("stale-token-2");
    await flushPromises();
    expect(wrapper.find('[data-test="login-error"]').exists()).toBe(false);
  });

  it("reports copy success and copy failure instead of a silent icon flip", async () => {
    stubClipboard(async () => {});
    const { wrapper } = await mountAt(LoginView, "/login");

    await wrapper.get('[data-test="copy-command"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="copy-command-state"]').text()).toBe("Copied");

    stubClipboard(null);
    await wrapper.get('[data-test="copy-command"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="copy-command-state"]').text()).toBe("Copy failed");
  });

  it("sends a token-free local host straight to the dashboard", async () => {
    runtimeConfig(LOCAL_CONFIG);
    const { router } = await mountAt(LoginView, "/login?redirect=/__rescue");
    await flushPromises();

    expect(router.currentRoute.value.fullPath).toBe("/__rescue");
    expect(useAuthStore().account?.username).toBe("local");
  });
});

describe("InviteView", () => {
  it("redeems only on click, then shows the token with copy feedback", async () => {
    stubClipboard(async () => {});
    const { wrapper } = await mountAt(InviteView, "/invite/abc123");

    expect(callsTo("/api/invites/redeem")).toBe(0);
    await wrapper.get('[data-test="redeem"]').trigger("click");
    await flushPromises();
    expect(callsTo("/api/invites/redeem")).toBe(1);

    expect(wrapper.get('[data-test="invite-token"]').text()).toBe("invite-token");
    await wrapper.get('[data-test="copy-token"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="copy-token-state"]').text()).toBe("Copied");
  });

  it("keeps the retry only for failures that are not a dead code", async () => {
    api.redeem = () => json({ error: "invalid-code" }, 400);
    const { wrapper } = await mountAt(InviteView, "/invite/spent");
    await wrapper.get('[data-test="redeem"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="invite-error"]').text()).toContain("invalid");
    expect(wrapper.find('[data-test="invite-retry"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="back-to-login"]').exists()).toBe(true);
  });

  it("offers a retry for a transient failure and redeems again", async () => {
    api.redeem = () => json({ error: "too-many-attempts" }, 429);
    const { wrapper } = await mountAt(InviteView, "/invite/abc123");
    await wrapper.get('[data-test="redeem"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="invite-error"]').text()).toContain("Too many attempts");

    api.redeem = () => json({ token: "invite-token", username: "guest" });
    await wrapper.get('[data-test="invite-retry"]').trigger("click");
    await flushPromises();
    expect(callsTo("/api/invites/redeem")).toBe(2);
    expect(wrapper.get('[data-test="invite-token"]').text()).toBe("invite-token");
  });

  it("keeps one request per click and reports a failed sign-in in place", async () => {
    const gate = deferred<Response>();
    api.redeem = () => gate.promise;
    const { wrapper } = await mountAt(InviteView, "/invite/abc123");

    await wrapper.get('[data-test="redeem"]').trigger("click");
    await wrapper.get('[data-test="redeem"]').trigger("click");
    await flushPromises();
    expect(callsTo("/api/invites/redeem")).toBe(1);
    expect(wrapper.get('[data-test="invite-window"]').attributes("aria-busy")).toBe("true");

    gate.resolve(json({ token: "invite-token", username: "guest" }));
    await flushPromises();
    api.login = () => json({ error: "invalid-token" }, 401);
    await wrapper.get('[data-test="signin"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="signin-error"]').text()).toContain("invalid");
  });
});

function mountSettings() {
  useAuthStore().account = { username: "owner" };
  return mountAt(SettingsView, "/settings");
}

describe("SettingsView", () => {
  it("reads as grouped cards: account, appearance, notifications, instances, cache, relay", async () => {
    const { wrapper } = await mountSettings();
    await flushPromises();

    expect(wrapper.get('[data-test="settings-account-name"]').text()).toBe("owner");
    expect(wrapper.find('[data-test="logout"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="theme-setting"]').text()).toContain("Dark");
    expect(wrapper.get('[data-test="language-setting"]').text()).toContain("English");
    expect(wrapper.find('[data-test="notif-setting"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="instance-settings"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="tail-cache-setting"]').text()).toContain("Max events");
    expect(wrapper.get('[data-test="relay-setting"]').text()).toContain("Relay v1.0.0");

    // The relay version is its own card: it must not ride along in the account row.
    expect(wrapper.get('[data-test="account-setting"]').text()).not.toContain("Relay v");

    await flushPromises();
    expect(wrapper.get('[data-test="instance-settings"]').text()).toContain("studio");
  });

  it("offers system, dark and light theme choices with pressed state and persistence", async () => {
    localStorage.removeItem("relay-theme");
    const { wrapper } = await mountSettings();
    await flushPromises();
    const theme = useThemeStore();
    const system = wrapper.get('[data-test="theme-system"]');
    const dark = wrapper.get('[data-test="theme-dark"]');
    const light = wrapper.get('[data-test="theme-light"]');
    expect(system.text()).toBe("System");
    expect(dark.text()).toBe("Dark");
    expect(light.text()).toBe("Light");
    expect(system.attributes("aria-pressed")).toBe("true");
    expect(dark.attributes("aria-pressed")).toBe("false");
    expect(light.attributes("aria-pressed")).toBe("false");

    await dark.trigger("click");
    expect(theme.preference).toBe("dark");
    expect(localStorage.getItem("relay-theme")).toBe("dark");
    expect(dark.attributes("aria-pressed")).toBe("true");
    expect(system.attributes("aria-pressed")).toBe("false");
    expect(light.attributes("aria-pressed")).toBe("false");

    await light.trigger("click");
    expect(theme.preference).toBe("light");
    expect(localStorage.getItem("relay-theme")).toBe("light");
    expect(light.attributes("aria-pressed")).toBe("true");
    expect(dark.attributes("aria-pressed")).toBe("false");

    await system.trigger("click");
    expect(theme.preference).toBe("system");
    expect(localStorage.getItem("relay-theme")).toBe("system");
    expect(system.attributes("aria-pressed")).toBe("true");
    expect(document.documentElement.classList.contains("dark")).toBe(theme.mode === "dark");
    localStorage.removeItem("relay-theme");
  });

  it("reports a version failure, retries in place, and drops a stale answer", async () => {
    const first = deferred<Response>();
    api.version = () => first.promise;
    const { wrapper } = await mountSettings();
    await flushPromises();

    first.resolve(json({ error: "boom" }, 500));
    await flushPromises();
    expect(wrapper.find('[data-test="relay-error"]').exists()).toBe(true);

    api.version = () => json({ current: "2.0.0", latest: "2.1.0", updateAvailable: true });
    await wrapper.get('[data-test="relay-refresh"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="relay-version"]').text()).toContain("2.0.0");
    expect(wrapper.find('[data-test="relay-error"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="relay-update"]').text()).toContain("2.1.0");
  });

  it("reports an instance-load failure and recovers on retry", async () => {
    api.instances = () => json({ ok: false, error: "boom" }, 500);
    const { wrapper } = await mountSettings();
    await flushPromises();
    expect(wrapper.find('[data-test="instances-error"]').exists()).toBe(true);

    const store = useThreadStore();
    api.instances = () => json({ ok: true, data: { instances: [{ instanceId: "studio", name: "Studio", online: true, capabilities: [] }] } });
    await wrapper.get('[data-test="instances-retry"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="instances-error"]').exists()).toBe(false);
    expect(store.data.remoteInstances.map((entry) => entry.instanceId)).toEqual(["studio"]);
  });

  it("confirms a cache clear briefly and never leaves its timer behind", async () => {
    vi.useFakeTimers();
    const { wrapper } = await mountSettings();
    await vi.advanceTimersByTimeAsync(0);
    await flushPromises();

    await wrapper.get('[data-test="tail-cache-clear"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="tail-cache-clear"]').text()).toContain("Cleared");

    await vi.advanceTimersByTimeAsync(1600);
    expect(wrapper.get('[data-test="tail-cache-clear"]').text()).toContain("Clear");

    await wrapper.get('[data-test="tail-cache-clear"]').trigger("click");
    await flushPromises();
    wrapper.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("locks the sign-out and only runs it after the confirm", async () => {
    vi.mocked(confirm).mockResolvedValueOnce(false);
    const { wrapper, router } = await mountSettings();
    await flushPromises();
    await wrapper.get('[data-test="logout"]').trigger("click");
    await flushPromises();
    expect(callsTo("/api/logout")).toBe(0);
    expect(router.currentRoute.value.name).toBe("settings");

    vi.mocked(confirm).mockResolvedValueOnce(true);
    const gate = deferred<Response>();
    api.logout = () => gate.promise;
    await wrapper.get('[data-test="logout"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="logout"]').attributes("disabled")).toBeDefined();
    expect(callsTo("/api/logout")).toBe(1);

    gate.resolve(json({}));
    await flushPromises();
    expect(router.currentRoute.value.name).toBe("login");
  });
});
