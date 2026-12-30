<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { ArrowUpRight, CalendarClock, LoaderCircle, Pencil, Play, Plus, Trash2, X } from "lucide-vue-next";
import type { ThreadEngine } from "../thread/store";
import PluginSlot from "../thread/PluginSlot.vue";
import { isPluginUnavailable } from "../lib/bot-group-api";
import { confirm } from "../lib/use-confirm";
import { avatarForThread } from "../lib/bot-avatar-state";
import { lockBodyScroll, modalLayers, pushModal, unlockBodyScroll } from "../lib/mobile-back";
import BotAvatar from "./BotAvatar.vue";
import UiSwitch from "./UiSwitch.vue";

type Trigger =
  | { type: "once"; at: string }
  | { type: "interval"; ms: number }
  | { type: "cron"; expression: string };

interface ScheduledJob {
  id: string;
  name: string;
  threadId: string;
  text: string;
  trigger: Trigger;
  nextRunAt: number;
  enabled: boolean;
  lastDispatchedAt?: string | null;
  lastDispatchedTurnId?: string | null;
}

type OwnedScheduledJob = ScheduledJob & { ownerInstanceId: string };

interface SchedulerThread {
  id: string;
  kind: string;
  title?: string;
  profileId?: string;
  executionDriver?: string | null;
  settings?: unknown;
  policy?: unknown;
  revision?: number;
  status?: string;
}

type AudienceFilter = "all" | "bot" | "session";
type CreationPreset = "daily" | "hourly" | "interval" | "once" | "cron" | "keep-interval";

interface TaskOwner {
  name: string;
  kind: AudienceFilter;
  avatar?: ReturnType<typeof avatarForThread>;
  driver?: string | null;
}

const props = defineProps<{ store: ThreadEngine; locale?: string; instanceId?: string }>();
const emit = defineEmits<{ close: []; "open-thread": [scope: { instanceId: string; threadId: string }] }>();
const panel = ref<HTMLElement | null>(null);
let closed = false;
let unregisterLayer: (() => void) | null = null;
let previouslyFocused: HTMLElement | null = null;
const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

function requestClose(): void {
  if (closed) return;
  closed = true;
  emit("close");
}

function onKeydown(event: KeyboardEvent): void {
  const top = modalLayers.value[modalLayers.value.length - 1];
  // A nested confirm owns Escape and Tab while it is on top.
  const ownsTop = !top || top.id === "scheduled-tasks" || top.id === "scheduled-tasks-panel";
  if (event.key === "Escape") {
    if (event.defaultPrevented || !ownsTop) return;
    event.preventDefault();
    requestClose();
    return;
  }
  if (event.key !== "Tab" || !ownsTop || !panel.value?.contains(document.activeElement)) return;
  const focusables = Array.from(panel.value.querySelectorAll<HTMLElement>(FOCUSABLE));
  if (!focusables.length) return;
  const first = focusables[0]!;
  const last = focusables[focusables.length - 1]!;
  const active = document.activeElement as HTMLElement | null;
  if (event.shiftKey && active === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
  }
}
const zh = computed(() => props.locale?.startsWith("zh") ?? false);
const jobs = ref<OwnedScheduledJob[]>([]);
let loadEpoch = 0;
let disposed = false;
let pendingRemovalId = "";
let busyOwner: symbol | null = null;
const schedulerListRevision = ref(0);
const selectedInstanceId = ref(props.instanceId ?? "");
const loading = ref(false);
const busy = ref(false);
const pendingToggleIds = ref(new Set<string>());
const pendingRunIds = ref(new Set<string>());
const runNotices = ref<Record<string, string>>({});
const runNoticeTimers = new Map<string, ReturnType<typeof setTimeout>>();
const toggleErrors = ref<Record<string, string>>({});
const error = ref("");
const disabled = ref(false);
const composerOpen = ref(false);
const editingJob = ref<OwnedScheduledJob | null>(null);
const editingTriggerKey = ref("");
const editingIntervalMs = ref<number | null>(null);
const intervalMinutes = ref("15");
const threadId = ref("");
const text = ref("");
const name = ref("");
const creationPreset = ref<CreationPreset>("daily");
const searchTerm = ref("");
const audienceFilter = ref<AudienceFilter>("all");
const onceAt = ref("");
const cron = ref("0 9 * * *");

function toLocalDateTimeInput(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function isWholeMinuteInterval(ms: number): boolean {
  return ms >= 60_000 && ms % 60_000 === 0 && ms <= 86_400_000;
}

function formatIntervalDuration(ms: number): string {
  if (ms % 60_000 === 0) return zh.value ? `${ms / 60_000} 分钟` : `${ms / 60_000} minutes`;
  const seconds = ms / 1_000;
  return zh.value ? `${seconds} 秒` : `${seconds}s`;
}

function formatIntervalSearch(ms: number): string {
  if (ms % 60_000 === 0) return `${ms / 60_000} min`;
  return `${ms / 1_000}s`;
}

function openThread(job: OwnedScheduledJob): void {
  if (!job.threadId) return;
  emit("open-thread", { instanceId: job.ownerInstanceId, threadId: job.threadId });
}

function triggerFormKey(): string {
  const intervalPart = editingJob.value?.trigger.type === "interval" ? editingJob.value.trigger.ms : "";
  return `${creationPreset.value}|${onceAt.value}|${cron.value.trim()}|${intervalPart}|${creationPreset.value === "interval" ? intervalMinutes.value : ""}`;
}

function resetForm(): void {
  editingJob.value = null;
  editingTriggerKey.value = "";
  editingIntervalMs.value = null;
  threadId.value = "";
  text.value = "";
  name.value = "";
  creationPreset.value = "daily";
  intervalMinutes.value = "15";
  onceAt.value = "";
  cron.value = "0 9 * * *";
}

function toggleCreateComposer(): void {
  if (composerOpen.value && !editingJob.value) {
    composerOpen.value = false;
    return;
  }
  resetForm();
  composerOpen.value = true;
}

function startEdit(job: OwnedScheduledJob): void {
  if (busy.value || pendingToggleIds.value.has(job.id) || pendingRunIds.value.has(job.id)) return;
  editingIntervalMs.value = null;
  editingJob.value = job;
  threadId.value = job.threadId;
  name.value = job.name;
  text.value = job.text;
  if (job.trigger.type === "once") {
    creationPreset.value = "once";
    onceAt.value = toLocalDateTimeInput(job.trigger.at);
    cron.value = "0 9 * * *";
  } else if (job.trigger.type === "interval") {
    if (job.trigger.ms === 3_600_000) {
      creationPreset.value = "hourly";
    } else if (isWholeMinuteInterval(job.trigger.ms)) {
      creationPreset.value = "interval";
      intervalMinutes.value = String(job.trigger.ms / 60_000);
    } else {
      // Legacy sub-minute/non-whole-minute spacing stays losslessly
      // available through keep-interval until the user picks a new preset.
      creationPreset.value = "keep-interval";
      editingIntervalMs.value = job.trigger.ms;
    }
    onceAt.value = "";
    cron.value = "0 9 * * *";
  } else if (job.trigger.expression === "0 9 * * *") {
    creationPreset.value = "daily";
    onceAt.value = "";
    cron.value = "0 9 * * *";
  } else {
    creationPreset.value = "cron";
    onceAt.value = "";
    cron.value = job.trigger.expression;
  }
  editingTriggerKey.value = triggerFormKey();
  error.value = "";
  composerOpen.value = true;
}

function cancelComposer(): void {
  composerOpen.value = false;
  resetForm();
}

const instanceOptions = computed(() => props.store.data.remoteInstances);
const schedulerThreads = computed<SchedulerThread[]>(() => {
  const instanceId = selectedInstanceId.value;
  if (!instanceId) return [];
  const forKinds = (props.store as ThreadEngine & {
    threadsForKinds?: (id: string, kinds: readonly string[]) => SchedulerThread[];
  }).threadsForKinds;
  if (forKinds) return forKinds(instanceId, ["direct", "session", "group", "topic"]);
  const threadsFor = (props.store as ThreadEngine & {
    threadsFor?: (id: string) => SchedulerThread[];
  }).threadsFor;
  return threadsFor ? threadsFor(instanceId) : [];
});
const threadOptions = computed(() => schedulerThreads.value.filter((thread) => thread.status !== "archived" && thread.status !== "deleted"));
const normalizedQuery = computed(() => searchTerm.value.trim().toLowerCase());

function threadName(threadIdValue: string): string {
  return schedulerThreads.value.find((thread) => thread.id === threadIdValue)?.title || threadIdValue;
}

function ownerFor(job: OwnedScheduledJob): TaskOwner {
  const thread = schedulerThreads.value.find((candidate) => candidate.id === job.threadId);
  if (!thread) return { name: threadName(job.threadId), kind: "session" };
  const kind = thread.kind === "direct" ? "bot" : "session";
  const avatarThread = thread.kind === "direct" ? thread : undefined;
  return {
    name: thread.title || threadName(job.threadId),
    kind,
    avatar: avatarThread ? avatarForThread(avatarThread as never) : undefined,
    driver: thread.executionDriver ?? null,
  };
}

function triggerSearchLabel(trigger: Trigger): string {
  if (trigger.type === "once") return trigger.at;
  if (trigger.type === "interval") return formatIntervalSearch(trigger.ms);
  return trigger.expression;
}

function ownerSearchLabel(job: OwnedScheduledJob): string {
  return `${ownerFor(job).name} ${threadName(job.threadId)} ${job.threadId}`;
}

function triggerLabel(trigger: Trigger): string {
  if (trigger.type === "once") return `${zh.value ? "一次" : "Once"} · ${new Date(trigger.at).toLocaleString(props.locale)}`;
  if (trigger.type === "interval") {
    if (trigger.ms === 3_600_000) return zh.value ? "每小时" : "Every hour";
    return formatIntervalDuration(trigger.ms);
  }
  if (trigger.expression === "0 9 * * *") return zh.value ? "每天 09:00" : "Every day at 09:00";
  return `Cron · ${trigger.expression}`;
}

const filteredJobs = computed(() => {
  const term = normalizedQuery.value;
  return [...jobs.value]
    .filter((job) => audienceFilter.value === "all" || ownerFor(job).kind === audienceFilter.value)
    .filter((job) => !term || [
      job.name,
      job.text,
      job.threadId,
      triggerLabel(job.trigger),
      triggerSearchLabel(job.trigger),
      ownerSearchLabel(job),
    ].join(" ").toLowerCase().includes(term))
    .sort((left, right) => {
      if (left.enabled !== right.enabled) return left.enabled ? -1 : 1;
      return left.nextRunAt - right.nextRunAt || left.name.localeCompare(right.name) || left.id.localeCompare(right.id);
    });
});

function schedulerUnavailable(cause: unknown): boolean {
  const code = (cause as { code?: unknown }).code;
  return code === "METHOD_NOT_FOUND" || code === "method-not-found" || isPluginUnavailable(cause);
}

async function load(): Promise<void> {
  const instanceId = selectedInstanceId.value;
  const epoch = ++loadEpoch;
  if (!instanceId) {
    busy.value = false;
    pendingToggleIds.value = new Set();
    pendingRemovalId = "";
    toggleErrors.value = {};
    jobs.value = [];
    loading.value = false;
    disabled.value = false;
    return;
  }
  loading.value = true;
  error.value = "";
  disabled.value = false;
  try {
    const loadThreads = props.store.loadThreads;
    if (loadThreads) {
      await Promise.allSettled([
        loadThreads({ instanceId, kind: "direct", limit: 200 }),
        loadThreads({ instanceId, kind: "session", limit: 200 }),
        loadThreads({ instanceId, kind: "group", limit: 200 }),
        loadThreads({ instanceId, kind: "topic", limit: 200 }),
      ]);
    }
    if (epoch !== loadEpoch || disposed) return;
    const result = await props.store.rpc<{ jobs: ScheduledJob[] }>("plugin.scheduler.list", {}, { instanceId });
    if (epoch !== loadEpoch || disposed) return;
    jobs.value = result.jobs.map((job) => ({ ...job, ownerInstanceId: instanceId }));
  } catch (cause) {
    if (epoch !== loadEpoch || disposed) return;
    const code = (cause as { code?: string }).code;
    if (schedulerUnavailable(cause) || code === "unknown-rpc" || code === "invalid-rpc-name") {
      disabled.value = true;
      jobs.value = [];
    } else {
      error.value = cause instanceof Error ? cause.message : String(cause);
    }
  } finally {
    if (epoch === loadEpoch && !disposed) loading.value = false;
  }
}

async function toggle(job: OwnedScheduledJob): Promise<void> {
  if (pendingToggleIds.value.has(job.id) || busy.value) return;
  const instanceId = job.ownerInstanceId;
  const previous = job.enabled;
  const next = !previous;
  const epoch = loadEpoch;
  job.enabled = next;
  pendingToggleIds.value = new Set([...pendingToggleIds.value, job.id]);
  const nextErrors = { ...toggleErrors.value };
  delete nextErrors[job.id];
  toggleErrors.value = nextErrors;
  error.value = "";
  try {
    const result = await props.store.rpc<{ job: ScheduledJob }>(
      "plugin.scheduler.toggle",
      { id: job.id, enabled: next },
      { instanceId },
    );
    if (disposed || epoch !== loadEpoch) return;
    const current = jobs.value.find((candidate) => candidate.id === job.id);
    if (current) Object.assign(current, result.job, { ownerInstanceId: instanceId });
    schedulerListRevision.value += 1;
  } catch (cause) {
    if (disposed || epoch !== loadEpoch) return;
    const current = jobs.value.find((candidate) => candidate.id === job.id);
    if (current) current.enabled = previous;
    const message = cause instanceof Error ? cause.message : String(cause);
    const label = zh.value ? "无法更新任务。" : "Could not update task.";
    toggleErrors.value = { ...toggleErrors.value, [job.id]: `${label} ${message}` };
  } finally {
    // Always release this row's toggle mark: a concurrent load() bumps
    // loadEpoch, and gating on it would strand the switch. Switching
    // instances already cleared the whole set, so delete is a safe no-op.
    if (!disposed) {
      const nextPending = new Set(pendingToggleIds.value);
      nextPending.delete(job.id);
      pendingToggleIds.value = nextPending;
    }
  }
}

async function runNow(job: OwnedScheduledJob): Promise<void> {
  if (pendingRunIds.value.has(job.id) || pendingToggleIds.value.has(job.id) || busy.value) return;
  const instanceId = job.ownerInstanceId;
  const epoch = loadEpoch;
  pendingRunIds.value = new Set([...pendingRunIds.value, job.id]);
  const nextErrors = { ...toggleErrors.value };
  delete nextErrors[job.id];
  toggleErrors.value = nextErrors;
  error.value = "";
  try {
    const result = await props.store.rpc<{ job: ScheduledJob; turnId: string | null }>(
      "plugin.scheduler.runNow",
      { id: job.id },
      { instanceId },
    );
    if (disposed || epoch !== loadEpoch) return;
    const current = jobs.value.find((candidate) => candidate.id === job.id);
    if (current) Object.assign(current, result.job, { ownerInstanceId: instanceId });
    schedulerListRevision.value += 1;
    runNotices.value = { ...runNotices.value, [job.id]: zh.value ? "已立即触发" : "Triggered" };
    const existingTimer = runNoticeTimers.get(job.id);
    if (existingTimer) clearTimeout(existingTimer);
    runNoticeTimers.set(job.id, setTimeout(() => {
      const nextNotices = { ...runNotices.value };
      delete nextNotices[job.id];
      runNotices.value = nextNotices;
      runNoticeTimers.delete(job.id);
    }, 3000));
  } catch (cause) {
    if (disposed || epoch !== loadEpoch) return;
    if (schedulerUnavailable(cause)) {
      disabled.value = true;
    } else {
      const message = cause instanceof Error ? cause.message : String(cause);
      const label = zh.value ? "立即运行失败。" : "Could not trigger task.";
      toggleErrors.value = { ...toggleErrors.value, [job.id]: `${label} ${message}` };
    }
  } finally {
    // Always release this row's pending mark: a load() triggered by another
    // row bumps loadEpoch, and gating on it would strand this spinner.
    // Switching instances clears the whole set in the watcher.
    if (!disposed) {
      const nextPending = new Set(pendingRunIds.value);
      nextPending.delete(job.id);
      pendingRunIds.value = nextPending;
    }
  }
}

async function create(): Promise<void> {
  const instanceId = selectedInstanceId.value;
  const epoch = loadEpoch;
  if (!instanceId || !threadId.value || !text.value.trim() || busy.value) return;
  const editing = editingJob.value;
  const triggerChanged = !editing || triggerFormKey() !== editingTriggerKey.value;
  let trigger: Trigger | undefined;
  if (triggerChanged) {
    if (creationPreset.value === "daily") trigger = { type: "cron", expression: "0 9 * * *" };
    else if (creationPreset.value === "hourly") trigger = { type: "interval", ms: 3_600_000 };
    else if (creationPreset.value === "keep-interval") trigger = { type: "interval", ms: editingIntervalMs.value ?? 3_600_000 };
    else if (creationPreset.value === "interval") {
      const rawMinutes = String(intervalMinutes.value).trim();
      const minutes = /^\d+$/.test(rawMinutes) ? Number(rawMinutes) : NaN;
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
        error.value = zh.value ? "请输入 1 到 1440 之间的整数分钟数。" : "Enter a whole number of minutes from 1 to 1440.";
        return;
      }
      trigger = { type: "interval", ms: minutes * 60_000 };
    }
    else if (creationPreset.value === "once") {
      if (!onceAt.value) return;
      trigger = { type: "once", at: new Date(onceAt.value).toISOString() };
    } else {
      if (!cron.value.trim()) return;
      trigger = { type: "cron", expression: cron.value.trim() };
    }
  }
  const op = Symbol("scheduler-create");
  busyOwner = op;
  busy.value = true;
  error.value = "";
  try {
    const createThreadId = threadId.value;
    const createText = text.value.trim();
    const createName = name.value.trim();
    if (editing) {
      await props.store.rpc<{ job: ScheduledJob }>("plugin.scheduler.update", {
        id: editing.id,
        threadId: createThreadId,
        text: createText,
        name: createName,
        ...(trigger ? { trigger } : {}),
      }, { instanceId: editing.ownerInstanceId });
    } else {
      await props.store.rpc("plugin.scheduler.create", {
        threadId: createThreadId,
        text: createText,
        trigger: trigger!,
        ...(createName ? { name: createName } : {}),
      }, { instanceId });
    }
    if (!disposed) {
      cancelComposer();
    }
    if (!disposed && epoch === loadEpoch) {
      await load();
    }
  } catch (cause) {
    if (disposed) return;
    if (epoch !== loadEpoch) return;
    if (schedulerUnavailable(cause)) disabled.value = true;
    else error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (!disposed && busyOwner === op) {
      busyOwner = null;
      busy.value = false;
    }
  }
}

async function remove(job: OwnedScheduledJob): Promise<void> {
  if (busy.value || pendingToggleIds.value.has(job.id)) return;
  const instanceId = job.ownerInstanceId;
  const accepted = await confirm({
    title: zh.value ? "删除定时任务？" : "Delete scheduled task?",
    message: zh.value ? `确定要删除“${job.name || job.text}”吗？此操作不可撤销。` : `Delete “${job.name || job.text}”? This cannot be undone.`,
    confirmLabel: zh.value ? "删除" : "Delete",
    cancelLabel: zh.value ? "取消" : "Cancel",
    tone: "danger",
  });
  if (!accepted || disposed) return;
  const epoch = loadEpoch;
  if (pendingRemovalId === job.id) return;
  pendingRemovalId = job.id;
  const op = Symbol("scheduler-remove");
  busyOwner = op;
  busy.value = true;
  error.value = "";
  try {
    await props.store.rpc("plugin.scheduler.delete", { id: job.id }, { instanceId });
    if (disposed || epoch !== loadEpoch) return;
    jobs.value = jobs.value.filter((candidate) => !(candidate.id === job.id && candidate.ownerInstanceId === instanceId));
  } catch (cause) {
    if (disposed || epoch !== loadEpoch) return;
    if (schedulerUnavailable(cause)) disabled.value = true;
    else error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    // Always release the removal marker for this row: another row's load()
    // may bump loadEpoch, and gating cleanup on it would strand the delete
    // action. Instance switches clear the marker in their watcher.
    if (pendingRemovalId === job.id) pendingRemovalId = "";
    if (!disposed && busyOwner === op) {
      busyOwner = null;
      busy.value = false;
      if (instanceId === selectedInstanceId.value) await load();
    }
  }
}

watch(selectedInstanceId, () => {
  busyOwner = null;
  busy.value = false;
  jobs.value = [];
  cancelComposer();
  searchTerm.value = "";
  pendingToggleIds.value = new Set();
  pendingRunIds.value = new Set();
  runNotices.value = {};
  for (const timer of runNoticeTimers.values()) clearTimeout(timer);
  runNoticeTimers.clear();
  toggleErrors.value = {};
  pendingRemovalId = "";
  void load();
});
onMounted(async () => {
  previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  lockBodyScroll();
  document.addEventListener("keydown", onKeydown);
  await nextTick();
  if (disposed) return;
  // The shell already owns a back-stack layer for this drawer; only standalone
  // mounts register their own fallback so mobile Back still works.
  if (!modalLayers.value.some((layer) => layer.id === "scheduled-tasks")) {
    unregisterLayer = pushModal({ id: "scheduled-tasks-panel", close: requestClose, mobileOnly: false });
  }
  const initial = panel.value?.querySelector<HTMLElement>('[data-test="scheduled-tasks-close"]') ?? panel.value;
  initial?.focus?.();
  const loadRemoteInstances = props.store.loadRemoteInstances;
  if (loadRemoteInstances) await loadRemoteInstances(true);
  if (disposed) return;
  if (!selectedInstanceId.value) selectedInstanceId.value = props.store.data.remoteInstances[0]?.instanceId ?? "";
  else await load();
});
onBeforeUnmount(() => {
  disposed = true;
  loadEpoch += 1;
  pendingRemovalId = "";
  for (const timer of runNoticeTimers.values()) clearTimeout(timer);
  runNoticeTimers.clear();
  unregisterLayer?.();
  unregisterLayer = null;
  document.removeEventListener("keydown", onKeydown);
  unlockBodyScroll();
  previouslyFocused?.focus?.();
});

const overrideContext = computed(() => ({
  store: props.store,
  instanceId: selectedInstanceId.value,
  jobs: jobs.value,
  loading: loading.value,
  busy: busy.value,
  disabled: disabled.value,
  error: error.value,
  audienceFilter: audienceFilter.value,
  filteredJobs: filteredJobs.value,
  query: searchTerm.value,
  pendingToggleIds: [...pendingToggleIds.value],
  pendingRunIds: [...pendingRunIds.value],
  toggle,
  runNow,
  startEdit,
  openThread,
  close: requestClose,
  refresh: load,
  remove,
  create,
  setInstance: (instanceId: string) => { selectedInstanceId.value = instanceId; },
  setQuery: (value: string) => { searchTerm.value = value; },
  setAudienceFilter: (value: AudienceFilter) => { audienceFilter.value = value; },
  openCreate: () => { resetForm(); composerOpen.value = true; },
  closeCreate: () => { cancelComposer(); },
}));
function lastDispatchedLabel(at?: string | null): string {
  if (typeof at === "string" && at.trim()) {
    const parsed = new Date(at);
    if (Number.isFinite(parsed.getTime())) {
      return zh.value ? `最近派发 · ${parsed.toLocaleString(props.locale)}` : `Last dispatched · ${parsed.toLocaleString(props.locale)}`;
    }
  }
  return zh.value ? "暂无派发记录" : "No dispatch recorded";
}

const overrideContextKey = computed(() => [
  selectedInstanceId.value,
  searchTerm.value,
  audienceFilter.value,
  loading.value,
  busy.value,
  disabled.value,
  error.value,
  composerOpen.value,
  jobs.value.map((job) => `${job.id}:${job.enabled}:${job.nextRunAt}:${job.lastDispatchedAt ?? ""}`).join(","),
  schedulerListRevision.value,
].join("|"));
</script>

<template>
  <PluginSlot name="tasks" replace :context="overrideContext" :context-key="overrideContextKey">
  <div class="tasks-backdrop" data-test="scheduled-tasks-backdrop" @click="requestClose" />
  <aside ref="panel" class="tasks-drawer" data-test="scheduled-tasks-panel" role="dialog" aria-modal="true" :aria-label="zh ? '定时任务' : 'Scheduled tasks'" tabindex="-1">
    <header class="tasks-header">
      <div>
        <h2><CalendarClock :size="16" aria-hidden="true" />{{ zh ? "定时任务" : "Scheduled tasks" }}</h2>
        <p>{{ zh ? "按周期或指定时间运行会话任务" : "Run thread tasks on a schedule" }}</p>
      </div>
      <button type="button" data-test="scheduled-tasks-close" :aria-label="zh ? '关闭' : 'Close'" @click="requestClose"><X :size="16" /></button>
    </header>
    <div class="tasks-body">
      <label class="field">
        <span>{{ zh ? "实例" : "Instance" }}</span>
        <select v-model="selectedInstanceId" data-test="scheduled-instance">
          <option v-for="instance in instanceOptions" :key="instance.instanceId" :value="instance.instanceId">{{ store.instanceNameFor(instance.instanceId) }}</option>
        </select>
      </label>
      <p v-if="disabled" class="tasks-notice" data-test="scheduler-disabled">{{ zh ? "该实例未启用定时任务插件。" : "The scheduler plugin is disabled on this instance." }} <button type="button" class="tasks-inline-button" data-test="scheduled-disabled-retry" @click="load">{{ zh ? "重试" : "Retry" }}</button></p>
      <template v-else>
        <div class="tasks-list-head">
        <span>{{ filteredJobs.length }} {{ zh ? "个任务" : "jobs" }}</span>
          <button type="button" data-test="scheduled-create-toggle" @click="toggleCreateComposer"><Plus :size="14" aria-hidden="true" />{{ zh ? "新建" : "New" }}</button>
        </div>
      <div class="tasks-filters">
        <label class="field tasks-search"><span>{{ zh ? "搜索" : "Search" }}</span><input v-model="searchTerm" data-test="scheduled-search" :placeholder="zh ? '按名称、伙伴或会话搜索' : 'Search name, Bot or session'" /></label>
        <label class="field"><span>{{ zh ? "类型" : "Type" }}</span><select v-model="audienceFilter" data-test="scheduled-audience-filter"><option value="all">{{ zh ? "全部" : "All" }}</option><option value="bot">{{ zh ? "仅伙伴" : "Bots only" }}</option><option value="session">{{ zh ? "仅普通会话" : "Sessions only" }}</option></select></label>
      </div>
      <p v-if="loading" class="tasks-empty" data-test="scheduled-loading">{{ zh ? "正在加载…" : "Loading…" }}</p>
      <p v-else-if="!jobs.length" class="tasks-empty" data-test="scheduled-empty">{{ zh ? "还没有定时任务" : "No scheduled tasks yet" }}</p>
      <p v-else-if="!filteredJobs.length" class="tasks-empty" data-test="scheduled-filter-empty">{{ zh ? "没有符合条件的任务" : "No matching tasks" }}</p>
        <ul v-else class="tasks-list">
        <li v-for="job in filteredJobs" :key="job.id" class="task-row" :class="{ 'is-editing': editingJob?.id === job.id }" data-test="scheduled-task">
          <div class="task-main">
            <div class="task-identity">
              <BotAvatar v-if="ownerFor(job).kind === 'bot'" :avatar="ownerFor(job).avatar" :driver="ownerFor(job).driver" :name="ownerFor(job).name" :size="24" static />
              <span v-else class="task-session-mark" aria-hidden="true"><CalendarClock :size="13" /></span>
              <div class="task-copy">
                <strong>{{ job.name || job.text }}</strong>
                <small class="task-owner" data-test="scheduled-task-owner">{{ ownerFor(job).name }} · {{ ownerFor(job).kind === 'bot' ? (zh ? '伙伴' : 'Bot') : (zh ? '普通会话' : 'Session') }}</small>
                <p>{{ job.text }}</p>
                <small>{{ triggerLabel(job.trigger) }} · {{ job.enabled ? new Date(job.nextRunAt).toLocaleString(props.locale) : (zh ? "已暂停" : "Paused") }}</small>
                <small data-test="scheduled-last-dispatched">{{ lastDispatchedLabel(job.lastDispatchedAt) }}</small>
                <small v-if="runNotices[job.id]" class="task-run-notice" data-test="scheduled-run-notice">{{ runNotices[job.id] }}</small>
              </div>
            </div>
            <p v-if="toggleErrors[job.id]" class="tasks-error task-toggle-error" role="alert" data-test="scheduled-toggle-error">{{ toggleErrors[job.id] }}</p>
          </div>
          <div class="task-actions">
            <UiSwitch :checked="job.enabled" :label="(zh ? '启用' : 'Enable') + ' ' + (job.name || job.text)" :busy="pendingToggleIds.has(job.id)" :disabled="pendingToggleIds.has(job.id) || pendingRunIds.has(job.id) || busy" test-id="scheduled-toggle" @toggle="toggle(job)" />
            <button v-if="job.threadId" type="button" class="task-action-neutral" :aria-label="zh ? '打开会话' : 'Open thread'" :title="zh ? '打开会话' : 'Open thread'" data-test="scheduled-open-thread" @click="openThread(job)"><ArrowUpRight :size="14" /></button>
            <button type="button" class="task-action-neutral" :disabled="busy || pendingToggleIds.has(job.id) || pendingRunIds.has(job.id)" :aria-label="zh ? '立即运行任务' : 'Run task now'" :title="zh ? '立即运行' : 'Run now'" data-test="scheduled-run-now" @click="runNow(job)"><LoaderCircle v-if="pendingRunIds.has(job.id)" :size="14" class="animate-spin motion-reduce:animate-none" /><Play v-else :size="14" /></button>
            <button type="button" class="task-action-neutral" :class="{ 'is-active': editingJob?.id === job.id }" :disabled="busy || pendingToggleIds.has(job.id) || pendingRunIds.has(job.id)" :aria-label="zh ? '编辑任务' : 'Edit task'" :title="zh ? '编辑任务' : 'Edit task'" data-test="scheduled-edit" @click="startEdit(job)"><Pencil :size="14" /></button>
            <button type="button" class="task-action-danger" :disabled="busy || pendingToggleIds.has(job.id) || pendingRunIds.has(job.id)" :aria-label="zh ? '删除任务' : 'Delete task'" :title="zh ? '删除任务' : 'Delete task'" data-test="scheduled-delete" @click="remove(job)"><Trash2 :size="14" /></button>
            </div>
          </li>
        </ul>
        <form v-if="composerOpen" class="task-composer" data-test="scheduled-composer" @submit.prevent="create">
          <p v-if="editingJob" class="task-composer-heading" data-test="scheduled-editing-heading">{{ zh ? "编辑定时任务" : "Edit scheduled task" }}</p>
          <label class="field"><span>{{ zh ? "会话" : "Thread" }}</span><select v-model="threadId" data-test="scheduled-thread"><option value="">—</option><option v-for="thread in threadOptions" :key="thread.id" :value="thread.id">{{ thread.title || thread.id }}</option></select></label>
          <label class="field"><span>{{ zh ? "名称" : "Name" }}</span><input v-model="name" data-test="scheduled-name" /></label>
          <label class="field"><span>{{ zh ? "内容" : "Prompt" }}</span><textarea v-model="text" rows="3" required data-test="scheduled-text" /></label>
          <label class="field"><span>{{ zh ? "常用预设" : "Preset" }}</span><select v-model="creationPreset" data-test="scheduled-trigger"><option value="daily">{{ zh ? "每天 09:00" : "Every day at 09:00" }}</option><option value="hourly">{{ zh ? "每小时" : "Every hour" }}</option><option value="interval">{{ zh ? "自定义间隔（分钟）" : "Custom interval (minutes)" }}</option><option v-if="editingIntervalMs !== null" value="keep-interval">{{ zh ? `保持当前（每 ${formatIntervalDuration(editingIntervalMs ?? 0)}）` : `Keep current (every ${formatIntervalDuration(editingIntervalMs ?? 0)})` }}</option><option value="once">{{ zh ? "一次性" : "Once" }}</option><option value="cron">{{ zh ? "自定义 Cron" : "Custom Cron" }}</option></select></label>
          <label v-if="creationPreset === 'interval'" class="field"><span>{{ zh ? "间隔（分钟）" : "Interval (minutes)" }}</span><input v-model="intervalMinutes" type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="off" data-test="scheduled-interval-minutes" /></label>
          <label v-if="creationPreset === 'once'" class="field"><span>{{ zh ? "时间" : "Time" }}</span><input v-model="onceAt" type="datetime-local" data-test="scheduled-once" /></label>
          <label v-else-if="creationPreset === 'cron'" class="field"><span>Cron</span><input v-model="cron" placeholder="0 9 * * *" data-test="scheduled-cron" /></label>
          <div class="task-composer-actions">
            <button v-if="editingJob" type="button" class="tasks-inline-button" data-test="scheduled-cancel-edit" :disabled="busy" @click="cancelComposer">{{ zh ? "取消" : "Cancel" }}</button>
            <button type="submit" class="primary" :disabled="busy || !threadId || !text.trim() || (creationPreset === 'interval' && (!/^\d+$/.test(String(intervalMinutes).trim()) || Number(intervalMinutes) < 1 || Number(intervalMinutes) > 1440))" :data-test="editingJob ? 'scheduled-save' : 'scheduled-create'">{{ editingJob ? (zh ? "保存修改" : "Save changes") : (zh ? "创建任务" : "Create task") }}</button>
          </div>
        </form>
      </template>
      <p v-if="error" class="tasks-error" role="alert" data-test="scheduled-error">{{ error }} <button type="button" class="tasks-inline-button" data-test="scheduled-retry" @click="load">{{ zh ? "重试" : "Retry" }}</button></p>
    </div>
  </aside>
  </PluginSlot>
</template>

<style scoped>
.tasks-backdrop { position: fixed; inset: 0; z-index: 69; background: color-mix(in srgb, var(--bg) 45%, transparent); backdrop-filter: blur(2px); animation: tasks-backdrop-fade var(--dur-base, 180ms) var(--ease-sheet, cubic-bezier(0.32, 0.72, 0, 1)); }
.tasks-drawer { position: fixed; inset: 0 0 0 auto; z-index: 70; display: flex; width: min(100%, 30rem); flex-direction: column; overflow: hidden; border-left: 1px solid var(--border); background: var(--surface); box-shadow: var(--shadow-pop); outline: none; animation: tasks-drawer-slide var(--dur-sheet, 260ms) var(--ease-sheet, cubic-bezier(0.32, 0.72, 0, 1)); }
.tasks-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 1rem; padding: 1rem; border-bottom: 1px solid var(--border); }
.tasks-header h2 { display: flex; align-items: center; gap: 0.5rem; margin: 0; color: var(--fg); font-size: 0.9375rem; }
.tasks-header p { margin: 0.25rem 0 0; color: var(--fg-muted); font-size: 0.75rem; }
.tasks-header button, .task-row button, .tasks-list-head button { display: inline-flex; align-items: center; gap: 0.25rem; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--bg); color: var(--fg); cursor: pointer; }
.tasks-header button { width: 2rem; height: 2rem; justify-content: center; }
.tasks-body { min-height: 0; flex: 1; overflow-x: hidden; padding: 0.875rem; overflow-y: auto; }
.field { display: flex; flex-direction: column; gap: 0.25rem; margin-bottom: 0.625rem; color: var(--fg-muted); font-size: 0.75rem; }
.field input, .field select, .field textarea { width: 100%; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--bg); color: var(--fg); padding: 0.5rem; font: inherit; }
.tasks-list-head { display: flex; align-items: center; justify-content: space-between; margin: 0.875rem 0 0.5rem; color: var(--fg-muted); font-size: 0.75rem; }
.tasks-list-head button { min-height: 2rem; padding: 0 0.625rem; }
.tasks-inline-button { min-height: 2.25rem; border: 1px solid var(--border); border-radius: 0.375rem; background: var(--bg); color: var(--fg); padding: 0 0.5rem; cursor: pointer; }
.tasks-filters { display: grid; grid-template-columns: minmax(0, 1fr) minmax(8rem, 0.7fr); gap: 0.5rem; margin-bottom: 0.625rem; }
.tasks-filters .field { margin: 0; }
.tasks-list { margin: 0; padding: 0; list-style: none; }
.task-row { display: flex; min-width: 0; align-items: flex-start; justify-content: space-between; gap: 0.5rem; padding: 0.75rem; border: 1px solid var(--border); border-radius: 0.625rem; background: var(--bg); }
.task-row.is-editing { border-color: var(--accent); background: color-mix(in srgb, var(--accent-soft) 35%, var(--bg)); }
.task-row + .task-row { margin-top: 0.5rem; }
.task-main { min-width: 0; flex: 1; }
.task-identity { display: flex; min-width: 0; align-items: flex-start; gap: 0.5rem; }
.task-session-mark { display: inline-flex; width: 1.5rem; height: 1.5rem; flex: none; align-items: center; justify-content: center; border-radius: 0.4rem; background: var(--fill-track); color: var(--fg-muted); }
.task-copy { min-width: 0; }
.task-copy strong { display: block; overflow-wrap: anywhere; }
.task-owner { display: block; margin-top: 0.125rem; color: var(--fg); }
.task-run-notice { display: block; margin-top: 0.125rem; color: var(--accent); font-weight: 600; }
.task-row strong { color: var(--fg); font-size: 0.8125rem; }
.task-row p { margin: 0.25rem 0; color: var(--fg-muted); font-size: 0.75rem; white-space: pre-wrap; }
.task-row small { display: block; color: var(--fg-muted); font-size: 0.6875rem; }
.task-actions { display: flex; flex: none; align-items: center; gap: 0.25rem; }
.task-actions button { display: inline-flex; width: 2.75rem; height: 2.75rem; justify-content: center; align-items: center; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--bg); cursor: pointer; }
.task-actions button.task-action-neutral { color: var(--fg-muted); }
.task-actions button.task-action-neutral:hover:not(:disabled) { border-color: var(--border-hover); background: var(--fill-hover); color: var(--fg); }
.task-actions button.task-action-neutral.is-active { border-color: var(--border-hover); background: var(--fill-strong); color: var(--fg); font-weight: 600; }
.task-actions button.task-action-danger { color: var(--danger); }
.task-actions button.task-action-danger:hover:not(:disabled) { border-color: color-mix(in srgb, var(--danger) 40%, var(--border)); background: color-mix(in srgb, var(--danger) 10%, var(--bg)); }
.task-actions button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.task-actions button:disabled { cursor: not-allowed; opacity: 0.5; }
.task-composer-heading { margin: 0 0 0.5rem; color: var(--fg); font-size: 0.8125rem; font-weight: 600; }
.task-composer-actions { display: flex; align-items: center; justify-content: flex-end; gap: 0.5rem; }
.task-toggle-error { margin-top: 0.375rem; }
@media (max-width: 440px) {
  .task-row { flex-direction: column; }
  .task-actions { width: 100%; justify-content: flex-end; }
}
.tasks-error { color: var(--danger); font-size: 0.75rem; }
@media (max-width: 639px) {
  .tasks-backdrop { background: color-mix(in srgb, var(--bg) 58%, transparent); backdrop-filter: blur(4px); }
  .tasks-drawer { width: 100%; border-left: 0; }
  .tasks-body { padding-bottom: calc(0.875rem + env(safe-area-inset-bottom, 0px)); }
}
@media (max-width: 390px) {
  .tasks-filters { grid-template-columns: 1fr; }
  .task-row { padding: 0.625rem; }
  .tasks-header, .tasks-body { padding-inline: 0.75rem; }
  .task-copy p { overflow-wrap: anywhere; }
}
.task-composer { margin-top: 0.875rem; padding: 0.75rem; border: 1px solid var(--border); border-radius: 0.625rem; background: var(--bg); }
.task-composer .primary { min-height: 2.25rem; padding: 0 0.75rem; border: 0; border-radius: 0.5rem; background: var(--accent); color: var(--on-accent); cursor: pointer; }
.tasks-empty, .tasks-notice { padding: 1rem 0.5rem; color: var(--fg-muted); text-align: center; font-size: 0.8125rem; }
.tasks-notice { border: 1px solid var(--border); border-radius: 0.5rem; background: var(--bg); }
.tasks-error { color: var(--danger); font-size: 0.75rem; }
@keyframes tasks-backdrop-fade { from { opacity: 0; } to { opacity: 1; } }
@keyframes tasks-drawer-slide { from { transform: translateX(100%); } to { transform: translateX(0); } }
@media (prefers-reduced-motion: reduce) {
  .tasks-backdrop, .tasks-drawer { animation: none; }
}
</style>
