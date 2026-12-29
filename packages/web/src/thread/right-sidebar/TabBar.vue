<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Maximize2, Minimize2, Monitor, PanelRightClose, Plus, WifiOff } from "lucide-vue-next";
import { getTabKind, listTabKinds } from "./registry";
import type {
  RightSidebarTabKind,
  RightSidebarTabKindMeta,
  RightSidebarTabState,
  TeamMemberTabInfo,
} from "./types";
import type { TeamMemberKind, TeamMemberState } from "../team-client";
import AddTabDropdown from "./AddTabDropdown.vue";
import BotAvatar from "../../components/BotAvatar.vue";
import TeamMemberStatusIcon from "./TeamMemberStatusIcon.vue";

const props = withDefaults(defineProps<{
  tabs: RightSidebarTabState[];
  activeTabId: string | null;
  locale?: string;
  maximized: boolean;
  /** Add-menu kinds the host allows right now (defaults to every enabled kind). */
  kinds?: RightSidebarTabKindMeta[];
  /** Live team members; hidden members are offered for one-click reopen. */
  members?: TeamMemberTabInfo[];
  canCreateMember?: boolean;
  createMemberReason?: string;
  hasScope?: boolean;
  canSavePreset?: boolean;
}>(), {
  locale: "en",
  kinds: undefined,
  members: () => [],
  canCreateMember: true,
  createMemberReason: "",
  hasScope: true,
  canSavePreset: false,
});

const emit = defineEmits<{
  activate: [tabId: string];
  close: [tabId: string];
  "close-others": [tabId: string];
  "close-all": [];
  reorder: [payload: { from: number; to: number }];
  add: [kind: RightSidebarTabKind];
  "create-worker": [];
  "open-presets": [];
  "save-team-template": [];
  "pick-member": [];
  "reopen-member": [member: TeamMemberTabInfo];
  "configure-agents": [];
  "toggle-maximize": [];
  collapse: [];
}>();

const { t: i18nT, locale: i18nLocale } = useI18n();
const localeCode = computed(() => (
  String(props.locale ?? i18nLocale.value ?? "en").toLowerCase().startsWith("zh") ? "zh-CN" : "en"
));
const tr = (key: string, params: Record<string, unknown> = {}): string =>
  i18nT(`teamMember.${key}`, params, { locale: localeCode.value });
const zh = computed(() => localeCode.value === "zh-CN");
const menuKinds = computed(() => props.kinds ?? listTabKinds());
const ui = (cn: string, en: string): string => (zh.value ? cn : en);
const labels = computed(() => ({
  add: ui("打开标签页", "Open a tab"),
  close: ui("关闭标签页", "Close tab"),
  closeMember: tr("closeTab"),
  closeOthers: ui("关闭其他标签页", "Close other tabs"),
  closeAll: ui("关闭全部标签页", "Close all tabs"),
  moveLeft: tr("moveLeft"),
  moveRight: tr("moveRight"),
  maximize: ui("最大化", "Maximize"),
  restore: ui("还原", "Restore"),
  collapse: ui("收起右侧栏", "Collapse sidebar"),
  tabList: ui("右侧栏标签页", "Right sidebar tabs"),
}));

const addOpen = ref(false);
const menuTabId = ref<string | null>(null);
const menuX = ref(0);
const menuY = ref(0);
const rootRef = ref<HTMLElement | null>(null);
const strip = ref<HTMLElement | null>(null);
const addWrap = ref<HTMLElement | null>(null);
const addButton = ref<HTMLButtonElement | null>(null);
const tabMenu = ref<HTMLElement | null>(null);
/** Which edge the add menu hangs from: near the right edge it would overflow. */
const addAlign = ref<"left" | "right">("left");
const dragFrom = ref<number | null>(null);
const dragOver = ref<number | null>(null);
const focusedTabId = ref<string | null>(props.activeTabId);
const pendingCloseFocus = ref<{ index: number; closingId: string } | null>(null);

const menuTab = computed(() => props.tabs.find((tab) => tab.id === menuTabId.value) ?? null);
const menuIndex = computed(() => props.tabs.findIndex((tab) => tab.id === menuTabId.value));
const openMemberIds = computed(() => props.tabs
  .filter((tab) => tab.kind === "team-member")
  .map((tab) => {
    const memberThreadId = typeof tab.state.memberThreadId === "string" ? tab.state.memberThreadId : "";
    if (!memberThreadId) return "";
    const instanceId = typeof tab.state.instanceId === "string" ? tab.state.instanceId : "";
    return instanceId ? `${instanceId}:${memberThreadId}` : memberThreadId;
  })
  .filter(Boolean));
const memberByThreadId = computed(() => {
  const map = new Map<string, TeamMemberTabInfo>();
  for (const member of props.members) map.set(`${member.instanceId}:${member.memberThreadId}`, member);
  return map;
});
const rovingTabId = computed(() => {
  const focused = focusedTabId.value;
  if (focused && props.tabs.some((tab) => tab.id === focused)) return focused;
  if (props.activeTabId && props.tabs.some((tab) => tab.id === props.activeTabId)) return props.activeTabId;
  return props.tabs[0]?.id ?? null;
});

function isMemberTab(tab: RightSidebarTabState): boolean {
  return tab.kind === "team-member";
}

function memberInfoFor(tab: RightSidebarTabState): TeamMemberTabInfo | undefined {
  if (!isMemberTab(tab)) return undefined;
  const instanceId = typeof tab.state.instanceId === "string" ? tab.state.instanceId : "";
  const memberThreadId = typeof tab.state.memberThreadId === "string" ? tab.state.memberThreadId : "";
  return memberByThreadId.value.get(`${instanceId}:${memberThreadId}`);
}

function memberKind(tab: RightSidebarTabState): TeamMemberKind {
  const info = memberInfoFor(tab);
  const raw = info?.kind ?? tab.state.kind;
  return raw === "worker" ? "worker" : "partner";
}

function memberStatus(tab: RightSidebarTabState): TeamMemberState {
  const info = memberInfoFor(tab);
  const raw = info?.status ?? tab.state.status;
  return raw === "needs_approval" || raw === "failed" || raw === "running" || raw === "completed" || raw === "idle"
    ? raw
    : "idle";
}

function memberLabel(tab: RightSidebarTabState): string {
  const info = memberInfoFor(tab);
  const raw = info?.label ?? tab.state.label ?? tab.title;
  return typeof raw === "string" && raw.trim() ? raw.trim() : tab.id;
}

function tabLabel(tab: RightSidebarTabState): string {
  if (isMemberTab(tab)) return memberLabel(tab);
  if (tab.title) return tab.title;
  const meta = getTabKind(tab.kind);
  return meta ? (zh.value ? meta.labelZh : meta.labelEn) : tab.kind;
}

function memberMachineName(tab: RightSidebarTabState): string {
  return memberInfoFor(tab)?.machineName ?? "";
}

function memberMachineOffline(tab: RightSidebarTabState): boolean {
  return memberInfoFor(tab)?.machineOnline === false;
}

function tabAriaLabel(tab: RightSidebarTabState): string {
  if (!isMemberTab(tab)) return tabLabel(tab);
  const machine = memberMachineName(tab);
  return tr("tabAria", {
    name: memberLabel(tab),
    type: tr(memberKind(tab)),
    status: tr(`status.${memberStatus(tab)}`),
  }) + (machine ? ` · ${machine}` : "");
}

function closeLabel(tab: RightSidebarTabState): string {
  return isMemberTab(tab) ? labels.value.closeMember : labels.value.close;
}

function tabIcon(kind: RightSidebarTabKind) {
  return getTabKind(kind)?.icon;
}

function memberDriver(tab: RightSidebarTabState): string {
  const info = memberInfoFor(tab);
  if (info?.driver) return info.driver;
  const raw = tab.state.driver;
  return typeof raw === "string" ? raw : "";
}

/** A tab added past the strip's edge must be seen, not guessed at. */
async function revealActive(): Promise<void> {
  await nextTick();
  const bar = strip.value;
  const id = props.activeTabId;
  if (!bar || !id) return;
  const element = bar.querySelector<HTMLElement>(`[data-tab-id="${id.replace(/["\\]/g, "\\$&")}"]`);
  if (!element) return;
  const barRect = bar.getBoundingClientRect();
  const tabRect = element.getBoundingClientRect();
  if (tabRect.left < barRect.left) bar.scrollLeft -= barRect.left - tabRect.left;
  else if (tabRect.right > barRect.right) bar.scrollLeft += tabRect.right - barRect.right;
}

function focusTab(tabId: string): void {
  const element = strip.value?.querySelector<HTMLElement>(
    `[data-tab-id="${tabId.replace(/["\\]/g, "\\$&")}"]`,
  );
  element?.focus();
}

watch(() => props.activeTabId, (next) => {
  focusedTabId.value = next;
  void revealActive();
});
watch(
  [() => props.tabs.map((tab) => tab.id).join("|"), () => props.activeTabId],
  ([nextIdsRaw], previous) => {
    closeMenu();
    if (!previous) return;
    const [prevIdsRaw, prevActive] = previous;
    const nextIds = nextIdsRaw ? nextIdsRaw.split("|") : [];
    const prevIds = prevIdsRaw ? prevIdsRaw.split("|") : [];
    const removed = prevIds.filter((id) => !nextIds.includes(id));
    if (removed.length && !pendingCloseFocus.value) {
      const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const focusInTabbar = Boolean(activeEl && rootRef.value?.contains(activeEl));
      const focusedPane = activeEl?.closest<HTMLElement>(".rsb-pane") ?? null;
      const paneTabId = focusedPane?.dataset.tabId ?? "";
      const focusInRemovedPane = Boolean(paneTabId && removed.includes(paneTabId));
      const focusInDetachLayer = Boolean(activeEl?.closest(".team-detach-layer"));
      const focusedTab = activeEl?.closest<HTMLElement>('[role="tab"][data-tab-id]');
      const focusedTabId = focusedTab?.dataset.tabId ?? "";
      const activeRemoved = Boolean(prevActive && removed.includes(prevActive));
      const anchorId = activeRemoved
        ? prevActive!
        : removed.includes(focusedTabId)
          ? focusedTabId
          : removed.includes(paneTabId)
            ? paneTabId
            : "";
      if (anchorId && (focusInTabbar || focusInRemovedPane || focusInDetachLayer)) {
        const index = prevIds.indexOf(anchorId);
        if (index >= 0) pendingCloseFocus.value = { index, closingId: anchorId };
      }
    }
    if (pendingCloseFocus.value) void nextTick(settlePendingFocus);
  },
);
onMounted(() => { void revealActive(); });

function activate(tab: RightSidebarTabState): void {
  focusedTabId.value = tab.id;
  if (props.activeTabId === tab.id) return;
  emit("activate", tab.id);
}

function toggleAdd(): void {
  addOpen.value = !addOpen.value;
  menuTabId.value = null;
  if (!addOpen.value) return;
  const wrap = addWrap.value;
  const bar = wrap?.parentElement;
  if (!wrap || !bar) return;
  // A 12rem menu hanging left from a right-edge trigger would leave the panel.
  const wrapRect = wrap.getBoundingClientRect();
  const barRect = bar.getBoundingClientRect();
  addAlign.value = wrapRect.left + 208 > barRect.right ? "right" : "left";
}

function pick(kind: RightSidebarTabKind): void {
  addOpen.value = false;
  emit("add", kind);
}

function closeAddMenu(): void {
  addOpen.value = false;
}

function onCreateWorker(): void {
  addOpen.value = false;
  emit("create-worker");
}

function onOpenPresets(): void {
  addOpen.value = false;
  emit("open-presets");
}

function onSaveTeamTemplate(): void {
  addOpen.value = false;
  emit("save-team-template");
}

function onPickMember(): void {
  addOpen.value = false;
  emit("pick-member");
}

function onReopenMember(member: TeamMemberTabInfo): void {
  addOpen.value = false;
  emit("reopen-member", member);
}

function onConfigureAgents(): void {
  addOpen.value = false;
  emit("configure-agents");
}

function openMenu(tab: RightSidebarTabState, event: MouseEvent): void {
  addOpen.value = false;
  menuTabId.value = tab.id;
  focusedTabId.value = tab.id;
  const host = strip.value?.getBoundingClientRect();
  menuX.value = Math.max(4, Math.min(event.clientX - (host?.left ?? 0), (host?.width ?? 200) - 132));
  menuY.value = event.clientY - (host?.top ?? 0);
  void nextTick(() => {
    tabMenu.value?.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])')?.focus();
  });
}

function openMenuFromKeyboard(tab: RightSidebarTabState): void {
  const element = strip.value?.querySelector<HTMLElement>(
    `[data-tab-id="${tab.id.replace(/["\\]/g, "\\$&")}"]`,
  );
  const host = strip.value?.getBoundingClientRect();
  const rect = element?.getBoundingClientRect();
  openMenu(tab, new MouseEvent("contextmenu", {
    clientX: rect?.left ?? (host?.left ?? 0) + 4,
    clientY: rect?.bottom ?? (host?.top ?? 0) + 24,
  }));
}

function closeMenu(restoreFocus = false): void {
  const tabId = menuTabId.value;
  if (!tabId) return;
  menuTabId.value = null;
  if (restoreFocus) void nextTick(() => focusTab(tabId));
}

function settlePendingFocus(): void {
  const pending = pendingCloseFocus.value;
  if (!pending) return;
  if (props.tabs.some((tab) => tab.id === pending.closingId)) return;
  pendingCloseFocus.value = null;
  if (!props.tabs.length) {
    addButton.value?.focus();
    return;
  }
  const target = props.tabs[pending.index] ?? props.tabs[pending.index - 1] ?? null;
  if (target) {
    focusedTabId.value = target.id;
    focusTab(target.id);
  } else {
    addButton.value?.focus();
  }
}

function requestClose(tabId: string): void {
  const index = props.tabs.findIndex((tab) => tab.id === tabId);
  if (index < 0) return;
  closeMenu();
  pendingCloseFocus.value = { index, closingId: tabId };
  emit("close", tabId);
  // A host may update its props synchronously; otherwise the watch settles it.
  void nextTick(settlePendingFocus);
}

function runMenu(action: "move-left" | "move-right" | "close" | "close-others" | "close-all"): void {
  const tabId = menuTabId.value;
  const index = menuIndex.value;
  if (!tabId) return;
  if (action === "move-left") {
    closeMenu(true);
    if (index > 0) emit("reorder", { from: index, to: index - 1 });
    return;
  }
  if (action === "move-right") {
    closeMenu(true);
    if (index >= 0 && index < props.tabs.length - 1) emit("reorder", { from: index, to: index + 1 });
    return;
  }
  if (action === "close-all") {
    closeMenu();
    pendingCloseFocus.value = null;
    emit("close-all");
    void nextTick(() => addButton.value?.focus());
    return;
  }
  closeMenu();
  if (action === "close") requestClose(tabId);
  else if (action === "close-others") {
    pendingCloseFocus.value = { index: 0, closingId: "__close-others__" };
    emit("close-others", tabId);
    void nextTick(() => {
      pendingCloseFocus.value = null;
      focusedTabId.value = tabId;
      focusTab(tabId);
    });
  }
}

function onCloseKeydown(event: KeyboardEvent, tabId: string): void {
  if (event.key !== "Enter" && event.key !== " " && event.key !== "Spacebar" && event.key !== "Space") return;
  if (event.repeat) return;
  event.preventDefault();
  event.stopPropagation();
  requestClose(tabId);
}

function onTabKeydown(event: KeyboardEvent, tab: RightSidebarTabState, index: number): void {
  const eventTarget = event.target as HTMLElement | null;
  if (eventTarget?.closest(".rsb-tab-close")) return;
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    activate(tab);
    return;
  }
  if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
    event.preventDefault();
    openMenuFromKeyboard(tab);
    return;
  }
  if (event.key !== "ArrowRight" && event.key !== "ArrowLeft" && event.key !== "Home" && event.key !== "End") return;
  event.preventDefault();
  const tabs = props.tabs;
  if (!tabs.length) return;
  let nextIndex = index;
  if (event.key === "Home") nextIndex = 0;
  else if (event.key === "End") nextIndex = tabs.length - 1;
  else if (event.key === "ArrowRight") nextIndex = (index + 1) % tabs.length;
  else nextIndex = (index - 1 + tabs.length) % tabs.length;
  const targetTab = tabs[nextIndex];
  if (!targetTab) return;
  focusedTabId.value = targetTab.id;
  void nextTick(() => focusTab(targetTab.id));
}

function onMenuKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    closeMenu(true);
    return;
  }
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") return;
  event.preventDefault();
  const items = Array.from(
    tabMenu.value?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([disabled])') ?? [],
  );
  if (!items.length) return;
  const current = items.indexOf(document.activeElement as HTMLButtonElement);
  let nextIndex = current;
  if (event.key === "Home") nextIndex = 0;
  else if (event.key === "End") nextIndex = items.length - 1;
  else if (event.key === "ArrowDown") nextIndex = (current + 1 + items.length) % items.length;
  else nextIndex = (current - 1 + items.length) % items.length;
  items[nextIndex]?.focus();
}

function onDragStart(index: number, event: DragEvent): void {
  dragFrom.value = index;
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = "move";
    // Firefox refuses to start a drag without payload.
    event.dataTransfer.setData("text/plain", String(index));
  }
}

function onDragOver(index: number, event: DragEvent): void {
  if (dragFrom.value === null) return;
  event.preventDefault();
  dragOver.value = index;
}

function onDrop(index: number): void {
  const from = dragFrom.value;
  dragFrom.value = null;
  dragOver.value = null;
  if (from === null || from === index) return;
  emit("reorder", { from, to: index });
}

function onDragEnd(): void {
  dragFrom.value = null;
  dragOver.value = null;
}

function onDocumentPointerDown(event: PointerEvent): void {
  const target = event.target as HTMLElement | null;
  if (target?.closest(".rsb-tab-menu")) return;
  if (menuTabId.value) closeMenu();
  if (addOpen.value && !target?.closest(".rsb-add-wrap")) addOpen.value = false;
}

function onDocumentKeydown(event: KeyboardEvent): void {
  if (event.key !== "Escape") return;
  if (menuTabId.value) {
    event.preventDefault();
    closeMenu(true);
    return;
  }
  if (addOpen.value) {
    event.preventDefault();
    addOpen.value = false;
    addButton.value?.focus();
  }
}

document.addEventListener("pointerdown", onDocumentPointerDown, true);
document.addEventListener("keydown", onDocumentKeydown);
onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onDocumentPointerDown, true);
  document.removeEventListener("keydown", onDocumentKeydown);
});
</script>

<template>
  <div ref="rootRef" class="rsb-tabbar" data-test="right-sidebar-tab-bar" @contextmenu.prevent>
    <div ref="strip" class="rsb-tab-strip" role="tablist" :aria-label="labels.tabList">
      <div
        v-for="(tab, index) in tabs"
        :key="tab.id"
        class="rsb-tab"
        :class="{
          'is-active': tab.id === activeTabId,
          'is-member': isMemberTab(tab),
          'is-dragging': dragFrom === index,
          'is-drop-target': dragOver === index && dragFrom !== index,
        }"
        role="tab"
        draggable="true"
        :tabindex="rovingTabId === tab.id ? 0 : -1"
        :aria-selected="tab.id === activeTabId"
        :aria-label="tabAriaLabel(tab)"
        :title="tabAriaLabel(tab)"
        :data-test="`right-sidebar-tab`"
        :data-kind="tab.kind"
        :data-tab-id="tab.id"
        :data-member-state="isMemberTab(tab) ? memberStatus(tab) : undefined"
        @focus="focusedTabId = tab.id"
        @click="activate(tab)"
        @keydown="onTabKeydown($event, tab, index)"
        @auxclick.prevent="($event.button === 1) && requestClose(tab.id)"
        @contextmenu.prevent.stop="openMenu(tab, $event)"
        @dragstart="onDragStart(index, $event)"
        @dragover="onDragOver(index, $event)"
        @drop.prevent="onDrop(index)"
        @dragend="onDragEnd"
      >
        <template v-if="isMemberTab(tab)">
          <span class="rsb-tab-member-avatar" data-test="right-sidebar-tab-member-avatar">
            <BotAvatar
              :avatar="memberInfoFor(tab)?.avatar"
              :driver="memberDriver(tab)"
              :name="memberLabel(tab)"
              :size="18"
              static
            />
            <TeamMemberStatusIcon
              class="rsb-tab-member-status"
              data-test="right-sidebar-tab-member-status"
              :state="memberStatus(tab)"
            />
          </span>
          <span class="rsb-tab-label rsb-tab-member-label">{{ tabLabel(tab) }}</span>
          <span
            v-if="memberMachineName(tab)"
            class="rsb-tab-machine"
            data-test="right-sidebar-tab-machine"
            :title="memberMachineName(tab)"
          >
            <WifiOff v-if="memberMachineOffline(tab)" :size="10" data-test="right-sidebar-tab-machine-offline" aria-hidden="true" />
            <Monitor v-else :size="10" aria-hidden="true" />
            <span class="rsb-tab-machine-name">{{ memberMachineName(tab) }}</span>
          </span>
        </template>
        <template v-else>
          <component :is="tabIcon(tab.kind)" v-if="tabIcon(tab.kind)" :size="13" class="rsb-tab-icon" aria-hidden="true" />
          <span class="rsb-tab-label">{{ tabLabel(tab) }}</span>
        </template>
        <button
          type="button"
          class="rsb-tab-close"
          :data-test="`right-sidebar-tab-close`"
          :aria-label="closeLabel(tab)"
          :title="closeLabel(tab)"
          @click.stop="requestClose(tab.id)"
          @keydown="onCloseKeydown($event, tab.id)"
          @auxclick.stop.prevent
        ><span aria-hidden="true">×</span></button>
      </div>
    </div>

    <div ref="addWrap" class="rsb-add-wrap" :class="{ 'is-right': addAlign === 'right' }">
      <button
        ref="addButton"
        type="button"
        class="rsb-add"
        data-test="right-sidebar-add"
        :aria-label="labels.add"
        :title="labels.add"
        aria-haspopup="menu"
        :aria-expanded="addOpen"
        @click.stop="toggleAdd"
      ><Plus :size="14" aria-hidden="true" /></button>
      <Transition name="ui-pop">
      <AddTabDropdown
        v-if="addOpen"
        :kinds="menuKinds"
        :open-kinds="tabs.map((tab) => tab.kind)"
        :locale="locale"
        :members="members"
        :open-member-ids="openMemberIds"
        :can-create-member="canCreateMember"
        :create-member-reason="createMemberReason"
        :show-member-actions="hasScope"
        :can-save-preset="canSavePreset"
        @pick="pick"
        @create-worker="onCreateWorker"
        @open-presets="onOpenPresets"
        @save-team-template="onSaveTeamTemplate"
        @pick-member="onPickMember"
        @reopen-member="onReopenMember"
        @configure-agents="onConfigureAgents"
      />
      </Transition>
    </div>

    <div class="rsb-tabbar-actions">
      <button
        type="button"
        class="rsb-bar-button"
        data-test="right-sidebar-maximize"
        :aria-label="maximized ? labels.restore : labels.maximize"
        :title="maximized ? labels.restore : labels.maximize"
        :aria-pressed="maximized"
        @click="emit('toggle-maximize')"
      >
        <Minimize2 v-if="maximized" :size="13" aria-hidden="true" />
        <Maximize2 v-else :size="13" aria-hidden="true" />
      </button>
      <button
        type="button"
        class="rsb-bar-button"
        data-test="right-sidebar-collapse"
        :aria-label="labels.collapse"
        :title="labels.collapse"
        @click="emit('collapse')"
      ><PanelRightClose :size="13" aria-hidden="true" /></button>
    </div>

    <div
      v-if="menuTab"
      ref="tabMenu"
      class="rsb-tab-menu"
      role="menu"
      data-test="right-sidebar-tab-menu"
      :style="{ left: `${menuX}px`, top: `${menuY}px` }"
      tabindex="-1"
      @keydown="onMenuKeydown"
    >
      <button
        type="button"
        role="menuitem"
        class="rsb-menu-item"
        data-test="right-sidebar-menu-move-left"
        :disabled="menuIndex <= 0"
        @click="runMenu('move-left')"
      ><span>{{ labels.moveLeft }}</span></button>
      <button
        type="button"
        role="menuitem"
        class="rsb-menu-item"
        data-test="right-sidebar-menu-move-right"
        :disabled="menuIndex < 0 || menuIndex >= tabs.length - 1"
        @click="runMenu('move-right')"
      ><span>{{ labels.moveRight }}</span></button>
      <div class="rsb-menu-sep" role="separator" />
      <button type="button" role="menuitem" class="rsb-menu-item" data-test="right-sidebar-menu-close" @click="runMenu('close')">
        <span>{{ labels.close }}</span>
      </button>
      <button
        type="button"
        role="menuitem"
        class="rsb-menu-item"
        data-test="right-sidebar-menu-close-others"
        :disabled="tabs.length <= 1"
        @click="runMenu('close-others')"
      ><span>{{ labels.closeOthers }}</span></button>
      <button type="button" role="menuitem" class="rsb-menu-item" data-test="right-sidebar-menu-close-all" @click="runMenu('close-all')">
        <span>{{ labels.closeAll }}</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.rsb-tabbar {
  position: relative;
  /* Above the body: the tab menu is taller than the bar and must paint over
     whatever tab is showing, not behind it. */
  z-index: 2;
  display: flex;
  flex: none;
  align-items: flex-end;
  height: 36px;
  padding: 0 0.375rem;
  border-bottom: 1px solid var(--hairline);
  background: var(--panel-bg, var(--surface));
  gap: 0.25rem;
}
.rsb-tab-strip {
  display: flex;
  flex: 1;
  min-width: 0;
  align-items: flex-end;
  gap: 0.125rem;
  overflow-x: auto;
  scrollbar-width: none;
}
.rsb-tab-strip::-webkit-scrollbar { display: none; }
.rsb-tab {
  display: flex;
  max-width: 11rem;
  height: 30px;
  flex: none;
  align-items: center;
  gap: 0.375rem;
  padding: 0 0.25rem 0 0.625rem;
  border: 1px solid transparent;
  border-bottom: 0;
  border-radius: 0.5rem 0.5rem 0 0;
  color: var(--fg-muted);
  font-size: 0.75rem;
  cursor: default;
  transition: background var(--dur-micro) var(--ease), color var(--dur-micro) var(--ease);
}
.rsb-tab.is-member { max-width: 14rem; gap: 0.4375rem; }
.rsb-tab:hover { background: color-mix(in srgb, var(--fg) 6%, transparent); color: var(--fg); }
.rsb-tab.is-active {
  border-color: rgb(var(--c-border));
  background: var(--raised);
  color: var(--fg);
  font-weight: 550;
  box-shadow: none;
}
.dark .rsb-tab.is-active {
  background: var(--selected);
}
.rsb-tab:focus-visible { outline: 2px solid var(--focus); outline-offset: -2px; }
.rsb-tab.is-dragging { opacity: 0.5; }
.rsb-tab.is-drop-target { outline: 2px solid var(--focus); outline-offset: -2px; }
.rsb-tab-icon { flex: none; opacity: 0.8; }
.rsb-tab-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rsb-tab-member-label { max-width: 9em; }
.rsb-tab-machine {
  display: inline-flex;
  min-width: 0;
  max-width: 7.5em;
  flex: 0 1 auto;
  align-items: center;
  gap: 0.1875rem;
  color: var(--fg-muted);
  font-size: 0.625rem;
  line-height: 1;
}
.rsb-tab-machine-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rsb-tab-member-avatar {
  position: relative;
  display: grid;
  width: 18px;
  height: 18px;
  flex: none;
  place-items: center;
}
.rsb-tab-member-status {
  position: absolute;
  right: -4px;
  bottom: -4px;
}
.rsb-tab-close {
  display: grid;
  width: 24px;
  height: 24px;
  flex: none;
  place-items: center;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--fg-muted);
  font-size: 0.875rem;
  line-height: 1;
  cursor: pointer;
  opacity: 0;
  transition: opacity var(--dur-micro) var(--ease), background var(--dur-micro) var(--ease), color var(--dur-micro) var(--ease);
}
.rsb-tab:hover .rsb-tab-close,
.rsb-tab.is-active .rsb-tab-close,
.rsb-tab:focus-within .rsb-tab-close,
.rsb-tab-close:focus-visible { opacity: 1; }
.rsb-tab-close:hover { background: var(--fill-hover); color: var(--fg); }
.rsb-tab-close:focus-visible { outline: 2px solid var(--focus); outline-offset: -2px; }
.rsb-add-wrap { position: relative; flex: none; align-self: center; }
.rsb-add-wrap.is-right .rsb-add-menu { left: auto; right: 0; transform-origin: top right; }
.rsb-add,
.rsb-bar-button {
  display: grid;
  width: 1.75rem;
  height: 1.75rem;
  flex: none;
  place-items: center;
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
  transition: background var(--dur-micro) var(--ease), color var(--dur-micro) var(--ease);
}
.rsb-add:hover,
.rsb-bar-button:hover { background: var(--fill-hover); color: var(--fg); }
.rsb-add:focus-visible,
.rsb-bar-button:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
.rsb-tabbar-actions {
  display: flex;
  flex: none;
  align-items: center;
  gap: 0.125rem;
  padding-bottom: 0.1875rem;
}
.rsb-tab-menu {
  position: absolute;
  z-index: 40;
  display: grid;
  min-width: 9.5rem;
  padding: 0.25rem;
  border: 1px solid var(--hairline);
  border-radius: var(--r-menu);
  background: var(--raised);
  box-shadow: var(--shadow-press);
}
.rsb-menu-item {
  padding: 0.375rem 0.5rem;
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  color: var(--fg);
  font-size: 0.75rem;
  text-align: left;
  cursor: pointer;
}
.rsb-menu-item:hover:not(:disabled) { background: var(--fill-hover); }
.rsb-menu-item:focus-visible { outline: 2px solid var(--focus); outline-offset: -2px; }
.rsb-menu-item:disabled { color: var(--fg-muted); opacity: 0.45; cursor: default; }
.rsb-menu-sep { height: 1px; margin: 0.25rem 0.125rem; background: var(--hairline); }
@media (pointer: coarse) {
  .rsb-tab-close { width: 44px; height: 44px; opacity: 1; }
  .rsb-add, .rsb-bar-button { width: 44px; height: 44px; }
  .rsb-tabbar { height: auto; min-height: 44px; }
  .rsb-tab { height: 44px; }
  .rsb-menu-item { min-height: 44px; }
}
@media (prefers-reduced-motion: reduce) {
  .rsb-tab, .rsb-tab-close, .rsb-add, .rsb-bar-button { transition: none; }
}
</style>
