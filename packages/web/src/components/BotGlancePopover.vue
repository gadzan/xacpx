<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { ChevronDown, Cpu, FileText, FolderGit2, GitPullRequest, LayoutGrid, MessageSquare, Monitor, Plus, Settings2, X } from "lucide-vue-next";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, ThreadScope } from "../thread/store";
import type { BotAvatarConfig } from "../lib/bot-avatar/types";
import { avatarForThread } from "../lib/bot-avatar-state";
import { resolveThreadLocale } from "../thread/text";
import { createTopic as createTopicRpc, listTopics, pluginApiUnavailable, type TopicSummary } from "../lib/topic-worktree-trace-api";
import { glanceEnvironment, glanceOutputs, type GlanceOutput } from "./bot-glance";
import AgentIcon from "./AgentIcon.vue";
import BotAvatar from "./BotAvatar.vue";

const props = defineProps<{
  scope: ThreadScope;
  store: ThreadEngine;
  thread: Thread;
  avatar?: BotAvatarConfig;
  driver?: string | null;
  botDisabled?: boolean;
  locale?: string;
}>();
const emit = defineEmits<{
  open: [scope: ThreadScope];
  persona: [];
  topic: [];
}>();

const MESSAGES = {
  en: {
    open: "Bot overview",
    label: "Overview",
    title: "Bot overview",
    close: "Close",
    settings: "Open settings",
    enabled: "Enabled",
    disabled: "Disabled",
    live: "Running",
    environment: "Runtime",
    machine: "Computer",
    engine: "Agent",
    model: "Model",
    effort: "Effort",
    workspace: "Workspace",
    dedicated: "Private workspace",
    shared: "Public workspace",
    noModel: "Default model",
    topics: "Topics",
    newTopic: "New topic",
    topicsEmpty: "No topics yet.",
    topicsUnavailable: "Topics need the topic plugin.",
    topicsLoading: "Loading topics…",
    showMore: "Show more",
    showLess: "Show less",
    outputs: "Recent outputs",
  },
  zh: {
    open: "伙伴速览",
    label: "概览",
    title: "伙伴速览",
    close: "关闭",
    settings: "打开设置",
    enabled: "已启用",
    disabled: "已停用",
    live: "运行中",
    environment: "运行环境",
    machine: "执行机器",
    engine: "引擎",
    model: "模型",
    effort: "推理档位",
    workspace: "工作区",
    dedicated: "专属私有工作区",
    shared: "公共工作区",
    noModel: "默认模型",
    topics: "关联子话题",
    newTopic: "新建子话题",
    topicsEmpty: "还没有子话题。",
    topicsUnavailable: "子话题需要话题插件。",
    topicsLoading: "正在读取子话题…",
    showMore: "显示更多",
    showLess: "收起",
    outputs: "近期产出",
  },
} as const;
type TextKey = keyof (typeof MESSAGES)["en"];

const trigger = ref<HTMLElement | null>(null);
const panel = ref<HTMLElement | null>(null);
const open = ref(false);
const topics = ref<TopicSummary[]>([]);
const topicsLoading = ref(false);
const topicsUnavailable = ref(false);
const topicsError = ref("");
const showAllTopics = ref(false);
const showAllOutputs = ref(false);
const panelStyle = reactive({ top: "0px", left: "0px", width: "360px", maxHeight: "calc(100dvh - 24px)" });
const locale = computed(() => resolveThreadLocale(props.locale));
const text = (key: TextKey) => MESSAGES[locale.value][key];
const events = computed(() => props.store.pane(props.scope)?.events ?? []);
const environment = computed(() => glanceEnvironment(props.thread, events.value, props.store, props.scope));
const outputs = computed(() => glanceOutputs(events.value));
const visibleTopics = computed(() => showAllTopics.value ? topics.value : topics.value.slice(0, 5));
const visibleOutputs = computed(() => showAllOutputs.value ? outputs.value : outputs.value.slice(0, 3));
const avatar = computed(() => props.avatar ?? avatarForThread(props.thread, events.value));

let topicsEpoch = 0;

async function loadTopics(): Promise<void> {
  const epoch = ++topicsEpoch;
  const account = props.store.accountEpoch();
  topics.value = [];
  topicsError.value = "";
  topicsUnavailable.value = false;
  topicsLoading.value = true;
  try {
    const loaded = await listTopics(props.store, { instanceId: props.scope.instanceId, threadId: props.thread.id }, false);
    if (epoch === topicsEpoch && account === props.store.accountEpoch()) topics.value = loaded;
  } catch (cause) {
    if (epoch !== topicsEpoch || account !== props.store.accountEpoch()) return;
    if (pluginApiUnavailable(cause)) topicsUnavailable.value = true;
    else topicsError.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (epoch === topicsEpoch) topicsLoading.value = false;
  }
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(value, maximum));
}

function place(): void {
  const anchor = trigger.value;
  if (!anchor || !open.value) return;
  const rect = anchor.getBoundingClientRect();
  const margin = 12;
  const gap = 6;
  const width = Math.min(360, window.innerWidth - margin * 2);
  const natural = Math.min(panel.value?.scrollHeight ?? 460, 560);
  const below = window.innerHeight - rect.bottom - gap - margin;
  const above = rect.top - gap - margin;
  const useAbove = below < Math.min(natural, 280) && above > below;
  const maxHeight = Math.max(160, useAbove ? above : below);
  panelStyle.width = `${width}px`;
  panelStyle.left = `${clamp(rect.right - width, margin, window.innerWidth - width - margin)}px`;
  panelStyle.maxHeight = `${maxHeight}px`;
  panelStyle.top = useAbove
    ? `${Math.max(margin, rect.top - gap - Math.min(natural, maxHeight))}px`
    : `${rect.bottom + gap}px`;
}

async function show(): Promise<void> {
  open.value = true;
  showAllTopics.value = false;
  showAllOutputs.value = false;
  void props.store.loadWorkspaces(props.scope).catch(() => []);
  void loadTopics();
  await nextTick();
  place();
  panel.value?.focus();
}

function hide(returnFocus = false): void {
  if (!open.value) return;
  open.value = false;
  topicsEpoch += 1;
  if (returnFocus) trigger.value?.focus();
}

function toggle(): void {
  if (open.value) hide();
  else void show();
}

function openTopic(topic: TopicSummary): void {
  hide();
  emit("open", { instanceId: props.scope.instanceId, threadId: topic.threadId });
}

function openSettings(): void {
  hide();
  emit("persona");
}

const creatingTopic = ref(false);

async function newTopic(): Promise<void> {
  if (creatingTopic.value) return;
  creatingTopic.value = true;
  topicsError.value = "";
  const account = props.store.accountEpoch();
  const threadId = props.thread.id;
  const instanceId = props.scope.instanceId;
  try {
    const created = await createTopicRpc(props.store, { instanceId, threadId });
    if (account !== props.store.accountEpoch() || threadId !== props.thread.id) return;
    props.store.rememberThread(created, instanceId);
    hide();
    emit("open", { instanceId, threadId: created.id });
    emit("topic");
  } catch (cause) {
    if (account !== props.store.accountEpoch() || threadId !== props.thread.id) return;
    if (pluginApiUnavailable(cause)) topicsUnavailable.value = true;
    else topicsError.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    creatingTopic.value = false;
  }
}

function openLink(output: GlanceOutput): void {
  if (!output.url) return;
  window.open(output.url, "_blank", "noopener,noreferrer");
}

function closeOnOutside(event: PointerEvent): void {
  if (!open.value) return;
  const target = event.target;
  if (!(target instanceof Node)) return;
  if (trigger.value?.contains(target) || panel.value?.contains(target)) return;
  hide();
}

function onDocumentKeydown(event: KeyboardEvent): void {
  if (!open.value || event.key !== "Escape" || event.isComposing) return;
  event.preventDefault();
  event.stopPropagation();
  hide(true);
}

function onViewportChange(event?: Event): void {
  if (!open.value) return;
  if (event?.type === "scroll" && event.target instanceof Node && panel.value?.contains(event.target)) return;
  place();
}

watch(() => props.thread.id, () => hide());

onMounted(() => {
  document.addEventListener("pointerdown", closeOnOutside);
  document.addEventListener("keydown", onDocumentKeydown, true);
  window.addEventListener("resize", onViewportChange);
  window.addEventListener("scroll", onViewportChange, true);
});
onBeforeUnmount(() => {
  topicsEpoch += 1;
  document.removeEventListener("pointerdown", closeOnOutside);
  document.removeEventListener("keydown", onDocumentKeydown, true);
  window.removeEventListener("resize", onViewportChange);
  window.removeEventListener("scroll", onViewportChange, true);
});
</script>

<template>
  <div class="bot-glance" :data-test="`bot-glance-${scope.threadId}`" :class="{ 'is-open': open }">
    <button
      ref="trigger"
      type="button"
      class="bot-glance-trigger"
      data-test="bot-glance-button"
      :aria-label="text('open')"
      :title="text('open')"
      aria-haspopup="dialog"
      :aria-expanded="open"
      @click="toggle"
    >
      <LayoutGrid :size="15" aria-hidden="true" />
      <span class="bot-glance-label">{{ text("label") }}</span>
    </button>

    <Teleport to="body">
      <Transition name="bot-glance-pop">
      <section
        v-if="open"
        ref="panel"
        class="bot-glance-panel"
        data-test="bot-glance-popover"
        role="dialog"
        aria-modal="false"
        tabindex="-1"
        :aria-label="text('title')"
        :style="panelStyle"
      >
        <header class="bot-glance-head">
          <BotAvatar :avatar="avatar" :driver="driver" :name="thread.title" :size="44" static />
          <div class="bot-glance-identity">
            <strong>{{ thread.title }}</strong>
            <span class="bot-glance-status" :class="{ 'is-disabled': botDisabled }" data-test="bot-glance-status">
              {{ botDisabled ? text("disabled") : text("enabled") }}
            </span>
          </div>
          <button type="button" class="bot-glance-icon" data-test="bot-glance-settings" :aria-label="text('settings')" @click="openSettings">
            <Settings2 :size="15" aria-hidden="true" />
          </button>
          <button type="button" class="bot-glance-icon" data-test="bot-glance-close" :aria-label="text('close')" @click="hide(true)">
            <X :size="15" aria-hidden="true" />
          </button>
        </header>

        <section class="bot-glance-section" :aria-label="text('environment')">
          <h3>{{ text("environment") }}</h3>
          <div class="bot-glance-row">
            <Monitor :size="16" aria-hidden="true" />
            <span>{{ text("machine") }}</span>
            <strong data-test="bot-glance-machine">{{ environment.machineName }}</strong>
          </div>
          <div class="bot-glance-row">
            <AgentIcon v-if="environment.engine" :driver="environment.engine" :size="16" />
            <Cpu v-else :size="16" aria-hidden="true" />
            <span>{{ text("engine") }}</span>
            <strong data-test="bot-glance-engine">{{ environment.engine || "—" }}</strong>
          </div>
          <div class="bot-glance-row">
            <Cpu :size="16" aria-hidden="true" />
            <span>{{ text("model") }}</span>
            <strong data-test="bot-glance-model">{{ environment.model || text("noModel") }}</strong>
            <em v-if="environment.effort" data-test="bot-glance-effort">{{ environment.effort }}</em>
          </div>
          <div class="bot-glance-row">
            <FolderGit2 :size="16" aria-hidden="true" />
            <span>{{ text("workspace") }}</span>
            <strong data-test="bot-glance-workspace" :title="environment.workspacePath">{{ environment.workspace || "—" }}</strong>
            <em data-test="bot-glance-workspace-kind">{{ environment.dedicated ? text("dedicated") : text("shared") }}</em>
          </div>
        </section>

        <section class="bot-glance-section" :aria-label="text('topics')" data-test="bot-glance-topics">
          <h3>{{ text("topics") }}</h3>
          <p v-if="topicsLoading" class="bot-glance-note" role="status">{{ text("topicsLoading") }}</p>
          <p v-else-if="topicsUnavailable" class="bot-glance-note">{{ text("topicsUnavailable") }}</p>
          <p v-else-if="topicsError" class="bot-glance-note is-error" role="alert">{{ topicsError }}</p>
          <p v-else-if="!topics.length" class="bot-glance-note">{{ text("topicsEmpty") }}</p>
          <button
            v-for="topic in visibleTopics"
            :key="topic.threadId"
            type="button"
            class="bot-glance-row is-button"
            data-test="bot-glance-topic"
            :data-topic-id="topic.threadId"
            @click="openTopic(topic)"
          >
            <MessageSquare :size="16" aria-hidden="true" />
            <strong>{{ topic.title }}</strong>
            <em v-if="topic.pendingApprovals">{{ topic.pendingApprovals }}</em>
            <span v-else-if="topic.activeTurnCount" class="bot-glance-live" :aria-label="text('live')" />
          </button>
          <button
            v-if="topics.length > 5"
            type="button"
            class="bot-glance-fold"
            data-test="bot-glance-topics-more"
            :aria-expanded="showAllTopics"
            @click="showAllTopics = !showAllTopics"
          >
            {{ showAllTopics ? text("showLess") : text("showMore") }}
            <ChevronDown :size="13" :class="{ 'is-open': showAllTopics }" aria-hidden="true" />
          </button>
          <button v-if="!topicsUnavailable && !topicsError" type="button" class="bot-glance-row is-button is-accent" data-test="bot-glance-new-topic" :disabled="creatingTopic" @click="newTopic">
            <Plus :size="16" aria-hidden="true" />
            <strong>{{ text("newTopic") }}</strong>
          </button>
        </section>

        <section v-if="outputs.length" class="bot-glance-section" :aria-label="text('outputs')" data-test="bot-glance-outputs">
          <h3>{{ text("outputs") }}</h3>
          <button
            v-for="output in visibleOutputs"
            :key="output.key"
            type="button"
            class="bot-glance-row is-button"
            :data-test="output.kind === 'link' ? 'bot-glance-pr' : 'bot-glance-output'"
            :disabled="!output.url"
            @click="openLink(output)"
          >
            <GitPullRequest v-if="output.kind === 'link'" :size="16" aria-hidden="true" />
            <FileText v-else :size="16" aria-hidden="true" />
            <strong :title="output.detail">{{ output.label }}</strong>
          </button>
          <button
            v-if="outputs.length > 3"
            type="button"
            class="bot-glance-fold"
            data-test="bot-glance-outputs-more"
            :aria-expanded="showAllOutputs"
            @click="showAllOutputs = !showAllOutputs"
          >
            {{ showAllOutputs ? text("showLess") : text("showMore") }}
            <ChevronDown :size="13" :class="{ 'is-open': showAllOutputs }" aria-hidden="true" />
          </button>
        </section>
        </section>
      </Transition>
    </Teleport>
  </div>
</template>

<style scoped>
.bot-glance { display: inline-flex; flex: none; }
.bot-glance-trigger { display: inline-flex; align-items: center; gap: 0.375rem; min-height: 1.75rem; border: 1px solid var(--hairline); border-radius: 999px; background: transparent; color: var(--fg-muted); padding: 0 0.625rem; font: inherit; font-size: 0.75rem; font-weight: 550; white-space: nowrap; cursor: pointer; transition: background-color 120ms var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), color 120ms var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), border-color 120ms var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)); }
.bot-glance-trigger:hover, .bot-glance.is-open .bot-glance-trigger { background: var(--fill-hover); color: var(--fg); border-color: var(--hairline-strong); }
.bot-glance-trigger:active { transform: scale(0.97); }
.bot-glance-trigger:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.bot-glance-label { line-height: 1; }
.bot-glance-pop-enter-active { transition: opacity 160ms var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), transform 160ms var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)); }
.bot-glance-pop-leave-active { transition: opacity 120ms var(--ease-exit, cubic-bezier(0.4, 0, 1, 1)), transform 120ms var(--ease-exit, cubic-bezier(0.4, 0, 1, 1)); }
.bot-glance-pop-enter-from, .bot-glance-pop-leave-to { opacity: 0; transform: translateY(-4px) scale(0.96); }
.bot-glance-panel { position: fixed; z-index: 70; display: grid; gap: 0; overflow-y: auto; overscroll-behavior: contain; border: 1px solid var(--hairline-strong); border-radius: 0.9375rem; background: var(--glass-strong, var(--raised)); box-shadow: var(--shadow-float, 0 1rem 3rem color-mix(in srgb, var(--bg) 45%, transparent)); backdrop-filter: blur(18px) saturate(140%); -webkit-backdrop-filter: blur(18px) saturate(140%); color: var(--fg); outline: none; transform-origin: top right; }
.bot-glance-head { display: flex; align-items: center; gap: 0.625rem; padding: 0.875rem 0.875rem 0.75rem; border-bottom: 1px solid var(--hairline); }
.bot-glance-identity { display: grid; flex: 1 1 auto; gap: 0.1875rem; min-width: 0; }
.bot-glance-identity strong { overflow: hidden; font-size: 0.9375rem; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
.bot-glance-status { justify-self: start; border-radius: 999px; background: color-mix(in srgb, var(--success, #2f855a) 12%, transparent); padding: 0.0625rem 0.4375rem; color: var(--success, #2f855a); font-size: 0.625rem; font-weight: 600; }
.bot-glance-status.is-disabled { background: color-mix(in srgb, var(--warning, #b7791f) 12%, transparent); color: var(--warning, #b7791f); }
.bot-glance-icon { display: grid; flex: none; place-items: center; width: 2.75rem; height: 2.75rem; border: 0; border-radius: 999px; background: transparent; color: var(--fg-muted); cursor: pointer; }
.bot-glance-icon:hover { background: var(--fill-hover); color: var(--fg); }
.bot-glance-icon:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.bot-glance-section { display: grid; gap: 0.125rem; border-bottom: 1px solid var(--hairline); padding: 0.5625rem 0.5rem; }
.bot-glance-section:last-child { border-bottom: 0; }
.bot-glance-section > h3 { margin: 0; padding: 0 0.375rem 0.25rem; color: var(--fg-subtle); font-size: 0.6875rem; font-weight: 600; letter-spacing: 0.03em; text-transform: uppercase; }
.bot-glance-row { display: flex; align-items: center; gap: 0.5rem; min-height: 2.25rem; border: 0; border-radius: 0.5625rem; background: transparent; padding: 0.28125rem 0.375rem; color: var(--fg-muted); text-align: left; }
.bot-glance-row > svg, .bot-glance-row > span:first-child { flex: none; }
.bot-glance-row span { flex: none; font-size: 0.75rem; }
.bot-glance-row strong { min-width: 0; flex: 1; overflow: hidden; color: var(--fg); font-size: 0.75rem; font-weight: 550; text-overflow: ellipsis; white-space: nowrap; }
.bot-glance-row em { flex: none; border-radius: 999px; background: var(--fill-hover); padding: 0.0625rem 0.375rem; color: var(--fg-muted); font-size: 0.625rem; font-style: normal; }
.bot-glance-row.is-button { width: 100%; min-height: 2.75rem; cursor: pointer; }
.bot-glance-row.is-button:hover { background: var(--fill-hover); }
.bot-glance-row.is-button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.bot-glance-row.is-button:disabled { cursor: default; }
.bot-glance-row.is-accent strong { color: var(--accent); }
.bot-glance-live { width: 0.5rem; height: 0.5rem; border-radius: 999px; background: var(--accent); }
.bot-glance-note { margin: 0; padding: 0.375rem; color: var(--fg-subtle); font-size: 0.75rem; }
.bot-glance-note.is-error { color: var(--danger); }
.bot-glance-fold { display: inline-flex; align-items: center; gap: 0.25rem; justify-self: start; min-height: 2.25rem; border: 0; border-radius: 0.5rem; background: transparent; padding: 0 0.375rem; color: var(--fg-subtle); font: inherit; font-size: 0.6875rem; cursor: pointer; }
.bot-glance-fold:hover { background: var(--fill-hover); color: var(--fg-muted); }
.bot-glance-fold :deep(svg) { transition: transform 140ms ease; }
.bot-glance-fold :deep(svg.is-open) { transform: rotate(180deg); }
@media (max-width: 600px) {
  .bot-glance-icon { width: 2.75rem; height: 2.75rem; }
  .bot-glance-row.is-button { min-height: 2.75rem; }
}
@media (pointer: coarse) {
  .bot-glance-trigger { min-height: 2.75rem; }
  .bot-glance-row.is-button { min-height: 2.75rem; }
}
@media (prefers-reduced-motion: reduce) {
  .bot-glance-fold :deep(svg) { transition: none; }
  .bot-glance-trigger,
  .bot-glance-pop-enter-active,
  .bot-glance-pop-leave-active { transition: none; }
}
</style>
