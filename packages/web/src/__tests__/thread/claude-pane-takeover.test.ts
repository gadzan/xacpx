import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import ThreadPane from "../../thread/ThreadPane.vue";
import ThreadHeader from "../../thread/ThreadHeader.vue";
import ThreadComposer from "../../components/ThreadComposer.vue";
import MobileSessionDetailsSheet from "../../components/MobileSessionDetailsSheet.vue";
import { adapterFor } from "../../thread/kind-adapters";
import { createThreadEngine } from "../../thread/store";
import { fakeClient, makeThread } from "./helpers";
import {
  defaultPluginHandlers,
  makeAuditHigh,
  makeCatalogItem,
  makeInstalledPlugin,
} from "./claude-plugins-fixtures";

const wrappers: Array<{ unmount(): void }> = [];

function track<T extends { unmount(): void }>(wrapper: T): T {
  wrappers.push(wrapper);
  return wrapper;
}

beforeEach(() => {
  setActivePinia(createPinia());
  localStorage.clear();
});

afterEach(() => {
  while (wrappers.length) wrappers.pop()?.unmount();
  document.body.innerHTML = "";
});

async function settle(): Promise<void> {
  await flushPromises();
  await nextTick();
  await flushPromises();
}

function paneHandlers(driver: "claude" | "codex" = "claude") {
  const high = makeAuditHigh();
  const installed = makeInstalledPlugin({
    key: "pane@official",
    name: "Pane mod",
    audit: high,
    riskAcknowledgedAt: "2026-12-31T00:00:00.000Z",
    bindings: { instanceEnabled: true, workspaces: {}, bots: {} },
  });
  const handlers = defaultPluginHandlers({
    catalog: [makeCatalogItem({
      key: "pane@official",
      name: "Pane mod",
      installed: true,
      riskLevel: "high",
      components: { mod: true, hooks: true, mcpServers: ["docs"] },
    })],
    installed: { "pane@official": installed },
    audits: { "pane@official": high },
  });
  const fake = fakeClient({
    ...handlers,
    "threads.get": () => ({ thread: makeThread({ id: "t1", kind: "direct", title: "Helper", executionDriver: driver }) }),
    "threads.timeline.get": () => ({ events: [], hasMore: false, clearEpoch: 0, revision: 1 }),
    "turns.send": () => ({ turn: { id: "turn-1" }, event: null }),
  });
  return fake;
}

describe("Claude Pane Mod terminal takeover fallback", () => {
  it("pauses sending without dropping the draft while takeover is active and restores it on close", async () => {
    const fake = paneHandlers("claude");
    const store = createThreadEngine(fake.client);
    const scope = { instanceId: "i1", threadId: "t1" };
    store.ensurePane(scope);
    store.pane(scope)!.thread = makeThread({ id: "t1", kind: "direct", title: "Helper", executionDriver: "claude" });
    const wrapper = track(mount(ThreadPane, { props: { scope, store, autoLoad: false } }));
    await settle();
    const button = wrapper.get('[data-test="thread-terminal-takeover"]');
    expect(fake.calls.find((call) => call.name === "plugin.claude_plugins.catalog")?.input).toEqual({ component: "Mod" });
    expect(fake.calls.find((call) => call.name === "plugin.claude_plugins.inspect")?.input).toEqual({ key: "pane@official" });
    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    await textarea.setValue("keep this draft");
    await nextTick();
    await button.trigger("click");
    await nextTick();
    const bar = wrapper.get('[data-test="claude-pane-takeover-bar"]');
    expect(bar.text()).toContain("Terminal takeover active");
    expect(bar.text()).toContain("Continue in the terminal");
    expect(bar.get('[data-test="claude-pane-takeover-command"]').text()).toContain("claude");
    const send = wrapper.get('[data-test="thread-composer-send"]');
    expect(send.attributes("disabled")).toBeDefined();
    expect(send.attributes("aria-label")).toBe("Sending is paused during terminal takeover");
    await wrapper.get("form").trigger("submit");
    await settle();
    expect(fake.calls.some((call) => call.name === "turns.send")).toBe(false);
    expect((wrapper.get('[data-test="thread-composer-text"]').element as HTMLTextAreaElement).value).toBe("keep this draft");
    expect(wrapper.emitted("terminal-takeover")?.[0]).toEqual([scope]);
    await wrapper.get('[data-test="claude-pane-takeover-dismiss"]').trigger("click");
    await nextTick();
    expect(wrapper.find('[data-test="claude-pane-takeover-bar"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="thread-composer-send"]').attributes("disabled")).toBeUndefined();
    expect((wrapper.get('[data-test="thread-composer-text"]').element as HTMLTextAreaElement).value).toBe("keep this draft");
  });

  it("does not show takeover affordance for non-Claude threads", async () => {
    const fake = paneHandlers("codex");
    const store = createThreadEngine(fake.client);
    const scope = { instanceId: "i1", threadId: "t1" };
    store.ensurePane(scope);
    store.pane(scope)!.thread = makeThread({ id: "t1", kind: "direct", title: "Helper", executionDriver: "codex" });
    const wrapper = track(mount(ThreadPane, { props: { scope, store, autoLoad: false } }));
    await settle();
    expect(wrapper.find('[data-test="thread-terminal-takeover"]').exists()).toBe(false);
    expect(fake.calls.some((call) => call.name === "plugin.claude_plugins.catalog")).toBe(false);
  });

  it("renders the header icon button with accessible label and emits terminal-takeover", async () => {
    const fake = paneHandlers("claude");
    const store = createThreadEngine(fake.client);
    const thread = makeThread({ id: "t1", kind: "direct", title: "Helper", executionDriver: "claude" });
    const scope = { instanceId: "i1", threadId: "t1" };
    const wrapper = track(mount(ThreadHeader, {
      props: {
        scope,
        store,
        thread,
        paneModAvailable: true,
        adapter: adapterFor("direct"),
        locale: "en",
      },
    }));
    await settle();
    const button = wrapper.get('[data-test="thread-terminal-takeover"]');
    expect(button.attributes("aria-label")).toBe("Open terminal takeover for this Claude session");
    expect(button.attributes("title")).toBe("Open terminal takeover for this Claude session");
    await button.trigger("click");
    expect(wrapper.emitted("terminal-takeover")).toHaveLength(1);
  });

  it("blocks ThreadComposer send while takeoverPaused even with a draft", async () => {
    const wrapper = track(mount(ThreadComposer, {
      props: {
        adapter: adapterFor("session"),
        draftKey: "takeover-test",
        locale: "en",
        takeoverPaused: true,
      },
    }));
    await nextTick();
    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    await textarea.setValue("draft survives");
    await nextTick();
    const send = wrapper.get('[data-test="thread-composer-send"]');
    expect(send.attributes("disabled")).toBeDefined();
    expect(send.attributes("title")).toBe("Sending is paused during terminal takeover");
    await wrapper.get("form").trigger("submit");
    await nextTick();
    expect(wrapper.emitted("send")).toBeUndefined();
    expect((textarea.element as HTMLTextAreaElement).value).toBe("draft survives");
  });

  it("offers the Claude terminal takeover row in mobile conversation details only when available", async () => {
    const fake = paneHandlers("claude");
    const store = createThreadEngine(fake.client);
    const thread = makeThread({ id: "t1", kind: "direct", title: "Helper", executionDriver: "claude" });
    const scope = { instanceId: "i1", threadId: "t1" };
    const baseProps = {
      store,
      scope,
      thread,
      adapter: adapterFor("direct"),
      members: [],
      usage: null,
      usageSource: "none" as const,
      inboxCount: 0,
      locale: "en",
    };
    const hidden = track(mount(MobileSessionDetailsSheet, {
      props: { ...baseProps, paneModAvailable: false },
      attachTo: document.body,
    }));
    await settle();
    expect(document.body.querySelector('[data-test="thread-terminal-takeover"]')).toBeNull();
    hidden.unmount();
    wrappers.pop();
    const wrapper = track(mount(MobileSessionDetailsSheet, {
      props: { ...baseProps, paneModAvailable: true },
      attachTo: document.body,
    }));
    await settle();
    const row = document.body.querySelector<HTMLButtonElement>('[data-test="thread-terminal-takeover"]');
    expect(row).not.toBeNull();
    expect(row?.textContent).toContain("Claude terminal takeover");
    row?.click();
    await nextTick();
    expect(wrapper.emitted("terminal-takeover")).toHaveLength(1);
  });
});
