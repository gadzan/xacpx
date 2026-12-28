<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch, type Directive } from "vue";
import { Archive, Bell, Check, CheckCheck, ChevronRight, ChevronUp, LayoutGrid, LayoutList, Plus, RefreshCw, Search, Server, Settings } from "lucide-vue-next";
import type { Thread, ThreadEvent, ThreadKind } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, ThreadScope } from "./store";
import { useThreadStore } from "./store";
import { adapterFor, creatableKinds as defaultCreatableKinds } from "./kind-adapters";
import { PLUGIN_UI_HOST_KEY, type PluginUIHost } from "./plugin-ui";
import PluginSlot from "./PluginSlot.vue";
import { resolveThreadLocale, threadText, type ThreadLocale, type ThreadTextKey } from "./text";
import { displayInstanceName, ensureInstanceNames } from "./instance-name";
import { avatarForThread, threadAvatarMembers, threadSettings } from "../lib/bot-avatar-state";
import { botDisabled, setBotDisabled } from "../lib/bot-group-api";
import { loadBotsViewMode, loadPinnedThreads, loadReadSequences, saveBotsViewMode, savePinnedThreads, saveReadSequences, threadPinKey, THREAD_BOTS_VIEW_STORAGE_KEY, THREAD_PINS_STORAGE_KEY, THREAD_READ_SEQUENCES_STORAGE_KEY, type SidebarBotViewMode } from "../lib/sidebar-prefs";
import ThreadSidebarRow from "../components/ThreadSidebarRow.vue";
import Tooltip from "../components/Tooltip.vue";
import { needsAttention, type SidebarAttentionSignals } from "../lib/sidebar-filter";
import BrandLogo from "../components/BrandLogo.vue";
import type { AvatarMember } from "../components/GroupAvatarStack.vue";
import BotRemovalDialog from "../components/BotRemovalDialog.vue";
import GroupRemovalDialog from "../components/GroupRemovalDialog.vue";

type SessionGroup = {
  key: string;
  workspace: string;
  active: Thread[];
};
type BotEntry = { thread: Thread; depth: number; disabled: boolean };
type ArchivedSessionEntry = { instanceId: string; thread: Thread };
type RemovalTarget = { instanceId: string; thread: Thread };

const props = defineProps<{
  store?: ThreadEngine;
  activeScope?: ThreadScope | null;
  locale?: ThreadLocale | string;
  /** The mobile full-screen home owns the top bar, so the sidebar drops its
   *  own brand row instead of stacking a second header under the floating one. */
  home?: boolean;
  /** Live `/ws/rpc` connection status for the footer health line. Healthy is
   *  silent there too: a neutral instance icon and quiet text, no green dot. */
  connectionStatus?: "online" | "connecting" | "reconnecting" | "offline";
}>();

const emit = defineEmits<{
  open: [payload: { scope: ThreadScope; split: boolean }];
  create: [payload: { instanceId: string; kind: ThreadKind }];
  removed: [scope: ThreadScope];
}>();

const PAGE_SIZE = 50;
const SIDEBAR_KINDS: ThreadKind[] = ["session", "direct", "group", "topic"];
const store: ThreadEngine = props.store ?? useThreadStore();
const pluginHost = inject<PluginUIHost | null>(PLUGIN_UI_HOST_KEY, null);
const createKinds = computed(() => pluginHost?.creatableKinds.value ?? defaultCreatableKinds());
const sessionCreateEntry = computed(() => createKinds.value.find((entry) => entry.kind === "session"));
const directCreateEntry = computed(() => createKinds.value.find((entry) => entry.kind === "direct"));
const groupCreateEntry = computed(() => createKinds.value.find((entry) => entry.kind === "group"));
const t = (key: ThreadTextKey) => threadText(key, resolveThreadLocale(props.locale));
const search = ref("");
const attentionOnly = ref(false);
const expanded = ref<Record<string, boolean>>({});
const groupExpanded = ref<Record<string, boolean>>({});
const archiveExpanded = ref(false);
const gridExpanded = ref<Record<string, boolean>>({});
const gridWidths = ref<Record<string, number>>({});
const disabledExpanded = ref<Record<string, boolean>>({});
const botViewMode = ref<SidebarBotViewMode>(loadBotsViewMode());
const removalFor = ref<RemovalTarget | null>(null);
const restoringKey = ref<string | null>(null);
const renamingKey = ref<string | null>(null);
const renameDraft = ref("");
const deleteKey = ref<string | null>(null);
const loading = ref(false);
const loadingMore = ref<Record<string, boolean>>({});
const error = ref<string | null>(null);
const listRevision = ref(0);
const pinned = ref(loadPinnedThreads());
const readSequences = ref(loadReadSequences());

const instanceIds = computed(() => {
  const ids = new Set(store.data.remoteInstances.map((instance) => instance.instanceId));
  for (const list of Object.values(store.data.lists)) {
    if (list.query.instanceId) ids.add(list.query.instanceId);
  }
  return [...ids].sort();
});

const onlineIds = computed(() =>
  new Set(store.data.remoteInstances.filter((instance) => instance.online).map((instance) => instance.instanceId)),
);

const allThreads = computed(() => {
  void listRevision.value;
  const seen = new Set<string>();
  const entries: Array<{ instanceId: string; thread: Thread }> = [];
  for (const instanceId of instanceIds.value) {
    for (const thread of store.threadsForKinds(instanceId, SIDEBAR_KINDS)) {
      const key = threadPinKey(instanceId, thread.id);
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push({ instanceId, thread });
    }
  }
  return entries;
});

const sessionThreads = computed(() => allThreads.value.filter((entry) => isSessionKind(entry.thread.kind)));
const botThreads = computed(() => allThreads.value.filter((entry) => isBotKind(entry.thread.kind)));
const activeKey = computed(() => props.activeScope ? threadPinKey(props.activeScope.instanceId, props.activeScope.threadId) : "");
const sidebarSignals = computed(() => {
  let unread = 0;
  let needsYou = 0;
  let running = 0;
  for (const { instanceId, thread } of allThreads.value) {
    unread += unreadCount(instanceId, thread);
    if (needsYouCount(instanceId, thread) > 0) needsYou += 1;
    if (isRunning(instanceId, thread)) running += 1;
  }
  return { unread, needsYou, running };
});
function isSessionKind(kind: ThreadKind): boolean {
  return kind !== "direct" && kind !== "group" && kind !== "topic";
}

function isBotKind(kind: ThreadKind): boolean {
  return kind === "direct" || kind === "group" || kind === "topic";
}

const activeThread = computed(() => {
  if (!props.activeScope) return undefined;
  return store.pane(props.activeScope)?.thread
    ?? store.threadsForKinds(props.activeScope.instanceId, SIDEBAR_KINDS).find((thread) => thread.id === props.activeScope?.threadId);
});
const activeKind = computed(() => activeThread.value?.kind);
const compatibilityMode = computed<"sessions" | "bots" | undefined>(() => {
  if (!activeKind.value) return undefined;
  return isBotKind(activeKind.value) ? "bots" : "sessions";
});
const sidebarActions = {
  setMode: (_mode: "sessions" | "bots") => { /* The unified list has no mode switch; mode follows the open thread. */ },
  openThread: (scope: ThreadScope, split = false) => emit("open", { scope, split }),
  createThread: (instanceId: string, kind: ThreadKind) => chooseCreate(instanceId, kind),
  toggleGroup: (instanceId: string, groupKey: string) => toggleGroup(`${instanceId}:${groupKey}`),
  togglePin: (scope: ThreadScope) => {
    const thread = store.threadsForKinds(scope.instanceId, SIDEBAR_KINDS).find((entry) => entry.id === scope.threadId);
    if (thread) togglePin(scope.instanceId, thread);
  },
  refresh: () => { void refresh(); },
};
const sidebarContext = computed(() => ({
  scope: props.activeScope ?? undefined,
  // Compatibility for plugins built for the former tab split. There is no
  // mode switch anymore: this reports the open thread's region, and is
  // absent when nothing is open rather than pretending a region is active.
  mode: compatibilityMode.value,
  sessionCount: sessionThreads.value.length,
  botCount: botThreads.value.length,
  ...sidebarSignals.value,
  actions: sidebarActions,
}));
const sidebarContextKey = computed(() => [
  compatibilityMode.value ?? "",
  sessionThreads.value.length,
  botThreads.value.length,
  sidebarSignals.value.unread,
  sidebarSignals.value.needsYou,
  sidebarSignals.value.running,
  activeKey.value,
  loading.value,
  error.value ?? "",
].join(":"));
const activePaneSequence = computed(() => {
  if (!props.activeScope) return 0;
  return Math.max(activeThread.value?.nextSeq ?? 0, store.threadSequence(props.activeScope));
});

function matchesSearch(instanceId: string, thread: Thread): boolean {
  const query = search.value.trim().toLowerCase();
  if (!query) return true;
  return thread.id.toLowerCase().includes(query)
    || (thread.title ?? "").toLowerCase().includes(query)
    || (thread.workspaceId ?? "").toLowerCase().includes(query)
    || workspaceLabel(instanceId, thread).toLowerCase().includes(query)
    || agentLabel(thread).toLowerCase().includes(query);
}

function attentionSignals(instanceId: string, thread: Thread): SidebarAttentionSignals {
  return {
    running: isRunning(instanceId, thread),
    needsYou: needsYouCount(instanceId, thread),
    queued: hasQueuedTurn(instanceId, thread),
    unread: unreadCount(instanceId, thread),
  };
}

function matchesAttention(instanceId: string, thread: Thread): boolean {
  return needsAttention(attentionSignals(instanceId, thread));
}

function matchesVisible(instanceId: string, thread: Thread): boolean {
  if (!matchesSearch(instanceId, thread)) return false;
  if (!attentionOnly.value) return true;
  return matchesAttention(instanceId, thread);
}

function botMatchesVisible(instanceId: string, thread: Thread): boolean {
  if (!attentionOnly.value) return matchesSearch(instanceId, thread);
  if (thread.kind !== "topic") return hasAttentionDescendant(instanceId, thread) || (matchesSearch(instanceId, thread) && matchesAttention(instanceId, thread));
  return matchesSearch(instanceId, thread) && matchesAttention(instanceId, thread);
}

function hasAttentionDescendant(instanceId: string, thread: Thread): boolean {
  const children = store.threadsForKinds(instanceId, SIDEBAR_KINDS).filter((candidate) => candidate.parentThreadId === thread.id && isBotKind(candidate.kind));
  return children.some((child) => (matchesSearch(instanceId, child) && matchesAttention(instanceId, child)) || hasAttentionDescendant(instanceId, child));
}

/** Effective disabled state mirrors botEntries inheritance: a bot is
 *  disabled when it or any ancestor bot is disabled. */
function isEffectivelyDisabledBot(instanceId: string, thread: Thread): boolean {
  let current: Thread | undefined = thread;
  const seen = new Set<string>();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    if (current.kind !== "topic" && botDisabled(current, threadEvents(instanceId, current))) return true;
    current = current.parentThreadId
      ? store.threadsForKinds(instanceId, SIDEBAR_KINDS).find((candidate) => candidate.id === current?.parentThreadId)
      : undefined;
  }
  return false;
}

/** Badge count must always agree with what the attention filter shows:
 *  search-matching, signal-matching threads, excluding disabled bots
 *  (unless the disabled bot is the active chain kept visible). */
function countsTowardAttentionBadge(entry: { instanceId: string; thread: Thread }): boolean {
  if (!matchesSearch(entry.instanceId, entry.thread)) return false;
  if (!matchesAttention(entry.instanceId, entry.thread)) return false;
  if (isBotKind(entry.thread.kind)
    && isEffectivelyDisabledBot(entry.instanceId, entry.thread)
    && !activeBotChain(entry.instanceId).has(entry.thread.id)) return false;
  return true;
}

function visibleThreads(instanceId: string): Thread[] {
  void listRevision.value;
  return store.threadsForKinds(instanceId, SIDEBAR_KINDS).filter((thread) => {
    if (isBotKind(thread.kind)) return botMatchesVisible(instanceId, thread);
    return matchesVisible(instanceId, thread);
  });
}

function isExpanded(key: string): boolean {
  return expanded.value[key] !== false;
}

function toggleInstance(key: string): void {
  expanded.value = { ...expanded.value, [key]: !isExpanded(key) };
}

function isGroupExpanded(key: string): boolean {
  return groupExpanded.value[key] !== false;
}

function toggleGroup(key: string): void {
  groupExpanded.value = { ...groupExpanded.value, [key]: !isGroupExpanded(key) };
}

const DEFAULT_GRID_SLOTS = 5;
const GRID_AVATAR_PX = 32;
const GRID_GAP_PX = 6;
const gridLists = new Map<string, HTMLElement>();
let gridResizeObserver: ResizeObserver | undefined;

function setGridWidth(instanceId: string, width: number): void {
  const previous = gridWidths.value[instanceId] ?? 0;
  if (Math.abs(previous - width) < 1) return;
  gridWidths.value = { ...gridWidths.value, [instanceId]: width };
}

function measureGridList(instanceId: string, element: HTMLElement): void {
  setGridWidth(instanceId, element.getBoundingClientRect().width);
}

function attachGridList(instanceId: string, element: HTMLElement): void {
  const previous = gridLists.get(instanceId);
  if (previous === element) return;
  if (previous) gridResizeObserver?.unobserve(previous);
  gridLists.set(instanceId, element);
  gridResizeObserver?.observe(element);
  measureGridList(instanceId, element);
}

function detachGridList(instanceId: string, element: HTMLElement): void {
  if (gridLists.get(instanceId) !== element) return;
  gridResizeObserver?.unobserve(element);
  gridLists.delete(instanceId);
  setGridWidth(instanceId, 0);
}

const vGridMeasure: Directive<HTMLElement, string> = {
  mounted(element, binding) {
    attachGridList(binding.value, element);
  },
  updated(element, binding) {
    if (!binding.oldValue || binding.value === binding.oldValue) return;
    detachGridList(binding.oldValue, element);
    attachGridList(binding.value, element);
  },
  unmounted(element, binding) {
    detachGridList(binding.value, element);
  },
};

function measureGridLists(): void {
  for (const [instanceId, element] of gridLists) measureGridList(instanceId, element);
}

function gridSlotCount(instanceId: string): number {
  const width = gridWidths.value[instanceId] ?? 0;
  if (width <= 0) return DEFAULT_GRID_SLOTS;
  return Math.max(2, Math.floor((width + GRID_GAP_PX) / (GRID_AVATAR_PX + GRID_GAP_PX)));
}

function toggleGridExpanded(instanceId: string): void {
  gridExpanded.value = { ...gridExpanded.value, [instanceId]: gridExpanded.value[instanceId] !== true };
}

function workspaceLabel(instanceId: string, thread: Thread): string {
  if (!thread.workspaceId) return t("noWorkspace");
  return store.workspacesForInstance(instanceId).find((workspace) => workspace.id === thread.workspaceId)?.name
    ?? thread.workspaceId;
}

function agentLabel(thread: Thread): string {
  return thread.switchTarget?.agent ?? thread.executionDriver ?? thread.profileId ?? t("unknownAgent");
}

function groupSlotContext(instanceId: string, group: SessionGroup) {
  const key = `${instanceId}:${group.key}`;
  return {
    instanceId,
    mode: "sessions" as const,
    groupKey: group.key,
    workspace: group.workspace,
    activeCount: group.active.length,
    archivedCount: 0,
    expanded: isGroupExpanded(key),
    actions: {
      setMode: (_mode: "sessions" | "bots") => { /* See sidebarActions.setMode. */ },
      toggleGroup: () => toggleGroup(key),
      openThread: (scope: ThreadScope, split = false) => emit("open", { scope, split }),
      createThread: (targetInstanceId: string, kind: ThreadKind) => chooseCreate(targetInstanceId, kind),
    },
  };
}

function groupSlotKey(instanceId: string, group: SessionGroup): string {
  return `${instanceId}:${group.key}:${group.active.length}:${isGroupExpanded(`${instanceId}:${group.key}`)}`;
}

function pinRank(instanceId: string, thread: Thread): number {
  const index = pinned.value.indexOf(threadPinKey(instanceId, thread.id));
  return index < 0 ? Number.POSITIVE_INFINITY : index;
}

function sortThreads(instanceId: string, threads: Thread[], byName = false): Thread[] {
  return [...threads].sort((left, right) => {
    const leftRank = pinRank(instanceId, left);
    const rightRank = pinRank(instanceId, right);
    if (leftRank !== rightRank) return leftRank - rightRank;
    if (byName) return (left.title ?? left.id).localeCompare(right.title ?? right.id, undefined, { sensitivity: "base" });
    return right.updatedAt.localeCompare(left.updatedAt);
  });
}

function sessionGroups(instanceId: string): SessionGroup[] {
  const groups = new Map<string, SessionGroup>();
  for (const thread of visibleThreads(instanceId).filter((entry) => isSessionKind(entry.kind) && entry.status !== "archived")) {
    const workspace = workspaceLabel(instanceId, thread);
    const key = thread.workspaceId ?? "*";
    let group = groups.get(key);
    if (!group) {
      group = { key, workspace, active: [] };
      groups.set(key, group);
    }
    group.active.push(thread);
  }
  return [...groups.values()]
    .map((group) => ({ ...group, active: sortThreads(instanceId, group.active) }))
    .sort((left, right) => left.workspace.localeCompare(right.workspace, undefined, { sensitivity: "base" }));
}

const singleInstance = computed(() => instanceIds.value.length <= 1);
const multiInstance = computed(() => instanceIds.value.length > 1);
const singleInstanceId = computed(() => instanceIds.value.length === 1 ? instanceIds.value[0]! : null);
const singleOffline = computed(() => singleInstanceId.value !== null && !onlineIds.value.has(singleInstanceId.value));
const archivedSessionEntries = computed<ArchivedSessionEntry[]>(() => {
  const entries: ArchivedSessionEntry[] = [];
  for (const instanceId of instanceIds.value) {
    const archived = visibleThreads(instanceId).filter((thread) => isSessionKind(thread.kind) && thread.status === "archived");
    for (const thread of archived) entries.push({ instanceId, thread });
  }
  return entries.sort((left, right) => {
    const leftRank = pinRank(left.instanceId, left.thread);
    const rightRank = pinRank(right.instanceId, right.thread);
    if (leftRank !== rightRank) return leftRank - rightRank;
    const byUpdated = right.thread.updatedAt.localeCompare(left.thread.updatedAt);
    if (byUpdated !== 0) return byUpdated;
    const byInstance = left.instanceId.localeCompare(right.instanceId);
    return byInstance !== 0 ? byInstance : left.thread.id.localeCompare(right.thread.id);
  });
});
const archivedSessionsLabel = computed(() => isZh()
  ? `已归档 (${archivedSessionEntries.value.length})`
  : `Archived (${archivedSessionEntries.value.length})`);

function archivedSessionHint(entry: ArchivedSessionEntry): string {
  const workspace = workspaceLabel(entry.instanceId, entry.thread);
  const instance = displayInstanceName(store, entry.instanceId);
  return multiInstance.value ? `${instance} · ${workspace}` : workspace;
}

function botEntries(instanceId: string): BotEntry[] {
  const threads = visibleThreads(instanceId).filter((thread) => isBotKind(thread.kind));
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const children = new Map<string, Thread[]>();
  for (const thread of threads) {
    if (thread.kind !== "topic" || !thread.parentThreadId || !byId.has(thread.parentThreadId)) continue;
    const siblings = children.get(thread.parentThreadId) ?? [];
    siblings.push(thread);
    children.set(thread.parentThreadId, siblings);
  }
  const roots = threads.filter((thread) => thread.kind !== "topic"
    || !thread.parentThreadId
    || !byId.has(thread.parentThreadId));
  const entries: BotEntry[] = [];
  const seen = new Set<string>();
  const append = (thread: Thread, depth: number, inheritedDisabled: boolean): void => {
    if (seen.has(thread.id)) return;
    seen.add(thread.id);
    const ownDisabled = thread.kind !== "topic" && botDisabled(thread, threadEvents(instanceId, thread));
    const disabled = inheritedDisabled || ownDisabled;
    entries.push({ thread, depth, disabled });
    for (const child of sortThreads(instanceId, children.get(thread.id) ?? [])) append(child, depth + 1, disabled);
  };
  for (const root of sortThreads(instanceId, roots, true)) append(root, root.kind === "topic" ? 1 : 0, false);
  return entries;
}

function activeBotChain(instanceId: string): Set<string> {
  const chain = new Set<string>();
  const all = store.threadsForKinds(instanceId, SIDEBAR_KINDS);
  let current = props.activeScope?.instanceId === instanceId
    ? all.find((thread) => thread.id === props.activeScope?.threadId)
    : undefined;
  while (current) {
    chain.add(current.id);
    current = current.parentThreadId ? all.find((thread) => thread.id === current?.parentThreadId) : undefined;
  }
  return chain;
}

function enabledBotEntries(instanceId: string): BotEntry[] {
  const chain = activeBotChain(instanceId);
  return botEntries(instanceId).filter((entry) => !entry.disabled || chain.has(entry.thread.id));
}

/** Grid view is a roster of teammates, so nested Topics stay in list view. */
function visibleBotEntries(instanceId: string): BotEntry[] {
  const entries = enabledBotEntries(instanceId);
  if (botViewMode.value === "list") return entries;
  return entries.filter((entry) => entry.thread.kind === "direct" || entry.thread.kind === "group");
}

function chooseBotView(mode: SidebarBotViewMode): void {
  botViewMode.value = mode;
  saveBotsViewMode(mode);
}

type BotGridState = { entries: BotEntry[]; overflow: number; expanded: boolean; collapsible: boolean };

function botGridState(instanceId: string): BotGridState {
  const entries = visibleBotEntries(instanceId);
  const slots = gridSlotCount(instanceId);
  const collapsible = entries.length > slots;
  const expanded = gridExpanded.value[instanceId] === true;
  if (!collapsible) return { entries, overflow: 0, expanded: false, collapsible: false };
  if (expanded) return { entries, overflow: 0, expanded: true, collapsible: true };
  const keep = slots - 1;
  const visible = entries.slice(0, keep);
  const activeIndex = entries.findIndex((entry) => isActive(instanceId, entry.thread));
  if (activeIndex >= keep) {
    if (keep <= 1) visible.splice(0, visible.length, entries[activeIndex]!);
    else visible.splice(keep - 1, 1, entries[activeIndex]!);
  }
  return { entries: visible, overflow: entries.length - visible.length, expanded: false, collapsible: true };
}

function botGridToggleLabel(state: BotGridState): string {
  if (state.expanded) return isZh() ? "收起" : "Collapse";
  return isZh() ? `展开其余 ${state.overflow} 个伙伴` : `Show ${state.overflow} more bots`;
}

const isZh = () => resolveThreadLocale(props.locale) === "zh";
const offlineLabel = computed(() => isZh() ? "已离线" : "Offline");
const footerInstanceLabel = computed(() => singleInstanceId.value ? displayInstanceName(store, singleInstanceId.value) : "xacpx");
const footerStatus = computed<"healthy" | "connecting" | "reconnecting" | "offline">(() => {
  const status = props.connectionStatus ?? "online";
  if (status === "offline" || singleOffline.value) return "offline";
  if (status === "reconnecting") return "reconnecting";
  if (status === "connecting") return "connecting";
  return "healthy";
});
const footerStatusLabel = computed(() => {
  if (footerStatus.value === "healthy") return footerInstanceLabel.value;
  return isZh()
    ? { connecting: "连接中", reconnecting: "重连中", offline: "离线" }[footerStatus.value]
    : { connecting: "Connecting", reconnecting: "Reconnecting", offline: "Offline" }[footerStatus.value];
});

type BotsMenuState = { kind: "view" } | { kind: "create"; instanceId: string } | null;
const botsMenu = ref<BotsMenuState>(null);
const botsMenuPanel = ref<HTMLElement | null>(null);
const botsMenuPosition = ref({ top: "0px", left: "0px" });
let botsMenuTrigger: HTMLElement | null = null;

function sameBotsMenu(a: BotsMenuState, b: BotsMenuState): boolean {
  if (!a || !b) return a === b;
  return a.kind === b.kind && (a.kind !== "create" || (b.kind === "create" && a.instanceId === b.instanceId));
}
function closeBotsMenu(focusTrigger = false): void {
  if (!botsMenu.value) return;
  botsMenu.value = null;
  if (focusTrigger) void nextTick(() => botsMenuTrigger?.focus());
}
function placeBotsMenu(): void {
  const trigger = botsMenuTrigger;
  if (!trigger) return;
  const width = botsMenuPanel.value?.offsetWidth || 176;
  const height = botsMenuPanel.value?.offsetHeight || 120;
  const margin = 8;
  const rect = trigger.getBoundingClientRect();
  const vw = window.innerWidth || 0;
  const vh = window.innerHeight || 0;
  let left = rect.right - width;
  if (vw) left = Math.min(Math.max(margin, left), Math.max(margin, vw - width - margin));
  let top = rect.bottom + 4;
  if (vh && top + height > vh - margin) top = Math.max(margin, rect.top - height - 4);
  botsMenuPosition.value = { top: `${top}px`, left: `${left}px` };
}
function toggleBotsMenu(next: NonNullable<BotsMenuState>, event: MouseEvent): void {
  botsMenuTrigger = event.currentTarget as HTMLElement;
  if (sameBotsMenu(botsMenu.value, next)) { closeBotsMenu(); return; }
  botsMenu.value = next;
  void nextTick(placeBotsMenu);
}
function chooseBotViewFromMenu(mode: SidebarBotViewMode): void {
  chooseBotView(mode);
  closeBotsMenu();
}
function chooseCreateFromMenu(instanceId: string, kind: ThreadKind): void {
  closeBotsMenu();
  chooseCreate(instanceId, kind);
}
function onBotsMenuKeydown(event: KeyboardEvent): void {
  if (event.key !== "Escape" || !botsMenu.value) return;
  event.preventDefault();
  event.stopPropagation();
  closeBotsMenu(true);
}
function onBotsMenuPointerDown(event: PointerEvent): void {
  if (!botsMenu.value) return;
  if ((event.target as Element | null)?.closest("[data-sidebar-bots-menu-root]")) return;
  closeBotsMenu();
}
function onBotsMenuScroll(): void { closeBotsMenu(); }
watch(botsMenu, (open) => {
  if (open) {
    document.addEventListener("keydown", onBotsMenuKeydown, true);
    document.addEventListener("pointerdown", onBotsMenuPointerDown, true);
    window.addEventListener("resize", placeBotsMenu);
    window.addEventListener("scroll", onBotsMenuScroll, true);
    return;
  }
  document.removeEventListener("keydown", onBotsMenuKeydown, true);
  document.removeEventListener("pointerdown", onBotsMenuPointerDown, true);
  window.removeEventListener("resize", placeBotsMenu);
  window.removeEventListener("scroll", onBotsMenuScroll, true);
});

function botSubtitle(instanceId: string, thread: Thread): string | undefined {
  if (thread.kind !== "direct") return undefined;
  if (isRunning(instanceId, thread)) return undefined;
  const persona = threadSettings(thread, threadEvents(instanceId, thread)).persona;
  return typeof persona === "string" ? persona.trim() || undefined : undefined;
}

function disabledBotEntries(instanceId: string): BotEntry[] {
  const chain = activeBotChain(instanceId);
  return botEntries(instanceId).filter((entry) => entry.disabled && !chain.has(entry.thread.id));
}

function disabledRootCount(instanceId: string): number {
  return disabledBotEntries(instanceId).filter((entry) => entry.thread.kind !== "topic").length;
}

function isDisabledExpanded(key: string): boolean {
  return disabledExpanded.value[key] === true;
}

function toggleDisabledBots(key: string): void {
  disabledExpanded.value = { ...disabledExpanded.value, [key]: !isDisabledExpanded(key) };
}

async function restoreBot(instanceId: string, thread: Thread): Promise<void> {
  const key = threadKey(instanceId, thread);
  if (restoringKey.value) return;
  restoringKey.value = key;
  error.value = null;
  try {
    const result = await setBotDisabled(store, { instanceId, threadId: thread.id, disabled: false });
    if (!result.ok && !result.unavailable) throw new Error(result.message);
    if (!result.ok) await store.updateThread({ instanceId, threadId: thread.id }, { settings: { botDisabled: false, disabled: false } });
    await store.loadThread({ instanceId, threadId: thread.id });
    listRevision.value += 1;
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    restoringKey.value = null;
  }
}

function threadKey(instanceId: string, thread: Thread): string {
  return threadPinKey(instanceId, thread.id);
}

function threadEvents(instanceId: string, thread: Thread): ThreadEvent[] {
  return store.pane({ instanceId, threadId: thread.id })?.events ?? [];
}

function groupMembers(instanceId: string, thread: Thread): AvatarMember[] {
  const pane = store.pane({ instanceId, threadId: thread.id });
  return threadAvatarMembers(thread, pane?.members ?? [], pane?.events ?? []);
}

function paneSequence(scope: ThreadScope): number {
  return store.threadSequence(scope);
}

function latestSequence(instanceId: string, thread: Thread): number {
  return Math.max(thread.nextSeq, paneSequence({ instanceId, threadId: thread.id }));
}

function unreadCount(instanceId: string, thread: Thread): number {
  const key = threadPinKey(instanceId, thread.id);
  return Math.max(0, latestSequence(instanceId, thread) - (readSequences.value[key] ?? thread.nextSeq));
}

function needsYouCount(instanceId: string, thread: Thread): number {
  return store.pendingApprovalCount({ instanceId, threadId: thread.id });
}

function isRunning(instanceId: string, thread: Thread): boolean {
  return store.activeTurn({ instanceId, threadId: thread.id }) !== undefined;
}

/**
 * Undispatched input: the thread is idle, but its queue still holds work.
 * Queue state only exists for panes the workbench has opened, so cold sidebar
 * rows stay quiet instead of guessing.
 */
function hasQueuedTurn(instanceId: string, thread: Thread): boolean {
  const queue = store.pane({ instanceId, threadId: thread.id })?.queue ?? [];
  if (!queue.length || queue.some((item) => item.state === "running")) return false;
  return queue.some((item) => item.state === "queued" || item.state === "blocked");
}

/** Rows a folded group keeps visible: exactly the threads that need
 *  attention (running, waiting on you, queued, or unread). */
function attentionThreads(instanceId: string, group: SessionGroup): Thread[] {
  return group.active.filter((thread) => matchesAttention(instanceId, thread));
}

function groupRows(instanceId: string, group: SessionGroup): Thread[] {
  return isGroupExpanded(`${instanceId}:${group.key}`) ? group.active : attentionThreads(instanceId, group);
}

function activityStartedAt(instanceId: string, thread: Thread): string | undefined {
  return store.activeTurn({ instanceId, threadId: thread.id })?.startedAt;
}

function markRead(scope: ThreadScope): void {
  const key = threadPinKey(scope.instanceId, scope.threadId);
  const thread = store.pane(scope)?.thread
    ?? store.threadsForKinds(scope.instanceId, SIDEBAR_KINDS).find((entry) => entry.id === scope.threadId);
  const sequence = Math.max(thread?.nextSeq ?? 0, paneSequence(scope));
  const stored = loadReadSequences();
  if (stored[key] !== undefined && stored[key] >= sequence) return;
  const next = { ...stored, [key]: sequence };
  readSequences.value = next;
  saveReadSequences(next);
}

function syncReadBaselines(): void {
  const sequences = { ...loadReadSequences() };
  for (const { instanceId, thread } of allThreads.value) {
    const key = threadPinKey(instanceId, thread.id);
    if (sequences[key] === undefined) sequences[key] = thread.nextSeq;
  }
  readSequences.value = sequences;
  saveReadSequences(sequences);
}

function isPinned(instanceId: string, thread: Thread): boolean {
  return pinned.value.includes(threadPinKey(instanceId, thread.id));
}

function togglePin(instanceId: string, thread: Thread): void {
  const key = threadPinKey(instanceId, thread.id);
  const stored = loadPinnedThreads();
  const removing = pinned.value.includes(key);
  const next = removing
    ? stored.filter((entry) => entry !== key)
    : [...new Set([...stored, key])];
  pinned.value = next;
  savePinnedThreads(next);
}

function isActive(instanceId: string, thread: Thread): boolean {
  return props.activeScope?.instanceId === instanceId && props.activeScope.threadId === thread.id;
}

function open(instanceId: string, thread: Thread, split: boolean): void {
  emit("open", { scope: { instanceId, threadId: thread.id }, split });
}

const visibleSessionThreads = computed(() => allThreads.value.filter((entry) => isSessionKind(entry.thread.kind) && matchesVisible(entry.instanceId, entry.thread)));
const visibleActiveSessionCount = computed(() => visibleSessionThreads.value.filter((entry) => entry.thread.status !== "archived").length);
const visibleBotThreads = computed(() => allThreads.value.filter((entry) => isBotKind(entry.thread.kind) && botMatchesVisible(entry.instanceId, entry.thread)));
const botInstanceIds = computed(() => instanceIds.value.filter((instanceId) => botCountFor(instanceId) > 0));
const sessionInstanceIds = computed(() => instanceIds.value.filter((instanceId) =>
  visibleThreads(instanceId).some((thread) => isSessionKind(thread.kind)) || sessionHasMore(instanceId),
));
const hasSearchQuery = computed(() => search.value.trim().length > 0);
const noSearchResults = computed(() => hasSearchQuery.value && visibleBotThreads.value.length === 0 && visibleSessionThreads.value.length === 0);
const attentionSessionCount = computed(() => sessionThreads.value.filter((entry) => countsTowardAttentionBadge(entry)).length);
const attentionBotCount = computed(() => botThreads.value.filter((entry) => countsTowardAttentionBadge(entry)).length);
const attentionCount = computed(() => attentionSessionCount.value + attentionBotCount.value);
const noAttentionResults = computed(() => attentionOnly.value && visibleBotThreads.value.length === 0 && visibleSessionThreads.value.length === 0);
const attentionLabel = computed(() => resolveThreadLocale(props.locale) === "zh" ? "待处理" : "Attention");
const attentionTooltip = computed(() => {
  if (attentionOnly.value) return isZh() ? "显示全部会话" : "Show all threads";
  const suffix = attentionCount.value > 0 ? ` (${attentionCount.value})` : "";
  return isZh() ? `仅看待处理会话${suffix}` : `Show only threads needing attention${suffix}`;
});
const markAllReadLabel = computed(() => resolveThreadLocale(props.locale) === "zh" ? "全部已读" : "Mark all read");
/** Threads that can still be marked read: unread and not effectively
 *  disabled (same exclusion as the attention badge, so a disabled bot's
 *  hidden unread never surfaces the button). */
const unreadThreads = computed(() => allThreads.value.filter((entry) =>
  unreadCount(entry.instanceId, entry.thread) > 0
  && !(isBotKind(entry.thread.kind) && isEffectivelyDisabledBot(entry.instanceId, entry.thread)),
));
function markThreadRead(instanceId: string, thread: Thread): void {
  const key = threadPinKey(instanceId, thread.id);
  const next = { ...readSequences.value };
  next[key] = Math.max(next[key] ?? 0, latestSequence(instanceId, thread));
  readSequences.value = next;
  saveReadSequences(next);
}
function markAllRead(): void {
  if (!unreadThreads.value.length) return;
  const next = { ...readSequences.value };
  for (const { instanceId, thread } of unreadThreads.value) {
    const key = threadPinKey(instanceId, thread.id);
    next[key] = Math.max(next[key] ?? 0, latestSequence(instanceId, thread));
  }
  readSequences.value = next;
  saveReadSequences(next);
}
// While searching, create entries stay hidden for every machine: the search
// is looking for existing bots/sessions. Empty-machine entries are also
// gated on this; per-instance section headers only render for instances
// with a visible bot match, so their create buttons follow automatically.
const quietEmptyBotInstanceIds = computed(() => hasSearchQuery.value ? [] : emptyBotInstanceIds.value);
/** The single instance the section-head `+` menu points at, when exactly one
 *  candidate owns the section head; otherwise each instance head carries its
 *  own `+` menu instead of duplicating the section-head one. */
const sectionCreateInstanceId = computed(() => instanceIds.value.length === 1 ? instanceIds.value[0]! : null);
// Actual (unfiltered) bot presence per instance: bare create entries are for
// machines that truly have no bots, never for machines whose bots a search
// merely filtered out.
const emptyBotInstanceIds = computed(() => instanceIds.value.filter(
  (instanceId) => store.threadsForKinds(instanceId, SIDEBAR_KINDS).every((thread) => !isBotKind(thread.kind)),
));
const hasBotCreateEntries = computed(() => Boolean(directCreateEntry.value || groupCreateEntry.value));
const showBotsSection = computed(() => visibleBotThreads.value.length > 0
  || (quietEmptyBotInstanceIds.value.length > 0 && (!singleInstance.value || hasBotCreateEntries.value)));

function botCountFor(instanceId: string): number {
  return visibleThreads(instanceId).filter((thread) => isBotKind(thread.kind)).length;
}

function sessionCountFor(instanceId: string): number {
  return visibleThreads(instanceId).filter((thread) => isSessionKind(thread.kind) && thread.status !== "archived").length;
}

function beginRename(instanceId: string, thread: Thread): void {
  renamingKey.value = threadKey(instanceId, thread);
  renameDraft.value = thread.title ?? "";
}

async function commitRename(instanceId: string, thread: Thread): Promise<void> {
  if (renamingKey.value !== threadKey(instanceId, thread)) return;
  const title = renameDraft.value.trim();
  renamingKey.value = null;
  if (!title || title === thread.title) return;
  try {
    await store.updateThread({ instanceId, threadId: thread.id }, { title });
    listRevision.value += 1;
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  }
}

async function toggleArchive(instanceId: string, thread: Thread): Promise<void> {
  deleteKey.value = null;
  try {
    await store.archiveThread({ instanceId, threadId: thread.id }, thread.status !== "archived", thread.revision);
    listRevision.value += 1;
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  }
}

async function confirmDelete(instanceId: string, thread: Thread): Promise<void> {
  if (thread.kind === "direct" || thread.kind === "group") {
    deleteKey.value = null;
    removalFor.value = { instanceId, thread };
    return;
  }
  const key = threadKey(instanceId, thread);
  if (deleteKey.value !== key) {
    deleteKey.value = key;
    return;
  }
  deleteKey.value = null;
  try {
    await store.deleteThread({ instanceId, threadId: thread.id }, "detach", thread.revision);
    listRevision.value += 1;
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  }
}

function removalFinished(): void {
  const target = removalFor.value;
  removalFor.value = null;
  listRevision.value += 1;
  if (target) emit("removed", { instanceId: target.instanceId, threadId: target.thread.id });
}

function chooseCreate(instanceId: string | undefined, kind: ThreadKind): void {
  if (!instanceId) return;
  emit("create", { instanceId, kind });
}

async function loadKindPage(instanceId: string, kind: ThreadKind, cursor?: string): Promise<boolean> {
  const epoch = store.threadListEpoch(instanceId, kind);
  await store.loadThreads({
    instanceId,
    kind,
    limit: PAGE_SIZE,
    ...(cursor ? { cursor } : {}),
  });
  return !cursor || store.threadListEpoch(instanceId, kind) === epoch;
}

async function refresh(): Promise<void> {
  loading.value = true;
  error.value = null;
  try {
    await store.loadRemoteInstances(true);
    const kinds: ThreadKind[] = ["session", "direct", "group", "topic"];
    // Per-kind first-page failures must stay visible on the shell with retry,
    // not silently count as an empty conversation list.
    const kindResults = await Promise.allSettled(instanceIds.value.flatMap((instanceId) => [
      ...kinds.map((kind) => loadKindPage(instanceId, kind)),
    ]));
    await Promise.allSettled(instanceIds.value.flatMap((instanceId) => [
      store.loadInstanceWorkspaces(instanceId),
      store.loadInstanceInteractions(instanceId),
    ]));
    syncReadBaselines();
    const rejected = kindResults.find((result) => result.status === "rejected") as PromiseRejectedResult | undefined;
    if (rejected && !error.value) {
      error.value = rejected.reason instanceof Error ? rejected.reason.message : String(rejected.reason);
    }
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    loading.value = false;
    listRevision.value += 1;
  }
}

function sessionHasMore(instanceId: string): boolean {
  return Boolean(store.threadListCursor(instanceId, "session"));
}

function botsHaveMore(instanceId: string): boolean {
  return (["direct", "group", "topic"] as ThreadKind[])
    .some((kind) => Boolean(store.threadListCursor(instanceId, kind)));
}

async function loadMoreSessions(instanceId: string): Promise<void> {
  const key = `sessions:${instanceId}`;
  const cursor = store.threadListCursor(instanceId, "session");
  if (!cursor || loadingMore.value[key]) return;
  loadingMore.value = { ...loadingMore.value, [key]: true };
  error.value = null;
  try {
    const fresh = await loadKindPage(instanceId, "session", cursor);
    if (!fresh) return;
    syncReadBaselines();
    listRevision.value += 1;
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    loadingMore.value = { ...loadingMore.value, [key]: false };
  }
}

async function loadMoreBots(instanceId: string): Promise<void> {
  const key = `bots:${instanceId}`;
  if (loadingMore.value[key]) return;
  loadingMore.value = { ...loadingMore.value, [key]: true };
  error.value = null;
  try {
    await Promise.allSettled((["direct", "group", "topic"] as ThreadKind[]).flatMap((kind) => {
      const cursor = store.threadListCursor(instanceId, kind);
      return cursor ? [loadKindPage(instanceId, kind, cursor)] : [];
    }));
    syncReadBaselines();
    listRevision.value += 1;
  } finally {
    loadingMore.value = { ...loadingMore.value, [key]: false };
  }
}

function kindLabel(kind: ThreadKind): string {
  if (kind === "session") return t("kindSession");
  if (kind === "direct") return t("kindDirect");
  if (kind === "group") return t("kindGroup");
  if (kind === "topic") return t("kindTopic");
  return pluginHost?.adapterFor(kind).fallbackTitle ?? adapterFor(kind).fallbackTitle;
}

function createActionLabel(entry: { label: string; pluginId: string } | undefined, builtin: ThreadTextKey): string {
  return entry && entry.pluginId !== "builtin" ? entry.label : t(builtin);
}

watch(activeKey, () => {
  if (props.activeScope) markRead(props.activeScope);
}, { immediate: true, flush: "post" });

watch(activePaneSequence, () => {
  if (props.activeScope) markRead(props.activeScope);
}, { flush: "post" });

function onStorage(event: StorageEvent): void {
  if (event.key === THREAD_PINS_STORAGE_KEY) pinned.value = loadPinnedThreads();
  else if (event.key === THREAD_READ_SEQUENCES_STORAGE_KEY) readSequences.value = loadReadSequences();
  else if (event.key === THREAD_BOTS_VIEW_STORAGE_KEY) botViewMode.value = loadBotsViewMode();
}

onMounted(() => {
  if (typeof ResizeObserver !== "undefined") {
    gridResizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const element = entry.target as HTMLElement;
        const instanceId = element.dataset.gridInstance;
        if (!instanceId || gridLists.get(instanceId) !== element) continue;
        const width = entry.contentRect && entry.contentRect.width > 0
          ? entry.contentRect.width
          : element.getBoundingClientRect().width;
        setGridWidth(instanceId, width);
      }
    });
    for (const element of gridLists.values()) gridResizeObserver.observe(element);
  }
  window.addEventListener("resize", measureGridLists);
  window.addEventListener("storage", onStorage);
  void ensureInstanceNames(store);
  void refresh();
});
onBeforeUnmount(() => {
  gridResizeObserver?.disconnect();
  gridResizeObserver = undefined;
  gridLists.clear();
  window.removeEventListener("resize", measureGridLists);
  window.removeEventListener("storage", onStorage);
  document.removeEventListener("keydown", onBotsMenuKeydown, true);
  document.removeEventListener("pointerdown", onBotsMenuPointerDown, true);
  window.removeEventListener("resize", placeBotsMenu);
  window.removeEventListener("scroll", onBotsMenuScroll, true);
});
// The mobile home bar keeps the refresh affordance in its quick actions because
// the sidebar header (which normally carries it) is hidden there.
defineExpose({ refresh });
</script>

<template>
  <aside class="thread-sidebar" data-test="thread-sidebar">
    <PluginSlot name="sidebar" :context="sidebarContext" :context-key="sidebarContextKey">
    <header v-if="!home" class="thread-sidebar-header">
      <div class="thread-sidebar-brand">
        <span class="thread-sidebar-brand-mark" aria-hidden="true"><BrandLogo :size="18" /></span>
        <span class="thread-sidebar-title">{{ t('threads') }}</span>
        <span v-if="singleInstanceId" class="thread-sidebar-env-pill" data-test="thread-sidebar-env">{{ displayInstanceName(store, singleInstanceId) }}</span>
      </div>
      <div class="thread-sidebar-header-actions">
        <Tooltip :text="isZh() ? '新建' : 'New'" placement="bottom">
          <button
            type="button"
            class="thread-sidebar-icon thread-sidebar-create"
            data-test="thread-sidebar-create"
            :aria-label="isZh() ? '新建' : 'New'"
            :disabled="!sectionCreateInstanceId"
            @click="chooseCreate(sectionCreateInstanceId ?? undefined, 'session')"
          ><Plus :size="15" /></button>
        </Tooltip>
        <Tooltip :text="t('refreshThreads')" placement="bottom">
          <button
            type="button"
            class="thread-sidebar-icon"
            data-test="thread-sidebar-refresh"
            :aria-label="t('refreshThreads')"
            :disabled="loading"
            @click="refresh"
          ><RefreshCw :size="15" :class="{ spinning: loading }" /></button>
        </Tooltip>
        <Tooltip :text="attentionTooltip" placement="bottom">
          <button
            type="button"
            class="thread-sidebar-icon thread-sidebar-attention-btn"
            data-test="sidebar-filter-attention"
            :aria-pressed="attentionOnly"
            :aria-label="attentionTooltip"
            @click="attentionOnly = !attentionOnly"
          ><Bell :size="15" /></button>
        </Tooltip>
      </div>
    </header>

    <PluginSlot name="sidebar.top" :context="{ scope: activeScope ?? undefined }" />
    <PluginSlot name="sidebar.sections" :context="{ scope: activeScope ?? undefined }">
      <label class="thread-sidebar-search">
        <Search :size="15" aria-hidden="true" />
        <input
          v-model="search"
          data-test="thread-sidebar-search"
          data-ring="container"
          type="search"
          :placeholder="t('searchThreads')"
          :aria-label="t('searchThreads')"
        />
        <kbd class="thread-sidebar-search-kbd" aria-hidden="true">⌘K</kbd>
      </label>

      <div v-if="home || unreadThreads.length > 0" class="thread-sidebar-filter-row">
        <button
          v-if="home"
          type="button"
          class="thread-sidebar-attention-filter"
          data-test="sidebar-filter-attention"
          :aria-pressed="attentionOnly"
          @click="attentionOnly = !attentionOnly"
        >
          <Bell :size="13" aria-hidden="true" />
          <span>{{ attentionLabel }}</span>
          <span v-if="attentionCount > 0" class="thread-sidebar-attention-count" data-test="sidebar-filter-attention-count">{{ attentionCount }}</span>
        </button>
        <button
          v-if="unreadThreads.length > 0"
          type="button"
          class="thread-sidebar-mark-all-read"
          data-test="sidebar-mark-all-read"
          :aria-label="markAllReadLabel"
          :title="markAllReadLabel"
          @click="markAllRead"
        >
          <CheckCheck :size="13" aria-hidden="true" />
          <span>{{ markAllReadLabel }}</span>
        </button>
      </div>

      <PluginSlot name="sidebar.tabs" :context="sidebarContext" :context-key="sidebarContextKey" />

      <p v-if="error" class="thread-sidebar-error" role="alert">{{ error }}</p>
      <div v-if="instanceIds.length === 0 && !loading" class="thread-sidebar-empty" data-test="thread-sidebar-empty">
        {{ t('noInstances') }}
      </div>

      <div class="thread-sidebar-scroll">
        <div v-if="noAttentionResults" class="thread-sidebar-empty thread-sidebar-attention-empty" data-test="sidebar-filter-attention-empty">
          <span>{{ hasSearchQuery ? (resolveThreadLocale(locale) === 'zh' ? '当前搜索下没有待处理会话' : 'No matching threads need attention') : (resolveThreadLocale(locale) === 'zh' ? '当前没有待处理会话' : 'No threads need attention right now') }}</span>
          <button type="button" data-test="sidebar-filter-attention-reset" @click="attentionOnly = false">{{ hasSearchQuery ? (resolveThreadLocale(locale) === 'zh' ? '关闭待处理筛选' : 'Turn off attention filter') : (resolveThreadLocale(locale) === 'zh' ? '显示全部' : 'Show all') }}</button>
        </div>
        <p v-else-if="noSearchResults" class="thread-sidebar-empty" data-test="thread-sidebar-no-results">{{ t('noSearchResults') }}</p>
        <template v-if="showBotsSection">
          <div class="thread-sidebar-section-head">
            <h3 class="thread-sidebar-section-title" data-test="sidebar-bots-title">{{ t('sidebarListBots') }}<span v-if="singleOffline" class="thread-instance-dot" role="img" :title="offlineLabel" :aria-label="offlineLabel" /><span class="thread-instance-count" data-test="bots-tab-count">{{ visibleBotThreads.length }}</span></h3>
            <div class="thread-sidebar-section-actions">
              <span v-if="visibleBotThreads.length" class="thread-sidebar-menu-root" data-sidebar-bots-menu-root>
                <Tooltip :text="isZh() ? '切换视图' : 'Switch view'" placement="bottom">
                  <button
                    type="button"
                    class="thread-sidebar-icon thread-sidebar-menu-trigger"
                    data-test="sidebar-bots-view-trigger"
                    aria-haspopup="menu"
                    :aria-expanded="botsMenu?.kind === 'view'"
                    :aria-label="isZh() ? '切换视图' : 'Switch view'"
                    @click="toggleBotsMenu({ kind: 'view' }, $event)"
                  ><LayoutGrid v-if="botViewMode === 'grid'" :size="15" /><LayoutList v-else :size="15" /></button>
                </Tooltip>
              </span>
              <span v-if="sectionCreateInstanceId && (directCreateEntry || groupCreateEntry)" class="thread-sidebar-menu-root" data-sidebar-bots-menu-root>
                <Tooltip :text="isZh() ? '新建' : 'New'" placement="bottom">
                  <button
                    type="button"
                    class="thread-sidebar-icon thread-sidebar-menu-trigger"
                    data-test="sidebar-bots-create-trigger"
                    aria-haspopup="menu"
                    :aria-expanded="botsMenu?.kind === 'create' && botsMenu.instanceId === sectionCreateInstanceId"
                    :aria-label="isZh() ? '新建' : 'New'"
                    @click="toggleBotsMenu({ kind: 'create', instanceId: sectionCreateInstanceId }, $event)"
                  ><Plus :size="15" /></button>
                </Tooltip>
              </span>
            </div>
          </div>
          <section v-for="instanceId in botInstanceIds" :key="`bots:${instanceId}`" class="thread-instance" :data-instance-id="instanceId" data-sidebar-section="bots">
            <div v-if="!singleInstance" class="thread-instance-header">
              <button type="button" class="thread-instance-toggle" @click="toggleInstance(`bots:${instanceId}`)">
                <ChevronRight :size="13" class="thread-instance-chevron" :class="{ open: isExpanded(`bots:${instanceId}`) }" />
                <span v-if="!onlineIds.has(instanceId)" class="thread-instance-dot" role="img" :title="offlineLabel" :aria-label="offlineLabel" />
                <span class="thread-instance-name" :title="instanceId">{{ displayInstanceName(store, instanceId) }}</span>
                <span class="thread-instance-count">{{ botCountFor(instanceId) }}</span>
              </button>
              <span v-if="(directCreateEntry || groupCreateEntry) && sectionCreateInstanceId !== instanceId" class="thread-sidebar-menu-root" data-sidebar-bots-menu-root>
                <Tooltip :text="isZh() ? '新建' : 'New'" placement="bottom">
                  <button
                    type="button"
                    class="thread-sidebar-icon thread-sidebar-menu-trigger"
                    :data-test="`sidebar-bots-create-trigger-${instanceId}`"
                    aria-haspopup="menu"
                    :aria-expanded="botsMenu?.kind === 'create' && botsMenu.instanceId === instanceId"
                    :aria-label="isZh() ? '新建' : 'New'"
                    @click="toggleBotsMenu({ kind: 'create', instanceId }, $event)"
                  ><Plus :size="15" /></button>
                </Tooltip>
              </span>
            </div>

            <template v-if="singleInstance || isExpanded(`bots:${instanceId}`)">
              <p v-if="!botEntries(instanceId).length" class="thread-instance-empty">{{ t('noBotsMatch') }}</p>
              <p v-else-if="!enabledBotEntries(instanceId).length && !disabledRootCount(instanceId)" class="thread-instance-empty">{{ t('noBotsMatch') }}</p>
              <p v-else-if="!enabledBotEntries(instanceId).length" class="thread-instance-empty" data-test="all-bots-disabled">{{ t('allBotsDisabled') }}</p>
              <p v-else-if="botViewMode === 'grid' && !visibleBotEntries(instanceId).length" class="thread-instance-empty">{{ t('noBotsMatch') }}</p>
              <ul
                v-grid-measure="instanceId"
                class="thread-list"
                :data-grid-instance="instanceId"
                :class="{ 'thread-bot-grid': botViewMode === 'grid', 'is-expanded': botViewMode === 'grid' && botGridState(instanceId).expanded }"
                :data-test="botViewMode === 'grid' ? 'bots-grid' : undefined"
              >
                <ThreadSidebarRow
                  v-for="entry in (botViewMode === 'grid' ? botGridState(instanceId).entries : visibleBotEntries(instanceId))"
                  :key="entry.thread.id"
                  :instance-id="instanceId"
                  :thread="entry.thread"
                  :store="store"
                  :layout="botViewMode"
                  :subtitle="botSubtitle(instanceId, entry.thread)"
                  :active="isActive(instanceId, entry.thread)"
                  :pinned="isPinned(instanceId, entry.thread)"
                  :depth="entry.depth"
                  :kind-label="kindLabel(entry.thread.kind)"
                  :avatar="avatarForThread(entry.thread, threadEvents(instanceId, entry.thread))"
                  :members="groupMembers(instanceId, entry.thread)"
                  :unread="unreadCount(instanceId, entry.thread)"
                  :needs-you="needsYouCount(instanceId, entry.thread)"
                  :running="isRunning(instanceId, entry.thread)"
                  :queued="hasQueuedTurn(instanceId, entry.thread)"
                  :started-at="activityStartedAt(instanceId, entry.thread)"
                  :renaming="renamingKey === threadKey(instanceId, entry.thread)"
                  :rename-draft="renameDraft"
                  :delete-confirm="deleteKey === threadKey(instanceId, entry.thread)"
                  :disabled="entry.disabled"
                  :locale="locale"
                  @open="open(instanceId, entry.thread, $event)"
                  @restore="restoreBot(instanceId, entry.thread)"
                  @rename="beginRename(instanceId, entry.thread)"
                  @rename-update="renameDraft = $event"
                  @rename-commit="commitRename(instanceId, entry.thread)"
                  @rename-cancel="renamingKey = null"
                  @archive="toggleArchive(instanceId, entry.thread)"
                  @delete="confirmDelete(instanceId, entry.thread)"
                  @delete-cancel="deleteKey = null"
                  @pin="togglePin(instanceId, entry.thread)"
                  @mark-read="markThreadRead(instanceId, entry.thread)"
                />
                <li v-if="botViewMode === 'grid' && botGridState(instanceId).collapsible" class="thread-bot-grid-more">
                  <button
                    type="button"
                    class="thread-bots-overflow-btn"
                    data-test="bots-grid-overflow"
                    :aria-expanded="botGridState(instanceId).expanded"
                    :aria-label="botGridToggleLabel(botGridState(instanceId))"
                    :title="botGridToggleLabel(botGridState(instanceId))"
                    @click="toggleGridExpanded(instanceId)"
                  >
                    <ChevronUp v-if="botGridState(instanceId).expanded" :size="14" aria-hidden="true" />
                    <template v-else>+{{ botGridState(instanceId).overflow }}</template>
                  </button>
                </li>
              </ul>
              <div v-if="disabledRootCount(instanceId)" class="thread-disabled-bots" data-test="disabled-bots">
                <button
                  type="button"
                  class="thread-disabled-toggle"
                  data-test="disabled-bots-toggle"
                  :aria-expanded="isDisabledExpanded(`disabled:${instanceId}`)"
                  @click="toggleDisabledBots(`disabled:${instanceId}`)"
                >
                  <ChevronRight :size="13" :class="{ rotated: isDisabledExpanded(`disabled:${instanceId}`) }" />
                  {{ t('disabledBots') }} ({{ disabledRootCount(instanceId) }})
                </button>
                <ul v-if="isDisabledExpanded(`disabled:${instanceId}`)" class="thread-list thread-disabled-list" data-test="disabled-bots-list">
                  <ThreadSidebarRow
                    v-for="entry in disabledBotEntries(instanceId)"
                    :key="entry.thread.id"
                    :instance-id="instanceId"
                    :thread="entry.thread"
                    :store="store"
                    :active="isActive(instanceId, entry.thread)"
                    :pinned="isPinned(instanceId, entry.thread)"
                    :depth="entry.depth"
                    :kind-label="kindLabel(entry.thread.kind)"
                    :avatar="avatarForThread(entry.thread, threadEvents(instanceId, entry.thread))"
                    :members="groupMembers(instanceId, entry.thread)"
                    :unread="0"
                    :needs-you="0"
                    :running="false"
                    :renaming="false"
                    :rename-draft="''"
                    :delete-confirm="false"
                    :disabled="true"
                    :locale="locale"
                    @open="open(instanceId, entry.thread, $event)"
                    @restore="restoreBot(instanceId, entry.thread)"
                  />
                </ul>
              </div>
              <button
                v-if="botsHaveMore(instanceId)"
                type="button"
                class="thread-load-more"
                data-test="bots-load-more"
                :disabled="loadingMore[`bots:${instanceId}`]"
                @click="loadMoreBots(instanceId)"
              >{{ t('loadMore') }}</button>
            </template>
          </section>
          <template v-for="instanceId in quietEmptyBotInstanceIds" :key="`empty-bots:${instanceId}`">
            <div
              v-if="!singleInstance"
              class="thread-sidebar-empty-bot"
              :data-instance-id="instanceId"
              data-sidebar-empty-bots
            >
              <span v-if="!onlineIds.has(instanceId)" class="thread-instance-dot" role="img" :title="offlineLabel" :aria-label="offlineLabel" />
              <span class="thread-instance-name" :title="instanceId">{{ displayInstanceName(store, instanceId) }}</span>
              <span v-if="(directCreateEntry || groupCreateEntry) && sectionCreateInstanceId !== instanceId" class="thread-sidebar-menu-root" data-sidebar-bots-menu-root>
                <Tooltip :text="isZh() ? '新建' : 'New'" placement="bottom">
                  <button
                    type="button"
                    class="thread-sidebar-icon thread-sidebar-menu-trigger"
                    :data-test="`sidebar-bots-create-trigger-${instanceId}`"
                    aria-haspopup="menu"
                    :aria-expanded="botsMenu?.kind === 'create' && botsMenu.instanceId === instanceId"
                    :aria-label="isZh() ? '新建' : 'New'"
                    @click="toggleBotsMenu({ kind: 'create', instanceId }, $event)"
                  ><Plus :size="15" /></button>
                </Tooltip>
              </span>
            </div>
          </template>
        </template>

        <template v-if="sessionInstanceIds.length || archivedSessionEntries.length">
          <div class="thread-sidebar-section-head">
            <h3 class="thread-sidebar-section-title" data-test="sidebar-sessions-title">{{ t('sidebarListSessions') }}<span v-if="singleOffline" class="thread-instance-dot" role="img" :title="offlineLabel" :aria-label="offlineLabel" /><span class="thread-instance-count" data-test="sessions-tab-count">{{ visibleActiveSessionCount }}</span></h3>
            <div v-if="sectionCreateInstanceId && sessionCreateEntry" class="thread-sidebar-section-actions">
              <button
                type="button"
                class="thread-sidebar-icon"
                :data-test="`thread-sidebar-new-${sectionCreateInstanceId}`"
                :aria-label="createActionLabel(sessionCreateEntry, 'newSession')"
                :title="createActionLabel(sessionCreateEntry, 'newSession')"
                @click="chooseCreate(sectionCreateInstanceId, 'session')"
              ><Plus :size="15" /></button>
            </div>
          </div>
          <section v-for="instanceId in sessionInstanceIds" :key="`sessions:${instanceId}`" class="thread-instance" :data-instance-id="instanceId" data-sidebar-section="sessions">
            <div v-if="!singleInstance" class="thread-instance-header">
              <button type="button" class="thread-instance-toggle" @click="toggleInstance(`sessions:${instanceId}`)">
                <ChevronRight :size="13" class="thread-instance-chevron" :class="{ open: isExpanded(`sessions:${instanceId}`) }" />
                <span v-if="!onlineIds.has(instanceId)" class="thread-instance-dot" role="img" :title="offlineLabel" :aria-label="offlineLabel" />
                <span class="thread-instance-name" :title="instanceId">{{ displayInstanceName(store, instanceId) }}</span>
                <span class="thread-instance-count">{{ sessionCountFor(instanceId) }}</span>
              </button>
              <button
                v-if="sessionCreateEntry"
                type="button"
                class="thread-sidebar-icon"
                :data-test="`thread-sidebar-new-${instanceId}`"
                :aria-label="createActionLabel(sessionCreateEntry, 'newSession')"
                :title="createActionLabel(sessionCreateEntry, 'newSession')"
                @click="chooseCreate(instanceId, 'session')"
              ><Plus :size="15" /></button>
            </div>

            <template v-if="singleInstance || isExpanded(`sessions:${instanceId}`)">
              <p v-if="!sessionGroups(instanceId).length && !sessionHasMore(instanceId) && !archivedSessionEntries.some((entry) => entry.instanceId === instanceId)" class="thread-instance-empty">{{ t('noThreadsMatch') }}</p>
              <section
                v-for="group in sessionGroups(instanceId)"
                :key="`${instanceId}:${group.key}`"
                class="thread-session-group"
                :data-group-key="group.key"
              >
                <PluginSlot
                  :key="`${instanceId}:${group.key}:${group.active.length}:${isGroupExpanded(`${instanceId}:${group.key}`)}`"
                  :context-key="groupSlotKey(instanceId, group)"
                  name="sidebar.group.header"
                  :context="groupSlotContext(instanceId, group)"
                >
                <button
                  type="button"
                  class="thread-session-group-toggle"
                  data-test="session-group-toggle"
                  :data-group-key="group.key"
                  :aria-expanded="isGroupExpanded(`${instanceId}:${group.key}`)"
                  @click="toggleGroup(`${instanceId}:${group.key}`)"
                >
                  <ChevronRight :size="12" class="thread-instance-chevron" :class="{ open: isGroupExpanded(`${instanceId}:${group.key}`) }" />
                  <span class="thread-session-group-label" :title="group.workspace">
                    <span>{{ group.workspace }}</span>
                  </span>
                  <span class="thread-instance-count">{{ group.active.length }}</span>
                </button>
                </PluginSlot>

                <ul
                  class="thread-list"
                  :data-group-key="group.key"
                  :data-test="isGroupExpanded(`${instanceId}:${group.key}`) ? undefined : 'collapsed-attention'"
                >
                    <ThreadSidebarRow
                      v-for="thread in groupRows(instanceId, group)"
                      :key="thread.id"
                      :instance-id="instanceId"
                      :thread="thread"
                      :store="store"
                      :active="isActive(instanceId, thread)"
                      :pinned="isPinned(instanceId, thread)"
                      :kind-label="kindLabel(thread.kind)"
                      :avatar="avatarForThread(thread, threadEvents(instanceId, thread))"
                      :members="groupMembers(instanceId, thread)"
                      :unread="unreadCount(instanceId, thread)"
                      :needs-you="needsYouCount(instanceId, thread)"
                      :running="isRunning(instanceId, thread)"
                      :queued="hasQueuedTurn(instanceId, thread)"
                      :started-at="activityStartedAt(instanceId, thread)"
                      :renaming="renamingKey === threadKey(instanceId, thread)"
                      :rename-draft="renameDraft"
                      :delete-confirm="deleteKey === threadKey(instanceId, thread)"
                      :locale="locale"
                      @open="open(instanceId, thread, $event)"
                      @rename="beginRename(instanceId, thread)"
                      @rename-update="renameDraft = $event"
                      @rename-commit="commitRename(instanceId, thread)"
                      @rename-cancel="renamingKey = null"
                      @archive="toggleArchive(instanceId, thread)"
                      @delete="confirmDelete(instanceId, thread)"
                      @delete-cancel="deleteKey = null"
                      @pin="togglePin(instanceId, thread)"
                      @mark-read="markThreadRead(instanceId, thread)"
                    />
                  </ul>
              </section>

              <button
                v-if="sessionHasMore(instanceId)"
                type="button"
                class="thread-load-more"
                data-test="session-load-more"
                :disabled="loadingMore[`sessions:${instanceId}`]"
                @click="loadMoreSessions(instanceId)"
              >{{ t('loadMore') }}</button>
            </template>
          </section>
        </template>
        <div v-if="archivedSessionEntries.length" class="thread-archived-sessions" data-test="archived-sessions">
          <button
            type="button"
            class="thread-archive-toggle"
            data-test="archive-toggle"
            :aria-expanded="archiveExpanded"
            :aria-label="archiveExpanded ? t('hideArchived') : t('showArchived')"
            :title="archiveExpanded ? t('hideArchived') : t('showArchived')"
            @click="archiveExpanded = !archiveExpanded"
          >
            <ChevronRight :size="12" class="thread-instance-chevron" :class="{ open: archiveExpanded }" />
            <Archive :size="12" />
            <span class="thread-archive-label">{{ archivedSessionsLabel }}</span>
          </button>
          <ul v-if="archiveExpanded" class="thread-list thread-archived-list" data-test="archived-sessions-list">
            <ThreadSidebarRow
              v-for="entry in archivedSessionEntries"
              :key="`${entry.instanceId}:${entry.thread.id}`"
              :instance-id="entry.instanceId"
              :thread="entry.thread"
              :store="store"
              :active="isActive(entry.instanceId, entry.thread)"
              :pinned="isPinned(entry.instanceId, entry.thread)"
              :kind-label="kindLabel(entry.thread.kind)"
              :avatar="avatarForThread(entry.thread, threadEvents(entry.instanceId, entry.thread))"
              :members="groupMembers(entry.instanceId, entry.thread)"
              :unread="unreadCount(entry.instanceId, entry.thread)"
              :needs-you="needsYouCount(entry.instanceId, entry.thread)"
              :running="isRunning(entry.instanceId, entry.thread)"
              :queued="hasQueuedTurn(entry.instanceId, entry.thread)"
              :started-at="activityStartedAt(entry.instanceId, entry.thread)"
              :subtitle="archivedSessionHint(entry)"
              :renaming="renamingKey === threadKey(entry.instanceId, entry.thread)"
              :rename-draft="renameDraft"
              :delete-confirm="deleteKey === threadKey(entry.instanceId, entry.thread)"
              :locale="locale"
              @open="open(entry.instanceId, entry.thread, $event)"
              @rename="beginRename(entry.instanceId, entry.thread)"
              @rename-update="renameDraft = $event"
              @rename-commit="commitRename(entry.instanceId, entry.thread)"
              @rename-cancel="renamingKey = null"
              @archive="toggleArchive(entry.instanceId, entry.thread)"
              @delete="confirmDelete(entry.instanceId, entry.thread)"
              @delete-cancel="deleteKey = null"
              @pin="togglePin(entry.instanceId, entry.thread)"
              @mark-read="markThreadRead(entry.instanceId, entry.thread)"
            />
          </ul>
        </div>
      </div>
    </PluginSlot>
    <PluginSlot name="sidebar.bottom" :context="{ scope: activeScope ?? undefined }" />
    </PluginSlot>
    <footer v-if="!home" class="thread-sidebar-footer" data-test="sidebar-footer">
      <span class="thread-sidebar-footer-state">
        <Server :size="14" aria-hidden="true" class="thread-sidebar-footer-icon" />
        <span v-if="footerStatus !== 'healthy'" class="thread-sidebar-footer-dot" :class="`is-${footerStatus}`" data-test="sidebar-footer-dot" aria-hidden="true" />
        <span class="thread-sidebar-footer-label">{{ footerStatusLabel }}</span>
      </span>
      <Tooltip :text="t('settings')" placement="top">
        <a href="/settings" class="thread-sidebar-icon thread-sidebar-footer-settings" data-test="sidebar-settings" :aria-label="t('settings')"><Settings :size="15" aria-hidden="true" /></a>
      </Tooltip>
    </footer>
    <div
      v-if="botsMenu"
      ref="botsMenuPanel"
      class="thread-sidebar-menu-panel"
      data-sidebar-bots-menu-root
      data-test="sidebar-bots-menu-panel"
      role="menu"
      :aria-label="botsMenu.kind === 'view' ? (isZh() ? '切换视图' : 'Switch view') : (isZh() ? '新建' : 'New')"
      :style="{ top: botsMenuPosition.top, left: botsMenuPosition.left }"
    >
      <template v-if="botsMenu.kind === 'view'">
        <button type="button" role="menuitemradio" data-test="sidebar-bots-view-list" :aria-checked="botViewMode === 'list'" @click="chooseBotViewFromMenu('list')">
          <LayoutList :size="14" />
          <span>{{ isZh() ? '列表展示' : 'List view' }}</span>
          <Check v-if="botViewMode === 'list'" :size="14" class="thread-sidebar-menu-check" aria-hidden="true" />
        </button>
        <button type="button" role="menuitemradio" data-test="sidebar-bots-view-grid" :aria-checked="botViewMode === 'grid'" @click="chooseBotViewFromMenu('grid')">
          <LayoutGrid :size="14" />
          <span>{{ isZh() ? '网格展示' : 'Grid view' }}</span>
          <Check v-if="botViewMode === 'grid'" :size="14" class="thread-sidebar-menu-check" aria-hidden="true" />
        </button>
      </template>
      <template v-else>
        <button v-if="directCreateEntry" type="button" role="menuitem" data-test="thread-create-direct" :data-instance-id="botsMenu.instanceId" :title="`${createActionLabel(directCreateEntry, 'newBot')} · ${displayInstanceName(store, botsMenu.instanceId)}`" @click="chooseCreateFromMenu(botsMenu.instanceId, 'direct')">{{ createActionLabel(directCreateEntry, 'newBot') }}</button>
        <button v-if="groupCreateEntry" type="button" role="menuitem" data-test="thread-create-group" :data-instance-id="botsMenu.instanceId" :title="`${createActionLabel(groupCreateEntry, 'newGroup')} · ${displayInstanceName(store, botsMenu.instanceId)}`" @click="chooseCreateFromMenu(botsMenu.instanceId, 'group')">{{ createActionLabel(groupCreateEntry, 'newGroup') }}</button>
      </template>
    </div>
    <BotRemovalDialog
      v-if="removalFor && removalFor.thread.kind === 'direct'"
      :scope="{ instanceId: removalFor.instanceId, threadId: removalFor.thread.id }"
      :store="store"
      :thread="removalFor.thread"
      :locale="locale"
      @close="removalFor = null"
      @removed="removalFinished"
    />
    <GroupRemovalDialog
      v-else-if="removalFor && removalFor.thread.kind === 'group'"
      :scope="{ instanceId: removalFor.instanceId, threadId: removalFor.thread.id }"
      :store="store"
      :thread="removalFor.thread"
      @close="removalFor = null"
      @removed="removalFinished"
    />
  </aside>
</template>

<style scoped>
.thread-sidebar {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  background: transparent;
}
.thread-sidebar-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  min-height: 2.75rem;
  padding: 0.5rem 0.375rem 0.375rem 0.75rem;
}
.thread-sidebar-brand {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 0.4375rem;
}
.thread-sidebar-eyebrow {
  margin: 0;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  text-transform: uppercase;
  letter-spacing: 0.08em;
}
.thread-sidebar-brand-mark {
  display: inline-grid;
  flex: none;
  place-items: center;
  width: 1.75rem;
  height: 1.75rem;
  border-radius: 8px;
  background: var(--selected);
  box-shadow: none;
}
.thread-sidebar-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fg);
  font-size: 0.8125rem;
  font-weight: 500;
}
.thread-sidebar-env-pill {
  flex: none;
  max-width: 6rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border: 1px solid var(--hairline-strong);
  border-radius: 999px;
  color: var(--fg-muted);
  padding: 0.0625rem 0.4375rem;
  font-size: 0.6875rem;
  line-height: 1.4;
}
.thread-sidebar-icon {
  display: inline-grid;
  place-items: center;
  width: 1.75rem;
  height: 1.75rem;
  border: 0;
  border-radius: 0.5rem;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}
.thread-sidebar-icon:hover { background: var(--fill-hover); color: var(--fg); }
.thread-sidebar-icon:disabled { cursor: wait; opacity: 0.6; }
.thread-sidebar-header-actions {
  display: flex;
  flex: none;
  align-items: center;
  gap: 0.125rem;
}
.thread-sidebar-attention-btn[aria-pressed="true"] {
  background: var(--accent-soft);
  color: var(--accent);
}
.thread-sidebar-search {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  margin: 0.125rem 0.5rem 0.375rem;
  padding: 0.4375rem 0.625rem;
  border: 1px solid rgb(var(--c-border));
  border-radius: 10px;
  color: var(--fg-muted);
  background: var(--surface-2);
  transition: background-color 120ms ease, box-shadow 120ms ease, border-color 120ms ease;
}
.thread-sidebar-search:focus-within {
  border-color: var(--focus);
  outline: 2px solid var(--focus);
  outline-offset: 2px;
  background: var(--raised);
  box-shadow: none;
}
.dark .thread-sidebar-search:focus-within {
  background: var(--surface);
}
.thread-sidebar-search-kbd {
  flex: none;
  border: 1px solid var(--hairline-strong);
  border-radius: 4px;
  color: var(--fg-muted);
  padding: 0.0625rem 0.3125rem;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.6875rem;
  line-height: 1.4;
}
.thread-sidebar-filter-row {
  display: flex;
  flex-wrap: wrap;
  gap: 0.375rem;
  margin: 0 0.5rem 0.375rem;
}
.thread-sidebar-mark-all-read {
  display: inline-flex;
  align-items: center;
  gap: 0.3125rem;
  min-height: 1.75rem;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--surface);
  color: var(--fg-muted);
  padding: 0.1875rem 0.5625rem;
  font: inherit;
  font-size: 0.6875rem;
  font-weight: 600;
  cursor: pointer;
}
.thread-sidebar-mark-all-read:hover { color: var(--fg); background: var(--fill-hover); }
.thread-sidebar-mark-all-read:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.thread-sidebar-attention-filter {
  display: inline-flex;
  align-items: center;
  gap: 0.3125rem;
  min-height: 1.75rem;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--surface);
  color: var(--fg-muted);
  padding: 0.1875rem 0.5625rem;
  font: inherit;
  font-size: 0.6875rem;
  font-weight: 600;
  cursor: pointer;
}
.thread-sidebar-attention-filter:hover { color: var(--fg); background: var(--fill-hover); }
.thread-sidebar-attention-filter[aria-pressed="true"] {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent);
}
.thread-sidebar-attention-filter:focus-visible,
.thread-sidebar-attention-empty button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.thread-sidebar-attention-count {
  min-width: 1.1rem;
  border-radius: 999px;
  background: var(--accent);
  color: var(--on-accent);
  padding: 0 0.25rem;
  font-size: 0.625rem;
  line-height: 1.35;
  text-align: center;
}
.thread-sidebar-attention-filter[aria-pressed="false"] .thread-sidebar-attention-count {
  background: var(--fill-strong);
  color: var(--fg-muted);
}
.thread-sidebar-attention-empty {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  flex-wrap: wrap;
}
.thread-sidebar-attention-empty button {
  min-height: 1.75rem;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--surface);
  color: var(--accent);
  padding: 0.25rem 0.625rem;
  font: inherit;
  font-size: 0.75rem;
  font-weight: 600;
  cursor: pointer;
}
.thread-sidebar-search input {
  min-width: 0;
  flex: 1;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--fg);
  font: inherit;
  font-size: 0.8125rem;
}
.thread-sidebar-section-title {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  margin: 0.625rem 0.375rem 0.25rem;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  white-space: nowrap;
}
.thread-sidebar-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  margin: 0.625rem 0.375rem 0.25rem;
}
.thread-sidebar-section-head .thread-sidebar-section-title { margin: 0; }
.thread-sidebar-section-actions {
  display: flex;
  flex: none;
  align-items: center;
  gap: 0.125rem;
}
.thread-sidebar-menu-root { display: inline-flex; position: relative; }
.thread-sidebar-menu-panel {
  position: fixed;
  z-index: 60;
  display: grid;
  width: 11rem;
  max-width: calc(100vw - 1rem);
  padding: 0.25rem;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--surface);
  box-shadow: var(--shadow-pop);
  animation: thread-sidebar-menu-in var(--dur-overlay-in) var(--ease);
}
.thread-sidebar-menu-panel button {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  width: 100%;
  min-height: 1.75rem;
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  color: var(--fg);
  padding: 0 0.5rem;
  font: inherit;
  font-size: 0.75rem;
  text-align: left;
  cursor: pointer;
}
.thread-sidebar-menu-panel button:hover { background: var(--bg); }
.thread-sidebar-menu-check { margin-left: auto; color: var(--accent); flex: none; }
.thread-sidebar-empty-bot {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  padding: 0.3125rem 0.375rem;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  font-weight: 600;
}
.thread-sidebar-empty-bot .thread-instance-name { flex: 1; }
@keyframes thread-sidebar-menu-in {
  from { opacity: 0; transform: translateY(-3px) scale(0.98); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
.thread-instance-count {
  flex: none;
  min-width: 1.1rem;
  border-radius: 999px;
  background: color-mix(in srgb, var(--fg) 6%, transparent);
  color: var(--fg-muted);
  padding: 0 0.3rem;
  font-size: 0.625rem;
  line-height: 1.25;
  text-align: center;
}
.thread-sidebar-footer {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  border-top: 1px solid var(--hairline);
  padding: 0.5rem 0.75rem calc(0.5rem + env(safe-area-inset-bottom, 0px));
}
.thread-sidebar-footer-state {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 0.4375rem;
}
.thread-sidebar-footer-icon { flex: none; color: var(--fg-muted); }
.thread-sidebar-footer-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: rgb(var(--c-warn-dot));
}
.thread-sidebar-footer-dot.is-offline { background: rgb(var(--c-danger)); }
.thread-sidebar-footer-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fg-muted);
  font-size: 0.6875rem;
}
.thread-sidebar-footer-settings {
  flex: none;
  text-decoration: none;
}
.thread-sidebar-error {
  margin: 0.25rem 0.625rem;
  color: var(--danger);
  font-size: 0.75rem;
}
.thread-sidebar-empty,
.thread-instance-empty {
  color: var(--fg-muted);
  font-size: 0.75rem;
  padding: 0.5rem 0.75rem;
}
.thread-sidebar-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 0.125rem 0.375rem calc(1rem + env(safe-area-inset-bottom, 0px));
  scrollbar-width: thin;
  -webkit-overflow-scrolling: touch;
  overscroll-behavior: contain;
}
.thread-instance { margin-top: 0.375rem; }
.thread-instance-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.125rem;
  padding: 0 0.125rem;
}
.thread-instance-toggle {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  min-width: 0;
  flex: 1;
  border: 0;
  border-radius: 0.5rem;
  background: transparent;
  color: var(--fg-muted);
  padding: 0.3125rem 0.375rem;
  font: inherit;
  font-size: 0.6875rem;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}
.thread-instance-toggle:hover { background: var(--fill-hover); color: var(--fg); }
.thread-instance-chevron { flex: none; transition: transform 160ms cubic-bezier(0.2, 0.8, 0.2, 1); }
.thread-instance-chevron.open { transform: rotate(90deg); }
.thread-instance-dot {
  flex: none;
  width: 0.4375rem;
  height: 0.4375rem;
  border-radius: 999px;
  background: var(--danger);
  opacity: 0.85;
}
.thread-instance-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.thread-session-group { margin: 0.0625rem 0 0.3125rem; }
.thread-session-group-toggle {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  width: 100%;
  min-width: 0;
  border: 0;
  border-radius: 0.5rem;
  background: transparent;
  color: var(--fg-muted);
  padding: 0.3125rem 0.4375rem;
  font: inherit;
  font-size: 0.6875rem;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}
.thread-session-group-toggle:hover { background: var(--fill-hover); color: var(--fg); }
.thread-session-group-label {
  display: flex;
  align-items: baseline;
  gap: 0.375rem;
  min-width: 0;
  flex: 1;
}
.thread-session-group-label > span:first-child {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.thread-archived-sessions { margin-top: 0.375rem; padding-top: 0.25rem; border-top: 1px solid var(--hairline); }
.thread-archived-list { margin-top: 0.125rem; }
.thread-archive-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.thread-archive-toggle {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  width: 100%;
  border: 0;
  border-radius: 0.5rem;
  background: transparent;
  color: var(--fg-muted);
  padding: 0.3125rem 0.4375rem;
  font: inherit;
  font-size: 0.6875rem;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}
.thread-archive-toggle:hover { background: var(--fill-hover); color: var(--fg); }
.thread-list { list-style: none; margin: 0; padding: 0; }
.thread-bot-grid {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 0.375rem;
  padding: 0.125rem 0.0625rem;
}
.thread-bot-grid.is-expanded { flex-wrap: wrap; align-content: flex-start; }
.thread-bot-grid-more {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 2rem;
  height: 2rem;
}
.thread-bots-overflow-btn {
  display: inline-grid;
  place-items: center;
  width: 2rem;
  height: 2rem;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--fg-muted);
  padding: 0;
  font: inherit;
  font-size: 0.6875rem;
  font-weight: 600;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}
.thread-bots-overflow-btn:hover { background: var(--fill-hover); color: var(--fg); }
.thread-bots-overflow-btn:focus-visible {
  outline: none;
  box-shadow: inset 0 0 0 2px color-mix(in srgb, var(--accent) 55%, transparent);
}
.thread-load-more {
  display: block;
  width: calc(100% - 0.5rem);
  margin: 0.25rem 0.25rem;
  border: 1px solid var(--hairline);
  border-radius: 0.5rem;
  background: transparent;
  color: var(--fg-muted);
  padding: 0.3125rem;
  font: inherit;
  font-size: 0.6875rem;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
}
.thread-load-more:hover { color: var(--fg); background: var(--fill-hover); border-color: var(--hairline-strong); }
.thread-load-more:disabled { cursor: wait; opacity: 0.6; }
.thread-disabled-bots {
  margin-top: 0.375rem;
  border-top: 1px solid var(--hairline);
  padding-top: 0.3125rem;
}
.thread-disabled-toggle {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  width: 100%;
  border: 0;
  border-radius: 0.5rem;
  background: transparent;
  color: var(--fg-muted);
  padding: 0.3125rem 0.4375rem;
  font: inherit;
  font-size: 0.6875rem;
  text-align: left;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}
.thread-disabled-toggle:hover { background: var(--fill-hover); color: var(--fg); }
.thread-disabled-toggle .rotated { transform: rotate(90deg); }
.thread-disabled-toggle svg { transition: transform 140ms ease; }
.thread-disabled-list { opacity: 0.82; }
@media (prefers-reduced-motion: reduce) { .thread-disabled-toggle svg { transition: none; } }
.spinning { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
/* Mobile home is the list itself: the floating `+` sits over the last row, so
   leave both thumb-sized targets and room for the button plus the home bar. */
@media (max-width: 1023px) {
  .thread-sidebar-scroll {
    padding-bottom: calc(5.5rem + env(safe-area-inset-bottom, 0px));
  }
  /* The home list is its own scrollport from the very top: search and
     rows all slide under the fixed glass row instead of starting below it. */
  .workbench-sidebar.is-home .thread-sidebar {
    overflow-y: auto;
    overscroll-behavior-y: contain;
  }
  .workbench-sidebar.is-home .thread-sidebar-scroll {
    flex: none;
    min-height: auto;
    overflow: visible;
  }
  .workbench-sidebar.is-home .thread-sidebar-search {
    margin-top: calc(3.25rem + env(safe-area-inset-top, 0px) + 0.125rem);
  }
  .thread-sidebar-search {
    min-height: 2.5rem;
    padding: 0.5rem 0.75rem;
  }
  .thread-instance-toggle {
    min-height: 2.5rem;
    font-size: 0.75rem;
  }
  .thread-session-group-toggle,
  .thread-archive-toggle,
  .thread-disabled-toggle {
    min-height: 2.25rem;
  }
  .thread-load-more {
    min-height: 2.5rem;
  }
}
@media (pointer: coarse) {
  .thread-sidebar-search-kbd { display: none; }
  .thread-sidebar-create, .thread-sidebar-footer-settings { min-width: 44px; min-height: 44px; }
  .thread-sidebar-attention-filter { min-height: 44px; padding: 0.375rem 0.75rem; }
  .thread-sidebar-mark-all-read { min-height: 44px; padding: 0.375rem 0.75rem; }
  .thread-sidebar-attention-empty button { min-height: 44px; padding: 0.375rem 0.75rem; }
  .thread-instance-toggle, .thread-session-group-toggle, .thread-archive-toggle, .thread-disabled-toggle {
    min-height: 44px;
  }
  .thread-row-main { min-height: 44px; }
}
@media (prefers-reduced-motion: reduce) {
  .thread-sidebar-search, .thread-sidebar-icon { transition: none; }
  .thread-sidebar-attention-filter, .thread-sidebar-mark-all-read, .thread-sidebar-attention-empty button { transition: none; }
  .thread-instance-chevron, .thread-sidebar-menu-trigger, .thread-sidebar-menu-panel, .thread-session-group-toggle, .thread-archive-toggle, .thread-disabled-toggle, .thread-load-more, .thread-bots-overflow-btn { transition: none; }
  .thread-sidebar-menu-panel { animation: none; }
  .spinning { animation: none; }
}
</style>
