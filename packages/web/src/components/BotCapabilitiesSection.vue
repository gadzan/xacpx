<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { CalendarClock, ChevronRight, ListChecks, Package, Plus, Trash2 } from "lucide-vue-next";
import type { ThreadEngine, ThreadScope } from "../thread/store";
import { isPluginUnavailable } from "../lib/bot-group-api";
import { confirm } from "../lib/use-confirm";
import UiSwitch from "./UiSwitch.vue";
import { botSettingsText, type BotSettingsTextKey } from "./bot-settings/labels";

type TodoStatus = "open" | "in_progress" | "done" | "blocked";

interface CapabilityPack {
  id: string;
  name: string;
  description?: string;
  builtin?: boolean;
}

interface BotTodo {
  id: string;
  title: string;
  status: TodoStatus;
}

type RoutineTrigger =
  | { type: "cron"; expression: string }
  | { type: "interval"; ms: number }
  | { type: "once"; at: string };

interface Routine {
  id: string;
  name: string;
  prompt: string;
  trigger: RoutineTrigger;
  enabled: boolean;
}

const props = defineProps<{ store: ThreadEngine; scope: ThreadScope; locale?: string }>();
const textLabel = (key: BotSettingsTextKey) => botSettingsText(props.locale, key);
const { t } = useI18n();

const packs = ref<CapabilityPack[]>([]);
const boundPackIds = ref<Set<string>>(new Set());
const todos = ref<BotTodo[]>([]);
const routines = ref<Routine[]>([]);
const schedulerAvailable = ref(false);

const loading = ref(false);
const unavailable = ref(false);
const error = ref("");
const busyKey = ref("");

const showNewPack = ref(false);
const packName = ref("");
const packDescription = ref("");
const packInstructions = ref("");

const newTodoTitle = ref("");
const todoComposerOpen = ref(false);

const routineComposerOpen = ref(false);
const routineName = ref("");
const routineText = ref("");
const routineCron = ref("0 9 * * *");

let loadEpoch = 0;
let disposed = false;
let inFlight: Promise<unknown> | null = null;

const TODO_STATUSES: TodoStatus[] = ["open", "in_progress", "done", "blocked"];
const sortedTodos = computed(() => {
  const order = new Map(TODO_STATUSES.map((status, index) => [status, index]));
  return [...todos.value].sort((a, b) =>
    (order.get(a.status) ?? 9) - (order.get(b.status) ?? 9) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
});

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function isUnavailable(cause: unknown): boolean {
  return isPluginUnavailable(cause);
}

function todoStatusLabel(status: TodoStatus): string {
  return t(`botCaps.todoStatus.${status}`);
}

function routineTriggerLabel(trigger: RoutineTrigger): string {
  if (trigger.type === "cron") return `Cron · ${trigger.expression}`;
  if (trigger.type === "interval") return textLabel("capabilitiesEvery").replace("{minutes}", String(Math.round(trigger.ms / 60_000)));
  return `${textLabel("capabilitiesOnce")} · ${new Date(trigger.at).toLocaleString(props.locale)}`;
}

async function run<T>(name: string, input: Record<string, unknown>): Promise<T> {
  const request = props.store.rpc<T>(name, input, { instanceId: props.scope.instanceId });
  inFlight = request;
  return request;
}

async function load(): Promise<void> {
  const epoch = ++loadEpoch;
  const { instanceId, threadId } = props.scope;
  loading.value = true;
  unavailable.value = false;
  error.value = "";
  const catalogPromise = run<{ packs?: CapabilityPack[] }>("plugin.bot_caps.packs", { instanceId })
    .then((result) => result?.packs ?? null)
    .catch(() => null);
  const overviewPromise = run<{
    packs?: CapabilityPack[];
    boundPackIds?: string[];
    todos?: BotTodo[];
    routines?: Routine[];
    schedulerAvailable?: boolean;
  }>("plugin.bot_caps.overview", { instanceId, threadId });
  try {
    const [catalog, result] = await Promise.all([catalogPromise, overviewPromise]);
    if (disposed || epoch !== loadEpoch) return;
    // overview.packs only carries bound packs; the full catalog comes from packs().
    packs.value = catalog ?? result?.packs ?? [];
    boundPackIds.value = new Set(result?.boundPackIds ?? []);
    todos.value = result?.todos ?? [];
    routines.value = result?.routines ?? [];
    schedulerAvailable.value = result?.schedulerAvailable ?? false;
  } catch (cause) {
    if (disposed || epoch !== loadEpoch) return;
    packs.value = [];
    todos.value = [];
    routines.value = [];
    if (isUnavailable(cause)) unavailable.value = true;
    else error.value = `${textLabel("capabilitiesLoadFailed")} ${message(cause)}`;
  } finally {
    if (!disposed && epoch === loadEpoch) loading.value = false;
  }
}

async function togglePack(pack: CapabilityPack): Promise<void> {
  if (busyKey.value) return;
  const epoch = loadEpoch;
  const { instanceId, threadId } = props.scope;
  const binding = !boundPackIds.value.has(pack.id);
  const key = `pack:${pack.id}`;
  busyKey.value = key;
  error.value = "";
  const next = new Set(boundPackIds.value);
  if (binding) next.add(pack.id);
  else next.delete(pack.id);
  boundPackIds.value = next;
  try {
    await run(binding ? "plugin.bot_caps.bindPack" : "plugin.bot_caps.unbindPack", { instanceId, threadId, packId: pack.id });
    if (disposed || epoch !== loadEpoch) return;
  } catch (cause) {
    if (disposed || epoch !== loadEpoch) return;
    const rollback = new Set(boundPackIds.value);
    if (binding) rollback.delete(pack.id);
    else rollback.add(pack.id);
    boundPackIds.value = rollback;
    if (isUnavailable(cause)) unavailable.value = true;
    else error.value = `${textLabel("capabilitiesActionFailed")} ${message(cause)}`;
  } finally {
    if (!disposed && epoch === loadEpoch) busyKey.value = "";
  }
}

async function createPack(): Promise<void> {
  if (busyKey.value || !packName.value.trim() || !packInstructions.value.trim()) return;
  const epoch = loadEpoch;
  const { instanceId } = props.scope;
  busyKey.value = "pack:new";
  error.value = "";
  try {
    await run("plugin.bot_caps.createPack", {
      instanceId,
      name: packName.value.trim(),
      description: packDescription.value.trim() || undefined,
      instructions: packInstructions.value.trim(),
    });
    if (disposed || epoch !== loadEpoch) return;
    packName.value = "";
    packDescription.value = "";
    packInstructions.value = "";
    showNewPack.value = false;
    busyKey.value = "";
    await load();
  } catch (cause) {
    if (!disposed && epoch === loadEpoch) {
      if (isUnavailable(cause)) unavailable.value = true;
      else error.value = `${textLabel("capabilitiesActionFailed")} ${message(cause)}`;
    }
  } finally {
    if (!disposed && epoch === loadEpoch) busyKey.value = "";
  }
}

async function addTodo(): Promise<void> {
  if (busyKey.value || !newTodoTitle.value.trim()) return;
  const epoch = loadEpoch;
  const { instanceId, threadId } = props.scope;
  busyKey.value = "todo:new";
  error.value = "";
  try {
    await run("plugin.bot_caps.todos.upsert", { instanceId, threadId, title: newTodoTitle.value.trim(), status: "open" });
    if (disposed || epoch !== loadEpoch) return;
    newTodoTitle.value = "";
    todoComposerOpen.value = false;
    busyKey.value = "";
    await load();
  } catch (cause) {
    if (!disposed && epoch === loadEpoch) {
      if (isUnavailable(cause)) unavailable.value = true;
      else error.value = `${textLabel("capabilitiesActionFailed")} ${message(cause)}`;
    }
  } finally {
    if (!disposed && epoch === loadEpoch) busyKey.value = "";
  }
}

async function cycleTodo(todo: BotTodo): Promise<void> {
  if (busyKey.value) return;
  const epoch = loadEpoch;
  const index = TODO_STATUSES.indexOf(todo.status);
  const nextStatus = TODO_STATUSES[(index + 1) % TODO_STATUSES.length]!;
  const previous = todo.status;
  todo.status = nextStatus;
  busyKey.value = `todo:${todo.id}`;
  error.value = "";
  try {
    await run("plugin.bot_caps.todos.upsert", { instanceId: props.scope.instanceId, threadId: props.scope.threadId, id: todo.id, title: todo.title, status: nextStatus });
    if (disposed || epoch !== loadEpoch) return;
  } catch (cause) {
    if (!disposed && epoch === loadEpoch) {
      todo.status = previous;
      if (isUnavailable(cause)) unavailable.value = true;
      else error.value = `${textLabel("capabilitiesActionFailed")} ${message(cause)}`;
    }
  } finally {
    if (!disposed && epoch === loadEpoch) busyKey.value = "";
  }
}

async function setTodoStatus(todo: BotTodo, status: TodoStatus): Promise<void> {
  if (busyKey.value || todo.status === status) return;
  const epoch = loadEpoch;
  const previous = todo.status;
  todo.status = status;
  busyKey.value = `todo:${todo.id}`;
  error.value = "";
  try {
    await run("plugin.bot_caps.todos.upsert", { instanceId: props.scope.instanceId, threadId: props.scope.threadId, id: todo.id, title: todo.title, status });
    if (!disposed && epoch !== loadEpoch) return;
  } catch (cause) {
    if (!disposed && epoch === loadEpoch) {
      todo.status = previous;
      if (isUnavailable(cause)) unavailable.value = true;
      else error.value = `${textLabel("capabilitiesActionFailed")} ${message(cause)}`;
    }
  } finally {
    if (!disposed && epoch === loadEpoch) busyKey.value = "";
  }
}

async function removeTodo(todo: BotTodo): Promise<void> {
  if (busyKey.value) return;
  const epoch = loadEpoch;
  if (!await confirm({ title: textLabel("capabilitiesTodoDeleteTitle"), message: textLabel("capabilitiesTodoDeleteMessage"), confirmLabel: textLabel("capabilitiesTodoDelete"), tone: "danger" })) return;
  if (disposed || epoch !== loadEpoch) return;
  busyKey.value = `todo:${todo.id}`;
  error.value = "";
  try {
    await run("plugin.bot_caps.todos.remove", { instanceId: props.scope.instanceId, threadId: props.scope.threadId, id: todo.id });
    if (!disposed && epoch === loadEpoch) {
      todos.value = todos.value.filter((entry) => entry.id !== todo.id);
      busyKey.value = "";
    }
  } catch (cause) {
    if (!disposed && epoch === loadEpoch) {
      if (isUnavailable(cause)) unavailable.value = true;
      else error.value = `${textLabel("capabilitiesActionFailed")} ${message(cause)}`;
    }
  } finally {
    if (!disposed && epoch === loadEpoch) busyKey.value = "";
  }
}

async function toggleRoutine(routine: Routine): Promise<void> {
  if (busyKey.value) return;
  const epoch = loadEpoch;
  const previous = routine.enabled;
  routine.enabled = !previous;
  busyKey.value = `routine:${routine.id}`;
  error.value = "";
  try {
    await run("plugin.bot_caps.routines.upsert", { instanceId: props.scope.instanceId, threadId: props.scope.threadId, id: routine.id, name: routine.name, prompt: routine.prompt, trigger: routine.trigger, enabled: routine.enabled });
    if (!disposed && epoch !== loadEpoch) return;
  } catch (cause) {
    if (!disposed && epoch === loadEpoch) {
      routine.enabled = previous;
      if (isUnavailable(cause)) unavailable.value = true;
      else error.value = `${textLabel("capabilitiesActionFailed")} ${message(cause)}`;
    }
  } finally {
    if (!disposed && epoch === loadEpoch) busyKey.value = "";
  }
}

async function removeRoutine(routine: Routine): Promise<void> {
  if (busyKey.value) return;
  const epoch = loadEpoch;
  if (!await confirm({ title: textLabel("capabilitiesRoutineDeleteTitle"), message: textLabel("capabilitiesRoutineDeleteMessage"), confirmLabel: textLabel("capabilitiesRoutineDelete"), tone: "danger" })) return;
  if (disposed || epoch !== loadEpoch) return;
  busyKey.value = `routine:${routine.id}`;
  error.value = "";
  try {
    await run("plugin.bot_caps.routines.remove", { instanceId: props.scope.instanceId, threadId: props.scope.threadId, id: routine.id });
    if (!disposed && epoch === loadEpoch) {
      routines.value = routines.value.filter((entry) => entry.id !== routine.id);
      busyKey.value = "";
    }
  } catch (cause) {
    if (!disposed && epoch === loadEpoch) {
      if (isUnavailable(cause)) unavailable.value = true;
      else error.value = `${textLabel("capabilitiesActionFailed")} ${message(cause)}`;
    }
  } finally {
    if (!disposed && epoch === loadEpoch) busyKey.value = "";
  }
}

async function addRoutine(): Promise<void> {
  if (busyKey.value || !routineName.value.trim() || !routineText.value.trim() || !routineCron.value.trim()) return;
  const epoch = loadEpoch;
  const { instanceId, threadId } = props.scope;
  busyKey.value = "routine:new";
  error.value = "";
  try {
    await run("plugin.bot_caps.routines.upsert", {
      instanceId,
      threadId,
      name: routineName.value.trim(),
      prompt: routineText.value.trim(),
      trigger: { type: "cron", expression: routineCron.value.trim() },
      enabled: true,
    });
    if (disposed || epoch !== loadEpoch) return;
    routineName.value = "";
    routineText.value = "";
    routineCron.value = "0 9 * * *";
    routineComposerOpen.value = false;
    busyKey.value = "";
    await load();
  } catch (cause) {
    if (!disposed && epoch === loadEpoch) {
      if (isUnavailable(cause)) unavailable.value = true;
      else error.value = `${textLabel("capabilitiesActionFailed")} ${message(cause)}`;
    }
  } finally {
    if (!disposed && epoch === loadEpoch) busyKey.value = "";
  }
}

watch(() => [props.scope.instanceId, props.scope.threadId], () => {
  packs.value = [];
  boundPackIds.value = new Set();
  todos.value = [];
  routines.value = [];
  schedulerAvailable.value = false;
  unavailable.value = false;
  error.value = "";
  busyKey.value = "";
  void load();
}, { immediate: true });

onBeforeUnmount(() => { disposed = true; loadEpoch += 1; });

async function flush(): Promise<boolean> {
  await inFlight?.catch(() => undefined);
  return true;
}
defineExpose({ flush, canLeave: flush, reload: load });
</script>

<template>
  <div class="bot-settings-subpage bot-caps" data-test="bot-capabilities">
    <p class="bot-settings-hint">{{ textLabel("capabilitiesHint") }}</p>
    <p v-if="unavailable" class="bot-settings-card bot-settings-empty" data-test="bot-capabilities-unavailable">{{ textLabel("capabilitiesUnavailable") }}</p>
    <template v-else>
      <p v-if="error" class="bot-caps-error" role="alert" data-test="bot-capabilities-error">{{ error }} <button v-if="loading === false" type="button" class="bot-settings-button" @click="load">{{ textLabel("capabilitiesRetry") }}</button></p>
      <p v-if="loading" class="bot-settings-empty" data-test="bot-capabilities-loading">{{ textLabel("capabilitiesLoading") }}</p>

      <section class="bot-caps-group" :aria-label="textLabel('capabilitiesPacks')">
        <h3><Package :size="15" aria-hidden="true" />{{ textLabel("capabilitiesPacks") }}</h3>
        <p v-if="!loading && !packs.length" class="bot-settings-empty" data-test="bot-capabilities-packs-empty">{{ textLabel("capabilitiesPacksEmpty") }}</p>
        <ul v-else class="bot-caps-list">
          <li v-for="pack in packs" :key="pack.id" class="bot-settings-card bot-caps-row" data-test="bot-capability-pack">
            <div class="bot-caps-copy">
              <strong>{{ pack.name }} <span v-if="pack.builtin" class="bot-caps-builtin">{{ textLabel("capabilitiesBuiltin") }}</span></strong>
              <small v-if="pack.description">{{ pack.description }}</small>
            </div>
            <UiSwitch
              :checked="boundPackIds.has(pack.id)"
              :label="pack.name"
              :busy="busyKey === `pack:${pack.id}`"
              :disabled="!!busyKey"
              :test-id="`bot-capability-pack-${pack.id}`"
              @toggle="togglePack(pack)"
            />
          </li>
        </ul>
        <button type="button" class="bot-settings-button" :data-test="'bot-capabilities-new-pack'" :aria-expanded="showNewPack" @click="showNewPack = !showNewPack">
          <Plus :size="15" aria-hidden="true" />{{ textLabel("capabilitiesNewPack") }}
        </button>
        <form v-if="showNewPack" class="bot-settings-card bot-caps-form" data-test="bot-capabilities-pack-form" @submit.prevent="createPack">
          <label class="bot-settings-field"><span>{{ textLabel("capabilitiesPackName") }}</span><input v-model="packName" data-test="bot-capabilities-pack-name" maxlength="120" /></label>
          <label class="bot-settings-field"><span>{{ textLabel("capabilitiesPackDescription") }}</span><input v-model="packDescription" data-test="bot-capabilities-pack-description" maxlength="500" /></label>
          <label class="bot-settings-field"><span>{{ textLabel("capabilitiesPackInstructions") }}</span><textarea v-model="packInstructions" data-test="bot-capabilities-pack-instructions" rows="4" maxlength="20000" /></label>
          <div class="bot-caps-form-actions">
            <button type="button" class="bot-settings-button" @click="showNewPack = false">{{ textLabel("capabilitiesCancel") }}</button>
            <button type="submit" class="bot-settings-button is-primary" data-test="bot-capabilities-pack-create" :disabled="!!busyKey || !packName.trim() || !packInstructions.trim()">{{ textLabel("capabilitiesCreatePack") }}</button>
          </div>
        </form>
      </section>

      <section class="bot-caps-group" :aria-label="textLabel('capabilitiesTodos')">
        <h3><ListChecks :size="15" aria-hidden="true" />{{ textLabel("capabilitiesTodos") }}</h3>
        <p v-if="!loading && !todos.length" class="bot-settings-empty" data-test="bot-capabilities-todos-empty">{{ textLabel("capabilitiesTodosEmpty") }}</p>
        <ul v-else class="bot-caps-list">
          <li v-for="todo in sortedTodos" :key="todo.id" class="bot-settings-card bot-caps-row" data-test="bot-capability-todo">
            <div class="bot-caps-copy">
              <strong :class="{ 'is-done': todo.status === 'done' }">{{ todo.title }}</strong>
              <small>{{ todoStatusLabel(todo.status) }}</small>
            </div>
            <select
              :value="todo.status"
              class="bot-caps-status"
              :aria-label="`${textLabel('capabilitiesTodoStatus')} · ${todo.title}`"
              :data-test="`bot-capability-todo-status-${todo.id}`"
              :disabled="!!busyKey"
              @change="setTodoStatus(todo, ($event.target as HTMLSelectElement).value as TodoStatus)"
            >
              <option v-for="status in TODO_STATUSES" :key="status" :value="status">{{ todoStatusLabel(status) }}</option>
            </select>
            <button type="button" class="bot-caps-delete" data-test="bot-capability-todo-delete" :aria-label="textLabel('capabilitiesTodoDelete')" :disabled="!!busyKey" @click="removeTodo(todo)"><Trash2 :size="15" /></button>
          </li>
        </ul>
        <button type="button" class="bot-settings-button" data-test="bot-capabilities-new-todo" :aria-expanded="todoComposerOpen" @click="todoComposerOpen = !todoComposerOpen">
          <Plus :size="15" aria-hidden="true" />{{ textLabel("capabilitiesNewTodo") }}
        </button>
        <form v-if="todoComposerOpen" class="bot-settings-card bot-caps-form" data-test="bot-capabilities-todo-form" @submit.prevent="addTodo">
          <label class="bot-settings-field"><span>{{ textLabel("capabilitiesTodoTitle") }}</span><input v-model="newTodoTitle" data-test="bot-capabilities-todo-title" maxlength="200" /></label>
          <div class="bot-caps-form-actions">
            <button type="button" class="bot-settings-button" @click="todoComposerOpen = false">{{ textLabel("capabilitiesCancel") }}</button>
            <button type="submit" class="bot-settings-button is-primary" data-test="bot-capabilities-todo-add" :disabled="!!busyKey || !newTodoTitle.trim()">{{ textLabel("capabilitiesAddTodo") }}</button>
          </div>
        </form>
      </section>

      <section class="bot-caps-group" :aria-label="textLabel('capabilitiesRoutines')">
        <h3><CalendarClock :size="15" aria-hidden="true" />{{ textLabel("capabilitiesRoutines") }} <span v-if="!schedulerAvailable" class="bot-caps-scheduler-off" data-test="bot-capabilities-scheduler-off">{{ textLabel("capabilitiesSchedulerOff") }}</span></h3>
        <p v-if="!loading && !routines.length" class="bot-settings-empty" data-test="bot-capabilities-routines-empty">{{ textLabel("capabilitiesRoutinesEmpty") }}</p>
        <ul v-else class="bot-caps-list">
          <li v-for="routine in routines" :key="routine.id" class="bot-settings-card bot-caps-row" data-test="bot-capability-routine">
            <div class="bot-caps-copy">
              <strong>{{ routine.name }}</strong>
              <small>{{ routine.prompt }}</small>
              <small>{{ routineTriggerLabel(routine.trigger) }}</small>
              <small v-if="!routine.enabled">{{ textLabel("capabilitiesPaused") }}</small>
            </div>
            <UiSwitch
              :checked="routine.enabled"
              :label="routine.name"
              :busy="busyKey === `routine:${routine.id}`"
              :disabled="!!busyKey || !schedulerAvailable"
              :test-id="`bot-capability-routine-${routine.id}`"
              @toggle="toggleRoutine(routine)"
            />
            <button type="button" class="bot-caps-delete" data-test="bot-capability-routine-delete" :aria-label="textLabel('capabilitiesRoutineDelete')" :disabled="!!busyKey" @click="removeRoutine(routine)"><Trash2 :size="15" /></button>
          </li>
        </ul>
        <button type="button" class="bot-settings-button" data-test="bot-capabilities-new-routine" :aria-expanded="routineComposerOpen" @click="routineComposerOpen = !routineComposerOpen">
          <Plus :size="15" aria-hidden="true" />{{ textLabel("capabilitiesNewRoutine") }}<ChevronRight :size="13" aria-hidden="true" />
        </button>
        <form v-if="routineComposerOpen" class="bot-settings-card bot-caps-form" data-test="bot-capabilities-routine-form" @submit.prevent="addRoutine">
          <label class="bot-settings-field"><span>{{ textLabel("capabilitiesRoutineName") }}</span><input v-model="routineName" data-test="bot-capabilities-routine-name" maxlength="120" /></label>
          <label class="bot-settings-field"><span>{{ textLabel("capabilitiesRoutineText") }}</span><input v-model="routineText" data-test="bot-capabilities-routine-text" maxlength="4000" /></label>
          <label class="bot-settings-field"><span>{{ textLabel("capabilitiesRoutineCron") }}</span><input v-model="routineCron" data-test="bot-capabilities-routine-cron" maxlength="120" placeholder="0 9 * * *" /></label>
          <div class="bot-caps-form-actions">
            <button type="button" class="bot-settings-button" @click="routineComposerOpen = false">{{ textLabel("capabilitiesCancel") }}</button>
            <button type="submit" class="bot-settings-button is-primary" data-test="bot-capabilities-routine-create" :disabled="!!busyKey || !routineName.trim() || !routineText.trim() || !routineCron.trim()">{{ textLabel("capabilitiesCreateRoutine") }}</button>
          </div>
        </form>
      </section>
    </template>
  </div>
</template>

<style scoped>
.bot-caps-group { display: grid; gap: 0.5rem; }
.bot-caps-group h3 { display: flex; align-items: center; gap: 0.375rem; margin: 0; font-size: 0.8125rem; font-weight: 650; }
.bot-caps-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.5rem; }
.bot-caps-row { display: flex; align-items: center; gap: 0.625rem; padding: 0.625rem 0.75rem; }
.bot-caps-copy { min-width: 0; flex: 1; display: grid; gap: 0.125rem; }
.bot-caps-copy strong { overflow-wrap: anywhere; font-size: 0.8125rem; }
.bot-caps-copy strong.is-done { color: var(--fg-muted); text-decoration: line-through; }
.bot-caps-copy small { color: var(--fg-muted); font-size: 0.75rem; overflow-wrap: anywhere; }
.bot-caps-builtin {
  border-radius: 999px;
  background: var(--fill-track);
  padding: 0.0625rem 0.4375rem;
  color: var(--fg-muted);
  font-size: 0.625rem;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.bot-caps-scheduler-off {
  border-radius: 999px;
  background: color-mix(in srgb, var(--warning, #b7791f) 12%, transparent);
  color: var(--warning, #b7791f);
  padding: 0.125rem 0.5rem;
  font-size: 0.625rem;
  font-weight: 700;
}
.bot-caps-status {
  flex: none;
  min-height: 2rem;
  border: 1px solid var(--hairline-strong);
  border-radius: 0.5rem;
  background: var(--surface);
  color: var(--fg);
  padding: 0 0.5rem;
  font: inherit;
  font-size: 0.75rem;
}
.bot-caps-form { display: grid; gap: 0.625rem; padding: 0.75rem; }
.bot-caps-form-actions { display: flex; justify-content: flex-end; gap: 0.5rem; }
.bot-caps-delete {
  display: grid;
  flex: none;
  place-items: center;
  width: 2rem;
  height: 2rem;
  border: 0;
  border-radius: 0.5rem;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
  transition: background-color var(--dur-micro, 100ms) linear, color var(--dur-micro, 100ms) linear, transform var(--dur-micro, 100ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.bot-caps-delete:hover { background: var(--fill-hover); color: var(--fg); }
.bot-caps-delete:active:not(:disabled) { transform: scale(0.94); }
.bot-caps-delete:disabled { opacity: 0.45; cursor: default; }
.bot-caps-error { color: var(--danger); font-size: 0.75rem; margin: 0; }
@media (pointer: coarse) {
  .bot-caps-status { min-height: 2.75rem; }
  .bot-caps-delete { width: 2.75rem; height: 2.75rem; }
}
@media (prefers-reduced-motion: reduce) {
  .bot-caps-delete { transition: none; }
  .bot-caps-delete:active:not(:disabled) { transform: none; }
}
</style>
