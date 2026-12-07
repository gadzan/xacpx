import { afterEach, describe, expect, it, vi } from "vitest";
import { defineComponent, nextTick } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import type { Interaction } from "@ganglion/xacpx-relay-protocol";
import { api } from "../../api/client";
import { ThreadRpcError } from "../../thread/client";
import { createThreadEngine } from "../../thread/store";
import ConnectionBadge from "../../components/ConnectionBadge.vue";
import MobileConnStrip from "../../components/MobileConnStrip.vue";
import CommandPalette from "../../components/CommandPalette.vue";
import NeedsYouInbox from "../../components/NeedsYouInbox.vue";
import ScheduledTasksPanel from "../../components/ScheduledTasksPanel.vue";
import AddInstanceDialog from "../../components/AddInstanceDialog.vue";
import ManageInstanceDialog from "../../components/ManageInstanceDialog.vue";
import WorkspacesManager from "../../components/WorkspacesManager.vue";
import { useConnectionState } from "../../components/connection-state";
import { useNeedsYou } from "../../components/needs-you";
import {
  fakeClient,
  makeInteraction,
  makeRuntimeStatus,
  makeThread,
  makeWorkspace,
} from "./helpers";

vi.mock("../../api/client", () => ({
  api: {
    post: vi.fn(),
    patch: vi.fn(),
    del: vi.fn(),
    get: vi.fn(),
  },
}));

afterEach(() => {
  vi.clearAllMocks();
});

describe("Wave 1 tools", () => {
  it("F9: reflects browser offline, reconnect pending, and realtime recovery", async () => {
    const fake = fakeClient({});
    const store = createThreadEngine(fake.client);
    const Harness = defineComponent({
      components: { ConnectionBadge, MobileConnStrip },
      setup() {
        const { status } = useConnectionState(store);
        return { status };
      },
      template: '<ConnectionBadge :status="status" /><MobileConnStrip :status="status" />',
    });
    const wrapper = mount(Harness);
    await flushPromises();
    expect(wrapper.get('[data-test="connection-badge"]').text()).toContain("Online");

    window.dispatchEvent(new Event("offline"));
    await nextTick();
    expect(wrapper.get('[data-test="connection-badge"]').text()).toContain("Offline");
    expect(wrapper.find('[data-test="mobile-connection-strip"]').exists()).toBe(true);

    window.dispatchEvent(new Event("online"));
    await nextTick();
    expect(wrapper.get('[data-test="connection-badge"]').text()).toContain("Reconnecting");

    fake.reconnect();
    await nextTick();
    expect(wrapper.get('[data-test="connection-badge"]').text()).toContain("Online");
    expect(wrapper.find('[data-test="mobile-connection-strip"]').exists()).toBe(false);
  });

  it("F37: searches threads across instances and selects with the keyboard", async () => {
    const fake = fakeClient({
      "remote.instances.list": () => ({
        instances: [
          { instanceId: "i1", online: true, capabilities: [], name: "Gadzan-LEGION" },
          { instanceId: "i2", online: true, capabilities: [], name: "Office-Runner" },
        ],
      }),
      "threads.list": (input) => ({
        items: (input as { instanceId: string }).instanceId === "i1"
          ? [makeThread({ id: "t1", title: "Fix relay" })]
          : [makeThread({ id: "t2", title: "Review docs", kind: "group" })],
      }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(CommandPalette, { props: { store } });
    await flushPromises();
    await flushPromises();

    expect(wrapper.findAll('[data-test="command-palette-row"]')).toHaveLength(2);
    expect(wrapper.text()).toContain("Gadzan-LEGION");
    await wrapper.get('[data-test="command-palette-input"]').setValue("docs");
    expect(wrapper.findAll('[data-test="command-palette-row"]')).toHaveLength(1);
    expect(wrapper.text()).toContain("Office-Runner");
    await wrapper.get('[data-test="command-palette-input"]').trigger("keydown", { key: "Enter" });
    expect(wrapper.emitted("select-scope")?.at(-1)?.[0]).toEqual({ instanceId: "i2", threadId: "t2" });

    await wrapper.get('[data-test="command-palette-input"]').trigger("keydown", { key: "Escape" });
    expect(wrapper.emitted("close")).toHaveLength(2);
  });

  it("F38: aggregates only open interactions and answers them in place", async () => {
    let interactions: Interaction[] = [
      makeInteraction("t1", { id: "p1", instanceId: "i1", kind: "permission", status: "open", prompt: "Allow command" }),
      makeInteraction("t2", { id: "q1", instanceId: "i2", kind: "question", status: "open", prompt: "Which branch?" }),
      makeInteraction("t3", { id: "done", instanceId: "i1", kind: "question", status: "answered", prompt: "Done" }),
    ];
    const fake = fakeClient({
      "remote.instances.list": () => ({
        instances: [
          { instanceId: "i1", online: true, capabilities: [], name: "Gadzan-LEGION" },
          { instanceId: "i2", online: true, capabilities: [], name: "Office-Runner" },
        ],
      }),
      "interactions.list": (input) => ({
        interactions: interactions.filter((entry) => entry.instanceId === (input as { instanceId: string }).instanceId),
      }),
      "interactions.respond": (input) => {
        const payload = input as { interactionId: string; answer: unknown };
        const target = interactions.find((entry) => entry.id === payload.interactionId)!;
        const answered = { ...target, status: "answered" as const, answer: payload.answer as Interaction["answer"] };
        interactions = interactions.map((entry) => entry.id === target.id ? answered : entry);
        return { interaction: answered };
      },
    });
    const store = createThreadEngine(fake.client);
    let inbox!: ReturnType<typeof useNeedsYou>;
    const Harness = defineComponent({
      components: { NeedsYouInbox },
      setup() {
        inbox = useNeedsYou(store);
        return inbox;
      },
      template: '<NeedsYouInbox :entries="entries" :loading="loading" :error="error" :respond="respond" />',
    });
    const wrapper = mount(Harness);
    await flushPromises();
    await flushPromises();

    expect(inbox.entries.value).toHaveLength(2);
    expect(wrapper.findAll('[data-test="needs-you-entry"]')).toHaveLength(2);
    expect(wrapper.text()).toContain("Gadzan-LEGION");
    await wrapper.get('[data-test="needs-you-approve"]').trigger("click");
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "interactions.respond")?.input).toMatchObject({ interactionId: "p1", answer: "allow_once" });
    expect(inbox.entries.value.map((entry) => entry.interaction.id)).toEqual(["q1"]);

    await wrapper.get('[data-test="needs-you-answer-q1"]').setValue("main");
    await wrapper.get('[data-test="needs-you-submit"]').trigger("click");
    await flushPromises();
    expect(inbox.entries.value).toEqual([]);
  });

  it("F39: lists, creates, and deletes scheduler jobs for the selected instance", async () => {
    const jobs = [{
      id: "job-1",
      name: "Daily standup",
      threadId: "t1",
      text: "Summarize progress",
      trigger: { type: "cron" as const, expression: "0 9 * * *" },
      nextRunAt: Date.now() + 60_000,
      enabled: true,
    }];
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [{ instanceId: "i1", online: true, capabilities: [], name: "Gadzan-LEGION" }] }),
      "threads.list": () => ({ items: [makeThread({ id: "t1", title: "Relay" })] }),
      "plugin.scheduler.list": () => ({ jobs }),
      "plugin.scheduler.create": () => ({ job: { ...jobs[0], id: "job-2" } }),
      "plugin.scheduler.delete": () => ({ ok: true }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ScheduledTasksPanel, { props: { store } });
    await flushPromises();
    await flushPromises();
    expect(wrapper.get('[data-test="scheduled-task"]').text()).toContain("Daily standup");

    await wrapper.get('[data-test="scheduled-create-toggle"]').trigger("click");
    await wrapper.get('[data-test="scheduled-thread"]').setValue("t1");
    await wrapper.get('[data-test="scheduled-text"]').setValue("New task");
    await wrapper.get('[data-test="scheduled-once"]').setValue("2026-12-08T10:00");
    await wrapper.get('[data-test="scheduled-composer"]').trigger("submit");
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "plugin.scheduler.create")?.input).toMatchObject({ threadId: "t1", text: "New task", trigger: { type: "once" } });
    expect(fake.calls.find((call) => call.name === "plugin.scheduler.create")?.routing).toEqual({ instanceId: "i1" });

    await wrapper.get('[data-test="scheduled-delete"]').trigger("click");
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "plugin.scheduler.delete")?.input).toEqual({ id: "job-1" });
  });

  it("F39: explains that the scheduler plugin is disabled", async () => {
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1")] }),
      "threads.list": () => ({ items: [] }),
      "plugin.scheduler.list": () => { throw new ThreadRpcError("unknown-rpc", 404); },
    });
    const wrapper = mount(ScheduledTasksPanel, { props: { store: createThreadEngine(fake.client) } });
    await flushPromises();
    expect(wrapper.get('[data-test="scheduler-disabled"]').text()).toContain("disabled");
  });

  it("F5: creates, filters, renames, and removes workspaces", async () => {
    let workspaces = [makeWorkspace("w1")];
    const fake = fakeClient({
      "workspaces.list": () => ({ workspaces }),
      "workspaces.mutate": (input) => {
        const mutation = input as { action: string; workspaceId?: string; name?: string; cwd?: string };
        if (mutation.action === "create") {
          const workspace = { ...makeWorkspace("w2"), name: mutation.name!, cwd: mutation.cwd! };
          workspaces = [...workspaces, workspace];
          return { workspace };
        }
        if (mutation.action === "rename") {
          workspaces = workspaces.map((workspace) => workspace.id === mutation.workspaceId ? { ...workspace, name: mutation.name! } : workspace);
          return { workspace: workspaces.find((workspace) => workspace.id === mutation.workspaceId)! };
        }
        workspaces = workspaces.filter((workspace) => workspace.id !== mutation.workspaceId);
        return { workspace: makeWorkspace(mutation.workspaceId!) };
      },
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(WorkspacesManager, { props: { store, instanceId: "i1" } });
    await flushPromises();
    expect(wrapper.findAll('[data-test="workspace-row"]')).toHaveLength(1);

    await wrapper.get('[data-test="workspace-filter"]').setValue("repo");
    expect(wrapper.findAll('[data-test="workspace-row"]')).toHaveLength(1);
    await wrapper.get('[data-test="workspace-add-toggle"]').trigger("click");
    await wrapper.get('[data-test="workspace-create-name"]').setValue("new-repo");
    await wrapper.get('[data-test="workspace-create-cwd"]').setValue("D:/new-repo");
    await wrapper.get('[data-test="workspace-create-form"]').trigger("submit");
    await flushPromises();
    expect(store.data.workspaces.i1?.map((workspace) => workspace.name)).toEqual(["repo", "new-repo"]);

    await wrapper.get('[data-test="workspace-rename-w1"]').trigger("click");
    await wrapper.get('[data-test="workspace-edit-w1"]').setValue("renamed");
    await wrapper.get('[data-test="workspace-save-w1"]').trigger("click");
    await flushPromises();
    expect(store.data.workspaces.i1?.find((workspace) => workspace.id === "w1")?.name).toBe("renamed");

    await wrapper.get('[data-test="workspace-remove-w1"]').trigger("click");
    await wrapper.get('[data-test="workspace-remove-w1"]').trigger("click");
    await flushPromises();
    expect(store.data.workspaces.i1?.map((workspace) => workspace.id)).toEqual(["w2"]);
  });

  it("F4: generates a pairing command and manages instance rename/unpair", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    vi.mocked(api.post).mockResolvedValue({ token: "pair-token" });
    vi.mocked(api.patch).mockResolvedValue({ ok: true });
    vi.mocked(api.del).mockResolvedValue({ ok: true });
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [{ instanceId: "i1", online: true, capabilities: [], name: "Gadzan-LEGION" }] }),
    });
    const store = createThreadEngine(fake.client);
    await store.loadRemoteInstances(true);

    const add = mount(AddInstanceDialog);
    await add.get('[data-test="add-instance-name"]').setValue("New machine");
    await add.get('[data-test="add-instance-generate"]').trigger("click");
    await flushPromises();
    expect(api.post).toHaveBeenCalledWith("/api/instances/pairing-token", { name: "New machine" });
    expect(add.get('[data-test="add-instance-command"]').text()).toContain("xacpx channel add relay");
    expect(add.get('[data-test="add-instance-command"]').text()).toContain("pair-token");
    expect(writeText).toHaveBeenCalled();

    const manage = mount(ManageInstanceDialog, { props: { store, instanceId: "i1" } });
    await manage.get('[data-test="manage-instance-name"]').setValue("Renamed machine");
    await manage.get('[data-test="manage-instance-rename"]').trigger("click");
    await flushPromises();
    expect(api.patch).toHaveBeenCalledWith("/api/instances/i1", { name: "Renamed machine" });
    await manage.get('[data-test="manage-instance-remove"]').trigger("click");
    await manage.get('[data-test="manage-instance-remove"]').trigger("click");
    await flushPromises();
    expect(api.del).toHaveBeenCalledWith("/api/instances/i1");
    expect(manage.emitted("removed")?.at(-1)).toEqual(["i1"]);
  });
});
