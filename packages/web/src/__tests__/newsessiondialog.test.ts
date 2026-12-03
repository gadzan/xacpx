import { beforeEach, describe, expect, it, vi } from "vitest";
import { mount, flushPromises, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { needsSetupCapability, readyCapability } from "@ganglion/xacpx-relay-protocol";
import NewSessionDialog from "../components/NewSessionDialog.vue";
import { useInstancesStore, type InstanceStore } from "../stores/instances";
import { i18n } from "../i18n";

/** One mounted dialog under test: the wrapper plus the seeded instance store. */
interface DialogHandle {
  wrapper: VueWrapper;
  store: InstanceStore;
}

interface DialogOptions {
  agents?: Array<{ name: string; driver: string }>;
  workspaces?: Array<{ name: string; cwd: string; description?: string }>;
  agentCatalog?: Array<{ driver: string; configured: boolean; installed: "builtin" | "yes" | "unknown" }>;
  sessions?: Array<{ alias: string }>;
  nativeSessions?: Array<{ sessionId: string; title?: string | null; updatedAt?: string; cwd?: string }>;
  capabilityModels?: string[];
}

function mountDialog(opts: DialogOptions = {}): DialogHandle {
  const store = useInstancesStore();
  store.instances = [{
    id: "i1", name: "pc", online: true, lastSeenAt: null,
    sessions: opts.sessions ?? [],
    agents: opts.agents ?? [{ name: "codex", driver: "codex" }],
    workspaces: opts.workspaces ?? [{ name: "home", cwd: "/Users/me" }],
    agentCatalog: opts.agentCatalog ?? [{ driver: "codex", configured: true, installed: "builtin" }],
  }] as never;
  vi.spyOn(store, "loadFormOptions").mockResolvedValue();
  vi.spyOn(store, "createAgent").mockResolvedValue(undefined as never);
  vi.spyOn(store, "createWorkspace").mockResolvedValue({ name: "ws", cwd: "/ws" } as never);
  vi.spyOn(store, "createSession").mockResolvedValue({ pending: false });
  // The dialog submits via the optimistic background path, not createSession directly.
  // Returns true (alias accepted); duplicate-alias handling is covered by its own test.
  vi.spyOn(store, "beginSessionCreation").mockReturnValue(true);
  vi.spyOn(store, "listNativeSessions").mockResolvedValue(opts.nativeSessions ?? []);
  vi.spyOn(store, "getAgentCapabilities").mockResolvedValue(
    opts.capabilityModels
      ? readyCapability("session", opts.capabilityModels.map((modelId) => ({ modelId })), {
          fetchedAt: "2026-10-09T00:00:00.000Z",
          efforts: { status: "unavailable" },
        })
      : needsSetupCapability(
          { code: "discovery-available", message: "no saved model list" },
          "Fetch the model list.",
          { fetchedAt: "2026-10-09T00:00:00.000Z" },
        ),
  );
  // Stub <Teleport> so the dialog renders in-place and wrapper.find() reaches it
  // (in the app it teleports to body to escape the mobile drawer's transform).
  const wrapper = mount(NewSessionDialog, {
    props: { instanceId: "i1", instanceName: "pc" },
    global: { stubs: { teleport: true } },
  });
  return { wrapper, store };
}

// The Agent/Workspace pickers are unified SelectMenu dropdowns (button + list), not native
// <select>s — open the trigger then click the option row by its data-value.
async function pick(wrapper: VueWrapper, trigger: string, value: string) {
  await wrapper.get(`[data-test="${trigger}"]`).trigger("click");
  await wrapper.get(`[data-value="${value}"]`).trigger("click");
}

describe("NewSessionDialog", () => {
  beforeEach(() => setActivePinia(createPinia()));

  it("rejects a user-typed alias that collides with an existing session — no create, stays open", async () => {
    const { wrapper, store } = mountDialog({
      agents: [{ name: "codex", driver: "codex" }],
      workspaces: [{ name: "backend", cwd: "/b" }],
      agentCatalog: [{ driver: "codex", configured: true, installed: "builtin" }],
      sessions: [{ alias: "backend" }],
    });
    const createAgent = vi.spyOn(store, "createAgent");
    await flushPromises();
    await wrapper.get('[data-test="ns-alias"]').setValue("backend"); // collides with existing
    await wrapper.get('[data-test="ns-create"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="ns-error"]').text()).toContain("already exists");
    // No optimistic create kicked off, no side effects, and the dialog stays open.
    expect(store.beginSessionCreation).not.toHaveBeenCalled();
    expect(createAgent).not.toHaveBeenCalled();
    expect(wrapper.emitted("created")).toBeFalsy();
    expect(wrapper.emitted("close")).toBeFalsy();
  });

  it("surfaces a duplicate detected as a race (beginSessionCreation returns false)", async () => {
    const { wrapper, store } = mountDialog({
      agents: [{ name: "codex", driver: "codex" }],
      workspaces: [{ name: "backend", cwd: "/b" }],
      agentCatalog: [{ driver: "codex", configured: true, installed: "builtin" }],
      sessions: [],
    });
    vi.mocked(store.beginSessionCreation).mockReturnValue(false); // alias taken between guard and call
    await flushPromises();
    await wrapper.get('[data-test="ns-alias"]').setValue("backend");
    await wrapper.get('[data-test="ns-create"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="ns-error"]').text()).toContain("already exists");
    expect(wrapper.emitted("created")).toBeFalsy();
    expect(wrapper.emitted("close")).toBeFalsy();
  });

  it("blank alias is auto-generated from workspace + agent and de-duped", async () => {
    const { wrapper, store } = mountDialog({
      agents: [{ name: "codex", driver: "codex" }],
      workspaces: [{ name: "backend", cwd: "/b" }],
      agentCatalog: [{ driver: "codex", configured: true, installed: "builtin" }],
      sessions: [{ alias: "backend-codex" }],
    });
    await flushPromises();
    await wrapper.get('[data-test="ns-create"]').trigger("click");
    await flushPromises();
    expect(store.beginSessionCreation).toHaveBeenCalledWith("i1", "backend-codex-2", "codex", "backend", undefined, undefined);
  });

  it("selecting an un-configured driver auto-creates the agent before the session", async () => {
    const { wrapper, store } = mountDialog({
      agents: [{ name: "codex", driver: "codex" }],
      workspaces: [{ name: "backend", cwd: "/b" }],
      agentCatalog: [
        { driver: "codex", configured: true, installed: "builtin" },
        { driver: "gemini", configured: false, installed: "yes" },
      ],
      sessions: [],
    });
    await flushPromises();
    await pick(wrapper, "ns-agent", "gemini");
    await wrapper.get('[data-test="ns-create"]').trigger("click");
    await flushPromises();
    expect(store.createAgent).toHaveBeenCalledWith("i1", "gemini", "gemini");
    expect(store.beginSessionCreation).toHaveBeenCalledWith("i1", "backend-gemini", "gemini", "backend", undefined, undefined);
  });

  it("New-path workspace mode auto-creates a workspace from the path basename", async () => {
    const { wrapper, store } = mountDialog({
      agents: [{ name: "codex", driver: "codex" }],
      workspaces: [],
      agentCatalog: [{ driver: "codex", configured: true, installed: "builtin" }],
      sessions: [],
    });
    await flushPromises();
    await wrapper.get('[data-test="ns-ws-mode-path"]').trigger("click");
    await wrapper.get('[data-test="ns-ws-path"]').setValue("/tmp/demo-project");
    await wrapper.get('[data-test="ns-create"]').trigger("click");
    await flushPromises();
    expect(store.createWorkspace).toHaveBeenCalledWith("i1", "demo-project", "/tmp/demo-project");
    expect(store.beginSessionCreation).toHaveBeenCalledWith("i1", "demo-project-codex", "codex", "demo-project", undefined, undefined);
  });

  it("collapses a driver label that repeats the name, and shows undetected CLIs as a weak hint without disabling them", async () => {
    const { wrapper } = mountDialog({
      agents: [{ name: "codex", driver: "codex" }],
      workspaces: [{ name: "backend", cwd: "/b" }],
      agentCatalog: [
        { driver: "codex", configured: true, installed: "builtin" },
        { driver: "qwen", configured: false, installed: "unknown" },
      ],
      sessions: [],
    });
    await flushPromises();
    await wrapper.get('[data-test="ns-agent"]').trigger("click");
    // `codex · codex` reads as one word.
    const configured = wrapper.find('[data-value="codex"]');
    expect(configured.text()).toBe("codex");
    // An undetected CLI is a secondary hint, not a disable: `installed` is a
    // probe result, not an eligibility verdict.
    const opt = wrapper.find('[data-value="qwen"]');
    expect(opt.exists()).toBe(true);
    expect(opt.text()).toContain("qwen");
    expect(opt.text()).toContain("CLI not detected");
    expect(opt.classes()).not.toContain("cursor-not-allowed");
    expect(opt.attributes("disabled")).toBeUndefined();
    // It stays selectable: the picker closes on the activation click.
    await opt.trigger("click");
    expect(wrapper.find('[data-value="qwen"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="ns-agent"]').attributes("data-selected")).toBe("qwen");
  });

  it("renders a workspace row as a name plus the path segment that tells it apart", async () => {
    const { wrapper } = mountDialog({
      agents: [{ name: "codex", driver: "codex" }],
      workspaces: [
        { name: "backend", cwd: "/srv/apps/alpha/deep/ONE/workspaces/backend" },
        { name: "frontend", cwd: "/srv/apps/alpha/deep/TWO/workspaces/frontend" },
      ],
      sessions: [],
    });
    await flushPromises();
    await wrapper.get('[data-test="ns-workspace"]').trigger("click");
    const first = wrapper.get('[data-value="backend"]');
    // Line 1 is the name. Line 2 drops the shared "/srv/apps/alpha/deep/" prefix, so
    // the segment two rows differ in survives any ellipsis.
    expect(first.text()).toContain("backend");
    expect(first.text()).toContain("ONE/workspaces/backend");
    expect(wrapper.get('[data-value="frontend"]').text()).toContain("TWO/workspaces/frontend");
    // The full path stays on the row's title and under the picker: never hover-only.
    expect(first.attributes("title")).toBe("/srv/apps/alpha/deep/ONE/workspaces/backend");
    expect(wrapper.get('[data-test="ns-workspace-path"]').text()).toBe("/srv/apps/alpha/deep/ONE/workspaces/backend");
    // The check sits at the row's right edge (`ml-auto`), not after the text.
    expect(first.find("svg.ml-auto").exists()).toBe(true);
    // New-path mode swaps the readout for the path field instead of showing both.
    await wrapper.get('[data-test="ns-ws-mode-path"]').trigger("click");
    expect(wrapper.find('[data-test="ns-workspace-path"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="ns-ws-path"]').exists()).toBe(true);
  });

  it("New-path mode with an all-symbols path shows an error and does not create a session", async () => {
    const { wrapper, store } = mountDialog({
      agents: [{ name: "codex", driver: "codex" }],
      workspaces: [],
      agentCatalog: [{ driver: "codex", configured: true, installed: "builtin" }],
      sessions: [],
    });
    await flushPromises();
    await wrapper.get('[data-test="ns-ws-mode-path"]').trigger("click");
    await wrapper.get('[data-test="ns-ws-path"]').setValue("@@@");
    await wrapper.get('[data-test="ns-create"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="ns-error"]').exists()).toBe(true);
    expect(store.beginSessionCreation).not.toHaveBeenCalled();
  });

  it("does not create an agent when an all-symbols path yields an empty name (guard precedes createAgent)", async () => {
    const { wrapper, store } = mountDialog({
      agents: [{ name: "codex", driver: "codex" }],
      workspaces: [],
      agentCatalog: [
        { driver: "codex", configured: true, installed: "builtin" },
        { driver: "gemini", configured: false, installed: "yes" },
      ],
      sessions: [],
    });
    await flushPromises();
    await pick(wrapper, "ns-agent", "gemini");
    await wrapper.get('[data-test="ns-ws-mode-path"]').trigger("click");
    await wrapper.get('[data-test="ns-ws-path"]').setValue("@@@");
    await wrapper.get('[data-test="ns-create"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="ns-error"]').exists()).toBe(true);
    expect(store.createAgent).not.toHaveBeenCalled();
    expect(store.createWorkspace).not.toHaveBeenCalled();
    expect(store.beginSessionCreation).not.toHaveBeenCalled();
  });

  it("New-path mode with an all-CJK path creates a workspace with an opaque hashed name", async () => {
    const { wrapper, store } = mountDialog({
      agents: [{ name: "codex", driver: "codex" }],
      workspaces: [],
      agentCatalog: [{ driver: "codex", configured: true, installed: "builtin" }],
      sessions: [],
    });
    await flushPromises();
    await wrapper.get('[data-test="ns-ws-mode-path"]').trigger("click");
    await wrapper.get('[data-test="ns-ws-path"]').setValue("/Users/me/项目/后台服务");
    await wrapper.get('[data-test="ns-create"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="ns-error"]').exists()).toBe(false);
    expect(store.createWorkspace).toHaveBeenCalledWith("i1", "workspace-60b83561", "/Users/me/项目/后台服务");
    expect(store.beginSessionCreation).toHaveBeenCalledWith(
      "i1", "workspace-60b83561-codex", "codex", "workspace-60b83561", undefined, undefined,
    );
  });

  it("emits the resolved auto-generated alias immediately on create when alias was blank", async () => {
    const { wrapper, store } = mountDialog({
      agents: [{ name: "codex", driver: "codex" }],
      workspaces: [{ name: "backend", cwd: "/b" }],
      agentCatalog: [{ driver: "codex", configured: true, installed: "builtin" }],
      sessions: [],
    });
    await flushPromises();
    // leave alias blank → auto-generated "backend-codex"
    await wrapper.get('[data-test="ns-create"]').trigger("click");
    await flushPromises();
    // Optimistic: creation kicks off in the background and the dialog emits + closes at
    // once — no blocking in-dialog pending notice.
    expect(store.beginSessionCreation).toHaveBeenCalledWith("i1", "backend-codex", "codex", "backend", undefined, undefined);
    expect(wrapper.emitted("created")?.[0]).toEqual(["backend-codex"]);
    expect(wrapper.emitted("close")).toBeTruthy();
  });

  it("forwards a chosen model override on create", async () => {
    const { wrapper, store } = mountDialog({
      agents: [{ name: "codex", driver: "codex" }],
      workspaces: [{ name: "backend", cwd: "/b" }],
      agentCatalog: [{ driver: "codex", configured: true, installed: "builtin" }],
      sessions: [],
    });
    await flushPromises();
    await wrapper.get('[data-test="ns-model"]').setValue("gpt-5.2[high]");
    await wrapper.get('[data-test="ns-create"]').trigger("click");
    await flushPromises();
    expect(store.beginSessionCreation).toHaveBeenCalledWith("i1", "backend-codex", "codex", "backend", undefined, "gpt-5.2[high]");
  });

  it("opens the themed model dropdown and forwards a clicked suggestion", async () => {
    const { wrapper, store } = mountDialog({
      agents: [{ name: "codex", driver: "codex" }],
      workspaces: [{ name: "backend", cwd: "/b" }],
      agentCatalog: [{ driver: "codex", configured: true, installed: "builtin" }],
      sessions: [],
      capabilityModels: ["gpt-5.2[high]", "gpt-5.2[low]"],
    });
    await flushPromises();
    await wrapper.get('[data-test="ns-model"]').trigger("focus");
    const list = wrapper.find('[data-test="ns-model-list"]');
    expect(list.exists()).toBe(true);
    const items = list.findAll('[data-test="model-option"]');
    expect(items).toHaveLength(2);
    expect(items[0].attributes("data-model-id")).toBe("gpt-5.2[high]");
    expect(items[1].attributes("data-model-id")).toBe("gpt-5.2[low]");
    await items[0].trigger("mousedown");
    await wrapper.get('[data-test="ns-create"]').trigger("click");
    await flushPromises();
    expect(store.beginSessionCreation).toHaveBeenCalledWith("i1", "backend-codex", "codex", "backend", undefined, "gpt-5.2[high]");
  });

  it("filters the new-session model list before selecting", async () => {
    const { wrapper, store } = mountDialog({
      agents: [{ name: "codex", driver: "codex" }],
      workspaces: [{ name: "backend", cwd: "/b" }],
      capabilityModels: ["gpt-5.2[high]", "gpt-5.2[low]"],
      sessions: [],
    });
    await flushPromises();
    await wrapper.get('[data-test="ns-model"]').trigger("focus");
    expect(wrapper.findAll('[data-test="model-option"]')).toHaveLength(2);
    await wrapper.get('[data-test="model-picker-search"]').setValue("5.2[LOW]");
    expect(wrapper.findAll('[data-test="model-option"]')).toHaveLength(1);
    await wrapper.get('[data-test="model-option"]').trigger("mousedown");
    await wrapper.get('[data-test="ns-create"]').trigger("click");
    await flushPromises();
    expect(store.beginSessionCreation).toHaveBeenCalledWith("i1", "backend-codex", "codex", "backend", undefined, "gpt-5.2[low]");
  });

  it("treats a literal \"default\" (or blank) model as the agent default — no override sent", async () => {
    const { wrapper, store } = mountDialog({
      agents: [{ name: "codex", driver: "codex" }],
      workspaces: [{ name: "backend", cwd: "/b" }],
      agentCatalog: [{ driver: "codex", configured: true, installed: "builtin" }],
      sessions: [],
    });
    await flushPromises();
    await wrapper.get('[data-test="ns-model"]').setValue("  Default  ");
    await wrapper.get('[data-test="ns-create"]').trigger("click");
    await flushPromises();
    expect(store.beginSessionCreation).toHaveBeenCalledWith("i1", "backend-codex", "codex", "backend", undefined, undefined);
  });

  it("targets another online machine, loads its open Agents and models, and keeps the owner workspace", async () => {
    const { wrapper, store } = mountDialog({
      agents: [{ name: "codex", driver: "codex" }],
      workspaces: [{ name: "home", cwd: "/Users/me" }],
    });
    store.instances = [
      ...store.instances,
      { id: "i2", name: "mac", online: true, lastSeenAt: null, capabilities: [], sessionsLoaded: true, agents: [], workspaces: [], agentCatalog: [], sessions: [] },
    ] as never;
    const loadAgents = vi.spyOn(store, "loadExecutionAgents").mockResolvedValue([{ name: "claude", driver: "claude" }]);
    const capabilities = vi.mocked(store.getAgentCapabilities);
    capabilities.mockResolvedValue(readyCapability("runtime", [{ modelId: "sonnet", name: "Sonnet" }], { fetchedAt: "now", appliedModelId: "sonnet" }));
    await flushPromises();
    await wrapper.get('[data-test="ns-execution-machine"]').setValue("i2");
    await flushPromises();
    expect(loadAgents).toHaveBeenCalledWith("i1", "i2");
    expect(capabilities).toHaveBeenCalledWith("i1", { agent: "claude", workspace: "home", instanceId: "i2" });
    expect((wrapper.get('[data-test="ns-agent"]').element as HTMLButtonElement).textContent).toContain("claude");
    await wrapper.get("[data-test=ns-create]").trigger("click");
    await flushPromises();
    expect(store.beginSessionCreation).toHaveBeenCalledWith("i1", "home-claude", "claude", "home", undefined, undefined, "i2");
  });

  it("native source lists the agent's rollouts and attaches the chosen one by agentSessionId", async () => {
    const { wrapper, store } = mountDialog({
      agents: [{ name: "codex", driver: "codex" }],
      workspaces: [{ name: "backend", cwd: "/b" }],
      agentCatalog: [{ driver: "codex", configured: true, installed: "builtin" }],
      sessions: [],
      nativeSessions: [{ sessionId: "ses_99", title: "Prior work", updatedAt: "2026-06-10T00:00:00Z", cwd: "/b" }],
    });
    await flushPromises();
    await wrapper.get('[data-test="ns-source-native"]').trigger("click");
    await flushPromises();
    // The native list is queried for the chosen agent + workspace, and the picker shows.
    expect(store.listNativeSessions).toHaveBeenCalledWith("i1", "codex", "backend");
    expect(wrapper.find('[data-test="ns-native"]').exists()).toBe(true);
    // Creating now resumes the (preselected) native session via its agentSessionId.
    await wrapper.get('[data-test="ns-create"]').trigger("click");
    await flushPromises();
    expect(store.beginSessionCreation).toHaveBeenCalledWith("i1", "backend-codex", "codex", "backend", "ses_99");
  });

  it("native source with no rollouts shows an empty hint and blocks create", async () => {
    const { wrapper, store } = mountDialog({
      agents: [{ name: "codex", driver: "codex" }],
      workspaces: [{ name: "backend", cwd: "/b" }],
      agentCatalog: [{ driver: "codex", configured: true, installed: "builtin" }],
      sessions: [],
      nativeSessions: [],
    });
    await flushPromises();
    await wrapper.get('[data-test="ns-source-native"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="ns-native-empty"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="ns-create"]').attributes("disabled")).toBeDefined();
    expect(store.beginSessionCreation).not.toHaveBeenCalled();
  });

  it("surfaces a native-list failure as a distinct error block with an auth hint", async () => {
    const { wrapper, store } = mountDialog({
      agents: [{ name: "codex", driver: "codex" }],
      workspaces: [{ name: "backend", cwd: "/b" }],
      agentCatalog: [{ driver: "codex", configured: true, installed: "builtin" }],
      sessions: [],
    });
    vi.mocked(store.listNativeSessions).mockRejectedValue(new Error("Authentication required"));
    await flushPromises();
    await wrapper.get('[data-test="ns-source-native"]').trigger("click");
    await flushPromises();
    const err = wrapper.find('[data-test="ns-native-error"]');
    expect(err.exists()).toBe(true);
    expect(err.text()).toContain("Authentication required");
    expect(err.text()).toMatch(/isn't authenticated/i); // friendly next-step hint
    // The plain "no sessions" empty hint must NOT show when there's a real error.
    expect(wrapper.find('[data-test="ns-native-empty"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="ns-create"]').attributes("disabled")).toBeDefined();
  });

  it("ignores a stale native-list response that resolves after a newer selection", async () => {
    const { wrapper, store } = mountDialog({
      agents: [{ name: "codex", driver: "codex" }],
      workspaces: [
        { name: "backend", cwd: "/b" },
        { name: "frontend", cwd: "/f" },
      ],
      agentCatalog: [{ driver: "codex", configured: true, installed: "builtin" }],
      sessions: [],
    });
    // Deferred per workspace: the backend list hangs while the frontend list resolves
    // right away — the stale backend response must not overwrite the newer one.
    let resolveBackend!: (sessions: Array<{ sessionId: string; title?: string }>) => void;
    vi.mocked(store.listNativeSessions).mockImplementation((_id, _agent, workspace) =>
      workspace === "backend"
        ? new Promise((resolve) => { resolveBackend = resolve; })
        : Promise.resolve([{ sessionId: "ses_new", title: "Fresh frontend" }]),
    );
    await flushPromises();
    await wrapper.get('[data-test="ns-source-native"]').trigger("click"); // starts the backend list
    await pick(wrapper, "ns-workspace", "frontend"); // supersedes it before it resolves
    await flushPromises();
    // The newer (frontend) list has landed.
    expect(wrapper.get('[data-test="ns-native"]').text()).toContain("Fresh frontend");
    // Now the stale backend response finally resolves — it must be ignored.
    resolveBackend([{ sessionId: "ses_old", title: "Stale backend" }]);
    await flushPromises();
    expect(wrapper.get('[data-test="ns-native"]').text()).toContain("Fresh frontend");
    expect(wrapper.get('[data-test="ns-native"]').text()).not.toContain("Stale backend");
  });

  it("renders Chinese strings when the locale is zh-CN", async () => {
    i18n.global.locale.value = "zh-CN";
    try {
      const { wrapper } = mountDialog({
        agents: [{ name: "codex", driver: "codex" }],
        workspaces: [{ name: "backend", cwd: "/b" }],
        agentCatalog: [{ driver: "codex", configured: true, installed: "builtin" }],
        sessions: [],
      });
      await flushPromises();
      const dialog = wrapper.get('[data-test="new-session-dialog"]');
      expect(dialog.text()).toContain("新建会话");
      expect(dialog.text()).toContain("创建");
    } finally {
      i18n.global.locale.value = "en";
    }
  });

  it("closes optimistically on create — emits created+close without blocking on the slow RPC", async () => {
    const { wrapper, store } = mountDialog({
      agents: [{ name: "codex", driver: "codex" }],
      workspaces: [{ name: "backend", cwd: "/b" }],
      agentCatalog: [{ driver: "codex", configured: true, installed: "builtin" }],
      sessions: [],
    });
    await flushPromises();
    await wrapper.get('[data-test="ns-alias"]').setValue("backend");
    await wrapper.get('[data-test="ns-create"]').trigger("click");
    await flushPromises();
    // No in-dialog pending notice — the dialog hands creation to the background and leaves.
    expect(wrapper.find('[data-test="ns-pending"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="ns-error"]').exists()).toBe(false);
    expect(store.beginSessionCreation).toHaveBeenCalledWith("i1", "backend", "codex", "backend", undefined, undefined);
    expect(wrapper.emitted("created")?.[0]).toEqual(["backend"]);
    expect(wrapper.emitted("close")).toBeTruthy();
  });

  it("stops the refresh spin when a superseded read never gets to run", async () => {
    // The first read is still in flight when the workspace moves to a new path.
    // That read is fenced off and the new call returns before it can fetch, so
    // nothing would ever clear the flag: the only fetch affordance would stay
    // disabled and spinning for the rest of the dialog's life.
    const { wrapper, store } = mountDialog({
      agents: [{ name: "codex", driver: "codex" }],
      workspaces: [{ name: "backend", cwd: "/b" }],
      agentCatalog: [{ driver: "codex", configured: true, installed: "builtin" }],
      sessions: [],
    });
    let release: (() => void) | undefined;
    const inFlight = new Promise<void>((resolve) => { release = resolve; });
    vi.mocked(store.getAgentCapabilities).mockImplementation(async () => {
      await inFlight;
      return needsSetupCapability(
        { code: "discovery-available", message: "no saved model list" },
        "Fetch the model list.",
        { fetchedAt: "2026-10-09T00:00:00.000Z" },
      );
    });
    await flushPromises();
    const refresh = () => wrapper.get('[data-test="model-picker-refresh"]');
    expect(refresh().find("svg").classes()).toContain("animate-spin");

    await wrapper.get('[data-test="ns-ws-mode-path"]').trigger("click");
    await flushPromises();
    expect(refresh().find("svg").classes()).not.toContain("animate-spin");
    expect(refresh().attributes("disabled")).toBeUndefined();
    release?.();
  });

  it("an older read that lands last cannot clear the newer read's spin", async () => {
    const { wrapper, store } = mountDialog({
      agents: [{ name: "codex", driver: "codex" }, { name: "claude", driver: "claude" }],
      workspaces: [{ name: "backend", cwd: "/b" }],
      agentCatalog: [{ driver: "codex", configured: true, installed: "builtin" }],
      sessions: [],
    });
    const state = readyCapability("session", [{ modelId: "gpt-a" }], {
      fetchedAt: "2026-10-09T00:00:00.000Z",
      efforts: { status: "unavailable" },
    });
    const firstGate = Promise.withResolvers<typeof state>();
    const secondGate = Promise.withResolvers<typeof state>();
    let calls = 0;
    vi.mocked(store.getAgentCapabilities).mockImplementation(async () => {
      calls += 1;
      return calls === 1 ? firstGate.promise : secondGate.promise;
    });
    await flushPromises();
    // A second read supersedes the first before either settles.
    await wrapper.get('[data-test="ns-agent"]').trigger("click");
    await wrapper.get('[data-value="claude"]').trigger("click");
    await flushPromises();
    expect(calls).toBeGreaterThan(1);
    const spin = () => wrapper.get('[data-test="model-picker-refresh"]').find("svg").classes();
    expect(spin()).toContain("animate-spin");
    // The fenced older read must not turn the newer read's spinner off.
    firstGate.resolve(state);
    await flushPromises();
    expect(spin()).toContain("animate-spin");
    secondGate.resolve(state);
    await flushPromises();
    expect(spin()).not.toContain("animate-spin");
  });

  it("browse button fills the path field from the picker's confirm", async () => {
    const { wrapper } = mountDialog();
    await flushPromises();
    await wrapper.get('[data-test="ns-ws-mode-path"]').trigger("click");
    await wrapper.get('[data-test="ns-ws-browse"]').trigger("click");
    expect(wrapper.findComponent({ name: "DirectoryPicker" }).exists()).toBe(true);
    await wrapper.findComponent({ name: "DirectoryPicker" }).vm.$emit("confirm", "/srv/app");
    await flushPromises();
    expect((wrapper.get('[data-test="ns-ws-path"]').element as HTMLInputElement).value).toBe("/srv/app");
    // picker closed after confirm
    expect(wrapper.findComponent({ name: "DirectoryPicker" }).exists()).toBe(false);
  });
});
