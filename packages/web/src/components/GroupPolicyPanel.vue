<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { X } from "lucide-vue-next";
import type { Policy, Thread, ThreadEvent } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, ThreadScope } from "../thread/store";
import { groupDescription, groupRoundtableConfig, updateGroup } from "../lib/bot-group-api";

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
const description = ref("");
const routing = ref<Policy["routing"]>("lead");
const collaboration = ref<Policy["collaboration"]>("none");
const memory = ref<Policy["memory"]>("off");
const isolation = ref<Policy["isolation"]>("shared");
const roundtable = ref(false);
const rounds = ref<1 | 2 | 3>(2);
const busy = ref(false);
const error = ref("");
const notice = ref("");
const idleLabel = computed(() => props.focus === "roundtable" ? t("conversation.composer.discuss") : t("group.nav.title"));

function sync(): void {
  const config = groupRoundtableConfig(props.thread, props.policy, props.events ?? []);
  description.value = groupDescription(props.thread, props.events ?? []);
  routing.value = props.policy?.routing ?? "lead";
  collaboration.value = props.policy?.collaboration ?? "none";
  memory.value = props.policy?.memory ?? "off";
  isolation.value = props.policy?.isolation ?? "shared";
  roundtable.value = config.enabled;
  rounds.value = config.rounds;
  error.value = "";
  notice.value = "";
}
sync();
watch(() => [props.scope.instanceId, props.scope.threadId, props.policy?.routing, props.policy?.collaboration, props.policy?.memory, props.policy?.isolation], () => {
  if (!busy.value) sync();
});

async function save(): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  notice.value = "";
  const nextCollaboration: Policy["collaboration"] = roundtable.value
    ? "roundtable"
    : collaboration.value === "roundtable" ? "none" : collaboration.value;
  try {
    const policy = await props.store.updatePolicy(props.scope, {
      routing: routing.value,
      collaboration: nextCollaboration,
      memory: memory.value,
      isolation: isolation.value,
    });
    collaboration.value = policy.collaboration ?? nextCollaboration;
    const result = await updateGroup(props.store, {
      instanceId: props.scope.instanceId,
      threadId: props.scope.threadId,
      description: description.value,
      roundtable: { enabled: roundtable.value, rounds: rounds.value },
    });
    if (!result.ok && !result.unavailable) throw new Error(result.message);
    if (!result.ok) {
      await props.store.updateThread(props.scope, {
        settings: {
          description: description.value,
          rounds: rounds.value,
          roundtable: { enabled: roundtable.value, rounds: rounds.value },
        },
      });
      notice.value = t("group.manage.coreFallbackNotice");
    } else {
      notice.value = t("group.manage.saved");
    }
    await props.store.loadThread(props.scope);
    emit("saved");
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <aside class="group-policy-panel" data-test="thread-policy-panel">
    <header class="group-policy-header">
      <div>
        <p class="group-policy-eyebrow">{{ t('group.nav.title') }}</p>
        <h2>{{ idleLabel }}</h2>
      </div>
      <button type="button" class="group-policy-icon" data-test="group-policy-close" :aria-label="t('common.close')" @click="emit('close')"><X :size="16" /></button>
    </header>

    <form class="group-policy-form" @submit.prevent="save">
      <label class="group-policy-field">
        <span>{{ t('group.manage.description') }}</span>
        <textarea v-model="description" data-test="group-policy-description" rows="2" :placeholder="t('group.manage.descriptionPlaceholder')" />
      </label>

      <div class="group-policy-grid">
        <label class="group-policy-field">
          <span>{{ t('group.manage.defaultRouting') }}</span>
          <select v-model="routing" data-test="group-policy-routing">
            <option value="lead">{{ t('group.manage.defaultRoutingLead') }}</option>
            <option value="automatic">{{ t('group.manage.defaultRoutingAutomatic') }}</option>
            <option value="manual">{{ t('group.manage.defaultRoutingManual') }}</option>
          </select>
        </label>
        <label class="group-policy-field">
          <span>{{ t('group.manage.publicMemory') }}</span>
          <select v-model="memory" data-test="group-policy-memory">
            <option value="on">{{ t('group.manage.publicMemoryOn') }}</option>
            <option value="off">{{ t('group.manage.publicMemoryOff') }}</option>
          </select>
        </label>
        <label class="group-policy-field">
          <span>{{ t('group.topic.isolationLabel') }}</span>
          <select v-model="isolation" data-test="group-policy-isolation">
            <option value="shared">{{ t('group.topic.isolationShared') }}</option>
            <option value="worktree">{{ t('group.topic.isolationWorktree') }}</option>
            <option value="dedicated">{{ t('group.manage.workspaceModePerMember') }}</option>
          </select>
        </label>
      </div>

      <section class="group-policy-roundtable" data-test="group-policy-roundtable">
        <label class="group-policy-toggle">
          <input v-model="roundtable" type="checkbox" data-test="group-policy-roundtable-toggle" />
          <span>
            <strong>{{ t('conversation.composer.discuss') }}</strong>
            <small>{{ t('group.manage.roundtableHint') }}</small>
          </span>
        </label>
        <label v-if="roundtable" class="group-policy-field">
          <span>{{ t('conversation.composer.discussRoundsLabel') }}</span>
          <select v-model.number="rounds" data-test="group-policy-rounds">
            <option :value="1">1</option>
            <option :value="2">2</option>
            <option :value="3">3</option>
          </select>
        </label>
      </section>

      <p v-if="error" class="group-policy-error" role="alert" data-test="group-policy-error">{{ error }}</p>
      <p v-if="notice" class="group-policy-notice" data-test="group-policy-notice">{{ notice }}</p>
      <button type="submit" class="group-policy-save" data-test="group-policy-save" :disabled="busy">
        {{ busy ? t('common.loading') : t('common.save') }}
      </button>
    </form>
  </aside>
</template>

<style scoped>
.group-policy-panel { display: flex; flex-direction: column; gap: 0.75rem; border-bottom: 1px solid var(--border); background: var(--surface); padding: 0.875rem 1rem; }
.group-policy-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 1rem; }
.group-policy-eyebrow { margin: 0; color: var(--accent); font-size: 0.6875rem; font-weight: 650; letter-spacing: 0.05em; text-transform: uppercase; }
.group-policy-header h2 { margin: 0.125rem 0 0; font-size: 1rem; }
.group-policy-icon { display: grid; place-items: center; width: 1.75rem; height: 1.75rem; border: 0; border-radius: 999px; background: transparent; color: var(--fg-muted); cursor: pointer; }
.group-policy-form { display: grid; gap: 0.75rem; }
.group-policy-field { display: grid; gap: 0.3125rem; color: var(--fg-muted); font-size: 0.75rem; }
.group-policy-field textarea, .group-policy-field select { width: 100%; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--bg); color: var(--fg); padding: 0.375rem 0.5rem; font: inherit; font-size: 0.8125rem; }
.group-policy-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0.625rem; }
.group-policy-roundtable { display: flex; align-items: flex-start; justify-content: space-between; gap: 0.75rem; border: 1px solid var(--border); border-radius: 0.625rem; padding: 0.5rem 0.625rem; }
.group-policy-toggle { display: flex; align-items: flex-start; gap: 0.5rem; font-size: 0.8125rem; }
.group-policy-toggle span { display: grid; gap: 0.1875rem; }
.group-policy-toggle small { color: var(--fg-muted); font-size: 0.6875rem; line-height: 1.35; }
.group-policy-roundtable .group-policy-field { width: 6rem; }
.group-policy-error { margin: 0; color: var(--danger); font-size: 0.75rem; }
.group-policy-notice { margin: 0; color: var(--fg-muted); font-size: 0.75rem; }
.group-policy-save { justify-self: start; min-height: 2rem; border: 1px solid var(--accent); border-radius: 0.5rem; background: var(--accent); color: #fff; padding: 0 0.875rem; font: inherit; font-size: 0.75rem; cursor: pointer; }
.group-policy-save:disabled { opacity: 0.55; cursor: default; }
@media (max-width: 600px) { .group-policy-grid { grid-template-columns: 1fr; } .group-policy-roundtable { flex-direction: column; } }
</style>
