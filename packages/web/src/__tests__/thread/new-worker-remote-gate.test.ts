import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import { createPinia, setActivePinia } from "pinia";
import NewWorkerPanel from "../../thread/right-sidebar/tabs/NewWorkerPanel.vue";
import { createThreadEngine } from "../../thread/store";
import { PLUGIN_ID } from "../../thread/plugin-gate";
import { readTeamWorkerDraft, teamWorkerScopeKey } from "../../thread/team-role-storage";
import { fakeClient, makeRuntimeStatus, makeThread, makeWorkspace } from "./helpers";

const LEAD = "i1";
const PEER = "i2";
const SCOPE = { instanceId: LEAD, threadId: "t1" };

/** Relay host with two online machines and every official block enabled. */
function setup(options: { remote: boolean }) {
  const remoteEnabled = { value: options.remote };
  const fake = fakeClient({
    "plugins.list": () => ({
      plugins: [
        { id: PLUGIN_ID.files, name: "Files", version: "1.0.0", enabled: true, revision: 1, rpcs: [] },
        { id: PLUGIN_ID.remote, name: "Remote", version: "1.0.0", enabled: remoteEnabled.value, revision: 1, rpcs: [] },
        { id: PLUGIN_ID.team, name: "Team", version: "1.0.0", enabled: true, revision: 1, rpcs: [] },
      ],
    }),
    "plugins.set": (input) => {
      const { pluginId, enabled } = input as { pluginId: string; enabled: boolean };
      if (pluginId === PLUGIN_ID.remote) remoteEnabled.value = enabled;
      return { plugin: { id: pluginId, name: pluginId, version: "1.0.0", enabled, revision: 2, rpcs: [] } };
    },
    "remote.instances.list": () => ({
      instances: [makeRuntimeStatus(LEAD, { name: "Lead" }), makeRuntimeStatus(PEER, { name: "Peer" })],
    }),
    "remote.agents.list": (input) => {
      const { executionInstanceId } = input as { executionInstanceId?: string };
      // Only these two machines, each with its own roster: the peer's roster
      // puts claude first so a silent reset to "codex" cannot be mistaken for
      // a preserved choice.
      if (executionInstanceId === PEER) {
        return { agents: [{ name: "claude", driver: "claude", configured: true }, { name: "codex", driver: "codex" }] };
      }
      return { agents: [{ name: "codex", driver: "codex", configured: true }, { name: "claude", driver: "claude" }] };
    },
    "runtime.models.get": () => ({ models: [{ modelId: "gpt-5", name: "GPT-5" }] }),
    "runtime.capabilities.get": () => ({ models: [], efforts: { available: ["low", "high"], current: "low", known: true }, commands: {} }),
    "workspaces.list": () => ({ workspaces: [makeWorkspace("repo")] }),
    "threads.get": () => ({ thread: makeThread({ id: "t1", title: "Lead" }) }),
    "threads.list": () => ({ items: [makeThread({ id: "t1", title: "Lead" })] }),
    "team.members.list": () => ({ members: [] }),
    "team.templates.list": () => ({ roles: [], presets: [] }),
    "team.members.create": () => ({ member: { id: "m1", instanceId: LEAD, memberThreadId: "m1t" } }),
  }, { config: async () => ({ hostMode: "relay", defaultInstanceId: LEAD }) });
  const store = createThreadEngine(fake.client);
  return { fake, store, remoteEnabled };
}

async function mountPanel(store: ReturnType<typeof createThreadEngine>) {
  await store.ensureHostMode();
  await store.listPlugins({ instanceId: LEAD });
  await flushPromises();
  const wrapper = mount(NewWorkerPanel, {
    props: { store, scope: SCOPE, locale: "en" },
    attachTo: document.body,
  });
  await flushPromises();
  await flushPromises();
  return wrapper;
}

async function setInput(selector: string, value: string): Promise<void> {
  const input = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector);
  if (!input) throw new Error(`missing ${selector}`);
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await nextTick();
}

async function click(selector: string): Promise<void> {
  const target = document.querySelector<HTMLElement>(selector);
  if (!target) throw new Error(`missing ${selector}`);
  target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  await nextTick();
  await flushPromises();
}

async function mousedown(selector: string): Promise<void> {
  const target = document.querySelector<HTMLElement>(selector);
  if (!target) throw new Error(`missing ${selector}`);
  target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
  await nextTick();
  await flushPromises();
}

beforeEach(() => {
  setActivePinia(createPinia());
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("W8: plugin-remote off collapses the machine picker", () => {
  it("shows the machine picker while the remote block is on", async () => {
    const { store } = setup({ remote: true });
    const wrapper = await mountPanel(store);
    expect(document.querySelector('[data-test="new-worker-machine-field"]')).not.toBeNull();
    wrapper.unmount();
  });

  it("removes the machine picker the moment the block is disabled", async () => {
    const { store } = setup({ remote: true });
    const wrapper = await mountPanel(store);
    expect(document.querySelector('[data-test="new-worker-machine-field"]')).not.toBeNull();

    // Production toggles route to the confirmed instance; mirror that here so
    // the gate reads the same per-instance cell the panel does.
    await store.setPlugin(PLUGIN_ID.remote, false, undefined, { instanceId: LEAD });
    await flushPromises();
    await nextTick();
    await flushPromises();
    expect(document.querySelector('[data-test="new-worker-machine-field"]')).toBeNull();
    // The rest of the panel is untouched: team creation stays available.
    expect(document.querySelector('[data-test="new-worker-create"]')).not.toBeNull();
    wrapper.unmount();
  });

  it("keeps the typed task and falls back to this machine when the picker disappears", async () => {
    const { store } = setup({ remote: true });
    const wrapper = await mountPanel(store);

    // The person picked the other machine and typed their request there.
    await click('[data-test="new-worker-machine"]');
    await mousedown('[data-test="new-worker-machine-option-i2"]');
    await flushPromises();
    await flushPromises();
    await setInput('[data-test="new-worker-task"]', "Ship the release notes");
    expect(readTeamWorkerDraft(teamWorkerScopeKey(LEAD, "t1"))?.targetInstanceId).toBe(PEER);

    await store.setPlugin(PLUGIN_ID.remote, false, undefined, { instanceId: LEAD });
    await flushPromises();
    await nextTick();
    await flushPromises();

    // Falling back to this machine must not eat what was already typed, and the
    // draft must stop pointing at a machine the person can no longer choose.
    expect(document.querySelector('[data-test="new-worker-machine-field"]')).toBeNull();
    expect((document.querySelector('[data-test="new-worker-task"]') as HTMLTextAreaElement).value)
      .toBe("Ship the release notes");
    expect(readTeamWorkerDraft(teamWorkerScopeKey(LEAD, "t1"))?.targetInstanceId).toBe(LEAD);
    expect(document.querySelector('[data-test="new-worker-create"]')).not.toBeNull();
    wrapper.unmount();
  });

  it("never offers a machine picker when the block starts off", async () => {
    const { store } = setup({ remote: false });
    const wrapper = await mountPanel(store);
    expect(document.querySelector('[data-test="new-worker-machine-field"]')).toBeNull();
    wrapper.unmount();
  });
});
