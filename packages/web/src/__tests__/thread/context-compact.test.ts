import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import type { ThreadEvent } from "@ganglion/xacpx-relay-protocol";
import ThreadPane from "../../thread/ThreadPane.vue";
import ThreadComposer from "../../components/ThreadComposer.vue";
import UsageBody from "../../components/UsageBody.vue";
import { createThreadEngine } from "../../thread/store";
import { ThreadRpcError } from "../../thread/client";
import { deferred, fakeClient, makeEvent, makeThread, makeTurn } from "./helpers";

beforeEach(() => { setActivePinia(createPinia()); });

const USAGE_EVENT = {
  id: "event-t1-usage",
  threadId: "t1",
  seq: 2,
  kind: "trace",
  payload: { stream: { type: "prompt.usage", used: 90_000, size: 100_000, breakdown: { inputTokens: 70_000, outputTokens: 20_000, totalTokens: 90_000 } } },
  createdAt: "2026-12-04T00:00:00.000Z",
} as ThreadEvent;

const usage = { contextTokens: 90_000, contextWindow: 100_000, percent: 90 };

describe("UsageBody native compaction states", () => {
  it("offers a real action only when availability is confirmed and reports busy feedback without losing focus", async () => {
    const wrapper = mount(UsageBody, {
      attachTo: document.body,
      props: { usage, compactAvailability: "loading" },
    });
    expect(wrapper.find('[data-test="usage-compact-button"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="usage-compact-checking"]').text()).toContain("Checking");

    await wrapper.setProps({ compactAvailability: "available" });
    const button = wrapper.get<HTMLButtonElement>('[data-test="usage-compact-button"]');
    expect(button.text()).toBe("Compact now");
    expect(wrapper.find('[data-test="usage-compact-unavailable"]').exists()).toBe(false);
    button.element.focus();
    await button.trigger("click");
    expect(wrapper.emitted("compact")).toHaveLength(1);

    await wrapper.setProps({ compactBusy: true });
    expect(button.element.disabled).toBe(false);
    expect(button.attributes("aria-disabled")).toBe("true");
    expect(button.attributes("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(button.element);
    expect(wrapper.get('[data-test="usage-compact-busy"]').text()).toContain("Compacting context");
    await button.trigger("click");
    expect(wrapper.emitted("compact")).toHaveLength(1);
    expect(wrapper.get('[data-test="usage-window-unavailable"]').text()).toContain("context-window");

    await wrapper.setProps({ compactBusy: false, compactOutcome: "success" });
    expect(wrapper.get('[data-test="usage-compact-success"]').text()).toBe("Context compacted.");

    await wrapper.setProps({ compactOutcome: "error", compactErrorReason: "compact-unsupported" });
    expect(wrapper.get('[data-test="usage-compact-error"]').text()).toContain("does not support native compaction");
    wrapper.unmount();
    expect(document.activeElement).toBe(document.body);
  });

  it("moves focus to the stable action region when a state change removes a focused control", async () => {
    const outside = document.createElement("button");
    outside.dataset.test = "outside-control";
    document.body.append(outside);
    const wrapper = mount(UsageBody, {
      attachTo: document.body,
      props: {
        usage,
        compactAvailability: "available",
        compactBusy: true,
        compactOutcome: "error",
        compactErrorReason: "runtime-busy",
      },
    });
    const button = wrapper.get<HTMLButtonElement>('[data-test="usage-compact-button"]');
    await wrapper.setProps({ compactBusy: false });
    button.element.focus();
    expect(document.activeElement).toBe(button.element);
    await wrapper.setProps({
      compactAvailability: "unavailable",
      compactReason: "runtime-busy",
      compactOutcome: "error",
      compactErrorReason: "runtime-busy",
    });
    await flushPromises();
    await nextTick();
    const stable = document.querySelector<HTMLElement>('[data-test="usage-popover"]');
    expect(document.activeElement).toBe(stable);
    expect(document.querySelector('[data-test="usage-compact-error"]')?.getAttribute("role")).toBe("alert");

    // A focused error alert removed by recovery or a reason change lands on the same stable host.
    const errorNode = document.querySelector<HTMLElement>('[data-test="usage-compact-error"]')!;
    errorNode.focus();
    expect(document.activeElement).toBe(errorNode);
    await wrapper.setProps({ compactAvailability: "available", compactReason: null, compactOutcome: null, compactErrorReason: null });
    await flushPromises();
    await nextTick();
    expect(document.querySelector('[data-test="usage-compact-error"]')).toBeNull();
    expect(document.activeElement).toBe(stable);

    wrapper.unmount();
    const second = mount(UsageBody, {
      attachTo: document.body,
      props: { usage, compactAvailability: "available" },
    });
    outside.focus();
    expect(document.activeElement).toBe(outside);
    await second.setProps({
      compactAvailability: "unavailable",
      compactReason: "runtime-busy",
      compactOutcome: "error",
      compactErrorReason: "runtime-busy",
    });
    await flushPromises();
    await nextTick();
    expect(document.activeElement).toBe(outside);
    second.unmount();
    outside.remove();
  });

  it("explains busy or unavailable sessions without showing a button", async () => {
    for (const [reason, expected] of [
      ["runtime-busy", "busy"],
      ["no-warm-session", "running session"],
      ["compact-unsupported", "does not support native compaction"],
      ["remote-unavailable", "local sessions"],
      ["pending-switch", "pending target switch"],
      ["ambiguous-target", "more than one active target"],
      ["thread-unavailable", "no longer available"],
    ] as const) {
      const wrapper = mount(UsageBody, {
        props: { usage, compactAvailability: "unavailable", compactReason: reason },
      });
      expect(wrapper.find('[data-test="usage-compact-button"]').exists()).toBe(false);
      expect(wrapper.get('[data-test="usage-compact-unavailable"]').text()).toContain(expected);
      wrapper.unmount();
    }
  });
});

describe("ThreadPane native compaction", () => {
  function mountPane(
    overrides: Record<string, (input: unknown) => unknown> = {},
    seed: (pane: {
      turns: unknown[];
      queue: unknown[];
    }) => void = () => {},
  ) {
    const scope = { instanceId: "i1", threadId: "t1" };
    const thread = makeThread({ id: "t1", title: "T", kind: "session" });
    const fake = fakeClient({
      "threads.get": () => ({ thread }),
      "threads.timeline.get": () => ({ events: [USAGE_EVENT], hasMore: false, clearEpoch: 0, revision: 1 }),
      "interactions.list": () => ({ items: [] }),
      "turns.queue.list": () => ({ items: [] }),
      "runtime.capabilities.get": () => ({ models: [], efforts: {}, commands: {} }),
      "plugin.commands.exec": () => ({ handled: true, reply: "handled" }),
      "turns.send": () => ({ turn: makeTurn("t1", { id: "turn-send" }), event: makeEvent("t1", 99) }),
      "plugin.usage.get": () => { throw new Error("unknown-rpc"); },
      "turns.compact.status": () => ({ available: true }),
      "turns.compact": () => ({ compacted: true, usage: { contextTokens: 30_000, contextWindow: 100_000, percent: 30 } }),
      ...overrides,
    });
    const store = createThreadEngine(fake.client);
    store.ensurePane(scope);
    const seeded = store.pane(scope)!;
    seeded.thread = thread;
    seeded.events = [USAGE_EVENT];
    seeded.timelineLoaded = true;
    seed(seeded as never);
    const wrapper = mount(ThreadPane, {
      attachTo: document.body,
      props: { scope, store, autoLoad: false },
    });
    return { wrapper, fake, store, thread };
  }

  async function flush() {
    await flushPromises();
    await nextTick();
  }

  function expectStableFocus(): void {
    const active = document.activeElement;
    const host = document.querySelector<HTMLElement>('[data-test="usage-popover"]');
    expect(active).not.toBeNull();
    expect(active).not.toBe(document.body);
    expect(active instanceof HTMLElement).toBe(true);
    expect(host).not.toBeNull();
    expect(active === host || (active instanceof HTMLElement && active.contains(host!))).toBe(true);
    const region = active instanceof HTMLElement ? active : null;
    expect(region?.getAttribute("tabindex")).toBe("0");
  }

  it("routes exact attachment-less /compact through turns.compact and never to commands or turns.send", async () => {
    const pending = deferred<unknown>();
    const { wrapper, fake } = mountPane({ "turns.compact": () => pending.promise });
    await flush();

    const composer = wrapper.findComponent(ThreadComposer);
    composer.vm.$emit("send", { text: "/compact" });
    await flush();
    expect(wrapper.get('[data-test="thread-compact-status"]').text()).toContain("Compacting");
    const compactCalls = fake.calls.filter((call) => call.name === "turns.compact");
    expect(compactCalls).toHaveLength(1);
    expect(compactCalls[0]?.input).toEqual({ instanceId: "i1", threadId: "t1" });
    expect(fake.calls.some((call) => ["plugin.commands.exec", "turns.send"].includes(call.name))).toBe(false);

    pending.resolve({ compacted: true });
    await flush();
    expect(wrapper.get('[data-test="thread-compact-success"]').text()).toBe("Context compacted.");
    expect(fake.calls.some((call) => ["plugin.commands.exec", "turns.send"].includes(call.name))).toBe(false);
    wrapper.unmount();
  });

  it("shares single-flight state with the popover button and blocks duplicate clicks", async () => {
    const pending = deferred<unknown>();
    const { wrapper, fake } = mountPane({ "turns.compact": () => pending.promise });
    await flush();

    await wrapper.get('[data-test="thread-usage"]').trigger("click");
    await flush();
    const button = document.querySelector<HTMLButtonElement>('[data-test="usage-compact-button"]');
    expect(button).not.toBeNull();
    button!.focus();
    button!.click();
    button!.click();
    await flush();
    expect(fake.calls.filter((call) => call.name === "turns.compact")).toHaveLength(1);
    expect(button!.disabled).toBe(false);
    expect(button!.getAttribute("aria-disabled")).toBe("true");
    expect(button!.getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(button);
    expect(document.querySelector('[data-test="usage-compact-busy"]')?.textContent).toContain("Compacting");

    pending.resolve({ compacted: true });
    await flush();
    expect(document.querySelector('[data-test="usage-compact-success"]')?.textContent).toContain("Context compacted.");
    expect(button!.getAttribute("aria-disabled")).toBeNull();
    expect(document.activeElement).toBe(button);
    wrapper.unmount();
  });

  it("shows failure feedback and never falls through after a rejected compact", async () => {
    const { wrapper, fake } = mountPane({
      "turns.compact": () => { throw new Error("compact failed"); },
    });
    await flush();
    wrapper.findComponent(ThreadComposer).vm.$emit("send", { text: "  /compact  " });
    await flush();
    expect(wrapper.get('[data-test="thread-compact-error"]').text()).toContain("could not be compacted");
    expect(fake.calls.filter((call) => call.name === "turns.compact")).toHaveLength(1);
    expect(fake.calls.some((call) => ["plugin.commands.exec", "turns.send"].includes(call.name))).toBe(false);
    wrapper.unmount();
  });

  it("maps a busy rejection to the shared unavailable explanation and does not retry as a message", async () => {
    let status: { available: boolean; reason?: string } = { available: true };
    const { wrapper, fake } = mountPane({
      "turns.compact.status": () => status,
      "turns.compact": () => { throw new ThreadRpcError("runtime-busy", 400, "busy"); },
    });
    await flush();
    wrapper.findComponent(ThreadComposer).vm.$emit("send", { text: "/compact" });
    await flush();
    expect(wrapper.get('[data-test="thread-compact-error"]').text()).toContain("busy");
    status = { available: false, reason: "runtime-busy" };
    await wrapper.get('[data-test="thread-usage"]').trigger("click");
    await flush();
    expect(document.querySelector('[data-test="usage-compact-unavailable"]')?.textContent).toContain("busy");
    expect(document.querySelector('[data-test="usage-compact-button"]')).toBeNull();
    expect(document.querySelector('[data-test="usage-compact-error"]')?.textContent).toContain("busy");
    expect(fake.calls.filter((call) => call.name === "turns.compact")).toHaveLength(1);
    expect(fake.calls.some((call) => ["plugin.commands.exec", "turns.send"].includes(call.name))).toBe(false);
    wrapper.unmount();
  });

  it("resolves a folded compact-unsupported rejection with the real status reason", async () => {
    let status: { available: boolean; reason?: string } = { available: true };
    const { wrapper, fake } = mountPane({
      "turns.compact.status": () => status,
      "turns.compact": () => {
        status = { available: false, reason: "pending-switch" };
        throw new ThreadRpcError("compact-unsupported", 400, "pending switch");
      },
    });
    await flush();
    await wrapper.get('[data-test="thread-usage"]').trigger("click");
    await flush();
    const button = document.querySelector<HTMLButtonElement>('[data-test="usage-compact-button"]');
    expect(button).not.toBeNull();
    button!.click();
    await flush();
    expect(fake.calls.filter((call) => call.name === "turns.compact.status").length).toBeGreaterThanOrEqual(2);
    expect(document.querySelector('[data-test="usage-compact-error"]')?.textContent).toContain("pending target switch");
    expect(document.querySelector('[data-test="usage-compact-unavailable"]')?.textContent).toContain("pending target switch");
    expect(document.body.textContent).not.toContain("does not support native compaction");
    expect(fake.calls.filter((call) => call.name === "turns.compact")).toHaveLength(1);
    expect(fake.calls.some((call) => ["plugin.commands.exec", "turns.send"].includes(call.name))).toBe(false);
    wrapper.unmount();
  });

  it("refreshes point-in-time when a queued turn clears and clears stale busy feedback", async () => {
    let statusCalls = 0;
    let busy = true;
    let compactCalls = 0;
    const { wrapper, store, fake } = mountPane({
      "turns.compact.status": () => {
        statusCalls += 1;
        return busy ? { available: false, reason: "runtime-busy" } : { available: true };
      },
      "turns.compact": () => {
        compactCalls += 1;
        throw new ThreadRpcError("runtime-busy", 400, "queued turn");
      },
    }, (pane) => {
      pane.queue = [{ id: "wi-q1", threadId: "t1", turnId: "turn-q1", kind: "member-turn", state: "queued", dependsOn: [], attempt: 0, revision: 1 }];
    });
    await flush();
    wrapper.findComponent(ThreadComposer).vm.$emit("send", { text: "/compact" });
    await flush();
    expect(wrapper.get('[data-test="thread-compact-error"]').text()).toContain("busy");
    expect(compactCalls).toBe(1);

    await wrapper.get('[data-test="thread-usage"]').trigger("click");
    await flush();
    expect(statusCalls).toBe(1);
    expect(document.querySelector('[data-test="usage-compact-unavailable"]')?.textContent).toContain("busy");
    expect(document.querySelector('[data-test="usage-compact-error"]')?.textContent).toContain("busy");
    expect(document.querySelector('[data-test="usage-compact-button"]')).toBeNull();

    busy = false;
    store.pane({ instanceId: "i1", threadId: "t1" })!.queue = [];
    await flush();
    await flush();
    expect(statusCalls).toBe(2);
    expect(document.querySelector('[data-test="usage-compact-button"]')).not.toBeNull();
    expect(document.querySelector('[data-test="usage-compact-error"]')).toBeNull();
    expect(document.querySelector('[data-test="usage-compact-unavailable"]')).toBeNull();

    await new Promise((resolve) => setTimeout(resolve, 80));
    await flush();
    expect(statusCalls).toBe(2);
    expect(fake.calls.filter((call) => call.name === "turns.compact")).toHaveLength(1);
    wrapper.unmount();
  });

  it("refreshes point-in-time when an existing active turn settles", async () => {
    let statusCalls = 0;
    let busy = true;
    const { wrapper, store } = mountPane({
      "turns.compact.status": () => {
        statusCalls += 1;
        return busy ? { available: false, reason: "runtime-busy" } : { available: true };
      },
    }, (pane) => {
      pane.turns = [makeTurn("t1", { id: "turn-active", state: "running" })];
    });
    await flush();
    await wrapper.get('[data-test="thread-usage"]').trigger("click");
    await flush();
    expect(statusCalls).toBe(1);
    expect(document.querySelector('[data-test="usage-compact-unavailable"]')?.textContent).toContain("busy");

    busy = false;
    store.pane({ instanceId: "i1", threadId: "t1" })!.turns = [makeTurn("t1", { id: "turn-active", state: "terminal" })];
    await flush();
    await flush();
    expect(statusCalls).toBe(2);
    expect(document.querySelector('[data-test="usage-compact-button"]')).not.toBeNull();
    wrapper.unmount();
  });

  it("clears stale cold and pending errors when status becomes available or changes reason", async () => {
    let status: { available: boolean; reason?: string } = { available: true };
    const { wrapper, fake } = mountPane({
      "turns.compact.status": () => status,
      "turns.compact": () => {
        status = { available: false, reason: "no-warm-session" };
        throw new ThreadRpcError("compact-unsupported", 400, "folded cold reason");
      },
    });
    await flush();
    await wrapper.get('[data-test="thread-usage"]').trigger("click");
    await flush();
    const button = document.querySelector<HTMLButtonElement>('[data-test="usage-compact-button"]');
    expect(button).not.toBeNull();
    button!.focus();
    button!.click();
    await flush();
    expect(document.querySelector('[data-test="usage-compact-error"]')?.textContent).toContain("running session");

    // Status now reports a different reason: drop the stale cold-session error.
    status = { available: false, reason: "pending-switch" };
    await wrapper.get('[data-test="thread-usage"]').trigger("click");
    await flush();
    await wrapper.get('[data-test="thread-usage"]').trigger("click");
    await flush();
    expect(document.querySelector('[data-test="usage-compact-error"]')).toBeNull();
    expect(document.querySelector('[data-test="usage-compact-unavailable"]')?.textContent).toContain("pending target switch");

    // Status becomes available: stale pending-switch error stays gone and the action returns.
    status = { available: true };
    await wrapper.get('[data-test="thread-usage"]').trigger("click");
    await flush();
    await wrapper.get('[data-test="thread-usage"]').trigger("click");
    await flush();
    expect(document.querySelector('[data-test="usage-compact-error"]')).toBeNull();
    expect(document.querySelector('[data-test="usage-compact-unavailable"]')).toBeNull();
    expect(document.querySelector('[data-test="usage-compact-button"]')).not.toBeNull();
    expect(fake.calls.filter((call) => call.name === "turns.compact")).toHaveLength(1);
    wrapper.unmount();
  });

  it("revalidates cross-client busy state once on snapshotOnly usage or window focus", async () => {
    let busy = true;
    let statusCalls = 0;
    const { wrapper, fake } = mountPane({
      "turns.compact.status": () => {
        statusCalls += 1;
        return busy ? { available: false, reason: "runtime-busy" } : { available: true };
      },
    });
    await flush();
    await wrapper.get('[data-test="thread-usage"]').trigger("click");
    await flush();
    expect(statusCalls).toBe(1);
    expect(document.querySelector('[data-test="usage-compact-unavailable"]')?.textContent).toContain("operation");

    busy = false;
    fake.emit({
      type: "thread.event",
      instanceId: "i1",
      threadId: "t1",
      seq: 3,
      event: {
        id: "event-t1-snapshot",
        threadId: "t1",
        seq: 3,
        kind: "trace",
        payload: {
          snapshotOnly: true,
          stream: { type: "prompt.usage", used: 42_000, size: 100_000, breakdown: { inputTokens: 30_000, outputTokens: 12_000, totalTokens: 42_000 } },
        },
        createdAt: "2026-12-04T00:00:01.000Z",
      } as never,
    } as never);
    await flush();
    expect(statusCalls).toBe(2);
    expect(document.querySelector('[data-test="usage-compact-button"]')).not.toBeNull();
    expect(document.querySelector('[data-test="usage-percent"]')?.textContent).toBe("42%");

    window.dispatchEvent(new Event("focus"));
    await flush();
    expect(statusCalls).toBe(3);
    await new Promise((resolve) => setTimeout(resolve, 80));
    await flush();
    expect(statusCalls).toBe(3);
    wrapper.unmount();
  });

  it("lets success feedback fade naturally", async () => {
    const { wrapper } = mountPane();
    await flush();
    wrapper.findComponent(ThreadComposer).vm.$emit("send", { text: "/compact" });
    await flush();
    expect(wrapper.find('[data-test="thread-compact-success"]').exists()).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 3300));
    await flush();
    expect(wrapper.find('[data-test="thread-compact-success"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("discards a late compaction result after the session scope changes", async () => {
    const pending = deferred<unknown>();
    const { wrapper, store } = mountPane({ "turns.compact": () => pending.promise });
    await flush();
    wrapper.findComponent(ThreadComposer).vm.$emit("send", { text: "/compact" });
    await flush();
    expect(wrapper.find('[data-test="thread-compact-status"]').exists()).toBe(true);

    const scope2 = { instanceId: "i1", threadId: "t2" };
    const pane2 = store.ensurePane(scope2);
    pane2.thread = makeThread({ id: "t2", title: "Second", kind: "session" }) as never;
    pane2.events = [];
    pane2.timelineLoaded = true;
    await wrapper.setProps({ scope: scope2 });
    await flush();

    pending.resolve({ compacted: true });
    await flush();
    expect(wrapper.find('[data-test="thread-compact-success"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-compact-error"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-compact-status"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("discards a late compaction result after the account changes", async () => {
    const pending = deferred<unknown>();
    const { wrapper, store } = mountPane({ "turns.compact": () => pending.promise });
    await flush();
    wrapper.findComponent(ThreadComposer).vm.$emit("send", { text: "/compact" });
    await flush();

    store.setRecentNamespace("relay:bob");
    await flush();
    pending.resolve({ compacted: true });
    await flush();
    expect(wrapper.find('[data-test="thread-compact-success"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-compact-status"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("keeps a focused compact button mounted during background status checks and moves it to the stable region when removed", async () => {
    let statusCalls = 0;
    let pending: ReturnType<typeof deferred<unknown>> | null = null;
    const { wrapper } = mountPane({
      "turns.compact.status": () => {
        statusCalls += 1;
        return statusCalls === 1 ? { available: true } : pending!.promise;
      },
    });
    await flush();
    await wrapper.get('[data-test="thread-usage"]').trigger("click");
    await flush();
    const button = document.querySelector<HTMLButtonElement>('[data-test="usage-compact-button"]');
    expect(button).not.toBeNull();
    button!.focus();
    expect(document.activeElement).toBe(button);

    pending = deferred<unknown>();
    window.dispatchEvent(new Event("focus"));
    await flush();
    expect(statusCalls).toBe(2);
    expect(document.querySelector('[data-test="usage-compact-button"]')).toBe(button);
    expect(document.activeElement).toBe(button);
    pending.resolve({ available: true });
    await flush();
    expect(document.querySelector('[data-test="usage-compact-button"]')).toBe(button);
    expect(document.activeElement).toBe(button);

    pending = deferred<unknown>();
    window.dispatchEvent(new Event("focus"));
    await flush();
    expect(statusCalls).toBe(3);
    expect(document.activeElement).toBe(button);
    pending.resolve({ available: false, reason: "runtime-busy" });
    await flush();
    expect(document.querySelector('[data-test="usage-compact-button"]')).toBeNull();
    expectStableFocus();
    wrapper.unmount();
  });

  it("clears code-less stale errors on confirmed recovery and moves focus off a removed alert", async () => {
    let status: { available: boolean; reason?: string } = { available: true };
    const { wrapper } = mountPane({
      "turns.compact.status": () => status,
      "turns.compact": () => { throw new Error("legacy failure without code"); },
    });
    await flush();
    await wrapper.get('[data-test="thread-usage"]').trigger("click");
    await flush();
    const button = document.querySelector<HTMLButtonElement>('[data-test="usage-compact-button"]')!;
    button.focus();
    button.click();
    await flush();
    const error = document.querySelector<HTMLElement>('[data-test="usage-compact-error"]');
    expect(error).not.toBeNull();
    expect(error!.getAttribute("role")).toBe("alert");
    error!.focus();
    expect(document.activeElement).toBe(error);

    window.dispatchEvent(new Event("focus"));
    await flush();
    expect(document.querySelector('[data-test="usage-compact-error"]')).toBeNull();
    expect(document.querySelector('[data-test="usage-compact-button"]')).toBe(button);
    expectStableFocus();

    // A focused alert removed because the unavailable reason changed also lands on the region.
    status = { available: true };
    const second = mountPane({
      "turns.compact.status": () => status,
      "turns.compact": () => { throw new ThreadRpcError("runtime-busy", 400, "busy"); },
    });
    await flush();
    await second.wrapper.get('[data-test="thread-usage"]').trigger("click");
    await flush();
    const secondButton = document.querySelector<HTMLButtonElement>('[data-test="usage-compact-button"]')!;
    secondButton.focus();
    secondButton.click();
    await flush();
    const secondError = document.querySelector<HTMLElement>('[data-test="usage-compact-error"]')!;
    secondError.focus();
    expect(document.activeElement).toBe(secondError);
    status = { available: false, reason: "pending-switch" };
    window.dispatchEvent(new Event("focus"));
    await flush();
    expect(document.querySelector('[data-test="usage-compact-error"]')).toBeNull();
    expect(document.querySelector('[data-test="usage-compact-unavailable"]')?.textContent).toContain("pending target switch");
    expectStableFocus();
    wrapper.unmount();
    second.wrapper.unmount();
  });

  it("coalesces in-flight status checks for the same scope/account without polling", async () => {
    const requests: Array<{ input: unknown; resolve: (value: unknown) => void }> = [];
    const { wrapper, store, fake } = mountPane({
      "turns.compact.status": (input) => new Promise((resolve) => {
        requests.push({ input, resolve });
      }),
    });
    await flush();
    await wrapper.get('[data-test="thread-usage"]').trigger("click");
    await flush();
    expect(requests).toHaveLength(1);
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("focus"));
    fake.emit({
      type: "thread.event",
      instanceId: "i1",
      threadId: "t1",
      seq: 3,
      event: {
        id: "event-t1-snapshot",
        threadId: "t1",
        seq: 3,
        kind: "trace",
        payload: {
          snapshotOnly: true,
          stream: { type: "prompt.usage", used: 42_000, size: 100_000, breakdown: { inputTokens: 30_000, outputTokens: 12_000, totalTokens: 42_000 } },
        },
        createdAt: "2026-12-04T00:00:01.000Z",
      } as never,
    } as never);
    await flush();
    expect(requests).toHaveLength(1);
    requests[0]!.resolve({ available: true });
    await flush();
    window.dispatchEvent(new Event("focus"));
    await flush();
    expect(requests).toHaveLength(2);

    // A different scope must not join the previous in-flight request, and its late response is ignored.
    const scope2 = { instanceId: "i1", threadId: "t2" };
    const pane2 = store.ensurePane(scope2);
    pane2.thread = makeThread({ id: "t2", title: "Second", kind: "session" }) as never;
    pane2.events = [USAGE_EVENT];
    pane2.timelineLoaded = true;
    await wrapper.setProps({ scope: scope2 });
    await flush();
    await wrapper.get('[data-test="thread-usage"]').trigger("click");
    await flush();
    expect(requests).toHaveLength(3);
    expect(requests[2]?.input).toEqual(scope2);
    requests[1]!.resolve({ available: false, reason: "pending-switch" });
    await flush();
    expect(document.querySelector('[data-test="usage-compact-unavailable"]')).toBeNull();
    requests[2]!.resolve({ available: true });
    await flush();
    expect(document.querySelector('[data-test="usage-compact-button"]')).not.toBeNull();
    wrapper.unmount();
  });

  it("rechecks once after busy→idle arrives during a slow stale status response", async () => {
    const requests: Array<{ resolve: (value: unknown) => void }> = [];
    const { wrapper, store } = mountPane({
      "turns.compact.status": () => new Promise((resolve) => {
        requests.push({ resolve });
      }),
    }, (pane) => {
      pane.queue = [{ id: "wi-q1", threadId: "t1", turnId: "turn-q1", kind: "member-turn", state: "queued", dependsOn: [], attempt: 0, revision: 1 }];
    });
    await flush();
    await wrapper.get('[data-test="thread-usage"]').trigger("click");
    await flush();
    expect(requests).toHaveLength(1);

    store.pane({ instanceId: "i1", threadId: "t1" })!.queue = [];
    await flush();
    await flush();
    expect(requests).toHaveLength(1);

    requests[0]!.resolve({ available: false, reason: "runtime-busy" });
    await flush();
    expect(requests).toHaveLength(2);
    requests[1]!.resolve({ available: true });
    await flush();
    expect(document.querySelector('[data-test="usage-compact-button"]')).not.toBeNull();
    expect(document.querySelector('[data-test="usage-compact-unavailable"]')).toBeNull();
    wrapper.unmount();
  });

  it("rechecks once after snapshotOnly arrives during a slow stale status response", async () => {
    const requests: Array<{ resolve: (value: unknown) => void }> = [];
    const { wrapper, fake } = mountPane({
      "turns.compact.status": () => new Promise((resolve) => {
        requests.push({ resolve });
      }),
    });
    await flush();
    await wrapper.get('[data-test="thread-usage"]').trigger("click");
    await flush();
    expect(requests).toHaveLength(1);

    fake.emit({
      type: "thread.event",
      instanceId: "i1",
      threadId: "t1",
      seq: 3,
      event: {
        id: "event-t1-snapshot",
        threadId: "t1",
        seq: 3,
        kind: "trace",
        payload: {
          snapshotOnly: true,
          stream: { type: "prompt.usage", used: 42_000, size: 100_000, breakdown: { inputTokens: 30_000, outputTokens: 12_000, totalTokens: 42_000 } },
        },
        createdAt: "2026-12-04T00:00:01.000Z",
      } as never,
    } as never);
    await flush();
    expect(requests).toHaveLength(1);

    requests[0]!.resolve({ available: false, reason: "runtime-busy" });
    await flush();
    expect(requests).toHaveLength(2);
    requests[1]!.resolve({ available: true });
    await flush();
    expect(document.querySelector('[data-test="usage-compact-button"]')).not.toBeNull();
    expect(document.querySelector('[data-test="usage-compact-unavailable"]')).toBeNull();
    wrapper.unmount();
  });

  it("starts a fresh status check on fast close/reopen and discards old-cycle responses", async () => {
    const requests: Array<{ resolve: (value: unknown) => void }> = [];
    const { wrapper } = mountPane({
      "turns.compact.status": () => new Promise((resolve) => {
        requests.push({ resolve });
      }),
    });
    await flush();
    await wrapper.get('[data-test="thread-usage"]').trigger("click");
    await flush();
    expect(requests).toHaveLength(1);

    await wrapper.get('[data-test="thread-usage"]').trigger("click");
    await flush();
    expect(document.querySelector('[data-test="usage-popover"]')).toBeNull();
    await wrapper.get('[data-test="thread-usage"]').trigger("click");
    await flush();
    expect(requests).toHaveLength(2);

    requests[0]!.resolve({ available: false, reason: "runtime-busy" });
    await flush();
    expect(document.querySelector('[data-test="usage-compact-unavailable"]')).toBeNull();
    requests[1]!.resolve({ available: true });
    await flush();
    expect(document.querySelector('[data-test="usage-compact-button"]')).not.toBeNull();
    expect(document.querySelector('[data-test="usage-compact-unavailable"]')).toBeNull();
    wrapper.unmount();
  });

  it("keeps local compaction success when a mid-operation open would query busy status", async () => {
    const requests: Array<{ resolve: (value: unknown) => void }> = [];
    const pendingCompact = deferred<unknown>();
    const { wrapper } = mountPane({
      "turns.compact.status": () => new Promise((resolve) => {
        requests.push({ resolve });
      }),
      "turns.compact": () => pendingCompact.promise,
    });
    await flush();
    await wrapper.get('[data-test="thread-usage"]').trigger("click");
    await flush();
    requests[0]!.resolve({ available: true });
    await flush();
    expect(document.querySelector('[data-test="usage-compact-button"]')).not.toBeNull();
    await wrapper.get('[data-test="thread-usage"]').trigger("click");
    await flush();
    expect(document.querySelector('[data-test="usage-popover"]')).toBeNull();

    wrapper.findComponent(ThreadComposer).vm.$emit("send", { text: "/compact" });
    await flush();
    expect(wrapper.find('[data-test="thread-compact-status"]').exists()).toBe(true);
    await wrapper.get('[data-test="thread-usage"]').trigger("click");
    await flush();
    const heldButton = document.querySelector<HTMLButtonElement>('[data-test="usage-compact-button"]');
    expect(heldButton).not.toBeNull();
    expect(heldButton?.getAttribute("aria-disabled")).toBe("true");
    expect(heldButton?.getAttribute("aria-busy")).toBe("true");
    expect(document.querySelector('[data-test="usage-compact-busy"]')).not.toBeNull();

    const midOpenStatus = requests[1];
    pendingCompact.resolve({ compacted: true });
    await flush();
    expect(document.querySelector('[data-test="usage-compact-button"]')).not.toBeNull();
    if (midOpenStatus) midOpenStatus.resolve({ available: false, reason: "runtime-busy" });
    await flush();
    expect(document.querySelector('[data-test="usage-compact-button"]')).not.toBeNull();
    expect(document.querySelector('[data-test="usage-compact-unavailable"]')).toBeNull();
    expect(document.querySelector('[data-test="usage-compact-error"]')).toBeNull();
    expect(requests).toHaveLength(1);
    wrapper.unmount();
  });

  it("keeps local compaction success when snapshotOnly arrives before a late stale status response", async () => {
    const requests: Array<{ resolve: (value: unknown) => void }> = [];
    const pendingCompact = deferred<unknown>();
    const { wrapper, fake } = mountPane({
      "turns.compact.status": () => new Promise((resolve) => {
        requests.push({ resolve });
      }),
      "turns.compact": () => pendingCompact.promise,
    });
    await flush();
    await wrapper.get('[data-test="thread-usage"]').trigger("click");
    await flush();
    requests[0]!.resolve({ available: true });
    await flush();
    await wrapper.get('[data-test="thread-usage"]').trigger("click");
    await flush();

    wrapper.findComponent(ThreadComposer).vm.$emit("send", { text: "/compact" });
    await flush();
    await wrapper.get('[data-test="thread-usage"]').trigger("click");
    await flush();
    const midOpenStatus = requests[1];
    fake.emit({
      type: "thread.event",
      instanceId: "i1",
      threadId: "t1",
      seq: 3,
      event: {
        id: "event-t1-snapshot",
        threadId: "t1",
        seq: 3,
        kind: "trace",
        payload: {
          snapshotOnly: true,
          stream: { type: "prompt.usage", used: 42_000, size: 100_000, breakdown: { inputTokens: 30_000, outputTokens: 12_000, totalTokens: 42_000 } },
        },
        createdAt: "2026-12-04T00:00:01.000Z",
      } as never,
    } as never);
    await flush();
    pendingCompact.resolve({ compacted: true });
    await flush();
    if (midOpenStatus) midOpenStatus.resolve({ available: false, reason: "runtime-busy" });
    await flush();
    expect(document.querySelector('[data-test="usage-compact-button"]')).not.toBeNull();
    expect(document.querySelector('[data-test="usage-compact-unavailable"]')).toBeNull();
    expect(document.querySelector('[data-test="usage-compact-error"]')).toBeNull();
    expect(requests).toHaveLength(1);
    wrapper.unmount();
  });

  it("keeps local compaction success without returned usage when a late stale status response arrives", async () => {
    const requests: Array<{ resolve: (value: unknown) => void }> = [];
    const pendingCompact = deferred<unknown>();
    const { wrapper } = mountPane({
      "turns.compact.status": () => new Promise((resolve) => {
        requests.push({ resolve });
      }),
      "turns.compact": () => pendingCompact.promise,
    });
    await flush();
    await wrapper.get('[data-test="thread-usage"]').trigger("click");
    await flush();
    requests[0]!.resolve({ available: true });
    await flush();
    await wrapper.get('[data-test="thread-usage"]').trigger("click");
    await flush();

    wrapper.findComponent(ThreadComposer).vm.$emit("send", { text: "/compact" });
    await flush();
    await wrapper.get('[data-test="thread-usage"]').trigger("click");
    await flush();
    const midOpenStatus = requests[1];
    pendingCompact.resolve({ compacted: true });
    await flush();
    if (midOpenStatus) midOpenStatus.resolve({ available: false, reason: "runtime-busy" });
    await flush();
    expect(document.querySelector('[data-test="usage-compact-button"]')).not.toBeNull();
    expect(document.querySelector('[data-test="usage-compact-unavailable"]')).toBeNull();
    expect(document.querySelector('[data-test="usage-compact-error"]')).toBeNull();
    expect(requests).toHaveLength(1);
    wrapper.unmount();
  });

  it("invalidates an in-flight generic status query as soon as local compaction starts", async () => {
    const requests: Array<{ resolve: (value: unknown) => void }> = [];
    const pendingCompact = deferred<unknown>();
    const { wrapper } = mountPane({
      "turns.compact.status": () => new Promise((resolve) => {
        requests.push({ resolve });
      }),
      "turns.compact": () => pendingCompact.promise,
    });
    await flush();
    await wrapper.get('[data-test="thread-usage"]').trigger("click");
    await flush();
    expect(requests).toHaveLength(1);

    wrapper.findComponent(ThreadComposer).vm.$emit("send", { text: "/compact" });
    await flush();
    pendingCompact.resolve({ compacted: true });
    await flush();
    requests[0]!.resolve({ available: false, reason: "runtime-busy" });
    await flush();
    expect(document.querySelector('[data-test="usage-compact-button"]')).not.toBeNull();
    expect(document.querySelector('[data-test="usage-compact-unavailable"]')).toBeNull();
    wrapper.unmount();
  });

  it("leaves other slash commands and ordinary prompts on their existing path", async () => {
    const { wrapper, fake } = mountPane({
      "plugin.commands.exec": () => ({ handled: false }),
    });
    await flush();
    wrapper.findComponent(ThreadComposer).vm.$emit("send", { text: "/help" });
    await flush();
    expect(fake.calls.some((call) => call.name === "plugin.commands.exec")).toBe(true);
    expect(fake.calls.some((call) => call.name === "turns.send")).toBe(true);
    expect(fake.calls.some((call) => call.name === "turns.compact")).toBe(false);

    fake.calls.length = 0;
    wrapper.findComponent(ThreadComposer).vm.$emit("send", { text: "/compact now" });
    await flush();
    expect(fake.calls.some((call) => call.name === "turns.compact")).toBe(false);
    expect(fake.calls.some((call) => call.name === "turns.send")).toBe(true);

    fake.calls.length = 0;
    wrapper.findComponent(ThreadComposer).vm.$emit("send", {
      text: "/compact",
      attachments: [{ id: "att-1", filename: "note.txt", mimeType: "text/plain", size: 4, kind: "file", filePath: "thread/att-1/note.txt" }],
    });
    await flush();
    expect(fake.calls.some((call) => call.name === "turns.compact")).toBe(false);
    expect(fake.calls.some((call) => call.name === "turns.send")).toBe(true);

    fake.calls.length = 0;
    wrapper.findComponent(ThreadComposer).vm.$emit("send", { text: "hello" });
    await flush();
    expect(fake.calls.some((call) => call.name === "turns.compact")).toBe(false);
    expect(fake.calls.some((call) => call.name === "turns.send")).toBe(true);
    wrapper.unmount();
  });
});

describe("store compaction helpers", () => {
  it("sends only the scope to turns.compact and turns.compact.status", async () => {
    const fake = fakeClient({
      "turns.compact.status": () => ({ available: true }),
      "turns.compact": () => ({ compacted: true }),
    });
    const store = createThreadEngine(fake.client);
    const scope = { instanceId: "i1", threadId: "t1" };
    expect(await store.compactStatus(scope)).toEqual({ available: true });
    expect(await store.compact(scope)).toEqual({ compacted: true });
    expect(fake.calls).toEqual([
      { name: "turns.compact.status", input: scope },
      { name: "turns.compact", input: scope },
    ]);
  });
});
