<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { Check, FolderOpen, FolderSearch, Pencil, Plus, Trash2 } from "lucide-vue-next";
import type { ThreadEngine } from "../thread/store";
import DirectoryPicker from "./DirectoryPicker.vue";
import PluginSlot from "../thread/PluginSlot.vue";

const props = withDefaults(defineProps<{ store: ThreadEngine; instanceId: string; locale?: string }>(), { locale: "en" });
const zh = computed(() => props.locale.startsWith("zh"));
const items = computed(() => (props.store.data.workspaces[props.instanceId] ?? []).filter((workspace) => workspace.kind !== "dedicated"));
const filter = ref("");
const formOpen = ref(false);
const name = ref("");
const cwd = ref("");
const editingId = ref("");
const editName = ref("");
const confirmRemoveId = ref("");
const pickerOpen = ref(false);
const busy = ref(false);
const loading = ref(true);
const error = ref("");

const visible = computed(() => {
  const query = filter.value.trim().toLowerCase();
  if (!query) return items.value;
  return items.value.filter((workspace) => `${workspace.name} ${workspace.cwd}`.toLowerCase().includes(query));
});

async function load(): Promise<void> {
  error.value = "";
  loading.value = true;
  try { await props.store.loadInstanceWorkspaces(props.instanceId); }
  catch (cause) { error.value = cause instanceof Error ? cause.message : String(cause); }
  finally { loading.value = false; }
}

async function create(): Promise<void> {
  if (!name.value.trim() || !cwd.value.trim() || busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    await props.store.mutateInstanceWorkspace(props.instanceId, { action: "create", name: name.value.trim(), cwd: cwd.value.trim() });
    name.value = "";
    cwd.value = "";
    formOpen.value = false;
    pickerOpen.value = false;
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    busy.value = false;
  }
}

async function rename(id: string): Promise<void> {
  if (!editName.value.trim() || busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    await props.store.mutateInstanceWorkspace(props.instanceId, { action: "rename", workspaceId: id, name: editName.value.trim() });
    editingId.value = "";
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    busy.value = false;
  }
}

async function remove(id: string): Promise<void> {
  if (confirmRemoveId.value !== id) {
    confirmRemoveId.value = id;
    return;
  }
  busy.value = true;
  error.value = "";
  try {
    await props.store.mutateInstanceWorkspace(props.instanceId, { action: "remove", workspaceId: id });
    confirmRemoveId.value = "";
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    busy.value = false;
  }
}

watch(() => props.instanceId, () => void load());
onMounted(() => void load());

function createWorkspace(input?: { name?: string; cwd?: string }): Promise<void> {
  if (input?.name !== undefined) name.value = input.name;
  if (input?.cwd !== undefined) cwd.value = input.cwd;
  return create();
}

function renameWorkspace(id: string, next?: string): Promise<void> {
  editingId.value = id;
  if (next !== undefined) editName.value = next;
  return rename(id);
}

function removeWorkspace(id: string, confirmed = false): Promise<void> {
  if (confirmed) confirmRemoveId.value = "";
  return remove(id);
}

function showPicker(): void {
  formOpen.value = true;
  pickerOpen.value = true;
}

function choosePath(path: string): void {
  cwd.value = path;
  pickerOpen.value = false;
}

const overrideContext = computed(() => ({
  store: props.store,
  instanceId: props.instanceId,
  items: items.value,
  loading: loading.value,
  error: error.value,
  formOpen: formOpen.value,
  busy: busy.value,
  closePicker: () => { pickerOpen.value = false; },
  refresh: load,
  create: createWorkspace,
  rename: renameWorkspace,
  remove: removeWorkspace,
  showPicker,
  choosePath,
}));
const overrideContextKey = computed(() => [
  props.instanceId,
  loading.value,
  error.value,
  formOpen.value,
  pickerOpen.value,
  busy.value,
  items.value.map((workspace) => `${workspace.id}:${workspace.revision}:${workspace.name}:${workspace.cwd}`).join(","),
].join("|"));
</script>

<template>
  <PluginSlot name="workspaces.manager" replace :context="overrideContext" :context-key="overrideContextKey">
  <section class="workspaces-manager" data-test="workspaces-manager">
    <div class="wm-toolbar">
      <input v-model="filter" data-test="workspace-filter" :placeholder="zh ? '搜索工作区…' : 'Search workspaces…'" />
      <button type="button" data-test="workspace-add-toggle" @click="formOpen = !formOpen"><Plus :size="14" aria-hidden="true" />{{ zh ? "新建" : "New" }}</button>
    </div>
    <p v-if="error" class="wm-error" data-test="workspace-error">{{ error }}</p>
    <p v-if="loading" class="wm-empty">{{ zh ? "正在加载…" : "Loading…" }}</p>
    <p v-else-if="!visible.length" class="wm-empty">{{ items.length ? (zh ? "没有匹配的工作区" : "No matching workspaces") : (zh ? "这个实例还没有工作区。" : "No workspaces on this instance yet.") }}</p>
    <ul v-else class="wm-list">
      <li v-for="workspace in visible" :key="workspace.id" class="wm-row" data-test="workspace-row">
        <FolderOpen :size="14" aria-hidden="true" />
        <div class="wm-main">
          <template v-if="editingId === workspace.id">
            <input v-model="editName" :data-test="`workspace-edit-${workspace.id}`" @keydown.enter.prevent="rename(workspace.id)" />
          </template>
          <template v-else>
            <strong>{{ workspace.name }}</strong>
            <small>{{ workspace.cwd }}</small>
          </template>
        </div>
        <button v-if="editingId !== workspace.id" type="button" :aria-label="zh ? '重命名' : 'Rename'" :data-test="`workspace-rename-${workspace.id}`" @click="editingId = workspace.id; editName = workspace.name"><Pencil :size="13" /></button>
        <button v-else type="button" :aria-label="zh ? '保存' : 'Save'" :data-test="`workspace-save-${workspace.id}`" @click="rename(workspace.id)"><Check :size="13" /></button>
        <button type="button" class="danger" :class="{ confirm: confirmRemoveId === workspace.id }" :disabled="busy" :title="confirmRemoveId === workspace.id ? (zh ? '再点一次确认移除' : 'Click again to confirm') : (zh ? '移除' : 'Remove')" :aria-label="zh ? '移除' : 'Remove'" :data-test="`workspace-remove-${workspace.id}`" @click="remove(workspace.id)"><Trash2 :size="13" /></button>
      </li>
    </ul>
    <form v-if="formOpen" class="wm-form" data-test="workspace-create-form" @submit.prevent="create">
      <input v-model="name" required :placeholder="zh ? '名称' : 'Name'" data-test="workspace-create-name" />
      <div class="wm-path-row">
        <input v-model="cwd" required :placeholder="zh ? '绝对路径' : 'Absolute path'" data-test="workspace-create-cwd" />
        <button type="button" :title="zh ? '浏览目录' : 'Browse directories'" :aria-label="zh ? '浏览目录' : 'Browse directories'" data-test="workspace-browse-cwd" @click="pickerOpen = true">
          <FolderSearch :size="14" />
        </button>
      </div>
      <div>
        <button type="submit" class="primary" :disabled="busy || !name.trim() || !cwd.trim()" data-test="workspace-create">{{ zh ? "创建" : "Create" }}</button>
        <button type="button" data-test="workspace-create-cancel" @click="formOpen = false">{{ zh ? "取消" : "Cancel" }}</button>
      </div>
    </form>

    <DirectoryPicker
      v-if="pickerOpen"
      :store="store"
      :instance-id="instanceId"
      :initial-path="cwd"
      :locale="locale"
      @confirm="cwd = $event; pickerOpen = false"
      @close="pickerOpen = false"
    />
  </section>
  </PluginSlot>
</template>

<style scoped>
.workspaces-manager { color: var(--fg); }
.wm-toolbar { display: flex; gap: 0.5rem; }
.wm-toolbar input { min-width: 0; flex: 1; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--bg); color: var(--fg); padding: 0.5rem; font: inherit; font-size: 0.8125rem; }
.wm-toolbar button, .wm-row button, .wm-form button { display: inline-flex; align-items: center; justify-content: center; gap: 0.25rem; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--bg); color: var(--fg); cursor: pointer; }
.wm-toolbar button { padding: 0 0.625rem; }
.wm-list { margin: 0.75rem 0 0; padding: 0; list-style: none; }
.wm-row { display: flex; align-items: center; gap: 0.5rem; padding: 0.625rem; border-bottom: 1px solid var(--border); }
.wm-main { min-width: 0; flex: 1; }
.wm-main strong, .wm-main small { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wm-main strong { font-size: 0.8125rem; }
.wm-main small { color: var(--fg-muted); font-size: 0.6875rem; }
.wm-main input { width: 100%; border: 1px solid var(--border); border-radius: 0.375rem; background: var(--bg); color: var(--fg); padding: 0.375rem; }
.wm-row button { width: 1.875rem; height: 1.875rem; }
.wm-row button.danger { color: var(--danger); }
.wm-row button.confirm { border-color: var(--danger); background: color-mix(in srgb, var(--danger) 12%, var(--bg)); }
.wm-form { display: grid; gap: 0.5rem; margin-top: 0.75rem; padding: 0.75rem; border: 1px solid var(--border); border-radius: 0.625rem; background: var(--bg); }
.wm-form input { border: 1px solid var(--border); border-radius: 0.5rem; background: var(--surface); color: var(--fg); padding: 0.5rem; font: inherit; font-size: 0.8125rem; }
.wm-path-row { display: flex; gap: 0.375rem; }
.wm-path-row input { min-width: 0; flex: 1; }
.wm-path-row button { flex: 0 0 auto; min-height: 2rem; padding: 0 0.5rem; }
.wm-form > div { display: flex; gap: 0.5rem; }
.wm-form button { min-height: 2rem; padding: 0 0.625rem; }
.wm-form .primary { border-color: var(--accent); background: var(--accent); color: var(--on-accent); }
.wm-empty { padding: 1rem 0; color: var(--fg-muted); text-align: center; font-size: 0.8125rem; }
.wm-error { color: var(--danger); font-size: 0.75rem; }
</style>
