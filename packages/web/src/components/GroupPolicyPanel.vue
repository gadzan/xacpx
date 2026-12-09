<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Check, LoaderCircle, RotateCcw, X } from "lucide-vue-next";
import type { Policy, Thread, ThreadEvent } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, ThreadScope } from "../thread/store";
import { groupDescription, groupRoundtableConfig, updateGroup } from "../lib/bot-group-api";
import { groupSettingsText } from "./group-settings/labels";

const props = defineProps<{
  scope: ThreadScope;
  store: ThreadEngine;
  thread: Thread;
  policy: Policy | null;
  events?: ThreadEvent[];
  locale?: string;
  focus?: "policy" | "roundtable";
}>();
const emit = defineEmits<{ close: []; saved: [] }>();

const { t } = useI18n();
const locale = computed(() => props.locale);
const description = ref("");
const routing = ref<Policy["routing"]>("lead");
const collaboration = ref<Policy["collaboration"]>("none");
const memory = ref<Policy["memory"]>("off");
const isolation = ref<Policy["isolation"]>("shared");
const roundtable = ref(false);
const rounds = ref<1 | 2 | 3>(2);
const draftScope = ref<ThreadScope>({ ...props.scope });
const status = ref<"idle" | "saving" | "saved" | "error">("idle");
const error = ref("");
const notice = ref("");
const idleLabel = computed(() => props.focus === "roundtable" ? t("conversation.composer.discuss") : t("group.nav.title"));

interface DraftValues {
  description: string;
  routing: Policy["routing"];
  collaboration: Policy["collaboration"];
  memory: Policy["memory"];
  isolation: Policy["isolation"];
  roundtable: boolean;
  rounds: 1 | 2 | 3;
}

interface DraftTarget {
  scope: ThreadScope;
  values: DraftValues;
}

let saved: DraftValues = { description: "", routing: "lead", collaboration: "none", memory: "off", isolation: "shared", roundtable: false, rounds: 2 };
let timer: ReturnType<typeof setTimeout> | null = null;
let epoch = 0;
let disposing = false;
let composing = false;
let saving = false;
let queued = false;
let queuedForce = false;

function currentCollaboration(): Policy["collaboration"] {
  return roundtable.value
    ? "roundtable"
    : collaboration.value === "roundtable" ? "none" : collaboration.value;
}

function snapshot(): DraftValues {
  return {
    description: description.value,
    routing: routing.value,
    collaboration: currentCollaboration(),
    memory: memory.value,
    isolation: isolation.value,
    roundtable: roundtable.value,
    rounds: rounds.value,
  };
}

function same(a: DraftValues, b: DraftValues): boolean {
  return a.description === b.description
    && a.routing === b.routing
    && a.collaboration === b.collaboration
    && a.memory === b.memory
    && a.isolation === b.isolation
    && a.roundtable === b.roundtable
    && a.rounds === b.rounds;
}

function isDirty(target?: DraftTarget): boolean {
  if (!saved) return true;
  const next = target?.values ?? snapshot();
  return !same(next, saved);
}

function sync(resetStatus = false): void {
  const config = groupRoundtableConfig(props.thread, props.policy, props.events ?? []);
  description.value = groupDescription(props.thread, props.events ?? []);
  routing.value = props.policy?.routing ?? "lead";
  collaboration.value = props.policy?.collaboration ?? "none";
  memory.value = props.policy?.memory ?? "off";
  isolation.value = props.policy?.isolation ?? "shared";
  roundtable.value = config.enabled;
  rounds.value = config.rounds;
  draftScope.value = { ...props.scope };
  saved = snapshot();
  error.value = "";
  if (resetStatus) {
    notice.value = "";
    status.value = "idle";
  }
}
sync(true);

function cancelTimer(): void {
  if (timer !== null) clearTimeout(timer);
  timer = null;
}

function scheduleSave(delay: number): void {
  if (disposing) return;
  cancelTimer();
  timer = setTimeout(() => {
    timer = null;
    void save(false);
  }, delay);
}

function onDescriptionInput(): void {
  if (!composing) scheduleSave(600);
}

function onCompositionStart(): void {
  composing = true;
  cancelTimer();
}

function onCompositionEnd(): void {
  composing = false;
  scheduleSave(600);
}

function onDescriptionBlur(): void {
  if (composing || timer === null) return;
  void save(false);
}

function onInstantChange(): void {
  scheduleSave(0);
}

function capture(): DraftTarget {
  return { scope: { ...draftScope.value }, values: snapshot() };
}

async function persist(target: DraftTarget, force: boolean, generation: number, silent = false): Promise<boolean> {
  const policyChanged = force || target.values.routing !== saved.routing
    || target.values.collaboration !== saved.collaboration
    || target.values.memory !== saved.memory
    || target.values.isolation !== saved.isolation;
  const groupChanged = force || target.values.description !== saved.description
    || target.values.roundtable !== saved.roundtable
    || target.values.rounds !== saved.rounds;
  if (!policyChanged && !groupChanged) return true;

  if (!silent) {
    status.value = "saving";
    error.value = "";
    notice.value = "";
  }
  let fallback = false;
  try {
    if (policyChanged) {
      const policy = await props.store.updatePolicy(target.scope, {
        routing: target.values.routing,
        collaboration: target.values.collaboration,
        memory: target.values.memory,
        isolation: target.values.isolation,
      });
      if (generation === epoch) collaboration.value = policy.collaboration ?? target.values.collaboration;
    }
    if (groupChanged) {
      const result = await updateGroup(props.store, {
        instanceId: target.scope.instanceId,
        threadId: target.scope.threadId,
        description: target.values.description,
        roundtable: { enabled: target.values.roundtable, rounds: target.values.rounds },
      });
      if (!result.ok && !result.unavailable) throw new Error(result.message);
      if (!result.ok) {
        fallback = true;
        await props.store.updateThread(target.scope, {
          settings: {
            description: target.values.description,
            rounds: target.values.rounds,
            roundtable: { enabled: target.values.roundtable, rounds: target.values.rounds },
          },
        });
      }
    }
    if (generation !== epoch) return true;
    saved = { ...target.values, collaboration: currentCollaboration() };
    status.value = "saved";
    notice.value = fallback ? t("group.manage.coreFallbackNotice") : "";
    emit("saved");
    void props.store.loadThread(target.scope).catch(() => []);
    return true;
  } catch (cause) {
    if (generation === epoch) {
      status.value = "error";
      error.value = cause instanceof Error ? cause.message : String(cause);
    }
    return false;
  }
}

async function save(force = false): Promise<void> {
  cancelTimer();
  if (disposing) return;
  if (saving) {
    queued = true;
    queuedForce = queuedForce || force;
    return;
  }
  if (composing) {
    scheduleSave(600);
    return;
  }
  const target = capture();
  if (!force && !isDirty(target)) return;
  saving = true;
  const generation = epoch;
  const ok = await persist(target, force, generation);
  saving = false;
  if (!ok) {
    queued = false;
    queuedForce = false;
  } else if (queued && !disposing) {
    const nextForce = queuedForce;
    queued = false;
    queuedForce = false;
    void save(nextForce);
  }
}

function retry(): void {
  status.value = "idle";
  void save(false);
}

function switchScope(): void {
  if (isDirty()) {
    const target = capture();
    const generation = epoch;
    void persist(target, false, generation, true);
  }
  cancelTimer();
  epoch += 1;
  queued = false;
  queuedForce = false;
  sync(true);
}

watch(
  () => [props.scope.instanceId, props.scope.threadId],
  () => switchScope(),
);

watch(
  () => [
    props.thread.revision,
    props.thread.id,
    props.policy?.routing,
    props.policy?.collaboration,
    props.policy?.memory,
    props.policy?.isolation,
    groupDescription(props.thread, props.events ?? []),
    groupRoundtableConfig(props.thread, props.policy, props.events ?? []).enabled,
    groupRoundtableConfig(props.thread, props.policy, props.events ?? []).rounds,
  ],
  () => {
    if (saving || composing || isDirty()) return;
    sync(false);
  },
);

onBeforeUnmount(() => {
  if (!saving && isDirty()) {
    const target = capture();
    const generation = epoch;
    void persist(target, false, generation, true);
  }
  disposing = true;
  cancelTimer();
  epoch += 1;
});
</script>

<template>
  <aside class="group-policy-panel" data-test="thread-policy-panel" :data-draft-thread-id="draftScope.threadId">
    <header class="group-policy-header">
      <div>
        <p class="group-policy-eyebrow">{{ t('group.nav.title') }}</p>
        <h2>{{ idleLabel }}</h2>
      </div>
      <button type="button" class="group-policy-icon" data-test="group-policy-close" :aria-label="t('common.close')" @click="emit('close')"><X :size="16" /></button>
    </header>

    <form class="group-policy-form" @submit.prevent="save(true)">
      <section class="group-policy-card" data-test="group-policy-profile">
        <div class="group-policy-card-head">
          <h3>{{ groupSettingsText(locale, 'profile') }}</h3>
          <span>{{ t('group.manage.description') }}</span>
        </div>
        <textarea
          v-model="description"
          data-test="group-policy-description"
          rows="2"
          :placeholder="t('group.manage.descriptionPlaceholder')"
          @input="onDescriptionInput"
          @compositionstart="onCompositionStart"
          @compositionend="onCompositionEnd"
          @blur="onDescriptionBlur"
        />
      </section>

      <section class="group-policy-card" data-test="group-policy-collaboration">
        <div class="group-policy-card-head">
          <h3>{{ groupSettingsText(locale, 'collaboration') }}</h3>
        </div>
        <div class="group-policy-grid">
          <label class="group-policy-field">
            <span>{{ t('group.manage.defaultRouting') }}</span>
            <select v-model="routing" data-test="group-policy-routing" @change="onInstantChange">
              <option value="lead">{{ t('group.manage.defaultRoutingLead') }}</option>
              <option value="automatic">{{ t('group.manage.defaultRoutingAutomatic') }}</option>
              <option value="manual">{{ t('group.manage.defaultRoutingManual') }}</option>
            </select>
          </label>
          <label class="group-policy-field">
            <span>{{ t('group.manage.publicMemory') }}</span>
            <select v-model="memory" data-test="group-policy-memory" @change="onInstantChange">
              <option value="on">{{ t('group.manage.publicMemoryOn') }}</option>
              <option value="off">{{ t('group.manage.publicMemoryOff') }}</option>
            </select>
          </label>
          <label class="group-policy-field">
            <span>{{ t('group.topic.isolationLabel') }}</span>
            <select v-model="isolation" data-test="group-policy-isolation" @change="onInstantChange">
              <option value="shared">{{ t('group.topic.isolationShared') }}</option>
              <option value="worktree">{{ t('group.topic.isolationWorktree') }}</option>
              <option value="dedicated">{{ t('group.manage.workspaceModePerMember') }}</option>
            </select>
          </label>
        </div>
      </section>

      <section class="group-policy-card" data-test="group-policy-roundtable">
        <div class="group-policy-card-head">
          <h3>{{ groupSettingsText(locale, 'discussion') }}</h3>
        </div>
        <label class="group-policy-toggle">
          <input v-model="roundtable" type="checkbox" data-test="group-policy-roundtable-toggle" @change="onInstantChange" />
          <span>
            <strong>{{ t('conversation.composer.discuss') }}</strong>
            <small>{{ t('group.manage.roundtableHint') }}</small>
          </span>
        </label>
        <label v-if="roundtable" class="group-policy-field group-policy-rounds">
          <span>{{ t('conversation.composer.discussRoundsLabel') }}</span>
          <select v-model.number="rounds" data-test="group-policy-rounds" @change="onInstantChange">
            <option :value="1">1</option>
            <option :value="2">2</option>
            <option :value="3">3</option>
          </select>
        </label>
      </section>

      <p v-if="error" class="group-policy-error" role="alert" data-test="group-policy-error">{{ error }}</p>
      <p v-if="notice" class="group-policy-notice" role="status" data-test="group-policy-notice">{{ notice }}</p>

      <div class="group-policy-footer">
        <div class="group-policy-save-status" :class="`is-${status}`" data-test="group-policy-save-status" role="status" aria-live="polite">
          <LoaderCircle v-if="status === 'saving'" :size="13" class="group-policy-spin" aria-hidden="true" />
          <Check v-else-if="status === 'saved'" :size="13" aria-hidden="true" />
          <RotateCcw v-else-if="status === 'error'" :size="13" aria-hidden="true" />
          <span>{{ status === 'saving' ? groupSettingsText(locale, 'saving') : status === 'saved' ? groupSettingsText(locale, 'saved') : status === 'error' ? groupSettingsText(locale, 'saveFailed') : groupSettingsText(locale, 'autoSave') }}</span>
          <button v-if="status === 'error'" type="button" class="group-policy-retry" data-test="group-policy-save-retry" @click="retry">{{ groupSettingsText(locale, 'retry') }}</button>
        </div>
        <button type="submit" class="group-policy-save" data-test="group-policy-save" :disabled="saving">
          {{ saving ? t('common.loading') : t('common.save') }}
        </button>
      </div>
    </form>
  </aside>
</template>

<style scoped>
.group-policy-panel { display: flex; flex-direction: column; gap: 0.75rem; border-bottom: 1px solid var(--border); background: var(--surface); padding: 0.875rem 1rem 1rem; }
.group-policy-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 1rem; }
.group-policy-eyebrow { margin: 0; color: var(--accent); font-size: 0.6875rem; font-weight: 650; letter-spacing: 0.05em; text-transform: uppercase; }
.group-policy-header h2 { margin: 0.125rem 0 0; font-size: 1rem; }
.group-policy-icon { display: grid; place-items: center; flex: none; width: 2.75rem; height: 2.75rem; border: 0; border-radius: 999px; background: transparent; color: var(--fg-muted); cursor: pointer; }
.group-policy-icon:hover { background: var(--fill-hover); color: var(--fg); }
.group-policy-form { display: grid; gap: 0.625rem; }
.group-policy-card { display: grid; gap: 0.5rem; border: 1px solid var(--hairline); border-radius: 0.75rem; background: color-mix(in srgb, var(--raised) 70%, var(--surface)); padding: 0.625rem 0.6875rem 0.6875rem; }
.group-policy-card-head { display: flex; align-items: baseline; flex-wrap: wrap; gap: 0.375rem; }
.group-policy-card-head h3 { margin: 0; color: var(--fg); font-size: 0.75rem; font-weight: 650; }
.group-policy-card-head span { color: var(--fg-subtle); font-size: 0.6875rem; }
.group-policy-field { display: grid; gap: 0.3125rem; color: var(--fg-muted); font-size: 0.75rem; }
.group-policy-field textarea, .group-policy-field select { width: 100%; border: 1px solid var(--hairline-strong); border-radius: 0.5rem; background: var(--bg); color: var(--fg); padding: 0.4375rem 0.5rem; font: inherit; font-size: 0.8125rem; outline: none; transition: border-color 120ms ease, box-shadow 120ms ease; }
.group-policy-field textarea { min-height: 3.25rem; resize: vertical; line-height: 1.45; }
.group-policy-field textarea:focus, .group-policy-field select:focus { border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 14%, transparent); }
.group-policy-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0.625rem; }
.group-policy-toggle { display: flex; align-items: flex-start; gap: 0.5rem; font-size: 0.8125rem; cursor: pointer; }
.group-policy-toggle input { flex: none; width: 1rem; height: 1rem; margin: 0.125rem 0 0; accent-color: var(--accent); }
.group-policy-toggle span { display: grid; gap: 0.1875rem; }
.group-policy-toggle small { color: var(--fg-muted); font-size: 0.6875rem; line-height: 1.4; }
.group-policy-rounds { max-width: 8rem; margin-top: 0.375rem; }
.group-policy-error { margin: 0; color: var(--danger); font-size: 0.75rem; }
.group-policy-notice { margin: 0; color: var(--fg-muted); font-size: 0.75rem; }
.group-policy-footer { display: flex; align-items: center; flex-wrap: wrap; justify-content: space-between; gap: 0.5rem; }
.group-policy-save-status { display: inline-flex; align-items: center; flex-wrap: wrap; gap: 0.3125rem; min-height: 1.75rem; border-radius: 999px; background: color-mix(in srgb, var(--fg) 5%, transparent); padding: 0.1875rem 0.5rem; color: var(--fg-subtle); font-size: 0.6875rem; }
.group-policy-save-status.is-saved { background: color-mix(in srgb, var(--success, #2f855a) 10%, transparent); color: var(--success, #2f855a); }
.group-policy-save-status.is-error { background: color-mix(in srgb, var(--danger) 10%, transparent); color: var(--danger); }
.group-policy-spin { animation: group-policy-spin 0.9s linear infinite; }
@keyframes group-policy-spin { to { transform: rotate(360deg); } }
.group-policy-retry { border: 0; border-radius: 0.3125rem; background: color-mix(in srgb, var(--danger) 10%, transparent); color: var(--danger); padding: 0.125rem 0.375rem; font: inherit; font-size: 0.6875rem; cursor: pointer; }
.group-policy-save { min-height: 2.25rem; border: 1px solid var(--accent); border-radius: 0.5rem; background: var(--accent); color: #fff; padding: 0 0.875rem; font: inherit; font-size: 0.75rem; font-weight: 600; cursor: pointer; }
.group-policy-save:disabled { opacity: 0.55; cursor: default; }
.group-policy-icon:focus-visible, .group-policy-save:focus-visible, .group-policy-retry:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
@media (max-width: 600px) {
  .group-policy-grid { grid-template-columns: 1fr; }
  .group-policy-card { padding: 0.625rem; }
  .group-policy-save { min-height: 2.75rem; }
  .group-policy-footer { align-items: stretch; }
  .group-policy-save { width: 100%; }
}
@media (prefers-reduced-motion: reduce) {
  .group-policy-field textarea, .group-policy-field select { transition: none; }
  .group-policy-spin { animation: none; }
}
</style>
