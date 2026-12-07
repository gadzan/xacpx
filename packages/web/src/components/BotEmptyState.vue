<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { ArrowUpRight, Sparkles } from "lucide-vue-next";
import type { Thread, ThreadEvent } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, ThreadScope } from "../thread/store";
import { avatarForThread, threadSettings } from "../lib/bot-avatar-state";
import { botStarterPrompts } from "../lib/bot-group-api";
import BotAvatar from "./BotAvatar.vue";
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
const { t } = useI18n();

const settings = computed(() => threadSettings(props.thread, props.events ?? []));
const title = computed(() => props.thread.title || t("bot.dialog.createTitle"));
const avatar = computed(() => avatarForThread(props.thread, props.events ?? []));
const description = computed(() => typeof settings.value.persona === "string" ? settings.value.persona : "");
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
  title: title.value,
  description: description.value,
  starters: starters.value,
  start: (prompt: string) => emit("starter", prompt),
}));
const overrideContextKey = computed(() => JSON.stringify({
  scope: props.scope,
  revision: props.thread.revision,
  disabled: props.disabled ?? false,
  title: title.value,
  description: description.value,
  starters: starters.value.map((starter) => starter.prompt),
}));
</script>

<template>
  <PluginSlot name="bot.empty" replace :context="overrideContext" :context-key="overrideContextKey">
  <section class="bot-empty" data-test="bot-empty-state">
    <div class="bot-empty-hero">
      <BotAvatar :avatar="avatar" :driver="thread.executionDriver" :name="title" :size="52" state="idle" />
      <div>
        <h2 data-test="bot-empty-title">{{ title }}</h2>
        <p v-if="description" class="bot-empty-description">{{ description }}</p>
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
          :data-test="`bot-starter-${starter.prompt.slice(0, 24)}`"
          :disabled="disabled"
          @click="emit('starter', starter.prompt)"
        >
          <span>{{ starter.title || starter.prompt }}</span>
          <ArrowUpRight :size="13" />
        </button>
      </div>
    </div>
    <PluginSlot name="bot.starters" :context="{ scope, thread, starters }" />
  </section>
  </PluginSlot>
</template>

<style scoped>
.bot-empty { display: grid; gap: 1.25rem; max-width: 36rem; margin: 0 auto; padding: 1.5rem 1.25rem 0.5rem; }
.bot-empty-hero { display: flex; align-items: flex-start; gap: 0.875rem; }
.bot-empty-hero h2 { margin: 0.125rem 0 0; font-size: 1.125rem; font-weight: 650; }
.bot-empty-description { margin: 0.25rem 0 0; color: var(--fg-muted); font-size: 0.8125rem; line-height: 1.45; }
.bot-empty-hint { margin: 0.3125rem 0 0; color: var(--fg-subtle); font-size: 0.75rem; }
.bot-empty-starters { display: grid; gap: 0.5rem; }
.bot-empty-starters-title { display: flex; align-items: center; gap: 0.3125rem; margin: 0; color: var(--fg-muted); font-size: 0.6875rem; font-weight: 650; letter-spacing: 0.05em; text-transform: uppercase; }
.bot-empty-starter-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0.5rem; }
.bot-empty-starter { display: flex; align-items: flex-start; justify-content: space-between; gap: 0.5rem; min-height: 3.5rem; border: 1px solid var(--border); border-radius: 0.75rem; background: var(--surface); color: var(--fg); padding: 0.625rem 0.6875rem; font: inherit; font-size: 0.75rem; line-height: 1.35; text-align: left; cursor: pointer; transition: border-color 120ms ease, transform 120ms ease, background 120ms ease; }
.bot-empty-starter span { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.bot-empty-starter:hover { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 5%, var(--surface)); transform: translateY(-1px); }
.bot-empty-starter:active { transform: translateY(0); }
.bot-empty-starter:disabled { opacity: 0.5; cursor: default; transform: none; }
@media (max-width: 600px) { .bot-empty { padding: 1rem 0.75rem 0.25rem; } .bot-empty-starter-grid { grid-template-columns: 1fr; } .bot-empty-starter { min-height: auto; } }
@media (prefers-reduced-motion: reduce) { .bot-empty-starter { transition: none; } }
</style>
