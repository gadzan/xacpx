import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import NewWorkerPanel from "../../thread/right-sidebar/tabs/NewWorkerPanel.vue";
import TeamPresetPanel from "../../thread/right-sidebar/tabs/TeamPresetPanel.vue";
import SaveTeamTemplatePanel from "../../thread/right-sidebar/tabs/SaveTeamTemplatePanel.vue";
import TeamMemberRoleDialog from "../../thread/right-sidebar/tabs/TeamMemberRoleDialog.vue";
import AddTabDropdown from "../../thread/right-sidebar/AddTabDropdown.vue";
import EmptyState from "../../thread/right-sidebar/EmptyState.vue";
import { listTabKinds } from "../../thread/right-sidebar/registry";
import { createThreadEngine } from "../../thread/store";
import type { ThreadScope } from "../../thread/store";
import {
  clearAllTeamWorkerDrafts,
  readTeamRolePrefs,
  readTeamWorkerDraft,
  teamWorkerScopeKey,
  writeTeamWorkerPrefs,
} from "../../thread/team-role-storage";
import { attachRoleSnapshotForMember } from "../../thread/team-role-templates";
import {
  attachTeamMember,
  createTeamMember,
  listTeamTemplates,
  mutateTeamTemplate,
  removeTeamTemplate,
  TEAM_TEMPLATE_RPCS,
  type TeamMember,
  type TeamPreset,
  type TeamRoleTemplate,
} from "../../thread/team-client";
import { deferred, fakeClient, makeThread, makeWorkspace } from "./helpers";
import { i18n } from "../../i18n";

const LEAD_SCOPE: ThreadScope = { instanceId: "i1", threadId: "lead-1" };

const MEMBER: TeamMember = {
  id: "tm-1",
  instanceId: "i1",
  leadThreadId: "lead-1",
  memberThreadId: "m1",
  kind: "worker",
  label: "Ada",
  roleTemplateId: "developer",
  roleName: "Developer",
  readOnly: false,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const CUSTOM_ROLE: TeamRoleTemplate = {
  id: "custom-role-1",
  name: "Release manager",
  description: "Coordinates releases.",
  prompt: "Coordinate the release carefully.",
  readOnly: false,
  builtin: false,
};

const CUSTOM_PRESET: TeamPreset = {
  id: "custom-preset-1",
  name: "My release crew",
  description: "A saved team.",
  slots: [
    { roleTemplateId: "developer", roleName: "Developer", rolePrompt: "dev", readOnly: false },
    { roleTemplateId: "reviewer", roleName: "Reviewer", rolePrompt: "review", readOnly: true },
  ],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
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

async function setInput(selector: string, value: string): Promise<void> {
  const input = el<HTMLInputElement | HTMLTextAreaElement>(selector);
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await nextTick();
}

function baseHandlers(overrides: Record<string, (input: unknown) => unknown> = {}) {
  return {
    "remote.agents.list": () => ({ agents: [{ name: "codex", driver: "codex", configured: true, installed: true }] }),
    "workspaces.list": () => ({ workspaces: [makeWorkspace("w1", { name: "Repo One" })] }),
    "runtime.models.get": () => ({ models: [{ modelId: "gpt-5", name: "GPT-5" }] }),
    "runtime.capabilities.get": () => ({
      models: [{ modelId: "gpt-5", name: "GPT-5" }],
      efforts: { available: ["low", "high"], current: "low", known: true },
      commands: {},
    }),
    "team.templates.list": () => ({ roles: [CUSTOM_ROLE], presets: [CUSTOM_PRESET] }),
    "team.templates.mutate": (input: unknown) => {
      const body = input as Record<string, unknown>;
      if (body.kind === "preset") return { preset: { ...CUSTOM_PRESET, id: body.id ?? "preset-new", ...body } };
      return {
        role: {
          ...CUSTOM_ROLE,
          id: body.id ?? "role-server-new",
          name: String(body.name ?? CUSTOM_ROLE.name),
          description: String(body.description ?? CUSTOM_ROLE.description),
          prompt: String(body.prompt ?? CUSTOM_ROLE.prompt),
          readOnly: body.readOnly === true,
          builtin: false,
        },
      };
    },
    "team.templates.remove": () => ({ removed: true }),
    "team.members.create": (input: unknown) => {
      const body = input as Record<string, unknown>;
      const member: TeamMember = {
        ...MEMBER,
        id: "tm-new",
        memberThreadId: "member-new",
        label: String(body.label ?? "Worker"),
        roleTemplateId: body.roleTemplateId as string | undefined,
        roleName: body.roleName as string | undefined,
        readOnly: body.readOnly as boolean | undefined,
      };
      return { member, thread: makeThread({ id: "member-new", title: member.label }) };
    },
    "turns.send": () => ({ turn: { id: "turn-1", threadId: "member-new", state: "running" }, event: { id: "e1", threadId: "member-new", seq: 1, kind: "message", payload: { text: "hi" }, createdAt: "2026-01-01T00:00:00.000Z" } }),
    ...overrides,
  };
}

function makeStore(overrides: Record<string, (input: unknown) => unknown> = {}) {
  const fake = fakeClient(baseHandlers(overrides));
  const store = createThreadEngine(fake.client);
  store.ensurePane(LEAD_SCOPE).thread = makeThread({ id: "lead-1", title: "Lead", workspaceId: "w1" });
  return { fake, store };
}

async function mountWorker(overrides: Record<string, (input: unknown) => unknown> = {}, members: TeamMember[] = []) {
  const { fake, store } = makeStore(overrides);
  const wrapper = mount(NewWorkerPanel, {
    attachTo: document.body,
    props: { store, scope: LEAD_SCOPE, members, locale: "en" },
  });
  await flushPromises();
  await flushPromises();
  return { fake, store, wrapper };
}

beforeEach(() => {
  localStorage.clear();
  clearAllTeamWorkerDrafts();
  document.body.innerHTML = "";
  i18n.global.locale.value = "en";
});

afterEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
  clearAllTeamWorkerDrafts();
  i18n.global.locale.value = "en";
  vi.restoreAllMocks();
});

describe("New Worker panel role templates", () => {
  it("shows five built-ins in order, free, and custom templates with roving keyboard selection", async () => {
    const { wrapper } = await mountWorker();
    const chips = Array.from(document.querySelectorAll<HTMLElement>('[data-test="new-worker-template-chips"] [role="radio"]'));
    expect(chips.map((chip) => chip.getAttribute("data-test"))).toEqual([
      "new-worker-template-chip-developer",
      "new-worker-template-chip-reviewer",
      "new-worker-template-chip-tester",
      "new-worker-template-chip-designer",
      "new-worker-template-chip-researcher",
      "new-worker-template-chip-free",
      "new-worker-template-chip-custom-role-1",
    ]);
    expect(chips[0]!.getAttribute("aria-checked")).toBe("true");
    expect(chips[0]!.getAttribute("tabindex")).toBe("0");
    expect(chips[1]!.getAttribute("tabindex")).toBe("-1");
    expect(el('[data-test="new-worker-task"]')).toBe(document.activeElement);
    chips[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    await nextTick();
    expect(el('[data-test="new-worker-template-chip-reviewer"]').getAttribute("aria-checked")).toBe("true");
    expect(el('[data-test="new-worker-readonly-lock"]').textContent).toContain("Read-only");
    expect(maybe('[data-test="new-worker-permission"] [data-test="composer-permission-trigger"]')).toBeNull();
    wrapper.unmount();
  });

  it("keeps reviewer/tester default tasks from overwriting typed text", async () => {
    const { wrapper } = await mountWorker();
    await click('[data-test="new-worker-template-chip-tester"]');
    expect(el<HTMLTextAreaElement>('[data-test="new-worker-task"]').value).toContain("Design and run tests");
    await setInput('[data-test="new-worker-task"]', "My own task");
    await click('[data-test="new-worker-template-chip-reviewer"]');
    expect(el<HTMLTextAreaElement>('[data-test="new-worker-task"]').value).toBe("My own task");
    await setInput('[data-test="new-worker-task"]', "");
    await click('[data-test="new-worker-template-chip-developer"]');
    await click('[data-test="new-worker-template-chip-tester"]');
    expect(el<HTMLTextAreaElement>('[data-test="new-worker-task"]').value).toContain("Design and run tests");
    wrapper.unmount();
  });

  it("copies, creates, edits, deletes with undo, hides and restores built-ins, and enforces the 12 limit", async () => {
    const templates = [
      CUSTOM_ROLE,
      ...Array.from({ length: 11 }, (_, index) => ({
        ...CUSTOM_ROLE,
        id: `custom-${index + 2}`,
        name: `Role ${index + 2}`,
      })),
    ];
    const { wrapper } = await mountWorker({ "team.templates.list": () => ({ roles: templates, presets: [] }) });
    expect(el('[data-test="new-worker-template-add"]').hasAttribute("disabled")).toBe(true);
    expect(maybe('[data-test="new-worker-template-limit"]')?.textContent).toContain("12");
    expect(el('[data-test="new-worker-template-copy"]').hasAttribute("disabled")).toBe(true);
    wrapper.unmount();
    document.body.innerHTML = "";

    localStorage.clear();
    const second = await mountWorker();
    await click('[data-test="new-worker-template-chip-custom-role-1"]');
    await click('[data-test="new-worker-template-edit"]');
    expect(maybe('[data-test="new-worker-template-editor"]')).not.toBeNull();
    await setInput('[data-test="new-worker-template-name"]', "Developer");
    await click('[data-test="new-worker-template-save"]');
    expect(el('[data-test="new-worker-template-error"]').textContent).toContain("already exists");
    expect(second.fake.calls.some((call) => call.name === "team.templates.mutate")).toBe(false);
    await setInput('[data-test="new-worker-template-name"]', "Release lead");
    await setInput('[data-test="new-worker-template-prompt"]', "Lead the release.");
    await click('[data-test="new-worker-template-save"]');
    expect(second.fake.calls.find((call) => call.name === "team.templates.mutate")?.input).toMatchObject({
      kind: "role",
      id: "custom-role-1",
      name: "Release lead",
      prompt: "Lead the release.",
    });
    expect(maybe('[data-test="new-worker-template-editor"]')).toBeNull();

    await click('[data-test="new-worker-template-delete"]');
    expect(second.fake.calls.find((call) => call.name === "team.templates.remove")?.input).toEqual({
      instanceId: "i1",
      kind: "role",
      id: "custom-role-1",
    });
    expect(maybe('[data-test="new-worker-undo-toast"]')).not.toBeNull();
    await click('[data-test="new-worker-undo"]');
    expect(second.fake.calls.filter((call) => call.name === "team.templates.mutate").at(-1)?.input).toMatchObject({
      kind: "role",
      name: "Release lead",
      prompt: "Lead the release.",
    });

    await click('[data-test="new-worker-template-chip-developer"]');
    await click('[data-test="new-worker-template-hide"]');
    expect(maybe('[data-test="new-worker-template-chip-developer"]')).toBeNull();
    expect(maybe('[data-test="new-worker-restore-builtins"]')).not.toBeNull();
    await click('[data-test="new-worker-undo"]');
    expect(maybe('[data-test="new-worker-template-chip-developer"]')).not.toBeNull();
    second.wrapper.unmount();
  });

  it("copies a built-in into a custom template editor and uses the server-returned role id", async () => {
    const { fake, wrapper } = await mountWorker();
    await click('[data-test="new-worker-template-copy"]');
    expect(el<HTMLInputElement>('[data-test="new-worker-template-name"]').value).toContain("Developer copy");
    expect(el<HTMLInputElement>('[data-test="new-worker-template-name"]').value).toBe(document.activeElement ? el<HTMLInputElement>('[data-test="new-worker-template-name"]').value : "");
    await click('[data-test="new-worker-template-save"]');
    const input = fake.calls.find((call) => call.name === "team.templates.mutate")?.input as Record<string, unknown>;
    expect(input).toMatchObject({ kind: "role", name: "Developer copy" });
    expect(input).not.toHaveProperty("id");
    expect(maybe('[data-test="new-worker-template-chip-role-server-new"]')).not.toBeNull();
    expect(el('[data-test="new-worker-template-chip-role-server-new"]').getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(el('[data-test="new-worker-template-chip-role-server-new"]'));
    wrapper.unmount();
  });

  it("surfaces template failures inline without faking ids or reusing the create retry action", async () => {
    const missing = await mountWorker({ "team.templates.mutate": () => ({}) });
    await click('[data-test="new-worker-template-copy"]');
    await click('[data-test="new-worker-template-save"]');
    expect(el('[data-test="new-worker-template-error"]').textContent).toContain("server returned no role template");
    expect(maybe('[data-test="new-worker-template-chip-role-server-new"]')).toBeNull();
    expect(maybe('[data-test="new-worker-retry"]')).toBeNull();
    missing.wrapper.unmount();
    document.body.innerHTML = "";
    localStorage.clear();
    clearAllTeamWorkerDrafts();

    const missingDelete = await mountWorker({ "team.templates.remove": () => ({ removed: false }) });
    await click('[data-test="new-worker-template-chip-custom-role-1"]');
    await click('[data-test="new-worker-template-delete"]');
    expect(el('[data-test="new-worker-template-action-error"]').textContent).toContain("no longer exists");
    expect(maybe('[data-test="new-worker-retry"]')).toBeNull();
    expect(maybe('[data-test="new-worker-error"]')).toBeNull();
    expect(maybe('[data-test="new-worker-template-chip-custom-role-1"]')).not.toBeNull();
    expect(maybe('[data-test="new-worker-undo-toast"]')).toBeNull();
    expect(document.activeElement).toBe(el('[data-test="new-worker-template-chip-custom-role-1"]'));
    missingDelete.wrapper.unmount();
    document.body.innerHTML = "";
    localStorage.clear();
    clearAllTeamWorkerDrafts();

    const failedDelete = await mountWorker({ "team.templates.remove": () => { throw new Error("delete offline"); } });
    await click('[data-test="new-worker-template-chip-custom-role-1"]');
    await click('[data-test="new-worker-template-delete"]');
    expect(el('[data-test="new-worker-template-action-error"]').textContent).toContain("delete offline");
    expect(maybe('[data-test="new-worker-retry"]')).toBeNull();
    expect(maybe('[data-test="new-worker-template-chip-custom-role-1"]')).not.toBeNull();
    expect(document.activeElement).toBe(el('[data-test="new-worker-template-chip-custom-role-1"]'));
    failedDelete.wrapper.unmount();
  });

  it("keeps focus on a role chip after template save, delete, hide, restore and undo", async () => {
    const { wrapper } = await mountWorker();
    await click('[data-test="new-worker-template-add"]');
    await setInput('[data-test="new-worker-template-name"]', "Release lead");
    await setInput('[data-test="new-worker-template-prompt"]', "Lead the release.");
    await click('[data-test="new-worker-template-save"]');
    expect(document.activeElement).toBe(el('[data-test="new-worker-template-chip-role-server-new"]'));

    await click('[data-test="new-worker-template-chip-custom-role-1"]');
    await click('[data-test="new-worker-template-edit"]');
    await setInput('[data-test="new-worker-template-name"]', "Release lead edited");
    await click('[data-test="new-worker-template-save"]');
    expect(document.activeElement).toBe(el('[data-test="new-worker-template-chip-custom-role-1"]'));

    await click('[data-test="new-worker-template-delete"]');
    expect(document.activeElement).toBe(el('[data-test="new-worker-template-chip-developer"]'));
    await click('[data-test="new-worker-undo"]');
    expect(document.activeElement).toBe(el('[data-test="new-worker-template-chip-role-server-new"]'));

    await click('[data-test="new-worker-template-chip-developer"]');
    await click('[data-test="new-worker-template-hide"]');
    expect(document.activeElement).toBe(el('[data-test="new-worker-template-chip-reviewer"]'));
    await click('[data-test="new-worker-undo"]');
    expect(document.activeElement).toBe(el('[data-test="new-worker-template-chip-developer"]'));

    await click('[data-test="new-worker-template-hide"]');
    await click('[data-test="new-worker-restore-builtins"]');
    expect(maybe('[data-test="new-worker-template-chip-developer"]')).not.toBeNull();
    expect(document.activeElement).toBe(el('[data-test="new-worker-template-chip-reviewer"]'));
    wrapper.unmount();
  });

  it("omits empty agent/model/effort fields from the create payload", async () => {
    const { fake, wrapper } = await mountWorker({ "remote.agents.list": () => ({ agents: [] }) });
    await click('[data-test="new-worker-create"]');
    const input = fake.calls.find((call) => call.name === "team.members.create")?.input as Record<string, unknown>;
    expect(input).toMatchObject({
      instanceId: "i1",
      leadThreadId: "lead-1",
      roleTemplateId: "developer",
      roleName: "Developer",
      readOnly: false,
    });
    expect(input).not.toHaveProperty("agent");
    expect(input).not.toHaveProperty("model");
    expect(input).not.toHaveProperty("effort");
    expect(input).toHaveProperty("requestId");
    wrapper.unmount();
  });

  it("applies a non-default permission mode after creation and keeps the member when that update fails", async () => {
    const updates: Array<Record<string, unknown>> = [];
    const applied = await mountWorker({
      "threads.update": (input: unknown) => {
        updates.push(input as Record<string, unknown>);
        return { thread: makeThread({ id: "member-new", settings: { permissionMode: "acceptEdits" } as never }) };
      },
    });
    await click('[data-test="composer-permission-trigger"]');
    el('[data-test="composer-permission-menu"] [data-test="permission-option"][data-permission-mode="acceptEdits"]').click();
    await nextTick();
    await click('[data-test="new-worker-create"]');
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({
      instanceId: "i1",
      threadId: "member-new",
      settings: { permissionMode: "acceptEdits" },
    });
    expect(maybe('[data-test="new-worker-permission-error"]')).toBeNull();
    expect(applied.wrapper.emitted("created")).toHaveLength(1);
    applied.wrapper.unmount();
    document.body.innerHTML = "";
    localStorage.clear();
    clearAllTeamWorkerDrafts();

    const failed = await mountWorker({
      "threads.update": () => { throw new Error("permission offline"); },
    });
    await click('[data-test="composer-permission-trigger"]');
    el('[data-test="composer-permission-menu"] [data-test="permission-option"][data-permission-mode="acceptEdits"]').click();
    await nextTick();
    await click('[data-test="new-worker-create"]');
    expect(failed.fake.calls.some((call) => call.name === "team.members.create")).toBe(true);
    expect(failed.fake.calls.some((call) => call.name === "team.members.detach")).toBe(false);
    expect(el('[data-test="new-worker-permission-error"]').textContent).toContain("permission offline");
    expect(failed.wrapper.emitted("created")).toHaveLength(1);
    failed.wrapper.unmount();
    document.body.innerHTML = "";
    localStorage.clear();
    clearAllTeamWorkerDrafts();

    const readonly = await mountWorker({
      "threads.update": (input: unknown) => { updates.push(input as Record<string, unknown>); return { thread: makeThread({ id: "member-new" }) }; },
    });
    const before = updates.length;
    await click('[data-test="new-worker-template-chip-reviewer"]');
    await click('[data-test="new-worker-create"]');
    expect(updates.length).toBe(before);
    readonly.wrapper.unmount();
  });

  it("preserves a user-entered task when async template loading falls back to another role", async () => {
    writeTeamWorkerPrefs({ lastRoleId: "missing-custom" });
    const pending = deferred<{ roles: TeamRoleTemplate[]; presets: TeamPreset[] }>();
    const { store } = makeStore({ "team.templates.list": () => pending.promise });
    const wrapper = mount(NewWorkerPanel, {
      attachTo: document.body,
      props: { store, scope: LEAD_SCOPE, members: [], locale: "en" },
    });
    await nextTick();
    await setInput('[data-test="new-worker-task"]', "My typed task");
    pending.resolve({ roles: [], presets: [] });
    await flushPromises();
    await flushPromises();
    expect(el<HTMLTextAreaElement>('[data-test="new-worker-task"]').value).toBe("My typed task");
    expect(el('[data-test="new-worker-template-chip-developer"]').getAttribute("aria-checked")).toBe("true");
    wrapper.unmount();
  });

  it("keeps drafts across close and clears after success; creates free workers without role fields", async () => {
    const first = await mountWorker();
    await click('[data-test="new-worker-template-chip-free"]');
    await setInput('[data-test="new-worker-task"]', "Draft task");
    await click('[data-test="new-worker-advanced-toggle"]');
    await setInput('[data-test="new-worker-name"]', "Solo");
    await click('[data-test="new-worker-close"]');
    expect(first.wrapper.emitted("close")).toBeTruthy();
    first.wrapper.unmount();
    document.body.innerHTML = "";

    const second = await mountWorker();
    expect(el('[data-test="new-worker-template-chip-free"]').getAttribute("aria-checked")).toBe("true");
    expect(el<HTMLTextAreaElement>('[data-test="new-worker-task"]').value).toBe("Draft task");
    expect(el<HTMLInputElement>('[data-test="new-worker-name"]').value).toBe("Solo");

    await click('[data-test="new-worker-create"]');
    const create = second.fake.calls.find((call) => call.name === "team.members.create");
    expect(create?.input).toMatchObject({
      instanceId: "i1",
      leadThreadId: "lead-1",
      label: "Solo",
      agent: "codex",
    });
    expect(create?.input).not.toHaveProperty("model");
    expect(create?.input).not.toHaveProperty("effort");
    expect(create?.input).not.toHaveProperty("roleTemplateId");
    expect(create?.input).not.toHaveProperty("roleName");
    expect(create?.input).not.toHaveProperty("rolePrompt");
    expect(create?.input).not.toHaveProperty("readOnly");
    expect(create?.input).toHaveProperty("requestId");
    const created = second.wrapper.emitted("created")?.[0]?.[0] as { initialTaskSent: boolean };
    expect(created.initialTaskSent).toBe(true);
    expect(second.fake.calls.find((call) => call.name === "turns.send")?.input).toMatchObject({
      instanceId: "i1",
      threadId: "member-new",
      text: "Draft task",
    });
    second.wrapper.unmount();
    document.body.innerHTML = "";

    const third = await mountWorker();
    expect(el<HTMLTextAreaElement>('[data-test="new-worker-task"]').value).toBe("");
    third.wrapper.unmount();
  });

  it("restores model and effort from an unsubmitted draft before and after agents and models resolve", async () => {
    const first = await mountWorker();
    await click('[data-test="new-worker-template-chip-tester"]');
    await setInput('[data-test="new-worker-model"]', "gpt-5");
    await click('[data-test="new-worker-effort"]');
    el('[data-test="new-worker-effort-option"][data-value="high"]').dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    await nextTick();
    await click('[data-test="composer-permission-trigger"]');
    el('[data-test="composer-permission-menu"] [data-test="permission-option"][data-permission-mode="acceptEdits"]').click();
    await nextTick();
    await click('[data-test="new-worker-advanced-toggle"]');
    await setInput('[data-test="new-worker-name"]', "Draft Tester");
    await setInput('[data-test="new-worker-task"]', "Check draft restore");
    expect(el<HTMLInputElement>('[data-test="new-worker-agent"]').value).toBe("codex");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await flushPromises();
    expect(first.wrapper.emitted("close")).toBeTruthy();
    first.wrapper.unmount();
    document.body.innerHTML = "";
    expect(readTeamWorkerDraft(teamWorkerScopeKey("i1", "lead-1"))).toMatchObject({
      roleId: "tester",
      agent: "codex",
      model: "gpt-5",
      effort: "high",
      permissionMode: "acceptEdits",
      label: "Draft Tester",
      task: "Check draft restore",
    });

    const agentsGate = deferred<{ agents: Array<{ name: string; driver: string; configured: boolean; installed: boolean }> }>();
    const modelsGate = deferred<{ models: Array<{ modelId: string; name: string }> }>();
    const { store } = makeStore({
      "remote.agents.list": () => agentsGate.promise,
      "runtime.models.get": () => modelsGate.promise,
    });
    const wrapper = mount(NewWorkerPanel, {
      attachTo: document.body,
      props: { store, scope: LEAD_SCOPE, members: [], locale: "en" },
    });
    await nextTick();
    expect(el('[data-test="new-worker-template-chip-tester"]').getAttribute("aria-checked")).toBe("true");
    expect(el<HTMLInputElement>('[data-test="new-worker-model"]').value).toBe("gpt-5");
    expect(el('[data-test="new-worker-effort"]').textContent).toContain("high");
    expect(el('[data-test="composer-permission-trigger"]').getAttribute("data-permission-mode")).toBe("acceptEdits");
    expect(el<HTMLInputElement>('[data-test="new-worker-name"]').value).toBe("Draft Tester");
    expect(el<HTMLTextAreaElement>('[data-test="new-worker-task"]').value).toBe("Check draft restore");
    expect(readTeamWorkerDraft(teamWorkerScopeKey("i1", "lead-1"))).toMatchObject({ model: "gpt-5", effort: "high" });

    agentsGate.resolve({ agents: [{ name: "codex", driver: "codex", configured: true, installed: true }] });
    await flushPromises();
    await nextTick();
    expect(el<HTMLInputElement>('[data-test="new-worker-model"]').value).toBe("gpt-5");
    expect(el('[data-test="new-worker-effort"]').textContent).toContain("high");
    expect(readTeamWorkerDraft(teamWorkerScopeKey("i1", "lead-1"))).toMatchObject({ model: "gpt-5", effort: "high" });

    modelsGate.resolve({ models: [{ modelId: "gpt-5", name: "GPT-5" }] });
    await flushPromises();
    await nextTick();
    expect(el<HTMLInputElement>('[data-test="new-worker-model"]').value).toBe("gpt-5");
    expect(el('[data-test="new-worker-effort"]').textContent).toContain("high");
    expect(readTeamWorkerDraft(teamWorkerScopeKey("i1", "lead-1"))).toMatchObject({ model: "gpt-5", effort: "high" });
    wrapper.unmount();
  });

  it("shows a role's remembered model and effort immediately while agents load and falls back when the agent disappears", async () => {
    writeTeamWorkerPrefs({
      lastRoleId: "tester",
      byRole: { tester: { agent: "codex", model: "gpt-5", effort: "high", permissionMode: "acceptEdits" } },
    });
    const agentsGate = deferred<{ agents: Array<{ name: string; driver: string; configured: boolean; installed: boolean }> }>();
    const { store } = makeStore({ "remote.agents.list": () => agentsGate.promise });
    const wrapper = mount(NewWorkerPanel, {
      attachTo: document.body,
      props: { store, scope: LEAD_SCOPE, members: [], locale: "en" },
    });
    await nextTick();
    expect(el('[data-test="new-worker-template-chip-tester"]').getAttribute("aria-checked")).toBe("true");
    expect(el<HTMLInputElement>('[data-test="new-worker-agent"]').value).toBe("codex");
    expect(el<HTMLInputElement>('[data-test="new-worker-model"]').value).toBe("gpt-5");
    expect(el('[data-test="new-worker-effort"]').textContent).toContain("high");
    expect(el('[data-test="composer-permission-trigger"]').getAttribute("data-permission-mode")).toBe("acceptEdits");
    agentsGate.resolve({ agents: [{ name: "codex", driver: "codex", configured: true, installed: true }] });
    await flushPromises();
    await flushPromises();
    expect(el<HTMLInputElement>('[data-test="new-worker-model"]').value).toBe("gpt-5");
    expect(el('[data-test="new-worker-effort"]').textContent).toContain("high");
    wrapper.unmount();
    document.body.innerHTML = "";
    localStorage.clear();
    clearAllTeamWorkerDrafts();

    writeTeamWorkerPrefs({
      lastRoleId: "tester",
      byRole: { tester: { agent: "gone-agent", model: "gpt-5", effort: "high" } },
    });
    const missingGate = deferred<{ agents: Array<{ name: string; driver: string; configured: boolean; installed: boolean }> }>();
    const { store: missingStore } = makeStore({ "remote.agents.list": () => missingGate.promise });
    const missingWrapper = mount(NewWorkerPanel, {
      attachTo: document.body,
      props: { store: missingStore, scope: LEAD_SCOPE, members: [], locale: "en" },
    });
    await nextTick();
    expect(el<HTMLInputElement>('[data-test="new-worker-model"]').value).toBe("gpt-5");
    expect(el('[data-test="new-worker-effort"]').textContent).toContain("high");
    missingGate.resolve({ agents: [{ name: "other-agent", driver: "other", configured: true, installed: true }] });
    await flushPromises();
    await flushPromises();
    expect(el<HTMLInputElement>('[data-test="new-worker-agent"]').value).toBe("other-agent");
    expect(el<HTMLInputElement>('[data-test="new-worker-model"]').value).toBe("");
    expect(el('[data-test="new-worker-effort"]').textContent).not.toContain("high");
    missingWrapper.unmount();
  });

  it("does not let a slow agent list restore the previous role's memory after switching roles", async () => {
    writeTeamWorkerPrefs({
      lastRoleId: "tester",
      byRole: {
        tester: { agent: "codex", model: "old-model", effort: "high", permissionMode: "acceptEdits" },
        developer: {},
      },
    });
    const agentsGate = deferred<{ agents: Array<{ name: string; driver: string; configured: boolean; installed: boolean }> }>();
    const { store } = makeStore({ "remote.agents.list": () => agentsGate.promise });
    const wrapper = mount(NewWorkerPanel, {
      attachTo: document.body,
      props: { store, scope: LEAD_SCOPE, members: [], locale: "en" },
    });
    await nextTick();
    expect(el('[data-test="new-worker-template-chip-tester"]').getAttribute("aria-checked")).toBe("true");
    expect(el<HTMLInputElement>('[data-test="new-worker-model"]').value).toBe("old-model");
    expect(el('[data-test="new-worker-effort"]').textContent).toContain("high");
    await click('[data-test="new-worker-template-chip-developer"]');
    expect(el('[data-test="new-worker-template-chip-developer"]').getAttribute("aria-checked")).toBe("true");
    expect(el<HTMLInputElement>('[data-test="new-worker-model"]').value).toBe("");
    expect(el('[data-test="new-worker-effort"]').textContent).not.toContain("high");
    expect(el('[data-test="composer-permission-trigger"]').getAttribute("data-permission-mode")).toBe("auto");
    agentsGate.resolve({ agents: [{ name: "codex", driver: "codex", configured: true, installed: true }] });
    await flushPromises();
    await flushPromises();
    expect(el('[data-test="new-worker-template-chip-developer"]').getAttribute("aria-checked")).toBe("true");
    expect(el<HTMLInputElement>('[data-test="new-worker-model"]').value).toBe("");
    expect(el('[data-test="new-worker-effort"]').textContent).not.toContain("high");
    expect(el('[data-test="composer-permission-trigger"]').getAttribute("data-permission-mode")).toBe("auto");
    wrapper.unmount();
  });

  it("clears the previous agent's model and effort options before switching roles", async () => {
    const { store } = makeStore({
      "remote.agents.list": () => ({
        agents: [
          { name: "alpha", driver: "alpha", configured: true, installed: true },
          { name: "beta", driver: "beta", configured: true, installed: false },
        ],
      }),
      "runtime.models.get": (input: unknown) => {
        if ((input as { agent: string }).agent === "beta") throw new Error("models offline");
        return { models: [{ modelId: "alpha-old-model", name: "Alpha old" }] };
      },
      "runtime.capabilities.get": (input: unknown) => {
        if ((input as { agent: string }).agent === "beta") throw new Error("capabilities offline");
        return {
          models: [{ modelId: "alpha-old-model", name: "Alpha old" }],
          efforts: { available: ["high"], current: "high", known: true },
          commands: {},
        };
      },
    });
    const wrapper = mount(NewWorkerPanel, {
      attachTo: document.body,
      props: { store, scope: LEAD_SCOPE, members: [], locale: "en" },
    });
    await flushPromises();
    await flushPromises();
    expect(el<HTMLInputElement>('[data-test="new-worker-agent"]').value).toBe("alpha");
    await click('[data-test="new-worker-model"]');
    expect(maybe('[data-test="model-option"][data-model-id="alpha-old-model"]')).not.toBeNull();
    await click('[data-test="model-picker-toggle"]');
    writeTeamWorkerPrefs({ byRole: { tester: { agent: "beta", model: "", effort: "" } } });
    await click('[data-test="new-worker-template-chip-tester"]');
    await flushPromises();
    expect(el<HTMLInputElement>('[data-test="new-worker-agent"]').value).toBe("beta");
    await click('[data-test="new-worker-effort"]');
    expect(maybe('[data-test="new-worker-effort-option"][data-value="high"]')).toBeNull();
    await click('[data-test="new-worker-model"]');
    expect(maybe('[data-test="model-option"][data-model-id="alpha-old-model"]')).toBeNull();
    wrapper.unmount();
  });

  it("reuses the same requestId on retry and restores the first task when sending fails", async () => {
    let fail = true;
    const { fake, wrapper } = await mountWorker({
      "team.members.create": (input: unknown) => {
        if (fail) throw new Error("team-role-name-conflict");
        const body = input as Record<string, unknown>;
        return {
          member: { ...MEMBER, id: "tm-new", memberThreadId: "member-new", label: String(body.label), roleName: "Developer", roleTemplateId: "developer", readOnly: false },
          thread: makeThread({ id: "member-new", title: "Developer" }),
        };
      },
    });
    expect(el('[data-test="new-worker-role-description"]').textContent).toContain("Implements");
    await click('[data-test="new-worker-create"]');
    expect(el('[data-test="new-worker-error"]').getAttribute("role")).toBe("alert");
    const firstCall = fake.calls.find((call) => call.name === "team.members.create")!.input as Record<string, unknown>;
    fail = false;
    await click('[data-test="new-worker-retry"]');
    const calls = fake.calls.filter((call) => call.name === "team.members.create");
    expect(calls).toHaveLength(2);
    expect((calls[1]!.input as Record<string, unknown>).requestId).toBe(firstCall.requestId);
    expect((calls[1]!.input as Record<string, unknown>).roleName).toBe("Developer");
    expect((calls[1]!.input as Record<string, unknown>).readOnly).toBe(false);
    wrapper.unmount();
    document.body.innerHTML = "";

    localStorage.clear();
    clearAllTeamWorkerDrafts();
    const failingSend = await mountWorker({
      "turns.send": () => { throw new Error("offline"); },
    });
    await click('[data-test="new-worker-template-chip-tester"]');
    await click('[data-test="new-worker-create"]');
    const payload = failingSend.wrapper.emitted("created")?.[0]?.[0] as {
      initialTaskFailed: boolean;
      restoredTask: string;
      initialTaskError: string;
    };
    expect(payload.initialTaskFailed).toBe(true);
    expect(payload.restoredTask).toContain("Design and run tests");
    expect(payload.initialTaskError).toContain("offline");
    failingSend.wrapper.unmount();
  });

  it("remembers the successful role and agent/model/effort preferences for the next open", async () => {
    const first = await mountWorker();
    await click('[data-test="new-worker-template-chip-tester"]');
    await setInput('[data-test="new-worker-model"]', "gpt-5");
    await click('[data-test="new-worker-effort"]');
    el('[data-test="new-worker-effort-option"][data-value="high"]').dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    await nextTick();
    await setInput('[data-test="new-worker-task"]', "");
    await click('[data-test="new-worker-create"]');
    first.wrapper.unmount();
    document.body.innerHTML = "";

    const second = await mountWorker();
    expect(el('[data-test="new-worker-template-chip-tester"]').getAttribute("aria-checked")).toBe("true");
    expect(el<HTMLInputElement>('[data-test="new-worker-agent"]').value).toBe("codex");
    expect(el<HTMLInputElement>('[data-test="new-worker-model"]').value).toBe("gpt-5");
    expect(el('[data-test="new-worker-effort"]').textContent).toContain("high");
    second.wrapper.unmount();
  });

  it("remembers agent/model/effort/permission per role, restores on switch, and clears the override on reset", async () => {
    const updateHandlers = {
      "threads.update": () => ({ thread: makeThread({ id: "member-new", settings: { permissionMode: "acceptEdits" } as never }) }),
    };
    const chooseAcceptEdits = async (): Promise<void> => {
      await click('[data-test="composer-permission-trigger"]');
      el('[data-test="composer-permission-menu"] [data-test="permission-option"][data-permission-mode="acceptEdits"]').click();
      await nextTick();
    };
    const chooseHighEffort = async (): Promise<void> => {
      await click('[data-test="new-worker-effort"]');
      el('[data-test="new-worker-effort-option"][data-value="high"]').dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
      await nextTick();
    };
    const first = await mountWorker(updateHandlers);
    await click('[data-test="new-worker-template-chip-tester"]');
    await setInput('[data-test="new-worker-model"]', "gpt-5");
    await chooseHighEffort();
    await chooseAcceptEdits();
    expect(maybe('[data-test="new-worker-permission-reset"]')).not.toBeNull();
    await click('[data-test="new-worker-create"]');
    expect(readTeamRolePrefs("tester")).toMatchObject({
      agent: "codex", model: "gpt-5", effort: "high", permissionMode: "acceptEdits",
    });
    first.wrapper.unmount();
    document.body.innerHTML = "";

    // Reopen without a draft: the last role's memory, including non-default permission, is restored.
    const second = await mountWorker(updateHandlers);
    expect(el('[data-test="new-worker-template-chip-tester"]').getAttribute("aria-checked")).toBe("true");
    expect(el<HTMLInputElement>('[data-test="new-worker-model"]').value).toBe("gpt-5");
    expect(el('[data-test="new-worker-effort"]').textContent).toContain("high");
    expect(el('[data-test="composer-permission-trigger"]').getAttribute("data-permission-mode")).toBe("acceptEdits");
    expect(maybe('[data-test="new-worker-permission-reset"]')).not.toBeNull();

    // Switching roles restores that role's own memory instead of carrying the previous role's values.
    await click('[data-test="new-worker-template-chip-developer"]');
    expect(el<HTMLInputElement>('[data-test="new-worker-model"]').value).toBe("");
    expect(el('[data-test="new-worker-effort"]').textContent).not.toContain("high");
    expect(el('[data-test="composer-permission-trigger"]').getAttribute("data-permission-mode")).toBe("auto");
    expect(maybe('[data-test="new-worker-permission-reset"]')).toBeNull();
    await setInput('[data-test="new-worker-model"]', "gpt-4o");
    await chooseAcceptEdits();
    await click('[data-test="new-worker-create"]');
    expect(readTeamRolePrefs("developer")).toMatchObject({ model: "gpt-4o", permissionMode: "acceptEdits" });
    second.wrapper.unmount();
    document.body.innerHTML = "";

    const third = await mountWorker(updateHandlers);
    expect(el('[data-test="new-worker-template-chip-developer"]').getAttribute("aria-checked")).toBe("true");
    expect(el<HTMLInputElement>('[data-test="new-worker-model"]').value).toBe("gpt-4o");
    await click('[data-test="new-worker-template-chip-tester"]');
    expect(el<HTMLInputElement>('[data-test="new-worker-model"]').value).toBe("gpt-5");
    expect(el('[data-test="new-worker-effort"]').textContent).toContain("high");
    expect(el('[data-test="composer-permission-trigger"]').getAttribute("data-permission-mode")).toBe("acceptEdits");
    await click('[data-test="new-worker-permission-reset"]');
    expect(el('[data-test="composer-permission-trigger"]').getAttribute("data-permission-mode")).toBe("auto");
    expect(maybe('[data-test="new-worker-permission-reset"]')).toBeNull();
    expect(readTeamRolePrefs("tester").permissionMode).toBeUndefined();
    expect(readTeamRolePrefs("tester")).toMatchObject({ model: "gpt-5", effort: "high" });
    third.wrapper.unmount();
  });

  it("never stores permission memory for read-only roles or failed permission updates", async () => {
    const failed = await mountWorker({
      "threads.update": () => { throw new Error("permission offline"); },
    });
    await click('[data-test="new-worker-template-chip-tester"]');
    await click('[data-test="composer-permission-trigger"]');
    el('[data-test="composer-permission-menu"] [data-test="permission-option"][data-permission-mode="acceptEdits"]').click();
    await nextTick();
    await click('[data-test="new-worker-create"]');
    expect(maybe('[data-test="new-worker-permission-error"]')?.textContent).toContain("permission offline");
    expect(readTeamRolePrefs("tester").permissionMode).toBeUndefined();
    failed.wrapper.unmount();
    document.body.innerHTML = "";
    localStorage.clear();
    clearAllTeamWorkerDrafts();

    const readonly = await mountWorker({});
    await click('[data-test="new-worker-template-chip-reviewer"]');
    await click('[data-test="new-worker-create"]');
    expect(readTeamRolePrefs("reviewer").permissionMode).toBeUndefined();
    readonly.wrapper.unmount();
  });

  it("falls back to legacy scalar prefs for the last role during migration", async () => {
    writeTeamWorkerPrefs({ lastRoleId: "tester", agent: "codex", model: "legacy-model", effort: "low" });
    const { wrapper } = await mountWorker();
    expect(el('[data-test="new-worker-template-chip-tester"]').getAttribute("aria-checked")).toBe("true");
    expect(el<HTMLInputElement>('[data-test="new-worker-model"]').value).toBe("legacy-model");
    expect(el('[data-test="new-worker-effort"]').textContent).toContain("low");
    expect(readTeamRolePrefs("tester")).toMatchObject({ agent: "codex", model: "legacy-model", effort: "low" });
    expect(readTeamRolePrefs("developer")).toEqual({});
    wrapper.unmount();
  });

  it("does not focus the template name input when opening the inline editor on mobile", async () => {
    const previousWidth = window.innerWidth;
    window.innerWidth = 390;
    try {
      const { wrapper } = await mountWorker();
      await click('[data-test="new-worker-template-add"]');
      expect(maybe('[data-test="new-worker-template-editor"]')).not.toBeNull();
      const active = document.activeElement as HTMLElement | null;
      expect(active?.tagName === "INPUT" || active?.tagName === "TEXTAREA").toBe(false);
      expect(active?.getAttribute("data-test")).toBe("new-worker-panel");
      wrapper.unmount();
    } finally {
      window.innerWidth = previousWidth;
    }
  });

  it("closes the inline editor on Escape before closing the panel and keeps focus inside", async () => {
    const { wrapper } = await mountWorker();
    await click('[data-test="new-worker-template-add"]');
    expect(el('[data-test="new-worker-template-name"]')).toBe(document.activeElement);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await flushPromises();
    expect(maybe('[data-test="new-worker-template-editor"]')).toBeNull();
    expect(maybe('[data-test="new-worker-panel"]')).not.toBeNull();
    expect(document.activeElement).toBe(el('[data-test="new-worker-template-add"]'));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await flushPromises();
    expect(wrapper.emitted("close")).toBeTruthy();
    wrapper.unmount();
  });

  it("auto-suffixes generated names but rejects an explicit duplicate name", async () => {
    const { fake, wrapper } = await mountWorker({}, [{ ...MEMBER, label: "Developer" }]);
    await click('[data-test="new-worker-advanced-toggle"]');
    expect(el('[data-test="new-worker-name"]').getAttribute("placeholder")).toBe("Developer 2");
    await setInput('[data-test="new-worker-name"]', "Developer");
    await click('[data-test="new-worker-create"]');
    expect(el('[data-test="new-worker-name-error"]').getAttribute("role")).toBe("alert");
    expect(fake.calls.some((call) => call.name === "team.members.create")).toBe(false);
    await setInput('[data-test="new-worker-name"]', "");
    await click('[data-test="new-worker-create"]');
    expect((fake.calls.find((call) => call.name === "team.members.create")!.input as Record<string, unknown>).label).toBe("Developer 2");
    wrapper.unmount();
  });

  it("locks every control while creating and reuses the requestId after an RPC failure", async () => {
    let resolveCreate!: (value: unknown) => void;
    const pending = new Promise((resolve) => { resolveCreate = resolve; });
    let calls = 0;
    const { fake, wrapper } = await mountWorker({
      "team.members.create": (input: unknown) => {
        calls += 1;
        if (calls === 1) return pending;
        return {
          member: { ...MEMBER, id: "tm-new", memberThreadId: "member-new", label: "New" },
          thread: makeThread({ id: "member-new", title: "New" }),
        };
      },
    });
    await click('[data-test="new-worker-create"]');
    expect(el('[data-test="new-worker-create"]').getAttribute("aria-busy")).toBe("true");
    expect(el('[data-test="new-worker-create"]').textContent).toContain("Creating");
    expect(el<HTMLButtonElement>('[data-test="new-worker-close"]').disabled).toBe(true);
    expect(el<HTMLButtonElement>('[data-test="new-worker-task"]').disabled).toBe(true);
    expect(el<HTMLButtonElement>('[data-test="new-worker-template-chip-free"]').disabled).toBe(true);
    const firstId = (fake.calls.find((call) => call.name === "team.members.create")!.input as Record<string, unknown>).requestId;
    resolveCreate(Promise.reject(new Error("offline")));
    await flushPromises();
    expect(el('[data-test="new-worker-error"]').textContent).toContain("offline");
    await click('[data-test="new-worker-retry"]');
    const all = fake.calls.filter((call) => call.name === "team.members.create");
    expect((all[all.length - 1]!.input as Record<string, unknown>).requestId).toBe(firstId);
    wrapper.unmount();
  });
});

describe("Team presets panel", () => {
  it("lists built-ins plus custom presets, previews three slots, and creates sequentially with stable retry ids", async () => {
    let failReviewer = true;
    const handlers = {
      "team.members.create": (input: unknown) => {
        const body = input as Record<string, unknown>;
        if (failReviewer && body.roleTemplateId === "reviewer") throw new Error("offline");
        const member: TeamMember = {
          ...MEMBER,
          id: String(body.roleTemplateId),
          memberThreadId: `member-${String(body.roleTemplateId)}`,
          label: String(body.label),
          roleTemplateId: body.roleTemplateId as string,
          roleName: body.roleName as string,
          readOnly: body.readOnly as boolean,
        };
        return { member, thread: makeThread({ id: member.memberThreadId, title: member.label }) };
      },
    };
    const { fake, store } = makeStore(handlers);
    const wrapper = mount(TeamPresetPanel, { attachTo: document.body, props: { store, scope: LEAD_SCOPE, locale: "en" } });
    await flushPromises();
    expect(maybe('[data-test="team-preset-card-delivery-team"]')).not.toBeNull();
    expect(maybe('[data-test="team-preset-card-design-review"]')).not.toBeNull();
    expect(maybe('[data-test="team-preset-card-custom-preset-1"]')).not.toBeNull();
    expect(document.querySelectorAll('[data-test^="team-preset-slot-"]')).toHaveLength(3);
    expect(el('[data-test="team-preset-create"]').textContent).toContain("Create 3 members");
    await click('[data-test="team-preset-create"]');
    const creates = fake.calls.filter((call) => call.name === "team.members.create");
    expect(creates).toHaveLength(3);
    const requestIds = creates.map((call) => (call.input as Record<string, unknown>).requestId);
    expect(new Set(requestIds).size).toBe(3);
    expect(creates[0]!.input).toMatchObject({
      roleTemplateId: "developer",
      roleName: "Developer",
      readOnly: false,
    });
    expect(creates[1]!.input).toMatchObject({
      roleTemplateId: "reviewer",
      roleName: "Reviewer",
      readOnly: true,
    });
    expect(maybe('[data-test="team-preset-result-success-0"]')).not.toBeNull();
    expect(maybe('[data-test="team-preset-result-error-1"]')).not.toBeNull();
    expect(maybe('[data-test="team-preset-result-success-2"]')).not.toBeNull();
    failReviewer = false;
    await click('[data-test="team-preset-retry-failed"]');
    const retried = fake.calls.filter((call) => call.name === "team.members.create");
    expect(retried).toHaveLength(4);
    expect((retried[3]!.input as Record<string, unknown>).requestId).toBe(requestIds[1]);
    expect(document.querySelectorAll('[data-test^="team-preset-result-success-"]')).toHaveLength(3);
    await click('[data-test="team-preset-done"]');
    expect(wrapper.emitted("close")).toBeTruthy();
    wrapper.unmount();
  });

  it("deletes custom presets with 8s undo and leaves built-ins immutable", async () => {
    const { fake, store } = makeStore();
    const wrapper = mount(TeamPresetPanel, { attachTo: document.body, props: { store, scope: LEAD_SCOPE, locale: "en" } });
    await flushPromises();
    expect(maybe('[data-test="team-preset-delete-delivery-team"]')).toBeNull();
    await click('[data-test="team-preset-delete-custom-preset-1"]');
    expect(fake.calls.find((call) => call.name === "team.templates.remove")?.input).toEqual({
      instanceId: "i1",
      kind: "preset",
      id: "custom-preset-1",
    });
    expect(maybe('[data-test="team-preset-card-custom-preset-1"]')).toBeNull();
    await click('[data-test="team-preset-undo"]');
    expect(fake.calls.find((call) => call.name === "team.templates.mutate")?.input).toMatchObject({
      kind: "preset",
      name: CUSTOM_PRESET.name,
    });
    wrapper.unmount();
  });

  it("resets creation results when undo restores a deleted preset", async () => {
    const { store } = makeStore();
    const wrapper = mount(TeamPresetPanel, { attachTo: document.body, props: { store, scope: LEAD_SCOPE, locale: "en" } });
    await flushPromises();
    await click('[data-test="team-preset-create"]');
    expect(maybe('[data-test="team-preset-results"]')).not.toBeNull();
    await click('[data-test="team-preset-delete-custom-preset-1"]');
    await click('[data-test="team-preset-undo"]');
    expect(el('[data-test="team-preset-card-preset-new"]').getAttribute("aria-pressed")).toBe("true");
    expect(maybe('[data-test="team-preset-results"]')).toBeNull();
    expect(maybe('[data-test="team-preset-create"]')).not.toBeNull();
    wrapper.unmount();
  });

  it("keeps a preset when remove reports removed false", async () => {
    const { store } = makeStore({ "team.templates.remove": () => ({ removed: false }) });
    const wrapper = mount(TeamPresetPanel, { attachTo: document.body, props: { store, scope: LEAD_SCOPE, locale: "en" } });
    await flushPromises();
    await click('[data-test="team-preset-delete-custom-preset-1"]');
    expect(maybe('[data-test="team-preset-card-custom-preset-1"]')).not.toBeNull();
    expect(el('[data-test="team-preset-error"]').textContent).toContain("no longer exists");
    expect(maybe('[data-test="team-preset-undo-toast"]')).toBeNull();
    wrapper.unmount();
  });
});

describe("Save team as template panel", () => {
  it("filters free workers and partners, reports deleted templates, defaults the name, and saves slots", async () => {
    const members: TeamMember[] = [
      MEMBER,
      { ...MEMBER, id: "tm-2", memberThreadId: "m2", label: "Lin", roleTemplateId: "reviewer", roleName: "Reviewer", readOnly: true },
      { ...MEMBER, id: "tm-3", memberThreadId: "m3", label: "Deleted role", roleTemplateId: "deleted-custom", roleName: "Old role" },
      { ...MEMBER, id: "tm-4", memberThreadId: "m4", label: "Free", roleTemplateId: undefined, roleName: undefined },
      { ...MEMBER, id: "tm-5", memberThreadId: "m5", kind: "partner", label: "Partner", roleName: "Partner role" },
    ];
    const { fake, store } = makeStore();
    const wrapper = mount(SaveTeamTemplatePanel, {
      attachTo: document.body,
      props: { store, scope: LEAD_SCOPE, members, locale: "en" },
    });
    await flushPromises();
    expect(document.querySelectorAll('[data-test^="team-save-slot-"]')).toHaveLength(3);
    expect(el('[data-test="team-save-unsaveable"]').textContent).toContain("original role template was deleted");
    expect(el<HTMLInputElement>('[data-test="team-save-name"]').value).toBe("Developer / Reviewer");
    await click('[data-test="team-save-submit"]');
    const mutate = fake.calls.find((call) => call.name === "team.templates.mutate");
    expect(mutate?.input).toMatchObject({
      instanceId: "i1",
      kind: "preset",
      name: "Developer / Reviewer",
    });
    const slots = (mutate?.input as { slots: Array<Record<string, unknown>> }).slots;
    expect(slots).toHaveLength(2);
    expect(slots[0]).toMatchObject({ roleTemplateId: "developer", roleName: "Developer", readOnly: false });
    expect(slots[0]!.rolePrompt).toContain("Developer");
    expect(slots[1]).toMatchObject({ roleTemplateId: "reviewer", roleName: "Reviewer", readOnly: true });
    expect(wrapper.emitted("saved")).toBeTruthy();
    wrapper.unmount();
  });

  it("disables saving at 12 custom presets and shows duplicate names", async () => {
    const presets = Array.from({ length: 12 }, (_, index) => ({ ...CUSTOM_PRESET, id: `p-${index}`, name: `Preset ${index}` }));
    const { store } = makeStore({ "team.templates.list": () => ({ roles: [], presets }) });
    const limited = mount(SaveTeamTemplatePanel, {
      attachTo: document.body,
      props: { store, scope: LEAD_SCOPE, members: [MEMBER], locale: "en" },
    });
    await flushPromises();
    expect(maybe('[data-test="team-save-limit"]')).not.toBeNull();
    expect(el('[data-test="team-save-submit"]').hasAttribute("disabled")).toBe(true);
    limited.unmount();
    document.body.innerHTML = "";

    const { store: openStore } = makeStore({
      "team.templates.list": () => ({ roles: [], presets: [{ ...CUSTOM_PRESET, id: "p-0", name: "Preset 0" }] }),
    });
    const open = mount(SaveTeamTemplatePanel, {
      attachTo: document.body,
      props: { store: openStore, scope: LEAD_SCOPE, members: [MEMBER], locale: "en" },
    });
    await flushPromises();
    await setInput('[data-test="team-save-name"]', "Preset 0");
    expect(el('[data-test="team-save-name-error"]').textContent).toContain("already exists");
    expect(el('[data-test="team-save-submit"]').hasAttribute("disabled")).toBe(true);
    await setInput('[data-test="team-save-name"]', "Unique preset");
    expect(el('[data-test="team-save-submit"]').hasAttribute("disabled")).toBe(false);
    open.unmount();
  });

  it("loads unopened role member threads before saving preset slots", async () => {
    const { fake, store } = makeStore({
      "threads.get": (input: unknown) => ({
        thread: makeThread({
          id: (input as { threadId: string }).threadId,
          workspaceId: "w1",
          switchTarget: { agent: "codex", model: "gpt-5", effort: "high" },
        }),
      }),
    });
    const wrapper = mount(SaveTeamTemplatePanel, {
      attachTo: document.body,
      props: { store, scope: LEAD_SCOPE, members: [MEMBER], locale: "en" },
    });
    await flushPromises();
    await flushPromises();
    expect(fake.calls.some((call) => call.name === "threads.get" && (call.input as { threadId: string }).threadId === "m1")).toBe(true);
    await click('[data-test="team-save-submit"]');
    const mutate = fake.calls.find((call) => call.name === "team.templates.mutate");
    const slots = (mutate?.input as { slots: Array<Record<string, unknown>> }).slots;
    expect(slots[0]).toMatchObject({
      roleTemplateId: "developer",
      roleName: "Developer",
      agent: "codex",
      model: "gpt-5",
      effort: "high",
    });
    wrapper.unmount();
  });
});

describe("Member role dialog and metadata", () => {
  it("shows read-only role details and runtime fields with only a close action", async () => {
    const { store } = makeStore();
    store.ensurePane({ instanceId: "i1", threadId: "m1" }).thread = makeThread({
      id: "m1",
      workspaceId: "w1",
      executionDriver: "codex",
      switchTarget: { agent: "codex", model: "gpt-5", effort: "high" },
    });
    const returnFocus = document.createElement("button");
    document.body.appendChild(returnFocus);
    returnFocus.focus();
    const member = { ...MEMBER, readOnly: true, roleName: "Reviewer", roleTemplateId: "reviewer" };
    const wrapper = mount(TeamMemberRoleDialog, {
      attachTo: document.body,
      props: { store, scope: { instanceId: "i1", threadId: "m1" }, member, locale: "en", returnFocus },
    });
    await flushPromises();
    expect(maybe('[data-test="team-member-role-info-dialog"]')).not.toBeNull();
    expect(el('[data-test="team-member-role-info-role"]').textContent).toBe("Reviewer");
    expect(el('[data-test="team-member-role-info-boundary"]').textContent).toContain("not OS-level read-only");
    expect(el('[data-test="team-member-role-info-agent"]').textContent).toBe("codex");
    expect(el('[data-test="team-member-role-info-workspace"]').textContent).toBe("Repo One");
    expect(document.querySelectorAll('[data-test="team-member-role-info-dialog"] button')).toHaveLength(1);
    expect(el('[data-test="team-member-role-info-close"]')).toBe(document.activeElement);
    await click('[data-test="team-member-role-info-close"]');
    expect(wrapper.emitted("close")).toBeTruthy();
    wrapper.unmount();
    expect(document.activeElement).toBe(returnFocus);
    returnFocus.remove();
  });

  it("shows custom role positioning loaded from the roles response", async () => {
    const custom = {
      ...CUSTOM_ROLE,
      id: "custom-role-1",
      name: "Release manager",
      description: "Coordinates releases across teams.",
    };
    const { store } = makeStore({ "team.templates.list": () => ({ roles: [custom], presets: [] }) });
    store.ensurePane({ instanceId: "i1", threadId: "m1" }).thread = makeThread({ id: "m1", workspaceId: "w1" });
    const wrapper = mount(TeamMemberRoleDialog, {
      attachTo: document.body,
      props: {
        store,
        scope: { instanceId: "i1", threadId: "m1" },
        member: { ...MEMBER, roleTemplateId: "custom-role-1", roleName: "Release manager", readOnly: false },
        locale: "en",
      },
    });
    await flushPromises();
    expect(el('[data-test="team-member-role-info-positioning"]').textContent).toBe("Coordinates releases across teams.");
    expect(el('[data-test="team-member-role-info-readonly"]').textContent).toContain("Writable");
    wrapper.unmount();
  });

  it("uses the Chinese boundary wording when locale is zh-CN", async () => {
    const { store } = makeStore();
    store.ensurePane({ instanceId: "i1", threadId: "m1" }).thread = makeThread({ id: "m1", workspaceId: "w1" });
    const wrapper = mount(TeamMemberRoleDialog, {
      attachTo: document.body,
      props: {
        store,
        scope: { instanceId: "i1", threadId: "m1" },
        member: { ...MEMBER, readOnly: true, roleName: "审查者", roleTemplateId: "reviewer" },
        locale: "zh-CN",
      },
    });
    await flushPromises();
    expect(el('[data-test="team-member-role-info-boundary"]').textContent).toContain("这是 xacpx 权限门禁，不是 OS 级只读");
    expect(el('[data-test="team-member-role-info-role"]').textContent).toBe("审查者");
    wrapper.unmount();
  });
});


describe("team role template RPC wrappers", () => {
  it("sends Phase 1 role fields, requestId and template RPC payloads with relay routing", async () => {
    const calls: Array<{ name: string; input: unknown; routing?: unknown }> = [];
    let listResponse: unknown = { roles: [CUSTOM_ROLE], presets: [CUSTOM_PRESET] };
    const store = {
      isConfirmedRelay: () => true,
      rpc: vi.fn(async (name: string, input: unknown, routing?: unknown) => {
        calls.push({ name, input, routing });
        if (name === "team.templates.list") return listResponse;
        return {};
      }),
    } as never;
    const list = await listTeamTemplates(store, { instanceId: "i1" });
    expect(list).toEqual({ roles: [CUSTOM_ROLE], presets: [CUSTOM_PRESET] });
    expect(calls[0]).toEqual({
      name: TEAM_TEMPLATE_RPCS.list,
      input: { instanceId: "i1" },
      routing: { instanceId: "i1" },
    });

    await createTeamMember(store, {
      instanceId: "i1",
      leadThreadId: "lead-1",
      label: "Ada",
      agent: "codex",
      model: "gpt-5",
      effort: "high",
      roleTemplateId: "reviewer",
      roleName: "Reviewer",
      rolePrompt: "Review carefully.",
      readOnly: true,
      requestId: "req-stable",
    });
    expect(calls[1]!.input).toEqual({
      instanceId: "i1",
      leadThreadId: "lead-1",
      label: "Ada",
      agent: "codex",
      model: "gpt-5",
      effort: "high",
      roleTemplateId: "reviewer",
      roleName: "Reviewer",
      rolePrompt: "Review carefully.",
      readOnly: true,
      requestId: "req-stable",
    });

    await attachTeamMember(store, {
      instanceId: "i1",
      leadThreadId: "lead-1",
      memberThreadId: "m1",
      roleTemplateId: "developer",
      roleName: "Developer",
      rolePrompt: "Build.",
      readOnly: false,
    });
    expect(calls[2]!.input).toMatchObject({
      memberThreadId: "m1",
      roleTemplateId: "developer",
      roleName: "Developer",
      rolePrompt: "Build.",
      readOnly: false,
    });

    await mutateTeamTemplate(store, {
      instanceId: "i1",
      kind: "role",
      id: "custom-role-1",
      name: "Release",
      description: "Desc",
      prompt: "Prompt",
      readOnly: true,
    });
    expect(calls[3]!.input).toEqual({
      instanceId: "i1",
      kind: "role",
      id: "custom-role-1",
      name: "Release",
      description: "Desc",
      prompt: "Prompt",
      readOnly: true,
    });

    const presetInput = {
      instanceId: "i1",
      kind: "preset" as const,
      name: "Crew",
      description: "",
      slots: [{
        label: "Ada",
        roleTemplateId: "developer",
        roleName: "Developer",
        rolePrompt: "Build.",
        readOnly: false,
        agent: "codex",
        model: "gpt-5",
        effort: "high",
      }],
    };
    await mutateTeamTemplate(store, presetInput);
    expect(calls[4]!.input).toEqual(presetInput);

    await removeTeamTemplate(store, { instanceId: "i1", kind: "preset", id: "p1" });
    expect(calls[5]!.input).toEqual({ instanceId: "i1", kind: "preset", id: "p1" });
    expect(calls.slice(1).every((call) => JSON.stringify(call.routing) === JSON.stringify({ instanceId: "i1" }))).toBe(true);
    listResponse = { roles: [], presets: [] };
    expect(await listTeamTemplates(store, { instanceId: "i1" })).toEqual({ roles: [], presets: [] });
  });
});


describe("right-sidebar preset and save entries", () => {
  it("offers presets everywhere and only offers save-team when role workers exist", async () => {
    const empty = mount(EmptyState, { props: { kinds: listTabKinds(), locale: "en" } });
    expect(empty.find('[data-test="right-sidebar-empty-presets"]').exists()).toBe(true);
    expect(empty.find('[data-test="right-sidebar-empty-save-preset"]').exists()).toBe(false);
    await empty.get('[data-test="right-sidebar-empty-presets"]').trigger("click");
    expect(empty.emitted("open-presets")).toHaveLength(1);
    await empty.setProps({ canSavePreset: true });
    expect(empty.find('[data-test="right-sidebar-empty-save-preset"]').exists()).toBe(true);
    await empty.get('[data-test="right-sidebar-empty-save-preset"]').trigger("click");
    expect(empty.emitted("save-team-template")).toHaveLength(1);
    empty.unmount();

    const menu = mount(AddTabDropdown, {
      props: {
        kinds: listTabKinds(),
        openKinds: [],
        locale: "en",
        canSavePreset: true,
      },
    });
    expect(menu.find('[data-test="right-sidebar-add-presets"]').exists()).toBe(true);
    expect(menu.find('[data-test="right-sidebar-add-save-preset"]').exists()).toBe(true);
    await menu.get('[data-test="right-sidebar-add-presets"]').trigger("click");
    expect(menu.emitted("open-presets")).toHaveLength(1);
    await menu.get('[data-test="right-sidebar-add-save-preset"]').trigger("click");
    expect(menu.emitted("save-team-template")).toHaveLength(1);
    await menu.setProps({ canSavePreset: false });
    expect(menu.find('[data-test="right-sidebar-add-save-preset"]').exists()).toBe(false);
    menu.unmount();
  });
});


describe("detached role snapshot restore", () => {
  it("re-attaches built-in roles by id without a drifting prompt override", async () => {
    const serverPrompt = "Act strictly read-only: do not edit files or run commands that change state.";
    const { store } = makeStore({
      "team.templates.list": () => ({
        roles: [{ ...CUSTOM_ROLE, id: "reviewer", name: "Reviewer", prompt: serverPrompt, readOnly: true, builtin: true }],
        presets: [],
      }),
    });
    const snapshot = await attachRoleSnapshotForMember(store, {
      instanceId: "i1", roleTemplateId: "reviewer", roleName: "审查者", readOnly: true,
    }, "zh-CN");
    expect(snapshot).toEqual({ roleTemplateId: "reviewer", roleName: "审查者", readOnly: true });
    expect(snapshot).not.toHaveProperty("rolePrompt");
  });

  it("uses the authoritative server prompt for custom roles and rejects deleted ones", async () => {
    const { store } = makeStore({
      "team.templates.list": () => ({
        roles: [{ ...CUSTOM_ROLE, prompt: "Server release prompt." }],
        presets: [],
      }),
    });
    const snapshot = await attachRoleSnapshotForMember(store, {
      instanceId: "i1", roleTemplateId: "custom-role-1", roleName: "Release manager", readOnly: false,
    }, "en");
    expect(snapshot).toEqual({
      roleTemplateId: "custom-role-1", roleName: "Release manager", rolePrompt: "Server release prompt.", readOnly: false,
    });

    const { store: empty } = makeStore({
      "team.templates.list": () => ({ roles: [], presets: [] }),
    });
    await expect(attachRoleSnapshotForMember(empty, {
      instanceId: "i1", roleTemplateId: "deleted-custom", roleName: "Deleted", readOnly: false,
    }, "en")).rejects.toMatchObject({ code: "team-role-template-not-found" });
  });
});

describe("team role template UI contracts", () => {
  const read = (rel: string) => readFileSync(resolve(__dirname, "../../", rel), "utf8");

  it("keeps new surfaces shadow-free, uses accent chip selection, and supports mobile safe areas", () => {
    const newWorker = read("thread/right-sidebar/tabs/NewWorkerPanel.vue");
    expect(newWorker).toContain(".nw-chip.is-selected");
    // UI-056 C1: selected recipe converged (was pure accent edge + accent-soft).
    expect(newWorker).toContain("border-color: var(--border-hover)");
    expect(newWorker).toContain("background: var(--fill-strong)");
    expect(newWorker).not.toMatch(/shadow-glass|box-shadow:\s*0/);
    expect(newWorker).toContain("min-height: 44px");
    expect(newWorker).toContain("min-height: 48px");
    const savePanel = read("thread/right-sidebar/tabs/SaveTeamTemplatePanel.vue");
    expect(savePanel).toContain(".st-field input::placeholder { color: var(--fg-muted); }");
    expect(newWorker).toContain("env(safe-area-inset-bottom");
    expect(newWorker).toContain("min-height: 44px;");
    expect(newWorker).toContain(':disabled="submitting || editorSaving"');
    expect(newWorker).toMatch(/\.nw-chip \{[^}]*max-width: 100%;[^}]*overflow-wrap: anywhere;/s);
    const presetPanel = read("thread/right-sidebar/tabs/TeamPresetPanel.vue");
    expect(presetPanel).toMatch(/\.tp-preset-name-row strong \{[^}]*max-width: 100%;[^}]*overflow-wrap: anywhere;/s);
    const en = read("i18n/messages/en.ts");
    expect(en).toContain("The template is saved on this instance; when used, members still follow the current Lead's workspace.");
    for (const file of [
      "thread/right-sidebar/tabs/NewWorkerPanel.vue",
      "thread/right-sidebar/tabs/TeamPresetPanel.vue",
      "thread/right-sidebar/tabs/SaveTeamTemplatePanel.vue",
      "thread/right-sidebar/tabs/TeamMemberRoleDialog.vue",
    ]) {
      const source = read(file);
      expect(source).toContain('aria-modal="true"');
      expect(source).toContain("useModalA11y");
    }
  });

  it("uses Worker terminology in Chinese and documents the permission-gate boundary", () => {
    const zh = read("i18n/messages/zh-CN.ts");
    const roleDialog = read("thread/right-sidebar/tabs/TeamMemberRoleDialog.vue");
    expect(zh).toMatch(/teamMember:\s*\{[\s\S]*?worker:\s*"Worker"/);
    expect(zh).not.toMatch(/teamMember:\s*\{[\s\S]*?worker:\s*"代理"/);
    expect(zh).toContain("这是 xacpx 权限门禁，不是 OS 级只读");
    expect(roleDialog).toContain("teamMember.roleInfo");
    expect(roleDialog).toContain("data-test=\"team-member-role-info-boundary\"");
  });
});
