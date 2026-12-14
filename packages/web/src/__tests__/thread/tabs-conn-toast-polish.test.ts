import { describe, expect, it, onTestFinished, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { nextTick } from "vue";
import CenterTabStrip from "../../components/CenterTabStrip.vue";
import ConnectionBadge from "../../components/ConnectionBadge.vue";
import MobileConnStrip from "../../components/MobileConnStrip.vue";
import ToastHost from "../../components/ToastHost.vue";
import type { CenterTabDisplay } from "../../lib/center-tabs";
import type { ThreadEngine } from "../../thread/store";
import { PluginUIHost } from "../../thread/plugin-ui";

type PolishedTab = CenterTabDisplay & { running?: boolean; unread?: boolean };

function toastFixture(locale = "en") {
  const store = {
    pane: () => undefined,
    data: { recentThreads: [] },
    threadsFor: () => [],
    instanceNameFor: () => "e2e",
    subscribe: () => () => {},
  } as unknown as ThreadEngine;
  const host = new PluginUIHost({
    store,
    safeMode: false,
    getState: () => ({ safeMode: false, activeScope: null, activeView: null, locale, theme: "dark" }),
  });
  const wrapper = mount(ToastHost, {
    props: { store, host, locale, activeScope: null },
    attachTo: document.body,
  });
  onTestFinished(() => {
    wrapper.unmount();
    host.dispose();
    document.body.innerHTML = "";
  });
  return { host, wrapper };
}

describe("CenterTabStrip polish", () => {
  const tabs: PolishedTab[] = [
    { id: "chat", kind: "chat", title: "Release notes", closable: false },
    {
      id: "file:README.md",
      kind: "file",
      title: "README.md",
      path: "src/components/a-very-long-directory-name/README.md",
      closable: true,
      running: true,
      unread: true,
      dirty: true,
    },
    { id: "diff:b.ts", kind: "diff", title: "b.ts Δ", path: "src/b.ts", closable: true, hint: "src/b.ts · Changes" },
  ];

  it("keeps the full identity in the tooltip and keeps status readable", () => {
    const wrapper = mount(CenterTabStrip, { props: { tabs, activeId: "file:README.md", locale: "zh" } });
    const file = wrapper.get('[data-test="center-tab-file"]');
    expect(file.attributes("title")).toBe("src/components/a-very-long-directory-name/README.md");
    expect(file.get(".center-tab-main").attributes("aria-label")).toBe("README.md · 运行中 · 未读 · 未保存");
    expect(wrapper.find('[data-test="center-tab-running"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="center-tab-unread"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="center-tab-dirty"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="center-tab-file"] [data-test="center-tab-close"]').attributes("title")).toBeTruthy();
    expect(wrapper.find('[data-test="center-tab-chat"] [data-test="center-tab-close"]').exists()).toBe(false);
  });

  it("keeps a diff hint as the full tooltip", () => {
    const wrapper = mount(CenterTabStrip, { props: { tabs, activeId: "diff:b.ts" } });
    expect(wrapper.get('[data-test="center-tab-diff"]').attributes("title")).toBe("src/b.ts · Changes");
  });
});

describe("connection polish", () => {
  it("keeps a healthy connection silent and only speaks up when something is wrong", async () => {
    const wrapper = mount(ConnectionBadge, { props: { status: "online", locale: "zh" } });
    expect(wrapper.find('[data-test="connection-badge"]').exists()).toBe(false);
    expect(wrapper.find('.connection-dot').exists()).toBe(false);

    await wrapper.setProps({ status: "connecting" });
    expect(wrapper.get('[data-test="connection-badge"]').text()).toContain("连接中");

    await wrapper.setProps({ status: "online" });
    expect(wrapper.find('[data-test="connection-badge"]').exists()).toBe(false);
  });

  it("renders a restrained status pill with a polite live label", async () => {
    const wrapper = mount(ConnectionBadge, { props: { status: "reconnecting", locale: "zh" } });
    const badge = wrapper.get('[data-test="connection-badge"]');
    expect(badge.attributes("role")).toBe("status");
    expect(badge.attributes("aria-live")).toBe("polite");
    expect(badge.classes()).toContain("is-reconnecting");
    expect(badge.text()).toContain("重连中");
    expect(badge.attributes("title")).toContain("自动重连");

    await wrapper.setProps({ status: "offline" });
    expect(wrapper.find('[data-test="connection-badge"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="connection-badge"]').text()).toContain("离线");
    expect(wrapper.get('[data-test="connection-badge"]').attributes("title")).toContain("网络恢复");
  });

  it("debounces a manual retry and resets when the status changes", async () => {
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    const retry = vi.fn();
    const wrapper = mount(MobileConnStrip, { props: { status: "offline", retry } });
    const button = wrapper.get('[data-test="mobile-connection-retry"]');
    expect(wrapper.text()).toContain("You're offline");
    expect(button.text()).toContain("Retry");

    await button.trigger("click");
    expect(retry).toHaveBeenCalledTimes(1);
    expect((button.element as HTMLButtonElement).disabled).toBe(true);
    expect(button.text()).toContain("Retrying");

    await button.trigger("click");
    expect(retry).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(900);
    await nextTick();
    expect((button.element as HTMLButtonElement).disabled).toBe(false);

    await wrapper.setProps({ status: "online" });
    expect(wrapper.find('[data-test="mobile-connection-strip"]').exists()).toBe(false);
  });

  it("uses the locale for the mobile status copy and hides destructive reload when no safe retry is provided", async () => {
    const withoutRetry = mount(MobileConnStrip, { props: { status: "reconnecting", locale: "zh" } });
    expect(withoutRetry.text()).toContain("连接中断，正在重新连接");
    expect(withoutRetry.find('[data-test="mobile-connection-retry"]').exists()).toBe(false);
    expect(withoutRetry.get('[data-test="mobile-connection-strip"]').attributes("aria-live")).toBe("polite");

    const retry = vi.fn();
    const withRetry = mount(MobileConnStrip, { props: { status: "connecting", locale: "zh", retry } });
    expect(withRetry.find('[data-test="mobile-connection-retry"]').exists()).toBe(false);
    await withRetry.setProps({ status: "reconnecting" });
    expect(withRetry.get('[data-test="mobile-connection-retry"]').text()).toContain("重试");
  });
});

describe("ToastHost polish", () => {
  it("shows the newest four toasts with full text and a labelled close button", async () => {
    const { host } = toastFixture();
    host.toast("One", { tone: "success" });
    host.toast("Two", { tone: "error" });
    host.toast("Three", { tone: "info" });
    host.toast("Four", { tone: "success" });
    host.toast("A very long toast message that must remain whole and wrap on a narrow screen without being clipped by the host", { tone: "info" });
    await nextTick();

    const region = document.querySelector('[data-test="global-toast-host"]');
    expect(region?.getAttribute("aria-live")).toBe("polite");
    expect(document.querySelectorAll('[data-test="global-toast"]')).toHaveLength(4);
    expect(document.querySelectorAll('[data-test="global-toast-icon"]')).toHaveLength(4);
    const message = [...document.querySelectorAll<HTMLElement>('[data-test="global-toast-message"]')].at(-1);
    expect(message?.textContent).toContain("A very long toast message");
    expect(message?.title).toContain("without being clipped");
    const dismiss = document.querySelector<HTMLButtonElement>('[data-test="global-toast-dismiss"]');
    expect(dismiss?.getAttribute("aria-label")).toBe("Dismiss notification");
  });

  it("runs the action and dismisses through the queue", async () => {
    const { host } = toastFixture();
    const run = vi.fn();
    host.toast("Plugin ready", { tone: "success", action: { label: "Details", run } });
    host.toast("Dismiss me", { tone: "info" });
    await nextTick();

    const action = document.querySelector<HTMLButtonElement>('[data-test="global-toast-action"]');
    expect(action?.textContent).toContain("Details");
    action?.click();
    expect(run).toHaveBeenCalledOnce();
    await nextTick();
    expect(document.querySelectorAll('[data-test="global-toast"]')).toHaveLength(1);

    const dismiss = document.querySelector<HTMLButtonElement>('[data-test="global-toast-dismiss"]');
    dismiss?.click();
    await nextTick();
    expect(host.toasts.value).toHaveLength(0);
    expect(document.querySelectorAll('[data-test="global-toast"]')).toHaveLength(0);
  });

  it("uses the locale for the dismiss label", async () => {
    const { host } = toastFixture("zh");
    host.toast("插件已就绪");
    await nextTick();
    const dismiss = document.querySelector<HTMLButtonElement>('[data-test="global-toast-dismiss"]');
    expect(dismiss?.getAttribute("aria-label")).toBe("关闭通知");
  });
});
