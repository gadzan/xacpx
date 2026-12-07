<script setup lang="ts">
import { computed, onMounted } from "vue";
import { Bot, FolderOpen, MessageSquare, Monitor, Plus, Users } from "lucide-vue-next";
import type { ThreadKind } from "@ganglion/xacpx-relay-protocol";
import type { ThreadScope, ThreadEngine } from "../thread/store";
import { scopeKey } from "../thread/store";
import AgentIcon from "./AgentIcon.vue";
import PluginSlot from "../thread/PluginSlot.vue";

const props = withDefaults(defineProps<{ store: ThreadEngine; locale?: string }>(), { locale: "en" });
const emit = defineEmits<{
  "select-scope": [scope: ThreadScope];
  create: [kind: ThreadKind, instanceId: string];
}>();

const zh = computed(() => props.locale.startsWith("zh"));
const instances = computed(() => props.store.data.remoteInstances);
const onlineInstances = computed(() => instances.value.filter((instance) => instance.online));
const activeThreads = computed(() => instances.value.flatMap((instance) => props.store.threadsFor(instance.instanceId))
  .filter((thread) => thread.status === "active"));
const workspaceRows = computed(() => {
  const rows: Array<{ key: string; name: string; instanceId: string }> = [];
  for (const instance of instances.value) {
    for (const workspace of props.store.data.workspaces[instance.instanceId] ?? []) {
      if (workspace.status !== "active") continue;
      rows.push({ key: `${instance.instanceId}:${workspace.id}`, name: workspace.name, instanceId: instance.instanceId });
    }
  }
  return rows;
});
const recent = computed(() => props.store.data.recentThreads);
const defaultInstanceId = computed(() => onlineInstances.value[0]?.instanceId ?? instances.value[0]?.instanceId ?? "");

function create(kind: ThreadKind): void {
  if (defaultInstanceId.value) emit("create", kind, defaultInstanceId.value);
}

onMounted(() => {
  void (async () => {
    try {
      await props.store.loadRemoteInstances(true);
      await Promise.allSettled(onlineInstances.value.flatMap((instance) => [
        props.store.loadThreads({ instanceId: instance.instanceId, limit: 200 }),
        props.store.loadInstanceWorkspaces(instance.instanceId),
      ]));
    } catch { /* keep cached overview data */ }
  })();
});
</script>

<template>
  <div class="home-overview thin-scroll" data-test="empty-session-state">
    <div class="home-overview-inner">
      <header class="home-hero">
        <div>
          <h2 data-test="empty-state-title">{{ zh ? "从这里继续你的工作" : "Pick up where you left off" }}</h2>
          <p>{{ zh ? "机器、会话和工作区，一屏掌握。" : "Your machines, conversations and workspaces at a glance." }}</p>
        </div>
        <div class="home-create" aria-label="Create thread">
          <button type="button" data-test="empty-create-session" :disabled="!defaultInstanceId" @click="create('session')"><MessageSquare :size="15" />{{ zh ? "新建 Session" : "New Session" }}</button>
          <button type="button" data-test="empty-create-bot" :disabled="!defaultInstanceId" @click="create('direct')"><Bot :size="15" />{{ zh ? "新建 Bot" : "New Bot" }}</button>
          <button type="button" data-test="empty-create-group" :disabled="!defaultInstanceId" @click="create('group')"><Users :size="15" />{{ zh ? "新建 Group" : "New Group" }}</button>
        </div>
      </header>

      <section class="home-stats" aria-label="Overview">
        <article class="home-stat" data-test="empty-stat-online">
          <span class="home-stat-label"><Monitor :size="14" />{{ zh ? "在线机器" : "Online machines" }}</span>
          <strong data-test="empty-stat-value">{{ onlineInstances.length }}<small>/ {{ instances.length }}</small></strong>
          <p>{{ onlineInstances.map((instance) => store.instanceNameFor(instance.instanceId)).join(" · ") || (zh ? "暂无在线机器" : "No machines online") }}</p>
        </article>
        <article class="home-stat" data-test="empty-stat-sessions">
          <span class="home-stat-label"><MessageSquare :size="14" />{{ zh ? "活跃会话" : "Active conversations" }}</span>
          <strong data-test="empty-stat-value">{{ activeThreads.length }}</strong>
          <p>{{ recent[0]?.title || (zh ? "还没有最近会话" : "No recent conversations") }}</p>
        </article>
        <article class="home-stat" data-test="empty-stat-workspaces">
          <span class="home-stat-label"><FolderOpen :size="14" />{{ zh ? "可用工作区" : "Workspaces" }}</span>
          <strong data-test="empty-stat-value">{{ workspaceRows.length }}</strong>
          <p>{{ workspaceRows.slice(0, 2).map((workspace) => workspace.name).join(" · ") || (zh ? "尚未配置工作区" : "No workspaces configured") }}</p>
        </article>
      </section>

      <PluginSlot name="home.cards" :context="{ store }" />

      <section class="home-recent" aria-labelledby="home-recent-title">
        <header>
          <div>
            <h3 id="home-recent-title">{{ zh ? "最近打开" : "Recently opened" }}</h3>
            <p>{{ zh ? "保存在这台设备，点击即可回到会话。" : "Saved on this device. Select one to resume." }}</p>
          </div>
          <Plus :size="16" aria-hidden="true" />
        </header>
        <ul v-if="recent.length">
          <li v-for="item in recent" :key="scopeKey(item)">
            <button type="button" data-test="recent-thread" @click="emit('select-scope', { instanceId: item.instanceId, threadId: item.threadId })">
              <AgentIcon :driver="item.driver" :title="item.title" :size="16" />
              <span class="home-recent-main">
                <strong data-test="recent-thread-name">{{ item.title }}</strong>
                <small>{{ item.kind }}</small>
              </span>
              <span class="home-recent-instance" data-test="recent-thread-instance">{{ store.instanceNameFor(item.instanceId) }}</span>
            </button>
          </li>
        </ul>
        <p v-else class="home-recent-empty" data-test="empty-no-recent">{{ zh ? "打开一个会话后，它会出现在这里。" : "Open a conversation and it will appear here." }}</p>
      </section>
    </div>
  </div>
</template>

<style scoped>
.home-overview { height: 100%; overflow-y: auto; color: var(--fg); }
.home-overview-inner { display: flex; width: min(100%, 64rem); margin: 0 auto; padding: 1.25rem; flex-direction: column; gap: 0.875rem; }
.home-hero { display: flex; align-items: flex-end; justify-content: space-between; gap: 1rem; flex-wrap: wrap; }
.home-hero h2 { margin: 0; font-size: 1.25rem; font-weight: 650; letter-spacing: -0.02em; }
.home-hero p { margin: 0.25rem 0 0; color: var(--fg-muted); font-size: 0.8125rem; }
.home-create { display: flex; gap: 0.375rem; flex-wrap: wrap; }
.home-create button { display: inline-flex; align-items: center; gap: 0.375rem; min-height: 2.25rem; padding: 0 0.625rem; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--surface); color: var(--fg); font: inherit; font-size: 0.75rem; cursor: pointer; }
.home-create button:hover { border-color: var(--accent); color: var(--accent); }
.home-create button:disabled { opacity: 0.45; cursor: not-allowed; }
.home-stats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0.625rem; }
.home-stat { min-width: 0; padding: 0.875rem; border: 1px solid var(--border); border-radius: 0.75rem; background: var(--surface); }
.home-stat-label { display: inline-flex; align-items: center; gap: 0.375rem; color: var(--fg-muted); font-size: 0.75rem; }
.home-stat strong { display: flex; align-items: baseline; gap: 0.25rem; margin-top: 0.5rem; font-size: 1.75rem; line-height: 1; font-variant-numeric: tabular-nums; }
.home-stat strong small { color: var(--fg-muted); font-size: 0.8125rem; font-weight: 500; }
.home-stat p { margin: 0.5rem 0 0; overflow: hidden; color: var(--fg-muted); font-size: 0.75rem; text-overflow: ellipsis; white-space: nowrap; }
.home-recent { border: 1px solid var(--border); border-radius: 0.75rem; background: var(--surface); }
.home-recent > header { display: flex; align-items: center; justify-content: space-between; gap: 1rem; padding: 0.875rem 0.875rem 0.5rem; color: var(--fg-muted); }
.home-recent h3 { margin: 0; color: var(--fg); font-size: 0.8125rem; }
.home-recent header p { margin: 0.125rem 0 0; font-size: 0.6875rem; }
.home-recent ul { margin: 0; padding: 0 0.375rem 0.375rem; list-style: none; }
.home-recent li + li { border-top: 1px solid var(--border); }
.home-recent li button { display: flex; align-items: center; gap: 0.625rem; width: 100%; min-height: 3rem; padding: 0.5rem; border: 0; border-radius: 0.5rem; background: transparent; color: var(--fg); text-align: left; font: inherit; cursor: pointer; }
.home-recent li button:hover { background: var(--bg); }
.home-recent-main { display: flex; min-width: 0; flex: 1; flex-direction: column; }
.home-recent-main strong { overflow: hidden; font-size: 0.8125rem; text-overflow: ellipsis; white-space: nowrap; }
.home-recent-main small { color: var(--fg-muted); font-size: 0.6875rem; }
.home-recent-instance { max-width: 40%; overflow: hidden; color: var(--fg-muted); font-size: 0.75rem; text-overflow: ellipsis; white-space: nowrap; }
.home-recent-empty { margin: 0; padding: 1.25rem 0.875rem; color: var(--fg-muted); font-size: 0.8125rem; }
@media (max-width: 720px) {
  .home-overview-inner { padding: 0.875rem; }
  .home-stats { grid-template-columns: 1fr; }
  .home-create { width: 100%; }
  .home-create button { flex: 1; justify-content: center; }
}
</style>
