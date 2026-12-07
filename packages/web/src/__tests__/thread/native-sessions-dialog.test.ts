import { describe, expect, it } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import ThreadDialog from "../../thread/ThreadDialog.vue";
import { createThreadEngine } from "../../thread/store";
import { ThreadRpcError } from "../../thread/transport";
import type { NativeSessionList } from "../../lib/native-sessions";
import {
  deferred,
  fakeClient,
  makeRuntimeStatus,
  makeThread,
  makeWorkspace,
} from "./helpers";

function setup(handlers: Record<string, (input: unknown) => unknown> = {}) {
  const fake = fakeClient({
    "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1")] }),
    "remote.agents.list": () => ({
      agents: [
        { name: "codex", driver: "codex", workspaces: ["w1"] },
        { name: "claude", driver: "claude", workspaces: ["w1"] },
      ],
    }),
    "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    "runtime.models.get": () => ({ models: [{ modelId: "m1", name: "One" }] }),
    "runtime.capabilities.get": () => ({ models: [], efforts: {}, commands: {} }),
    ...handlers,
  });
  return { fake, store: createThreadEngine(fake.client) };
}

async function mountSession(store: ReturnType<typeof createThreadEngine>) {
  const wrapper = mount(ThreadDialog, {
    props: { open: true, kind: "session", instanceId: "i1", store },
  });
  await flushPromises();
  await flushPromises();
  return wrapper;
}

describe("ThreadDialog native session attach", () => {
  it("lists, searches, attaches and opens a native session", async () => {
    const { fake, store } = setup({
      "plugin.native_sessions.list": () => ({
        supported: true,
        source: "agent",
        cwd: "/repo",
        sessions: [
          {
            sessionId: "sess-alpha",
            title: "Alpha work",
            summary: "Refactor the parser",
            updatedAt: "2026-12-04T10:00:00.000Z",
            cwd: "/repo",
          },
          {
            sessionId: "sess-beta",
            title: "Beta work",
            summary: "Already attached",
            updatedAt: "2026-12-04T11:00:00.000Z",
            attachedThreadId: "thread-beta",
          },
        ],
      }),
      "plugin.native_sessions.attach": () => ({
        thread: makeThread({ id: "attached-thread", title: "Alpha work" }),
        created: true,
        agentSessionId: "sess-alpha",
      }),
    });
    const wrapper = await mountSession(store);

    await wrapper.get('[data-test="thread-dialog-mode-attach"]').trigger("click");
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "plugin.native_sessions.list")?.input).toEqual({
      instanceId: "i1",
      agent: "codex",
      workspace: "w1",
    });
    expect(wrapper.get('[data-test="thread-native-list"]').text()).toContain("Alpha work");
    expect(wrapper.get('[data-test="thread-native-list"]').text()).toContain("Attached");

    await wrapper.get('[data-test="thread-native-search"]').setValue("alpha");
    expect(wrapper.find('[data-test="thread-native-session-sess-beta"]').exists()).toBe(false);

    await wrapper.get('[data-test="thread-native-session-sess-alpha"]').trigger("click");
    await wrapper.get('[data-test="thread-dialog-title"]').setValue("Attached Alpha");
    await wrapper.get('[data-test="thread-dialog-model"]').setValue("m1");
    expect((wrapper.get('[data-test="thread-dialog-submit"]').element as HTMLButtonElement).disabled).toBe(false);
    await wrapper.get("form").trigger("submit");
    await flushPromises();

    expect(fake.calls.find((call) => call.name === "plugin.native_sessions.attach")?.input).toEqual({
      instanceId: "i1",
      agent: "codex",
      workspace: "w1",
      agentSessionId: "sess-alpha",
      title: "Attached Alpha",
      model: "m1",
    });
    expect(wrapper.emitted("created")?.[0]?.[0]).toMatchObject({
      thread: { id: "attached-thread" },
      scope: { instanceId: "i1", threadId: "attached-thread" },
    });
    expect(wrapper.emitted("close")).toHaveLength(1);
  });

  it("explains a disabled native sessions plugin without treating it as an error", async () => {
    const { store } = setup({
      "plugin.native_sessions.list": () => {
        throw new ThreadRpcError("METHOD_NOT_FOUND", 404);
      },
    });
    const wrapper = await mountSession(store);
    await wrapper.get('[data-test="thread-dialog-mode-attach"]').trigger("click");
    await flushPromises();

    expect(wrapper.get('[data-test="thread-native-unavailable"]').text()).toContain("disabled");
    expect(wrapper.find('[data-test="thread-dialog-error"]').exists()).toBe(false);
  });

  it("explains an Agent that cannot list native sessions", async () => {
    const { store } = setup({
      "plugin.native_sessions.list": () => ({ supported: false, cwd: "/repo", sessions: [] }),
    });
    const wrapper = await mountSession(store);
    await wrapper.get('[data-test="thread-dialog-mode-attach"]').trigger("click");
    await flushPromises();

    expect(wrapper.get('[data-test="thread-native-unsupported"]').text()).toContain("does not expose");
  });

  it("discards a stale native session list after the Agent changes", async () => {
    const codex = deferred<NativeSessionList>();
    const claude = deferred<NativeSessionList>();
    const { store } = setup({
      "plugin.native_sessions.list": (input) => (
        (input as { agent: string }).agent === "codex" ? codex.promise : claude.promise
      ),
    });
    const wrapper = await mountSession(store);
    await wrapper.get('[data-test="thread-dialog-mode-attach"]').trigger("click");
    await flushPromises();

    const agent = wrapper.get('[data-test="thread-dialog-agent"]');
    await agent.trigger("focus");
    await agent.setValue("claude");
    await agent.trigger("blur");
    await flushPromises();

    claude.resolve({
      supported: true,
      source: "agent",
      cwd: "/repo",
      sessions: [{ sessionId: "new-session", title: "New Agent session" }],
    });
    await flushPromises();
    codex.resolve({
      supported: true,
      source: "agent",
      cwd: "/repo",
      sessions: [{ sessionId: "old-session", title: "Old Agent session" }],
    });
    await flushPromises();

    expect(wrapper.get('[data-test="thread-native-list"]').text()).toContain("New Agent session");
    expect(wrapper.text()).not.toContain("Old Agent session");
  });

  it("releases the create button before a cold model probe finishes", async () => {
    const models = deferred<{ models: Array<{ modelId: string; name: string }> }>();
    const { store } = setup({
      "runtime.models.get": () => models.promise,
    });
    const wrapper = mount(ThreadDialog, {
      props: { open: true, kind: "session", instanceId: "i1", store },
    });
    await flushPromises();
    await flushPromises();

    const submit = wrapper.get('[data-test="thread-dialog-submit"]');
    expect((submit.element as HTMLButtonElement).disabled).toBe(false);
    expect(submit.text()).toContain("Create");
    expect(submit.find(".spinning").exists()).toBe(false);

    models.resolve({ models: [{ modelId: "later", name: "Later" }] });
    await flushPromises();
  });
});
