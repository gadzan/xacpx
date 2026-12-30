<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ArrowUp, ChevronRight, Folder, HardDrive, Home, LoaderCircle, RotateCw, Search, X } from "lucide-vue-next";
import { browseDirectory, type DirectoryBrowseResult, type DirectoryEntry } from "../lib/terminal-admin-api";
import { useModalA11y } from "../lib/use-modal-a11y";
import type { ThreadEngine } from "../thread/store";
import UiButton from "./UiButton.vue";

const props = withDefaults(defineProps<{
  store: ThreadEngine;
  instanceId: string;
  initialPath?: string;
  locale?: string;
}>(), { initialPath: "", locale: "en" });

const emit = defineEmits<{ confirm: [path: string]; close: [] }>();
const { t } = useI18n();
const dialog = ref<HTMLElement | null>(null);
const result = ref<DirectoryBrowseResult | null>(null);
const pathInput = ref(props.initialPath);
const search = ref("");
const loading = ref(false);
const error = ref("");
const unavailable = ref(false);
const lastAttempt = ref(props.initialPath);
let epoch = 0;
let disposed = false;

const copy = computed(() => props.locale.startsWith("zh")
  ? { path: "路径", retry: "重试" }
  : { path: "Path", retry: "Retry" });

const visible = computed<DirectoryEntry[]>(() => {
  const query = search.value.trim().toLowerCase();
  const entries = result.value?.entries?.filter((entry) => entry.isDir) ?? [];
  return query ? entries.filter((entry) => entry.name.toLowerCase().includes(query)) : entries;
});
const confirmDisabled = computed(() => loading.value || (unavailable.value ? !pathInput.value.trim() : !result.value));
const crumbs = computed(() => pathCrumbs(result.value?.currentPath ?? ""));

function pathCrumbs(path: string): Array<{ label: string; path: string }> {
  if (!path) return [];
  const drive = /^([A-Za-z]:)[\\/]/.exec(path);
  const unc = /^\\\\[^\\/]+[\\/][^\\/]+/.exec(path);
  const separator = path.includes("\\") ? "\\" : "/";
  let root = "";
  let rest = path;
  if (drive) {
    root = `${drive[1]}${separator}`;
    rest = path.slice(drive[0].length);
  } else if (unc) {
    root = `${unc[0]}${separator}`;
    rest = path.slice(unc[0].length);
  } else if (path.startsWith("/")) {
    root = "/";
    rest = path.slice(1);
  } else {
    return [{ label: path, path }];
  }
  const rows = [{ label: drive ? drive[1] : root.replace(/[\\/]+$/, "") || root, path: root }];
  let current = root;
  for (const part of rest.split(/[\\/]+/).filter(Boolean)) {
    current = current.endsWith(separator) ? `${current}${part}` : `${current}${separator}${part}`;
    rows.push({ label: part, path: current });
  }
  return rows;
}

function retry(): void {
  void navigate(lastAttempt.value || pathInput.value.trim() || result.value?.currentPath || undefined);
}

function close(): void {
  emit("close");
}

useModalA11y(dialog, close);

async function navigate(path?: string): Promise<void> {
  const requested = path?.trim() ?? "";
  const current = ++epoch;
  lastAttempt.value = requested;
  const accountEpoch = props.store.accountEpoch();
  loading.value = true;
  error.value = "";
  try {
    const response = await browseDirectory(props.store, {
      instanceId: props.instanceId,
      ...(requested ? { path: requested } : {}),
    });
    if (disposed || current !== epoch || accountEpoch !== props.store.accountEpoch()) return;
    if (response.ok) {
      unavailable.value = false;
      result.value = response.data;
      pathInput.value = response.data.currentPath;
      search.value = "";
    } else if (response.unavailable) {
      unavailable.value = true;
      result.value = null;
      pathInput.value = requested || pathInput.value || props.initialPath;
    } else {
      throw new Error(response.message);
    }
  } catch (cause) {
    if (disposed || current !== epoch || accountEpoch !== props.store.accountEpoch()) return;
    error.value = cause instanceof Error ? cause.message : String(cause);
    pathInput.value = requested || result.value?.currentPath || props.initialPath;
  } finally {
    if (!disposed && current === epoch) loading.value = false;
  }
}

function submitPath(): void {
  if (unavailable.value) {
    choose();
    return;
  }
  const path = pathInput.value.trim();
  if (path) void navigate(path);
}

function choose(): void {
  if (loading.value) return;
  const path = unavailable.value ? pathInput.value.trim() : result.value?.currentPath;
  if (!path) return;
  emit("confirm", path);
  emit("close");
}

watch(() => props.instanceId, () => {
  result.value = null;
  unavailable.value = false;
  error.value = "";
  search.value = "";
  pathInput.value = props.initialPath;
  void navigate(props.initialPath);
});
onMounted(() => void navigate(props.initialPath));
onBeforeUnmount(() => {
  disposed = true;
  epoch += 1;
});
</script>

<template>
  <Teleport to="body">
    <div class="directory-picker-scrim" @click.self="close">
      <section
        ref="dialog"
        class="directory-picker-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="directory-picker-title"
        data-test="dp-dialog"
        tabindex="-1"
      >
        <header class="directory-picker-header">
          <h2 id="directory-picker-title">{{ t("dirPicker.title") }}</h2>
          <button type="button" :aria-label="t('common.close')" :title="t('common.close')" data-test="dp-close" @click="close"><X :size="16" /></button>
        </header>

        <div v-if="unavailable" class="directory-picker-fallback" data-test="dp-fallback">
          <p>{{ t("dirPicker.pluginRequired") }}</p>
          <input
            v-model="pathInput"
            data-test="dp-path"
            :placeholder="t('dirPicker.pathPlaceholder')"
            :title="pathInput"
            @input="error = ''"
            @keydown.enter.prevent="submitPath"
          />
        </div>

        <template v-else>
          <div class="directory-picker-path">
            <input
              v-model="pathInput"
              data-test="dp-path"
              :placeholder="t('dirPicker.pathPlaceholder')"
              :title="pathInput"
              @input="error = ''"
              @keydown.enter.prevent="submitPath"
            />
            <button type="button" data-test="dp-home" :title="result?.home ? `${t('dirPicker.home')}: ${result.home}` : t('dirPicker.home')" :aria-label="t('dirPicker.home')" @click="void navigate(result?.home)">
              <Home :size="14" />
            </button>
            <button
              type="button"
              data-test="dp-up"
              :title="result?.parentPath ? `${t('dirPicker.up')}: ${result.parentPath}` : t('dirPicker.up')"
              :aria-label="t('dirPicker.up')"
              :disabled="!result?.parentPath"
              @click="void navigate(result?.parentPath)"
            >
              <ArrowUp :size="14" />
            </button>
          </div>

          <nav v-if="crumbs.length" class="directory-picker-crumbs" :aria-label="copy.path" data-test="dp-crumbs">
            <template v-for="(crumb, index) in crumbs" :key="crumb.path">
              <span class="directory-picker-crumb-group">
                <ChevronRight v-if="index > 0" :size="12" class="directory-picker-crumb-sep" aria-hidden="true" />
                <button
                  type="button"
                  data-test="dp-crumb"
                  :data-crumb-path="crumb.path"
                  :title="crumb.path"
                  :aria-current="index === crumbs.length - 1 ? 'page' : undefined"
                  :disabled="loading || crumb.path === result?.currentPath"
                  @click="void navigate(crumb.path)"
                >
                  <HardDrive v-if="index === 0" :size="12" />
                  <span>{{ crumb.label }}</span>
                </button>
              </span>
            </template>
          </nav>

          <div v-if="result?.roots.length" class="directory-picker-roots" data-test="dp-roots">
            <button
              v-for="(root, index) in result.roots"
              :key="root"
              type="button"
              :data-test="`dp-root-${index}`"
              :class="{ active: root === result.currentPath }"
              @click="void navigate(root)"
            >
              <HardDrive :size="12" />{{ root }}
            </button>
          </div>

          <div class="directory-picker-search">
            <Search :size="14" />
            <input v-model="search" data-test="dp-search" :placeholder="t('dirPicker.search')" />
          </div>

          <div v-if="!error || result" class="directory-picker-list" role="listbox" :aria-label="t('dirPicker.title')" :aria-busy="loading">
            <p v-if="loading" class="directory-picker-empty directory-picker-loading" role="status">
              <LoaderCircle :size="14" class="directory-picker-spin" aria-hidden="true" />{{ t("dirPicker.loading") }}
            </p>
            <template v-else>
              <button
                v-for="entry in visible"
                :key="entry.path"
                type="button"
                role="option"
                :data-test="`dp-dir-${entry.name}`"
                :title="entry.path"
                :disabled="!entry.readable"
                @click="void navigate(entry.path)"
              >
                <Folder :size="14" />
                <span>{{ entry.name }}</span>
              </button>
              <p v-if="!visible.length && !error" class="directory-picker-empty">{{ t("dirPicker.empty") }}</p>
              <p v-if="result?.truncated" class="directory-picker-truncated" data-test="dp-truncated">{{ t("dirPicker.truncated") }}</p>
            </template>
          </div>
        </template>

        <div v-if="error" class="directory-picker-error" data-test="dp-error" role="alert">
          <span>{{ t("dirPicker.loadFailed") }} · {{ error }}</span>
          <button type="button" data-test="dp-retry" @click="retry">
            <RotateCw :size="12" />{{ copy.retry }}
          </button>
        </div>

        <footer class="directory-picker-actions">
          <UiButton variant="secondary" data-test="dp-cancel" @click="close">{{ t("common.cancel") }}</UiButton>
          <UiButton data-test="dp-confirm" :disabled="confirmDisabled" @click="choose">
            {{ t("dirPicker.chooseCurrent") }}
          </UiButton>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.directory-picker-scrim {
  position: fixed;
  inset: 0;
  z-index: 95;
  display: grid;
  place-items: center;
  padding: 1rem;
  background: color-mix(in srgb, var(--bg) 62%, transparent);
  backdrop-filter: none;
}
.directory-picker-panel {
  display: flex;
  flex-direction: column;
  width: min(100%, 34rem);
  min-width: 0;
  max-height: min(85vh, 42rem);
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--surface);
  box-shadow: var(--shadow-dialog);
}
.directory-picker-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  padding: 0.75rem 1rem;
  border-bottom: 1px solid var(--border);
}
.directory-picker-header h2 { margin: 0; color: var(--fg); font-size: 1rem; }
.directory-picker-header button {
  display: grid;
  width: 1.75rem;
  height: 1.75rem;
  place-items: center;
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}
.directory-picker-header button:hover { background: var(--bg); color: var(--fg); }
.directory-picker-path { display: flex; gap: 0.375rem; padding: 0.75rem 1rem 0; }
.directory-picker-crumbs {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.125rem;
  min-width: 0;
  padding: 0.375rem 1rem 0;
}
.directory-picker-crumb-group {
  display: inline-flex;
  align-items: center;
  gap: 0.125rem;
  min-width: 0;
  max-width: 100%;
}
.directory-picker-crumb-group button { flex: 0 1 auto; }
.directory-picker-crumbs button {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  min-width: 0;
  max-width: 100%;
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  color: var(--fg-muted);
  padding: 0.1875rem 0.375rem;
  font: inherit;
  font-size: 0.75rem;
  text-align: left;
  cursor: pointer;
}
.directory-picker-crumbs button:hover { background: var(--bg); color: var(--fg); }
.directory-picker-crumbs button:disabled { cursor: default; }
.directory-picker-crumbs button[aria-current="page"] { color: var(--fg); font-weight: 600; opacity: 1; }
.directory-picker-crumbs button span { min-width: 0; overflow-wrap: anywhere; word-break: break-word; }
.directory-picker-crumbs svg { flex: 0 0 auto; }
.directory-picker-crumb-sep { color: var(--fg-subtle); }
.directory-picker-path input,
.directory-picker-fallback input,
.directory-picker-search input {
  min-width: 0;
  flex: 1;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--bg);
  color: var(--fg);
  padding: 0.4375rem 0.625rem;
  font: inherit;
  font-size: 0.8125rem;
}
.directory-picker-path button {
  display: grid;
  width: 2rem;
  place-items: center;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--bg);
  color: var(--fg-muted);
  cursor: pointer;
}
.directory-picker-path button:disabled { opacity: 0.4; cursor: default; }
.directory-picker-roots { display: flex; flex-wrap: wrap; gap: 0.25rem; padding: 0.5rem 1rem 0; }
.directory-picker-roots button {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  max-width: 100%;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg);
  color: var(--fg-muted);
  padding: 0.125rem 0.5rem;
  font: inherit;
  font-size: 0.6875rem;
  overflow-wrap: anywhere;
  cursor: pointer;
}
.directory-picker-roots button.active { border-color: var(--border-hover); background: var(--fill-strong); color: var(--fg); font-weight: 600; }
.directory-picker-search { display: flex; align-items: center; gap: 0.375rem; padding: 0.5rem 1rem 0; color: var(--fg-muted); }
.directory-picker-list { flex: 1; min-height: 10rem; overflow-y: auto; padding: 0.5rem; }
.directory-picker-list button {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  width: 100%;
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  color: var(--fg);
  padding: 0.4375rem 0.625rem;
  text-align: left;
  font: inherit;
  font-size: 0.8125rem;
  cursor: pointer;
}
.directory-picker-list button:hover { background: var(--bg); }
.directory-picker-list button:disabled { opacity: 0.45; cursor: not-allowed; }
.directory-picker-list svg { flex: 0 0 auto; color: var(--fg-muted); }
.directory-picker-list span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.directory-picker-empty { margin: 0; padding: 2rem 0; color: var(--fg-muted); text-align: center; font-size: 0.8125rem; }
.directory-picker-loading { display: flex; align-items: center; justify-content: center; gap: 0.375rem; }
.directory-picker-truncated { margin: 0; padding: 0.5rem; color: var(--fg-muted); font-size: 0.6875rem; font-style: italic; }
.directory-picker-fallback { display: grid; gap: 0.5rem; padding: 1rem; }
.directory-picker-fallback p { margin: 0; color: var(--fg-muted); font-size: 0.8125rem; line-height: 1.5; }
.directory-picker-error {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  margin: 0 1rem 0.5rem;
  color: var(--danger);
  font-size: 0.75rem;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.directory-picker-error > span { min-width: 0; flex: 1 1 12rem; }
.directory-picker-error button {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 0.25rem;
  min-height: 1.75rem;
  border: 1px solid color-mix(in srgb, var(--danger) 30%, var(--border));
  border-radius: 0.375rem;
  background: color-mix(in srgb, var(--danger) 6%, var(--surface));
  color: var(--danger);
  padding: 0 0.5rem;
  font: inherit;
  font-size: 0.75rem;
  cursor: pointer;
}
.directory-picker-error button:hover { background: color-mix(in srgb, var(--danger) 12%, var(--surface)); }
.directory-picker-actions { display: flex; justify-content: flex-end; gap: 0.5rem; padding: 0.75rem 1rem; border-top: 1px solid var(--border); }
.directory-picker-spin { animation: directory-picker-spin 0.9s linear infinite; }
@keyframes directory-picker-spin { to { transform: rotate(360deg); } }
@media (max-width: 720px), (pointer: coarse) {
  .directory-picker-header button,
  .directory-picker-path button,
  .directory-picker-crumbs button,
  .directory-picker-roots button,
  .directory-picker-list button,
  .directory-picker-error button {
    min-height: 2.75rem;
  }
  .directory-picker-header button { width: 2.75rem; height: 2.75rem; }
  .directory-picker-path button { width: 2.75rem; }
  .directory-picker-path input,
  .directory-picker-fallback input,
  .directory-picker-search input { min-height: 2.75rem; }
  .directory-picker-crumbs { gap: 0.125rem 0.25rem; }
}
@media (max-width: 420px) {
  .directory-picker-scrim { padding: 0.5rem; }
  .directory-picker-panel { max-height: calc(100dvh - 1rem); }
  .directory-picker-path { padding: 0.625rem 0.75rem 0; }
  .directory-picker-crumbs { padding: 0.375rem 0.75rem 0; }
  .directory-picker-roots { padding: 0.5rem 0.75rem 0; }
  .directory-picker-search { padding: 0.5rem 0.75rem 0; }
  .directory-picker-error { margin: 0 0.75rem 0.5rem; }
  .directory-picker-actions { padding: 0.625rem 0.75rem; }
}
@media (prefers-reduced-motion: reduce) {
  .directory-picker-spin { animation: none; }
}
</style>
