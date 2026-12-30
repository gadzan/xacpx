import { describe, expect, it } from "vitest";
import { createThreadEngine } from "../../thread/store";
import { avatarForThread, resolveThreadBotIdentity } from "../../lib/bot-avatar-state";
import type { CharacterAvatarConfig } from "../../lib/bot-avatar/types";
import { fakeClient, makeEvent, makeThread } from "./helpers";
import type { Thread } from "@ganglion/xacpx-relay-protocol";

const scope = { instanceId: "i1", threadId: "topic-1" };

function engineWithThread(thread: Thread) {
  const fake = fakeClient({
    "threads.get": () => ({ thread }),
    "threads.list": () => ({ items: [thread], nextCursor: null }),
  });
  const store = createThreadEngine(fake.client);
  store.setRecentNamespace("relay:alice");
  return { fake, store };
}

describe("TOPIC-008 store live metadata sync", () => {
  it("merges thread.updated title+revision into the pane and lists in the same frame", async () => {
    const thread = makeThread({ id: "topic-1", kind: "topic", parentThreadId: "parent", title: "Topic", revision: 2 });
    const { store } = engineWithThread(thread);
    await store.loadThreads({ instanceId: "i1" });
    await store.loadThread(scope);
    expect(store.pane(scope)?.thread?.title).toBe("Topic");

    store.ingest({
      type: "thread.event",
      instanceId: "i1",
      threadId: "topic-1",
      seq: 9,
      event: makeEvent("topic-1", 9, {
        kind: "lifecycle",
        payload: { action: "thread.updated", detail: { title: "Parser cleanup", revision: 3 } } as never,
      }),
    });

    expect(store.pane(scope)?.thread?.title).toBe("Parser cleanup");
    expect(store.pane(scope)?.thread?.revision).toBe(3);
    expect(store.threadsFor("i1").find((entry) => entry.id === "topic-1")?.title).toBe("Parser cleanup");
  });

  it("never lets a stale revision overwrite a newer title", async () => {
    const thread = makeThread({ id: "topic-1", kind: "topic", parentThreadId: "parent", title: "Fresh", revision: 5 });
    const { store } = engineWithThread(thread);
    await store.loadThread(scope);

    store.ingest({
      type: "thread.event",
      instanceId: "i1",
      threadId: "topic-1",
      seq: 3,
      event: makeEvent("topic-1", 3, {
        kind: "lifecycle",
        payload: { action: "thread.updated", detail: { title: "Stale", revision: 2 } } as never,
      }),
    });

    expect(store.pane(scope)?.thread?.title).toBe("Fresh");
    expect(store.pane(scope)?.thread?.revision).toBe(5);
  });

  it("applies thread.archived / thread.restored to pane status", async () => {
    const thread = makeThread({ id: "topic-1", kind: "topic", parentThreadId: "parent", title: "T", revision: 1 });
    const { store } = engineWithThread(thread);
    await store.loadThread(scope);

    store.ingest({
      type: "thread.event",
      instanceId: "i1",
      threadId: "topic-1",
      seq: 4,
      event: makeEvent("topic-1", 4, { kind: "lifecycle", payload: { action: "thread.archived", detail: { revision: 2 } } as never }),
    });
    expect(store.pane(scope)?.thread?.status).toBe("archived");

    store.ingest({
      type: "thread.event",
      instanceId: "i1",
      threadId: "topic-1",
      seq: 5,
      event: makeEvent("topic-1", 5, { kind: "lifecycle", payload: { action: "thread.restored", detail: { revision: 3 } } as never }),
    });
    expect(store.pane(scope)?.thread?.status).toBe("active");
  });
});

describe("TOPIC-008 avatar SSOT parent walk", () => {
  const parentAvatar: CharacterAvatarConfig = { version: 1, kind: "character", shape: "cercle", color: "bleu", expression: "neutre", motion: "auto" };
  const childAvatar: CharacterAvatarConfig = { version: 1, kind: "character", shape: "galet", color: "rouge", expression: "curieux", motion: "auto" };

  it("topic without its own avatar inherits the parent Bot avatar", () => {
    const parent = makeThread({ id: "parent", kind: "direct", title: "Bot", settings: { avatar: parentAvatar } as Thread["settings"], revision: 2 });
    const topic = makeThread({ id: "topic-1", kind: "topic", parentThreadId: "parent", title: "T" });
    const byId = (id: string) => (id === "parent" ? parent : undefined);
    expect(resolveThreadBotIdentity(topic, byId).avatar).toEqual(parentAvatar);
    expect(resolveThreadBotIdentity(topic, byId).thread.id).toBe("parent");
    // Self-only resolution is unchanged for legacy callers.
    expect(avatarForThread(topic)).toBeUndefined();
  });

  it("parent Bot avatar wins over the topic's own settings (TOPIC-003 D1)", () => {
    const parent = makeThread({ id: "parent", kind: "direct", title: "Bot", settings: { avatar: parentAvatar } as Thread["settings"] });
    const topic = makeThread({ id: "topic-1", kind: "topic", parentThreadId: "parent", title: "T", settings: { avatar: childAvatar } as Thread["settings"] });
    const byId = (id: string) => (id === "parent" ? parent : undefined);
    expect(resolveThreadBotIdentity(topic, byId).avatar).toEqual(parentAvatar);
  });

  it("direct threads never walk", () => {
    const direct = makeThread({ id: "bot-1", kind: "direct", title: "Bot" });
    const byId = () => makeThread({ id: "other", kind: "direct", title: "X", settings: { avatar: parentAvatar } as Thread["settings"] });
    expect(resolveThreadBotIdentity(direct, byId).thread.id).toBe("bot-1");
    expect(resolveThreadBotIdentity(direct, byId).avatar).toBeUndefined();
  });
});
