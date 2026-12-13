<script setup lang="ts">
import { computed } from "vue";
import ComposerQuickActionChooser from "./ComposerQuickActionChooser.vue";
import type { QuickActionChoice, QuickActionEntry } from "../lib/quick-actions";

/**
 * Host-owned chip row for composer quick actions. Every chip comes from the
 * registry, so the official set and a plugin contribution render identically
 * and disappear the moment their owner unregisters. When one action has more
 * than one live implementation, the shared dropdown behaviour every picker
 * uses (`useDropdown` + `data-dd-panel`) lets the user pin this thread's
 * implementation — or return to whatever wins by priority — without touching
 * any plugin switch. The chooser itself is a child component
 * (`ComposerQuickActionChooser`) so its dropdown controller is created in that
 * child's setup — a plugin action that appears after mount still gets bound
 * document listeners for keyboard and outside-click dismissal. Chips are keyed
 * by action id alone: choosing a rival implementation swaps the winner in
 * place instead of remounting the row, so the chooser trigger (and keyboard
 * focus returned to it) survives the owner change.
 */
const props = defineProps<{
  actions: readonly QuickActionEntry[];
  /** Live implementations per contested action; absent means nothing to choose. */
  providers?: Readonly<Record<string, readonly QuickActionEntry[]>>;
  choices?: Readonly<Record<string, QuickActionChoice>>;
  /**
   * Host-computed hint overrides per action id. A chip's own description
   * belongs to whoever registered it, but its insert text can resolve to a
   * different handler for this conversation; the host owns that fact, so it
   * may replace the visible/announced promise without touching the label,
   * the insert, or the chooser.
   */
  hints?: Readonly<Record<string, string>>;
  locale?: string;
  disabled?: boolean;
}>();

const emit = defineEmits<{
  pick: [action: QuickActionEntry];
  choose: [id: string, choice: QuickActionChoice];
}>();

const zh = computed(() => props.locale === "zh");
const heading = computed(() => (zh.value ? "推荐指令" : "Suggested"));

function hint(action: QuickActionEntry): string {
  // Own keys only: a chip id is any non-empty string, and `constructor` or
  // `toString` are ordinary names that would otherwise read an inherited
  // function off the override map and print it as this chip's promise.
  const override = props.hints && Object.hasOwn(props.hints, action.id) ? props.hints[action.id] : undefined;
  if (override) return `${action.label} — ${override}`;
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

</script>

<template>
  <div v-if="actions.length" class="composer-quick-actions" data-test="composer-quick-actions">
    <span class="composer-quick-actions-title" aria-hidden="true">{{ heading }}</span>
    <div class="composer-quick-actions-row">
      <span
        v-for="action in actions"
        :key="action.id"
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
        <ComposerQuickActionChooser
          v-if="hasChoice(action.id)"
          :action="action"
          :rivals="providersOf(action.id)"
          :pinned="isPinned(action)"
          :locale="locale"
          :disabled="disabled"
          @choose="(id, choice) => emit('choose', id, choice)"
        />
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
/* Narrow screens swipe instead of stacking: the composer keeps its height. */
@media (max-width: 600px) {
  .composer-quick-action {
    min-height: 2rem;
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
}
@media (pointer: coarse) {
  .composer-quick-action {
    min-height: 2rem;
  }
}
</style>
