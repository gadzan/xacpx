<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { Check, ChevronDown, FolderOpen, Search } from "lucide-vue-next";
import type { ThreadEngine } from "../thread/store";
import { resolveThreadLocale, threadText, type ThreadLocale, type ThreadTextKey } from "../thread/text";
import {
  cleanWorkspacePathInput,
  deriveWorkspaceName,
  filterWorkspacesByKeyword,
  findWorkspaceByPath,
  isAbsoluteWorkspacePath,
  looksLikeRelativeWorkspacePath,
  normalizeWorkspacePath,
  type WorkspacePathRecord,
} from "../lib/workspace-path";
import DirectoryPicker from "./DirectoryPicker.vue";
import { measureDropdownPlacement } from "../lib/use-dropdown";

defineOptions({ inheritAttrs: false });

const props = withDefaults(defineProps<{
  modelValue: string;
  customPath?: string;
  workspaces: WorkspacePathRecord[];
  store: ThreadEngine;
  instanceId: string;
  locale?: ThreadLocale | string;
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
}>(), {
  customPath: "",
  locale: "en",
  placeholder: "",
  disabled: false,
  ariaLabel: "",
});

const emit = defineEmits<{
  "update:modelValue": [value: string];
  "update:customPath": [value: string];
}>();

const t = (key: ThreadTextKey, values?: Record<string, string>): string => {
  let value = threadText(key, resolveThreadLocale(props.locale));
  if (values) {
    for (const [name, replacement] of Object.entries(values)) {
      value = value.replace(`{${name}}`, replacement);
    }
  }
  return value;
};

let pickerSeq = 0;
const panelId = `workspace-picker-panel-${++pickerSeq}`;
const rootEl = ref<HTMLElement | null>(null);
const triggerEl = ref<HTMLButtonElement | null>(null);
const inputEl = ref<HTMLInputElement | null>(null);
const browseEl = ref<HTMLButtonElement | null>(null);
const open = ref(false);
const panelReady = ref(false);
const query = ref("");
const highlight = ref(-1);
const composing = ref(false);
const directoryOpen = ref(false);
const directoryAccepted = ref(false);
const optionElements = ref<Record<string, HTMLElement | null>>({});

const cleanQuery = computed(() => cleanWorkspacePathInput(query.value));
const queryIsAbsolute = computed(() => isAbsoluteWorkspacePath(cleanQuery.value));
const normalizedQueryPath = computed(() => queryIsAbsolute.value ? normalizeWorkspacePath(cleanQuery.value) : "");
const matchedWorkspace = computed(() => queryIsAbsolute.value
  ? findWorkspaceByPath(props.workspaces, normalizedQueryPath.value)
  : undefined);
const keywordMatches = computed(() => (
  queryIsAbsolute.value || !cleanQuery.value
    ? props.workspaces
    : filterWorkspacesByKeyword(props.workspaces, cleanQuery.value)
));
const visibleWorkspaces = computed(() => queryIsAbsolute.value ? props.workspaces : keywordMatches.value);
const invalidHint = computed(() => Boolean(cleanQuery.value)
  && !queryIsAbsolute.value
  && keywordMatches.value.length === 0
  && looksLikeRelativeWorkspacePath(cleanQuery.value));
const derivedName = computed(() => normalizedQueryPath.value
  ? deriveWorkspaceName(normalizedQueryPath.value, props.workspaces.map((workspace) => workspace.name))
  : "");
const selectedWorkspace = computed(() => props.workspaces.find((workspace) => workspace.id === props.modelValue));
const triggerDerivedName = computed(() => {
  const custom = props.customPath.trim();
  return custom ? deriveWorkspaceName(custom, props.workspaces.map((workspace) => workspace.name)) : "";
});
const triggerLabel = computed(() => {
  if (props.customPath.trim()) return `+ ${triggerDerivedName.value}`;
  if (selectedWorkspace.value) return selectedWorkspace.value.name;
  return props.placeholder || threadText("selectWorkspace", resolveThreadLocale(props.locale));
});
const triggerTitle = computed(() => {
  if (props.customPath.trim()) return props.customPath.trim();
  if (selectedWorkspace.value) return `${selectedWorkspace.value.name} — ${selectedWorkspace.value.cwd}`;
  return triggerLabel.value;
});
const status = computed<"none" | "reuse" | "create" | "invalid">(() => {
  if (!cleanQuery.value) return "none";
  if (queryIsAbsolute.value) return matchedWorkspace.value ? "reuse" : "create";
  return invalidHint.value ? "invalid" : "none";
});
const currentPathHint = computed(() => {
  if (queryIsAbsolute.value && normalizedQueryPath.value) return normalizedQueryPath.value;
  if (props.customPath.trim()) return normalizeWorkspacePath(props.customPath);
  if (selectedWorkspace.value?.cwd) return normalizeWorkspacePath(selectedWorkspace.value.cwd);
  return "";
});

function setOptionRef(id: string, element: unknown): void {
  optionElements.value[id] = element instanceof HTMLElement ? element : null;
}

function scrollHighlightedIntoView(): void {
  const workspace = visibleWorkspaces.value[highlight.value];
  if (!workspace) return;
  optionElements.value[workspace.id]?.scrollIntoView?.({ block: "nearest" });
}

function syncHighlight(): void {
  const list = visibleWorkspaces.value;
  if (status.value === "reuse" && matchedWorkspace.value) {
    highlight.value = list.findIndex((workspace) => workspace.id === matchedWorkspace.value!.id);
    return;
  }
  if (!cleanQuery.value) {
    highlight.value = list.findIndex((workspace) => workspace.id === props.modelValue);
    return;
  }
  if (queryIsAbsolute.value) {
    highlight.value = -1;
    return;
  }
  highlight.value = list.length ? 0 : -1;
}

// R2 (D1): the panel is viewport-fixed like SelectMenu's, because the
// absolute-in-scroll-body panel overflowed under the dialog footer where
// .thread-dialog-body clips it. measureDropdownPlacement reports whether the
// panel must flip above the trigger and the height it may occupy inside the
// nearest clipping box; jsdom reports zero geometry, so there the CSS
// defaults (below the trigger, no inline geometry) stay exactly as before.
const panelEl = ref<HTMLElement | null>(null);
interface PanelPlacement {
  upward: boolean;
  maxHeight: number | null;
  left: number;
  top: number;
  width: number;
}
const PANEL_GAP = 4;
const VIEWPORT_GAP = 8;
const PANEL_MIN_HEIGHT = 140;
const panelPlacement = ref<PanelPlacement | null>(null);
const panelStyle = computed<Record<string, string> | undefined>(() => {
  const placement = panelPlacement.value;
  if (!placement || typeof window === "undefined") return undefined;
  return {
    left: `${placement.left}px`,
    width: `${placement.width}px`,
    ...(placement.upward
      ? { bottom: `${window.innerHeight - placement.top}px` }
      : { top: `${placement.top}px` }),
    ...(placement.maxHeight !== null ? { maxHeight: `${placement.maxHeight}px` } : {}),
  };
});

function place(): void {
  const trigger = triggerEl.value;
  if (!trigger || typeof window === "undefined") { panelPlacement.value = null; return; }
  const rect = trigger.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) { panelPlacement.value = null; return; }
  const fit = measureDropdownPlacement(trigger, "bottom");
  const width = Math.min(Math.max(rect.width, PANEL_MIN_HEIGHT), Math.max(0, window.innerWidth - VIEWPORT_GAP * 2));
  const left = Math.min(Math.max(rect.left, VIEWPORT_GAP), Math.max(VIEWPORT_GAP, window.innerWidth - VIEWPORT_GAP - width));
  const top = fit.upward ? Math.max(VIEWPORT_GAP, rect.top - PANEL_GAP) : rect.bottom + PANEL_GAP;
  panelPlacement.value = { upward: fit.upward, maxHeight: fit.maxHeight, left, top, width };
}

function onScroll(event: Event): void {
  if (event.target instanceof Element && event.target.closest('[data-test="workspace-picker-panel"]')) return;
  place();
}

function onResizePlace(): void {
  place();
}

function releaseDialogContainingBlock(): void {
  // D1 root cause: .thread-dialog's entrance animation fills forwards with an
  // identity transform, which makes it the containing block for fixed
  // descendants — the viewport-fixed panel then anchors AND clips against
  // the dialog box instead of the viewport. The entrance has long finished
  // by the time a user opens this picker, so dropping the animation (never
  // restored: clearing it would replay the entrance) leaves the dialog
  // visually unchanged and the panel's containing block becomes the
  // full-viewport backdrop, where fixed coordinates match the viewport.
  const dialog = triggerEl.value?.closest(".thread-dialog");
  if (dialog instanceof HTMLElement) dialog.style.animation = "none";
}

function openPanel(): void {
  if (props.disabled) return;
  releaseDialogContainingBlock();
  panelReady.value = false;
  panelPlacement.value = null;
  open.value = true;
  query.value = props.customPath.trim();
  syncHighlight();
  window.addEventListener("scroll", onScroll, true);
  window.addEventListener("resize", onResizePlace);
  void nextTick(() => {
    panelReady.value = true;
    place();
    inputEl.value?.focus();
    scrollHighlightedIntoView();
  });
}

function closePanel(focusTrigger = true): void {
  if (!open.value) return;
  open.value = false;
  panelReady.value = false;
  panelPlacement.value = null;
  window.removeEventListener("scroll", onScroll, true);
  window.removeEventListener("resize", onResizePlace);
  highlight.value = -1;
  if (focusTrigger) void nextTick(() => triggerEl.value?.focus());
}

function togglePanel(): void {
  if (props.disabled) return;
  if (open.value) closePanel(true);
  else openPanel();
}

function selectWorkspace(id: string): void {
  const workspace = props.workspaces.find((entry) => entry.id === id);
  if (!workspace) return;
  emit("update:customPath", "");
  emit("update:modelValue", workspace.id);
  closePanel(true);
}

function stageCustomPath(): void {
  if (!queryIsAbsolute.value || !normalizedQueryPath.value) return;
  emit("update:customPath", normalizedQueryPath.value);
  emit("update:modelValue", "");
  closePanel(true);
}

function commitCurrent(): void {
  if (status.value === "invalid") return;
  if (status.value === "create") {
    const highlighted = visibleWorkspaces.value[highlight.value];
    if (highlighted) selectWorkspace(highlighted.id);
    else stageCustomPath();
    return;
  }
  if (status.value === "reuse" && matchedWorkspace.value) {
    const highlighted = visibleWorkspaces.value[highlight.value];
    selectWorkspace(highlighted?.id ?? matchedWorkspace.value.id);
    return;
  }
  const highlighted = visibleWorkspaces.value[highlight.value];
  if (highlighted) {
    selectWorkspace(highlighted.id);
    return;
  }
  if (!cleanQuery.value && props.modelValue.trim() && selectedWorkspace.value) {
    selectWorkspace(selectedWorkspace.value.id);
    return;
  }
  if (cleanQuery.value && visibleWorkspaces.value.length === 1) {
    selectWorkspace(visibleWorkspaces.value[0]!.id);
  }
}

function moveHighlight(direction: 1 | -1): void {
  const list = visibleWorkspaces.value;
  if (!list.length) {
    highlight.value = -1;
    return;
  }
  if (highlight.value < 0) {
    highlight.value = direction === 1 ? 0 : list.length - 1;
  } else {
    highlight.value = (highlight.value + direction + list.length) % list.length;
  }
  void nextTick(scrollHighlightedIntoView);
}

function onInput(): void {
  syncHighlight();
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape") {
    if (!open.value || directoryOpen.value) return;
    event.preventDefault();
    event.stopPropagation();
    closePanel(true);
    return;
  }
  if (!open.value) {
    if (event.key === "ArrowDown" && event.target === triggerEl.value) {
      event.preventDefault();
      openPanel();
    }
    return;
  }
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    event.stopPropagation();
    moveHighlight(event.key === "ArrowDown" ? 1 : -1);
    return;
  }
  if (event.key === "Enter") {
    if (event.isComposing || composing.value) return;
    event.preventDefault();
    event.stopPropagation();
    commitCurrent();
  }
}

function onOutsidePointerDown(event: PointerEvent): void {
  if (!open.value || directoryOpen.value) return;
  const target = event.target as Node | null;
  if (target && rootEl.value?.contains(target)) return;
  if (target && panelEl.value?.contains(target)) return;
  if (target instanceof Element && target.closest('[data-test="dp-dialog"]')) return;
  closePanel(false);
}

function openDirectory(): void {
  if (props.disabled) return;
  directoryAccepted.value = false;
  directoryOpen.value = true;
}

function onDirectoryConfirm(path: string): void {
  directoryAccepted.value = true;
  directoryOpen.value = false;
  const normalized = normalizeWorkspacePath(path);
  if (normalized) query.value = normalized;
  syncHighlight();
  void nextTick(() => inputEl.value?.focus());
}

function onDirectoryClose(): void {
  directoryOpen.value = false;
  if (directoryAccepted.value) {
    directoryAccepted.value = false;
    void nextTick(() => inputEl.value?.focus());
    return;
  }
  void nextTick(() => browseEl.value?.focus());
}

watch(visibleWorkspaces, (list) => {
  if (!open.value) return;
  if (highlight.value >= list.length) highlight.value = list.length ? 0 : -1;
});

watch(() => props.disabled, (disabled) => {
  if (disabled) {
    closePanel(false);
    directoryOpen.value = false;
  }
});

watch(() => props.instanceId, () => {
  closePanel(false);
  directoryOpen.value = false;
  query.value = "";
  highlight.value = -1;
});

onMounted(() => {
  document.addEventListener("pointerdown", onOutsidePointerDown, true);
});

onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onOutsidePointerDown, true);
  window.removeEventListener("scroll", onScroll, true);
  window.removeEventListener("resize", onResizePlace);
});
</script>

<template>
  <div ref="rootEl" class="wp-root" @keydown="onKeydown">
    <button
      ref="triggerEl"
      v-bind="$attrs"
      type="button"
      class="wp-trigger"
      :class="{ 'is-open': open, 'has-custom': Boolean(customPath.trim()) }"
      :data-selected="customPath.trim() ? '' : modelValue"
      :data-custom="customPath.trim() ? '1' : undefined"
      :aria-label="ariaLabel || t('workspace')"
      :aria-haspopup="'listbox'"
      :aria-expanded="open"
      :aria-controls="panelId"
      :title="triggerTitle"
      :disabled="disabled"
      @click="togglePanel"
    >
      <span class="wp-trigger-body">
        <span class="wp-trigger-name">{{ triggerLabel }}</span>
        <span v-if="customPath.trim()" class="wp-trigger-path" :title="customPath.trim()">{{ customPath.trim() }}</span>
      </span>
      <ChevronDown :size="16" class="wp-chevron" :class="{ 'is-open': open }" aria-hidden="true" />
    </button>

    <Transition name="ui-pop">
      <div
        v-if="open"
        ref="panelEl"
        :id="panelId"
        class="wp-panel select-panel"
        :class="{ 'is-ready': panelReady, 'is-upward': panelPlacement?.upward === true }"
        :style="panelStyle"
        data-test="workspace-picker-panel"
        role="dialog"
        :aria-label="ariaLabel || t('workspace')"
      >
        <div class="wp-search-row">
          <label class="wp-search-frame">
            <Search :size="14" class="wp-search-icon" aria-hidden="true" />
            <input
              ref="inputEl"
              v-model="query"
              type="search"
              data-test="workspace-picker-input"
              data-ring="container"
              :placeholder="t('workspaceSearchPlaceholder')"
              :aria-label="ariaLabel || t('workspace')"
              autocomplete="off"
              :disabled="disabled"
              @input="onInput"
              @compositionstart="composing = true"
              @compositionend="composing = false"
            />
          </label>
        </div>

        <div v-if="status === 'reuse' && matchedWorkspace" class="wp-status" data-test="workspace-picker-status">
          <span data-test="workspace-picker-reuse">{{ t("workspaceReuseExisting", { name: matchedWorkspace.name }) }}</span>
          <button
            type="button"
            class="wp-status-action"
            data-test="workspace-picker-use-existing"
            @click="selectWorkspace(matchedWorkspace.id)"
          >{{ t("workspaceUseExisting") }}</button>
        </div>
        <div v-else-if="status === 'create'" class="wp-status" data-test="workspace-picker-status">
          <span data-test="workspace-picker-create-hint">{{ t("workspaceCreateOnSubmit", { name: derivedName }) }}</span>
          <button
            type="button"
            class="wp-status-action"
            data-test="workspace-picker-use-path"
            @click="stageCustomPath"
          >{{ t("workspaceUsePath") }}</button>
        </div>
        <div v-else-if="status === 'invalid'" class="wp-status is-warn" data-test="workspace-picker-status">
          <span data-test="workspace-picker-warn">{{ t("workspaceInvalidPathHint") }}</span>
        </div>

        <div
          class="thin-scroll wp-list"
          role="listbox"
          :aria-label="ariaLabel || t('workspace')"
          data-test="workspace-picker-list"
        >
          <button
            v-for="(workspace, index) in visibleWorkspaces"
            :key="workspace.id"
            :ref="(element) => setOptionRef(workspace.id, element)"
            type="button"
            role="option"
            class="wp-option"
            :class="{
              'is-selected': workspace.id === modelValue,
              'is-highlighted': index === highlight,
            }"
            :data-test="'workspace-option'"
            :data-value="workspace.id"
            :data-highlighted="index === highlight ? 'true' : undefined"
            :aria-selected="workspace.id === modelValue"
            :title="`${workspace.name} — ${workspace.cwd}`"
            :disabled="disabled"
            @mousedown.prevent="selectWorkspace(workspace.id)"
          >
            <span class="wp-option-body">
              <span class="wp-option-name">{{ workspace.name }}</span>
              <span class="wp-option-path" :title="workspace.cwd">{{ workspace.cwd }}</span>
            </span>
            <span class="wp-option-check">
              <Check v-if="workspace.id === modelValue" :size="15" aria-hidden="true" />
            </span>
          </button>
          <p v-if="!visibleWorkspaces.length" class="wp-empty" data-test="workspace-picker-empty">
            {{ t("workspaceNoMatches") }}
          </p>
        </div>

        <div class="wp-footer">
          <button
            ref="browseEl"
            type="button"
            class="wp-browse"
            data-test="workspace-browse-folder"
            :disabled="disabled"
            @click="openDirectory"
          >
            <FolderOpen :size="15" aria-hidden="true" />
            <span>{{ t("workspaceBrowseFolder") }}</span>
          </button>
        </div>

        <DirectoryPicker
          v-if="directoryOpen"
          :store="store"
          :instance-id="instanceId"
          :initial-path="currentPathHint"
          :locale="locale"
          @confirm="onDirectoryConfirm"
          @close="onDirectoryClose"
        />
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.wp-root {
  position: relative;
  width: 100%;
  min-width: 0;
  font-weight: 500;
  letter-spacing: normal;
  text-transform: none;
}
.wp-trigger {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  width: 100%;
  min-width: 0;
  min-height: 2.25rem;
  box-sizing: border-box;
  border: 1px solid var(--hairline);
  border-radius: 0.5rem;
  background: var(--bg);
  color: var(--fg);
  padding: 0.3125rem 0.625rem;
  font: inherit;
  font-size: 0.8125rem;
  text-align: left;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.wp-trigger:hover,
.wp-trigger.is-open {
  border-color: var(--border-hover);
  background: var(--fill-hover);
}
.wp-trigger:focus-visible {
  border-color: var(--border-focus);
  outline: 2px solid var(--focus);
  outline-offset: 1px;
}
.wp-trigger:disabled {
  opacity: 0.55;
  cursor: default;
}
.wp-trigger-body {
  display: grid;
  flex: 1;
  min-width: 0;
  gap: 0.0625rem;
}
.wp-trigger-name,
.wp-trigger-path {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.wp-trigger-name {
  font-size: 0.8125rem;
  font-weight: 600;
  line-height: 1.35;
}
.wp-trigger-path {
  color: var(--fg-muted);
  font-family: var(--font-mono);
  font-size: 0.6875rem;
  font-weight: 400;
  line-height: 1.35;
}
.wp-chevron {
  flex: 0 0 auto;
  color: var(--fg-muted);
  transition: transform 140ms cubic-bezier(0.22, 1, 0.36, 1);
}
.wp-chevron.is-open {
  transform: rotate(180deg);
}
.wp-panel {
  /* R2 (D1): viewport-fixed so the dialog body's overflow clip and footer can
     never cover the panel; inline geometry (left/top or bottom, width,
     maxHeight) comes from place() and only exists in real browsers. z-index
     60 sits above the ThreadDialog backdrop (50) and below DirectoryPicker
     (95), so the browser picker always paints over this panel. */
  position: fixed;
  left: 0;
  right: auto;
  z-index: 60;
  width: auto;
  display: flex;
  flex-direction: column;
  min-width: 0;
  max-height: min(22rem, 65vh);
  overflow: hidden;
  border: 1px solid var(--hairline);
  border-radius: 10px;
  background: var(--raised);
  box-shadow: var(--shadow-pop);
  color: var(--fg);
  font-size: 0.8125rem;
  font-weight: 500;
  letter-spacing: normal;
  text-transform: none;
}
.wp-search-row {
  flex: 0 0 auto;
  padding: 0.5rem 0.5rem 0;
}
.wp-search-frame {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  min-width: 0;
  border: 1px solid var(--hairline);
  border-radius: 0.5rem;
  background: var(--bg);
  color: var(--fg-muted);
  padding: 0 0.5rem;
  transition: border-color 120ms ease;
}
.wp-search-frame:focus-within {
  border-color: var(--border-focus);
  outline: none;
  box-shadow: none;
}
.wp-search-icon {
  flex: 0 0 auto;
}
.wp-search-frame input {
  flex: 1;
  min-width: 0;
  height: 2.25rem;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: var(--fg);
  padding: 0;
  font: inherit;
  font-size: 0.8125rem;
  letter-spacing: normal;
  text-transform: none;
  outline: none;
  box-shadow: none;
}
.wp-search-frame input:focus,
.wp-search-frame input:focus-visible {
  border: 0;
  outline: none;
  box-shadow: none;
}
.wp-search-frame input::placeholder {
  color: var(--fg-muted);
}
.wp-status {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.25rem 0.5rem;
  min-width: 0;
  margin: 0.375rem 0.5rem 0;
  padding: 0.375rem 0.5rem;
  border-radius: 0.5rem;
  background: var(--bg);
  color: var(--fg-muted);
  font-size: 0.75rem;
  line-height: 1.4;
  overflow-wrap: anywhere;
}
.wp-status.is-warn {
  color: var(--warning);
  background: color-mix(in srgb, var(--warning) 8%, transparent);
}
.wp-status > span {
  min-width: 0;
  flex: 1 1 8rem;
}
.wp-status-action {
  flex: 0 0 auto;
  min-height: 1.75rem;
  border: 1px solid var(--hairline-strong);
  border-radius: 0.375rem;
  background: var(--surface);
  color: var(--fg);
  padding: 0 0.5rem;
  font: inherit;
  font-size: 0.75rem;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.wp-status-action:hover {
  border-color: var(--border-hover);
  background: var(--fill-hover);
}
.wp-status-action:focus-visible {
  border-color: var(--border-focus);
  outline: none;
}
.wp-list {
  flex: 1 1 auto;
  min-height: 0;
  max-height: 16rem;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 0.25rem;
}
.wp-option {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  width: 100%;
  min-width: 0;
  min-height: 2.125rem;
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  color: var(--fg);
  padding: 0.375rem 0.5rem;
  font: inherit;
  font-size: 0.8125rem;
  text-align: left;
  cursor: pointer;
  transition: background-color 100ms linear, transform 100ms cubic-bezier(0.22, 1, 0.36, 1);
}
.wp-option:hover {
  background: var(--fill-hover);
}
.wp-option.is-selected {
  background: var(--fill-strong);
  font-weight: 600;
}
.wp-option.is-highlighted {
  background: var(--fill-hover);
  box-shadow: inset 0 0 0 1px var(--hairline-strong);
}
.wp-option:active:not(:disabled) {
  transform: scale(0.985);
}
.wp-option:disabled {
  opacity: 0.55;
  cursor: default;
}
.wp-option-body {
  display: grid;
  flex: 1;
  min-width: 0;
  gap: 0.0625rem;
}
.wp-option-name,
.wp-option-path {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.wp-option-name {
  font-size: 0.8125rem;
  line-height: 1.35;
}
.wp-option-path {
  color: var(--fg-muted);
  font-family: var(--font-mono);
  font-size: 0.6875rem;
  font-weight: 400;
  line-height: 1.35;
}
.wp-option-check {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: 1rem;
  height: 1rem;
  color: var(--fg);
}
.wp-empty {
  margin: 0;
  padding: 1.25rem 0.5rem;
  color: var(--fg-muted);
  font-size: 0.75rem;
  text-align: center;
}
.wp-footer {
  flex: 0 0 auto;
  border-top: 1px solid var(--hairline);
  padding: 0.375rem;
}
.wp-browse {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.375rem;
  width: 100%;
  min-height: 2rem;
  border: 1px solid var(--hairline);
  border-radius: 0.5rem;
  background: var(--surface);
  color: var(--fg);
  padding: 0 0.625rem;
  font: inherit;
  font-size: 0.75rem;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.wp-browse:hover {
  border-color: var(--border-hover);
  background: var(--fill-hover);
}
.wp-browse:focus-visible {
  border-color: var(--border-focus);
  outline: none;
}
.wp-browse:disabled {
  opacity: 0.55;
  cursor: default;
}
@media (max-width: 600px), (pointer: coarse) {
  .wp-trigger {
    min-height: 2.75rem;
  }
  .wp-search-frame input {
    height: 2.75rem;
    font-size: 16px;
  }
  .wp-option {
    min-height: 2.75rem;
  }
  .wp-status-action,
  .wp-browse {
    min-height: 2.75rem;
  }
  .wp-panel {
    width: auto;
    max-height: min(24rem, 70vh);
  }
}
@media (prefers-reduced-motion: reduce) {
  .wp-trigger,
  .wp-chevron,
  .wp-option,
  .wp-status-action,
  .wp-browse {
    transition: none;
  }
  .wp-option:active:not(:disabled) {
    transform: none;
  }
}
</style>
