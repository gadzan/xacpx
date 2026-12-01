<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch, type Component } from "vue";
import { useI18n } from "vue-i18n";
import { connectEvents, sendSubscribe, TerminalRequestError, isRetryableTerminalError } from "../api/events";
import { useInstancesStore, supportsRmuxTerminal, supportsDesktop } from "../stores/instances";
import { useChatStore, loadPersistedSelection } from "../stores/chat";
import { botPaneKeyFor, useDirectBotsStore, loadPersistedBotSelection } from "../stores/direct-bots";
import { useTasksStore } from "../stores/tasks";
import { useGroupsStore, loadPersistedGroupSelection } from "../stores/groups";
import { useNoticesStore } from "../stores/notices";
import { useConnectionStore } from "../stores/connection";
import { useCenterTabsStore, sessionKey } from "../stores/center-tabs";
import { useTerminalStore, terminalLocalKey } from "../stores/terminal";
import { primaryKeyFor, useSplitLayoutStore, type SplitPaneTarget } from "../stores/split-layout";
import { useDesktopStore } from "../stores/desktop";
import { useFilesStore } from "../stores/files";
import { iconForFile } from "../lib/file-icons";
import { detachSessionTerminal } from "../lib/session-terminal";
import { pushToast } from "../lib/use-toasts";
import { confirm } from "../lib/use-confirm";
import { migrateAwayFromLegacyTerminalIds } from "../lib/terminal-sessions";
import InstanceTree from "../components/InstanceTree.vue";
import AgentIcon from "../components/AgentIcon.vue";
import MobileSheet from "../components/MobileSheet.vue";
import QuickSwitchSheet from "../components/QuickSwitchSheet.vue";
import MobileConnStrip from "../components/MobileConnStrip.vue";
import MobileSessionBar from "../components/MobileSessionBar.vue";
import ChatPane from "../components/ChatPane.vue";
import SplitWorkbench from "../components/SplitWorkbench.vue";
import MobileSplitSheets from "../components/MobileSplitSheets.vue";
import EmptySessionState, { type RecentSessionItem } from "../components/EmptySessionState.vue";
import DirectBotPane from "../components/DirectBotPane.vue";
import GroupPane from "../components/GroupPane.vue";
import FileViewer from "../components/FileViewer.vue";
import TaskPanel from "../components/TaskPanel.vue";
import FilesPanel from "../components/FilesPanel.vue";
import TerminalTab from "../components/TerminalTab.vue";
import DesktopTab from "../components/DesktopTab.vue";
import CenterTabStrip from "../components/CenterTabStrip.vue";
import ConversationActions from "../components/ConversationActions.vue";
import NoticeToast from "../components/NoticeToast.vue";
import ActionToast from "../components/ActionToast.vue";
import ToastHost from "../components/ToastHost.vue";
import SessionModelBanner from "../components/SessionModelBanner.vue";
import ConnectionBadge from "../components/ConnectionBadge.vue";
import CommandPalette from "../components/CommandPalette.vue";
import NeedsYouInbox from "../components/NeedsYouInbox.vue";
import BrandLogo from "../components/BrandLogo.vue";
import { useThemeStore } from "../stores/theme";
import { createEdgeSwipe } from "../lib/edge-swipe";
import { clampPanelWidth, createPanelResize } from "../lib/resize-panel";
import { setNotificationClickHandler, initTabFocusTracker } from "../lib/local-notification";
import { adoptHomeEntry, backInFlight, goHomeReclaiming, navigateBack, useMobileBack, type BackLayer } from "../lib/mobile-back";
import { Search, Moon, Sun, Settings, X, ArrowLeft, FileText, List, Monitor, PanelLeftClose, PanelLeftOpen, PanelRightOpen, SquareTerminal, MoreHorizontal, Plus, MessageSquare, LayoutList, Bell, Columns2 } from "lucide-vue-next";

const theme = useThemeStore();
const instances = useInstancesStore();
const chat = useChatStore();
const tasks = useTasksStore();
const directBotsStore = useDirectBotsStore();
const groupsStore = useGroupsStore();
const terminals = useTerminalStore();
const splitLayout = useSplitLayoutStore();
const desktops = useDesktopStore();
const files = useFilesStore();
const notices = useNoticesStore();
const conn = useConnectionStore();
const centerTabs = useCenterTabsStore();
const { t } = useI18n();
let disconnect: (() => void) | null = null;
let focusTracker: ReturnType<typeof initTabFocusTracker> | null = null;
function onSwMessage(event: MessageEvent): void {
  if (event.data?.type === "SELECT_SESSION" && typeof event.data.instanceId === "string" && typeof event.data.sessionAlias === "string") {
    onSelect(event.data.instanceId, event.data.sessionAlias);
  }
}

// Mobile-only drawer state (the right files/tasks panel). On desktop (lg:) it is a
// static column and the flag is visually irrelevant because the lg: classes override
// the transform. There is no left drawer on mobile: the instance list is the home
// screen and the top bar's ← goes back to it (goHome below).
const rightOpen = ref(false);
const rightTab = ref<"tasks" | "files">("files");
/** Instance-level Desktop tab (not a per-session center tab): one viewer per instance. */
const desktopTabOpen = ref(false);

/** Split-workbench primary: the currently viewed ordinary session or Direct Bot.
 *  Group + non-chat center tabs stay single-pane. The workbench mounts on desktop
 *  AND on mobile: a single column renders exactly the legacy single pane, while
 *  multiple columns become swipeable pages below lg. */
const splitPrimary = computed<SplitPaneTarget | null>(() => {
  if (groupsStore.isGroupSelected) return null;
  if (directBotsStore.isBotSelected && directBotsStore.instanceId && directBotsStore.selectedBotId) {
    return { kind: "bot", instanceId: directBotsStore.instanceId, botId: directBotsStore.selectedBotId };
  }
  if (chat.instanceId && chat.sessionAlias) {
    return { kind: "session", instanceId: chat.instanceId, sessionAlias: chat.sessionAlias };
  }
  return null;
});
const splitLayoutKey = computed(() => (splitPrimary.value ? primaryKeyFor(splitPrimary.value) : null));
/** How many panes the current selection's layout holds (1 when it has none yet). */
const splitColumnCount = computed(() => {
  const key = splitLayoutKey.value;
  if (!key) return 0;
  return splitLayout.layoutsByPrimary[key]?.columns.length ?? 0;
});
const showSplit = computed(() => {
  if (!splitPrimary.value) return false;
  // A file/diff/terminal tab open for the current session keeps its single-pane view.
  if (currentKey.value && centerTabs.activeFor(currentKey.value) !== "chat") return false;
  // Below lg a lone page keeps the legacy single pane: opening a session must not
  // re-parent it. Two or more pages become swipeable full-width pages.
  return isDesktop.value || splitColumnCount.value > 1;
});
function onSplitPromote(target: SplitPaneTarget): void {
  if (target.kind === "session") onSelect(target.instanceId, target.sessionAlias);
  else onSelectBot(target.instanceId, target.botId);
}
function openRight(tab: "tasks" | "files") {
  rightTab.value = tab;
  rightOpen.value = true;
}
function closeRightColumn(): void {
  // Desktop collapses the static column; on mobile the drawer is a full-screen layer
  // that owns a history entry, so closing it pops that entry like every other layer.
  if (isDesktop.value) rightCollapsed.value = true;
  else navigateBack();
}
function onShowFiles(): void {
  rightTab.value = "files";
  rightCollapsed.value = false;
}

// Mobile edge-swipe for the right drawer: from the right edge swipe left to open
// tasks/files; a swipe back toward the edge closes it. Inert on lg+ (static columns).
// No left-edge gesture: there is no instances drawer any more, and a swipe-back would
// fight iOS Safari's own back gesture (deferred to a history.pushState-based approach).
const swipe = createEdgeSwipe({
  // < 1024px = the Tailwind `lg` boundary at which the drawers stop being
  // off-canvas. innerWidth ≥ the CSS viewport width (it includes a classic
  // scrollbar), so we never disable while the layout is still off-canvas.
  isEnabled: () => typeof window !== "undefined" && window.innerWidth < 1024,
  isRightOpen: () => rightOpen.value,
  openRight: () => { rightOpen.value = true; }, // keeps the last-used right tab
  // A swipe that closes the drawer pops its entry like every other close path.
  closeRight: () => { navigateBack(); },
});
// Desktop-only: collapse the instances sidebar to reclaim width. Persisted so the
// choice survives reloads. (Mobile has no instances column outside the home list.)
const leftCollapsed = ref(localStorage.getItem("xacpx.leftCollapsed") === "1");
watch(leftCollapsed, (v) => localStorage.setItem("xacpx.leftCollapsed", v ? "1" : "0"));
// Desktop-only: collapse the right files/tasks column, persisted like leftCollapsed.
const rightCollapsed = ref(localStorage.getItem("xacpx.rightCollapsed") === "1");
watch(rightCollapsed, (v) => localStorage.setItem("xacpx.rightCollapsed", v ? "1" : "0"));

// Desktop-only: drag the right panel's left edge to resize it. Mobile keeps the
// fixed-width off-canvas drawer, so `isDesktop` gates both the handle and the
// inline width (an inline width would otherwise override the mobile `w-72`).
const RIGHT_MIN = 240;
const RIGHT_MAX = 560;
const RIGHT_DEFAULT = 296;
const RIGHT_VIEWPORT_FRACTION = 0.5;
// `matchMedia` is absent in some test/embedded runtimes; treat its absence as
// "not desktop" so the resize handle and inline width simply don't engage.
function queryDesktop(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    && window.matchMedia("(min-width: 1024px)").matches;
}
const isDesktop = ref(queryDesktop());
const rightWidth = ref(clampPanelWidth(
  Number(localStorage.getItem("xacpx.rightWidth")) || RIGHT_DEFAULT,
  RIGHT_MIN, RIGHT_MAX,
  typeof window !== "undefined" ? window.innerWidth : undefined, RIGHT_VIEWPORT_FRACTION));
const rightDragging = ref(false);
watch(rightWidth, (v) => localStorage.setItem("xacpx.rightWidth", String(v)));

const rightResize = createPanelResize({
  side: "right",
  getWidth: () => rightWidth.value,
  setWidth: (w) => { rightWidth.value = w; },
  min: RIGHT_MIN,
  max: RIGHT_MAX,
  maxViewportFraction: RIGHT_VIEWPORT_FRACTION,
  isEnabled: () => isDesktop.value,
  // Lock the cursor + suppress text selection for the whole document while
  // dragging, so a fast drag that outruns the thin handle still feels solid.
  onDragStart: () => {
    rightDragging.value = true;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
  },
  onDragEnd: () => {
    rightDragging.value = false;
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
  },
});

let desktopMql: MediaQueryList | null = null;
function onDesktopChange(e: MediaQueryListEvent | MediaQueryList) {
  isDesktop.value = e.matches;
}

// Per-session center tab strip: the session key the tab strip / panes below key off.
// Both instanceId and sessionAlias must be set (a fresh/deselected pane has neither).
const currentKey = computed(() => (chat.instanceId && chat.sessionAlias ? sessionKey(chat.instanceId, chat.sessionAlias) : null));

/** Split a `${instanceId}::${alias}` session key back into its parts. */
function keyInstance(key: string): string {
  const idx = key.indexOf("::");
  return idx === -1 ? key : key.slice(0, idx);
}
function keyAlias(key: string): string {
  const idx = key.indexOf("::");
  return idx === -1 ? "" : key.slice(idx + 2);
}
// Resolve a session key's workspace via the instances store — mirrors FilesPanel's
// `activeWorkspace` lookup, generalized to any (not just the current) session so hidden
// panes for other sessions can still load their own content. "" when unresolvable (e.g.
// the instance hasn't loaded its session list yet).
function keyWorkspace(key: string): string {
  const inst = instances.byId(keyInstance(key));
  return inst?.sessions.find((s) => s.alias === keyAlias(key))?.workspace ?? "";
}

// Route every tab close (file/diff/terminal) through one dirty-aware path: a clean tab
// closes at once, a dirty file tab asks first, and the dialog is the app's own glass
// confirm — an OS-level confirm() blocks the whole dashboard and cannot be styled.
// Terminal close is a global terminate of the shared RMUX resource (with multi-viewer warning).
let terminalCloseInFlight = false;
async function requestCloseTerminal(key: string): Promise<void> {
  if (terminalCloseInFlight) return;
  const instanceId = keyInstance(key);
  const alias = keyAlias(key);
  const localKey = terminalLocalKey(instanceId, alias);
  const view = terminals.get(localKey);
  if (view?.terminatePending) return;

  // Open never succeeded (or identity was cleared): just drop the local tab.
  // There is no shared RMUX resource to terminate, so do not block on RPC.
  if (!view?.terminalId || !view.generation) {
    if (view) terminals.detach(localKey);
    centerTabs.closeTab(key, "terminal");
    return;
  }

  const viewerCount = view.viewerCount ?? 1;
  const ok = await confirm({
    title: t("terminal.closeTitle"),
    message: viewerCount > 1 ? t("terminal.closeSharedBody") : t("terminal.closeBody"),
    confirmLabel: t("terminal.closeAction"),
    tone: "danger",
  });
  if (!ok) return;
  terminalCloseInFlight = true;
  try {
    const result = await terminals.terminate(localKey);
    centerTabs.closeTab(key, "terminal");
    if (result.status === "cleanup-pending") {
      pushToast("info", "terminal.cleanupPendingToast");
    }
  } catch (err) {
    const code = err instanceof TerminalRequestError ? err.code : "terminal-protocol-error";
    if (code === "terminal-session-not-found" || code === "terminal-attachment-not-found") {
      if (view) terminals.detach(localKey);
      centerTabs.closeTab(key, "terminal");
      return;
    }
    if (isRetryableTerminalError(code)) {
      pushToast("error", "terminal.closeRetryToast");
      return;
    }
    pushToast("error", "terminal.closeError");
  } finally {
    terminalCloseInFlight = false;
  }
}

async function requestCloseTab(key: string, id: string): Promise<void> {
  const tab = centerTabs.tabsFor(key).find((t) => t.id === id);
  if (tab?.kind === "terminal") {
    void requestCloseTerminal(key);
    return;
  }
  // The store's closeTabGuarded takes a synchronous confirm, and a modal cannot
  // answer one, so the dirty check happens here and the tab closes after the dialog.
  if (centerTabs.isDirty(key, id)) {
    const ok = await confirm({
      title: t("files.unsavedTitle"),
      message: t("files.unsavedBody", { name: tab?.kind === "file" ? tab.path.split("/").pop() : "" }),
      confirmLabel: t("files.unsavedDiscard"),
      tone: "danger",
    });
    if (!ok) return;
  }
  centerTabs.closeTab(key, id);
}

// Prune center-tabs whose session has disappeared OUT-OF-BAND (deleted from the CLI /
// WeChat / another browser tab). `InstanceTree` prunes on local archive/delete, but a
// server-driven removal only reloads `instances` (via applyEvent → loadSessions) — nothing
// else tells centerTabs, so that session's FileViewer/TerminalTab panes above would stay
// mounted forever. Only consider an instance's session list authoritative once it has loaded
// completely (`sessionsLoaded && !sessionsHasMore`): while a fetch is still paginated, a key
// that isn't in `sessions` yet hasn't necessarily been removed — pruning then would race the
// load and drop a still-valid tab. Browser does not terminate RMUX resources here.
const validSessionKeys = computed(() => {
  const keys = new Set<string>();
  for (const inst of instances.instances) {
    if (!inst.sessionsLoaded || inst.sessionsHasMore) continue;
    for (const s of inst.sessions) keys.add(sessionKey(inst.id, s.alias));
    for (const state of Object.values(inst.groupArchived ?? {})) {
      for (const s of state.sessions) keys.add(sessionKey(inst.id, s.alias));
    }
  }
  return keys;
});
function reconcileCenterTabs() {
  const valid = validSessionKeys.value;
  const openKeys = new Set(centerTabs.allOpenTabs().map((t) => t.key));
  for (const key of openKeys) {
    const inst = instances.byId(keyInstance(key));
    if (inst?.sessionsLoaded && !inst.sessionsHasMore && !valid.has(key)) {
      // Unmount detaches; channel-relay owns resource retirement for deleted sessions.
      const alias = keyAlias(key);
      detachSessionTerminal(key, keyInstance(key), alias, terminals);
      centerTabs.clearSession(key);
    }
  }
}
watch(() => instances.instances, () => { reconcileCenterTabs(); reconcileViewedSession(); }, { deep: true });

/** The session being viewed was removed elsewhere (CLI, WeChat, another browser tab):
 *  return home and say so instead of stranding the user on a dead transcript. Bot and
 *  group stores already clear their own selection on removal, which the back stack
 *  turns into a clean return home. */
function reconcileViewedSession(): void {
  const id = chat.instanceId;
  const alias = chat.sessionAlias;
  if (!id || !alias) return;
  const inst = instances.byId(id);
  // Only a fully loaded list is authoritative — same rule as reconcileCenterTabs,
  // so a paginated fetch that has not reached the session yet cannot yank the user.
  if (!inst?.sessionsLoaded || inst.sessionsHasMore) return;
  if (validSessionKeys.value.has(sessionKey(id, alias))) return;
  pushToast("info", "session.deletedElsewhere");
  goHomeReclaiming();
}

const terminalCapable = computed(() => {
  const id = chat.instanceId;
  if (!id) return false;
  const inst = instances.byId(id);
  return !!inst && supportsRmuxTerminal(inst);
});

/**
 * Instance-scoped Desktop target: independent of the chat/session selection so
 * an instance with zero sessions — or one viewed in Direct Bot mode — can still
 * open its Desktop. The toolbar button bumps this whenever a session is
 * selected; the per-instance tree entry sets it directly.
 */
const desktopInstanceId = ref<string | null>(null);

/**
 * Toolbar entry visibility: keyed off the chat-selected instance so the control
 * appears as soon as a desktop-capable instance is selected. The OPEN viewer
 * (`desktopInstanceId`) is tracked separately so an instance with no session
 * selection can still hold the viewer after being opened from the instance tree.
 */
const desktopCapableForSelection = computed(() => {
  const id = chat.instanceId;
  if (!id) return false;
  const inst = instances.byId(id);
  return !!inst && supportsDesktop(inst);
});

/** The instance the toolbar button would open: the current viewer, else the selection. */
const desktopToolbarTarget = computed(() => desktopInstanceId.value ?? chat.instanceId);

const conversationActions = computed(() => ({
  terminalTitle: terminalCapable.value ? t("terminal.title") : t("terminal.unavailable"),
  terminalDisabled: !chat.sessionAlias || !terminalCapable.value,
  terminalActive: !!currentKey.value && centerTabs.activeFor(currentKey.value) === "terminal",
  desktopVisible: desktopCapableForSelection.value,
  desktopDisabled: !desktopToolbarTarget.value,
  desktopActive: desktopTabOpen.value,
}));

function openTerminalTab(): void {
  if (currentKey.value && terminalCapable.value) centerTabs.openTerminal(currentKey.value);
}
function toggleDesktopViewer(): void {
  if (desktopTabOpen.value) closeDesktop();
  else openDesktop();
}

function openDesktop(instanceId?: string): void {
  const target = instanceId ?? chat.instanceId;
  if (!target) return;
  const inst = instances.byId(target);
  if (!inst || !supportsDesktop(inst)) return;
  // Switching instances closes the previous viewer: v1 is single-viewer per
  // instance and the hub rejects a second, so leaving it open would strand the
  // old stream (its socket is gone from the UI) until the TTL sweep reaped it.
  if (desktopInstanceId.value && desktopInstanceId.value !== target) {
    desktops.close(desktopInstanceId.value);
  }
  desktopInstanceId.value = target;
  desktops.viewFor(target);
  desktopTabOpen.value = true;
  rightOpen.value = false;
}

function closeDesktop(): void {
  if (desktopInstanceId.value) desktops.close(desktopInstanceId.value);
  desktopInstanceId.value = null;
  desktopTabOpen.value = false;
}

// ── Mobile (<lg) chrome ───────────────────────────────────────────────────────────
// Below lg the old three-layer stack (global header + second bar + ChatPane chip row)
// collapses into ONE 52px bar: [←] [avatar] [title + subtitle] [⋯]. Desktop is two rows —
// the global bar and the open pane's content bar — so everything below is only ever
// reachable from the mobile markup.
// One bottom sheet at a time: opening any sheet replaces the current one (the open-tabs
// sheet does not stack on the ⋯ sheet, and closing it does not return there).
type MobileSheetId = "more" | "tabs" | "fabInstance" | "quickSwitch";
const activeSheet = ref<MobileSheetId | null>(null);
function openSheet(id: MobileSheetId): void { activeSheet.value = id; }
/** Quick switch opened for a background page lists THAT page's instance: the page
 *  calls in with its own instance id, bypassing the selection-derived default. */
const quickSwitchOverride = ref<string | null>(null);
function openQuickSwitchFor(instanceId: string): void {
  if (isDesktop.value) return;
  quickSwitchOverride.value = instanceId;
  openSheet("quickSwitch");
}
/** The quick-switch sheet opens from the conversation page's title (<lg only).
 *  Desktop keeps the sidebar for navigation, so the tap is inert there. */
function openQuickSwitch(): void {
  if (isDesktop.value) return;
  openSheet("quickSwitch");
}
/** The split entry at the top of the session ⋯ sheet. Multi-page opens the pages
 *  sheet showing `1/N`; a single page offers adding one instead. Null when the
 *  split layout is not part of this sheet's world (desktop etc. never reach it). */
const mobileSplitPagesButton = computed<{ testId: string; label: string } | null>(() => {
  if (isDesktop.value || !splitPrimary.value) return null;
  const layout = splitLayoutKey.value ? splitLayout.layoutsByPrimary[splitLayoutKey.value] : undefined;
  // A selection with no layout yet is a single page that has not been split.
  const columns = layout?.columns ?? [];
  const count = columns.length || 1;
  const focused = columns.findIndex((c) => c.id === layout?.focusedColumnId);
  const current = focused < 0 ? 0 : focused;
  if (count > 1) {
    return {
      testId: "sheet-split-pages",
      label: `${t("split.pages.title")} (${current + 1}/${count})`,
    };
  }
  return { testId: "sheet-split-add", label: t("split.pages.add") };
});
/** Leave the ⋯ sheet first: the split sheet stacks on its own store state and
 *  closing avoids two sheets fighting over the back gesture. */
function openSplitSheetFromSheet(): void {
  if (!splitPrimary.value) return;
  const primary = primaryKeyFor(splitPrimary.value);
  const multi = mobileSplitPagesButton.value?.testId === "sheet-split-pages";
  if (!multi) splitLayout.ensureLayout(primary);
  closeSheet();
  splitLayout.openSplitSheet(multi ? "pages" : "add", primary);
}
function closeSheet(): void { activeSheet.value = null; quickSwitchOverride.value = null; }
/** The single InstanceTree instance: the drawer's tree on desktop (and with a selection),
 *  the main-area list on the mobile home. The FAB drives its create-session dialog
 *  through the exposed `openNewSession`. */
const instanceTree = ref<InstanceType<typeof InstanceTree> | null>(null);

const isBotSelected = computed(() => directBotsStore.isBotSelected);
const isGroupSelected = computed(() => groupsStore.isGroupSelected);
/** The instance the quick-switch sheet lists: the viewed conversation's instance,
 *  or the Bot / Group's own instance when that pane is up. Null when nothing is
 *  selected (the sheet then has nothing to list). */
const quickSwitchInstanceId = computed<string | null>(() =>
  quickSwitchOverride.value
  ?? chat.instanceId
  ?? (isBotSelected.value ? directBotsStore.instanceId : null)
  ?? (isGroupSelected.value ? groupsStore.instanceId : null),
);
/** Nothing selected: no session, bot, group, or instance desktop viewer. On <lg the
 *  instance tree becomes the main content (with the FAB); on lg the center column shows
 *  the empty state instead. */
const nothingSelected = computed(() => !currentKey.value && !isBotSelected.value && !isGroupSelected.value
  && !(desktopTabOpen.value && desktopInstanceId.value));
// The right column is an off-canvas drawer on mobile (`rightOpen`) and a static column on
// desktop; desktop hides it with no session selected and while the user collapsed it.
const showRightColumn = computed(() => !isBotSelected.value && !isGroupSelected.value
  && (!isDesktop.value || (!rightCollapsed.value && !!currentKey.value)));
// Desktop empty state: recent sessions across online instances. SessionDto carries no
// activity timestamp, so the order is the store's list order with the persisted
// last-opened session bumped to the front.
const RECENT_SESSION_LIMIT = 5;
const recentSessions = computed<RecentSessionItem[]>(() => {
  const last = loadPersistedSelection();
  const rows: RecentSessionItem[] = [];
  for (const inst of instances.instances) {
    if (!inst.online) continue;
    for (const s of inst.sessions) {
      rows.push({ instanceId: inst.id, instanceName: inst.name, alias: s.alias, displayName: s.displayName, agent: s.agent, driver: s.driver });
    }
  }
  if (last) {
    const idx = rows.findIndex((r) => r.instanceId === last.instanceId && r.alias === last.alias);
    if (idx > 0) rows.unshift(...rows.splice(idx, 1));
  }
  return rows.slice(0, RECENT_SESSION_LIMIT);
});

/** Mobile ←: back to the home list. Clears the chat, bot AND group selections — which
 *  also drops their persisted copies, so a refresh lands on home. `xacpx.lastInstance`
 *  is deliberately kept (the FAB's recent-first order reads it). */
function goHome(): void {
  closeSheet();
  rightOpen.value = false;
  closeDesktop();
  // A split sheet is a back layer of its own: leaving the pane closes it, so the
  // next entry into a session never lands on a stale page manager.
  splitLayout.closeSplitSheet();
  chat.clearSelection();
  directBotsStore.clearSelection();
  groupsStore.clearSelection();
}
/** The conversation pane as a back layer. Its close IS goHome: popping the pane entry
 *  is the one thing that returns to the home list. */
function paneLayer(): BackLayer | null {
  if (chat.instanceId && chat.sessionAlias) {
    return { kind: "pane", id: `chat:${sessionKey(chat.instanceId, chat.sessionAlias)}`, close: goHome };
  }
  if (directBotsStore.isBotSelected) {
    return { kind: "pane", id: `bot:${directBotsStore.instanceId}:${directBotsStore.selectedBotId}`, close: goHome };
  }
  if (groupsStore.isGroupSelected) {
    return { kind: "pane", id: `group:${groupsStore.instanceId}:${groupsStore.selectedGroupId}`, close: goHome };
  }
  return null;
}
/** Full-screen layers, bottom-up: a center tab (file / diff / terminal), the instance
 *  desktop viewer, then the right files/tasks drawer. Closing one returns to the layer
 *  below — a center tab falls back to the "chat" tab and stays in the open-tabs list. */
function fullLayers(): BackLayer[] {
  const out: BackLayer[] = [];
  const key = currentKey.value;
  const active = key ? centerTabs.activeFor(key) : "chat";
  if (key && active !== "chat") {
    out.push({ kind: "full", id: `center:${active}`, close: () => centerTabs.setActive(key, "chat") });
  }
  if (desktopTabOpen.value && desktopInstanceId.value) {
    out.push({ kind: "full", id: `desktop:${desktopInstanceId.value}`, close: closeDesktop });
  }
  if (rightOpen.value) {
    out.push({ kind: "full", id: "right", mobileOnly: true, close: () => { rightOpen.value = false; } });
  }
  return out;
}
useMobileBack({ pane: paneLayer, full: fullLayers });
/** Session view on <lg: the single session bar (+ connection strip). Bot / group views
 *  render their own chrome, so the bar steps aside even if a stale session key lingers.
 *  A multi-page mobile workbench renders a scoped bar per page instead. */
const mobileSessionBar = computed(() => !!currentKey.value && !isBotSelected.value && !isGroupSelected.value && !mobileSplitMulti.value);
/** Mobile multi-page workbench: the pager owns the top chrome (one scoped bar per
 *  page), so the outer single-session bar steps aside. */
const mobileSplitMulti = computed(() => !isDesktop.value && showSplit.value && splitColumnCount.value > 1);
/** Session, bot, or group view: the global header steps aside for the single mobile bar. */
const mobileSingleBar = computed(() => !!currentKey.value || isBotSelected.value || isGroupSelected.value);
/**
 * Desktop global bar: only when it still carries something the sidebar cannot.
 * An expanded sidebar already owns the brand, search and inbox, so the bar is
 * reserved for a collapsed sidebar (its expand/brand controls) or an open center
 * tab strip. Normal Bot / Group / split pages start at the top of the card.
 */
const showGlobalBar = computed(() => isDesktop.value
  ? leftCollapsed.value
    // The viewer needs the bar only when a session tab strip can occupy it; an
    // instance-level Desktop with no selected session would otherwise leave a
    // blank 44px row at the top of the card.
    || (desktopTabOpen.value && !!currentKey.value)
    || (!!currentKey.value && centerTabs.tabsFor(currentKey.value).length > 0)
  : !mobileSingleBar.value);

/** Non-chat center tabs of the current session — the count the ⋯ sheet leads with. */
const openTabCount = computed(() => (currentKey.value ? centerTabs.tabsFor(currentKey.value).length : 0));
function tabBasename(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx === -1 ? path : path.slice(idx + 1);
}
/** Chat + every open tab of the current session, in strip order, for the open-tabs sheet. */
const tabSheetItems = computed(() => {
  const key = currentKey.value;
  if (!key) return [];
  const active = centerTabs.activeFor(key);
  const items: { id: string; label: string; icon: Component; active: boolean }[] = [
    { id: "chat", label: t("center.chat"), icon: MessageSquare, active: active === "chat" },
  ];
  for (const tab of centerTabs.tabsFor(key)) {
    items.push({
      id: tab.id,
      label: tab.kind === "terminal" ? t("center.terminal") : tabBasename(tab.path),
      icon: tab.kind === "terminal" ? SquareTerminal : iconForFile(tab.path),
      active: active === tab.id,
    });
  }
  return items;
});
function switchTabFromSheet(id: string): void {
  if (currentKey.value) centerTabs.setActive(currentKey.value, id);
  closeSheet();
}
function closeTabFromSheet(id: string): void {
  if (currentKey.value) requestCloseTab(currentKey.value, id);
}

function openSheetRight(tab: "tasks" | "files"): void {
  openRight(tab);
  closeSheet();
}
function openSheetTerminal(): void {
  openTerminalTab();
  closeSheet();
}
function openSheetDesktop(): void {
  toggleDesktopViewer();
  closeSheet();
}

// FAB (mobile home): a single online instance creates straight away; several open a
// picker with the last-used instance first (last used = the persisted chat selection).
const onlineInstances = computed(() => instances.instances.filter((i) => i.online));
// The persisted chat selection is cleared on deselect (that is how the home is reached),
// so the last-used instance is remembered under its own key whenever a session opens.
const LAST_INSTANCE_KEY = "xacpx.lastInstance";
function loadLastInstance(): string | null {
  try { return localStorage.getItem(LAST_INSTANCE_KEY) ?? loadPersistedSelection()?.instanceId ?? null; } catch { return null; }
}
watch(() => chat.instanceId, (id) => {
  if (id) try { localStorage.setItem(LAST_INSTANCE_KEY, id); } catch { /* storage may be blocked */ }
}, { immediate: true });
const fabInstances = computed(() => {
  const lastUsed = loadLastInstance();
  return [...onlineInstances.value].sort((a, b) => Number(b.id === lastUsed) - Number(a.id === lastUsed));
});
function onFabClick(): void {
  const online = onlineInstances.value;
  if (online.length === 1) instanceTree.value?.openNewSession(online[0].id);
  else if (online.length > 1) openSheet("fabInstance");
}
function createSessionIn(instanceId: string): void {
  closeSheet();
  instanceTree.value?.openNewSession(instanceId);
}

// A file/diff/terminal tab opened for the current session takes over the center column.
// On mobile, opening one also closes the right drawer so the pane is actually visible.
watch(
  () => (currentKey.value ? centerTabs.activeFor(currentKey.value) : "chat"),
  (active) => { if (active !== "chat") rightOpen.value = false; },
);

// Cmd/Ctrl+K command palette.
const paletteOpen = ref(false);
function onGlobalKey(e: KeyboardEvent) {
  if (!(e.metaKey || e.ctrlKey)) return;
  const key = e.key.toLowerCase();
  if (key === "k") {
    e.preventDefault();
    paletteOpen.value = !paletteOpen.value;
    return;
  }
  // The desktop convention for the sidebar: Cmd/Ctrl+B (and the Cmd+\ shape
  // some editors use). Toggling is a desktop affordance only — below lg the
  // sidebar IS the home screen, so collapsing it would hide the page.
  if (key === "b" || key === "\\") {
    if (!isDesktop.value) return;
    e.preventDefault();
    leftCollapsed.value = !leftCollapsed.value;
  }
}

function onSelect(instanceId: string, alias: string) {
  // The desktop viewer is instance-scoped: switching instances closes it, but
  // selecting another session on the SAME instance keeps it open — that is the
  // point of an instance-level resource.
  if (desktopInstanceId.value && desktopInstanceId.value !== instanceId) {
    closeDesktop();
  }
  directBotsStore.clearSelection();
  groupsStore.clearSelection();
  chat.select(instanceId, alias);
  void chat.loadHistory().catch(() => {});
}

function onSelectBot(instanceId: string, botId: string) {
  // Leave the desktop tab explicitly: the DesktopTab unmounts when
  // chat.instanceId becomes null, but leaving `desktopTabOpen` true means a
  // later ordinary-session select re-mounts it (the v-if below) and silently
  // re-prepares a desktop stream the user never asked for again.
  closeDesktop();
  chat.clearSelection();
  groupsStore.clearSelection();
  void directBotsStore.selectBot(instanceId, botId);
}

function onSelectGroup(instanceId: string, groupId: string) {
  // Same lifecycle rule as onSelectBot: the desktop viewer is instance-
  // scoped, so close it explicitly. Clearing chat.instanceId alone unmounts
  // DesktopTab (its v-if), but leaving desktopTabOpen true means a later
  // ordinary-session select silently re-prepares a desktop stream.
  closeDesktop();
  chat.clearSelection();
  directBotsStore.clearSelection();
  void groupsStore.selectGroup(instanceId, groupId);
}

// Cross-instance "Needs you" inbox (UX1). The list itself lives in
// NeedsYouInbox and reads the account-wide open-interaction view; these
// handlers only perform the destination switch for the entry's OWN instance —
// aliases and conversation ids are per-daemon, never global.
const inboxOpen = ref(false);
const openInteractionCount = computed(() => directBotsStore.openInteractionCount);
function openInboxSession(instanceId: string, alias: string): void {
  inboxOpen.value = false;
  onSelect(instanceId, alias);
}
async function openInboxBot(instanceId: string, botId: string, conversationId: string, topicId: string | null): Promise<void> {
  inboxOpen.value = false;
  closeDesktop();
  chat.clearSelection();
  groupsStore.clearSelection();
  await directBotsStore.selectBot(instanceId, botId);
  // Land on the interaction's exact topic, but only inside the conversation
  // it names: a topic id from another conversation (or instance) must never
  // steer the freshly selected Bot elsewhere.
  if (topicId && directBotsStore.activeConversationId === conversationId) {
    await directBotsStore.switchTopic(topicId);
  }
}
async function openInboxGroup(instanceId: string, groupId: string, conversationId: string, topicId: string | null): Promise<void> {
  inboxOpen.value = false;
  closeDesktop();
  chat.clearSelection();
  directBotsStore.clearSelection();
  await groupsStore.selectGroup(instanceId, groupId);
  if (topicId && groupsStore.activeConversationId === conversationId && groupsStore.activeTopicId !== topicId) {
    await groupsStore.switchTopic(topicId);
  }
}
/** Mobile ⋯ sheet entry: the sheet is replaced by the inbox sheet. */
function openInboxFromSheet(): void {
  closeSheet();
  inboxOpen.value = true;
}

let everOnline = false;
const subscribedInstanceIds = (): string[] => instances.instances.map((instance) => instance.id);
async function reloadSnapshot() {
  await instances.loadInstances().catch(() => {});
  instances.loadSessionsForOnlineInstances();
  if (chat.instanceId && chat.sessionAlias) {
    await instances.loadSessions(chat.instanceId).catch(() => {});
    await chat.loadHistory().catch(() => {});
    await tasks.loadFor(chat.instanceId, chat.sessionAlias).catch(() => {});
  }
}
function onStatus(online: boolean) {
  conn.setOnline(online);
  if (online) {
    // Subscribe to every owned instance so background turns keep their working/unread
    // state accurate even while the user is viewing a different instance.
    sendSubscribe(subscribedInstanceIds());
    if (everOnline) {
      void reloadSnapshot();
      // The owned-instance negative first, and independently of the pane reconcile.
      //
      // It is an ACCOUNT-wide fact — which instances this account still owns — so it
      // must run whether or not a Bot is selected, and must not be cancelled by the
      // pane reconcile's early return. Running it here, before the pane work starts,
      // keeps it out of `reconcileOnReconnect`'s critical section entirely.
      void directBotsStore.reconcileOwnedInstanceNegative();
      void directBotsStore.reconcileOnReconnect();
      void groupsStore.reconcileOnReconnect();
    }
    everOnline = true;
  }
}

// Instance additions/removals change the account-wide subscription. Each accepted id gets
// an ordered authoritative snapshot before subsequent deltas on the same socket.
watch(
  () => instances.instances.map((instance) => instance.id).join("\0"),
  () => { if (conn.online) sendSubscribe(subscribedInstanceIds()); },
);

onMounted(async () => {
  // The header badge counts open interactions, so its clock must run whether or
  // not the inbox itself is mounted: an expired request has to leave the badge
  // without waiting for an unrelated store write. Refcounted with the inbox's
  // own start/stop pair.
  directBotsStore.startInboxClock();
  migrateAwayFromLegacyTerminalIds();
  // Claim this entry as the home entry BEFORE anything pushes on top of it. A cold
  // start straight into a pane (notification deep link, new tab, PWA restore) must
  // have our home entry below the pane, so ← and the Android back key return home
  // instead of leaving the site. The deep-link query is cleared here too.
  const searchParams = typeof window !== "undefined" && window.location ? new URLSearchParams(window.location.search) : null;
  const qInst = searchParams?.get("instanceId");
  const qAlias = searchParams?.get("sessionAlias");
  await adoptHomeEntry(!!(qInst && qAlias));
  window.addEventListener("keydown", onGlobalKey);
  if (typeof window.matchMedia === "function") {
    desktopMql = window.matchMedia("(min-width: 1024px)");
    isDesktop.value = desktopMql.matches;
    desktopMql.addEventListener("change", onDesktopChange);
  }
  await instances.loadInstances();
  instances.loadSessionsForOnlineInstances();
  disconnect = connectEvents((event) => {
    instances.applyEvent(event);
    chat.applyEvent(event);
    directBotsStore.applyEvent(event);
    groupsStore.applyEvent(event);
    if (event.kind === "control-event") {
      const inner = (event as unknown as { event?: {
        type?: string;
        message?: { conversationId?: string; topicId?: string; dispatchedSession?: { sessionAlias?: string } };
      } }).event;
      const dispatched = inner?.type === "conversation-message" ? inner.message?.dispatchedSession : undefined;
      // Bot-dispatched sessions auto-open as split columns under the visible Bot's
      // layout: refresh that instance's sessions first so the new row resolves, then
      // open (a dismissed session stays closed until reopened from the Bot pane).
      // Aware of Bot columns: a dispatch from a Bot running in any column of the
      // current layout auto-opens there, not just from the selected Bot. Desktop
      // focuses the new column; mobile adds it silently so the page being read or
      // typed on never yanks away (the 1/N badge and a toast say it arrived).
      if (
        dispatched?.sessionAlias
        && inner?.message?.conversationId
        && splitPrimary.value
      ) {
        const layoutKey = primaryKeyFor(splitPrimary.value);
        const columns = splitLayout.layoutsByPrimary[layoutKey]?.columns ?? [];
        const matchesSelection = event.instanceId === directBotsStore.instanceId
          && directBotsStore.isBotSelected
          && directBotsStore.selectedBotId
          && inner.message.conversationId === directBotsStore.activeConversationId
          && inner.message.topicId === directBotsStore.activeTopicId;
        const matchesColumn = columns.some((column) => {
          if (column.target.kind !== "bot" || column.target.instanceId !== event.instanceId) return false;
          const pane = directBotsStore.botPanesByKey[botPaneKeyFor(column.target.instanceId, column.target.botId)];
          return !!pane?.conversationId && pane.conversationId === inner.message!.conversationId;
        });
        if (matchesSelection || matchesColumn) {
          void instances.loadSessions(event.instanceId).catch(() => {});
          const before = splitLayout.layoutsByPrimary[layoutKey]?.columns.length ?? 0;
          const opened = splitLayout.autoOpenDispatchedSession(
            layoutKey,
            event.instanceId,
            dispatched.sessionAlias,
            isDesktop.value ? undefined : { focus: false },
          );
          const after = splitLayout.layoutsByPrimary[layoutKey]?.columns.length ?? 0;
          if (opened && !isDesktop.value && after > before) {
            pushToast("info", "split.dispatched.quietAdded", { alias: dispatched.sessionAlias });
          }
        }
      }
    }
    // If the selected turn completed while the browser was offline, the authoritative
    // snapshot clears its stale live card. Reload persisted history immediately so the
    // completed answer replaces it without requiring a manual page refresh.
    if (
      event.kind === "state-snapshot"
      && event.instanceId === chat.instanceId
      && chat.sessionAlias
      && !event.turns.some((turn) => turn.sessionAlias === chat.sessionAlias)
    ) {
      void chat.loadHistory().catch(() => {});
    }
    tasks.applyEvent(event);
    notices.applyEvent(event);
    terminals.applyEvent(event);
    desktops.applyEvent(event);
    // An offline instance can no longer serve its desktop: close the viewer so
    // the button drops out and the (now unopenable) target is released.
    if (event.kind === "instance-status" && event.online === false && event.instanceId === desktopInstanceId.value) {
      closeDesktop();
    }
  }, onStatus);
  setNotificationClickHandler((instId, alias) => onSelect(instId, alias));
  if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", onSwMessage);
  }
  focusTracker = initTabFocusTracker();
  watch([() => chat.instanceId, () => chat.sessionAlias], ([inst, alias]) => {
    focusTracker?.updateFocus(inst, alias);
  }, { immediate: true });

  // Return to query param session if opened from notification, else prior session
  if (qInst && qAlias) {
    onSelect(qInst, qAlias);
  } else {
    const persistedGroup = loadPersistedGroupSelection();
    if (persistedGroup && instances.byId(persistedGroup.instanceId)) {
      onSelectGroup(persistedGroup.instanceId, persistedGroup.groupId);
    } else {
      const persistedBot = loadPersistedBotSelection();
      if (persistedBot && instances.byId(persistedBot.instanceId)) {
        onSelectBot(persistedBot.instanceId, persistedBot.botId);
      } else {
        const prior = loadPersistedSelection();
        if (prior && instances.byId(prior.instanceId)) {
          onSelect(prior.instanceId, prior.alias);
        }
      }
    }
  }
});

onUnmounted(() => {
  directBotsStore.stopInboxClock();
  focusTracker?.dispose();
  focusTracker = null;
  setNotificationClickHandler(null);
  if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
    navigator.serviceWorker.removeEventListener("message", onSwMessage);
  }
  window.removeEventListener("keydown", onGlobalKey);
  desktopMql?.removeEventListener("change", onDesktopChange);
  disconnect?.();
});
</script>
<template>
  <div class="flex h-dvh flex-col bg-bg text-fg lg:flex-row"
       @touchstart.passive="swipe.onTouchStart"
       @touchend.passive="swipe.onTouchEnd"
       @touchcancel.passive="swipe.onTouchCancel">
    <!-- Inset workbench (desktop): the sidebar sits straight on the L0 canvas and
         everything else — the global bar, the pane and the files panel — is ONE raised
         card inset 8px from the window edges. Below lg the card dissolves back into the
         plain full-bleed column stack, and it drops out of the flow on the mobile home
         list (`max-lg:flex-none`) so the sidebar can own the rest of the screen. -->
    <div data-test="workbench"
         class="flex min-w-0 flex-1 flex-col overflow-hidden lg:my-2 lg:mr-2 lg:rounded-[14px] lg:border lg:border-hairline lg:bg-raised lg:shadow-card"
         :class="[leftCollapsed ? 'lg:ml-2' : '', nothingSelected ? 'max-lg:flex-none' : '']">
    <!-- Global bar: only exists when it carries controls the sidebar cannot show.
         On desktop that means a collapsed sidebar or an open center-tab strip; a
         normal Bot / Group / split page begins at the top of the card. Below lg it
         still appears on the home list and yields to the one mobile session bar. -->
    <!-- pt-[env(safe-area-inset-top)]: in an installed iOS PWA (viewport-fit=cover)
         the content runs under the notch / status bar; extend the bar's surface up
         so its controls sit below the inset instead of behind the notch. env() is 0
         on desktop, so this is a no-op there. -->
    <header v-if="!isDesktop || showGlobalBar" data-test="global-bar" class="sticky top-0 z-30 h-[calc(2.75rem+env(safe-area-inset-top))] shrink-0 items-center justify-between gap-2 bg-surface px-3 pt-[env(safe-area-inset-top)] backdrop-blur-xl lg:h-11 lg:border-b lg:border-hairline lg:bg-transparent lg:px-2.5 lg:pt-0 lg:backdrop-blur-none"
           :class="!isDesktop && mobileSingleBar ? 'hidden lg:flex' : 'flex'">
      <!-- Collapsed sidebar: the same top-left corner that hid it brings it back —
           pressing here and pressing there are the same gesture (原位切换). The old
           full-height 20px grey strip inside the card pushed the whole workbench 20px
           to the right and broke the left edge shared by this bar and the content bar. -->
      <button v-if="leftCollapsed" data-test="expand-left" :aria-label='$t("nav.showSidebar")' :title='$t("nav.showSidebar")'
              class="hidden h-7 w-7 shrink-0 place-items-center rounded-sm text-fg-muted transition-colors hover:bg-fill-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent lg:grid"
              @click="leftCollapsed = false"><PanelLeftOpen :size="15" /></button>
      <!-- The brand lives in the sidebar head on desktop. This copy exists only while
           that head is gone (collapsed sidebar) or below lg (no sidebar head at all), so
           exactly one [data-test="global-brand"] is in the DOM at any time. -->
      <div v-if="!isDesktop || leftCollapsed" data-test="global-brand" class="flex shrink-0 items-center gap-2">
        <BrandLogo />
        <ConnectionBadge />
      </div>
      <div v-if="currentKey" class="hidden min-w-0 flex-1 items-center self-stretch lg:flex">
        <CenterTabStrip :session-key="currentKey" @close="(id) => currentKey && requestCloseTab(currentKey, id)" />
      </div>
      <div class="ml-auto flex items-center gap-1.5">
        <!-- Collapses to the icon + shortcut at the 1024 boundary so the strip keeps room.
             Desktop renders this only while the sidebar is collapsed: the expanded
             sidebar owns the one search control below its brand row. -->
        <button
          v-if="!isDesktop || leftCollapsed"
          data-test="global-search"
          :aria-label='$t("nav.search")'
          class="group flex h-12 lg:h-8 items-center gap-2 rounded-lg px-2.5 text-left transition-colors hover:bg-fill-hover active:bg-surface-2 lg:border lg:border-hairline lg:bg-bg/50 lg:hover:border-hairline-strong lg:hover:bg-fill-hover dark:lg:bg-white/[0.04] lg:active:bg-fill-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent sm:w-64 lg:w-32 xl:w-64"
          @click="paletteOpen = true"
        >
          <Search :size="14" class="shrink-0 text-fg-muted" />
          <span class="hidden flex-1 text-ui text-fg-muted sm:inline lg:hidden xl:inline">{{ $t("nav.searchPlaceholder") }}</span>
          <kbd class="hidden rounded-sm border border-hairline bg-raised/60 px-1 py-0.5 font-mono text-xs text-fg-muted sm:inline">⌘K</kbd>
        </button>
        <!-- UX1 inbox: every open interaction under the account, with a count
             badge. Hidden count when empty — no button affordance without work. -->
        <button
          v-if="isDesktop && currentKey && rightCollapsed"
          data-test="expand-right"
          :aria-label='$t("nav.showPanel")'
          :title='$t("nav.showPanel")'
          class="hidden h-8 w-8 shrink-0 place-items-center rounded-lg text-fg-muted transition-colors hover:bg-fill-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent lg:grid"
          @click="rightCollapsed = false"
        >
          <PanelRightOpen :size="15" />
        </button>
        <button
          v-if="!isDesktop || leftCollapsed"
          data-test="needs-you-button"
          :aria-label="$t('needsYou.title')"
          class="relative grid h-12 w-12 lg:h-8 lg:w-8 shrink-0 place-items-center rounded-lg text-fg-muted transition-colors hover:bg-fill-hover hover:text-fg active:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          @click="inboxOpen = !inboxOpen"
        >
          <Bell :size="15" class="shrink-0" />
          <span v-if="openInteractionCount > 0" data-test="needs-you-count"
                class="absolute right-0.5 top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-accent px-1 text-[10px] font-semibold leading-none text-white">
            {{ openInteractionCount }}
          </span>
        </button>
        <!-- Exactly one of the two placements exists at a time, so each test id stays
             unique: `!isDesktop` here, `isDesktop` in the pane's content-bar slot. -->
        <ConversationActions v-if="!isDesktop"
                             v-bind="conversationActions"
                             @terminal="openTerminalTab"
                             @desktop="toggleDesktopViewer" />
        <!-- Theme + settings moved into the sidebar footer on desktop; they stay here for
             mobile, where the sidebar footer is not reachable. -->
        <button
          data-test="theme-toggle"
          :aria-label='theme.mode === "dark" ? $t("nav.toLight") : $t("nav.toDark")'
          class="grid h-10 w-10 place-items-center rounded-lg text-fg-muted transition-colors hover:bg-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent lg:hidden"
          @click="theme.toggle()"
        >
          <Moon v-if="theme.mode === 'dark'" :size="15" />
          <Sun v-else :size="15" />
        </button>
        <router-link
          to="/settings"
          data-test="settings-link"
          :aria-label='$t("nav.settings")'
          class="grid h-10 w-10 place-items-center rounded-lg text-fg-muted transition-colors hover:bg-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent lg:hidden"
        >
          <Settings :size="15" />
        </router-link>
      </div>
    </header>

    <!-- Mobile session bar: the single-pane bar and every page of a multi-page
         mobile workbench share one component, so a Session page carries the same
         chrome wherever it appears. -->
    <MobileSessionBar v-if="mobileSessionBar"
                        :instance-id="chat.instanceId ?? ''"
                        :session-alias="chat.sessionAlias ?? ''"
                        :branch="files.gitSummary?.branch ?? null"
                        @back="navigateBack"
                        @quick-switch="openQuickSwitch"
                        @more="openSheet('more')" />
    <!-- Connection strip sits directly under the mobile bar (only after the connection
         has been open at least once — see MobileConnStrip). A multi-page workbench
         shows one under each of its own page bars instead, never both. -->
    <MobileConnStrip v-if="mobileSessionBar" />

    <div class="flex flex-1 overflow-hidden">
      <!-- Backdrop closes any open drawer (mobile only). -->
      <div v-if="rightOpen" data-test="drawer-backdrop"
           class="fixed inset-0 z-30 bg-black/30 lg:hidden" @click="navigateBack" />

      <!-- Center: the open pane. -->
      <!-- min-w-0: let this flex child shrink to its share instead of growing to its
           widest content (a tool card's command/diff line), which would otherwise push
           the right panel off-screen. Wide tool content scrolls/wraps within instead. -->
      <!-- ChatPane is a SINGLE always-mounted instance bound to the current session,
           toggled with `v-show` (never `v-if`) — so switching tabs only flips CSS
           display, it never destroys/recreates the component, which is what preserves
           its scroll position and message-list state across a tab switch. `inert`
           additionally disables the occluded conversation for focus/interaction while a
           tab is active. Every OPEN file/diff/terminal tab across ALL sessions gets its
           own always-mounted pane too (so a background session's terminal PTY / a file's
           scroll stay warm); `v-show` reveals only the current session's active tab. A
           pane only ever unmounts when its tab is closed (closeTab) or its session is
           cleared (clearSession). -->
      <div data-test="column" class="relative flex min-w-0 flex-1 flex-col" :class="nothingSelected ? 'max-lg:hidden' : ''">
        <div class="relative min-h-0 flex-1">
          <SplitWorkbench
            v-if="showSplit && splitPrimary"
            :primary="splitPrimary"
            :split-compact-header="true"
            :is-desktop="isDesktop"
            @promote="onSplitPromote"
            @show-files="onShowFiles"
            @navigate-bot="onSelectBot"
            @navigate-group="onSelectGroup"
            @back="navigateBack"
            @quick-switch="openQuickSwitchFor"
            @page-more="openSheet('more')"
          >
            <template #actions>
              <button v-if="isDesktop && currentKey && rightCollapsed && !showGlobalBar && !isBotSelected && !isGroupSelected"
                      data-test="expand-right"
                      :aria-label='$t("nav.showPanel")'
                      :title='$t("nav.showPanel")'
                      class="grid h-7 w-7 shrink-0 place-items-center rounded-lg text-fg-muted transition-colors hover:bg-fill-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                      @click="rightCollapsed = false">
                <PanelRightOpen :size="15" />
              </button>
              <ConversationActions v-if="isDesktop"
                                   v-bind="conversationActions"
                                   @terminal="openTerminalTab"
                                   @desktop="toggleDesktopViewer" />
            </template>
          </SplitWorkbench>
          <!-- The page manager and the add-page picker sit above the workbench: a
               lone mobile page keeps the legacy pane and still needs both. -->
          <MobileSplitSheets v-if="!isDesktop" @promote="onSplitPromote" />
          <DirectBotPane
            v-if="directBotsStore.isBotSelected && !showSplit"
            class="absolute inset-0 z-10"
            @navigate-bot="onSelectBot"
            @navigate-group="onSelectGroup"
            @back="navigateBack"
          >
            <template #actions>
              <ConversationActions v-if="isDesktop"
                                   v-bind="conversationActions"
                                   @terminal="openTerminalTab"
                                   @desktop="toggleDesktopViewer" />
            </template>
          </DirectBotPane>
          <GroupPane v-else-if="groupsStore.isGroupSelected" class="absolute inset-0 z-10" @back="navigateBack">
            <template #actions>
              <ConversationActions v-if="isDesktop"
                                   v-bind="conversationActions"
                                   @terminal="openTerminalTab"
                                   @desktop="toggleDesktopViewer" />
            </template>
          </GroupPane>
          <EmptySessionState v-else-if="nothingSelected" class="absolute inset-0"
                             :sessions="recentSessions" :instances="fabInstances"
                             :total-instances="instances.instances.length"
                             @select="onSelect" @create="createSessionIn" />
          <!-- Split mode owns the conversation surface: its own per-column ChatPane /
               DirectBotPane render the transcript, so the single-pane ChatPane must leave the
               DOM entirely. `v-show` alone keeps it mounted, and two `chat-body` /
               `toggle-terminal` nodes in one document break every strict-mode locator. -->
          <ChatPane class="absolute inset-0"
                    :inert="directBotsStore.isBotSelected || groupsStore.isGroupSelected || (!!currentKey && centerTabs.activeFor(currentKey) !== 'chat')"
                    v-if="!showSplit"
                    v-show="!!currentKey && centerTabs.activeFor(currentKey) === 'chat'"
                    @show-files="onShowFiles">
            <!-- ChatPane stays mounted behind the Bot / Group pane, so this slot must not
                 render a second copy of the actions while those panes own the content bar. -->
            <template #actions>
              <button v-if="isDesktop && currentKey && rightCollapsed && !showGlobalBar && !isBotSelected && !isGroupSelected"
                      data-test="expand-right"
                      :aria-label='$t("nav.showPanel")'
                      :title='$t("nav.showPanel")'
                      class="grid h-7 w-7 shrink-0 place-items-center rounded-lg text-fg-muted transition-colors hover:bg-fill-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                      @click="rightCollapsed = false">
                <PanelRightOpen :size="15" />
              </button>
              <ConversationActions v-if="isDesktop && !isBotSelected && !isGroupSelected"
                                   v-bind="conversationActions"
                                   @terminal="openTerminalTab"
                                   @desktop="toggleDesktopViewer" />
            </template>
          </ChatPane>
          <template v-for="{ key, tab } in centerTabs.allOpenTabs()" :key="key + '|' + tab.id">
            <FileViewer v-if="tab.kind === 'file' || tab.kind === 'diff'" class="absolute inset-0 z-10"
                        v-show="key === currentKey && centerTabs.activeFor(key) === tab.id"
                        :instance-id="keyInstance(key)" :workspace="keyWorkspace(key)"
                        :session-key="key"
                        :path="tab.kind === 'file' ? tab.path : undefined"
                        :diff-path="tab.kind === 'diff' ? tab.path : undefined"
                        :line="tab.kind === 'file' ? tab.targetLine : undefined"
                        :line-rev="tab.kind === 'file' ? tab.targetRev : undefined"
                        @dirty-change="(v) => centerTabs.setDirty(key, tab.id, v)"
                        @close="requestCloseTab(key, tab.id)" />
            <TerminalTab v-else-if="tab.kind === 'terminal'" class="absolute inset-0 z-20"
                         v-show="key === currentKey && centerTabs.activeFor(key) === tab.id"
                         :active="key === currentKey && centerTabs.activeFor(key) === tab.id"
                         :instance-id="keyInstance(key)" :session-alias="keyAlias(key)"
                         @close="requestCloseTab(key, tab.id)" />
          </template>
          <DesktopTab v-if="desktopTabOpen && desktopInstanceId" class="absolute inset-0 z-20"
                      :instance-id="desktopInstanceId"
                      :instance-name="instances.byId(desktopInstanceId)?.name ?? desktopInstanceId"
                      @close="navigateBack" />
        </div>
      </div>

      <!-- Right: tasks. Off-canvas drawer < lg, static column ≥ lg. On desktop its
           width is the user-dragged `rightWidth` (inline style overrides lg:w-[296px],
           which stays as a no-JS fallback); on mobile no inline width is set so the
           fixed `w-72` drawer width applies. -->
      <div v-if="showRightColumn"
           data-test="column" data-drawer="right"
           class="fixed inset-y-0 right-0 z-40 flex w-full shrink-0 transform flex-col overflow-hidden bg-surface shadow-float transition-transform duration-150 ease-ui motion-reduce:transition-none pt-[env(safe-area-inset-top)] lg:relative lg:z-auto lg:w-[296px] lg:max-w-none lg:translate-x-0 lg:transform-none lg:bg-transparent lg:shadow-none lg:pt-0 lg:border-l lg:border-hairline"
           :class="rightOpen ? 'translate-x-0' : 'translate-x-full'"
           :style="isDesktop ? { width: rightWidth + 'px' } : undefined">
        <!-- Resize handle: a thin grab strip on the panel's left edge (desktop only).
             touch-none keeps a touch on it from scrolling; it's hidden < lg anyway.
             Pointer-only enhancement over the no-JS lg:w-[296px] fallback, so it's
             aria-hidden (no keyboard/value semantics to honor); the title gives a
             sighted hover hint. -->
        <div data-test="right-resize" aria-hidden="true" :title='$t("nav.resizePanel")'
             class="absolute inset-y-0 left-0 z-20 hidden w-1.5 cursor-col-resize touch-none select-none transition-colors lg:block"
             :class="rightDragging ? 'bg-accent/50' : 'hover:bg-accent/30'"
             @pointerdown.prevent="rightResize.onPointerDown" />
        <!-- Desktop matches the content bar's 44px so both layers share one bottom edge;
             the mobile drawer keeps its own 36px row. The tabs use the same 2px
             underline as CenterTabStrip, so the left and right halves of the workbench
             speak one language. -->
        <div class="flex h-9 lg:h-11 shrink-0 items-center gap-0.5 border-b border-hairline px-2.5">
          <button data-test="right-tab-files"
                  class="flex h-9 lg:h-full items-center gap-1.5 border-b-2 px-2.5 text-xs transition-colors cursor-pointer"
                  :class="rightTab === 'files' ? 'border-accent text-fg font-semibold' : 'border-transparent text-fg-muted font-medium hover:text-fg'"
                  @click="rightTab = 'files'">
            <FileText :size="13" />{{ $t("nav.files") }}
          </button>
          <button data-test="right-tab-tasks"
                  class="flex h-9 lg:h-full items-center gap-1.5 border-b-2 px-2.5 text-xs transition-colors cursor-pointer"
                  :class="rightTab === 'tasks' ? 'border-accent text-fg font-semibold' : 'border-transparent text-fg-muted font-medium hover:text-fg'"
                  @click="rightTab = 'tasks'">
            <List :size="13" />{{ $t("nav.tasks") }}
          </button>
          <button data-test="close-tasks" :aria-label='$t("nav.hidePanel")' :title='$t("nav.hidePanel")'
                  class="ml-auto grid h-7 w-7 shrink-0 place-items-center rounded-sm text-fg-muted transition-colors hover:bg-fill-hover hover:text-fg [@media(pointer:coarse)]:h-10 [@media(pointer:coarse)]:w-10" @click="closeRightColumn"><X :size="16" /></button>
        </div>
        <div class="min-h-0 flex-1 overflow-hidden">
          <TaskPanel v-if="rightTab === 'tasks'" />
          <FilesPanel v-else :instance-id="chat.instanceId" />
        </div>
      </div>
    </div>
    </div><!-- /workbench -->

    <!-- Left: instances. On desktop this column sits OUTSIDE the workbench card, full
         height on the bare canvas, and `lg:order-first` puts it before the card even
         though it is last in the DOM (it has to be: below lg it must follow the global
         bar, which lives inside the card).
         Below lg it is ONLY the home screen: with nothing selected the tree is the
         full-width main content; once a session / bot / group is open it is hidden and ←
         in the top bar comes back here. One InstanceTree instance, no second copy with
         diverging local state. -->
    <div data-test="column" data-drawer="left"
         class="flex min-h-0 shrink-0 flex-col overflow-hidden bg-surface transition-[width] duration-200 ease-ui motion-reduce:transition-none max-lg:relative max-lg:w-full max-lg:flex-1 lg:static lg:order-first lg:bg-bg [--avatar-ring-default:rgb(var(--c-surface))] lg:[--avatar-ring-default:rgb(var(--c-bg))]"
         :class="[
           leftCollapsed ? 'lg:w-0 lg:min-w-0 lg:overflow-hidden' : 'lg:w-[232px]',
           nothingSelected ? '' : 'max-lg:hidden',
         ]">
      <!-- Desktop sidebar head: the wordmark and the connection dot, then the collapse
           control. Its height matches the global bar so the two rows share one baseline. -->
      <div v-if="!leftCollapsed" class="hidden h-11 shrink-0 items-center gap-1 pl-3 pr-2 lg:flex lg:min-w-[232px]">
        <!-- Desktop only: below lg this head is `hidden`, so the id stays parked on the
             bar's copy and the DOM never carries two of them. -->
        <div :data-test="isDesktop ? 'global-brand' : undefined" class="flex min-w-0 flex-1 items-center gap-1.5">
          <BrandLogo />
          <ConnectionBadge />
        </div>
        <!-- Desktop inbox: the badge belongs beside the brand, where it is always
             visible without stealing width from the session tree. -->
        <button
          v-if="isDesktop"
          data-test="needs-you-button"
          :aria-label="$t('needsYou.title')"
          class="relative grid h-7 w-7 shrink-0 place-items-center rounded-sm text-fg-muted transition-colors hover:bg-fill-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          @click="inboxOpen = !inboxOpen"
        >
          <Bell :size="15" class="shrink-0" />
          <span v-if="openInteractionCount > 0" data-test="needs-you-count"
                class="absolute -right-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-accent px-1 text-[10px] font-semibold leading-none text-white">
            {{ openInteractionCount }}
          </span>
        </button>
        <button data-test="toggle-left" :aria-label='$t("nav.hideSidebar")' :title='$t("nav.hideSidebar")'
                class="grid h-7 w-7 shrink-0 place-items-center rounded-sm text-fg-muted transition-colors hover:bg-fill-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                @click="leftCollapsed = true"><PanelLeftClose :size="15" /></button>
      </div>
      <!-- Search sits directly under the brand, full width: at 232px it reads as the
           sidebar's own command entry instead of a cramped top-bar field. -->
      <div v-if="isDesktop && !leftCollapsed" class="hidden shrink-0 px-2 pb-2 lg:block">
        <button
          data-test="global-search"
          :aria-label='$t("nav.search")'
          class="group flex h-8 w-full items-center gap-2 rounded-lg border border-hairline bg-bg/50 px-2.5 text-left transition-colors hover:border-hairline-strong hover:bg-fill-hover active:bg-fill-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent dark:bg-white/[0.04]"
          @click="paletteOpen = true"
        >
          <Search :size="14" class="shrink-0 text-fg-muted" />
          <span class="min-w-0 flex-1 truncate text-ui text-fg-muted">{{ $t("nav.searchPlaceholder") }}</span>
          <kbd class="shrink-0 rounded-sm border border-hairline bg-raised/60 px-1 py-0.5 font-mono text-xs text-fg-muted">⌘K</kbd>
        </button>
      </div>
      <InstanceTree ref="instanceTree" @select="onSelect" @select-bot="onSelectBot" @select-group="onSelectGroup" @open-desktop="openDesktop" />
      <!-- Sidebar footer (desktop): the theme toggle and the settings link, which
           the global header no longer renders there. -->
      <div data-test="sidebar-footer" class="mt-auto hidden shrink-0 items-center gap-0.5 border-t border-hairline px-2 py-2 lg:flex lg:min-w-[232px]">
        <button
          data-test="sidebar-theme-toggle"
          :aria-label='theme.mode === "dark" ? $t("nav.toLight") : $t("nav.toDark")'
          class="grid h-7 w-7 place-items-center rounded-btn text-fg-muted transition-colors hover:bg-fill-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          @click="theme.toggle()"
        >
          <Moon v-if="theme.mode === 'dark'" :size="15" />
          <Sun v-else :size="15" />
        </button>
        <router-link
          to="/settings"
          data-test="sidebar-settings-link"
          :aria-label='$t("nav.settings")'
          class="grid h-7 w-7 place-items-center rounded-btn text-fg-muted transition-colors hover:bg-fill-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          <Settings :size="15" />
        </router-link>
      </div>
    </div>

    <!-- Mobile home (<lg, nothing selected): the FAB creates a session. One online
         instance creates straight away; several open the instance picker below (last
         used first). Disabled with no online instance. -->
    <button v-if="nothingSelected" type="button" data-test="fab-new-session"
            class="fixed bottom-[calc(1.5rem+env(safe-area-inset-bottom))] right-4 z-30 flex h-12 items-center gap-2 rounded-full bg-accent px-4 text-on-accent shadow-float transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40 lg:hidden"
            :disabled="onlineInstances.length === 0"
            :aria-label='$t("instance.newSession")'
            @click="onFabClick">
      <Plus :size="20" class="shrink-0" />
      <span class="text-sm font-semibold">{{ $t("instance.newSession") }}</span>
    </button>

    <!-- Session ⋯ sheet: everything the mobile bar cannot show. No model entry — the
         model stays on the composer chip. -->
    <MobileSheet v-if="activeSheet === 'more'" :title='$t("common.more")' test-id="mobile-more-sheet" @close="closeSheet">
      <button v-if="mobileSplitPagesButton" type="button" :data-test="mobileSplitPagesButton.testId"
              class="flex min-h-12 w-full items-center gap-3 rounded-lg px-3 text-left text-sm text-fg transition-colors hover:bg-surface-2"
              @click="openSplitSheetFromSheet">
        <Columns2 :size="18" class="shrink-0 text-fg-muted" />
        <span class="min-w-0 flex-1 truncate">{{ mobileSplitPagesButton.label }}</span>
      </button>
      <button type="button" data-test="sheet-open-tabs"
              class="flex min-h-12 w-full items-center gap-3 rounded-lg px-3 text-left text-sm text-fg transition-colors hover:bg-fill-hover"
              @click="openSheet('tabs')">
        <LayoutList :size="18" class="shrink-0 text-fg-muted" />
        <span>{{ $t("mobileBar.openTabs", { n: openTabCount }) }}</span>
      </button>
      <button type="button" data-test="sheet-needs-you"
              class="flex min-h-12 w-full items-center gap-3 rounded-lg px-3 text-left text-sm text-fg transition-colors hover:bg-fill-hover"
              @click="openInboxFromSheet">
        <Bell :size="18" class="shrink-0 text-fg-muted" />
        <span>{{ $t("needsYou.title") }}</span>
        <span v-if="openInteractionCount > 0" data-test="sheet-needs-you-count"
              class="ml-auto grid h-5 min-w-5 place-items-center rounded-full bg-accent px-1.5 text-xs font-semibold text-white">
          {{ openInteractionCount }}
        </span>
      </button>
      <button type="button" data-test="sheet-files"
              class="flex min-h-12 w-full items-center gap-3 rounded-lg px-3 text-left text-sm text-fg transition-colors hover:bg-fill-hover"
              @click="openSheetRight('files')">
        <FileText :size="18" class="shrink-0 text-fg-muted" />
        <span>{{ $t("nav.files") }}</span>
      </button>
      <button type="button" data-test="sheet-tasks"
              class="flex min-h-12 w-full items-center gap-3 rounded-lg px-3 text-left text-sm text-fg transition-colors hover:bg-fill-hover"
              @click="openSheetRight('tasks')">
        <List :size="18" class="shrink-0 text-fg-muted" />
        <span>{{ $t("nav.tasks") }}</span>
      </button>
      <button type="button" data-test="sheet-terminal"
              :disabled="!terminalCapable"
              :title="terminalCapable ? $t('terminal.title') : $t('terminal.unavailable')"
              class="flex min-h-12 w-full items-center gap-3 rounded-lg px-3 text-left text-sm text-fg transition-colors hover:bg-fill-hover disabled:cursor-not-allowed disabled:opacity-40"
              @click="openSheetTerminal">
        <SquareTerminal :size="18" class="shrink-0 text-fg-muted" />
        <span>{{ $t("terminal.title") }}</span>
      </button>
      <button v-if="desktopCapableForSelection" type="button" data-test="sheet-desktop"
              class="flex min-h-12 w-full items-center gap-3 rounded-lg px-3 text-left text-sm text-fg transition-colors hover:bg-fill-hover"
              @click="openSheetDesktop">
        <Monitor :size="18" class="shrink-0 text-fg-muted" />
        <span>{{ $t("desktop.title") }}</span>
      </button>
    </MobileSheet>

    <!-- Open center tabs (the mobile replacement for the desktop tab strip): switch with
         a tap, close with the same guarded path the strip's X uses. -->
    <MobileSheet v-if="activeSheet === 'tabs'" :title='$t("mobileBar.openTabs", { n: openTabCount })' test-id="open-tabs-sheet" @close="closeSheet">
      <div v-for="item in tabSheetItems" :key="item.id" data-test="open-tab-row" :data-tab-id="item.id"
           class="flex min-h-12 items-center rounded-lg pr-1"
           :class="item.active ? 'bg-accent-soft text-accent-text' : 'text-fg'">
        <button type="button" class="flex min-h-12 min-w-0 flex-1 items-center gap-3 rounded-lg px-3 text-left text-sm"
                @click="switchTabFromSheet(item.id)">
          <component :is="item.icon" :size="18" class="shrink-0" />
          <span class="truncate">{{ item.label }}</span>
        </button>
        <button v-if="item.id !== 'chat'" type="button" data-test="open-tab-close"
                :aria-label='$t("center.closeTab")'
                class="grid h-10 w-10 shrink-0 place-items-center rounded-lg text-fg-muted transition-colors hover:bg-fill-hover"
                @click.stop="closeTabFromSheet(item.id)"><X :size="16" /></button>
      </div>
    </MobileSheet>

    <!-- FAB instance picker (multiple online instances). -->
    <MobileSheet v-if="activeSheet === 'fabInstance'" :title='$t("mobileBar.selectInstance")' test-id="fab-instance-sheet" @close="closeSheet">
      <button v-for="inst in fabInstances" :key="inst.id" type="button" data-test="fab-instance-option"
              class="flex min-h-12 w-full items-center gap-3 rounded-lg px-3 text-left text-sm text-fg transition-colors hover:bg-fill-hover"
              @click="createSessionIn(inst.id)">
        <span class="h-1.5 w-1.5 shrink-0 rounded-full bg-run ring-2 ring-run/20" aria-hidden="true" />
        <span class="truncate">{{ inst.name }}</span>
      </button>
    </MobileSheet>

    <!-- Quick switch (mobile, <lg): the conversation page's title opens it. Recent
         conversations + the current instance's Bots and groups in one scrollable
         sheet; picking a row switches and closes. -->
    <QuickSwitchSheet v-if="activeSheet === 'quickSwitch' && quickSwitchInstanceId"
                      :instance-id="quickSwitchInstanceId"
                      @close="closeSheet"
                      @select-session="(id, alias) => { onSelect(id, alias); closeSheet(); }"
                      @select-bot="(id, botId) => { onSelectBot(id, botId); closeSheet(); }"
                      @select-group="(id, groupId) => { onSelectGroup(id, groupId); closeSheet(); }" />

    <NoticeToast />
    <ActionToast />
    <ToastHost />
    <SessionModelBanner />
    <CommandPalette v-if="paletteOpen"
                    @close="paletteOpen = false"
                    @select-session="(id, alias) => { onSelect(id, alias); paletteOpen = false; }" />
    <NeedsYouInbox v-if="inboxOpen"
                   @close="inboxOpen = false"
                   @open-session="openInboxSession"
                   @open-bot="openInboxBot"
                   @open-group="openInboxGroup" />
  </div>
</template>
