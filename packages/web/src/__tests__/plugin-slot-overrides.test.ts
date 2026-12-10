import { flushPromises, mount } from "@vue/test-utils";
import { nextTick, ref } from "vue";
import { describe, expect, it } from "vitest";
import ThreadHeader from "../thread/ThreadHeader.vue";
import ThreadPane from "../thread/ThreadPane.vue";
import TraceOverlayDrawer from "../components/TraceOverlayDrawer.vue";
import SubagentTraceDialog from "../components/SubagentTraceDialog.vue";
import { KIND_ADAPTERS } from "../thread/kind-adapters";
import { PLUGIN_UI_HOST_KEY, type PluginUIHost } from "../thread/plugin-ui";
import { createThreadEngine } from "../thread/store";
import { fakeClient, makeThread } from "./thread/helpers";

const scope = { instanceId: "i1", threadId: "t1" };

function host(overrides: string[]): PluginUIHost {
  return {
    revision: ref(0),
    hasOverride: (name: string) => overrides.includes(name),
    adapterFor: () => undefined,
    getState: () => ({
      safeMode: false,
      activeScope: null,
      activeView: null,
      locale: "en",
      theme: "dark",
    }),
    render: (_kind: string, name: string, element: HTMLElement) => {
      element.innerHTML = `<span data-test="plugin-override" data-name="${name}">Plugin override</span>`;
      return () => {};
    },
  } as unknown as PluginUIHost;
}

describe("Wave 3B plugin slots", () => {
  it("lets an override replace the header's topic switcher", async () => {
    const fake = fakeClient({ "plugin.topics.list": () => ({ topics: [] }) });
    const store = createThreadEngine(fake.client);
    store.setRecentNamespace("relay:alice");
    const wrapper = mount(ThreadHeader, {
      props: {
        scope,
        store,
        thread: makeThread({ id: "t1", kind: "direct", title: "Bot" }),
        adapter: KIND_ADAPTERS.direct,
        locale: "en",
      },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host(["thread.topics"]) } },
    });
    await flushPromises();

    expect(wrapper.get("[data-plugin-slot='thread.topics'] [data-test='plugin-override']").attributes("data-name"))
      .toBe("thread.topics");
    expect(wrapper.get("[data-test='topic-switcher']").isVisible()).toBe(false);
  });

  it("lets an override replace the worktree panel", async () => {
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
    });
    const store = createThreadEngine(fake.client);
    store.setRecentNamespace("relay:alice");
    store.ensurePane(scope);
    store.pane(scope)!.thread = makeThread({ id: "t1", kind: "group" });
    const wrapper = mount(ThreadPane, {
      props: { scope, store, autoLoad: false, locale: "en" },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host(["thread.worktree"]) } },
    });
    await wrapper.get("[data-test='thread-more-toggle']").trigger("click");
    await nextTick();
    (document.querySelector("[data-test='thread-worktree']") as HTMLElement).click();
    await flushPromises();

    // The worktree surface is a body-level drawer now, so the override lives there too.
    expect(document.querySelector("[data-test='thread-worktree-panel']")).not.toBeNull();
    expect(document.querySelector("[data-plugin-slot='thread.worktree'] [data-test='plugin-override']")?.getAttribute("data-name"))
      .toBe("thread.worktree");
    const native = document.querySelector("[data-plugin-slot='thread.worktree'] .plugin-slot-native") as HTMLElement;
    expect(native.style.display).toBe("none");
  });

  it("lets an override replace the trace detail content", async () => {
    const fake = fakeClient({
      "plugin.trace.runDetail": () => ({
        detail: {
          turn: { id: "turn-1", threadId: "t1", status: "running" },
          members: [],
          toolSteps: [],
          pendingInteractions: [],
        },
      }),
    });
    const store = createThreadEngine(fake.client);
    store.setRecentNamespace("relay:alice");
    mount(TraceOverlayDrawer, {
      props: { open: true, store, scope, thread: makeThread({ id: "t1" }), turnId: "turn-1", locale: "en" },
      attachTo: document.body,
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host(["trace.detail"]) } },
    });
    await flushPromises();

    const override = document.body.querySelector("[data-plugin-slot='trace.detail'] [data-test='plugin-override']");
    expect(override?.getAttribute("data-name")).toBe("trace.detail");
    expect(document.body.querySelector<HTMLElement>("[data-test='conversation-run-detail']")?.parentElement?.style.display)
      .toBe("none");
  });

  it("lets an override replace the subagent tree", async () => {
    const fake = fakeClient({
      "plugin.trace.subagents": () => ({ subagents: [], sessions: [] }),
    });
    const store = createThreadEngine(fake.client);
    store.setRecentNamespace("relay:alice");
    const wrapper = mount(SubagentTraceDialog, {
      props: { open: true, store, scope, thread: makeThread({ id: "t1" }), turnId: "turn-1", locale: "en" },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host(["trace.subagents"]) } },
    });
    await flushPromises();

    expect(wrapper.get("[data-plugin-slot='trace.subagents'] [data-test='plugin-override']").attributes("data-name"))
      .toBe("trace.subagents");
    expect(wrapper.get("[data-test='subagent-tree']").isVisible()).toBe(false);
  });
});
