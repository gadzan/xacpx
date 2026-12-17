<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  ArrowDown,
  ArrowUp,
  GripVertical,
  Plus,
  Redo2,
  Save,
  Trash2,
  Undo2,
  X,
} from "lucide-vue-next";
import type { FlowBoardRole, TeamFlowDetail } from "../../team-flow-model";
import { confirm } from "../../../lib/use-confirm";
import {
  addFlowDependency,
  addFlowTask,
  canRedoFlowDraft,
  canUndoFlowDraft,
  cloneFlowDraft,
  commitFlowDraftHistory,
  createFlowDraft,
  createFlowDraftHistory,
  flowDraftSaveInput,
  flowDraftTasksInLane,
  moveFlowTaskInLane,
  moveFlowTaskToRole,
  redoFlowDraftHistory,
  removeFlowDependency,
  removeFlowTask,
  undoFlowDraftHistory,
  updateFlowTask,
  type FlowDraftError,
  type FlowDraftHistory,
  type FlowDraftResult,
  type FlowDraftTask,
  type TeamFlowDraft,
  type TeamFlowSaveInput,
} from "../../team-flow-draft";

interface TeamFlowVersionConflict {
  serverVersion: number;
}

const props = withDefaults(defineProps<{
  /** Saved flow detail used to derive the editable draft; it is never mutated. */
  flow?: TeamFlowDetail | null;
  /**
   * Optional host-held draft for the flow identity in `flow`.
   * Leave undefined to avoid an automatic switch while dirty; pass null to
   * explicitly confirm a clean switch to the target flow, or pass a matching
   * draft to restore that identity's unsaved edits. The host owns per-account
   * / per-session storage; this component keeps no second persistence layer.
   */
  restoredDraft?: TeamFlowDraft | null;
  saving?: boolean;
  /** Host is fetching the saved flow for an explicit reload; locks edits/requests. */
  reloading?: boolean;
  saveError?: string;
  versionConflict?: TeamFlowVersionConflict | null;
  testId?: string;
  emptyLabel?: string;
}>(), {
  flow: null,
  saving: false,
  reloading: false,
  saveError: "",
  versionConflict: null,
  testId: "team-flow-editor",
  emptyLabel: "",
});

const emit = defineEmits<{
  "update:draft": [draft: TeamFlowDraft];
  save: [input: TeamFlowSaveInput];
  reload: [info: { flowId: string | null }];
  discard: [];
  "switch-blocked": [info: { fromFlowId: string | null; toFlowId: string | null; draft: TeamFlowDraft }];
}>();

const { t } = useI18n();

/** Saving or reloading the saved flow both lock editing until the host settles. */
const locked = computed(() => Boolean(props.saving || props.reloading));

function flowKey(flow: TeamFlowDetail | null): string {
  return flow ? `${flow.flowId}:${flow.version}:${flow.updatedAt}` : "none";
}

/** Dirty compares editable flow content; baseVersion is bookkeeping, not an edit. */
function draftContentSignature(entry: TeamFlowDraft): string {
  return JSON.stringify({ ...entry, baseVersion: null });
}

function restoredDraftForFlow(
  flow: TeamFlowDetail | null,
  restored: TeamFlowDraft | null | undefined,
): TeamFlowDraft | null {
  if (!restored) return null;
  const targetFlowId = flow?.flowId ?? null;
  return restored.flowId === targetFlowId ? cloneFlowDraft(restored) : null;
}

let lastObservedFlowKey = flowKey(props.flow);
const initialBaseline = createFlowDraft(props.flow);
const initialRestoredCandidate = restoredDraftForFlow(props.flow, props.restoredDraft);
const initialRestored = initialRestoredCandidate
  && draftContentSignature(initialRestoredCandidate) !== draftContentSignature(initialBaseline)
  ? initialRestoredCandidate
  : null;
const history = ref<FlowDraftHistory>(createFlowDraftHistory(initialRestored ?? initialBaseline));
const savedFlow = ref<TeamFlowDetail | null>(props.flow);
const baselineSignature = ref(draftContentSignature(initialBaseline));
const draft = computed(() => history.value.present);
const dirty = computed(() => draftContentSignature(draft.value) !== baselineSignature.value);
const canUndo = computed(() => canUndoFlowDraft(history.value));
const canRedo = computed(() => canRedoFlowDraft(history.value));

function emitDraft(): void {
  emit("update:draft", cloneFlowDraft(draft.value));
}

function loadFromSaved(
  flow: TeamFlowDetail | null,
  restoredDraft: TeamFlowDraft | null,
  emitUpdate: boolean,
): void {
  const baseline = createFlowDraft(flow);
  const restored = restoredDraftForFlow(flow, restoredDraft);
  // A restored draft equal to the saved content is clean; adopt the saved
  // version as its baseline instead of keeping an older expectedVersion.
  const restoredIsClean = Boolean(restored && draftContentSignature(restored) === draftContentSignature(baseline));
  history.value = createFlowDraftHistory(restored && !restoredIsClean ? restored : baseline);
  baselineSignature.value = draftContentSignature(baseline);
  savedFlow.value = flow;
  selectedTaskId.value = null;
  addOpen.value = false;
  addTitle.value = "";
  addError.value = null;
  taskError.value = null;
  feedback.value = null;
  newDependencyId.value = "";
  cancelConnection();
  cancelTaskDrag(false);
  if (emitUpdate) emitDraft();
}

function observedSavedVersion(flowId: string | null): number {
  return savedFlow.value?.flowId === flowId ? savedFlow.value.version : 0;
}

/** Same identity and no older than the saved snapshot already observed. */
function isAdoptableSavedFlow(target: TeamFlowDetail, flowId: string | null): boolean {
  return target.flowId === flowId && target.version >= observedSavedVersion(flowId);
}

/**
 * When local edits return to the previous baseline (undo or manual edit back),
 * adopt the latest saved version observed for the same identity instead of
 * showing clean old content with a stale expectedVersion.
 */
function adoptLatestSavedBaselineIfClean(): boolean {
  if (dirty.value) return false;
  const latest = savedFlow.value;
  if (!latest || latest.flowId !== draft.value.flowId) return false;
  const latestBaseline = createFlowDraft(latest);
  if (
    draft.value.baseVersion === latest.version
    && draftContentSignature(draft.value) === draftContentSignature(latestBaseline)
  ) return false;
  loadFromSaved(latest, null, true);
  return true;
}

/**
 * Flow prop handling:
 * - Same identity + dirty background refresh: keep the draft, its original
 *   comparison baseline and old expectedVersion so saving hits the explicit
 *   version-conflict path even when the local edits match the newer server
 *   content.
 * - Same identity + clean background refresh: adopt the newer saved flow.
 * - New identity: switch only with explicit restoredDraft input, an explicit
 *   host method call, or when the current draft is clean; otherwise retain the
 *   dirty draft and emit switch-blocked so nothing is silently discarded.
 */
function handleIncomingFlow(): void {
  const target = props.flow;
  const targetFlowId = target?.flowId ?? null;
  const activeFlowId = draft.value.flowId;
  if (targetFlowId === activeFlowId) {
    const targetKey = flowKey(target);
    if (savedFlow.value && flowKey(savedFlow.value) === targetKey) return;
    if (!target) {
      if (!dirty.value) loadFromSaved(null, null, true);
      return;
    }
    if (!isAdoptableSavedFlow(target, activeFlowId)) return;
    savedFlow.value = target;
    if (!dirty.value) {
      loadFromSaved(target, null, true);
    }
    return;
  }
  if (props.restoredDraft !== undefined) {
    loadFromSaved(target, restoredDraftForFlow(target, props.restoredDraft), true);
    return;
  }
  if (dirty.value) {
    emit("switch-blocked", {
      fromFlowId: activeFlowId,
      toFlowId: targetFlowId,
      draft: cloneFlowDraft(draft.value),
    });
    return;
  }
  loadFromSaved(target, null, true);
}

watch(() => flowKey(props.flow), (key) => {
  if (key === lastObservedFlowKey) return;
  lastObservedFlowKey = key;
  handleIncomingFlow();
});

watch(() => props.restoredDraft, (value) => {
  if (value === undefined) return;
  const targetFlowId = props.flow?.flowId ?? null;
  if (targetFlowId !== draft.value.flowId) handleIncomingFlow();
});

const lanes = computed(() => draft.value.roles.map((role) => ({
  role,
  tasks: flowDraftTasksInLane(draft.value, role.key),
})));

function roleTitle(roleId: string): string {
  const role = draft.value.roles.find((entry) => entry.key === roleId);
  return role?.title?.trim() || role?.key || roleId;
}

function taskTitle(taskId: string): string {
  return draft.value.tasks.find((task) => task.id === taskId)?.title?.trim() || taskId;
}

function dependencyNames(task: FlowDraftTask): string {
  return task.dependsOn.map((dep) => taskTitle(dep)).join(", ");
}

// ---- feedback and errors ----

const feedback = ref<{ key: string; params?: Record<string, string | number> } | null>(null);
const feedbackText = computed(() => (
  feedback.value ? t(feedback.value.key, feedback.value.params ?? {}) : ""
));
const taskError = ref<{ taskId: string; error: FlowDraftError } | null>(null);
const addError = ref<FlowDraftError | null>(null);

function announce(key: string, params?: Record<string, string | number>): void {
  feedback.value = { key, ...(params ? { params } : {}) };
}

function errorText(error: FlowDraftError): string {
  const params: Record<string, string | number> = { ...(error.params ?? {}) };
  if (error.code === "dependency-cycle") {
    params.cycle = (error.cycle ?? [])
      .map((id) => taskTitle(id))
      .join(" → ");
  }
  return t(error.messageKey, params);
}

const taskErrorText = computed(() => (taskError.value ? errorText(taskError.value.error) : ""));
const addErrorText = computed(() => (addError.value ? errorText(addError.value) : ""));

function setTaskError(error: FlowDraftError, fallbackTaskId?: string): void {
  const taskId = error.taskId || fallbackTaskId || selectedTaskId.value || "";
  taskError.value = { taskId, error };
}

function commitResult(result: FlowDraftResult): boolean {
  if (locked.value || !result.ok) return false;
  const next = commitFlowDraftHistory(history.value, result.draft);
  if (next === history.value) return false;
  history.value = next;
  taskError.value = null;
  addError.value = null;
  if (adoptLatestSavedBaselineIfClean()) return true;
  emitDraft();
  return true;
}

// ---- selection and card focus ----

const selectedTaskId = ref<string | null>(null);
const selectedTask = computed(() => draft.value.tasks.find((task) => task.id === selectedTaskId.value) ?? null);
const selectedLane = computed(() => (
  selectedTask.value ? flowDraftTasksInLane(draft.value, selectedTask.value.roleId) : []
));
const selectedLaneIndex = computed(() => (
  selectedTask.value ? selectedLane.value.findIndex((task) => task.id === selectedTask.value!.id) : -1
));
const canMoveUp = computed(() => selectedLaneIndex.value > 0);
const canMoveDown = computed(() => selectedLaneIndex.value >= 0 && selectedLaneIndex.value < selectedLane.value.length - 1);

const boardRef = ref<HTMLElement | null>(null);

function cardElement(taskId: string): HTMLElement | null {
  const cards = boardRef.value?.querySelectorAll<HTMLElement>('[data-test="team-flow-editor-card"]');
  if (!cards) return null;
  for (const card of cards) {
    if (card.dataset.taskId === taskId) return card;
  }
  return null;
}

function focusTaskCard(taskId: string): void {
  void nextTick(() => cardElement(taskId)?.focus());
}

watch(draft, () => {
  if (selectedTaskId.value && !draft.value.tasks.some((task) => task.id === selectedTaskId.value)) {
    selectedTaskId.value = null;
  }
});

const editTitle = ref("");
watch(
  () => [selectedTask.value?.id ?? null, selectedTask.value?.title ?? ""] as const,
  ([, title]) => { editTitle.value = title; },
  { immediate: true },
);

watch(selectedTaskId, () => {
  newDependencyId.value = "";
  addError.value = null;
});

// ---- add step ----

const addOpen = ref(false);
const addTitle = ref("");
const addRoleId = ref("");
const addTitleInput = ref<HTMLInputElement | null>(null);
const addRoleError = ref(false);

function openAdd(roleId?: string): void {
  if (locked.value) return;
  if (!draft.value.roles.length) {
    announce("team.flowEditor.noRoles");
    return;
  }
  addOpen.value = true;
  addError.value = null;
  addTitle.value = "";
  addRoleError.value = false;
  addRoleId.value = roleId && draft.value.roles.some((role) => role.key === roleId)
    ? roleId
    : draft.value.roles[0]!.key;
  void nextTick(() => addTitleInput.value?.focus());
}

function cancelAdd(): void {
  addOpen.value = false;
  addError.value = null;
  addTitle.value = "";
}

function submitAdd(): void {
  const result = addFlowTask(draft.value, { title: addTitle.value, roleId: addRoleId.value });
  if (!result.ok) {
    addError.value = result.error;
    addRoleError.value = result.error.code === "unknown-role";
    return;
  }
  const added = result.draft.tasks.find((task) => !draft.value.tasks.some((existing) => existing.id === task.id))!;
  if (!commitResult(result)) return;
  addOpen.value = false;
  addTitle.value = "";
  addError.value = null;
  selectedTaskId.value = added.id;
  announce("team.flowEditor.stepAdded", { title: added.title });
  focusTaskCard(added.id);
}

// ---- card and detail edits ----

function selectTask(taskId: string): void {
  if (connectingFrom.value) {
    completeConnection(taskId);
    return;
  }
  selectedTaskId.value = taskId;
  taskError.value = null;
}

function submitTitle(): void {
  const task = selectedTask.value;
  if (!task) return;
  const result = updateFlowTask(draft.value, task.id, { title: editTitle.value });
  if (!result.ok) {
    setTaskError(result.error, task.id);
    return;
  }
  const updatedTitle = result.draft.tasks.find((entry) => entry.id === task.id)?.title ?? task.title;
  if (commitResult(result)) {
    editTitle.value = updatedTitle;
    announce("team.flowEditor.titleSaved", { title: updatedTitle });
  }
}

function changeRole(roleId: string): void {
  const task = selectedTask.value;
  if (!task || roleId === task.roleId) return;
  const result = moveFlowTaskToRole(draft.value, task.id, roleId);
  if (!result.ok) {
    setTaskError(result.error, task.id);
    return;
  }
  if (commitResult(result)) {
    selectedTaskId.value = task.id;
    announce("team.flowEditor.movedRole", { title: task.title, role: roleTitle(roleId) });
    focusTaskCard(task.id);
  }
}

function moveTaskInLane(taskId: string, delta: -1 | 1): void {
  const task = draft.value.tasks.find((entry) => entry.id === taskId);
  if (!task) return;
  const lane = flowDraftTasksInLane(draft.value, task.roleId);
  const current = lane.findIndex((entry) => entry.id === taskId);
  if (current < 0) return;
  const target = current + delta;
  if (target < 0 || target >= lane.length) return;
  const result = moveFlowTaskInLane(draft.value, taskId, target);
  if (!result.ok) {
    setTaskError(result.error, taskId);
    return;
  }
  if (commitResult(result)) {
    selectedTaskId.value = taskId;
    announce(
      delta < 0 ? "team.flowEditor.movedUp" : "team.flowEditor.movedDown",
      { title: task.title, role: roleTitle(task.roleId) },
    );
    focusTaskCard(taskId);
  }
}

const newDependencyId = ref("");
const addableDependencies = computed(() => {
  const task = selectedTask.value;
  if (!task) return [];
  return draft.value.tasks.filter((entry) => entry.id !== task.id && !task.dependsOn.includes(entry.id));
});

function submitDependency(): void {
  const task = selectedTask.value;
  if (!task || !newDependencyId.value) return;
  const dependencyId = newDependencyId.value;
  const dependencyName = taskTitle(dependencyId);
  const result = addFlowDependency(draft.value, task.id, dependencyId);
  if (!result.ok) {
    setTaskError(result.error, task.id);
    return;
  }
  newDependencyId.value = "";
  if (commitResult(result)) {
    selectedTaskId.value = task.id;
    announce("team.flowEditor.dependencyAdded", { task: task.title, dependency: dependencyName });
  }
}

function removeDependency(taskId: string, dependencyId: string): void {
  const task = draft.value.tasks.find((entry) => entry.id === taskId);
  if (!task) return;
  const dependencyName = taskTitle(dependencyId);
  const result = removeFlowDependency(draft.value, taskId, dependencyId);
  if (!result.ok) {
    setTaskError(result.error, taskId);
    return;
  }
  if (commitResult(result)) {
    selectedTaskId.value = taskId;
    announce("team.flowEditor.dependencyRemoved", { task: task.title, dependency: dependencyName });
  }
}

function deleteSelectedTask(): void {
  const task = selectedTask.value;
  if (!task) return;
  const result = removeFlowTask(draft.value, task.id);
  if (!result.ok) {
    setTaskError(result.error, task.id);
    return;
  }
  if (commitResult(result)) {
    selectedTaskId.value = null;
    announce("team.flowEditor.stepDeleted", { title: task.title });
  }
}

// ---- history and draft actions ----

function undo(): void {
  if (locked.value || !canUndo.value) return;
  history.value = undoFlowDraftHistory(history.value);
  taskError.value = null;
  addError.value = null;
  cancelConnection();
  const adopted = adoptLatestSavedBaselineIfClean();
  announce("team.flowEditor.undone");
  if (!adopted) emitDraft();
}

function redo(): void {
  if (locked.value || !canRedo.value) return;
  history.value = redoFlowDraftHistory(history.value);
  taskError.value = null;
  addError.value = null;
  cancelConnection();
  const adopted = adoptLatestSavedBaselineIfClean();
  announce("team.flowEditor.redone");
  if (!adopted) emitDraft();
}

/** Explicit save success: adopt the saved flow and clear the dirty baseline. */
function applySavedFlow(flow?: TeamFlowDetail | null): void {
  const target = flow === undefined ? props.flow : flow;
  lastObservedFlowKey = flowKey(target);
  loadFromSaved(target, null, true);
}

/**
 * Explicit host confirmation after successfully fetching the same identity's
 * latest saved flow. The reload click itself never mutates the draft.
 */
function reloadSavedFlow(flow?: TeamFlowDetail | null): void {
  const target = flow === undefined ? props.flow : flow;
  // Only adopt a matching, non-older fetched snapshot; wrong-identity
  // responses must not replace the draft, and identity switches use switchFlow.
  if (!target || !isAdoptableSavedFlow(target, draft.value.flowId)) return;
  lastObservedFlowKey = flowKey(target);
  loadFromSaved(target, null, true);
}

/** Ask the host to fetch the latest saved flow; keep the draft until it succeeds. */
function requestReload(): void {
  if (locked.value) return;
  emit("reload", { flowId: draft.value.flowId });
}

/** Discard local edits and return to the active flow's latest saved baseline. */
function resetDraft(): void {
  if (locked.value) return;
  loadFromSaved(savedFlow.value, null, true);
  emit("discard");
  announce("team.flowEditor.discarded");
}

/** A permanent draft discard asks first; cancelling keeps every edit. */
async function requestDiscard(): Promise<void> {
  if (locked.value || !dirty.value) return;
  const accepted = await confirm({
    title: t("team.flowEditor.discardConfirmTitle"),
    message: t("team.flowEditor.discardConfirmBody"),
    confirmLabel: t("team.flowEditor.discardConfirmAction"),
    cancelLabel: t("team.flowEditor.cancel"),
    tone: "danger",
  });
  if (!accepted || locked.value) return;
  resetDraft();
}

/**
 * Explicit host-driven identity switch. Reads the latest `flow` prop unless a
 * target is passed, and optionally restores that identity's host-held draft.
 */
function switchFlow(flow?: TeamFlowDetail | null, restoredDraft?: TeamFlowDraft | null): void {
  const target = flow === undefined ? props.flow : flow;
  lastObservedFlowKey = flowKey(target);
  loadFromSaved(target, restoredDraftForFlow(target, restoredDraft), true);
}

function requestSave(): void {
  if (locked.value || props.versionConflict || !dirty.value) return;
  taskError.value = null;
  addError.value = null;
  cancelConnection();
  cancelTaskDrag(false);
  emit("save", flowDraftSaveInput(draft.value));
}

// ---- dependency connection from a completion port ----

const connectingFrom = ref<string | null>(null);
const connectPreview = ref<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
let connectPointer: {
  pointerId: number;
  sourceId: string;
  startX: number;
  startY: number;
  x: number;
  y: number;
  active: boolean;
  portX: number;
  portY: number;
  sourcePort: HTMLElement;
  scroll: HTMLElement | null;
} | null = null;
let suppressConnectClick = false;

/** Height of the visible top/bottom scroll hot zones for a held connection. */
const CONNECT_SCROLL_EDGE_PX = 32;
const CONNECT_SCROLL_MIN_SPEED = 0.16;
const CONNECT_SCROLL_SPEED_RANGE = 0.52;
let connectScrollFrame = 0;
let connectScrollLastAt = 0;

interface ConnectScrollEdge {
  container: HTMLElement;
  direction: -1 | 1;
  strength: number;
}

function scrollableAncestorFor(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
    const style = window.getComputedStyle(node);
    if ((style.overflowY === "auto" || style.overflowY === "scroll")
      && node.scrollHeight > node.clientHeight + 1) {
      return node;
    }
  }
  const root = document.scrollingElement;
  return root instanceof HTMLElement && root.scrollHeight > root.clientHeight + 1 ? root : null;
}

function connectEdge(): ConnectScrollEdge | null {
  const state = connectPointer;
  const container = state?.scroll;
  if (!state?.active || !container?.isConnected) return null;
  const rect = container.getBoundingClientRect();
  if (state.x < rect.left || state.x > rect.right) return null;
  const top = Math.max(rect.top, 0);
  const bottom = Math.min(rect.bottom, window.innerHeight);
  if (bottom <= top) return null;
  const edge = Math.min(CONNECT_SCROLL_EDGE_PX, Math.max(16, (bottom - top) / 4));
  if (state.y >= top && state.y <= top + edge) {
    return { container, direction: -1, strength: 1 - Math.max(0, state.y - top) / edge };
  }
  if (state.y >= bottom - edge && state.y <= bottom) {
    return { container, direction: 1, strength: 1 - Math.max(0, bottom - state.y) / edge };
  }
  return null;
}

function connectScrollableEdge(): ConnectScrollEdge | null {
  const edge = connectEdge();
  if (!edge) return null;
  const { container, direction } = edge;
  if (direction < 0 && container.scrollTop <= 0) return null;
  if (direction > 0 && container.scrollTop + container.clientHeight >= container.scrollHeight - 1) return null;
  return edge;
}

function stopConnectEdgeScroll(): void {
  if (connectScrollFrame) window.cancelAnimationFrame(connectScrollFrame);
  connectScrollFrame = 0;
  connectScrollLastAt = 0;
}

function paintConnectPreview(state: typeof connectPointer): void {
  if (!state?.active || !state.sourcePort.isConnected) return;
  const rect = state.sourcePort.getBoundingClientRect();
  state.portX = rect.left + rect.width / 2;
  state.portY = rect.top + rect.height / 2;
  connectPreview.value = {
    x1: state.portX,
    y1: state.portY,
    x2: state.x,
    y2: state.y,
  };
}

function runConnectEdgeScroll(frameAt: number): void {
  connectScrollFrame = 0;
  const edge = connectScrollableEdge();
  if (!edge) {
    connectScrollLastAt = 0;
    return;
  }
  const elapsed = connectScrollLastAt ? Math.min(32, Math.max(0, frameAt - connectScrollLastAt)) : 0;
  connectScrollLastAt = frameAt;
  if (elapsed > 0) {
    const speed = CONNECT_SCROLL_MIN_SPEED + edge.strength * CONNECT_SCROLL_SPEED_RANGE;
    edge.container.scrollTop += edge.direction * speed * elapsed;
    paintConnectPreview(connectPointer);
  }
  if (connectScrollableEdge()) connectScrollFrame = window.requestAnimationFrame(runConnectEdgeScroll);
}

function updateConnectEdgeScroll(): void {
  if (!connectScrollableEdge()) {
    stopConnectEdgeScroll();
    return;
  }
  if (connectScrollFrame) return;
  connectScrollLastAt = 0;
  connectScrollFrame = window.requestAnimationFrame(runConnectEdgeScroll);
}

function taskIdFromPoint(x: number, y: number): string | null {
  if (typeof document.elementFromPoint !== "function") return null;
  const hit = document.elementFromPoint(x, y);
  const card = hit?.closest?.('[data-test="team-flow-editor-card"]') as HTMLElement | null;
  return card?.dataset.taskId ?? null;
}

function toggleConnection(taskId: string): void {
  if (connectingFrom.value === taskId) {
    cancelConnection(true);
    return;
  }
  connectingFrom.value = taskId;
  taskError.value = null;
  announce("team.flowEditor.connectPrompt", { title: taskTitle(taskId) });
}

function completeConnection(targetTaskId: string): void {
  const sourceId = connectingFrom.value;
  if (locked.value || !sourceId) return;
  const sourceName = taskTitle(sourceId);
  const targetTask = draft.value.tasks.find((task) => task.id === targetTaskId);
  connectingFrom.value = null;
  connectPreview.value = null;
  cleanupConnectPointer();
  if (!targetTask) {
    announce("team.flowEditor.connectCancelled");
    return;
  }
  const result = addFlowDependency(draft.value, targetTaskId, sourceId);
  if (!result.ok) {
    selectedTaskId.value = targetTaskId;
    setTaskError(result.error, targetTaskId);
    return;
  }
  if (commitResult(result)) {
    selectedTaskId.value = targetTaskId;
    announce("team.flowEditor.dependencyAdded", {
      task: targetTask.title,
      dependency: sourceName,
    });
    focusTaskCard(targetTaskId);
  }
}

function cancelConnection(announceCancel = false): void {
  const wasConnecting = connectingFrom.value !== null || connectPreview.value !== null;
  connectingFrom.value = null;
  connectPreview.value = null;
  cleanupConnectPointer();
  if (announceCancel && wasConnecting) announce("team.flowEditor.connectCancelled");
}

function cleanupConnectPointer(): void {
  stopConnectEdgeScroll();
  connectPointer = null;
  window.removeEventListener("pointermove", onConnectPointerMove);
  window.removeEventListener("pointerup", onConnectPointerUp);
  window.removeEventListener("pointercancel", onConnectPointerCancel);
  window.removeEventListener("keydown", onConnectKeydown, true);
}

function suppressPendingConnectClick(): void {
  suppressConnectClick = true;
  const release = (): void => {
    window.removeEventListener("pointerup", release, true);
    window.removeEventListener("pointercancel", release, true);
    window.setTimeout(() => { suppressConnectClick = false; }, 0);
  };
  window.addEventListener("pointerup", release, true);
  window.addEventListener("pointercancel", release, true);
}

function onConnectKeydown(event: KeyboardEvent): void {
  if (event.key !== "Escape" || !connectPointer) return;
  event.preventDefault();
  event.stopPropagation();
  suppressPendingConnectClick();
  cancelConnection(true);
}

function onConnectPointerDown(task: FlowDraftTask, event: PointerEvent): void {
  if (event.pointerType === "mouse" && event.button !== 0) return;
  event.stopPropagation();
  const port = event.currentTarget as HTMLElement;
  const rect = port.getBoundingClientRect();
  connectPointer = {
    pointerId: event.pointerId,
    sourceId: task.id,
    startX: event.clientX,
    startY: event.clientY,
    x: event.clientX,
    y: event.clientY,
    active: false,
    portX: rect.left + rect.width / 2,
    portY: rect.top + rect.height / 2,
    sourcePort: port,
    scroll: scrollableAncestorFor(port),
  };
  window.addEventListener("pointermove", onConnectPointerMove);
  window.addEventListener("pointerup", onConnectPointerUp);
  window.addEventListener("pointercancel", onConnectPointerCancel);
  window.addEventListener("keydown", onConnectKeydown, true);
}

function onConnectPointerMove(event: PointerEvent): void {
  const state = connectPointer;
  if (!state || event.pointerId !== state.pointerId) return;
  state.x = event.clientX;
  state.y = event.clientY;
  if (!state.active && Math.hypot(event.clientX - state.startX, event.clientY - state.startY) < 4) return;
  state.active = true;
  paintConnectPreview(state);
  updateConnectEdgeScroll();
}

function onConnectPointerUp(event: PointerEvent): void {
  const state = connectPointer;
  if (!state || event.pointerId !== state.pointerId) return;
  state.x = event.clientX;
  state.y = event.clientY;
  const active = state.active;
  const releasedAtEdge = active && connectEdge() !== null;
  cleanupConnectPointer();
  connectPreview.value = null;
  if (!active) return;
  suppressConnectClick = true;
  window.setTimeout(() => { suppressConnectClick = false; }, 0);
  if (releasedAtEdge) {
    cancelConnection(true);
    return;
  }
  const targetId = taskIdFromPoint(event.clientX, event.clientY);
  if (!targetId) {
    cancelConnection(true);
    return;
  }
  connectingFrom.value = state.sourceId;
  completeConnection(targetId);
}

function onConnectPointerCancel(event: PointerEvent): void {
  const state = connectPointer;
  if (!state || event.pointerId !== state.pointerId) return;
  cleanupConnectPointer();
  connectPreview.value = null;
  if (state.active) cancelConnection(true);
}

function onConnectClick(taskId: string): void {
  if (suppressConnectClick) {
    suppressConnectClick = false;
    return;
  }
  toggleConnection(taskId);
}

// ---- pointer drag: same lane reorder or cross-lane role change ----

interface TaskDragState {
  taskId: string;
  originRoleId: string;
  pointerId: number;
  startX: number;
  startY: number;
  x: number;
  y: number;
  active: boolean;
  targetRoleId: string | null;
  dropIndex: number | null;
}

const taskDrag = ref<TaskDragState | null>(null);

function onDragPointerMove(event: PointerEvent): void {
  const state = taskDrag.value;
  if (!state || event.pointerId !== state.pointerId) return;
  if (!state.active && Math.hypot(event.clientX - state.startX, event.clientY - state.startY) < 4) return;
  state.active = true;
  state.x = event.clientX;
  state.y = event.clientY;
  updateDragTarget(state, event.clientX, event.clientY);
  taskDrag.value = { ...state };
}

function laneArrangementIsHorizontal(card: HTMLElement): boolean {
  const rect = card.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return rect.width >= rect.height;
  const tasksContainer = card.closest(".flow-editor-lane-tasks");
  const cards = tasksContainer
    ? Array.from(tasksContainer.querySelectorAll<HTMLElement>('[data-test="team-flow-editor-card"]'))
    : [];
  let columnNeighbor = false;
  for (const other of cards) {
    if (other === card) continue;
    const otherRect = other.getBoundingClientRect();
    if (otherRect.width === 0 && otherRect.height === 0) continue;
    const verticalOverlap = Math.min(rect.bottom, otherRect.bottom) - Math.max(rect.top, otherRect.top);
    const horizontalOverlap = Math.min(rect.right, otherRect.right) - Math.max(rect.left, otherRect.left);
    if (verticalOverlap > Math.min(rect.height, otherRect.height) * 0.5) return true;
    if (horizontalOverlap > Math.min(rect.width, otherRect.width) * 0.5) columnNeighbor = true;
  }
  if (columnNeighbor) return false;
  return rect.width >= rect.height;
}

function updateDragTarget(state: TaskDragState, clientX: number, clientY: number): void {
  const hit = typeof document.elementFromPoint === "function"
    ? document.elementFromPoint(clientX, clientY)
    : null;
  const laneElement = hit?.closest?.("[data-role-lane]") as HTMLElement | null;
  const targetRoleId = laneElement?.dataset.roleLane ?? null;
  if (!targetRoleId || !draft.value.roles.some((role) => role.key === targetRoleId)) {
    state.targetRoleId = null;
    state.dropIndex = null;
    return;
  }
  state.targetRoleId = targetRoleId;
  if (targetRoleId !== state.originRoleId) {
    state.dropIndex = null;
    return;
  }
  const lane = flowDraftTasksInLane(draft.value, state.originRoleId);
  const originIndex = lane.findIndex((task) => task.id === state.taskId);
  const card = hit?.closest?.('[data-test="team-flow-editor-card"]') as HTMLElement | null;
  const overTaskId = card?.dataset.taskId ?? null;
  if (!overTaskId) {
    state.dropIndex = lane.length;
    return;
  }
  if (overTaskId === state.taskId) {
    state.dropIndex = originIndex;
    return;
  }
  const overIndex = lane.findIndex((task) => task.id === overTaskId);
  if (overIndex < 0) {
    state.dropIndex = lane.length;
    return;
  }
  const rect = card!.getBoundingClientRect();
  const horizontal = laneArrangementIsHorizontal(card!);
  const position = horizontal ? clientX : clientY;
  const midpoint = horizontal ? rect.left + rect.width / 2 : rect.top + rect.height / 2;
  state.dropIndex = position > midpoint ? overIndex + 1 : overIndex;
}

function dropIndexFor(state: TaskDragState): number {
  const lane = flowDraftTasksInLane(draft.value, state.originRoleId);
  const origin = lane.findIndex((task) => task.id === state.taskId);
  const insert = state.dropIndex ?? origin;
  return insert > origin ? insert - 1 : insert;
}

function onDragPointerUp(event: PointerEvent): void {
  const current = taskDrag.value;
  if (!current || event.pointerId !== current.pointerId) return;
  const state = { ...current };
  cleanupTaskDrag();
  if (!state.active) return;
  const task = draft.value.tasks.find((entry) => entry.id === state.taskId);
  if (!task) return;
  if (!state.targetRoleId) {
    announce("team.flowEditor.moveCancelled");
    return;
  }
  if (state.targetRoleId !== state.originRoleId) {
    const targetRoleName = roleTitle(state.targetRoleId);
    const result = moveFlowTaskToRole(draft.value, state.taskId, state.targetRoleId);
    if (!result.ok) {
      setTaskError(result.error, state.taskId);
      return;
    }
    if (commitResult(result)) {
      selectedTaskId.value = state.taskId;
      announce("team.flowEditor.movedRole", { title: task.title, role: targetRoleName });
      focusTaskCard(state.taskId);
    }
    return;
  }
  const targetIndex = dropIndexFor(state);
  const result = moveFlowTaskInLane(draft.value, state.taskId, targetIndex);
  if (!result.ok) {
    setTaskError(result.error, state.taskId);
    return;
  }
  if (commitResult(result)) {
    selectedTaskId.value = state.taskId;
    announce("team.flowEditor.movedToPosition", {
      title: task.title,
      position: targetIndex + 1,
      role: roleTitle(task.roleId),
    });
    focusTaskCard(state.taskId);
  }
}

function onDragPointerCancel(event: PointerEvent): void {
  const current = taskDrag.value;
  if (!current || event.pointerId !== current.pointerId) return;
  cancelTaskDrag(current.active);
}

function onDragKeydown(event: KeyboardEvent): void {
  if (event.key !== "Escape") return;
  event.preventDefault();
  event.stopPropagation();
  cancelTaskDrag(Boolean(taskDrag.value?.active));
}

function cleanupTaskDrag(): void {
  window.removeEventListener("pointermove", onDragPointerMove);
  window.removeEventListener("pointerup", onDragPointerUp);
  window.removeEventListener("pointercancel", onDragPointerCancel);
  window.removeEventListener("keydown", onDragKeydown, true);
  taskDrag.value = null;
}

function cancelTaskDrag(announceCancel: boolean): void {
  const wasActive = Boolean(taskDrag.value?.active);
  cleanupTaskDrag();
  if (announceCancel && wasActive) announce("team.flowEditor.moveCancelled");
}

function startTaskDrag(task: FlowDraftTask, event: PointerEvent): void {
  if (locked.value) return;
  if (event.pointerType === "mouse" && event.button !== 0) return;
  event.stopPropagation();
  event.preventDefault();
  cancelConnection();
  const handle = event.currentTarget as HTMLElement;
  try { handle.setPointerCapture?.(event.pointerId); } catch { /* capture is best-effort */ }
  taskDrag.value = {
    taskId: task.id,
    originRoleId: task.roleId,
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    x: event.clientX,
    y: event.clientY,
    active: false,
    targetRoleId: null,
    dropIndex: null,
  };
  window.addEventListener("pointermove", onDragPointerMove);
  window.addEventListener("pointerup", onDragPointerUp);
  window.addEventListener("pointercancel", onDragPointerCancel);
  window.addEventListener("keydown", onDragKeydown, true);
}

const dragGhostTask = computed(() => {
  const state = taskDrag.value;
  if (!state?.active) return null;
  return draft.value.tasks.find((task) => task.id === state.taskId) ?? null;
});

function showDropBefore(roleId: string, index: number): boolean {
  const state = taskDrag.value;
  return Boolean(
    state?.active
    && state.originRoleId === roleId
    && state.targetRoleId === roleId
    && state.dropIndex === index,
  );
}

function showDropAfter(roleId: string, index: number, laneLength: number): boolean {
  const state = taskDrag.value;
  return Boolean(
    state?.active
    && state.originRoleId === roleId
    && state.targetRoleId === roleId
    && index === laneLength - 1
    && state.dropIndex === laneLength,
  );
}

function laneDropClass(roleId: string): boolean {
  const state = taskDrag.value;
  return Boolean(state?.active && state.targetRoleId === roleId && state.originRoleId !== roleId);
}

// ---- dependency edge overlay (measured from rendered cards) ----

const edges = ref<Array<{ from: string; to: string; d: string }>>([]);
let edgeFrame = 0;
let boardObserver: ResizeObserver | null = null;

function measureEdges(): void {
  const board = boardRef.value;
  if (!board) {
    edges.value = [];
    return;
  }
  const boardRect = board.getBoundingClientRect();
  const cards = board.querySelectorAll<HTMLElement>('[data-test="team-flow-editor-card"]');
  const rects = new Map<string, { left: number; right: number; top: number; height: number; width: number }>();
  for (const card of cards) {
    if (!card.dataset.taskId) continue;
    const rect = card.getBoundingClientRect();
    rects.set(card.dataset.taskId, {
      left: rect.left,
      right: rect.right,
      top: rect.top,
      height: rect.height,
      width: rect.width,
    });
  }
  const fallback = boardRect.width === 0 && boardRect.height === 0
    && [...rects.values()].every((rect) => rect.width === 0 && rect.height === 0);
  function rectFor(taskId: string): { left: number; right: number; top: number; height: number; width: number } | null {
    if (!fallback) {
      const rect = rects.get(taskId);
      if (!rect) return null;
      return {
        left: rect.left - boardRect.left,
        right: rect.right - boardRect.left,
        top: rect.top - boardRect.top,
        height: rect.height,
        width: rect.width,
      };
    }
    const task = draft.value.tasks.find((entry) => entry.id === taskId);
    if (!task) return null;
    const laneIndex = Math.max(0, draft.value.roles.findIndex((role) => role.key === task.roleId));
    const laneTasks = flowDraftTasksInLane(draft.value, task.roleId);
    const index = Math.max(0, laneTasks.findIndex((entry) => entry.id === taskId));
    const left = 14 + index * 196;
    const top = 14 + laneIndex * 128;
    return { left, right: left + 180, top, height: 104, width: 180 };
  }
  const next: Array<{ from: string; to: string; d: string }> = [];
  for (const task of draft.value.tasks) {
    for (const dep of task.dependsOn) {
      const source = rectFor(dep);
      const target = rectFor(task.id);
      if (!source || !target) continue;
      const sx = source.right;
      const sy = source.top + source.height / 2;
      const tx = target.left;
      const ty = target.top + target.height / 2;
      const bend = Math.max(22, Math.abs(tx - sx) * 0.5);
      next.push({
        from: dep,
        to: task.id,
        d: `M ${sx} ${sy} C ${sx + bend} ${sy}, ${tx - bend} ${ty}, ${tx} ${ty}`,
      });
    }
  }
  edges.value = next;
}

function scheduleEdgeMeasure(): void {
  void nextTick(() => {
    measureEdges();
    if (edgeFrame) cancelAnimationFrame(edgeFrame);
    edgeFrame = requestAnimationFrame(() => {
      edgeFrame = 0;
      measureEdges();
    });
  });
}

watch(draft, () => scheduleEdgeMeasure(), { flush: "post" });

function onWindowResize(): void {
  if (edgeFrame) return;
  edgeFrame = requestAnimationFrame(() => {
    edgeFrame = 0;
    measureEdges();
  });
}

onMounted(() => {
  window.addEventListener("resize", onWindowResize);
  if (typeof ResizeObserver !== "undefined" && boardRef.value) {
    boardObserver = new ResizeObserver(() => onWindowResize());
    boardObserver.observe(boardRef.value);
  }
  scheduleEdgeMeasure();
});

onBeforeUnmount(() => {
  window.removeEventListener("resize", onWindowResize);
  boardObserver?.disconnect();
  boardObserver = null;
  if (edgeFrame) {
    cancelAnimationFrame(edgeFrame);
    edgeFrame = 0;
  }
  cleanupConnectPointer();
  cleanupTaskDrag();
});

// ---- keyboard shortcuts ----

function onRootKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape") {
    if (connectingFrom.value) {
      event.preventDefault();
      cancelConnection(true);
    }
    return;
  }
  const target = event.target as HTMLElement | null;
  const editable = Boolean(target && (
    target.tagName === "INPUT"
    || target.tagName === "TEXTAREA"
    || target.tagName === "SELECT"
    || target.isContentEditable
  ));
  if (editable || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "z") return;
  event.preventDefault();
  if (event.shiftKey) redo();
  else undo();
}

function onCardKeydown(event: KeyboardEvent, task: FlowDraftTask): void {
  if (event.key !== "Enter" && event.key !== " ") return;
  const target = event.target as HTMLElement | null;
  if (target && target.closest("button, input, select, textarea")) return;
  event.preventDefault();
  if (connectingFrom.value) completeConnection(task.id);
  else selectTask(task.id);
}

defineExpose({
  getDraft: () => cloneFlowDraft(draft.value),
  undo,
  redo,
  resetDraft,
  applySavedFlow,
  reloadSavedFlow,
  switchFlow,
});
</script>

<template>
  <section
    class="team-flow-editor"
    :data-test="testId"
    :aria-busy="reloading ? 'true' : undefined"
    @keydown="onRootKeydown"
  >
    <header class="flow-editor-toolbar">
      <div class="flow-editor-heading">
        <strong>{{ t("team.flowEditor.title") }}</strong>
        <span v-if="dirty" class="flow-editor-dirty" data-test="team-flow-editor-dirty">
          {{ t("team.flowEditor.dirty") }}
        </span>
      </div>
      <div class="flow-editor-actions">
        <button
          type="button"
          class="flow-editor-button"
          data-test="team-flow-editor-add-open"
          :disabled="locked || !draft.roles.length"
          :title="draft.roles.length ? t('team.flowEditor.addStep') : t('team.flowEditor.noRoles')"
          @click="openAdd()"
        >
          <Plus :size="13" aria-hidden="true" />
          <span>{{ t("team.flowEditor.addStep") }}</span>
        </button>
        <button
          type="button"
          class="flow-editor-icon-button"
          data-test="team-flow-editor-undo"
          :aria-label="t('team.flowEditor.undo')"
          :title="t('team.flowEditor.undo')"
          :disabled="locked || !canUndo"
          @click="undo"
        >
          <Undo2 :size="14" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="flow-editor-icon-button"
          data-test="team-flow-editor-redo"
          :aria-label="t('team.flowEditor.redo')"
          :title="t('team.flowEditor.redo')"
          :disabled="locked || !canRedo"
          @click="redo"
        >
          <Redo2 :size="14" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="flow-editor-button"
          data-test="team-flow-editor-discard"
          :disabled="locked || !dirty"
          @click="requestDiscard"
        >
          {{ t("team.flowEditor.discard") }}
        </button>
        <button
          type="button"
          class="flow-editor-button is-primary"
          data-test="team-flow-editor-save"
          :disabled="locked || !dirty || Boolean(versionConflict)"
          @click="requestSave"
        >
          <Save :size="13" aria-hidden="true" />
          <span>{{ saving ? t("team.flowEditor.saving") : t("team.flowEditor.save") }}</span>
        </button>
      </div>
    </header>

    <p v-if="versionConflict" class="flow-editor-alert" data-test="team-flow-editor-conflict" role="alert">
      {{ t("team.flowEditor.conflict", { version: versionConflict.serverVersion }) }}
      <button
        type="button"
        class="flow-editor-inline-button"
        data-test="team-flow-editor-reload"
        :disabled="locked"
        :aria-busy="reloading ? 'true' : undefined"
        @click="requestReload"
      >{{ reloading ? t("team.flowEditor.reloading") : t("team.flowEditor.reload") }}</button>
    </p>
    <p v-if="saveError" class="flow-editor-alert" data-test="team-flow-editor-save-error" role="alert">{{ saveError }}</p>

    <form
      v-if="addOpen"
      class="flow-editor-add-form"
      data-test="team-flow-editor-add-form"
      @submit.prevent="submitAdd"
    >
      <label class="flow-editor-field">
        <span>{{ t("team.flowEditor.addTitleLabel") }}</span>
        <input
          ref="addTitleInput"
          v-model="addTitle"
          type="text"
          maxlength="200"
          data-test="team-flow-editor-add-title"
          :placeholder="t('team.flowEditor.addTitlePlaceholder')"
          :disabled="locked"
        >
      </label>
      <label class="flow-editor-field">
        <span>{{ t("team.flowEditor.roleLabel") }}</span>
        <select
          v-model="addRoleId"
          data-test="team-flow-editor-add-role"
          :disabled="locked"
          :aria-invalid="addRoleError || undefined"
        >
          <option v-for="role in draft.roles" :key="role.key" :value="role.key">
            {{ role.title?.trim() || role.key }}
          </option>
        </select>
      </label>
      <p v-if="addError" class="flow-editor-error" data-test="team-flow-editor-add-error" role="alert">
        {{ addErrorText }}
      </p>
      <div class="flow-editor-form-actions">
        <button type="button" class="flow-editor-button" data-test="team-flow-editor-add-cancel" :disabled="locked" @click="cancelAdd">
          {{ t("team.flowEditor.cancel") }}
        </button>
        <button type="submit" class="flow-editor-button is-primary" data-test="team-flow-editor-add-submit" :disabled="locked">
          {{ t("team.flowEditor.submitAdd") }}
        </button>
      </div>
    </form>

    <div ref="boardRef" class="flow-editor-board">
      <svg v-if="edges.length" class="flow-editor-edges" aria-hidden="true">
        <path
          v-for="edge in edges"
          :key="`${edge.from}->${edge.to}`"
          :d="edge.d"
          class="flow-editor-edge"
          data-test="team-flow-editor-edge"
          :data-from="edge.from"
          :data-to="edge.to"
          fill="none"
          stroke-width="1.5"
          stroke-linecap="round"
        />
      </svg>

      <p v-if="!draft.roles.length" class="team-muted flow-editor-empty" data-test="team-flow-editor-no-roles">
        {{ t("team.flowEditor.noRoles") }}
      </p>
      <p v-else-if="!draft.tasks.length" class="team-muted flow-editor-empty" data-test="team-flow-editor-empty">
        {{ emptyLabel || t("team.flowEditor.empty") }}
      </p>

      <div class="flow-editor-lanes">
        <section
          v-for="lane in lanes"
          :key="lane.role.key"
          class="flow-editor-lane"
          :class="{ 'is-drop-target': laneDropClass(lane.role.key) }"
          :data-role-lane="lane.role.key"
          data-test="team-flow-editor-lane"
        >
          <header class="flow-editor-lane-head">
            <div class="flow-editor-lane-title">
              <strong>{{ lane.role.title?.trim() || lane.role.key }}</strong>
              <span v-if="lane.role.responsibility" class="flow-editor-lane-duty">{{ lane.role.responsibility }}</span>
            </div>
            <button
              type="button"
              class="flow-editor-lane-add"
              data-test="team-flow-editor-lane-add"
              :aria-label="t('team.flowEditor.laneAdd', { role: lane.role.title?.trim() || lane.role.key })"
              :title="t('team.flowEditor.laneAdd', { role: lane.role.title?.trim() || lane.role.key })"
              :disabled="locked"
              @click="openAdd(lane.role.key)"
            >
              <Plus :size="12" aria-hidden="true" />
            </button>
          </header>

          <div class="flow-editor-lane-tasks">
            <p v-if="!lane.tasks.length" class="flow-editor-lane-empty">
              {{ t("team.flowEditor.laneEmpty") }}
            </p>
            <template v-for="(task, index) in lane.tasks" :key="task.id">
              <article
                class="flow-editor-card"
                :class="{
                  'is-selected': selectedTaskId === task.id,
                  'is-drag-origin': taskDrag?.active && taskDrag.taskId === task.id,
                  'is-connect-source': connectingFrom === task.id,
                  'is-connect-target': Boolean(connectingFrom) && connectingFrom !== task.id,
                }"
                :tabindex="locked ? -1 : 0"
                role="group"
                data-test="team-flow-editor-card"
                :data-task-id="task.id"
                :data-role-id="task.roleId"
                :aria-label="t('team.flowEditor.stepLabel', { title: task.title, role: roleTitle(task.roleId) })"
                @click="selectTask(task.id)"
                @keydown="onCardKeydown($event, task)"
              >
                <span
                  v-if="showDropBefore(lane.role.key, index)"
                  class="flow-editor-drop-slot"
                  data-test="team-flow-editor-drop-slot"
                  style="pointer-events: none"
                  role="presentation"
                />
                <div class="flow-editor-card-top">
                  <button
                    type="button"
                    class="flow-editor-drag-handle"
                    data-test="team-flow-editor-drag-handle"
                    :aria-label="t('team.flowEditor.dragHandle', { title: task.title })"
                    :title="t('team.flowEditor.dragHandle', { title: task.title })"
                    :disabled="locked"
                    @click.stop.prevent
                    @pointerdown.stop.prevent="startTaskDrag(task, $event)"
                  >
                    <GripVertical :size="14" aria-hidden="true" />
                  </button>
                  <strong class="flow-editor-card-title">{{ task.title }}</strong>
                </div>
                <div class="flow-editor-card-foot">
                  <span class="flow-editor-role-badge">{{ roleTitle(task.roleId) }}</span>
                  <button
                    type="button"
                    class="flow-editor-connect-port"
                    :class="{ 'is-active': connectingFrom === task.id }"
                    data-test="team-flow-editor-connect-port"
                    :aria-label="connectingFrom === task.id
                      ? t('team.flowEditor.connectPortActive', { title: task.title })
                      : t('team.flowEditor.connectPort', { title: task.title })"
                    :aria-pressed="connectingFrom === task.id"
                    :title="connectingFrom === task.id
                      ? t('team.flowEditor.connectPortActive', { title: task.title })
                      : t('team.flowEditor.connectPort', { title: task.title })"
                    :disabled="locked"
                    @click.stop="onConnectClick(task.id)"
                    @pointerdown.stop="onConnectPointerDown(task, $event)"
                  >
                    <Plus :size="11" aria-hidden="true" />
                  </button>
                </div>
                <p class="flow-editor-card-deps" data-test="team-flow-editor-card-deps">
                  {{ task.dependsOn.length
                    ? t("team.flowEditor.waitsFor", { names: dependencyNames(task) })
                    : t("team.flowEditor.noPrerequisites") }}
                </p>
                <p
                  v-if="taskError && taskError.taskId === task.id"
                  class="flow-editor-error"
                  data-test="team-flow-editor-card-error"
                  role="alert"
                >{{ taskErrorText }}</p>
                <button
                  v-if="connectingFrom && connectingFrom !== task.id"
                  type="button"
                  class="flow-editor-connect-target"
                  data-test="team-flow-editor-connect-target"
                  :disabled="locked"
                  @click.stop="completeConnection(task.id)"
                >{{ t("team.flowEditor.connectTarget") }}</button>
                <span
                  v-if="showDropAfter(lane.role.key, index, lane.tasks.length)"
                  class="flow-editor-drop-slot is-after"
                  data-test="team-flow-editor-drop-slot"
                  style="pointer-events: none"
                  role="presentation"
                />
              </article>
            </template>
          </div>
        </section>
      </div>
    </div>

    <section v-if="selectedTask" class="flow-editor-detail" data-test="team-flow-editor-detail">
      <header class="flow-editor-detail-head">
        <strong>{{ t("team.flowEditor.stepDetails") }}</strong>
        <button
          type="button"
          class="flow-editor-icon-button"
          data-test="team-flow-editor-detail-close"
          :aria-label="t('team.flowEditor.closeDetails')"
          :title="t('team.flowEditor.closeDetails')"
          @click="selectedTaskId = null"
        >
          <X :size="13" aria-hidden="true" />
        </button>
      </header>

      <form class="flow-editor-title-form" @submit.prevent="submitTitle">
        <label class="flow-editor-field">
          <span>{{ t("team.flowEditor.stepTitle") }}</span>
          <input
            v-model="editTitle"
            type="text"
            maxlength="200"
            data-test="team-flow-editor-title-input"
            :disabled="locked"
          >
        </label>
        <button type="submit" class="flow-editor-button" data-test="team-flow-editor-title-save" :disabled="locked">
          {{ t("team.flowEditor.saveTitle") }}
        </button>
      </form>

      <div class="flow-editor-detail-grid">
        <label class="flow-editor-field">
          <span>{{ t("team.flowEditor.roleLabel") }}</span>
          <select
            :value="selectedTask.roleId"
            data-test="team-flow-editor-role-select"
            :disabled="locked"
            @change="changeRole(($event.target as HTMLSelectElement).value)"
          >
            <option v-for="role in draft.roles" :key="role.key" :value="role.key">
              {{ role.title?.trim() || role.key }}
            </option>
          </select>
        </label>

        <div class="flow-editor-order-field">
          <span>{{ t("team.flowEditor.laneOrder") }}</span>
          <div class="flow-editor-order-actions">
            <button
              type="button"
              class="flow-editor-button"
              data-test="team-flow-editor-move-up"
              :disabled="locked || !canMoveUp"
              @click="moveTaskInLane(selectedTask.id, -1)"
            >
              <ArrowUp :size="13" aria-hidden="true" />
              <span>{{ t("team.flowEditor.moveUp") }}</span>
            </button>
            <button
              type="button"
              class="flow-editor-button"
              data-test="team-flow-editor-move-down"
              :disabled="locked || !canMoveDown"
              @click="moveTaskInLane(selectedTask.id, 1)"
            >
              <ArrowDown :size="13" aria-hidden="true" />
              <span>{{ t("team.flowEditor.moveDown") }}</span>
            </button>
          </div>
        </div>
      </div>

      <div class="flow-editor-deps-editor">
        <span class="flow-editor-field-label">{{ t("team.flowEditor.prerequisites") }}</span>
        <ul v-if="selectedTask.dependsOn.length" class="flow-editor-dep-list">
          <li v-for="dep in selectedTask.dependsOn" :key="dep" class="flow-editor-dep-chip" data-test="team-flow-editor-dep-chip" :data-dependency-id="dep">
            <span>{{ taskTitle(dep) }}</span>
            <button
              type="button"
              class="flow-editor-dep-remove"
              data-test="team-flow-editor-dep-remove"
              :aria-label="t('team.flowEditor.removeDependency', { title: taskTitle(dep) })"
              :title="t('team.flowEditor.removeDependency', { title: taskTitle(dep) })"
              :disabled="locked"
              @click="removeDependency(selectedTask.id, dep)"
            >
              <X :size="11" aria-hidden="true" />
            </button>
          </li>
        </ul>
        <p v-else class="flow-editor-muted">{{ t("team.flowEditor.noPrerequisites") }}</p>
        <div class="flow-editor-dep-add">
          <select
            v-model="newDependencyId"
            data-test="team-flow-editor-dep-select"
            :aria-label="t('team.flowEditor.prerequisiteSelect')"
            :disabled="locked || !addableDependencies.length"
          >
            <option value="">{{ t("team.flowEditor.prerequisiteSelect") }}</option>
            <option v-for="candidate in addableDependencies" :key="candidate.id" :value="candidate.id">
              {{ candidate.title }}
            </option>
          </select>
          <button
            type="button"
            class="flow-editor-button"
            data-test="team-flow-editor-dep-add"
            :disabled="locked || !newDependencyId"
            @click="submitDependency"
          >{{ t("team.flowEditor.addPrerequisite") }}</button>
        </div>
        <p v-if="!addableDependencies.length" class="flow-editor-muted" data-test="team-flow-editor-no-more-deps">
          {{ t("team.flowEditor.noAvailablePrerequisite") }}
        </p>
        <p
          v-if="taskError && taskError.taskId === selectedTask.id"
          class="flow-editor-error"
          data-test="team-flow-editor-detail-error"
          role="alert"
        >{{ taskErrorText }}</p>
      </div>

      <div class="flow-editor-detail-actions">
        <button
          type="button"
          class="flow-editor-button is-danger"
          data-test="team-flow-editor-delete"
          :disabled="locked"
          @click="deleteSelectedTask"
        >
          <Trash2 :size="13" aria-hidden="true" />
          <span>{{ t("team.flowEditor.deleteStep") }}</span>
        </button>
      </div>
    </section>

    <p class="flow-editor-feedback" data-test="team-flow-editor-feedback" role="status" aria-live="polite">
      {{ feedbackText }}
    </p>

    <Teleport to="body">
      <div
        v-if="dragGhostTask && taskDrag"
        class="flow-editor-drag-ghost"
        data-test="team-flow-editor-drag-ghost"
        aria-hidden="true"
        :style="{ transform: `translate(${taskDrag.x}px, ${taskDrag.y}px)` }"
      >
        <strong>{{ dragGhostTask.title }}</strong>
        <span>{{ roleTitle(taskDrag.targetRoleId ?? taskDrag.originRoleId) }}</span>
      </div>
      <svg
        v-if="connectPreview"
        class="flow-editor-connect-preview"
        aria-hidden="true"
      >
        <line
          :x1="connectPreview.x1"
          :y1="connectPreview.y1"
          :x2="connectPreview.x2"
          :y2="connectPreview.y2"
        />
      </svg>
    </Teleport>
  </section>
</template>

<style scoped>
.team-flow-editor {
  display: grid;
  gap: 0.625rem;
  min-width: 0;
  max-width: 100%;
  color: var(--fg);
  overflow-wrap: anywhere;
}
.flow-editor-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  min-width: 0;
}
.flow-editor-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.375rem;
  min-width: 0;
}
.flow-editor-heading strong { font-size: 0.8125rem; font-weight: 600; }
.flow-editor-dirty {
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  padding: 0.0625rem 0.375rem;
  color: var(--accent);
  font-size: 0.5625rem;
  font-weight: 600;
}
.flow-editor-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.3125rem;
  min-width: 0;
}
.flow-editor-button,
.flow-editor-icon-button,
.flow-editor-inline-button,
.flow-editor-lane-add,
.flow-editor-drag-handle,
.flow-editor-connect-port,
.flow-editor-connect-target,
.flow-editor-dep-remove {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.25rem;
  border: 1px solid var(--hairline);
  background: var(--raised);
  color: var(--fg);
  cursor: pointer;
  font: inherit;
  transition:
    background-color var(--dur-fast, 140ms) ease,
    border-color var(--dur-fast, 140ms) ease,
    color var(--dur-fast, 140ms) ease,
    box-shadow var(--dur-fast, 140ms) ease,
    transform var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.flow-editor-button {
  min-height: 1.75rem;
  border-radius: 0.5rem;
  padding: 0.25rem 0.5rem;
  font-size: 0.6875rem;
  font-weight: 550;
}
.flow-editor-button:hover:not(:disabled),
.flow-editor-icon-button:hover:not(:disabled),
.flow-editor-lane-add:hover:not(:disabled),
.flow-editor-connect-port:hover:not(:disabled),
.flow-editor-connect-target:hover:not(:disabled),
.flow-editor-dep-remove:hover:not(:disabled) { background: var(--fill-hover); }
.flow-editor-button:active:not(:disabled),
.flow-editor-icon-button:active:not(:disabled),
.flow-editor-lane-add:active:not(:disabled),
.flow-editor-connect-port:active:not(:disabled) { transform: scale(0.97); }
.flow-editor-button:focus-visible,
.flow-editor-icon-button:focus-visible,
.flow-editor-inline-button:focus-visible,
.flow-editor-lane-add:focus-visible,
.flow-editor-drag-handle:focus-visible,
.flow-editor-connect-port:focus-visible,
.flow-editor-connect-target:focus-visible,
.flow-editor-dep-remove:focus-visible,
.flow-editor-field input:focus-visible,
.flow-editor-field select:focus-visible,
.flow-editor-dep-add select:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.flow-editor-button.is-primary {
  border-color: color-mix(in srgb, var(--accent) 45%, var(--hairline));
  background: color-mix(in srgb, var(--accent) 13%, var(--raised));
  color: var(--fg);
}
.flow-editor-button.is-danger { color: var(--danger); }
.flow-editor-button:disabled,
.flow-editor-icon-button:disabled,
.flow-editor-inline-button:disabled,
.flow-editor-lane-add:disabled,
.flow-editor-drag-handle:disabled,
.flow-editor-connect-port:disabled,
.flow-editor-connect-target:disabled,
.flow-editor-dep-remove:disabled {
  cursor: default;
  opacity: 0.45;
}
.flow-editor-icon-button {
  flex: none;
  width: 1.75rem;
  height: 1.75rem;
  border-radius: 999px;
  padding: 0;
}
.flow-editor-inline-button {
  margin-left: 0.375rem;
  border-radius: 999px;
  padding: 0.125rem 0.5rem;
  font-size: 0.6875rem;
}
.flow-editor-alert {
  margin: 0;
  border: 1px solid color-mix(in srgb, var(--danger) 35%, var(--hairline));
  border-radius: 0.625rem;
  background: color-mix(in srgb, var(--danger) 8%, var(--raised));
  padding: 0.5rem 0.625rem;
  color: var(--fg);
  font-size: 0.75rem;
  line-height: 1.45;
}
.flow-editor-add-form {
  display: grid;
  gap: 0.5rem;
  border: 1px solid var(--hairline);
  border-radius: 0.75rem;
  background: var(--raised);
  padding: 0.625rem;
  min-width: 0;
}
.flow-editor-field {
  display: grid;
  gap: 0.1875rem;
  min-width: 0;
  color: var(--fg-muted);
  font-size: 0.6875rem;
}
.flow-editor-field input,
.flow-editor-field select,
.flow-editor-dep-add select {
  min-width: 0;
  width: 100%;
  border: 1px solid var(--hairline);
  border-radius: 0.5rem;
  background: var(--bg);
  padding: 0.375rem 0.5rem;
  color: var(--fg);
  font: inherit;
  font-size: 0.75rem;
}
.flow-editor-form-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 0.375rem;
}
.flow-editor-board {
  position: relative;
  display: grid;
  gap: 0.5rem;
  min-width: 0;
  max-width: 100%;
  border-radius: 0.875rem;
  background:
    radial-gradient(circle at 1px 1px, color-mix(in srgb, var(--fg-muted) 18%, transparent) 1px, transparent 0)
    0 0 / 16px 16px,
    var(--surface);
  box-shadow: inset 0 0 0 1px var(--hairline);
  padding: 0.5rem;
}
.flow-editor-edges {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: visible;
  pointer-events: none;
}
.flow-editor-edge { stroke: color-mix(in srgb, var(--fg-muted) 48%, transparent); }
.flow-editor-empty,
.flow-editor-muted {
  margin: 0;
  color: var(--fg-muted);
  font-size: 0.75rem;
  line-height: 1.45;
}
.flow-editor-empty { padding: 0.625rem; }
.flow-editor-lanes {
  position: relative;
  z-index: 1;
  display: grid;
  gap: 0.375rem;
  min-width: 0;
}
.flow-editor-lane {
  display: grid;
  grid-template-columns: minmax(5.75rem, 8rem) minmax(0, 1fr);
  gap: 0.5rem;
  align-items: start;
  min-width: 0;
  border: 1px dashed transparent;
  border-radius: 0.75rem;
  padding: 0.375rem;
  transition:
    border-color var(--dur-fast, 140ms) ease,
    background-color var(--dur-fast, 140ms) ease;
}
.flow-editor-lane.is-drop-target {
  border-color: color-mix(in srgb, var(--accent) 55%, transparent);
  background: color-mix(in srgb, var(--accent) 7%, transparent);
}
.flow-editor-lane-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.25rem;
  min-width: 0;
}
.flow-editor-lane-title { display: grid; gap: 0.125rem; min-width: 0; }
.flow-editor-lane-title strong { font-size: 0.75rem; font-weight: 600; overflow-wrap: anywhere; }
.flow-editor-lane-duty { color: var(--fg-muted); font-size: 0.625rem; line-height: 1.35; }
.flow-editor-lane-add {
  flex: none;
  width: 1.375rem;
  height: 1.375rem;
  border-radius: 999px;
  padding: 0;
}
.flow-editor-lane-tasks {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 0.5rem;
  min-width: 0;
}
.flow-editor-lane-empty {
  margin: 0;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  line-height: 1.45;
  padding: 0.25rem 0;
}
.flow-editor-card {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 0.3125rem;
  width: min(100%, 11.75rem);
  min-width: 0;
  border: 1px solid var(--hairline);
  border-left: 3px solid color-mix(in srgb, var(--fg-muted) 55%, transparent);
  border-radius: 0.75rem;
  background: var(--raised);
  padding: 0.5rem 0.5625rem;
  cursor: pointer;
  transition:
    border-color var(--dur-fast, 140ms) ease,
    box-shadow var(--dur-fast, 140ms) ease,
    opacity var(--dur-fast, 140ms) ease,
    transform var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.flow-editor-card:hover { box-shadow: 0 2px 10px rgb(0 0 0 / 10%); }
.flow-editor-card:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.flow-editor-card.is-selected { box-shadow: 0 0 0 2px var(--accent); }
.flow-editor-card.is-drag-origin { opacity: 0.35; }
.flow-editor-card.is-connect-source { border-color: color-mix(in srgb, var(--accent) 55%, var(--hairline)); }
.flow-editor-card.is-connect-target { border-style: dashed; border-color: color-mix(in srgb, var(--accent) 45%, var(--hairline)); }
.flow-editor-card-top { display: flex; align-items: flex-start; gap: 0.25rem; min-width: 0; }
.flow-editor-card-title {
  min-width: 0;
  font-size: 0.75rem;
  font-weight: 600;
  line-height: 1.3;
  overflow-wrap: anywhere;
}
.flow-editor-drag-handle {
  flex: none;
  width: 1.375rem;
  height: 1.375rem;
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  padding: 0;
  color: var(--fg-muted);
  cursor: grab;
  touch-action: none;
}
.flow-editor-drag-handle:active { cursor: grabbing; }
.flow-editor-card-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.3125rem;
  min-width: 0;
}
.flow-editor-role-badge {
  min-width: 0;
  overflow: hidden;
  border-radius: 999px;
  background: var(--fill-hover);
  padding: 0.0625rem 0.375rem;
  color: var(--fg-muted);
  font-size: 0.625rem;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.flow-editor-connect-port {
  flex: none;
  width: 1.25rem;
  height: 1.25rem;
  border-radius: 999px;
  padding: 0;
  color: var(--fg-muted);
  touch-action: none;
}
.flow-editor-connect-port.is-active {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 14%, var(--raised));
  color: var(--accent);
}
.flow-editor-card-deps {
  margin: 0;
  color: var(--fg-muted);
  font-size: 0.625rem;
  line-height: 1.4;
  overflow-wrap: anywhere;
}
.flow-editor-connect-target {
  align-self: flex-start;
  border-radius: 0.4375rem;
  padding: 0.1875rem 0.4375rem;
  font-size: 0.625rem;
  font-weight: 600;
}
.flow-editor-drop-slot {
  position: absolute;
  top: 0.3125rem;
  bottom: 0.3125rem;
  left: -0.3125rem;
  width: 0.125rem;
  border-radius: 999px;
  background: var(--accent);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 22%, transparent);
  pointer-events: none;
}
.flow-editor-drop-slot.is-after {
  left: auto;
  right: -0.3125rem;
}
.flow-editor-error {
  margin: 0;
  color: var(--danger);
  font-size: 0.6875rem;
  line-height: 1.4;
  overflow-wrap: anywhere;
}
.flow-editor-detail {
  display: grid;
  gap: 0.5rem;
  min-width: 0;
  border: 1px solid var(--hairline);
  border-radius: 0.75rem;
  background: var(--raised);
  padding: 0.625rem;
}
.flow-editor-detail-head { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; }
.flow-editor-detail-head strong { font-size: 0.8125rem; font-weight: 600; }
.flow-editor-title-form {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 0.375rem;
}
.flow-editor-title-form .flow-editor-field { flex: 1 1 9rem; }
.flow-editor-detail-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 0.5rem;
  min-width: 0;
}
.flow-editor-order-field { display: grid; gap: 0.1875rem; min-width: 0; color: var(--fg-muted); font-size: 0.6875rem; }
.flow-editor-order-actions { display: flex; flex-wrap: wrap; gap: 0.3125rem; }
.flow-editor-deps-editor { display: grid; gap: 0.375rem; min-width: 0; }
.flow-editor-field-label { color: var(--fg-muted); font-size: 0.6875rem; }
.flow-editor-dep-list {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3125rem;
  margin: 0;
  padding: 0;
  list-style: none;
}
.flow-editor-dep-chip {
  display: inline-flex;
  align-items: center;
  gap: 0.125rem;
  max-width: 100%;
  border: 1px solid var(--hairline);
  border-radius: 999px;
  background: var(--bg);
  padding: 0.125rem 0.1875rem 0.125rem 0.4375rem;
  color: var(--fg);
  font-size: 0.6875rem;
}
.flow-editor-dep-chip > span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.flow-editor-dep-remove {
  flex: none;
  width: 1.125rem;
  height: 1.125rem;
  border: 0;
  border-radius: 999px;
  background: transparent;
  padding: 0;
  color: var(--fg-muted);
}
.flow-editor-dep-add {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.3125rem;
  min-width: 0;
}
.flow-editor-dep-add select { flex: 1 1 8rem; width: auto; }
.flow-editor-detail-actions { display: flex; flex-wrap: wrap; justify-content: flex-start; gap: 0.375rem; }
.flow-editor-feedback {
  margin: 0;
  min-height: 1rem;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  line-height: 1.4;
}
.flow-editor-drag-ghost {
  position: fixed;
  top: 0;
  left: 0;
  z-index: 120;
  display: grid;
  gap: 0.125rem;
  max-width: 12rem;
  margin: -0.375rem 0 0 -0.375rem;
  border: 1px solid var(--hairline);
  border-radius: 0.75rem;
  background: var(--raised);
  padding: 0.5rem 0.625rem;
  box-shadow: 0 10px 28px rgb(0 0 0 / 22%);
  color: var(--fg);
  font-size: 0.75rem;
  pointer-events: none;
  will-change: transform;
}
.flow-editor-drag-ghost strong { font-weight: 600; overflow-wrap: anywhere; }
.flow-editor-drag-ghost span { color: var(--fg-muted); font-size: 0.625rem; }
.flow-editor-connect-preview {
  position: fixed;
  inset: 0;
  z-index: 110;
  width: 100vw;
  height: 100vh;
  pointer-events: none;
}
.flow-editor-connect-preview line {
  stroke: var(--accent);
  stroke-width: 1.5;
  stroke-linecap: round;
  stroke-dasharray: 4 4;
}
@media (max-width: 640px) {
  .flow-editor-lane { grid-template-columns: minmax(0, 1fr); }
  .flow-editor-lane-head { align-items: center; }
  .flow-editor-lane-title { grid-template-columns: auto minmax(0, 1fr); align-items: baseline; gap: 0.375rem; }
  .flow-editor-card { width: 100%; }
  .flow-editor-drop-slot {
    top: -0.3125rem;
    right: 0.375rem;
    bottom: auto;
    left: 0.375rem;
    width: auto;
    height: 0.125rem;
  }
  .flow-editor-drop-slot.is-after {
    top: auto;
    right: 0.375rem;
    bottom: -0.3125rem;
    left: 0.375rem;
  }
  .flow-editor-detail-grid { grid-template-columns: minmax(0, 1fr); }
  .flow-editor-detail {
    position: sticky;
    bottom: 0;
    z-index: 3;
    max-height: 58vh;
    overflow-y: auto;
    box-shadow: 0 -8px 24px rgb(0 0 0 / 16%);
  }
  .flow-editor-actions { width: 100%; }
  .flow-editor-button { min-height: 2.125rem; }
  .flow-editor-icon-button { width: 2.125rem; height: 2.125rem; }
  .flow-editor-lane-add { width: 1.75rem; height: 1.75rem; }
}
@media (prefers-reduced-motion: reduce) {
  .flow-editor-button,
  .flow-editor-icon-button,
  .flow-editor-inline-button,
  .flow-editor-lane-add,
  .flow-editor-drag-handle,
  .flow-editor-connect-port,
  .flow-editor-connect-target,
  .flow-editor-dep-remove,
  .flow-editor-lane,
  .flow-editor-card { transition: none; }
  .flow-editor-button:active:not(:disabled),
  .flow-editor-icon-button:active:not(:disabled),
  .flow-editor-lane-add:active:not(:disabled),
  .flow-editor-connect-port:active:not(:disabled) { transform: none; }
}
</style>
