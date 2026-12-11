<script setup lang="ts">
import { computed, nextTick, reactive, watch } from "vue";
import { Check } from "lucide-vue-next";
import { measureDropdownPlacement, useDropdown } from "../lib/use-dropdown";
import type { QuickActionChoice, QuickActionEntry } from "../lib/quick-actions";

/**
 * Host-owned chip row for composer quick actions. Every chip comes from the
 * registry, so the official set and a plugin contribution render identically
 * and disappear the moment their owner unregisters. When one action has more
 * than one live implementation, the same dropdown behaviour every picker uses
 * (`useDropdown` + `data-dd-panel` + `measureDropdownPlacement`) lets the user
 * pin this thread's implementation — or return to whatever wins by priority —
 * without touching any plugin switch.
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

function providersOf(id: string): readonly QuickActionEntry[] {
  return props.providers?.[id] ?? [];
}

function hasChoice(id: string): boolean {
  return providersOf(id).length > 1;
}

function isPinned(action: QuickActionEntry): boolean {
  const choice = props.choices?.[action.id];
  return typeof choice === "object" && choice !== null && choice.pluginId === action.pluginId;
}

interface MenuState {
  id: string;
  dd: ReturnType<typeof useDropdown>;
  upward: boolean;
  maxHeight: number | null;
  alignRight: boolean;
}

const menus = reactive(new Map<string, MenuState>());

function createMenu(id: string): MenuState {
  const dd = useDropdown();
  const state: MenuState = { id, dd, upward: false, maxHeight: null, alignRight: false };
  watch(() => dd.open, async (open) => {
    if (!open) return;
    await nextTick();
    place(state);
    const rivals = providersOf(id);
    const current = props.actions.find((entry) => entry.id === id)?.pluginId;
    dd.setNav(rivals.length, (index) => {
      const rival = rivals[index];
      if (rival) chooseOwner(id, rival.pluginId);
    });
    dd.highlight = Math.max(0, rivals.findIndex((entry) => entry.pluginId === current));
  });
  watch(
    () => providersOf(id).map((entry) => entry.pluginId).join("\u0000"),
    () => {
      const rivals = providersOf(id);
      dd.setNav(rivals.length, (index) => {
        const rival = rivals[index];
        if (rival) chooseOwner(id, rival.pluginId);
      });
    },
  );
  return state;
}

/** Controllers are created in setup scope: `useDropdown` registers document
 *  listeners from lifecycle hooks, so a template-time lazy create never binds. */
function syncMenus(): void {
  const wanted = new Set<string>();
  for (const action of props.actions) {
    if (providersOf(action.id).length > 1) wanted.add(action.id);
  }
  for (const id of wanted) {
    if (!menus.has(id)) menus.set(id, createMenu(id));
  }
}

// Prebuilt in setup for every action id present at mount: `useDropdown`
// registers document listeners from lifecycle hooks, so a controller created
// later (template, watcher) never binds. Rows without rivals never open, so
// the extra controllers are inert.
for (const action of props.actions) {
  if (!menus.has(action.id)) menus.set(action.id, createMenu(action.id));
}
syncMenus();

watch(
  () => props.actions.map((action) => action.id).join("\u0000") + "|" + Object.keys(props.providers ?? {}).sort().join("\u0000"),
  syncMenus,
);

function menuFor(id: string): MenuState {
  const existing = menus.get(id);
  if (existing) return existing;
  // Template fallback for an id that became contested after setup; the watcher
  // above normally creates these eagerly.
  const state = createMenu(id);
  menus.set(id, state);
  return state;
}

function place(state: MenuState): void {
  const fit = measureDropdownPlacement(state.dd.trigger, "bottom");
  state.upward = fit.upward;
  state.maxHeight = fit.maxHeight;
  const rect = state.dd.trigger?.getBoundingClientRect();
  state.alignRight = !!rect && rect.left + Math.min(288, window.innerWidth - 16) > window.innerWidth - 8;
}

function chooseOwner(id: string, owner: string): void {
  emit("choose", id, { pluginId: owner });
  menus.get(id)?.dd.closeMenu({ focusTrigger: true });
}

function chooseDefault(id: string): void {
  emit("choose", id, "fallback");
  menus.get(id)?.dd.closeMenu({ focusTrigger: true });
}
</script>

<template>
  <div v-if="actions.length" class="composer-quick-actions" data-test="composer-quick-actions">
    <span class="composer-quick-actions-title" aria-hidden="true">{{ heading }}</span>
    <div class="composer-quick-actions-row">
      <span
        v-for="action in actions"
        :key="`${action.pluginId}:${action.id}`"
        class="composer-quick-action-wrap"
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
        <template v-if="hasChoice(action.id)">
          <button
            :ref="(el) => { menuFor(action.id).dd.trigger = el as HTMLElement | null; }"
            type="button"
            class="composer-quick-action-choose"
            data-test="composer-quick-action-choose"
            :data-action-id="action.id"
            :aria-haspopup="true"
            :aria-expanded="menuFor(action.id).dd.open"
            :aria-label="`${chooseLabel}: ${action.label}`"
            :title="chooseLabel"
            :disabled="disabled"
            @click="menuFor(action.id).dd.toggle()"
          >
            <span aria-hidden="true">▾</span>
          </button>
          <div
            v-if="menuFor(action.id).dd.open"
            data-dd-panel
            role="menu"
            data-test="composer-quick-action-menu"
            :data-action-id="action.id"
            :data-highlight="menuFor(action.id).dd.highlight"
            class="composer-quick-action-menu"
            :class="[menuFor(action.id).upward ? 'is-upward' : '', menuFor(action.id).alignRight ? 'is-aligned-right' : '']"
            :style="{ maxHeight: `${menuFor(action.id).maxHeight ?? 320}px` }"
          >
            <span class="composer-quick-action-menu-title" aria-hidden="true">{{ chooseLabel }}</span>
            <button
              v-for="rival in providersOf(action.id)"
              :key="rival.pluginId"
              type="button"
              class="composer-quick-action-option"
              role="menuitemradio"
              :aria-checked="action.pluginId === rival.pluginId"
              :data-action-id="action.id"
              :data-action-owner="rival.pluginId"
              data-test="composer-quick-action-option"
              :title="`${rival.label} — ${rival.pluginId}`"
              @click="chooseOwner(action.id, rival.pluginId)"
            >
              <span class="composer-quick-action-option-text">
                <span class="composer-quick-action-option-label">{{ rival.label }}</span>
                <span class="composer-quick-action-option-owner">{{ rival.pluginId }}</span>
              </span>
              <Check
                v-if="action.pluginId === rival.pluginId"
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
              @click="chooseDefault(action.id)"
            >
              <span class="composer-quick-action-option-text">
                <span class="composer-quick-action-option-label">{{ defaultLabel }}</span>
                <span class="composer-quick-action-option-owner">{{ defaultHint }}</span>
              </span>
            </button>
            <span v-else class="composer-quick-action-current">{{ currentLabel }}: {{ action.pluginId }}</span>
          </div>
        </template>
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
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 0.375rem;
  border: 1px solid var(--hairline-strong);
  border-radius: 0.625rem;
  background: var(--surface);
  color: var(--fg);
  box-shadow: var(--shadow-glass-composer, 0 8px 24px rgb(0 0 0 / 0.18));
}
.composer-quick-action-menu.is-upward {
  top: auto;
  bottom: calc(100% + 0.25rem);
}
.composer-quick-action-menu.is-aligned-right {
  left: auto;
  right: 0;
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
.composer-quick-action-option-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1 1 auto;
}
.composer-quick-action-option-label,
.composer-quick-action-option-owner {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.composer-quick-action-option-label {
  font-weight: 550;
}
.composer-quick-action-option-owner {
  color: var(--muted);
  font-size: 0.6875rem;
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
