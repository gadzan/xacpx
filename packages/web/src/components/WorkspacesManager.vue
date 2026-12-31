<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { Blocks, Check, Copy, FolderOpen, FolderSearch, Pencil, Plus, RefreshCw, Trash2 } from "lucide-vue-next";
import type { Workspace } from "@ganglion/xacpx-relay-protocol";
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
const copiedId = ref("");
let copyTimer: ReturnType<typeof setTimeout> | undefined;
let loadEpoch = 0;
let scopeEpoch = 0;
let disposed = false;

const visible = computed(() => {
  const query = filter.value.trim().toLowerCase();
  if (!query) return items.value;
  return items.value.filter((workspace) => `${workspace.name} ${workspace.cwd}`.toLowerCase().includes(query));
});

async function load(): Promise<void> {
  if (busy.value) return;
  const current = ++loadEpoch;
  const instanceId = props.instanceId;
  const account = props.store.accountEpoch();
  error.value = "";
  loading.value = true;
  try {
    const result = await props.store.rpc<{ workspaces: Workspace[] }>("workspaces.list", { instanceId });
    if (disposed || current !== loadEpoch || instanceId !== props.instanceId || account !== props.store.accountEpoch()) return;
    props.store.data.workspaces[instanceId] = result.workspaces.filter((workspace) => workspace.kind !== "dedicated");
  } catch (cause) {
    if (!disposed && current === loadEpoch && instanceId === props.instanceId && account === props.store.accountEpoch()) error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (!disposed && current === loadEpoch && instanceId === props.instanceId && account === props.store.accountEpoch()) loading.value = false;
  }
}

async function mutate(mutation: Parameters<ThreadEngine["mutateInstanceWorkspace"]>[1]): Promise<boolean> {
  if (busy.value) return false;
  const instanceId = props.instanceId;
  const account = props.store.accountEpoch();
  const scope = scopeEpoch;
  ++loadEpoch;
  loading.value = false;
  busy.value = true;
  error.value = "";
  try {
    const { workspace } = await props.store.rpc<{ workspace: Workspace }>("workspaces.mutate", { instanceId, ...mutation });
    if (disposed || scope !== scopeEpoch || instanceId !== props.instanceId || account !== props.store.accountEpoch()) return false;
    const existing = props.store.data.workspaces[instanceId] ?? [];
    if (mutation.action === "remove") {
      props.store.data.workspaces[instanceId] = existing.filter((item) => item.id !== mutation.workspaceId);
    } else if (workspace.kind !== "dedicated") {
      const index = existing.findIndex((item) => item.id === workspace.id);
      props.store.data.workspaces[instanceId] = index < 0
        ? [...existing, workspace]
        : existing.map((item, i) => i === index ? workspace : item);
    }
    return true;
  } catch (cause) {
    if (!disposed && scope === scopeEpoch && instanceId === props.instanceId && account === props.store.accountEpoch()) error.value = cause instanceof Error ? cause.message : String(cause);
    return false;
  } finally {
    if (!disposed && scope === scopeEpoch && instanceId === props.instanceId && account === props.store.accountEpoch()) busy.value = false;
  }
}

async function create(): Promise<void> {
  if (!name.value.trim() || !cwd.value.trim()) return;
  if (await mutate({ action: "create", name: name.value.trim(), cwd: cwd.value.trim() })) {
    name.value = "";
    cwd.value = "";
    formOpen.value = false;
    pickerOpen.value = false;
  }
}

async function rename(id: string): Promise<void> {
  if (!editName.value.trim() || busy.value || !items.value.some((workspace) => workspace.id === id)) return;
  if (await mutate({ action: "rename", workspaceId: id, name: editName.value.trim() })) editingId.value = "";
}

async function remove(id: string): Promise<void> {
  if (busy.value || !items.value.some((workspace) => workspace.id === id)) return;
  if (confirmRemoveId.value !== id) {
    confirmRemoveId.value = id;
    return;
  }
  if (await mutate({ action: "remove", workspaceId: id })) confirmRemoveId.value = "";
}

watch(() => props.instanceId, () => {
  ++scopeEpoch;
  busy.value = false;
  formOpen.value = false;
  pickerOpen.value = false;
  editingId.value = "";
  confirmRemoveId.value = "";
  name.value = "";
  cwd.value = "";
  filter.value = "";
  void load();
}, { flush: "sync" });
onMounted(() => void load());
onBeforeUnmount(() => { disposed = true; ++loadEpoch; ++scopeEpoch; clearTimeout(copyTimer); });

async function copyPath(workspace: Workspace): Promise<void> {
  const scope = scopeEpoch;
  try {
    if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
    await navigator.clipboard.writeText(workspace.cwd);
  } catch {
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const input = document.createElement("textarea");
    input.value = workspace.cwd;
    input.style.position = "fixed";
    input.style.opacity = "0";
    document.body.appendChild(input);
    input.select();
    let copied = false;
    try { copied = document.execCommand("copy"); } catch { /* Manual copy is still available. */ }
    input.remove();
    focused?.focus();
    if (!copied) { if (!disposed && scope === scopeEpoch) error.value = zh.value ? "复制失败，请手动复制路径" : "Copy failed. Please copy the path manually."; return; }
  }
  if (disposed || scope !== scopeEpoch) return;
  copiedId.value = workspace.id;
  clearTimeout(copyTimer);
  copyTimer = setTimeout(() => { copiedId.value = ""; }, 1800);
}

function createWorkspace(input?: { name?: string; cwd?: string }): Promise<void> {
  if (input?.name !== undefined) name.value = input.name;
  if (input?.cwd !== undefined) cwd.value = input.cwd;
  return create();
}

function renameWorkspace(id: string, next?: string): Promise<void> {
  if (!items.value.some((workspace) => workspace.id === id)) return Promise.resolve();
  editingId.value = id;
  if (next !== undefined) editName.value = next;
  return rename(id);
}

function removeWorkspace(id: string, confirmed = false): Promise<void> {
  if (!items.value.some((workspace) => workspace.id === id)) return Promise.resolve();
  if (confirmed) confirmRemoveId.value = id;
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
function claudePluginsHref(workspaceId: string): string {
  const params = new URLSearchParams({
    panel: "plugins",
    segment: "claude",
    claudeScope: "workspace",
    claudeTarget: workspaceId,
    instance: props.instanceId,
  });
  return `/settings?${params.toString()}`;
}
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
    <header class="wm-head"><h3>{{ zh ? "公共工作区" : "Public workspaces" }}</h3><p>{{ zh ? "管理这台机器上的公共项目目录。" : "Manage public project folders on this machine." }}</p></header>
    <div class="wm-toolbar">
      <input v-model="filter" data-test="workspace-filter" :aria-label="zh ? '搜索工作区' : 'Search workspaces'" :placeholder="zh ? '搜索工作区…' : 'Search workspaces…'" />
      <button type="button" data-test="workspace-refresh" :disabled="busy" :aria-label="zh ? '刷新' : 'Refresh'" @click="load"><RefreshCw :size="15" /></button>
      <button type="button" data-test="workspace-add-toggle" :disabled="busy" @click="formOpen = !formOpen"><Plus :size="14" aria-hidden="true" />{{ zh ? "新建" : "New" }}</button>
    </div>
    <p class="wm-count" data-test="workspace-count">{{ zh ? `${visible.length} 个公共工作区` : `${visible.length} public workspace${visible.length === 1 ? '' : 's'}` }}</p>
    <p v-if="error" class="wm-error" data-test="workspace-error">{{ error }}</p>
    <p v-if="loading" class="wm-empty">{{ zh ? "正在加载…" : "Loading…" }}</p>
    <div v-else-if="!visible.length" class="wm-empty"><p>{{ filter.trim() ? (zh ? "没有匹配的公共工作区" : "No matching public workspaces") : (zh ? "还没有公共工作区。" : "No public workspaces yet.") }}</p><button v-if="filter.trim()" type="button" data-test="workspace-clear-filter" @click="filter = ''">{{ zh ? "清除搜索" : "Clear search" }}</button></div>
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
            <small v-if="copiedId === workspace.id" role="status">{{ zh ? "已复制" : "Copied" }}</small>
          </template>
        </div>
        <a class="wm-link" :href="claudePluginsHref(workspace.id)" :title="zh ? 'Claude 插件（工作区作用域）' : 'Claude plugins (workspace scope)'" :aria-label="zh ? `管理 ${workspace.name} 的 Claude 插件` : `Manage Claude plugins for ${workspace.name}`" :data-test="`workspace-claude-plugins-${workspace.id}`"><Blocks :size="14" aria-hidden="true" /></a>
        <button type="button" :aria-label="copiedId === workspace.id ? (zh ? '已复制' : 'Copied') : (zh ? '复制路径' : 'Copy path')" :title="copiedId === workspace.id ? (zh ? '已复制' : 'Copied') : (zh ? '复制路径' : 'Copy path')" :data-test="`workspace-copy-${workspace.id}`" @click="copyPath(workspace)"><Check v-if="copiedId === workspace.id" :size="15" /><Copy v-else :size="15" /></button>
        <button v-if="editingId !== workspace.id" type="button" :disabled="busy" :aria-label="zh ? '重命名' : 'Rename'" :data-test="`workspace-rename-${workspace.id}`" @click="editingId = workspace.id; editName = workspace.name"><Pencil :size="13" /></button>
        <button v-else type="button" :disabled="busy" :aria-label="zh ? '保存' : 'Save'" :data-test="`workspace-save-${workspace.id}`" @click="rename(workspace.id)"><Check :size="13" /></button>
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
.wm-head h3 { margin: 0; font-size: .9rem; }
.wm-head p, .wm-count { margin: .25rem 0 .6rem; color: var(--fg-muted); font-size: .75rem; }
.wm-toolbar { display: flex; gap: 0.5rem; }
.wm-toolbar input { min-width: 0; flex: 1; min-height: 2rem; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--bg); color: var(--fg); padding: 0 0.5rem; font: inherit; font-size: 0.8125rem; }
.wm-toolbar button, .wm-row button, .wm-form button { display: inline-flex; align-items: center; justify-content: center; gap: 0.25rem; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--bg); color: var(--fg); cursor: pointer; }
.wm-toolbar button { padding: 0 0.625rem; }
.wm-list { margin: 0.75rem 0 0; padding: 0; list-style: none; }
.wm-row { display: flex; flex-wrap: wrap; align-items: center; gap: 0.375rem; padding: 0.625rem; border: 1px solid var(--border); border-radius: .75rem; margin-bottom: .5rem; background: var(--surface); }
.wm-main { min-width: 0; flex: 1; }
.wm-main strong, .wm-main small { display: block; overflow-wrap: anywhere; }
.wm-main strong { font-size: 0.8125rem; }
.wm-main small { color: var(--fg-muted); font-size: 0.6875rem; }
.wm-main input { width: 100%; min-height: 2rem; border: 1px solid var(--border); border-radius: 0.375rem; background: var(--bg); color: var(--fg); padding: 0 0.375rem; font: inherit; font-size: 0.8125rem; }
.wm-row button { width: 2rem; height: 2rem; flex: 0 0 2rem; padding: 0; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--bg); color: var(--fg); cursor: pointer; }
.wm-row .wm-link { display: inline-flex; align-items: center; justify-content: center; width: 2rem; height: 2rem; flex: 0 0 2rem; padding: 0; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--bg); color: var(--fg); text-decoration: none; cursor: pointer; }
.wm-row .wm-link:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
.wm-row button.danger { color: var(--danger); }
.wm-row button.confirm { border-color: var(--danger); background: color-mix(in srgb, var(--danger) 12%, var(--bg)); }
.wm-form { display: grid; gap: 0.5rem; margin-top: 0.75rem; padding: 0.75rem; border: 1px solid var(--border); border-radius: 0.625rem; background: var(--bg); }
.wm-form input { min-height: 2rem; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--surface); color: var(--fg); padding: 0 0.5rem; font: inherit; font-size: 0.8125rem; }
.wm-path-row { display: flex; gap: 0.375rem; }
.wm-path-row input { min-width: 0; flex: 1; }
.wm-path-row button { flex: 0 0 auto; min-height: 2rem; padding: 0 0.5rem; font-size: 0.75rem; }
.wm-form > div { display: flex; gap: 0.5rem; }
.wm-form button, .wm-toolbar button, .wm-empty button { min-height: 2rem; padding: 0 0.625rem; font-size: 0.75rem; }
.wm-form .primary { border-color: var(--accent); background: var(--accent); color: var(--on-accent); }
.wm-empty { padding: 1rem 0; color: var(--fg-muted); text-align: center; font-size: 0.8125rem; }
.wm-error { color: var(--danger); font-size: 0.75rem; }
.wm-empty button { border: 1px solid var(--border); border-radius: .5rem; color: var(--fg); background: var(--bg); cursor: pointer; }
button:disabled { opacity: .55; cursor: default; }
@media (max-width: 640px) {
  .wm-main { flex: 1 1 calc(100% - 2rem); }
  .wm-row > svg { align-self: flex-start; margin-top: .2rem; }
}
@media (pointer: coarse) {
  .wm-row button { width: 44px; height: 44px; flex-basis: 44px; }
  .wm-row .wm-link { width: 44px; height: 44px; flex-basis: 44px; }
  .wm-form input, .wm-main input, .wm-toolbar input { min-height: 2.75rem; }
  .wm-path-row button, .wm-form button, .wm-toolbar button, .wm-empty button { min-height: 44px; min-width: 44px; }
}
</style>
