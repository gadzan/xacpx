<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RefreshCw, UsersRound } from "lucide-vue-next";
import type { Thread, Workspace } from "@ganglion/xacpx-relay-protocol";
import { scopeKey, type ThreadEngine, type ThreadScope } from "../../store";
import {
  goalBatchReports,
  goalForThread,
  goalPlanSummaries,
  goalProgressIsActive,
  goalRoles,
  goalTasks,
  isRemoteTeamThread,
  normalizeTeamProgress,
  taskDisplayStatus,
  teamModeEnabled,
  teamModeExited,
  teamProjectState,
  type TeamGoalView,
  type TeamProgressView,
  type TeamTaskView,
  type TeamWorkspaceOption,
} from "../../team-model";
import {
  markTeamAvailable,
  markTeamUnavailable,
  refreshTeamAvailability,
  teamAvailabilityFor,
  type TeamPluginAvailability,
} from "../../team-availability";
import {
  normalizeFlowDetail,
  normalizeFlowList,
  type FlowBoardRole,
  type FlowBoardTask,
  type FlowBoardTaskActionState,
  type TeamFlowDetail,
  type TeamFlowSummary,
} from "../../team-flow-model";
import TeamFlowCanvas from "./TeamFlowCanvas.vue";
import TeamFlowEditor from "./TeamFlowEditor.vue";
import TeamRosterEditor from "./TeamRosterEditor.vue";
import {
  cloneFlowDraft,
  createFlowDraft,
  type TeamFlowDraft,
  type TeamFlowSaveInput,
} from "../../team-flow-draft";
import {
  flowDraftMatchesDetail,
  flowEditorDraftStorageKey,
  parseFlowDraftSnapshot,
  serializeFlowDraftSnapshot,
} from "../../team-flow-editor-host";
import TeamTaskActions from "./TeamTaskActions.vue";
import { rpcCode, rpcMessage } from "../../../lib/workspace-files";
import { PLUGIN_UI_HOST_KEY, type PluginUIHost } from "../../plugin-ui";
import { isSafeLocation } from "../../../lib/safe-session";

const props = withDefaults(defineProps<{
  store: ThreadEngine;
  scope: ThreadScope | null;
  tabId?: string;
  active?: boolean;
  locale?: string;
  state?: Record<string, unknown>;
  /** A host entry click asks the fresh panel to perform the one-step enable. */
  activationToken?: string | number | null;
  /** A notification click asks the panel to reveal one authoritative batch. */
  focusRequest?: { scopeKey: string; goalId: string; batchSeq: number; token: number } | null;
}>(), {
  tabId: "team",
  active: true,
  locale: "en",
  state: () => ({}),
  activationToken: null,
  focusRequest: null,
});

const emit = defineEmits<{
  "activation-consumed": [payload: { tabId: string; token: number }];
  "focus-consumed": [payload: { token: number }];
}>();

const { t } = useI18n();
const pluginHost = inject<PluginUIHost | null>(PLUGIN_UI_HOST_KEY, null);
const safeMode = computed(() => (
  pluginHost?.safeMode === true
  || (typeof window !== "undefined" && isSafeLocation(
    window.location.pathname,
    new URLSearchParams(window.location.search).get("safe"),
  ))
));
const TEAM_LIVE_REFRESH_MS = 1000;

const loading = ref(true);
const saving = ref(false);
const goalsLoading = ref(false);
const goalsError = ref("");
const loadError = ref("");
const workspaces = ref<Workspace[]>([]);
const goals = ref<TeamGoalView[]>([]);
const progress = ref<TeamProgressView | null>(null);
const progressUnavailable = ref(false);
const selectedWorkspaceId = ref("");
const notice = ref<{ tone: "error" | "info"; kind?: "conflict" | "generic"; text: string } | null>(null);

const flows = ref<TeamFlowSummary[]>([]);
const flowsUnavailable = ref(false);
const flowsLoading = ref(false);
const flowsError = ref("");
const saveOpen = ref(false);
const saveName = ref("");
const saveDescription = ref("");
const saveBusy = ref(false);
const saveError = ref("");
const flowSuccess = ref("");
const previewFlowId = ref<string | null>(null);
const previewFlow = ref<TeamFlowDetail | null>(null);
const previewLoading = ref(false);
const previewError = ref("");
const runningFlowId = ref<string | null>(null);
const confirmingFlowId = ref<string | null>(null);
const deletingFlowId = ref<string | null>(null);
const panelRoot = ref<HTMLElement | null>(null);
const flowEditorHost = ref<HTMLElement | null>(null);
const flowEditorRef = ref<InstanceType<typeof TeamFlowEditor> | null>(null);
const editorOpen = ref(false);
const editorLoading = ref(false);
const editorTargetFlowId = ref<string | null>(null);
const editorFlow = ref<TeamFlowDetail | null>(null);
const editorRestoredDraft = ref<TeamFlowDraft | null>(null);
const editorDraft = ref<TeamFlowDraft | null>(null);
const editorRestoredNotice = ref(false);
const editorError = ref("");
const editorSaving = ref(false);
const editorSaveError = ref("");
const editorVersionConflict = ref<{ serverVersion: number } | null>(null);
const editorReloading = ref(false);
const editorReloadError = ref("");
const flowDraftCache = new Map<string, TeamFlowDraft>();
let editorSessionEpoch = 0;
let editorLoadEpoch = 0;
let editorSaveEpoch = 0;
let editorReloadEpoch = 0;
let editorApplyingClean = false;
let editorReturnFlowId: string | null = null;
/** One epoch per flow action: a second action must never clear another's busy flag. */
let flowsEpoch = 0;
let saveEpoch = 0;
let previewEpoch = 0;
let runEpoch = 0;
let deleteEpoch = 0;
let confirmEpoch = 0;

/** Fused task controls: cancel a running task, send a finished/failed one back. */
const cancellingTasks = ref<Record<string, boolean>>({});
const retryingTasks = ref<Record<string, boolean>>({});
const taskActionErrors = ref<Record<string, string>>({});
const taskSuccess = ref("");
const notifiedBatchSeq = ref<number | null>(null);
let notifiedBatchTimer: ReturnType<typeof setTimeout> | null = null;
let handledFocusToken: number | null = null;
const taskControlUnavailable = ref(false);
const taskActionTokens = new Map<string, number>();
let taskScopeEpoch = 0;

let loadEpoch = 0;
let goalsEpoch = 0;
let writeEpoch = 0;
let disposed = false;
let handledActivation: string | null = null;
let liveTimer: ReturnType<typeof setInterval> | null = null;
let liveInFlight = false;
let liveQueued = false;

const thread = computed<Thread | null>(() => (
  props.scope ? props.store.pane(props.scope)?.thread ?? null : null
));
const project = computed(() => teamProjectState(thread.value, workspaces.value));
const modeOptedOut = computed(() => teamModeExited(thread.value));
/** Ready by default; a private Bot also needs its saved public project. */
const enabled = computed(() => {
  if (!teamModeEnabled(thread.value)) return false;
  if (project.value.privateBot) return project.value.savedValid;
  return true;
});
const modeState = computed<"ready" | "off" | "blocked">(() => {
  if (modeOptedOut.value) return "off";
  return enabled.value ? "ready" : "blocked";
});
const modeStatusLabel = computed(() => {
  if (modeState.value === "off") return t("team.modeOff");
  if (modeState.value === "ready") return t("team.modeReady");
  return project.value.issue === "unavailable" ? t("team.projectUnavailable") : t("team.projectRequired");
});
const modeSummary = computed(() => {
  if (modeState.value === "off") return t("team.modeOffHint");
  if (modeState.value === "ready") return t("team.modeReadyHint");
  return "";
});
const canExitTeam = computed(() => modeState.value === "ready");
const canResumeTeam = computed(() => modeOptedOut.value);
const remoteUnavailable = computed(() => isRemoteTeamThread(thread.value, props.scope?.instanceId));
const pluginAvailability = computed<TeamPluginAvailability>(() => (
  safeMode.value ? "unavailable" : teamAvailabilityFor(props.scope?.instanceId)
));
const pluginAvailable = computed<boolean | null>(() => {
  if (remoteUnavailable.value || safeMode.value) return false;
  if (pluginAvailability.value === "available") return true;
  if (pluginAvailability.value === "unavailable") return false;
  return null;
});
const publicWorkspaces = computed<TeamWorkspaceOption[]>(() => project.value.publicWorkspaces);
const selectedWorkspace = computed(() => publicWorkspaces.value.find((item) => item.id === selectedWorkspaceId.value));
const selectedValid = computed(() => Boolean(selectedWorkspace.value));
const savedWorkspaceId = computed(() => project.value.savedWorkspaceId ?? "");

const activeGoal = computed<TeamGoalView | null>(() => goalForThread(goals.value, props.scope?.threadId ?? ""));
const activeRoles = computed(() => goalRoles(activeGoal.value));
const activeTasks = computed(() => goalTasks(activeGoal.value));
const planSummaries = computed(() => goalPlanSummaries(activeGoal.value));
const batchReports = computed(() => goalBatchReports(activeGoal.value));
const activeProgressBatches = computed(() => progress.value?.batches ?? []);
const hasPlan = computed(() => (
  activeTasks.value.length > 0
  || planSummaries.value.length > 0
  || batchReports.value.length > 0
  || activeProgressBatches.value.length > 0
));

const boardBatch = computed(() => {
  const batches = activeProgressBatches.value;
  if (!batches.length) return null;
  return batches.reduce((latest, batch) => (batch.batchSeq > latest.batchSeq ? batch : latest));
});
const boardRoles = computed<FlowBoardRole[]>(() => activeRoles.value.flatMap((role) => {
  const key = role.key ?? role.id;
  if (!key) return [];
  return [{
    key,
    title: role.title?.trim() || key,
    ...(role.responsibility ? { responsibility: role.responsibility } : {}),
  }];
}));
const boardTasks = computed<FlowBoardTask[]>(() => {
  const batch = boardBatch.value;
  if (batch?.tasks.length) {
    return batch.tasks.map((task) => ({
      id: task.id,
      title: task.title ?? task.id,
      roleId: task.roleId ?? "",
      dependsOn: [...task.dependsOn],
      status: task.status,
      ...(task.resultSummary ? { resultSummary: task.resultSummary } : {}),
      ...(task.error ? { error: task.error } : {}),
    }));
  }
  return activeTasks.value.map((task) => ({
    id: task.id,
    title: task.title ?? task.id,
    roleId: task.roleId ?? "",
    dependsOn: [...task.dependsOn],
    status: taskStatus(task) ?? "planned",
  }));
});
/** Flows are instance data: usable in a blank conversation and with Team mode off. */
const canLoadFlows = computed(() => Boolean(
  props.scope
  && pluginAvailable.value === true
  && !remoteUnavailable.value
  && !loading.value
  && !loadError.value,
));
const canSaveFlow = computed(() => Boolean(
  canLoadFlows.value
  && !flowsUnavailable.value
  && activeGoal.value
  && boardTasks.value.length
));
const saveBatchSeq = computed(() => boardBatch.value?.batchSeq ?? null);
const previewRoles = computed<FlowBoardRole[]>(() => (previewFlow.value?.roles ?? []).map((role) => ({
  key: role.key,
  title: role.title?.trim() || role.key,
  ...(role.responsibility ? { responsibility: role.responsibility } : {}),
})));
const previewTasks = computed<FlowBoardTask[]>(() => (previewFlow.value?.tasks ?? []).map((task) => ({
  id: task.id,
  title: task.title?.trim() || task.id,
  roleId: task.roleId,
  dependsOn: [...task.dependsOn],
  status: "planned",
})));
const runWorkspaceId = computed<string | undefined>(() => {
  // A goal locks the execution project: send it explicitly so the kernel cannot
  // answer goal-project-conflict for a flow that saved a different project.
  if (activeGoal.value) return activeGoal.value.executionWorkspaceId;
  // A private Bot may only run in the public project its user picked.
  if (project.value.privateBot) {
    // A project the user just picked in the dropdown is not saved yet, so the
    // kernel cannot derive it: send exactly that one.
    if (selectedValid.value && selectedWorkspaceId.value
      && selectedWorkspaceId.value !== savedWorkspaceId.value) {
      return selectedWorkspaceId.value;
    }
    // Otherwise omit it: the kernel resolves flow.executionWorkspaceId first,
    // then the Bot's saved `teamWorkspaceId`. Sending the saved project here
    // would silently override the project the flow was saved with.
  }
  // Otherwise omit it: the kernel resolves flow.executionWorkspaceId first, then
  // the conversation's own project. Sending the current project would silently
  // override the project the flow was saved with.
  return undefined;
});
/** A hint only; Run stays clickable so the kernel can resolve the flow's own project. */
const runProjectHint = computed(() => {
  if (activeGoal.value || !project.value.privateBot) return "";
  // A saved or newly picked public project resolves on the kernel side.
  if (project.value.savedValid || (selectedValid.value && selectedWorkspaceId.value)) return "";
  return project.value.savedWorkspaceId
    ? t("team.flow.runProjectUnavailable")
    : t("team.flow.runProjectRequired");
});
const runBlockedReason = computed(() => (
  remoteUnavailable.value ? t("team.flow.runRemoteBlocked") : ""
));
const goalProjectLocked = computed(() => Boolean(activeGoal.value));
const currentProjectLabel = computed(() => {
  if (activeGoal.value?.executionWorkspaceId) return workspaceLabel(activeGoal.value.executionWorkspaceId);
  return workspaceLabel(project.value.targetWorkspaceId ?? thread.value?.workspaceId);
});
const goalProjectLabel = computed(() => workspaceLabel(activeGoal.value?.executionWorkspaceId));
const projectIssueLabel = computed(() => {
  if (project.value.issue === "unavailable") return t("team.projectUnavailable");
  if (project.value.issue === "required") return t("team.projectRequired");
  return "";
});
const projectActionDisabled = computed(() => (
  saving.value
  || !selectedValid.value
  || goalProjectLocked.value
  || (enabled.value && project.value.savedValid && selectedWorkspaceId.value === savedWorkspaceId.value)
));
const projectActionLabel = computed(() => {
  if (goalProjectLocked.value) return t("team.projectLockedLabel");
  if (enabled.value && project.value.savedValid && selectedWorkspaceId.value === savedWorkspaceId.value) {
    return t("team.projectSaved");
  }
  return enabled.value ? t("team.updateProject") : t("team.enableWithProject");
});

const uiLocale = computed(() => props.locale || "en");
const accountNamespace = computed(() => props.store.recentNamespace());
const editorDirty = computed(() => Boolean(
  editorDraft.value && editorFlow.value && !flowDraftMatchesDetail(editorDraft.value, editorFlow.value),
));
const editorIdentityKey = computed(() => (
  `${accountNamespace.value ?? ""}|${currentScopeKey()}|${editorFlow.value?.flowId ?? editorTargetFlowId.value ?? ""}`
));
const editorHostName = computed(() => (
  editorFlow.value?.name
  ?? flows.value.find((flow) => flow.flowId === editorTargetFlowId.value)?.name
  ?? ""
));

const canLiveRefresh = computed(() => Boolean(
  props.active
  // A goal can exist with Team mode off: a flow run creates one on demand. Keep
  // the board live so its nodes light up.
  && (enabled.value || activeGoal.value)
  && pluginAvailable.value === true
  && !remoteUnavailable.value
  && !loading.value
  && !loadError.value
  && props.scope,
));
const waitingForFirstPlan = computed(() => enabled.value && !hasPlan.value);
const hasRunningBatch = computed(() => (
  progress.value ? goalProgressIsActive(progress.value) : false
));
const shouldPoll = computed(() => Boolean(
  canLiveRefresh.value
  && !goalsError.value
  && !goalsLoading.value
  && (waitingForFirstPlan.value || hasRunningBatch.value),
));

const liveSignature = computed(() => {
  const scope = props.scope;
  if (!scope) return "";
  const pane = props.store.pane(scope);
  const turn = props.store.activeTurn(scope);
  const events = pane?.events ?? [];
  const last = events[events.length - 1];
  const turns = pane?.turns ?? [];
  return [
    props.active ? "active" : "inactive",
    enabled.value ? "enabled" : "off",
    pluginAvailability.value,
    String(pane?.thread?.revision ?? 0),
    turn?.turnId ?? "",
    turn?.state ?? "",
    String(turn?.startedSeq ?? ""),
    String(events.length),
    String(last?.seq ?? 0),
    last?.kind ?? "",
    turns.map((entry) => `${entry.id}:${entry.state}`).join(","),
  ].join("|");
});

function workspaceLabel(workspaceId: string | undefined): string {
  if (!workspaceId) return t("team.noProject");
  const match = workspaces.value.find((workspace) => workspace.id === workspaceId)
    ?? publicWorkspaces.value.find((workspace) => workspace.id === workspaceId);
  if (match) return match.name?.trim() || match.id;
  return workspaceId;
}

function roleTitle(roleId: string | undefined): string {
  if (!roleId) return t("team.unassignedRole");
  const role = activeRoles.value.find((entry) => (entry.key ?? entry.id) === roleId || entry.id === roleId);
  return role?.title?.trim() || role?.key?.trim() || roleId;
}

function dependsLabel(task: TeamTaskView): string {
  return task.dependsOn.map((dependency) => {
    const target = activeTasks.value.find((entry) => entry.id === dependency);
    return target?.title?.trim() || dependency;
  }).join(", ");
}

function statusLabel(status: string | undefined): string {
  if (!status) return "";
  const key = status.trim().toLowerCase();
  const known = new Set([
    "planned", "queued", "pending", "running", "dispatching", "dispatched", "succeeded",
    "completed", "failed", "blocked", "cancelled", "idle",
  ]);
  return known.has(key) ? t(`team.status.${key}`) : status;
}

function reportStatusLabel(status: string | undefined): string {
  if (!status) return "";
  const key = status.trim().toLowerCase();
  const known = new Set(["pending", "reported", "unreturned"]);
  return known.has(key) ? t(`team.reportStatus.${key}`) : status;
}

function taskStatus(task: TeamTaskView): string | undefined {
  return taskDisplayStatus(activeGoal.value, task);
}

const FLOW_NAME_MAX = 120;

function flowStatusLabel(status: string | null): string {
  if (!status) return t("team.flow.neverRun");
  return statusLabel(status);
}

function flowUnavailableError(error: unknown): boolean {
  const code = rpcCode(error).toLowerCase();
  return code === "unknown-rpc" || code === "plugin-disabled" || code === "method-not-found";
}

function newRequestId(): string {
  return `flowrun-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** A run failure must tell the user what to fix in their own language. */
function runErrorText(error: unknown): string {
  const code = rpcCode(error).toLowerCase();
  if (code === "goal-project-conflict") return t("team.flow.runProjectConflict");
  if (code === "project-required") return t("team.flow.runProjectRequired");
  if (code === "project-unavailable" || code === "workspace-not-found" || code === "dedicated-workspace-restricted") {
    return t("team.flow.runProjectUnavailable");
  }
  if (code === "flow-run-conflict") return t("team.flow.runConflict");
  if (code === "unknown-rpc" || code === "plugin-disabled" || code === "method-not-found") {
    return t("team.flow.unavailable");
  }
  return rpcMessage(error) || t("team.flow.runFailed");
}

/**
 * Drops every flow action, including their in-flight epochs, so no stale
 * `finally` can touch the next scope. Busy flags are cleared here, not in a
 * guard, because a superseded action's `finally` deliberately does nothing.
 */
function resetFlowState(): void {
  saveEpoch += 1;
  previewEpoch += 1;
  runEpoch += 1;
  deleteEpoch += 1;
  flowsEpoch += 1;
  saveOpen.value = false;
  saveBusy.value = false;
  saveError.value = "";
  saveName.value = "";
  saveDescription.value = "";
  previewFlowId.value = null;
  previewFlow.value = null;
  previewLoading.value = false;
  previewError.value = "";
  runningFlowId.value = null;
  confirmingFlowId.value = null;
  deletingFlowId.value = null;
  flowsLoading.value = false;
  flowSuccess.value = "";
  flowsError.value = "";
  resetFlowEditorState();
}

/** Closes the flow editor and invalidates every in-flight editor request. */
function resetFlowEditorState(): void {
  editorSessionEpoch += 1;
  editorLoadEpoch += 1;
  editorSaveEpoch += 1;
  editorReloadEpoch += 1;
  editorOpen.value = false;
  editorLoading.value = false;
  editorTargetFlowId.value = null;
  editorFlow.value = null;
  editorRestoredDraft.value = null;
  editorDraft.value = null;
  editorRestoredNotice.value = false;
  editorError.value = "";
  editorSaving.value = false;
  editorSaveError.value = "";
  editorVersionConflict.value = null;
  editorReloading.value = false;
  editorReloadError.value = "";
  editorApplyingClean = false;
  editorReturnFlowId = null;
}

function resetTaskActionState(): void {
  taskScopeEpoch += 1;
  taskActionTokens.clear();
  cancellingTasks.value = {};
  retryingTasks.value = {};
  taskActionErrors.value = {};
  taskSuccess.value = "";
  taskControlUnavailable.value = false;
}

function taskKey(batchSeq: number, taskId: string): string {
  return `${batchSeq}:${taskId}`;
}

function taskBusy(batchSeq: number, taskId: string): "cancel" | "retry" | "" {
  const key = taskKey(batchSeq, taskId);
  if (cancellingTasks.value[key]) return "cancel";
  if (retryingTasks.value[key]) return "retry";
  return "";
}

function taskError(batchSeq: number, taskId: string): string {
  return taskActionErrors.value[taskKey(batchSeq, taskId)] ?? "";
}

function progressTaskBusy(batchSeq: number, taskId: string): "cancel" | "retry" | "" {
  return taskBusy(batchSeq, taskId);
}

function progressTaskError(batchSeq: number, taskId: string): string {
  return taskError(batchSeq, taskId);
}

function taskActionErrorText(error: unknown): { text: string; unavailable: boolean } {
  const code = rpcCode(error).toLowerCase();
  if (code === "unknown-rpc" || code === "plugin-disabled" || code === "method-not-found") {
    return { text: t("team.task.unavailable"), unavailable: true };
  }
  if (code === "task-not-running") return { text: t("team.task.notRunning"), unavailable: false };
  if (code === "task-running") return { text: t("team.task.stillRunning"), unavailable: false };
  if (code === "task-not-retryable") return { text: t("team.task.notRetryable"), unavailable: false };
  if (code === "not-found") return { text: t("team.task.notFound"), unavailable: false };
  if (code === "invalid-retry") return { text: rpcMessage(error) || t("team.task.invalidNote"), unavailable: false };
  if (code === "retry-request-conflict") return { text: t("team.task.conflict"), unavailable: false };
  return { text: rpcMessage(error) || t("team.task.failed"), unavailable: false };
}

function taskToken(action: "cancel" | "retry", batchSeq: number, taskId: string): number {
  const key = `${action}:${taskKey(batchSeq, taskId)}`;
  const next = (taskActionTokens.get(key) ?? 0) + 1;
  taskActionTokens.set(key, next);
  return next;
}

function isTaskActionStale(action: "cancel" | "retry", batchSeq: number, taskId: string, scopeEpoch: number, token: number): boolean {
  return disposed
    || scopeEpoch !== taskScopeEpoch
    || taskActionTokens.get(`${action}:${taskKey(batchSeq, taskId)}`) !== token;
}

async function cancelTask(batchSeq: number, taskId: string): Promise<void> {
  const scope = props.scope;
  const goal = activeGoal.value;
  if (!scope || !goal?.id || taskControlUnavailable.value) return;
  const key = taskKey(batchSeq, taskId);
  if (cancellingTasks.value[key]) return;
  const scopeEpoch = taskScopeEpoch;
  const token = taskToken("cancel", batchSeq, taskId);
  cancellingTasks.value = { ...cancellingTasks.value, [key]: true };
  const { [key]: _previous, ...restErrors } = taskActionErrors.value;
  taskActionErrors.value = restErrors;
  taskSuccess.value = "";
  const routing = props.store.isConfirmedRelay() ? { instanceId: scope.instanceId } : undefined;
  try {
    const result = await props.store.rpc<{ cancelled?: boolean }>("plugin.team.task.cancel", {
      instanceId: scope.instanceId,
      goalId: goal.id,
      batchSeq,
      taskId,
    }, routing);
    if (isTaskActionStale("cancel", batchSeq, taskId, scopeEpoch, token)) return;
    taskSuccess.value = result?.cancelled === false ? t("team.task.cancelNoop") : t("team.task.cancelled");
    await loadGoalsFor(scope, { light: true });
  } catch (error) {
    if (isTaskActionStale("cancel", batchSeq, taskId, scopeEpoch, token)) return;
    const mapped = taskActionErrorText(error);
    if (mapped.unavailable) taskControlUnavailable.value = true;
    taskActionErrors.value = { ...taskActionErrors.value, [key]: mapped.text };
  } finally {
    if (!isTaskActionStale("cancel", batchSeq, taskId, scopeEpoch, token)) {
      const { [key]: _done, ...remaining } = cancellingTasks.value;
      cancellingTasks.value = remaining;
    }
  }
}

function newTaskRequestId(): string {
  return `retry-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

async function retryTask(batchSeq: number, taskId: string, note = ""): Promise<void> {
  const scope = props.scope;
  const goal = activeGoal.value;
  if (!scope || !goal?.id || taskControlUnavailable.value) return;
  const key = taskKey(batchSeq, taskId);
  if (retryingTasks.value[key]) return;
  const trimmed = note.trim();
  if (trimmed.length > 500) {
    taskActionErrors.value = { ...taskActionErrors.value, [key]: t("team.task.invalidNote") };
    return;
  }
  const scopeEpoch = taskScopeEpoch;
  const token = taskToken("retry", batchSeq, taskId);
  retryingTasks.value = { ...retryingTasks.value, [key]: true };
  const { [key]: _previous, ...restErrors } = taskActionErrors.value;
  taskActionErrors.value = restErrors;
  taskSuccess.value = "";
  const routing = props.store.isConfirmedRelay() ? { instanceId: scope.instanceId } : undefined;
  try {
    await props.store.rpc("plugin.team.task.retry", {
      instanceId: scope.instanceId,
      goalId: goal.id,
      batchSeq,
      taskId,
      ...(trimmed ? { note: trimmed } : {}),
      requestId: newTaskRequestId(),
    }, routing);
    if (isTaskActionStale("retry", batchSeq, taskId, scopeEpoch, token)) return;
    taskSuccess.value = t("team.task.retried");
    await loadGoalsFor(scope, { light: true });
  } catch (error) {
    if (isTaskActionStale("retry", batchSeq, taskId, scopeEpoch, token)) return;
    const mapped = taskActionErrorText(error);
    if (mapped.unavailable) taskControlUnavailable.value = true;
    taskActionErrors.value = { ...taskActionErrors.value, [key]: mapped.text };
  } finally {
    if (!isTaskActionStale("retry", batchSeq, taskId, scopeEpoch, token)) {
      const { [key]: _done, ...remaining } = retryingTasks.value;
      retryingTasks.value = remaining;
    }
  }
}

async function onBoardCancel(taskId: string): Promise<void> {
  const batchSeq = boardBatch.value?.batchSeq;
  if (batchSeq === undefined) return;
  await cancelTask(batchSeq, taskId);
}

async function onBoardRetry(taskId: string, note: string): Promise<void> {
  const batchSeq = boardBatch.value?.batchSeq;
  if (batchSeq === undefined) return;
  await retryTask(batchSeq, taskId, note);
}

const boardTaskActions = computed<FlowBoardTaskActionState | null>(() => {
  const batchSeq = boardBatch.value?.batchSeq;
  if (batchSeq === undefined || taskControlUnavailable.value || !activeGoal.value) return null;
  const busy: Record<string, "cancel" | "retry" | ""> = {};
  const errors: Record<string, string> = {};
  for (const task of boardTasks.value) {
    const state = taskBusy(batchSeq, task.id);
    if (state) busy[task.id] = state;
    const message = taskError(batchSeq, task.id);
    if (message) errors[task.id] = message;
  }
  return { busy, errors };
});

async function loadFlows(): Promise<void> {
  const scope = props.scope;
  if (!scope || !canLoadFlows.value) return;
  const epoch = ++flowsEpoch;
  const key = scopeKey(scope);
  flowsLoading.value = true;
  const routing = props.store.isConfirmedRelay() ? { instanceId: scope.instanceId } : undefined;
  try {
    const result = await props.store.rpc<{ flows?: unknown }>("plugin.team.flow.list", {
      instanceId: scope.instanceId,
    }, routing);
    if (disposed || epoch !== flowsEpoch || currentScopeKey() !== key) return;
    flows.value = normalizeFlowList(result?.flows);
    flowsUnavailable.value = false;
    flowsError.value = "";
  } catch (error) {
    if (disposed || epoch !== flowsEpoch || currentScopeKey() !== key) return;
    if (flowUnavailableError(error)) {
      flowsUnavailable.value = true;
      flows.value = [];
      flowsError.value = "";
      resetFlowEditorState();
    } else {
      flowsError.value = rpcMessage(error) || t("team.flow.loadFailed");
    }
  } finally {
    if (!disposed && epoch === flowsEpoch && currentScopeKey() === key) flowsLoading.value = false;
  }
}

function openSaveFlow(): void {
  if (!canSaveFlow.value || saveBusy.value) return;
  saveOpen.value = true;
  saveError.value = "";
  flowSuccess.value = "";
  saveName.value = (activeGoal.value?.title ?? "").trim().slice(0, FLOW_NAME_MAX);
  saveDescription.value = "";
}

function cancelSaveFlow(): void {
  if (saveBusy.value) return;
  saveOpen.value = false;
  saveError.value = "";
}

async function submitSaveFlow(): Promise<void> {
  const scope = props.scope;
  const name = saveName.value.trim();
  if (!scope || saveBusy.value) return;
  if (!name) {
    saveError.value = t("team.flow.nameRequired");
    return;
  }
  if (name.length > FLOW_NAME_MAX) {
    saveError.value = t("team.flow.nameTooLong", { max: FLOW_NAME_MAX });
    return;
  }
  const key = scopeKey(scope);
  const account = accountNamespace.value;
  const epoch = ++saveEpoch;
  saveBusy.value = true;
  saveError.value = "";
  flowSuccess.value = "";
  const routing = props.store.isConfirmedRelay() ? { instanceId: scope.instanceId } : undefined;
  try {
    const description = saveDescription.value.trim();
    const result = await props.store.rpc<{ flow?: unknown }>("plugin.team.flow.save", {
      instanceId: scope.instanceId,
      name,
      ...(description ? { description } : {}),
      fromGoalId: activeGoal.value?.id,
      ...(saveBatchSeq.value ? { batchSeq: saveBatchSeq.value } : {}),
    }, routing);
    if (disposed || epoch !== saveEpoch || currentScopeKey() !== key) return;
    const saved = normalizeFlowDetail(result?.flow);
    saveOpen.value = false;
    flowSuccess.value = t("team.flow.saved", { name: saved?.name ?? name });
    if (saved) {
      // Saving a new flow opens its editor on the newly saved version.
      resetFlowEditorState();
      if (accountNamespace.value !== account) return;
      editorOpen.value = true;
      editorTargetFlowId.value = saved.flowId;
      editorFlow.value = saved;
      editorDraft.value = createFlowDraft(saved);
      editorRestoredDraft.value = null;
      editorReturnFlowId = saved.flowId;
      focusFlowEditorHost();
    }
    await loadFlows();
  } catch (error) {
    if (disposed || epoch !== saveEpoch || currentScopeKey() !== key) return;
    saveError.value = rpcMessage(error) || t("team.flow.saveFailed");
  } finally {
    if (!disposed && epoch === saveEpoch && currentScopeKey() === key) saveBusy.value = false;
  }
}

async function toggleFlowPreview(flowId: string): Promise<void> {
  if (previewFlowId.value === flowId) {
    previewEpoch += 1;
    previewFlowId.value = null;
    previewFlow.value = null;
    previewError.value = "";
    previewLoading.value = false;
    return;
  }
  const scope = props.scope;
  if (!scope) return;
  const key = scopeKey(scope);
  const epoch = ++previewEpoch;
  previewFlowId.value = flowId;
  previewFlow.value = null;
  previewError.value = "";
  previewLoading.value = true;
  const routing = props.store.isConfirmedRelay() ? { instanceId: scope.instanceId } : undefined;
  try {
    const result = await props.store.rpc<{ flow?: unknown }>("plugin.team.flow.get", {
      instanceId: scope.instanceId,
      flowId,
    }, routing);
    if (disposed || epoch !== previewEpoch || currentScopeKey() !== key) return;
    previewFlow.value = normalizeFlowDetail(result?.flow);
  } catch (error) {
    if (disposed || epoch !== previewEpoch || currentScopeKey() !== key) return;
    previewError.value = rpcMessage(error) || t("team.flow.previewFailed");
  } finally {
    if (!disposed && epoch === previewEpoch && currentScopeKey() === key) previewLoading.value = false;
  }
}

async function runFlow(flowId: string): Promise<void> {
  const scope = props.scope;
  if (!scope || runningFlowId.value || runBlockedReason.value) return;
  if (editorSaving.value && editorIsFor(flowId)) return;
  const key = scopeKey(scope);
  const epoch = ++runEpoch;
  runningFlowId.value = flowId;
  flowSuccess.value = "";
  flowsError.value = "";
  const routing = props.store.isConfirmedRelay() ? { instanceId: scope.instanceId } : undefined;
  try {
    const result = await props.store.rpc<{ batchSeq?: number }>("plugin.team.flow.run", {
      instanceId: scope.instanceId,
      flowId,
      leadThreadId: scope.threadId,
      ...(runWorkspaceId.value ? { workspaceId: runWorkspaceId.value } : {}),
      requestId: newRequestId(),
    }, routing);
    if (disposed || epoch !== runEpoch || currentScopeKey() !== key) return;
    const batch = typeof result?.batchSeq === "number" ? result.batchSeq : null;
    flowSuccess.value = batch === null
      ? t("team.flow.runStartedNoBatch")
      : t("team.flow.runStarted", { batch });
    await loadGoalsFor(scope);
    await loadFlows();
  } catch (error) {
    if (disposed || epoch !== runEpoch || currentScopeKey() !== key) return;
    flowsError.value = runErrorText(error);
  } finally {
    if (!disposed && epoch === runEpoch && currentScopeKey() === key) runningFlowId.value = null;
  }
}

function askDeleteFlow(flowId: string): void {
  confirmEpoch += 1;
  confirmingFlowId.value = flowId;
}

function cancelDeleteFlow(): void {
  confirmEpoch += 1;
  confirmingFlowId.value = null;
}

async function deleteFlow(flowId: string): Promise<void> {
  const scope = props.scope;
  if (!scope || deletingFlowId.value || confirmingFlowId.value !== flowId) return;
  if (editorSaving.value && (editorFlow.value?.flowId === flowId || editorTargetFlowId.value === flowId)) return;
  const key = scopeKey(scope);
  const account = accountNamespace.value;
  const epoch = ++deleteEpoch;
  const confirmation = ++confirmEpoch;
  deletingFlowId.value = flowId;
  flowsError.value = "";
  const routing = props.store.isConfirmedRelay() ? { instanceId: scope.instanceId } : undefined;
  try {
    await props.store.rpc("plugin.team.flow.delete", {
      instanceId: scope.instanceId,
      flowId,
    }, routing);
    if (disposed || epoch !== deleteEpoch || currentScopeKey() !== key) return;
    if (confirmation === confirmEpoch) confirmingFlowId.value = null;
    if (previewFlowId.value === flowId) {
      previewEpoch += 1;
      previewFlowId.value = null;
      previewFlow.value = null;
      previewLoading.value = false;
      previewError.value = "";
    }
    if (editorOpen.value && (editorFlow.value?.flowId === flowId || editorTargetFlowId.value === flowId)) {
      resetFlowEditorState();
    }
    clearStoredFlowDraft(account, key, flowId);
    flows.value = flows.value.filter((flow) => flow.flowId !== flowId);
    flowSuccess.value = t("team.flow.deleted");
    await loadFlows();
  } catch (error) {
    if (disposed || epoch !== deleteEpoch || currentScopeKey() !== key) return;
    if (confirmation === confirmEpoch) confirmingFlowId.value = null;
    flowsError.value = rpcMessage(error) || t("team.flow.deleteFailed");
  } finally {
    if (!disposed && epoch === deleteEpoch && currentScopeKey() === key) deletingFlowId.value = null;
  }
}

function flowDraftCacheKey(account: string | null | undefined, key: string, flowId: string): string {
  return `${account ?? ""}|${key}|${flowId}`;
}

function readStoredFlowDraft(account: string | null | undefined, key: string, flowId: string): TeamFlowDraft | null {
  const cacheKey = flowDraftCacheKey(account, key, flowId);
  const storageKey = flowEditorDraftStorageKey(account, key, flowId);
  if (storageKey) {
    try {
      const parsed = parseFlowDraftSnapshot(window.localStorage.getItem(storageKey), flowId);
      if (parsed) {
        flowDraftCache.set(cacheKey, cloneFlowDraft(parsed));
        return parsed;
      }
    } catch {
      // Storage can be unavailable; the in-memory cache below still survives tab switches.
    }
  }
  const cached = flowDraftCache.get(cacheKey);
  return cached ? cloneFlowDraft(cached) : null;
}

function writeStoredFlowDraft(
  account: string | null | undefined,
  key: string,
  flowId: string,
  draft: TeamFlowDraft,
): void {
  if (!key || !flowId || draft.flowId !== flowId) return;
  flowDraftCache.set(flowDraftCacheKey(account, key, flowId), cloneFlowDraft(draft));
  const storageKey = flowEditorDraftStorageKey(account, key, flowId);
  if (!storageKey) return;
  try {
    window.localStorage.setItem(storageKey, serializeFlowDraftSnapshot(draft));
  } catch {
    // Keep the in-memory draft; storage failures must not interrupt editing.
  }
}

function clearStoredFlowDraft(account: string | null | undefined, key: string, flowId: string): void {
  if (!key || !flowId) return;
  flowDraftCache.delete(flowDraftCacheKey(account, key, flowId));
  const storageKey = flowEditorDraftStorageKey(account, key, flowId);
  if (!storageKey) return;
  try {
    window.localStorage.removeItem(storageKey);
  } catch {
    // Nothing else to clear when storage is unavailable.
  }
}

function editorContextCurrent(
  session: number,
  load: number,
  key: string,
  account: string | null,
  flowId: string,
): boolean {
  return !disposed
    && session === editorSessionEpoch
    && load === editorLoadEpoch
    && currentScopeKey() === key
    && accountNamespace.value === account
    && editorOpen.value
    && editorTargetFlowId.value === flowId;
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function revealAndFocus(target: HTMLElement | null, block: ScrollLogicalPosition = "nearest"): void {
  if (!target) return;
  target.scrollIntoView?.({ block, inline: "nearest", behavior: prefersReducedMotion() ? "auto" : "smooth" });
  target.focus({ preventScroll: true });
}

function focusFlowEditorHost(): void {
  void nextTick(() => {
    if (!editorOpen.value) return;
    revealAndFocus(flowEditorHost.value, "start");
  });
}

function clearNotifiedBatch(): void {
  if (notifiedBatchTimer) {
    clearTimeout(notifiedBatchTimer);
    notifiedBatchTimer = null;
  }
  notifiedBatchSeq.value = null;
}

function maybeRevealFocusRequest(attempt = 0): void {
  const request = props.focusRequest;
  if (!request || handledFocusToken === request.token) return;
  if (!props.scope || request.scopeKey !== currentScopeKey()) return;
  if (!activeGoal.value || activeGoal.value.id !== request.goalId) return;
  if (!activeProgressBatches.value.some((batch) => batch.batchSeq === request.batchSeq)) return;
  const target = panelRoot.value?.querySelector<HTMLElement>(
    `[data-test="team-progress-batch"][data-batch-seq="${request.batchSeq}"]`,
  );
  if (!target) {
    if (attempt >= 24) return;
    const token = request.token;
    const retry = () => {
      if (props.focusRequest?.token === token && handledFocusToken !== token) maybeRevealFocusRequest(attempt + 1);
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(retry);
    else setTimeout(retry, 16);
    return;
  }
  handledFocusToken = request.token;
  if (notifiedBatchTimer) clearTimeout(notifiedBatchTimer);
  notifiedBatchSeq.value = request.batchSeq;
  notifiedBatchTimer = setTimeout(() => clearNotifiedBatch(), 3200);
  emit("focus-consumed", { token: request.token });
  void nextTick(() => { revealAndFocus(target, "nearest"); });
}

function focusFlowEntry(flowId: string | null): void {
  const key = currentScopeKey();
  void nextTick(() => {
    if (editorOpen.value || currentScopeKey() !== key) return;
    const editButtons = Array.from(panelRoot.value?.querySelectorAll<HTMLElement>('[data-test="team-flow-edit"]') ?? []);
    const target = (flowId ? editButtons.find((button) => button.dataset.flowId === flowId) : null)
      ?? panelRoot.value?.querySelector<HTMLElement>('[data-test="team-flow-save-open"]')
      ?? panelRoot.value?.querySelector<HTMLElement>('[data-test="team-flows-refresh"]')
      ?? null;
    revealAndFocus(target, "nearest");
  });
}

function flowHasUnsavedDraft(flowId: string): boolean {
  if (editorIsFor(flowId) && editorDirty.value) return true;
  if (!props.scope) return false;
  return Boolean(readStoredFlowDraft(accountNamespace.value, currentScopeKey(), flowId));
}

function flowEditorSaveError(error: unknown): string {
  const code = rpcCode(error).toLowerCase();
  if (code === "unknown-rpc" || code === "plugin-disabled" || code === "method-not-found") {
    return t("team.flow.unavailable");
  }
  if (code === "flow-version-conflict") return t("team.flowEditor.saveFailed");
  return rpcMessage(error) || t("team.flowEditor.saveFailed");
}

function flowConflictServerVersion(error: unknown, fallback: number): number {
  const message = rpcMessage(error);
  const match = /current\s+(\d+)/i.exec(message);
  const parsed = match ? Number(match[1]) : NaN;
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : fallback;
}

async function openFlowEditor(flowId: string): Promise<void> {
  const scope = props.scope;
  if (!scope || !canLoadFlows.value || editorSaving.value) return;
  const key = scopeKey(scope);
  const account = accountNamespace.value;
  const session = ++editorSessionEpoch;
  const load = ++editorLoadEpoch;
  editorSaveEpoch += 1;
  editorReloadEpoch += 1;
  editorOpen.value = true;
  editorLoading.value = true;
  editorTargetFlowId.value = flowId;
  editorReturnFlowId = flowId;
  editorError.value = "";
  editorFlow.value = null;
  editorRestoredDraft.value = null;
  editorDraft.value = null;
  editorRestoredNotice.value = false;
  editorSaving.value = false;
  editorSaveError.value = "";
  editorVersionConflict.value = null;
  editorReloading.value = false;
  editorReloadError.value = "";
  focusFlowEditorHost();
  const routing = props.store.isConfirmedRelay() ? { instanceId: scope.instanceId } : undefined;
  try {
    const result = await props.store.rpc<{ flow?: unknown }>("plugin.team.flow.get", {
      instanceId: scope.instanceId,
      flowId,
    }, routing);
    if (!editorContextCurrent(session, load, key, account, flowId)) return;
    const flow = normalizeFlowDetail(result?.flow);
    if (!flow || flow.flowId !== flowId) {
      editorError.value = t("team.flow.editorLoadFailed");
      return;
    }
    editorFlow.value = flow;
    const stored = readStoredFlowDraft(account, key, flowId);
    const restored = stored && !flowDraftMatchesDetail(stored, flow) ? stored : null;
    if (stored && !restored) clearStoredFlowDraft(account, key, flowId);
    editorRestoredDraft.value = restored;
    editorDraft.value = restored ?? createFlowDraft(flow);
    editorRestoredNotice.value = Boolean(restored);
    // A restored draft saved against an older version is stale immediately:
    // reuse the conflict state instead of waiting for a doomed save round-trip.
    if (restored && restored.baseVersion !== null && restored.baseVersion !== flow.version) {
      editorVersionConflict.value = { serverVersion: flow.version };
    }
    const summary = flows.value.find((entry) => entry.flowId === flowId);
    if (!summary || summary.version !== flow.version || summary.name !== flow.name) {
      void loadFlows();
    }
  } catch (error) {
    if (!editorContextCurrent(session, load, key, account, flowId)) return;
    editorError.value = rpcMessage(error) || t("team.flow.editorLoadFailed");
  } finally {
    if (editorContextCurrent(session, load, key, account, flowId)) editorLoading.value = false;
  }
}

function editorIsFor(flowId: string): boolean {
  return editorOpen.value && (editorFlow.value?.flowId === flowId || editorTargetFlowId.value === flowId);
}

function closeFlowEditor(): void {
  if (editorSaving.value) return;
  const flowId = editorReturnFlowId ?? editorFlow.value?.flowId ?? editorTargetFlowId.value;
  resetFlowEditorState();
  focusFlowEntry(flowId);
}

function toggleFlowEditor(flowId: string): void {
  if (editorSaving.value || editorReloading.value) return;
  if (editorIsFor(flowId)) {
    closeFlowEditor();
    return;
  }
  if (editorLoading.value) return;
  void openFlowEditor(flowId);
}

function retryFlowEditor(): void {
  const flowId = editorTargetFlowId.value;
  if (flowId) void openFlowEditor(flowId);
}

function onFlowEditorDraft(next: TeamFlowDraft): void {
  const flow = editorFlow.value;
  const scope = props.scope;
  if (!flow || !scope || next.flowId !== flow.flowId) return;
  const key = scopeKey(scope);
  const account = accountNamespace.value;
  editorDraft.value = cloneFlowDraft(next);
  if (editorApplyingClean) return;
  if (editorReloading.value) {
    // A newer edit wins over an in-flight reload; the old response must not overwrite it.
    editorReloadEpoch += 1;
    editorReloading.value = false;
    editorReloadError.value = "";
  }
  if (flowDraftMatchesDetail(next, flow)) {
    clearStoredFlowDraft(account, key, flow.flowId);
  } else {
    editorRestoredNotice.value = false;
    editorSaveError.value = "";
    writeStoredFlowDraft(account, key, flow.flowId, next);
  }
}

async function saveFlowDraft(input: TeamFlowSaveInput): Promise<void> {
  const scope = props.scope;
  const flow = editorFlow.value;
  if (!scope || !flow || editorSaving.value || editorReloading.value || editorVersionConflict.value) return;
  if (input.flowId !== flow.flowId) return;
  const flowId = flow.flowId;
  const key = scopeKey(scope);
  const account = accountNamespace.value;
  const session = editorSessionEpoch;
  const save = ++editorSaveEpoch;
  const expectedVersion = input.expectedVersion ?? flow.version;
  editorSaving.value = true;
  editorSaveError.value = "";
  editorReloadError.value = "";
  editorReloadEpoch += 1;
  editorReloading.value = false;
  const routing = props.store.isConfirmedRelay() ? { instanceId: scope.instanceId } : undefined;
  try {
    const result = await props.store.rpc<{ flow?: unknown }>("plugin.team.flow.save", {
      instanceId: scope.instanceId,
      flowId,
      name: input.name,
      description: input.description,
      workspaceId: input.workspaceId,
      roles: input.roles,
      tasks: input.tasks,
      expectedVersion,
    }, routing);
    if (!editorContextCurrent(session, editorLoadEpoch, key, account, flowId) || save !== editorSaveEpoch) return;
    const saved = normalizeFlowDetail(result?.flow);
    if (!saved || saved.flowId !== flowId) {
      editorSaveError.value = t("team.flowEditor.saveFailed");
      return;
    }
    editorApplyingClean = true;
    flowEditorRef.value?.applySavedFlow(saved);
    editorApplyingClean = false;
    editorFlow.value = saved;
    editorDraft.value = createFlowDraft(saved);
    editorRestoredDraft.value = null;
    editorRestoredNotice.value = false;
    editorVersionConflict.value = null;
    editorSaveError.value = "";
    editorReloadError.value = "";
    clearStoredFlowDraft(account, key, flowId);
    flowSuccess.value = t("team.flow.saved", { name: saved.name });
    await loadFlows();
  } catch (error) {
    if (!editorContextCurrent(session, editorLoadEpoch, key, account, flowId) || save !== editorSaveEpoch) return;
    const code = rpcCode(error).toLowerCase();
    if (code === "flow-version-conflict") {
      const fallbackVersion = flowConflictServerVersion(error, flow.version + 1);
      let latest: TeamFlowDetail | null = null;
      try {
        const result = await props.store.rpc<{ flow?: unknown }>("plugin.team.flow.get", {
          instanceId: scope.instanceId,
          flowId,
        }, routing);
        if (!editorContextCurrent(session, editorLoadEpoch, key, account, flowId) || save !== editorSaveEpoch) return;
        const normalized = normalizeFlowDetail(result?.flow);
        latest = normalized && normalized.flowId === flowId ? normalized : null;
      } catch {
        if (!editorContextCurrent(session, editorLoadEpoch, key, account, flowId) || save !== editorSaveEpoch) return;
      }
      if (!editorContextCurrent(session, editorLoadEpoch, key, account, flowId) || save !== editorSaveEpoch) return;
      if (latest) {
        // Refresh the saved baseline used by Discard/Reload without touching the dirty draft.
        editorFlow.value = latest;
        editorVersionConflict.value = { serverVersion: latest.version };
        void loadFlows();
      } else {
        editorVersionConflict.value = { serverVersion: fallbackVersion };
      }
      editorSaveError.value = "";
      editorRestoredNotice.value = false;
    } else {
      editorSaveError.value = flowEditorSaveError(error);
    }
  } finally {
    if (!disposed && session === editorSessionEpoch && save === editorSaveEpoch && currentScopeKey() === key && accountNamespace.value === account) {
      editorSaving.value = false;
    }
  }
}

/** Reload only requests a fetch; the draft changes after a matching success. */
async function reloadFlowEditor(info: { flowId: string | null }): Promise<void> {
  const scope = props.scope;
  const flow = editorFlow.value;
  if (!scope || !flow || !info || info.flowId !== flow.flowId) return;
  if (editorSaving.value || editorReloading.value) return;
  const flowId = flow.flowId;
  const key = scopeKey(scope);
  const account = accountNamespace.value;
  const session = editorSessionEpoch;
  const reload = ++editorReloadEpoch;
  editorReloading.value = true;
  editorReloadError.value = "";
  const routing = props.store.isConfirmedRelay() ? { instanceId: scope.instanceId } : undefined;
  try {
    const result = await props.store.rpc<{ flow?: unknown }>("plugin.team.flow.get", {
      instanceId: scope.instanceId,
      flowId,
    }, routing);
    if (!editorContextCurrent(session, editorLoadEpoch, key, account, flowId) || reload !== editorReloadEpoch) return;
    const latest = normalizeFlowDetail(result?.flow);
    if (!latest || latest.flowId !== flowId) {
      editorReloadError.value = t("team.flowEditor.reloadFailed");
      return;
    }
    editorFlow.value = latest;
    editorVersionConflict.value = null;
    editorSaveError.value = "";
    editorReloadError.value = "";
    editorApplyingClean = true;
    flowEditorRef.value?.reloadSavedFlow(latest);
    editorApplyingClean = false;
    editorDraft.value = createFlowDraft(latest);
    editorRestoredDraft.value = null;
    editorRestoredNotice.value = false;
    clearStoredFlowDraft(account, key, flowId);
    flowSuccess.value = t("team.flowEditor.reloaded");
    void loadFlows();
  } catch (error) {
    if (!editorContextCurrent(session, editorLoadEpoch, key, account, flowId) || reload !== editorReloadEpoch) return;
    editorReloadError.value = rpcMessage(error) || t("team.flowEditor.reloadFailed");
  } finally {
    if (!disposed && session === editorSessionEpoch && reload === editorReloadEpoch && currentScopeKey() === key && accountNamespace.value === account) {
      editorReloading.value = false;
    }
  }
}

function onFlowEditorReload(info: { flowId: string | null }): void {
  void reloadFlowEditor(info);
}

function onFlowEditorDiscard(): void {
  const flow = editorFlow.value;
  const scope = props.scope;
  if (!flow || !scope || editorSaving.value || editorReloading.value) return;
  const flowId = flow.flowId;
  const key = scopeKey(scope);
  const account = accountNamespace.value;
  const conflict = editorVersionConflict.value;
  const needsLatest = Boolean(conflict && conflict.serverVersion > flow.version);
  editorReloadEpoch += 1;
  editorReloading.value = false;
  editorReloadError.value = "";
  editorSaveError.value = "";
  editorVersionConflict.value = null;
  editorRestoredDraft.value = null;
  editorRestoredNotice.value = false;
  clearStoredFlowDraft(account, key, flowId);
  editorDraft.value = createFlowDraft(flow);
  if (needsLatest) void reloadFlowEditor({ flowId });
}

function onFlowEditorSwitchBlocked(info: {
  fromFlowId: string | null;
  toFlowId: string | null;
  draft: TeamFlowDraft;
}): void {
  if (!props.scope || !info?.draft?.flowId) return;
  const key = currentScopeKey();
  const account = accountNamespace.value;
  writeStoredFlowDraft(account, key, info.draft.flowId, info.draft);
  if (editorFlow.value?.flowId === info.draft.flowId) {
    editorDraft.value = cloneFlowDraft(info.draft);
  }
}

function currentScopeKey(): string {
  return props.scope ? scopeKey(props.scope) : "";
}

function isLoadStale(epoch: number, key: string): boolean {
  return disposed || epoch !== loadEpoch || currentScopeKey() !== key;
}

function isGoalsStale(epoch: number, key: string): boolean {
  return disposed || epoch !== goalsEpoch || currentScopeKey() !== key;
}

function clearLiveTimers(): void {
  if (liveTimer !== null) {
    clearInterval(liveTimer);
    liveTimer = null;
  }
}

function invalidateScopeWork(): void {
  loadEpoch += 1;
  goalsEpoch += 1;
  writeEpoch += 1;
  clearLiveTimers();
  liveQueued = false;
  liveInFlight = false;
  loading.value = false;
  saving.value = false;
  goalsLoading.value = false;
}

function syncSelectedWorkspace(forceSaved = false): void {
  const saved = project.value.privateBot && project.value.savedValid ? project.value.savedWorkspaceId ?? "" : "";
  if (forceSaved && saved) {
    selectedWorkspaceId.value = saved;
    return;
  }
  if (!publicWorkspaces.value.some((item) => item.id === selectedWorkspaceId.value)) {
    selectedWorkspaceId.value = saved;
  }
}

async function loadProgressFor(
  scope: ThreadScope,
  goal: TeamGoalView,
  epoch: number,
  key: string,
  routing: { instanceId: string } | undefined,
): Promise<void> {
  if (!goal.id) {
    progress.value = null;
    return;
  }
  if (progress.value?.goalId && progress.value.goalId !== goal.id) progress.value = null;
  try {
    const result = await props.store.rpc<{ progress?: unknown }>("plugin.team.goal.progress", {
      instanceId: scope.instanceId,
      goalId: goal.id,
    }, routing);
    if (isGoalsStale(epoch, key)) return;
    progress.value = normalizeTeamProgress(result?.progress);
    progressUnavailable.value = false;
  } catch (error) {
    if (isGoalsStale(epoch, key)) return;
    const code = rpcCode(error).toLowerCase();
    progress.value = null;
    progressUnavailable.value = true;
    if (code === "plugin-disabled") markTeamUnavailable(scope.instanceId);
  }
}

async function loadGoalsFor(scope: ThreadScope, options: { light?: boolean } = {}): Promise<void> {
  const epoch = ++goalsEpoch;
  const key = scopeKey(scope);
  const light = options.light === true;
  if (!light) goalsLoading.value = true;
  goalsError.value = "";
  const routing = props.store.isConfirmedRelay() ? { instanceId: scope.instanceId } : undefined;
  try {
    const result = await props.store.rpc<{ goals?: TeamGoalView[] }>("plugin.team.goal.list", {
      instanceId: scope.instanceId,
      leadThreadId: scope.threadId,
      limit: 50,
    }, routing);
    if (isGoalsStale(epoch, key)) return;
    if (teamAvailabilityFor(scope.instanceId) !== "available") markTeamAvailable(scope.instanceId);
    const list = Array.isArray(result?.goals) ? result.goals : [];
    const picked = goalForThread(list, scope.threadId);
    if (!picked) {
      goals.value = [];
      progress.value = null;
      progressUnavailable.value = false;
      return;
    }
    let detailGoal = picked;
    try {
      const detail = await props.store.rpc<{ goal?: TeamGoalView }>("plugin.team.goal.get", {
        instanceId: scope.instanceId,
        goalId: picked.id,
      }, routing);
      if (isGoalsStale(epoch, key)) return;
      detailGoal = detail?.goal ?? picked;
    } catch (error) {
      if (isGoalsStale(epoch, key)) return;
      const code = rpcCode(error).toLowerCase();
      if (code === "unknown-rpc" || code === "plugin-disabled") {
        markTeamUnavailable(scope.instanceId);
        goals.value = [];
        progress.value = null;
        return;
      }
      detailGoal = picked;
    }
    goals.value = [detailGoal];
    await loadProgressFor(scope, detailGoal, epoch, key, routing);
  } catch (error) {
    if (isGoalsStale(epoch, key)) return;
    const code = rpcCode(error).toLowerCase();
    if (code === "unknown-rpc" || code === "plugin-disabled" || code === "method-not-found" || code === "not-found") {
      markTeamUnavailable(scope.instanceId);
      goals.value = [];
      progress.value = null;
    } else {
      goalsError.value = rpcMessage(error) || t("team.goalsLoadFailed");
    }
  } finally {
    if (!isGoalsStale(epoch, key) && !light) goalsLoading.value = false;
  }
}

async function writeTeam(mode: boolean, targetWorkspaceId?: string): Promise<void> {
  const scope = props.scope;
  const current = thread.value;
  if (!scope || !current || saving.value) return;
  const key = scopeKey(scope);
  const epoch = ++writeEpoch;
  const state = project.value;
  if (mode && state.privateBot) {
    const target = targetWorkspaceId?.trim();
    if (!target || !publicWorkspaces.value.some((workspace) => workspace.id === target)) {
      notice.value = {
        tone: "error",
        text: state.savedWorkspaceId ? t("team.projectUnavailable") : t("team.projectRequired"),
      };
      return;
    }
    if (activeGoal.value?.executionWorkspaceId && target !== activeGoal.value.executionWorkspaceId) {
      notice.value = { tone: "error", text: t("team.projectLocked") };
      return;
    }
  }
  const settings: Record<string, unknown> = { teamMode: mode };
  if (mode && state.privateBot) settings.teamWorkspaceId = targetWorkspaceId;
  saving.value = true;
  notice.value = null;
  try {
    await props.store.updateThread(scope, {
      expectedRevision: current.revision,
      settings: settings as never,
    });
    if (disposed || epoch !== writeEpoch || currentScopeKey() !== key) return;
    if (mode && state.privateBot && targetWorkspaceId) selectedWorkspaceId.value = targetWorkspaceId;
    await loadGoalsFor(scope);
    // Turning Team on must leave the saved-flow list current, not stale.
    if (!disposed && currentScopeKey() === key) await loadFlows();
  } catch (error) {
    if (disposed || epoch !== writeEpoch || currentScopeKey() !== key) return;
    if (rpcCode(error) === "revision-conflict") {
      await props.store.loadThread(scope).catch(() => undefined);
      if (disposed || epoch !== writeEpoch || currentScopeKey() !== key) return;
      notice.value = { tone: "error", kind: "conflict", text: t("team.conflict") };
    } else {
      notice.value = { tone: "error", text: rpcMessage(error) || t("team.saveFailed") };
    }
  } finally {
    if (!disposed && epoch === writeEpoch && currentScopeKey() === key) saving.value = false;
  }
}

async function exitTeam(): Promise<void> {
  if (saving.value || !canExitTeam.value) return;
  await writeTeam(false);
}

async function resumeTeam(): Promise<void> {
  if (saving.value || !canResumeTeam.value || !props.scope || !thread.value) return;
  if (project.value.privateBot) {
    const goalWorkspace = activeGoal.value?.executionWorkspaceId;
    const target = goalWorkspace && publicWorkspaces.value.some((workspace) => workspace.id === goalWorkspace)
      ? goalWorkspace
      : selectedValid.value
        ? selectedWorkspaceId.value
        : project.value.savedValid
          ? project.value.savedWorkspaceId
          : undefined;
    if (!target) {
      notice.value = {
        tone: "error",
        text: project.value.savedWorkspaceId ? t("team.projectUnavailable") : t("team.projectRequired"),
      };
      return;
    }
    await writeTeam(true, target);
    return;
  }
  await writeTeam(true);
}

async function applyProject(): Promise<void> {
  if (projectActionDisabled.value || goalProjectLocked.value) return;
  await writeTeam(true, selectedWorkspaceId.value);
}

async function refresh(): Promise<void> {
  if (safeMode.value) return;
  await loadAll({ probe: true });
}

async function retryPlugin(): Promise<void> {
  const scope = props.scope;
  if (!scope || safeMode.value) return;
  await refreshTeamAvailability(props.store, scope.instanceId, { threadId: scope.threadId });
}

/**
 * A host entry click only opens the panel. The panel never silently overrides
 * a mode the user explicitly chose — resuming Team is an explicit button.
 */
async function maybeAutoActivate(): Promise<void> {
  const token = props.activationToken;
  if (token === null || token === undefined) return;
  const key = String(token);
  if (handledActivation === key) return;
  if (loading.value) return;
  handledActivation = key;
  if (typeof token === "number") emit("activation-consumed", { tabId: props.tabId, token });
  if (remoteUnavailable.value || pluginAvailable.value !== true || !thread.value || !props.scope || loadError.value) return;
  syncSelectedWorkspace();
}

async function refreshLive(): Promise<void> {
  if (!canLiveRefresh.value || goalsError.value) return;
  if (liveInFlight) {
    liveQueued = true;
    return;
  }
  const scope = props.scope;
  if (!scope) return;
  liveInFlight = true;
  try {
    await loadGoalsFor(scope, { light: true });
  } finally {
    liveInFlight = false;
    if (liveQueued) {
      liveQueued = false;
      if (canLiveRefresh.value && !goalsError.value) void refreshLive();
    }
  }
}

function syncPolling(): void {
  if (!shouldPoll.value) {
    clearLiveTimers();
    return;
  }
  if (liveTimer !== null) return;
  liveTimer = setInterval(() => {
    if (!shouldPoll.value) {
      clearLiveTimers();
      return;
    }
    void refreshLive();
  }, TEAM_LIVE_REFRESH_MS);
}

async function loadAll(options: { probe?: boolean } = {}): Promise<void> {
  const scope = props.scope;
  const epoch = ++loadEpoch;
  goalsEpoch += 1;
  clearLiveTimers();
  liveQueued = false;
  liveInFlight = false;
  const key = scope ? scopeKey(scope) : "";
  loading.value = true;
  notice.value = null;
  loadError.value = "";
  goalsError.value = "";
  progressUnavailable.value = false;
  goals.value = [];
  workspaces.value = [];
  progress.value = null;
  selectedWorkspaceId.value = "";
  if (!scope) {
    loading.value = false;
    return;
  }
  if (safeMode.value) {
    loading.value = false;
    return;
  }
  if (remoteUnavailable.value) {
    loading.value = false;
    await maybeAutoActivate();
    return;
  }
  const availability = teamAvailabilityFor(scope.instanceId);
  if (options.probe !== false && availability !== "available") {
    const result = await refreshTeamAvailability(props.store, scope.instanceId, { threadId: scope.threadId });
    if (isLoadStale(epoch, key)) return;
    if (result !== "available") {
      loading.value = false;
      await maybeAutoActivate();
      return;
    }
  }
  try {
    if (!props.store.pane(scope)?.thread) {
      await props.store.loadThread(scope);
      if (isLoadStale(epoch, key)) return;
      if (remoteUnavailable.value) {
        loading.value = false;
        await maybeAutoActivate();
        return;
      }
    }
    const target = props.store.executionInstanceIdFor(scope);
    if (target !== scope.instanceId) {
      loading.value = false;
      await maybeAutoActivate();
      return;
    }
    const wsResult = await props.store.rpc<{ workspaces?: Workspace[] }>("workspaces.list", {
      instanceId: scope.instanceId,
      ...(target !== scope.instanceId ? { executionInstanceId: target } : {}),
    });
    if (isLoadStale(epoch, key)) return;
    workspaces.value = Array.isArray(wsResult?.workspaces) ? wsResult.workspaces : [];
    syncSelectedWorkspace(true);
    await loadGoalsFor(scope);
    if (isLoadStale(epoch, key)) return;
    loading.value = false;
    await maybeAutoActivate();
    await loadFlows();
  } catch (error) {
    if (isLoadStale(epoch, key)) return;
    loadError.value = rpcMessage(error) || t("team.loadFailed");
    loading.value = false;
    await maybeAutoActivate();
  }
}

watch(
  () => (props.scope ? scopeKey(props.scope) : ""),
  (next, previous) => {
    if (previous !== undefined && next !== previous) {
      const oldToken = props.activationToken;
      if (oldToken !== null && oldToken !== undefined) {
        handledActivation = String(oldToken);
        if (typeof oldToken === "number") emit("activation-consumed", { tabId: props.tabId, token: oldToken });
      }
      writeEpoch += 1;
      goalsEpoch += 1;
      confirmEpoch += 1;
      saving.value = false;
      resetFlowState();
      resetTaskActionState();

      flows.value = [];
      goals.value = [];
      workspaces.value = [];
      progress.value = null;
      handledFocusToken = null;
      clearNotifiedBatch();
      notice.value = null;
      loadError.value = "";
      goalsError.value = "";
      clearLiveTimers();
    }
    void loadAll();
  },
  { immediate: true },
);

watch(accountNamespace, (next, previous) => {
  if (previous === undefined || next === previous) return;
  resetFlowState();
  resetTaskActionState();
  flows.value = [];
  flowsUnavailable.value = false;
  if (props.active) void loadAll({ probe: false });
});

watch(
  () => props.activationToken,
  () => { void maybeAutoActivate(); },
  { immediate: true },
);

watch(
  () => [
    props.focusRequest?.token,
    props.focusRequest?.scopeKey,
    props.focusRequest?.goalId,
    props.focusRequest?.batchSeq,
    activeGoal.value?.id ?? "",
    activeProgressBatches.value.map((batch) => batch.batchSeq).join(","),
  ],
  () => { maybeRevealFocusRequest(); },
  { immediate: true, flush: "post" },
);

watch(
  () => [pluginAvailability.value, remoteUnavailable.value] as const,
  ([availability, remote], previous) => {
    if (!previous) return;
    if (remote) {
      invalidateScopeWork();
      resetFlowState();
      resetTaskActionState();
      return;
    }
    if (availability === "unavailable") {
      invalidateScopeWork();
      resetFlowState();
      resetTaskActionState();
      goals.value = [];
      workspaces.value = [];
      progress.value = null;

      flows.value = [];
      flowsUnavailable.value = false;
      notice.value = null;
      loadError.value = "";
      goalsError.value = "";
      return;
    }
    if (availability === "available" && (previous[0] === "unavailable" || previous[1] === true)) {
      if (!loading.value) void loadAll({ probe: false });
    }
  },
);

watch(
  () => props.active,
  (active, previous) => {
    if (active && previous === false && props.scope && pluginAvailable.value === true) {
      void loadAll({ probe: false });
    }
  },
);

watch(liveSignature, (next, previous) => {
  if (previous === undefined || next === previous) return;
  if (!props.active || !canLiveRefresh.value || goalsError.value) return;
  void refreshLive();
});

watch(shouldPoll, () => { syncPolling(); }, { immediate: true });

watch(
  () => [project.value.privateBot, project.value.savedWorkspaceId, project.value.savedValid, thread.value?.workspaceId] as const,
  () => { syncSelectedWorkspace(); },
);

onBeforeUnmount(() => {
  const token = props.activationToken;
  if (token !== null && token !== undefined && handledActivation !== String(token) && typeof token === "number") {
    emit("activation-consumed", { tabId: props.tabId, token });
  }
  disposed = true;
  loadEpoch += 1;
  goalsEpoch += 1;
  writeEpoch += 1;
  confirmEpoch += 1;
  resetFlowState();
  resetTaskActionState();
  clearNotifiedBatch();

  clearLiveTimers();
});
</script>

<template>
  <div ref="panelRoot" class="team-panel thin-scroll" data-test="team-panel" :data-tab-id="tabId">
    <header class="team-panel-head">
      <div class="team-panel-title">
        <span class="team-panel-mark" aria-hidden="true"><UsersRound :size="16" /></span>
        <div>
          <h2>{{ t("team.title") }}</h2>
          <p>{{ t("team.subtitle") }}</p>
        </div>
      </div>
      <span
        v-if="!remoteUnavailable && pluginAvailable !== false"
        class="team-mode-badge"
        :class="`is-${modeState}`"
        data-test="team-mode-status"
        :data-team-mode="modeState"
        role="status"
      >{{ modeStatusLabel }}</span>
    </header>

    <p v-if="remoteUnavailable" class="team-unavailable" data-test="team-remote-unavailable" role="status">
      {{ t("team.remoteUnavailable") }}
    </p>
    <div v-else-if="pluginAvailable === false" class="team-unavailable" data-test="team-unavailable" role="status">
      <p>{{ t("team.unavailable") }}</p>
      <button type="button" class="team-inline-action" data-test="team-plugin-retry" @click="retryPlugin">{{ t("team.retry") }}</button>
    </div>

    <template v-else>
      <p v-if="loading" class="team-muted" data-test="team-loading">{{ t("team.loading") }}</p>
      <template v-else>
        <p
          v-if="notice"
          class="team-notice"
          :class="`is-${notice.tone}`"
          :data-test="notice.kind === 'conflict' ? 'team-conflict' : 'team-notice'"
          :role="notice.tone === 'error' ? 'alert' : 'status'"
        >{{ notice.text }}</p>

        <div
          v-if="!remoteUnavailable && !loading"
          class="team-mode-bar"
          data-test="team-mode-bar"
        >
          <p v-if="modeSummary" class="team-mode-summary" data-test="team-mode-summary">{{ modeSummary }}</p>
          <button
            v-if="canExitTeam"
            type="button"
            class="team-mode-action"
            data-test="team-mode-action"
            :disabled="saving"
            @click="exitTeam"
          >{{ t("team.exit") }}</button>
          <button
            v-else-if="canResumeTeam"
            type="button"
            class="team-mode-action is-primary"
            data-test="team-mode-action"
            :disabled="saving"
            @click="resumeTeam"
          >{{ t("team.resume") }}</button>
        </div>

        <section v-if="loadError" class="team-card team-load-error" data-test="team-load-error" role="alert">
          <p>{{ loadError }}</p>
          <button type="button" class="team-inline-action" data-test="team-load-retry" @click="refresh">{{ t("team.retry") }}</button>
        </section>

        <template v-else>
        <section class="team-card team-project-card" data-test="team-project">
          <div class="team-card-head">
            <h3>{{ t("team.project") }}</h3>
            <span v-if="goalProjectLocked" class="team-project-state is-locked" data-test="team-project-state">
              {{ t("team.projectLockedLabel") }}
            </span>
            <span v-else-if="project.privateBot && project.issue !== 'none'" class="team-project-state" data-test="team-project-state">
              {{ projectIssueLabel }}
            </span>
          </div>
          <p class="team-project-current" data-test="team-project-current">{{ currentProjectLabel }}</p>
          <p v-if="goalProjectLocked" class="team-hint is-warning" data-test="team-project-locked">
            {{ t("team.projectLocked") }}
          </p>
          <p v-else-if="project.privateBot && project.issue === 'required'" class="team-hint is-warning" data-test="team-project-required">
            {{ t("team.projectRequired") }}
          </p>
          <p v-else-if="project.privateBot && project.issue === 'unavailable'" class="team-hint is-error" data-test="team-project-unavailable">
            {{ t("team.projectUnavailable") }}
          </p>

          <template v-if="project.privateBot">
            <p v-if="!goalProjectLocked && !publicWorkspaces.length" class="team-hint is-error" data-test="team-no-projects">
              {{ t("team.noPublicProjects") }}
            </p>
            <template v-else-if="publicWorkspaces.length">
              <label class="team-select-field">
                <span>{{ t("team.selectProject") }}</span>
                <select
                  v-model="selectedWorkspaceId"
                  class="team-select"
                  data-test="team-project-select"
                  :disabled="saving || goalProjectLocked"
                >
                  <option value="" disabled>{{ t("team.selectProjectPlaceholder") }}</option>
                  <option v-for="workspace in publicWorkspaces" :key="workspace.id" :value="workspace.id">
                    {{ workspace.name }}
                  </option>
                </select>
              </label>
              <button
                type="button"
                class="team-primary"
                data-test="team-project-apply"
                :disabled="projectActionDisabled"
                @click="applyProject"
              >
                {{ projectActionLabel }}
              </button>
            </template>
          </template>
        </section>

        <section v-if="thread" class="team-card team-roster-host">
          <TeamRosterEditor :store="props.store" :scope="props.scope" :thread="thread" :locale="uiLocale" />
        </section>

        <template v-if="enabled || activeGoal">
          <div v-if="goalsError" class="team-notice is-error" data-test="team-goals-error" role="alert">
            <span>{{ goalsError }}</span>
            <button type="button" class="team-inline-action" data-test="team-refresh" @click="refresh">{{ t("team.retry") }}</button>
          </div>

          <template v-else>
          <section v-if="enabled && !hasPlan && !activeGoal" class="team-card team-ready" data-test="team-ready">
            <div class="team-ready-head">
              <h3>{{ t("team.readyTitle") }}</h3>
              <button
                type="button"
                class="team-icon-button"
                data-test="team-refresh"
                :disabled="goalsLoading"
                :aria-busy="goalsLoading ? 'true' : undefined"
                :aria-label="t('team.refresh')"
                :title="t('team.refresh')"
                @click="refresh"
              >
                <RefreshCw :size="14" :class="{ 'is-spinning': goalsLoading }" aria-hidden="true" />
              </button>
            </div>
            <p>{{ t("team.readyBody") }}</p>
            <p class="team-ready-project">
              <span>{{ t("team.project") }}</span>
              <strong>{{ currentProjectLabel }}</strong>
            </p>
          </section>

          <section v-else-if="activeGoal" class="team-goal" data-test="team-goal">
            <header class="team-card team-goal-head">
              <div>
                <h3 data-test="team-goal-title">{{ activeGoal.title || t("team.goal") }}</h3>
                <p class="team-goal-project" data-test="team-goal-project">
                  <span>{{ t("team.project") }}</span>
                  <strong>{{ goalProjectLabel }}</strong>
                </p>
              </div>
              <button
                type="button"
                class="team-icon-button"
                data-test="team-refresh"
                :aria-label="t('team.refresh')"
                :title="t('team.refresh')"
                :disabled="goalsLoading"
                :aria-busy="goalsLoading ? 'true' : undefined"
                @click="refresh"
              >
                <RefreshCw :size="14" :class="{ 'is-spinning': goalsLoading }" aria-hidden="true" />
              </button>
            </header>

            <div v-if="planSummaries.length" class="team-plan-meta" data-test="team-plan-meta">
              <div class="team-plan-chips" data-test="team-plans">
                <span v-for="(plan, index) in planSummaries" :key="`${plan.source ?? 'plan'}-${index}`" class="team-plan-chip">
                  <span>{{ plan.source || plan.title || t("team.plan") }}</span>
                  <em v-if="plan.status">{{ statusLabel(plan.status) }}</em>
                </span>
              </div>
              <span v-if="planSummaries.length > 1" class="team-batch-count" data-test="team-plan-batches">
                {{ t("team.batchCount", { count: planSummaries.length }) }}
              </span>
            </div>

            <section class="team-card team-roles" data-test="team-roles">
              <h3>{{ t("team.roles") }}</h3>
              <p v-if="goalsLoading && !activeRoles.length" class="team-muted">{{ t("team.loading") }}</p>
              <p v-else-if="!activeRoles.length" class="team-muted" data-test="team-no-roles">{{ t("team.noRoles") }}</p>
              <ul v-else class="team-role-list">
                <li v-for="(role, index) in activeRoles" :key="role.id ?? role.key ?? index" class="team-role-row" data-test="team-role" :data-role-key="role.key ?? role.id">
                  <div class="team-role-head">
                    <strong>{{ role.title?.trim() || role.key || role.id }}</strong>
                    <span v-if="role.key && role.title" class="team-role-key">{{ role.key }}</span>
                  </div>
                  <p v-if="role.responsibility" class="team-role-duty" data-test="team-role-responsibility">{{ role.responsibility }}</p>
                </li>
              </ul>
            </section>

            <section class="team-card team-tasks" data-test="team-tasks">
              <h3>{{ t("team.tasks") }}</h3>
              <p v-if="goalsLoading && !activeTasks.length" class="team-muted">{{ t("team.loading") }}</p>
              <p v-else-if="!activeTasks.length" class="team-muted" data-test="team-no-tasks">{{ t("team.noTasks") }}</p>
              <ul v-else class="team-task-list">
                <li v-for="(task, index) in activeTasks" :key="`${task.id}:${index}`" class="team-task-row" data-test="team-task" :data-task-id="task.id">
                  <div class="team-task-head">
                    <strong>{{ task.title?.trim() || task.id }}</strong>
                    <span v-if="taskStatus(task)" class="team-status-badge" :class="`is-${String(taskStatus(task)).toLowerCase()}`" data-test="team-task-status">
                      {{ statusLabel(taskStatus(task)) }}
                    </span>
                  </div>
                  <p class="team-task-meta">{{ t("team.role") }} · {{ roleTitle(task.roleId) }}</p>
                  <p class="team-task-deps" data-test="team-task-deps">
                    <template v-if="task.dependsOn.length">{{ t("team.dependsOn") }}: {{ dependsLabel(task) }}</template>
                    <template v-else>{{ t("team.noDependencies") }}</template>
                  </p>
                </li>
              </ul>
            </section>

            <section class="team-card team-flow" data-test="team-flow-board">
              <header class="team-flow-head">
                <div class="team-flow-head-text">
                  <h3>{{ t("team.flow.title") }}</h3>
                  <p class="team-hint">{{ t("team.flow.flowsHint") }}</p>
                </div>
                <button
                  v-if="canSaveFlow"
                  type="button"
                  class="team-inline-button"
                  data-test="team-flow-save-open"
                  :disabled="saveBusy"
                  @click="openSaveFlow"
                >{{ t("team.flow.save") }}</button>
              </header>

              <form
                v-if="saveOpen"
                class="team-flow-save-form"
                data-test="team-flow-save-form"
                @submit.prevent="submitSaveFlow"
              >
                <label class="team-flow-field">
                  <span>{{ t("team.flow.name") }}</span>
                  <input
                    v-model="saveName"
                    type="text"
                    data-test="team-flow-save-name"
                    :placeholder="t('team.flow.namePlaceholder')"
                    :disabled="saveBusy"
                    maxlength="120"
                  >
                </label>
                <label class="team-flow-field">
                  <span>{{ t("team.flow.description") }}</span>
                  <input
                    v-model="saveDescription"
                    type="text"
                    data-test="team-flow-save-description"
                    :placeholder="t('team.flow.descriptionPlaceholder')"
                    :disabled="saveBusy"
                    maxlength="280"
                  >
                </label>
                <p v-if="saveError" class="team-flow-error" data-test="team-flow-save-error" role="alert">{{ saveError }}</p>
                <div class="team-flow-form-actions">
                  <button type="button" class="team-inline-action" data-test="team-flow-save-cancel" :disabled="saveBusy" @click="cancelSaveFlow">
                    {{ t("team.flow.cancel") }}
                  </button>
                  <button type="submit" class="team-inline-button" data-test="team-flow-save-submit" :disabled="saveBusy">
                    {{ t("team.flow.submit") }}
                  </button>
                </div>
              </form>

              <TeamFlowCanvas
                :tasks="boardTasks"
                :roles="boardRoles"
                :task-actions="boardTaskActions"
                test-id="team-flow-canvas"
                :empty-label="t('team.flow.empty')"
                @task-cancel="onBoardCancel"
                @task-retry="onBoardRetry"
              />
              <p v-if="taskControlUnavailable" class="team-hint is-warning" data-test="team-flow-task-unavailable">{{ t("team.task.unavailable") }}</p>
            </section>

            <section v-if="activeProgressBatches.length" class="team-card team-progress" data-test="team-progress">
              <h3>{{ t("team.progress") }}</h3>
              <p v-if="taskSuccess" class="team-flow-success" data-test="team-task-success" role="status">{{ taskSuccess }}</p>
              <p v-if="taskControlUnavailable" class="team-hint is-warning" data-test="team-task-unavailable">{{ t("team.task.unavailable") }}</p>
              <ul class="team-progress-list">
                <li
                  v-for="batch in activeProgressBatches"
                  :key="`batch:${batch.batchSeq}`"
                  class="team-progress-batch"
                  :class="{ 'is-notified': notifiedBatchSeq === batch.batchSeq }"
                  data-test="team-progress-batch"
                  :data-batch-seq="String(batch.batchSeq)"
                  tabindex="-1"
                >
                  <div class="team-progress-head">
                    <strong>{{ t("team.batch") }} {{ batch.batchSeq }}</strong>
                    <span v-if="batch.status" class="team-status-badge" :class="`is-${batch.status.toLowerCase()}`" data-test="team-progress-status">
                      {{ statusLabel(batch.status) }}
                    </span>
                  </div>
                  <p v-if="batch.reportStatus" class="team-progress-report" data-test="team-progress-report-status">
                    {{ reportStatusLabel(batch.reportStatus) }}
                    <template v-if="batch.reportOutcome"> · {{ statusLabel(batch.reportOutcome) }}</template>
                  </p>
                  <p v-if="batch.reportReason" class="team-progress-reason" data-test="team-progress-report-reason">{{ batch.reportReason }}</p>
                  <ul class="team-progress-tasks">
                    <li
                      v-for="task in batch.tasks"
                      :key="`batch:${batch.batchSeq}:task:${task.id}`"
                      class="team-progress-task"
                      data-test="team-progress-task"
                      :data-task-id="task.id"
                      :data-batch-seq="String(batch.batchSeq)"
                    >
                      <div class="team-task-head">
                        <strong>{{ task.title?.trim() || task.id }}</strong>
                        <span v-if="task.status" class="team-status-badge" :class="`is-${task.status.toLowerCase()}`" data-test="team-progress-task-status">
                          {{ statusLabel(task.status) }}
                        </span>
                      </div>
                      <p v-if="task.resultSummary" class="team-progress-summary" data-test="team-progress-summary">
                        <span>{{ t("team.progressResult") }}:</span> {{ task.resultSummary }}
                      </p>
                      <p v-if="task.error" class="team-progress-error" data-test="team-progress-error">{{ task.error }}</p>
                      <TeamTaskActions
                        v-if="!taskControlUnavailable && activeGoal"
                        :status="task.status"
                        :busy="progressTaskBusy(batch.batchSeq, task.id)"
                        :error="progressTaskError(batch.batchSeq, task.id)"
                        @cancel="cancelTask(batch.batchSeq, task.id)"
                        @retry="(note) => retryTask(batch.batchSeq, task.id, note)"
                      />
                    </li>
                  </ul>
                </li>
              </ul>
            </section>

            <section v-if="batchReports.length" class="team-card team-reports" data-test="team-reports">
              <h3>{{ t("team.batchReports") }}</h3>
              <ul class="team-report-list">
                <li v-for="(report, index) in batchReports" :key="report.id ?? index" class="team-report-row" data-test="team-batch-report">
                  <div class="team-report-head">
                    <strong>{{ report.title || report.source || report.id || t("team.batch") }}</strong>
                    <span v-if="report.status" class="team-status-badge" data-test="team-batch-status">{{ statusLabel(report.status) }}</span>
                  </div>
                  <p v-if="report.summary" class="team-report-summary" data-test="team-batch-summary">{{ report.summary }}</p>
                </li>
              </ul>
            </section>
          </section>

          </template>

        </template>
        </template>
        <section v-if="canLoadFlows && !flowsUnavailable" class="team-card team-flows" data-test="team-flows">
          <header class="team-flow-head">
            <h3>{{ t("team.flow.flows") }}</h3>
            <button
              type="button"
              class="team-icon-button"
              data-test="team-flows-refresh"
              :aria-label="t('team.refresh')"
              :title="t('team.refresh')"
              :disabled="flowsLoading"
              :aria-busy="flowsLoading ? 'true' : undefined"
              @click="loadFlows"
            >
              <RefreshCw :size="14" :class="{ 'is-spinning': flowsLoading }" aria-hidden="true" />
            </button>
          </header>
          <section
            v-if="editorOpen"
            ref="flowEditorHost"
            class="team-flow-editor-host"
            data-test="team-flow-editor-host"
            :data-flow-id="editorFlow?.flowId ?? editorTargetFlowId ?? ''"
            tabindex="-1"
            :aria-label="editorHostName
              ? `${t('team.flowEditor.title')}: ${editorHostName}`
              : t('team.flowEditor.title')"
          >
            <header class="team-flow-editor-host-head">
              <div class="team-flow-editor-host-title">
                <span class="team-flow-editor-kicker">{{ t("team.flow.edit") }}</span>
                <strong data-test="team-flow-editor-host-name">{{ editorHostName }}</strong>
              </div>
              <button
                type="button"
                class="team-inline-action"
                data-test="team-flow-editor-close"
                :disabled="editorSaving || editorReloading"
                @click="closeFlowEditor"
              >{{ t("team.flow.editClose") }}</button>
            </header>
            <p v-if="editorLoading" class="team-muted" data-test="team-flow-editor-loading">{{ t("team.flow.editorLoading") }}</p>
            <div v-else-if="editorError" class="team-flow-error" data-test="team-flow-editor-load-error" role="alert">
              <span>{{ editorError }}</span>
              <button type="button" class="team-inline-action" data-test="team-flow-editor-retry" @click="retryFlowEditor">
                {{ t("team.retry") }}
              </button>
            </div>
            <template v-else-if="editorFlow">
              <p v-if="editorRestoredNotice" class="team-flow-success" data-test="team-flow-editor-draft-restored" role="status">
                {{ t("team.flowEditor.draftRestored") }}
              </p>
              <p v-if="editorDirty" class="team-flow-editor-note" data-test="team-flow-editor-run-note">
                {{ t("team.flowEditor.runSavedNote") }}
              </p>
              <p v-if="editorReloadError" class="team-flow-error" data-test="team-flow-editor-reload-error" role="alert">
                {{ editorReloadError }}
              </p>
              <TeamFlowEditor
                ref="flowEditorRef"
                :key="editorIdentityKey"
                :flow="editorFlow"
                :restored-draft="editorRestoredDraft"
                :saving="editorSaving"
                :reloading="editorReloading"
                :save-error="editorSaveError"
                :version-conflict="editorVersionConflict"
                test-id="team-flow-editor"
                @update:draft="onFlowEditorDraft"
                @save="saveFlowDraft"
                @reload="onFlowEditorReload"
                @discard="onFlowEditorDiscard"
                @switch-blocked="onFlowEditorSwitchBlocked"
              />
            </template>
          </section>
          <!-- Saved flows are instance data, so their outcome belongs here: a blank
               conversation or a Team-off conversation has no goal section to show it. -->
          <p v-if="flowSuccess" class="team-flow-success" data-test="team-flow-success" role="status">{{ flowSuccess }}</p>
          <p v-if="flowsError" class="team-flow-error" data-test="team-flow-error" role="alert">{{ flowsError }}</p>
          <p v-if="flowsLoading && !flows.length" class="team-muted" data-test="team-flows-loading">{{ t("team.flow.loading") }}</p>
          <p v-else-if="!flows.length" class="team-muted" data-test="team-flows-empty">{{ t("team.flow.flowsEmpty") }}</p>
          <ul v-else class="team-flow-list">
            <li v-for="flow in flows" :key="flow.flowId" class="team-flow-card" data-test="team-flow-card" :data-flow-id="flow.flowId">
              <div class="team-flow-card-head">
                <strong>{{ flow.name }}</strong>
                <span class="team-flow-card-state">{{ flowStatusLabel(flow.lastRunStatus) }}</span>
              </div>
              <p v-if="flow.description" class="team-flow-card-desc">{{ flow.description }}</p>
              <p class="team-flow-card-meta">
                <span data-test="team-flow-card-nodes">{{ t("team.flow.nodesShort", { count: flow.taskCount }) }}</span>
                <span data-test="team-flow-card-roles">{{ t("team.flow.rolesShort", { count: flow.roleCount }) }}</span>
                <span
                  v-if="!editorIsFor(flow.flowId) && flowHasUnsavedDraft(flow.flowId)"
                  class="team-flow-draft-badge"
                  data-test="team-flow-draft-badge"
                >{{ t("team.flow.draftBadge") }}</span>
              </p>
              <div class="team-flow-card-actions">
                <button
                  type="button"
                  class="team-inline-action"
                  data-test="team-flow-edit"
                  :data-flow-id="flow.flowId"
                  :aria-pressed="editorIsFor(flow.flowId)"
                  :disabled="editorSaving || editorLoading || editorReloading"
                  @click="toggleFlowEditor(flow.flowId)"
                >
                  {{ editorIsFor(flow.flowId) ? t("team.flow.editClose") : t("team.flow.edit") }}
                </button>
                <button type="button" class="team-inline-action" data-test="team-flow-preview" @click="toggleFlowPreview(flow.flowId)">
                  {{ previewFlowId === flow.flowId ? t("team.flow.previewHide") : t("team.flow.preview") }}
                </button>
                <button
                  type="button"
                  class="team-inline-button"
                  data-test="team-flow-run"
                  :disabled="Boolean(runBlockedReason) || runningFlowId === flow.flowId || (editorSaving && editorIsFor(flow.flowId))"
                  :title="runBlockedReason || (editorSaving && editorIsFor(flow.flowId) ? t('team.flow.runSaving') : undefined)"
                  @click="runFlow(flow.flowId)"
                >
                  {{ runningFlowId === flow.flowId ? t("team.flow.running") : t("team.flow.run") }}
                </button>
                <button
                  type="button"
                  class="team-inline-action is-danger"
                  data-test="team-flow-delete"
                  :disabled="editorSaving && editorIsFor(flow.flowId)"
                  @click="askDeleteFlow(flow.flowId)"
                >
                  {{ t("team.flow.delete") }}
                </button>
              </div>
              <p v-if="runBlockedReason" class="team-hint is-warning" data-test="team-flow-run-blocked">{{ runBlockedReason }}</p>
              <p v-else-if="runProjectHint" class="team-hint is-warning" data-test="team-flow-run-hint">{{ runProjectHint }}</p>

              <div v-if="confirmingFlowId === flow.flowId" class="team-flow-confirm" data-test="team-flow-delete-confirm">
                <p data-test="team-flow-delete-confirm-text">{{ flowHasUnsavedDraft(flow.flowId) ? t("team.flow.deleteConfirmWithDraft") : t("team.flow.deleteConfirm") }}</p>
                <div class="team-flow-form-actions">
                  <button type="button" class="team-inline-action" data-test="team-flow-delete-cancel" :disabled="deletingFlowId === flow.flowId" @click="cancelDeleteFlow">
                    {{ t("team.flow.deleteCancel") }}
                  </button>
                  <button type="button" class="team-inline-button is-danger" data-test="team-flow-delete-confirm-button" :disabled="deletingFlowId === flow.flowId" @click="deleteFlow(flow.flowId)">
                    {{ t("team.flow.deleteConfirmAction") }}
                  </button>
                </div>
              </div>

              <div v-if="previewFlowId === flow.flowId" class="team-flow-preview">
                <p v-if="previewLoading" class="team-muted">{{ t("team.loading") }}</p>
                <p v-else-if="previewError" class="team-flow-error" data-test="team-flow-preview-error" role="alert">{{ previewError }}</p>
                <TeamFlowCanvas
                  v-else-if="previewFlow"
                  :tasks="previewTasks"
                  :roles="previewRoles"
                  test-id="team-flow-preview-panel"
                />
              </div>
            </li>
          </ul>
        </section>
      </template>
    </template>
  </div>
</template>

<style scoped>
.team-panel {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  min-width: 0;
  max-width: 100%;
  flex: 1 1 auto;
  overflow-x: hidden;
  overflow-y: auto;
  padding: 0.75rem 0.75rem 1rem;
  color: var(--fg);
  overflow-wrap: anywhere;
}
.team-panel-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.75rem;
  min-width: 0;
}
.team-panel-title { display: flex; align-items: flex-start; gap: 0.625rem; min-width: 0; }
.team-panel-mark {
  display: grid;
  flex: none;
  width: 2rem;
  height: 2rem;
  place-items: center;
  border-radius: 0.625rem;
  background: var(--fill-hover);
  color: var(--fg-muted);
}
.team-panel-title h2 { margin: 0; font-size: 0.9375rem; line-height: 1.3; font-weight: 650; }
.team-panel-title p { margin: 0.1875rem 0 0; color: var(--fg-muted); font-size: 0.75rem; line-height: 1.4; }
.team-switch {
  position: relative;
  display: inline-flex;
  flex: none;
  width: 2.75rem;
  height: 1.625rem;
  align-items: center;
  padding: 0.1875rem;
  border: 1px solid var(--hairline);
  border-radius: 999px;
  background: var(--fill-track, var(--fill-hover));
  cursor: pointer;
  transition: background-color var(--dur-fast, 140ms) var(--ease, cubic-bezier(0.2, 0.8, 0.2, 1)), border-color var(--dur-fast, 140ms) var(--ease, cubic-bezier(0.2, 0.8, 0.2, 1));
}
.team-switch.is-on { border-color: transparent; background: var(--accent); }
.team-switch:disabled { cursor: default; opacity: 0.5; }
.team-switch:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.team-switch-knob {
  width: 1.125rem;
  height: 1.125rem;
  border-radius: 999px;
  background: var(--surface);
  box-shadow: 0 1px 3px rgb(0 0 0 / 18%);
  transition: transform var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.team-switch.is-on .team-switch-knob { transform: translateX(1.125rem); }
.team-card {
  border: 1px solid var(--hairline);
  border-radius: 0.875rem;
  background: var(--raised);
  padding: 0.75rem;
  min-width: 0;
}
.team-card h3 { margin: 0; font-size: 0.8125rem; font-weight: 600; }
.team-card-head { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; }
.team-project-state {
  border-radius: 999px;
  padding: 0.0625rem 0.4375rem;
  background: color-mix(in srgb, var(--warning, #b7791f) 14%, transparent);
  color: var(--warning, #b7791f);
  font-size: 0.625rem;
  font-weight: 600;
}
.team-project-current { margin: 0.375rem 0 0; font-size: 0.8125rem; font-weight: 550; }
.team-hint { margin: 0.375rem 0 0; font-size: 0.75rem; line-height: 1.45; color: var(--fg-muted); }
.team-hint.is-warning { color: var(--warning, #b7791f); }
.team-hint.is-error { color: var(--danger); }
.team-select-field { display: grid; gap: 0.3125rem; margin-top: 0.625rem; font-size: 0.75rem; color: var(--fg-muted); }
.team-select {
  width: 100%;
  max-width: 100%;
  min-width: 0;
  min-height: 2.5rem;
  border: 1px solid var(--hairline);
  border-radius: 0.625rem;
  background: var(--bg);
  color: var(--fg);
  padding: 0 0.5rem;
  font: inherit;
  font-size: 0.8125rem;
}
.team-select:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.team-primary {
  width: 100%;
  min-height: 2.5rem;
  margin-top: 0.625rem;
  border: 0;
  border-radius: 0.625rem;
  background: var(--accent);
  color: var(--on-accent);
  padding: 0 0.75rem;
  font: inherit;
  font-size: 0.8125rem;
  font-weight: 600;
  cursor: pointer;
  transition: opacity var(--dur-fast, 140ms) ease, transform var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.team-primary:active:not(:disabled) { transform: scale(0.985); }
.team-primary:disabled { opacity: 0.45; cursor: default; }
.team-primary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.team-unavailable, .team-muted {
  margin: 0;
  color: var(--fg-muted);
  font-size: 0.8125rem;
  line-height: 1.5;
}
.team-unavailable {
  border: 1px dashed var(--hairline);
  border-radius: 0.875rem;
  padding: 0.75rem;
  background: var(--surface);
}
.team-unavailable p { margin: 0; }
.team-unavailable .team-inline-action { margin-top: 0.5rem; }
.team-notice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  margin: 0;
  border-radius: 0.75rem;
  padding: 0.5rem 0.625rem;
  font-size: 0.75rem;
  line-height: 1.45;
}
.team-notice.is-error { background: color-mix(in srgb, var(--danger) 10%, transparent); color: var(--danger); }
.team-notice.is-info { background: var(--fill-hover); color: var(--fg-muted); }
.team-inline-action, .team-icon-button {
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
  font: inherit;
}
.team-inline-action { flex: none; text-decoration: underline; font-size: 0.75rem; }
.team-icon-button {
  display: grid;
  flex: none;
  width: 2rem;
  height: 2rem;
  place-items: center;
  border-radius: 999px;
  color: var(--fg-muted);
}
.team-icon-button:hover { background: var(--fill-hover); color: var(--fg); }
.team-icon-button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.team-icon-button:disabled { opacity: 0.5; cursor: default; }
.team-icon-button svg.is-spinning { animation: team-spin 0.9s linear infinite; }
.team-icon-button[aria-busy="true"] { opacity: 0.55; }
@keyframes team-spin { to { transform: rotate(360deg); } }
.team-ready-head { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; }
.team-ready h3 { margin: 0; font-size: 0.875rem; }
.team-ready p { margin: 0.375rem 0 0; color: var(--fg-muted); font-size: 0.75rem; line-height: 1.5; }
.team-ready-project { display: flex; flex-wrap: wrap; gap: 0.25rem; align-items: baseline; }
.team-ready-project strong { color: var(--fg); font-weight: 550; }
.team-inline-button {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 0.25rem;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--fg-muted);
  padding: 0.25rem 0.375rem;
  font: inherit;
  font-size: 0.6875rem;
  cursor: pointer;
}
.team-inline-button:hover { background: var(--fill-hover); color: var(--fg); }
.team-inline-button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.team-inline-button:disabled { opacity: 0.5; cursor: default; }
.team-inline-button svg.is-spinning { animation: team-spin 0.9s linear infinite; }
.team-project-state.is-locked {
  background: color-mix(in srgb, var(--fg-muted) 14%, transparent);
  color: var(--fg-muted);
}
.team-load-error { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; }
.team-load-error p { margin: 0; color: var(--danger); font-size: 0.75rem; line-height: 1.45; }
.team-flow { display: grid; gap: 0.5rem; min-width: 0; }
.team-flow-editor-host { display: grid; gap: 0.5rem; min-width: 0; border: 1px solid var(--hairline); border-radius: 0.75rem; background: var(--raised); padding: 0.625rem; scroll-margin-top: 0.5rem; }
.team-flow-editor-host:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.team-flow-editor-host-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 0.5rem; min-width: 0; }
.team-flow-editor-host-title { display: grid; gap: 0.125rem; min-width: 0; }
.team-flow-editor-kicker { color: var(--fg-muted); font-size: 0.6875rem; letter-spacing: 0.04em; text-transform: uppercase; }
.team-flow-editor-host-title strong { min-width: 0; font-size: 0.8125rem; font-weight: 650; overflow-wrap: anywhere; }
.team-flow-editor-note { margin: 0; color: var(--fg-muted); font-size: 0.75rem; line-height: 1.45; }
.team-flow-editor-host .team-inline-action:disabled { opacity: 0.5; cursor: default; }
.team-flow-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 0.5rem; min-width: 0; }
.team-flow-head h3 { margin: 0; font-size: 0.8125rem; font-weight: 650; }
.team-flow-head-text { min-width: 0; }
.team-flow-head .team-hint { margin: 0.1875rem 0 0; }
.team-flow-save-form { display: grid; gap: 0.5rem; border: 1px solid var(--hairline); border-radius: 0.75rem; background: var(--raised); padding: 0.625rem; }
.team-flow-field { display: grid; gap: 0.25rem; min-width: 0; }
.team-flow-field > span { color: var(--fg-muted); font-size: 0.6875rem; }
.team-flow-field input {
  min-width: 0;
  border: 1px solid var(--hairline);
  border-radius: 0.5rem;
  background: var(--surface);
  padding: 0.375rem 0.5rem;
  color: var(--fg);
  font: inherit;
  font-size: 0.75rem;
}
.team-flow-field input:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.team-flow-form-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 0.375rem; }
.team-flow-form-actions .team-inline-button { background: var(--fill-hover); padding: 0.3125rem 0.625rem; }
.team-flow-form-actions .team-inline-button:hover { background: var(--fill-active, var(--fill-hover)); }
.team-flow-form-actions .is-danger { color: var(--danger); }
.team-flow-success { margin: 0; color: var(--success, #2f855a); font-size: 0.75rem; line-height: 1.45; }
.team-flow-error { margin: 0; color: var(--danger); font-size: 0.75rem; line-height: 1.45; }
.team-flow-list { display: grid; gap: 0.5rem; margin: 0; padding: 0; list-style: none; }
.team-flow-card { display: grid; gap: 0.375rem; min-width: 0; border: 1px solid var(--hairline); border-radius: 0.75rem; padding: 0.5625rem; }
.team-flow-card-head { display: flex; align-items: baseline; justify-content: space-between; gap: 0.5rem; min-width: 0; }
.team-flow-card-head strong { min-width: 0; font-size: 0.8125rem; font-weight: 600; overflow-wrap: anywhere; }
.team-flow-card-state { flex: none; color: var(--fg-muted); font-size: 0.6875rem; }
.team-flow-card-desc { margin: 0; color: var(--fg-muted); font-size: 0.75rem; line-height: 1.45; }
.team-flow-card-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 0.375rem; margin: 0; color: var(--fg-muted); font-size: 0.6875rem; }
.team-flow-draft-badge { border-radius: 999px; background: color-mix(in srgb, var(--accent) 12%, transparent); color: var(--accent); padding: 0.0625rem 0.375rem; font-weight: 600; }
.team-flow-card-actions { display: flex; flex-wrap: wrap; gap: 0.25rem; align-items: center; }
.team-flow-card-actions .team-inline-button { background: var(--fill-hover); padding: 0.25rem 0.5rem; }
.team-flow-confirm { display: grid; gap: 0.375rem; border-radius: 0.5rem; background: var(--fill-hover); padding: 0.5rem; }
.team-flow-confirm p { margin: 0; color: var(--fg-muted); font-size: 0.75rem; line-height: 1.45; }
.team-flow-preview { display: grid; gap: 0.375rem; min-width: 0; }
.team-progress h3 { margin: 0 0 0.5rem; }
.team-progress-list, .team-progress-tasks { display: grid; gap: 0.5rem; margin: 0; padding: 0; list-style: none; }
.team-progress-batch {
  min-width: 0;
  border-radius: 0.5rem;
  scroll-margin: 0.75rem 0;
}
.team-progress-batch + .team-progress-batch { border-top: 1px solid var(--hairline); padding-top: 0.5rem; }
.team-progress-batch:focus { outline: none; }
.team-progress-batch:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent) 52%, transparent);
  outline-offset: 2px;
}
.team-progress-batch.is-notified {
  background: color-mix(in srgb, var(--accent) 8%, transparent);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 38%, transparent);
}
.team-progress-head { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; min-width: 0; }
.team-progress-head strong { min-width: 0; font-size: 0.8125rem; font-weight: 600; }
.team-progress-report, .team-progress-reason, .team-progress-summary, .team-progress-error {
  margin: 0.25rem 0 0;
  color: var(--fg-muted);
  font-size: 0.75rem;
  line-height: 1.45;
}
.team-progress-summary span { color: var(--fg); font-weight: 550; }
.team-progress-error { color: var(--danger); }
.team-progress-tasks { margin-top: 0.5rem; }
.team-progress-task { min-width: 0; border-top: 1px solid var(--hairline); padding-top: 0.375rem; }
.team-goal { display: grid; gap: 0.625rem; min-width: 0; }
.team-goal-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 0.5rem; }
.team-goal-head > div { min-width: 0; }
.team-goal-head h3 { margin: 0; font-size: 0.875rem; }
.team-goal-project { display: flex; flex-wrap: wrap; gap: 0.25rem; margin: 0.25rem 0 0; color: var(--fg-muted); font-size: 0.75rem; }
.team-goal-project strong { color: var(--fg); font-weight: 550; }
.team-plan-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 0.375rem; }
.team-plan-chips { display: flex; flex-wrap: wrap; gap: 0.3125rem; min-width: 0; }
.team-plan-chip {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  max-width: 100%;
  border-radius: 999px;
  background: var(--fill-hover);
  padding: 0.125rem 0.5rem;
  color: var(--fg-muted);
  font-size: 0.6875rem;
}
.team-plan-chip span { overflow: hidden; text-overflow: ellipsis; }
.team-plan-chip em { font-style: normal; color: var(--fg-subtle, var(--fg-muted)); }
.team-batch-count { color: var(--fg-muted); font-size: 0.6875rem; }
.team-roles h3, .team-tasks h3, .team-reports h3 { margin: 0 0 0.5rem; }
.team-role-list, .team-task-list, .team-report-list { display: grid; gap: 0.5rem; margin: 0; padding: 0; list-style: none; }
.team-role-row, .team-task-row, .team-report-row { min-width: 0; }
.team-role-row + .team-role-row, .team-task-row + .team-task-row, .team-report-row + .team-report-row {
  border-top: 1px solid var(--hairline);
  padding-top: 0.5rem;
}
.team-role-head, .team-task-head, .team-report-head { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; min-width: 0; }
.team-role-head strong, .team-task-head strong, .team-report-head strong { min-width: 0; font-size: 0.8125rem; font-weight: 600; }
.team-role-key { flex: none; color: var(--fg-subtle, var(--fg-muted)); font-size: 0.6875rem; }
.team-role-duty, .team-task-meta, .team-task-deps, .team-report-summary {
  margin: 0.25rem 0 0;
  color: var(--fg-muted);
  font-size: 0.75rem;
  line-height: 1.45;
}
.team-status-badge {
  flex: none;
  border-radius: 999px;
  padding: 0.0625rem 0.4375rem;
  background: var(--fill-hover);
  color: var(--fg-muted);
  font-size: 0.625rem;
  font-weight: 600;
  line-height: 1.4;
}
.team-status-badge.is-running, .team-status-badge.is-queued, .team-status-badge.is-pending {
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  color: var(--accent);
}
.team-status-badge.is-completed { background: color-mix(in srgb, var(--success, #2f855a) 12%, transparent); color: var(--success, #2f855a); }
.team-status-badge.is-failed, .team-status-badge.is-blocked, .team-status-badge.is-cancelled { background: color-mix(in srgb, var(--danger) 10%, transparent); color: var(--danger); }
.team-mode-badge {
  flex: none;
  max-width: 60%;
  border-radius: 999px;
  padding: 0.1875rem 0.5rem;
  background: var(--fill-hover);
  color: var(--fg-muted);
  font-size: 0.6875rem;
  font-weight: 600;
  line-height: 1.35;
  text-align: center;
  overflow-wrap: anywhere;
}
.team-mode-badge.is-ready {
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  color: var(--accent);
}
.team-mode-badge.is-blocked {
  background: color-mix(in srgb, var(--warning, #b7791f) 14%, transparent);
  color: var(--warning, #b7791f);
}
.team-mode-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  border: 1px solid var(--hairline);
  border-radius: 0.875rem;
  background: var(--raised);
  padding: 0.5rem 0.625rem;
  min-width: 0;
}
.team-mode-summary {
  flex: 1 1 10rem;
  min-width: 0;
  margin: 0;
  color: var(--fg-muted);
  font-size: 0.75rem;
  line-height: 1.45;
}
.team-mode-action {
  flex: none;
  min-height: 2rem;
  border: 1px solid var(--hairline);
  border-radius: 999px;
  background: transparent;
  color: var(--fg);
  padding: 0 0.75rem;
  font: inherit;
  font-size: 0.75rem;
  font-weight: 600;
  cursor: pointer;
  transition: background-color var(--dur-fast, 140ms) ease, opacity var(--dur-fast, 140ms) ease;
}
.team-mode-action:hover { background: var(--fill-hover); }
.team-mode-action.is-primary { border-color: transparent; background: var(--accent); color: var(--on-accent); }
.team-mode-action:disabled { opacity: 0.5; cursor: default; }
.team-mode-action:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
@media (max-width: 390px) {
  .team-panel { padding: 0.625rem 0.625rem 0.875rem; }
}
@media (prefers-reduced-motion: reduce) {
  .team-panel *,
  .team-panel *::before,
  .team-panel *::after {
    animation: none !important;
    transition: none !important;
  }
  .team-inline-button:active,
  .team-icon-button:active,
  .team-mode-action:active {
    transform: none;
  }
}
</style>
