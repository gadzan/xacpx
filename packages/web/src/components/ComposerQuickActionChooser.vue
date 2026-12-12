<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { Check } from "lucide-vue-next";
import { useDropdown } from "../lib/use-dropdown";
import type { QuickActionChoice, QuickActionEntry } from "../lib/quick-actions";

/**
 * The per-action implementation chooser. It is its own component so the shared
 * dropdown controller is created inside *this* component's setup — `useDropdown`
 * binds its document listeners from lifecycle hooks, so a controller created
 * later from a parent watcher/template never binds. A plugin action that appears
 * after mount therefore gets a working keyboard/outside-click menu for free.
 */
const props = defineProps<{
  action: QuickActionEntry;
  rivals: readonly QuickActionEntry[];
  pinned: boolean;
  locale?: string;
  disabled?: boolean;
}>();

const emit = defineEmits<{
  choose: [id: string, choice: QuickActionChoice];
}>();

const zh = computed(() => props.locale === "zh");
const chooseLabel = computed(() => (zh.value ? "选择实现" : "Choose implementation"));
const defaultLabel = computed(() => (zh.value ? "使用默认" : "Use default"));
const defaultHint = computed(() => (zh.value ? "由优先级决定" : "Decided by priority"));
const currentLabel = computed(() => (zh.value ? "当前使用" : "Current"));

const dd = useDropdown();
const upward = ref(false);
const maxHeight = ref<number | null>(null);

// Viewport-anchored position for the teleported panel. The row that
// hosts the trigger scrolls horizontally on narrow screens, so an
// in-flow absolute panel is clipped by the row (and its composer
// ancestors): the panel therefore leaves the row for <body> and is
// placed by trigger coordinates, kept inside the visible viewport.
const panelStyle = ref<{ left: string; top: string; bottom: string; maxHeight: string }>({
  left: "0px",
  top: "0px",
  bottom: "auto",
  maxHeight: "320px",
});
const MENU_MAX_WIDTH = 288;
const VIEWPORT_MARGIN = 8;
const MENU_GAP = 4;
// Flip upward instead of opening below when less than this much room
// remains under the trigger (the shared dropdowns' flip threshold).
const FLIP_BELOW = 220;

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(value, maximum));
}

function place(): void {
  // The panel is teleported out of the clipping row, so placement is
  // measured against the visible viewport alone (the row's clip box
  // no longer applies). Below-room follows the same flip rule the
  // shared helper uses, without letting the old ancestors shrink it.
  const rect = dd.trigger?.getBoundingClientRect();
  if (!rect || rect.width === 0) return;
  const spaceBelow = window.innerHeight - rect.bottom - MENU_GAP - VIEWPORT_MARGIN;
  const spaceAbove = rect.top - MENU_GAP - VIEWPORT_MARGIN;
  upward.value = spaceBelow < FLIP_BELOW && spaceAbove > spaceBelow;
  const space = Math.floor(upward.value ? spaceAbove : spaceBelow);
  maxHeight.value = space < 320 ? Math.max(140, space) : null;
  const width = Math.min(MENU_MAX_WIDTH, window.innerWidth - VIEWPORT_MARGIN * 2);
  // Prefer opening toward the trigger's left edge, but clamp into the
  // viewport so a trigger scrolled near either edge never pushes the
  // panel (or its options) off-screen. When the trigger sits near the
  // right edge this naturally right-aligns the panel.
  const left = clamp(rect.left, VIEWPORT_MARGIN, Math.max(VIEWPORT_MARGIN, window.innerWidth - width - VIEWPORT_MARGIN));
  const cap = maxHeight.value ?? 320;
  panelStyle.value = upward.value
    ? {
        left: `${left}px`,
        top: "auto",
        bottom: `${window.innerHeight - rect.top + MENU_GAP}px`,
        maxHeight: `${cap}px`,
      }
    : {
        left: `${left}px`,
        top: `${rect.bottom + MENU_GAP}px`,
        bottom: "auto",
        maxHeight: `${cap}px`,
      };
}

function registerNav(): void {
  const rivals = props.rivals;
  // When a choice is pinned, the trailing "Use default" row joins the
  // keyboard list last, so ↓…Enter (or ↓ past the rivals) reaches it
  // directly instead of only by pointer.
  const count = rivals.length + (props.pinned ? 1 : 0);
  dd.setNav(count, (index) => {
    const rival = rivals[index];
    if (rival) chooseOwner(rival.pluginId);
    else if (props.pinned && index === rivals.length) chooseDefault();
  });
  dd.highlight = Math.max(
    0,
    rivals.findIndex((entry) => entry.pluginId === props.action.pluginId),
  );
}

function settleChoice(choice: QuickActionChoice): void {
  // Close first, then emit (the parent swaps the winning row), and
  // only then return focus: the trigger is keyed by action id and
  // survives the swap, but focusing it before the parent re-renders
  // loses focus again when the highlighted row unmounts. Focusing
  // the live trigger after the update lands on the same element.
  dd.closeMenu();
  emit("choose", props.action.id, choice);
  void nextTick(() => dd.trigger?.focus());
}

function chooseOwner(owner: string): void {
  settleChoice({ pluginId: owner });
}

function chooseDefault(): void {
  settleChoice("fallback");
}

watch(
  () => dd.open,
  async (open) => {
    if (!open) return;
    await nextTick();
    place();
    registerNav();
  },
);

watch(
  () => props.rivals.map((entry) => entry.pluginId).join("\u0000") + "|" + props.action.pluginId,
  () => {
    if (dd.open) registerNav();
  },
);
</script>

<template>
  <button
    :ref="(el) => { dd.trigger = el as HTMLElement | null; }"
    type="button"
    class="composer-quick-action-choose"
    data-test="composer-quick-action-choose"
    :data-action-id="action.id"
    :aria-haspopup="true"
    :aria-expanded="dd.open"
    :aria-label="`${chooseLabel}: ${action.label}`"
    :title="chooseLabel"
    :disabled="disabled"
    @click="dd.toggle()"
  >
    <span aria-hidden="true">▾</span>
  </button>
  <Teleport to="body">
  <div
    v-if="dd.open"
    data-dd-panel
    role="menu"
    data-test="composer-quick-action-menu"
    :data-action-id="action.id"
    :data-highlight="dd.highlight"
    class="composer-quick-action-menu"
    :class="[upward ? 'is-upward' : '']"
    :style="panelStyle"
  >
    <span class="composer-quick-action-menu-title" aria-hidden="true">{{ chooseLabel }}</span>
    <button
      v-for="(rival, rivalIndex) in rivals"
      :key="rival.pluginId"
      type="button"
      class="composer-quick-action-option"
      :class="{ 'is-highlighted': dd.highlight === rivalIndex }"
      role="menuitemradio"
      :aria-checked="action.pluginId === rival.pluginId"
      :data-action-id="action.id"
      :data-action-owner="rival.pluginId"
      data-test="composer-quick-action-option"
      :title="`${rival.label} — ${rival.pluginId}`"
      @click="chooseOwner(rival.pluginId)"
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
      v-if="pinned"
      type="button"
      class="composer-quick-action-option"
      :class="{ 'is-highlighted': dd.highlight === rivals.length }"
      role="menuitem"
      data-test="composer-quick-action-default"
      :data-action-id="action.id"
      @click="chooseDefault"
    >
      <span class="composer-quick-action-option-text">
        <span class="composer-quick-action-option-label">{{ defaultLabel }}</span>
        <span class="composer-quick-action-option-owner">{{ defaultHint }}</span>
      </span>
    </button>
    <span v-else class="composer-quick-action-current">{{ currentLabel }}: {{ action.pluginId }}</span>
  </div>
  </Teleport>
</template>

<style scoped>
.composer-quick-action-choose {
  flex: 0 0 auto;
  align-self: center;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.25rem;
  min-height: 1.5rem;
  /* No negative margin: the arrow sits beside the chip's own box
     (the chip reserves this width on its right edge for contested
     actions), so the label and arrow hit areas never overlap and
     the arrow centre always hits the arrow button itself. */
  margin-left: 0;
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
  /* Teleported to <body> and placed by viewport coordinates (see
     panelStyle): fixed keeps it out of the horizontal scroll row
     whose overflow would otherwise clip it on narrow screens. */
  position: fixed;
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
.composer-quick-action-option:focus-visible,
.composer-quick-action-option.is-highlighted {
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
@media (max-width: 600px) {
  .composer-quick-action-choose {
    min-height: 2rem;
    width: 1.5rem;
    margin-left: 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .composer-quick-action-menu {
    animation: none;
  }
  .composer-quick-action-choose {
    transition: none;
  }
}
@media (pointer: coarse) {
  .composer-quick-action-choose {
    min-height: 2.75rem;
    width: 2.75rem;
    margin-left: 0;
  }
  .composer-quick-action-option {
    min-height: 2.75rem;
  }
}
</style>
