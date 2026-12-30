<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  Check,
  ChevronDown,
  Copy,
  Lock,
  Monitor,
  Pencil,
  Plus,
  Trash2,
  UserPlus,
  WifiOff,
  X,
} from "lucide-vue-next";
import type { Thread, Workspace } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, ThreadScope, ThreadUpdateDraft } from "../../store";
import type { ThreadRemoteAgent } from "../../store";
import { useIsMobile } from "../../../lib/use-dropdown";
import { useModalA11y } from "../../../lib/use-modal-a11y";
import { randomUuid } from "../../../lib/random-id";
import { extractEffortOptions } from "../../capabilities";
import type { ThreadPermissionMode } from "../../../components/PermissionSelector.vue";
import PermissionSelector from "../../../components/PermissionSelector.vue";
import AgentPicker, { type AgentOption } from "../../../components/AgentPicker.vue";
import ModelPicker from "../../../components/ModelPicker.vue";
import SelectMenu from "../../../components/SelectMenu.vue";
import {
  createTeamMember,
  listTeamTemplates,
  mutateTeamTemplate,
  removeTeamTemplate,
  type TeamMember,
  type TeamRoleTemplate,
  type TeamTemplateMutateResult,
} from "../../team-client";
import {
  isTeamMultiMachine,
  machineDisplayName,
  remoteWorkspaceErrorMessage,
  resolveRemoteWorkspaceSelection,
  teamMachineChoice,
  teamMachineChoices,
  teamRemoteReasonText,
} from "../../team-remote";
import { isPluginCapabilityEnabled, PLUGIN_ID } from "../../plugin-gate";
import {
  TEAM_ROLE_TEMPLATE_LIMIT,
  builtinRoleTemplates,
  defaultTaskForRole,
  isZhLocale,
  mergeRoleTemplates,
  roleNameExists,
  teamRoleErrorText,
} from "../../team-role-templates";
import {
  clearRolePermissionPreference,
  clearTeamWorkerDraft,
  readHiddenTemplateIds,
  readTeamRolePrefs,
  readTeamWorkerDraft,
  readTeamWorkerPrefs,
  rememberSuccessfulWorker,
  teamWorkerScopeKey,
  writeHiddenTemplateIds,
  writeTeamWorkerDraft,
  writeTeamWorkerPrefs,
  type TeamRolePrefs,
  type TeamWorkerDraft,
} from "../../team-role-storage";

const props = withDefaults(defineProps<{
  store: ThreadEngine;
  scope: ThreadScope | null;
  members?: TeamMember[];
  locale?: string;
  restoreFocus?: boolean;
}>(), {
  members: () => [],
  locale: "en",
  restoreFocus: true,
});

const emit = defineEmits<{
  close: [];
  created: [payload: {
    member: TeamMember;
    thread: Thread | undefined;
    initialTaskSent: boolean;
    initialTaskFailed: boolean;
    initialTaskError?: string;
    restoredTask?: string;
    permissionUpdateError?: string;
  }];
  "configure-agents": [];
}>();

const { t: i18nT, locale: i18nLocale } = useI18n();
const localeCode = computed(() => (
  String(props.locale ?? i18nLocale.value ?? "en").toLowerCase().startsWith("zh") ? "zh-CN" : "en"
));
const zh = computed(() => localeCode.value === "zh-CN");
const tr = (key: string, params: Record<string, unknown> = {}): string =>
  i18nT(`teamMember.newWorker.${key}`, params, { locale: localeCode.value });
const isMobile = useIsMobile();

const dialogEl = ref<HTMLElement | null>(null);
const closeRef = ref<HTMLButtonElement | null>(null);
const taskRef = ref<HTMLTextAreaElement | null>(null);
const nameRef = ref<HTMLInputElement | null>(null);
const editorNameRef = ref<HTMLInputElement | null>(null);
const chipRefs = new Map<string, HTMLButtonElement>();

const serverTemplates = ref<TeamRoleTemplate[]>([]);
const templatesLoaded = ref(false);
const templatesLoading = ref(false);
const templatesError = ref("");
const hiddenIds = ref<Set<string>>(new Set(readHiddenTemplateIds()));
const chipOrder = ref<string[]>(readTeamWorkerPrefs().order ?? []);
const selectedRoleId = ref<string>("developer");
const task = ref("");
const permissionMode = ref<ThreadPermissionMode>("auto");
/** Explicit team-worker permission pick (any gear incl. `default`) cancels inherited auto. */
const permissionExplicit = ref(false);
const agent = ref("");
const model = ref("");
const effort = ref("");
const agentOptions = ref<AgentOption[]>([]);
const modelOptions = ref<any[]>([]);
const effortOptions = ref<string[]>([]);
const loadingAgents = ref(false);
const loadingModels = ref(false);
const advancedOpen = ref(false);
const labelInput = ref("");
const labelError = ref("");
const error = ref("");
const templateActionError = ref("");
const permissionError = ref("");
const submitting = ref(false);
const initialized = ref(false);
const loadingWorkspaces = ref(false);
const workspaceNames = ref<Record<string, string>>({});
const remoteWorkspaces = ref<Workspace[]>([]);
const remoteWorkspaceId = ref("");
const remoteWorkspacesLoading = ref(false);
const remoteWorkspacesError = ref("");
const remoteAgentsError = ref("");
const restoredWorkspaceMissing = ref(false);
let workspaceEpoch = 0;
let targetSwitchApplying = false;
let pendingDraftWorkspaceId = "";
let hydratingDraftTarget = "";
let skipTargetResetFor = "";
let initialDraftHydrationInProgress = false;

const editorOpen = ref(false);
const editingId = ref<string | null>(null);
const editorName = ref("");
const editorDescription = ref("");
const editorPrompt = ref("");
const editorReadOnly = ref(false);
const editorError = ref("");
const editorSaving = ref(false);

const undoToast = ref<{
  kind: "hide" | "delete";
  message: string;
  template?: TeamRoleTemplate;
  hiddenId?: string;
  wasSelected?: boolean;
} | null>(null);
let undoTimer: ReturnType<typeof setTimeout> | null = null;

let attemptRequestId = "";
let attemptPayloadKey = "";
let modelEpoch = 0;
let agentEpoch = 0;
let disposed = false;
let initializedDraft: TeamWorkerDraft | null = null;
let agentInitSuppress = false;
let completedSuccessfully = false;
let editorReturnSelector = "";

const scopeKeyValue = computed(() => (props.scope ? teamWorkerScopeKey(props.scope.instanceId, props.scope.threadId) : ""));
const leadInstanceId = computed(() => props.scope?.instanceId ?? "");
const targetInstanceId = ref(props.scope?.instanceId ?? "");
const isRemoteTarget = computed(() => Boolean(targetInstanceId.value) && targetInstanceId.value !== leadInstanceId.value);
const multiMachineEnabled = computed(() => isTeamMultiMachine(props.store, leadInstanceId.value));
const leadThread = computed(() => (props.scope ? props.store.pane(props.scope)?.thread ?? null : null));
const leadWorkspaceId = computed(() => leadThread.value?.workspaceId?.trim() ?? "");
const leadWorkspaceName = computed(() => {
  const id = leadWorkspaceId.value;
  if (!id) return zh.value ? "当前工作区" : "Current workspace";
  const fromStore = props.scope
    ? props.store.workspacesFor(props.scope).find((workspace) => workspace.id === id)?.name
    : undefined;
  return fromStore || workspaceNames.value[id] || id;
});
const machineChoices = computed(() => teamMachineChoices(props.store, leadInstanceId.value, localeCode.value));
const machineOptions = computed(() => [{
  options: machineChoices.value.map((choice) => {
    const reason = !choice.disabled ? "" : teamRemoteReasonText(choice.reason, localeCode.value);
    return {
      value: choice.instanceId,
      label: machineDisplayName(choice, choice.instanceId, localeCode.value),
      ...(reason ? { sub: reason } : {}),
      disabled: choice.disabled,
      testId: `new-worker-machine-option-${choice.instanceId}`,
    };
  }),
}]);
const selectedMachineChoice = computed(() => (
  machineChoices.value.find((choice) => choice.instanceId === targetInstanceId.value)
  ?? teamMachineChoice(props.store, leadInstanceId.value, targetInstanceId.value, localeCode.value)
));
const selectedMachineLabel = computed(() => (
  machineDisplayName(selectedMachineChoice.value, targetInstanceId.value || leadInstanceId.value, localeCode.value)
));
const selectedMachineBlockedReason = computed(() => {
  if (!isRemoteTarget.value) return "";
  const choice = selectedMachineChoice.value;
  if (!choice) return zh.value ? "目标机器不可用。" : "The target machine is unavailable.";
  if (choice.disabled) {
    const reason = teamRemoteReasonText(choice.reason, localeCode.value);
    return remoteWorkspaceErrorMessage(props.store, leadInstanceId.value, targetInstanceId.value, localeCode.value) || reason;
  }
  return "";
});
const selectedMachineReady = computed(() => {
  if (!isRemoteTarget.value) return true;
  const choice = selectedMachineChoice.value;
  return Boolean(choice && !choice.disabled && choice.online && choice.supported);
});
const workspaceLine = computed(() => (
  zh.value ? `Lead 当前工作区：${leadWorkspaceName.value}` : `Lead's current workspace: ${leadWorkspaceName.value}`
));
const workspaceHint = computed(() => {
  if (isRemoteTarget.value) {
    return zh.value
      ? `此 Worker 的文件和工具将在 ${selectedMachineLabel.value} 上执行。`
      : `This Worker's files and tools run on ${selectedMachineLabel.value}.`;
  }
  return zh.value
    ? "新 Worker 会使用 Lead 的当前工作区，不能在这里切换工作区。"
    : "The new Worker uses the Lead's current workspace; it cannot be changed here.";
});
const remoteWorkspaceOptions = computed(() => [{
  options: remoteWorkspaces.value.map((workspace) => ({
    value: workspace.id,
    label: workspace.name || workspace.id,
    testId: "new-worker-workspace-option",
  })),
}]);
const selectedRemoteWorkspace = computed(() => (
  remoteWorkspaces.value.find((workspace) => workspace.id === remoteWorkspaceId.value) ?? null
));
const remoteWorkspaceNeedsChoice = computed(() => (
  isRemoteTarget.value
  && !remoteWorkspacesLoading.value
  && !remoteWorkspacesError.value
  && !restoredWorkspaceMissing.value
  && remoteWorkspaces.value.length > 1
  && !selectedRemoteWorkspace.value
));
const remoteWorkspaceEmpty = computed(() => (
  isRemoteTarget.value
  && !remoteWorkspacesLoading.value
  && !remoteWorkspacesError.value
  && remoteWorkspaces.value.length === 0
));
const remoteTargetBlocked = computed(() => {
  if (!isRemoteTarget.value) return false;
  if (!multiMachineEnabled.value) return true;
  if (selectedMachineBlockedReason.value) return true;
  if (loadingAgents.value || loadingModels.value || remoteWorkspacesLoading.value) return true;
  if (remoteAgentsError.value || remoteWorkspacesError.value) return true;
  if (remoteWorkspaceEmpty.value) return true;
  if (restoredWorkspaceMissing.value) return true;
  return !selectedRemoteWorkspace.value;
});
const canSubmitWorker = computed(() => !remoteTargetBlocked.value);

const mergedTemplates = computed(() => mergeRoleTemplates(localeCode.value, serverTemplates.value));
const allTemplates = computed(() => mergedTemplates.value.all);
const customTemplates = computed(() => mergedTemplates.value.customs);
const atTemplateLimit = computed(() => customTemplates.value.length >= TEAM_ROLE_TEMPLATE_LIMIT);
const visibleBuiltins = computed(() => mergedTemplates.value.builtins.filter((template) => !hiddenIds.value.has(template.id)));
const visibleCustoms = computed(() => customTemplates.value);
const freeTemplate = computed<TeamRoleTemplate>(() => ({
  id: "free",
  name: zh.value ? "自由" : "Free",
  description: zh.value
    ? "空白 Worker：不附加角色约束，直接按你的第一条任务开始。"
    : "A blank Worker with no role constraint. It starts from your first task.",
  prompt: "",
  readOnly: false,
  builtin: true,
}));
const orderedChips = computed<TeamRoleTemplate[]>(() => {
  const base = [...visibleBuiltins.value, freeTemplate.value, ...visibleCustoms.value];
  const order = chipOrder.value;
  if (!order.length) return base;
  const position = new Map(order.map((id, index) => [id, index]));
  return [...base].sort((left, right) => {
    const l = position.has(left.id) ? position.get(left.id)! : Number.MAX_SAFE_INTEGER;
    const r = position.has(right.id) ? position.get(right.id)! : Number.MAX_SAFE_INTEGER;
    if (l !== r) return l - r;
    return 0;
  });
});
const selectedTemplate = computed<TeamRoleTemplate>(() => (
  allTemplates.value.find((template) => template.id === selectedRoleId.value)
  ?? (selectedRoleId.value === "free" ? freeTemplate.value : allTemplates.value[0] ?? builtinRoleTemplates(localeCode.value)[0]!)
));
const isFree = computed(() => selectedRoleId.value === "free");
const selectedReadOnly = computed(() => !isFree.value && selectedTemplate.value.readOnly === true);
const selectedBuiltin = computed(() => !isFree.value && selectedTemplate.value.builtin === true);
const selectedCustom = computed(() => !isFree.value && !selectedTemplate.value.builtin);
const hiddenCount = computed(() => hiddenIds.value.size);
const generatedLabel = computed(() => {
  const base = !isFree.value && selectedTemplate.value.name.trim()
    ? selectedTemplate.value.name.trim()
    : (zh.value ? "Worker" : "Worker");
  const existing = new Set(props.members.map((member) => member.label.trim().toLocaleLowerCase()));
  if (!existing.has(base.toLocaleLowerCase())) return base;
  let suffix = 2;
  while (existing.has(`${base} ${suffix}`.toLocaleLowerCase())) suffix += 1;
  return `${base} ${suffix}`;
});
const effectiveLabel = computed(() => {
  const typed = labelInput.value.trim();
  if (typed) return typed;
  return generatedLabel.value;
});
const agentGroups = computed(() => agentOptions.value);
const effortGroups = computed(() => {
  const values = [...effortOptions.value];
  if (effort.value && !values.includes(effort.value)) values.unshift(effort.value);
  return [{
    options: [
      { value: "", label: zh.value ? "默认" : "Default", testId: "new-worker-effort-default" },
      ...values.map((value) => ({ value, label: value, testId: "new-worker-effort-option" })),
    ],
  }];
});
const taskPlaceholder = computed(() => {
  if (selectedRoleId.value === "reviewer") return tr("taskPlaceholderReviewer");
  if (selectedRoleId.value === "tester") return tr("taskPlaceholderTester");
  return tr("taskPlaceholder");
});
const dialogTitle = computed(() => {
  if (editorOpen.value) return editingId.value ? tr("editTemplateTitle") : tr("newTemplateTitle");
  return tr("title");
});
const createLabel = computed(() => (submitting.value ? tr("creating") : tr("create")));

function snapshotDraft(): TeamWorkerDraft {
  return {
    roleId: selectedRoleId.value,
    task: task.value,
    label: labelInput.value,
    agent: agent.value,
    model: model.value,
    effort: effort.value,
    permissionMode: permissionExplicit.value ? permissionMode.value : undefined,
    advancedOpen: advancedOpen.value,
    targetInstanceId: targetInstanceId.value || leadInstanceId.value,
    remoteWorkspaceId: isRemoteTarget.value ? (pendingDraftWorkspaceId || remoteWorkspaceId.value) : "",
  };
}

function persistDraft(): void {
  if (!initialized.value || !scopeKeyValue.value || completedSuccessfully) return;
  writeTeamWorkerDraft(scopeKeyValue.value, snapshotDraft());
}

let roleMemoryEpoch = 0;

function defaultAgentName(): string {
  return agentOptions.value.find((entry) => entry.configured === true)?.name ?? agentOptions.value[0]?.name ?? "";
}

function agentForRolePrefs(prefs: TeamRolePrefs): string {
  const remembered = prefs.agent?.trim() ?? "";
  const names = new Set(agentOptions.value.map((entry) => entry.name));
  if (remembered && (names.size === 0 || names.has(remembered))) return remembered;
  if (names.size > 0) return defaultAgentName();
  return remembered || agent.value.trim();
}

function readPrefsForTarget(roleId: string, target = targetInstanceId.value || leadInstanceId.value): TeamRolePrefs {
  const scoped = readTeamRolePrefs(roleId, target);
  if (Object.keys(scoped).length > 0 || !target || target !== leadInstanceId.value) return scoped;
  // Legacy phase-1 records live under the bare role key for the local machine.
  return readTeamRolePrefs(roleId);
}

function restoreRoleMemory(roleId: string): void {
  const prefs = readPrefsForTarget(roleId);
  const epoch = ++roleMemoryEpoch;
  const nextAgent = agentForRolePrefs(prefs);
  const applyFields = (): void => {
    if (disposed || epoch !== roleMemoryEpoch) return;
    model.value = prefs.model ?? "";
    effort.value = prefs.effort ?? "";
    permissionMode.value = prefs.permissionMode ?? "auto";
    permissionExplicit.value = Boolean(prefs.permissionMode);
    permissionError.value = "";
  };
  if (nextAgent !== agent.value) {
    agentInitSuppress = true;
    modelOptions.value = [];
    effortOptions.value = [];
    agent.value = nextAgent;
    void loadModelsFor(nextAgent);
    void nextTick(() => {
      if (epoch === roleMemoryEpoch) agentInitSuppress = false;
      applyFields();
    });
  } else {
    applyFields();
  }
}

function resetPermissionToDefault(): void {
  if (submitting.value || selectedReadOnly.value) return;
  permissionMode.value = "auto";
  permissionExplicit.value = false;
  permissionError.value = "";
  const target = targetInstanceId.value || leadInstanceId.value;
  clearRolePermissionPreference(selectedRoleId.value, target, !isRemoteTarget.value);
  persistDraft();
}

function applySelectedRole(nextId: string, options: { replaceTask?: boolean } = {}): void {
  if (nextId === selectedRoleId.value) return;
  const previousId = selectedRoleId.value;
  const previousDefault = isFree.value ? "" : defaultTaskForRole(previousId, localeCode.value);
  selectedRoleId.value = nextId;
  labelError.value = "";
  if (options.replaceTask !== false) {
    if (!task.value.trim() || task.value === previousDefault) {
      task.value = defaultTaskForRole(nextId, localeCode.value);
    }
  }
  restoreRoleMemory(nextId);
  persistDraft();
}

function selectChip(nextId: string): void {
  if (submitting.value || editorSaving.value) return;
  if (editorOpen.value) closeEditor();
  applySelectedRole(nextId);
}

function focusChip(nextId: string): void {
  void nextTick(() => {
    const element = chipRefs.get(nextId);
    element?.focus({ preventScroll: false });
  });
}

function onChipKeydown(event: KeyboardEvent, id: string, index: number): void {
  if (submitting.value) return;
  const chips = orderedChips.value;
  if (event.key === " " || event.key === "Enter") {
    event.preventDefault();
    selectChip(id);
    return;
  }
  let nextIndex = index;
  if (event.key === "ArrowRight" || event.key === "ArrowDown") nextIndex = (index + 1) % chips.length;
  else if (event.key === "ArrowLeft" || event.key === "ArrowUp") nextIndex = (index - 1 + chips.length) % chips.length;
  else if (event.key === "Home") nextIndex = 0;
  else if (event.key === "End") nextIndex = chips.length - 1;
  else return;
  event.preventDefault();
  const next = chips[nextIndex];
  if (!next) return;
  selectChip(next.id);
  focusChip(next.id);
}

function setChipRef(id: string, el: unknown): void {
  if (el instanceof HTMLButtonElement) chipRefs.set(id, el);
  else chipRefs.delete(id);
}

async function refreshTemplates(): Promise<void> {
  if (!props.scope) return;
  const epoch = ++templateEpoch;
  templatesLoading.value = true;
  try {
    const result = await listTeamTemplates(props.store, { instanceId: props.scope.instanceId });
    if (disposed || epoch !== templateEpoch) return;
    serverTemplates.value = result.roles;
    templatesError.value = "";
    if (!allTemplateIds().includes(selectedRoleId.value)) {
      const fallback = visibleBuiltins.value[0]?.id ?? "free";
      selectedRoleId.value = fallback;
    }
  } catch (cause) {
    if (disposed || epoch !== templateEpoch) return;
    templatesError.value = teamRoleErrorText(cause, localeCode.value, zh.value ? "无法加载角色模板。" : "Could not load role templates.");
  } finally {
    if (!disposed && epoch === templateEpoch) {
      templatesLoaded.value = true;
      templatesLoading.value = false;
    }
  }
}

let templateEpoch = 0;
function allTemplateIds(): string[] {
  return [...allTemplates.value.map((template) => template.id), "free"];
}

function appendTemplate(template: TeamRoleTemplate): void {
  if (isBuiltinId(template.id)) return;
  const existing = serverTemplates.value.filter((entry) => entry.id !== template.id);
  serverTemplates.value = [...existing, { ...template, builtin: false }];
}

function isBuiltinId(id: string): boolean {
  return ["developer", "reviewer", "tester", "designer", "researcher"].includes(id);
}

function upsertReturnedTemplate(result: TeamTemplateMutateResult | null | undefined): TeamRoleTemplate | null {
  const saved = result?.role ?? result?.template ?? result?.roleTemplate;
  if (!saved || typeof saved.id !== "string" || !saved.id.trim()) return null;
  return { ...saved, builtin: false };
}

function missingTemplateResponse(): Error {
  return new Error(zh.value
    ? "保存角色模板失败：服务端未返回角色模板。"
    : "Could not save the role template: the server returned no role template.");
}

function focusChipOrAdd(preferredId?: string): void {
  void nextTick(() => {
    const targetId = preferredId && chipRefs.has(preferredId) ? preferredId : selectedRoleId.value;
    const chip = chipRefs.get(targetId)
      ?? orderedChips.value.map((entry) => chipRefs.get(entry.id)).find((entry): entry is HTMLButtonElement => Boolean(entry))
      ?? null;
    if (chip?.isConnected) {
      chip.focus({ preventScroll: true });
      return;
    }
    dialogEl.value?.querySelector<HTMLElement>('[data-test="new-worker-template-add"]')?.focus({ preventScroll: true });
  });
}

function focusEditorOnOpen(): void {
  void nextTick(() => {
    if (isMobile.value) {
      dialogEl.value?.focus({ preventScroll: true });
      return;
    }
    editorNameRef.value?.focus({ preventScroll: true });
  });
}

function openCreateEditor(): void {
  if (atTemplateLimit.value || submitting.value) return;
  editingId.value = null;
  editorName.value = "";
  editorDescription.value = "";
  editorPrompt.value = "";
  editorReadOnly.value = false;
  editorError.value = "";
  editorReturnSelector = '[data-test="new-worker-template-add"]';
  editorOpen.value = true;
  focusEditorOnOpen();
}

function openEditEditor(template: TeamRoleTemplate): void {
  if (template.builtin || submitting.value) return;
  editingId.value = template.id;
  editorName.value = template.name;
  editorDescription.value = template.description;
  editorPrompt.value = template.prompt;
  editorReadOnly.value = template.readOnly;
  editorError.value = "";
  editorReturnSelector = '[data-test="new-worker-template-edit"]';
  editorOpen.value = true;
  focusEditorOnOpen();
}

function openCopyEditor(template: TeamRoleTemplate): void {
  if (atTemplateLimit.value || submitting.value) return;
  const suffix = zh.value ? " 副本" : " copy";
  const copyName = `${template.name}${suffix}`.slice(0, 100);
  editingId.value = null;
  editorName.value = copyName;
  editorDescription.value = template.description;
  editorPrompt.value = template.prompt;
  editorReadOnly.value = template.readOnly;
  editorError.value = "";
  editorReturnSelector = '[data-test="new-worker-template-copy"]';
  editorOpen.value = true;
  focusEditorOnOpen();
}

function closeEditor(): void {
  if (editorSaving.value) return;
  editorOpen.value = false;
  editorError.value = "";
  const selector = editorReturnSelector;
  void nextTick(() => {
    if (!selector) return;
    dialogEl.value?.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
  });
}

async function saveTemplate(): Promise<void> {
  if (!props.scope || editorSaving.value) return;
  const name = editorName.value.trim();
  const description = editorDescription.value.trim();
  const prompt = editorPrompt.value.trim();
  const target = editingId.value ? serverTemplates.value.find((entry) => entry.id === editingId.value) : undefined;
  if (!name) {
    editorError.value = tr("nameRequired");
    return;
  }
  if (name.length > 100) {
    editorError.value = tr("nameTooLong");
    return;
  }
  if (editorDescription.value.length > 500) {
    editorError.value = tr("descriptionTooLong");
    return;
  }
  if (!prompt) {
    editorError.value = tr("promptRequired");
    return;
  }
  if (editorPrompt.value.length > 8000) {
    editorError.value = tr("promptTooLong");
    return;
  }
  if (roleNameExists(name, allTemplates.value, editingId.value ?? undefined)) {
    editorError.value = tr("duplicateName");
    return;
  }
  if (!editingId.value && atTemplateLimit.value) {
    editorError.value = tr("templateLimit");
    return;
  }
  const payload = {
    instanceId: props.scope.instanceId,
    kind: "role" as const,
    ...(editingId.value ? { id: editingId.value } : {}),
    name,
    description,
    prompt,
    readOnly: editorReadOnly.value,
  };
  editorSaving.value = true;
  editorError.value = "";
  templateActionError.value = "";
  try {
    const result = await mutateTeamTemplate(props.store, payload);
    if (disposed) return;
    const saved = upsertReturnedTemplate(result);
    if (!saved) throw missingTemplateResponse();
    if (editingId.value) {
      serverTemplates.value = serverTemplates.value.map((entry) => (
        entry.id === editingId.value ? { ...entry, ...saved } : entry
      ));
    } else {
      appendTemplate(saved);
    }
    selectedRoleId.value = saved.id;
    labelError.value = "";
    editorOpen.value = false;
    editorError.value = "";
    persistDraft();
    focusChipOrAdd(saved.id);
  } catch (cause) {
    if (disposed) return;
    editorError.value = teamRoleErrorText(cause, localeCode.value, tr("saveFailed"));
  } finally {
    editorSaving.value = false;
  }
}

function showUndoToast(next: { kind: "hide" | "delete"; message: string; template?: TeamRoleTemplate; hiddenId?: string; wasSelected?: boolean }): void {
  if (undoTimer) clearTimeout(undoTimer);
  undoToast.value = next;
  undoTimer = setTimeout(() => {
    undoToast.value = null;
    undoTimer = null;
  }, 8_000);
}

async function hideBuiltin(template: TeamRoleTemplate): Promise<void> {
  if (!template.builtin || template.id === "free" || submitting.value) return;
  templateActionError.value = "";
  const wasSelected = selectedRoleId.value === template.id;
  const next = new Set(hiddenIds.value);
  next.add(template.id);
  hiddenIds.value = next;
  writeHiddenTemplateIds([...next]);
  if (wasSelected) {
    const fallback = visibleBuiltins.value[0]?.id ?? "free";
    applySelectedRole(fallback);
  }
  showUndoToast({
    kind: "hide",
    message: zh.value ? `已隐藏「${template.name}」` : `Hidden “${template.name}”`,
    hiddenId: template.id,
    wasSelected,
  });
  focusChipOrAdd(selectedRoleId.value);
}

function restoreBuiltins(): void {
  templateActionError.value = "";
  hiddenIds.value = new Set();
  writeHiddenTemplateIds([]);
  undoToast.value = null;
  if (undoTimer) {
    clearTimeout(undoTimer);
    undoTimer = null;
  }
  if (!orderedChips.value.some((chip) => chip.id === selectedRoleId.value)) applySelectedRole(visibleBuiltins.value[0]?.id ?? "free");
  focusChipOrAdd(selectedRoleId.value);
}

async function deleteCustom(template: TeamRoleTemplate): Promise<void> {
  if (!props.scope || template.builtin || submitting.value) return;
  templateActionError.value = "";
  const snapshot = { ...template };
  try {
    const result = await removeTeamTemplate(props.store, {
      instanceId: props.scope.instanceId,
      kind: "role",
      id: template.id,
    });
    if (disposed) return;
    if (result?.removed === false) {
      const missing = new Error(zh.value ? "角色模板已不存在。" : "This role template no longer exists.");
      (missing as Error & { code?: string }).code = "team-role-template-not-found";
      throw missing;
    }
    serverTemplates.value = serverTemplates.value.filter((entry) => entry.id !== template.id);
    if (selectedRoleId.value === template.id) {
      const fallback = visibleBuiltins.value[0]?.id ?? "free";
      applySelectedRole(fallback);
    }
    showUndoToast({
      kind: "delete",
      message: zh.value ? `已删除「${snapshot.name}」` : `Deleted “${snapshot.name}”`,
      template: snapshot,
    });
    focusChipOrAdd(selectedRoleId.value);
  } catch (cause) {
    if (disposed) return;
    templateActionError.value = teamRoleErrorText(cause, localeCode.value, tr("deleteFailed"));
    focusChipOrAdd(selectedRoleId.value);
  }
}

async function undoAction(): Promise<void> {
  const toast = undoToast.value;
  if (!toast) return;
  undoToast.value = null;
  if (undoTimer) {
    clearTimeout(undoTimer);
    undoTimer = null;
  }
  templateActionError.value = "";
  if (toast.kind === "hide") {
    const next = new Set(hiddenIds.value);
    if (toast.hiddenId) next.delete(toast.hiddenId);
    else next.clear();
    hiddenIds.value = next;
    writeHiddenTemplateIds([...next]);
    if (toast.wasSelected && toast.hiddenId && !editorOpen.value) {
      selectedRoleId.value = toast.hiddenId;
      persistDraft();
    }
    focusChipOrAdd(selectedRoleId.value);
    return;
  }
  const snapshot = toast.template;
  if (!snapshot || !props.scope) return;
  try {
    const result = await mutateTeamTemplate(props.store, {
      instanceId: props.scope.instanceId,
      kind: "role",
      name: snapshot.name,
      description: snapshot.description,
      prompt: snapshot.prompt,
      readOnly: snapshot.readOnly,
    });
    if (disposed) return;
    const saved = upsertReturnedTemplate(result);
    if (!saved) throw missingTemplateResponse();
    appendTemplate(saved);
    selectedRoleId.value = saved.id;
    persistDraft();
    focusChipOrAdd(saved.id);
  } catch (cause) {
    if (disposed) return;
    templateActionError.value = teamRoleErrorText(cause, localeCode.value, tr("restoreFailed"));
    focusChipOrAdd(selectedRoleId.value);
  }
}

async function loadWorkspaces(): Promise<void> {
  if (!props.scope) return;
  const scope = props.scope;
  const target = targetInstanceId.value || scope.instanceId;
  const remote = target !== scope.instanceId;
  const epoch = ++workspaceEpoch;
  loadingWorkspaces.value = true;
  if (remote) {
    remoteWorkspacesLoading.value = true;
    remoteWorkspacesError.value = "";
    restoredWorkspaceMissing.value = false;
    remoteWorkspaces.value = [];
    remoteWorkspaceId.value = "";
  } else {
    remoteWorkspacesLoading.value = false;
    remoteWorkspacesError.value = "";
    remoteWorkspaces.value = [];
    remoteWorkspaceId.value = "";
  }
  try {
    if (remote) {
      const choice = machineChoices.value.find((entry) => entry.instanceId === target);
      if (!multiMachineEnabled.value || !choice || choice.disabled) {
        remoteWorkspaces.value = [];
        remoteWorkspaceId.value = "";
        remoteWorkspacesError.value = "";
        return;
      }
    }
    if (typeof props.store.loadInstanceWorkspaces === "function") {
      const workspaces = await props.store.loadInstanceWorkspaces(
        scope.instanceId,
        remote
          ? target
          : (typeof props.store.executionInstanceIdFor === "function"
            ? props.store.executionInstanceIdFor(scope)
            : scope.instanceId),
      );
      if (disposed || epoch !== workspaceEpoch || (targetInstanceId.value || scope.instanceId) !== target) return;
      if (remote) {
        const list = (workspaces ?? []).filter((workspace) => workspace && typeof workspace.id === "string" && workspace.kind !== "dedicated");
        remoteWorkspaces.value = list;
        if (pendingDraftWorkspaceId) {
          if (list.some((workspace) => workspace.id === pendingDraftWorkspaceId)) {
            const restoredId = pendingDraftWorkspaceId;
            pendingDraftWorkspaceId = "";
            restoredWorkspaceMissing.value = false;
            remoteWorkspaceId.value = restoredId;
          } else {
            remoteWorkspaceId.value = "";
            restoredWorkspaceMissing.value = true;
          }
        } else {
          remoteWorkspaceId.value = resolveRemoteWorkspaceSelection(list, {
            id: leadWorkspaceId.value,
            name: leadWorkspaceId.value ? leadWorkspaceName.value : "",
          });
        }
      } else {
        const map: Record<string, string> = {};
        for (const workspace of workspaces ?? []) {
          if (workspace && typeof workspace.id === "string") map[workspace.id] = workspace.name || workspace.id;
        }
        workspaceNames.value = map;
      }
    }
  } catch (cause) {
    if (disposed || epoch !== workspaceEpoch) return;
    if (remote) {
      remoteWorkspaces.value = [];
      remoteWorkspaceId.value = "";
      restoredWorkspaceMissing.value = false;
      remoteWorkspacesError.value = teamRoleErrorText(cause, localeCode.value, tr("remote.workspaceLoadFailed"));
    }
    // Local workspace display is informational; the lead thread still owns the real workspace.
  } finally {
    if (!disposed && epoch === workspaceEpoch) {
      loadingWorkspaces.value = false;
      if (remote) remoteWorkspacesLoading.value = false;
    }
  }
}

async function loadModelsFor(agentName: string): Promise<void> {
  if (!props.scope || !agentName.trim()) {
    modelOptions.value = [];
    effortOptions.value = [];
    return;
  }
  const scope = props.scope;
  const target = targetInstanceId.value || scope.instanceId;
  const remote = target !== scope.instanceId;
  if (remote && !remoteWorkspaceId.value) {
    modelOptions.value = [];
    effortOptions.value = [];
    loadingModels.value = false;
    return;
  }
  const epoch = ++modelEpoch;
  const instanceId = scope.instanceId;
  const executionId = remote
    ? target
    : (typeof props.store.executionInstanceIdFor === "function"
      ? props.store.executionInstanceIdFor(scope)
      : instanceId);
  const workspace = remote ? remoteWorkspaceId.value : leadWorkspaceId.value;
  loadingModels.value = true;
  try {
    const cachedModels = typeof props.store.cachedModelsFor === "function"
      ? props.store.cachedModelsFor(executionId, agentName, workspace || undefined)
      : undefined;
    if (cachedModels?.length) modelOptions.value = cachedModels;
    else if (remote) modelOptions.value = [];
    const cachedCap = typeof props.store.cachedCapabilitiesFor === "function"
      ? props.store.cachedCapabilitiesFor(executionId, agentName, workspace || undefined)
      : undefined;
    if (cachedCap) {
      const cachedEfforts = extractEffortOptions(cachedCap.efforts);
      if (cachedEfforts.length) effortOptions.value = cachedEfforts;
    }
    if (workspace && typeof props.store.loadExecutionModels === "function") {
      const models = await props.store.loadExecutionModels(instanceId, executionId, agentName, workspace);
      if (disposed || epoch !== modelEpoch) return;
      modelOptions.value = models ?? [];
    }
    if (workspace && typeof props.store.loadExecutionCapabilities === "function") {
      try {
        const capabilities = await props.store.loadExecutionCapabilities(instanceId, executionId, agentName, workspace);
        if (disposed || epoch !== modelEpoch) return;
        effortOptions.value = extractEffortOptions(capabilities?.efforts);
      } catch {
        // Model/effort hints are optional and must never block creation.
      }
    }
  } catch {
    // Keep cached hints; runtime probing never blocks creating a Worker.
  } finally {
    if (!disposed && epoch === modelEpoch) loadingModels.value = false;
  }
}

async function loadAgents(): Promise<void> {
  if (!props.scope) return;
  const scope = props.scope;
  const target = targetInstanceId.value || scope.instanceId;
  const remote = target !== scope.instanceId;
  const roleId = selectedRoleId.value;
  const rolePrefs = readPrefsForTarget(roleId, target);
  const epoch = ++agentEpoch;
  loadingAgents.value = true;
  remoteAgentsError.value = "";
  if (remote) {
    // Never present the previous/local machine's roster as the remote roster.
    agentOptions.value = [];
    modelOptions.value = [];
    effortOptions.value = [];
  }
  try {
    if (remote) {
      const choice = machineChoices.value.find((entry) => entry.instanceId === target);
      if (!multiMachineEnabled.value || !choice || choice.disabled) {
        agentOptions.value = [];
        modelOptions.value = [];
        effortOptions.value = [];
        remoteAgentsError.value = "";
        agentInitSuppress = false;
        return;
      }
    }
    const agents = typeof props.store.loadRemoteAgents === "function"
      ? await props.store.loadRemoteAgents(target)
      : [];
    if (disposed || epoch !== agentEpoch || (targetInstanceId.value || scope.instanceId) !== target) return;
    agentOptions.value = (agents ?? []) as AgentOption[];
    const names = new Set(agentOptions.value.map((entry) => entry.name));
    const activePrefs = selectedRoleId.value === roleId
      ? rolePrefs
      : readPrefsForTarget(selectedRoleId.value, target);
    const previousAgent = agent.value;
    if (!agent.value.trim() || (names.size > 0 && !names.has(agent.value))) {
      const remembered = activePrefs.agent?.trim() ?? "";
      const firstConfigured = agentOptions.value.find((entry) => entry.configured === true)?.name;
      agentInitSuppress = true;
      agent.value = remembered && names.has(remembered)
        ? remembered
        : firstConfigured ?? agentOptions.value[0]?.name ?? "";
      void nextTick(() => { agentInitSuppress = false; });
    }
    const useMemory = !initializedDraft || targetSwitchApplying;
    const draftAgentChanged = Boolean(initializedDraft) && previousAgent !== agent.value;
    if ((useMemory || (remote && draftAgentChanged)) && previousAgent !== agent.value) {
      model.value = "";
      effort.value = "";
    }
    await loadModelsFor(agent.value);
    if (disposed || epoch !== agentEpoch) return;
    if (useMemory) {
      if (!model.value && activePrefs.model && (!activePrefs.agent || activePrefs.agent === agent.value)) model.value = activePrefs.model;
      if (!effort.value && activePrefs.effort && (!activePrefs.agent || activePrefs.agent === agent.value)) effort.value = activePrefs.effort;
    }
  } catch (cause) {
    if (!disposed && epoch === agentEpoch) {
      agentOptions.value = [];
      agentInitSuppress = false;
      if (remote) {
        remoteAgentsError.value = teamRoleErrorText(cause, localeCode.value, tr("remote.agentsLoadFailed"));
      }
    }
  } finally {
    if (!disposed && epoch === agentEpoch) {
      loadingAgents.value = false;
      if (targetSwitchApplying) targetSwitchApplying = false;
    }
  }
}

watch(agent, (value, previous) => {
  if (agentInitSuppress || value === previous) return;
  model.value = "";
  effort.value = "";
  modelOptions.value = [];
  effortOptions.value = [];
  void loadModelsFor(value);
  persistDraft();
});

watch(task, persistDraft);
watch(labelInput, () => {
  labelError.value = "";
  persistDraft();
});
watch(permissionMode, persistDraft);
watch(model, persistDraft);
watch(effort, persistDraft);
watch(advancedOpen, persistDraft);

watch(() => props.members.map((member) => member.label).join("\u0000"), () => {
  labelError.value = "";
});

function clearTargetLists(): void {
  agentOptions.value = [];
  modelOptions.value = [];
  effortOptions.value = [];
  remoteWorkspaces.value = [];
  remoteWorkspaceId.value = "";
  remoteWorkspacesError.value = "";
  remoteAgentsError.value = "";
  loadingAgents.value = false;
  loadingModels.value = false;
  remoteWorkspacesLoading.value = false;
}

function resetTargetState(next: string): void {
  if (!props.scope) return;
  if (next !== hydratingDraftTarget) {
    pendingDraftWorkspaceId = "";
    restoredWorkspaceMissing.value = false;
  }
  roleMemoryEpoch += 1;
  modelEpoch += 1;
  agentEpoch += 1;
  workspaceEpoch += 1;
  const prefs = readPrefsForTarget(selectedRoleId.value, next);
  agentInitSuppress = true;
  clearTargetLists();
  loadingWorkspaces.value = false;
  agent.value = "";
  model.value = "";
  effort.value = "";
  permissionMode.value = prefs.permissionMode ?? "default";
  permissionError.value = "";
  error.value = "";
  labelError.value = "";
  void nextTick(() => { agentInitSuppress = false; });
  targetSwitchApplying = true;
  if (next !== leadInstanceId.value) advancedOpen.value = true;
  persistDraft();
  const choice = machineChoices.value.find((entry) => entry.instanceId === next);
  if (next !== leadInstanceId.value && choice?.disabled) {
    targetSwitchApplying = false;
    return;
  }
  void (async () => {
    await Promise.allSettled([loadWorkspaces(), loadAgents()]);
    if (disposed) return;
    if (targetInstanceId.value === next) targetSwitchApplying = false;
  })();
}

async function loadHydratedDraftTarget(): Promise<void> {
  if (!props.scope) return;
  const target = targetInstanceId.value || leadInstanceId.value;
  if (target !== leadInstanceId.value) {
    if (!multiMachineEnabled.value) return;
    const choice = machineChoices.value.find((entry) => entry.instanceId === target);
    if (!choice || choice.disabled) return;
  }
  await Promise.allSettled([loadWorkspaces(), loadAgents()]);
}

const remotePluginOn = computed(() => isPluginCapabilityEnabled(
  props.store.pluginRegistryFor(leadInstanceId.value),
  PLUGIN_ID.remote,
));

// Turning the remote block off is a decision, not a network blip: the machine
// picker is gone for good until the block comes back, so a draft that pointed
// at another machine returns to the machine you are looking at. The task, label
// and role survive, because silently dropping typed text would be the worse
// surprise. An *offline* machine is a different story and keeps its target: the
// person still means to run there, so creation stays blocked until it returns.
watch(remotePluginOn, (enabled) => {
  if (enabled || !props.scope || !isRemoteTarget.value) return;
  const preservedAgent = agent.value;
  const preservedModel = model.value;
  const preservedEffort = effort.value;
  hydratingDraftTarget = "";
  pendingDraftWorkspaceId = "";
  restoredWorkspaceMissing.value = false;
  targetSwitchApplying = false;
  roleMemoryEpoch += 1;
  modelEpoch += 1;
  agentEpoch += 1;
  workspaceEpoch += 1;
  clearTargetLists();
  loadingWorkspaces.value = false;
  targetInstanceId.value = leadInstanceId.value;
  skipTargetResetFor = leadInstanceId.value;
  agentInitSuppress = true;
  agent.value = preservedAgent;
  model.value = "";
  effort.value = "";
  persistDraft();
  void nextTick(() => {
    agentInitSuppress = false;
    if (!props.scope) return;
    skipTargetResetFor = "";
    void (async () => {
      await Promise.allSettled([loadWorkspaces(), loadAgents()]);
      if (disposed) return;
      // Model and effort memory only survive with the agent they were chosen
      // for; a stale pick from the other machine would be a lie, not a favour.
      if (agent.value === preservedAgent) {
        if (!model.value && preservedModel) model.value = preservedModel;
        if (!effort.value && preservedEffort) effort.value = preservedEffort;
      }
    })();
  });
});

watch(multiMachineEnabled, (enabled, previous) => {
  if (!props.scope) return;
  if (!enabled) {
    // Disabling the block is handled above; only a shrinking machine list
    // reaches this branch, and it deliberately keeps the remote target.
    if (!remotePluginOn.value) return;
    if (isRemoteTarget.value) {
      const hydratingSelectedTarget = Boolean(hydratingDraftTarget && hydratingDraftTarget === targetInstanceId.value);
      const preservedDraftWorkspace = hydratingSelectedTarget ? remoteWorkspaceId.value : "";
      roleMemoryEpoch += 1;
      modelEpoch += 1;
      agentEpoch += 1;
      workspaceEpoch += 1;
      targetSwitchApplying = false;
      clearTargetLists();
      loadingWorkspaces.value = false;
      restoredWorkspaceMissing.value = false;
      if (hydratingSelectedTarget) {
        if (preservedDraftWorkspace) pendingDraftWorkspaceId = preservedDraftWorkspace;
        return;
      }
      agentInitSuppress = true;
      agent.value = "";
      model.value = "";
      effort.value = "";
      void nextTick(() => { agentInitSuppress = false; });
    }
    return;
  }
  if (previous === false && isRemoteTarget.value) {
    if (initialDraftHydrationInProgress) return;
    if (hydratingDraftTarget && hydratingDraftTarget === targetInstanceId.value) {
      void loadHydratedDraftTarget();
      return;
    }
    resetTargetState(targetInstanceId.value || leadInstanceId.value);
  }
});

watch(() => props.scope?.instanceId, (next, previous) => {
  if (!next || next === previous) return;
  if (targetInstanceId.value !== next) targetInstanceId.value = next;
});

watch(targetInstanceId, (next, previous) => {
  if (!props.scope || next === previous) return;
  if (skipTargetResetFor && skipTargetResetFor === next) {
    skipTargetResetFor = "";
    return;
  }
  if (next !== hydratingDraftTarget) {
    hydratingDraftTarget = "";
    pendingDraftWorkspaceId = "";
    restoredWorkspaceMissing.value = false;
  }
  resetTargetState(next);
});

watch(selectedMachineReady, (ready, previous) => {
  if (!ready || previous !== false || !props.scope || !isRemoteTarget.value) return;
  if (hydratingDraftTarget && hydratingDraftTarget === targetInstanceId.value) {
    void loadHydratedDraftTarget();
    return;
  }
  void Promise.allSettled([loadWorkspaces(), loadAgents()]);
});

watch(remoteWorkspaceId, (value, previous) => {
  if (value === previous) return;
  if (value && pendingDraftWorkspaceId && value !== pendingDraftWorkspaceId) {
    pendingDraftWorkspaceId = "";
    restoredWorkspaceMissing.value = false;
  } else if (value && restoredWorkspaceMissing.value) {
    restoredWorkspaceMissing.value = false;
  }
  if (isRemoteTarget.value) {
    modelOptions.value = [];
    effortOptions.value = [];
    void loadModelsFor(agent.value);
  }
  persistDraft();
});

function retryRemoteWorkspaces(): void {
  if (!props.scope || remoteWorkspacesLoading.value) return;
  void loadWorkspaces();
}

function retryRemoteAgents(): void {
  if (!props.scope || loadingAgents.value) return;
  void loadAgents();
}

function onScrimClick(): void {
  requestClose();
}

function requestClose(): void {
  if (submitting.value || editorSaving.value) return;
  if (editorOpen.value) {
    closeEditor();
    return;
  }
  persistDraft();
  const order = [selectedRoleId.value, ...orderedChips.value.map((chip) => chip.id).filter((id) => id !== selectedRoleId.value)];
  chipOrder.value = order;
  writeTeamWorkerPrefs({ order });
  emit("close");
}

function reorderOnClose(): void {
  persistDraft();
  const order = [selectedRoleId.value, ...orderedChips.value.map((chip) => chip.id).filter((id) => id !== selectedRoleId.value)];
  chipOrder.value = order;
  writeTeamWorkerPrefs({ order });
}

async function applyPermissionMode(target: ThreadScope, resultThread: Thread | undefined): Promise<boolean> {
  if (selectedReadOnly.value || !permissionExplicit.value || permissionMode.value === "auto" || !target.threadId) return true;
  if (typeof props.store.updateThread !== "function") return true;
  try {
    let existing = resultThread ?? props.store.pane(target)?.thread ?? null;
    if (!existing && typeof props.store.loadThread === "function") {
      try {
        existing = await props.store.loadThread(target);
      } catch {
        existing = null;
      }
    }
    const currentSettings = existing?.settings && typeof existing.settings === "object" && !Array.isArray(existing.settings)
      ? existing.settings
      : {};
    await props.store.updateThread(target, {
      settings: { ...currentSettings, permissionMode: permissionMode.value } as ThreadUpdateDraft["settings"],
      ...(typeof existing?.revision === "number" ? { expectedRevision: existing.revision } : {}),
    });
    return true;
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    permissionError.value = zh.value
      ? `Worker 已创建，但权限模式未能保存：${message}`
      : `The Worker was created, but its permission mode could not be saved: ${message}`;
    return false;
  }
}

async function submit(): Promise<void> {
  if (!props.scope || submitting.value || editorSaving.value) return;
  if (editorOpen.value) {
    editorError.value = tr("finishEditorFirst");
    return;
  }
  error.value = "";
  labelError.value = "";
  permissionError.value = "";
  if (isRemoteTarget.value) {
    if (!multiMachineEnabled.value) {
      error.value = zh.value ? "目标机器不可用，无法创建远端 Worker。" : "The target machine is unavailable; the remote Worker cannot be created.";
      return;
    }
    if (selectedMachineBlockedReason.value) {
      error.value = selectedMachineBlockedReason.value;
      return;
    }
    if (remoteAgentsError.value) {
      error.value = remoteAgentsError.value;
      return;
    }
    if (remoteWorkspacesError.value) {
      error.value = remoteWorkspacesError.value;
      return;
    }
    if (remoteWorkspaceEmpty.value) {
      error.value = tr("remote.noWorkspace");
      return;
    }
    if (restoredWorkspaceMissing.value) {
      error.value = tr("remote.workspaceMissing");
      advancedOpen.value = true;
      return;
    }
    if (!selectedRemoteWorkspace.value) {
      error.value = tr("remote.workspaceChoose");
      advancedOpen.value = true;
      return;
    }
  }
  if (!isFree.value) {
    const exists = allTemplates.value.some((template) => template.id === selectedRoleId.value);
    if (!exists) {
      error.value = zh.value ? "所选角色模板已不存在，请重新选择。" : "The selected role template no longer exists. Pick another one.";
      return;
    }
  }
  const typedLabel = labelInput.value.trim();
  if (typedLabel) {
    const clash = props.members.some((member) => member.label.trim().toLocaleLowerCase() === typedLabel.toLocaleLowerCase());
    if (clash) {
      labelError.value = zh.value ? "已有同名的团队成员。" : "A team member with this name already exists.";
      advancedOpen.value = true;
      return;
    }
  }
  const label = effectiveLabel.value.trim();
  if (!label) {
    labelError.value = zh.value ? "成员名称不能为空。" : "Member name cannot be empty.";
    advancedOpen.value = true;
    return;
  }
  const template = selectedTemplate.value;
  const roleFields = isFree.value
    ? {}
    : {
        roleTemplateId: template.id,
        roleName: template.name,
        rolePrompt: template.prompt,
        readOnly: template.readOnly,
      };
  const trimmedAgent = agent.value.trim();
  const trimmedModel = model.value.trim();
  const trimmedEffort = effort.value.trim();
  const remoteFields = isRemoteTarget.value
    ? {
        memberInstanceId: targetInstanceId.value,
        workspaceId: remoteWorkspaceId.value,
      }
    : {};
  const basePayload = {
    instanceId: props.scope.instanceId,
    leadThreadId: props.scope.threadId,
    ...remoteFields,
    label,
    ...(trimmedAgent ? { agent: trimmedAgent } : {}),
    ...(trimmedModel ? { model: trimmedModel } : {}),
    ...(trimmedEffort ? { effort: trimmedEffort } : {}),
    ...roleFields,
  };
  const payloadKey = JSON.stringify(basePayload);
  if (!attemptRequestId || attemptPayloadKey !== payloadKey) {
    attemptRequestId = randomUuid();
    attemptPayloadKey = payloadKey;
  }
  const requestId = attemptRequestId;
  submitting.value = true;
  try {
    const result = await createTeamMember(props.store, { ...basePayload, requestId });
    if (disposed) return;
    const member = result.member;
    const targetInstance = member.memberInstanceId?.trim()
      || (isRemoteTarget.value ? targetInstanceId.value : "")
      || member.instanceId
      || props.scope.instanceId;
    const target = {
      instanceId: targetInstance,
      threadId: member.memberThreadId || result.thread?.id || "",
    };
    const permissionApplied = target.threadId ? await applyPermissionMode(target, result.thread) : true;
    if (disposed) return;
    const initialTask = task.value.trim();
    let initialTaskSent = false;
    let initialTaskFailed = false;
    let initialTaskError = "";
    if (initialTask) {
      try {
        if (!target.threadId) throw new Error("Missing member thread");
        await props.store.send(target, { text: initialTask });
        if (disposed) return;
        initialTaskSent = true;
      } catch (cause) {
        if (disposed) return;
        initialTaskFailed = true;
        initialTaskError = cause instanceof Error ? cause.message : String(cause);
      }
    }
    completedSuccessfully = true;
    reorderOnClose();
    const rememberedPermission = !selectedReadOnly.value && permissionApplied
      && permissionExplicit.value && permissionMode.value !== "auto"
      ? permissionMode.value
      : undefined;
    rememberSuccessfulWorker({
      roleId: selectedRoleId.value,
      order: chipOrder.value,
      agent: agent.value.trim(),
      model: model.value.trim(),
      effort: effort.value.trim(),
      instanceId: targetInstanceId.value || props.scope.instanceId,
      legacy: !isRemoteTarget.value,
      ...(rememberedPermission ? { permissionMode: rememberedPermission } : {}),
    });
    clearTeamWorkerDraft(scopeKeyValue.value);
    undoToast.value = null;
    if (undoTimer) {
      clearTimeout(undoTimer);
      undoTimer = null;
    }
    submitting.value = false;
    emit("created", {
      member,
      thread: result.thread,
      initialTaskSent,
      initialTaskFailed,
      ...(initialTaskError ? { initialTaskError } : {}),
      ...(initialTaskFailed ? { restoredTask: initialTask } : {}),
      ...(permissionError.value ? { permissionUpdateError: permissionError.value } : {}),
    });
  } catch (cause) {
    if (disposed) return;
    error.value = teamRoleErrorText(cause, localeCode.value, zh.value ? "创建 Worker 失败。" : "Could not create the Worker.");
    submitting.value = false;
  }
}

function onDocumentKeydown(event: KeyboardEvent): void {
  if (event.key !== "Escape" || event.defaultPrevented) return;
  if (submitting.value) {
    event.preventDefault();
    return;
  }
  if (editorOpen.value) {
    event.preventDefault();
    closeEditor();
    return;
  }
  event.preventDefault();
  requestClose();
}

onMounted(async () => {
  const prefs = readTeamWorkerPrefs();
  initializedDraft = props.scope ? readTeamWorkerDraft(scopeKeyValue.value) : null;
  agentInitSuppress = true;
  if (initializedDraft) {
    selectedRoleId.value = initializedDraft.roleId ?? "developer";
    task.value = initializedDraft.task ?? "";
    labelInput.value = initializedDraft.label ?? "";
    agent.value = initializedDraft.agent ?? "";
    model.value = initializedDraft.model ?? "";
    effort.value = initializedDraft.effort ?? "";
    permissionMode.value = initializedDraft.permissionMode ?? "auto";
    permissionExplicit.value = Boolean(initializedDraft.permissionMode);
    advancedOpen.value = initializedDraft.advancedOpen === true;
    const draftTarget = (initializedDraft.targetInstanceId ?? "").trim();
    if (draftTarget && draftTarget !== leadInstanceId.value) {
      hydratingDraftTarget = draftTarget;
      pendingDraftWorkspaceId = (initializedDraft.remoteWorkspaceId ?? "").trim();
      restoredWorkspaceMissing.value = false;
      advancedOpen.value = true;
      if (targetInstanceId.value !== draftTarget) {
        skipTargetResetFor = draftTarget;
        targetInstanceId.value = draftTarget;
      }
    }
  } else {
    const remembered = prefs.lastRoleId ?? "developer";
    const hidden = new Set(hiddenIds.value);
    const firstVisible = visibleBuiltins.value[0]?.id ?? "free";
    const initial = remembered === "free"
      ? "free"
      : isBuiltinId(remembered)
        ? (hidden.has(remembered) ? firstVisible : remembered)
        : remembered;
    selectedRoleId.value = initial;
    const rolePrefs = readPrefsForTarget(initial);
    task.value = defaultTaskForRole(initial, localeCode.value);
    labelInput.value = "";
    agent.value = rolePrefs.agent ?? "";
    model.value = rolePrefs.model ?? "";
    effort.value = rolePrefs.effort ?? "";
    permissionMode.value = rolePrefs.permissionMode ?? "auto";
    permissionExplicit.value = Boolean(rolePrefs.permissionMode);
    advancedOpen.value = false;
  }
  // If a restored custom/remembered role is missing once templates land, fall back.
  initialized.value = true;
  persistDraft();
  void nextTick(() => {
    if (!disposed) agentInitSuppress = false;
  });
  document.addEventListener("keydown", onDocumentKeydown);
  window.addEventListener("keydown", onDocumentKeydown);
  const hostReady = (async () => {
    try {
      await props.store.ensureHostMode?.();
    } catch {
      // Host mode stays unconfirmed; device UI remains hidden.
    }
    if (disposed || props.store.isConfirmedRelay?.() !== true) return;
    if (typeof props.store.loadRemoteInstances === "function") {
      try {
        await props.store.loadRemoteInstances(true);
      } catch {
        // A failed discovery leaves single-machine mode; creation still works locally.
      }
    }
  })();
  const hydratingRemoteDraft = Boolean(hydratingDraftTarget);
  if (!hydratingRemoteDraft) void hostReady;
  if (isMobile.value) {
    // The modal layer still traps focus but must never open the keyboard on arrival.
    void nextTick(() => {
      if (document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement) {
        closeRef.value?.focus({ preventScroll: true });
      }
    });
  }
  if (hydratingRemoteDraft) {
    initialDraftHydrationInProgress = true;
    await hostReady;
    initialDraftHydrationInProgress = false;
    if (disposed) return;
    await Promise.all([refreshTemplates(), loadHydratedDraftTarget()]);
  } else {
    await Promise.all([refreshTemplates(), loadWorkspaces(), loadAgents()]);
  }
  if (!disposed) {
    // A remembered/deleted role may only be known after the template list arrives.
    if (!orderedChips.value.some((chip) => chip.id === selectedRoleId.value)) {
      const fallback = visibleBuiltins.value[0]?.id ?? "free";
      applySelectedRole(fallback, { replaceTask: !initializedDraft });
    }
    if (initializedDraft) initializedDraft = null;
    persistDraft();
  }
});

useModalA11y(dialogEl, requestClose, {
  restoreFocus: props.restoreFocus,
  initialFocus: () => (
    isMobile.value
      ? closeRef.value ?? dialogEl.value
      : taskRef.value ?? dialogEl.value
  ),
  onEscape: () => {
    if (submitting.value) return true;
    if (editorOpen.value) {
      closeEditor();
      return true;
    }
    requestClose();
    return true;
  },
});

onBeforeUnmount(() => {
  persistDraft();
  disposed = true;
  templateEpoch += 1;
  modelEpoch += 1;
  agentEpoch += 1;
  document.removeEventListener("keydown", onDocumentKeydown);
  window.removeEventListener("keydown", onDocumentKeydown);
  if (undoTimer) {
    clearTimeout(undoTimer);
    undoTimer = null;
  }
});
</script>

<template>
  <Teleport to="body">
    <div class="nw-layer" data-test="new-worker-layer">
      <div class="nw-scrim" @click="onScrimClick" />
      <section
        ref="dialogEl"
        class="nw-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-worker-title"
        data-test="new-worker-panel"
        :aria-busy="submitting || (isRemoteTarget && (loadingAgents || remoteWorkspacesLoading || loadingModels)) ? 'true' : undefined"
        tabindex="-1"
      >
        <header class="nw-header">
          <div class="nw-heading">
            <span class="nw-eyebrow">{{ tr("eyebrow") }}</span>
            <h2 id="new-worker-title" data-test="new-worker-title">{{ dialogTitle }}</h2>
          </div>
          <button
            ref="closeRef"
            type="button"
            class="nw-icon-button"
            data-test="new-worker-close"
            :aria-label="tr('close')"
            :title="tr('close')"
            :disabled="submitting || editorSaving"
            @click="requestClose"
          ><X :size="18" aria-hidden="true" /></button>
        </header>

        <div class="nw-body thin-scroll">
          <template v-if="editorOpen">
            <div class="nw-editor" data-test="new-worker-template-editor">
              <div class="nw-editor-head">
                <strong>{{ editingId ? tr("editTemplateTitle") : tr("newTemplateTitle") }}</strong>
                <span class="nw-muted">{{ tr("editorHint") }}</span>
              </div>
              <label class="nw-field">
                <span>{{ tr("templateName") }}</span>
                <input
                  ref="editorNameRef"
                  v-model="editorName"
                  type="text"
                  data-test="new-worker-template-name"
                  :placeholder="tr('templateNamePlaceholder')"
                  maxlength="100"
                  :disabled="editorSaving"
                />
              </label>
              <label class="nw-field">
                <span>{{ tr("templateDescription") }}</span>
                <textarea
                  v-model="editorDescription"
                  data-test="new-worker-template-description"
                  rows="2"
                  maxlength="500"
                  :placeholder="tr('templateDescriptionPlaceholder')"
                  :disabled="editorSaving"
                />
              </label>
              <label class="nw-field">
                <span>{{ tr("templatePrompt") }}</span>
                <textarea
                  v-model="editorPrompt"
                  data-test="new-worker-template-prompt"
                  rows="4"
                  maxlength="8000"
                  :placeholder="tr('templatePromptPlaceholder')"
                  :disabled="editorSaving"
                />
              </label>
              <label class="nw-check">
                <input
                  v-model="editorReadOnly"
                  type="checkbox"
                  data-test="new-worker-template-readonly"
                  :disabled="editorSaving"
                />
                <span>{{ tr("templateReadOnly") }}</span>
              </label>
              <p v-if="editorError" class="nw-error" role="alert" data-test="new-worker-template-error">{{ editorError }}</p>
              <div class="nw-editor-actions">
                <button
                  type="button"
                  class="nw-button is-secondary"
                  data-test="new-worker-template-cancel"
                  :disabled="editorSaving"
                  @click="closeEditor"
                >{{ tr("cancel") }}</button>
                <button
                  type="button"
                  class="nw-button is-primary"
                  data-test="new-worker-template-save"
                  :disabled="editorSaving"
                  :aria-busy="editorSaving ? 'true' : undefined"
                  @click="saveTemplate"
                >{{ editorSaving ? tr("saving") : tr("saveTemplate") }}</button>
              </div>
            </div>
          </template>

          <template v-else>
            <section class="nw-section" aria-labelledby="nw-role-label">
              <div class="nw-section-head">
                <span id="nw-role-label" class="nw-label">{{ tr("roleLabel") }}</span>
                <span v-if="hiddenCount > 0" class="nw-restore-wrap">
                  <button
                    type="button"
                    class="nw-link"
                    data-test="new-worker-restore-builtins"
                    :disabled="submitting"
                    @click="restoreBuiltins"
                  >{{ tr("restoreBuiltins", { count: hiddenCount }) }}</button>
                </span>
              </div>
              <div class="nw-chips" role="radiogroup" :aria-label="tr('roleLabel')" data-test="new-worker-template-chips">
                <button
                  v-for="(chip, index) in orderedChips"
                  :key="chip.id"
                  :ref="(el) => setChipRef(chip.id, el)"
                  type="button"
                  role="radio"
                  class="nw-chip"
                  :class="{ 'is-selected': selectedRoleId === chip.id, 'is-free': chip.id === 'free' }"
                  :data-test="`new-worker-template-chip-${chip.id}`"
                  :aria-checked="selectedRoleId === chip.id ? 'true' : 'false'"
                  :tabindex="selectedRoleId === chip.id ? 0 : -1"
                  :disabled="submitting"
                  @click="selectChip(chip.id)"
                  @keydown="onChipKeydown($event, chip.id, index)"
                >
                  <Lock v-if="chip.id === 'free' ? false : chip.readOnly" :size="12" aria-hidden="true" />
                  <span>{{ chip.id === 'free' ? tr('free') : chip.name }}</span>
                </button>
                <button
                  type="button"
                  class="nw-chip nw-chip-add"
                  data-test="new-worker-template-add"
                  :aria-label="tr('addTemplate')"
                  :title="atTemplateLimit ? tr('templateLimit') : tr('addTemplate')"
                  :disabled="submitting || atTemplateLimit"
                  @click="openCreateEditor"
                ><Plus :size="15" aria-hidden="true" /></button>
              </div>
              <p v-if="atTemplateLimit" class="nw-note" data-test="new-worker-template-limit">{{ tr("templateLimit") }}</p>
              <p v-if="templatesError" class="nw-note is-error" role="status">{{ templatesError }}</p>

              <div class="nw-role-detail" data-test="new-worker-role-detail">
                <p class="nw-role-description" data-test="new-worker-role-description">{{ selectedTemplate.description }}</p>
                <p v-if="selectedReadOnly" class="nw-readonly-note">
                  <Lock :size="13" aria-hidden="true" />
                  <span>{{ tr("readOnlyRoleHint") }}</span>
                </p>
                <div v-if="selectedBuiltin && !isFree" class="nw-role-actions">
                  <button
                    type="button"
                    class="nw-link nw-link-button"
                    data-test="new-worker-template-copy"
                    :disabled="submitting || atTemplateLimit"
                    :title="atTemplateLimit ? tr('templateLimit') : tr('copyTemplate')"
                    @click="openCopyEditor(selectedTemplate)"
                  ><Copy :size="13" aria-hidden="true" /> {{ tr("copyTemplate") }}</button>
                  <button
                    type="button"
                    class="nw-link nw-link-button"
                    data-test="new-worker-template-hide"
                    :disabled="submitting"
                    @click="hideBuiltin(selectedTemplate)"
                  >{{ tr("hideTemplate") }}</button>
                </div>
                <div v-else-if="selectedCustom" class="nw-role-actions">
                  <button
                    type="button"
                    class="nw-link nw-link-button"
                    data-test="new-worker-template-edit"
                    :disabled="submitting"
                    @click="openEditEditor(selectedTemplate)"
                  ><Pencil :size="13" aria-hidden="true" /> {{ tr("editTemplate") }}</button>
                  <button
                    type="button"
                    class="nw-link nw-link-button is-danger"
                    data-test="new-worker-template-delete"
                    :disabled="submitting"
                    @click="deleteCustom(selectedTemplate)"
                  ><Trash2 :size="13" aria-hidden="true" /> {{ tr("deleteTemplate") }}</button>
                </div>
              </div>
            </section>

            <section class="nw-section">
              <label class="nw-field">
                <span>{{ tr("taskLabel") }}</span>
                <textarea
                  ref="taskRef"
                  v-model="task"
                  data-test="new-worker-task"
                  rows="3"
                  :placeholder="taskPlaceholder"
                  :disabled="submitting"
                />
              </label>
            </section>

            <section class="nw-section nw-advanced">
              <button
                type="button"
                class="nw-advanced-toggle"
                data-test="new-worker-advanced-toggle"
                aria-controls="nw-advanced-panel"
                :aria-expanded="advancedOpen ? 'true' : 'false'"
                :disabled="submitting"
                @click="advancedOpen = !advancedOpen"
              >
                <ChevronDown :size="15" :class="{ 'is-open': advancedOpen }" aria-hidden="true" />
                <span>{{ tr("advanced") }}</span>
              </button>
              <div
                v-if="multiMachineEnabled"
                class="nw-machine"
                :class="{ 'is-summary': !advancedOpen }"
                data-test="new-worker-machine-field"
                :aria-busy="isRemoteTarget && (loadingAgents || remoteWorkspacesLoading || loadingModels) ? 'true' : undefined"
              >
                <span class="nw-machine-label">
                  <Monitor :size="14" aria-hidden="true" />
                  <span>{{ tr("remote.runsOn") }}</span>
                </span>
                <SelectMenu
                  v-model="targetInstanceId"
                  :groups="machineOptions"
                  :disabled="submitting"
                  data-test="new-worker-machine"
                  :aria-label="tr('remote.runsOn')"
                  :locale="localeCode"
                />
                <p v-if="selectedMachineBlockedReason" class="nw-error" role="alert" data-test="new-worker-machine-error">
                  <WifiOff v-if="selectedMachineChoice?.reason === 'offline'" :size="13" aria-hidden="true" />
                  <span>{{ selectedMachineBlockedReason }}</span>
                </p>
              </div>
              <p
                v-if="isRemoteTarget && multiMachineEnabled && (loadingAgents || remoteWorkspacesLoading)"
                class="nw-note nw-remote-loading"
                role="status"
                data-test="new-worker-remote-loading"
              >{{ tr("remote.loadingRemote") }}</p>
              <p
                v-if="isRemoteTarget && !multiMachineEnabled"
                class="nw-error"
                role="alert"
                data-test="new-worker-remote-unavailable"
              >{{ zh ? "目标机器当前不可用，无法创建远端 Worker。" : "The target machine is currently unavailable; the remote Worker cannot be created." }}</p>
              <div v-if="advancedOpen" id="nw-advanced-panel" class="nw-advanced-body" data-test="new-worker-advanced">
                <label class="nw-field">
                  <span>{{ tr("memberName") }}</span>
                  <input
                    ref="nameRef"
                    v-model="labelInput"
                    type="text"
                    data-test="new-worker-name"
                    :placeholder="generatedLabel"
                    :disabled="submitting"
                    @input="labelError = ''"
                  />
                </label>
                <p v-if="labelError" class="nw-error" role="alert" data-test="new-worker-name-error">{{ labelError }}</p>
                <template v-if="isRemoteTarget && multiMachineEnabled && !selectedMachineBlockedReason">
                  <div class="nw-field nw-remote-workspace" data-test="new-worker-workspace-field">
                    <span>{{ tr("remote.workspaceLabel") }} · {{ selectedMachineLabel }}</span>
                    <p
                      v-if="remoteWorkspacesLoading"
                      class="nw-note"
                      role="status"
                      data-test="new-worker-workspace-loading"
                    >{{ tr("remote.workspaceLoading") }}</p>
                    <template v-else-if="remoteWorkspacesError">
                      <p class="nw-error" role="alert" data-test="new-worker-workspace-error">
                        <span>{{ remoteWorkspacesError }}</span>
                        <button
                          type="button"
                          class="nw-link"
                          data-test="new-worker-workspace-retry"
                          :disabled="submitting"
                          @click="retryRemoteWorkspaces"
                        >{{ tr("retry") }}</button>
                      </p>
                    </template>
                    <p
                      v-else-if="remoteWorkspaceEmpty"
                      class="nw-error"
                      role="alert"
                      data-test="new-worker-workspace-empty"
                    >{{ tr("remote.noWorkspace") }}</p>
                    <template v-else>
                      <SelectMenu
                        v-model="remoteWorkspaceId"
                        :groups="remoteWorkspaceOptions"
                        :disabled="submitting"
                        data-test="new-worker-workspace-select"
                        :aria-label="tr('remote.workspaceLabel')"
                        :locale="localeCode"
                      />
                      <p
                        v-if="restoredWorkspaceMissing"
                        class="nw-error"
                        role="alert"
                        data-test="new-worker-workspace-missing"
                      >{{ tr("remote.workspaceMissing") }}</p>
                      <p
                        v-else-if="remoteWorkspaceNeedsChoice"
                        class="nw-note is-error"
                        role="status"
                        data-test="new-worker-workspace-choose"
                      >{{ tr("remote.workspaceChoose") }}</p>
                    </template>
                    <small data-test="new-worker-remote-hint">{{ workspaceHint }}</small>
                  </div>
                  <p v-if="remoteAgentsError" class="nw-error" role="alert" data-test="new-worker-agents-error">
                    <span>{{ remoteAgentsError }}</span>
                    <button
                      type="button"
                      class="nw-link"
                      data-test="new-worker-agents-retry"
                      :disabled="submitting"
                      @click="retryRemoteAgents"
                    >{{ tr("retry") }}</button>
                  </p>
                </template>
                <div v-else-if="!isRemoteTarget" class="nw-workspace" data-test="new-worker-workspace">
                  <span>{{ workspaceLine }}</span>
                  <small>{{ workspaceHint }}</small>
                </div>
              </div>
            </section>
          <div class="nw-toolbar" data-test="new-worker-toolbar">
            <div class="nw-permission" data-test="new-worker-permission">
              <div v-if="selectedReadOnly" class="nw-lock-chip" data-test="new-worker-readonly-lock">
                <button
                  type="button"
                  class="nw-lock-trigger"
                  disabled
                  :title="tr('readOnlyRoleHint')"
                  :aria-label="tr('readOnlyRoleHint')"
                  :aria-describedby="'new-worker-readonly-hint'"
                >
                  <Lock :size="14" aria-hidden="true" />
                  <span>{{ tr("readonlyPill") }}</span>
                </button>
                <span id="new-worker-readonly-hint" class="nw-sr-only">{{ tr("readOnlyRoleHint") }}</span>
              </div>
              <template v-else>
                <PermissionSelector
                  v-model="permissionMode"
                  :inherited="!permissionExplicit"
                  :disabled="submitting"
                  :locale="localeCode"
                  @update:model-value="permissionExplicit = true"
                />
                <button
                  v-if="permissionMode !== 'auto' || permissionExplicit"
                  type="button"
                  class="nw-permission-reset"
                  data-test="new-worker-permission-reset"
                  :disabled="submitting"
                  @click="resetPermissionToDefault"
                >{{ tr("restoreDefaultPermission") }}</button>
              </template>
            </div>
            <div class="nw-control nw-control-agent">
              <span class="nw-control-label">{{ tr("agent") }}</span>
              <AgentPicker
                v-model="agent"
                :agents="agentGroups"
                :loading="loadingAgents"
                :disabled="submitting"
                data-test="new-worker-agent"
                :locale="localeCode"
              />
            </div>
            <div class="nw-control nw-control-model">
              <span class="nw-control-label">{{ tr("model") }}</span>
              <ModelPicker
                v-model="model"
                :models="modelOptions"
                :loading="loadingModels"
                :disabled="submitting"
                data-test="new-worker-model"
                :locale="localeCode"
              />
            </div>
            <div class="nw-control nw-control-effort">
              <span class="nw-control-label">{{ tr("effort") }}</span>
              <SelectMenu
                v-model="effort"
                :groups="effortGroups"
                :disabled="submitting"
                data-test="new-worker-effort"
                :aria-label="tr('effort')"
                :locale="localeCode"
              />
            </div>
          </div>

            <p v-if="templateActionError" class="nw-error" role="alert" data-test="new-worker-template-action-error">
              {{ templateActionError }}
            </p>

            <p v-if="permissionError" class="nw-error" role="alert" data-test="new-worker-permission-error">
              {{ permissionError }}
            </p>

            <p v-if="error" class="nw-error nw-alert" role="alert" data-test="new-worker-error">
              <span>{{ error }}</span>
              <button
                type="button"
                class="nw-link"
                data-test="new-worker-retry"
                :disabled="submitting"
                @click="submit"
              >{{ tr("retry") }}</button>
            </p>

            <div v-if="undoToast" class="nw-undo-toast" role="status" data-test="new-worker-undo-toast">
              <span>{{ undoToast.message }}</span>
              <button
                type="button"
                class="nw-link"
                data-test="new-worker-undo"
                :disabled="submitting"
                @click="undoAction"
              >{{ tr("undo") }}</button>
            </div>
          </template>
        </div>

        <footer v-if="!editorOpen" class="nw-footer">
          <div class="nw-footer-actions">
            <button
              type="button"
              class="nw-button is-primary nw-create"
              data-test="new-worker-create"
              :disabled="submitting || editorSaving || !scope || !canSubmitWorker"
              :aria-busy="submitting ? 'true' : undefined"
              @click="submit"
            >
              <UserPlus v-if="!submitting" :size="16" aria-hidden="true" />
              <span>{{ createLabel }}</span>
            </button>
          </div>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.nw-layer {
  position: fixed;
  inset: 0;
  z-index: 120;
  display: grid;
  place-items: center;
  padding: 1rem;
}
.nw-scrim {
  position: absolute;
  inset: 0;
  background: var(--scrim);
}
.nw-dialog {
  position: relative;
  display: flex;
  width: min(500px, calc(100vw - 32px));
  max-height: min(calc(100dvh - 48px), 640px);
  min-height: 0;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--hairline);
  border-radius: var(--r-dialog);
  background: var(--raised);
  color: var(--fg);
  box-shadow: var(--shadow-press);
}
.nw-dialog:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.nw-header {
  display: flex;
  min-width: 0;
  min-height: 3.5rem;
  flex: none;
  align-items: center;
  gap: 0.75rem;
  padding: 0.75rem 0.875rem 0.625rem 1rem;
  border-bottom: 1px solid var(--hairline);
}
.nw-heading { display: grid; min-width: 0; flex: 1; gap: 0.125rem; }
.nw-eyebrow {
  color: var(--fg-muted);
  font-size: 0.625rem;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
.nw-heading h2 {
  margin: 0;
  overflow: hidden;
  color: var(--fg);
  font-size: 1rem;
  font-weight: 650;
  line-height: 1.3;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.nw-icon-button {
  display: inline-grid;
  width: 2.25rem;
  height: 2.25rem;
  flex: none;
  place-items: center;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
  transition: background-color var(--dur-micro) var(--ease), color var(--dur-micro) var(--ease);
}
.nw-icon-button:hover:not(:disabled) { background: var(--fill-hover); color: var(--fg); }
.nw-icon-button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.nw-icon-button:disabled { opacity: 0.45; cursor: default; }
.nw-body {
  display: grid;
  min-height: 0;
  min-width: 0;
  flex: 1;
  align-content: start;
  gap: 1rem;
  overflow-y: auto;
  padding: 1rem;
}
.nw-section { display: grid; min-width: 0; gap: 0.5rem; }
.nw-section-head { display: flex; min-width: 0; align-items: center; justify-content: space-between; gap: 0.5rem; }
.nw-label { color: var(--fg); font-size: 0.8125rem; font-weight: 600; }
.nw-muted { color: var(--fg-muted); font-size: 0.75rem; line-height: 1.45; }
.nw-chips { display: flex; min-width: 0; flex-wrap: wrap; gap: 0.375rem; }
.nw-chip {
  display: inline-flex;
  min-height: 2.125rem;
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
  align-items: center;
  justify-content: center;
  gap: 0.3125rem;
  border: 1px solid var(--hairline);
  border-radius: 999px;
  background: transparent;
  padding: 0.25rem 0.6875rem;
  color: var(--fg-muted);
  font: inherit;
  font-size: 0.75rem;
  line-height: 1.25;
  cursor: pointer;
  transition: background-color var(--dur-micro) var(--ease), border-color var(--dur-micro) var(--ease), color var(--dur-micro) var(--ease);
}
.nw-chip > span { min-width: 0; max-width: 100%; overflow-wrap: anywhere; text-align: left; }
.nw-chip:hover:not(:disabled) { background: var(--fill-hover); color: var(--fg); }
.nw-chip.is-selected { border-color: var(--border-hover); background: var(--fill-strong); color: var(--fg); font-weight: 600; }
.nw-chip:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.nw-chip:disabled { opacity: 0.5; cursor: default; }
.nw-chip-add { width: 2.125rem; padding: 0; }
.nw-role-detail {
  display: grid;
  min-width: 0;
  gap: 0.4375rem;
  padding: 0.625rem 0.75rem;
  border: 1px solid var(--hairline);
  border-radius: var(--r-card);
  background: var(--surface);
}
.nw-role-description { margin: 0; color: var(--fg); font-size: 0.75rem; line-height: 1.55; overflow-wrap: anywhere; }
.nw-readonly-note {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  margin: 0;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  line-height: 1.45;
}
.nw-role-actions { display: flex; flex-wrap: wrap; gap: 0.25rem 0.75rem; }
.nw-link {
  display: inline-flex;
  min-height: 1.75rem;
  align-items: center;
  gap: 0.25rem;
  padding: 0;
  border: 0;
  background: transparent;
  color: rgb(var(--c-accent-text));
  font: inherit;
  font-size: 0.6875rem;
  text-decoration: underline;
  cursor: pointer;
}
.nw-link-button { min-height: 1.75rem; }
.nw-link.is-danger { color: rgb(var(--c-danger-text)); }
.nw-link:hover:not(:disabled) { color: var(--fg); }
.nw-link:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.nw-link:disabled { opacity: 0.45; cursor: default; }
.nw-field { display: grid; min-width: 0; gap: 0.3125rem; color: var(--fg); font-size: 0.75rem; font-weight: 500; }
.nw-field > span { color: var(--fg-muted); font-weight: 500; }
.nw-field input,
.nw-field textarea {
  width: 100%;
  min-width: 0;
  min-height: 2.25rem;
  box-sizing: border-box;
  border: 1px solid var(--hairline);
  border-radius: var(--r-input);
  background: var(--bg);
  padding: 0.5rem 0.625rem;
  color: var(--fg);
  font: inherit;
  font-size: 0.8125rem;
  line-height: 1.45;
  resize: vertical;
}
.nw-field input::placeholder,
.nw-field textarea::placeholder { color: var(--fg-muted); }
.nw-field input:focus-visible,
.nw-field textarea:focus-visible { border-color: var(--border-focus); outline: none; box-shadow: none; }
.nw-field input:disabled,
.nw-field textarea:disabled { opacity: 0.55; cursor: default; }
.nw-advanced-toggle {
  display: inline-flex;
  min-height: 2rem;
  align-items: center;
  gap: 0.375rem;
  justify-self: start;
  padding: 0 0.125rem;
  border: 0;
  background: transparent;
  color: var(--fg-muted);
  font: inherit;
  font-size: 0.75rem;
  cursor: pointer;
}
.nw-advanced-toggle svg { transition: transform var(--dur-fast) var(--ease); }
.nw-advanced-toggle svg.is-open { transform: rotate(180deg); }
.nw-advanced-toggle:hover:not(:disabled) { color: var(--fg); }
.nw-advanced-toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.nw-advanced-body { display: grid; min-width: 0; gap: 0.625rem; }
.nw-workspace {
  display: grid;
  min-width: 0;
  gap: 0.1875rem;
  padding: 0.5625rem 0.625rem;
  border: 1px solid var(--hairline);
  border-radius: var(--r-input);
  background: var(--surface);
  color: var(--fg);
  font-size: 0.75rem;
  line-height: 1.45;
}
.nw-workspace span { overflow-wrap: anywhere; }
.nw-workspace small { color: var(--fg-muted); font-size: 0.6875rem; }
.nw-machine {
  display: grid;
  min-width: 0;
  gap: 0.375rem;
  padding: 0.5625rem 0.625rem;
  border: 1px solid var(--hairline);
  border-radius: var(--r-input);
  background: var(--surface);
}
.nw-machine.is-summary { padding: 0.5rem 0.625rem; }
.nw-machine-label {
  display: inline-flex;
  min-width: 0;
  align-items: center;
  gap: 0.3125rem;
  color: var(--fg-muted);
  font-size: 0.75rem;
  font-weight: 500;
}
.nw-machine-label svg { flex: none; }
.nw-machine .nw-error { display: flex; align-items: flex-start; gap: 0.3125rem; }
.nw-machine .nw-error svg { flex: none; margin-top: 0.0625rem; }
.nw-remote-workspace {
  display: grid;
  min-width: 0;
  gap: 0.375rem;
  padding: 0.5625rem 0.625rem;
  border: 1px solid var(--hairline);
  border-radius: var(--r-input);
  background: var(--surface);
}
.nw-remote-workspace small { color: var(--fg-muted); font-size: 0.6875rem; line-height: 1.45; }
.nw-remote-loading { display: flex; align-items: center; gap: 0.375rem; }
.nw-error .nw-link { margin-left: 0.25rem; }
.nw-check { display: flex; min-height: 2rem; align-items: center; gap: 0.5rem; color: var(--fg); font-size: 0.75rem; cursor: pointer; }
.nw-check input { width: 1rem; height: 1rem; accent-color: var(--accent); }
.nw-editor {
  display: grid;
  min-width: 0;
  gap: 0.75rem;
  padding: 0.75rem;
  border: 1px solid var(--hairline);
  border-radius: var(--r-card);
  background: var(--surface);
}
.nw-editor-head { display: grid; min-width: 0; gap: 0.1875rem; }
.nw-editor-head strong { font-size: 0.8125rem; font-weight: 650; }
.nw-editor-actions { display: flex; justify-content: flex-end; gap: 0.5rem; }
.nw-error {
  margin: 0;
  padding: 0.5rem 0.625rem;
  border: 1px solid var(--hairline);
  border-radius: var(--r-btn);
  background: var(--surface);
  color: rgb(var(--c-danger-text));
  font-size: 0.75rem;
  line-height: 1.45;
}
.nw-alert { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.375rem; }
.nw-note { margin: 0; color: var(--fg-muted); font-size: 0.6875rem; line-height: 1.45; }
.nw-note.is-error { color: rgb(var(--c-danger-text)); }
.nw-undo-toast {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.5rem 0.625rem;
  border: 1px solid var(--hairline);
  border-radius: var(--r-btn);
  background: var(--surface);
  color: var(--fg);
  font-size: 0.75rem;
  line-height: 1.45;
}
.nw-footer {
  display: grid;
  min-width: 0;
  flex: none;
  gap: 0.625rem;
  padding: 0.625rem 0.75rem calc(0.625rem + env(safe-area-inset-bottom, 0px));
  border-top: 1px solid var(--hairline);
  background: var(--raised);
}
.nw-toolbar {
  display: grid;
  min-width: 0;
  grid-template-columns: auto minmax(0, 1.2fr) minmax(0, 1.1fr) minmax(0, 0.8fr);
  align-items: end;
  gap: 0.5rem;
}
.nw-control { display: grid; min-width: 0; gap: 0.25rem; }
.nw-control-label { color: var(--fg-muted); font-size: 0.625rem; line-height: 1.2; }
.nw-permission { display: flex; min-width: 0; flex-wrap: wrap; align-items: center; align-self: end; gap: 0.25rem 0.5rem; }
.nw-permission-reset {
  min-height: 2rem;
  border: 0;
  border-radius: var(--r-btn);
  background: transparent;
  padding: 0 0.25rem;
  color: var(--fg-muted);
  font: inherit;
  font-size: 0.75rem;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
}
.nw-permission-reset:hover:not(:disabled) { color: var(--fg); }
.nw-permission-reset:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.nw-permission-reset:disabled { opacity: 0.5; cursor: default; }
.nw-lock-chip { display: flex; align-items: center; min-width: 0; }
.nw-lock-trigger {
  display: inline-flex;
  min-height: 2.25rem;
  max-width: 100%;
  align-items: center;
  gap: 0.3125rem;
  border: 1px solid var(--hairline);
  border-radius: var(--r-btn);
  background: var(--surface);
  padding: 0 0.5rem;
  color: var(--fg-muted);
  font: inherit;
  font-size: 0.6875rem;
  line-height: 1.2;
  cursor: default;
}
.nw-lock-trigger:disabled { opacity: 1; }
.nw-footer-actions { display: flex; min-width: 0; justify-content: flex-end; }
.nw-button {
  display: inline-flex;
  min-height: 2.25rem;
  align-items: center;
  justify-content: center;
  gap: 0.375rem;
  border: 1px solid var(--hairline);
  border-radius: var(--r-btn);
  padding: 0 0.8125rem;
  color: var(--fg);
  font: inherit;
  font-size: 0.75rem;
  font-weight: 600;
  line-height: 1.2;
  cursor: pointer;
  transition: background-color var(--dur-micro) var(--ease), border-color var(--dur-micro) var(--ease), transform var(--dur-micro) var(--ease);
}
.nw-button.is-secondary { background: transparent; }
.nw-button.is-primary {
  border-color: transparent;
  background: var(--accent);
  color: var(--on-accent);
}
.nw-button:hover:not(:disabled).is-primary { background: rgb(var(--c-accent-hover)); }
.nw-button:active:not(:disabled) { transform: scale(0.98); }
.nw-button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.nw-button:disabled { opacity: 0.5; cursor: default; }
.nw-create { min-width: 7rem; }
.nw-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
:deep(.perm-trigger) { width: 2.25rem; height: 2.25rem; }
:deep(.nw-control input),
:deep(.nw-control button[data-test="agent-picker-toggle"]) { min-height: 2.25rem; }
:deep(.nw-control input) { height: 2.25rem; font-size: 0.75rem; }
:deep(.nw-control .relative > button) { min-height: 2.25rem; }
@media (max-width: 639px) {
  .nw-layer { place-items: stretch; padding: 0; }
  .nw-dialog {
    width: 100vw;
    max-width: 100vw;
    height: 100dvh;
    max-height: 100dvh;
    border: 0;
    border-radius: 0;
    box-shadow: none;
  }
  .nw-header {
    min-height: 44px;
    padding: env(safe-area-inset-top, 0px) 0.25rem 0 0.75rem;
  }
  .nw-body { padding: 0.75rem; }
  .nw-footer { min-height: 48px; padding: 0 0.75rem env(safe-area-inset-bottom, 0px); }
  .nw-toolbar {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: 0.375rem;
  }
  .nw-control-agent { grid-column: 1 / -1; }
  .nw-chip,
  .nw-chip-add,
  .nw-icon-button,
  .nw-link,
  .nw-link-button,
  .nw-button,
  .nw-field input,
  .nw-field textarea,
  .nw-lock-trigger,
  .nw-permission-reset,
  .nw-advanced-toggle,
  .nw-check {
    min-height: 44px;
  }
  .nw-icon-button { width: 44px; height: 44px; }
  .nw-chip { padding: 0 0.8125rem; }
  .nw-chip-add { width: 44px; }
  .nw-advanced-toggle { min-height: 44px; }
  .nw-field input { height: 44px; }
  .nw-create { min-height: 48px; width: 100%; }
  .nw-footer-actions { justify-content: stretch; }
  .nw-machine :deep([data-test="new-worker-machine"]),
  .nw-remote-workspace :deep([data-test="new-worker-workspace-select"]) { min-height: 44px; }
  .nw-machine .nw-link,
  .nw-remote-workspace .nw-link,
  .nw-close .nw-link { min-height: 44px; }
  :deep(.perm-trigger) { width: 44px; height: 44px; }
  :deep(.nw-control input) { height: 44px; min-height: 44px; }
  :deep(.nw-control [data-test="new-worker-effort"]) { height: 44px; min-height: 44px; }
  :deep(.nw-control input[data-test="new-worker-agent"]) { padding-right: 3rem; }
  :deep(.nw-control input[data-test="new-worker-model"]) { padding-right: 5.75rem; }
  :deep(.nw-control button[data-test="agent-picker-toggle"]),
  :deep(.nw-control button[data-test="model-picker-toggle"]) {
    right: 0;
    width: 44px;
    min-width: 44px;
    height: 44px;
    min-height: 44px;
  }
  :deep(.nw-control button[data-test="model-picker-refresh"]) {
    right: 44px;
    width: 44px;
    min-width: 44px;
    height: 44px;
    min-height: 44px;
  }
  :deep([data-test="agent-option"]),
  :deep([data-test="model-option"]),
  :deep([data-test="model-picker-default"]),
  :deep([data-test="model-suggestion"]) { min-height: 44px; }
  :deep(.nw-control input) { height: 44px; }
}
@media (pointer: coarse) {
  .nw-chip,
  .nw-chip-add,
  .nw-icon-button,
  .nw-link,
  .nw-link-button,
  .nw-button,
  .nw-field input,
  .nw-field textarea,
  .nw-lock-trigger,
  .nw-permission-reset,
  .nw-advanced-toggle,
  .nw-check {
    min-height: 44px;
  }
  .nw-icon-button { width: 44px; height: 44px; }
  .nw-chip-add { width: 44px; }
  .nw-create { min-height: 48px; }
  .nw-machine :deep([data-test="new-worker-machine"]),
  .nw-remote-workspace :deep([data-test="new-worker-workspace-select"]) { min-height: 44px; }
  :deep(.perm-trigger) { width: 44px; height: 44px; }
  :deep(.nw-control input) { height: 44px; min-height: 44px; }
  :deep(.nw-control [data-test="new-worker-effort"]) { height: 44px; min-height: 44px; }
  :deep(.nw-control input[data-test="new-worker-agent"]) { padding-right: 3rem; }
  :deep(.nw-control input[data-test="new-worker-model"]) { padding-right: 5.75rem; }
  :deep(.nw-control button[data-test="agent-picker-toggle"]),
  :deep(.nw-control button[data-test="model-picker-toggle"]) {
    right: 0;
    width: 44px;
    min-width: 44px;
    height: 44px;
    min-height: 44px;
  }
  :deep(.nw-control button[data-test="model-picker-refresh"]) {
    right: 44px;
    width: 44px;
    min-width: 44px;
    height: 44px;
    min-height: 44px;
  }
  :deep([data-test="agent-option"]),
  :deep([data-test="model-option"]),
  :deep([data-test="model-picker-default"]),
  :deep([data-test="model-suggestion"]) { min-height: 44px; }
  :deep(.nw-control input) { height: 44px; }
}
@media (prefers-reduced-motion: reduce) {
  .nw-chip,
  .nw-icon-button,
  .nw-button,
  .nw-advanced-toggle svg { transition: none; }
}
</style>
