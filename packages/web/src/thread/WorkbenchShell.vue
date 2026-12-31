<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, useSlots, watch } from "vue";
import { getActivePinia } from "pinia";
import { ArrowLeft, Blocks, CalendarClock, FolderTree, Inbox, Keyboard, Languages, Monitor, Moon, MoreHorizontal, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, Plus, RefreshCw, Search, ServerCog, Settings, Sun, TerminalSquare, UsersRound, WifiOff, X } from "lucide-vue-next";
import type { ThreadKind } from "@ganglion/xacpx-relay-protocol";
import type { ThreadScope, ThreadEngine } from "./store";
import { scopeKey, useThreadStore } from "./store";
import { useIsMobile } from "../lib/use-dropdown";
import { useAuthStore } from "../stores/auth";
import { useRuntimeStore } from "../stores/runtime";
import { useThemeStore } from "../stores/theme";
import LoginView from "../views/LoginView.vue";
import ThreadPane from "./ThreadPane.vue";
import ThreadSidebar from "./ThreadSidebar.vue";
import ThreadDialog from "./ThreadDialog.vue";
import PluginsPanel from "./PluginsPanel.vue";
import PluginSlot from "./PluginSlot.vue";
import { isSafeLocation } from "../lib/safe-session";
import { PluginUIHost, PLUGIN_UI_HOST_KEY, ensureSharedPluginUIHost, type WorkbenchState } from "./plugin-ui";
import { applyHostMetadata } from "./host-metadata";
import ThreadTerminal from "./ThreadTerminal.vue";
import ThreadDesktop from "./ThreadDesktop.vue";
import ReviewTabBody from "./right-sidebar/tabs/ReviewTabBody.vue";
import SideChatTabBody from "./right-sidebar/tabs/SideChatTabBody.vue";
import TeamMemberStatusIcon from "./right-sidebar/TeamMemberStatusIcon.vue";
import BotAvatar from "../components/BotAvatar.vue";
import TeamPartnerPicker from "./right-sidebar/tabs/TeamPartnerPicker.vue";
import TeamMemberDetachDialog from "./right-sidebar/tabs/TeamMemberDetachDialog.vue";
import TeamMemberRoleDialog from "./right-sidebar/tabs/TeamMemberRoleDialog.vue";
import NewWorkerPanel from "./right-sidebar/tabs/NewWorkerPanel.vue";
import TeamPresetPanel from "./right-sidebar/tabs/TeamPresetPanel.vue";
import SaveTeamTemplatePanel from "./right-sidebar/tabs/SaveTeamTemplatePanel.vue";
import {
  RightSidebarShell,
  EMPTY_SCOPE_KEY,
  activateRightSidebarTab,
  addOrFocusSingletonTab,
  addRightSidebarTab,
  closeAllRightSidebarTabs,
  closeOtherRightSidebarTabs,
  clampRightSidebarWidth,
  closeRightSidebarTab,
  deleteRightSidebarSession,
  getTabKind,
  listAllTabKinds,
  rightSidebarBodyFor,
  patchRightSidebarTabState,
  reorderRightSidebarTabs,
  rightSidebarSession,
  rightSidebarViewport,
  setRightSidebarAccount,
  setRightSidebarMaximized,
  setRightSidebarOpen,
  setRightSidebarTabTitle,
  setRightSidebarViewport,
  setRightSidebarWidth,
  type RightSidebarTabKind,
  type RightSidebarTabState,
  addOrFocusTeamMemberTab,
  type TeamMemberTabInfo,
} from "./right-sidebar";
import {
  attachTeamMember,
  deriveTeam,
  detachTeamMember,
  dispatchMemberScope,
  listTeamMembers,
  memberScope as scopeForTeamMember,
  memberScopeKeyOf,
  teamMemberInstanceId,
  type TeamDispatch,
  type TeamMember,
  type TeamMemberState,
} from "./team-client";
import { attachRoleSnapshotForMember, teamRoleErrorText } from "./team-role-templates";
import {
  isTeamMultiMachine,
  machineDisplayName,
  teamMachineChoice,
} from "./team-remote";
import { avatarForThread as teamAvatarForThread } from "../lib/bot-avatar-state";
import CenterTabStrip from "../components/CenterTabStrip.vue";
import WindowTabStrip, { type WindowTabItem } from "../components/WindowTabStrip.vue";
import FileViewer from "../components/FileViewer.vue";
import { basename } from "../lib/file-icons";
import { deleteFilesPanelState } from "../lib/files-panel-state";
import {
  closeUnwatchedThreadTerminals,
  releaseTerminalHandle,
  type TerminalCleanupResult,
  type TerminalCloseHandle,
  type TerminalReleaseResult,
} from "../lib/terminal-admin-api";
import {
  readWindowTabs,
  windowTabButtonId,
  windowTabPanelId,
  writeWindowTabs,
  type PersistedWindowTab,
} from "../lib/window-tabs";
import {
  CENTER_TAB_DROP_END,
  centerActiveFor,
  centerSessionKey,
  centerTabDirty,
  centerTabRevision,
  centerTabsFor,
  clearAllCenterTabs,
  clearCenterDraft,
  clearCenterSession,
  closeCenterTab,
  openCenterDiff,
  openCenterFile,
  removeCenterPaths,
  renameCenterPath,
  reorderCenterTab,
  setCenterActive,
  setCenterTabDirty,
  type CenterTabDisplay,
} from "../lib/center-tabs";
import { confirm } from "../lib/use-confirm";
import { buildWorkbenchPaletteCommands } from "../lib/workbench-palette-commands";
import { i18n } from "../i18n";
import { resolveThreadLocale, threadText, type ThreadLocale } from "./text";
import { createXacpxClient } from "../sdk/xacpx-client";
import { applyPwaUpdate, pwaUpdateReady } from "../lib/pwa-update";
import { loadDesktopEntry, desktopEntryVisible } from "../lib/desktop-stream-capability";
import { isPluginCapabilityEnabled, PLUGIN_ID, type PluginRegistrySnapshot } from "./plugin-gate";
import type { DesktopEntryDecision } from "../lib/desktop-entry";
import ConnectionBadge from "../components/ConnectionBadge.vue";
import MobileConnStrip from "../components/MobileConnStrip.vue";
import RemoteControlNotice from "../components/RemoteControlNotice.vue";
import EmptySessionState from "../components/EmptySessionState.vue";
import ToastHost from "../components/ToastHost.vue";
import MobileSessionBar from "../components/MobileSessionBar.vue";
import type { MobileWorkbenchAction } from "../components/MobileSessionDetailsSheet.vue";
import type { AvatarMember } from "../components/GroupAvatarStack.vue";
import { avatarForThread, resolveThreadBotIdentity, threadAvatarMembers } from "../lib/bot-avatar-state";
import MobileSheet from "../components/MobileSheet.vue";
import MobilePanePager from "../components/MobilePanePager.vue";
import QuickSwitchSheet from "../components/QuickSwitchSheet.vue";
import MobileSplitSheets from "../components/MobileSplitSheets.vue";
import CommandPalette from "../components/CommandPalette.vue";
import ShortcutCheatSheetDialog from "../components/ShortcutCheatSheetDialog.vue";
import NeedsYouInbox from "../components/NeedsYouInbox.vue";
import ScheduledTasksPanel from "../components/ScheduledTasksPanel.vue";
import ManageInstanceDialog from "../components/ManageInstanceDialog.vue";
import { useConnectionState } from "../components/connection-state";
import { useNeedsYou } from "../components/needs-you";
import { adoptHomeEntry, backInFlight, modalLayers, navigateBack, pushModal, useMobileBack } from "../lib/mobile-back";

type CreateKind = ThreadKind;
type ToolKind = "terminal" | "desktop";

const props = withDefaults(defineProps<{
  store?: ThreadEngine;
  initialPanes?: ThreadScope[];
  autoLoad?: boolean;
  /** Render the login gate and refresh the session before the workbench. */
  authenticate?: boolean;
  /** Optional relay access token forwarded to the RPC transport. */
  authToken?: string;
  /** Locale override; otherwise the stored app locale is used. */
  locale?: ThreadLocale | string;
  /** Host-level safe mode; the URL also enables it when this is omitted. */
  safeMode?: boolean;
}>(), { autoLoad: true, safeMode: false });

const emit = defineEmits<{
  "active-scope": [scope: ThreadScope | null];
  "locale-change": [locale: ThreadLocale];
}>();

const store: ThreadEngine = props.store ?? useThreadStore();
const panes = ref<ThreadScope[]>(props.initialPanes ? [...props.initialPanes] : []);
const auth = props.authenticate ? useAuthStore() : null;
const runtime = props.authenticate ? useRuntimeStore() : null;
const authReady = ref(!props.authenticate);
const activeLocale = ref<ThreadLocale>(resolveThreadLocale(props.locale));
function syncGlobalLocale(next: ThreadLocale): void {
  i18n.global.locale.value = next === "zh" ? "zh-CN" : "en";
  if (typeof document !== "undefined") document.documentElement.lang = next;
}
syncGlobalLocale(activeLocale.value);
// Standalone component mounts in tests may run without Pinia; the real app
// always has an active Pinia and resolves the shared theme store.
const theme = getActivePinia() ? useThemeStore() : null;
const dark = ref(theme ? theme.mode === "dark" : (typeof document === "undefined" ? true : document.documentElement.classList.contains("dark")));
if (theme) {
  watch(() => theme.mode, (mode) => { dark.value = mode === "dark"; }, { immediate: true });
}
const t = (key: Parameters<typeof threadText>[0]) => threadText(key, activeLocale.value);
const pwaUpdateLabel = computed(() => activeLocale.value === "zh"
  ? "有新版本，点击刷新"
  : "New version available — refresh");

const authGate = computed(() => Boolean(
  props.authenticate
  && (!authReady.value || !auth?.account || store.data.authRequired),
));
const canManageInstances = computed(() => Boolean(
  runtime?.config.hostMode === "relay" && runtime.config.capabilities.pairing,
));
/** Host-level safe mode or the URL rescue path; set before any watcher/probe
 *  runs so rescue/safe mode never loads plugin assets. */
const safeMode = props.safeMode || (typeof window !== "undefined" && isSafeLocation(
  window.location.pathname,
  new URLSearchParams(window.location.search).get("safe"),
));

function applyTheme(next: boolean): void {
  dark.value = next;
  if (typeof document === "undefined") return;
  document.documentElement.classList.toggle("dark", next);
  document.documentElement.style.colorScheme = next ? "dark" : "light";
  try { localStorage.setItem("relay-theme", next ? "dark" : "light"); } catch { /* blocked storage */ }
  document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => {
    meta.setAttribute("content", next ? "#0E0F12" : "#FAFAFB");
  });
}

function toggleTheme(): void {
  if (theme) {
    theme.toggle();
    return;
  }
  applyTheme(!dark.value);
}

function toggleLocale(): void {
  const next: ThreadLocale = activeLocale.value === "zh" ? "en" : "zh";
  activeLocale.value = next;
  syncGlobalLocale(next);
  try { localStorage.setItem("relay-locale", next); } catch { /* blocked storage */ }
  emit("locale-change", next);
}

watch(() => props.locale, (value) => {
  if (value) {
    activeLocale.value = resolveThreadLocale(value);
    syncGlobalLocale(activeLocale.value);
  }
});
watch(() => props.authToken, (token) => store.setAuthToken(token), { immediate: true });
function recentNamespaceForAccount(): string | null {
  if (!props.authenticate) return "local";
  if (!auth?.account) return null;
  return runtime?.config.hostMode === "relay" ? `relay:${auth.account.username}` : "local";
}
watch([() => auth?.account, () => runtime?.config.hostMode], () => {
  store.setRecentNamespace(recentNamespaceForAccount());
}, { immediate: true });
watch(() => auth?.account, (account) => {
  if (account) store.data.authRequired = false;
  if (props.authenticate) authReady.value = true;
});
watch(() => auth?.account?.username, () => clearAllCenterTabs());
watch(() => store.recentNamespace(), () => {
  clearAllCenterTabs();
});

onMounted(async () => {
  if (!auth || !runtime) return;
  try {
    const config = await runtime.ensure();
    applyHostMetadata(config.hostMode);
    await auth.fetchMe();
  } catch {
    // A failed probe must leave the login form available, not a blank shell.
  } finally {
    authReady.value = true;
  }
});
onMounted(() => {
  // The store owns pane/list resync; PluginUIHost only remounts surfaces when its
  // loaded Web-plugin signatures actually change.
  if (!safeMode && !authGate.value) void pluginHost.refresh();
  unsubscribePlugins = pluginHost.subscribe(() => {});
  unsubscribeReconnect = store.onReconnect(() => { void pluginHost.refresh(); });
  openDeepLink();
});
watch(authGate, (locked) => {
  if (locked) void pluginHost.sync([]);
  else {
    openDeepLink();
    if (!safeMode) void pluginHost.refresh();
  }
});
const isMobile = useIsMobile();
const focused = ref(0);
const sidebarCollapsed = ref(false);
const mobileSidebarOpen = ref(false);
const mobileActionsOpen = ref(false);
const mobileDetailsOpen = ref(false);
const shellRoot = ref<HTMLElement | null>(null);
const detailsDrawer = ref<"sessions" | "files" | ToolKind | null>(null);
const detailsDrawerOpen = computed(() => {
  switch (detailsDrawer.value) {
    case "sessions": return mobileSidebarOpen.value;
    case "files": return filesOpen.value;
    case "terminal": case "desktop": return tool.value === detailsDrawer.value;
    default: return false;
  }
});
const pluginsOpen = ref(false);
const filesOpen = ref(false);
const tool = ref<ToolKind | null>(null);
const dragFrom = ref<number | null>(null);
const dialogOpen = ref(false);
const dialogKind = ref<CreateKind>("session");
const defaultCreateKind = computed(() => pluginHost.creatableKinds.value[0]?.kind ?? null);
const dialogInstanceId = ref("");
const connection = useConnectionState(store);
const inbox = useNeedsYou(store);
const paletteOpen = ref(false);
const paletteRef = ref<{ yieldFocus: () => void } | null>(null);
/** Who opened the palette, so closing can hand focus back to the real invoker. */
const paletteOpener = ref<HTMLElement | null>(null);
function rememberPaletteOpener(): void {
  paletteOpener.value = document.activeElement instanceof HTMLElement ? document.activeElement : null;
}
/** Every path that shows the palette records the invoker first. */
function openPalette(): void {
  rememberPaletteOpener();
  paletteOpen.value = true;
}
const shortcutsOpen = ref(false);
const isApplePlatform = computed(() => {
  if (typeof navigator === "undefined") return false;
  return /mac|iphone|ipad|ipod/i.test(`${navigator.platform ?? ""} ${navigator.userAgent ?? ""}`);
});
/** Opening a surface from the palette hands the focus to that surface:
 *  the palette's close must not bounce focus back to its opener over the
 *  new panel's own auto-focus (dialogs, drawers). The flag is consumed by
 *  the next closePalette call; a plain open/close cycle never sets it. */
const paletteYieldFocus = ref(false);
function runPaletteSurface(action: () => void): void {
  paletteYieldFocus.value = true;
  closePalette();
  action();
}
/** Desktop sidebar toggle matches the topbar's PanelLeft buttons; on the
 *  mobile surface the same command opens/closes the sidebar drawer. */
function togglePaletteSidebar(): void {
  if (isMobile.value) mobileSidebarOpen.value = !mobileSidebarOpen.value;
  else sidebarCollapsed.value = !sidebarCollapsed.value;
}
const paletteBuiltinCommands = computed(() => buildWorkbenchPaletteCommands(
  {
    locale: activeLocale.value,
    canCreateThread: Boolean(defaultCreateKind.value) || store.data.remoteInstances.length > 0,
    inboxCount: inboxCount.value,
    pluginsOpen: pluginsOpen.value,
    sidebarCollapsed: sidebarCollapsed.value,
    mobileSidebarOpen: mobileSidebarOpen.value,
    isMobile: isMobile.value,
    dark: dark.value,
    isApplePlatform: isApplePlatform.value,
  },
  {
    closePalette,
    openSurface: runPaletteSurface,
    openCreateThread: () => openCreate(),
    openScheduledTasks: () => { tasksOpen.value = true; },
    openInbox: () => { inboxOpen.value = true; },
    togglePlugins: () => { pluginsOpen.value = !pluginsOpen.value; },
    toggleSidebar: togglePaletteSidebar,
    toggleTheme,
    toggleLocale,
    openShortcuts: () => { shortcutsOpen.value = true; },
  },
));
const inboxOpen = ref(false);
const tasksOpen = ref(false);
/** The topbar's ··· menu: every tool that is not needed right now lives here. */
const moreOpen = ref(false);
/** Set only when an action replaced the menu with a surface: the menu must leave
 *  the DOM in the same tick then, or its items would briefly duplicate the
 *  topbar pill/testid that the action just revealed. */
const moreInstant = ref(false);
const moreWrap = ref<HTMLElement | null>(null);
const moreToggle = ref<HTMLButtonElement | null>(null);
const moreMenu = ref<HTMLElement | null>(null);
/** New chrome copy is inline (the thread catalog is frozen): one helper keeps
 *  every new label bilingual without a second source of truth. */
const ui = (zh: string, en: string): string => (activeLocale.value === "zh" ? zh : en);
const commandShortcut = computed(() => (isApplePlatform.value ? "⌘K" : "Ctrl+K"));
const helpShortcut = computed(() => (isApplePlatform.value ? "⌘/" : "Ctrl+/"));
const commandTitle = computed(() => `${ui("搜索与快速跳转", "Search and quick jump")} (${commandShortcut.value})`);
const moreTitle = computed(() => ui("更多工具与偏好", "More tools & preferences"));
const inboxTitle = computed(() => ui("待你处理", "Needs you"));
const inboxCount = computed(() => inbox.entries.value.length);
/** "Needs you" only earns a topbar slot while it has something to say. */
const inboxPinned = computed(() => inboxCount.value > 0 || inboxOpen.value);
const manageInstanceId = ref<string | null>(null);
const manageInitialTab = ref<"general" | "workspaces">("general");
const quickSwitchOpen = ref(false);
const panePagesOpen = ref(false);
const sidebarInstant = ref(false);
const sidebarRef = ref<{ refresh: () => Promise<void> } | null>(null);
let touchStartX = 0;
let touchStartY = 0;

const activeScope = computed(() => panes.value[focused.value] ?? null);
/** Mobile terminal drawer: scopes that have had a terminal in this drawer
 *  session, in first-open order. Leaving the drawer unmounts and releases
 *  every instance; desktop uses the per-conversation sidebar instead. */
const terminalScopes = ref<ThreadScope[]>([]);
/** Select a terminal tab's conversation. Reuses the pane opener, so an
 *  already-open pane is only focused (the tab just swaps `v-show`); a scope
 *  with no pane yet is added by that same opener — no second terminal is
 *  created either way. */
function focusScope(scope: ThreadScope): void {
  openScope(scope);
}
function closeTerminalTab(scope: ThreadScope): void {
  const wasActive = activeScope.value !== null && scopeKey(activeScope.value) === scopeKey(scope);
  terminalScopes.value = terminalScopes.value.filter((item) => scopeKey(item) !== scopeKey(scope));
  // Closing the tab on screen must not strand the drawer with nothing
  // visible: fall through to the first remaining tab (already mounted, so
  // this only swaps `v-show` — no reopen). Nothing left: stay put.
  if (wasActive && terminalScopes.value[0]) focusScope(terminalScopes.value[0]);
}
/** Right sidebar: every conversation owns its tabs and open state in the
 *  per-conversation store, terminals included. Desktop live terminal instances
 *  are mounted lazily into a persistent slot in the shell and kept alive
 *  across conversation switches until their own tab is explicitly closed. */
interface LiveTerminal {
  tabId: string;
  ownerKey: string;
  scope: ThreadScope;
}
const liveTerminals = ref<LiveTerminal[]>([]);
interface MainSwap {
  leadScope: ThreadScope;
  memberScope: ThreadScope;
  member: TeamMember;
  tabTitle: string;
  tabState: Record<string, unknown>;
  tabIndex: number;
}
const mainSwap = ref<MainSwap | null>(null);
const rsbKey = computed(() => (mainSwap.value ? scopeKey(mainSwap.value.leadScope) : (activeScope.value ? scopeKey(activeScope.value) : EMPTY_SCOPE_KEY)));
const rsbSession = computed(() => rightSidebarSession(rsbKey.value));
const scopeTabs = computed(() => rsbSession.value.tabs);
/** The sidebar's persisted tabs and live terminals belong to the signed-in
 *  account: follow the same namespace the rest of the workbench switches on.
 *  A real switch drops the outgoing memory tabs and the live terminal pool. */
setRightSidebarAccount(store.recentNamespace());
watch(() => store.recentNamespace(), (namespace) => {
  setRightSidebarAccount(namespace);
  rsbTabOwners.clear();
  terminalScopes.value = [];
  liveTerminals.value = [];
});
watch(isMobile, (mobile) => {
  if (mobile) liveTerminals.value = [];
}, { immediate: true });
const rsbTabs = computed<RightSidebarTabState[]>(() => scopeTabs.value);
/** Which conversation each rendered tab belongs to, so a tab's final flush
 *  still lands in its own scope after the shell has moved to another one. */
const rsbTabOwners = new Map<string, string>();
watch(
  () => [rsbKey.value, ...rsbTabs.value.map((tab) => tab.id)] as const,
  ([key, ...ids]) => {
    for (const id of ids) rsbTabOwners.set(id, key);
  },
  { immediate: true },
);

/* -------------------------------------------------------------------------
 * Desktop window tabs. The window set is the topbar's open conversations;
 * the centre `panes` array remains the explicit split layout. Ordinary opens
 * add/focus a window without tiling another pane beside the active one.
 * ---------------------------------------------------------------------- */
interface LiveTerminalHandle {
  terminate?: () => Promise<TerminalReleaseResult | void> | TerminalReleaseResult | void;
  acknowledgeRelease?: (handle: TerminalCloseHandle) => void;
}
const liveTerminalRefs = new Map<string, LiveTerminalHandle>();
const windowTabStripRef = ref<unknown>(null);
const windowTabs = ref<PersistedWindowTab[]>([]);
const activeWindowKey = ref<string | null>(null);
const windowInitialSeed = props.initialPanes ? uniqueScopes(props.initialPanes) : null;
let windowSeededFromProps = false;

function uniqueScopes(scopes: readonly ThreadScope[]): ThreadScope[] {
  const seen = new Set<string>();
  const out: ThreadScope[] = [];
  for (const scope of scopes) {
    const key = scopeKey(scope);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ instanceId: scope.instanceId, threadId: scope.threadId });
  }
  return out;
}

function liveTerminalRefKey(entry: Pick<LiveTerminal, "ownerKey" | "tabId">): string {
  return `${entry.ownerKey}\u0000${entry.tabId}`;
}

function setLiveTerminalRef(entry: LiveTerminal, instance: unknown): void {
  const key = liveTerminalRefKey(entry);
  const handle = instance as LiveTerminalHandle | null;
  if (handle && typeof handle.terminate === "function") liveTerminalRefs.set(key, handle);
  else liveTerminalRefs.delete(key);
}

function loadWindowsForNamespace(namespace: string | null, initial: boolean): void {
  if (isMobile.value) {
    windowTabs.value = [];
    activeWindowKey.value = null;
    return;
  }
  if (initial && windowInitialSeed && !windowSeededFromProps) {
    windowSeededFromProps = true;
    windowTabs.value = windowInitialSeed;
    const current = panes.value[focused.value] ?? panes.value[0] ?? windowInitialSeed[0];
    activeWindowKey.value = current ? scopeKey(current) : null;
    return;
  }
  const stored = readWindowTabs(namespace);
  windowTabs.value = stored.tabs.map((scope) => ({ ...scope }));
  activeWindowKey.value = stored.activeKey;
  const active = stored.tabs.find((scope) => scopeKey(scope) === stored.activeKey);
  const activeScope: ThreadScope | undefined = active
    ? { instanceId: active.instanceId, threadId: active.activeTopicId ?? active.threadId }
    : undefined;
  panes.value = activeScope ? [activeScope] : [];
  focused.value = 0;
}

function persistWindowTabs(): void {
  if (isMobile.value) return;
  writeWindowTabs(store.recentNamespace(), windowTabs.value, activeWindowKey.value);
}

/** Only the rendered active panel owns an id, so inactive tabs never point
 *  aria-controls at a DOM node that does not exist. */
function windowPanelIdFor(key: string): string | undefined {
  return key === activeWindowKey.value ? windowTabPanelId(key) : undefined;
}

function focusCameFromWindowStrip(): boolean {
  const root = shellRoot.value?.querySelector<HTMLElement>('[data-test="workbench-window-tabs"]');
  const active = typeof document === "undefined" ? null : document.activeElement;
  return Boolean(root && active instanceof Node && (active === root || root.contains(active)));
}

/** Called by the Shell only after an explicit close actually removed its
 *  target; cancel / failed release / background removal never call this. */
function focusWindowStripAfterRemoval(): void {
  const strip = windowTabStripRef.value as {
    focusTab?: (key?: string | null) => boolean;
  } | null;
  strip?.focusTab?.(activeWindowKey.value);
}

function findWindowScope(key: string): PersistedWindowTab | undefined {
  return windowTabs.value.find((scope) => scopeKey(scope) === key);
}

function windowThreadFor(scope: ThreadScope) {
  return store.pane(scope)?.thread
    ?? store.threadsFor(scope.instanceId).find((thread) => thread.id === scope.threadId);
}

function windowWorkspaceFor(scope: ThreadScope, thread: ReturnType<typeof windowThreadFor>): string {
  const workspaceId = thread?.workspaceId;
  if (!workspaceId) return "";
  const executionInstanceId = thread?.executionInstanceId ?? scope.instanceId;
  return store.workspacesForInstance(scope.instanceId, executionInstanceId)
    .find((workspace) => workspace.id === workspaceId)?.name ?? workspaceId;
}

const windowTabItems = computed<WindowTabItem[]>(() => {
  void centerTabRevision();
  return windowTabs.value.map((tab) => {
    const key = scopeKey(tab);
    const rootScope: ThreadScope = { instanceId: tab.instanceId, threadId: tab.rootThreadId ?? tab.threadId };
    const rootThread = windowThreadFor(rootScope);
    const activeScope: ThreadScope = { instanceId: tab.instanceId, threadId: tab.activeTopicId ?? tab.threadId };
    const activeThread = tab.activeTopicId ? (store.threadById?.(tab.instanceId, tab.activeTopicId) ?? windowThreadFor(activeScope)) : rootThread;
    const thread = activeThread ?? rootThread;
    const kind = thread?.kind === "direct" || thread?.kind === "group" || thread?.kind === "topic"
      ? thread.kind
      : "session";
    const instance = store.instanceNameFor(tab.instanceId) || tab.instanceId;
    // Tab identity is always the Bot (TOPIC-001 1.1): the Bot name leads and
    // the current topic rides as a muted subtitle that yields first.
    const botTitle = rootThread?.title?.trim() || thread?.title?.trim() || tab.threadId;
    const untitled = (thread?.policy as { autoTitle?: { pending?: unknown; untitled?: unknown } } | undefined)?.autoTitle;
    const ownTitle = thread?.title?.trim();
    const topicSubtitle = kind === "topic" && thread !== rootThread
      ? (untitled?.pending === true || untitled?.untitled === true ? t("topicsUntitled") : ownTitle)
      : undefined;
    const title = botTitle;
    const workspace = windowWorkspaceFor(tab.instanceId ? activeScope : activeScope, thread);
    const hint = [title, ...(topicSubtitle ? [t("topicsTabTopicSuffix").replace("{name}", topicSubtitle)] : []), instance, workspace].filter(Boolean).join(" · ");
    const activity = paneActivity(activeScope);
    const dirty = centerTabsFor(centerSessionKey(activeScope.instanceId, activeScope.threadId))
      .some((entry) => entry.kind === "file" && entry.dirty === true);
    const avatarThread = thread?.kind === "topic" && rootThread ? rootThread : thread;
    const avatar = avatarThread ? avatarForThread(avatarThread, store.pane(activeScope)?.events ?? []) : undefined;
    return {
      key,
      title,
      kind,
      hint,
      ...(topicSubtitle ? { subtitle: topicSubtitle } : {}),
      ...(avatar ? { avatar } : {}),
      ...(dirty ? { dirty: true } : {}),
      ...(activity === "idle" ? {} : { activity }),
    };
  });
});

function centerPaneOnScope(input: ThreadScope): void {
  const scope: ThreadScope = { instanceId: input.instanceId, threadId: input.threadId };
  const existing = panes.value.findIndex((candidate) => sameScope(candidate, scope));
  if (existing >= 0) {
    focused.value = existing;
    return;
  }
  if (panes.value.length === 0) {
    panes.value = [{ ...scope }];
    focused.value = 0;
    return;
  }
  const index = Math.max(0, Math.min(focused.value, panes.value.length - 1));
  const next = [...panes.value];
  next[index] = { ...scope };
  panes.value = next;
  focused.value = index;
}

/** Root Bot thread id for a scope: the thread itself, its parent, or the
 *  tab's recorded root. Used to keep one Bot tab per Bot (TOPIC-008). */
function rootThreadIdFor(scope: ThreadScope, tab?: PersistedWindowTab): string {
  if (tab?.rootThreadId) return tab.rootThreadId;
  const thread = store.threadById?.(scope.instanceId, scope.threadId) ?? windowThreadFor(scope);
  if (!thread) return scope.threadId;
  if (thread.kind === "topic" && thread.parentThreadId) return thread.parentThreadId;
  return thread.id;
}

/** In-place topic switch inside one Bot tab (TOPIC-001 §1): the tab keeps
 *  its slot, order and identity; only its scope (and activeTopicId memory)
 *  moves. Mobile has no window tabs, so this degrades to the same pane
 *  replacement openScope already performs there. */
function switchTopicInTab(tabKeyValue: string | null, targetThreadId: string, instanceId?: string): boolean {
  const inst = instanceId ?? (tabKeyValue ? findWindowScope(tabKeyValue)?.instanceId : undefined) ?? panes.value[focused.value]?.instanceId;
  if (!inst || !targetThreadId) return false;
  if (isMobile.value) {
    openScope({ instanceId: inst, threadId: targetThreadId });
    return true;
  }
  const key = tabKeyValue ?? activeWindowKey.value;
  const index = key ? windowTabs.value.findIndex((candidate) => scopeKey(candidate) === key) : -1;
  if (index < 0) {
    openScope({ instanceId: inst, threadId: targetThreadId });
    return false;
  }
  const tab = windowTabs.value[index]!;
  const rootThreadId = tab.rootThreadId ?? rootThreadIdFor(tab, tab);
  const targetThread = store.threadById?.(inst, targetThreadId);
  // A target that is not the root is a topic by construction here (the tab
  // only ever switches between its root and that root's topics), even when
  // the topic thread itself has not loaded yet.
  const activeTopicId = targetThreadId !== rootThreadId ? targetThreadId : undefined;
  const nextTabs = [...windowTabs.value];
  nextTabs[index] = {
    instanceId: inst,
    threadId: rootThreadId,
    rootThreadId,
    ...(activeTopicId ? { activeTopicId } : {}),
  };
  windowTabs.value = nextTabs;
  const nextKey = scopeKey(nextTabs[index]!);
  activeWindowKey.value = nextKey;
  centerPaneOnScope({
    instanceId: inst,
    threadId: targetThreadId,
  });
  persistWindowTabs();
  store.rememberRecentThread({ instanceId: inst, threadId: activeTopicId ?? rootThreadId });
  return true;
}

/** TopicSwitcher entry points (TOPIC-008): default opens switch in place
 *  inside the tab that owns the Bot; the explicit new-tab action is the
 *  only path that mints a window tab. */
function onTopicOpenInPlace(scope: ThreadScope): void {
  const switched = switchTopicInTab(activeWindowKey.value, scope.threadId, scope.instanceId);
  if (!switched) openScope(scope);
}
function onTopicOpenNewTab(scope: ThreadScope): void {
  if (isMobile.value) { openScope(scope); return; }
  const next = { instanceId: scope.instanceId, threadId: scope.threadId };
  const key = scopeKey(next);
  if (windowTabs.value.some((candidate) => scopeKey(candidate) === key)) {
    activateWindowTab(key);
    return;
  }
  const rootThreadId = rootThreadIdFor(next);
  windowTabs.value = [...windowTabs.value, {
    ...next,
    threadId: rootThreadId,
    rootThreadId,
    ...(rootThreadId !== next.threadId ? { activeTopicId: next.threadId } : {}),
  }];
  activeWindowKey.value = key;
  centerPaneOnScope(next);
  persistWindowTabs();
  store.rememberRecentThread(next);
}
function onTopicCreatedUntitled(scope: ThreadScope): void {
  // The one sanctioned auto-focus path (TOPIC-001 2.2): land in the Composer
  // of the freshly switched-in empty topic. Deferred to nextTick so the new
  // pane has mounted; scoped to the active panel only.
  void nextTick(() => {
    // The switched-in pane mounts after this tick; poll briefly for its
    // composer instead of assuming a single frame is enough.
    let attempts = 0;
    const tryFocus = (): void => {
      const panel = shellRoot.value?.querySelector<HTMLElement>('[data-test="thread-pane"]');
      const composer = panel?.querySelector<HTMLTextAreaElement>('[data-test="thread-composer-text"]');
      if (composer && !composer.disabled && composer.isConnected) {
        composer.focus({ preventScroll: true });
        return;
      }
      if (attempts++ < 20) setTimeout(tryFocus, 50);
    };
    tryFocus();
  });
  void scope;
}
function onTopicArchivedCurrent(scope: ThreadScope): void {
  onTopicOpenInPlace(scope);
}

function openDesktopWindow(scope: ThreadScope, expectedAccountEpoch?: number): void {
  const next = { instanceId: scope.instanceId, threadId: scope.threadId };
  const key = scopeKey(next);
  // A topic opened without an explicit tab choice joins its Bot's existing
  // tab in place instead of minting a second tab for the same Bot.
  const thread = store.threadById?.(scope.instanceId, scope.threadId) ?? windowThreadFor(scope);
  if (thread?.kind === "topic" && thread.parentThreadId) {
    const rootKey = scopeKey({ instanceId: scope.instanceId, threadId: thread.parentThreadId });
    const rootTab = windowTabs.value.find((candidate) => scopeKey(candidate) === rootKey || candidate.rootThreadId === thread.parentThreadId);
    if (rootTab && switchTopicInTab(scopeKey(rootTab), scope.threadId, scope.instanceId)) {
      store.rememberRecentThread(next, undefined, expectedAccountEpoch);
      return;
    }
  }
  const existed = windowTabs.value.some((candidate) => scopeKey(candidate) === key);
  if (!existed) {
    const rootThreadId = rootThreadIdFor(next);
    windowTabs.value = [...windowTabs.value, {
      ...next,
      threadId: rootThreadId,
      rootThreadId,
      ...(rootThreadId !== next.threadId ? { activeTopicId: next.threadId } : {}),
    }];
  }
  const activeTab = windowTabs.value.find((candidate) => scopeKey(candidate) === key);
  const activeChanged = activeWindowKey.value !== key;
  activeWindowKey.value = key;
  centerPaneOnScope(next);
  if (!existed || activeChanged) persistWindowTabs();
  store.rememberRecentThread(next, undefined, expectedAccountEpoch);
  void activeTab;
}

function activateWindowTab(key: string): void {
  if (isMobile.value) return;
  if (mainSwap.value) swapBackToLead();
  const tab = findWindowScope(key);
  if (!tab) return;
  const scope: ThreadScope = { instanceId: tab.instanceId, threadId: tab.activeTopicId ?? tab.threadId };
  const changed = activeWindowKey.value !== key;
  activeWindowKey.value = key;
  centerPaneOnScope(scope);
  if (changed) persistWindowTabs();
  store.rememberRecentThread(scope);
}

function onWindowReorder(payload: { from: number; to: number }): void {
  if (isMobile.value) return;
  const { from, to } = payload;
  if (from === to || from < 0 || to < 0 || from >= windowTabs.value.length || to >= windowTabs.value.length) return;
  const next = [...windowTabs.value];
  const [moved] = next.splice(from, 1);
  if (!moved) return;
  next.splice(to, 0, moved);
  windowTabs.value = next;
  persistWindowTabs();
}

function syncActiveWindowKeyFromPanes(): void {
  if (isMobile.value) return;
  const scope = panes.value[focused.value];
  if (!scope) return;
  const key = scopeKey(scope);
  if (!windowTabs.value.some((candidate) => scopeKey(candidate) === key)) return;
  if (activeWindowKey.value === key) return;
  activeWindowKey.value = key;
  persistWindowTabs();
}

function adjacentWindowKey(all: readonly ThreadScope[], activeKey: string, closing: ReadonlySet<string>): string | null {
  const index = all.findIndex((scope) => scopeKey(scope) === activeKey);
  if (index < 0) {
    const first = all.find((scope) => !closing.has(scopeKey(scope)));
    return first ? scopeKey(first) : null;
  }
  for (let at = index + 1; at < all.length; at += 1) {
    if (!closing.has(scopeKey(all[at]!))) return scopeKey(all[at]!);
  }
  for (let at = index - 1; at >= 0; at -= 1) {
    if (!closing.has(scopeKey(all[at]!))) return scopeKey(all[at]!);
  }
  return null;
}

interface TerminalFailureNotice {
  base: "release" | "cleanup";
  error: string;
  retry?: () => void;
}

function showTerminalReleaseFailures(notices: readonly TerminalFailureNotice[]): void {
  for (const notice of notices) {
    const base = notice.base === "cleanup"
      ? i18n.global.t("terminal.cleanupPendingToast")
      : i18n.global.t("terminal.closeRetryToast");
    pluginHost.toast(notice.error ? `${base} ${notice.error}` : base, {
      tone: "error",
      duration: 12_000,
      ...(notice.retry ? { action: { label: i18n.global.t("common.retry"), run: notice.retry } } : {}),
    });
  }
}

async function retryTerminalRelease(handle: TerminalCloseHandle): Promise<void> {
  const result = await releaseTerminalHandle(store, handle);
  if (result.ok) {
    for (const live of liveTerminalRefs.values()) live.acknowledgeRelease?.(handle);
    if (result.outcome === "closed") {
      pluginHost.toast(ui("终端已关闭", "Terminal closed"), { tone: "success" });
    }
    return;
  }
  showTerminalReleaseFailures([{
    base: "release",
    error: result.error,
    retry: () => { void retryTerminalRelease(handle); },
  }]);
}

function terminalErrorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function cleanupClosedScopeTerminals(scope: ThreadScope): Promise<TerminalFailureNotice[]> {
  let summary: TerminalCleanupResult;
  try {
    summary = await closeUnwatchedThreadTerminals(store, {
      instanceId: scope.instanceId,
      threadId: scope.threadId,
    });
  } catch (error) {
    summary = {
      closed: 0,
      stillWatched: 0,
      absent: 0,
      failures: [],
      lookupError: terminalErrorText(error),
      lookupUnavailable: false,
    };
  }
  const notices: TerminalFailureNotice[] = [];
  for (const failure of summary.failures) {
    notices.push({
      base: "cleanup",
      error: failure.error,
      retry: () => { void retryTerminalRelease(failure.handle); },
    });
  }
  if (summary.lookupError && !summary.lookupUnavailable) {
    notices.push({
      base: "cleanup",
      error: summary.lookupError,
      retry: () => { void retryCleanupScope(scope); },
    });
  }
  return notices;
}

async function retryCleanupScope(scope: ThreadScope): Promise<void> {
  const notices = await cleanupClosedScopeTerminals(scope);
  if (notices.length === 0) {
    pluginHost.toast(ui("终端清理已完成", "Terminal cleanup finished"), { tone: "success" });
    return;
  }
  showTerminalReleaseFailures(notices);
}

async function releaseTerminalsForScopes(scopes: readonly ThreadScope[]): Promise<TerminalFailureNotice[]> {
  const notices: TerminalFailureNotice[] = [];
  const liveOwners = new Set<string>();
  for (const scope of scopes) {
    const ownerKey = scopeKey(scope);
    for (const [refKey, handle] of liveTerminalRefs) {
      const refOwner = refKey.slice(0, refKey.indexOf("\u0000"));
      if (refOwner !== ownerKey || typeof handle.terminate !== "function") continue;
      liveOwners.add(ownerKey);
      let result: TerminalReleaseResult | void;
      try {
        result = await handle.terminate();
      } catch (error) {
        notices.push({ base: "release", error: terminalErrorText(error) });
        break;
      }
      if (result && typeof result === "object" && result.ok === false) {
        const failure = result;
        notices.push({
          base: "release",
          error: failure.error,
          retry: () => { void retryTerminalRelease(failure.handle); },
        });
        break;
      }
    }
    if (notices.length > 0) return notices;
  }
  for (const scope of scopes) {
    if (liveOwners.has(scopeKey(scope))) continue;
    notices.push(...await cleanupClosedScopeTerminals(scope));
  }
  return notices;
}

async function closeWindowsNow(
  targetScopes: readonly ThreadScope[],
  options: { abortOnReleaseFailure?: boolean } = {},
): Promise<boolean> {
  const scopes = uniqueScopes(targetScopes);
  if (scopes.length === 0) return false;
  if (mainSwap.value) swapBackToLead();
  const namespace = store.recentNamespace();
  const account = store.accountEpoch();
  // Terminal release is part of the close contract: an explicit tab close may
  // remove the tab/view only after every release succeeded (or was safely kept
  // for another viewer). Failure keeps the window intact and offers a retry.
  const releaseNotices = await releaseTerminalsForScopes(scopes);
  if (store.recentNamespace() !== namespace || store.accountEpoch() !== account) return false;
  if (releaseNotices.length > 0 && options.abortOnReleaseFailure) {
    showTerminalReleaseFailures(releaseNotices);
    return false;
  }
  const keys = new Set(scopes.map((scope) => scopeKey(scope)));
  const desktop = !isMobile.value;
  const oldActive = activeWindowKey.value;
  const activeClosed = Boolean(desktop && oldActive && keys.has(oldActive));

  const closedTabIds = new Set<string>();
  for (const [tabId, owner] of [...rsbTabOwners.entries()]) {
    if (!keys.has(owner)) continue;
    closedTabIds.add(tabId);
    rsbTabOwners.delete(tabId);
  }
  for (const key of keys) liveTerminalRefs.forEach((_, refKey) => {
    if (refKey.slice(0, refKey.indexOf("\u0000")) === key) liveTerminalRefs.delete(refKey);
  });
  dropLiveTerminals((entry) => keys.has(entry.ownerKey));
  terminalScopes.value = terminalScopes.value.filter((scope) => !keys.has(scopeKey(scope)));

  const oldWindows = windowTabs.value;
  const remainingWindows = oldWindows.filter((scope) => !keys.has(scopeKey(scope)));
  const nextActive = desktop
    ? (activeClosed && oldActive ? adjacentWindowKey(oldWindows, oldActive, keys) : oldActive)
    : activeWindowKey.value;
  if (desktop) {
    windowTabs.value = remainingWindows;
    activeWindowKey.value = nextActive;
  }

  const oldPanes = panes.value;
  const focusedScope = oldPanes[focused.value];
  const focusedRemoved = Boolean(focusedScope && keys.has(scopeKey(focusedScope)));
  const removedBefore = oldPanes.slice(0, focused.value).filter((scope) => keys.has(scopeKey(scope))).length;
  let nextPanes = oldPanes.filter((scope) => !keys.has(scopeKey(scope)));
  let nextFocused = focused.value - removedBefore;
  if (desktop) {
    const activeScope = nextActive ? remainingWindows.find((scope) => scopeKey(scope) === nextActive) : undefined;
    if (!activeScope) {
      nextPanes = [];
      nextFocused = 0;
    } else {
      const existing = nextPanes.findIndex((scope) => sameScope(scope, activeScope));
      if (existing >= 0) {
        nextFocused = existing;
      } else if (nextPanes.length === 0) {
        nextPanes = [{ instanceId: activeScope.instanceId, threadId: activeScope.activeTopicId ?? activeScope.threadId }];
        nextFocused = 0;
      } else {
        const insertAt = focusedRemoved
          ? Math.min(focused.value, nextPanes.length - 1)
          : Math.max(0, Math.min(nextFocused, nextPanes.length - 1));
        const next = [...nextPanes];
        next[insertAt] = { instanceId: activeScope.instanceId, threadId: activeScope.activeTopicId ?? activeScope.threadId };
        nextPanes = next;
        nextFocused = insertAt;
      }
    }
  } else if (nextPanes.length === 0) {
    nextFocused = 0;
  } else {
    nextFocused = Math.max(0, Math.min(nextFocused, nextPanes.length - 1));
  }
  panes.value = nextPanes;
  focused.value = nextFocused;
  if (desktop) writeWindowTabs(namespace, windowTabs.value, activeWindowKey.value);
  if (desktop && activeClosed) {
    pluginHost.setActiveView(null);
    tool.value = null;
  }

  // Let mounted editors/panels run their unmount flushes before forgetting
  // their caches; otherwise a delayed scroll patch could re-save what we close.
  await nextTick();
  await nextTick();
  for (const scope of scopes) {
    const key = scopeKey(scope);
    clearCenterSession(centerSessionKey(scope.instanceId, scope.threadId));
    deleteFilesPanelState(namespace, key);
    deleteRightSidebarSession(key);
  }
  if (releaseNotices.length > 0) showTerminalReleaseFailures(releaseNotices);
  return releaseNotices.length === 0;
}

function dirtyFilesInScopes(scopes: readonly ThreadScope[]): Array<{ path: string; windowTitle: string }> {
  const files: Array<{ path: string; windowTitle: string }> = [];
  for (const scope of scopes) {
    const windowTitle = windowThreadFor(scope)?.title?.trim() || scope.threadId;
    for (const tab of centerTabsFor(centerSessionKey(scope.instanceId, scope.threadId))) {
      if (tab.kind === "file" && tab.dirty === true) files.push({ path: tab.path, windowTitle });
    }
  }
  return files;
}

async function confirmDirtyScopes(scopes: readonly ThreadScope[]): Promise<boolean> {
  const dirty = dirtyFilesInScopes(scopes);
  if (dirty.length === 0) return true;
  const account = store.accountEpoch();
  const single = dirty.length === 1 && scopes.length === 1;
  const message = single
    ? i18n.global.t("files.unsavedBody", { name: basename(dirty[0]!.path) })
    : i18n.global.t("files.unsavedBatchBody", {
        count: dirty.length,
        files: dirty.map((file) => `• ${file.path} · ${file.windowTitle}`).join("\n"),
      });
  const ok = await confirm({
    title: i18n.global.t("files.unsavedTitle"),
    message,
    confirmLabel: i18n.global.t("files.unsavedDiscard"),
    tone: "danger",
  });
  return ok && account === store.accountEpoch();
}

async function requestCloseWindows(keys: readonly string[]): Promise<boolean> {
  if (isMobile.value) return false;
  const focusFromStrip = focusCameFromWindowStrip();
  const targets = uniqueScopes(keys
    .map((key) => findWindowScope(key))
    .filter((scope): scope is ThreadScope => Boolean(scope)));
  if (targets.length === 0) return false;
  if (!(await confirmDirtyScopes(targets))) return false;
  const stillOpen = targets.filter((scope) => windowTabs.value.some((candidate) => sameScope(candidate, scope)));
  if (stillOpen.length === 0) return false;
  const removed = await closeWindowsNow(stillOpen, { abortOnReleaseFailure: true });
  if (removed && focusFromStrip) {
    await nextTick();
    focusWindowStripAfterRemoval();
  }
  return removed;
}

function closeWindowByKey(key: string): void { void requestCloseWindows([key]); }
function closeOtherWindows(keepKey: string): void {
  void requestCloseWindows(windowTabs.value.filter((scope) => scopeKey(scope) !== keepKey).map(scopeKey));
}
function closeAllWindows(): void { void requestCloseWindows(windowTabs.value.map(scopeKey)); }

if (isMobile.value) {
  windowTabs.value = [];
  activeWindowKey.value = null;
} else {
  loadWindowsForNamespace(store.recentNamespace(), true);
}
watch(() => store.recentNamespace(), (namespace) => {
  loadWindowsForNamespace(namespace, false);
}, { flush: "sync" });
watch(isMobile, (mobile) => {
  if (mobile) {
    windowTabs.value = [];
    activeWindowKey.value = null;
  } else {
    loadWindowsForNamespace(store.recentNamespace(), false);
  }
});

/* -------------------------------------------------------------------------
 * Plugin gate. Every plugin-bound surface asks `pluginOn`; the registry stays
 * permissive until this instance has answered `plugins.list` once, so the first
 * frame never flashes built-in UI away and a failed refresh keeps the previous
 * frame instead of unmounting everything.
 * ---------------------------------------------------------------------- */
const pluginRegistry = computed<PluginRegistrySnapshot>(() => (
  store.pluginRegistryFor(activeScope.value?.instanceId ?? null)
));
/** True when this surface's owning plugin is usable; `undefined` means a kernel surface. */
function pluginOn(pluginId: string | undefined): boolean {
  return isPluginCapabilityEnabled(pluginRegistry.value, pluginId);
}
/** Kinds whose plugin is off: they leave the add menu and their open tabs are
 *  truly unmounted (not merely hidden), so their subscriptions are released. */
const gatedRsbKinds = computed<RightSidebarTabKind[]>(() => listAllTabKinds()
  .filter((meta) => !pluginOn(meta.pluginId))
  .map((meta) => meta.kind));
const teamPluginOn = computed(() => pluginOn(PLUGIN_ID.team));
const filesPluginOn = computed(() => pluginOn(PLUGIN_ID.files));
const terminalPluginOn = computed(() => pluginOn(PLUGIN_ID.terminal));
const desktopPluginOn = computed(() => pluginOn(PLUGIN_ID.desktop));
const remotePluginOn = computed(() => pluginOn(PLUGIN_ID.remote));
const schedulerPluginOn = computed(() => pluginOn(PLUGIN_ID.scheduler));
function openRightSidebarPanel(): void {
  setRightSidebarOpen(rsbKey.value, true);
}
function collapseRightSidebarPanel(): void {
  setRightSidebarOpen(rsbKey.value, false);
}

/** Kinds that may actually render right now: a gated kind's tab is unmounted
 *  but its stored row survives, so re-enabling the plugin restores it in place. */
const rsbVisibleTabs = computed(() => (gatedRsbKinds.value.length === 0
  ? rsbTabs.value
  : rsbTabs.value.filter((tab) => !gatedRsbKinds.value.includes(tab.kind))));
const rsbHasUsableKind = computed(() => listAllTabKinds().some((meta) => pluginOn(meta.pluginId)));
/** Live terminal views that may render right now. A disabled `plugin-terminal`
 *  leaves no DOM: dropping the entries unmounts each `ThreadTerminal` (its PTY
 *  subscription and ResizeObserver go with it) instead of v-show hiding it. */
const visibleLiveTerminals = computed(() => (terminalPluginOn.value ? liveTerminals.value : []));

const rsbActiveTabId = computed(() => {
  const active = rsbSession.value.activeTabId;
  // A gated tab is not rendered, so it can never be the active one: falling
  // through to the next visible tab is what puts the reader on a real surface.
  if (active && rsbVisibleTabs.value.some((tab) => tab.id === active)) return active;
  return rsbVisibleTabs.value[0]?.id ?? null;
});
const activeRsbTab = computed(() => rsbVisibleTabs.value.find((tab) => tab.id === rsbActiveTabId.value) ?? null);
const rsbOpen = computed(() => !isMobile.value && rsbSession.value.open);
const rsbMaximized = computed(() => rsbOpen.value && rsbSession.value.maximized);
const rsbWidth = computed(() => clampRightSidebarWidth(rsbSession.value.width, rightSidebarViewport.value));

/** A collapsed panel no longer contains a focusable control; keep focus on its topbar trigger. */
function focusRightSidebarToggleAfterCollapse(): void {
  void nextTick(() => {
    const active = document.activeElement;
    if (active && active !== document.body && !active.closest("#right-sidebar")) return;
    document.querySelector<HTMLElement>('[data-test="workbench-right-sidebar-toggle"]')?.focus({ preventScroll: true });
  });
}

/** After a member tab closes or detaches on desktop, land on the active tab or the add control. */
function focusRightSidebarAfterMemberRemoval(): void {
  if (isMobile.value) return;
  void nextTick(() => {
    if (!rsbOpen.value) return;
    const activeTabId = rsbActiveTabId.value;
    const tab = activeTabId
      ? Array.from(document.querySelectorAll<HTMLElement>('[data-test="right-sidebar-tab"]'))
        .find((element) => element.dataset.tabId === activeTabId)
      : null;
    if (tab) {
      tab.focus({ preventScroll: true });
      return;
    }
    document.querySelector<HTMLElement>('[data-test="right-sidebar-add"]')?.focus({ preventScroll: true });
  });
}
const filesTabOpen = computed(() => filesPluginOn.value && rsbOpen.value
  && scopeTabs.value.some((tab) => tab.kind === "file-browser"));

/** A terminal tab is owned only when its state names a consistent conversation. */
function terminalTabOwner(tab: RightSidebarTabState): { key: string; scope: ThreadScope } | null {
  if (tab.kind !== "terminal") return null;
  const { scopeKey: rawKey, instanceId, threadId } = tab.state;
  if (typeof rawKey !== "string" || !rawKey) return null;
  if (typeof instanceId !== "string" || !instanceId) return null;
  if (typeof threadId !== "string" || !threadId) return null;
  if (rawKey !== `${instanceId}:${threadId}`) return null;
  return { key: rawKey, scope: { instanceId, threadId } };
}
function terminalTabForConversation(key: string): RightSidebarTabState | undefined {
  return rightSidebarSession(key).tabs.find((tab) => terminalTabOwner(tab)?.key === key);
}
const terminalTabOpen = computed(() => {
  if (isMobile.value) return tool.value === "terminal";
  const scope = activeScope.value;
  const tab = activeRsbTab.value;
  return Boolean(scope && rsbOpen.value && tab?.kind === "terminal"
    && terminalTabOwner(tab)?.key === scopeKey(scope));
});

/** Open (or focus) this conversation's own terminal tab without disturbing the chat. */
function openTerminalFor(scope: ThreadScope, options: { takeover?: boolean } = {}): void {
  const key = scopeKey(scope);
  const existing = terminalTabForConversation(key);
  if (existing) {
    activateRightSidebarTab(key, existing.id);
    if (options.takeover) {
      patchRightSidebarTabState(key, existing.id, { takeover: true, suggestedCommand: "claude" });
    }
    return;
  }
  const title = store.pane(scope)?.thread?.title
    ?? store.threadsFor(scope.instanceId).find((thread) => thread.id === scope.threadId)?.title
    ?? scope.threadId;
  addRightSidebarTab(key, "terminal", {
    title: options.takeover ? `${title} · Claude` : title,
    state: {
      scopeKey: key,
      instanceId: scope.instanceId,
      threadId: scope.threadId,
      ...(options.takeover ? { takeover: true, suggestedCommand: "claude" } : {}),
    },
  });
}

/** Stage-1 Claude Pane Mod fallback: open the existing terminal panel and mark takeover. */
function openTerminalTakeover(target?: ThreadScope): void {
  const scope = target ?? activeScope.value;
  if (!scope) return;
  if (isMobile.value) {
    openTool("terminal");
    return;
  }
  openTerminalFor(scope, { takeover: true });
  openRightSidebarPanel();
}

/** Lazy activation: only a terminal tab that is actually desktop-visible-active
 *  gets a mounted `ThreadTerminal`; restored conversations do not open PTYs. */
watch(
  () => {
    if (isMobile.value || !rsbOpen.value || !terminalPluginOn.value) return null;
    const tab = activeRsbTab.value;
    if (!tab) return null;
    const owner = terminalTabOwner(tab);
    if (!owner || owner.key !== rsbKey.value) return null;
    return { tabId: tab.id, ownerKey: owner.key, scope: owner.scope };
  },
  (target) => {
    if (!target) return;
    if (liveTerminals.value.some((entry) => entry.ownerKey === target.ownerKey && entry.tabId === target.tabId)) return;
    liveTerminals.value = [...liveTerminals.value, target];
  },
  { immediate: true },
);

function dropLiveTerminals(predicate: (entry: LiveTerminal) => boolean): void {
  const next = liveTerminals.value.filter((entry) => !predicate(entry));
  if (next.length !== liveTerminals.value.length) liveTerminals.value = next;
}
function releaseConversationTerminals(ownerKey: string, keepTabId?: string): void {
  dropLiveTerminals((entry) => entry.ownerKey === ownerKey && entry.tabId !== keepTabId);
}

/** Topbar terminal: desktop operates on this conversation's own tab; mobile
 *  keeps the full-height drawer it has always had. */
function toggleTerminal(): void {
  if (isMobile.value) {
    openTool("terminal");
    return;
  }
  const scope = activeScope.value;
  if (!scope) return;
  const key = scopeKey(scope);
  const tab = terminalTabForConversation(key);
  if (tab && rsbOpen.value && rsbActiveTabId.value === tab.id) {
    onRsbClose(tab.id);
    return;
  }
  if (tab) {
    activateRightSidebarTab(key, tab.id);
    return;
  }
  openTerminalFor(scope);
}

/** Topbar files: desktop focuses the sidebar's file tab; mobile keeps the drawer. */
function toggleFiles(): void {
  if (isMobile.value) {
    filesOpen.value = !filesOpen.value;
    return;
  }
  const tab = rsbTabs.value.find((candidate) => candidate.kind === "file-browser");
  if (tab && rsbOpen.value && rsbActiveTabId.value === tab.id) {
    onRsbClose(tab.id);
    return;
  }
  addOrFocusSingletonTab(rsbKey.value, "file-browser");
  openRightSidebarPanel();
}

function toggleRightSidebar(): void {
  if (isMobile.value) {
    filesOpen.value = !filesOpen.value;
    return;
  }
  if (rsbOpen.value) {
    collapseRightSidebarPanel();
    return;
  }
  const activeScopeId = rsbSession.value.activeTabId;
  if (activeScopeId && rsbVisibleTabs.value.some((tab) => tab.id === activeScopeId)) {
    openRightSidebarPanel();
    return;
  }
  const firstScopeTab = rsbVisibleTabs.value[0];
  if (firstScopeTab) {
    activateRightSidebarTab(rsbKey.value, firstScopeTab.id);
    openRightSidebarPanel();
    return;
  }
  // A gated kind must not be opened just because its plugin is off: only a
  // kind that can render is a valid empty-sidebar entry point.
  if (filesPluginOn.value) addOrFocusSingletonTab(rsbKey.value, "file-browser");
  openRightSidebarPanel();
}

function onRsbActivate(tabId: string): void {
  if (mainSwap.value) {
    const host = rightSidebarSession(scopeKey(mainSwap.value.leadScope)).tabs
      .find((tab) => tab.kind === "team-host");
    if (host && host.id !== tabId) {
      swapBackToLead();
      if (rightSidebarSession(rsbKey.value).tabs.some((tab) => tab.id === tabId)) {
        activateRightSidebarTab(rsbKey.value, tabId);
      }
      return;
    }
  }
  activateRightSidebarTab(rsbKey.value, tabId);
  const tab = rightSidebarSession(rsbKey.value).tabs.find((entry) => entry.id === tabId);
  if (tab?.kind === "team-member") {
    const key = memberKeyForTab(tab);
    if (key) teamLastMemberByLead.set(rsbKey.value, key);
  }
}

function onRsbClose(tabId: string): void {
  const tab = rightSidebarSession(rsbKey.value).tabs.find((entry) => entry.id === tabId);
  if (tab?.kind === "team-host" && mainSwap.value) {
    swapBackToLead();
    return;
  }
  dropLiveTerminals((entry) => entry.ownerKey === rsbKey.value && entry.tabId === tabId);
  closeRightSidebarTab(rsbKey.value, tabId);
  if (!rsbTabs.value.length) {
    // Closing the last member tab keeps the team rail available (empty state
    // with its add controls); other tab kinds still collapse the panel.
    if (tab?.kind === "team-member") return;
    collapseRightSidebarPanel();
    focusRightSidebarToggleAfterCollapse();
  }
}

function onRsbCloseOthers(tabId: string): void {
  const tab = rightSidebarSession(rsbKey.value).tabs.find((entry) => entry.id === tabId);
  if (mainSwap.value && tab?.kind !== "team-host") return;
  closeOtherRightSidebarTabs(rsbKey.value, tabId);
  releaseConversationTerminals(rsbKey.value, tabId);
  if (!rsbTabs.value.length) collapseRightSidebarPanel();
}

function onRsbCloseAll(): void {
  if (mainSwap.value) swapBackToLead();
  closeAllRightSidebarTabs(rsbKey.value);
  releaseConversationTerminals(rsbKey.value);
  collapseRightSidebarPanel();
  focusRightSidebarToggleAfterCollapse();
}

function onRsbReorder(payload: { from: number; to: number }): void {
  reorderRightSidebarTabs(rsbKey.value, payload.from, payload.to);
}

function onRsbAdd(kind: RightSidebarTabKind): void {
  if (kind === "team-member" || kind === "team-host") return;
  if (mainSwap.value) swapBackToLead();
  if (kind === "terminal") {
    const scope = activeScope.value;
    if (scope) openTerminalFor(scope);
    else openRightSidebarPanel();
    return;
  }
  // Singleton kinds focus the tab they already own; the rest stack.
  if (getTabKind(kind)?.singleton) addOrFocusSingletonTab(rsbKey.value, kind);
  else addRightSidebarTab(rsbKey.value, kind);
  openRightSidebarPanel();
}

/** Review's file and diff intents land in the workbench centre; an open panel
 *  must step aside or the reader would click and see nothing. */
function openReviewFile(payload: { path: string; line?: number }): void {
  if (rsbSession.value.maximized) setRightSidebarMaximized(rsbKey.value, false);
  openPanelFile(payload);
}

function openReviewDiff(payload: { path: string; staged?: boolean }): void {
  if (rsbSession.value.maximized) setRightSidebarMaximized(rsbKey.value, false);
  openPanelDiff(payload);
}

/** The sidebar row's "open beside" is the same split intent as the pane's:
 *  desktop binds the target into a right-sidebar split tab, mobile splits the
 *  centre panes. A plain open still swaps the focused pane. */
function openFromSidebar(payload: { scope: ThreadScope; split: boolean }): void {
  if (payload.split) openSplitThread(payload.scope);
  else openScope(payload.scope);
}

/** The old "open beside" intent is absorbed by member tabs: the chosen real
 * conversation joins the current team and opens in its own member tab. Mobile
 * opens the full-screen member layer instead of squeezing two panes. */
function openSplitThread(scope: ThreadScope): void {
  const lead = teamLeadScope.value;
  if (!lead) {
    if (isMobile.value) openScope(scope, true);
    else openScope(scope);
    return;
  }
  const member = teamMembers.value.find((entry) => (
    entry.memberThreadId === scope.threadId && teamMemberInstanceId(entry) === scope.instanceId
  ));
  if (member) {
    if (isMobile.value) openMobileMemberLayer(memberKey(member));
    else openTeamMemberTab(member, { activate: true });
    return;
  }
  if (teamDisabledReason.value) {
    pluginHost.toast(teamDisabledReason.value, { tone: "info", duration: 4_000 });
    return;
  }
  void attachTeamMember(store, {
    instanceId: lead.instanceId,
    leadThreadId: lead.threadId,
    memberThreadId: scope.threadId,
    ...(scope.instanceId !== lead.instanceId ? { memberInstanceId: scope.instanceId } : {}),
  }).then((result) => {
    upsertTeamMember(result.member);
    if (isMobile.value) openMobileMemberLayer(memberKey(result.member));
    else openTeamMemberTab(result.member, { activate: true });
  }).catch((error) => {
    const message = teamRoleErrorText(error, activeLocale.value, error instanceof Error ? error.message : String(error));
    pluginHost.toast(message, { tone: "error", duration: 6_000 });
  });
}

/* -------------------------------------------------------------------------
 * Transparent team: the active Lead conversation owns one relationship list
 * of real member threads. Member tabs are real ThreadPanes, dispatches are
 * real turns, and the Lead stays the same host when the main pane swaps with
 * a member. No team-plugin mode or hidden internal thread is involved.
 * ---------------------------------------------------------------------- */
const teamMembers = ref<TeamMember[]>([]);
const teamDispatches = ref<TeamDispatch[]>([]);
const teamLoading = ref(false);
const teamError = ref("");
const teamLoadedKey = ref("");
const teamActionBusy = ref(false);
const teamPickerOpen = ref(false);
const teamAgentUnavailable = ref("");
const teamLastMemberByLead = new Map<string, string>();
let teamLoadEpoch = 0;
let teamMutationEpoch = 0;
let teamLoadInFlight: { key: string; promise: Promise<void>; mutationEpoch: number } | null = null;

const teamLeadScope = computed<ThreadScope | null>(() => {
  if (mainSwap.value) return mainSwap.value.leadScope;
  return activeScope.value;
});
const teamThread = computed(() => (teamLeadScope.value ? store.pane(teamLeadScope.value)?.thread ?? null : null));
const teamRemoteRestricted = computed(() => Boolean(
  teamThread.value?.executionInstanceId
  && teamLeadScope.value
  && teamThread.value.executionInstanceId !== teamLeadScope.value.instanceId,
));
const teamDisabledReason = computed(() => {
  if (safeMode) return ui("安全模式已禁用团队", "Team is disabled in safe mode");
  if (teamRemoteRestricted.value) return ui("远端会话暂不支持团队", "Team is not available on remote conversations");
  return "";
});
const teamContextKey = computed(() => {
  const lead = teamLeadScope.value;
  if (!lead) return "";
  const mode = safeMode ? "safe" : teamRemoteRestricted.value ? "remote" : "ready";
  return `${mode}:${scopeKey(lead)}`;
});
const teamAvailableForActive = computed(() => Boolean(activeScope.value) && !teamDisabledReason.value);

function memberKey(member: Pick<TeamMember, "instanceId" | "memberThreadId"> & { memberInstanceId?: string }): string {
  return memberScopeKeyOf(teamMemberInstanceId(member), member.memberThreadId);
}

function memberKeyForTab(tab: RightSidebarTabState): string {
  const instanceId = typeof tab.state.instanceId === "string" ? tab.state.instanceId : "";
  const memberThreadId = typeof tab.state.memberThreadId === "string" ? tab.state.memberThreadId : "";
  return instanceId && memberThreadId ? memberScopeKeyOf(instanceId, memberThreadId) : "";
}

function memberKeyForScope(scope: ThreadScope): string {
  return memberScopeKeyOf(scope.instanceId, scope.threadId);
}

const teamDerived = computed(() => deriveTeam(store, teamMembers.value, teamDispatches.value));
const teamMemberStatus = computed<Record<string, TeamMemberState>>(() => {
  const map: Record<string, TeamMemberState> = {};
  for (const entry of teamDerived.value.members) map[memberKey(entry.member)] = entry.state;
  return map;
});
const teamMemberTabsInfo = computed<TeamMemberTabInfo[]>(() => {
  // With plugin-team off there are no member tabs, so the tab bar must not
  // offer member rows, hidden-member reopen entries or a "save team" action:
  // an entry that cannot do anything is worse than no entry.
  if (!teamPluginOn.value) return [];
  return teamMembers.value.map((member) => {
    const executionInstanceId = teamMemberInstanceId(member);
    const scope = { instanceId: executionInstanceId, threadId: member.memberThreadId };
    const pane = store.pane(scope);
    const thread = pane?.thread ?? null;
    const driver = thread
      ? (thread.switchTarget?.agent ?? thread.executionDriver ?? store.driverForThread(thread, executionInstanceId))
      : null;
    const multi = isTeamMultiMachine(store, teamLeadScope.value?.instanceId ?? member.instanceId);
    const choice = multi && executionInstanceId !== member.instanceId
      ? teamMachineChoice(store, teamLeadScope.value?.instanceId ?? member.instanceId, executionInstanceId, activeLocale.value)
      : undefined;
    return {
      instanceId: executionInstanceId,
      teamInstanceId: member.instanceId,
      leadThreadId: member.leadThreadId,
      memberThreadId: member.memberThreadId,
      kind: member.kind,
      label: member.label,
      status: teamMemberStatus.value[memberKey(member)] ?? "idle",
      ...(thread ? { avatar: teamAvatarForThread(thread, pane?.events ?? []) } : {}),
      ...(driver ? { driver } : {}),
      ...(multi && executionInstanceId !== member.instanceId
        ? {
            machineName: machineDisplayName(choice, executionInstanceId, activeLocale.value),
            machineOnline: choice?.online === true,
          }
        : {}),
    };
  });
});

const teamAggregate = computed<TeamMemberState>(() => teamDerived.value.aggregate);
const teamAttentionCount = computed(() => teamMembers.value.filter((member) => {
  const state = teamMemberStatus.value[memberKey(member)];
  return state === "needs_approval" || state === "failed" || state === "running";
}).length);
const teamStatusLabel = computed(() => {
  const state = teamAggregate.value;
  if (state === "needs_approval") return ui("待审批", "Needs approval");
  if (state === "failed") return ui("异常", "Failed");
  if (state === "running") return ui("运行中", "Running");
  if (state === "completed") return ui("已完成", "Completed");
  return ui("空闲", "Idle");
});
const teamTopbarTitle = computed(() => {
  if (teamDisabledReason.value) return teamDisabledReason.value;
  if (!teamMembers.value.length) return ui("团队：添加成员", "Team: add a member");
  return `${ui("团队", "Team")} · ${teamMembers.value.length} ${ui("位成员", "members")} · ${teamStatusLabel.value}`;
});
const canCreateTeamMember = computed(() => !teamActionBusy.value && !teamAgentUnavailable.value);
const teamCanSavePreset = computed(() => teamMembers.value.some((member) => (
  member.kind === "worker" && Boolean(member.roleName?.trim())
)));
const newWorkerPanelOpen = ref(false);
const presetPanelOpen = ref(false);
const savePresetPanelOpen = ref(false);
const mobileRoleMemberId = ref("");
const mobileRoleReturnFocus = ref<HTMLElement | null>(null);
let panelReturnFocus: HTMLElement | null = null;
const teamMemberTabsVisible = computed(() => teamPluginOn.value
  && rsbTabs.value.some((tab) => tab.kind === "team-member" || tab.kind === "team-host"));
const mobileTeamLayerOpen = ref(false);
const mobileTeamView = ref<"member" | "list" | "picker">("list");
const mobileTeamActiveId = ref("");
const mobileTeamVisited = ref<string[]>([]);
const mobileTeamMenuId = ref("");
const mobileTeamAddOpen = ref(false);
const mobileTeamDetach = ref<{ member: TeamMember; stopActiveTurn: boolean; busy: boolean; error: string } | null>(null);
const mobileTeamListRowMenu = ref("");
const mobileTeamBackRef = ref<HTMLButtonElement | null>(null);
const mobileTeamLayerRef = ref<HTMLElement | null>(null);
let teamLocateToken = 0;
let teamComposerFocusToken = 0;
let pendingTeamFocusId = "";
let mobileDetachReturnFocus: HTMLElement | null = null;
let pendingDetachTab: { key: string; tabId: string; index: number; title: string; state: Record<string, unknown> } | null = null;
// Local detach RPCs keep their tab alive until the response returns: the
// server's realtime team.member.removed can arrive first, and unmounting the
// tab early would drop the undo toast and original tab position.
const pendingLocalDetaches = new Set<string>();

const teamMemberScopeCache = new Map<string, ThreadScope>();
function teamScopeFor(member: TeamMember): ThreadScope {
  const key = memberKey(member);
  let scope = teamMemberScopeCache.get(key);
  if (!scope) {
    scope = scopeForTeamMember(member);
    teamMemberScopeCache.set(key, scope);
  }
  return scope;
}

function teamMemberByKey(key: string): TeamMember | undefined {
  if (!key) return undefined;
  return teamMembers.value.find((member) => memberKey(member) === key);
}

function teamMemberForThread(threadId: string, instanceId?: string): TeamMember | undefined {
  return teamMembers.value.find((member) => (
    member.memberThreadId === threadId
    && (instanceId === undefined || teamMemberInstanceId(member) === instanceId)
  ));
}

function teamTitleFor(thread: ThreadScope | null): string {
  if (!thread) return "";
  return store.pane(thread)?.thread?.title
    ?? store.threadsFor(thread.instanceId).find((entry) => entry.id === thread.threadId)?.title
    ?? thread.threadId;
}

function resetTeamData(): void {
  teamMemberScopeCache.clear();
  teamLoadEpoch += 1;
  teamMutationEpoch += 1;
  teamLoadInFlight = null;
  teamMembers.value = [];
  teamDispatches.value = [];
  teamLoadedKey.value = "";
  teamError.value = "";
  teamLoading.value = false;
}

function refreshTeamContext(options: { quiet?: boolean } = {}): Promise<void> {
  const lead = teamLeadScope.value;
  if (!lead) {
    resetTeamData();
    return Promise.resolve();
  }
  const key = scopeKey(lead);
  if (safeMode || teamRemoteRestricted.value) {
    resetTeamData();
    teamLoadedKey.value = key;
    return Promise.resolve();
  }
  if (teamLoadInFlight?.key === key && teamLoadInFlight.mutationEpoch === teamMutationEpoch) {
    return teamLoadInFlight.promise;
  }
  const epoch = ++teamLoadEpoch;
  const mutationEpoch = teamMutationEpoch;
  const switching = teamLoadedKey.value !== key;
  if (switching) {
    teamMembers.value = [];
    teamDispatches.value = [];
    teamError.value = "";
  }
  if (switching || !options.quiet) teamLoading.value = true;
  const tracked = { key, promise: Promise.resolve(), mutationEpoch };
  const promise = (async () => {
    try {
      const result = await listTeamMembers(store, {
        instanceId: lead.instanceId,
        leadThreadId: lead.threadId,
      });
      if (epoch !== teamLoadEpoch || key !== (teamLeadScope.value ? scopeKey(teamLeadScope.value) : "")) return;
      // A local upsert/remove landed while this snapshot was in flight: its
      // list may predate that member, so re-fetch instead of overwriting.
      if (mutationEpoch !== teamMutationEpoch) {
        return refreshTeamContext({ quiet: options.quiet });
      }
      teamMembers.value = result.members;
      teamDispatches.value = result.dispatches;
      teamLoadedKey.value = key;
      teamError.value = "";
      teamAgentUnavailable.value = "";
      reconcileTeamTabs();
    } catch (error) {
      if (epoch !== teamLoadEpoch || key !== (teamLeadScope.value ? scopeKey(teamLeadScope.value) : "")) return;
      if (mutationEpoch !== teamMutationEpoch) {
        return refreshTeamContext({ quiet: options.quiet });
      }
      teamMembers.value = [];
      teamDispatches.value = [];
      teamLoadedKey.value = key;
      teamError.value = error instanceof Error ? error.message : String(error);
    } finally {
      if (epoch === teamLoadEpoch) teamLoading.value = false;
      if (teamLoadInFlight === tracked) teamLoadInFlight = null;
    }
  })();
  tracked.promise = promise;
  teamLoadInFlight = tracked;
  return promise;
}

function reconcileTeamTabs(): void {
  const lead = teamLeadScope.value;
  if (!lead) return;
  const key = rsbKey.value;
  const session = rightSidebarSession(key);
  const membersById = new Map(teamMembers.value.map((member) => [memberKey(member), member]));
  for (const tab of [...session.tabs]) {
    if (tab.kind !== "team-member") continue;
    const memberKeyValue = memberKeyForTab(tab);
    let member = membersById.get(memberKeyValue);
    if (!member) {
      const memberThreadId = typeof tab.state.memberThreadId === "string" ? tab.state.memberThreadId : "";
      const matches = memberThreadId
        ? teamMembers.value.filter((entry) => entry.memberThreadId === memberThreadId)
        : [];
      if (matches.length === 1) member = matches[0];
    }
    if (!member) {
      closeRightSidebarTab(key, tab.id);
      continue;
    }
    const executionInstanceId = teamMemberInstanceId(member);
    if (
      tab.title !== member.label
      || tab.state.label !== member.label
      || tab.state.kind !== member.kind
      || tab.state.instanceId !== executionInstanceId
      || tab.state.memberThreadId !== member.memberThreadId
    ) {
      patchRightSidebarTabState(key, tab.id, {
        label: member.label,
        kind: member.kind,
        leadThreadId: member.leadThreadId,
        instanceId: executionInstanceId,
        memberThreadId: member.memberThreadId,
      });
      setRightSidebarTabTitle(key, tab.id, member.label);
    }
  }
}

function upsertTeamMember(member: TeamMember): void {
  if (!member || typeof member.memberThreadId !== "string") return;
  teamMutationEpoch += 1;
  const key = memberKey(member);
  const index = teamMembers.value.findIndex((entry) => memberKey(entry) === key);
  if (index < 0) teamMembers.value = [...teamMembers.value, member];
  else {
    const next = [...teamMembers.value];
    next[index] = member;
    teamMembers.value = next;
  }
}

function removeTeamMember(memberKeyOrThreadId: string): void {
  if (!memberKeyOrThreadId) return;
  let member = teamMemberByKey(memberKeyOrThreadId);
  if (!member && !memberKeyOrThreadId.includes(":")) {
    member = teamMemberForThread(memberKeyOrThreadId);
  }
  const key = member ? memberKey(member) : memberKeyOrThreadId;
  teamMutationEpoch += 1;
  teamMembers.value = teamMembers.value.filter((entry) => memberKey(entry) !== key);
  if (mobileTeamActiveId.value === key) {
    const nextKey = teamMembers.value[0] ? memberKey(teamMembers.value[0]!) : "";
    mobileTeamActiveId.value = nextKey;
    if (!nextKey) mobileTeamView.value = "list";
  }
  reconcileTeamTabs();
}

function onTeamDispatched(dispatches: TeamDispatch[]): void {
  for (const dispatch of dispatches) upsertTeamDispatch(dispatch);
}

function upsertTeamDispatch(dispatch: TeamDispatch): void {
  if (!dispatch || typeof dispatch.id !== "string") return;
  const index = teamDispatches.value.findIndex((entry) => entry.id === dispatch.id);
  if (index < 0) teamDispatches.value = [...teamDispatches.value, dispatch];
  else {
    const next = [...teamDispatches.value];
    // Terminal status is final: a late running/delivered frame never rolls it back.
    const terminal = new Set(["completed", "failed", "stopped"]);
    if (terminal.has(next[index]!.status) && !terminal.has(dispatch.status)) return;
    next[index] = dispatch;
    teamDispatches.value = next;
  }
}

const unsubscribeTeamEvents = store.subscribe((event) => {
  if (event.type !== "thread.event") return;
  const lead = teamLeadScope.value;
  if (!lead) return;
  const threadEvent = event.event;
  if (event.instanceId !== lead.instanceId || threadEvent.threadId !== lead.threadId) return;
  const payload = threadEvent.payload && typeof threadEvent.payload === "object" && !Array.isArray(threadEvent.payload)
    ? threadEvent.payload as Record<string, unknown>
    : {};
  const action = typeof payload.action === "string"
    ? payload.action
    : threadEvent.kind === "message" ? "message" : "";
  if (action === "team.member.added" || action === "team.member.updated") {
    const member = payload.member as TeamMember | undefined;
    if (member) {
      upsertTeamMember(member);
      reconcileTeamTabs();
    }
    return;
  }
  if (action === "team.member.removed") {
    const memberRow = payload.member as TeamMember | undefined;
    const memberThreadId = typeof payload.memberThreadId === "string"
      ? payload.memberThreadId
      : memberRow?.memberThreadId;
    const instanceHint = typeof payload.memberInstanceId === "string"
      ? payload.memberInstanceId
      : memberRow?.memberInstanceId?.trim() ?? "";
    if (memberThreadId) {
      let key = instanceHint ? memberScopeKeyOf(instanceHint, memberThreadId) : "";
      if (!key) {
        const matches = teamMembers.value.filter((member) => member.memberThreadId === memberThreadId);
        if (matches.length > 1) return;
        key = matches.length === 1 ? memberKey(matches[0]!) : memberThreadId;
      }
      if (!pendingLocalDetaches.has(key)) removeTeamMember(key);
    }
    return;
  }
  if (action === "team.dispatch.updated") {
    const dispatch = payload.dispatch as TeamDispatch | undefined;
    if (dispatch) upsertTeamDispatch(dispatch);
    return;
  }
  if (threadEvent.kind === "message") {
    const metadata = payload.metadata && typeof payload.metadata === "object" && !Array.isArray(payload.metadata)
      ? payload.metadata as Record<string, unknown>
      : {};
    if (Array.isArray(metadata.teamDispatchIds)) void refreshTeamContext({ quiet: true });
  }
});

watch(mobileTeamActiveId, (id) => {
  if (!id) return;
  if (!mobileTeamVisited.value.includes(id)) {
    mobileTeamVisited.value = [...mobileTeamVisited.value, id];
  }
});

watch(teamContextKey, () => {
  mobileTeamMenuId.value = "";
  mobileTeamListRowMenu.value = "";
  mobileTeamAddOpen.value = false;
  teamPickerOpen.value = false;
  newWorkerPanelOpen.value = false;
  presetPanelOpen.value = false;
  savePresetPanelOpen.value = false;
  mobileRoleMemberId.value = "";
  pendingDetachTab = null;
  const lead = teamLeadScope.value;
  resetTeamData();
  if (!lead) return;
  if (safeMode || teamRemoteRestricted.value) {
    teamLoadedKey.value = scopeKey(lead);
    return;
  }
  teamLoading.value = true;
  void refreshTeamContext();
}, { immediate: true });

watch(() => store.recentNamespace(), () => {
  resetTeamData();
  teamPickerOpen.value = false;
  mobileTeamLayerOpen.value = false;
  mobileTeamView.value = "list";
  mobileTeamActiveId.value = "";
  mobileTeamVisited.value = [];
  mobileTeamMenuId.value = "";
  mobileTeamDetach.value = null;
  newWorkerPanelOpen.value = false;
  presetPanelOpen.value = false;
  savePresetPanelOpen.value = false;
  mobileRoleMemberId.value = "";
  mainSwap.value = null;
  teamLastMemberByLead.clear();
  pendingDetachTab = null;
  void refreshTeamContext();
});

watch(() => store.accountEpoch(), () => {
  mainSwap.value = null;
  pendingDetachTab = null;
  mobileTeamLayerOpen.value = false;
  mobileTeamView.value = "list";
  mobileTeamMenuId.value = "";
  mobileTeamDetach.value = null;
});

store.onReconnect(() => {
  void refreshTeamContext({ quiet: true });
});

watch(() => rsbKey.value, () => {
  teamPickerOpen.value = false;
  newWorkerPanelOpen.value = false;
  presetPanelOpen.value = false;
  savePresetPanelOpen.value = false;
  mobileRoleMemberId.value = "";
  pendingDetachTab = null;
  pendingTeamFocusId = "";
  teamComposerFocusToken += 1;
  if (mobileTeamLayerOpen.value) closeMobileTeamLayer();
});

function focusTeamMemberTarget(key: string, kind: "approval" | "error" | "member"): void {
  const token = ++teamLocateToken;
  let attempts = 0;
  const tryFocus = (): void => {
    if (token !== teamLocateToken) return;
    let host: HTMLElement | null = null;
    if (isMobile.value) {
      const panes = Array.from(document.querySelectorAll<HTMLElement>(".mobile-team-pane"));
      host = panes.find((pane) => (pane.dataset.memberScopeKey === key || pane.dataset.memberId === key) && pane.style.display !== "none")
        ?? panes.find((pane) => pane.style.display !== "none")
        ?? null;
    } else if (mainSwap.value) {
      host = memberKeyForScope(mainSwap.value.memberScope) === key
        ? document.querySelector<HTMLElement>(".workbench-pane.focused, .workbench-pane")
        : null;
    } else {
      host = document.querySelector<HTMLElement>(".rsb-pane:not([style*='display: none']) .team-member-tab");
    }
    if (!host) {
      if (attempts++ < 30) setTimeout(tryFocus, 100);
      return;
    }
    const selector = kind === "approval"
      ? '[data-test="thread-interaction"]'
      : kind === "error"
        ? '[data-test="thread-event-failed"]'
        : '[data-test="thread-composer-text"]';
    const target = host.querySelector<HTMLElement>(selector)
      ?? (kind === "member" ? host.querySelector<HTMLElement>('[data-test="thread-composer-text"]') : null);
    if (!target) {
      if (attempts++ < 30) setTimeout(tryFocus, 100);
      return;
    }
    target.scrollIntoView({ block: "center", behavior: "smooth" });
    target.classList.add("team-locate-target");
    target.focus({ preventScroll: true });
    setTimeout(() => target.classList.remove("team-locate-target"), 900);
  };
  void nextTick(tryFocus);
}

function focusTeamMemberComposer(key: string, options: { pending?: boolean } = {}): void {
  const token = ++teamComposerFocusToken;
  if (options.pending) pendingTeamFocusId = key;
  else if (pendingTeamFocusId && pendingTeamFocusId !== key) pendingTeamFocusId = "";
  let attempts = 0;
  const tryFocus = (): void => {
    if (token !== teamComposerFocusToken) return;
    if (pendingTeamFocusId && pendingTeamFocusId !== key) return;
    let host: HTMLElement | null = null;
    if (isMobile.value) {
      if (mobileTeamLayerOpen.value && mobileTeamView.value === "member" && mobileTeamActiveId.value === key) {
        host = Array.from(document.querySelectorAll<HTMLElement>(".mobile-team-pane"))
          .find((pane) => (pane.dataset.memberScopeKey === key || pane.dataset.memberId === key) && pane.style.display !== "none") ?? null;
      }
    } else if (mainSwap.value) {
      if (memberKeyForScope(mainSwap.value.memberScope) === key) {
        host = document.querySelector<HTMLElement>(".workbench-pane.focused, .workbench-pane");
      }
    } else {
      const session = rightSidebarSession(rsbKey.value);
      const tab = session.tabs.find((entry) => entry.kind === "team-member"
        && entry.id === session.activeTabId
        && memberKeyForTab(entry) === key)
        ?? session.tabs.find((entry) => entry.kind === "team-member" && memberKeyForTab(entry) === key);
      host = tab
        ? Array.from(document.querySelectorAll<HTMLElement>(".rsb-pane")).find((pane) => pane.dataset.tabId === tab.id) ?? null
        : null;
    }
    const textarea = host?.querySelector<HTMLTextAreaElement>('[data-test="thread-composer-text"]') ?? null;
    if (textarea && !textarea.disabled && textarea.isConnected) {
      textarea.focus({ preventScroll: true });
      if (document.activeElement === textarea) {
        pendingTeamFocusId = "";
        return;
      }
    }
    const fallback = host?.querySelector<HTMLElement>(
      '[data-test="team-member-open-main"], .mobile-team-title, .mobile-team-bar-button, [data-test="team-member-menu"]',
    ) ?? (isMobile.value && mobileTeamLayerOpen.value
      ? document.querySelector<HTMLElement>('[data-test="mobile-team-title"], [data-test="mobile-team-back"]')
      : null);
    // While the new member pane is still mounting its composer, park focus on
    // its own control instead of letting the unmounted empty-state button drop
    // it to document.body.
    if (options.pending && fallback && fallback !== document.activeElement && !(document.activeElement instanceof HTMLTextAreaElement)) {
      fallback.focus({ preventScroll: true });
    }
    if (attempts++ < 80) {
      window.setTimeout(tryFocus, 50);
      return;
    }
    fallback?.focus({ preventScroll: true });
    pendingTeamFocusId = "";
  };
  void nextTick(tryFocus);
}

function openTeamMemberTab(member: TeamMember | TeamMemberTabInfo, options: { focus?: boolean; activate?: boolean } = {}): string {
  const lead = teamLeadScope.value;
  if (!lead) return "";
  const executionInstanceId = teamMemberInstanceId(member);
  const key = memberScopeKeyOf(executionInstanceId, member.memberThreadId);
  if (mainSwap.value) {
    if (memberKeyForScope(mainSwap.value.memberScope) === key) {
      void nextTick(() => focusTeamMemberTarget(key, "member"));
      return "";
    }
    swapBackToLead();
  }
  const scopeKeyValue = rsbKey.value;
  const tab = addOrFocusTeamMemberTab(scopeKeyValue, {
    leadThreadId: lead.threadId,
    memberThreadId: member.memberThreadId,
    instanceId: executionInstanceId,
    kind: member.kind,
    label: member.label,
  });
  if (options.activate !== false) activateRightSidebarTab(scopeKeyValue, tab.id);
  teamLastMemberByLead.set(scopeKeyValue, key);
  setRightSidebarOpen(scopeKeyValue, true);
  if (options.focus) focusTeamMemberComposer(key);
  return tab.id;
}

function openTeamMemberById(keyOrThreadId: string, options: { focus?: boolean; target?: "approval" | "error" | "member" } = {}): void {
  const member = teamMemberByKey(keyOrThreadId) ?? teamMemberForThread(keyOrThreadId);
  if (!member) return;
  const key = memberKey(member);
  if (mainSwap.value && memberKeyForScope(mainSwap.value.memberScope) === key) {
    void nextTick(() => focusTeamMemberTarget(key, options.target ?? "member"));
    return;
  }
  if (isMobile.value) {
    openMobileMemberLayer(key);
    if (options.target) focusTeamMemberTarget(key, options.target);
    return;
  }
  openTeamMemberTab(member, { focus: options.focus ?? false });
  if (options.target) focusTeamMemberTarget(key, options.target);
}

function toggleTeamTopbar(): void {
  if (!activeScope.value) return;
  if (teamDisabledReason.value) {
    pluginHost.toast(teamDisabledReason.value, { tone: "info", duration: 4_000 });
    return;
  }
  if (isMobile.value) {
    if (mobileTeamLayerOpen.value) closeMobileTeamLayer();
    else openMobileMemberLayerFromTopbar();
    return;
  }
  if (rsbOpen.value && teamMemberTabsVisible.value) {
    collapseRightSidebarPanel();
    return;
  }
  const key = rsbKey.value;
  const session = rightSidebarSession(key);
  const memberTabs = session.tabs.filter((tab) => tab.kind === "team-member" || tab.kind === "team-host");
  if (memberTabs.length > 0) {
    const lastKey = teamLastMemberByLead.get(key);
    const target = memberTabs.find((tab) => memberKeyForTab(tab) === lastKey)
      ?? memberTabs.find((tab) => tab.id === session.activeTabId)
      ?? memberTabs[0]!;
    activateRightSidebarTab(key, target.id);
    openRightSidebarPanel();
    return;
  }
  const lastMemberKey = teamLastMemberByLead.get(key);
  const member = (lastMemberKey ? teamMemberByKey(lastMemberKey) : undefined)
    ?? teamMembers.value[0];
  if (member) openTeamMemberTab(member, { activate: true });
  else setRightSidebarOpen(key, true);
}

function capturePanelTrigger(): void {
  const active = document.activeElement;
  panelReturnFocus = active instanceof HTMLElement
    && active !== document.body
    && active.getAttribute("data-test") !== "workbench-team-toggle"
    ? active
    : null;
}

function focusAfterPanelClose(): void {
  const target = panelReturnFocus;
  panelReturnFocus = null;
  const focusTarget = (): void => {
    const selectors = isMobile.value
      ? ['mobile-team-add', 'mobile-team-back', 'mobile-team-title', 'mobile-team-create-worker']
      : ['right-sidebar-empty-create-worker', 'right-sidebar-add', 'workbench-team-toggle'];
    let fallback: HTMLElement | null = null;
    for (const testId of selectors) {
      fallback = document.querySelector<HTMLElement>(`[data-test="${testId}"]`);
      if (fallback) break;
    }
    const next = target?.isConnected ? target : fallback;
    next?.focus({ preventScroll: true });
  };
  void nextTick(() => {
    focusTarget();
    void nextTick(focusTarget);
  });
}

function onTeamCreateWorker(): void {
  if (!teamLeadScope.value || teamActionBusy.value) return;
  capturePanelTrigger();
  newWorkerPanelOpen.value = true;
}

function openPresetPanel(): void {
  if (!teamLeadScope.value) return;
  capturePanelTrigger();
  presetPanelOpen.value = true;
}

function openSavePresetPanel(): void {
  if (!teamLeadScope.value || !teamCanSavePreset.value) return;
  capturePanelTrigger();
  savePresetPanelOpen.value = true;
}

function onNewWorkerClosed(): void {
  newWorkerPanelOpen.value = false;
  focusAfterPanelClose();
}

function onNewWorkerCreated(payload: {
  member: TeamMember;
  thread?: unknown;
  initialTaskSent: boolean;
  initialTaskFailed: boolean;
  initialTaskError?: string;
  restoredTask?: string;
  permissionUpdateError?: string;
}): void {
  newWorkerPanelOpen.value = false;
  panelReturnFocus = null;
  const member = payload.member;
  upsertTeamMember(member);
  teamAgentUnavailable.value = "";
  void refreshTeamContext({ quiet: true });
  const createdKey = memberKey(member);
  pendingTeamFocusId = createdKey;
  if (payload.initialTaskFailed && payload.restoredTask) {
    // Restore into the member's composer storage before its pane mounts: the
    // composer owns the draft storage, so it shows the kept task immediately.
    const namespace = store.recentNamespace() ?? "local";
    const draftKey = createdKey;
    try {
      localStorage.setItem(`xacpx.thread.draft:${encodeURIComponent(namespace)}.${draftKey}`, payload.restoredTask);
    } catch {
      // Storage failures must not hide the created member.
    }
  }
  let tabId = "";
  if (isMobile.value) {
    mobileTeamView.value = "member";
    openMobileMemberLayer(createdKey);
  } else {
    tabId = openTeamMemberTab(member, { focus: false, activate: true });
  }
  if (payload.permissionUpdateError) {
    pluginHost.toast(payload.permissionUpdateError, { tone: "error", duration: 6_000 });
  }
  if (payload.initialTaskFailed) {
    focusTeamMemberComposer(createdKey, { pending: true });
    const detail = payload.initialTaskError ? `: ${payload.initialTaskError}` : "";
    pluginHost.toast(ui(
      `Worker 已创建，但初始任务发送失败${detail}。任务已放回成员的输入框。`,
      `Worker created, but the first task failed to send${detail}. The task was restored to the member's composer.`,
    ), { tone: "error", duration: 8_000 });
  } else if (payload.initialTaskSent) {
    pendingTeamFocusId = "";
    void nextTick(() => {
      if (isMobile.value) {
        const target = document.querySelector<HTMLElement>('[data-test="mobile-team-title"]')
          ?? document.querySelector<HTMLElement>('[data-test="mobile-team-back"]');
        target?.focus({ preventScroll: true });
      } else if (tabId) {
        Array.from(document.querySelectorAll<HTMLElement>('[data-test="right-sidebar-tab"]'))
          .find((element) => element.dataset.tabId === tabId)?.focus({ preventScroll: true });
      }
    });
  } else {
    focusTeamMemberComposer(createdKey, { pending: true });
  }
}

function onPresetPanelClosed(): void {
  presetPanelOpen.value = false;
  void refreshTeamContext({ quiet: true });
  focusAfterPanelClose();
}

function onPresetMemberCreated(payload: { member: TeamMember }): void {
  upsertTeamMember(payload.member);
  teamAgentUnavailable.value = "";
  void refreshTeamContext({ quiet: true });
}

function onPresetOpenMember(member: TeamMember): void {
  presetPanelOpen.value = false;
  void refreshTeamContext({ quiet: true });
  panelReturnFocus = null;
  const key = memberKey(member);
  if (!teamMemberByKey(key)) upsertTeamMember(member);
  pendingTeamFocusId = key;
  if (isMobile.value) {
    mobileTeamView.value = "member";
    openMobileMemberLayer(key);
    focusTeamMemberComposer(key, { pending: true });
  } else {
    openTeamMemberTab(member, { focus: true, activate: true });
  }
}

function onSavePresetClosed(): void {
  savePresetPanelOpen.value = false;
  focusAfterPanelClose();
}

function onSavePresetSaved(): void {
  savePresetPanelOpen.value = false;
  panelReturnFocus = null;
  pluginHost.toast(ui("团队模板已保存", "Team template saved"), { tone: "info", duration: 4_000 });
  focusAfterPanelClose();
}

const mobileRoleMember = computed(() => teamMemberByKey(mobileRoleMemberId.value) ?? null);

function openMobileRoleInfo(member: TeamMember): void {
  mobileRoleReturnFocus.value = mobileDetachTrigger(member);
  mobileTeamMenuId.value = "";
  mobileTeamListRowMenu.value = "";
  mobileRoleMemberId.value = memberKey(member);
}

function closeMobileRoleInfo(): void {
  const target = mobileRoleReturnFocus.value;
  mobileRoleMemberId.value = "";
  mobileRoleReturnFocus.value = null;
  void nextTick(() => {
    if (target?.isConnected) {
      target.focus({ preventScroll: true });
      return;
    }
    const fallback = document.querySelector<HTMLElement>(
      '[data-test="mobile-team-more"], [data-test="mobile-team-list-row-more"], [data-test="mobile-team-back"], [data-test="mobile-team-title"]',
    );
    fallback?.focus({ preventScroll: true });
  });
}

function openTeamPicker(): void {
  if (!teamLeadScope.value) return;
  if (isMobile.value) {
    mobileTeamView.value = "picker";
  } else {
    teamPickerOpen.value = true;
  }
}

function onTeamMemberAttached(payload: { member: TeamMember; alreadyMember: boolean }): void {
  upsertTeamMember(payload.member);
  teamPickerOpen.value = false;
  mobileTeamView.value = "member";
  void refreshTeamContext({ quiet: true });
  if (isMobile.value) {
    openMobileMemberLayer(memberKey(payload.member));
  } else {
    openTeamMemberTab(payload.member, { activate: true });
  }
}

function onTeamMemberActivated(payload: { member: TeamMember }): void {
  teamPickerOpen.value = false;
  mobileTeamView.value = "member";
  void refreshTeamContext({ quiet: true });
  if (isMobile.value) {
    openMobileMemberLayer(memberKey(payload.member));
  } else {
    openTeamMemberTab(payload.member, { activate: true });
  }
}

function onTeamConfigureAgents(): void {
  window.location.assign("/settings#agents");
}

function onTeamMemberCloseTab(tabId: string): void {
  const key = rsbKey.value;
  const session = rightSidebarSession(key);
  const index = session.tabs.findIndex((tab) => tab.id === tabId);
  const tab = index >= 0 ? session.tabs[index] : undefined;
  if (tab) {
    pendingDetachTab = {
      key,
      tabId,
      index,
      title: tab.title ?? "",
      state: { ...tab.state },
    };
  }
  onRsbClose(tabId);
}

function restoreTeamMemberTab(
  tab: { key: string; title: string; state: Record<string, unknown>; index: number },
  options: { activate?: boolean } = {},
): string {
  const { key, title, state, index } = tab;
  if (key !== rsbKey.value) return "";
  const memberThreadId = typeof state.memberThreadId === "string" ? state.memberThreadId : "";
  const instanceId = typeof state.instanceId === "string" ? state.instanceId : "";
  const label = typeof state.label === "string" ? state.label : title;
  const kind = state.kind === "worker" ? "worker" : "partner";
  const created = addOrFocusTeamMemberTab(key, {
    leadThreadId: typeof state.leadThreadId === "string" ? state.leadThreadId : (teamLeadScope.value?.threadId ?? ""),
    memberThreadId,
    instanceId,
    kind,
    label,
  });
  const session = rightSidebarSession(key);
  const currentIndex = session.tabs.findIndex((entry) => entry.id === created.id);
  const targetIndex = Math.max(0, Math.min(index, session.tabs.length - 1));
  if (currentIndex >= 0 && currentIndex !== targetIndex) {
    reorderRightSidebarTabs(key, currentIndex, targetIndex);
  }
  if (options.activate !== false) activateRightSidebarTab(key, created.id);
  setRightSidebarOpen(key, true);
  return created.id;
}

function onTeamMemberDetached(payload: {
  member: TeamMember;
  leadScope: ThreadScope;
  memberScope: ThreadScope;
  undo: () => Promise<TeamMember>;
}): void {
  const detachedKey = memberKey(payload.member);
  const pending = pendingDetachTab && pendingDetachTab.key === scopeKey(payload.leadScope)
    && memberScopeKeyOf(
      String(pendingDetachTab.state.instanceId ?? ""),
      String(pendingDetachTab.state.memberThreadId ?? ""),
    ) === detachedKey
    ? pendingDetachTab
    : null;
  pendingDetachTab = null;
  pendingLocalDetaches.delete(detachedKey);
  removeTeamMember(detachedKey);
  void refreshTeamContext({ quiet: true });
  focusRightSidebarAfterMemberRemoval();
  const tabToRestore = pending ?? {
    key: scopeKey(payload.leadScope),
    tabId: "",
    index: rightSidebarSession(scopeKey(payload.leadScope)).tabs.length,
    title: payload.member.label,
    state: {
      leadThreadId: payload.leadScope.threadId,
      memberThreadId: payload.member.memberThreadId,
      instanceId: teamMemberInstanceId(payload.member),
      kind: payload.member.kind,
      label: payload.member.label,
    },
  };
  pluginHost.toast(ui(`${payload.member.label} 已移出团队`, `${payload.member.label} removed from team`), {
    key: `team-detach:${detachedKey}`,
    tone: "info",
    duration: 8_000,
    action: {
      label: ui("撤销", "Undo"),
      run: () => {
        void payload.undo().then((member) => {
          upsertTeamMember(member);
          const restoredTabId = restoreTeamMemberTab({
            ...tabToRestore,
            title: member.label,
            state: {
              ...tabToRestore.state,
              leadThreadId: payload.leadScope.threadId,
              memberThreadId: member.memberThreadId,
              instanceId: teamMemberInstanceId(member),
              kind: member.kind,
              label: member.label,
            },
          }, { activate: true });
          void refreshTeamContext({ quiet: true });
          void nextTick(() => {
            const tab = Array.from(document.querySelectorAll<HTMLElement>('[data-test="right-sidebar-tab"]'))
              .find((element) => element.dataset.tabId === restoredTabId);
            tab?.focus({ preventScroll: true });
          });
        }).catch((error) => {
          pluginHost.toast(
            teamRoleErrorText(error, activeLocale.value, error instanceof Error ? error.message : String(error)),
            { tone: "error", duration: 6_000 },
          );
        });
      },
    },
  });
}

function onTeamMemberOpenMain(payload: { leadScope: ThreadScope; memberScope: ThreadScope }): void {
  if (isMobile.value || mainSwap.value) return;
  if (!activeScope.value || !sameScope(activeScope.value, payload.leadScope)) return;
  const member = teamMemberForThread(payload.memberScope.threadId, payload.memberScope.instanceId)
    ?? teamMemberForThread(payload.memberScope.threadId);
  if (!member) return;
  const key = scopeKey(payload.leadScope);
  const session = rightSidebarSession(key);
  const openMemberKey = memberKey(member);
  const index = session.tabs.findIndex((tab) => tab.kind === "team-member"
    && memberKeyForTab(tab) === openMemberKey);
  const existing = index >= 0 ? session.tabs[index] : undefined;
  if (existing) closeRightSidebarTab(key, existing.id);
  const hostTitle = ui("主持", "Host");
  addRightSidebarTab(key, "team-host", {
    title: hostTitle,
    state: {
      leadThreadId: payload.leadScope.threadId,
      instanceId: payload.leadScope.instanceId,
      label: teamTitleFor(payload.leadScope) || ui("主持", "Host"),
    },
    activate: true,
  });
  setRightSidebarOpen(key, true);
  mainSwap.value = {
    leadScope: { ...payload.leadScope },
    memberScope: { ...payload.memberScope },
    member,
    tabTitle: existing?.title ?? member.label,
    tabState: existing ? { ...existing.state } : {
      leadThreadId: payload.leadScope.threadId,
      memberThreadId: member.memberThreadId,
      instanceId: teamMemberInstanceId(member),
      kind: member.kind,
      label: member.label,
    },
    tabIndex: index >= 0 ? index : Math.max(0, session.tabs.length - 1),
  };
  void nextTick(() => {
    document.querySelector<HTMLElement>('[data-test="team-host-return"]')?.focus({ preventScroll: true });
  });
}

function swapBackToLead(): void {
  const swap = mainSwap.value;
  if (!swap) return;
  const key = scopeKey(swap.leadScope);
  const hostTab = rightSidebarSession(key).tabs.find((tab) => tab.kind === "team-host");
  if (hostTab) closeRightSidebarTab(key, hostTab.id);
  mainSwap.value = null;
  const tabId = restoreTeamMemberTab({
    key,
    title: swap.tabTitle,
    state: { ...swap.tabState, label: swap.member.label, kind: swap.member.kind },
    index: swap.tabIndex,
  }, { activate: true });
  void nextTick(() => {
    const tab = document.querySelector<HTMLElement>(`[role="tab"][data-tab-id="${tabId}"]`);
    (tab ?? document.querySelector<HTMLElement>('[data-test="right-sidebar-tab"][aria-selected="true"]'))?.focus({ preventScroll: true });
  });
}

function onTeamDispatchInspect(dispatch: TeamDispatch): void {
  const dispatchScope = dispatchMemberScope(dispatch);
  const member = teamMemberForThread(dispatch.memberThreadId, dispatchScope.instanceId)
    ?? teamMemberForThread(dispatch.memberThreadId);
  if (!member) return;
  const target = dispatch.status === "needs_approval"
    ? "approval"
    : dispatch.status === "failed"
      ? "error"
      : "member";
  openTeamMemberById(memberKey(member), { target });
}

function openMobileMemberLayerFromTopbar(): void {
  if (!teamLeadScope.value) return;
  const last = mobileTeamActiveId.value || teamLastMemberByLead.get(rsbKey.value) || "";
  const member = teamMemberByKey(last) ?? teamMembers.value[0];
  if (member) openMobileMemberLayer(memberKey(member));
  else {
    mobileTeamView.value = "list";
    mobileTeamLayerOpen.value = true;
    void nextTick(() => mobileTeamBackRef.value?.focus());
  }
}

function openMobileMemberLayer(key: string, view: "member" | "list" = "member"): void {
  const member = teamMemberByKey(key) ?? teamMemberForThread(key);
  if (!member) return;
  const memberKeyValue = memberKey(member);
  mobileTeamLayerOpen.value = true;
  mobileTeamView.value = view;
  mobileTeamActiveId.value = memberKeyValue;
  teamLastMemberByLead.set(rsbKey.value, memberKeyValue);
  if (!mobileTeamVisited.value.includes(memberKeyValue)) {
    mobileTeamVisited.value = [...mobileTeamVisited.value, memberKeyValue];
  }
  void nextTick(() => mobileTeamBackRef.value?.focus());
}

function closeMobileTeamLayer(): void {
  mobileTeamLayerOpen.value = false;
  mobileTeamView.value = "list";
  mobileTeamMenuId.value = "";
  mobileTeamListRowMenu.value = "";
  mobileTeamAddOpen.value = false;
  mobileTeamDetach.value = null;
  mobileDetachReturnFocus = null;
  pendingTeamFocusId = "";
  teamComposerFocusToken += 1;
  void nextTick(() => {
    document.querySelector<HTMLElement>('[data-test="mobile-team-open"]')?.focus({ preventScroll: true });
  });
}

function mobileTeamBack(): void {
  if (mobileTeamView.value === "picker") {
    mobileTeamView.value = teamMembers.value.length ? "member" : "list";
    void nextTick(() => mobileTeamBackRef.value?.focus());
    return;
  }
  if (mobileTeamView.value === "list" || mobileTeamView.value === "member") {
    closeMobileTeamLayer();
  }
}

function onMobileTeamSwitch(key: string): void {
  openMobileMemberLayer(key);
  mobileTeamMenuId.value = "";
  mobileTeamListRowMenu.value = "";
}

function mobileDetachTrigger(member: TeamMember): HTMLElement | null {
  if (mobileTeamMenuId.value) {
    return document.querySelector<HTMLElement>('[data-test="mobile-team-more"]');
  }
  if (mobileTeamListRowMenu.value === memberKey(member)) {
    return Array.from(document.querySelectorAll<HTMLElement>('[data-test="mobile-team-list-row-more"]'))
      .find((button) => (button.dataset.memberScopeKey ?? button.dataset.memberId) === memberKey(member)) ?? null;
  }
  return document.querySelector<HTMLElement>('[data-test="mobile-team-more"]')
    ?? document.querySelector<HTMLElement>('[data-test="mobile-team-back"]');
}

function requestMobileDetach(member: TeamMember): void {
  mobileDetachReturnFocus = mobileDetachTrigger(member);
  mobileTeamMenuId.value = "";
  mobileTeamListRowMenu.value = "";
  const active = store.activeTurn(teamScopeFor(member));
  if (active) {
    mobileTeamDetach.value = { member, stopActiveTurn: false, busy: false, error: "" };
    return;
  }
  void performMobileDetach(member, false);
}

function cancelMobileTeamDetach(): void {
  if (mobileTeamDetach.value?.busy) return;
  mobileTeamDetach.value = null;
  const trigger = mobileDetachReturnFocus;
  mobileDetachReturnFocus = null;
  void nextTick(() => {
    if (trigger?.isConnected) {
      trigger.focus({ preventScroll: true });
      return;
    }
    const fallback = document.querySelector<HTMLElement>('[data-test="mobile-team-more"], [data-test="mobile-team-back"], [data-test="mobile-team-title"]');
    fallback?.focus({ preventScroll: true });
  });
}

async function performMobileDetach(member: TeamMember, stopActiveTurn: boolean): Promise<void> {
  const lead = teamLeadScope.value;
  if (!lead) return;
  if (mobileTeamDetach.value) {
    mobileTeamDetach.value.busy = true;
    mobileTeamDetach.value.error = "";
  }
  try {
    await detachTeamMember(store, {
      instanceId: lead.instanceId,
      leadThreadId: lead.threadId,
      memberThreadId: member.memberThreadId,
      ...(stopActiveTurn ? { stopActiveTurn: true } : {}),
    });
    mobileTeamDetach.value = null;
    mobileDetachReturnFocus = null;
    const key = memberKey(member);
    const wasActive = mobileTeamActiveId.value === key;
    const wasMemberView = mobileTeamView.value === "member";
    removeTeamMember(key);
    void refreshTeamContext({ quiet: true });
    pluginHost.toast(ui(`${member.label} 已移出团队`, `${member.label} removed from team`), {
      key: `team-detach:${key}`,
      tone: "info",
      duration: 8_000,
      action: {
        label: ui("撤销", "Undo"),
        run: () => {
          const memberExecutionInstanceId = teamMemberInstanceId(member);
          void attachRoleSnapshotForMember(store, member, activeLocale.value)
            .then((roleSnapshot) => attachTeamMember(store, {
              instanceId: lead.instanceId,
              leadThreadId: lead.threadId,
              memberThreadId: member.memberThreadId,
              ...(memberExecutionInstanceId !== lead.instanceId ? { memberInstanceId: memberExecutionInstanceId } : {}),
              label: member.label,
              ...roleSnapshot,
            }))
            .then((result) => {
              upsertTeamMember(result.member);
              void refreshTeamContext({ quiet: true });
              if (isMobile.value) openMobileMemberLayer(memberKey(result.member));
            }).catch((error) => {
              pluginHost.toast(teamRoleErrorText(error, activeLocale.value, error instanceof Error ? error.message : String(error)), { tone: "error", duration: 6_000 });
            });
        },
      },
    });
    if (!teamMembers.value.length) {
      closeMobileTeamLayer();
    } else if (wasActive && wasMemberView) {
      const next = teamMembers.value[0];
      if (next) openMobileMemberLayer(memberKey(next));
    }
  } catch (error) {
    if (mobileTeamDetach.value) {
      mobileTeamDetach.value.busy = false;
      mobileTeamDetach.value.error = error instanceof Error ? error.message : String(error);
    }
  }
}

function stopMobileMemberTurn(member: TeamMember): void {
  mobileTeamMenuId.value = "";
  mobileTeamListRowMenu.value = "";
  const scope = teamScopeFor(member);
  const turn = store.activeTurn(scope);
  if (!turn) return;
  void store.cancel(scope, { runId: turn.turnId }).catch((error) => {
    pluginHost.toast(error instanceof Error ? error.message : String(error), { tone: "error", duration: 6_000 });
  });
}

function openMobileMemberList(): void {
  if (!mobileTeamLayerOpen.value) {
    mobileTeamLayerOpen.value = true;
    mobileTeamVisited.value = mobileTeamActiveId.value ? [mobileTeamActiveId.value] : [];
  }
  mobileTeamView.value = "list";
  mobileTeamMenuId.value = "";
  void nextTick(() => mobileTeamBackRef.value?.focus());
}

watch(isMobile, (mobile) => {
  if (!mobile && mobileTeamLayerOpen.value) {
    mobileTeamLayerOpen.value = false;
    mobileTeamView.value = "list";
    mobileTeamMenuId.value = "";
    mobileTeamDetach.value = null;
  }
});

const teamContextVisible = computed(() => {
  if (isMobile.value) return mobileTeamLayerOpen.value;
  return rsbOpen.value && teamMemberTabsVisible.value;
});

const teamMemberInfoByKey = computed(() => new Map(teamMemberTabsInfo.value.map((info) => [
  memberScopeKeyOf(info.instanceId, info.memberThreadId),
  info,
])));
const mobileTeamVisitedMembers = computed(() => mobileTeamVisited.value
  .map((key) => teamMemberByKey(key))
  .filter((member): member is TeamMember => Boolean(member)));
const activeMobileTeamMember = computed(() => teamMemberByKey(mobileTeamActiveId.value) ?? null);
function memberStateCopy(state: TeamMemberState): string {
  if (state === "needs_approval") return ui("待审批", "Needs approval");
  if (state === "failed") return ui("异常", "Failed");
  if (state === "running") return ui("运行中", "Running");
  if (state === "completed") return ui("已完成", "Completed");
  return ui("空闲", "Idle");
}
function memberStateOf(member: TeamMember): TeamMemberState {
  return teamMemberStatus.value[memberKey(member)] ?? "idle";
}
function memberAvatarOf(member: TeamMember) {
  return teamMemberInfoByKey.value.get(memberKey(member))?.avatar;
}
function memberDriverOf(member: TeamMember): string {
  return teamMemberInfoByKey.value.get(memberKey(member))?.driver ?? "";
}
function memberMachineOf(member: TeamMember): { name: string; offline: boolean } | null {
  const leadId = teamLeadScope.value?.instanceId || member.instanceId;
  const executionInstanceId = teamMemberInstanceId(member);
  if (!leadId || executionInstanceId === leadId) return null;
  if (!isTeamMultiMachine(store, leadId)) return null;
  const choice = teamMachineChoice(store, leadId, executionInstanceId, activeLocale.value);
  return {
    name: machineDisplayName(choice, executionInstanceId, activeLocale.value),
    offline: !choice || choice.online !== true,
  };
}
function memberTypeCopy(member: TeamMember): string {
  if (member.kind === "worker") {
    const roleName = member.roleName?.trim();
    return roleName || "Worker";
  }
  return ui("伙伴", "Partner");
}

function memberMetaCopy(member: TeamMember): string {
  let base = `${memberStateCopy(memberStateOf(member))} · ${memberTypeCopy(member)}`;
  if (member.kind === "worker" && member.readOnly === true) {
    base = `${base} · ${ui("只读", "Read-only")}`;
  }
  const machine = memberMachineOf(member);
  if (machine) base = `${base} · ${machine.name}`;
  return base;
}
function memberIsActiveTurn(member: TeamMember): boolean {
  return Boolean(store.activeTurn(teamScopeFor(member)));
}
const teamToastHidden = computed(() => isMobile.value && (
  mobileTeamLayerOpen.value
  || mobileTeamMenuId.value !== ""
  || mobileTeamListRowMenu.value !== ""
  || Boolean(mobileTeamDetach.value)
  || teamPickerOpen.value
));


function onRsbResize(width: number): void {
  // Streaming a drag: update memory only, one storage write per drag.
  setRightSidebarWidth(rsbKey.value, width, window.innerWidth, { persist: false });
}

function onRsbResizeEnd(): void {
  setRightSidebarWidth(rsbKey.value, rsbSession.value.width, window.innerWidth);
}

function onRsbPatchState(tabId: string, patch: Record<string, unknown>): void {
  // A tab unmounting during a conversation switch flushes its last scroll
  // after rsbKey already points at the new conversation: route that patch
  // back to the scope that still owns the tab.
  const owner = rsbTabs.value.some((tab) => tab.id === tabId) ? rsbKey.value : rsbTabOwners.get(tabId);
  if (owner) patchRightSidebarTabState(owner, tabId, patch);
}

function onRsbTitleChange(tabId: string, title: string): void {
  setRightSidebarTabTitle(rsbKey.value, tabId, title);
}

function onRightSidebarViewportResize(): void {
  setRightSidebarViewport(window.innerWidth);
}

function onRsbToggleMaximize(): void {
  setRightSidebarMaximized(rsbKey.value, !rsbSession.value.maximized);
}

/** Mobile keeps the drawer's own live list: leaving the drawer releases it. */
watch(
  () => [isMobile.value, tool.value === "terminal", activeScope.value ? scopeKey(activeScope.value) : null] as const,
  ([mobile, live, key]) => {
    if (!mobile) return;
    if (!live) {
      terminalScopes.value = [];
      return;
    }
    if (!key) return;
    const scope = activeScope.value;
    if (scope && !terminalScopes.value.some((candidate) => scopeKey(candidate) === key)) {
      terminalScopes.value = [...terminalScopes.value, { instanceId: scope.instanceId, threadId: scope.threadId }];
    }
  },
  { immediate: true },
);

const slots = useSlots();
/** Whether this instance can actually produce a desktop picture right now. */
const desktopStreamDecision = ref<DesktopEntryDecision | null>(null);
/** A desktop panel is only offered when this conversation (or a host slot) can
 *  actually show one — the menu never lists a control that would do nothing. */
const desktopAvailable = computed(() => desktopPluginOn.value
  && (Boolean(activeScope.value) || Boolean(slots.desktop))
  && desktopEntryVisible(desktopStreamDecision.value));

// One shared probe decides for the menu and the mobile sheet alike: `none`
// hides the entry on both, `legacy` keeps it (and goes straight to the tunnel).
watch(
  () => activeScope.value?.instanceId,
  async (instanceId) => {
    if (!instanceId) {
      desktopStreamDecision.value = null;
      return;
    }
    const decision = await loadDesktopEntry((name, input) => store.rpc(name, input), instanceId);
    if (instanceId !== activeScope.value?.instanceId) return;
    desktopStreamDecision.value = decision;
  },
  { immediate: true },
);
// Plugin UI is per instance: switching conversations on another machine must
// reload its plugins and never keep the previous instance's registrations. The
// confirmed instance is recorded before the refresh so a no-arg gate read (the
// built-in activation filter, settings cards) follows the switch immediately
// instead of gating by the machine we just left.
watch(() => activeScope.value?.instanceId ?? null, (instanceId) => {
  store.setPluginGateConfirmedInstance(instanceId);
  if (!safeMode && !authGate.value) void pluginHost.refresh();
});
// Record the initial confirmed instance without a second refresh: onMounted
// above already refreshes once.
store.setPluginGateConfirmedInstance(activeScope.value?.instanceId ?? null);
/* -------------------------------------------------------------------------
 * Gate reactions. Turning a plugin off must not leave a surface stranded: an
 * open tool panel closes back to the conversation, a stranded mobile team layer
 * closes, and a member tab's main-pane swap returns to the Lead. Nothing here
 * deletes data: stored tabs and member conversations stay exactly where they
 * are, so re-enabling the plugin restores the same view in place.
 * ---------------------------------------------------------------------- */
function focusConversationAfterGate(): void {
  void nextTick(() => {
    const active = document.activeElement;
    if (active && active !== document.body && !active.closest("#right-sidebar")) return;
    document.querySelector<HTMLElement>('[data-test="composer-input"], [data-test="thread-composer-input"]')
      ?.focus({ preventScroll: true });
  });
}
watch(desktopPluginOn, (on) => {
  if (on) return;
  if (tool.value !== "desktop") return;
  tool.value = null;
  focusConversationAfterGate();
});
watch(terminalPluginOn, (on) => {
  if (on) return;
  // Every live terminal belongs to this one block. Dropping the entries unmounts
  // their `ThreadTerminal`, which is what releases the PTY subscription and the
  // ResizeObserver: a `v-show`-hidden terminal keeps both and can still emit
  // `terminal.resize` for a zero-size host.
  dropLiveTerminals(() => true);
  // The mobile drawer renders this conversation's terminal.
  if (tool.value !== "terminal") return;
  tool.value = null;
  focusConversationAfterGate();
});
watch(schedulerPluginOn, (on) => {
  if (on || !tasksOpen.value) return;
  tasksOpen.value = false;
  focusConversationAfterGate();
});
watch(filesPluginOn, (on) => {
  if (on) return;
  if (filesOpen.value) filesOpen.value = false;
  // The desktop file tab is unmounted by the gate; mobile's full-screen drawer
  // is the one thing that has to close explicitly.
  if (!isMobile.value) return;
  focusConversationAfterGate();
});
watch(teamPluginOn, (on) => {
  if (on) return;
  if (newWorkerPanelOpen.value) newWorkerPanelOpen.value = false;
  if (presetPanelOpen.value) presetPanelOpen.value = false;
  if (savePresetPanelOpen.value) savePresetPanelOpen.value = false;
  if (mobileTeamLayerOpen.value) mobileTeamLayerOpen.value = false;
  // A member occupying the main pane hands it back to the Lead conversation.
  if (mainSwap.value) swapBackToLead();
});
/** A gated tab can only be unmounted while it was the active one: keep the
 *  reader on a surface that still exists, or collapse to the conversation when
 *  nothing is left. The stored tab row is never touched, so a re-enable puts the
 *  same tab back in the same slot. */
watch([() => gatedRsbKinds.value.join("|"), rsbKey], () => {
  if (isMobile.value) return;
  if (!rsbOpen.value) return;
  const stored = rsbSession.value.activeTabId;
  if (!stored) return;
  if (rsbVisibleTabs.value.some((tab) => tab.id === stored)) return;
  // The nearest surviving tab to the right of the gated one's slot, else the
  // nearest to the left. Indexing the filtered list with the full-list index
  // could skip a neighbour when more than one kind is gated at once.
  const index = rsbTabs.value.findIndex((tab) => tab.id === stored);
  const visibleIds = new Set(rsbVisibleTabs.value.map((tab) => tab.id));
  let fallback: RightSidebarTabState | undefined;
  if (index >= 0) {
    for (let cursor = index + 1; cursor < rsbTabs.value.length && !fallback; cursor += 1) {
      if (visibleIds.has(rsbTabs.value[cursor]!.id)) fallback = rsbTabs.value[cursor];
    }
    for (let cursor = index - 1; cursor >= 0 && !fallback; cursor -= 1) {
      if (visibleIds.has(rsbTabs.value[cursor]!.id)) fallback = rsbTabs.value[cursor];
    }
  }
  fallback ??= rsbVisibleTabs.value[0];
  if (fallback) {
    // Same ordering rule the close path uses (next slot, then previous), but
    // without deleting the gated row: this is a view change, not a close.
    setRightSidebarOpen(rsbKey.value, true);
    rsbSession.value.activeTabId = fallback.id;
    return;
  }
  collapseRightSidebarPanel();
  focusRightSidebarToggleAfterCollapse();
});

const activeTitle = computed(() => {
  const scope = activeScope.value;
  return scope ? store.pane(scope)?.thread?.title ?? scope.threadId : "Workbench";
});
const activeThread = computed(() => activeScope.value ? store.pane(activeScope.value)?.thread ?? null : null);
const activeDriver = computed(() => {
  const thread = activeThread.value;
  const scope = activeScope.value;
  return thread && scope ? store.driverForThread(thread, scope.instanceId) : undefined;
});
const activeAvatar = computed(() => {
  const thread = activeThread.value;
  const scope = activeScope.value;
  return thread && scope
    ? resolveThreadBotIdentity(thread, (id: string) => store.threadById?.(scope.instanceId, id), store.pane(scope)?.events ?? []).avatar
    : undefined;
});
const activeMembers = computed<AvatarMember[]>(() => {
  const thread = activeThread.value;
  const scope = activeScope.value;
  if (!thread || !scope) return [];
  const pane = store.pane(scope);
  return threadAvatarMembers(thread, pane?.members ?? [], pane?.events ?? []);
});
const hasPanes = computed(() => panes.value.length > 0);

/** The bar and pager share one meaning: an open interaction outranks a running
 *  turn, because the conversation is blocked on the reader. */
function paneActivity(scope: ThreadScope): "idle" | "running" | "pending" {
  if (store.pendingApprovalCount(scope) > 0) return "pending";
  const turn = store.activeTurn(scope);
  return turn && turn.state !== "terminal" ? "running" : "idle";
}
const activeActivity = computed(() => activeScope.value ? paneActivity(activeScope.value) : "idle");
const paneStatuses = computed(() => panes.value.map(paneActivity));
const mobileChrome = computed(() => isMobile.value && hasPanes.value && !tool.value && !pluginHost.activeView.value);
const visibleScope = computed(() => tool.value || pluginHost.activeView.value || centerFileVisible.value ? null : activeScope.value);
const activeSubtitle = computed(() => {
  const scope = activeScope.value;
  if (!scope) return "";
  const thread = store.pane(scope)?.thread;
  return [store.instanceNameFor(scope.instanceId), thread?.executionDriver ?? thread?.kind].filter(Boolean).join(" · ");
});
function retryConnection(): void {
  // Real, non-destructive recovery: refetch mounted panes, lists and instance
  // snapshots on the current session. Never reload the page and lose drafts.
  void store.resync();
}

const centerKey = computed(() => activeScope.value ? centerSessionKey(activeScope.value.instanceId, activeScope.value.threadId) : "");
const activeCenterId = computed(() => {
  void centerTabRevision();
  if (pluginHost.activeView.value) return `view:${pluginHost.activeView.value}`;
  if (!centerKey.value) return "chat";
  const active = centerActiveFor(centerKey.value);
  return active === "chat" || centerTabsFor(centerKey.value).some((tab) => tab.id === active) ? active : "chat";
});
const centerTabItems = computed<CenterTabDisplay[]>(() => {
  void centerTabRevision();
  const items: CenterTabDisplay[] = [{
    id: "chat",
    kind: "chat",
    title: activeTitle.value,
    closable: false,
  }];
  if (centerKey.value) {
    for (const tab of centerTabsFor(centerKey.value)) {
      items.push({
        id: tab.id,
        kind: tab.kind,
        title: tab.kind === "diff" ? `${basename(tab.path)} Δ` : basename(tab.path),
        path: tab.path,
        ...(tab.kind === "file" && tab.dirty ? { dirty: true } : {}),
        ...(tab.kind === "file" && tab.targetLine !== undefined ? { targetLine: tab.targetLine } : {}),
        ...(tab.kind === "file" && tab.targetRev !== undefined ? { targetRev: tab.targetRev } : {}),
        ...(tab.kind === "diff" && tab.staged ? { staged: true } : {}),
        closable: true,
        hint: tab.path + (tab.kind === "diff" ? ` · ${tab.staged ? i18n.global.t("files.staged") : i18n.global.t("files.changes")}` : ""),
      });
    }
  }
  for (const view of pluginHost.views.value) {
    items.push({
      id: `view:${view.id}`,
      kind: "view",
      title: view.title,
      closable: true,
      hint: view.title,
    });
  }
  return items;
});
const activeCenterTab = computed(() => centerTabItems.value.find((tab) => tab.id === activeCenterId.value));
const activeFileTab = computed(() => {
  const tab = activeCenterTab.value;
  return tab?.kind === "file" ? tab : null;
});
const activeDiffTab = computed(() => {
  const tab = activeCenterTab.value;
  return tab?.kind === "diff" ? tab : null;
});
const centerFileVisible = computed(() => Boolean(activeFileTab.value || activeDiffTab.value));
const centerStripVisible = computed(() => {
  void centerTabRevision();
  if (pluginHost.activeView.value) return true;
  if (!centerKey.value) return false;
  return centerTabsFor(centerKey.value).some((tab) => tab.kind === "file" || tab.kind === "diff");
});
/** The mobile home is the conversation list itself. The floating glass bar owns
 *  the top row; the list replaces the old empty landing that made people open a
 *  drawer to see their sessions. A plugin that explicitly overrides
 *  `home.empty` (or a really empty account, once the kind pages have loaded)
 *  still owns that surface. */
const SIDEBAR_KINDS: readonly ThreadKind[] = ["session", "direct", "group", "topic"];
const sidebarThreadCount = computed(() => {
  const ids = new Set(store.data.remoteInstances.map((instance) => instance.instanceId));
  for (const list of Object.values(store.data.lists)) {
    if (list.query.instanceId) ids.add(list.query.instanceId);
  }
  let count = 0;
  for (const id of ids) count += store.threadsForKinds(id, SIDEBAR_KINDS).length;
  return count;
});
const sidebarListsLoaded = computed(() => {
  if (store.data.instancesStatus !== "success") return false;
  const ids = [...new Set(store.data.remoteInstances.map((instance) => instance.instanceId))];
  return ids.every((id) => SIDEBAR_KINDS.every((kind) => store.threadListStatus(id, kind) === "success"));
});
const homeEmptyList = computed(() => sidebarListsLoaded.value && sidebarThreadCount.value === 0);
const homeEmptyOverridden = computed(() => {
  void pluginHost.revision.value;
  return pluginHost.hasOverride("home.empty");
});
const homeEmptySurface = computed(() => homeEmptyList.value || homeEmptyOverridden.value);
const workbenchViewOverridden = computed(() => {
  void pluginHost.revision.value;
  return pluginHost.hasOverride("workbench.view");
});
const mobileHomeIdle = computed(() => isMobile.value
  && !hasPanes.value
  && !tool.value
  && !pluginHost.activeView.value
  && !centerFileVisible.value);
const mobileHomeList = computed(() => mobileHomeIdle.value
  && !homeEmptyOverridden.value
  && !workbenchViewOverridden.value
  && !homeEmptyList.value);
const showHomeEmpty = computed(() => isMobile.value ? homeEmptySurface.value : !mobileHomeList.value);
const sidebarVisible = computed(() => isMobile.value ? mobileHomeList.value || mobileSidebarOpen.value : !sidebarCollapsed.value);
const mobileBarVisible = computed(() => isMobile.value && (mobileChrome.value || !hasPanes.value));
const rollbackParams = typeof window !== "undefined" ? new URLSearchParams(window.location.search) : new URLSearchParams();
const showWebShellRollback = computed(() => safeMode && rollbackParams.get("webShellRollback") === "1");
const rollbackReason = rollbackParams.get("reason") ?? "";
const workbenchState = computed<WorkbenchState>(() => ({
  safeMode,
  activeScope: activeScope.value,
  activeView: pluginHost.activeView.value,
  locale: activeLocale.value,
  theme: dark.value ? "dark" : "light",
}));
const workbenchContext = computed(() => ({
  state: workbenchState.value,
  scope: activeScope.value ?? undefined,
  thread: activeScope.value ? store.pane(activeScope.value)?.thread : undefined,
}));
const pluginHost: PluginUIHost = ensureSharedPluginUIHost({
  store,
  safeMode,
  getState: () => workbenchState.value,
  confirmedInstanceId: () => activeScope.value?.instanceId ?? null,
  onDisable: disablePlugin,
  onRepair: repairPlugin,
});
provide(PLUGIN_UI_HOST_KEY, pluginHost);
useMobileBack({
  pane: () => activeScope.value ? {
    kind: "pane",
    id: `pane:${scopeKey(activeScope.value)}`,
    close: () => closePane(focused.value),
  } : null,
  full: () => [
    ...(tool.value ? [{
      kind: "full" as const,
      id: `tool:${tool.value}`,
      close: () => { tool.value = null; },
    }] : []),
    ...(pluginHost.activeView.value ? [{
      kind: "full" as const,
      id: `view:${pluginHost.activeView.value}`,
      close: () => pluginHost.setActiveView(null),
    }] : []),
    ...(centerFileVisible.value ? [{
      kind: "full" as const,
      id: `center:${activeCenterId.value}`,
      close: () => { if (centerKey.value) setCenterActive(centerKey.value, "chat"); },
    }] : []),
  ],
});
const viewHost = ref<HTMLElement | null>(null);
const drawerHost = ref<HTMLElement | null>(null);
const rootAppHost = ref<HTMLElement | null>(null);
const rootEscapeCollapsed = ref(true);
let viewCleanup: (() => void) | undefined;
let drawerCleanup: (() => void) | undefined;
let rootCleanup: (() => void) | undefined;
let unsubscribePlugins: (() => void) | undefined;
let unsubscribeReconnect: (() => void) | undefined;

watch(activeScope, (scope) => {
  mobileDetailsOpen.value = false;
  emit("active-scope", scope);
}, { immediate: true });
watch(mobileChrome, (visible) => {
  if (!visible) mobileDetailsOpen.value = false;
});

watch(isMobile, (mobile) => {
  if (!mobile) {
    mobileSidebarOpen.value = false;
    mobileActionsOpen.value = false;
  } else {
    // The desktop topbar is gone, so its menu must not linger as an invisible layer.
    closeMore(false);
  }
});
// The home already shows the list; a returning home must not leave a drawer
// overlay or its backdrop behind. Leaving home must also not animate the list
// out to the side: the conversation replaces it, so the switch is instant.
watch(mobileHomeList, (home, wasHome) => {
  if (home) mobileSidebarOpen.value = false;
  else if (wasHome) {
    sidebarInstant.value = true;
    void nextTick(() => { sidebarInstant.value = false; });
  }
});

function sameScope(left: ThreadScope, right: ThreadScope): boolean {
  return scopeKey(left) === scopeKey(right);
}

function isTeamLeadScope(scope: ThreadScope): boolean {
  return !mainSwap.value && Boolean(teamLeadScope.value) && sameScope(scope, teamLeadScope.value!);
}

function mainScopeFor(scope: ThreadScope): ThreadScope {
  if (mainSwap.value && sameScope(scope, mainSwap.value.leadScope)) return mainSwap.value.memberScope;
  return scope;
}

function focus(index: number): void {
  if (index < 0 || index >= panes.value.length) return;
  focused.value = index;
  syncActiveWindowKeyFromPanes();
}

function openScope(scope: ThreadScope, split = false, expectedAccountEpoch?: number): void {
  if (mainSwap.value && !sameScope(scope, mainSwap.value.leadScope)) swapBackToLead();
  if (!isMobile.value) {
    openDesktopWindow(scope, expectedAccountEpoch);
    return;
  }
  const existing = panes.value.findIndex((candidate) => sameScope(candidate, scope));
  if (existing >= 0) {
    focus(existing);
  } else if (split || panes.value.length === 0) {
    panes.value = [...panes.value, scope];
    focused.value = panes.value.length - 1;
  } else {
    const next = [...panes.value];
    next[focused.value] = scope;
    panes.value = next;
  }
  store.rememberRecentThread(scope, undefined, expectedAccountEpoch);
  mobileSidebarOpen.value = false;
}

function threadRemoved(scope: ThreadScope): void {
  void closeWindowsNow([scope], { abortOnReleaseFailure: false });
}

function selectCenterTab(id: string): void {
  if (id === "chat") {
    pluginHost.setActiveView(null);
    if (centerKey.value) setCenterActive(centerKey.value, "chat");
    return;
  }
  if (id.startsWith("view:")) {
    pluginHost.setActiveView(id.slice("view:".length));
    return;
  }
  pluginHost.setActiveView(null);
  if (centerKey.value) setCenterActive(centerKey.value, id);
}

async function closeCenterTabById(id: string): Promise<void> {
  if (id === "chat") return;
  if (id.startsWith("view:")) {
    if (pluginHost.activeView.value === id.slice("view:".length)) pluginHost.setActiveView(null);
    return;
  }
  if (!centerKey.value) return;
  const key = centerKey.value;
  const tab = centerTabsFor(key).find((entry) => entry.id === id);
  if (!tab) return;
  if (centerTabDirty(key, id)) {
    const account = store.accountEpoch();
    const ok = await confirm({
      title: i18n.global.t("files.unsavedTitle"),
      message: i18n.global.t("files.unsavedBody", { name: basename(tab.path) }),
      confirmLabel: i18n.global.t("files.unsavedDiscard"),
      tone: "danger",
    });
    if (!ok || account !== store.accountEpoch()) return;
  }
  clearCenterDraft(key, id);
  closeCenterTab(key, id);
}

function closeActiveCenterTab(): void {
  if (activeCenterTab.value) void closeCenterTabById(activeCenterTab.value.id);
}

function openPanelFile(payload: { path: string; line?: number }): void {
  if (!centerKey.value) return;
  openCenterFile(centerKey.value, payload.path, payload.line);
  pluginHost.setActiveView(null);
  tool.value = null;
  if (isMobile.value) filesOpen.value = false;
}

function openPanelDiff(payload: { path: string; staged?: boolean }): void {
  if (!centerKey.value) return;
  openCenterDiff(centerKey.value, payload.path, payload.staged === true);
  pluginHost.setActiveView(null);
  tool.value = null;
  if (isMobile.value) filesOpen.value = false;
}

function onCenterReorder(draggedId: string, targetId: string): void {
  if (!centerKey.value) return;
  reorderCenterTab(centerKey.value, draggedId, targetId === CENTER_TAB_DROP_END ? CENTER_TAB_DROP_END : targetId);
}

function onFileDirty(dirty: boolean): void {
  if (!activeCenterTab.value || !centerKey.value) return;
  setCenterTabDirty(centerKey.value, activeCenterTab.value.id, dirty);
}

async function closePane(index: number): Promise<boolean> {
  const scope = panes.value[index];
  if (!scope) return false;
  if (!isMobile.value && windowTabs.value.some((candidate) => sameScope(candidate, scope))) {
    return requestCloseWindows([scopeKey(scope)]);
  }
  if (!(await confirmDirtyScopes([scope]))) return false;
  return closeWindowsNow([scope], { abortOnReleaseFailure: true });
}

function closeScope(scope: ThreadScope): void {
  void closeWindowsNow([scope], { abortOnReleaseFailure: false });
}

function onDragStart(index: number): void {
  dragFrom.value = index;
}

function onDrop(index: number): void {
  const from = dragFrom.value;
  dragFrom.value = null;
  if (from === null || from === index) return;
  const next = [...panes.value];
  const [moved] = next.splice(from, 1);
  next.splice(index, 0, moved);
  panes.value = next;
  focused.value = index;
  syncActiveWindowKeyFromPanes();
}

function openCreate(kind: CreateKind | null = defaultCreateKind.value, instanceId?: string): void {
  if (!kind) return;
  dialogKind.value = kind;
  dialogInstanceId.value = instanceId ?? activeScope.value?.instanceId ?? store.data.remoteInstances[0]?.instanceId ?? "";
  dialogOpen.value = true;
}

function created(payload: { scope: ThreadScope }): void {
  openScope(payload.scope, true);
  dialogOpen.value = false;
}

function createFromHome(kind: ThreadKind, instanceId: string): void {
  openCreate(kind, instanceId);
}

let deepLinkStarted = false;
let workbenchUnmounted = false;
const DEEP_LINK_QUERY_KEYS = ["instance", "thread", "instanceId", "sessionAlias", "topicId"] as const;

type ThreadAliasFields = {
  id: string;
  sessionAlias?: unknown;
  legacySessionAlias?: unknown;
  settings?: unknown;
};

function explicitThreadAliases(thread: ThreadAliasFields): string[] {
  const settings = thread.settings;
  const settingsAlias = settings && typeof settings === "object" && "sessionAlias" in settings
    ? (settings as { sessionAlias?: unknown }).sessionAlias
    : undefined;
  return [thread.sessionAlias, thread.legacySessionAlias, settingsAlias]
    .filter((alias): alias is string => typeof alias === "string" && alias.length > 0);
}

function openDeepLink(): void {
  if (deepLinkStarted || authGate.value || typeof window === "undefined") return;
  const params = new URLSearchParams(window.location.search);
  const instanceId = params.get("instance") ?? params.get("instanceId");
  const explicitThreadId = params.get("thread");
  const sessionAlias = params.get("sessionAlias");
  const topicId = params.get("topicId");
  const threadId = explicitThreadId ?? sessionAlias;
  if (!instanceId || !threadId) return;
  deepLinkStarted = true;
  const zh = activeLocale.value.startsWith("zh");
  const startedAtEpoch = store.accountEpoch();
  const stale = () => workbenchUnmounted || store.accountEpoch() !== startedAtEpoch;
  void (async () => {
    let resolvedThreadId = threadId;
    try {
      if (!explicitThreadId && sessionAlias) {
        await store.loadThreads({ instanceId, limit: 200 }).catch(() => undefined);
        if (stale()) return;
        const candidates = store.threadsFor(instanceId);
        const exactId = candidates.find((thread) => thread.id === sessionAlias);
        const aliasMatches = exactId
          ? []
          : candidates.filter((thread) => explicitThreadAliases(thread).includes(sessionAlias));
        if (!exactId && aliasMatches.length > 1) {
          pluginHost.toast(
            `${zh ? "无法唯一确定会话" : "Ambiguous conversation alias"} “${sessionAlias}” — ${zh ? "请从侧栏选择会话" : "choose it from the sidebar"}`,
            { tone: "error", duration: 6_000 },
          );
          return;
        }
        const match = exactId ?? aliasMatches[0];
        if (!match) {
          const titleMatches = candidates.filter((thread) => thread.title === sessionAlias);
          if (titleMatches.length > 0) {
            pluginHost.toast(
              `${zh ? "无法验证会话别名" : "Cannot verify conversation alias"} “${sessionAlias}” — ${zh ? "请从侧栏选择会话" : "choose it from the sidebar"}`,
              { tone: "error", duration: 6_000 },
            );
            return;
          }
          pluginHost.toast(`${zh ? "找不到会话" : "Conversation not found"} “${sessionAlias}”`, { tone: "error", duration: 6_000 });
          return;
        }
        resolvedThreadId = match.id;
      }
      await store.loadThread({ instanceId, threadId: resolvedThreadId });
      if (stale()) return;
      await adoptHomeEntry(DEEP_LINK_QUERY_KEYS);
      if (stale()) return;
      openScope({ instanceId, threadId: resolvedThreadId }, true, startedAtEpoch);
      // TOPIC-008: a topicId deep link lands inside the Bot tab in place.
      if (topicId && topicId !== resolvedThreadId) {
        void store.loadThread({ instanceId, threadId: topicId }).catch(() => undefined);
        if (isMobile.value) openScope({ instanceId, threadId: topicId });
        else if (!switchTopicInTab(activeWindowKey.value, topicId, instanceId)) openScope({ instanceId, threadId: topicId });
      }
    } catch {
      if (stale()) return;
      pluginHost.toast(`${zh ? "无法打开会话" : "Could not open conversation"} “${resolvedThreadId}”`, { tone: "error", duration: 6_000 });
    }
  })();
}

function openNotificationScope(scope: ThreadScope): void {
  tool.value = null;
  pluginHost.setActiveView(null);
  pluginHost.closeDrawer();
  if (mobileTeamLayerOpen.value) closeMobileTeamLayer();
  const key = centerSessionKey(scope.instanceId, scope.threadId);
  setCenterActive(key, "chat");
  openScope(scope);
}

async function openNotificationTeam(request: {
  scope: ThreadScope;
  memberThreadId?: string;
  memberInstanceId?: string;
  target?: "approval" | "error" | "member";
}): Promise<void> {
  openNotificationScope(request.scope);
  await nextTick();
  const lead = teamLeadScope.value;
  if (!lead || scopeKey(lead) !== scopeKey(request.scope)) return;
  await refreshTeamContext();
  const currentLead = teamLeadScope.value;
  if (!currentLead || scopeKey(currentLead) !== scopeKey(request.scope)) return;
  const requestedKey = request.memberThreadId && request.memberInstanceId
    ? memberScopeKeyOf(request.memberInstanceId, request.memberThreadId)
    : "";
  const member = requestedKey
    ? teamMemberByKey(requestedKey)
    : request.memberThreadId
      ? teamMemberForThread(request.memberThreadId)
      : undefined;
  if (member) {
    const key = memberKey(member);
    if (isMobile.value) {
      openMobileMemberLayer(key);
      if (request.target) focusTeamMemberTarget(key, request.target);
    } else {
      openTeamMemberById(key, { target: request.target ?? "member" });
    }
    return;
  }
  if (isMobile.value) {
    mobileTeamLayerOpen.value = true;
    mobileTeamView.value = "list";
    void nextTick(() => mobileTeamBackRef.value?.focus());
    return;
  }
  const key = scopeKey(request.scope);
  const memberTab = rightSidebarSession(key).tabs.find((tab) => tab.kind === "team-member");
  if (memberTab) {
    activateRightSidebarTab(key, memberTab.id);
    openRightSidebarPanel();
  } else if (teamMembers.value[0]) {
    openTeamMemberTab(teamMembers.value[0], { activate: true });
  } else {
    setRightSidebarOpen(key, true);
  }
}

function swipeExcluded(target: EventTarget | null, container: EventTarget | null): boolean {
  const element = target instanceof Element ? target : null;
  if (!element || !(container instanceof Element)) return true;
  if (element.closest("input, textarea, select, button, a[href], [contenteditable='true'], [contenteditable=''], pre, code, table, .cm-editor, .xterm")) return true;
  for (let node: Element | null = element; node && node !== container; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (node.scrollWidth > node.clientWidth + 1 && (style.overflowX === "auto" || style.overflowX === "scroll")) return true;
  }
  return false;
}

function onTouchCancel(): void {
  touchStartX = Number.NaN;
}

function onTouchStart(event: TouchEvent): void {
  if (!isMobile.value || panes.value.length < 2 || swipeExcluded(event.target, event.currentTarget)) {
    touchStartX = Number.NaN;
    return;
  }
  const touch = event.touches[0];
  if (!touch) return;
  touchStartX = touch.clientX;
  touchStartY = touch.clientY;
}

function onTouchEnd(event: TouchEvent): void {
  if (!Number.isFinite(touchStartX) || !isMobile.value || panes.value.length < 2) return;
  const touch = event.changedTouches[0];
  if (!touch) return;
  const dx = touch.clientX - touchStartX;
  const dy = touch.clientY - touchStartY;
  touchStartX = Number.NaN;
  if (Math.abs(dx) < 56 || Math.abs(dx) < Math.abs(dy) * 1.4) return;
  focus(focused.value + (dx < 0 ? 1 : -1));
}

const overlayRemovers = new Map<string, () => void>();
function syncOverlayLayers(): void {
  const desired = [
    { id: "mobile-sidebar", active: mobileSidebarOpen.value && !mobileHomeList.value, mobileOnly: true, close: () => { mobileSidebarOpen.value = false; } },
    { id: "mobile-actions", active: mobileActionsOpen.value, mobileOnly: true, close: () => { mobileActionsOpen.value = false; } },
    { id: "plugins-panel", active: pluginsOpen.value, mobileOnly: false, close: () => { pluginsOpen.value = false; } },
    { id: "files-panel", active: filesOpen.value, mobileOnly: false, close: () => { filesOpen.value = false; } },
    { id: "command-palette", active: paletteOpen.value, mobileOnly: false, close: () => closePalette() },
    { id: "needs-you", active: inboxOpen.value, mobileOnly: false, close: () => { inboxOpen.value = false; } },
    { id: "scheduled-tasks", active: tasksOpen.value, mobileOnly: false, close: () => { tasksOpen.value = false; } },
    { id: "manage-instance", active: Boolean(manageInstanceId.value), mobileOnly: false, close: () => { manageInstanceId.value = null; } },
    { id: "thread-dialog", active: dialogOpen.value, mobileOnly: false, close: () => { dialogOpen.value = false; } },
    { id: "workbench-more", active: moreOpen.value, mobileOnly: false, close: () => closeMore(true) },
    { id: "mobile-team-layer", active: mobileTeamLayerOpen.value, mobileOnly: true, close: () => closeMobileTeamLayer() },
  ].filter((layer) => layer.active);
  const ids = new Set(desired.map((layer) => layer.id));
  for (const [id, remove] of overlayRemovers) {
    if (ids.has(id)) continue;
    remove();
    overlayRemovers.delete(id);
  }
  for (const layer of desired) {
    if (overlayRemovers.has(layer.id)) continue;
    overlayRemovers.set(layer.id, pushModal({ id: layer.id, close: layer.close, mobileOnly: layer.mobileOnly }));
  }
}
watch([isMobile, mobileHomeList, mobileSidebarOpen, mobileActionsOpen, pluginsOpen, filesOpen, paletteOpen, inboxOpen, tasksOpen, manageInstanceId, dialogOpen, moreOpen, mobileTeamLayerOpen], syncOverlayLayers, { flush: "post", immediate: true });
onBeforeUnmount(() => {
  for (const remove of overlayRemovers.values()) remove();
  overlayRemovers.clear();
});

function openTool(next: ToolKind): void {
  mobileActionsOpen.value = false;
  tool.value = tool.value === next ? null : next;
}

/** Close the ··· menu. Restoring focus is what keeps Escape and an outside
 *  click from dumping the reader on <body> with no way back. */
function closeMore(restoreFocus = false): void {
  if (!moreOpen.value) return;
  moreOpen.value = false;
  if (restoreFocus) void nextTick(() => moreToggle.value?.focus({ preventScroll: true }));
}

function toggleMore(): void {
  if (moreOpen.value) {
    closeMore(true);
    return;
  }
  // A stricter modal (confirm, fork, a plugin dialog) owns the stack: never open
  // a menu underneath it.
  if (modalLayers.value.some((layer) => !overlayRemovers.has(layer.id))) return;
  moreInstant.value = false;
  moreOpen.value = true;
  void nextTick(() => {
    // Focus the menu itself, not its first row: the row is highlighted when the
    // reader hovers or arrows onto it, never by a mouse click that opened it.
    (moreMenu.value ?? moreToggle.value)?.focus({ preventScroll: true });
  });
}

/** Run a menu action and take the menu with it — the action owns the screen. */
function runMore(action: () => void): void {
  moreInstant.value = true;
  closeMore(true);
  action();
}

function onMoreKeydown(event: KeyboardEvent): void {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") return;
  const items = Array.from(moreMenu.value?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])') ?? []);
  if (items.length === 0) return;
  const index = items.indexOf(document.activeElement as HTMLElement);
  const next = event.key === "Home" ? 0
    : event.key === "End" ? items.length - 1
    : event.key === "ArrowDown" ? (index + 1 + items.length) % items.length
    : index <= 0 ? items.length - 1 : index - 1;
  event.preventDefault();
  items[next]?.focus({ preventScroll: true });
}

function onMorePointerDown(event: PointerEvent): void {
  const wrap = moreWrap.value;
  if (!moreOpen.value || !wrap) return;
  const target = event.target;
  if (target instanceof Node && wrap.contains(target)) return;
  // Focus follows the click that dismissed the menu, not the toggle: stealing it
  // back would fight the reader's next action.
  closeMore(false);
}

watch(moreOpen, (open) => {
  if (typeof document === "undefined") return;
  if (open) document.addEventListener("pointerdown", onMorePointerDown, true);
  else document.removeEventListener("pointerdown", onMorePointerDown, true);
});
onBeforeUnmount(() => {
  if (typeof document !== "undefined") document.removeEventListener("pointerdown", onMorePointerDown, true);
});

let drawerFocusObserver: MutationObserver | null = null;

watch([detailsDrawer, detailsDrawerOpen, isMobile], async ([drawer, open, mobile]) => {
  drawerFocusObserver?.disconnect();
  drawerFocusObserver = null;
  if (!drawer) return;
  if (!open || !mobile) {
    detailsDrawer.value = null;
    if (mobile) shellRoot.value?.querySelector<HTMLElement>('[data-test="mobile-more"]')?.focus({ preventScroll: true });
    return;
  }
  // Finish the drawer render, then let PluginSlot's mounted nextTick render its replacement.
  await nextTick();
  await nextTick();
  const panelId = drawer === "sessions" ? "workbench-sidebar-host" : drawer === "files" ? "workbench-files" : `workbench-tool-panel-${drawer}`;
  const panel = shellRoot.value?.querySelector<HTMLElement>(`[data-test="${panelId}"]`);
  if (!panel) return;
  const preferred = drawer === "sessions" ? "thread-sidebar-search" : drawer === "files" ? "files-close" : `workbench-tool-${drawer}`;
  const canFocus = (el: HTMLElement): boolean => {
    if (el.matches(":disabled, [aria-disabled='true'], [tabindex='-1'], input[type='hidden']") || el.closest("[hidden], [inert], [aria-hidden='true']")) return false;
    if (["hidden", "collapse"].includes(getComputedStyle(el).visibility)) return false;
    for (let node: HTMLElement | null = el; node && node !== panel; node = node.parentElement) {
      if (getComputedStyle(node).display === "none") return false;
    }
    return true;
  };
  const focusPanel = (): void => {
    const native = panel.querySelector<HTMLElement>(`[data-test="${preferred}"]`);
    const target = native && canFocus(native) ? native
      : [...panel.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].find(canFocus) ?? panel;
    target.focus({ preventScroll: true });
  };
  focusPanel();
  // A plugin override (or its first data load) replaces the mounted DOM after the
  // drawer opens; keep focus inside it instead of dropping back to the mobile bar.
  drawerFocusObserver = new MutationObserver(() => {
    if (!panel.isConnected) return;
    if (panel.contains(document.activeElement)) return;
    focusPanel();
  });
  drawerFocusObserver.observe(panel, { childList: true, subtree: true });
}, { flush: "post" });
onBeforeUnmount(() => drawerFocusObserver?.disconnect());

onMounted(() => {
  onRightSidebarViewportResize();
  window.addEventListener("resize", onRightSidebarViewportResize);
});
onBeforeUnmount(() => window.removeEventListener("resize", onRightSidebarViewportResize));

function handleMobileWorkbenchAction(action: MobileWorkbenchAction): void {
  // Trace uses MobileSheet and owns its focus handoff; these shell drawers do not.
  switch (action) {
    case "files": detailsDrawer.value = action; filesOpen.value = !filesOpen.value; break;
    case "terminal": case "desktop": detailsDrawer.value = action; openTool(action); break;
    case "sessions": detailsDrawer.value = action; mobileSidebarOpen.value = true; break;
    case "search": openPalette(); break;
    case "inbox": inboxOpen.value = !inboxOpen.value; break;
    case "split": panePagesOpen.value = true; break;
    case "create": openCreate(); break;
  }
}

function runMobileAction(action: () => void): void {
  mobileActionsOpen.value = false;
  action();
}

function openPaletteScope(scope: ThreadScope): void {
  closePalette();
  openScope(scope);
}

function openManageInstance(): void {
  manageInitialTab.value = canManageInstances.value ? "general" : "workspaces";
  manageInstanceId.value = activeScope.value?.instanceId ?? store.data.remoteInstances[0]?.instanceId ?? null;
}

function instanceChanged(): void {
  void store.loadRemoteInstances(true);
  void inbox.refresh();
}

function instanceRemoved(instanceId: string): void {
  const targets = uniqueScopes([
    ...windowTabs.value.filter((scope) => scope.instanceId === instanceId),
    ...panes.value.filter((scope) => scope.instanceId === instanceId),
  ]);
  if (targets.length > 0) void closeWindowsNow(targets, { abortOnReleaseFailure: false });
  manageInstanceId.value = null;
  void store.loadRemoteInstances(true);
  void inbox.refresh();
}

function closePalette(): void {
  const wasOpen = paletteOpen.value;
  paletteOpen.value = false;
  if (!wasOpen) return;
  const yieldFocus = paletteYieldFocus.value;
  paletteYieldFocus.value = false;
  // A command that opened a surface owns the focus now: never bounce it
  // back to the palette's opener over the new panel's auto-focus.
  if (yieldFocus) {
    paletteOpener.value = null;
    return;
  }
  // Return focus to whoever actually opened the palette (Jump capsule, an
  // editor, the keyboard) rather than always bouncing to the ··· toggle.
  // The CommandPalette's own a11y unmount restore would otherwise hand it to
  // whatever was focused at mount, which is the same element — so when that
  // element is gone we fall back to ··· instead of stranding focus on <body>.
  const opener = paletteOpener.value;
  paletteOpener.value = null;
  void nextTick(() => {
    if (opener && opener.isConnected) opener.focus({ preventScroll: true });
    else moreToggle.value?.focus({ preventScroll: true });
  });
}

function closeShortcuts(): void {
  const wasOpen = shortcutsOpen.value;
  shortcutsOpen.value = false;
  // The dialog mounts DialogA11y behind v-if, so useModalA11y's unmount restore never
  // fires; hand focus back here or it strands on <body>.
  if (wasOpen) void nextTick(() => moreToggle.value?.focus({ preventScroll: true }));
}

function onGlobalKeydown(event: KeyboardEvent): void {
  if (event.key === "Tab" && mobileTeamLayerOpen.value && !event.defaultPrevented) {
    const top = modalLayers.value[modalLayers.value.length - 1];
    const layer = mobileTeamLayerRef.value;
    if (top?.id === "mobile-team-layer" && layer) {
      const focusables = Array.from(layer.querySelectorAll<HTMLElement>(
        'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])',
      )).filter((el) => {
        for (let node: HTMLElement | null = el; node && node !== layer; node = node.parentElement) {
          if (node.style.display === "none" || node.hidden) return false;
        }
        return true;
      });
      if (focusables.length === 0) {
        event.preventDefault();
        layer.focus({ preventScroll: true });
        return;
      }
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (!active || !layer.contains(active) || active === layer) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }
      if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
        return;
      }
      if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
        return;
      }
    }
  }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    // Shell-managed overlays (sidebar, palette, panels) are not stricter dialogs;
    // any other modal on the stack owns the key.
    const strictModal = modalLayers.value.some((layer) =>
      layer.id !== "shortcut-cheatsheet-dialog" && !overlayRemovers.has(layer.id),
    );
    if (strictModal) return;
    event.preventDefault();
    // The palette replaces the menu rather than stacking on top of it. Hand
    // focus to ··· first so the palette records it if nothing else is focused,
    // then let openPalette capture the invoker for the eventual restore.
    closeMore(true);
    if (shortcutsOpen.value) {
      closeShortcuts();
      openPalette();
    } else if (paletteOpen.value) {
      paletteYieldFocus.value = false;
      paletteOpen.value = false;
    } else {
      openPalette();
    }
    return;
  }
  const helpChord = (event.metaKey || event.ctrlKey) && !event.altKey && event.key === "/";
  const questionKey = !event.metaKey && !event.ctrlKey && !event.altKey && event.key === "?";
  if ((helpChord || questionKey) && (event.defaultPrevented || event.isComposing || event.repeat)) return;
  if (helpChord) {
    if (shortcutsOpen.value) {
      event.preventDefault();
      closeShortcuts();
      return;
    }
    // The cheat sheet sits on the dialog rung; never stack it under another modal.
    // The ··· menu and the command palette both give way to it directly below.
    if (modalLayers.value.some((layer) => layer.id !== "command-palette" && layer.id !== "workbench-more")) return;
    event.preventDefault();
    closeMore(true);
    closePalette();
    shortcutsOpen.value = true;
    return;
  }
  if (questionKey) {
    if (shortcutsOpen.value || paletteOpen.value || modalLayers.value.length || isTypingSurface(event.target)) return;
    event.preventDefault();
    shortcutsOpen.value = true;
    return;
  }
  if (event.key === "Escape" && !event.defaultPrevented && modalLayers.value.length) {
    event.preventDefault();
    navigateBack();
  }
  const mod = event.metaKey || event.ctrlKey;
  const key = event.key.toLowerCase();
  const CLEAR_ALL_BLOCKING_LAYERS = new Set(["manage-instance", "thread-dialog", "scheduled-tasks", "needs-you", "command-palette", "shortcut-cheatsheet-dialog"]);
  const hasBlockingLayer = (allowed: ReadonlySet<string>) =>
    modalLayers.value.some((layer) => !allowed.has(layer.id));
  if (mod && !event.shiftKey && !event.altKey && key === "b") {
    if (event.defaultPrevented || event.isComposing || event.repeat) return;
    // Any modal/dialog/drawer layer blocks the toggle (even behind manage-
    // instance); only non-modal bench state may ride along free.
    const allowed = new Set(["workbench-more", "mobile-sidebar", "plugins-panel", "files-panel", "mobile-actions"]);
    if (hasBlockingLayer(allowed)) return;
    if (shortcutsOpen.value || paletteOpen.value) return;
    if (isContentEditable(event.target)) return;
    event.preventDefault();
    closeMore(true);
    togglePaletteSidebar();
    return;
  }
  if (mod && event.shiftKey && !event.altKey && key === "o") {
    if (event.defaultPrevented || event.isComposing || event.repeat) return;
    const canCreateThread = Boolean(defaultCreateKind.value) || store.data.remoteInstances.length > 0;
    if (!canCreateThread) return;
    if (dialogOpen.value) return;
    // Only the palette / cheat sheet / more menu (and non-modal side
    // panels) yield; manage-instance, thread-dialog, scheduled-tasks,
    // needs-you or any other strict layer blocks without stacking.
    const allowed = new Set(["command-palette", "shortcut-cheatsheet-dialog", "workbench-more", "mobile-sidebar", "plugins-panel", "files-panel", "mobile-actions"]);
    if (hasBlockingLayer(allowed)) return;
    event.preventDefault();
    closeMore(true);
    if (paletteOpen.value) {
      paletteRef.value?.yieldFocus();
      paletteYieldFocus.value = true;
      closePalette();
    }
    if (shortcutsOpen.value) shortcutsOpen.value = false;
    openCreate();
    return;
  }
}

function isContentEditable(target: EventTarget | null): boolean {
  const candidates = [target instanceof Element ? target : null, document.activeElement]
    .filter((el): el is Element => el !== null);
  return candidates.some((el) =>
    el.closest("[contenteditable]:not([contenteditable='false'])") !== null
      || (el as HTMLElement).isContentEditable === true
      || (el as HTMLElement).contentEditable === "true"
      || (el as HTMLElement).contentEditable === "",
  );
}

function isTypingSurface(target: EventTarget | null): boolean {
  const active = document.activeElement;
  return [target, active].some((candidate) =>
    candidate instanceof Element
    && Boolean(candidate.closest("input, textarea, select, [contenteditable]:not([contenteditable='false']), .cm-editor, .xterm")),
  );
}
onMounted(() => window.addEventListener("keydown", onGlobalKeydown));
onBeforeUnmount(() => window.removeEventListener("keydown", onGlobalKeydown));

async function startAgentTask(title: string, prompt: string): Promise<void> {
  const instanceId = activeScope.value?.instanceId ?? store.data.remoteInstances[0]?.instanceId;
  if (!instanceId) {
    pluginHost.toast("No instance is available for the Agent.");
    return;
  }
  try {
    const thread = await store.createThread({ instanceId, kind: "direct", title });
    const scope = { instanceId, threadId: thread.id };
    openScope(scope, true);
    await store.send(scope, { text: prompt });
  } catch (error) {
    pluginHost.toast(error instanceof Error ? error.message : String(error));
  }
}

async function disablePlugin(pluginId: string): Promise<void> {
  try {
    const instanceId = activeScope.value?.instanceId;
    await store.setPlugin(pluginId, false, undefined, instanceId ? { instanceId } : undefined);
    await pluginHost.refresh();
    pluginHost.toast(`Disabled ${pluginId}`);
  } catch (error) {
    pluginHost.toast(error instanceof Error ? error.message : String(error));
  }
}

async function repairPlugin(pluginId: string, error: unknown): Promise<void> {
  const detail = error instanceof Error ? error.stack ?? error.message : String(error);
  await startAgentTask(
    `Fix plugin ${pluginId}`,
    `Repair the xacpx Web UI plugin "${pluginId}". Its frontend activation or slot renderer failed. `
      + "Use plugin_sdk_docs and the local plugin tools, fix the code, then reinstall/reload it and verify the workbench. "
      + `\n\nError stack:\n${detail}`,
  );
}

function createWithAgent(): void {
  void startAgentTask(
    "Create an xacpx plugin",
    "Help me create a private xacpx plugin with a Web workbench UI. "
      + "First call plugin_sdk_docs, then plugin_scaffold, write the plugin code, and use plugin_install_local to install it from a local directory so it hot-loads immediately. "
      + "Ask me for the plugin purpose and local path if they are not clear. Verify the installed plugin in the workbench when done.",
  );
}

function createWebShellWithAgent(): void {
  void startAgentTask(
    "Rebuild the xacpx Web",
    "Help me replace the entire xacpx Web workbench with a custom frontend. "
      + "First inspect the current Web Shell status and SDK, then scaffold or edit the custom Web bundle. "
      + "Use the Web Shell tools to preview and activate it, and verify that the custom UI calls the browser SDK ready() after mounting. "
      + "Keep the built-in workbench and ?safe=1 recovery path available.",
  );
}

function exitRootApp(openPlugins = false): void {
  pluginHost.clearRootApp();
  if (openPlugins) pluginsOpen.value = true;
}

function onRootEscapeKey(event: KeyboardEvent): void {
  if (event.key === "Escape" && pluginHost.hasRootApp) exitRootApp();
}

async function resetToBuiltinWeb(): Promise<void> {
  const client = createXacpxClient({ token: props.authToken });
  try {
    const config = await client.config();
    if (config.hostMode === "relay") await client.webShell.resetRelay();
    else await client.webShell.reset();
    pluginHost.toast(i18n.global.t("webShell.resetDone"));
  } catch (error) {
    pluginHost.toast(error instanceof Error ? error.message : String(error));
  } finally {
    client.dispose();
  }
}

function repairWebShell(): void {
  void startAgentTask(
    "Repair the custom xacpx Web",
    "The custom Web Shell failed to start and xacpx fell back to the built-in workbench. "
      + `Reason: ${rollbackReason || "startup failed or timed out"}. `
      + "Inspect the Web Shell status and bundle, fix the startup or ready() heartbeat, preview it, and only activate it after the custom UI mounts successfully.",
  );
}

function renderPluginSurfaces(): void {
  viewCleanup?.();
  drawerCleanup?.();
  rootCleanup?.();
  viewCleanup = undefined;
  drawerCleanup = undefined;
  rootCleanup = undefined;
  if (pluginHost.activeView.value && viewHost.value) {
    viewCleanup = pluginHost.render("view", pluginHost.activeView.value, viewHost.value, workbenchContext.value);
  }
  if (pluginHost.drawer.value && drawerHost.value) {
    drawerCleanup = pluginHost.render("drawer", String(pluginHost.drawer.value.id), drawerHost.value, workbenchContext.value);
  }
  if (pluginHost.hasRootApp && rootAppHost.value) {
    rootCleanup = pluginHost.renderRoot(rootAppHost.value, workbenchContext.value);
  }
}

watch(
  [
    () => pluginHost.activeView.value,
    () => pluginHost.drawer.value?.id,
    () => pluginHost.rootApp.value,
    () => pluginHost.revision.value,
    () => activeScope.value?.threadId,
    () => activeLocale.value,
    () => dark.value,
    () => (activeScope.value ? store.pane(activeScope.value)?.thread?.revision : undefined),
  ],
  () => { void nextTick(renderPluginSurfaces); },
  { flush: "post" },
);
onMounted(() => {
  window.addEventListener("keydown", onRootEscapeKey);
});
onBeforeUnmount(() => {
  unsubscribeTeamEvents?.();
  workbenchUnmounted = true;
  window.removeEventListener("keydown", onRootEscapeKey);
  unsubscribePlugins?.();
  unsubscribeReconnect?.();
  viewCleanup?.();
  drawerCleanup?.();
  rootCleanup?.();
  // The shared host outlives this surface: /settings mounts on the same instance.
});
</script>

<template>
  <div v-if="authGate" data-test="workbench-auth">
    <LoginView />
  </div>
  <div v-else-if="pluginHost.hasRootApp" class="workbench-root-app" data-test="root-app">
    <div ref="rootAppHost" class="workbench-root-app-host" />
    <div class="workbench-root-escape" data-test="root-app-escape">
      <button type="button" class="workbench-root-escape-toggle" :aria-expanded="!rootEscapeCollapsed" @click="rootEscapeCollapsed = !rootEscapeCollapsed">
        xacpx
      </button>
      <div v-if="!rootEscapeCollapsed" class="workbench-root-escape-actions">
        <button type="button" @click="exitRootApp()">{{ i18n.global.t('webShell.builtinWorkbench') }}</button>
        <button type="button" @click="exitRootApp(true)">{{ i18n.global.t('webShell.pluginCenter') }}</button>
        <kbd>Esc</kbd>
      </div>
    </div>
  </div>
  <div v-else ref="shellRoot" class="workbench-shell" data-test="workbench-shell" :class="{ 'sidebar-collapsed': sidebarCollapsed && !isMobile, 'is-mobile-home': mobileHomeList, 'has-mobile-bar': mobileBarVisible }">
    <div v-if="showWebShellRollback" class="workbench-web-shell-rollback" data-test="web-shell-rollback" role="alert">
      <div>
        <strong>{{ i18n.global.t('webShell.rollbackTitle') }}</strong>
        <p>{{ i18n.global.t('webShell.rollbackBody') }}</p>
        <p v-if="rollbackReason" class="workbench-web-shell-reason"><code>{{ rollbackReason }}</code></p>
      </div>
      <div class="workbench-web-shell-rollback-actions">
        <button type="button" data-test="web-shell-reset" @click="resetToBuiltinWeb">{{ i18n.global.t('webShell.resetBuiltin') }}</button>
        <button type="button" data-test="web-shell-repair" @click="repairWebShell">{{ i18n.global.t('webShell.repair') }}</button>
      </div>
    </div>
    <div v-if="safeMode" class="workbench-safe" data-test="workbench-safe-mode" role="status">
      Safe mode is on. Plugin scripts and styles are skipped. CLI recovery: <code>xacpx plugin remove &lt;id&gt;</code>
    </div>
    <div v-if="pluginHost.failures.value.length" class="workbench-plugin-failures" data-test="plugin-load-failures">
      <div v-for="failure in pluginHost.failures.value" :key="failure.pluginId">
        <span>Plugin <code>{{ failure.pluginId }}</code> failed to load.</span>
        <p class="workbench-plugin-failure-message">{{ failure.message }}</p>
        <button type="button" @click="disablePlugin(failure.pluginId)">Disable</button>
        <button type="button" @click="repairPlugin(failure.pluginId, failure.message)">Ask Agent</button>
      </div>
    </div>
    <div
      v-if="isMobile && mobileSidebarOpen && !mobileHomeList"
      class="workbench-backdrop"
      data-test="workbench-sidebar-backdrop"
      @click="mobileSidebarOpen = false"
    />
    <div class="workbench-sidebar" :class="{ 'is-open': sidebarVisible, 'is-mobile': isMobile, 'is-home': mobileHomeList, 'is-instant': sidebarInstant }" :tabindex="isMobile ? -1 : undefined" data-test="workbench-sidebar-host">
      <ThreadSidebar
        ref="sidebarRef"
        :store="store"
        :active-scope="activeScope"
        :locale="activeLocale"
        :home="mobileHomeList"
        :connection-status="connection.status.value"
        @open="openFromSidebar($event)"
        @create="openCreate($event.kind, $event.instanceId)"
        @removed="threadRemoved"
      />
    </div>

    <Transition name="ui-scrim">
      <div
        v-if="isMobile && filesOpen"
        class="workbench-files-backdrop"
        data-test="workbench-files-backdrop"
        @click="filesOpen = false"
      />
    </Transition>
    <Transition name="ui-drawer-left">
      <aside v-if="filesOpen && isMobile" class="workbench-files" :tabindex="isMobile ? -1 : undefined" data-test="workbench-files">
        <component
          :is="rightSidebarBodyFor('file-browser')"
          v-if="rightSidebarBodyFor('file-browser')"
          :store="store"
          :scope="activeScope"
          :locale="activeLocale"
          @open-file="openPanelFile"
          @open-diff="openPanelDiff"
          @close="filesOpen = false"
          @renamed-path="renameCenterPath(centerKey, $event.from, $event.to)"
          @deleted-path="removeCenterPaths(centerKey, $event)"
        />
      </aside>
    </Transition>

    <main class="workbench-main">
      <MobileConnStrip v-if="!isMobile" :status="connection.status.value" :locale="activeLocale" />
      <RemoteControlNotice
        v-if="activeScope?.instanceId"
        :store="store"
        :instance-id="activeScope.instanceId"
        :locale="activeLocale"
      />
      <header v-if="!isMobile" class="workbench-toolbar">
        <div class="workbench-toolbar-group workbench-toolbar-lead">
          <button
            type="button"
            class="workbench-icon"
            data-test="workbench-sidebar-toggle"
            :title="sidebarVisible ? t('hideSidebar') : t('showSidebar')"
            :aria-label="sidebarVisible ? t('hideSidebar') : t('showSidebar')"
            @click="isMobile ? mobileSidebarOpen = !mobileSidebarOpen : sidebarCollapsed = !sidebarCollapsed"
          >
            <PanelLeftClose v-if="sidebarVisible" :size="17" />
            <PanelLeftOpen v-else :size="17" />
          </button>
          <ConnectionBadge :status="connection.status.value" :locale="activeLocale" />
          <PluginSlot name="topbar.left" :context="workbenchContext" />
        </div>

        <div class="workbench-toolbar-center">
          <PluginSlot name="topbar.center" :context="workbenchContext">
            <WindowTabStrip
              ref="windowTabStripRef"
              :tabs="windowTabItems"
              :active-key="activeWindowKey"
              :locale="activeLocale"
              :panel-id-for="windowPanelIdFor"
              @select="activateWindowTab"
              @close="closeWindowByKey"
              @close-others="closeOtherWindows"
              @close-all="closeAllWindows"
              @reorder="onWindowReorder"
            />
          </PluginSlot>
        </div>

        <div class="workbench-toolbar-group workbench-toolbar-actions">
          <!-- Icon-first chrome: every action is a compact glyph with a native
               title + aria-label; conversation identity stays as text. -->
          <button
            type="button"
            class="workbench-capsule workbench-command"
            data-test="workbench-command-open"
            :title="commandTitle"
            :aria-label="commandTitle"
            @click="openPalette"
          >
            <Search :size="16" aria-hidden="true" />
          </button>

          <!-- Needs you only takes a topbar slot while it has something to say. -->
          <button
            v-if="inboxPinned"
            type="button"
            class="workbench-capsule workbench-inbox"
            :class="{ active: inboxOpen }"
            data-test="workbench-inbox-open"
            :title="inboxTitle"
            :aria-label="inboxTitle"
            :aria-pressed="inboxOpen"
            @click="inboxOpen = !inboxOpen"
          >
            <Inbox :size="16" aria-hidden="true" />
            <span v-if="inboxCount" class="workbench-count" data-test="workbench-inbox-count" aria-hidden="true">
              <Transition name="ui-badge-pop" mode="out-in"><span :key="inboxCount">{{ inboxCount }}</span></Transition>
            </span>
          </button>

          <!-- The tools this conversation needs right now, each one naming itself on hover. -->
          <button
            v-if="activeScope && filesPluginOn"
            type="button"
            class="workbench-capsule"
            :class="{ active: isMobile ? filesOpen : filesTabOpen }"
            data-test="workbench-files-toggle"
            :title="(isMobile ? filesOpen : filesTabOpen) ? t('hideFiles') : t('showFiles')"
            :aria-label="(isMobile ? filesOpen : filesTabOpen) ? t('hideFiles') : t('showFiles')"
            :aria-pressed="isMobile ? filesOpen : filesTabOpen"
            @click="toggleFiles"
          ><FolderTree :size="16" aria-hidden="true" /></button>
          <button
            v-if="(activeScope || $slots.terminal) && terminalPluginOn"
            type="button"
            class="workbench-capsule"
            :class="{ active: isMobile ? tool === 'terminal' : terminalTabOpen }"
            data-test="workbench-tool-terminal"
            :title="t('toggleTerminal')"
            :aria-label="t('toggleTerminal')"
            :aria-pressed="isMobile ? tool === 'terminal' : terminalTabOpen"
            @click="toggleTerminal"
          ><TerminalSquare :size="16" aria-hidden="true" /></button>
          <!-- Desktop stays in the menu until it is open; then it lights up here
               and one more press takes it back down. -->
          <button
            v-if="tool === 'desktop'"
            type="button"
            class="workbench-capsule active"
            data-test="workbench-tool-desktop"
            :title="t('toggleDesktop')"
            :aria-label="t('toggleDesktop')"
            aria-pressed="true"
            @click="openTool('desktop')"
          ><Monitor :size="16" aria-hidden="true" /></button>
          <!-- One control for the docked panel that holds files, terminals and
               (later waves) reviews beside the conversation. -->
          <button
            v-if="!isMobile && rsbHasUsableKind"
            type="button"
            class="workbench-capsule"
            :class="{ active: rsbOpen }"
            data-test="workbench-right-sidebar-toggle"
            :title="rsbOpen ? ui('收起右侧栏', 'Collapse right sidebar') : ui('展开右侧栏', 'Expand right sidebar')"
            :aria-label="rsbOpen ? ui('收起右侧栏', 'Collapse right sidebar') : ui('展开右侧栏', 'Expand right sidebar')"
            :aria-pressed="rsbOpen"
            @click="toggleRightSidebar"
          >
            <PanelRightClose v-if="rsbOpen" :size="16" aria-hidden="true" />
            <PanelRightOpen v-else :size="16" aria-hidden="true" />
          </button>

          <button
            v-if="activeScope && teamPluginOn"
            type="button"
            class="workbench-capsule workbench-team-toggle"
            :class="{ active: isMobile ? mobileTeamLayerOpen : (rsbOpen && teamMemberTabsVisible) }"
            data-test="workbench-team-toggle"
            :title="teamTopbarTitle"
            :aria-label="teamTopbarTitle"
            :aria-pressed="isMobile ? mobileTeamLayerOpen : (rsbOpen && teamMemberTabsVisible)"
            :aria-expanded="isMobile ? mobileTeamLayerOpen : rsbOpen"
            :aria-controls="isMobile ? 'mobile-team-layer' : 'right-sidebar'"
            :disabled="Boolean(teamDisabledReason)"
            @click="toggleTeamTopbar"
          >
            <UsersRound :size="16" aria-hidden="true" />
            <span
              v-if="teamAggregate !== 'idle'"
              class="workbench-team-dot"
              :data-state="teamAggregate"
              aria-hidden="true"
            ></span>
            <span
              v-if="teamAttentionCount > 0"
              class="workbench-count workbench-team-count"
              data-test="workbench-team-count"
              aria-hidden="true"
            >{{ teamAttentionCount }}</span>
          </button>

          <div ref="moreWrap" class="workbench-more">
            <button
              ref="moreToggle"
              type="button"
              class="workbench-icon workbench-more-toggle"
              :class="{ active: moreOpen }"
              data-test="workbench-more-toggle"
              :title="moreTitle"
              :aria-label="moreTitle"
              aria-haspopup="menu"
              :aria-expanded="moreOpen"
              @click="toggleMore"
            ><MoreHorizontal :size="16" /></button>

            <Transition name="ui-popover" :css="!moreInstant">
              <div
                v-if="moreOpen"
                ref="moreMenu"
                class="workbench-more-menu"
                data-test="workbench-more-menu"
                role="menu"
                tabindex="-1"
                :aria-label="moreTitle"
                @keydown="onMoreKeydown"
              >
                <p class="workbench-more-section">{{ ui('工作台', 'Workspace') }}</p>
                <button
                  v-if="!inboxPinned"
                  type="button"
                  role="menuitem"
                  class="workbench-more-item"
                  data-test="workbench-inbox-open"
                  @click="runMore(() => { inboxOpen = true; })"
                >
                  <Inbox :size="15" class="workbench-more-icon" />
                  <span class="workbench-more-label">{{ inboxTitle }}</span>
                </button>
                <button
                  v-if="schedulerPluginOn"
                  type="button"
                  role="menuitem"
                  class="workbench-more-item"
                  :class="{ active: tasksOpen }"
                  data-test="workbench-tasks-open"
                  @click="runMore(() => { tasksOpen = !tasksOpen; })"
                >
                  <CalendarClock :size="15" class="workbench-more-icon" />
                  <span class="workbench-more-label">{{ ui('定时任务', 'Scheduled tasks') }}</span>
                  <span v-if="tasksOpen" class="workbench-more-state">{{ ui('已打开', 'Open') }}</span>
                </button>
                <button
                  v-if="desktopAvailable && tool !== 'desktop'"
                  type="button"
                  role="menuitem"
                  class="workbench-more-item"
                  data-test="workbench-tool-desktop"
                  @click="runMore(() => openTool('desktop'))"
                >
                  <Monitor :size="15" class="workbench-more-icon" />
                  <span class="workbench-more-label">{{ ui('远程桌面', 'Remote desktop') }}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  class="workbench-more-item"
                  :class="{ active: pluginsOpen }"
                  data-test="workbench-plugins-toggle"
                  @click="runMore(() => { pluginsOpen = !pluginsOpen; })"
                >
                  <Blocks :size="15" class="workbench-more-icon" />
                  <span class="workbench-more-label">{{ ui('插件中心', 'Plugins') }}</span>
                  <span v-if="pluginsOpen" class="workbench-more-state">{{ ui('已打开', 'Open') }}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  class="workbench-more-item"
                  data-test="workbench-manage-instance"
                  @click="runMore(openManageInstance)"
                >
                  <ServerCog :size="15" class="workbench-more-icon" />
                  <span class="workbench-more-label">{{ ui('实例与工作区', 'Instances & workspaces') }}</span>
                </button>

                <hr class="workbench-more-divider" role="separator" />

                <p class="workbench-more-section">{{ ui('偏好与帮助', 'Preferences & help') }}</p>
                <button
                  type="button"
                  role="menuitem"
                  class="workbench-more-item"
                  data-test="workbench-theme-toggle"
                  @click="toggleTheme"
                >
                  <span class="workbench-more-icon">
                    <Transition name="ui-icon-swap" mode="out-in">
                      <Moon v-if="dark" :key="'dark'" :size="15" />
                      <Sun v-else :key="'light'" :size="15" />
                    </Transition>
                  </span>
                  <span class="workbench-more-label">{{ ui('外观', 'Appearance') }}</span>
                  <span class="workbench-more-state">{{ dark ? ui('深色', 'Dark') : ui('浅色', 'Light') }}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  class="workbench-more-item"
                  data-test="workbench-language-toggle"
                  @click="toggleLocale"
                >
                  <Languages :size="15" class="workbench-more-icon" />
                  <span class="workbench-more-label">{{ ui('语言', 'Language') }}</span>
                  <span class="workbench-more-state">{{ activeLocale === 'zh' ? '中文' : 'English' }}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  class="workbench-more-item"
                  data-test="workbench-shortcuts-open"
                  @click="runMore(() => { shortcutsOpen = true; })"
                >
                  <Keyboard :size="15" class="workbench-more-icon" />
                  <span class="workbench-more-label">{{ ui('快捷键速查', 'Keyboard shortcuts') }}</span>
                  <kbd class="workbench-kbd">{{ helpShortcut }}</kbd>
                </button>
                <a
                  role="menuitem"
                  class="workbench-more-item"
                  data-test="workbench-settings"
                  href="/settings"
                >
                  <Settings :size="15" class="workbench-more-icon" />
                  <span class="workbench-more-label">{{ ui('系统设置', 'Settings') }}</span>
                </a>
              </div>
            </Transition>
          </div>
          <button
            v-if="pwaUpdateReady"
            type="button"
            class="workbench-icon workbench-pwa-update"
            data-test="workbench-pwa-update"
            :title="pwaUpdateLabel"
            :aria-label="pwaUpdateLabel"
            @click="applyPwaUpdate"
          >
            <RefreshCw :size="16" aria-hidden="true" />
          </button>
          <button
            v-if="defaultCreateKind"
            type="button"
            class="workbench-new"
            data-test="workbench-new"
            :title="t('newThreadAria')"
            :aria-label="t('newThreadAria')"
            @click="openCreate(defaultCreateKind)"
          >
            <Plus :size="16" aria-hidden="true" />
          </button>
          <PluginSlot name="topbar.right" :context="workbenchContext" />
        </div>
      </header>

      <MobileSessionBar
        v-if="isMobile && (mobileChrome || !hasPanes)"
        :title="activeTitle"
        :subtitle="activeSubtitle"
        :home="!hasPanes"
        :locale="activeLocale"
        :page-index="focused"
        :page-count="panes.length"
        :inbox-count="inbox.entries.value.length"
        :status="connection.status.value"
        :activity="activeActivity"
        :kind="activeThread?.kind"
        :group-topic="activeThread?.kind === 'topic' && !!activeScope && store.threadById?.(activeScope.instanceId, activeThread.parentThreadId ?? '')?.kind === 'group'"
        :driver="activeDriver"
        :avatar="activeAvatar"
        :members="activeMembers"
        :back-disabled="backInFlight"
        :team-available="teamAvailableForActive"
        :team-enabled="teamAttentionCount > 0"
        :team-status="teamStatusLabel"
        :team-count="teamAttentionCount"
        :team-disabled-reason="teamDisabledReason"
        @back="navigateBack"
        @quick-switch="mobileActionsOpen = false; quickSwitchOpen = true"
        @search="openPalette"
        @inbox="mobileActionsOpen = false; inboxOpen = !inboxOpen"
        @team="toggleTeamTopbar"
        @more="hasPanes ? (mobileDetailsOpen = true) : (mobileActionsOpen = true)"
      />
      <MobileConnStrip v-if="isMobile && mobileChrome" :status="connection.status.value" :locale="activeLocale" :retry="retryConnection" />
      <div v-if="isMobile" class="workbench-mobile-plugins">
        <PluginSlot name="topbar.left" :context="workbenchContext" />
        <PluginSlot name="topbar.center" :context="workbenchContext" />
        <PluginSlot name="topbar.right" :context="workbenchContext" />
      </div>
      <MobilePanePager
        v-if="mobileChrome && panes.length > 1"
        :page-index="focused"
        :page-count="panes.length"
        :statuses="paneStatuses"
        :locale="activeLocale"
        @previous="focus(focused - 1)"
        @next="focus(focused + 1)"
        @pages="panePagesOpen = true"
      />
      <button
        v-if="isMobile && !hasPanes && defaultCreateKind"
        type="button"
        class="mobile-new-fab"
        data-test="workbench-new"
        :title="t('newThreadAria')"
        :aria-label="t('newThreadAria')"
        @click="openCreate(defaultCreateKind)"
      >
        <Plus :size="19" aria-hidden="true" />
      </button>

      <PluginSlot name="workbench.view" :context="workbenchContext">
        <div class="workbench-body">
          <PluginSlot
            v-if="centerStripVisible && !tool && (!isMobile || centerTabItems.length > 1)"
            name="center.tabs"
            replace
            :context="workbenchContext"
            :context-key="`${activeCenterId}:${centerTabItems.length}`"
          >
            <CenterTabStrip
              :tabs="centerTabItems"
              :active-id="activeCenterId"
              :locale="activeLocale"
              @select="selectCenterTab"
              @close="closeCenterTabById"
              @reorder="onCenterReorder"
            />
          </PluginSlot>

          <div class="workbench-split">
          <div
            v-show="!rsbMaximized"
            class="workbench-conversation"
            :role="activeWindowKey ? 'tabpanel' : undefined"
            :id="activeWindowKey ? windowTabPanelId(activeWindowKey) : undefined"
            :aria-labelledby="activeWindowKey ? windowTabButtonId(activeWindowKey) : undefined"
          >
          <div v-if="pluginHost.activeView.value" ref="viewHost" class="workbench-plugin-view" data-test="plugin-view-surface" />
          <FileViewer
            v-else-if="centerFileVisible && !tool"
            :key="activeCenterTab?.id ?? 'file-viewer'"
            :store="store"
            :scope="activeScope"
            :path="activeFileTab?.path"
            :diff-path="activeDiffTab?.path"
            :staged="activeDiffTab?.staged"
            :line="activeFileTab?.targetLine"
            :line-rev="activeFileTab?.targetRev"
            :tab-id="activeCenterTab?.id ?? ''"
            :locale="activeLocale"
            @dirty="onFileDirty"
            @close="closeActiveCenterTab"
          />

          <template v-else>
            <PluginSlot v-if="!hasPanes && !tool && showHomeEmpty" name="home.empty" :context="workbenchContext">
              <EmptySessionState :store="store" :locale="activeLocale" @select-scope="openScope($event)" @create="createFromHome" />
            </PluginSlot>

            <div v-else-if="hasPanes && !tool" class="workbench-panes" :class="{ 'is-mobile': isMobile, 'has-pages': panes.length > 1 }" @touchstart="onTouchStart" @touchend="onTouchEnd" @touchcancel="onTouchCancel">
              <section
                v-for="(scope, index) in panes"
                :key="scopeKey(scope)"
                class="workbench-pane"
                :class="{ focused: focused === index, dragging: dragFrom === index }"
                :data-test="`workbench-pane-${index}`"
                @click="focus(index)"
                @dragover.prevent
                @drop.prevent="onDrop(index)"
              >
                <header
                  v-show="panes.length > 1"
                  class="workbench-pane-bar"
                  draggable="true"
                  @dragstart="onDragStart(index)"
                  @dragend="dragFrom = null"
                >
                  <span class="workbench-drag" aria-hidden="true">⋮⋮</span>
                  <span class="workbench-pane-title">{{ store.pane(scope)?.thread?.title ?? scope.threadId }}</span>
                  <button
                    type="button"
                    class="workbench-icon danger"
                    :data-test="`workbench-pane-close-${index}`"
                    :title="t('closePane')"
                    :aria-label="t('closePane')"
                    @click.stop="closePane(index)"
                  ><X :size="14" /></button>
                </header>
                <ThreadPane
                  :scope="mainScopeFor(scope)"
                  :store="store"
                  :auto-load="props.autoLoad !== false"
                  :locale="activeLocale"
                  :mobile-chrome="mobileChrome"
                  :mobile-details-open="index === focused && mobileDetailsOpen"
                  :inbox-count="inbox.entries.value.length"
                  :can-create="Boolean(defaultCreateKind)"
                  @open-scheduled="tasksOpen = true"
                  @close-mobile-details="mobileDetailsOpen = false"
                  @mobile-workbench="handleMobileWorkbenchAction"
                  @open="onTopicOpenInPlace($event)"
                  @open-new-tab="onTopicOpenNewTab($event)"
                  @created-untitled="onTopicCreatedUntitled($event)"
                  @archived-current="onTopicArchivedCurrent($event)"
                  @removed="threadRemoved"
                  @split="openSplitThread($event)"
                  @deleted="closeScope"
                  :team-lead="isTeamLeadScope(scope)"
                  :team-members="isTeamLeadScope(scope) ? teamMembers : []"
                  :team-dispatches="isTeamLeadScope(scope) ? teamDispatches : []"
                  @inspect-team-dispatch="onTeamDispatchInspect"
                  @team-dispatched="onTeamDispatched"
                  @terminal-takeover="openTerminalTakeover"
                />
              </section>
            </div>

            <Transition name="ui-drawer-right">
              <section v-if="tool && (isMobile || tool === 'desktop')" class="workbench-tool-panel" :tabindex="isMobile ? -1 : undefined" :data-test="`workbench-tool-panel-${tool}`">
                <header class="workbench-tool-panel-header">
                  <strong>{{ tool === 'terminal' ? t('terminal') : t('desktop') }}</strong>
                  <button type="button" class="workbench-icon" :data-test="isMobile ? `workbench-tool-${tool}` : undefined" :title="t('closeTool')" :aria-label="t('closeTool')" @click="tool = null"><X :size="14" /></button>
                </header>
                <div v-if="tool === 'terminal'" class="workbench-terminal-tabs" data-test="workbench-terminal-tabs" role="tablist" :aria-label="t('terminal')">
                  <div
                    v-for="terminalScope in terminalScopes"
                    :key="scopeKey(terminalScope)"
                    class="workbench-terminal-tab"
                    :class="{ active: activeScope !== null && scopeKey(terminalScope) === scopeKey(activeScope) }"
                    data-test="workbench-terminal-tab"
                    :data-scope="scopeKey(terminalScope)"
                    role="tab"
                    tabindex="0"
                    :aria-selected="activeScope !== null && scopeKey(terminalScope) === scopeKey(activeScope)"
                    :aria-pressed="activeScope !== null && scopeKey(terminalScope) === scopeKey(activeScope)"
                    :title="`${terminalScope.instanceId} / ${terminalScope.threadId}`"
                    @click="focusScope(terminalScope)"
                    @keydown.enter.prevent="focusScope(terminalScope)"
                    @keydown.space.prevent="focusScope(terminalScope)"
                  >
                    <span class="workbench-terminal-tab-label">{{ terminalScope.threadId }}</span>
                    <button
                      type="button"
                      class="workbench-terminal-tab-close"
                      data-test="workbench-terminal-tab-close"
                      :aria-label="ui('关闭终端', 'Close terminal')"
                      :title="ui('关闭终端', 'Close terminal')"
                      @click.stop="closeTerminalTab(terminalScope)"
                    >×</button>
                  </div>
                </div>
                <div class="workbench-tool-panel-body">
                  <slot v-if="tool === 'terminal' && $slots.terminal" name="terminal" :scope="activeScope" />
                  <ThreadTerminal
                    v-for="terminalScope in terminalScopes"
                    v-else-if="tool === 'terminal'"
                    :key="scopeKey(terminalScope)"
                    v-show="activeScope !== null && scopeKey(terminalScope) === scopeKey(activeScope)"
                    :store="store"
                    :scope="terminalScope"
                    :locale="activeLocale"
                  />
                  <slot v-else-if="tool === 'desktop' && $slots.desktop" name="desktop" :scope="activeScope" />
                  <ThreadDesktop
                    v-else-if="tool === 'desktop' && activeScope"
                    :store="store"
                    :scope="activeScope"
                    :locale="activeLocale"
                  />
                </div>
              </section>
            </Transition>
          </template>
          </div>
          <RightSidebarShell
            v-if="!isMobile && (rsbOpen || rsbTabs.length > 0 || visibleLiveTerminals.length > 0)"
            v-show="rsbOpen"
            :tabs="rsbVisibleTabs"
            :gated-kinds="gatedRsbKinds"
            :active-tab-id="rsbActiveTabId"
            :width="rsbWidth"
            :maximized="rsbMaximized"
            :locale="activeLocale"
            id="right-sidebar"
            :has-scope="Boolean(activeScope)"
            :team-members="teamMemberTabsInfo"
            :team-actions="teamPluginOn"
            :can-create-member="canCreateTeamMember"
            :create-member-reason="teamAgentUnavailable || teamError"
            :can-save-preset="teamCanSavePreset"
            @create-worker="onTeamCreateWorker"
            @open-presets="openPresetPanel"
            @save-team-template="openSavePresetPanel"
            @pick-member="openTeamPicker"
            @reopen-member="openTeamMemberTab($event, { activate: true })"
            @configure-agents="onTeamConfigureAgents"
            @activate="onRsbActivate"
            @close="onRsbClose"
            @close-others="onRsbCloseOthers"
            @close-all="onRsbCloseAll"
            @reorder="onRsbReorder"
            @add="onRsbAdd"
            @toggle-maximize="onRsbToggleMaximize"
            @collapse="collapseRightSidebarPanel"
            @resize="onRsbResize"
            @resize-end="onRsbResizeEnd"
            @tab-patch-state="onRsbPatchState"
            @tab-title-change="onRsbTitleChange"
          >
            <template #body="{ tab, patchState, changeTitle }">
              <div v-if="tab.kind === 'file-browser'" class="workbench-files is-docked" data-test="workbench-files">
                <component
                  :is="rightSidebarBodyFor('file-browser')"
                  v-if="rightSidebarBodyFor('file-browser')"
                  :store="store"
                  :scope="activeScope"
                  :locale="activeLocale"
                  :tab-state="tab.state"
                  @patch-state="patchState"
                  @open-file="openPanelFile"
                  @open-diff="openPanelDiff"
                  @close="onRsbClose(tab.id)"
                  @renamed-path="renameCenterPath(centerKey, $event.from, $event.to)"
                  @deleted-path="removeCenterPaths(centerKey, $event)"
                />
              </div>
              <div v-else-if="tab.kind === 'terminal'" class="workbench-tool-panel" aria-hidden="true"></div>
              <div v-else-if="tab.kind === 'review'" class="rsb-tab-body" data-test="right-sidebar-review">
                <ReviewTabBody
                  :store="store"
                  :scope="activeScope"
                  :tab-id="tab.id"
                  :active="tab.id === rsbActiveTabId"
                  :locale="activeLocale"
                  :state="tab.state"
                  @patch-state="patchState"
                  @title-change="changeTitle"
                  @open-scope="openScope($event)"
                  @open-file="openReviewFile"
                  @open-diff="openReviewDiff"
                />
              </div>
              <div v-else-if="tab.kind === 'background-tasks'" class="rsb-tab-body" data-test="right-sidebar-background-tasks">
                <component
                  :is="rightSidebarBodyFor('background-tasks')"
                  v-if="rightSidebarBodyFor('background-tasks')"
                  :store="store"
                  :scope="activeScope"
                  :tab-id="tab.id"
                  :active="tab.id === rsbActiveTabId"
                  :locale="activeLocale"
                  :state="tab.state"
                  @patch-state="patchState"
                  @title-change="changeTitle"
                  @open-scope="openScope($event)"
                  @open-file="openReviewFile"
                  @open-diff="openReviewDiff"
                />
              </div>
              <div v-else-if="tab.kind === 'side-chat'" class="rsb-tab-body" data-test="right-sidebar-side-chat">
                <SideChatTabBody
                  :store="store"
                  :scope="activeScope"
                  :tab-id="tab.id"
                  :active="tab.id === rsbActiveTabId"
                  :locale="activeLocale"
                  :state="tab.state"
                  @patch-state="patchState"
                  @title-change="changeTitle"
                  @open-scope="openScope($event)"
                />
              </div>
              <div v-else-if="tab.kind === 'team-member'" class="rsb-tab-body" data-test="right-sidebar-team-member">
                <component
                  :is="rightSidebarBodyFor('team-member')"
                  v-if="rightSidebarBodyFor('team-member')"
                  :store="store"
                  :scope="teamLeadScope"
                  :tab-id="tab.id"
                  :active="tab.id === rsbActiveTabId"
                  :locale="activeLocale"
                  :state="tab.state"
                  :member="teamMemberByKey(memberKeyForTab(tab))"
                  :dispatches="teamDispatches"
                  @patch-state="patchState"
                  @title-change="changeTitle"
                  @open-scope="openScope($event)"
                  @close-tab="onTeamMemberCloseTab(tab.id)"
                  @open-main="onTeamMemberOpenMain"
                  @detach-begin="pendingLocalDetaches.add($event)"
                  @detach-end="pendingLocalDetaches.delete($event)"
                  @detached="onTeamMemberDetached"
                />
              </div>
              <div v-else-if="tab.kind === 'team-host'" class="rsb-tab-body team-host-tab" data-test="right-sidebar-team-host">
                <header class="team-host-head">
                  <button
                    type="button"
                    class="team-host-return"
                    data-test="team-host-return"
                    @click="swapBackToLead"
                  ><ArrowLeft :size="14" aria-hidden="true" /><span>{{ ui('返回主持', 'Back to host') }}</span></button>
                  <span class="team-host-name" data-test="team-host-name">{{ tab.state.label }}</span>
                </header>
                <div class="team-host-pane">
                  <ThreadPane
                    v-if="mainSwap"
                    :key="`host:${scopeKey(mainSwap.leadScope)}`"
                    :scope="mainSwap.leadScope"
                    :store="store"
                    :locale="activeLocale"
                    :auto-load="true"
                    :hide-header="true"
                    :shortcut-active="false"
                    :team-lead="true"
                    :team-members="teamMembers"
                    :team-dispatches="teamDispatches"
                    @open="openScope($event)"
                    @inspect-team-dispatch="onTeamDispatchInspect"
                    @team-dispatched="onTeamDispatched"
                    @terminal-takeover="openTerminalTakeover"
                  />
                </div>
              </div>
              <div v-else class="workbench-tool-panel" data-test="right-sidebar-placeholder">
                <p class="workbench-tool-panel-note">{{ ui('这个标签页尚未接入。', 'This tab is not wired up yet.') }}</p>
              </div>
            </template>
            <template #terminals>
              <div v-if="visibleLiveTerminals.length" class="rsb-live-terminals" data-test="live-terminals">
                <div
                  v-for="entry in visibleLiveTerminals"
                  :key="`${entry.ownerKey}:${entry.tabId}`"
                  v-show="rsbOpen && entry.ownerKey === rsbKey && entry.tabId === rsbActiveTabId"
                  class="rsb-live-terminal"
                  data-test="live-terminal"
                  :data-tab-id="entry.tabId"
                  :data-owner-key="entry.ownerKey"
                >
                  <div class="workbench-tool-panel" data-test="workbench-tool-panel-terminal">
                    <div class="workbench-tool-panel-body">
                      <slot v-if="$slots.terminal" name="terminal" :scope="entry.scope" />
                      <ThreadTerminal v-else :ref="(instance) => setLiveTerminalRef(entry, instance)" :store="store" :scope="entry.scope" :locale="activeLocale" />
                    </div>
                  </div>
                </div>
              </div>
            </template>
          </RightSidebarShell>
          </div>
          <PluginSlot name="panel.bottom" :context="workbenchContext" />
        </div>
      </PluginSlot>
    </main>

    <Transition name="ui-drawer-right">
      <aside v-if="pluginsOpen" class="workbench-plugins" data-test="workbench-plugins">
        <button type="button" class="workbench-plugins-close" :data-test="isMobile ? 'workbench-plugins-toggle' : undefined" :aria-label="t('closePlugins')" @click="pluginsOpen = false">
          <X :size="16" />
        </button>
        <PluginSlot name="drawer.right" :context="workbenchContext" />
        <PluginsPanel
          :store="store"
          :instance-id="activeScope?.instanceId"
          :web-shell-enabled="runtime?.config.capabilities.webShell ?? false"
          :host-mode="runtime?.config.hostMode"
          :auth-token="authToken"
          @create-with-agent="createWithAgent"
          @create-web-shell-with-agent="createWebShellWithAgent"
        />
      </aside>
    </Transition>

    <MobileSheet
      v-if="pluginHost.drawer.value"
      :title="pluginHost.drawer.value.title"
      test-id="plugin-drawer"
      :locale="activeLocale"
      :mobile-only="false"
      :desktop="!isMobile"
      :class="{ 'workbench-extension-drawer': !isMobile }"
      @close="pluginHost.closeDrawer()"
    >
      <div ref="drawerHost" class="plugin-drawer-body" />
    </MobileSheet>

    <ToastHost
      :store="store"
      :host="pluginHost"
      :locale="activeLocale"
      :active-scope="visibleScope"
      :sidebar-open="rsbOpen"
      :sidebar-width="rsbWidth"
      :hide-team-toasts="teamToastHidden"
      :active-team-lead-key="teamContextVisible ? rsbKey : ''"
      :active-team-member-ids="mainSwap ? [memberKeyForScope(mainSwap.memberScope)] : (isMobile && mobileTeamLayerOpen && mobileTeamView === 'member' ? [mobileTeamActiveId] : [])"
      :team-member-thread-ids="teamMembers.map((member) => memberKey(member))"
      @open-scope="openNotificationScope($event)"
      @open-team="openNotificationTeam($event)"
    />

    <PluginSlot name="modal.overlay" :context="workbenchContext" />

    <ThreadDialog
      :open="dialogOpen"
      :kind="dialogKind"
      :instance-id="dialogInstanceId || undefined"
      :store="store"
      :locale="activeLocale"
      @close="dialogOpen = false"
      @created="created"
    />
    <CommandPalette v-if="paletteOpen" ref="paletteRef" :store="store" :locale="activeLocale" :commands="paletteBuiltinCommands" @close="closePalette" @select-scope="openPaletteScope" />
    <ShortcutCheatSheetDialog :open="shortcutsOpen" :locale="activeLocale" @close="closeShortcuts" />
    <NeedsYouInbox
      v-if="inboxOpen"
      :entries="inbox.entries.value"
      :loading="inbox.loading.value"
      :error="inbox.error.value"
      :locale="activeLocale"
      :respond="inbox.respond"
      :retry-offer="inbox.retryOffer"
      @close="inboxOpen = false"
      @open-scope="openScope($event)"
    />
    <ScheduledTasksPanel v-if="tasksOpen && schedulerPluginOn" :store="store" :locale="activeLocale" :instance-id="activeScope?.instanceId" @close="tasksOpen = false" @open-thread="openScope($event); tasksOpen = false" />
    <ManageInstanceDialog v-if="manageInstanceId" :store="store" :instance-id="manageInstanceId" :locale="activeLocale" :initial-tab="manageInitialTab" :relay-managed="canManageInstances" @close="manageInstanceId = null" @changed="instanceChanged" @removed="instanceRemoved" />
    <QuickSwitchSheet v-if="quickSwitchOpen" :store="store" :locale="activeLocale" :active-scope="activeScope" @close="quickSwitchOpen = false" @select-scope="openScope($event); quickSwitchOpen = false" />
    <NewWorkerPanel
      v-if="newWorkerPanelOpen && teamLeadScope"
      :store="store"
      :scope="teamLeadScope"
      :members="teamMembers"
      :locale="activeLocale"
      :restore-focus="false"
      @close="onNewWorkerClosed"
      @created="onNewWorkerCreated"
      @configure-agents="onTeamConfigureAgents"
    />
    <TeamPresetPanel
      v-if="presetPanelOpen && teamLeadScope"
      :store="store"
      :scope="teamLeadScope"
      :locale="activeLocale"
      :restore-focus="false"
      @close="onPresetPanelClosed"
      @member-created="onPresetMemberCreated"
      @open-member="onPresetOpenMember"
    />
    <SaveTeamTemplatePanel
      v-if="savePresetPanelOpen && teamLeadScope"
      :store="store"
      :scope="teamLeadScope"
      :members="teamMembers"
      :locale="activeLocale"
      :restore-focus="false"
      @close="onSavePresetClosed"
      @saved="onSavePresetSaved"
    />
    <TeamMemberRoleDialog
      v-if="mobileRoleMember"
      :store="store"
      :scope="teamScopeFor(mobileRoleMember)"
      :team-scope="teamLeadScope"
      :member="mobileRoleMember"
      :locale="activeLocale"
      :return-focus="mobileRoleReturnFocus"
      @close="closeMobileRoleInfo"
    />

    <MobileSheet
      v-if="teamPickerOpen && teamLeadScope && !isMobile"
      :title="ui('加入已有伙伴', 'Add an existing partner')"
      test-id="team-partner-picker-sheet"
      :locale="activeLocale"
      :mobile-only="false"
      :desktop="true"
      @close="teamPickerOpen = false"
    >
      <TeamPartnerPicker
        :store="store"
        :scope="teamLeadScope"
        :members="teamMembers"
        :locale="activeLocale"
        :show-header="false"
        @close="teamPickerOpen = false"
        @activate="onTeamMemberActivated"
        @attached="onTeamMemberAttached"
      />
    </MobileSheet>

    <MobileSheet
      v-if="isMobile && !hasPanes && mobileActionsOpen"
      :title="activeLocale === 'zh' ? '快捷操作' : 'Quick actions'"
      test-id="mobile-actions"
      :locale="activeLocale"
      @close="mobileActionsOpen = false"
    >
      <div class="workbench-mobile-actions">
        <button v-if="!mobileHomeList" type="button" data-test="workbench-sidebar-toggle" @click="runMobileAction(() => { mobileSidebarOpen = true; })">
          <PanelLeftOpen :size="18" /><span>{{ t('threads') }}</span>
        </button>
        <button type="button" data-test="mobile-refresh" @click="runMobileAction(() => { void sidebarRef?.refresh(); })">
          <RefreshCw :size="18" /><span>{{ activeLocale === 'zh' ? '刷新列表' : 'Refresh list' }}</span>
        </button>
        <button v-if="schedulerPluginOn" type="button" data-test="workbench-tasks-open" @click="runMobileAction(() => { tasksOpen = !tasksOpen; })">
          <CalendarClock :size="18" /><span>{{ activeLocale === 'zh' ? '定时任务' : 'Scheduled tasks' }}</span>
        </button>
        <button type="button" data-test="workbench-manage-instance" @click="runMobileAction(openManageInstance)">
          <ServerCog :size="18" /><span>{{ activeLocale === 'zh' ? '管理实例' : 'Manage instance' }}</span>
        </button>
        <button type="button" data-test="workbench-plugins-toggle" @click="runMobileAction(() => { pluginsOpen = !pluginsOpen; })">
          <Blocks :size="18" /><span>{{ t('togglePlugins') }}</span>
        </button>
        <button type="button" data-test="workbench-theme-toggle" @click="toggleTheme">
          <Sun v-if="dark" :size="18" /><Moon v-else :size="18" /><span>{{ t('switchTheme') }}</span>
        </button>
        <button type="button" data-test="workbench-language-toggle" @click="toggleLocale">
          <Languages :size="18" /><span>{{ t('switchLanguage') }}</span>
        </button>
        <a data-test="workbench-settings" href="/settings" @click="mobileActionsOpen = false">
          <Settings :size="18" /><span>{{ t('settings') }}</span>
        </a>
      </div>
    </MobileSheet>

    <Teleport to="body">
      <div
        v-if="isMobile && mobileTeamLayerOpen && teamLeadScope"
        ref="mobileTeamLayerRef"
        id="mobile-team-layer"
        class="mobile-team-layer"
        tabindex="-1"
        :class="{ 'is-list': mobileTeamView === 'list', 'is-picker': mobileTeamView === 'picker' }"
        data-test="mobile-team-layer"
        role="dialog"
        aria-modal="true"
        :aria-label="ui('团队', 'Team')"
      >
        <template v-if="mobileTeamView === 'picker'">
          <header class="mobile-team-bar">
            <button ref="mobileTeamBackRef" type="button" class="mobile-team-bar-button" data-test="mobile-team-back" :aria-label="ui('返回', 'Back')" @click="mobileTeamBack"><ArrowLeft :size="20" aria-hidden="true" /></button>
            <strong class="mobile-team-bar-title">{{ ui('加入已有伙伴', 'Add an existing partner') }}</strong>
            <span class="mobile-team-bar-spacer" />
          </header>
          <div class="mobile-team-picker-page">
            <TeamPartnerPicker
              :store="store"
              :scope="teamLeadScope"
              :members="teamMembers"
              :locale="activeLocale"
              :show-header="false"
              @close="mobileTeamBack"
              @activate="onTeamMemberActivated"
              @attached="onTeamMemberAttached"
            />
          </div>
        </template>
        <template v-else-if="mobileTeamView === 'list'">
          <header class="mobile-team-bar">
            <button ref="mobileTeamBackRef" type="button" class="mobile-team-bar-button" data-test="mobile-team-back" :aria-label="ui('返回', 'Back')" @click="mobileTeamBack"><ArrowLeft :size="20" aria-hidden="true" /></button>
            <strong class="mobile-team-bar-title" data-test="mobile-team-list-title">{{ ui('成员', 'Members') }}</strong>
            <span class="mobile-team-bar-spacer" />
          </header>
          <div class="mobile-team-list" data-test="mobile-team-list">
            <div v-if="!teamMembers.length" class="mobile-team-empty" data-test="mobile-team-empty">
              <h2>{{ ui('把伙伴拉进这个会话', 'Bring partners into this conversation') }}</h2>
              <p>{{ ui('新建 Worker，或加入已有伙伴。每个成员都是真实会话，你能直接对话和打断。', 'Create a Worker or add an existing partner. Every member is a real conversation you can talk to and interrupt.') }}</p>
              <button type="button" class="mobile-team-primary" data-test="mobile-team-create-worker" :disabled="!canCreateTeamMember" @click="onTeamCreateWorker">{{ ui('新建 Worker', 'New Worker') }}</button>
              <small>{{ ui('选择角色模板并配置 Worker', 'Choose a role template and configure the Worker') }}</small>
              <button type="button" class="mobile-team-secondary" data-test="mobile-team-presets" @click="openPresetPanel">{{ ui('团队预设', 'Team presets') }}</button>
              <button v-if="teamCanSavePreset" type="button" class="mobile-team-secondary" data-test="mobile-team-save-preset" @click="openSavePresetPanel">{{ ui('保存为团队模板', 'Save team as template') }}</button>
              <p v-if="!canCreateTeamMember" class="mobile-team-no-agents" data-test="mobile-team-no-agents">
                <span>{{ teamAgentUnavailable || ui('没有可用 Agent，无法创建 Worker。', 'No agent is available for a new Worker.') }}</span>
                <button type="button" data-test="mobile-team-configure-agents" @click="onTeamConfigureAgents">{{ ui('去配置', 'Configure agents') }}</button>
              </p>
              <button type="button" class="mobile-team-secondary" data-test="mobile-team-pick-member" @click="openTeamPicker">{{ ui('加入已有伙伴…', 'Add an existing partner…') }}</button>
              <small>{{ ui('选择已有 Bot 或会话', 'Choose an existing Bot or conversation') }}</small>
            </div>
            <template v-else>
              <div v-for="member in teamMembers" :key="memberKey(member)" class="mobile-team-list-item">
                <button
                  type="button"
                  class="mobile-team-list-row"
                  data-test="mobile-team-list-row"
                  :data-member-id="member.memberThreadId"
                  :data-member-scope-key="memberKey(member)"
                  :aria-label="`${member.label} · ${memberMetaCopy(member)}`"
                  @click="onMobileTeamSwitch(memberKey(member))"
                >
                  <span class="mobile-team-row-avatar">
                    <BotAvatar :avatar="memberAvatarOf(member)" :driver="memberDriverOf(member)" :name="member.label" :size="28" static />
                    <TeamMemberStatusIcon class="mobile-team-row-status-icon" :state="memberStateOf(member)" />
                  </span>
                  <span class="mobile-team-row-copy">
                    <strong :title="member.label">{{ member.label }}</strong>
                    <small :title="memberMetaCopy(member)"><WifiOff v-if="memberMachineOf(member)?.offline" :size="11" class="mobile-team-machine-icon" data-test="mobile-team-row-offline" aria-hidden="true" /><Monitor v-else-if="memberMachineOf(member)" :size="11" class="mobile-team-machine-icon" data-test="mobile-team-row-machine" aria-hidden="true" />{{ memberMetaCopy(member) }}</small>
                  </span>
                </button>
                <button
                  type="button"
                  class="mobile-team-row-more"
                  data-test="mobile-team-list-row-more"
                  :data-member-id="member.memberThreadId"
                  :data-member-scope-key="memberKey(member)"
                  :aria-label="ui(`${member.label} 更多操作`, `More actions for ${member.label}`)"
                  :title="ui('更多操作', 'More actions')"
                  aria-haspopup="menu"
                  :aria-expanded="mobileTeamListRowMenu === memberKey(member)"
                  @click.stop="mobileTeamListRowMenu = mobileTeamListRowMenu === memberKey(member) ? '' : memberKey(member)"
                ><MoreHorizontal :size="18" aria-hidden="true" /></button>
                <div v-if="mobileTeamListRowMenu === memberKey(member)" class="mobile-team-menu" role="menu" data-test="mobile-team-menu">
                  <button type="button" role="menuitem" data-test="mobile-team-list-role-info" @click="openMobileRoleInfo(member)">{{ ui('角色与说明…', 'Role & details…') }}</button>
                  <button v-if="memberIsActiveTurn(member)" type="button" role="menuitem" data-test="mobile-team-stop" @click="stopMobileMemberTurn(member)">{{ ui('停止当前回合', 'Stop current turn') }}</button>
                  <button type="button" role="menuitem" data-test="mobile-team-detach" @click="requestMobileDetach(member)">{{ ui('移出团队…', 'Remove from team…') }}</button>
                </div>
              </div>
            </template>
          </div>
          <footer v-if="teamMembers.length" class="mobile-team-list-footer">
            <template v-if="!mobileTeamAddOpen">
              <button type="button" class="mobile-team-add" data-test="mobile-team-add" @click="mobileTeamAddOpen = true"><Plus :size="18" aria-hidden="true" />{{ ui('添加成员', 'Add member') }}</button>
            </template>
            <template v-else>
              <button type="button" class="mobile-team-add" data-test="mobile-team-create-worker" :disabled="!canCreateTeamMember" @click="mobileTeamAddOpen = false; onTeamCreateWorker()">{{ ui('新建 Worker', 'New Worker') }}</button>
              <button type="button" class="mobile-team-add" data-test="mobile-team-presets" @click="mobileTeamAddOpen = false; openPresetPanel()">{{ ui('团队预设', 'Team presets') }}</button>
              <button v-if="teamCanSavePreset" type="button" class="mobile-team-add" data-test="mobile-team-save-preset" @click="mobileTeamAddOpen = false; openSavePresetPanel()">{{ ui('保存为团队模板', 'Save team as template') }}</button>
              <button type="button" class="mobile-team-add" data-test="mobile-team-pick-member" @click="mobileTeamAddOpen = false; openTeamPicker()">{{ ui('加入已有伙伴…', 'Add an existing partner…') }}</button>
            </template>
          </footer>
        </template>
        <template v-else>
          <header class="mobile-team-bar">
            <button ref="mobileTeamBackRef" type="button" class="mobile-team-bar-button" data-test="mobile-team-back" :aria-label="ui('返回', 'Back')" @click="mobileTeamBack"><ArrowLeft :size="20" aria-hidden="true" /></button>
            <button type="button" class="mobile-team-title" data-test="mobile-team-title" @click="openMobileMemberList()">
              <span v-if="activeMobileTeamMember" class="mobile-team-title-avatar">
                <BotAvatar :avatar="memberAvatarOf(activeMobileTeamMember)" :driver="memberDriverOf(activeMobileTeamMember)" :name="activeMobileTeamMember.label" :size="24" static />
                <TeamMemberStatusIcon class="mobile-team-title-status" :state="memberStateOf(activeMobileTeamMember)" />
              </span>
              <span class="mobile-team-title-copy">
                <strong :title="activeMobileTeamMember?.label">{{ activeMobileTeamMember?.label }}</strong>
                <small><WifiOff v-if="activeMobileTeamMember && memberMachineOf(activeMobileTeamMember)?.offline" :size="11" class="mobile-team-machine-icon" data-test="mobile-team-title-offline" aria-hidden="true" /><Monitor v-else-if="activeMobileTeamMember && memberMachineOf(activeMobileTeamMember)" :size="11" class="mobile-team-machine-icon" data-test="mobile-team-title-machine" aria-hidden="true" />{{ activeMobileTeamMember ? memberMetaCopy(activeMobileTeamMember) : '' }}</small>
              </span>
            </button>
            <button type="button" class="mobile-team-bar-button" data-test="mobile-team-more" :aria-label="ui('更多操作', 'More actions')" aria-haspopup="menu" :aria-expanded="Boolean(mobileTeamMenuId)" @click="mobileTeamMenuId = mobileTeamMenuId ? '' : (mobileTeamActiveId || 'menu')"><MoreHorizontal :size="20" aria-hidden="true" /></button>
            <div v-if="mobileTeamMenuId && activeMobileTeamMember" class="mobile-team-menu is-header" role="menu" data-test="mobile-team-menu">
              <button type="button" role="menuitem" data-test="mobile-team-role-info" @click="openMobileRoleInfo(activeMobileTeamMember)">{{ ui('角色与说明…', 'Role & details…') }}</button>
              <button v-if="memberIsActiveTurn(activeMobileTeamMember)" type="button" role="menuitem" data-test="mobile-team-stop" @click="stopMobileMemberTurn(activeMobileTeamMember)">{{ ui('停止当前回合', 'Stop current turn') }}</button>
              <button type="button" role="menuitem" data-test="mobile-team-detach" @click="requestMobileDetach(activeMobileTeamMember)">{{ ui('移出团队…', 'Remove from team…') }}</button>
              <button type="button" role="menuitem" data-test="mobile-team-list" @click="openMobileMemberList()">{{ ui('查看全部成员', 'All members') }}</button>
            </div>
          </header>
          <div v-if="teamMembers.length >= 2" class="mobile-team-switcher" role="tablist" data-test="mobile-team-switcher" :aria-label="ui('成员切换', 'Switch member')">
            <button
              v-for="member in teamMembers"
              :key="memberKey(member)"
              type="button"
              role="tab"
              class="mobile-team-switch"
              :class="{ active: mobileTeamActiveId === memberKey(member) }"
              data-test="mobile-team-switch"
              :data-member-id="member.memberThreadId"
              :data-member-scope-key="memberKey(member)"
              :aria-selected="mobileTeamActiveId === memberKey(member)"
              :aria-label="`${member.label} · ${memberStateCopy(memberStateOf(member))}`"
              :title="`${member.label} · ${memberStateCopy(memberStateOf(member))}`"
              @click="onMobileTeamSwitch(memberKey(member))"
            >
              <span class="mobile-team-switch-avatar">
                <BotAvatar :avatar="memberAvatarOf(member)" :driver="memberDriverOf(member)" :name="member.label" :size="32" static />
                <TeamMemberStatusIcon class="mobile-team-switch-status" :state="memberStateOf(member)" />
              </span>
            </button>
          </div>
          <div class="mobile-team-body" data-test="mobile-team-body">
            <div
              v-for="member in mobileTeamVisitedMembers"
              :key="memberKey(member)"
              v-show="mobileTeamActiveId === memberKey(member)"
              class="mobile-team-pane"
              data-test="mobile-team-pane"
              :data-member-id="member.memberThreadId"
              :data-member-scope-key="memberKey(member)"
            >
              <ThreadPane
                :scope="teamScopeFor(member)"
                :store="store"
                :locale="activeLocale"
                :auto-load="true"
                :mobile-chrome="false"
                :hide-header="true"
                :shortcut-active="mobileTeamActiveId === memberKey(member) && mobileTeamLayerOpen"
                :team-lead="false"
                @open="(target) => { mobileTeamLayerOpen = false; openScope(target); }"
                @terminal-takeover="openTerminalTakeover"
                @deleted="removeTeamMember(memberKey(member))"
                @removed="removeTeamMember(memberKey(member))"
              />
            </div>
          </div>
        </template>
        <TeamMemberDetachDialog
          v-if="mobileTeamDetach"
          :member-name="mobileTeamDetach.member.label"
          :locale="activeLocale"
          :busy="mobileTeamDetach.busy"
          :error="mobileTeamDetach.error"
          @cancel="cancelMobileTeamDetach"
          @keep="performMobileDetach(mobileTeamDetach.member, false)"
          @stop="performMobileDetach(mobileTeamDetach.member, true)"
        />
      </div>
    </Teleport>

    <MobileSplitSheets
      :open="panePagesOpen"
      :store="store"
      :panes="panes"
      :focused="focused"
      :locale="activeLocale"
      @close="panePagesOpen = false"
      @focus="focus($event); panePagesOpen = false"
      @close-pane="closePane($event)"
      @open-scope="openScope($event, true); panePagesOpen = false"
    />
  </div>
</template>

<style scoped>
.workbench-shell {
  --remote-control-notice-height: 0px;
  position: relative;
  display: flex;
  min-width: 0;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  background: var(--bg);
}
.workbench-root-app {
  position: fixed;
  inset: 0;
  z-index: 40;
  width: 100vw;
  height: 100dvh;
  min-height: 100dvh;
  overflow: hidden;
  background: var(--bg);
}
.workbench-root-app-host,
.workbench-root-app-host > .xacpx-root-app-mount {
  width: 100%;
  height: 100%;
}
.workbench-root-escape {
  position: fixed;
  top: 10px;
  left: 50%;
  z-index: 2147483000;
  display: flex;
  align-items: center;
  gap: 6px;
  max-width: calc(100vw - 24px);
  padding: 4px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: color-mix(in srgb, var(--surface) 92%, transparent);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.18);
  transform: translateX(-50%);
  backdrop-filter: blur(12px);
}
.workbench-root-escape-toggle,
.workbench-root-escape-actions button {
  height: 26px;
  padding: 0 9px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--fg-muted);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.workbench-root-escape-toggle {
  color: var(--fg);
  font-weight: 700;
  letter-spacing: -0.03em;
}
.workbench-root-escape-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}
.workbench-root-escape-actions button:hover,
.workbench-root-escape-toggle:hover {
  background: var(--bg);
  color: var(--fg);
}
.workbench-root-escape kbd {
  padding: 2px 5px;
  border: 1px solid var(--border);
  border-radius: 4px;
  color: var(--fg-muted);
  font: 10px ui-monospace, monospace;
}
.workbench-web-shell-rollback {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 18px;
  padding: 14px 18px;
  border-bottom: 1px solid color-mix(in srgb, var(--danger) 38%, var(--border));
  background: color-mix(in srgb, var(--danger) 10%, var(--surface));
  color: var(--fg);
}
.workbench-web-shell-rollback strong {
  font-size: 13px;
}
.workbench-web-shell-rollback p {
  margin: 4px 0 0;
  color: var(--fg-muted);
  font-size: 12px;
  line-height: 1.5;
}
.workbench-web-shell-reason code {
  display: inline-block;
  max-width: 70vw;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: bottom;
}
.workbench-web-shell-rollback-actions {
  display: flex;
  flex: none;
  gap: 8px;
}
.workbench-web-shell-rollback-actions button {
  height: 32px;
  padding: 0 11px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface);
  color: var(--fg);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.workbench-web-shell-rollback-actions button:hover {
  border-color: var(--fg-muted);
}
@media (max-width: 1023px) {
  .workbench-web-shell-rollback {
    align-items: stretch;
    flex-direction: column;
    gap: 10px;
  }
  .workbench-web-shell-rollback-actions {
    flex-wrap: wrap;
  }
}
.workbench-sidebar {
  width: 16rem;
  flex: none;
  min-height: 0;
  overflow: hidden;
  background: var(--bg);
  transition: width var(--dur-sheet) var(--ease-sheet);
}
.workbench-shell.sidebar-collapsed .workbench-sidebar {
  width: 0;
}
.workbench-backdrop {
  position: fixed;
  inset: 0;
  z-index: 30;
  background: color-mix(in srgb, var(--bg) 48%, transparent);
  backdrop-filter: blur(2px);
  animation: workbench-fade-in var(--dur-overlay-in) var(--ease);
}
.workbench-files-backdrop {
  position: fixed;
  inset: 0;
  z-index: 33;
  background: color-mix(in srgb, var(--bg) 55%, transparent);
  backdrop-filter: blur(3px);
}
.workbench-files {
  position: relative;
  z-index: 34;
  display: flex;
  flex-direction: column;
  flex: none;
  width: min(20rem, 34vw);
  min-height: 0;
  border-right: 1px solid var(--hairline);
  background: var(--surface);
}
@keyframes workbench-fade-in {
  from { opacity: 0; }
  to { opacity: 1; }
}
@media (max-width: 1023px) {
  .workbench-files {
    position: fixed;
    inset: 0;
    width: 100vw;
    height: 100dvh;
    border-right: 0;
    background: var(--surface);
    padding-top: env(safe-area-inset-top, 0px);
  }
}
/* Leaving, a side panel must not keep squeezing the pane it hands back to.
   Taking it out of flow for the exit means the layout settles while the panel
   is still fading, so the swap never reflows under the transition. */
@media (min-width: 1024px) {
  .workbench-files.ui-drawer-left-leave-active {
    position: absolute;
    inset: 0 auto 0 16rem;
  }
  .workbench-shell.sidebar-collapsed .workbench-files.ui-drawer-left-leave-active {
    inset: 0 auto 0 0;
  }
  /* Narrow desktop docks the files panel below the topbar (see below); the
     leave rule must keep that docked top, or the panel jumps 52px mid-exit. */
  @media (max-width: 1439px) {
    .workbench-files.ui-drawer-left-leave-active:not(.is-docked) { top: calc(3.25rem + var(--remote-control-notice-height, 0px)); }
    .workbench-shell.sidebar-collapsed .workbench-files.ui-drawer-left-leave-active:not(.is-docked) { top: calc(3.25rem + var(--remote-control-notice-height, 0px)); }
  }
}
/* Narrow desktop: both side panels would leave the conversation no room at
   all — sidebar (256px) + files (≤347px) + plugins (≤492px) is wider than a
   1280px window, and the toolbar's right group spills past the border.
   There the files panel docks below the topbar instead of in flow: it owns
   its screen edge, the main column keeps its width, and every topbar control
   stays visible and clickable. The plugins panel has the same treatment with
   its own rule below. Wider windows keep the three-column workbench. */
@media (max-width: 1439px) and (min-width: 1024px) {
  /* The docked copy inside the right sidebar is already in flow: docking it to
     the window edge here would turn it into a full-height overlay that covers
     the tab bar and swallows every click in the panel. */
  .workbench-files:not(.is-docked) { position: fixed; top: calc(3.25rem + var(--remote-control-notice-height, 0px)); bottom: 0; left: 16rem; z-index: 34; height: auto; border-left: 1px solid var(--hairline); }
  .workbench-shell.sidebar-collapsed .workbench-files:not(.is-docked) { left: 0; }
}
.workbench-main {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
  margin: 0.5rem 0.5rem 0.5rem 0;
  overflow: hidden;
  border: 1px solid rgb(var(--c-border));
  border-radius: 12px;
  background: var(--raised);
  box-shadow: none;
}
/* Dark canvas is the L1 surface, not the L2 raised step. */
.dark .workbench-main {
  background: var(--surface);
}
.workbench-shell.sidebar-collapsed .workbench-main {
  margin-left: 0.5rem;
}
.workbench-toolbar {
  position: relative;
  z-index: 2;
  display: flex;
  flex: none;
  align-items: center;
  gap: 0.375rem;
  min-height: 2.5rem;
  padding: 0 0.375rem 0 0.5rem;
  border-bottom: 1px solid var(--hairline);
  background: var(--bg);
}
.workbench-toolbar-group {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 0.125rem;
}
.workbench-toolbar-lead { flex: 0 1 auto; }
.workbench-toolbar-center {
  display: flex;
  flex: 1 1 auto;
  align-self: stretch;
  align-items: flex-end;
  min-width: 0;
}
/* The right group owns the edge. Frequent, unmistakable controls sit here;
   everything that is not needed right now lives one level down in ···. */
.workbench-toolbar-actions {
  flex: none;
  margin-left: auto;
  gap: 0.25rem;
}
.workbench-title {
  max-width: 14rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fg-muted);
  font-size: 0.75rem;
  font-weight: 600;
  letter-spacing: -0.01em;
}
.workbench-pane-tabs {
  display: flex;
  flex: 0 1 auto;
  gap: 0.1875rem;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
}
.workbench-pane-tab {
  border: 0;
  border-radius: 0.5rem;
  background: transparent;
  color: var(--fg-muted);
  padding: 0.3125rem 0.5625rem;
  font: inherit;
  font-size: 0.75rem;
  max-width: 10rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color var(--dur-fast) var(--ease),
    color var(--dur-fast) var(--ease),
    transform var(--dur-micro) var(--ease);
}
.workbench-pane-tab:hover { background: var(--fill-hover); color: var(--fg); }
.workbench-pane-tab.active {
  background: var(--raised);
  box-shadow: var(--shadow-select);
  color: var(--fg);
}

/* Icon-first toolbar control: one 30px glyph, with its explanation on hover
   (native title) and for assistive tech (aria-label). */
.workbench-capsule {
  position: relative;
  display: inline-grid;
  width: 1.875rem;
  height: 1.875rem;
  min-height: 1.875rem;
  flex: none;
  place-items: center;
  border: 0;
  border-radius: 0.5rem;
  background: transparent;
  color: var(--fg-muted);
  padding: 0;
  cursor: pointer;
  transition:
    background-color var(--dur-fast) var(--ease),
    color var(--dur-fast) var(--ease),
    transform var(--dur-micro) var(--ease);
}
.workbench-capsule:hover { background: var(--fill-hover); color: var(--fg); }
.workbench-capsule.active { background: var(--accent-soft); color: var(--accent); }
.workbench-capsule:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.workbench-kbd {
  flex: none;
  padding: 0.0625rem 0.3125rem;
  border-radius: 0.3125rem;
  background: var(--fill-track);
  color: var(--fg-muted);
  font: 600 0.625rem/1.4 ui-monospace, SFMono-Regular, Menlo, monospace;
  letter-spacing: -0.02em;
}

.workbench-icon {
  display: inline-grid;
  place-items: center;
  width: 1.875rem;
  height: 1.875rem;
  flex: none;
  border: 0;
  border-radius: 0.5rem;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
  text-decoration: none;
  transition:
    background-color var(--dur-fast) var(--ease),
    color var(--dur-fast) var(--ease),
    transform var(--dur-micro) var(--ease);
}
.workbench-icon:hover { background: var(--fill-hover); color: var(--fg); }
.workbench-icon.active { background: var(--accent-soft); color: var(--accent); }
.workbench-icon.danger:hover {
  background: color-mix(in srgb, var(--danger) 10%, transparent);
  color: var(--danger);
}

/* One press language for every topbar control: 3% down, straight back up. */
.workbench-toolbar button:active:not(:disabled),
.workbench-toolbar a:active {
  transform: scale(0.97);
}

.workbench-more { position: relative; }
.workbench-more-toggle[aria-expanded="true"] {
  background: var(--accent-soft);
  color: var(--accent);
}
.workbench-more-menu {
  position: absolute;
  top: calc(100% + 0.375rem);
  right: 0;
  z-index: 50;
  display: flex;
  flex-direction: column;
  gap: 0.125rem;
  min-width: 13.5rem;
  max-width: min(18rem, 82vw);
  max-height: min(70vh, 30rem);
  overflow-y: auto;
  padding: 0.375rem;
  border: 1px solid var(--glass-border);
  border-radius: var(--r-menu);
  /* Near-opaque glass: the blur still reads, but the toolbar icons behind can
     never bleed through a menu label. */
  background: color-mix(in srgb, var(--raised) 97%, transparent);
  box-shadow: var(--shadow-pop);
  -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));
  backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));
}
/* The menu itself takes focus (not its first row) so a mouse-opened menu does
   not paint a keyboard ring before the reader has typed a key. */
.workbench-more-menu:focus,
.workbench-more-menu:focus-visible {
  outline: none;
  box-shadow: var(--shadow-pop);
}
.workbench-more-section {
  margin: 0.25rem 0.375rem 0.125rem;
  color: var(--fg-muted);
  font-size: 0.625rem;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}
.workbench-more-item {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  width: 100%;
  min-height: 2rem;
  padding: 0 0.5rem;
  border: 0;
  border-radius: var(--r-item);
  background: transparent;
  color: var(--fg);
  font: inherit;
  font-size: 0.75rem;
  text-align: left;
  text-decoration: none;
  cursor: pointer;
  transition:
    background-color var(--dur-micro) var(--ease),
    color var(--dur-micro) var(--ease),
    transform var(--dur-micro) var(--ease);
}
.workbench-more-item:hover,
.workbench-more-item:focus-visible { background: var(--fill-hover); }
.workbench-more-item.active { color: var(--accent); }
.workbench-more-icon {
  display: inline-grid;
  flex: none;
  place-items: center;
  color: var(--fg-muted);
}
.workbench-more-item.active .workbench-more-icon { color: var(--accent); }
.workbench-more-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.workbench-more-state {
  flex: none;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  font-weight: 500;
}
.workbench-more-item.active .workbench-more-state { color: var(--accent); }
.workbench-more-divider {
  margin: 0.25rem;
  border: 0;
  border-top: 1px solid var(--hairline);
}
@media (max-width: 1220px) {
  .workbench-title { max-width: 9rem; }
}

.workbench-count {
  position: absolute;
  top: -0.25rem;
  right: -0.25rem;
  display: inline-grid;
  min-width: 1rem;
  height: 1rem;
  place-items: center;
  padding: 0 0.25rem;
  border-radius: 999px;
  background: var(--accent);
  box-shadow: 0 0 0 2px var(--raised);
  color: var(--on-accent);
  font-size: 0.5625rem;
  font-weight: 700;
  line-height: 1;
}
.workbench-pwa-update {
  color: var(--success);
}
.workbench-pwa-update:hover {
  color: var(--fg);
}
.workbench-new {
  display: inline-grid;
  width: 1.875rem;
  height: 1.875rem;
  min-height: 1.875rem;
  place-items: center;
  flex: none;
  border: 0;
  border-radius: 0.5rem;
  background: var(--accent-soft);
  color: var(--accent);
  padding: 0;
  cursor: pointer;
  transition:
    background-color var(--dur-fast) var(--ease),
    color var(--dur-fast) var(--ease),
    transform var(--dur-micro) var(--ease);
}
.workbench-new:hover {
  background: var(--selected);
  color: var(--fg);
}
.mobile-new-fab {
  position: fixed;
  right: 1rem;
  bottom: calc(0.5rem + env(safe-area-inset-bottom, 0px));
  z-index: 30;
  display: grid;
  width: 3.4375rem;
  height: 3.4375rem;
  place-items: center;
  border: 0;
  border-radius: 999px;
  background: var(--accent);
  color: var(--on-accent);
  padding: 0;
  box-shadow: 0 2px 8px rgb(0 0 0 / 0.10);
  cursor: pointer;
  transition:
    transform var(--dur-fast) var(--ease-spring),
    background-color var(--dur-fast) var(--ease);
}
.mobile-new-fab span { display: none; }
.dark .mobile-new-fab { box-shadow: 0 2px 10px rgb(0 0 0 / 0.30); }
.mobile-new-fab:active { transform: scale(0.94); }
.mobile-new-fab:focus-visible { outline: 2px solid var(--focus); outline-offset: 3px; }
.workbench-mobile-plugins {
  display: none;
  flex: none;
  align-items: center;
  justify-content: flex-end;
  gap: 0.25rem;
  min-height: 0;
}
.workbench-mobile-plugins:has(.plugin-slot-extensions:not(:empty)) {
  display: flex;
}
.workbench-body {
  position: relative;
  display: flex;
  flex: 1;
  min-height: 0;
  flex-direction: column;
  /* UI-045 A: desktop body is transparent — .workbench-main is the single
     canvas colour source. Mobile rules below keep today's surfaces. */
  background: transparent;
}
/* Conversation on the left, the docked right sidebar beside it. */
.workbench-split {
  display: flex;
  flex: 1;
  min-height: 0;
  min-width: 0;
  flex-direction: row;
}
.workbench-conversation {
  display: flex;
  flex: 1;
  min-height: 0;
  min-width: 0;
  flex-direction: column;
}
/* The file tree keeps its identity and data-test, but fills the panel it is
   docked into instead of being a left-hand drawer. */
.workbench-files.is-docked {
  width: 100%;
  min-width: 0;
  flex: 1;
  border-right: 0;
}
.rsb-tab-body {
  display: flex;
  flex: 1;
  min-height: 0;
  min-width: 0;
  flex-direction: column;
}
/* Live terminals sit in one persistent overlay inside the sidebar body. Each
   conversation's ThreadTerminal stays mounted in place; switching tabs or
   conversations only toggles its wrapper's display. */
.rsb-live-terminals {
  position: absolute;
  inset: 0;
  z-index: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  pointer-events: none;
}
.rsb-live-terminal {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  pointer-events: auto;
}
.workbench-tool-panel-note {
  margin: 0;
  padding: 0.75rem;
  color: var(--fg-muted);
  font-size: 0.75rem;
  line-height: 1.5;
}
.workbench-panes {
  display: flex;
  flex: 1;
  min-height: 0;
  min-width: 0;
  gap: 1px;
  background: var(--hairline);
}
.workbench-pane {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
  background: var(--raised);
}
/* UI-045 R2 (UI-048-B1): this pane must stay OPAQUE — .workbench-panes paints
   var(--hairline) behind its 1px gap for split dividers, so transparency
   here would flood the canvas with hairline. Mirror .workbench-main's dual
   canvas instead: dark drops to the L1 surface so the pane, the main canvas
   and the connected active tab all read as ONE painted layer. */
.dark .workbench-pane {
  background: var(--surface);
}
.workbench-panes.has-pages .workbench-pane.focused::after {
  content: "";
  position: absolute;
  inset: 0 0 auto;
  z-index: 2;
  height: 2px;
  background: color-mix(in srgb, var(--accent) 72%, transparent);
  pointer-events: none;
}
.workbench-pane.dragging {
  opacity: 0.6;
}
.workbench-pane-bar {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  min-height: 2rem;
  padding: 0 0.3125rem 0 0.5rem;
  border-bottom: 1px solid var(--hairline);
  background: var(--surface);
}
.workbench-drag {
  color: var(--fg-muted);
  font-size: 0.6875rem;
  letter-spacing: -0.15em;
  cursor: grab;
}
.workbench-pane-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  font-weight: 600;
}
.workbench-plugins {
  position: relative;
  flex: none;
  width: min(24rem, 38vw);
  min-height: 0;
  border-left: 1px solid var(--hairline);
  background: var(--surface);
}
/* Same as the files drawer: hand the width back while the panel is still leaving. */
@media (min-width: 1024px) {
  .workbench-plugins.ui-drawer-right-leave-active {
    position: absolute;
    inset: 0 0 0 auto;
    z-index: 35;
  }
  @media (max-width: 1439px) {
    .workbench-plugins.ui-drawer-right-leave-active { top: calc(3.25rem + var(--remote-control-notice-height, 0px)); }
  }
}
/* See the files drawer above: at narrow desktop widths the plugins panel
   docks below the topbar instead of squeezing the conversation column. */
@media (max-width: 1439px) and (min-width: 1024px) {
  .workbench-plugins { position: fixed; top: calc(3.25rem + var(--remote-control-notice-height, 0px)); right: 0; bottom: 0; z-index: 35; height: auto; border-right: 1px solid var(--hairline); }
}
.workbench-plugins-close {
  position: absolute;
  top: 0.5rem;
  right: 0.5rem;
  z-index: 1;
  display: inline-grid;
  place-items: center;
  width: 1.75rem;
  height: 1.75rem;
  border: 0;
  border-radius: 0.5rem;
  background: color-mix(in srgb, var(--surface) 86%, transparent);
  color: var(--fg-muted);
  cursor: pointer;
}
.workbench-plugins-close:hover { background: var(--fill-hover); color: var(--fg); }
.workbench-tool-panel {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--raised);
}
.workbench-tool-panel-header {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  min-height: calc(2.75rem + env(safe-area-inset-top, 0px));
  padding: env(safe-area-inset-top, 0px) 0.5rem 0;
  border-bottom: 1px solid var(--hairline);
  color: var(--fg-muted);
  font-size: 0.75rem;
}
.workbench-terminal-tabs {
  display: flex;
  flex: none;
  align-items: center;
  gap: 0.1875rem;
  min-height: 2rem;
  padding: 0.1875rem 0.375rem;
  overflow-x: auto;
  border-bottom: 1px solid var(--hairline);
  scrollbar-width: none;
}
.workbench-terminal-tabs::-webkit-scrollbar { display: none; }
.workbench-terminal-tab {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 0.3125rem;
  max-width: 10rem;
  min-height: 1.625rem;
  padding: 0.1875rem 0.3125rem 0.1875rem 0.5625rem;
  border: 0;
  border-radius: 0.5rem;
  background: transparent;
  color: var(--fg-muted);
  font: inherit;
  font-size: 0.75rem;
  cursor: pointer;
  transition:
    background-color var(--dur-fast) var(--ease),
    color var(--dur-fast) var(--ease),
    transform var(--dur-micro) var(--ease);
}
.workbench-terminal-tab:hover { background: var(--fill-hover); color: var(--fg); }
.workbench-terminal-tab.active { background: var(--accent-soft); color: var(--fg); }
.workbench-terminal-tab:active { transform: scale(0.97); }
.workbench-terminal-tab-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.workbench-terminal-tab-close {
  display: inline-grid;
  flex: none;
  place-items: center;
  width: 1.125rem;
  height: 1.125rem;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--fg-muted);
  font: inherit;
  font-size: 0.8125rem;
  line-height: 1;
  cursor: pointer;
}
.workbench-terminal-tab-close:hover { background: var(--fill-hover); color: var(--fg); }
.workbench-tool-panel-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
}
/* On the way out the panel overlays the conversation it reveals: the pane behind
   gets its full width immediately, so the exit never squeezes it mid-animation. */
.workbench-tool-panel.ui-drawer-right-leave-active {
  position: absolute;
  inset: 0;
}
.workbench-safe,
.workbench-plugin-failures {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  z-index: 44;
  padding: calc(0.375rem + env(safe-area-inset-top, 0px)) 0.75rem 0.375rem;
  border-bottom: 1px solid var(--hairline);
  background: color-mix(in srgb, var(--warning) 12%, var(--surface));
  color: var(--fg);
  font-size: 0.75rem;
}
.workbench-plugin-failures > div {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.125rem 0;
}
.workbench-plugin-failure-message {
  flex: 1;
  min-width: 0;
  margin: 0;
  overflow: hidden;
  color: var(--fg-muted);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.workbench-plugin-failures button {
  border: 1px solid var(--border);
  border-radius: 0.375rem;
  background: var(--bg);
  color: var(--fg);
  padding: 0.125rem 0.375rem;
  font: inherit;
  cursor: pointer;
}
.workbench-plugin-view {
  flex: 1;
  min-height: 0;
  overflow: auto;
}
.plugin-drawer-body {
  min-height: 0;
}
@media (max-width: 1023px) {
  .plugin-drawer-body {
    min-height: 100%;
  }
  .workbench-sidebar {
    position: fixed;
    inset: 0 auto 0 0;
    z-index: 40;
    width: min(17rem, 86vw);
    transform: translateX(-100%);
    transition: transform var(--dur-sheet) var(--ease-sheet);
    background: var(--bg);
    border-right: 1px solid transparent;
    box-shadow: none;
    padding-top: env(safe-area-inset-top, 0px);
  }
  .workbench-sidebar.is-open {
    transform: translateX(0);
    border-right-color: var(--hairline);
    box-shadow: 0 1rem 3rem color-mix(in srgb, var(--bg) 56%, transparent);
  }
  .workbench-sidebar.is-instant {
    transition: none;
  }
  /* Mobile home: one floating glass row, then the list filling the screen.
     The same ThreadSidebar instance is reused — it never turns into a drawer
     plus a second copy with diverging search/tab state. */
  .workbench-shell.is-mobile-home {
    flex-direction: column;
  }
  .workbench-shell.has-mobile-bar:not(.is-mobile-home) {
    --mobile-bar-inset: calc(3.25rem + env(safe-area-inset-top, 0px));
  }
  .workbench-shell.is-mobile-home .workbench-main {
    order: -1;
    flex: none;
    overflow: visible;
    background: transparent;
  }
  .workbench-shell.is-mobile-home .workbench-body {
    display: none;
  }
  .workbench-sidebar.is-home {
    position: relative;
    inset: auto;
    z-index: auto;
    order: 2;
    width: 100%;
    flex: 1 1 auto;
    min-height: 0;
    transform: none;
    transition: none;
    border-right: 0;
    box-shadow: none;
    background: var(--bg);
    padding-top: 0;
  }
  .workbench-main {
    margin: 0;
    border: 0;
    border-radius: 0;
    box-shadow: none;
    background: var(--bg);
  }
  .workbench-shell.sidebar-collapsed .workbench-main {
    margin-left: 0;
  }
  .workbench-panes.is-mobile .workbench-pane {
    display: none;
  }
  .workbench-panes.is-mobile .workbench-pane.focused::after {
    display: none;
  }
  .workbench-panes.is-mobile .workbench-pane.focused {
    display: flex;
  }
  .workbench-panes.is-mobile {
    touch-action: pan-y;
  }
  .workbench-panes.is-mobile.has-pages {
    padding-bottom: calc(3.5rem + env(safe-area-inset-bottom, 0px));
  }
  .workbench-title {
    max-width: 10rem;
  }
  .workbench-plugins {
    position: fixed;
    inset: 0;
    z-index: 45;
    width: 100vw;
    border-left: 0;
    background: var(--raised);
    padding-top: env(safe-area-inset-top, 0px);
  }
  .workbench-plugins-close {
    top: calc(0.5rem + env(safe-area-inset-top, 0px));
    width: 2.25rem;
    height: 2.25rem;
  }
  .workbench-tool-panel {
    height: auto;
  }
  .workbench-mobile-plugins {
    padding: 0.125rem 0.5rem;
    border-bottom: 1px solid var(--hairline);
    background: color-mix(in srgb, var(--surface) 88%, transparent);
  }
}
.workbench-mobile-actions {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0.375rem;
  padding: 0.25rem 0 0.75rem;
}
.workbench-mobile-actions button,
.workbench-mobile-actions a {
  display: flex;
  min-width: 0;
  min-height: 4.25rem;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.375rem;
  border: 0;
  border-radius: 0.75rem;
  background: var(--surface-2);
  color: var(--fg);
  padding: 0.5rem 0.25rem;
  font: inherit;
  font-size: 0.6875rem;
  line-height: 1.2;
  text-decoration: none;
  text-align: center;
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}
.workbench-mobile-actions button:hover,
.workbench-mobile-actions a:hover { background: var(--fill-hover); }
.workbench-mobile-actions button svg,
.workbench-mobile-actions a svg { flex: none; color: var(--fg-muted); }
.workbench-mobile-actions button span,
.workbench-mobile-actions a span { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* ── Reduced motion ───────────────────────────────────────────────────────
   Last block in this component on purpose: it re-states every transition and
   animation declared above, so a reader who asked for stillness never gets a
   slide, a scale or a loop. The shell's drawers already take their exit from
   the shared `.ui-*` vocabulary, which style.css flattens the same way. */
@media (prefers-reduced-motion: reduce) {
  .workbench-sidebar,
  .workbench-pane,
  .workbench-pane-tab,
  .workbench-icon,
  .workbench-capsule,
  .workbench-new,
  .workbench-more-item,
  .mobile-new-fab,
  .workbench-mobile-actions button,
  .workbench-mobile-actions a,
  .workbench-toolbar button,
  .workbench-toolbar a,
  .workbench-files,
  .workbench-files-backdrop,
  .workbench-backdrop,
  .workbench-plugins,
  .workbench-tool-panel,
  .workbench-more-menu {
    transition: none;
    animation: none;
  }
  .workbench-toolbar button:active,
  .workbench-toolbar-actions button:active:not(:disabled),
  .workbench-toolbar button:active:not(:disabled),
  .workbench-toolbar a:active {
    transform: none;
  }
}

/* Transparent team chrome */
.workbench-team-toggle { position: relative; }
.workbench-team-dot {
  position: absolute;
  top: 0.32rem;
  right: 0.32rem;
  width: 0.45rem;
  height: 0.45rem;
  border-radius: 999px;
  background: var(--fg-muted);
  box-shadow: 0 0 0 2px var(--surface);
  pointer-events: none;
}
.workbench-team-dot[data-state="running"] { background: rgb(var(--c-run, 34 197 94)); }
.workbench-team-dot[data-state="needs_approval"] { background: rgb(var(--c-warn, 217 119 6)); }
.workbench-team-dot[data-state="failed"] { background: rgb(var(--c-danger-text, 220 38 38)); }
.workbench-team-count {
  position: absolute;
  top: -0.05rem;
  right: -0.05rem;
  pointer-events: none;
}
.workbench-capsule:disabled { opacity: 0.45; cursor: not-allowed; }
.team-host-tab { display: flex; min-height: 0; flex-direction: column; }
.team-host-head {
  display: flex;
  min-height: 40px;
  flex: none;
  align-items: center;
  gap: 0.5rem;
  padding: 0 0.5rem;
  border-bottom: 1px solid var(--hairline);
  background: var(--surface);
}
.team-host-return {
  display: inline-flex;
  min-height: 30px;
  align-items: center;
  gap: 0.25rem;
  border: 0;
  border-radius: var(--r-btn, 0.5rem);
  background: transparent;
  color: var(--fg);
  padding: 0 0.4rem;
  font: inherit;
  font-size: 0.75rem;
  font-weight: 600;
  cursor: pointer;
}
.team-host-return:hover { background: var(--fill-hover); }
.team-host-return:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.team-host-name {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  color: var(--fg-muted);
  font-size: 0.75rem;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.team-host-pane { display: flex; min-height: 0; flex: 1; }
.team-host-pane > * { min-height: 0; min-width: 0; flex: 1; }
:deep(.team-locate-target) {
  outline: 2px solid var(--accent) !important;
  outline-offset: 2px !important;
}

/* Mobile full-screen member layer & list */
.mobile-team-layer {
  position: fixed;
  inset: 0;
  z-index: 90;
  display: flex;
  width: 100vw;
  max-width: 100vw;
  height: 100vh;
  height: 100dvh;
  overflow: hidden;
  flex-direction: column;
  background: var(--bg);
  color: var(--fg);
  padding-top: env(safe-area-inset-top, 0px);
  padding-bottom: env(safe-area-inset-bottom, 0px);
}
.mobile-team-bar {
  position: relative;
  display: flex;
  min-height: 3.25rem;
  flex: none;
  align-items: center;
  gap: 0.25rem;
  padding: 0 0.25rem;
  border-bottom: 1px solid var(--hairline);
  background: var(--surface);
}
.mobile-team-bar-button {
  display: inline-grid;
  width: 2.75rem;
  height: 2.75rem;
  flex: none;
  place-items: center;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--fg);
  cursor: pointer;
}
.mobile-team-bar-button:active { background: var(--fill-hover); }
.mobile-team-bar-button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.mobile-team-bar-title {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  padding-left: 0.25rem;
  font-size: 0.875rem;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mobile-team-bar-spacer { width: 2.75rem; flex: none; }
.mobile-team-title {
  display: flex;
  min-width: 0;
  min-height: 2.75rem;
  flex: 1;
  align-items: center;
  gap: 0.5rem;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--fg);
  padding: 0 0.5rem;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.mobile-team-title:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.mobile-team-title-avatar,
.mobile-team-row-avatar,
.mobile-team-switch-avatar {
  position: relative;
  display: inline-grid;
  flex: none;
  place-items: center;
}
.mobile-team-title-copy,
.mobile-team-row-copy {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 0.0625rem;
  line-height: 1.2;
}
.mobile-team-title-copy strong,
.mobile-team-row-copy strong {
  overflow: hidden;
  font-size: 0.8125rem;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mobile-team-title-copy small,
.mobile-team-row-copy small {
  overflow: hidden;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mobile-team-machine-icon {
  display: inline-block;
  margin-right: 0.1875rem;
  vertical-align: -0.125rem;
}
.mobile-team-title-status,
.mobile-team-row-status-icon,
.mobile-team-switch-status {
  position: absolute;
  right: -0.25rem;
  bottom: -0.25rem;
  display: inline-grid;
  width: 1rem;
  height: 1rem;
  place-items: center;
  border-radius: 999px;
  background: var(--surface);
}
.mobile-team-switcher {
  display: flex;
  height: 3.25rem;
  min-height: 3.25rem;
  flex: none;
  align-items: center;
  gap: 0.25rem;
  overflow-x: auto;
  overflow-y: hidden;
  padding: 0 0.5rem;
  border-bottom: 1px solid var(--hairline);
  background: var(--surface);
  scrollbar-width: none;
}
.mobile-team-switcher::-webkit-scrollbar { display: none; }
.mobile-team-switch {
  display: inline-grid;
  width: 2.75rem;
  height: 2.75rem;
  min-width: 2.75rem;
  flex: none;
  place-items: center;
  border: 0;
  border-radius: 999px;
  background: transparent;
  padding: 0;
  cursor: pointer;
}
.mobile-team-switch.active { box-shadow: 0 0 0 2px var(--accent); }
.mobile-team-switch:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.mobile-team-body { display: flex; min-height: 0; min-width: 0; flex: 1; }
.mobile-team-pane { display: flex; min-width: 0; min-height: 0; flex: 1; }
.mobile-team-pane > * { min-width: 0; min-height: 0; flex: 1; }
.mobile-team-list {
  min-height: 0;
  flex: 1;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 0.5rem 0.75rem 6rem;
}
.mobile-team-list-item {
  position: relative;
  display: flex;
  align-items: center;
  border-bottom: 1px solid var(--hairline);
}
.mobile-team-list-row {
  display: flex;
  min-height: 3.5rem;
  min-width: 0;
  flex: 1;
  align-items: center;
  gap: 0.625rem;
  border: 0;
  background: transparent;
  color: var(--fg);
  padding: 0.5rem 0.25rem;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.mobile-team-list-row:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.mobile-team-row-more {
  display: inline-grid;
  width: 2.75rem;
  height: 2.75rem;
  flex: none;
  place-items: center;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}
.mobile-team-row-more:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.mobile-team-menu {
  position: absolute;
  top: calc(100% - 0.25rem);
  right: 0.25rem;
  z-index: 5;
  display: grid;
  min-width: 11rem;
  padding: 0.25rem;
  border: 1px solid var(--hairline);
  border-radius: var(--r-menu, 0.625rem);
  background: var(--raised);
  box-shadow: var(--shadow-pop);
}
.mobile-team-menu.is-header { top: calc(100% + 0.25rem); right: 0.25rem; }
.mobile-team-menu button {
  min-height: 2.75rem;
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  color: var(--fg);
  padding: 0 0.625rem;
  font: inherit;
  font-size: 0.8125rem;
  text-align: left;
  cursor: pointer;
}
.mobile-team-menu button:hover { background: var(--fill-hover); }
.mobile-team-menu button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.mobile-team-list-footer {
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  display: flex;
  flex-direction: column;
  gap: 0.375rem;
  padding: 0.5rem 0.75rem calc(0.5rem + env(safe-area-inset-bottom, 0px));
  border-top: 1px solid var(--hairline);
  background: var(--surface);
}
.mobile-team-add {
  display: inline-flex;
  min-height: 2.75rem;
  align-items: center;
  justify-content: center;
  gap: 0.375rem;
  border: 1px solid var(--hairline);
  border-radius: 0.625rem;
  background: var(--raised);
  color: var(--fg);
  padding: 0 0.75rem;
  font: inherit;
  font-size: 0.8125rem;
  font-weight: 600;
  cursor: pointer;
}
.mobile-team-add:disabled { opacity: 0.45; cursor: not-allowed; }
.mobile-team-add:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.mobile-team-empty {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 0.5rem;
  padding: 1.5rem 0.25rem;
}
.mobile-team-empty h2 { margin: 0; font-size: 0.9375rem; font-weight: 650; }
.mobile-team-empty p { margin: 0; color: var(--fg-muted); font-size: 0.8125rem; line-height: 1.5; }
.mobile-team-empty small { color: var(--fg-muted); font-size: 0.6875rem; line-height: 1.4; }
.mobile-team-primary,
.mobile-team-secondary {
  min-height: 2.75rem;
  border-radius: 0.625rem;
  padding: 0 0.875rem;
  font: inherit;
  font-size: 0.8125rem;
  font-weight: 600;
  cursor: pointer;
}
.mobile-team-primary { border: 0; background: var(--accent); color: var(--on-accent); }
.mobile-team-primary:disabled { opacity: 0.45; cursor: not-allowed; }
.mobile-team-secondary { border: 1px solid var(--hairline); background: var(--raised); color: var(--fg); }
.mobile-team-primary:focus-visible,
.mobile-team-secondary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.mobile-team-no-agents {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  border: 1px solid var(--hairline);
  border-radius: 0.5rem;
  padding: 0.5rem 0.625rem;
}
.mobile-team-no-agents button {
  min-height: 2.75rem;
  border: 0;
  background: transparent;
  color: var(--fg);
  font: inherit;
  font-size: 0.75rem;
  cursor: pointer;
  text-decoration: underline;
  text-underline-offset: 0.1875rem;
}
.mobile-team-picker-page {
  display: flex;
  min-height: 0;
  flex: 1;
  overflow-y: auto;
  padding: 0.5rem 0.75rem 1rem;
}
.mobile-team-picker-page > * { width: 100%; }
</style>
