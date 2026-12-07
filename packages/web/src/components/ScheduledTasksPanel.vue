<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { CalendarClock, Plus, Trash2, X } from "lucide-vue-next";
import type { ThreadEngine } from "../thread/store";
import PluginSlot from "../thread/PluginSlot.vue";
import { isPluginUnavailable } from "../lib/bot-group-api";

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
}

type OwnedScheduledJob = ScheduledJob & { ownerInstanceId: string };

const props = defineProps<{ store: ThreadEngine; locale?: string; instanceId?: string }>();
const emit = defineEmits<{ close: [] }>();
const zh = computed(() => props.locale?.startsWith("zh") ?? false);
const jobs = ref<OwnedScheduledJob[]>([]);
let loadEpoch = 0;
const selectedInstanceId = ref(props.instanceId ?? "");
const loading = ref(false);
const busy = ref(false);
const error = ref("");
const disabled = ref(false);
const composerOpen = ref(false);
const threadId = ref("");
const text = ref("");
const name = ref("");
const triggerType = ref<Trigger["type"]>("once");
const onceAt = ref("");
const intervalMinutes = ref(60);
const cron = ref("0 9 * * *");

const instanceOptions = computed(() => props.store.data.remoteInstances);
const threadOptions = computed(() => selectedInstanceId.value ? props.store.threadsFor(selectedInstanceId.value) : []);

function triggerLabel(trigger: Trigger): string {
  if (trigger.type === "once") return new Date(trigger.at).toLocaleString();
  if (trigger.type === "interval") return `${Math.round(trigger.ms / 60_000)} min`;
  return trigger.expression;
}

function schedulerUnavailable(cause: unknown): boolean {
  const code = (cause as { code?: unknown }).code;
  return code === "METHOD_NOT_FOUND" || code === "method-not-found" || isPluginUnavailable(cause);
}

async function load(): Promise<void> {
  const instanceId = selectedInstanceId.value;
  const epoch = ++loadEpoch;
  if (!instanceId) {
    jobs.value = [];
    loading.value = false;
    return;
  }
  loading.value = true;
  error.value = "";
  disabled.value = false;
  try {
    await props.store.loadThreads({ instanceId, limit: 200 });
    const result = await props.store.rpc<{ jobs: ScheduledJob[] }>("plugin.scheduler.list", {}, { instanceId });
    if (epoch !== loadEpoch) return;
    jobs.value = result.jobs.map((job) => ({ ...job, ownerInstanceId: instanceId }));
  } catch (cause) {
    if (epoch !== loadEpoch) return;
    const code = (cause as { code?: string }).code;
    if (schedulerUnavailable(cause) || code === "unknown-rpc" || code === "invalid-rpc-name") {
      disabled.value = true;
      jobs.value = [];
    } else {
      error.value = cause instanceof Error ? cause.message : String(cause);
    }
  } finally {
    if (epoch === loadEpoch) loading.value = false;
  }
}

async function create(): Promise<void> {
  const instanceId = selectedInstanceId.value;
  if (!instanceId || !threadId.value || !text.value.trim() || busy.value) return;
  let trigger: Trigger;
  if (triggerType.value === "once") {
    if (!onceAt.value) return;
    trigger = { type: "once", at: new Date(onceAt.value).toISOString() };
  } else if (triggerType.value === "interval") {
    trigger = { type: "interval", ms: Math.max(10, Math.round(intervalMinutes.value * 60_000)) };
  } else {
    if (!cron.value.trim()) return;
    trigger = { type: "cron", expression: cron.value.trim() };
  }
  busy.value = true;
  error.value = "";
  try {
    await props.store.rpc("plugin.scheduler.create", {
      threadId: threadId.value,
      text: text.value.trim(),
      trigger,
      ...(name.value.trim() ? { name: name.value.trim() } : {}),
    }, { instanceId });
    text.value = "";
    name.value = "";
    composerOpen.value = false;
    await load();
  } catch (cause) {
    if (schedulerUnavailable(cause)) disabled.value = true;
    else error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    busy.value = false;
  }
}

async function remove(job: OwnedScheduledJob): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    await props.store.rpc("plugin.scheduler.delete", { id: job.id }, { instanceId: job.ownerInstanceId });
    if (job.ownerInstanceId === selectedInstanceId.value) await load();
  } catch (cause) {
    if (schedulerUnavailable(cause)) disabled.value = true;
    else error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    busy.value = false;
  }
}

watch(selectedInstanceId, () => {
  threadId.value = "";
  jobs.value = [];
  composerOpen.value = false;
  void load();
});
onMounted(async () => {
  await props.store.loadRemoteInstances(true);
  if (!selectedInstanceId.value) selectedInstanceId.value = props.store.data.remoteInstances[0]?.instanceId ?? "";
  else await load();
});

const overrideContext = computed(() => ({
  store: props.store,
  instanceId: selectedInstanceId.value,
  jobs: jobs.value,
  loading: loading.value,
  busy: busy.value,
  disabled: disabled.value,
  error: error.value,
  close: () => emit("close"),
  refresh: load,
  remove,
  create,
  setInstance: (instanceId: string) => { selectedInstanceId.value = instanceId; },
  openCreate: () => { composerOpen.value = true; },
  closeCreate: () => { composerOpen.value = false; },
}));
const overrideContextKey = computed(() => [
  selectedInstanceId.value,
  loading.value,
  busy.value,
  disabled.value,
  error.value,
  composerOpen.value,
  jobs.value.map((job) => `${job.id}:${job.enabled}:${job.nextRunAt}`).join(","),
].join("|"));
</script>

<template>
  <PluginSlot name="tasks" replace :context="overrideContext" :context-key="overrideContextKey">
  <aside class="tasks-drawer" data-test="scheduled-tasks-panel" role="dialog" aria-modal="true" :aria-label="zh ? '定时任务' : 'Scheduled tasks'">
    <header class="tasks-header">
      <div>
        <h2><CalendarClock :size="16" aria-hidden="true" />{{ zh ? "定时任务" : "Scheduled tasks" }}</h2>
        <p>{{ zh ? "按周期或指定时间运行会话任务" : "Run thread tasks on a schedule" }}</p>
      </div>
      <button type="button" data-test="scheduled-tasks-close" :aria-label="zh ? '关闭' : 'Close'" @click="emit('close')"><X :size="16" /></button>
    </header>
    <div class="tasks-body">
      <label class="field">
        <span>{{ zh ? "实例" : "Instance" }}</span>
        <select v-model="selectedInstanceId" data-test="scheduled-instance">
          <option v-for="instance in instanceOptions" :key="instance.instanceId" :value="instance.instanceId">{{ store.instanceNameFor(instance.instanceId) }}</option>
        </select>
      </label>
      <p v-if="disabled" class="tasks-notice" data-test="scheduler-disabled">{{ zh ? "该实例未启用定时任务插件。" : "The scheduler plugin is disabled on this instance." }}</p>
      <template v-else>
        <div class="tasks-list-head">
          <span>{{ jobs.length }} {{ zh ? "个任务" : "jobs" }}</span>
          <button type="button" data-test="scheduled-create-toggle" @click="composerOpen = !composerOpen"><Plus :size="14" aria-hidden="true" />{{ zh ? "新建" : "New" }}</button>
        </div>
        <p v-if="loading" class="tasks-empty">{{ zh ? "正在加载…" : "Loading…" }}</p>
        <p v-else-if="!jobs.length" class="tasks-empty">{{ zh ? "还没有定时任务" : "No scheduled tasks yet" }}</p>
        <ul v-else class="tasks-list">
          <li v-for="job in jobs" :key="job.id" class="task-row" data-test="scheduled-task">
            <div>
              <strong>{{ job.name || job.text }}</strong>
              <p>{{ job.text }}</p>
              <small>{{ triggerLabel(job.trigger) }} · {{ new Date(job.nextRunAt).toLocaleString() }}</small>
            </div>
            <button type="button" :disabled="busy" :aria-label="zh ? '取消任务' : 'Delete task'" data-test="scheduled-delete" @click="remove(job)"><Trash2 :size="14" /></button>
          </li>
        </ul>
        <form v-if="composerOpen" class="task-composer" data-test="scheduled-composer" @submit.prevent="create">
          <label class="field"><span>{{ zh ? "会话" : "Thread" }}</span><select v-model="threadId" data-test="scheduled-thread"><option value="">—</option><option v-for="thread in threadOptions" :key="thread.id" :value="thread.id">{{ thread.title || thread.id }}</option></select></label>
          <label class="field"><span>{{ zh ? "名称" : "Name" }}</span><input v-model="name" data-test="scheduled-name" /></label>
          <label class="field"><span>{{ zh ? "内容" : "Prompt" }}</span><textarea v-model="text" rows="3" required data-test="scheduled-text" /></label>
          <label class="field"><span>{{ zh ? "触发方式" : "Trigger" }}</span><select v-model="triggerType" data-test="scheduled-trigger"><option value="once">{{ zh ? "一次" : "Once" }}</option><option value="interval">{{ zh ? "周期" : "Interval" }}</option><option value="cron">Cron</option></select></label>
          <label v-if="triggerType === 'once'" class="field"><span>{{ zh ? "时间" : "Time" }}</span><input v-model="onceAt" type="datetime-local" data-test="scheduled-once" /></label>
          <label v-else-if="triggerType === 'interval'" class="field"><span>{{ zh ? "间隔（分钟）" : "Interval (minutes)" }}</span><input v-model.number="intervalMinutes" type="number" min="1" data-test="scheduled-interval" /></label>
          <label v-else class="field"><span>Cron</span><input v-model="cron" placeholder="0 9 * * *" data-test="scheduled-cron" /></label>
          <button type="submit" class="primary" :disabled="busy || !threadId || !text.trim()" data-test="scheduled-create">{{ zh ? "创建任务" : "Create task" }}</button>
        </form>
      </template>
      <p v-if="error" class="tasks-error" data-test="scheduled-error">{{ error }}</p>
    </div>
  </aside>
  </PluginSlot>
</template>

<style scoped>
.tasks-drawer { position: fixed; inset: 0 0 0 auto; z-index: 70; display: flex; width: min(100%, 30rem); flex-direction: column; border-left: 1px solid var(--border); background: var(--surface); box-shadow: -20px 0 60px rgb(0 0 0 / 22%); }
.tasks-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 1rem; padding: 1rem; border-bottom: 1px solid var(--border); }
.tasks-header h2 { display: flex; align-items: center; gap: 0.5rem; margin: 0; color: var(--fg); font-size: 0.9375rem; }
.tasks-header p { margin: 0.25rem 0 0; color: var(--fg-muted); font-size: 0.75rem; }
.tasks-header button, .task-row button, .tasks-list-head button { display: inline-flex; align-items: center; gap: 0.25rem; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--bg); color: var(--fg); cursor: pointer; }
.tasks-header button { width: 2rem; height: 2rem; justify-content: center; }
.tasks-body { min-height: 0; flex: 1; padding: 0.875rem; overflow-y: auto; }
.field { display: flex; flex-direction: column; gap: 0.25rem; margin-bottom: 0.625rem; color: var(--fg-muted); font-size: 0.75rem; }
.field input, .field select, .field textarea { width: 100%; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--bg); color: var(--fg); padding: 0.5rem; font: inherit; }
.tasks-list-head { display: flex; align-items: center; justify-content: space-between; margin: 0.875rem 0 0.5rem; color: var(--fg-muted); font-size: 0.75rem; }
.tasks-list-head button { min-height: 2rem; padding: 0 0.625rem; }
.tasks-list { margin: 0; padding: 0; list-style: none; }
.task-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 0.75rem; padding: 0.75rem; border: 1px solid var(--border); border-radius: 0.625rem; background: var(--bg); }
.task-row + .task-row { margin-top: 0.5rem; }
.task-row strong { color: var(--fg); font-size: 0.8125rem; }
.task-row p { margin: 0.25rem 0; color: var(--fg-muted); font-size: 0.75rem; white-space: pre-wrap; }
.task-row small { color: var(--fg-muted); font-size: 0.6875rem; }
.task-row button { width: 2rem; height: 2rem; justify-content: center; color: var(--danger); }
.task-composer { margin-top: 0.875rem; padding: 0.75rem; border: 1px solid var(--border); border-radius: 0.625rem; background: var(--bg); }
.task-composer .primary { min-height: 2.25rem; padding: 0 0.75rem; border: 0; border-radius: 0.5rem; background: var(--accent); color: var(--on-accent); cursor: pointer; }
.tasks-empty, .tasks-notice { padding: 1rem 0.5rem; color: var(--fg-muted); text-align: center; font-size: 0.8125rem; }
.tasks-notice { border: 1px solid var(--border); border-radius: 0.5rem; background: var(--bg); }
.tasks-error { color: var(--danger); font-size: 0.75rem; }
</style>
