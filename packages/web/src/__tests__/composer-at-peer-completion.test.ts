import { beforeEach, describe, expect, it } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { createI18n } from "vue-i18n";
import { CORE_RPCS, type Thread } from "@ganglion/xacpx-relay-protocol";
import ThreadComposer from "../components/ThreadComposer.vue";
import ThreadPane from "../thread/ThreadPane.vue";
import { CompletionRegistry, type CompletionPeer } from "../lib/completion-registry";
import { adapterFor } from "../thread/kind-adapters";
import { createThreadEngine } from "../thread/store";
import { fakeClient, makeThread } from "./thread/helpers";

const scope = { instanceId: "i1", threadId: "session-1" };

function i18n() {
  return createI18n({ legacy: false, locale: "zh-CN", messages: { "zh-CN": {}, en: {} } });
}

function peer(overrides: Partial<CompletionPeer> & { id: string }): CompletionPeer {
  return { kind: "direct", ...overrides };
}

function mountComposer(props: Record<string, unknown> = {}) {
  return mount(ThreadComposer, {
    props: { adapter: adapterFor("session"), scope, ...props },
    global: { plugins: [i18n()] },
  });
}

function menuRows(wrapper: ReturnType<typeof mountComposer>) {
  return wrapper.findAll('[data-test="thread-completion-menu-item"]');
}

async function type(wrapper: ReturnType<typeof mountComposer>, text: string) {
  await wrapper.get('[data-test="thread-composer-text"]').setValue(text);
  await nextTick();
  await flushPromises();
  await nextTick();
  await flushPromises();
}

function textOf(wrapper: ReturnType<typeof mountComposer>) {
  return (wrapper.get('[data-test="thread-composer-text"]').element as HTMLTextAreaElement).value;
}

describe("built-in @ peers provider", () => {
  const registry = new CompletionRegistry();

  it("offers other conversations on the instance but never the current thread, a disabled Bot, or a member twice", async () => {
    const items = await registry.complete("@", "", {
      instanceId: "i1",
      threadId: "session-1",
      locale: "en",
      members: [{ id: "member-1", profileId: "reviewer-a", name: "Reviewer" }],
      peers: [
        peer({ id: "session-1", kind: "session", title: "This thread" }),
        peer({ id: "bot-1", title: "Reviewer", profileId: "reviewer-a" }),
        peer({ id: "bot-2", title: "Retired bot", enabled: false }),
        peer({ id: "bot-3", title: "Docs bot", profileId: "docs-bot" }),
        peer({ id: "group-1", kind: "group", title: "Release crew" }),
        peer({ id: "session-2", kind: "session", title: "Refactor sweep" }),
        peer({ id: "topic-1", kind: "topic", title: "Topic on release" }),
      ],
    });
    expect(items.map((item) => item.id)).toEqual([
      "member:member-1",
      "peer:bot-3",
      "peer:group-1",
      "peer:session-2",
      "peer:topic-1",
    ]);
    expect(items.slice(1).map((item) => item.badge)).toEqual(["Bot", "Group", "Session", "Topic"]);
  });

  it("orders an empty query Bot, Group, then other conversations and localizes the badges", async () => {
    const items = await registry.complete("@", "", {
      threadId: "session-1",
      locale: "zh-CN",
      peers: [
        peer({ id: "session-2", kind: "session", title: "重构" }),
        peer({ id: "group-1", kind: "group", title: "发布群" }),
        peer({ id: "bot-1", title: "文档助手" }),
      ],
    });
    expect(items.map((item) => item.label)).toEqual(["@文档助手", "@发布群", "@重构"]);
    expect(items.map((item) => item.badge)).toEqual(["伙伴", "群聊", "会话"]);
  });

  it("keeps the group members above the peers", async () => {
    const items = await registry.complete("@", "", {
      threadId: "group-1",
      members: [{ id: "member-1", profileId: "alice", name: "Alice" }],
      peers: [peer({ id: "bot-1", title: "Alice bot" })],
    });
    expect(items.map((item) => item.id)).toEqual(["member:member-1", "peer:bot-1"]);
  });

  it("matches Chinese names by prefix before substring and keeps the Chinese handle on insert", async () => {
    const context = {
      threadId: "session-1",
      locale: "zh-CN",
      peers: [
        peer({ id: "bot-1", title: "部署助手" }),
        peer({ id: "bot-2", title: "助手小组" }),
        peer({ id: "bot-3", title: "Deploy bot", profileId: "deploy-bot" }),
      ],
    };
    const prefixed = await registry.complete("@", "@助手", context);
    expect(prefixed.map((item) => item.id)).toEqual(["peer:bot-2", "peer:bot-1"]);
    const chinese = await registry.complete("@", "@部署", context);
    expect(chinese).toHaveLength(1);
    expect(chinese[0]!.insert).toBe("@部署助手");
    const latin = await registry.complete("@", "@deploy", context);
    expect(latin[0]!.insert).toBe("@deploy-bot");
  });

  it("contributes nothing when the context has no peers", async () => {
    expect(await registry.complete("@", "", { threadId: "session-1" })).toEqual([]);
  });

  it("keeps the inserted token one word: a display name with spaces becomes a hyphenated handle", async () => {
    const items = await registry.complete("@", "@review", {
      threadId: "session-1",
      peers: [
        peer({ id: "group-1", kind: "group", title: "Review the diff" }),
        peer({ id: "bot-1", title: "Docs bot", profileId: "docs-bot" }),
      ],
    });
    expect(items.map((item) => item.insert)).toEqual(["@Review-the-diff"]);
    const bot = await registry.complete("@", "@docs", {
      threadId: "session-1",
      peers: [peer({ id: "bot-1", title: "Docs bot", profileId: "docs-bot" })],
    });
    expect(bot[0]!.insert).toBe("@docs-bot");
  });
});

describe("composer @ completion for every thread kind", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  const peers: CompletionPeer[] = [
    peer({ id: "bot-1", title: "Docs bot", profileId: "docs-bot" }),
    peer({ id: "group-1", kind: "group", title: "Release crew" }),
    peer({ id: "session-2", kind: "session", title: "Refactor sweep" }),
  ];

  it("offers peers in a session conversation", async () => {
    const wrapper = mountComposer({ peers });
    await type(wrapper, "@");
    expect(menuRows(wrapper).map((row) => row.text())).toEqual([
      expect.stringContaining("@Docs bot"),
      expect.stringContaining("@Release crew"),
      expect.stringContaining("@Refactor sweep"),
    ]);
  });

  it("offers peers in a direct Bot conversation", async () => {
    const wrapper = mountComposer({ adapter: adapterFor("direct"), peers });
    await type(wrapper, "@ref");
    expect(menuRows(wrapper)).toHaveLength(1);
    expect(menuRows(wrapper)[0]!.text()).toContain("@Refactor sweep");
  });

  it("keeps the group members first and does not repeat a peer that is already a member", async () => {
    const wrapper = mountComposer({
      adapter: adapterFor("group"),
      members: [{ id: "member-1", profileId: "alice", name: "Alice", role: "lead" }],
      peers: [...peers, peer({ id: "member-1", title: "Alice bot", profileId: "alice" })],
    });
    await type(wrapper, "@");
    const labels = menuRows(wrapper).map((row) => row.find(".completion-label").text());
    expect(labels[0]).toBe("@Alice");
    expect(labels).not.toContain("@Alice bot");
    expect(labels).toContain("@Docs bot");
  });

  it("shows only current team members in a Lead composer @ menu, hiding generic members and peers", async () => {
    const wrapper = mountComposer({
      adapter: adapterFor("group"),
      members: [{ id: "lead-self", profileId: "mock", name: "mock", role: "lead" }],
      peers: [peer({ id: "bot-ivy", title: "Ivy" })],
      teamMembers: [
        { id: "member-1", teamMemberId: "tm-1", name: "Worker 1", handle: "Worker-1", profileId: "Worker", status: "Idle" },
      ],
    });
    await type(wrapper, "@");
    const labels = menuRows(wrapper).map((row) => row.find(".completion-label").text());
    expect(labels).toEqual(["@Worker 1"]);
    await type(wrapper, "@iv");
    expect(menuRows(wrapper)).toHaveLength(0);
  });

  it("inserts a Chinese peer name with Enter and sends it as a mention", async () => {
    const wrapper = mountComposer({
      adapter: adapterFor("direct"),
      peers: [peer({ id: "bot-9", title: "部署助手", profileId: "deploy-bot" })],
    });
    await type(wrapper, "帮我问 @部署");
    await wrapper.get('[data-test="thread-composer-text"]').trigger("keydown", { key: "Enter" });
    await nextTick();
    expect(textOf(wrapper)).toBe("帮我问 @部署助手 ");

    await wrapper.get("form").trigger("submit");
    const payload = wrapper.emitted("send")?.[0]?.[0] as {
      text: string;
      mentions?: Array<{ range: [number, number]; handle: string }>;
    };
    expect(payload.text).toBe("帮我问 @部署助手 ");
    expect(payload.mentions).toEqual([{ range: [4, 9], handle: "部署助手" }]);
  });
});

describe("composer peer derivation from the store", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  const threads: Thread[] = [
    makeThread({ id: "session-1", kind: "session", title: "Current" }),
    makeThread({ id: "bot-1", kind: "direct", title: "Docs bot" }),
    makeThread({ id: "group-1", kind: "group", title: "Release crew" }),
    makeThread({ id: "session-2", kind: "session", title: "Refactor sweep" }),
    makeThread({ id: "session-3", kind: "session", title: "Old sweep", status: "archived" }),
    makeThread({
      id: "bot-2",
      kind: "direct",
      title: "Disabled bot",
      settings: { botDisabled: true } as Thread["settings"],
    }),
  ];

  function storeWith(handler?: (input: unknown) => unknown) {
    const fake = fakeClient({
      "threads.list": handler ?? ((input) => {
        const { kind } = input as { kind?: string };
        return { items: threads.filter((thread) => !kind || thread.kind === kind) };
      }),
    });
    return { store: createThreadEngine(fake.client), fake };
  }

  it("derives the instance's other conversations, skipping the current one, archived threads and disabled Bots", async () => {
    const { store, fake } = storeWith();
    await store.loadThreads({ instanceId: "i1", kind: "direct" });
    await store.loadThreads({ instanceId: "i1", kind: "group" });
    await store.loadThreads({ instanceId: "i1", kind: "session" });
    await store.loadThreads({ instanceId: "i1", kind: "topic" });

    const wrapper = mountComposer({ store });
    await type(wrapper, "@");
    const labels = menuRows(wrapper).map((row) => row.find(".completion-label").text());
    expect(labels).toEqual(["@Docs bot", "@Release crew", "@Refactor sweep"]);
    // Known peers: the composer asks nothing extra.
    expect(fake.calls.filter((call) => call.name === "threads.list")).toHaveLength(4);
  });

  it("warms the per-kind lists once on `@`, not on mount, then stops asking", async () => {
    const { store, fake } = storeWith(() => ({ items: [] }));
    const wrapper = mountComposer({ store });
    await flushPromises();
    const listed = () => fake.calls.filter((call) => call.name === "threads.list");
    // Nothing is fetched until the reader actually asks for `@`.
    expect(listed()).toHaveLength(0);

    await type(wrapper, "@");
    expect(listed().map((call) => (call.input as { kind?: string }).kind)).toEqual([
      "direct",
      "group",
      "session",
      "topic",
    ]);

    await type(wrapper, "@d");
    expect(listed()).toHaveLength(4);
  });

  it("retries a failed warm-up the next time `@` opens", async () => {
    let failures = 0;
    const { store, fake } = storeWith((input) => {
      const { kind } = input as { kind?: string };
      if (kind === "direct" && failures === 0) {
        failures += 1;
        throw new Error("offline");
      }
      return { items: [] };
    });
    const wrapper = mountComposer({ store });
    await type(wrapper, "@");
    const directCalls = () => fake.calls
      .filter((call) => call.name === "threads.list")
      .filter((call) => (call.input as { kind?: string }).kind === "direct");
    expect(directCalls()).toHaveLength(1);

    await type(wrapper, "");
    await type(wrapper, "@");
    expect(directCalls()).toHaveLength(2);
  });
});

describe("mentions stay inside the turns.send contract", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  function sendInput(payload: { text: string; mentions?: unknown[] }) {
    return {
      instanceId: "i1",
      threadId: "session-1",
      text: payload.text,
      requestId: "req-1",
      ...(payload.mentions ? { mentions: payload.mentions } : {}),
    };
  }

  async function send(wrapper: ReturnType<typeof mountComposer>, text: string) {
    await type(wrapper, text);
    await wrapper.get("form").trigger("submit");
    const payload = wrapper.emitted("send")?.[0]?.[0] as { text: string; mentions?: unknown[] };
    // The protocol would have refused a longer list after the draft was gone.
    expect(() => CORE_RPCS["turns.send"].input.parse(sendInput(payload))).not.toThrow();
    return payload;
  }

  it("turns a pasted document full of `@scope/pkg` into plain text in a session", async () => {
    const wrapper = mountComposer({
      peers: [peer({ id: "bot-1", title: "Docs bot", profileId: "docs-bot" })],
    });
    const paste = Array.from({ length: 40 }, (_, index) => `"@eslint/pkg-${index}": "^1.0.0",`).join("\n");
    const payload = await send(wrapper, paste);
    expect(payload.mentions).toBeUndefined();
    expect(payload.text).toBe(paste);
  });

  it("keeps a real peer mention among pasted package names", async () => {
    const wrapper = mountComposer({
      peers: [peer({ id: "bot-1", title: "Docs bot", profileId: "docs-bot" })],
    });
    const payload = await send(wrapper, "ask @docs-bot about \"@scope/pkg\"");
    expect(payload.mentions).toEqual([{ range: [4, 13], handle: "docs-bot" }]);
  });

  it("caps a long run of real handles at the protocol limit in a session", async () => {
    const peers = Array.from({ length: 40 }, (_, index) => peer({
      id: `bot-${index}`,
      title: `Bot ${index}`,
      profileId: `bot-${index}`,
    }));
    const wrapper = mountComposer({ adapter: adapterFor("direct"), peers });
    const payload = await send(wrapper, Array.from({ length: 40 }, (_, index) => `@bot-${index}`).join(" "));
    expect(payload.mentions).toHaveLength(32);
  });

  it("caps hand-typed group mentions at the same limit", async () => {
    const wrapper = mountComposer({
      adapter: adapterFor("group"),
      members: [{ id: "m1", profileId: "alice", name: "Alice", role: "lead" }],
    });
    const payload = await send(wrapper, Array.from({ length: 40 }, () => "@alice").join(" "));
    expect(payload.mentions).toHaveLength(32);
  });
});

describe("ThreadPane peer wiring", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  const paneScope = { instanceId: "i1", threadId: "t1" };

  it("passes only the other addressable conversations to the composer", async () => {
    const threads = [
      makeThread({ id: "t1", kind: "session", title: "This one" }),
      makeThread({ id: "bot-1", kind: "direct", title: "Docs bot", profileId: "docs-bot" }),
      makeThread({ id: "group-1", kind: "group", title: "Release crew" }),
      makeThread({ id: "session-2", kind: "session", title: "Refactor sweep" }),
      makeThread({ id: "session-3", kind: "session", title: "Old sweep", status: "archived" }),
      makeThread({
        id: "bot-2",
        kind: "direct",
        title: "Retired bot",
        settings: { botDisabled: true } as Thread["settings"],
      }),
    ];
    const fake = fakeClient({
      "plugin.topics.list": () => ({ topics: [] }),
      "plugin.worktree.status": () => ({
        isGit: true,
        bound: false,
        dirtyFiles: [],
        conflicts: [],
        ahead: 0,
        behind: 0,
        merging: false,
      }),
      "threads.list": (input) => {
        const { kind } = input as { kind?: string };
        return { items: threads.filter((thread) => !kind || thread.kind === kind) };
      },
    });
    const store = createThreadEngine(fake.client);
    for (const kind of ["direct", "group", "session", "topic"] as const) {
      await store.loadThreads({ instanceId: "i1", kind });
    }
    const pane = store.ensurePane(paneScope);
    pane.thread = threads[0]!;
    pane.timelineLoaded = true;

    const wrapper = mount(ThreadPane, {
      props: { scope: paneScope, store, autoLoad: false, locale: "en" },
      global: { plugins: [i18n()] },
      attachTo: document.body,
    });
    const composer = wrapper.findComponent(ThreadComposer);
    const peers = [...(composer.props("peers") as readonly CompletionPeer[])];
    expect(peers.map((entry) => entry.id).sort()).toEqual(["bot-1", "group-1", "session-2"]);
    expect(peers.map((entry) => entry.id)).not.toContain("t1");
    expect(peers.find((entry) => entry.id === "bot-1")?.title).toBe("Docs bot");
    wrapper.unmount();
  });
});
