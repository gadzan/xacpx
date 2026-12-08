<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Bot, FolderPlus, Power, Trash2, X } from "lucide-vue-next";
import type { Thread, ThreadEvent } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, ThreadScope } from "../thread/store";
import { extractEffortOptions } from "../thread/capabilities";
import { threadSettings, rememberThreadAvatar, type BotAvatarState } from "../lib/bot-avatar-state";
import type { BotAvatarConfig } from "../lib/bot-avatar/types";
import { avatarForThread } from "../lib/bot-avatar-state";
import {
  allocateBotWorkspace,
  botDisabled,
  botStarterPrompts,
  setBotDisabled,
  updateBot,
} from "../lib/bot-group-api";
import BotAvatarEditor from "./BotAvatarEditor.vue";
import AgentPicker from "./AgentPicker.vue";
import ModelPicker from "./ModelPicker.vue";

const props = defineProps<{
  scope: ThreadScope;
  store: ThreadEngine;
  thread: Thread;
  events?: ThreadEvent[];
  locale?: string;
}>();
const emit = defineEmits<{
  close: [];
  saved: [thread: Thread];
  remove: [];
  "disabled-changed": [disabled: boolean];
}>();

const { t, locale: i18nLocale } = useI18n();
const name = ref("");
const persona = ref("");
const instructions = ref("");
const starterText = ref("");
const avatar = ref<BotAvatarConfig | undefined>();
const agent = ref("");
const model = ref("");
const effort = ref("");
const avatarPreviewState = ref<BotAvatarState>("idle");
const busy = ref(false);
const loadingRuntime = ref(false);
const refreshingModels = ref(false);
const error = ref("");
const notice = ref("");
const workspaceLabel = ref("");
const dedicatedWorkspace = ref(false);
let syncingDraft = false;
let epoch = 0;
let disposed = false;

const disabled = computed(() => botDisabled(props.thread, props.events ?? []));
const models = computed(() => props.store.modelsFor(props.scope));
const modelsLoading = computed(() => props.store.data.runtimes[props.store.executionInstanceIdFor(props.scope)]?.modelsLoading ?? false);
const agents = computed(() => props.store.remoteAgentsFor(props.store.executionInstanceIdFor(props.scope)));
const agentOptions = computed(() => agents.value.map((entry) => ({
  ...entry,
  name: entry.name,
  driver: entry.driver,
})));
const efforts = computed(() => extractEffortOptions(props.store.capabilitiesFor(props.scope)?.efforts));
const existingPrompts = computed(() => botStarterPrompts(props.thread, props.events ?? []));

function syncDraft(): void {
  syncingDraft = true;
  const settings = threadSettings(props.thread, props.events ?? []);
  name.value = props.thread.title ?? "";
  persona.value = typeof settings.persona === "string" ? settings.persona : "";
  instructions.value = typeof settings.instructions === "string" ? settings.instructions : "";
  const prompts = existingPrompts.value;
  starterText.value = prompts.map((entry) => entry.prompt).join("\n");
  avatar.value = avatarForThread(props.thread, props.events ?? []);
  avatarPreviewState.value = "idle";
  agent.value = props.thread.switchTarget?.agent ?? props.thread.executionDriver ?? "";
  model.value = props.thread.switchTarget?.model ?? "";
  effort.value = props.thread.switchTarget?.effort ?? "";
  workspaceLabel.value = props.store.workspacesFor(props.scope).find((entry) => entry.id === props.thread.workspaceId)?.name
    ?? props.thread.workspaceId
    ?? "";
  const botWorkspace = typeof settings.botWorkspace === "object" && settings.botWorkspace !== null
    ? settings.botWorkspace as Record<string, unknown>
    : undefined;
  if (typeof botWorkspace?.name === "string" && botWorkspace.name) workspaceLabel.value = botWorkspace.name;
  else if (typeof botWorkspace?.path === "string" && botWorkspace.path) workspaceLabel.value = botWorkspace.path;
  dedicatedWorkspace.value = botWorkspace?.managed === true
    || settings.dedicatedWorkspace === true
    || (typeof settings.workspace === "object" && settings.workspace !== null
      && (settings.workspace as { managed?: unknown }).managed === true);
  error.value = "";
  notice.value = "";
  syncingDraft = false;
}

async function loadRuntime(): Promise<void> {
  const current = ++epoch;
  loadingRuntime.value = true;
  try {
    await props.store.loadRemoteAgents(props.store.executionInstanceIdFor(props.scope)).catch(() => []);
    if (!agent.value || !props.thread.workspaceId) return;
    await Promise.allSettled([
      props.store.loadModels(props.scope, { agent: agent.value, workspace: props.thread.workspaceId }),
      props.store.loadCapabilities(props.scope, { agent: agent.value, workspace: props.thread.workspaceId }),
    ]);
  } finally {
    if (current === epoch && !disposed) loadingRuntime.value = false;
  }
}

/** Live re-probe for this Bot's current agent + workspace, keeping what is
 *  already on screen while it runs. */
async function refreshModels(): Promise<void> {
  if (!agent.value || !props.thread.workspaceId) return;
  refreshingModels.value = true;
  error.value = "";
  const workspace = props.thread.workspaceId;
  try {
    await Promise.all([
      props.store.loadModels(props.scope, { agent: agent.value, workspace, refresh: true }),
      props.store.loadCapabilities(props.scope, { agent: agent.value, workspace, refresh: true }),
    ]);
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    refreshingModels.value = false;
  }
}

onMounted(() => {
  syncDraft();
  void loadRuntime();
});
onBeforeUnmount(() => {
  disposed = true;
  epoch += 1;
});
watch(() => [props.scope.instanceId, props.scope.threadId], () => {
  syncDraft();
  void loadRuntime();
});
watch(agent, (next, previous) => {
  if (syncingDraft || !next || next === previous) return;
  model.value = "";
  effort.value = "";
  void props.store.loadModels(props.scope, { agent: next, workspace: props.thread.workspaceId })
    .catch(() => []);
  void props.store.loadCapabilities(props.scope, { agent: next, workspace: props.thread.workspaceId })
    .catch(() => undefined);
}, { flush: "sync" });

async function syncSwitchTarget(thread: Thread): Promise<Thread> {
  const currentAgent = thread.switchTarget?.agent ?? thread.executionDriver;
  const nextAgent = agent.value || currentAgent || "";
  if (!nextAgent) return thread;
  const changed = nextAgent !== currentAgent
    || (model.value || undefined) !== thread.switchTarget?.model
    || (effort.value || undefined) !== thread.switchTarget?.effort;
  if (!changed) return thread;
  const executionInstanceId = thread.switchTarget?.executionInstanceId ?? thread.executionInstanceId;
  return props.store.switchSet(props.scope, {
    agent: nextAgent,
    ...(model.value ? { model: model.value } : {}),
    ...(effort.value ? { effort: effort.value } : {}),
    ...(executionInstanceId ? { executionInstanceId } : {}),
  }, thread.revision);
}

async function save(): Promise<void> {
  const title = name.value.trim();
  if (!title) {
    error.value = t("bot.validation.nameRequired");
    return;
  }
  busy.value = true;
  error.value = "";
  notice.value = "";
  const starterPrompts = starterText.value.split("\n").map((line) => line.trim()).filter(Boolean).slice(0, 6);
  const patch = {
    instanceId: props.scope.instanceId,
    threadId: props.scope.threadId,
    name: title,
    avatar: avatar.value ? { ...avatar.value } : null,
    persona: persona.value,
    instructions: instructions.value,
    agent: agent.value || undefined,
    model: model.value || undefined,
    effort: effort.value || undefined,
    starterPrompts,
  };
  try {
    const result = await updateBot(props.store, patch);
    if (!result.ok && !result.unavailable) throw new Error(result.message);
    let thread: Thread;
    if (!result.ok) {
      // Core fallback: settings merge on the Thread, then the documented
      // switch RPC for the next turn's agent/model/effort.
      const updated = await props.store.updateThread(props.scope, {
        title,
        settings: {
          persona: persona.value,
          instructions: instructions.value,
          avatar: avatar.value ? { ...avatar.value } : null,
          starterPrompts: starterPrompts.map((prompt) => ({ prompt })),
        },
      });
      thread = await syncSwitchTarget(updated);
    } else {
      // The lifecycle plugin writes the Bot profile, but the Thread's
      // switchTarget still decides which agent/model the next turn runs.
      thread = await syncSwitchTarget(await props.store.loadThread(props.scope));
    }
    rememberThreadAvatar(thread.id, avatar.value, thread.revision);
    emit("saved", thread);
    if (!result.ok) notice.value = t("bot.fields.coreFallbackNotice");
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    busy.value = false;
  }
}

async function toggleDisabled(): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  notice.value = "";
  const next = !disabled.value;
  try {
    const result = await setBotDisabled(props.store, {
      instanceId: props.scope.instanceId,
      threadId: props.scope.threadId,
      disabled: next,
    });
    if (!result.ok && !result.unavailable) throw new Error(result.message);
    if (!result.ok) {
      await props.store.updateThread(props.scope, { settings: { botDisabled: next, disabled: next } });
    }
    await props.store.loadThread(props.scope);
    emit("disabled-changed", next);
    notice.value = next ? t("bot.lifecycle.disabled", { name: name.value }) : t("bot.lifecycle.enabled", { name: name.value });
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    busy.value = false;
  }
}

async function allocateWorkspace(): Promise<void> {
  if (busy.value || dedicatedWorkspace.value) return;
  busy.value = true;
  error.value = "";
  try {
    const result = await allocateBotWorkspace(props.store, {
      instanceId: props.scope.instanceId,
      threadId: props.scope.threadId,
    });
    if (!result.ok) throw new Error(result.unavailable ? t("bot.fields.workspacePluginRequired") : result.message);
    workspaceLabel.value = result.data.workspace.name ?? result.data.workspace.cwd ?? result.data.workspace.workspaceId ?? result.data.workspace.id ?? "";
    dedicatedWorkspace.value = true;
    notice.value = t("bot.fields.workspaceCreated");
    await props.store.loadThread(props.scope);
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <aside class="bot-edit-panel" data-test="thread-persona-panel">
    <header class="bot-edit-header">
      <div>
        <p class="bot-edit-eyebrow">{{ t('bot.groups.identity') }}</p>
        <h2>{{ t('bot.dialog.editTitle') }}</h2>
      </div>
      <button type="button" class="bot-edit-icon" data-test="bot-edit-close" :aria-label="t('common.close')" @click="emit('close')"><X :size="16" /></button>
    </header>

    <p v-if="disabled" class="bot-edit-banner" data-test="bot-edit-disabled-banner">{{ t('bot.prompt.botDisabledWarning') }}</p>

    <form class="bot-edit-form" @submit.prevent="save">
      <section class="bot-edit-section">
        <h3>{{ t('bot.groups.identity') }}</h3>
        <label class="bot-edit-field">
          <span>{{ t('bot.fields.name') }}</span>
          <input v-model="name" data-test="bot-edit-name" maxlength="500" :placeholder="t('bot.fields.namePlaceholder')" />
        </label>
        <label class="bot-edit-field">
          <span>{{ t('bot.fields.role') }}</span>
          <input v-model="persona" data-test="bot-edit-persona" :placeholder="t('bot.fields.rolePlaceholder')" />
        </label>
        <div class="bot-edit-field" data-test="bot-edit-avatar">
          <span>{{ t('bot.avatar.appearanceTitle') }}</span>
          <BotAvatarEditor
            v-model="avatar"
            :driver="store.driverFor(scope)"
            :name="name || thread.title"
            :preview-state="avatarPreviewState"
            @update:preview-state="avatarPreviewState = $event"
          />
        </div>
      </section>

      <section class="bot-edit-section">
        <h3>{{ t('bot.groups.knows') }}</h3>
        <label class="bot-edit-field">
          <span>{{ t('bot.fields.instructions') }}</span>
          <textarea v-model="instructions" data-test="bot-edit-instructions" rows="4" :placeholder="t('bot.fields.instructionsPlaceholder')" />
          <small>{{ t('bot.fields.instructionsHint') }}</small>
        </label>
      </section>

      <section class="bot-edit-section">
        <h3>{{ t('bot.starters.title') }}</h3>
        <label class="bot-edit-field">
          <span>{{ t('bot.starters.hint') }}</span>
          <textarea v-model="starterText" data-test="bot-edit-starters" rows="3" :placeholder="t('bot.starters.placeholder')" />
        </label>
      </section>

      <section class="bot-edit-section">
        <h3>{{ t('bot.groups.does') }}</h3>
        <div class="bot-edit-field">
          <span>{{ t('bot.fields.agent') }}</span>
          <AgentPicker
            v-model="agent"
            :agents="agentOptions"
            :loading="loadingRuntime"
            data-test="bot-edit-agent"
            :locale="locale ?? i18nLocale"
          />
        </div>
        <div class="bot-edit-field-grid">
          <div class="bot-edit-field">
            <span>{{ t('bot.fields.model') }}</span>
            <ModelPicker
              v-model="model"
              :models="models"
              :loading="modelsLoading"
              :refreshing="refreshingModels"
              :disabled="!agent"
              data-test="bot-edit-model"
              :locale="locale ?? i18nLocale"
              @refresh="refreshModels"
            />
          </div>
          <label v-if="efforts.length" class="bot-edit-field">
            <span>{{ t('bot.fields.effort') }}</span>
            <select v-model="effort" data-test="bot-edit-effort">
              <option value="">{{ t('bot.fields.effortDefault') }}</option>
              <option v-for="value in efforts" :key="value" :value="value">{{ value }}</option>
            </select>
          </label>
        </div>
        <div class="bot-edit-workspace" data-test="bot-edit-workspace">
          <span>{{ t('bot.fields.workspace') }}</span>
          <strong>{{ workspaceLabel || t('bot.fields.workspaceMissing') }}</strong>
          <button v-if="!dedicatedWorkspace" type="button" class="bot-edit-secondary" :disabled="busy" @click="allocateWorkspace">
            <FolderPlus :size="14" />{{ t('bot.fields.dedicatedWorkspace') }}
          </button>
        </div>
        <p class="bot-edit-hint">{{ t('bot.fields.dedicatedWorkspaceHint') }}</p>
      </section>

      <p v-if="error" class="bot-edit-error" role="alert" data-test="bot-edit-error">{{ error }}</p>
      <p v-if="notice" class="bot-edit-notice" data-test="bot-edit-notice">{{ notice }}</p>

      <footer class="bot-edit-actions">
        <button type="submit" class="bot-edit-primary" data-test="bot-edit-save" :disabled="busy || !name.trim()">
          {{ busy ? t('common.loading') : t('common.save') }}
        </button>
        <button type="button" class="bot-edit-secondary" data-test="bot-edit-disable" :disabled="busy" @click="toggleDisabled">
          <Power :size="14" />{{ disabled ? t('bot.actions.enable') : t('bot.actions.disable') }}
        </button>
        <button type="button" class="bot-edit-danger" data-test="bot-edit-remove" :disabled="busy" @click="emit('remove')">
          <Trash2 :size="14" />{{ t('bot.actions.delete') }}
        </button>
      </footer>
    </form>
  </aside>
</template>

<style scoped>
.bot-edit-panel {
  display: flex;
  flex-direction: column;
  gap: 0.875rem;
  max-height: min(70vh, 44rem);
  overflow: auto;
  border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--surface) 74%, var(--bg));
  padding: 0.875rem 1rem 1rem;
}
.bot-edit-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 1rem; }
.bot-edit-header h2 { margin: 0.125rem 0 0; font-size: 1rem; }
.bot-edit-eyebrow { margin: 0; color: var(--accent); font-size: 0.6875rem; font-weight: 650; letter-spacing: 0.055em; text-transform: uppercase; }
.bot-edit-icon { display: grid; place-items: center; width: 1.75rem; height: 1.75rem; border: 0; border-radius: 999px; background: transparent; color: var(--fg-muted); cursor: pointer; }
.bot-edit-icon:hover { background: color-mix(in srgb, var(--fg) 7%, transparent); color: var(--fg); }
.bot-edit-banner { margin: 0; border: 1px solid color-mix(in srgb, var(--warning, #b7791f) 35%, var(--border)); border-radius: 0.625rem; background: color-mix(in srgb, var(--warning, #b7791f) 9%, transparent); padding: 0.5rem 0.625rem; font-size: 0.75rem; }
.bot-edit-form { display: grid; gap: 0.875rem; }
.bot-edit-section { display: grid; gap: 0.625rem; }
.bot-edit-section h3 { margin: 0; color: var(--fg-muted); font-size: 0.6875rem; font-weight: 650; letter-spacing: 0.05em; text-transform: uppercase; }
.bot-edit-field { display: grid; gap: 0.3125rem; min-width: 0; color: var(--fg-muted); font-size: 0.75rem; }
.bot-edit-field-grid { display: grid; grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr); gap: 0.625rem; }
.bot-edit-field input, .bot-edit-field textarea, .bot-edit-field select {
  width: 100%; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--bg); color: var(--fg);
  padding: 0.4375rem 0.5625rem; font: inherit; font-size: 0.8125rem;
}
.bot-edit-field small { color: var(--fg-subtle); font-size: 0.6875rem; }
.bot-edit-workspace { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; color: var(--fg-muted); font-size: 0.75rem; }
.bot-edit-workspace strong { color: var(--fg); font-weight: 550; overflow-wrap: anywhere; }
.bot-edit-hint { margin: 0; color: var(--fg-subtle); font-size: 0.6875rem; }
.bot-edit-actions { display: flex; flex-wrap: wrap; gap: 0.5rem; padding-top: 0.125rem; }
.bot-edit-actions button { display: inline-flex; align-items: center; gap: 0.3125rem; min-height: 2rem; border-radius: 0.5rem; padding: 0 0.75rem; font: inherit; font-size: 0.75rem; cursor: pointer; }
.bot-edit-primary { border: 1px solid var(--accent); background: var(--accent); color: var(--accent-fg, #fff); }
.bot-edit-primary:disabled { opacity: 0.55; cursor: default; }
.bot-edit-secondary { border: 1px solid var(--border); background: var(--bg); color: var(--fg); }
.bot-edit-secondary:hover { border-color: var(--accent); }
.bot-edit-danger { margin-left: auto; border: 1px solid transparent; background: transparent; color: var(--danger); }
.bot-edit-danger:hover { border-color: color-mix(in srgb, var(--danger) 35%, transparent); background: color-mix(in srgb, var(--danger) 7%, transparent); }
.bot-edit-error { margin: 0; border-radius: 0.5rem; background: color-mix(in srgb, var(--danger) 9%, transparent); padding: 0.5rem 0.625rem; color: var(--danger); font-size: 0.75rem; }
.bot-edit-notice { margin: 0; color: var(--fg-muted); font-size: 0.75rem; }
@media (max-width: 600px) {
  .bot-edit-field-grid { grid-template-columns: 1fr; }
  .bot-edit-danger { margin-left: 0; }
}
</style>
