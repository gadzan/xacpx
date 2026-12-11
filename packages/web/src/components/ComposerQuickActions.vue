<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref } from "vue";
import { Check } from "lucide-vue-next";
import type { QuickActionChoice, QuickActionEntry } from "../lib/quick-actions";

/**
 * Host-owned chip row for composer quick actions. Every chip comes from the
 * registry, so the official set and a plugin contribution render identically
 * and disappear the moment their owner unregisters. When one action has more
 * than one live implementation, a small chooser lets the user pin this thread's
 * implementation (or return to whatever wins by priority) without touching
 * any plugin switch.
 */
const props = defineProps<{
  actions: readonly QuickActionEntry[];
  /** Live implementations per contested action; absent means nothing to choose. */
  providers?: Readonly<Record<string, readonly QuickActionEntry[]>>;
  choices?: Readonly<Record<string, QuickActionChoice>>;
  locale?: string;
  disabled?: boolean;
}>();

const emit = defineEmits<{
  pick: [action: QuickActionEntry];
  choose: [id: string, choice: QuickActionChoice];
}>();

const zh = computed(() => props.locale === "zh");
const heading = computed(() => (zh.value ? "推荐指令" : "Suggested"));
const chooseLabel = computed(() => (zh.value ? "选择实现" : "Choose implementation"));
const defaultLabel = computed(() => (zh.value ? "使用默认" : "Use default"));
const defaultHint = computed(() => (zh.value ? "由优先级决定" : "Decided by priority"));
const currentLabel = computed(() => (zh.value ? "当前使用" : "Current"));

function hint(action: QuickActionEntry): string {
  return action.description ? `${action.label} — ${action.description}` : action.label;
}

function ownerLabel(action: QuickActionEntry): string {
  return action.pluginId;
}

const openMenuId = ref<string | null>(null);
const highlight = ref(0);
const triggerRefs = ref(new Map<string, HTMLButtonElement>());
const optionRefs = ref(new Map<string, HTMLButtonElement>());

function providersOf(id: string): readonly QuickActionEntry[] {
  return props.providers?.[id] ?? [];
}

function hasChoice(id: string): boolean {
  const rivals = providersOf(id);
  return rivals.length > 1;
}

function currentOwner(action: QuickActionEntry): string {
  return action.pluginId;
}

function isPinned(action: QuickActionEntry): boolean {
  const choice = props.choices?.[action.id];
  return typeof choice === "object" && choice !== null && choice.pluginId === action.pluginId;
}

function setTrigger(id: string, el: unknown): void {
  if (el instanceof HTMLButtonElement) triggerRefs.value.set(id, el);
  else triggerRefs.value.delete(id);
}

function setOption(key: string, el: unknown): void {
  if (el instanceof HTMLButtonElement) optionRefs.value.set(key, el);
  else optionRefs.value.delete(key);
}

function closeMenu(focusTrigger = true): void {
  const id = openMenuId.value;
  openMenuId.value = null;
  if (focusTrigger && id) triggerRefs.value.get(id)?.focus();
}

function toggleMenu(id: string): void {
  if (props.disabled) return;
  if (openMenuId.value === id) {
    closeMenu();
    return;
  }
  openMenuId.value = id;
  highlight.value = 0;
  void nextTick(() => focusOption(id, 0));
}

function optionKey(id: string, owner: string): string {
  return `${id}\u0000${owner}`;
}

function focusOption(id: string, index: number): void {
  const rivals = providersOf(id);
  const option = rivals[index] ?? rivals[0];
  if (!option) return;
  optionRefs.value.get(optionKey(id, option.pluginId))?.focus();
  highlight.value = rivals.indexOf(option);
}

function syncHighlightFromFocus(id: string): void {
  const rivals = providersOf(id);
  const owner = document.activeElement instanceof HTMLElement ? document.activeElement.getAttribute("data-action-owner") : undefined;
  const index = owner ? rivals.findIndex((entry) => entry.pluginId === owner) : -1;
  if (index >= 0) highlight.value = index;
}

function moveHighlight(id: string, delta: number): void {
  const rivals = providersOf(id);
  if (!rivals.length) return;
  const active = document.activeElement instanceof HTMLElement ? document.activeElement.getAttribute("data-action-owner") : undefined;
  const current = active ? rivals.findIndex((entry) => entry.pluginId === active) : highlight.value;
  const next = ((current >= 0 ? current : highlight.value) + delta + rivals.length) % rivals.length;
  highlight.value = next;
  void nextTick(() => focusOption(id, next));
}

function chooseOwner(id: string, owner: string): void {
  emit("choose", id, { pluginId: owner });
  closeMenu();
}

function chooseDefault(id: string): void {
  emit("choose", id, "fallback");
  closeMenu();
}

function moveHighlightWrapped(id: string, delta: number): void {
  const rivals = providersOf(id);
  if (!rivals.length) return;
  const active = document.activeElement instanceof HTMLElement ? document.activeElement.getAttribute("data-action-owner") : undefined;
  const current = active ? rivals.findIndex((entry) => entry.pluginId === active) : highlight.value;
  const next = ((current >= 0 ? current : highlight.value) + delta + rivals.length) % rivals.length;
  highlight.value = next;
  void nextTick(() => focusOption(id, next));
}

function onMenuKeydown(event: KeyboardEvent, id: string): void {
  // Enter/Space activate the focused option natively; only handle navigation here.
  if (event.key === "Enter" || event.key === " ") return;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    // The focused option's own handler runs first and bubbles here; move from
    // there, but the wrapped call below is the only thing that moves focus.
    event.preventDefault();
    event.stopPropagation();
    moveHighlightWrapped(id, event.key === "ArrowDown" ? 1 : -1);
    return;
  }
  if (event.key === "Escape") {
    event.preventDefault();
    closeMenu();
  } else if (event.key === "ArrowDown") {
    event.preventDefault();
    moveHighlight(id, 1);
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    moveHighlight(id, -1);
  } else if (event.key === "Home") {
    event.preventDefault();
    highlight.value = 0;
    void nextTick(() => focusOption(id, 0));
  } else if (event.key === "End") {
    event.preventDefault();
    const last = providersOf(id).length - 1;
    highlight.value = last;
    void nextTick(() => focusOption(id, last));
  }
}

function onDocumentPointerDown(event: PointerEvent): void {
  if (!openMenuId.value) return;
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest("[data-quick-action-menu]")) return;
  closeMenu(false);
}

if (typeof document !== "undefined") {
  document.addEventListener("pointerdown", onDocumentPointerDown, true);
}

onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onDocumentPointerDown, true);
});
</script>

<template>
  <div v-if="actions.length" class="composer-quick-actions" data-test="composer-quick-actions">
    <span class="composer-quick-actions-title" aria-hidden="true">{{ heading }}</span>
    <div class="composer-quick-actions-row">
      <span
        v-for="action in actions"
        :key="`${action.pluginId}:${action.id}`"
        class="composer-quick-action-wrap"
        data-quick-action-menu
      >
        <button
          type="button"
          class="composer-quick-action"
          data-test="composer-quick-action"
          :data-action-id="action.id"
          :data-action-owner="action.pluginId"
          :aria-label="hint(action)"
          :title="hint(action)"
          :disabled="disabled"
          @click="emit('pick', action)"
        >
          {{ action.label }}
        </button>
        <button
          v-if="hasChoice(action.id)"
          :ref="(el) => setTrigger(action.id, el)"
          type="button"
          class="composer-quick-action-choose"
          data-test="composer-quick-action-choose"
          :data-action-id="action.id"
          :aria-haspopup="true"
          :aria-expanded="openMenuId === action.id"
          :aria-label="`${chooseLabel}: ${action.label}`"
          :title="chooseLabel"
          :disabled="disabled"
          @click="toggleMenu(action.id)"
          @keydown.esc="closeMenu()"
        >
          <span aria-hidden="true">▾</span>
        </button>
        <span
          v-if="openMenuId === action.id"
          class="composer-quick-action-menu"
          role="menu"
          data-test="composer-quick-action-menu"
          :data-action-id="action.id"
          @keydown="onMenuKeydown($event, action.id)"
          @focusin="syncHighlightFromFocus(action.id)"
        >
          <span class="composer-quick-action-menu-title" aria-hidden="true">{{ chooseLabel }}</span>
          <button
            v-for="(rival, index) in providersOf(action.id)"
            :key="rival.pluginId"
            :ref="(el) => setOption(optionKey(action.id, rival.pluginId), el)"
            type="button"
            class="composer-quick-action-option"
            role="menuitemradio"
            :aria-checked="currentOwner(action) === rival.pluginId"
            :data-action-id="action.id"
            :data-action-owner="rival.pluginId"
            data-test="composer-quick-action-option"
            tabindex="-1"
            @click="chooseOwner(action.id, rival.pluginId)"
            @focus="highlight = index"
            @keydown="onMenuKeydown($event, action.id)"
          >
            <span class="composer-quick-action-option-label">{{ rival.label }}</span>
            <span class="composer-quick-action-option-owner">{{ ownerLabel(rival) }}</span>
            <Check
              v-if="currentOwner(action) === rival.pluginId"
              :size="13"
              class="composer-quick-action-option-check"
              aria-hidden="true"
            />
          </button>
          <button
            v-if="isPinned(action)"
            type="button"
            class="composer-quick-action-option"
            role="menuitem"
            data-test="composer-quick-action-default"
            :data-action-id="action.id"
            tabindex="-1"
            @click="chooseDefault(action.id)"
            @keydown="onMenuKeydown($event, action.id)"
          >
            <span class="composer-quick-action-option-label">{{ defaultLabel }}</span>
            <span class="composer-quick-action-option-owner">{{ defaultHint }}</span>
          </button>
          <span v-else class="composer-quick-action-current">{{ currentLabel }}: {{ currentOwner(action) }}</span>
        </span>
      </span>
    </div>
  </div>
</template>

<style scoped>
.composer-quick-actions {
  display: flex;
  align-items: baseline;
  gap: 0.5rem;
  min-width: 0;
  padding: 0 0.125rem 0.375rem;
}
.composer-quick-actions-title {
  flex: 0 0 auto;
  color: var(--muted);
  font-size: 0.625rem;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.composer-quick-actions-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.375rem 0.375rem;
  min-width: 0;
}
.composer-quick-action-wrap {
  position: relative;
  display: inline-flex;
  flex: 0 0 auto;
}
.composer-quick-action {
  flex: 0 0 auto;
  max-width: 15rem;
  min-height: 1.5rem;
  padding: 0.1875rem 0.5rem;
  border: 1px solid var(--hairline-strong);
  border-radius: 999px;
  background: var(--surface);
  color: var(--fg);
  font: inherit;
  font-size: 0.6875rem;
  font-weight: 550;
  line-height: 1.35;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
  transition: border-color 120ms ease, background-color 120ms ease, transform 120ms ease;
}
.composer-quick-action:hover:not(:disabled) {
  border-color: color-mix(in srgb, var(--accent) 55%, var(--hairline-strong));
  background: color-mix(in srgb, var(--accent) 6%, var(--surface));
}
.composer-quick-action:active:not(:disabled) {
  transform: scale(0.97);
}
.composer-quick-action:disabled {
  opacity: 0.55;
  cursor: default;
}
.composer-quick-action:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.composer-quick-action-choose {
  flex: 0 0 auto;
  align-self: center;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.25rem;
  min-height: 1.5rem;
  margin-left: -1.375rem;
  margin-right: 0.125rem;
  padding: 0;
  border: none;
  border-radius: 999px;
  background: transparent;
  color: var(--muted);
  font: inherit;
  font-size: 0.625rem;
  line-height: 1;
  cursor: pointer;
}
.composer-quick-action-choose:hover:not(:disabled) {
  color: var(--fg);
}
.composer-quick-action-choose:disabled {
  opacity: 0.55;
  cursor: default;
}
.composer-quick-action-choose:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.composer-quick-action-menu {
  position: absolute;
  top: calc(100% + 0.25rem);
  left: 0;
  z-index: 40;
  display: flex;
  flex-direction: column;
  gap: 0.125rem;
  min-width: 11rem;
  max-width: min(18rem, calc(100vw - 2rem));
  padding: 0.375rem;
  border: 1px solid var(--hairline-strong);
  border-radius: 0.625rem;
  background: var(--surface);
  color: var(--fg);
  box-shadow: var(--shadow-glass-composer, 0 8px 24px rgb(0 0 0 / 0.18));
}
.composer-quick-action-menu-title {
  padding: 0.125rem 0.375rem 0.25rem;
  color: var(--muted);
  font-size: 0.625rem;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.composer-quick-action-option {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  width: 100%;
  min-height: 1.75rem;
  padding: 0.25rem 0.5rem;
  border: none;
  border-radius: 0.375rem;
  background: transparent;
  color: var(--fg);
  font: inherit;
  font-size: 0.75rem;
  line-height: 1.35;
  text-align: left;
  cursor: pointer;
}
.composer-quick-action-option:hover,
.composer-quick-action-option:focus-visible {
  background: color-mix(in srgb, var(--accent) 6%, var(--surface));
}
.composer-quick-action-option:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
.composer-quick-action-option-label {
  font-weight: 550;
}
.composer-quick-action-option-owner {
  color: var(--muted);
  font-size: 0.6875rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.composer-quick-action-option-check {
  flex: 0 0 auto;
  margin-left: auto;
  color: var(--accent);
}
.composer-quick-action-current {
  padding: 0.25rem 0.375rem 0.125rem;
  color: var(--muted);
  font-size: 0.6875rem;
}
/* Narrow screens swipe instead of stacking: the composer keeps its height. */
@media (max-width: 600px) {
  .composer-quick-action-menu {
    left: auto;
    right: 0;
  }
  .composer-quick-action {
    min-height: 2rem;
  }
  .composer-quick-action-choose {
    min-height: 2rem;
    width: 1.5rem;
    margin-left: -1.625rem;
  }
  .composer-quick-actions-title {
    display: none;
  }
  .composer-quick-actions {
    padding-left: 0;
  }
  .composer-quick-actions-row {
    flex-wrap: nowrap;
    overflow-x: auto;
    overscroll-behavior-x: contain;
    scrollbar-width: none;
    padding-bottom: 0.125rem;
  }
  .composer-quick-actions-row::-webkit-scrollbar {
    display: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .composer-quick-action {
    transition: none;
  }
  .composer-quick-action:active:not(:disabled) {
    transform: none;
  }
  .composer-quick-action-choose {
    transition: none;
  }
}
@media (pointer: coarse) {
  .composer-quick-action {
    min-height: 2rem;
  }
  .composer-quick-action-choose {
    min-height: 2rem;
    width: 1.5rem;
    margin-left: -1.625rem;
  }
}
</style>
