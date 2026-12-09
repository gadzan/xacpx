import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { flushPromises, mount } from "@vue/test-utils";
import { createMemoryHistory, createRouter } from "vue-router";

import PermissionSelector from "../../components/PermissionSelector.vue";
import ToolDetail from "../../components/ToolDetail.vue";
import TranscriptJumpLatest from "../../components/TranscriptJumpLatest.vue";
import InviteView from "../../views/InviteView.vue";
import LoginView from "../../views/LoginView.vue";
import { useAuthStore } from "../../stores/auth";

import toolDetailSource from "../../components/ToolDetail.vue?raw";
import permissionSource from "../../components/PermissionSelector.vue?raw";
import jumpSource from "../../components/TranscriptJumpLatest.vue?raw";

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as unknown as Response;
}

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/login", name: "login", component: { template: "<div />" } },
      { path: "/invite/:code", name: "invite", component: { template: "<div />" } },
      { path: "/", name: "dashboard", component: { template: "<div />" } },
    ],
  });
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/config") {
      return json({
        hostMode: "relay",
        auth: { required: true, mode: "token" },
        capabilities: { multiInstance: true, pairing: true, invites: true, webPush: false, relayUpdate: false, agentDirectory: true, terminal: true, desktop: false },
        defaultInstanceId: "local",
      });
    }
    if (url === "/api/invites/redeem") {
      return json({ token: "redeemed-secret", username: "guest" });
    }
    return json({});
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("ToolDetail danger color fix", () => {
  it("uses rgb(var(--c-danger-text)) instead of the undefined --danger-text token", () => {
    const wrapper = mount(ToolDetail, {
      props: { error: "permission denied", locale: "en" },
    });
    expect(wrapper.get(".tool-detail-error").text()).toContain("permission denied");
    expect(toolDetailSource).toContain("color: rgb(var(--c-danger-text))");
    expect(toolDetailSource).not.toContain("var(--danger-text)");
  });
});

describe("PermissionSelector inherited vs default clarity", () => {
  it("distinguishes inherited trigger wording from the explicit default option description", async () => {
    const wrapper = mount(PermissionSelector, {
      props: { modelValue: "default", inherited: true, locale: "en" },
      attachTo: document.body,
    });
    const trigger = wrapper.get('[data-test="composer-permission-trigger"]');
    expect(trigger.classes()).toContain("is-inherited");
    expect(trigger.attributes("title")).toContain("No override for this session; the machine policy applies.");
    expect(trigger.attributes("title")).not.toContain("asks when needed");
    expect(permissionSource).toContain(".perm-trigger.is-inherited");
    expect(permissionSource).toContain("border-style: dashed");

    await trigger.trigger("click");
    await flushPromises();
    const defaultOption = wrapper.get('[data-test="permission-option"][data-permission-mode="default"]');
    expect(defaultOption.text()).toContain("Reads go through automatically");
    expect(defaultOption.text()).not.toContain("No override for this session");
    wrapper.unmount();
  });

  it("uses truthful Chinese wording for both inherited trigger and default option", async () => {
    const wrapper = mount(PermissionSelector, {
      props: { modelValue: "default", inherited: true, locale: "zh" },
      attachTo: document.body,
    });
    const trigger = wrapper.get('[data-test="composer-permission-trigger"]');
    expect(trigger.attributes("title")).toContain("本会话未单独设置，按这台机器的策略执行。");
    expect(trigger.attributes("title")).not.toContain("需要时会请求确认");

    await trigger.trigger("click");
    await flushPromises();
    const defaultOption = wrapper.get('[data-test="permission-option"][data-permission-mode="default"]');
    expect(defaultOption.text()).toContain("读取自动放行；写文件与执行命令前由你确认。");
    wrapper.unmount();
  });
});

describe("InviteView and LoginView error & copy cleanup", () => {
  it("clears stale login errors on InviteView mount and exposes an idle back-to-login link", async () => {
    const auth = useAuthStore();
    auth.error = "invalid-token";

    const router = makeRouter();
    await router.push("/invite/abc123");
    await router.isReady();
    const wrapper = mount(InviteView, { global: { plugins: [router] } });
    await flushPromises();

    expect(auth.error).toBe("");
    const back = wrapper.get('[data-test="invite-idle-back-to-login"]');
    expect(back.attributes("href")).toBe("/login");

    // Simulate another error sneaking into auth before redeem succeeds.
    auth.error = "stale-error";
    await wrapper.get('[data-test="redeem"]').trigger("click");
    await flushPromises();
    expect(auth.error).toBe("");
    expect(wrapper.find('[data-test="invite-token"]').text()).toBe("redeemed-secret");
  });

  it("removes the hidden fallback textarea in finally when execCommand throws on LoginView and InviteView", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn(async () => { throw new Error("blocked"); }) },
    });
    Object.defineProperty(document, "execCommand", {
      configurable: true,
      value: vi.fn(() => { throw new Error("execCommand failed"); }),
    });

    const router = makeRouter();
    await router.push("/login");
    await router.isReady();
    const login = mount(LoginView, { global: { plugins: [router] }, attachTo: document.body });
    await flushPromises();
    await login.get('[data-test="copy-command"]').trigger("click");
    await flushPromises();
    expect(document.body.querySelectorAll("textarea")).toHaveLength(0);
    login.unmount();

    await router.push("/invite/xyz789");
    await router.isReady();
    const invite = mount(InviteView, { global: { plugins: [router] }, attachTo: document.body });
    await flushPromises();
    await invite.get('[data-test="redeem"]').trigger("click");
    await flushPromises();
    await invite.get('[data-test="copy-token"]').trigger("click");
    await flushPromises();
    expect(document.body.querySelectorAll("textarea")).toHaveLength(0);
    invite.unmount();
  });
});

describe("TranscriptJumpLatest compositor lift animation", () => {
  it("animates the mobile toast lift via transform keyframes rather than transitioning bottom", () => {
    const wrapper = mount(TranscriptJumpLatest, {
      props: { visible: true, locale: "en" },
    });
    expect(wrapper.find('[data-test="jump-latest"]').exists()).toBe(true);
    expect(jumpSource).not.toContain("bottom 220ms");
    expect(jumpSource).toContain("@keyframes jump-latest-lift");
    expect(jumpSource).toContain("transform: translateY(4rem)");
    const liftIndex = jumpSource.indexOf("animation: jump-latest-lift 220ms var(--ease);");
    const reduceIndex = jumpSource.indexOf("body:has(.global-toast-host .global-toast) .jump-latest { animation: none; }");
    expect(liftIndex).toBeGreaterThan(-1);
    expect(reduceIndex).toBeGreaterThan(liftIndex);
  });
});
