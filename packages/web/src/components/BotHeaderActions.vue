<script setup lang="ts">
import { useI18n } from "vue-i18n";
import { ChevronDown, Pencil, Trash2 } from "lucide-vue-next";
import { useDropdown } from "../lib/use-dropdown";

/** One dispatched session row of the Bot's own menu. */
export interface DispatchedRow {
  sessionAlias: string;
  displayName?: string;
  agent: string;
}

defineProps<{
  rows: DispatchedRow[];
  /** Split workbench column: the 28px trailing slot, so the controls shrink to
   *  h-6 icon buttons and the dispatched menu shows a bare count. */
  compact?: boolean;
  /** Secondary column: edit/delete belong to the primary Bot pane only. */
  scoped?: boolean;
  retired?: boolean;
  /** Is that session already open in a split column (adds the "Go to split" row action)? */
  isOpen?: (sessionAlias: string) => boolean;
}>();
const emit = defineEmits<{
  edit: [];
  remove: [];
  openDispatched: [sessionAlias: string];
  focusDispatched: [sessionAlias: string];
}>();

const { t } = useI18n();
const dd = useDropdown();
</script>

<template>
  <!-- Dispatched sessions. The panel stays an absolute child of its trigger's
       wrapper: this strip is deliberately opaque (no backdrop-filter), so the
       panel escapes the 28px row instead of being trapped inside it. -->
  <div v-if="rows.length > 0" class="relative shrink-0">
    <button
      type="button"
      :ref="(el) => (dd.trigger = el as HTMLElement | null)"
      data-test="dispatched-menu-button"
      :aria-haspopup="true"
      :aria-expanded="dd.open"
      class="flex items-center gap-1 rounded-md border border-hairline bg-bg/50 font-medium transition-colors dark:bg-white/[0.04]"
      :class="[
        compact ? 'h-6 px-1.5 text-[11px]' : 'px-2 py-0.5 text-xs',
        dd.open ? 'bg-fill-strong text-fg' : 'text-fg-muted hover:bg-fill-hover hover:text-fg',
      ]"
      @click="dd.toggle()"
    >
      <span v-if="!compact">{{ t("bot.chat.dispatchedTitle") }} ({{ rows.length }})</span>
      <span v-else class="tabular-nums">{{ rows.length }}</span>
      <ChevronDown :size="12" class="shrink-0 transition-transform duration-150 ease-ui motion-reduce:transition-none" :class="dd.open ? 'rotate-180' : ''" />
    </button>
    <div v-if="dd.open" data-test="dispatched-menu" data-dd-panel
         class="absolute right-0 top-full z-40 mt-1 max-h-72 w-72 overflow-y-auto thin-scroll rounded-lg border border-hairline bg-raised shadow-float">
      <div v-for="row in rows" :key="row.sessionAlias" data-test="dispatched-row"
           class="flex w-full items-center gap-2 border-b border-hairline px-3 py-2 last:border-b-0">
        <span class="min-w-0 flex-1">
          <span class="block truncate text-xs font-medium text-fg">{{ row.displayName ?? row.sessionAlias }}</span>
          <span class="block truncate text-xs text-fg-muted">{{ row.agent }}</span>
        </span>
        <span class="flex shrink-0 items-center gap-1">
          <button type="button" data-test="dispatched-open"
                  class="rounded-md border border-hairline px-1.5 py-0.5 text-xs font-medium text-fg-muted transition-colors hover:bg-fill-hover hover:text-fg"
                  @click="dd.closeMenu(); emit('openDispatched', row.sessionAlias)">{{ t("bot.chat.dispatchedOpen") }}</button>
          <button v-if="isOpen && isOpen(row.sessionAlias)" type="button" data-test="dispatched-focus"
                  class="rounded-md border border-hairline px-1.5 py-0.5 text-xs font-medium text-fg-muted transition-colors hover:bg-fill-hover hover:text-fg"
                  @click="dd.closeMenu(); emit('focusDispatched', row.sessionAlias)">{{ t("bot.chat.dispatchedFocus") }}</button>
        </span>
      </div>
    </div>
  </div>
  <button
    v-if="!scoped"
    type="button"
    data-test="edit-bot-button"
    :title="t('bot.actions.edit')"
    :aria-label="t('bot.actions.edit')"
    class="grid place-items-center rounded-lg text-fg-muted transition-colors hover:bg-raised hover:text-fg"
    :class="compact ? 'h-6 w-6' : 'h-8 w-8'"
    @click="emit('edit')"
  >
    <Pencil :size="compact ? 13 : 14" />
  </button>
  <button
    v-if="!scoped"
    type="button"
    data-test="delete-bot-button"
    :title="retired ? t('bot.removal.removed') : t('bot.removal.action')"
    :aria-label="t('bot.removal.action')"
    :disabled="retired === true"
    class="grid place-items-center rounded-lg text-fg-muted transition-colors hover:bg-danger/10 hover:text-danger disabled:cursor-not-allowed disabled:opacity-40"
    :class="compact ? 'h-6 w-6' : 'h-8 w-8'"
    @click="emit('remove')"
  >
    <Trash2 :size="compact ? 13 : 14" />
  </button>
</template>
