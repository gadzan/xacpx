<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { Check } from "lucide-vue-next";
import { measureDropdownPlacement, useDropdown } from "../lib/use-dropdown";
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
const alignRight = ref(false);

function place(): void {
  const fit = measureDropdownPlacement(dd.trigger, "bottom");
  upward.value = fit.upward;
  maxHeight.value = fit.maxHeight;
  const rect = dd.trigger?.getBoundingClientRect();
  alignRight.value = !!rect && rect.left + Math.min(288, window.innerWidth - 16) > window.innerWidth - 8;
}

function registerNav(): void {
  const rivals = props.rivals;
  dd.setNav(rivals.length, (index) => {
    const rival = rivals[index];
    if (rival) chooseOwner(rival.pluginId);
  });
  dd.highlight = Math.max(
    0,
    rivals.findIndex((entry) => entry.pluginId === props.action.pluginId),
  );
}

function chooseOwner(owner: string): void {
  emit("choose", props.action.id, { pluginId: owner });
  dd.closeMenu({ focusTrigger: true });
}

function chooseDefault(): void {
  emit("choose", props.action.id, "fallback");
  dd.closeMenu({ focusTrigger: true });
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
  <div
    v-if="dd.open"
    data-dd-panel
    role="menu"
    data-test="composer-quick-action-menu"
    :data-action-id="action.id"
    :data-highlight="dd.highlight"
    class="composer-quick-action-menu"
    :class="[upward ? 'is-upward' : '', alignRight ? 'is-aligned-right' : '']"
    :style="{ maxHeight: `${maxHeight ?? 320}px` }"
  >
    <span class="composer-quick-action-menu-title" aria-hidden="true">{{ chooseLabel }}</span>
    <button
      v-for="rival in rivals"
      :key="rival.pluginId"
      type="button"
      class="composer-quick-action-option"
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
@media (max-width: 600px) {
  .composer-quick-action-choose {
    min-height: 2rem;
    width: 1.5rem;
    margin-left: -1.625rem;
  }
}
@media (prefers-reduced-motion: reduce) {
  .composer-quick-action-choose {
    transition: none;
  }
}
@media (pointer: coarse) {
  .composer-quick-action-choose {
    min-height: 2rem;
    width: 1.5rem;
    margin-left: -1.625rem;
  }
}
</style>
