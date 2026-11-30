<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Bot, MessagesSquare, Search } from "lucide-vue-next";
import { useDropdown } from "../lib/use-dropdown";
import type { SplitPaneTarget } from "../stores/split-layout";

export interface SplitPickItem {
  key: string;
  kind: "session" | "bot";
  target: SplitPaneTarget;
  label: string;
  sub: string;
}

const props = defineProps<{ items: SplitPickItem[] }>();
const emit = defineEmits<{
  pick: [item: SplitPickItem];
  /** The picker was opened: the host lazy-loads whatever the list may show. */
  opened: [];
}>();

const { t } = useI18n();
/** The shared dropdown controller: an outside pointerdown closes the picker, Esc
 *  closes it and returns focus to the trigger, and opening it closes whatever
 *  dropdown was open. Its panel is custom (a search field plus two grouped
 *  lists), so it carries the `data-dd-panel` marker rather than rendering
 *  DropdownPanel. */
const dd = useDropdown();
const query = ref("");

/** The panel is teleported to <body> and placed from the trigger's viewport rect.
 *  It cannot be an absolute child of the trigger: one host of this button is the
 *  ChatPane header, whose `backdrop-filter` makes it the containing block and a
 *  stacking context for absolute descendants. The transcript painted after it won
 *  the hit test there, so the panel was visible but dead — clicks landed on the
 *  messages and the wheel scrolled them. */
const PANEL_WIDTH = 288; // w-72
const pos = ref({ top: 0, right: 8 });

function place(): void {
  if (!dd.open) return;
  const rect = dd.trigger?.getBoundingClientRect();
  if (!rect) return;
  const viewport = window.innerWidth;
  const width = Math.min(PANEL_WIDTH, viewport - 16);
  // Right-aligned under the trigger, kept 8px inside the viewport.
  const right = Math.min(Math.max(8, viewport - rect.right), Math.max(8, viewport - width - 8));
  pos.value = { top: rect.bottom + 6, right };
}

watch(() => dd.open, (open) => { if (open) place(); });
onMounted(() => window.addEventListener("resize", place));
onBeforeUnmount(() => window.removeEventListener("resize", place));

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase();
  if (!q) return props.items;
  return props.items.filter((item) =>
    `${item.label} ${item.sub}`.toLowerCase().includes(q),
  );
});

function toggle(): void {
  if (dd.open) {
    dd.closeMenu();
    return;
  }
  dd.openMenu();
  query.value = "";
  emit("opened");
}
function pick(item: SplitPickItem): void {
  dd.closeMenu();
  emit("pick", item);
}
</script>

<template>
  <span class="inline-flex shrink-0 items-center">
    <button type="button" data-test="split-add"
            :ref="(el) => (dd.trigger = el as HTMLElement | null)"
            :aria-haspopup="true"
            :aria-expanded="dd.open"
            class="rounded-md px-1.5 py-0.5 text-xs font-medium text-fg-muted transition-colors hover:bg-fill-hover hover:text-fg"
            :title="t('split.addSplit')"
            @click="toggle">{{ t("split.addSplit") }}</button>
    <Teleport to="body">
      <div v-if="dd.open" data-test="split-picker" data-dd-panel
           class="fixed z-40 max-h-80 w-72 max-w-[calc(100vw-16px)] overflow-y-auto thin-scroll rounded-lg border border-hairline bg-raised p-1.5 shadow-float"
           :style="{ top: `${pos.top}px`, right: `${pos.right}px` }">
        <div class="flex items-center gap-1.5 rounded-md border border-hairline bg-bg/50 px-2 py-1">
          <Search :size="12" class="shrink-0 text-fg-muted" aria-hidden="true" />
          <input data-test="split-picker-search" v-model="query" type="text"
                 class="min-w-0 flex-1 bg-transparent text-xs text-fg outline-none placeholder:text-fg-muted"
                 :placeholder="t('split.searchPlaceholder')" />
        </div>
        <p class="px-2 pb-0.5 pt-2 text-xs font-medium text-fg-muted">{{ t("split.sessions") }}</p>
        <button v-for="item in filtered.filter((i) => i.kind === 'session')" :key="item.key" type="button"
                data-test="split-pick-session"
                class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-fill-hover"
                @click="pick(item)">
          <MessagesSquare :size="13" class="shrink-0 text-fg-muted" aria-hidden="true" />
          <span class="min-w-0 flex-1">
            <span class="block truncate text-xs font-medium text-fg">{{ item.label }}</span>
            <span class="block truncate text-xs text-fg-muted">{{ item.sub }}</span>
          </span>
        </button>
        <p class="px-2 pb-0.5 pt-2 text-xs font-medium text-fg-muted">{{ t("split.bots") }}</p>
        <button v-for="item in filtered.filter((i) => i.kind === 'bot')" :key="item.key" type="button"
                data-test="split-pick-bot"
                class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-fill-hover"
                @click="pick(item)">
          <Bot :size="13" class="shrink-0 text-fg-muted" aria-hidden="true" />
          <span class="min-w-0 flex-1">
            <span class="block truncate text-xs font-medium text-fg">{{ item.label }}</span>
            <span class="block truncate text-xs text-fg-muted">{{ item.sub }}</span>
          </span>
        </button>
        <p v-if="filtered.length === 0" data-test="split-picker-empty"
           class="px-2 py-2 text-xs text-fg-muted">{{ t("split.empty") }}</p>
      </div>
    </Teleport>
  </span>
</template>
