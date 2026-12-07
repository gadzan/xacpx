import { flushPromises, mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import ForkTopicDialog, { type ForkBoundary } from "../components/ForkTopicDialog.vue";
import { forkOriginFor } from "../lib/topic-nav";
import { createThreadEngine } from "../thread/store";
import { deferred, fakeClient, makeEvent, makeThread } from "./thread/helpers";

const scope = { instanceId: "i1", threadId: "parent" };

function mountFork(options: {
  handlers?: Parameters<typeof fakeClient>[0];
  boundary?: ForkBoundary | null;
} = {}) {
  const fake = fakeClient(options.handlers ?? {});
  const store = createThreadEngine(fake.client);
  store.setRecentNamespace("relay:alice");
  const thread = makeThread({ id: "parent", kind: "direct", title: "Parent chat" });
  const events = [
    makeEvent("parent", 1, { id: "event-1", payload: { text: "first", role: "user" } }),
    makeEvent("parent", 2, { id: "event-2", payload: { text: "second", role: "assistant" } }),
  ];
  const wrapper = mount(ForkTopicDialog, {
    props: {
      open: true,
      store,
      scope,
      thread,
      events,
      ...(options.boundary === undefined ? {} : { boundary: options.boundary }),
      locale: "en",
    },
  });
  return { fake, store, wrapper, thread };
}

describe("ForkTopicDialog", () => {
  it("forks at the selected message and applies the handoff mode", async () => {
    const { fake, wrapper } = mountFork({
      handlers: {
        "threads.fork": (input) => {
          expect(input).toMatchObject({
            instanceId: "i1",
            threadId: "parent",
            atMessageId: "event-2",
            handoffMode: "summary",
          });
          return { thread: makeThread({ id: "fork-1", kind: "topic", parentThreadId: "parent", title: "Fork" }) };
        },
        "threads.update": (input) => ({
          thread: makeThread({ id: "fork-1", kind: "topic", parentThreadId: "parent", title: (input as { title: string }).title }),
        }),
      },
    });

    expect(wrapper.get("[data-test='fork-topic-title']").element).toHaveProperty(
      "value",
      "Parent chat fork",
    );
    await wrapper.get("[data-test='fork-topic-boundary']").setValue("event:event-2");
    await wrapper.get("[data-test='fork-topic-handoff']").setValue("summary");
    await wrapper.get("[data-test='fork-topic-title']").setValue("Parser fork");
    await wrapper.get("form").trigger("submit");
    await flushPromises();

    expect(fake.calls.map((call) => call.name)).toEqual(["threads.fork", "threads.update"]);
    expect(fake.calls[1]?.input).toMatchObject({ instanceId: "i1", threadId: "fork-1", title: "Parser fork" });
    expect(wrapper.emitted("created")?.at(-1)).toEqual([{ instanceId: "i1", threadId: "fork-1" }]);
    expect(wrapper.emitted("close")).toHaveLength(1);
    expect(forkOriginFor({ instanceId: "i1", threadId: "fork-1" }, "relay:alice")).toMatchObject({
      scope,
      title: "Parent chat",
      throughSeq: 2,
    });
  });

  it("forks at a run boundary when opened from a run", async () => {
    const { fake, wrapper } = mountFork({
      boundary: { runId: "run-9", seq: 7 },
      handlers: {
        "threads.fork": (input) => {
          expect(input).toMatchObject({ atRunId: "run-9", threadId: "parent" });
          return { thread: makeThread({ id: "fork-run", kind: "topic", title: "Run fork" }) };
        },
        "threads.update": (input) => ({
          thread: makeThread({ id: "fork-run", kind: "topic", title: (input as { title: string }).title }),
        }),
      },
    });

    expect(wrapper.get("[data-test='fork-topic-boundary']").element).toHaveProperty("value", "run:run-9");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(wrapper.emitted("created")?.at(-1)).toEqual([{ instanceId: "i1", threadId: "fork-run" }]);
    expect(fake.calls[0]?.input).toMatchObject({ atRunId: "run-9" });
  });

  it("drops a fork that resolves after the dialog closed", async () => {
    const pending = deferred<{ thread: ReturnType<typeof makeThread> }>();
    const { wrapper } = mountFork({
      handlers: {
        "threads.fork": () => pending.promise,
      },
    });

    await wrapper.get("[data-test='fork-topic-title']").setValue("Late fork");
    await wrapper.get("form").trigger("submit");
    await wrapper.setProps({ open: false });
    pending.resolve({ thread: makeThread({ id: "late", kind: "topic", title: "Late" }) });
    await flushPromises();

    expect(wrapper.emitted("created")).toBeUndefined();
    expect(forkOriginFor({ instanceId: "i1", threadId: "late" }, "relay:alice")).toBeUndefined();
  });

  it("still opens the fork when the cosmetic title update fails", async () => {
    const { wrapper } = mountFork({
      handlers: {
        "threads.fork": () => ({ thread: makeThread({ id: "fork-title", kind: "topic", title: "Parent (fork)" }) }),
        "threads.update": () => {
          throw new Error("title failed");
        },
      },
    });

    await wrapper.get("[data-test='fork-topic-title']").setValue("Renamed fork");
    await wrapper.get("form").trigger("submit");
    await flushPromises();

    expect(wrapper.find("[data-test='fork-topic-error']").exists()).toBe(false);
    expect(wrapper.emitted("created")?.at(-1)).toEqual([{ instanceId: "i1", threadId: "fork-title" }]);
  });

  it("shows the fork error and keeps the dialog open", async () => {
    const { wrapper } = mountFork({
      handlers: {
        "threads.fork": () => {
          throw new Error("fork failed");
        },
      },
    });

    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(wrapper.get("[data-test='fork-topic-error']").text()).toContain("fork failed");
    expect(wrapper.emitted("created")).toBeUndefined();
  });
});
