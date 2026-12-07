<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ArrowUp, Folder, HardDrive, Home, Search, X } from "lucide-vue-next";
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
let epoch = 0;

const visible = computed<DirectoryEntry[]>(() => {
  const query = search.value.trim().toLowerCase();
  const entries = result.value?.entries?.filter((entry) => entry.isDir) ?? [];
  return query ? entries.filter((entry) => entry.name.toLowerCase().includes(query)) : entries;
});
const confirmDisabled = computed(() => loading.value || (unavailable.value ? !pathInput.value.trim() : !result.value));

function close(): void {
  emit("close");
}

useModalA11y(dialog, close);

async function navigate(path?: string): Promise<void> {
  const current = ++epoch;
  const accountEpoch = props.store.accountEpoch();
  loading.value = true;
  error.value = "";
  try {
    const response = await browseDirectory(props.store, {
      instanceId: props.instanceId,
      ...(path?.trim() ? { path: path.trim() } : {}),
    });
    if (current !== epoch || accountEpoch !== props.store.accountEpoch()) return;
    if (response.ok) {
      unavailable.value = false;
      result.value = response.data;
      pathInput.value = response.data.currentPath;
    } else if (response.unavailable) {
      unavailable.value = true;
      result.value = null;
      if (!pathInput.value) pathInput.value = props.initialPath;
    } else {
      throw new Error(response.message);
    }
  } catch (cause) {
    if (current !== epoch) return;
    error.value = cause instanceof Error ? cause.message : String(cause);
    if (result.value) pathInput.value = result.value.currentPath;
  } finally {
    if (current === epoch) loading.value = false;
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

watch(() => props.instanceId, () => void navigate(props.initialPath));
onMounted(() => void navigate(props.initialPath));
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
          <button type="button" :aria-label="t('common.close')" data-test="dp-close" @click="close"><X :size="16" /></button>
        </header>

        <div v-if="unavailable" class="directory-picker-fallback" data-test="dp-fallback">
          <p>{{ t("dirPicker.pluginRequired") }}</p>
          <input
            v-model="pathInput"
            data-test="dp-path"
            :placeholder="t('dirPicker.pathPlaceholder')"
            @keydown.enter.prevent="submitPath"
          />
        </div>

        <template v-else>
          <div class="directory-picker-path">
            <input
              v-model="pathInput"
              data-test="dp-path"
              :placeholder="t('dirPicker.pathPlaceholder')"
              @keydown.enter.prevent="submitPath"
            />
            <button type="button" data-test="dp-home" :title="t('dirPicker.home')" :aria-label="t('dirPicker.home')" @click="void navigate(result?.home)">
              <Home :size="14" />
            </button>
            <button
              type="button"
              data-test="dp-up"
              :title="t('dirPicker.up')"
              :aria-label="t('dirPicker.up')"
              :disabled="!result?.parentPath"
              @click="void navigate(result?.parentPath)"
            >
              <ArrowUp :size="14" />
            </button>
          </div>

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

          <div class="directory-picker-list" role="listbox" :aria-label="t('dirPicker.title')">
            <p v-if="loading" class="directory-picker-empty">{{ t("dirPicker.loading") }}</p>
            <template v-else>
              <button
                v-for="entry in visible"
                :key="entry.path"
                type="button"
                role="option"
                :data-test="`dp-dir-${entry.name}`"
                :disabled="!entry.readable"
                @click="void navigate(entry.path)"
              >
                <Folder :size="14" />
                <span>{{ entry.name }}</span>
              </button>
              <p v-if="!visible.length" class="directory-picker-empty">{{ t("dirPicker.empty") }}</p>
              <p v-if="result?.truncated" class="directory-picker-truncated" data-test="dp-truncated">{{ t("dirPicker.truncated") }}</p>
            </template>
          </div>
        </template>

        <p v-if="error" class="directory-picker-error" data-test="dp-error">{{ error }}</p>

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
  backdrop-filter: blur(6px);
}
.directory-picker-panel {
  display: flex;
  flex-direction: column;
  width: min(100%, 34rem);
  max-height: min(85vh, 42rem);
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 0.875rem;
  background: var(--surface);
  box-shadow: 0 24px 80px rgb(0 0 0 / 28%);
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
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg);
  color: var(--fg-muted);
  padding: 0.125rem 0.5rem;
  font: inherit;
  font-size: 0.6875rem;
  cursor: pointer;
}
.directory-picker-roots button.active { border-color: var(--accent); color: var(--accent); }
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
.directory-picker-list span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.directory-picker-empty { margin: 0; padding: 2rem 0; color: var(--fg-muted); text-align: center; font-size: 0.8125rem; }
.directory-picker-truncated { margin: 0; padding: 0.5rem; color: var(--fg-muted); font-size: 0.6875rem; font-style: italic; }
.directory-picker-fallback { display: grid; gap: 0.5rem; padding: 1rem; }
.directory-picker-fallback p { margin: 0; color: var(--fg-muted); font-size: 0.8125rem; line-height: 1.5; }
.directory-picker-error { margin: 0 1rem 0.5rem; color: var(--danger); font-size: 0.75rem; }
.directory-picker-actions { display: flex; justify-content: flex-end; gap: 0.5rem; padding: 0.75rem 1rem; border-top: 1px solid var(--border); }
</style>
