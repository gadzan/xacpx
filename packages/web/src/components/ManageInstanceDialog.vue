<script setup lang="ts">
import { computed, ref } from "vue";
import { Server, SlidersHorizontal, Trash2, Users, X } from "lucide-vue-next";
import type { ThreadEngine } from "../thread/store";
import { api } from "../api/client";
import WorkspacesManager from "./WorkspacesManager.vue";
import AgentsManager from "./AgentsManager.vue";
import InstanceFeaturesPanel from "./InstanceFeaturesPanel.vue";
import PluginSlot from "../thread/PluginSlot.vue";

const props = withDefaults(defineProps<{
  store: ThreadEngine;
  instanceId: string;
  locale?: string;
  initialTab?: "general" | "workspaces" | "agents" | "features";
  relayManaged?: boolean;
}>(), { locale: "en", initialTab: "general", relayManaged: true });
const emit = defineEmits<{ close: []; changed: []; removed: [instanceId: string] }>();
const zh = computed(() => props.locale.startsWith("zh"));
const tab = ref<"general" | "workspaces" | "agents" | "features">(props.initialTab);
const name = ref(props.store.instanceNameFor(props.instanceId));
const busy = ref(false);
const confirmRemove = ref(false);
const error = ref("");

async function rename(nextName?: string): Promise<void> {
  if (nextName !== undefined) name.value = nextName;
  const next = name.value.trim();
  if (!next || busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    await api.patch(`/api/instances/${encodeURIComponent(props.instanceId)}`, { name: next });
    await props.store.loadRemoteInstances(true);
    emit("changed");
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    busy.value = false;
  }
}

async function remove(confirmed = false): Promise<void> {
  if (!confirmed && !confirmRemove.value) {
    confirmRemove.value = true;
    return;
  }
  busy.value = true;
  error.value = "";
  try {
    await api.del(`/api/instances/${encodeURIComponent(props.instanceId)}`);
    emit("removed", props.instanceId);
    emit("close");
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    busy.value = false;
  }
}

const overrideContext = computed(() => ({
  store: props.store,
  instanceId: props.instanceId,
  name: name.value,
  tab: tab.value,
  relayManaged: props.relayManaged,
  busy: busy.value,
  confirmRemove: confirmRemove.value,
  error: error.value,
  close: () => emit("close"),
  refresh: async () => { await props.store.loadRemoteInstances(true); emit("changed"); },
  rename,
  remove,
  setTab: (next: typeof tab.value) => { tab.value = next; },
}));
const overrideContextKey = computed(() => [
  props.instanceId,
  name.value,
  tab.value,
  props.relayManaged,
  busy.value,
  confirmRemove.value,
  error.value,
].join("|"));
</script>

<template>
  <PluginSlot name="manage-instance" replace :context="overrideContext" :context-key="overrideContextKey">
  <div class="manage-scrim" data-test="manage-instance-dialog" role="dialog" aria-modal="true" :aria-label="zh ? '管理实例' : 'Manage instance'" @click.self="emit('close')">
    <div class="manage-panel">
      <header>
        <div>
          <h2><Server :size="16" aria-hidden="true" />{{ store.instanceNameFor(instanceId) }}</h2>
          <p>{{ instanceId }}</p>
        </div>
        <button type="button" data-test="manage-instance-close" :aria-label="zh ? '关闭' : 'Close'" @click="emit('close')"><X :size="16" /></button>
      </header>
      <nav class="manage-tabs" role="tablist">
        <button v-if="relayManaged" type="button" role="tab" :aria-selected="tab === 'general'" data-test="manage-tab-general" @click="tab = 'general'">{{ zh ? "实例" : "Instance" }}</button>
        <button type="button" role="tab" :aria-selected="tab === 'workspaces'" data-test="manage-tab-workspaces" @click="tab = 'workspaces'">{{ zh ? "工作区" : "Workspaces" }}</button>
        <button type="button" role="tab" :aria-selected="tab === 'agents'" data-test="manage-tab-agents" @click="tab = 'agents'"><Users :size="13" aria-hidden="true" />{{ zh ? "智能体" : "Agents" }}</button>
        <button type="button" role="tab" :aria-selected="tab === 'features'" data-test="manage-tab-features" @click="tab = 'features'"><SlidersHorizontal :size="13" aria-hidden="true" />{{ zh ? "功能" : "Features" }}</button>
      </nav>
      <div class="manage-body">
        <template v-if="tab === 'general'">
          <template v-if="relayManaged">
            <label class="field">
              <span>{{ zh ? "机器名称" : "Machine name" }}</span>
              <input v-model="name" data-test="manage-instance-name" @keydown.enter.prevent="rename()" />
            </label>
            <button type="button" class="primary" :disabled="busy || !name.trim()" data-test="manage-instance-rename" @click="rename()">{{ zh ? "保存名称" : "Save name" }}</button>
            <section class="danger-zone">
              <h3>{{ zh ? "解除绑定" : "Unpair" }}</h3>
              <p>{{ zh ? "从当前账号移除这台机器，本地数据不会被删除。" : "Remove this machine from the current account. Local data is not deleted." }}</p>
              <button type="button" class="danger" :disabled="busy" data-test="manage-instance-remove" @click="remove()">
                <Trash2 :size="14" aria-hidden="true" />{{ confirmRemove ? zh ? "确认解除绑定" : "Confirm unpair" : zh ? "解除绑定" : "Unpair" }}
              </button>
            </section>
          </template>
          <WorkspacesManager v-else :store="store" :instance-id="instanceId" :locale="locale" />
        </template>
        <WorkspacesManager v-else-if="tab === 'workspaces'" :store="store" :instance-id="instanceId" :locale="locale" />
        <AgentsManager v-else-if="tab === 'agents'" :store="store" :instance-id="instanceId" :locale="locale" />
        <InstanceFeaturesPanel v-else-if="tab === 'features'" :store="store" :instance-id="instanceId" :locale="locale" />
        <p v-if="error" class="manage-error" data-test="manage-instance-error">{{ error }}</p>
      </div>
    </div>
  </div>
  </PluginSlot>
</template>

<style scoped>
.manage-scrim { position: fixed; inset: 0; z-index: 90; display: grid; place-items: center; padding: 1rem; background: color-mix(in srgb, var(--bg) 62%, transparent); backdrop-filter: blur(6px); }
.manage-panel { display: flex; width: min(100%, 38rem); max-height: min(85vh, 48rem); flex-direction: column; overflow: hidden; border: 1px solid var(--border); border-radius: 0.875rem; background: var(--surface); box-shadow: 0 24px 80px rgb(0 0 0 / 28%); }
.manage-panel > header { display: flex; align-items: flex-start; justify-content: space-between; gap: 1rem; padding: 1rem; border-bottom: 1px solid var(--border); }
.manage-panel h2 { display: flex; align-items: center; gap: 0.5rem; margin: 0; color: var(--fg); font-size: 1rem; }
.manage-panel header p { margin: 0.25rem 0 0; color: var(--fg-muted); font-size: 0.6875rem; overflow-wrap: anywhere; }
.manage-panel header button { display: grid; width: 2rem; height: 2rem; place-items: center; border: 0; background: transparent; color: var(--fg-muted); cursor: pointer; }
.manage-tabs { display: flex; gap: 0.25rem; padding: 0.5rem 1rem 0; border-bottom: 1px solid var(--border); overflow-x: auto; }
.manage-tabs button { display: inline-flex; align-items: center; gap: 0.25rem; flex: 0 0 auto; white-space: nowrap; padding: 0.5rem 0.75rem; border: 0; border-bottom: 2px solid transparent; background: transparent; color: var(--fg-muted); cursor: pointer; }
.manage-tabs button[aria-selected="true"] { border-bottom-color: var(--accent); color: var(--fg); }
.manage-body { min-height: 0; padding: 1rem; overflow-y: auto; }
.field { display: flex; flex-direction: column; gap: 0.25rem; margin-bottom: 0.75rem; color: var(--fg-muted); font-size: 0.75rem; }
.field input { border: 1px solid var(--border); border-radius: 0.5rem; background: var(--bg); color: var(--fg); padding: 0.625rem; font: inherit; }
.primary, .danger { display: inline-flex; align-items: center; gap: 0.375rem; min-height: 2.25rem; padding: 0 0.75rem; border: 1px solid var(--accent); border-radius: 0.5rem; background: var(--accent); color: var(--on-accent); cursor: pointer; }
.danger-zone { margin-top: 1.5rem; padding-top: 1rem; border-top: 1px solid var(--border); }
.danger-zone h3 { margin: 0; color: var(--danger); font-size: 0.8125rem; }
.danger-zone p { color: var(--fg-muted); font-size: 0.75rem; }
.danger { border-color: color-mix(in srgb, var(--danger) 35%, var(--border)); background: color-mix(in srgb, var(--danger) 10%, var(--bg)); color: var(--danger); }
.manage-error { color: var(--danger); font-size: 0.75rem; }
</style>
