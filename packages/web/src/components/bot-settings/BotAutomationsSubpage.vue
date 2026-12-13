<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { Plus, Trash2 } from "lucide-vue-next";
import type { ThreadEngine, ThreadScope } from "../../thread/store";
import { isPluginUnavailable } from "../../lib/bot-group-api";
import { confirm } from "../../lib/use-confirm";
import UiSwitch from "../UiSwitch.vue";
import { botSettingsText, type BotSettingsTextKey } from "./labels";

type Trigger = { type: "cron"; expression: string } | { type: "interval"; ms: number } | { type: "once"; at: string };
type Job = {
  id: string;
  name: string;
  threadId: string;
  text: string;
  trigger: Trigger;
  nextRunAt: number;
  enabled: boolean;
  lastDispatchedAt?: string | null;
  lastDispatchedTurnId?: string | null;
};
type Preset = "daily" | "hourly" | "once" | "cron";
const props = defineProps<{ store: ThreadEngine; scope: ThreadScope; locale?: string }>();
const textLabel = (key: BotSettingsTextKey) => botSettingsText(props.locale, key);
const jobs = ref<Job[]>([]);
const loading = ref(false);
const unavailable = ref(false);
const error = ref("");
const busyId = ref("");
const composerOpen = ref(false);
const name = ref("");
const instruction = ref("");
const preset = ref<Preset>("daily");
const onceAt = ref("");
const cron = ref("0 9 * * *");
const sorted = computed(() => [...jobs.value].sort((a, b) => a.name.localeCompare(b.name) || a.nextRunAt - b.nextRunAt || a.id.localeCompare(b.id)));
let loadEpoch = 0;
let disposed = false;
let inFlight: Promise<unknown> | null = null;

function schedulerUnavailable(cause: unknown): boolean {
  const code = (cause as { code?: unknown } | null)?.code;
  return code === "METHOD_NOT_FOUND" || code === "method-not-found" || code === "unknown-rpc" || code === "invalid-rpc-name" || isPluginUnavailable(cause);
}
function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
function frequency(trigger: Trigger): string {
  if (trigger.type === "once") return `${textLabel("automationsOnce")} · ${new Date(trigger.at).toLocaleString(props.locale)}`;
  if (trigger.type === "interval") {
    if (trigger.ms === 3_600_000) return textLabel("automationsHourly");
    return textLabel("automationsEvery").replace("{minutes}", String(Math.round(trigger.ms / 60_000)));
  }
  return trigger.expression === "0 9 * * *" ? textLabel("automationsDaily") : `Cron · ${trigger.expression}`;
}
async function load(): Promise<void> {
  const epoch = ++loadEpoch;
  const { instanceId, threadId } = props.scope;
  loading.value = true;
  unavailable.value = false;
  error.value = "";
  try {
    const result = await props.store.rpc<{ jobs: Job[] }>("plugin.scheduler.list", {}, { instanceId });
    if (disposed || epoch !== loadEpoch) return;
    jobs.value = result.jobs.filter((job) => job.threadId === threadId);
  } catch (cause) {
    if (disposed || epoch !== loadEpoch) return;
    jobs.value = [];
    if (schedulerUnavailable(cause)) unavailable.value = true;
    else error.value = `${textLabel("automationsLoadFailed")} ${message(cause)}`;
  } finally {
    if (!disposed && epoch === loadEpoch) loading.value = false;
  }
}
watch(() => [props.scope.instanceId, props.scope.threadId], () => {
  jobs.value = [];
  composerOpen.value = false;
  busyId.value = "";
  void load();
}, { immediate: true });
onBeforeUnmount(() => { disposed = true; loadEpoch++; });

async function toggle(job: Job): Promise<void> {
  if (busyId.value) return;
  const epoch = loadEpoch;
  const instanceId = props.scope.instanceId;
  const previous = job.enabled;
  job.enabled = !previous;
  busyId.value = job.id;
  error.value = "";
  const request = props.store.rpc<{ job: Job }>("plugin.scheduler.toggle", { id: job.id, enabled: job.enabled }, { instanceId });
  inFlight = request;
  try {
    const result = await request;
    if (!disposed && epoch === loadEpoch) Object.assign(job, result.job);
  } catch (cause) {
    if (!disposed && epoch === loadEpoch) {
      job.enabled = previous;
      error.value = `${textLabel("automationsActionFailed")} ${message(cause)}`;
    }
  } finally {
    if (epoch === loadEpoch) busyId.value = "";
    if (inFlight === request) inFlight = null;
  }
}
async function remove(job: Job): Promise<void> {
  if (busyId.value) return;
  const epoch = loadEpoch;
  const instanceId = props.scope.instanceId;
  if (!await confirm({ title: textLabel("automationsDeleteTitle"), message: textLabel("automationsDeleteMessage"), confirmLabel: textLabel("automationsDelete"), tone: "danger" })) return;
  if (disposed || epoch !== loadEpoch) return;
  busyId.value = job.id;
  error.value = "";
  const request = props.store.rpc("plugin.scheduler.delete", { id: job.id }, { instanceId });
  inFlight = request;
  try { await request; if (!disposed && epoch === loadEpoch) { busyId.value = ""; await load(); } }
  catch (cause) { if (!disposed && epoch === loadEpoch) error.value = `${textLabel("automationsActionFailed")} ${message(cause)}`; }
  finally {
    if (epoch === loadEpoch) busyId.value = "";
    if (inFlight === request) inFlight = null;
  }
}
async function create(): Promise<void> {
  if (busyId.value) return;
  if (!name.value.trim() || !instruction.value.trim()) { error.value = textLabel("automationsRequired"); return; }
  let trigger: Trigger;
  if (preset.value === "daily") trigger = { type: "cron", expression: "0 9 * * *" };
  else if (preset.value === "hourly") trigger = { type: "interval", ms: 3_600_000 };
  else if (preset.value === "cron") {
    if (!cron.value.trim()) { error.value = textLabel("automationsRequired"); return; }
    trigger = { type: "cron", expression: cron.value.trim() };
  } else {
    const at = new Date(onceAt.value);
    if (!Number.isFinite(at.getTime()) || at.getTime() <= Date.now()) { error.value = textLabel("automationsInvalidTime"); return; }
    trigger = { type: "once", at: at.toISOString() };
  }
  const epoch = loadEpoch;
  const { instanceId, threadId } = props.scope;
  busyId.value = "create";
  error.value = "";
  const request = props.store.rpc("plugin.scheduler.create", { threadId, name: name.value.trim(), text: instruction.value.trim(), trigger }, { instanceId });
  inFlight = request;
  try {
    await request;
    if (!disposed && epoch === loadEpoch) {
      name.value = "";
      instruction.value = "";
      composerOpen.value = false;
      busyId.value = "";
      await load();
    }
  } catch (cause) {
    if (!disposed && epoch === loadEpoch) {
      if (schedulerUnavailable(cause)) unavailable.value = true;
      else error.value = `${textLabel("automationsActionFailed")} ${message(cause)}`;
    }
  } finally {
    if (epoch === loadEpoch) busyId.value = "";
    if (inFlight === request) inFlight = null;
  }
}
function lastDispatched(at?: string | null): string {
  if (typeof at === "string" && at.trim()) {
    const parsed = new Date(at);
    if (Number.isFinite(parsed.getTime())) {
      return `${textLabel("automationsLastDispatched")} · ${parsed.toLocaleString(props.locale)}`;
    }
  }
  return textLabel("automationsNoDispatch");
}
async function flush(): Promise<boolean> {
  await inFlight?.catch(() => undefined);
  return true;
}
defineExpose({ flush, canLeave: flush, reload: load });
</script>

<template>
  <div class="bot-settings-subpage bot-automations" data-test="bot-settings-automations">
    <p class="bot-settings-hint">{{ textLabel("automationsHint") }}</p>
    <p v-if="unavailable" class="bot-settings-card bot-settings-empty" data-test="bot-automations-unavailable">{{ textLabel("automationsUnavailable") }}</p>
    <template v-else>
      <p v-if="error" class="bot-automations-error" role="alert" data-test="bot-automations-error">{{ error }} <button v-if="!jobs.length" type="button" class="bot-settings-button" @click="load">{{ textLabel("automationsRetry") }}</button></p>
      <p v-if="loading" class="bot-settings-empty" data-test="bot-automations-loading">{{ textLabel("automationsLoading") }}</p>
      <p v-else-if="!sorted.length" class="bot-settings-empty" data-test="bot-automations-empty">{{ textLabel("automationsEmpty") }}</p>
      <ul v-else class="bot-automations-list">
        <li v-for="job in sorted" :key="job.id" class="bot-settings-card bot-automation-row" data-test="bot-automation-row">
          <div class="bot-automation-copy">
            <strong>{{ job.name }}</strong>
            <small>{{ frequency(job.trigger) }}</small>
            <small>{{ job.enabled ? textLabel("automationsNext") + " · " + new Date(job.nextRunAt).toLocaleString(locale) : textLabel("automationsPaused") }}</small>
            <small data-test="bot-automation-last-dispatched">{{ lastDispatched(job.lastDispatchedAt) }}</small>
          </div>
          <UiSwitch :checked="job.enabled" :label="job.name" :busy="busyId === job.id" :disabled="!!busyId" test-id="bot-automation-toggle" @toggle="toggle(job)" />
          <button type="button" class="bot-automation-delete" data-test="bot-automation-delete" :aria-label="textLabel('automationsDelete')" :disabled="!!busyId" @click="remove(job)"><Trash2 :size="15" /></button>
        </li>
      </ul>
      <button type="button" class="bot-settings-button" data-test="bot-automations-new" :aria-expanded="composerOpen" @click="composerOpen = !composerOpen"><Plus :size="15" />{{ textLabel("automationsNew") }}</button>
      <form v-if="composerOpen" class="bot-settings-card bot-automations-form" data-test="bot-automations-form" @submit.prevent="create">
        <label class="bot-settings-field"><span>{{ textLabel("automationsName") }}</span><input v-model="name" data-test="bot-automations-name" maxlength="200" /></label>
        <label class="bot-settings-field"><span>{{ textLabel("automationsPrompt") }}</span><textarea v-model="instruction" data-test="bot-automations-text" rows="4" /></label>
        <label class="bot-settings-field"><span>{{ textLabel("automationsNew") }}</span><select v-model="preset" data-test="bot-automations-preset"><option value="daily">{{ textLabel("automationsDaily") }}</option><option value="hourly">{{ textLabel("automationsHourly") }}</option><option value="once">{{ textLabel("automationsOnce") }}</option><option value="cron">{{ textLabel("automationsCustom") }}</option></select></label>
        <label v-if="preset === 'once'" class="bot-settings-field"><span>{{ textLabel("automationsTime") }}</span><input v-model="onceAt" type="datetime-local" data-test="bot-automations-once" /></label>
        <label v-if="preset === 'cron'" class="bot-settings-field"><span>{{ textLabel("automationsCron") }}</span><input v-model="cron" data-test="bot-automations-cron" placeholder="0 9 * * *" /></label>
        <div class="bot-automations-form-actions"><button type="button" class="bot-settings-button" @click="composerOpen = false">{{ textLabel("automationsCancel") }}</button><button type="submit" class="bot-settings-button is-primary" data-test="bot-automations-create" :disabled="!!busyId">{{ textLabel("automationsCreate") }}</button></div>
      </form>
    </template>
  </div>
</template>
