import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import { createPinia, setActivePinia } from "pinia";
import WorkbenchShell from "../../thread/WorkbenchShell.vue";
import NewWorkerPanel from "../../thread/right-sidebar/tabs/NewWorkerPanel.vue";
import TeamPresetPanel from "../../thread/right-sidebar/tabs/TeamPresetPanel.vue";
import SaveTeamTemplatePanel from "../../thread/right-sidebar/tabs/SaveTeamTemplatePanel.vue";
import TeamPartnerPicker from "../../thread/right-sidebar/tabs/TeamPartnerPicker.vue";
import TeamMemberTabBody from "../../thread/right-sidebar/tabs/TeamMemberTabBody.vue";
import TeamMemberRoleDialog from "../../thread/right-sidebar/tabs/TeamMemberRoleDialog.vue";
import ToastHost from "../../components/ToastHost.vue";
import TeamDispatchReceipt from "../../thread/right-sidebar/tabs/TeamDispatchReceipt.vue";
import { createThreadEngine } from "../../thread/store";
import type { ThreadScope } from "../../thread/store";
import { PluginUIHost } from "../../thread/plugin-ui";
import {
  isTeamMultiMachine,
  machineDisplayName,
  resolveRemoteWorkspaceSelection,
  teamMachineChoice,
  teamMachineChoices,
  teamRemoteReasonText,
  teamRemoteInstances,
} from "../../thread/team-remote";
import {
  attachTeamMember,
  createTeamMember,
  deriveTeam,
  dispatchMemberScope,
  dispatchMemberScopeKey,
  memberScope,
  memberScopeKey,
  memberScopeKeyOf,
  teamMemberInstanceId,
  type TeamDispatch,
  type TeamMember,
  type TeamPreset,
} from "../../thread/team-client";
import {
  clearAllTeamWorkerDrafts,
  clearRolePermissionPreference,
  readTeamRolePrefs,
  readTeamWorkerDraft,
  rememberSuccessfulWorker,
  teamWorkerScopeKey,
} from "../../thread/team-role-storage";
import { teamRoleErrorText } from "../../thread/team-role-templates";
import { resetRightSidebarStore, rightSidebarSession } from "../../thread/right-sidebar";
import { clearAllCenterTabs } from "../../lib/center-tabs";
import { modalLayers } from "../../lib/mobile-back";
import {
  deferred,
  fakeClient,
  makeRuntimeStatus,
  makeThread,
  makeWorkspace,
  officialPluginManifests,
} from "./helpers";
import { i18n } from "../../i18n";

const NOW = "2026-12-04T00:00:00.000Z";
const LEAD_SCOPE: ThreadScope = { instanceId: "i1", threadId: "lead-1" };

const MEMBER: TeamMember = {
  id: "tm-1",
  instanceId: "i1",
  leadThreadId: "lead-1",
  memberThreadId: "member-1",
  kind: "worker",
  label: "Ada",
  roleTemplateId: "developer",
  roleName: "Developer",
  readOnly: false,
  createdAt: NOW,
  updatedAt: NOW,
};

function el<T extends HTMLElement = HTMLElement>(selector: string): T {
  const found = document.querySelector<T>(selector);
  if (!found) throw new Error(`missing ${selector}`);
  return found;
}

function maybe<T extends HTMLElement = HTMLElement>(selector: string): T | null {
  return document.querySelector<T>(selector);
}

async function click(selector: string): Promise<void> {
  el(selector).click();
  await nextTick();
  await flushPromises();
}

async function mousedown(selector: string): Promise<void> {
  el(selector).dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
  await nextTick();
  await flushPromises();
}

async function settle(): Promise<void> {
  await flushPromises();
  await new Promise((resolve) => setTimeout(resolve, 20));
  await flushPromises();
}

async function setInput(selector: string, value: string): Promise<void> {
  const input = el<HTMLInputElement | HTMLTextAreaElement>(selector);
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await nextTick();
}

function baseHandlers(overrides: Record<string, (input: unknown, routing?: unknown) => unknown> = {}) {
  return {
    "remote.agents.list": () => ({
      agents: [{ name: "codex", driver: "codex", configured: true, installed: true }],
    }),
    "workspaces.list": () => ({ workspaces: [makeWorkspace("w1", { name: "Repo One" })] }),
    "runtime.models.get": () => ({ models: [{ modelId: "gpt-5", name: "GPT-5" }] }),
    "runtime.capabilities.get": () => ({
      models: [{ modelId: "gpt-5", name: "GPT-5" }],
      efforts: { available: ["low", "high"], current: "low", known: true },
      commands: {},
    }),
    "team.templates.list": () => ({ roles: [], presets: [] }),
    "team.members.list": () => ({ members: [], dispatches: [] }),
    "team.members.create": (input: unknown) => {
      const body = input as Record<string, unknown>;
      const member: TeamMember = {
        ...MEMBER,
        id: "tm-new",
        memberThreadId: "member-new",
        label: String(body.label ?? "Worker"),
        ...(body.memberInstanceId ? { memberInstanceId: String(body.memberInstanceId) } : {}),
        ...(body.roleTemplateId ? { roleTemplateId: String(body.roleTemplateId) } : {}),
        ...(body.roleName ? { roleName: String(body.roleName) } : {}),
        ...(typeof body.readOnly === "boolean" ? { readOnly: body.readOnly } : {}),
      };
      return { member, thread: makeThread({ id: "member-new", title: member.label }) };
    },
    "team.members.attach": () => ({ member: MEMBER, alreadyMember: false }),
    "team.members.detach": () => ({ detached: true }),
    "team.members.dispatch": () => ({ dispatches: [] }),
    "team.dispatches.list": () => ({ dispatches: [] }),
    "threads.list": () => ({ items: [makeThread({ id: "lead-1", title: "Lead One" })] }),
    "threads.get": (input: unknown) => {
      const { instanceId, threadId } = input as { instanceId?: string; threadId: string };
      return {
        thread: makeThread({
          id: threadId,
          title: threadId === "lead-1" ? "Lead One" : `${instanceId ?? "i1"}:${threadId}`,
          workspaceId: "w1",
        }),
      };
    },
    "threads.timeline.get": () => ({ events: [], hasMore: false, clearEpoch: 0, revision: 1 }),
    "turns.queue.list": () => ({ items: [] }),
    "interactions.list": () => ({ interactions: [] }),
    "plugin.collab.list": () => ({ envelopes: [] }),
    "turns.send": () => ({
      turn: { id: "turn-1", threadId: "member-new", state: "running" },
      event: {
        id: "e1",
        threadId: "member-new",
        seq: 1,
        kind: "message",
        payload: { text: "hi" },
        createdAt: NOW,
      },
    }),
    "plugins.list": () => ({ plugins: officialPluginManifests() }),
    ...overrides,
  };
}

function makeStore(options: {
  hostMode?: "relay" | "local";
  instances?: ReturnType<typeof makeRuntimeStatus>[];
  overrides?: Record<string, (input: unknown, routing?: unknown) => unknown>;
} = {}) {
  const hostMode = options.hostMode ?? "relay";
  const instances = options.instances ?? [
    makeRuntimeStatus("i1", { name: "Lead Mac", capabilities: ["team.remote.v1"] }),
  ];
  const fake = fakeClient(
    baseHandlers({
      "remote.instances.list": () => ({ instances }),
      ...(options.overrides ?? {}),
    }),
    { config: async () => ({ hostMode }) },
  );
  const store = createThreadEngine(fake.client);
  store.data.instanceNames = Object.fromEntries(instances.map((entry) => [entry.instanceId, entry.name ?? entry.instanceId]));
  store.data.remoteInstances = instances;
  store.ensurePane(LEAD_SCOPE).thread = makeThread({
    id: "lead-1",
    title: "Lead One",
    workspaceId: "w1",
  });
  return { fake, store };
}

const MULTI_INSTANCES = [
  makeRuntimeStatus("i1", { name: "Lead Mac", capabilities: ["team.remote.v1"] }),
  makeRuntimeStatus("i2", { name: "Build Box", capabilities: ["team.remote.v1"] }),
  makeRuntimeStatus("i3", { name: "Old Mac", capabilities: [] }),
  makeRuntimeStatus("i4", { name: "Sleepy", online: false, capabilities: ["team.remote.v1"] }),
];

async function mountWorker(
  storeOptions: Parameters<typeof makeStore>[0] = {},
  members: TeamMember[] = [],
  props: Record<string, unknown> = {},
) {
  const { fake, store } = makeStore(storeOptions);
  const wrapper = mount(NewWorkerPanel, {
    attachTo: document.body,
    props: { store, scope: LEAD_SCOPE, members, locale: "en", ...props },
  });
  await flushPromises();
  await flushPromises();
  return { fake, store, wrapper };
}

beforeEach(() => {
  setActivePinia(createPinia());
  localStorage.clear();
  clearAllTeamWorkerDrafts();
  resetRightSidebarStore();
  clearAllCenterTabs();
  modalLayers.value = [];
  document.body.innerHTML = "";
  window.innerWidth = 1024;
  i18n.global.locale.value = "en";
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
  clearAllTeamWorkerDrafts();
  resetRightSidebarStore();
  clearAllCenterTabs();
  modalLayers.value = [];
  window.innerWidth = 1024;
  i18n.global.locale.value = "en";
  vi.restoreAllMocks();
});

describe("team remote helpers and storage", () => {
  it("hard-gates multi-machine mode on confirmed relay plus a second online instance", async () => {
    const onlineTwo = makeStore({
      instances: [
        makeRuntimeStatus("i1", { name: "Lead", capabilities: ["team.remote.v1"] }),
        makeRuntimeStatus("i2", { name: "Build", capabilities: ["team.remote.v1"] }),
        makeRuntimeStatus("i3", { name: "Offline", online: false, capabilities: ["team.remote.v1"] }),
      ],
    });
    const { store, fake } = onlineTwo;
    expect(isTeamMultiMachine(store, "i1")).toBe(false);
    await store.ensureHostMode();
    expect(store.isConfirmedRelay()).toBe(true);
    expect(isTeamMultiMachine(store, "i1")).toBe(true);
    fake.client; // keep fake referenced

    const localHost = makeStore({
      hostMode: "local",
      instances: [
        makeRuntimeStatus("i1", { name: "Lead", capabilities: ["team.remote.v1"] }),
        makeRuntimeStatus("i2", { name: "Build", capabilities: ["team.remote.v1"] }),
      ],
    });
    await localHost.store.ensureHostMode();
    expect(localHost.store.isConfirmedRelay()).toBe(false);
    expect(isTeamMultiMachine(localHost.store, "i1")).toBe(false);

    const oneOnline = makeStore({
      instances: [
        makeRuntimeStatus("i1", { name: "Lead", capabilities: ["team.remote.v1"] }),
        makeRuntimeStatus("i2", { name: "Offline A", online: false, capabilities: ["team.remote.v1"] }),
        makeRuntimeStatus("i3", { name: "Offline B", online: false, capabilities: ["team.remote.v1"] }),
      ],
    });
    await oneOnline.store.ensureHostMode();
    expect(isTeamMultiMachine(oneOnline.store, "i1")).toBe(false);

    const unsupportedOnly = makeStore({
      instances: [
        makeRuntimeStatus("i1", { name: "Lead", capabilities: ["team.remote.v1"] }),
        makeRuntimeStatus("i2", { name: "Old", capabilities: [] }),
      ],
    });
    await unsupportedOnly.store.ensureHostMode();
    expect(isTeamMultiMachine(unsupportedOnly.store, "i1")).toBe(true);
  });

  it("describes local, supported, capability-disabled, and offline machines with honest neutral reasons", async () => {
    const { store } = makeStore({
      instances: [
        makeRuntimeStatus("i1", { name: "Lead Mac", capabilities: ["team.remote.v1"] }),
        makeRuntimeStatus("i2", { name: "Build Box", capabilities: ["team.remote.v1"] }),
        makeRuntimeStatus("i3", { name: "Old Mac", capabilities: [] }),
        makeRuntimeStatus("i4", { name: "Sleepy", online: false, capabilities: ["team.remote.v1"] }),
        makeRuntimeStatus("i5", { name: "Locked", capabilities: [] }),
      ],
    });
    await store.ensureHostMode();
    expect(teamRemoteInstances(store)).toHaveLength(5);
    const choices = teamMachineChoices(store, "i1", "en");
    expect(choices.map((choice) => choice.instanceId)).toEqual(["i1", "i2", "i3", "i4", "i5"]);
    expect(choices[0]).toMatchObject({ isLocal: true, online: true, supported: true, disabled: false });
    expect(choices[1]).toMatchObject({ disabled: false, reason: "" });
    expect(choices[2]).toMatchObject({ disabled: true, reason: "unsupported" });
    expect(choices[3]).toMatchObject({ disabled: true, reason: "offline" });
    expect(choices[4]).toMatchObject({ disabled: true, reason: "unsupported" });
    expect(machineDisplayName(choices[0], "i1", "en")).toBe("Lead Mac (This machine)");
    expect(machineDisplayName(choices[0], "i1", "zh-CN")).toBe("Lead Mac（本机）");
    expect(machineDisplayName(undefined, "i9", "en")).toBe("i9");
    expect(teamRemoteReasonText("offline", "en")).toBe("Offline");
    expect(teamRemoteReasonText("unsupported", "zh-CN")).toContain("未启用跨设备团队或版本不支持");
    expect(teamRemoteReasonText("unsupported", "en")).toContain("Cross-device team disabled or update required");
    expect(teamRemoteReasonText("disabled", "zh-CN")).toContain("未启用");
    expect(teamMachineChoice(store, "i1", "i2", "en")?.name).toBe("Build Box");
  });

  it("preselects a remote workspace only when the choice is forced", () => {
    const w = (id: string, name: string) => makeWorkspace(id, { name });
    expect(resolveRemoteWorkspaceSelection([], { id: "w1", name: "Repo" })).toBe("");
    expect(resolveRemoteWorkspaceSelection([w("a", "Alpha")], { id: "w1", name: "Repo" })).toBe("a");
    expect(resolveRemoteWorkspaceSelection([w("a", "Repo"), w("b", "Beta")], { id: "w1", name: "repo" })).toBe("a");
    expect(resolveRemoteWorkspaceSelection([w("w1", "Alpha"), w("b", "Beta")], { id: "w1", name: "Repo" })).toBe("w1");
    expect(resolveRemoteWorkspaceSelection([w("a", "Alpha"), w("b", "Beta")], { id: "w1", name: "Repo" })).toBe("");
    expect(resolveRemoteWorkspaceSelection([w("a", "Repo"), w("b", "repo")], { id: "w1", name: "Repo" })).toBe("");
  });

  it("uses composite member scopes for remote threads and isolates same thread ids across machines", () => {
    const remoteA: TeamMember = {
      ...MEMBER,
      id: "tm-a",
      memberInstanceId: "i2",
      memberThreadId: "shared-1",
      label: "Remote A",
    };
    const remoteB: TeamMember = {
      ...MEMBER,
      id: "tm-b",
      memberInstanceId: "i3",
      memberThreadId: "shared-1",
      label: "Remote B",
    };
    expect(teamMemberInstanceId(remoteA)).toBe("i2");
    expect(memberScope(remoteA)).toEqual({ instanceId: "i2", threadId: "shared-1" });
    expect(memberScopeKey(remoteA)).toBe("i2:shared-1");
    expect(memberScopeKey(remoteB)).toBe("i3:shared-1");
    expect(memberScopeKeyOf("i2", "shared-1")).toBe("i2:shared-1");
    const dispatchA: TeamDispatch = {
      id: "d-a",
      instanceId: "i1",
      memberInstanceId: "i2",
      leadThreadId: "lead-1",
      memberThreadId: "shared-1",
      source: "user_mention",
      deliveryRequestId: "req-a",
      promptPreview: "a",
      status: "running",
      createdAt: NOW,
      updatedAt: NOW,
    };
    expect(dispatchMemberScope(dispatchA)).toEqual({ instanceId: "i2", threadId: "shared-1" });
    expect(dispatchMemberScopeKey(dispatchA)).toBe("i2:shared-1");
    const { store } = makeStore();
    store.data.activeTurns["i2:shared-1"] = {
      scope: { instanceId: "i2", threadId: "shared-1" },
      turnId: "t1",
      state: "running",
    };
    const derived = deriveTeam(store, [remoteA, remoteB], [dispatchA]);
    expect(derived.members.map((entry) => entry.state)).toEqual(["running", "idle"]);
    expect(derived.aggregate).toBe("running");
  });

  it("routes team create/attach to the Lead while sending remote fields only for remote targets", async () => {
    const calls: Array<{ name: string; input: unknown; routing?: unknown }> = [];
    const store = {
      isConfirmedRelay: () => true,
      rpc: vi.fn(async (name: string, input: unknown, routing?: unknown) => {
        calls.push({ name, input, routing });
        return {};
      }),
    } as never;
    await createTeamMember(store, {
      instanceId: "i1",
      leadThreadId: "lead-1",
      memberInstanceId: "i2",
      workspaceId: "w2",
      label: "Ada",
      roleTemplateId: "developer",
      roleName: "Developer",
      rolePrompt: "Build.",
      readOnly: false,
      requestId: "req-1",
    });
    expect(calls[0]).toMatchObject({
      routing: { instanceId: "i1" },
      input: {
        instanceId: "i1",
        leadThreadId: "lead-1",
        memberInstanceId: "i2",
        workspaceId: "w2",
        requestId: "req-1",
      },
    });
    await createTeamMember(store, { instanceId: "i1", leadThreadId: "lead-1", label: "Local" });
    expect(calls[1]!.input).not.toHaveProperty("memberInstanceId");
    expect(calls[1]!.input).not.toHaveProperty("workspaceId");
    await attachTeamMember(store, {
      instanceId: "i1",
      leadThreadId: "lead-1",
      memberThreadId: "shared-1",
      memberInstanceId: "i2",
    });
    expect(calls[2]!.input).toMatchObject({
      instanceId: "i1",
      memberThreadId: "shared-1",
      memberInstanceId: "i2",
    });
    expect(calls[2]!.routing).toEqual({ instanceId: "i1" });
    await attachTeamMember(store, {
      instanceId: "i1",
      leadThreadId: "lead-1",
      memberThreadId: "local-1",
    });
    expect(calls[3]!.input).not.toHaveProperty("memberInstanceId");
  });

  it("maps remote error codes and keeps role preferences isolated per machine", () => {
    for (const code of [
      "team-remote-unavailable",
      "team-remote-disabled",
      "team-remote-unsupported",
      "team-remote-no-workspace",
      "team-remote-workspace-required",
      "team-workspace-unavailable",
      "team-instance-mismatch",
    ]) {
      const error = Object.assign(new Error(code), { code });
      expect(teamRoleErrorText(error, "en")).not.toContain(code);
      expect(teamRoleErrorText(error, "zh-CN")).not.toContain(code);
    }
    expect(teamRoleErrorText(Object.assign(new Error("x"), { code: "team-workspace-unavailable" }), "en"))
      .toContain("workspace is unavailable");
    expect(teamRoleErrorText(Object.assign(new Error("x"), { code: "team-instance-mismatch" }), "en"))
      .toContain("does not match this instance");
    expect(teamRoleErrorText(Object.assign(new Error("x"), { code: "team-remote-unsupported" }), "en"))
      .toBe("Cross-device team disabled or update required on the target machine.");
    rememberSuccessfulWorker({
      roleId: "developer",
      order: ["developer"],
      agent: "codex",
      model: "local-model",
      effort: "low",
      instanceId: "i1",
      legacy: true,
    });
    rememberSuccessfulWorker({
      roleId: "developer",
      order: ["developer"],
      agent: "claude",
      model: "remote-model",
      effort: "high",
      permissionMode: "acceptEdits",
      instanceId: "i2",
      legacy: false,
    });
    expect(readTeamRolePrefs("developer")).toMatchObject({ agent: "codex", model: "local-model" });
    expect(readTeamRolePrefs("developer", "i1")).toMatchObject({ agent: "codex", model: "local-model" });
    expect(readTeamRolePrefs("developer", "i2")).toMatchObject({
      agent: "claude",
      model: "remote-model",
      effort: "high",
      permissionMode: "acceptEdits",
    });
    clearRolePermissionPreference("developer", "i2", false);
    expect(readTeamRolePrefs("developer", "i2").permissionMode).toBeUndefined();
    expect(readTeamRolePrefs("developer", "i2").agent).toBe("claude");
    clearRolePermissionPreference("developer", "i1", true);
    expect(readTeamRolePrefs("developer", "i1").permissionMode).toBeUndefined();
  });
});

describe("New Worker cross-device flow", () => {
  it("keeps single-machine mode completely device-free even with offline instances", async () => {
    const single = await mountWorker({
      instances: [
        makeRuntimeStatus("i1", { name: "Lead Mac", capabilities: ["team.remote.v1"] }),
        makeRuntimeStatus("i2", { name: "Sleepy", online: false, capabilities: ["team.remote.v1"] }),
      ],
    });
    expect(maybe('[data-test="new-worker-machine-field"]')).toBeNull();
    expect(maybe('[data-test="new-worker-machine"]')).toBeNull();
    expect(maybe('[data-test="new-worker-workspace-field"]')).toBeNull();
    expect(document.body.textContent).not.toContain("Runs on");
    expect(document.body.textContent).not.toContain("Sleepy");
    expect(document.body.textContent).not.toContain("(This machine)");
    single.wrapper.unmount();

    const local = await mountWorker({
      hostMode: "local",
      instances: [
        makeRuntimeStatus("i1", { name: "Lead Mac", capabilities: ["team.remote.v1"] }),
        makeRuntimeStatus("i2", { name: "Build Box", capabilities: ["team.remote.v1"] }),
      ],
    });
    expect(maybe('[data-test="new-worker-machine-field"]')).toBeNull();
    expect(maybe('[data-test="new-worker-machine"]')).toBeNull();
    expect(document.body.textContent).not.toContain("Build Box");
    local.wrapper.unmount();
  });

  it("shows the machine selector with disabled reasons and loads remote agents and a forced workspace", async () => {
    const disabled = makeRuntimeStatus("i5", { name: "Locked", capabilities: [] });
    const agents = deferred<{ agents: Array<Record<string, unknown>> }>();
    const workspaces = deferred<{ workspaces: ReturnType<typeof makeWorkspace>[] }>();
    const { fake, wrapper } = await mountWorker({
      instances: [...MULTI_INSTANCES, disabled],
      overrides: {
        "remote.agents.list": (input) => {
          const target = (input as { executionInstanceId: string }).executionInstanceId;
          return target === "i2" ? agents.promise : { agents: [{ name: "codex", driver: "codex", configured: true }] };
        },
        "workspaces.list": (input) => {
          const body = input as { instanceId?: string };
          if (body.instanceId === "i2") return workspaces.promise;
          if (body.instanceId !== "i1") return { workspaces: [makeWorkspace("remote-w3", { name: "Remote C" })] };
          return { workspaces: [makeWorkspace("w1", { name: "Repo One" })] };
        },
      },
    });
    expect(el('[data-test="new-worker-machine-field"]')).toBeTruthy();
    expect(el('[data-test="new-worker-machine"]').textContent).toContain("Lead Mac (This machine)");
    await click('[data-test="new-worker-machine"]');
    expect(el('[data-test="new-worker-machine-option-i2"]').hasAttribute("disabled")).toBe(false);
    expect(el('[data-test="new-worker-machine-option-i3"]').hasAttribute("disabled")).toBe(true);
    expect(el('[data-test="new-worker-machine-option-i3"]').textContent).toContain("Cross-device team disabled or update required");
    expect(el('[data-test="new-worker-machine-option-i4"]').hasAttribute("disabled")).toBe(true);
    expect(el('[data-test="new-worker-machine-option-i4"]').textContent).toContain("Offline");
    expect(el('[data-test="new-worker-machine-option-i5"]').hasAttribute("disabled")).toBe(true);
    expect(el('[data-test="new-worker-machine-option-i5"]').textContent).toContain("Cross-device team disabled or update required");
    await mousedown('[data-test="new-worker-machine-option-i2"]');
    expect(el('[data-test="new-worker-machine"]').textContent).toContain("Build Box");
    expect(el('[data-test="new-worker-remote-loading"]')).toBeTruthy();
    expect(el('[data-test="new-worker-machine-field"]').getAttribute("aria-busy")).toBe("true");
    expect(el('[data-test="new-worker-create"]').hasAttribute("disabled")).toBe(true);
    expect(fake.calls.some((call) => call.name === "remote.agents.list"
      && (call.input as { executionInstanceId: string }).executionInstanceId === "i2")).toBe(true);
    expect(fake.calls.some((call) => call.name === "workspaces.list"
      && (call.input as { instanceId?: string }).instanceId === "i2")).toBe(true);
    agents.resolve({ agents: [{ name: "claude", driver: "claude", configured: true, installed: true }] });
    workspaces.resolve({ workspaces: [makeWorkspace("remote-w2", { name: "Remote Repo" })] });
    await flushPromises();
    await flushPromises();
    expect(el<HTMLInputElement>('[data-test="new-worker-agent"]').value).toBe("claude");
    expect(el('[data-test="new-worker-workspace-select"]').getAttribute("data-selected")).toBe("remote-w2");
    expect(el('[data-test="new-worker-create"]').hasAttribute("disabled")).toBe(false);
    // Remote failure must not leak local agents/models.
    expect(document.body.textContent).not.toContain("codex");
    wrapper.unmount();
  });

  it("auto-expands remote workspace selection and refuses arbitrary workspace picks until chosen", async () => {
    const { fake, wrapper } = await mountWorker({
      instances: MULTI_INSTANCES,
      overrides: {
        "remote.agents.list": () => ({ agents: [{ name: "claude", driver: "claude", configured: true }] }),
        "workspaces.list": (input) => {
          const body = input as { instanceId?: string };
          if (body.instanceId === "i2") {
            return { workspaces: [makeWorkspace("wa", { name: "Alpha" }), makeWorkspace("wb", { name: "Beta" })] };
          }
          if (body.instanceId !== "i1") return { workspaces: [makeWorkspace("wc", { name: "Gamma" })] };
          return { workspaces: [makeWorkspace("w1", { name: "Repo One" })] };
        },
      },
    });
    await click('[data-test="new-worker-machine"]');
    await mousedown('[data-test="new-worker-machine-option-i2"]');
    await flushPromises();
    expect(maybe('[data-test="new-worker-advanced"]')).not.toBeNull();
    expect(el('[data-test="new-worker-workspace-select"]').getAttribute("data-selected")).toBe("");
    expect(el('[data-test="new-worker-workspace-choose"]')).toBeTruthy();
    expect(el('[data-test="new-worker-create"]').hasAttribute("disabled")).toBe(true);
    await click('[data-test="new-worker-workspace-select"]');
    const alpha = Array.from(document.querySelectorAll<HTMLElement>('[data-test="new-worker-workspace-option"]'))
      .find((option) => option.textContent?.includes("Alpha"));
    expect(alpha).toBeTruthy();
    alpha!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    await nextTick();
    await flushPromises();
    expect(el('[data-test="new-worker-workspace-select"]').getAttribute("data-selected")).toBe("wa");
    expect(el('[data-test="new-worker-create"]').hasAttribute("disabled")).toBe(false);
    expect(fake.calls.some((call) => call.name === "team.members.create")).toBe(false);
    wrapper.unmount();
  });

  it("blocks when the remote has no workspace and retries failed remote loads without local fallback", async () => {
    let failAgents = true;
    const workspaces: ReturnType<typeof makeWorkspace>[] = [];
    const { fake, wrapper } = await mountWorker({
      instances: MULTI_INSTANCES,
      overrides: {
        "remote.agents.list": (input) => {
          const target = (input as { executionInstanceId: string }).executionInstanceId;
          if (target === "i2" && failAgents) {
            return Promise.reject(Object.assign(new Error("remote unavailable"), { code: "team-remote-unavailable" }));
          }
          return { agents: [{ name: "claude", driver: "claude", configured: true }] };
        },
        "workspaces.list": (input) => {
          const body = input as { instanceId?: string };
          if (body.instanceId === "i2") {
            return { workspaces: [...workspaces] };
          }
          if (body.instanceId !== "i1") return { workspaces: [makeWorkspace("w3", { name: "Remote C" })] };
          return { workspaces: [makeWorkspace("w1", { name: "Repo One" })] };
        },
      },
    });
    await click('[data-test="new-worker-machine"]');
    await mousedown('[data-test="new-worker-machine-option-i2"]');
    await flushPromises();
    expect(el('[data-test="new-worker-agents-error"]').textContent).toContain("offline or unavailable");
    expect(el('[data-test="new-worker-workspace-empty"]').textContent).toContain("no available workspace");
    expect(el('[data-test="new-worker-create"]').hasAttribute("disabled")).toBe(true);
    expect(maybe('[data-test="new-worker-error"]')).toBeNull();
    failAgents = false;
    await click('[data-test="new-worker-agents-retry"]');
    await flushPromises();
    expect(maybe('[data-test="new-worker-agents-error"]')).toBeNull();
    expect(el<HTMLInputElement>('[data-test="new-worker-agent"]').value).toBe("claude");
    expect(el('[data-test="new-worker-create"]').hasAttribute("disabled")).toBe(true);

    wrapper.unmount();
    document.body.innerHTML = "";

    // A rejected workspace load shows an inline error with retry and never creates locally.
    let workspaceFails = true;
    const rejected = await mountWorker({
      instances: MULTI_INSTANCES,
      overrides: {
        "remote.agents.list": () => ({ agents: [{ name: "claude", driver: "claude", configured: true }] }),
        "workspaces.list": (input) => {
          const body = input as { instanceId?: string };
          if (body.instanceId === "i2") {
            if (workspaceFails) return Promise.reject(new Error("workspace downtime"));
            return { workspaces: [makeWorkspace("w2", { name: "Remote Repo" })] };
          }
          return { workspaces: [makeWorkspace("w1", { name: "Repo One" })] };
        },
      },
    });
    await click('[data-test="new-worker-machine"]');
    await mousedown('[data-test="new-worker-machine-option-i2"]');
    await flushPromises();
    expect(el('[data-test="new-worker-workspace-error"]').textContent).toContain("workspace downtime");
    expect(el('[data-test="new-worker-create"]').hasAttribute("disabled")).toBe(true);
    workspaceFails = false;
    await click('[data-test="new-worker-workspace-retry"]');
    await flushPromises();
    await flushPromises();
    expect(maybe('[data-test="new-worker-workspace-error"]')).toBeNull();
    expect(el('[data-test="new-worker-workspace-select"]').getAttribute("data-selected")).toBe("w2");
    expect(el('[data-test="new-worker-create"]').hasAttribute("disabled")).toBe(false);
    expect(rejected.fake.calls.some((call) => call.name === "team.members.create")).toBe(false);
    rejected.wrapper.unmount();
  });

  it("blocks a programmatically selected unavailable target without contacting it", async () => {
    const { fake, wrapper } = await mountWorker({ instances: MULTI_INSTANCES });
    const select = wrapper.findAllComponents({ name: "SelectMenu" })
      .find((entry) => entry.props("dataTest") === "new-worker-machine");
    expect(select).toBeTruthy();
    select!.vm.$emit("update:modelValue", "i4");
    await flushPromises();
    expect(el('[data-test="new-worker-machine-error"]').textContent).toContain("offline");
    expect(el('[data-test="new-worker-create"]').hasAttribute("disabled")).toBe(true);
    expect(fake.calls.some((call) => call.name === "remote.agents.list"
      && (call.input as { executionInstanceId: string }).executionInstanceId === "i4")).toBe(false);
    expect(fake.calls.some((call) => call.name === "workspaces.list"
      && (call.input as { instanceId?: string }).instanceId === "i4")).toBe(false);
    wrapper.unmount();
  });

  it("creates remotely with memberInstanceId and workspaceId, keeps state on failure, and reuses requestId", async () => {
    let fail = true;
    const createInputs: Array<Record<string, unknown>> = [];
    const { wrapper } = await mountWorker({
      instances: MULTI_INSTANCES,
      overrides: {
        "remote.agents.list": () => ({ agents: [{ name: "claude", driver: "claude", configured: true }] }),
        "workspaces.list": (input) => {
          const body = input as { instanceId?: string };
          if (body.instanceId === "i2") {
            return { workspaces: [makeWorkspace("remote-w2", { name: "Remote Repo" })] };
          }
          return { workspaces: [makeWorkspace("w1", { name: "Repo One" })] };
        },
        "team.members.create": (input) => {
          const body = input as Record<string, unknown>;
          createInputs.push(body);
          if (fail) {
            fail = false;
            throw Object.assign(new Error("team remote failed"), { code: "team-remote-unavailable" });
          }
          const member: TeamMember = {
            ...MEMBER,
            id: "tm-remote",
            memberInstanceId: body.memberInstanceId as string,
            memberThreadId: "member-new",
            label: String(body.label),
            roleTemplateId: body.roleTemplateId as string,
            roleName: body.roleName as string,
            readOnly: false,
          };
          return { member, thread: makeThread({ id: "member-new", title: member.label }) };
        },
      },
    });
    await click('[data-test="new-worker-machine"]');
    await mousedown('[data-test="new-worker-machine-option-i2"]');
    await flushPromises();
    const task = el<HTMLTextAreaElement>('[data-test="new-worker-task"]');
    task.value = "";
    task.dispatchEvent(new Event("input", { bubbles: true }));
    await nextTick();
    await click('[data-test="new-worker-create"]');
    expect(createInputs).toHaveLength(1);
    expect(createInputs[0]).toMatchObject({
      instanceId: "i1",
      leadThreadId: "lead-1",
      memberInstanceId: "i2",
      workspaceId: "remote-w2",
      agent: "claude",
      roleTemplateId: "developer",
      roleName: "Developer",
    });
    expect(createInputs[0]).not.toHaveProperty("model");
    expect(createInputs[0]).not.toHaveProperty("effort");
    expect(el('[data-test="new-worker-error"]').textContent).toContain("offline or unavailable");
    expect(el('[data-test="new-worker-machine"]').textContent).toContain("Build Box");
    expect(el('[data-test="new-worker-workspace-select"]').getAttribute("data-selected")).toBe("remote-w2");
    await click('[data-test="new-worker-create"]');
    expect(createInputs).toHaveLength(2);
    expect(createInputs[1]!.requestId).toBe(createInputs[0]!.requestId);
    expect(createInputs[1]!.memberInstanceId).toBe("i2");
    expect(wrapper.emitted("created")).toBeTruthy();
    expect((wrapper.emitted("created")?.[0]?.[0] as { member: TeamMember }).member.memberInstanceId).toBe("i2");
    wrapper.unmount();
  });

  it("omits remote fields for local creation", async () => {
    const createInputs: Array<Record<string, unknown>> = [];
    const { wrapper } = await mountWorker({
      instances: MULTI_INSTANCES,
      overrides: {
        "team.members.create": (input) => {
          createInputs.push(input as Record<string, unknown>);
          return { member: MEMBER, thread: makeThread({ id: "member-new", title: "Developer" }) };
        },
      },
    });
    const task = el<HTMLTextAreaElement>('[data-test="new-worker-task"]');
    task.value = "";
    task.dispatchEvent(new Event("input", { bubbles: true }));
    await nextTick();
    await click('[data-test="new-worker-create"]');
    expect(createInputs).toHaveLength(1);
    expect(createInputs[0]).not.toHaveProperty("memberInstanceId");
    expect(createInputs[0]).not.toHaveProperty("workspaceId");
    wrapper.unmount();
  });

  it("fails closed without device UI when multi-machine mode drops while a remote target is selected", async () => {
    const { store, wrapper } = await mountWorker({
      instances: MULTI_INSTANCES,
      overrides: {
        "remote.agents.list": () => ({ agents: [{ name: "claude", driver: "claude", configured: true }] }),
        "workspaces.list": (input) => {
          const body = input as { instanceId?: string };
          if (body.instanceId === "i2") {
            return { workspaces: [makeWorkspace("remote-w2", { name: "Remote Repo" })] };
          }
          return { workspaces: [makeWorkspace("w1", { name: "Repo One" })] };
        },
      },
    });
    await click('[data-test="new-worker-machine"]');
    await mousedown('[data-test="new-worker-machine-option-i2"]');
    await flushPromises();
    expect(el('[data-test="new-worker-workspace-select"]').getAttribute("data-selected")).toBe("remote-w2");
    store.data.remoteInstances = [makeRuntimeStatus("i1", { name: "Lead Mac", capabilities: ["team.remote.v1"] })];
    await nextTick();
    await flushPromises();
    expect(maybe('[data-test="new-worker-machine-field"]')).toBeNull();
    expect(maybe('[data-test="new-worker-workspace-field"]')).toBeNull();
    expect(document.body.textContent).not.toContain("Runs on");
    expect(document.body.textContent).not.toContain("Build Box");
    expect(el('[data-test="new-worker-remote-unavailable"]')).toBeTruthy();
    expect(el('[data-test="new-worker-create"]').hasAttribute("disabled")).toBe(true);
    // Reconnecting restores the remote target state instead of creating locally.
    store.data.remoteInstances = MULTI_INSTANCES;
    await nextTick();
    await flushPromises();
    await flushPromises();
    expect(el('[data-test="new-worker-machine"]').textContent).toContain("Build Box");
    expect(el('[data-test="new-worker-workspace-select"]').getAttribute("data-selected")).toBe("remote-w2");
    expect(el('[data-test="new-worker-create"]').hasAttribute("disabled")).toBe(false);
    wrapper.unmount();
  });

  function remoteDraftHandlers() {
    return {
      "remote.agents.list": (input: unknown) => {
        const target = (input as { executionInstanceId: string }).executionInstanceId;
        if (target === "i2") return { agents: [{ name: "claude", driver: "claude", configured: true, installed: true }] };
        return { agents: [{ name: "codex", driver: "codex", configured: true, installed: true }] };
      },
      "workspaces.list": (input: unknown) => {
        const body = input as { instanceId?: string };
        if (body.instanceId === "i2") {
          return { workspaces: [makeWorkspace("wa", { name: "Alpha" }), makeWorkspace("wb", { name: "Beta" })] };
        }
        return { workspaces: [makeWorkspace("w1", { name: "Repo One" })] };
      },
      "runtime.models.get": (input: unknown) => {
        const body = input as { executionInstanceId?: string };
        if (body.executionInstanceId === "i2") {
          return { models: [{ modelId: "remote-model", name: "Remote Model" }] };
        }
        return { models: [{ modelId: "local-model", name: "Local Model" }] };
      },
      "runtime.capabilities.get": (input: unknown) => {
        const body = input as { executionInstanceId?: string };
        return {
          models: [{ modelId: "remote-model", name: "Remote Model" }],
          efforts: { available: ["low", "high"], current: "low", known: true },
          commands: {},
        };
      },
    };
  }

  it("restores a remote draft's target, workspace, model, effort, and task and creates remotely", async () => {
    const first = await mountWorker({ instances: MULTI_INSTANCES, overrides: remoteDraftHandlers() });
    await click('[data-test="new-worker-machine"]');
    await mousedown('[data-test="new-worker-machine-option-i2"]');
    await flushPromises();
    await click('[data-test="new-worker-workspace-select"]');
    const beta = Array.from(document.querySelectorAll<HTMLElement>('[data-test="new-worker-workspace-option"]'))
      .find((entry) => entry.textContent?.includes("Beta"));
    expect(beta).toBeTruthy();
    beta!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    await nextTick();
    await flushPromises();
    await flushPromises();
    expect(el('[data-test="new-worker-workspace-select"]').getAttribute("data-selected")).toBe("wb");
    await setInput('[data-test="new-worker-model"]', "remote-model");
    await click('[data-test="new-worker-effort"]');
    el('[data-test="new-worker-effort-option"][data-value="high"]')
      .dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    await nextTick();
    await setInput('[data-test="new-worker-task"]', "Remote draft task");
    expect(readTeamWorkerDraft(teamWorkerScopeKey("i1", "lead-1"))).toMatchObject({
      targetInstanceId: "i2",
      remoteWorkspaceId: "wb",
      agent: "claude",
      model: "remote-model",
      effort: "high",
      task: "Remote draft task",
    });
    await click('[data-test="new-worker-close"]');
    expect(first.wrapper.emitted("close")).toBeTruthy();
    first.wrapper.unmount();
    document.body.innerHTML = "";

    const second = await mountWorker({ instances: MULTI_INSTANCES, overrides: remoteDraftHandlers() });
    await settle();
    await settle();
    expect(el('[data-test="new-worker-machine"]').textContent).toContain("Build Box");
    expect(el('[data-test="new-worker-workspace-select"]').getAttribute("data-selected")).toBe("wb");
    expect(el<HTMLInputElement>('[data-test="new-worker-agent"]').value).toBe("claude");
    expect(el<HTMLInputElement>('[data-test="new-worker-model"]').value).toBe("remote-model");
    expect(el('[data-test="new-worker-effort"]').textContent).toContain("high");
    expect(el<HTMLTextAreaElement>('[data-test="new-worker-task"]').value).toBe("Remote draft task");
    expect(el('[data-test="new-worker-create"]').hasAttribute("disabled")).toBe(false);
    await click('[data-test="new-worker-create"]');
    await flushPromises();
    const creates = second.fake.calls.filter((call) => call.name === "team.members.create");
    expect(creates).toHaveLength(1);
    expect(creates[0]!.input).toMatchObject({
      instanceId: "i1",
      leadThreadId: "lead-1",
      memberInstanceId: "i2",
      workspaceId: "wb",
      agent: "claude",
      model: "remote-model",
      effort: "high",
    });
    expect(second.fake.calls.find((call) => call.name === "turns.send")?.input).toMatchObject({
      instanceId: "i2",
      text: "Remote draft task",
    });
    second.wrapper.unmount();
  });

  it("keeps an offline remote draft target selected and fail-closed on reopen", async () => {
    const onlineWorkspaces = () => ({ workspaces: [makeWorkspace("remote-w2", { name: "Remote Repo" })] });
    const first = await mountWorker({
      instances: MULTI_INSTANCES,
      overrides: {
        ...remoteDraftHandlers(),
        "workspaces.list": (input) => {
          const body = input as { instanceId?: string };
          if (body.instanceId === "i2") return onlineWorkspaces();
          return { workspaces: [makeWorkspace("w1", { name: "Repo One" })] };
        },
      },
    });
    await click('[data-test="new-worker-machine"]');
    await mousedown('[data-test="new-worker-machine-option-i2"]');
    await flushPromises();
    await flushPromises();
    await setInput('[data-test="new-worker-task"]', "Offline draft task");
    expect(el('[data-test="new-worker-workspace-select"]').getAttribute("data-selected")).toBe("remote-w2");
    await click('[data-test="new-worker-close"]');
    first.wrapper.unmount();
    document.body.innerHTML = "";

    const offlineInstances = [
      makeRuntimeStatus("i1", { name: "Lead Mac", capabilities: ["team.remote.v1"] }),
      makeRuntimeStatus("i2", { name: "Build Box", online: false, capabilities: ["team.remote.v1"] }),
      makeRuntimeStatus("i3", { name: "Other Online", capabilities: ["team.remote.v1"] }),
    ];
    const second = await mountWorker({
      instances: offlineInstances,
      overrides: {
        ...remoteDraftHandlers(),
        "workspaces.list": (input) => {
          const body = input as { instanceId?: string };
          if (body.instanceId === "i2") return onlineWorkspaces();
          return { workspaces: [makeWorkspace("w1", { name: "Repo One" })] };
        },
      },
    });
    await settle();
    await settle();
    expect(el('[data-test="new-worker-machine"]').textContent).toContain("Build Box");
    expect(el('[data-test="new-worker-machine-error"]').textContent).toContain("offline");
    expect(maybe('[data-test="new-worker-workspace-field"]')).toBeNull();
    expect(maybe('[data-test="new-worker-workspace"]')).toBeNull();
    expect(el('[data-test="new-worker-create"]').hasAttribute("disabled")).toBe(true);
    expect(el<HTMLInputElement>('[data-test="new-worker-agent"]').value).not.toBe("codex");
    expect(second.fake.calls.some((call) => call.name === "remote.agents.list"
      && (call.input as { executionInstanceId: string }).executionInstanceId === "i2")).toBe(false);
    expect(second.fake.calls.some((call) => call.name === "workspaces.list"
      && (call.input as { instanceId?: string }).instanceId === "i2")).toBe(false);
    expect(second.fake.calls.some((call) => call.name === "team.members.create")).toBe(false);
    await click('[data-test="new-worker-close"]');
    expect(readTeamWorkerDraft(teamWorkerScopeKey("i1", "lead-1"))).toMatchObject({
      targetInstanceId: "i2",
      remoteWorkspaceId: "remote-w2",
    });
    second.wrapper.unmount();
  });

  it("fails closed when a restored remote workspace no longer exists and lets the user choose another", async () => {
    const first = await mountWorker({
      instances: MULTI_INSTANCES,
      overrides: {
        ...remoteDraftHandlers(),
        "workspaces.list": (input) => {
          const body = input as { instanceId?: string };
          if (body.instanceId === "i2") {
            return { workspaces: [makeWorkspace("remote-w2", { name: "Remote Repo" })] };
          }
          return { workspaces: [makeWorkspace("w1", { name: "Repo One" })] };
        },
      },
    });
    await click('[data-test="new-worker-machine"]');
    await mousedown('[data-test="new-worker-machine-option-i2"]');
    await flushPromises();
    await flushPromises();
    expect(el('[data-test="new-worker-workspace-select"]').getAttribute("data-selected")).toBe("remote-w2");
    await setInput('[data-test="new-worker-task"]', "Missing workspace draft");
    await click('[data-test="new-worker-close"]');
    first.wrapper.unmount();
    document.body.innerHTML = "";

    const second = await mountWorker({
      instances: MULTI_INSTANCES,
      overrides: {
        ...remoteDraftHandlers(),
        "workspaces.list": (input) => {
          const body = input as { instanceId?: string };
          if (body.instanceId === "i2") {
            return { workspaces: [makeWorkspace("remote-new", { name: "New Repo" })] };
          }
          return { workspaces: [makeWorkspace("w1", { name: "Repo One" })] };
        },
      },
    });
    await settle();
    await settle();
    expect(el('[data-test="new-worker-machine"]').textContent).toContain("Build Box");
    expect(el('[data-test="new-worker-workspace-select"]').getAttribute("data-selected")).toBe("");
    expect(el('[data-test="new-worker-workspace-missing"]').textContent).toContain("no longer exists");
    expect(el('[data-test="new-worker-create"]').hasAttribute("disabled")).toBe(true);
    await click('[data-test="new-worker-workspace-select"]');
    const replacement = Array.from(document.querySelectorAll<HTMLElement>('[data-test="new-worker-workspace-option"]'))
      .find((entry) => entry.textContent?.includes("New Repo"));
    expect(replacement).toBeTruthy();
    replacement!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    await nextTick();
    await flushPromises();
    expect(maybe('[data-test="new-worker-workspace-missing"]')).toBeNull();
    expect(el('[data-test="new-worker-workspace-select"]').getAttribute("data-selected")).toBe("remote-new");
    expect(el('[data-test="new-worker-create"]').hasAttribute("disabled")).toBe(false);
    second.wrapper.unmount();
  });

  it("restores role preferences per role and per target machine", async () => {
    rememberSuccessfulWorker({
      roleId: "reviewer",
      order: ["developer"],
      agent: "codex",
      model: "local-review",
      effort: "low",
      instanceId: "i1",
      legacy: true,
    });
    rememberSuccessfulWorker({
      roleId: "developer",
      order: ["developer"],
      agent: "codex",
      model: "local-dev",
      effort: "low",
      instanceId: "i1",
      legacy: true,
    });
    rememberSuccessfulWorker({
      roleId: "developer",
      order: ["developer"],
      agent: "claude",
      model: "remote-dev",
      effort: "high",
      instanceId: "i2",
      legacy: false,
    });
    rememberSuccessfulWorker({
      roleId: "reviewer",
      order: ["developer"],
      agent: "claude",
      model: "remote-review",
      effort: "high",
      instanceId: "i2",
      legacy: false,
    });
    const { wrapper } = await mountWorker({
      instances: MULTI_INSTANCES,
      overrides: {
        "remote.agents.list": (input) => {
          const target = (input as { executionInstanceId: string }).executionInstanceId;
          if (target === "i2") return { agents: [{ name: "claude", driver: "claude", configured: true }] };
          return { agents: [{ name: "codex", driver: "codex", configured: true }] };
        },
        "runtime.models.get": () => ({ models: [] }),
        "runtime.capabilities.get": () => ({
          models: [],
          efforts: { available: ["low", "high"], current: "low", known: true },
          commands: {},
        }),
      },
    });
    expect(el<HTMLInputElement>('[data-test="new-worker-agent"]').value).toBe("codex");
    expect(el<HTMLInputElement>('[data-test="new-worker-model"]').value).toBe("local-dev");
    await click('[data-test="new-worker-template-chip-reviewer"]');
    await flushPromises();
    expect(el<HTMLInputElement>('[data-test="new-worker-agent"]').value).toBe("codex");
    expect(el<HTMLInputElement>('[data-test="new-worker-model"]').value).toBe("local-review");
    await click('[data-test="new-worker-machine"]');
    await mousedown('[data-test="new-worker-machine-option-i2"]');
    await flushPromises();
    await flushPromises();
    expect(el<HTMLInputElement>('[data-test="new-worker-agent"]').value).toBe("claude");
    expect(el<HTMLInputElement>('[data-test="new-worker-model"]').value).toBe("remote-review");
    await click('[data-test="new-worker-template-chip-developer"]');
    await flushPromises();
    expect(el<HTMLInputElement>('[data-test="new-worker-agent"]').value).toBe("claude");
    expect(el<HTMLInputElement>('[data-test="new-worker-model"]').value).toBe("remote-dev");
    wrapper.unmount();
  });

  it("restores role preferences for the selected machine and never leaks remote values into local", async () => {
    rememberSuccessfulWorker({
      roleId: "developer",
      order: ["developer"],
      agent: "codex",
      model: "local-model",
      effort: "low",
      instanceId: "i1",
      legacy: true,
    });
    rememberSuccessfulWorker({
      roleId: "developer",
      order: ["developer"],
      agent: "claude",
      model: "remote-model",
      effort: "high",
      instanceId: "i2",
      legacy: false,
    });
    const { wrapper } = await mountWorker({
      instances: MULTI_INSTANCES,
      overrides: {
        "remote.agents.list": (input) => {
          const target = (input as { executionInstanceId: string }).executionInstanceId;
          if (target === "i2") return { agents: [{ name: "claude", driver: "claude", configured: true }] };
          return { agents: [{ name: "codex", driver: "codex", configured: true }] };
        },
        "runtime.models.get": () => ({ models: [] }),
        "runtime.capabilities.get": () => ({
          models: [],
          efforts: { available: ["low", "high"], current: "low", known: true },
          commands: {},
        }),
      },
    });
    expect(el<HTMLInputElement>('[data-test="new-worker-agent"]').value).toBe("codex");
    await click('[data-test="new-worker-machine"]');
    await mousedown('[data-test="new-worker-machine-option-i2"]');
    await flushPromises();
    await flushPromises();
    expect(el<HTMLInputElement>('[data-test="new-worker-agent"]').value).toBe("claude");
    expect(el<HTMLInputElement>('[data-test="new-worker-model"]').value).toBe("remote-model");
    expect(el('[data-test="new-worker-effort"]').getAttribute("data-selected")).toBe("high");
    await click('[data-test="new-worker-machine"]');
    await mousedown('[data-test="new-worker-machine-option-i1"]');
    await flushPromises();
    await flushPromises();
    expect(el<HTMLInputElement>('[data-test="new-worker-agent"]').value).toBe("codex");
    expect(el<HTMLInputElement>('[data-test="new-worker-model"]').value).toBe("local-model");
    expect(el('[data-test="new-worker-effort"]').getAttribute("data-selected")).toBe("low");
    wrapper.unmount();
  });
});

describe("cross-device partner picker", () => {
  function pickerHandlers(options: { failI2?: { value: boolean } } = {}) {
    return {
      "threads.list": (input: unknown) => {
        const body = input as { instanceId: string; kind: string };
        if (body.instanceId === "i2" && options.failI2?.value) {
          throw new Error("machine i2 failed");
        }
        const items = body.kind === "session"
          ? [makeThread({ id: "shared-1", kind: "session", title: `${body.instanceId} shared` })]
          : [makeThread({ id: "bot-1", kind: "direct", title: `${body.instanceId} bot` })];
        return { items };
      },
    };
  }

  it("filters by machine, uses composite keys, and attaches remote partners with memberInstanceId", async () => {
    const attachInputs: Array<Record<string, unknown>> = [];
    const existingRemote: TeamMember = {
      ...MEMBER,
      id: "tm-remote",
      memberInstanceId: "i2",
      memberThreadId: "shared-1",
      label: "Remote Ada",
    };
    const { fake, store } = makeStore({
      instances: MULTI_INSTANCES,
      overrides: {
        ...pickerHandlers(),
        "team.members.attach": (input) => {
          const body = input as Record<string, unknown>;
          attachInputs.push(body);
          return {
            member: {
              ...MEMBER,
              id: "tm-new",
              memberThreadId: String(body.memberThreadId),
              memberInstanceId: body.memberInstanceId as string | undefined,
              label: String(body.label ?? "Partner"),
            },
            alreadyMember: false,
          };
        },
      },
    });
    await store.ensureHostMode();
    const wrapper = mount(TeamPartnerPicker, {
      attachTo: document.body,
      props: { store, scope: LEAD_SCOPE, members: [existingRemote], locale: "en" },
    });
    await flushPromises();
    await flushPromises();
    expect(el('[data-test="team-partner-machine-field"]')).toBeTruthy();
    const sameThreadRows = Array.from(document.querySelectorAll<HTMLElement>('[data-test="team-partner-option-shared-1"]'));
    expect(sameThreadRows).toHaveLength(2);
    expect(sameThreadRows.map((row) => row.getAttribute("data-scope-key"))).toEqual(["i1:shared-1", "i2:shared-1"]);
    const i2Row = sameThreadRows.find((row) => row.getAttribute("data-scope-key") === "i2:shared-1")!;
    const i1Row = sameThreadRows.find((row) => row.getAttribute("data-scope-key") === "i1:shared-1")!;
    expect(i2Row.querySelector('[data-test="team-partner-member-badge"]')).not.toBeNull();
    expect(i1Row.querySelector('[data-test="team-partner-member-badge"]')).toBeNull();
    expect(i2Row.textContent).toContain("Build Box");
    i2Row.click();
    await flushPromises();
    expect(attachInputs).toHaveLength(0);
    expect(wrapper.emitted("activate")?.[0]?.[0]).toMatchObject({
      member: { memberInstanceId: "i2", memberThreadId: "shared-1" },
    });

    const i2Bot = el('[data-test="team-partner-option-bot-1"][data-scope-key="i2:bot-1"]');
    i2Bot.click();
    await flushPromises();
    expect(attachInputs).toHaveLength(1);
    expect(attachInputs[0]).toMatchObject({
      instanceId: "i1",
      leadThreadId: "lead-1",
      memberThreadId: "bot-1",
      memberInstanceId: "i2",
    });
    expect(wrapper.emitted("attached")?.[0]?.[0]).toMatchObject({
      member: { memberInstanceId: "i2", memberThreadId: "bot-1" },
    });
    const beforeSwitchCalls = fake.calls.filter((call) => call.name === "threads.list").length;
    await click('[data-test="team-partner-machine"]');
    await mousedown('[data-test="team-partner-machine-option-i1"]');
    await flushPromises();
    await flushPromises();
    const afterSwitchCalls = fake.calls.filter((call) => call.name === "threads.list").slice(beforeSwitchCalls);
    expect(afterSwitchCalls.every((call) => (call.input as { instanceId: string }).instanceId === "i1")).toBe(true);
    expect(document.querySelectorAll('[data-test="team-partner-option-shared-1"]')).toHaveLength(1);
    wrapper.unmount();
  });

  it("shows retry when one machine fails and recovers without falling back", async () => {
    const failI2 = { value: true };
    const { store } = makeStore({
      instances: MULTI_INSTANCES,
      overrides: pickerHandlers({ failI2 }),
    });
    await store.ensureHostMode();
    const wrapper = mount(TeamPartnerPicker, {
      attachTo: document.body,
      props: { store, scope: LEAD_SCOPE, locale: "en" },
    });
    await flushPromises();
    await flushPromises();
    expect(el('[data-test="team-partner-load-error"]').textContent).toContain("Could not load conversations");
    expect(document.querySelectorAll('[data-test="team-partner-option-shared-1"]')).toHaveLength(1);
    failI2.value = false;
    await click('[data-test="team-partner-load-retry"]');
    await flushPromises();
    expect(maybe('[data-test="team-partner-load-error"]')).toBeNull();
    expect(document.querySelectorAll('[data-test="team-partner-option-shared-1"]')).toHaveLength(2);
    wrapper.unmount();
  });

  it("keeps the picker header and machine UI hidden on single-machine and does not focus search on mobile", async () => {
    const single = makeStore({
      instances: [makeRuntimeStatus("i1", { name: "Lead", capabilities: ["team.remote.v1"] })],
      overrides: pickerHandlers(),
    });
    await single.store.ensureHostMode();
    const desktop = mount(TeamPartnerPicker, {
      attachTo: document.body,
      props: { store: single.store, scope: LEAD_SCOPE, locale: "en" },
    });
    await flushPromises();
    expect(maybe('[data-test="team-partner-machine-field"]')).toBeNull();
    expect(document.activeElement).toBe(el('[data-test="team-partner-search"]'));
    desktop.unmount();
    document.body.innerHTML = "";

    window.innerWidth = 390;
    const { store } = makeStore({
      instances: MULTI_INSTANCES,
      overrides: pickerHandlers(),
    });
    await store.ensureHostMode();
    const mobile = mount(TeamPartnerPicker, {
      attachTo: document.body,
      props: { store, scope: LEAD_SCOPE, locale: "en" },
    });
    await flushPromises();
    expect(document.activeElement).not.toBe(el('[data-test="team-partner-search"]'));
    expect(el('[data-test="team-partner-machine-field"]')).toBeTruthy();
    mobile.unmount();
  });
});

describe("cross-device team presets", () => {
  const remotePreset: TeamPreset = {
    id: "remote-preset",
    name: "Remote Crew",
    description: "Two machines",
    slots: [
      { roleName: "Developer", rolePrompt: "dev", readOnly: false },
      {
        label: "Remote Dev",
        roleName: "Developer",
        rolePrompt: "dev",
        readOnly: false,
        memberInstanceId: "i2",
      },
      {
        label: "Offline QA",
        roleName: "Tester",
        rolePrompt: "test",
        readOnly: false,
        memberInstanceId: "i4",
      },
    ],
    builtin: false,
  };

  async function mountPresets(storeOptions: Parameters<typeof makeStore>[0], preset = remotePreset) {
    const { fake, store } = makeStore({
      ...storeOptions,
      overrides: {
        "team.templates.list": () => ({ roles: [], presets: [preset] }),
        ...(storeOptions?.overrides ?? {}),
      },
    });
    await store.ensureHostMode();
    const wrapper = mount(TeamPresetPanel, {
      attachTo: document.body,
      props: { store, scope: LEAD_SCOPE, locale: "en" },
    });
    await flushPromises();
    await flushPromises();
    await click('[data-test="team-preset-card-remote-preset"]');
    await flushPromises();
    await flushPromises();
    return { fake, store, wrapper };
  }

  it("loads per-target workspaces, labels machine slots, and fails closed on unavailable targets", async () => {
    const createInputs: Array<Record<string, unknown>> = [];
    const { fake, wrapper } = await mountPresets({
      instances: [
        makeRuntimeStatus("i1", { name: "Lead Mac", capabilities: ["team.remote.v1"] }),
        makeRuntimeStatus("i2", { name: "Build Box", capabilities: ["team.remote.v1"] }),
        makeRuntimeStatus("i3", { name: "Other Online", capabilities: ["team.remote.v1"] }),
        makeRuntimeStatus("i4", { name: "Sleepy", online: false, capabilities: ["team.remote.v1"] }),
      ],
      overrides: {
        "workspaces.list": (input) => {
          const body = input as { instanceId?: string };
          if (body.instanceId === "i2") {
            return { workspaces: [makeWorkspace("remote-w2", { name: "Remote Repo" })] };
          }
          return { workspaces: [makeWorkspace("w1", { name: "Repo One" })] };
        },
        "team.members.create": (input) => {
          const body = input as Record<string, unknown>;
          createInputs.push(body);
          return {
            member: {
              ...MEMBER,
              id: `tm-${createInputs.length}`,
              memberInstanceId: body.memberInstanceId as string | undefined,
              memberThreadId: `member-${createInputs.length}`,
              label: String(body.label),
            },
            thread: makeThread({ id: `member-${createInputs.length}`, title: String(body.label) }),
          };
        },
      },
    });
    expect(el('[data-test="team-preset-slot-machine-1"]').textContent).toContain("Build Box");
    expect(el('[data-test="team-preset-slot-machine-2"]').textContent).toContain("Sleepy");
    expect(el('[data-test="team-preset-remote-target-i2"]')).toBeTruthy();
    expect(el('[data-test="team-preset-remote-target-i4"]')).toBeTruthy();
    expect(el('[data-test="team-preset-remote-error-i4"]').textContent).toContain("offline");
    expect(el('[data-test="team-preset-remote-offline-i4"]')).toBeTruthy();
    expect(el('[data-test="team-preset-remote-workspace-name-i2"]').textContent).toContain("Remote Repo");
    expect(fake.calls.some((call) => call.name === "workspaces.list"
      && (call.input as { instanceId?: string }).instanceId === "i2")).toBe(true);
    await click('[data-test="team-preset-create"]');
    await flushPromises();
    await flushPromises();
    expect(createInputs).toHaveLength(2);
    expect(createInputs[0]).not.toHaveProperty("memberInstanceId");
    expect(createInputs[0]).not.toHaveProperty("workspaceId");
    expect(createInputs[1]).toMatchObject({
      instanceId: "i1",
      leadThreadId: "lead-1",
      memberInstanceId: "i2",
      workspaceId: "remote-w2",
      label: "Remote Dev",
    });
    expect(el('[data-test="team-preset-result-success-0"]')).toBeTruthy();
    expect(el('[data-test="team-preset-result-success-1"]')).toBeTruthy();
    expect(el('[data-test="team-preset-result-error-2"]').textContent).toContain("offline");
    expect(el('[data-test="team-preset-result-machine-1"]').textContent).toContain("Build Box");
    wrapper.unmount();
  });

  it("requires a workspace choice for multiple nonmatching workspaces and blocks creation", async () => {
    const { wrapper } = await mountPresets({
      instances: MULTI_INSTANCES,
      overrides: {
        "workspaces.list": (input) => {
          const body = input as { instanceId?: string };
          if (body.instanceId === "i2") {
            return { workspaces: [makeWorkspace("wa", { name: "Alpha" }), makeWorkspace("wb", { name: "Beta" })] };
          }
          return { workspaces: [makeWorkspace("w1", { name: "Repo One" })] };
        },
      },
    }, {
      ...remotePreset,
      slots: [remotePreset.slots[1]!],
    });
    expect(el('[data-test="team-preset-remote-workspace-i2"]').getAttribute("data-selected")).toBe("");
    expect(el('[data-test="team-preset-remote-choose-i2"]')).toBeTruthy();
    expect(el('[data-test="team-preset-create"]').hasAttribute("disabled")).toBe(true);
    await click('[data-test="team-preset-remote-workspace-i2"]');
    const option = Array.from(document.querySelectorAll<HTMLElement>('[data-test="team-preset-remote-workspace-option-i2"]'))
      .find((entry) => entry.textContent?.includes("Beta"));
    expect(option).toBeTruthy();
    option!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    await nextTick();
    await flushPromises();
    expect(el('[data-test="team-preset-remote-workspace-i2"]').getAttribute("data-selected")).toBe("wb");
    expect(el('[data-test="team-preset-create"]').hasAttribute("disabled")).toBe(false);
    wrapper.unmount();
  });

  it("keeps successful slots and retries failed slots with the same requestId", async () => {
    let failFirst = true;
    const createInputs: string[] = [];
    const { wrapper } = await mountPresets({
      instances: MULTI_INSTANCES,
      overrides: {
        "workspaces.list": (input) => {
          const body = input as { instanceId?: string };
          if (body.instanceId === "i2") return { workspaces: [makeWorkspace("remote-w2", { name: "Remote Repo" })] };
          if (body.instanceId === "i4") return { workspaces: [makeWorkspace("remote-w4", { name: "Remote QA" })] };
          return { workspaces: [makeWorkspace("w1", { name: "Repo One" })] };
        },
        "team.members.create": (input) => {
          const body = input as Record<string, unknown>;
          if (body.memberInstanceId === "i2") {
            createInputs.push(String(body.requestId));
            if (failFirst) {
              failFirst = false;
              return Promise.reject(Object.assign(new Error("remote disabled"), { code: "team-remote-disabled" }));
            }
          }
          return {
            member: {
              ...MEMBER,
              id: `tm-${createInputs.length}`,
              memberInstanceId: body.memberInstanceId as string | undefined,
              memberThreadId: `member-${createInputs.length}`,
              label: String(body.label),
            },
            thread: makeThread({ id: `member-${createInputs.length}`, title: String(body.label) }),
          };
        },
      },
    }, {
      ...remotePreset,
      slots: [remotePreset.slots[1]!],
    });
    await click('[data-test="team-preset-create"]');
    await flushPromises();
    expect(el('[data-test="team-preset-result-error-0"]').textContent).toContain("Cross-device teams are disabled");
    expect(createInputs).toHaveLength(1);
    await click('[data-test="team-preset-retry-slot-0"]');
    await flushPromises();
    expect(createInputs).toHaveLength(2);
    expect(createInputs[1]).toBe(createInputs[0]);
    expect(el('[data-test="team-preset-result-success-0"]')).toBeTruthy();
    wrapper.unmount();
  });

  it("uses a new requestId when the remote workspace changes", async () => {
    let failFirst = true;
    const createInputs: Array<Record<string, unknown>> = [];
    const { wrapper } = await mountPresets({
      instances: MULTI_INSTANCES,
      overrides: {
        "workspaces.list": (input) => {
          const body = input as { instanceId?: string };
          if (body.instanceId === "i2") {
            return { workspaces: [makeWorkspace("wa", { name: "Alpha" }), makeWorkspace("wb", { name: "Beta" })] };
          }
          return { workspaces: [makeWorkspace("w1", { name: "Repo One" })] };
        },
        "team.members.create": (input) => {
          const body = input as Record<string, unknown>;
          createInputs.push(body);
          if (failFirst) {
            failFirst = false;
            return Promise.reject(Object.assign(new Error("remote unavailable"), { code: "team-remote-unavailable" }));
          }
          return {
            member: {
              ...MEMBER,
              id: "tm-retry",
              memberInstanceId: body.memberInstanceId as string,
              memberThreadId: "member-retry",
              label: String(body.label),
            },
            thread: makeThread({ id: "member-retry", title: String(body.label) }),
          };
        },
      },
    }, {
      ...remotePreset,
      slots: [remotePreset.slots[1]!],
    });
    await click('[data-test="team-preset-remote-workspace-i2"]');
    let option = Array.from(document.querySelectorAll<HTMLElement>('[data-test="team-preset-remote-workspace-option-i2"]'))
      .find((entry) => entry.textContent?.includes("Alpha"));
    option!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    await nextTick();
    await flushPromises();
    await click('[data-test="team-preset-create"]');
    await flushPromises();
    expect(createInputs).toHaveLength(1);
    expect(createInputs[0]).toMatchObject({ memberInstanceId: "i2", workspaceId: "wa" });
    await click('[data-test="team-preset-remote-workspace-i2"]');
    option = Array.from(document.querySelectorAll<HTMLElement>('[data-test="team-preset-remote-workspace-option-i2"]'))
      .find((entry) => entry.textContent?.includes("Beta"));
    option!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    await nextTick();
    await flushPromises();
    await click('[data-test="team-preset-retry-slot-0"]');
    await flushPromises();
    expect(createInputs).toHaveLength(2);
    expect(createInputs[1]).toMatchObject({ memberInstanceId: "i2", workspaceId: "wb" });
    expect(createInputs[1]!.requestId).not.toBe(createInputs[0]!.requestId);
    expect(el('[data-test="team-preset-result-success-0"]')).toBeTruthy();
    wrapper.unmount();
  });

  it("preserves a manually selected remote workspace when the Lead workspace name resolves late", async () => {
    const preset: TeamPreset = {
      ...remotePreset,
      slots: [remotePreset.slots[1]!],
    };
    const { store, wrapper } = await mountPresets({
      instances: MULTI_INSTANCES,
      overrides: {
        "workspaces.list": (input) => {
          const body = input as { instanceId?: string };
          if (body.instanceId === "i2") {
            return { workspaces: [makeWorkspace("wa", { name: "Alpha" }), makeWorkspace("wb", { name: "Beta" })] };
          }
          return { workspaces: [makeWorkspace("w1", { name: "Repo One" })] };
        },
      },
    }, preset);
    expect(el('[data-test="team-preset-remote-workspace-i2"]').getAttribute("data-selected")).toBe("");
    await click('[data-test="team-preset-remote-workspace-i2"]');
    const beta = Array.from(document.querySelectorAll<HTMLElement>('[data-test="team-preset-remote-workspace-option-i2"]'))
      .find((entry) => entry.textContent?.includes("Beta"));
    expect(beta).toBeTruthy();
    beta!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    await nextTick();
    await flushPromises();
    expect(el('[data-test="team-preset-remote-workspace-i2"]').getAttribute("data-selected")).toBe("wb");

    // The Lead workspace name resolves later to "Alpha"; the manual Beta pick must survive.
    store.data.workspaces.i1 = [makeWorkspace("w1", { name: "Alpha" })];
    await nextTick();
    await flushPromises();
    await settle();
    expect(el('[data-test="team-preset-remote-workspace-i2"]').getAttribute("data-selected")).toBe("wb");
    wrapper.unmount();
  });

  it("reports a workspace reload failure instead of a false no-workspace error", async () => {
    let calls = 0;
    const { fake, store, wrapper } = await mountPresets({
      instances: MULTI_INSTANCES,
      overrides: {
        "workspaces.list": (input) => {
          const body = input as { instanceId?: string };
          if (body.instanceId === "i2") {
            calls += 1;
            if (calls === 1) return { workspaces: [makeWorkspace("wa", { name: "Alpha" })] };
            return Promise.reject(new Error("workspace refresh failed"));
          }
          return { workspaces: [makeWorkspace("w1", { name: "Repo One" })] };
        },
      },
    }, {
      ...remotePreset,
      slots: [remotePreset.slots[1]!],
    });
    expect(calls).toBe(1);
    expect(el('[data-test="team-preset-remote-workspace-name-i2"]').textContent).toContain("Alpha");
    store.data.workspaces.i1 = [makeWorkspace("w1", { name: "Beta" })];
    await nextTick();
    await flushPromises();
    await settle();
    expect(calls).toBe(2);
    expect(el('[data-test="team-preset-remote-error-i2"]').textContent).toContain("workspace refresh failed");
    await click('[data-test="team-preset-create"]');
    await flushPromises();
    expect(fake.calls.some((call) => call.name === "team.members.create")).toBe(false);
    const failed = el('[data-test="team-preset-result-error-0"]').textContent ?? "";
    expect(failed).toContain("workspace refresh failed");
    expect(failed).not.toContain("no available workspace");
    wrapper.unmount();
  });

  it("skips remote workspace refresh while a preset creation batch is running", async () => {
    const gate = deferred<{ member: TeamMember; thread: ReturnType<typeof makeThread> }>();
    let workspaceCalls = 0;
    const createInputs: Array<Record<string, unknown>> = [];
    const { store, wrapper } = await mountPresets({
      instances: MULTI_INSTANCES,
      overrides: {
        "workspaces.list": (input) => {
          const body = input as { instanceId?: string };
          if (body.instanceId === "i2") {
            workspaceCalls += 1;
            return { workspaces: [makeWorkspace("wa", { name: "Alpha" }), makeWorkspace("wb", { name: "Beta" })] };
          }
          return { workspaces: [makeWorkspace("w1", { name: "Repo One" })] };
        },
        "team.members.create": (input) => {
          createInputs.push(input as Record<string, unknown>);
          return gate.promise;
        },
      },
    }, {
      ...remotePreset,
      slots: [remotePreset.slots[1]!],
    });
    await click('[data-test="team-preset-remote-workspace-i2"]');
    const beta = Array.from(document.querySelectorAll<HTMLElement>('[data-test="team-preset-remote-workspace-option-i2"]'))
      .find((entry) => entry.textContent?.includes("Beta"));
    beta!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    await nextTick();
    await flushPromises();
    expect(workspaceCalls).toBe(1);
    expect(el('[data-test="team-preset-remote-workspace-i2"]').getAttribute("data-selected")).toBe("wb");

    await click('[data-test="team-preset-create"]');
    expect(createInputs).toHaveLength(1);
    store.data.workspaces.i1 = [makeWorkspace("w1", { name: "Alpha" })];
    await nextTick();
    await flushPromises();
    await settle();
    expect(workspaceCalls).toBe(1);
    expect(el('[data-test="team-preset-remote-workspace-i2"]').getAttribute("data-selected")).toBe("wb");

    gate.resolve({
      member: {
        ...MEMBER,
        id: "tm-running",
        memberInstanceId: "i2",
        memberThreadId: "member-running",
        label: "Remote Dev",
      },
      thread: makeThread({ id: "member-running", title: "Remote Dev" }),
    });
    await flushPromises();
    await flushPromises();
    expect(el('[data-test="team-preset-result-success-0"]')).toBeTruthy();
    expect(createInputs[0]).toMatchObject({ memberInstanceId: "i2", workspaceId: "wb" });
    wrapper.unmount();
  });

  it("shows no device UI in single-machine mode", async () => {
    const singlePreset: TeamPreset = {
      ...remotePreset,
      slots: [remotePreset.slots[1]!],
    };
    const { wrapper } = await mountPresets({
      instances: [makeRuntimeStatus("i1", { name: "Lead Mac", capabilities: ["team.remote.v1"] })],
    }, singlePreset);
    expect(maybe('[data-test="team-preset-remote-targets"]')).toBeNull();
    expect(maybe('[data-test="team-preset-slot-machine-1"]')).toBeNull();
    expect(document.body.textContent).not.toContain("Build Box");
    wrapper.unmount();
  });
});

describe("remote member panes, role info, save template, and toast identity", () => {
  function remoteMember(overrides: Partial<TeamMember> = {}): TeamMember {
    return {
      ...MEMBER,
      id: "tm-remote",
      memberInstanceId: "i2",
      memberThreadId: "shared-1",
      label: "Remote Ada",
      ...overrides,
    };
  }

  it("loads member threads on memberScope while team RPCs stay on the Lead instance", async () => {
    const detachInputs: Array<Record<string, unknown>> = [];
    const attachInputs: Array<Record<string, unknown>> = [];
    const { fake, store } = makeStore({
      instances: MULTI_INSTANCES,
      overrides: {
        "threads.get": (input) => {
          const body = input as { instanceId: string; threadId: string };
          return {
            thread: makeThread({
              id: body.threadId,
              title: body.instanceId === "i2" ? "Remote Ada Thread" : "Lead One",
              workspaceId: body.instanceId === "i2" ? "remote-w2" : "w1",
            }),
          };
        },
        "team.members.detach": (input) => {
          detachInputs.push(input as Record<string, unknown>);
          return { detached: true };
        },
        "team.members.attach": (input) => {
          attachInputs.push(input as Record<string, unknown>);
          const body = input as Record<string, unknown>;
          return {
            member: remoteMember({
              memberThreadId: String(body.memberThreadId),
              label: String(body.label ?? "Remote Ada"),
            }),
            alreadyMember: false,
          };
        },
      },
    });
    await store.ensureHostMode();
    const member = remoteMember();
    const wrapper = mount(TeamMemberTabBody, {
      attachTo: document.body,
      props: {
        store,
        scope: LEAD_SCOPE,
        tabId: "tab-1",
        active: true,
        locale: "en",
        member,
        state: {
          leadThreadId: "lead-1",
          memberThreadId: "shared-1",
          instanceId: "i2",
          kind: "worker",
          label: "Remote Ada",
        },
      },
    });
    await flushPromises();
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "threads.get")?.input).toMatchObject({
      instanceId: "i2",
      threadId: "shared-1",
    });
    expect(fake.calls.find((call) => call.name === "threads.timeline.get")?.input).toMatchObject({
      instanceId: "i2",
      threadId: "shared-1",
    });
    expect(fake.calls.find((call) => call.name === "turns.queue.list")?.input).toMatchObject({
      instanceId: "i2",
      threadId: "shared-1",
    });
    expect(el('[data-test="team-member-name"]').textContent).toBe("Remote Ada");
    expect(el('[data-test="team-member-machine"]').textContent).toContain("Build Box");
    expect(maybe('[data-test="team-member-machine-offline"]')).toBeNull();
    await click('[data-test="team-member-menu"]');
    await click('[data-test="team-member-menu-detach"]');
    await flushPromises();
    await flushPromises();
    expect(detachInputs[0]).toMatchObject({
      instanceId: "i1",
      leadThreadId: "lead-1",
      memberThreadId: "shared-1",
    });
    expect(detachInputs[0]).not.toHaveProperty("memberInstanceId");
    const detached = wrapper.emitted("detached")?.[0]?.[0] as {
      member: TeamMember;
      undo: () => Promise<TeamMember>;
    };
    expect(detached.member.memberInstanceId).toBe("i2");
    await detached.undo();
    expect(attachInputs[0]).toMatchObject({
      instanceId: "i1",
      leadThreadId: "lead-1",
      memberThreadId: "shared-1",
      memberInstanceId: "i2",
    });
    wrapper.unmount();
  });

  it("shows the offline machine state and does not hide online remote load errors", async () => {
    const offlineStore = makeStore({
      instances: [
        makeRuntimeStatus("i1", { name: "Lead Mac", capabilities: ["team.remote.v1"] }),
        makeRuntimeStatus("i2", { name: "Build Box", online: false, capabilities: ["team.remote.v1"] }),
        makeRuntimeStatus("i3", { name: "Other Online", capabilities: ["team.remote.v1"] }),
      ],
      overrides: {
        "threads.get": () => Promise.reject(new Error("target offline")),
      },
    });
    await offlineStore.store.ensureHostMode();
    const offline = mount(TeamMemberTabBody, {
      attachTo: document.body,
      props: {
        store: offlineStore.store,
        scope: LEAD_SCOPE,
        tabId: "tab-offline",
        active: true,
        locale: "en",
        member: remoteMember(),
      },
    });
    await settle();
    expect(el('[data-test="team-member-machine-offline"]')).toBeTruthy();
    expect(el('[data-test="team-member-offline"]').textContent).toContain("machine is offline");
    offline.unmount();
    document.body.innerHTML = "";

    const errorStore = makeStore({
      instances: MULTI_INSTANCES,
      overrides: {
        "threads.get": () => Promise.reject(new Error("remote rpc exploded")),
      },
    });
    await errorStore.store.ensureHostMode();
    const failed = mount(TeamMemberTabBody, {
      attachTo: document.body,
      props: {
        store: errorStore.store,
        scope: LEAD_SCOPE,
        tabId: "tab-error",
        active: true,
        locale: "en",
        member: remoteMember(),
      },
    });
    await settle();
    expect(el('[data-test="team-member-error"]').textContent).toContain("remote rpc exploded");
    failed.unmount();
  });

  it("auto-retries a failed remote member load when its target machine comes online and offers manual retry", async () => {
    let fail = true;
    const offlineInstances = [
      makeRuntimeStatus("i1", { name: "Lead Mac", capabilities: ["team.remote.v1"] }),
      makeRuntimeStatus("i2", { name: "Build Box", online: false, capabilities: ["team.remote.v1"] }),
      makeRuntimeStatus("i3", { name: "Other Online", capabilities: ["team.remote.v1"] }),
    ];
    const { fake, store } = makeStore({
      instances: offlineInstances,
      overrides: {
        "threads.get": (input) => {
          const body = input as { instanceId?: string; threadId: string };
          if (body.instanceId === "i2") {
            if (fail) return Promise.reject(new Error("target offline"));
            return {
              thread: makeThread({
                id: body.threadId,
                title: "Recovered Ada",
                workspaceId: "w2",
              }),
            };
          }
          return { thread: makeThread({ id: body.threadId, title: "Lead One", workspaceId: "w1" }) };
        },
      },
    });
    await store.ensureHostMode();
    const wrapper = mount(TeamMemberTabBody, {
      attachTo: document.body,
      props: {
        store,
        scope: LEAD_SCOPE,
        tabId: "tab-offline-retry",
        active: true,
        locale: "en",
        member: remoteMember(),
      },
    });
    await settle();
    await settle();
    const threadCalls = () => fake.calls.filter((call) => call.name === "threads.get"
      && (call.input as { instanceId?: string }).instanceId === "i2").length;
    expect(maybe('[data-test="team-member-offline"]')).toBeTruthy();
    expect(el('[data-test="team-member-error"]').textContent).toContain("target offline");
    expect(el('[data-test="team-member-retry"]')).toBeTruthy();
    const before = threadCalls();
    await click('[data-test="team-member-retry"]');
    await settle();
    await settle();
    expect(threadCalls()).toBe(before + 1);
    expect(el('[data-test="team-member-error"]').textContent).toContain("target offline");

    fail = false;
    store.data.remoteInstances = [
      makeRuntimeStatus("i1", { name: "Lead Mac", capabilities: ["team.remote.v1"] }),
      makeRuntimeStatus("i2", { name: "Build Box", capabilities: ["team.remote.v1"] }),
      makeRuntimeStatus("i3", { name: "Other Online", capabilities: ["team.remote.v1"] }),
    ];
    await nextTick();
    await settle();
    await settle();
    expect(threadCalls()).toBeGreaterThanOrEqual(before + 2);
    expect(maybe('[data-test="team-member-error"]')).toBeNull();
    expect(maybe('[data-test="team-member-offline"]')).toBeNull();
    expect(maybe('[data-test="team-member-machine-offline"]')).toBeNull();
    expect(maybe('[data-test="team-member-unavailable"]')).toBeNull();
    expect(store.pane({ instanceId: "i2", threadId: "shared-1" })?.thread?.title).toBe("Recovered Ada");
    wrapper.unmount();
  });

  it("shows machine context in the role dialog only in multi-machine mode", async () => {
    const { store } = makeStore({
      instances: MULTI_INSTANCES,
      overrides: {
        "threads.get": (input) => {
          const body = input as { instanceId: string; threadId: string };
          return {
            thread: makeThread({
              id: body.threadId,
              title: "Remote Ada",
              workspaceId: "remote-w2",
              switchTarget: { agent: "claude", model: "m2", effort: "high" },
            }),
          };
        },
        "workspaces.list": (input) => {
          const body = input as { instanceId?: string };
          if (body.instanceId === "i2") return { workspaces: [makeWorkspace("remote-w2", { name: "Remote Repo" })] };
          return { workspaces: [makeWorkspace("w1", { name: "Repo One" })] };
        },
        "runtime.models.get": () => ({ models: [{ modelId: "m2", name: "Remote Model" }] }),
      },
    });
    await store.ensureHostMode();
    const member = remoteMember();
    const wrapper = mount(TeamMemberRoleDialog, {
      attachTo: document.body,
      props: {
        store,
        scope: { instanceId: "i2", threadId: "shared-1" },
        teamScope: LEAD_SCOPE,
        member,
        locale: "en",
      },
    });
    await flushPromises();
    await flushPromises();
    expect(el('[data-test="team-member-role-info-machine"]').textContent).toContain("Build Box");
    expect(maybe('[data-test="team-member-role-info-offline"]')).toBeNull();
    expect(el('[data-test="team-member-role-info-workspace"]').textContent).toBe("Remote Repo");
    wrapper.unmount();
    document.body.innerHTML = "";

    const single = makeStore({
      instances: [makeRuntimeStatus("i1", { name: "Lead Mac", capabilities: ["team.remote.v1"] })],
    });
    await single.store.ensureHostMode();
    const hidden = mount(TeamMemberRoleDialog, {
      attachTo: document.body,
      props: {
        store: single.store,
        scope: { instanceId: "i2", threadId: "shared-1" },
        teamScope: LEAD_SCOPE,
        member,
        locale: "en",
      },
    });
    await flushPromises();
    expect(maybe('[data-test="team-member-role-info-machine"]')).toBeNull();
    hidden.unmount();
  });

  it("records memberInstanceId for remote slots and shows offline machine tags when saving a team", async () => {
    const remoteOnline = remoteMember({ id: "tm-online", memberInstanceId: "i2", memberThreadId: "shared-1", label: "Online Ada" });
    const remoteOffline = remoteMember({
      id: "tm-offline",
      leadThreadId: "lead-1",
      memberInstanceId: "i4",
      memberThreadId: "shared-1",
      label: "Offline Ada",
    });
    let mutateInput: Record<string, unknown> | null = null;
    const { fake, store } = makeStore({
      instances: [
        makeRuntimeStatus("i1", { name: "Lead Mac", capabilities: ["team.remote.v1"] }),
        makeRuntimeStatus("i2", { name: "Build Box", capabilities: ["team.remote.v1"] }),
        makeRuntimeStatus("i3", { name: "Other Online", capabilities: ["team.remote.v1"] }),
        makeRuntimeStatus("i4", { name: "Sleepy", online: false, capabilities: ["team.remote.v1"] }),
      ],
      overrides: {
        "team.templates.list": () => ({ roles: [], presets: [] }),
        "team.templates.mutate": (input) => {
          mutateInput = input as Record<string, unknown>;
          return { preset: { ...(input as Record<string, unknown>), id: "preset-saved", builtin: false } };
        },
        "threads.get": (input) => {
          const body = input as { instanceId: string; threadId: string };
          return {
            thread: makeThread({
              id: body.threadId,
              title: `${body.instanceId} thread`,
              workspaceId: "w1",
              switchTarget: { agent: "claude", model: "m2", effort: "high" },
            }),
          };
        },
      },
    });
    await store.ensureHostMode();
    const wrapper = mount(SaveTeamTemplatePanel, {
      attachTo: document.body,
      props: { store, scope: LEAD_SCOPE, members: [MEMBER, remoteOnline, remoteOffline], locale: "en" },
    });
    await flushPromises();
    await flushPromises();
    const rows = Array.from(document.querySelectorAll<HTMLElement>('[data-test^="team-save-slot-"]'))
      .filter((node) => node.getAttribute("data-test")?.match(/^team-save-slot-\d+$/));
    expect(rows).toHaveLength(3);
    expect(el('[data-test="team-save-slot-machine-1"]').textContent).toContain("Build Box");
    expect(el('[data-test="team-save-slot-offline-2"]')).toBeTruthy();
    expect(maybe('[data-test="team-save-slot-machine-0"]')).toBeNull();
    expect(fake.calls.some((call) => call.name === "threads.get"
      && (call.input as { instanceId: string }).instanceId === "i2")).toBe(true);
    expect(fake.calls.some((call) => call.name === "threads.get"
      && (call.input as { instanceId: string }).instanceId === "i4")).toBe(true);
    await click('[data-test="team-save-submit"]');
    const slots = (mutateInput as unknown as { slots: Array<Record<string, unknown>> } | null)?.slots ?? [];
    expect(slots).toHaveLength(3);
    expect(slots[0]).not.toHaveProperty("memberInstanceId");
    expect(slots[1]).toMatchObject({ memberInstanceId: "i2", roleName: "Developer" });
    expect(slots[2]).toMatchObject({ memberInstanceId: "i4", roleName: "Developer" });
    wrapper.unmount();
  });

  it("never attributes a colliding dispatch receipt to the wrong machine's member", async () => {
    const dispatch: TeamDispatch = {
      id: "d-shared",
      instanceId: "i1",
      memberInstanceId: "i2",
      leadThreadId: "lead-1",
      memberThreadId: "shared-1",
      source: "user_mention",
      deliveryRequestId: "delivery-1",
      promptPreview: "inspect",
      status: "completed",
      createdAt: NOW,
      updatedAt: NOW,
    };
    const right: TeamMember = { ...remoteMember(), memberInstanceId: "i2", label: "Right Ada" };
    const wrong: TeamMember = { ...remoteMember(), memberInstanceId: "i3", label: "Wrong Ada" };
    const matched = mount(TeamDispatchReceipt, {
      attachTo: document.body,
      props: { dispatch, member: right, locale: "en" },
    });
    expect(matched.get('[data-test="team-dispatch-receipt-member"]').text()).toBe("Right Ada");
    matched.unmount();
    document.body.innerHTML = "";
    const mismatched = mount(TeamDispatchReceipt, {
      attachTo: document.body,
      props: { dispatch, member: wrong, locale: "en" },
    });
    expect(mismatched.get('[data-test="team-dispatch-receipt-member"]').text()).not.toBe("Wrong Ada");
    mismatched.unmount();
  });

  it("isolates same-thread dispatch notifications by memberInstanceId", async () => {
    const live = makeStore({ instances: MULTI_INSTANCES });
    await live.store.ensureHostMode();
    const host = new PluginUIHost({
      store: live.store,
      safeMode: false,
      getState: () => ({ safeMode: false, activeScope: null, activeView: null, locale: "en", theme: "dark" }),
    });
    const wrapper = mount(ToastHost, {
      attachTo: document.body,
      props: {
        store: live.store,
        host,
        locale: "en",
        activeScope: null,
        activeTeamMemberIds: ["i2:shared-1"],
        teamMemberThreadIds: ["i2:shared-1", "i3:shared-1"],
      },
    });
    await flushPromises();
    const dispatchEvent = (overrides: Partial<TeamDispatch>) => ({
      type: "thread.event" as const,
      instanceId: "i1",
      threadId: "lead-1",
      seq: 1,
      event: {
        id: "event-1",
        threadId: "lead-1",
        seq: 1,
        kind: "lifecycle",
        payload: {
          action: "team.dispatch.updated",
          dispatch: {
            id: "dispatch-1",
            instanceId: "i1",
            leadThreadId: "lead-1",
            memberThreadId: "shared-1",
            source: "user_mention",
            deliveryRequestId: "delivery-1",
            promptPreview: "inspect",
            status: "completed",
            createdAt: NOW,
            updatedAt: NOW,
            ...overrides,
          },
        },
        createdAt: NOW,
      },
    });
    live.fake.emit(dispatchEvent({ id: "d-active", memberInstanceId: "i2" }) as never);
    live.fake.emit(dispatchEvent({ id: "d-other", memberInstanceId: "i3" }) as never);
    await nextTick();
    expect(host.toasts.value).toHaveLength(1);
    const toast = host.toasts.value[0]!;
    expect(toast.key).toBe("team-summary:i1:lead-1");
    const clickAction = (toast as unknown as { action?: { run: () => void } }).action;
    clickAction?.run();
    expect(wrapper.emitted("open-team")?.[0]?.[0]).toMatchObject({
      memberThreadId: "shared-1",
      memberInstanceId: "i3",
    });
    // A duplicate same-machine terminal status is deduped.
    live.fake.emit(dispatchEvent({ id: "d-other", memberInstanceId: "i3" }) as never);
    await nextTick();
    expect(host.toasts.value).toHaveLength(1);
    wrapper.unmount();
  });
});

describe("WorkbenchShell cross-device team identity", () => {
  it("keeps two remote members with the same thread id distinct in tabs and restores the correct scope", async () => {
    // Contract edge: thread ids are unique per machine, not globally, so the
    // same memberThreadId can appear on different machines and across Lead
    // conversations. Even when both rows are attached to one Lead, identity
    // and restoration must use the full `${memberInstanceId}:${memberThreadId}`
    // composite key instead of the bare thread id.
    const memberI2: TeamMember = {
      ...MEMBER,
      id: "tm-i2",
      memberInstanceId: "i2",
      memberThreadId: "shared-1",
      label: "Ada on Build",
    };
    const memberI3: TeamMember = {
      ...MEMBER,
      id: "tm-i3",
      memberInstanceId: "i3",
      memberThreadId: "shared-1",
      label: "Ada on Other",
    };
    const threadsGet: Array<{ instanceId: string; threadId: string }> = [];
    const { store } = makeStore({
      instances: MULTI_INSTANCES,
      overrides: {
        "team.members.list": () => ({ members: [memberI2, memberI3], dispatches: [] }),
        "threads.get": (input) => {
          const body = input as { instanceId: string; threadId: string };
          threadsGet.push(body);
          return {
            thread: makeThread({
              id: body.threadId,
              title: body.instanceId === "i2" ? "Build Thread" : "Other Thread",
              workspaceId: "w1",
            }),
          };
        },
      },
    });
    await store.ensureHostMode();
    const wrapper = mount(WorkbenchShell, {
      attachTo: document.body,
      props: { store, initialPanes: [LEAD_SCOPE], autoLoad: false },
    });
    await flushPromises();
    await flushPromises();
    await click('[data-test="workbench-team-toggle"]');
    await flushPromises();
    await flushPromises();
    const session = rightSidebarSession("i1:lead-1");
    expect(session.tabs.filter((tab) => tab.kind === "team-member")).toHaveLength(1);
    expect(session.tabs.find((tab) => tab.kind === "team-member")?.state.instanceId).toBe("i2");
    expect(threadsGet.some((entry) => entry.instanceId === "i2" && entry.threadId === "shared-1")).toBe(true);
    expect(el('[data-test="team-member-machine"]').textContent).toContain("Build Box");
    // The other colliding member is still offered in the add menu and opens its own tab.
    await click('[data-test="right-sidebar-add"]');
    await flushPromises();
    const reopenButtons = Array.from(document.querySelectorAll<HTMLElement>(
      '[data-test="right-sidebar-add-menu"] .rsb-add-member',
    ));
    expect(reopenButtons).toHaveLength(1);
    expect(reopenButtons[0]!.textContent).toContain("Ada on Other");
    reopenButtons[0]!.click();
    await flushPromises();
    await flushPromises();
    const after = rightSidebarSession("i1:lead-1");
    const memberTabs = after.tabs.filter((tab) => tab.kind === "team-member");
    expect(memberTabs).toHaveLength(2);
    expect(memberTabs.map((tab) => tab.state.instanceId).sort()).toEqual(["i2", "i3"]);
    expect(document.querySelectorAll('[data-test="right-sidebar-team-member"]')).toHaveLength(2);
    wrapper.unmount();
  });
});

describe("machine dropdown disabled options", () => {
  const DISABLED_REASONS: Array<[string, string]> = [
    ["i3", "Cross-device team disabled or update required"],
    ["i4", "Offline"],
  ];

  function expectDisabledOption(option: HTMLElement, reason: string): void {
    expect(option.hasAttribute("disabled")).toBe(true);
    expect(option.textContent?.split(reason).length ?? 1).toBe(2);
    expect(option.className).toContain("text-fg-muted");
    expect(option.className).not.toContain("disabled:opacity-50");
    expect(option.className).not.toContain("hover:bg-fill-hover");
  }

  it("renders each disabled machine reason once in NewWorkerPanel", async () => {
    const { wrapper } = await mountWorker({ instances: MULTI_INSTANCES });
    await click('[data-test="new-worker-machine"]');
    for (const [instanceId, reason] of DISABLED_REASONS) {
      expectDisabledOption(el(`[data-test="new-worker-machine-option-${instanceId}"]`), reason);
    }
    const enabled = el('[data-test="new-worker-machine-option-i2"]');
    expect(enabled.hasAttribute("disabled")).toBe(false);
    expect(enabled.className).not.toContain("text-fg-muted");
    wrapper.unmount();
  });

  it("renders each disabled machine reason once in TeamPartnerPicker", async () => {
    const { store } = makeStore({
      instances: MULTI_INSTANCES,
      overrides: { "threads.list": () => ({ items: [] }) },
    });
    await store.ensureHostMode();
    const wrapper = mount(TeamPartnerPicker, {
      attachTo: document.body,
      props: { store, scope: LEAD_SCOPE, members: [], locale: "en" },
    });
    await flushPromises();
    await flushPromises();
    await click('[data-test="team-partner-machine"]');
    for (const [instanceId, reason] of DISABLED_REASONS) {
      expectDisabledOption(el(`[data-test="team-partner-machine-option-${instanceId}"]`), reason);
    }
    wrapper.unmount();
  });
});
