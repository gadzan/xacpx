import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it } from "vitest";
import { flushPromises } from "@vue/test-utils";
import { createThreadEngine, type ThreadScope } from "../../thread/store";
import { toRealtimeEvent } from "../../thread/transport";
import { fakeClient, makeInteraction, deferred } from "./helpers";

beforeEach(() => {
  setActivePinia(createPinia());
  localStorage.clear();
});

const scope: ThreadScope = { instanceId: "i1", threadId: "t1" };

function seedEmptyPane(store: ReturnType<typeof createThreadEngine>): void {
  store.ensurePane(scope);
  store.pane(scope)!.interactions = [];
}

describe("permission offers across mixed client and daemon versions", () => {
  it("reads the offer from the scoped list after a legacy-shaped realtime frame", async () => {
    const listed = makeInteraction("t1", {
      id: "perm-1", kind: "permission", instanceId: "i1", availableOutcomes: ["allow_once", "reject_once"],
    });
    const fake = fakeClient({
      "interactions.list": () => ({ interactions: [listed] }),
    });
    const store = createThreadEngine(fake.client);
    seedEmptyPane(store);

    // The frame an old Hub or old Browser can parse carries no offered set.
    const frame = makeInteraction("t1", { id: "perm-1", kind: "permission", instanceId: "i1" });
    expect(toRealtimeEvent({ type: "interaction.updated", interaction: frame })).toEqual({
      type: "interaction.updated", interaction: frame,
    });
    store.ingest({
      type: "interaction.updated",
      interaction: frame,
    });
    expect(store.pane(scope)?.interactions[0]?.availableOutcomes).toBeUndefined();

    await flushPromises();
    const listCalls = fake.calls.filter((call) => call.name === "interactions.list");
    expect(listCalls).toHaveLength(1);
    expect(listCalls[0]?.input).toEqual({ instanceId: "i1", limit: 100 });
    expect(store.pane(scope)?.interactions[0]?.availableOutcomes).toEqual(["allow_once", "reject_once"]);

    // A later legacy-shaped frame for the same request must not erase the
    // offer already read, and must not trigger another list.
    store.ingest({ type: "interaction.updated", interaction: frame });
    await flushPromises();
    expect(fake.calls.filter((call) => call.name === "interactions.list")).toHaveLength(1);
    expect(store.pane(scope)?.interactions[0]?.availableOutcomes).toEqual(["allow_once", "reject_once"]);
  });

  it("keeps a legacy daemon readable without inventing a persistent choice", async () => {
    const listed = makeInteraction("t1", { id: "perm-old", kind: "permission", instanceId: "i1" });
    const fake = fakeClient({
      "interactions.list": () => ({ interactions: [listed] }),
    });
    const store = createThreadEngine(fake.client);
    seedEmptyPane(store);

    store.ingest({
      type: "interaction.updated",
      interaction: makeInteraction("t1", { id: "perm-old", kind: "permission", instanceId: "i1" }),
    });
    await flushPromises();

    expect(fake.calls.filter((call) => call.name === "interactions.list")).toHaveLength(1);
    expect(store.pane(scope)?.interactions[0]?.availableOutcomes).toBeUndefined();
    expect(store.interactionOfferState("i1", "perm-old")).toBe("legacy-unavailable");
  });

  it("coalesces duplicate open frames for one instance while a check is in flight", async () => {
    const pending = deferred<{ interactions: ReturnType<typeof makeInteraction>[] }>();
    const listed = makeInteraction("t1", {
      id: "perm-1", kind: "permission", instanceId: "i1", availableOutcomes: ["allow_once"],
    });
    const fake = fakeClient({ "interactions.list": () => pending.promise });
    const store = createThreadEngine(fake.client);
    seedEmptyPane(store);
    const frame = makeInteraction("t1", { id: "perm-1", kind: "permission", instanceId: "i1" });

    store.ingest({ type: "interaction.updated", interaction: frame });
    store.ingest({ type: "interaction.updated", interaction: frame });
    store.ingest({ type: "interaction.updated", interaction: frame });
    expect(fake.calls.filter((call) => call.name === "interactions.list")).toHaveLength(1);
    expect(store.interactionOfferState("i1", "perm-1")).toBe("checking");

    pending.resolve({ interactions: [listed] });
    await flushPromises();
    expect(store.interactionOfferState("i1", "perm-1")).toBe("confirmed");
    expect(store.pane(scope)?.interactions[0]?.availableOutcomes).toEqual(["allow_once"]);
  });

  it("marks a failed check and lets an explicit retry confirm the offer", async () => {
    const listed = makeInteraction("t1", {
      id: "perm-1", kind: "permission", instanceId: "i1", availableOutcomes: ["reject_once"],
    });
    let attempts = 0;
    const fake = fakeClient({
      "interactions.list": () => {
        attempts += 1;
        if (attempts === 1) throw new Error("connection lost");
        return { interactions: [listed] };
      },
    });
    const store = createThreadEngine(fake.client);
    seedEmptyPane(store);
    const frame = makeInteraction("t1", { id: "perm-1", kind: "permission", instanceId: "i1" });

    store.ingest({ type: "interaction.updated", interaction: frame });
    await flushPromises();
    expect(store.interactionOfferState("i1", "perm-1")).toBe("check-failed");

    // A duplicate frame does not auto-retry; the explicit retry does.
    store.ingest({ type: "interaction.updated", interaction: frame });
    await flushPromises();
    expect(attempts).toBe(1);

    await store.retryInteractionOffer("i1", "perm-1");
    await flushPromises();
    expect(attempts).toBe(2);
    expect(store.interactionOfferState("i1", "perm-1")).toBe("confirmed");
    expect(store.pane(scope)?.interactions[0]?.availableOutcomes).toEqual(["reject_once"]);
  });

  it("confirms a different question arriving during the same instance check", async () => {
    const pending = deferred<{ interactions: ReturnType<typeof makeInteraction>[] }>();
    const first = makeInteraction("t1", { id: "perm-a", kind: "permission", instanceId: "i1", availableOutcomes: ["allow_once"] });
    const second = makeInteraction("t1", { id: "perm-b", kind: "permission", instanceId: "i1", availableOutcomes: ["reject_once"] });
    const fake = fakeClient({ "interactions.list": () => pending.promise });
    const store = createThreadEngine(fake.client);
    seedEmptyPane(store);

    store.ingest({ type: "interaction.updated", interaction: makeInteraction("t1", { id: "perm-a", kind: "permission", instanceId: "i1" }) });
    store.ingest({ type: "interaction.updated", interaction: makeInteraction("t1", { id: "perm-b", kind: "permission", instanceId: "i1" }) });
    expect(fake.calls.filter((call) => call.name === "interactions.list")).toHaveLength(1);

    pending.resolve({ interactions: [first, second] });
    await flushPromises();
    expect(store.interactionOfferState("i1", "perm-a")).toBe("confirmed");
    expect(store.interactionOfferState("i1", "perm-b")).toBe("confirmed");
  });

  it("does not resurrect a request settled while its offer was being read", async () => {
    const pending = deferred<{ interactions: ReturnType<typeof makeInteraction>[] }>();
    const openSnapshot = makeInteraction("t1", {
      id: "perm-1", kind: "permission", instanceId: "i1", availableOutcomes: ["allow_once", "reject_once"],
    });
    const fake = fakeClient({ "interactions.list": () => pending.promise });
    const store = createThreadEngine(fake.client);
    seedEmptyPane(store);

    store.ingest({
      type: "interaction.updated",
      interaction: makeInteraction("t1", { id: "perm-1", kind: "permission", instanceId: "i1" }),
    });
    store.ingest({
      type: "interaction.updated",
      interaction: makeInteraction("t1", {
        id: "perm-1", kind: "permission", instanceId: "i1", status: "answered", answer: "reject_once",
      }),
    });
    pending.resolve({ interactions: [openSnapshot] });
    await flushPromises();

    const settled = store.pane(scope)?.interactions.find((entry) => entry.id === "perm-1");
    expect(settled?.status).toBe("answered");
    expect(settled?.answer).toBe("reject_once");
    expect(settled?.availableOutcomes).toEqual(["allow_once", "reject_once"]);
  });

  it("does not reconcile questions or settled permissions from the list", async () => {
    const fake = fakeClient({
      "interactions.list": () => ({ interactions: [] }),
    });
    const store = createThreadEngine(fake.client);
    seedEmptyPane(store);

    store.ingest({
      type: "interaction.updated",
      interaction: makeInteraction("t1", { id: "ask-1", kind: "question", instanceId: "i1" }),
    });
    store.ingest({
      type: "interaction.updated",
      interaction: makeInteraction("t1", {
        id: "perm-done", kind: "permission", instanceId: "i1", status: "answered", answer: "allow_once",
      }),
    });
    await flushPromises();

    expect(fake.calls.filter((call) => call.name === "interactions.list")).toHaveLength(0);
  });

  it("does not reconcile a frame that already carries its offered set", async () => {
    const fake = fakeClient({
      "interactions.list": () => ({ interactions: [] }),
    });
    const store = createThreadEngine(fake.client);
    seedEmptyPane(store);

    store.ingest({
      type: "interaction.updated",
      interaction: makeInteraction("t1", {
        id: "perm-new", kind: "permission", instanceId: "i1", availableOutcomes: ["allow_once"],
      }),
    });
    await flushPromises();

    expect(fake.calls.filter((call) => call.name === "interactions.list")).toHaveLength(0);
    expect(store.pane(scope)?.interactions[0]?.availableOutcomes).toEqual(["allow_once"]);
  });
});
