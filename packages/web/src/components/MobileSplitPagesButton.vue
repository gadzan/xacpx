<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { Columns2 } from "lucide-vue-next";
import { useSplitLayoutStore } from "../stores/split-layout";
import { splitColumnBusy } from "../lib/split-busy";

/** The mobile page counter next to `⋯`: `1/N` with a dot when another page is
 *  streaming. Tapping opens the "split pages" sheet. Purely a read-out of the
 *  layout the caller belongs to, so a Session page, a Bot page and the single
 *  session bar all show the same numbers for the same layout. */
const props = defineProps<{ primary: string }>();

const { t } = useI18n();
const splitLayout = useSplitLayoutStore();

const columns = computed(() => splitLayout.layoutsByPrimary[props.primary]?.columns ?? []);
const total = computed(() => columns.value.length);
const index = computed(() => {
  const focusedId = splitLayout.layoutsByPrimary[props.primary]?.focusedColumnId;
  const i = columns.value.findIndex((column) => column.id === focusedId);
  return i < 0 ? 0 : i;
});

/** Another page is working. The current page is not "other", so its own streaming
 *  never lights the dot. */
const hasOtherBusy = computed(() => columns.value.some((column, i) =>
  i !== index.value && splitColumnBusy(column.target),
));

const label = computed(() => `${index.value + 1}/${total.value}`);
</script>

<template>
  <button v-if="total > 1" type="button" data-test="mobile-split-pages-btn"
          :aria-label="t('split.pages.title')" :title="t('split.pages.title')"
          class="glass-control relative flex h-11 shrink-0 items-center gap-1 rounded-full px-2.5 text-xs font-semibold tabular-nums text-fg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          @click="splitLayout.openSplitSheet('pages', primary)">
    <Columns2 :size="14" class="shrink-0 text-fg-muted" aria-hidden="true" />
    <span>{{ label }}</span>
    <span v-if="hasOtherBusy" data-test="mobile-split-pages-busy"
          class="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-run" aria-hidden="true" />
  </button>
</template>
