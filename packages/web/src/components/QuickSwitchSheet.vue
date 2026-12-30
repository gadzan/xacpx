<script setup lang="ts">
import { computed, ref } from "vue";
import { Check, Search, SearchX } from "lucide-vue-next";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import type { ThreadScope, ThreadEngine } from "../thread/store";
import { scopeKey } from "../thread/store";
import { resolveThreadBotIdentity, threadAvatarMembers, threadSettings, type ThreadMemberAvatar } from "../lib/bot-avatar-state";
import { botDisabled } from "../lib/bot-group-api";
import type { BotAvatarConfig } from "../lib/bot-avatar/types";
import AgentIcon from "./AgentIcon.vue";
import BotAvatar from "./BotAvatar.vue";
import GroupAvatarStack from "./GroupAvatarStack.vue";
import MobileSheet from "./MobileSheet.vue";

const props = withDefaults(defineProps<{ store: ThreadEngine; locale?: string; activeScope?: ThreadScope | null }>(), { locale: "en", activeScope: null });
const emit = defineEmits<{ close: []; "select-scope": [scope: ThreadScope] }>();
const query = ref("");
const zh = computed(() => props.locale.startsWith("zh"));

interface QuickRow {
  scope: ThreadScope;
  title: string;
  icon: "bot" | "group" | "session";
  driver?: string | null;
  subtitle: string;
  disabled: boolean;
  avatar?: BotAvatarConfig;
  members: ThreadMemberAvatar[];
  search: string;
}

function typeLabel(kind: string): string {
  if (kind === "direct") return zh.value ? "伙伴" : "Bot";
  if (kind === "group") return zh.value ? "群聊" : "Group";
  if (kind === "topic") return zh.value ? "话题" : "Topic";
  return zh.value ? "会话" : "Session";
}

function textSetting(settings: Record<string, unknown>, key: string): string {
  const value = settings[key];
  return typeof value === "string" ? value.trim() : "";
}

function memberSummary(members: readonly ThreadMemberAvatar[]): string {
  const names = members.map((member) => member.name).filter((name): name is string => Boolean(name));
  if (!names.length) return "";
  return `${names.slice(0, 2).join(" · ")}${names.length > 2 ? ` +${names.length - 2}` : ""}`;
}

function threadFor(scope: ThreadScope): Thread | undefined {
  return props.store.threadsFor(scope.instanceId).find((thread) => thread.id === scope.threadId);
}

function buildRow(
  scope: ThreadScope,
  fallback: { title: string; kind: string; driver?: string },
): QuickRow {
  const thread = threadFor(scope);
  const pane = thread ? props.store.pane(scope) : undefined;
  const loadedPane = thread && pane?.thread?.id === thread.id ? pane : undefined;
  const events = loadedPane?.events ?? [];
  const settings = thread ? threadSettings(thread, events) : {};
  const kind = thread?.kind ?? fallback.kind;
  const direct = kind === "direct";
  const parentThread = kind === "topic" && thread?.parentThreadId
    ? props.store.threadById?.(scope.instanceId, thread.parentThreadId)
    : undefined;
  const botTopic = kind === "topic" && parentThread?.kind === "direct";
  const group = kind === "group" || (kind === "topic" && !botTopic);
  const persona = direct ? textSetting(settings, "persona") : "";
  const members = group && thread ? threadAvatarMembers(thread, loadedPane?.members ?? [], events) : [];
  const memberNames = memberSummary(members);
  const label = typeLabel(kind);
  const title = thread?.title || fallback.title || thread?.id || scope.threadId;
  const instanceName = props.store.instanceNameFor(scope.instanceId);
  const lead = direct ? persona || label : group ? memberNames || label : label;
  const subtitle = `${lead} · ${instanceName}`;
  const search = [
    title,
    kind,
    label,
    instanceName,
    persona,
    memberNames,
    ...members.map((member) => member.name ?? ""),
  ].join(" ").toLowerCase();
  return {
    scope,
    title,
    icon: direct || botTopic ? "bot" : group ? "group" : "session",
    driver: thread?.executionDriver ?? fallback.driver,
    subtitle,
    disabled: direct && thread ? botDisabled(thread, events) : false,
    avatar: (direct || botTopic) && thread ? resolveThreadBotIdentity(thread, (id: string) => props.store.threadById?.(scope.instanceId, id), events).avatar : undefined,
    members,
    search,
  };
}

const recent = computed(() => props.store.data.recentThreads.map((entry) => buildRow(
  { instanceId: entry.instanceId, threadId: entry.threadId },
  { title: entry.title, kind: entry.kind, driver: entry.driver },
)));
const all = computed(() => {
  const seen = new Set(recent.value.map((entry) => scopeKey(entry.scope)));
  return props.store.data.remoteInstances.flatMap((instance) => props.store.threadsFor(instance.instanceId)
    .filter((thread) => !seen.has(scopeKey({ instanceId: instance.instanceId, threadId: thread.id })))
    .map((thread) => buildRow(
      { instanceId: instance.instanceId, threadId: thread.id },
      { title: thread.title || thread.id, kind: thread.kind, driver: thread.executionDriver },
    )));
});
const filteredRecent = computed(() => filterRows(recent.value));
const filteredAll = computed(() => filterRows(all.value));

function filterRows(rows: QuickRow[]): QuickRow[] {
  const terms = query.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return rows;
  return rows.filter((row) => terms.every((term) => row.search.includes(term)));
}
function current(scope: ThreadScope): boolean {
  return props.activeScope ? scopeKey(scope) === scopeKey(props.activeScope) : false;
}
function pick(scope: ThreadScope): void {
  emit("select-scope", scope);
  emit("close");
}
</script>

<template>
  <MobileSheet :title="zh ? '快速切换' : 'Quick switch'" test-id="quick-switch-sheet" :locale="locale" @close="emit('close')">
    <label class="quick-search">
      <Search :size="16" aria-hidden="true" />
      <input v-model="query" type="search" data-test="quick-switch-search" data-ring="container" :placeholder="zh ? '搜索伙伴、会话或机器…' : 'Search bots, conversations or machines…'" />
    </label>

    <section v-if="filteredRecent.length" class="quick-section">
      <h3>{{ zh ? "最近打开" : "Recently opened" }}</h3>
      <button v-for="row in filteredRecent" :key="scopeKey(row.scope)" type="button" data-test="quick-switch-recent" :aria-current="current(row.scope) ? 'true' : undefined" @click="pick(row.scope)">
        <span class="quick-icon" data-test="quick-switch-icon" :data-icon="row.icon">
          <BotAvatar v-if="row.icon === 'bot'" :avatar="row.avatar" :driver="row.driver" :name="row.title" :size="30" static />
          <GroupAvatarStack
            v-else-if="row.icon === 'group'"
            :bots="row.members"
            :size="30"
            :name="row.title"
            :total-count="row.members.length"
            :disabled-count="row.members.filter((member) => member.enabled === false).length"
            decorative
          />
          <AgentIcon v-else :driver="row.driver" :title="row.title" :size="22" />
        </span>
        <span class="quick-main">
          <span class="quick-title-line">
            <strong>{{ row.title }}</strong>
            <span v-if="row.disabled" class="quick-status" data-test="quick-switch-disabled">{{ zh ? "已停用" : "Disabled" }}</span>
          </span>
          <small>{{ row.subtitle }}</small>
        </span>
        <Check v-if="current(row.scope)" :size="16" />
      </button>
    </section>

    <section v-if="filteredAll.length" class="quick-section">
      <h3>{{ zh ? "全部会话" : "All conversations" }}</h3>
      <button v-for="row in filteredAll" :key="scopeKey(row.scope)" type="button" data-test="quick-switch-all" :aria-current="current(row.scope) ? 'true' : undefined" @click="pick(row.scope)">
        <span class="quick-icon" data-test="quick-switch-icon" :data-icon="row.icon">
          <BotAvatar v-if="row.icon === 'bot'" :avatar="row.avatar" :driver="row.driver" :name="row.title" :size="30" static />
          <GroupAvatarStack
            v-else-if="row.icon === 'group'"
            :bots="row.members"
            :size="30"
            :name="row.title"
            :total-count="row.members.length"
            :disabled-count="row.members.filter((member) => member.enabled === false).length"
            decorative
          />
          <AgentIcon v-else :driver="row.driver" :title="row.title" :size="22" />
        </span>
        <span class="quick-main">
          <span class="quick-title-line">
            <strong>{{ row.title }}</strong>
            <span v-if="row.disabled" class="quick-status" data-test="quick-switch-disabled">{{ zh ? "已停用" : "Disabled" }}</span>
          </span>
          <small>{{ row.subtitle }}</small>
        </span>
        <Check v-if="current(row.scope)" :size="16" />
      </button>
    </section>

    <div v-if="!filteredRecent.length && !filteredAll.length" class="quick-empty" data-test="quick-switch-empty">
      <SearchX :size="22" aria-hidden="true" />
      <strong>{{ query.trim() ? (zh ? "没有匹配的会话" : "No conversations match") : (zh ? "还没有会话" : "No conversations yet") }}</strong>
      <span>{{ query.trim() ? (zh ? "换个伙伴名字、人设或机器试试。" : "Try another bot name, persona or machine.") : (zh ? "打开一个会话后，它会出现在这里。" : "Open a conversation and it will appear here.") }}</span>
    </div>
  </MobileSheet>
</template>

<style scoped>
.quick-search { display: flex; align-items: center; gap: 0.5rem; min-height: 2.75rem; margin: 0.25rem 0.375rem 0.5rem; padding: 0 0.75rem; border: 1px solid var(--border); border-radius: 0.625rem; background: var(--bg); color: var(--fg-muted); transition: border-color var(--dur-base) var(--ease); }
.quick-search:focus-within { border-color: color-mix(in srgb, var(--fg) 30%, var(--border)); }
.quick-search input { min-width: 0; flex: 1; border: 0; outline: 0; background: transparent; color: var(--fg); font: inherit; font-size: 0.875rem; }
.quick-section + .quick-section { margin-top: 0.5rem; }
.quick-section h3 { margin: 0; padding: 0.5rem 0.75rem 0.25rem; color: var(--fg-muted); font-size: 0.6875rem; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; }
.quick-section button { display: flex; align-items: center; gap: 0.625rem; width: 100%; min-height: 3.25rem; padding: 0.5rem 0.75rem; border: 0; border-radius: 0.5rem; background: transparent; color: var(--fg); text-align: left; font: inherit; cursor: pointer; }
.quick-section button:hover, .quick-section button[aria-current="true"] { background: var(--bg); }
.quick-section button[aria-current="true"] { color: var(--accent); }
.quick-icon { display: grid; width: 1.875rem; height: 1.875rem; flex: none; place-items: center; }
.quick-main { display: flex; min-width: 0; flex: 1; flex-direction: column; gap: 0.0625rem; }
.quick-title-line { display: flex; min-width: 0; align-items: center; gap: 0.375rem; }
.quick-main strong { min-width: 0; overflow: hidden; font-size: 0.8125rem; text-overflow: ellipsis; white-space: nowrap; }
.quick-status { flex: none; border-radius: 999px; background: color-mix(in srgb, var(--fg) 7%, transparent); padding: 0.0625rem 0.375rem; color: var(--fg-muted); font-size: 0.625rem; font-weight: 500; line-height: 1.3; }
.quick-main small { overflow: hidden; color: var(--fg-muted); font-size: 0.6875rem; text-overflow: ellipsis; white-space: nowrap; }
.quick-empty { display: grid; justify-items: center; gap: 0.375rem; margin: 0; padding: 2.5rem 1rem; color: var(--fg-muted); text-align: center; }
.quick-empty strong { color: var(--fg); font-size: 0.8125rem; font-weight: 600; }
.quick-empty span { max-width: 18rem; font-size: 0.75rem; line-height: 1.45; }
</style>
