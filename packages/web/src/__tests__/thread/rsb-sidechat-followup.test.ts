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
  ];
  let creates = 0;
  let sends = 0;
  const handlers: Record<string, (input: unknown) => unknown> = {
    "workspaces.list": () => ({ workspaces: [makeWorkspace("w1", { name: "repo" })] }),
    "remote.instances.list": () => ({ instances: [] }),
    "threads.list": (input) => {
      const query = input as { kind?: string };
      if (query.kind === "session") return { items: [...sessions] };
      return { items: [] };
    },
    "threads.create": (input) => {
      creates += 1;
      const request = input as { kind: "session"; parentThreadId?: string; title?: string; workspace?: string };
      const created = makeThread({
        id: `side-${creates}`,
        kind: request.kind,
        ...(request.parentThreadId ? { parentThreadId: request.parentThreadId } : {}),
        title: request.title ?? "Side chat · Main thread",
        ...(request.workspace ? { workspaceId: request.workspace } : {}),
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
    "threads.timeline.get": (input) => ({
      events: [],
      thread: sessions.find((thread) => thread.id === (input as { threadId: string }).threadId) ?? mainThread(),
      hasMore: false,
      nextSeq: 0,
    }),
    "threads.archive": (input) => ({ thread: makeThread({ id: (input as { threadId: string }).threadId, status: "archived" }) }),
    "turns.cancel": (input) => ({ turn: makeTurn((input as { threadId: string }).threadId, { id: "turn-side", state: "terminal" }) }),
  };
  return { handlers, sessions };
}

describe("side chat follow-up fixes", () => {
  it("creates a nested session instead of a Bot and leaves it out of the partner grid and @ peers", async () => {
    const { handlers } = sideHandlers();
    const { wrapper, store, fake } = mountSideChat({ handlers });
    store.ensurePane(scope).thread = mainThread();
    await store.loadThreads({ instanceId: "i1", kind: "session" });
    await settle();

    await wrapper.get('[data-test="sidechat-input"]').setValue("why did that fail?");
    await wrapper.get('[data-test="sidechat-send"]').trigger("click");
    await settle();

    expect(fake.calls.find((call) => call.name === "threads.create")?.input).toEqual({
      instanceId: "i1",
      kind: "session",
      parentThreadId: "t1",
      workspace: "w1",
      agent: "codex",
      title: "Side chat · Main thread",
    });

    // Partner grid is driven by the Bot kinds; a side conversation is not one.
    expect(store.threadsForKinds("i1", ["direct", "group", "topic"]).map((thread) => thread.id)).toEqual([]);
    // @ completion must not offer a side conversation as a peer, while a real sibling session stays available.
    const peers = peerThreadsFor(store.threadsForKinds("i1", [...COMPLETION_PEER_KINDS]), "t1");
    expect(peers.map((thread) => thread.id)).toContain("s2");
    expect(peers.map((thread) => thread.id)).not.toContain("side-1");

    const sidebar = mount(ThreadSidebar, {
      props: { store, activeScope: scope, locale: "en" },
    });
    wrappers.push(sidebar);
    await settle();
    await settle();
    expect(sidebar.find('[data-sidebar-section="bots"] [data-test="thread-row-side-1"]').exists()).toBe(false);
    expect(sidebar.find('[data-test="thread-row-side-1"]').exists()).toBe(true);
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

    expect(fake.calls.filter((call) => call.name === "threads.create")).toHaveLength(1);
    expect(wrapper.get('[data-test="sidechat-error"]').text()).toContain("runtime offline");
    expect((input.element as HTMLTextAreaElement).value).toBe("keep me");
    expect(wrapper.emitted("patchState")).toEqual([[{ sideThreadId: "side-1", sideInstanceId: "i1" }]]);

    await wrapper.get('[data-test="sidechat-send"]').trigger("click");
    await settle();

    expect(fake.calls.filter((call) => call.name === "threads.create")).toHaveLength(1);
    const sends = fake.calls.filter((call) => call.name === "turns.send");
    expect(sends).toHaveLength(2);
    expect(sends[1]?.input).toMatchObject({ instanceId: "i1", threadId: "side-1", text: "keep me" });
    expect(wrapper.find('[data-test="sidechat-error"]').exists()).toBe(false);
    expect((input.element as HTMLTextAreaElement).value).toBe("");
    expect(wrapper.emitted("patchState")).toEqual([[{ sideThreadId: "side-1", sideInstanceId: "i1" }]]);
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

    expect(fake.calls.filter((call) => call.name === "threads.create")).toHaveLength(1);
    const sends = fake.calls.filter((call) => call.name === "turns.send");
    expect(sends).toHaveLength(1);
    expect(sends[0]?.input).toMatchObject({ instanceId: "i1", threadId: "side-1", text: "hello" });
    expect(fake.calls.some((call) => call.name === "turns.send" && (call.input as { instanceId?: string }).instanceId === "i2")).toBe(false);
  });
});
