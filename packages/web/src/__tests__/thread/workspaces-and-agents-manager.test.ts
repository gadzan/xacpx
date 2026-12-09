import { describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import WorkspacesManager from "../../components/WorkspacesManager.vue";
import AgentsManager from "../../components/AgentsManager.vue";
import PluginSlot from "../../thread/PluginSlot.vue";
import { createThreadEngine } from "../../thread/store";
import { deferred, fakeClient, makeWorkspace } from "./helpers";

describe("workspace and agent managers", () => {
  it("filters private workspaces and refuses plugin actions for their IDs", async () => {
    const fake = fakeClient({ "workspaces.list": () => ({ workspaces: [makeWorkspace("pub", { name: "Public" }), makeWorkspace("private", { kind: "dedicated", name: "Secret" })] }) });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(WorkspacesManager, { props: { store, instanceId: "i1" } });
    await flushPromises();
    store.data.workspaces.i1 = [...store.data.workspaces.i1!, makeWorkspace("private", { kind: "dedicated", name: "Secret" })];
    await flushPromises();
    const context = wrapper.getComponent(PluginSlot).props("context") as { items: unknown[]; rename: (id: string, value: string) => Promise<void>; remove: (id: string, confirmed: boolean) => Promise<void> };
    expect(context.items).toHaveLength(1);
    expect(wrapper.text()).not.toContain("Secret");
    await context.rename("private", "oops");
    await context.remove("private", true);
    expect(fake.calls.filter((call) => call.name === "workspaces.mutate")).toHaveLength(0);
    await wrapper.get('[data-test="workspace-filter"]').setValue("missing");
    expect(wrapper.text()).toContain("No matching public workspaces");
    await wrapper.get('[data-test="workspace-clear-filter"]').trigger("click");
    expect(wrapper.text()).toContain("Public");
    wrapper.unmount();
  });

  it("copies paths with a visible confirmation", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const store = createThreadEngine(fakeClient({ "workspaces.list": () => ({ workspaces: [makeWorkspace("pub", { cwd: "/repo/path" })] }) }).client);
    const wrapper = mount(WorkspacesManager, { props: { store, instanceId: "i1" } });
    await flushPromises();
    await wrapper.get('[data-test="workspace-copy-pub"]').trigger("click");
    await flushPromises();
    expect(writeText).toHaveBeenCalledWith("/repo/path");
    expect(wrapper.get('[data-test="workspace-copy-pub"]').attributes("aria-label")).toBe("Copied");
    wrapper.unmount();
  });

  it("falls back to the legacy copy command when clipboard is unavailable", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    const copy = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", { configurable: true, value: copy });
    const store = createThreadEngine(fakeClient({ "workspaces.list": () => ({ workspaces: [makeWorkspace("pub")] }) }).client);
    const wrapper = mount(WorkspacesManager, { props: { store, instanceId: "i1" } });
    await flushPromises();
    await wrapper.get('[data-test="workspace-copy-pub"]').trigger("click");
    expect(copy).toHaveBeenCalledWith("copy");
    expect(wrapper.text()).toContain("Copied");
    wrapper.unmount();
  });

  it("locks workspace removal while it is pending and leaves the failed action retryable", async () => {
    const pending = deferred<unknown>();
    let calls = 0;
    const fake = fakeClient({
      "workspaces.list": () => ({ workspaces: [makeWorkspace("pub")] }),
      "workspaces.mutate": () => { calls++; return calls === 1 ? pending.promise : { workspace: makeWorkspace("pub") }; },
    });
    const wrapper = mount(WorkspacesManager, { props: { store: createThreadEngine(fake.client), instanceId: "i1" } });
    await flushPromises();
    const remove = wrapper.get('[data-test="workspace-remove-pub"]');
    await remove.trigger("click");
    await remove.trigger("click");
    expect(remove.attributes("disabled")).toBeDefined();
    pending.reject(new Error("Could not remove"));
    await flushPromises();
    expect(wrapper.get('[data-test="workspace-error"]').text()).toContain("Could not remove");
    await remove.trigger("click");
    await flushPromises();
    expect(calls).toBe(2);
    wrapper.unmount();
  });

  it("shows actual probe status and filters engines by driver", async () => {
    const fake = fakeClient({
      "plugin.admin.agents.list": () => ({ agents: [{ name: "Reviewer", driver: "claude" }, { name: "Builder", driver: "codex" }], templates: [], catalog: [] }),
      "remote.agents.list": () => ({ agents: [{ name: "Reviewer", driver: "claude", installed: "yes" }, { name: "Builder", driver: "codex", installed: "unknown" }] }),
    });
    const wrapper = mount(AgentsManager, { props: { store: createThreadEngine(fake.client), instanceId: "i1" } });
    await flushPromises();
    expect(wrapper.get('[data-test="agents-row-Reviewer"]').text()).toContain("Available");
    expect(wrapper.get('[data-test="agents-row-Builder"]').text()).toContain("Availability unknown");
    expect(wrapper.findAll('[data-test="agent-icon"]')).toHaveLength(2);
    await wrapper.get('[data-test="agents-filter"]').setValue("claude");
    expect(wrapper.find('[data-test="agents-row-Builder"]').exists()).toBe(false);
    await wrapper.get('[data-test="agents-filter"]').setValue("none");
    await wrapper.get('[data-test="agents-clear-filter"]').trigger("click");
    expect(wrapper.find('[data-test="agents-row-Builder"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it("does not start another engine refresh while the first is pending", async () => {
    const pending = deferred<unknown>();
    const fake = fakeClient({
      "plugin.admin.agents.list": () => pending.promise,
      "remote.agents.list": () => ({ agents: [] }),
    });
    const wrapper = mount(AgentsManager, { props: { store: createThreadEngine(fake.client), instanceId: "i1" } });
    expect(wrapper.get('[data-test="agents-refresh"]').attributes("disabled")).toBeDefined();
    await wrapper.get('[data-test="agents-refresh"]').trigger("click");
    expect(fake.calls.filter((call) => call.name === "plugin.admin.agents.list")).toHaveLength(1);
    pending.resolve({ agents: [], templates: [], catalog: [] });
    await flushPromises();
    wrapper.unmount();
  });
  it("keeps a newer workspace refresh when an older request finishes last", async () => {
    const first = deferred<{ workspaces: ReturnType<typeof makeWorkspace>[] }>();
    let calls = 0;
    const fake = fakeClient({ "workspaces.list": () => ++calls === 1 ? first.promise : { workspaces: [makeWorkspace("new", { name: "Newest" })] } });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(WorkspacesManager, { props: { store, instanceId: "i1" } });
    await wrapper.get('[data-test="workspace-refresh"]').trigger("click");
    await flushPromises();
    first.resolve({ workspaces: [makeWorkspace("old", { name: "Stale" })] });
    await flushPromises();
    expect(wrapper.text()).toContain("Newest");
    expect(wrapper.text()).not.toContain("Stale");
    wrapper.unmount();
  });

  it("does not let an old workspace mutation overwrite data after switching away and back", async () => {
    const pending = deferred<{ workspace: ReturnType<typeof makeWorkspace> }>();
    let aLoads = 0;
    const fake = fakeClient({
      "workspaces.list": (input) => {
        const id = (input as { instanceId: string }).instanceId;
        return { workspaces: [makeWorkspace(id === "a" ? "a-workspace" : "b-workspace", { name: id === "a" && ++aLoads > 1 ? "Latest A" : "Original" })] };
      },
      "workspaces.mutate": () => pending.promise,
    });
    const wrapper = mount(WorkspacesManager, { props: { store: createThreadEngine(fake.client), instanceId: "a" } });
    await flushPromises();
    await wrapper.get('[data-test="workspace-rename-a-workspace"]').trigger("click");
    await wrapper.get('[data-test="workspace-edit-a-workspace"]').setValue("Old rename");
    await wrapper.get('[data-test="workspace-save-a-workspace"]').trigger("click");
    await wrapper.setProps({ instanceId: "b" });
    await flushPromises();
    await wrapper.setProps({ instanceId: "a" });
    await flushPromises();
    pending.resolve({ workspace: makeWorkspace("a-workspace", { name: "Old rename" }) });
    await flushPromises();
    expect(wrapper.text()).toContain("Latest A");
    expect(wrapper.text()).not.toContain("Old rename");
    wrapper.unmount();
  });

  it("does not let an old agent mutation error overwrite the new instance", async () => {
    const pending = deferred<unknown>();
    const fake = fakeClient({
      "plugin.admin.agents.list": () => ({ agents: [{ name: "codex", driver: "codex" }], templates: [], catalog: [] }),
      "plugin.admin.agents.remove": () => pending.promise,
      "remote.agents.list": () => ({ agents: [] }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(AgentsManager, { props: { store, instanceId: "i1" } });
    await flushPromises();
    await wrapper.get('[data-test="agents-remove-codex"]').trigger("click");
    await wrapper.get('[data-test="agents-remove-codex"]').trigger("click");
    await wrapper.setProps({ instanceId: "i2" });
    await flushPromises();
    pending.reject(new Error("old failure"));
    await flushPromises();
    expect(wrapper.text()).not.toContain("old failure");
    wrapper.unmount();
  });
});
