import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import SideChatTabBody from "../../thread/right-sidebar/tabs/SideChatTabBody.vue";
import ThreadSidebar from "../../thread/ThreadSidebar.vue";
import { createThreadEngine, type ThreadEngine, type ThreadScope } from "../../thread/store";
import { COMPLETION_PEER_KINDS, peerThreadsFor } from "../../lib/completion-peers";
import { fakeClient, makeThread, makeTurn, makeWorkspace } from "./helpers";

const scope: ThreadScope = { instanceId: "i1", threadId: "t1" };
const wrappers: VueWrapper[] = [];

beforeEach(() => localStorage.clear());
afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
  document.body.innerHTML = "";
  localStorage.clear();
});

async function settle(): Promise<void> {
  await flushPromises();
  await nextTick();
  await flushPromises();
}

function mountSideChat(options: {
  handlers: Record<string, (input: unknown) => unknown>;
  state?: Record<string, unknown>;
  prepare?: (store: ThreadEngine) => void;
}) {
  const fake = fakeClient(options.handlers as never);
  const store = createThreadEngine(fake.client);
  options.prepare?.(store);
  const wrapper = mount(SideChatTabBody, {
    props: {
      store,
      scope,
      tabId: "tab-1",
      active: true,
      locale: "en",
      ...(options.state ? { state: options.state } : {}),
    },
    attachTo: document.body,
  });
  wrappers.push(wrapper);
  return { wrapper, store, fake };
}

function mainThread(): Thread {
  return makeThread({
    id: "t1",
    title: "Main thread",
    kind: "session",
    workspaceId: "w1",
    executionInstanceId: "i1",
    switchTarget: { agent: "codex", model: "gpt-5", effort: "high" },
  });
}

function sideHandlers(options: { send?: (input: unknown, call: number) => unknown } = {}) {
  const sessions: Thread[] = [
    mainThread(),
    makeThread({ id: "s2", title: "Other session", kind: "session", workspaceId: "w1" }),
    makeThread({ id: "nested-1", title: "Nested session", kind: "session", parentThreadId: "s2", workspaceId: "w1" }),
  ];
  const bots: Thread[] = [
    makeThread({ id: "bot-1", title: "Original Bot", kind: "direct", profileId: "codex", workspaceId: "w1" }),
  ];
  let forks = 0;
  let sends = 0;
  const handlers: Record<string, (input: unknown) => unknown> = {
    "workspaces.list": () => ({ workspaces: [makeWorkspace("w1", { name: "repo" })] }),
    "remote.instances.list": () => ({ instances: [] }),
    "threads.list": (input) => {
      const query = input as { kind?: string };
      if (query.kind === "session") return { items: [...sessions] };
      if (query.kind === "direct") return { items: [...bots] };
      return { items: [] };
    },
    "threads.fork": (input) => {
      forks += 1;
      const request = input as { title?: string };
      const created = makeThread({
        id: `side-${forks}`,
        kind: "session",
        title: request.title ?? "Side chat · Main thread",
        workspaceId: "w1",
      });
      sessions.push(created);
      return { thread: created };
    },
    "turns.send": (input) => {
      sends += 1;
      const outcome = options.send ? options.send(input, sends) : undefined;
      if (outcome !== undefined) return outcome;
      return {
        turn: makeTurn((input as { threadId: string }).threadId, { id: "turn-side" }),
        event: { id: "ev-1", threadId: (input as { threadId: string }).threadId, seq: 1, kind: "message", payload: { text: "hi" }, createdAt: "" },
      };
    },
    "threads.timeline.get": (input) => {
      const threadId = (input as { threadId: string }).threadId;
      const events = threadId === "t1"
        ? []
        : [{ id: `handoff-${threadId}`, threadId, seq: 1, kind: "handoff", payload: { mode: "full", sourceThreadId: "t1", throughSeq: 0 }, createdAt: "" }];
      return {
        events,
        thread: sessions.find((thread) => thread.id === threadId) ?? mainThread(),
        hasMore: false,
        nextSeq: events.length,
      };
    },
    "threads.archive": (input) => ({ thread: makeThread({ id: (input as { threadId: string }).threadId, status: "archived" }) }),
    "turns.cancel": (input) => ({ turn: makeTurn((input as { threadId: string }).threadId, { id: "turn-side", state: "terminal" }) }),
  };
  return { handlers, sessions };
}

describe("side chat follow-up fixes", () => {
  it("forks the main session into an independent follow-up that stays out of the partner grid", async () => {
    const { handlers } = sideHandlers();
    const { wrapper, store, fake } = mountSideChat({ handlers });
    store.ensurePane(scope).thread = mainThread();
    await store.loadThreads({ instanceId: "i1", kind: "session" });
    await store.loadThreads({ instanceId: "i1", kind: "direct" });
    await settle();

    await wrapper.get('[data-test="sidechat-input"]').setValue("why did that fail?");
    await wrapper.get('[data-test="sidechat-send"]').trigger("click");
    await settle();

    expect(fake.calls.find((call) => call.name === "threads.fork")?.input).toEqual({
      instanceId: "i1",
      threadId: "t1",
      handoffMode: "full",
      title: "Side chat · Main thread",
      detachParent: true,
      targetKind: "session",
    });

    // Partner grid is driven by Bot kinds; the original Bot stays there, and
    // forking a session keeps the follow-up out of the Bot/direct grid.
    expect(store.threadsForKinds("i1", ["direct", "group", "topic"]).map((thread) => thread.id)).toEqual(["bot-1"]);
    // Keep normal accessible session identity: the side conversation and a
    // normal nested session are both offered as @ peers (no blanket filter).
    const peers = peerThreadsFor(store.threadsForKinds("i1", [...COMPLETION_PEER_KINDS]), "t1");
    expect(peers.map((thread) => thread.id)).toEqual(expect.arrayContaining(["bot-1", "s2", "nested-1", "side-1"]));

    const sidebar = mount(ThreadSidebar, {
      props: { store, activeScope: scope, locale: "en" },
    });
    wrappers.push(sidebar);
    await settle();
    await settle();
    expect(sidebar.find('[data-sidebar-section="bots"] [data-test="thread-row-bot-1"]').exists()).toBe(true);
    expect(sidebar.find('[data-sidebar-section="bots"] [data-test="thread-row-side-1"]').exists()).toBe(false);
    expect(sidebar.find('[data-sidebar-section="sessions"] [data-test="thread-row-side-1"]').exists()).toBe(true);
    expect(sidebar.find('[data-sidebar-section="sessions"] [data-test="thread-row-nested-1"]').exists()).toBe(true);
    expect(sidebar.get('[data-test="thread-row-side-1"]').text()).toContain("Side chat · Main thread");
  });

  it("keeps the draft and reuses the same created side conversation when retrying a failed send", async () => {
    const { handlers } = sideHandlers({
      send: (_input, call) => {
        if (call === 1) throw Object.assign(new Error("runtime offline"), { code: "runtime-unavailable" });
        return undefined;
      },
    });
    const { wrapper, store, fake } = mountSideChat({ handlers });
    store.ensurePane(scope).thread = mainThread();
    await settle();

    const input = wrapper.get('[data-test="sidechat-input"]');
    await input.setValue("keep me");
    await wrapper.get('[data-test="sidechat-send"]').trigger("click");
    await settle();

    expect(fake.calls.filter((call) => call.name === "threads.fork")).toHaveLength(1);
    expect(wrapper.get('[data-test="sidechat-error"]').text()).toContain("runtime offline");
    expect((input.element as HTMLTextAreaElement).value).toBe("keep me");
    expect(wrapper.emitted("patchState")).toEqual([[{ sideThreadId: "side-1", sideInstanceId: "i1" }]]);

    await wrapper.get('[data-test="sidechat-send"]').trigger("click");
    await settle();

    expect(fake.calls.filter((call) => call.name === "threads.fork")).toHaveLength(1);
    const sends = fake.calls.filter((call) => call.name === "turns.send");
    expect(sends).toHaveLength(2);
    expect(sends[1]?.input).toMatchObject({ instanceId: "i1", threadId: "side-1", text: "keep me" });
    expect(wrapper.find('[data-test="sidechat-error"]').exists()).toBe(false);
    expect((input.element as HTMLTextAreaElement).value).toBe("");
    expect(wrapper.emitted("patchState")).toEqual([[{ sideThreadId: "side-1", sideInstanceId: "i1" }]]);
  });

  it("reuses the tab's persisted conversation on collapse/reopen but a new tab starts fresh and leaves old history recoverable", async () => {
    const { handlers, sessions } = sideHandlers();
    sessions.push(makeThread({
      id: "old-side", kind: "session", title: "Side chat · Main thread", workspaceId: "w1",
    }));

    // Collapse/reopen keeps the same tab state, so the conversation is reused.
    const reopened = mountSideChat({ handlers, state: { sideThreadId: "old-side", sideInstanceId: "i1" } });
    reopened.store.ensurePane(scope).thread = mainThread();
    await settle();
    await reopened.wrapper.get('[data-test="sidechat-input"]').setValue("continue");
    await reopened.wrapper.get('[data-test="sidechat-send"]').trigger("click");
    await settle();
    expect(reopened.fake.calls.filter((call) => call.name === "threads.fork")).toHaveLength(0);
    expect(reopened.fake.calls.filter((call) => call.name === "turns.send")[0]?.input).toMatchObject({
      threadId: "old-side", text: "continue",
    });
    reopened.wrapper.unmount();

    // Explicitly adding a new side-chat tab starts with empty state. Same-name
    // history must not be bound to it; the old conversation stays recoverable
    // as a normal session with its title.
    const fresh = mountSideChat({ handlers, state: {} });
    fresh.store.ensurePane(scope).thread = mainThread();
    await fresh.store.loadThreads({ instanceId: "i1", kind: "session" });
    await settle();
    await fresh.wrapper.get('[data-test="sidechat-input"]').setValue("new topic");
    await fresh.wrapper.get('[data-test="sidechat-send"]').trigger("click");
    await settle();
    expect(fresh.fake.calls.filter((call) => call.name === "threads.fork")).toHaveLength(1);
    expect(fresh.fake.calls.filter((call) => call.name === "turns.send")[0]?.input).toMatchObject({
      instanceId: "i1", threadId: "side-1", text: "new topic",
    });
    expect(sessions.some((entry) => entry.id === "old-side")).toBe(true);

    const sidebar = mount(ThreadSidebar, { props: { store: fresh.store, activeScope: scope, locale: "en" } });
    wrappers.push(sidebar);
    await settle();
    await settle();
    expect(sidebar.find('[data-test="thread-row-old-side"]').exists()).toBe(true);
    expect(sidebar.find('[data-test="thread-row-side-1"]').exists()).toBe(true);
    expect(sidebar.get('[data-test="thread-row-old-side"]').text()).toContain("Side chat · Main thread");
  });

  it("never reuses a persisted side conversation from another instance", async () => {
    const { handlers } = sideHandlers();
    const { wrapper, store, fake } = mountSideChat({
      handlers,
      state: { sideThreadId: "side-other", sideInstanceId: "i2" },
    });
    store.ensurePane(scope).thread = mainThread();
    await settle();

    await wrapper.get('[data-test="sidechat-input"]').setValue("hello");
    await wrapper.get('[data-test="sidechat-send"]').trigger("click");
    await settle();

    expect(fake.calls.filter((call) => call.name === "threads.fork")).toHaveLength(1);
    const sends = fake.calls.filter((call) => call.name === "turns.send");
    expect(sends).toHaveLength(1);
    expect(sends[0]?.input).toMatchObject({ instanceId: "i1", threadId: "side-1", text: "hello" });
    expect(fake.calls.some((call) => call.name === "turns.send" && (call.input as { instanceId?: string }).instanceId === "i2")).toBe(false);
  });
});
