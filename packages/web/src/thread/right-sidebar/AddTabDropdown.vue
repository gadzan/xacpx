<script setup lang="ts">
import { computed } from "vue";
import type { RightSidebarTabKind, RightSidebarTabKindMeta } from "./types";

const props = defineProps<{
  kinds: RightSidebarTabKindMeta[];
  openKinds: RightSidebarTabKind[];
  locale?: string;
}>();

const emit = defineEmits<{ pick: [kind: RightSidebarTabKind] }>();

const zh = computed(() => (props.locale ?? "en").startsWith("zh"));
const ui = (cn: string, en: string): string => (zh.value ? cn : en);
const label = (meta: RightSidebarTabKindMeta): string => (zh.value ? meta.labelZh : meta.labelEn);
const isOpen = (kind: RightSidebarTabKind): boolean =>
  props.kinds.find((meta) => meta.kind === kind)?.singleton === true && props.openKinds.includes(kind);
</script>

<template>
  <div class="rsb-add-menu" role="menu" data-test="right-sidebar-add-menu" :aria-label="ui('添加标签页', 'Add a tab')">
    <p class="rsb-add-eyebrow">{{ ui('打开标签页', 'Open a tab') }}</p>
    <button
      v-for="meta in kinds"
      :key="meta.kind"
      type="button"
      role="menuitem"
      class="rsb-add-item"
      :data-test="`right-sidebar-add-${meta.kind}`"
      :aria-label="label(meta)"
      @click="emit('pick', meta.kind)"
    >
      <component :is="meta.icon" :size="14" class="rsb-add-icon" aria-hidden="true" />
      <span class="rsb-add-label">{{ label(meta) }}</span>
      <span v-if="isOpen(meta.kind)" class="rsb-add-state">{{ ui('已打开', 'Open') }}</span>
    </button>
  </div>
</template>

<style scoped>
.rsb-add-menu {
  position: absolute;
  top: calc(100% + 0.375rem);
  left: 0;
  z-index: 45;
  display: grid;
  min-width: 12rem;
  padding: 0.25rem;
  border: 1px solid var(--hairline);
  border-radius: 0.625rem;
  background: var(--surface);
  box-shadow: var(--shadow-card, 0 10px 28px rgb(0 0 0 / 20%));
}
.rsb-add-eyebrow {
  margin: 0;
  padding: 0.375rem 0.5rem 0.25rem;
  color: var(--fg-subtle, var(--fg-muted));
  font-size: 0.625rem;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
.rsb-add-item {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.4375rem 0.5rem;
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  color: var(--fg);
  font-size: 0.75rem;
  text-align: left;
  cursor: pointer;
}
.rsb-add-item:hover { background: color-mix(in srgb, var(--fg) 8%, transparent); }
.rsb-add-icon { flex: none; color: var(--fg-muted); }
.rsb-add-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rsb-add-state { flex: none; color: var(--fg-muted); font-size: 0.6875rem; }
@media (pointer: coarse) {
  .rsb-add-item { min-height: 2.75rem; }
}
</style>
