<script setup lang="ts">
/**
 * The mobile split sheets: the page manager and the add-page picker.
 *
 * They live above the workbench (rendered by DashboardView) because a lone mobile
 * page keeps the legacy single pane and therefore has no workbench to host them:
 * the session bar, a Bot's floating bar and every page bar all open the same two
 * sheets through `splitLayout.splitSheet`, in all four states.
 */
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { ArrowLeftToLine, Bot, ChevronDown, ChevronUp, Plus, Search, X } from "lucide-vue-next";
import AgentIcon from "./AgentIcon.vue";
import BotAvatar from "./BotAvatar.vue";
import MobileSheet from "./MobileSheet.vue";
import { SPLIT_MAX_COLUMNS, primaryKeyFor, useSplitLayoutStore, type SplitColumn, type SplitPaneTarget } from "../stores/split-layout";
import { useChatStore } from "../stores/chat";
import { botPaneKeyFor, useDirectBotsStore } from "../stores/direct-bots";
import { useInstancesStore } from "../stores/instances";
import { buildSplitPickItems, takenPaneKeys, type SplitPickItem } from "../lib/split-pick-items";
import { botColumnBusy } from "../lib/split-pager";
import { splitBotDriver, splitTargetDriver, splitTargetName, splitTargetSub } from "../lib/split-targets";import { pushToast } from "../lib/use-toasts";

const emit = defineEmits<{ (e: "promote", target: SplitPaneTarget): void }>();

const { t } = useI18n();
const splitLayout = useSplitLayoutStore();
const chat = useChatStore();
const instances = useInstancesStore();
const directBots = useDirectBotsStore();
const MAX_COLUMNS = SPLIT_MAX_COLUMNS;

const sheet = computed(() => splitLayout.splitSheet);
const columns = computed<SplitColumn[]>(() =>
  (sheet.value ? splitLayout.layoutsByPrimary[sheet.value.primary]?.columns : undefined) ?? [],
);
const focusedIndex = computed(() =>
  splitLayout.layoutsByPrimary[sheet.value?.primary ?? ""]?.columns
    .findIndex((column) => column.id === splitLayout.layoutsByPrimary[sheet.value?.primary ?? ""]?.focusedColumnId) ?? -1,
);
const query = ref("");
const pickItems = computed(() =>
  buildSplitPickItems(instances.instances, directBots.botsByInstance, takenPaneKeys(columns.value)),
);
const filteredPickItems = computed(() => {
  const needle = query.value.trim().toLowerCase();
  if (!needle) return pickItems.value;
  return pickItems.value.filter((item) => `${item.label} ${item.sub}`.toLowerCase().includes(needle));
});

function pageName(column: SplitColumn): string {
  return splitTargetName(column.target);
}
function pageSub(column: SplitColumn): string {
  return splitTargetSub(column.target);
}
function pageDriver(column: SplitColumn): string | null | undefined {
  return splitTargetDriver(column.target);
}
function pageBot(column: SplitColumn) {
  if (column.target.kind !== "bot") return undefined;
  const botId = column.target.botId;
  return (directBots.botsByInstance[column.target.instanceId] ?? []).find((bot) => bot.id === botId);
}
function pageBotDriver(column: SplitColumn): string | null | undefined {
  const bot = pageBot(column);
  return bot ? splitBotDriver(column.target, bot.agent) : undefined;
}
function pageBusy(column: SplitColumn): boolean {
  if (column.target.kind === "session") return chat.busyFor(column.target.instanceId, column.target.sessionAlias);
  const pane = directBots.botPanesByKey[botPaneKeyFor(column.target.instanceId, column.target.botId)];
  if (!pane?.conversationId || !pane.topicId) return false;
  const run = directBots.activeRunForTopic(column.target.instanceId, pane.conversationId, pane.topicId);
  return botColumnBusy(pane.conversationId, run?.state ?? null);
}

function close(): void {
  splitLayout.closeSplitSheet();
}
/** Open the add picker for the same layout, resetting any previous search. */
function openAdd(): void {
  const primary = sheet.value?.primary;
  if (!primary) return;
  query.value = "";
  splitLayout.openSplitSheet("add", primary);
  for (const instance of instances.instances) {
    if (!instance.online || directBots.botsLoaded[instance.id]) continue;
    void directBots.loadBots(instance.id).catch(() => {});
  }
}
/** Landing a page in slot 0 changes the layout's primary key; the selection follows. */
function followPrimary(primary: string): void {
  const first = splitLayout.layoutsByPrimary[primary]?.columns[0];
  if (first) emit("promote", first.target);
}
function focusPage(index: number): void {
  const primary = sheet.value?.primary;
  const column = columns.value[index];
  if (!primary || !column) return;
  splitLayout.focusColumn(primary, column.id);
  close();
}
function movePage(index: number, delta: -1 | 1): void {
  const primary = sheet.value?.primary;
  if (!primary || index + delta < 0 || index + delta >= columns.value.length) return;
  const result = splitLayout.moveColumn(primary, index, index + delta);
  if (result.primaryChanged) followPrimary(result.newPrimary);
}
function setPageAsHome(index: number): void {
  const primary = sheet.value?.primary;
  const column = columns.value[index];
  if (!primary || !column) return;
  if (splitLayout.promoteToPrimary(primary, column.id) !== primary) emit("promote", column.target);
}
function closePage(index: number): void {
  const primary = sheet.value?.primary;
  const column = columns.value[index];
  if (!primary || !column || columns.value.length <= 1) return;
  const nextPrimary = splitLayout.removeColumn(primary, column.id, column.target.kind === "session" ? { dismiss: true } : undefined);
  // Closing the home page re-keys the layout to the next page; the selection follows.
  if (nextPrimary !== primary) {
    const first = splitLayout.layoutsByPrimary[nextPrimary]?.columns[0];
    if (first) emit("promote", first.target);
  }
}
function pick(item: SplitPickItem): void {
  const primary = sheet.value?.primary;
  if (!primary) return;
  if (!splitLayout.addColumn(primary, item.target, "manual")) {
    pushToast("info", columns.value.length >= MAX_COLUMNS ? "split.maxReached" : "split.alreadyOpen");
    return;
  }
  close();
}
</script>

<template>
  <MobileSheet v-if="sheet?.kind === 'pages'" :title="t('split.pages.title')"
               test-id="mobile-split-pages-sheet" @close="close">
    <div v-for="(column, index) in columns" :key="column.id" data-test="split-page-row"
         :data-page-index="index"
         class="flex min-h-12 items-center gap-1 rounded-lg px-1"
         :class="index === focusedIndex ? 'bg-accent-soft' : ''">
      <button type="button" data-test="split-page-focus"
              class="flex min-h-12 min-w-0 flex-1 items-center gap-3 rounded-lg px-2 text-left"
              @click="focusPage(index)">
        <span class="relative grid h-8 w-8 shrink-0 place-items-center rounded-full bg-surface-2">
          <AgentIcon v-if="column.target.kind === 'session'" :driver="pageDriver(column)" :size="16" />
          <BotAvatar v-else-if="pageBot(column)" :avatar="pageBot(column)!.avatar"
                     :driver="pageBotDriver(column)" :name="pageBot(column)!.name" :size="16"
                     :disabled="!pageBot(column)!.enabled" :retired="pageBot(column)!.retired" />
          <Bot v-else :size="16" class="text-fg-muted" aria-hidden="true" />
        </span>
        <span class="flex min-w-0 flex-1 flex-col">
          <span class="flex items-center gap-1.5">
            <span class="min-w-0 truncate text-sm font-medium"
                  :class="index === focusedIndex ? 'text-accent-text' : 'text-fg'">{{ pageName(column) }}</span>
            <span v-if="pageBusy(column)" data-test="split-page-busy"
                  class="h-1.5 w-1.5 shrink-0 rounded-full bg-run" aria-hidden="true" />
            <span v-if="index === focusedIndex" class="shrink-0 text-[10px] font-semibold uppercase tracking-wide text-accent-text">
              {{ t("split.pages.current") }}</span>
          </span>
          <span class="min-w-0 truncate text-xs text-fg-muted">{{ pageSub(column) }}</span>
        </span>
      </button>
      <span class="flex shrink-0 items-center gap-0.5">
        <button v-if="index > 0" type="button" data-test="split-page-up"
                class="grid h-8 w-8 place-items-center rounded-md text-fg-muted transition-colors hover:bg-fill-hover hover:text-fg"
                :aria-label="t('split.pages.moveUp')" :title="t('split.pages.moveUp')"
                @click="movePage(index, -1)"><ChevronUp :size="15" /></button>
        <button v-if="index < columns.length - 1" type="button" data-test="split-page-down"
                class="grid h-8 w-8 place-items-center rounded-md text-fg-muted transition-colors hover:bg-fill-hover hover:text-fg"
                :aria-label="t('split.pages.moveDown')" :title="t('split.pages.moveDown')"
                @click="movePage(index, 1)"><ChevronDown :size="15" /></button>
        <button v-if="index > 0" type="button" data-test="split-page-promote"
                class="grid h-8 w-8 place-items-center rounded-md text-fg-muted transition-colors hover:bg-fill-hover hover:text-fg"
                :aria-label="t('split.setPrimary')" :title="t('split.setPrimary')"
                @click="setPageAsHome(index)"><ArrowLeftToLine :size="15" /></button>
        <button v-if="columns.length > 1" type="button" data-test="split-page-close"
                class="grid h-8 w-8 place-items-center rounded-md text-fg-muted transition-colors hover:bg-danger/10 hover:text-danger"
                :aria-label="t('split.closePane')" :title="t('split.closePane')"
                @click="closePage(index)"><X :size="15" /></button>
      </span>
    </div>
    <button type="button" data-test="sheet-split-add"
            :disabled="columns.length >= MAX_COLUMNS"
            class="mt-1 flex min-h-12 w-full items-center gap-3 rounded-lg px-3 text-left text-sm text-fg transition-colors hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-40"
            @click="openAdd">
      <Plus :size="18" class="shrink-0 text-fg-muted" />
      <span>{{ t("split.pages.add") }}</span>
    </button>
  </MobileSheet>

  <MobileSheet v-if="sheet?.kind === 'add'" :title="t('split.pages.add')"
               test-id="mobile-split-add-sheet" @close="close">
    <div class="flex items-center gap-1.5 rounded-lg border border-hairline bg-bg/50 px-2 py-1.5">
      <Search :size="14" class="shrink-0 text-fg-muted" aria-hidden="true" />
      <input data-test="mobile-split-add-search" v-model="query" type="text"
             class="min-w-0 flex-1 bg-transparent text-sm text-fg outline-none placeholder:text-fg-muted"
             :placeholder="t('split.searchPlaceholder')" />
    </div>
    <button v-for="item in filteredPickItems" :key="item.key" type="button" data-test="mobile-split-add-pick"
            :disabled="columns.length >= MAX_COLUMNS"
            class="flex min-h-12 w-full items-center gap-2 rounded-lg px-3 text-left transition-colors hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-40"
            @click="pick(item)">
      <AgentIcon v-if="item.kind === 'session'" :driver="splitTargetDriver(item.target)" :size="16" class="shrink-0" />
      <Bot v-else :size="16" class="shrink-0 text-fg-muted" aria-hidden="true" />
      <span class="min-w-0 flex-1">
        <span class="block truncate text-sm font-medium text-fg">{{ item.label }}</span>
        <span class="block truncate text-xs text-fg-muted">{{ item.sub }}</span>
      </span>
    </button>
    <p v-if="filteredPickItems.length === 0" data-test="mobile-split-add-empty"
       class="px-3 py-2 text-xs text-fg-muted">{{ t("split.empty") }}</p>
  </MobileSheet>
</template>
