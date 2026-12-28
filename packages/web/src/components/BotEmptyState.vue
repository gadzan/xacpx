<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ArrowUpRight, LoaderCircle, Sparkles } from "lucide-vue-next";
import type { Thread, ThreadEvent } from "@ganglion/xacpx-relay-protocol";
import { scopeKey, type ThreadEngine, type ThreadScope } from "../thread/store";
import { avatarForThread, threadSettings } from "../lib/bot-avatar-state";
import { botStarterPrompts } from "../lib/bot-group-api";
import AgentIcon from "./AgentIcon.vue";
import BotAvatar from "./BotAvatar.vue";
import BotAvatarQuickView from "./BotAvatarQuickView.vue";
import PluginSlot from "../thread/PluginSlot.vue";

const props = defineProps<{
  scope: ThreadScope;
  store: ThreadEngine;
  thread: Thread;
  events?: ThreadEvent[];
  disabled?: boolean;
  locale?: string;
}>();
const emit = defineEmits<{ starter: [text: string] }>();
const { t, locale: i18nLocale } = useI18n();
const locale = computed(() => props.locale ?? i18nLocale.value);

const LOCK_MS = 2000;
const quickOpen = ref(false);
const lockedUntilTimer = ref<ReturnType<typeof setTimeout> | null>(null);
const sendingPrompt = ref<string | null>(null);
const threadIdentity = computed(() => `${scopeKey(props.scope)}\u0000${props.thread.id}`);

const settings = computed(() => threadSettings(props.thread, props.events ?? []));
const title = computed(() => props.thread.title || t("bot.dialog.createTitle"));
const avatar = computed(() => avatarForThread(props.thread, props.events ?? []));
const description = computed(() => typeof settings.value.persona === "string" ? settings.value.persona.trim() : "");
const agent = computed(() => props.thread.switchTarget?.agent ?? props.thread.executionDriver ?? "");
const modelId = computed(() => props.thread.switchTarget?.model ?? "");
const model = computed(() => {
  if (!modelId.value) return "";
  return props.store.modelsFor(props.scope).find((entry) => entry.modelId === modelId.value)?.name?.trim() || modelId.value;
});
const effort = computed(() => props.thread.switchTarget?.effort ?? "");
const calling = computed(() => Boolean(sendingPrompt.value));
const runtimeLabel = computed(() => locale.value.startsWith("zh") ? "运行环境" : "Runtime");
const busyLabel = computed(() => locale.value.startsWith("zh") ? "发送中…" : "Sending…");
const starterDisabled = computed(() => Boolean(props.disabled) || calling.value);
const starters = computed(() => {
  const configured = botStarterPrompts(props.thread, props.events ?? []);
  if (configured.length) return configured;
  return [
    { title: t("bot.starters.introduce"), prompt: t("bot.starters.introducePrompt", { name: title.value }) },
    { title: t("bot.starters.plan"), prompt: t("bot.starters.planPrompt") },
    { title: t("bot.starters.review"), prompt: t("bot.starters.reviewPrompt") },
  ];
});
const overrideContext = computed(() => ({
  scope: props.scope,
  store: props.store,
  thread: props.thread,
  disabled: props.disabled ?? false,
  locked: starterDisabled.value,
  title: title.value,
  description: description.value,
  starters: starters.value,
  start: (prompt: string) => choose(prompt),
}));
const overrideContextKey = computed(() => JSON.stringify({
  scope: props.scope,
  revision: props.thread.revision,
  disabled: props.disabled ?? false,
  locked: starterDisabled.value,
  title: title.value,
  description: description.value,
  starters: starters.value.map((starter) => starter.prompt),
}));

function choose(prompt: string): void {
  if (starterDisabled.value) return;
  sendingPrompt.value = prompt;
  if (lockedUntilTimer.value !== null) clearTimeout(lockedUntilTimer.value);
  lockedUntilTimer.value = setTimeout(() => {
    lockedUntilTimer.value = null;
    sendingPrompt.value = null;
  }, LOCK_MS);
  emit("starter", prompt);
}

function clearLock(): void {
  if (lockedUntilTimer.value !== null) {
    clearTimeout(lockedUntilTimer.value);
    lockedUntilTimer.value = null;
  }
  sendingPrompt.value = null;
}

watch(threadIdentity, () => {
  clearLock();
  quickOpen.value = false;
}, { flush: "sync" });

watch(() => props.disabled, (disabled) => {
  if (disabled) clearLock();
});

watch(
  () => starters.value.map((starter) => starter.prompt).join("\u0000"),
  () => {
    if (sendingPrompt.value && !starters.value.some((starter) => starter.prompt === sendingPrompt.value)) {
      clearLock();
    }
  },
);

onBeforeUnmount(clearLock);
</script>

<template>
  <PluginSlot name="bot.empty" replace :context="overrideContext" :context-key="overrideContextKey">
  <section class="bot-empty" data-test="bot-empty-state">
    <div class="bot-empty-hero">
      <button
        type="button"
        class="bot-empty-avatar"
        data-test="bot-empty-avatar"
        :aria-label="t('bot.avatar.quickView')"
        :title="t('bot.avatar.quickView')"
        @click="quickOpen = true"
      >
        <BotAvatar :avatar="avatar" :driver="thread.executionDriver" :name="title" :size="76" state="idle" />
      </button>
      <div class="bot-empty-intro">
        <div class="bot-empty-name-row">
          <h2 data-test="bot-empty-title">{{ title }}</h2>
          <span class="bot-empty-status" :class="{ 'is-disabled': disabled }" data-test="bot-empty-status">
            {{ disabled ? t("bot.status.disabled") : t("bot.status.enabled") }}
          </span>
        </div>
        <p v-if="description" class="bot-empty-description">{{ description }}</p>
        <div v-if="agent || model || effort" class="bot-empty-runtime" :aria-label="runtimeLabel">
          <span v-if="agent" class="bot-empty-chip" data-test="bot-empty-engine">
            <AgentIcon :driver="agent" :size="13" />
            <span>{{ agent }}</span>
          </span>
          <span v-if="model" class="bot-empty-chip" data-test="bot-empty-model">
            <strong>{{ t("bot.fields.model") }}</strong>
            <span>{{ model }}</span>
          </span>
          <span v-if="effort" class="bot-empty-chip" data-test="bot-empty-effort">
            <strong>{{ t("bot.fields.effort") }}</strong>
            <span>{{ effort }}</span>
          </span>
        </div>
        <p class="bot-empty-hint">{{ disabled ? t('bot.chat.emptyHintDisabled') : t('bot.chat.emptyHint') }}</p>
      </div>
    </div>
    <div class="bot-empty-starters" data-test="bot-starters">
      <p class="bot-empty-starters-title"><Sparkles :size="13" />{{ t('bot.starters.title') }}</p>
      <div class="bot-empty-starter-grid">
        <button
          v-for="starter in starters"
          :key="starter.prompt"
          type="button"
          class="bot-empty-starter"
          :class="{ 'is-sending': sendingPrompt === starter.prompt }"
          :data-test="`bot-starter-${starter.prompt.slice(0, 24)}`"
          :disabled="starterDisabled"
          :aria-busy="sendingPrompt === starter.prompt"
          @click="choose(starter.prompt)"
        >
          <span class="bot-empty-starter-label">{{ starter.title || starter.prompt }}</span>
          <span
            v-if="sendingPrompt === starter.prompt"
            class="bot-empty-starter-trailing"
            data-test="bot-starter-busy"
          >
            <LoaderCircle
              :size="13"
              class="bot-empty-starter-spin"
              data-test="bot-starter-loading"
              aria-hidden="true"
            />
            <span class="bot-empty-starter-busy">{{ busyLabel }}</span>
          </span>
          <ArrowUpRight v-else :size="13" />
        </button>
      </div>
    </div>
    <PluginSlot name="bot.starters" :context="{ scope, thread, starters, locked: starterDisabled }" />
  </section>
  </PluginSlot>
  <BotAvatarQuickView
    v-if="quickOpen"
    :avatar="avatar"
    :driver="thread.executionDriver"
    :name="title"
    @close="quickOpen = false"
  />
</template>

<style scoped>
.bot-empty { display: grid; gap: 1.25rem; max-width: 38rem; margin: 0 auto; padding: 1.5rem 1.25rem 0.5rem; }
.bot-empty-hero { display: flex; align-items: flex-start; gap: 1rem; border: 1px solid var(--hairline); border-radius: 1rem; background: color-mix(in srgb, var(--surface) 72%, var(--raised)); padding: 1rem 1.125rem; box-shadow: 0 0.5rem 1.5rem color-mix(in srgb, var(--bg) 16%, transparent); }
.bot-empty-avatar { display: grid; flex: none; place-items: center; border: 0; border-radius: 999px; background: transparent; padding: 0; cursor: pointer; }
.bot-empty-avatar:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
.bot-empty-intro { display: grid; gap: 0.4375rem; min-width: 0; padding-top: 0.25rem; }
.bot-empty-name-row { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; min-width: 0; }
.bot-empty-name-row h2 { margin: 0; font-size: 0.9375rem; font-weight: 650; overflow-wrap: anywhere; }
.bot-empty-status { border-radius: 999px; background: color-mix(in srgb, var(--success, #2f855a) 12%, transparent); padding: 0.125rem 0.5rem; color: var(--success, #2f855a); font-size: 0.6875rem; font-weight: 600; }
.bot-empty-status.is-disabled { background: color-mix(in srgb, var(--warning, #b7791f) 12%, transparent); color: var(--warning, #b7791f); }
.bot-empty-description { margin: 0; color: var(--fg-muted); font-size: 0.8125rem; line-height: 1.55; white-space: pre-wrap; overflow-wrap: anywhere; }
.bot-empty-runtime { display: flex; flex-wrap: wrap; gap: 0.375rem; }
.bot-empty-chip { display: inline-flex; align-items: center; gap: 0.3125rem; max-width: 100%; border: 1px solid var(--hairline); border-radius: 999px; background: var(--bg); padding: 0.1875rem 0.5rem; color: var(--fg-muted); font-size: 0.6875rem; }
.bot-empty-chip strong { color: var(--fg-subtle); font-weight: 550; }
.bot-empty-chip span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bot-empty-hint { margin: 0.125rem 0 0; color: var(--fg-subtle); font-size: 0.75rem; }
.bot-empty-starters { display: grid; gap: 0.5rem; }
.bot-empty-starters-title { display: flex; align-items: center; gap: 0.3125rem; margin: 0; color: var(--fg-muted); font-size: 0.6875rem; font-weight: 650; letter-spacing: 0.05em; text-transform: uppercase; }
.bot-empty-starter-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr)); gap: 0.5rem; }
.bot-empty-starter { display: flex; align-items: flex-start; justify-content: space-between; gap: 0.5rem; min-height: 3.5rem; border: 1px solid var(--hairline-strong); border-radius: 0.75rem; background: var(--surface); color: var(--fg); padding: 0.625rem 0.6875rem; font: inherit; font-size: 0.75rem; line-height: 1.35; text-align: left; cursor: pointer; transition: border-color 120ms ease, transform 120ms ease, background 120ms ease; }
.bot-empty-starter-label { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.bot-empty-starter:hover { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 5%, var(--surface)); transform: translateY(-1px); }
.bot-empty-starter:active { transform: translateY(0); }
.bot-empty-starter:disabled { opacity: 0.55; cursor: default; transform: none; }
.bot-empty-starter.is-sending { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 6%, var(--surface)); }
.bot-empty-starter.is-sending:disabled { opacity: 1; }
.bot-empty-starter-trailing { display: inline-flex; flex: 0 0 auto; align-items: center; gap: 0.25rem; }
.bot-empty-starter-busy { color: var(--accent); font-size: 0.625rem; font-weight: 650; white-space: nowrap; }
.bot-empty-starter-spin { animation: bot-empty-spin 0.9s linear infinite; }
@keyframes bot-empty-spin { to { transform: rotate(360deg); } }
@media (max-width: 600px) {
  .bot-empty { padding: 1rem 0.75rem 0.25rem; }
  .bot-empty-hero { gap: 0.75rem; padding: 0.875rem; }
  .bot-empty-hero :deep(.bot-avatar) { width: 58px !important; height: 58px !important; }
  .bot-empty-name-row h2 { font-size: 0.875rem; }
  .bot-empty-starter-grid { grid-template-columns: 1fr; }
  .bot-empty-starter { min-height: 3rem; }
}
@media (prefers-reduced-motion: reduce) {
  .bot-empty-starter { transition: none; }
  .bot-empty-starter-spin { animation: none; }
}
</style>
