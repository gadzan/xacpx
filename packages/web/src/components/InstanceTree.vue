<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ArchiveRestore, Ban, Bot, Check, ChevronRight, Columns2, Folder, GitFork, Link2, Loader2, MessageSquare, Monitor, Moon, MoreHorizontal, Pencil, Pin, PinOff, Plus, Settings2, SquareTerminal, Trash2, Unplug, Filter } from "lucide-vue-next";
import { useInstancesStore, groupArchivedKey, nextSessionForkAlias, parseGroupArchivedKey, supportsBotDedicatedWorkspaceCleanup, supportsDesktop, supportsSessionForkAgent, supportsSessionForkHandoff } from "../stores/instances";
import { useChatStore } from "../stores/chat";
import { useCenterTabsStore, sessionKey } from "../stores/center-tabs";
import { useTerminalStore } from "../stores/terminal";
import { useDirectBotsStore } from "../stores/direct-bots";
import { primaryKeyFor, useSplitLayoutStore } from "../stores/split-layout";
import { useGroupsStore } from "../stores/groups";
import { detachSessionTerminal } from "../lib/session-terminal";
import { confirm } from "../lib/use-confirm";
import { showActionToast } from "../lib/use-action-toast";
import { dismissToast, pushToast } from "../lib/use-toasts";
import { useSwipeActions } from "../lib/use-swipe-actions";
import { useDropdown } from "../lib/use-dropdown";
import type { DropdownGroup } from "../lib/use-dropdown";
import { randomUuid } from "../lib/random-id";
import { groupSessions, dedupedSessionName, sessionPresentationName, archivedLast } from "../lib/sidebar-group-mode";
import NewSessionDialog from "./NewSessionDialog.vue";
import ManageInstanceDialog from "./ManageInstanceDialog.vue";
import AgentIcon from "./AgentIcon.vue";
import BotAvatar from "./BotAvatar.vue";
import GroupAvatarStack from "./GroupAvatarStack.vue";
import BotDialog from "./BotDialog.vue";
import GroupDialog from "./GroupDialog.vue";
import BotRemovalDialog from "./BotRemovalDialog.vue";
import DropdownPanel from "./DropdownPanel.vue";
import Tooltip from "./Tooltip.vue";
import type { GroupArchivedMode, GroupArchivedState, InstanceView } from "../stores/instances";
import type { BotDetailDto, BotSummaryDto, GroupSummaryDto } from "@ganglion/xacpx-relay-protocol";

// Local directive: focus + select an element on mount (the rename input).
const vFocus = {
  mounted(el: HTMLInputElement) { el.focus(); el.select(); },
};

const store = useInstancesStore();
const chat = useChatStore();
const centerTabs = useCenterTabsStore();
const terminals = useTerminalStore();
const directBotsStore = useDirectBotsStore();
const groupsStore = useGroupsStore();
const { t } = useI18n();

// A session row carries the agent NAME; the brand glyph keys on its driver. The
// store resolves the driver on the session's execution machine, so a remote row
// can never borrow the owner's same-name adapter.
function driverFor(inst: InstanceView, s: Pick<InstanceView["sessions"][number], "agent" | "driver" | "effectiveTarget" | "executionInstanceId">): string | undefined {
  return store.sessionDriver(inst.id, s);
}
function driverForBot(inst: InstanceView, bot: Pick<BotSummaryDto, "agent" | "executionInstanceId">): string | undefined {
  return store.executionDriver(inst.id, bot.executionInstanceId, bot.agent);
}
function driverForAgentGroup(inst: InstanceView, rows: InstanceView["sessions"]): string | undefined {
  const drivers = new Set(rows.map((row) => driverFor(inst, row)));
  if (drivers.size !== 1) return undefined;
  return [...drivers][0];
}
const emit = defineEmits<{
  select: [instanceId: string, alias: string];
  selectBot: [instanceId: string, botId: string];
  selectGroup: [instanceId: string, groupId: string];
  /** Instance-level Desktop open: independent of any chat/session selection. */
  openDesktop: [instanceId: string];
}>();
const dialogFor = ref<{ id: string; name: string; presetAgent?: string; presetWorkspace?: string } | null>(null);
const manageFor = ref<{ id: string; name: string } | null>(null);
const botDialogFor = ref<{
  instanceId: string;
  instanceName: string;
  bot?: BotDetailDto | BotSummaryDto;
  resumeGroupCreate?: boolean;
} | null>(null);
const groupDialogFor = ref<{ instanceId: string; instanceName: string; group?: GroupSummaryDto } | null>(null);

type NavMode = "sessions" | "bots";
/** One mode for the whole sidebar: the tab row sits above the instance cards, so
 *  switching it switches every instance's section at once. */
const navMode = ref<NavMode>("sessions");
/**
 * The tab follows what the center pane is showing.
 *
 * A refresh restores the selected Bot or Group in the center while the sidebar
 * reset to "sessions", so the highlighted tab disagreed with the page next to
 * it. Deriving the mode from the selection keeps the two in step without
 * persisting a second copy of the answer.
 *
 * A manual tab click still wins until the selection itself changes: the reader
 * may legitimately browse Bots while a session is open, and snapping back on
 * every render would fight them.
 */
const modePinned = ref(false);
watch(
  () => [directBotsStore.isBotSelected, groupsStore.isGroupSelected] as const,
  ([botSelected, groupSelected]) => {
    const next: NavMode = botSelected || groupSelected ? "bots" : "sessions";
    // A different selection than the pinned tab was made: the reader moved on, so
    // the pin no longer describes anything and the tabs follow the center again.
    if (modePinned.value && next !== navMode.value) modePinned.value = false;
    if (modePinned.value || next === navMode.value) return;
    navMode.value = next;
    loadModeData();
  },
  { immediate: true },
);
/** Bot and Group lists are per-instance facts fetched on demand, so entering the
 *  Bots mode for the whole list means fetching both rows of every online instance. */
function loadModeData(): void {
  if (navMode.value === "sessions") return;
  for (const inst of store.instances) {
    if (!inst.online) continue;
    if (!directBotsStore.botsLoaded[inst.id]) {
      void directBotsStore.loadBots(inst.id).catch(() => {});
    }
    // The mixed rows draw the groups with their members' avatars, so the catalog
    // has to load with the list - not only for the Bot rows themselves.
    if (!groupsStore.groupsLoaded[inst.id]) void groupsStore.loadGroups(inst.id).catch(() => {});
  }
}
function setMode(mode: NavMode): void {
  navMode.value = mode;
  // Choosing a tab by hand outranks the selection: browsing Bots while a session
  // stays open is normal. The pin is released when the selection changes, so the
  // tabs follow the center pane again from then on.
  modePinned.value = true;
  loadModeData();
}
// ── Mixed Bots + Groups list with pins ─────────────────────────────────────
// Groups live inside the Bots tab now: one mixed list per instance, pinned rows
// first, then the rest alphabetically. Pins are per-instance browser state
// (localStorage) — they only reorder the sidebar, never server data.
type MixedPin = string;
function pinnedKey(instanceId: string): string {
  return `xacpx.pinned.${instanceId}`;
}
function loadPinned(instanceId: string): MixedPin[] {
  try {
    const raw = localStorage.getItem(pinnedKey(instanceId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((v): v is string => typeof v === "string");
  } catch { return []; }
}
const pinnedByInstance = ref<Record<string, MixedPin[]>>({});
function pinnedOf(instanceId: string): MixedPin[] {
  if (!pinnedByInstance.value[instanceId]) {
    pinnedByInstance.value = { ...pinnedByInstance.value, [instanceId]: loadPinned(instanceId) };
  }
  return pinnedByInstance.value[instanceId];
}
function savePinned(instanceId: string, pins: MixedPin[]): void {
  pinnedByInstance.value = { ...pinnedByInstance.value, [instanceId]: pins };
  try { localStorage.setItem(pinnedKey(instanceId), JSON.stringify(pins)); } catch { /* best-effort */ }
}
function botPinOf(botId: string): MixedPin { return `bot:${botId}`; }
function groupPinOf(groupId: string): MixedPin { return `group:${groupId}`; }
function isPinned(instanceId: string, pin: MixedPin): boolean {
  return pinnedOf(instanceId).includes(pin);
}
function togglePin(instanceId: string, pin: MixedPin): void {
  const cur = pinnedOf(instanceId);
  savePinned(instanceId, cur.includes(pin) ? cur.filter((p) => p !== pin) : [...cur, pin]);
}
function isBotPinned(instanceId: string, botId: string): boolean {
  return isPinned(instanceId, botPinOf(botId));
}
function isGroupPinned(instanceId: string, groupId: string): boolean {
  return isPinned(instanceId, groupPinOf(groupId));
}
type MixedEntry =
  | { kind: "bot"; bot: BotSummaryDto }
  | { kind: "group"; group: GroupSummaryDto }
  | { kind: "disabled-toggle" };
/** Pinned rows first (in pin order), then unpinned Bots + Groups mixed by name. */
function mixedEntries(instanceId: string): MixedEntry[] {
  const bots = (directBotsStore.botsByInstance[instanceId] ?? []).filter((b) => b.retired !== true);
  const groups = groupsStore.groupsByInstance[instanceId] ?? [];
  const pins = pinnedOf(instanceId);
  const botById = new Map(bots.map((b) => [b.id, b]));
  const groupById = new Map(groups.map((g) => [g.id, g]));
  const pinnedEntries: MixedEntry[] = [];
  for (const pin of pins) {
    if (pin.startsWith("bot:")) {
      const bot = botById.get(pin.slice(4));
      if (bot && bot.enabled) pinnedEntries.push({ kind: "bot", bot });
      else if (bot && !bot.enabled) pinnedEntries.push({ kind: "bot", bot });
    } else if (pin.startsWith("group:")) {
      const group = groupById.get(pin.slice(6));
      if (group) pinnedEntries.push({ kind: "group", group });
    }
  }
  const pinnedIds = new Set(pins);
  const unpinnedBots = bots.filter((b) => b.enabled && !pinnedIds.has(botPinOf(b.id)));
  const unpinnedGroups = groups.filter((g) => !pinnedIds.has(groupPinOf(g.id)));
  const mixed: Array<Extract<MixedEntry, { kind: "bot" | "group" }>> = [
    ...unpinnedBots.map((bot) => ({ kind: "bot" as const, bot })),
    ...unpinnedGroups.map((group) => ({ kind: "group" as const, group })),
  ];
  mixed.sort((a, b) => {
    const an = a.kind === "bot" ? a.bot.name : a.group.title;
    const bn = b.kind === "bot" ? b.bot.name : b.group.title;
    return an.localeCompare(bn, undefined, { sensitivity: "base" });
  });
  const entries: MixedEntry[] = [...pinnedEntries, ...mixed];
  const disabledUnpinned = bots.filter((b) => !b.enabled && !pinnedIds.has(botPinOf(b.id)));
  if (disabledUnpinned.length || pinnedEntries.some((e) => e.kind === "bot" && !e.bot.enabled)) {
    // Keep the collapsed Disabled section for the rest; pinned disabled Bots
    // already render at the top so they never vanish.
    const hiddenDisabled = disabledUnpinned.filter((b) => !disabledBotsOpen.value.has(instanceId) ? true : false);
    void hiddenDisabled;
    if (disabledUnpinned.length) entries.push({ kind: "disabled-toggle" });
    if (disabledBotsOpen.value.has(instanceId)) {
      for (const bot of disabledUnpinned) entries.push({ kind: "bot", bot });
    } else {
      // Still show a disabled Bot when it is the current selection.
      for (const bot of disabledUnpinned) {
        if (isBotSelected(instanceId, bot.id)) entries.push({ kind: "bot", bot });
      }
    }
  }
  return entries;
}
function botsListCount(instanceId: string): number {
  return (directBotsStore.botsByInstance[instanceId] ?? []).filter((b) => b.retired !== true).length;
}
function mixedListCount(instanceId: string): number {
  return botsListCount(instanceId) + (groupsStore.groupsByInstance[instanceId] ?? []).length;
}
function mixedEmpty(instanceId: string): boolean {
  return mixedListCount(instanceId) === 0;
}
/** All Bots disabled (and no Groups / pins to show): keep the old Disabled
 *  explanation instead of an empty list. Groups present suppress it — the
 *  list is not empty then. */
function showAllDisabled(instanceId: string): boolean {
  if (!directBotsStore.botsLoaded[instanceId]) return false;
  if (disabledBotsOpen.value.has(instanceId)) return false;
  if (pinnedOf(instanceId).length) return false;
  if ((groupsStore.groupsByInstance[instanceId] ?? []).length) return false;
  return !botsWithEnabled(instanceId, true).length && !!botsWithEnabled(instanceId, false).length;
}
// An instance that appears or comes back online while the sidebar shows Bots has
watch(
  () => store.instances.filter((i) => i.online).map((i) => i.id).join("\u0000"),
  () => loadModeData(),
);
const splitLayout = useSplitLayoutStore();
function currentSplitPrimary(): string {
  if (chat.instanceId && chat.sessionAlias) return primaryKeyFor({ kind: "session", instanceId: chat.instanceId, sessionAlias: chat.sessionAlias });
  if (directBotsStore.instanceId && directBotsStore.selectedBotId) return primaryKeyFor({ kind: "bot", instanceId: directBotsStore.instanceId, botId: directBotsStore.selectedBotId });
  return "";
}
function openSessionSplit(instanceId: string, alias: string): void {
  const primary = currentSplitPrimary();
  if (!primary) {
    splitLayout.ensureLayout(primaryKeyFor({ kind: "session", instanceId, sessionAlias: alias }));
    return;
  }
  splitLayout.addColumn(primary, { kind: "session", instanceId, sessionAlias: alias }, "manual");
}
function openBotSplit(instanceId: string, botId: string): void {
  const primary = currentSplitPrimary();
  if (!primary) {
    splitLayout.ensureLayout(primaryKeyFor({ kind: "bot", instanceId, botId }));
    return;
  }
  splitLayout.addColumn(primary, { kind: "bot", instanceId, botId }, "manual");
}
function onBotTap(instanceId: string, botId: string, e?: MouseEvent): void {
  if (e?.altKey) { openBotSplit(instanceId, botId); return; }
  emit("selectBot", instanceId, botId);
}
function onGroupTap(instanceId: string, groupId: string): void {
  emit("selectGroup", instanceId, groupId);
}
/** Reload the Groups list after a failed fetch. groupsLoaded stays false on
 *  failure, so this is also what the next Groups-mode entry does — the
 *  affordance just lets the user trigger it without leaving the mode. */
function retryGroupsLoad(instanceId: string): void {
  void groupsStore.loadGroups(instanceId).catch(() => {});
}
function onBotSaved(bot: BotDetailDto): void {
  const opened = botDialogFor.value;
  if (opened && !opened.resumeGroupCreate) emit("selectBot", opened.instanceId, bot.id);
}
// BotDialog emits close after saved, so the Group form reopens here on both paths.
function onBotDialogClose(): void {
  const opened = botDialogFor.value;
  botDialogFor.value = null;
  if (opened?.resumeGroupCreate) groupDialogFor.value = { instanceId: opened.instanceId, instanceName: opened.instanceName };
}
function onGroupSaved(group: GroupSummaryDto): void {
  const opened = groupDialogFor.value;
  if (opened && !opened.group) emit("selectGroup", opened.instanceId, group.id);
}
function onGroupCreateBot(): void {
  const opened = groupDialogFor.value;
  groupDialogFor.value = null;
  if (opened) botDialogFor.value = { instanceId: opened.instanceId, instanceName: opened.instanceName, resumeGroupCreate: true };
}
const removalFor = ref<{ instanceId: string; bot: BotSummaryDto } | null>(null);

const disabledBotsOpen = ref<Set<string>>(new Set());
const enablingBots = ref<Set<string>>(new Set());
function botsWithEnabled(instanceId: string, enabled: boolean): BotSummaryDto[] {
  // A removed Bot is not disabled — it is gone from the catalog entirely once
  // the daemon catches up, so this filter only bridges the window where a
  // stale snapshot (or an older daemon) still carries the row.
  return (directBotsStore.botsByInstance[instanceId] ?? [])
    .filter((b) => b.enabled === enabled && b.retired !== true);
}
/** A group's members in the group's own order, which is also the collage's. */
function groupMemberBots(instanceId: string, group: GroupSummaryDto): BotSummaryDto[] {
  const byId = new Map((directBotsStore.botsByInstance[instanceId] ?? []).map((b) => [b.id, b]));
  return group.botIds.flatMap((id) => {
    const bot = byId.get(id);
    return bot ? [bot] : [];
  });
}
function groupDisabledCount(instanceId: string, group: GroupSummaryDto): number {
  return groupMemberBots(instanceId, group).filter((b) => !b.enabled || b.retired).length;
}
function isBotSelected(instanceId: string, botId: string): boolean {
  return directBotsStore.instanceId === instanceId && directBotsStore.selectedBotId === botId;
}
// Disabled Bots live under the collapsed Disabled toggle; the mixed list
// renders them via mixedEntries (pinned disabled stay visible at the top,
// the selected one stays even while collapsed).
function toggleDisabledBots(instanceId: string): void {
  const next = new Set(disabledBotsOpen.value);
  if (next.has(instanceId)) next.delete(instanceId);
  else next.add(instanceId);
  disabledBotsOpen.value = next;
}
// Enabling and disabling are the same persisted patch (`enabled` on the Bot);
// only the feedback copy differs. Queued work may start on re-enable, so the
// success toast says so instead of a bare "saved".
async function setBotEnabled(instanceId: string, bot: BotSummaryDto, enabled: boolean): Promise<void> {
  const key = `${instanceId}:${bot.id}`;
  if (enablingBots.value.has(key)) return;
  enablingBots.value = new Set(enablingBots.value).add(key);
  try {
    await directBotsStore.updateBot(instanceId, bot.id, { enabled });
    pushToast(
      "success",
      enabled ? "bot.lifecycle.enabled" : "bot.lifecycle.disabled",
      { name: bot.name },
    );
  } catch {
    pushToast(
      "error",
      enabled ? "bot.lifecycle.enableFailed" : "bot.lifecycle.disableFailed",
      { name: bot.name },
    );
    void directBotsStore.loadBots(instanceId).catch(() => {});
  } finally {
    const next = new Set(enablingBots.value);
    next.delete(key);
    enablingBots.value = next;
  }
}

function openBotRemoval(instanceId: string, bot: BotSummaryDto): void {
  if (bot.retired) return; // A removed Bot has nothing left to remove.
  removalFor.value = { instanceId, bot };
}

// ── Per-Bot ⋯ menu ─────────────────────────────────────────────────────────
// Its own controller (not the session one): the trigger is always visible on every
// Bot row, so two menus of different kinds must never share state. Keys are
// namespaced with `bot:` because Bot ids and session aliases come from different
// id spaces and a bare `${instanceId}:${id}` key could collide.
const botMenuDd = useDropdown();
const botMenuFor = ref<string | null>(null);
function botMenuKey(instanceId: string, botId: string): string {
  return `${instanceId}:bot:${botId}`;
}
function botMenuOpen(instanceId: string, botId: string): boolean {
  return botMenuDd.open && botMenuFor.value === botMenuKey(instanceId, botId);
}
function toggleBotMenu(instanceId: string, botId: string, el: HTMLElement): void {
  const key = botMenuKey(instanceId, botId);
  botMenuDd.trigger = el;
  if (botMenuDd.open && botMenuFor.value === key) {
    botMenuDd.closeMenu();
    return;
  }
  botMenuFor.value = key;
  botMenuDd.openMenu();
}
/** Edit / pin / enable-or-disable / remove. A removed Bot can do neither of the last two. */
function botMenuGroups(instanceId: string, bot: BotSummaryDto): DropdownGroup[] {
  const pending = enablingBots.value.has(`${instanceId}:${bot.id}`);
  const pinned = isBotPinned(instanceId, bot.id);
  return [
    {
      rows: [
        { value: "edit", label: t("bot.actions.edit"), icon: Pencil, testId: "bot-menu-edit" },
        {
          value: "pin",
          label: t(pinned ? "bot.actions.unpin" : "bot.actions.pin"),
          icon: pinned ? PinOff : Pin,
          testId: "bot-menu-pin",
        },
        {
          value: "toggle",
          label: t(bot.enabled ? "bot.actions.disable" : "bot.actions.enable"),
          icon: Ban,
          disabled: pending || bot.retired === true,
          testId: "bot-menu-toggle",
        },
        {
          value: "delete",
          label: bot.retired ? t("bot.removal.removed") : t("bot.removal.action"),
          icon: Trash2,
          danger: !bot.retired,
          disabled: bot.retired === true,
          separatorBefore: true,
          testId: "bot-menu-delete",
        },
      ],
    },
  ];
}
function onBotMenuSelect(instanceId: string, instanceName: string, bot: BotSummaryDto, value: string): void {
  botMenuDd.closeMenu();
  if (value === "edit") botDialogFor.value = { instanceId, instanceName, bot };
  else if (value === "pin") togglePin(instanceId, botPinOf(bot.id));
  else if (value === "toggle") void setBotEnabled(instanceId, bot, !bot.enabled);
  else if (value === "delete") openBotRemoval(instanceId, bot);
}
// ── Per-Group menu (pin + edit) ────────────────────────────────────────────
const groupMenuDd = useDropdown();
const groupMenuFor = ref<string | null>(null);
function groupMenuKey(instanceId: string, groupId: string): string {
  return `${instanceId}:group:${groupId}`;
}
function groupMenuOpen(instanceId: string, groupId: string): boolean {
  return groupMenuDd.open && groupMenuFor.value === groupMenuKey(instanceId, groupId);
}
function toggleGroupMenu(instanceId: string, groupId: string, el: HTMLElement): void {
  const key = groupMenuKey(instanceId, groupId);
  groupMenuDd.trigger = el;
  if (groupMenuDd.open && groupMenuFor.value === key) {
    groupMenuDd.closeMenu();
    return;
  }
  groupMenuFor.value = key;
  groupMenuDd.openMenu();
}
function groupMenuGroups(instanceId: string, group: GroupSummaryDto): DropdownGroup[] {
  const pinned = isGroupPinned(instanceId, group.id);
  return [
    {
      rows: [
        { value: "edit", label: t("group.manage.editTitle"), icon: Pencil, testId: "group-menu-edit" },
        {
          value: "pin",
          label: t(pinned ? "bot.actions.unpin" : "bot.actions.pin"),
          icon: pinned ? PinOff : Pin,
          testId: "group-menu-pin",
        },
      ],
    },
  ];
}
function onGroupMenuSelect(instanceId: string, instanceName: string, group: GroupSummaryDto, value: string): void {
  groupMenuDd.closeMenu();
  if (value === "edit") groupDialogFor.value = { instanceId, instanceName, group };
  else if (value === "pin") togglePin(instanceId, groupPinOf(group.id));
}

// 1Hz clock so working-session elapsed badges tick.
const nowMs = ref(Date.now());
const timer = setInterval(() => { nowMs.value = Date.now(); }, 1000);
onUnmounted(() => clearInterval(timer));

// Compact elapsed label (e.g. "12s", "3m", "1h") for a working session, or "".
function elapsedLabel(instanceId: string, alias: string): string {
  const since = chat.runningSince(instanceId, alias);
  if (since === null) return "";
  const s = Math.max(0, Math.floor((nowMs.value - since) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  return `${Math.floor(s / 3600)}h`;
}

function isSelected(instanceId: string, alias: string): boolean {
  return chat.instanceId === instanceId && chat.sessionAlias === alias;
}

// Terminal-open marker: the center-tabs store already keeps a Terminal tab per session
// (including background sessions). Overlay it on the agent glyph so the row width and
// title space stay unchanged. Agent-grouping drops the glyph, so that path pins the
// badge with position:absolute in the button's left padding — out of the flex flow,
// so it neither consumes gap-2 nor overlaps the attention-dot.
function hasOpenTerminal(instanceId: string, alias: string): boolean {
  return centerTabs.hasTerminal(sessionKey(instanceId, alias));
}

// Per-instance collapse state (expanded by default). Sessions are loaded by an explicit
// sidebar action, so this just shows/hides the rows once data is available.
const collapsed = ref<Set<string>>(new Set());
function isExpanded(id: string): boolean {
  return !collapsed.value.has(id);
}
function toggle(id: string) {
  const next = new Set(collapsed.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  collapsed.value = next;
  openSwipeFor.value = null;
}

function activeSessions(inst: InstanceView): InstanceView["sessions"] {
  return inst.sessions.filter((session) => !session.archived);
}

// Long session lists get noisy fast — cap the rendered rows per instance and let the
// user opt into the rest via "show N more" (mirrors the instance collapse/expand
// pattern above, but keyed independently since either can toggle without the other).
const SESSION_CAP = 10;
const sessionsExpanded = ref<Set<string>>(new Set());
const archivedExpanded = ref<Set<string>>(new Set());
function toggleSessions(id: string) {
  const next = new Set(sessionsExpanded.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  sessionsExpanded.value = next;
}
function archivedIsExpanded(id: string): boolean {
  return archivedExpanded.value.has(id);
}
async function toggleArchived(id: string): Promise<void> {
  const next = new Set(archivedExpanded.value);
  if (next.has(id)) {
    next.delete(id);
    archivedExpanded.value = next;
    return;
  }
  const inst = store.byId(id);
  if (inst) await ensureSleepingLoaded(inst);
  next.add(id);
  archivedExpanded.value = next;
}
// The one instance-level 「已睡眠会话」 filter drives both layouts: flat mode loads the
// instance snapshot, grouped modes load the first sleeping page of every visible group.
async function ensureSleepingLoaded(inst: InstanceView): Promise<void> {
  const mode = groupModeOf(inst);
  if (mode === "instance") {
    if (!inst.archivedSessionsLoaded) await store.loadArchivedSessions(inst.id).catch(() => {});
    return;
  }
  await Promise.all(groupSessions(activeSessions(inst), mode).map((g) => {
    const state = inst.groupArchived?.[groupArchivedKey(mode, g.key)];
    if (state?.loaded || state?.loading) return undefined;
    return store.loadGroupArchivedSessions(inst.id, mode, g.key).catch(() => {});
  }));
}
function displaySessions(inst: InstanceView): InstanceView["sessions"] {
  if (!archivedIsExpanded(inst.id)) return activeSessions(inst);
  return inst.sessions;
}
function visibleSessions(inst: InstanceView): InstanceView["sessions"] {
  const active = activeSessions(inst);
  const activeVisible = sessionsExpanded.value.has(inst.id) ? active : active.slice(0, SESSION_CAP);
  if (!archivedIsExpanded(inst.id)) return activeVisible;
  const archived = archivedLast(inst.sessions.filter((session) => session.archived));
  return [...activeVisible, ...archived];
}

// ── Second-level grouping (workspace / agent) ───────────────────────────────
// The per-instance mode lives in the store (localStorage-backed). Flat mode keeps
// the SESSION_CAP truncation; grouped modes render every session — group collapse
// is the length control there.
function groupModeOf(inst: InstanceView) {
  return store.groupModeFor(inst.id);
}

interface SidebarSection {
  /** Group name (workspace or agent), or null for the flat (ungrouped) section. */
  key: string | null;
  sessions: InstanceView["sessions"];
  /** Sleeping rows paged in for this group (grouped modes only, when expanded). */
  archivedSessions?: InstanceView["sessions"];
  archivedState?: GroupArchivedState;
}
function sectionsFor(inst: InstanceView): SidebarSection[] {
  const mode = groupModeOf(inst);
  if (mode === "instance") return [{ key: null, sessions: visibleSessions(inst) }];
  // Grouped modes page sleeping sessions PER GROUP from the server; groups come from
  // active sessions plus any group already tracked in groupArchived (so a group whose
  // last active session was just archived stays visible with its sleeping rows).
  const groups = groupSessions(activeSessions(inst), mode);
  const present = new Set(groups.map((g) => g.key));
  // Sleeping-only groups appear only while the sleeping filter is on.
  for (const recordKey of archivedIsExpanded(inst.id) ? Object.keys(inst.groupArchived ?? {}) : []) {
    const parsed = parseGroupArchivedKey(recordKey);
    if (!parsed || parsed.mode !== mode) continue;
    if (!present.has(parsed.groupKey)) groups.push({ key: parsed.groupKey, sessions: [] });
  }
  return groups.map((g) => {
    const state = inst.groupArchived?.[groupArchivedKey(mode, g.key)];
    const expanded = archivedIsExpanded(inst.id);
    return {
      key: g.key,
      sessions: g.sessions,
      archivedSessions: expanded && state ? archivedLast(state.sessions) : [],
      archivedState: state,
    };
  });
}

/** A section's renderable rows: active rows, then any expanded sleeping rows. */
function sectionRows(section: SidebarSection): InstanceView["sessions"] {
  return [...section.sessions, ...(section.archivedSessions ?? [])];
}

// Group view state is keyed by mode so switching modes never carries stale state over.
function groupViewKey(inst: InstanceView, key: string): string {
  return `${inst.id}:${groupModeOf(inst)}:${key}`;
}
// While the sleeping filter is on, a mode switch or a newly appearing group loads
// whatever sleeping rows that layout still lacks (loaded/loading groups are skipped).
watch(
  () => store.instances
    .filter((inst) => inst.online && archivedIsExpanded(inst.id))
    .map((inst) => {
      const mode = groupModeOf(inst);
      const keys = mode === "instance" ? [] : groupSessions(activeSessions(inst), mode).map((g) => g.key);
      return `${inst.id}|${mode}|${keys.join("\u0000")}`;
    })
    .join("\n"),
  () => {
    for (const inst of store.instances) {
      if (inst.online && archivedIsExpanded(inst.id)) void ensureSleepingLoaded(inst);
    }
  },
);
function loadMoreGroupArchived(inst: InstanceView, key: string): void {
  const mode = groupModeOf(inst) as GroupArchivedMode;
  void store.loadGroupArchivedSessions(inst.id, mode, key, true).catch(() => {});
}

// Group collapse is in-session view state only (not persisted), keyed by mode so
// switching modes never carries stale collapse over. Shares groupViewKey (above).
const collapsedGroups = ref<Set<string>>(new Set());
function isGroupCollapsed(inst: InstanceView, key: string): boolean {
  return collapsedGroups.value.has(groupViewKey(inst, key));
}
function toggleGroup(inst: InstanceView, key: string): void {
  const k = groupViewKey(inst, key);
  const next = new Set(collapsedGroups.value);
  if (next.has(k)) next.delete(k);
  else next.add(k);
  collapsedGroups.value = next;
  openSwipeFor.value = null;
}

// Display-only dedup of the `<workspace>-<agent>` auto-alias inside a group; the
// row's hover title always carries the full name.
function rowName(inst: InstanceView, s: { alias: string; displayName?: string; workspace?: string; agent?: string }, sectionKey: string | null): string {
  const mode = groupModeOf(inst);
  return sessionPresentationName({
    displayName: s.displayName,
    alias: s.alias,
    workspace: s.workspace ?? (mode === "workspace" ? sectionKey ?? undefined : undefined),
    agent: s.agent ?? (mode === "agent" ? sectionKey ?? undefined : undefined),
    groupMode: mode,
  });
}

// Group-header ＋: open the create dialog with the group's own value prefilled.
function openGroupDialog(inst: InstanceView, key: string): void {
  dialogFor.value = {
    id: inst.id,
    name: inst.name,
    ...(groupModeOf(inst) === "workspace" ? { presetWorkspace: key } : { presetAgent: key }),
  };
}

// Overflow (⋯) menu and the tab-row filter menu: one shared dropdown controller
// each (only one panel of a kind is ever open) keyed by the row/instance it serves.
const menuDd = useDropdown();
const menuFor = ref<string | null>(null);
const filterDd = useDropdown();
const filterFor = ref<string | null>(null);
function toggleMenuFor(key: string, el: HTMLElement): void {
  menuDd.trigger = el;
  if (menuDd.open && menuFor.value === key) {
    menuDd.closeMenu();
    return;
  }
  menuFor.value = key;
  menuDd.openMenu();
}
function toggleFilterFor(instanceId: string, el: HTMLElement): void {
  filterDd.trigger = el;
  if (filterDd.open && filterFor.value === instanceId) {
    filterDd.closeMenu();
    return;
  }
  filterFor.value = instanceId;
  filterDd.openMenu();
}

const SWITCH_AGENT_PREFIX = "switch-agent:";

/** The ⋯ menu rows for a session (role=menu: rename, fork, switch agent, sleep/wake, delete). */
function menuGroups(
  inst: InstanceView,
  s: { alias: string; archived?: boolean; agent?: string; driver?: string },
): DropdownGroup[] {
  const groups: DropdownGroup[] = [
    {
      rows: [
        { value: "rename", label: t("instance.renameSession"), icon: Pencil, testId: "action-rename" },
        ...(supportsSessionForkHandoff(inst)
          ? [{ value: "fork", label: t("instance.forkSession"), icon: GitFork, testId: "action-fork-session" }]
          : []),
        s.archived
          ? { value: "unarchive", label: t("instance.unarchiveSession"), icon: ArchiveRestore, testId: "action-unarchive" }
          : { value: "archive", label: t("instance.archiveSession"), icon: Moon, testId: "action-archive" },
        { value: "delete", label: t("common.delete"), icon: Trash2, danger: true, separatorBefore: true, testId: "delete-session" },
      ],
    },
  ];
  // Only configured agents are offered, and only when the instance accepts the
  // payload shape: an old connector rejects `targetAgent`, so the group stays
  // hidden there. The source agent is excluded because continuing under it is
  // the ordinary fork above; it renders as a disabled row so the exclusion is
  // visible instead of a silently shorter list.
  const candidates = s.archived ? [] : inst.agents.filter((agent) => agent.name !== s.agent);
  if (supportsSessionForkAgent(inst) && candidates.length > 0) {
    groups.push({
      label: t("instance.switchAgentGroup"),
      rows: [
        ...candidates.map((agent) => ({
          value: `${SWITCH_AGENT_PREFIX}${agent.name}`,
          label: agent.name,
          icon: Bot,
          hint: agent.driver,
          testId: `action-switch-agent-${agent.name}`,
        })),
        ...(s.agent
          ? [{
              value: "switch-agent-source",
              label: t("instance.switchAgentCurrent", { agent: s.agent }),
              hint: driverFor(inst, { ...s, agent: s.agent }),
              disabled: true,
              testId: "action-switch-agent-source",
            }]
          : []),
      ],
    });
  }
  return groups;
}

// One fork RPC at a time per row: a double click would otherwise mint two
// request ids and two sessions. The daemon converges identical ids, but the UI
// must not ask for two different targets in the first place.
const forkingFor = ref<string | null>(null);
async function onFork(inst: InstanceView, sourceAlias: string): Promise<void> {
  menuDd.closeMenu();
  const key = `${inst.id}:${sourceAlias}`;
  if (forkingFor.value === key) return;
  forkingFor.value = key;
  const pending = pushToast("loading", "instance.forkPending", { alias: sourceAlias }, 0);
  try {
    const created = await store.forkSession(
      inst.id,
      sourceAlias,
      nextSessionForkAlias(inst.sessions, sourceAlias),
      `session-fork-${randomUuid()}`,
    );
    pushToast("success", "instance.forkCreated", { alias: created.alias });
    emit("select", inst.id, created.alias);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // A taken target means this row's list is stale (another client forked, or
    // the row was deleted elsewhere). Refresh before the next attempt so
    // nextForkAlias proposes a free name instead of the same taken one.
    if (message.includes("session-fork-target-exists") || message.includes("already exists")) {
      await store.loadSessions(inst.id).catch(() => undefined);
    }
    pushToast("error", "instance.forkFailed", { msg: message });
  } finally {
    dismissToast(pending);
    if (forkingFor.value === key) forkingFor.value = null;
  }
}

// One agent switch at a time: a double click must not mint two request ids or
// two sessions. The store pins the id per (source, agent) and coalesces a
// concurrent second call, but the UI must not ask twice in the first place.
const switchingAgentFor = ref<string | null>(null);

/**
 * Continue the session as a new branch under another configured agent. The
 * source session stays addressable; the created session is selected and its
 * first prompt carries the existing bounded handoff. No driver is created or
 * installed here — only configured agents are offered.
 */
async function onSwitchAgent(
  inst: InstanceView,
  sourceAlias: string,
  targetAgent: string,
): Promise<void> {
  menuDd.closeMenu();
  if (switchingAgentFor.value !== null) return;
  const key = `${inst.id}:${sourceAlias}:${targetAgent}`;
  switchingAgentFor.value = key;
  const pending = pushToast("loading", "instance.switchAgentPending", { agent: targetAgent }, 0);
  try {
    const created = await store.forkSessionAtAgent(inst.id, sourceAlias, targetAgent);
    pushToast("success", "instance.switchAgentCreated", { alias: created.alias, agent: targetAgent });
    emit("select", inst.id, created.alias);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // A taken target means this row's list is stale (another client switched,
    // or the row was deleted elsewhere). Refresh so the next attempt proposes
    // a free alias instead of the same taken one.
    if (message.includes("session-fork-target-exists") || message.includes("already exists")) {
      await store.loadSessions(inst.id).catch(() => undefined);
    }
    pushToast("error", "instance.switchAgentFailed", { msg: message });
  } finally {
    dismissToast(pending);
    if (switchingAgentFor.value === key) switchingAgentFor.value = null;
  }
}

const deletingFor = ref<string | null>(null);

/** The row whose menu action is in flight: a spinner replaces its attention dot
 *  until the RPC settles, so the sidebar never looks idle after a menu closes. */
function sessionActionPending(instanceId: string, alias: string): boolean {
  const key = `${instanceId}:${alias}`;
  return forkingFor.value === key
    || deletingFor.value === key
    || switchingAgentFor.value?.startsWith(`${key}:`) === true;
}

/** ⋯ menu activation: rename / fork / switch agent / sleep / wake / delete for the row it serves. */
function onMenuSelect(inst: InstanceView, s: { alias: string; archived?: boolean; displayName?: string; agent?: string }, value: string): void {
  if (value === "rename") startRename(inst.id, s);
  else if (value === "fork") void onFork(inst, s.alias);
  else if (value.startsWith(SWITCH_AGENT_PREFIX)) {
    void onSwitchAgent(inst, s.alias, value.slice(SWITCH_AGENT_PREFIX.length));
  }
  else if (value === "archive") void onArchive(inst.id, s.alias);
  else if (value === "unarchive") void onUnarchive(inst.id, s.alias);
  else if (value === "delete") void askDelete(inst.id, s.alias);
}

// Inline rename: the row currently being renamed, keyed `${instanceId}:${alias}`, plus its draft.
const renamingFor = ref<string | null>(null);
const renameDraft = ref("");

function startRename(id: string, s: { alias: string; displayName?: string }) {
  menuDd.closeMenu();
  renamingFor.value = `${id}:${s.alias}`;
  renameDraft.value = s.displayName ?? s.alias;
}
function commitRename(id: string, alias: string) {
  if (renamingFor.value !== `${id}:${alias}`) return; // already cancelled
  const next = renameDraft.value.trim();
  renamingFor.value = null;
  // Surface failures (e.g. the store's "needs a newer connector" upgrade hint) as an
  // error toast — the inline input is already gone, so silence would look like success.
  void store.renameSession(id, alias, next).catch((e: unknown) => {
    pushToast("error", "instance.sessionRenameFailed", { msg: e instanceof Error ? e.message : String(e) });
  });
}
function cancelRename() {
  renamingFor.value = null;
}
// Touch swipe-to-reveal: the row whose action blocks (archive/delete) are revealed.
// Single ref ⇒ opening one row auto-closes any other. Swipe right→left reveals;
// tapping a block executes; tapping the row body or anywhere outside closes.
const openSwipeFor = ref<string | null>(null);
// Live drag: the row currently being dragged + its raw horizontal delta, so the row
// follows the finger 1:1 (transition is off while dragging, on for the snap release).
const draggingKey = ref<string | null>(null);
const dragDx = ref(0);
// Outside mousedown closes the touch swipe reveal. Clicks inside an open dropdown
// panel belong to that panel (the unified controller owns its own outside-close via
// pointerdown), so they must not tear the panel down before the item's click lands.
function onDocPointerDown(e: MouseEvent) {
  const target = e.target as Element | null;
  if (target?.closest?.("[data-dd-panel]")) return;
  openSwipeFor.value = null;
  // Below lg these panels are scrimmed sheets, and the unified controller closes
  // them on the tap's CLICK. Unmounting on mousedown would drop the scrim before
  // that click lands, and the click would hit the row or filter it uncovered.
  if (window.innerWidth < 1024) return;
  // A mousedown on a panel's own trigger must not close it: the click that follows
  // would read "closed" and reopen it, so the trigger could never toggle it shut.
  if (!(target && menuDd.trigger?.contains(target))) menuDd.closeMenu();
  if (!(target && filterDd.trigger?.contains(target))) filterDd.closeMenu();
}
onMounted(() => document.addEventListener("mousedown", onDocPointerDown));
onUnmounted(() => document.removeEventListener("mousedown", onDocPointerDown));

// Px the row shifts left to reveal its blocks: one 56px block per visible action
// (delete always, archive only when the session isn't already archived).
function revealPx(s: { archived?: boolean }): number {
  return s.archived ? 56 : 112;
}
// translateX for a row: follow the finger while dragging (clamped to the reveal
// range), else snap to fully open / closed.
function rowTransform(instanceId: string, s: { alias: string; archived?: boolean }): string {
  const key = `${instanceId}:${s.alias}`;
  const reveal = revealPx(s);
  if (draggingKey.value === key) {
    const base = openSwipeFor.value === key ? -reveal : 0;
    const x = Math.max(-reveal, Math.min(0, base + dragDx.value));
    return `translateX(${x}px)`;
  }
  return openSwipeFor.value === key ? `translateX(-${reveal}px)` : "translateX(0)";
}
// Tapping the row body: if its blocks are open, the tap just closes them (iOS-style);
// otherwise it selects the session.
function onRowTap(id: string, alias: string, e?: MouseEvent) {
  const key = `${id}:${alias}`;
  if (openSwipeFor.value === key) { openSwipeFor.value = null; return; }
  if (e?.altKey) { openSessionSplit(id, alias); return; }
  emit("select", id, alias);
}

async function onArchive(id: string, alias: string) {
  menuDd.closeMenu();
  openSwipeFor.value = null;
  // RPC FIRST: a connector business error (HTTP 200 {error:…} surfaced by the
  // store's unwrap) must leave the UI untouched — tearing down tabs/terminal or
  // showing the undo toast before the RPC settles produced a fake success on
  // failure. Teardown runs only once the archive actually landed.
  try {
    await store.archiveSession(id, alias);
  } catch (e) {
    pushToast("error", "instance.sessionArchiveFailed", { alias, msg: e instanceof Error ? e.message : String(e) });
    return;
  }
  // Drop this session's center tabs. TerminalTab unmount detaches the viewer;
  // channel-relay retires the durable resource — browser must not terminate/kill.
  const key = sessionKey(id, alias);
  detachSessionTerminal(key, id, alias, terminals);
  centerTabs.clearSession(key);
  showUndoToast(id, alias);
}
async function onUnarchive(id: string, alias: string) {
  menuDd.closeMenu();
  openSwipeFor.value = null;
  try {
    await store.unarchiveSession(id, alias);
  } catch (e) {
    pushToast("error", "instance.sessionUnarchiveFailed", { alias, msg: e instanceof Error ? e.message : String(e) });
  }
}
function showUndoToast(id: string, alias: string) {
  showActionToast({
    message: t("instance.sessionArchivedToast", { alias }),
    actionLabel: t("instance.undo"),
    // Reuse onUnarchive (NOT a raw store call): runToastAction clears this toast
    // BEFORE the action runs, so a connector business error must surface as an
    // error toast via the same handler the ⋯-menu Wake path uses — otherwise the
    // user loses the undo affordance AND gets no failure feedback while the
    // session stays archived.
    action: () => { void onUnarchive(id, alias); },
  });
}

// Deleting a session is destructive and irreversible → confirm via the popup dialog.
async function askDelete(id: string, alias: string) {
  menuDd.closeMenu();
  openSwipeFor.value = null;
  const ok = await confirm({
    title: t("instance.deleteSessionTitle"),
    message: t("instance.deleteSessionBody", { alias }),
    confirmLabel: t("common.delete"),
    tone: "danger",
  });
  if (!ok) return;
  // Deleting the session you're viewing drops the view back to the empty "no session"
  // state rather than leaving a stale, now-broken selection pointed at it.
  const wasActive = isSelected(id, alias);
  const rowKey = `${id}:${alias}`;
  deletingFor.value = rowKey;
  const pending = pushToast("loading", "instance.deletePending", { alias }, 0);
  // RPC FIRST (same rationale as onArchive): a rejected removal must keep the tabs,
  // terminal viewer and selection intact. The tail-cache purge inside the store
  // already only runs on a successful delete.
  try {
    await store.removeSession(id, alias);
  } catch (e) {
    pushToast("error", "instance.sessionDeleteFailed", { alias, msg: e instanceof Error ? e.message : String(e) });
    return;
  } finally {
    dismissToast(pending);
    if (deletingFor.value === rowKey) deletingFor.value = null;
  }
  pushToast("success", "instance.sessionDeleted", { alias });
  // Drop this session's center tabs so they unmount along with it. Browser detaches only;
  // channel-relay owns resource retirement for deleted sessions.
  const key = sessionKey(id, alias);
  detachSessionTerminal(key, id, alias, terminals);
  centerTabs.clearSession(key);
  if (wasActive) chat.clearSelection();
}

// A freshly created session is what the user wants to be in — switch to it immediately.
function onSessionCreated(alias: string) {
  const id = dialogFor.value?.id;
  dialogFor.value = null;
  if (id) emit("select", id, alias);
}

/** Open the create-session dialog for a specific instance. Exposed so the mobile home's
 *  FAB (DashboardView) can reuse this component's single dialog + created-handler instead
 *  of lifting dialog state up or mounting a second copy of the tree. */
function openNewSession(instanceId: string): void {
  const inst = store.byId(instanceId);
  if (!inst) return;
  dialogFor.value = { id: inst.id, name: inst.name };
}
defineExpose({ openNewSession });

// Touch second path: swipe a row right→left to REVEAL its archive/delete blocks (tap a
// block to execute); swipe left→right to close. This replaces the old swipe-to-execute
// (which deleted on a single right-swipe — too easy to mis-trigger). Handlers are built
// per visible row of online instances and keyed by `${instanceId}:${alias}`, so the
// template binds a stable set. Offline instances are excluded (mirrors the action gate).
const rowSwipes = computed(() => {
  const map: Record<string, ReturnType<typeof useSwipeActions>["handlers"]> = {};
  for (const inst of store.instances) {
    if (!inst.online) continue;
    for (const section of sectionsFor(inst)) {
      for (const s of sectionRows(section)) {
        const key = `${inst.id}:${s.alias}`;
        if (map[key]) continue;
        const reveal = revealPx(s);
        map[key] = useSwipeActions({
          pointerTypes: ["touch", "pen"],
          // Leave the left 24px to the iOS Safari back swipe: a row that captured the
          // pointer there would swallow the system gesture.
          leftEdgeGuard: 24,
          onMove: (dx) => { menuDd.closeMenu(); draggingKey.value = key; dragDx.value = dx; },
          onEnd: (dx) => {
            // Snap open if the row ended past the halfway point, else closed.
            const base = openSwipeFor.value === key ? -reveal : 0;
            const finalX = Math.max(-reveal, Math.min(0, base + dx));
            openSwipeFor.value = finalX <= -reveal / 2 ? key : null;
            draggingKey.value = null;
            dragDx.value = 0;
          },
        }).handlers;
      }
    }
  }
  return map;
});
</script>

<template>
  <nav class="thin-scroll flex h-full flex-1 flex-col space-y-1.5 overflow-y-auto px-2 pb-2 pt-1.5 max-lg:pb-24 lg:min-w-[232px]">
    <!-- Sticky so the instance list scrolls under the mode row. -->
    <div v-if="store.instances.length" data-test="instance-nav-track-wrap"
         class="sticky top-0 z-10 -mx-2 -mt-1.5 bg-surface px-2 pb-1 pt-1.5 lg:bg-bg">
      <!-- The rail is the 32px recessed fill. On a coarse pointer the row grows
           to 44 so each segment owns a real 44 hit box, while the rail and the
           selected pill keep their 32 and 28 visual heights. `px-0.5` is the
           rail's uniform 2px inset: 2 + 28 + 2 vertically, and the same 2px
           left/right, so the first and last pill never touch the rail edge.
           The halves divide the content box (after that padding), never the
           padded width, and the 44 hit boxes stay unpainted.

           The selected fill is ONE sliding indicator under both segments (the
           segments themselves are adjacent, no gap — the indicator supplies the
           separation), so switching modes moves the pill instead of swapping
           two backgrounds. `50% - 2px` is half the content box; `translate-x-full`
           is exactly that half, which lands the indicator on the other segment. -->
      <div data-test="instance-nav-track" class="relative flex min-w-0 items-center px-0.5 [@media(pointer:coarse)]:h-11">
        <!-- The rail is the recessed track: a dark overlay on the light theme, and
             in the dark theme the page tone itself — `fill-track` there is a WHITE
             overlay, which would land above the raised thumb and make the selected
             segment read as a hole instead of a raised one. -->
        <span aria-hidden="true" data-test="instance-nav-rail"
              class="pointer-events-none absolute inset-x-0 top-1/2 h-8 -translate-y-1/2 rounded-btn border border-hairline bg-fill-track dark:bg-surface"></span>
        <span aria-hidden="true" data-test="instance-nav-indicator"
              class="pointer-events-none absolute left-0.5 top-1/2 h-7 w-[calc(50%_-_2px)] -translate-y-1/2 rounded-sm bg-raised shadow-press transition-transform duration-150 ease-ui motion-reduce:transition-none"
              :class="navMode === 'bots' ? 'translate-x-full' : 'translate-x-0'"></span>
        <button
          type="button"
          data-test="instance-nav-sessions"
          class="relative flex h-7 min-w-0 flex-1 items-center justify-center text-xs font-medium [@media(pointer:coarse)]:h-11"
          :class="navMode === 'sessions' ? 'font-semibold text-fg' : 'text-fg-muted'"
          @click="setMode('sessions')"
        >
          <span data-test="instance-nav-pill"
                class="flex h-7 w-full min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-sm px-1.5 transition-colors"
                :class="navMode === 'sessions' ? '' : 'hover:bg-fill-hover'">
            <MessageSquare :size="11" class="shrink-0" />
            <span class="truncate" :title="$t('nav.sessions')">{{ $t("nav.sessions") }}</span>
          </span>
        </button>
        <button
          type="button"
          data-test="instance-nav-bots"
          class="relative flex h-7 min-w-0 flex-1 items-center justify-center text-xs font-medium [@media(pointer:coarse)]:h-11"
          :class="navMode === 'bots' ? 'font-semibold text-fg' : 'text-fg-muted'"
          @click="setMode('bots')"
        >
          <span data-test="instance-nav-pill"
                class="flex h-7 w-full min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-sm px-1.5 transition-colors"
                :class="navMode === 'bots' ? '' : 'hover:bg-fill-hover'">
            <Bot :size="11" class="shrink-0" />
            <span class="truncate" :title="$t('nav.bots')">{{ $t("nav.bots") }}</span>
          </span>
        </button>
      </div>
    </div>
    <!-- One instance: a bare section, not a card. The sidebar is ambient chrome —
         drawing a frame around every instance put four nested rectangles in a 232px
         column and stole the card weight from the workbench. Instances are separated
         by space alone; the tree's indent line carries the structure. -->
    <!-- No whole-card opacity: offline text fell below AA (muted name 3.21 dark / 2.52 light);
         the dimmed state reads from the muted name/label/dot, which pass AA at full opacity. -->
    <div v-for="inst in store.instances" :key="inst.id" data-test="instance-card"
         class="py-1">
      <!-- Instance header: a flex CONTAINER (not one <button>) so the expand
           toggle and the sibling Desktop entry stay independent interactive
           controls — a nested <button> is invalid HTML and breaks keyboard
           semantics. -->
      <div class="group flex min-h-7 items-center gap-1.5 rounded-sm px-1.5 transition-colors hover:bg-fill-hover">
        <button type="button"
                class="flex min-w-0 flex-1 items-center gap-1.5 rounded-sm text-left transition-colors"
                :aria-expanded="isExpanded(inst.id)"
                data-test="instance-header-toggle"
                @click="toggle(inst.id)">
          <ChevronRight :size="12" class="shrink-0 text-fg-muted transition-transform duration-150 ease-ui motion-reduce:transition-none" :class="isExpanded(inst.id) ? 'rotate-90' : ''" />
          <!-- A 6px jewel with a soft halo, not an 8px gumdrop: online is the default
               state and should read at a glance, not shout. -->
          <span class="h-1.5 w-1.5 shrink-0 rounded-full"
                :class="inst.online ? 'bg-run ring-2 ring-run/20' : 'bg-fg-muted opacity-45'"
                data-test="online-dot" />
          <span class="truncate text-ui font-semibold" :class="inst.online ? 'text-fg' : 'text-fg-muted'"
                :title="inst.coreVersion ? $t('instance.coreVersion', { version: inst.coreVersion }) : $t('instance.coreVersionUnknown')">{{ inst.name }}</span>
          <span v-if="inst.online" class="shrink-0 font-mono text-xs tabular-nums text-fg-muted">{{ activeSessions(inst).length }}</span>
          <span v-else-if="!inst.online" class="shrink-0 text-xs font-medium text-fg-muted">{{ $t("instance.offline") }}</span>
        </button>
        <!-- Instance-level Desktop entry. Deliberately NOT session-scoped: the
             design makes Desktop an instance resource, so an online desktop-capable
             instance with zero sessions (or one viewed in Direct Bot mode) must
             still reach it. Only shown for online desktop-capable instances, so an
             instance whose connector predates the capability (or keeps desktop
             disabled — the default) shows neither the button nor a bogus
             "Offline" label. -->
        <button v-if="supportsDesktop(inst)" type="button"
                data-test="instance-desktop"
                :title="$t('desktop.title')"
                :aria-label="$t('desktop.title')"
                class="grid h-10 w-10 lg:h-6 lg:w-6 shrink-0 place-items-center rounded-sm text-fg-muted transition-colors hover:bg-fill-hover hover:text-accent"
                @click="emit('openDesktop', inst.id)">
          <Monitor :size="13" />
        </button>
        <div v-if="inst.online && isExpanded(inst.id) && navMode === 'sessions'" class="relative shrink-0">
          <button type="button"
                  data-test="instance-filter"
                  :aria-label='$t("instance.filter")'
                  :aria-haspopup="true"
                  :aria-expanded="filterDd.open && filterFor === inst.id"
                  class="relative grid h-10 w-10 lg:h-6 lg:w-6 place-items-center rounded-sm transition-colors"
                  :class="filterDd.open && filterFor === inst.id ? 'bg-fill-strong text-fg' : 'text-fg-muted hover:bg-fill-hover hover:text-fg'"
                  @click.stop="toggleFilterFor(inst.id, $event.currentTarget as HTMLElement)">
            <Filter :size="14" />
            <span v-if="archivedIsExpanded(inst.id)" class="absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full bg-accent" />
          </button>
          <DropdownPanel v-if="filterDd.open && filterFor === inst.id" :dd="filterDd" width="w-52"
                         placement="bottom-end" role="menu"
                         :title='$t("instance.filter")' test-id="instance-filter-menu"
                         :nav-count="1" @navigate="void toggleArchived(inst.id)">
            <template #default="{ mobile }">
              <p class="px-2 pb-1 pt-1.5 text-xs text-fg-muted">{{ $t("instance.filterShow") }}</p>
              <button type="button" data-test="filter-sleeping-sessions"
                      class="flex w-full items-center gap-2 rounded-sm px-2 text-left text-sm font-medium text-fg"
                      :class="[mobile ? 'h-11' : 'h-8', !mobile && filterDd.highlight === 0 ? 'bg-fill-strong' : '']"
                      @click="void toggleArchived(inst.id)">
                <Moon :size="14" class="shrink-0 text-fg-muted" />
                <span class="flex-1 truncate">{{ $t("instance.sleepingSessions") }}</span>
                <Check v-if="archivedIsExpanded(inst.id)" :size="14" class="shrink-0 text-accent" />
              </button>
              <p class="px-2 pb-1 text-xs text-fg-muted">{{ $t("instance.filterSleepHint") }}</p>
            </template>
          </DropdownPanel>
        </div>
      </div>

      <!-- Session area: flat rows, or tinted group zones (workspace/agent mode).
           Instead of a border-l indent rail, hierarchy reads from background tint +
           a very small indent — grouped rows keep almost the full row width. -->
      <div v-show="isExpanded(inst.id)" class="mt-px space-y-1 px-0.5 pb-0.5">
        <!-- BOTS MODE (mixed Bots + Groups, pinned first) -->
        <div v-if="inst.online && navMode === 'bots'" class="space-y-0.5">
          <div v-if="botsListCount(inst.id)"
               data-test="bots-list-count"
               class="flex items-center gap-1.5 py-1 pl-2.5 text-xs text-fg-muted">
            <span>{{ $t("nav.bots") }}</span>
            <span class="font-mono tabular-nums">{{ botsListCount(inst.id) }}</span>
          </div>
          <div v-if="((directBotsStore.loadingBotsByInstance[inst.id] ?? 0) > 0 && !directBotsStore.botsLoaded[inst.id]) || ((groupsStore.loadingGroupsByInstance[inst.id] ?? 0) > 0 && !groupsStore.groupsLoaded[inst.id])"
               data-test="bots-loading"
               role="status"
               :aria-label="$t('instance.loading')"
               class="space-y-px py-0.5">
            <!-- Bot-shaped placeholders instead of the word "loading": the list keeps its
                 final rhythm, so nothing jumps when the real rows arrive. -->
            <div v-for="(w, i) in [{ title: 62, role: 40 }, { title: 48, role: 66 }, { title: 56, role: 34 }]"
                 :key="i"
                 class="flex h-10 items-center gap-2 rounded-sm px-2.5"
                 :style="{ '--sk-delay': `${i * 110}ms` }">
              <span class="sk-bar h-7 w-7 shrink-0 rounded-full bg-fg/[0.08]" />
              <span class="flex min-w-0 flex-1 flex-col gap-1.5">
                <span class="sk-bar h-2.5 rounded-sm bg-fg/[0.08]" :style="{ width: `${w.title}%` }" />
                <span class="sk-bar h-2 rounded-sm bg-fg/[0.05]" :style="{ width: `${w.role}%` }" />
              </span>
            </div>
          </div>
          <div v-else-if="directBotsStore.botsLoaded[inst.id] && groupsStore.groupsLoaded[inst.id] && mixedEmpty(inst.id)"
               data-test="no-bots"
               class="py-1 pl-2.5 text-xs text-fg-muted">
            {{ $t("bot.list.emptyMixed") }}
          </div>
          <div v-if="groupsStore.groupsListErrorByInstance[inst.id] !== undefined && !groupsStore.groupsLoaded[inst.id]"
               data-test="groups-load-error"
               class="py-1 pl-2.5 text-xs text-fg-muted">
            <span>{{ $t("group.list.loadFailed") }}</span>
            <button type="button"
                    data-test="groups-retry"
                    class="ml-1.5 font-medium text-accent-text hover:underline"
                    @click="retryGroupsLoad(inst.id)">
              {{ $t("common.retry") }}
            </button>
          </div>
          <div v-if="showAllDisabled(inst.id)"
               data-test="no-enabled-bots"
               class="py-1 pl-2.5 text-xs text-fg-muted">
            {{ $t("bot.list.allDisabled") }}
          </div>
          <template v-for="entry in mixedEntries(inst.id)" :key="entry.kind === 'disabled-toggle' ? 'disabled-toggle' : entry.kind === 'bot' ? `bot:${entry.bot.id}` : `group:${entry.group.id}`">
            <button
              v-if="entry.kind === 'disabled-toggle'"
              type="button"
              data-test="bots-disabled-toggle"
              :aria-expanded="disabledBotsOpen.has(inst.id)"
              class="bot-disabled-toggle mt-1 flex h-7 w-full items-center gap-1 rounded-sm px-1.5 text-xs font-medium text-fg-muted transition-colors hover:bg-fill-hover hover:text-fg"
              @click="toggleDisabledBots(inst.id)"
            >
              <ChevronRight :size="11" class="shrink-0 transition-transform duration-150 ease-ui motion-reduce:transition-none" :class="disabledBotsOpen.has(inst.id) ? 'rotate-90' : ''" />
              <span>{{ $t("bot.list.disabledToggle", { count: botsWithEnabled(inst.id, false).length }) }}</span>
            </button>
            <div
              v-else-if="entry.kind === 'bot'"
              data-test="bot-row"
              class="bot-sidebar-row group relative flex min-h-10 items-center rounded-sm py-1.5 transition-colors"
              :class="isBotSelected(inst.id, entry.bot.id) ? 'bg-raised shadow-select' : 'hover:bg-fill-hover'"
            >
              <button
                type="button"
                class="flex h-full min-w-0 flex-1 items-center gap-2 pl-2.5 pr-1.5 text-left"
                @click="(e) => onBotTap(inst.id, entry.bot.id, e)"
              >
                <BotAvatar :avatar="entry.bot.avatar" :driver="driverForBot(inst, entry.bot)" :name="entry.bot.name" :size="40" crop :blink-key="`${inst.id}:${entry.bot.id}`"
                           :disabled="!entry.bot.enabled" :retired="entry.bot.retired" :state="inst.online ? 'idle' : 'offline'"
                           :class="!entry.bot.enabled ? 'opacity-50' : ''" />
                <span class="flex min-w-0 flex-1 flex-col">
                  <span v-if="entry.bot.retired" data-test="bot-removed" class="truncate text-xs text-fg-muted">{{ $t("bot.removal.removed") }}</span>
                  <span class="flex min-w-0 items-center gap-1">
                    <span data-test="bot-name" class="min-w-0 truncate text-ui font-medium"
                          :class="!entry.bot.enabled ? 'text-fg-muted' : (isBotSelected(inst.id, entry.bot.id) ? 'font-semibold text-fg' : 'text-fg')">
                      {{ entry.bot.name }}
                    </span>
                    <Pin v-if="isBotPinned(inst.id, entry.bot.id)" :size="11" class="shrink-0 text-accent-text" data-test="bot-pinned" />
                  </span>
                  <span v-if="entry.bot.role && !entry.bot.retired" data-test="bot-role" class="truncate text-xs text-fg-muted">{{ entry.bot.role }}</span>
                </span>
              </button>
              <button
                type="button"
                data-test="bot-split-open"
                :title="$t('split.openInSplit')"
                :aria-label="$t('split.openInSplit')"
                class="mr-1 hidden h-7 w-7 shrink-0 place-items-center rounded-sm text-fg-muted transition-colors hover:bg-fill-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent [@media(hover:hover)]:grid opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                @click.stop="openBotSplit(inst.id, entry.bot.id)"
              >
                <Columns2 :size="14" />
              </button>
              <button
                type="button"
                data-test="bot-menu-button"
                :aria-label="$t('common.more')"
                aria-haspopup="menu"
                :aria-expanded="botMenuOpen(inst.id, entry.bot.id)"
                class="bot-menu-trigger mr-1 grid h-10 w-10 shrink-0 place-items-center rounded-sm text-fg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent lg:h-7 lg:w-7 opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:focus-visible:opacity-100"
                @click.stop="toggleBotMenu(inst.id, entry.bot.id, $event.currentTarget as HTMLElement)"
              >
                <span class="grid h-7 w-7 place-items-center rounded-sm transition-colors hover:bg-fill-hover hover:text-fg">
                  <MoreHorizontal :size="16" />
                </span>
              </button>
              <DropdownPanel
                v-if="botMenuOpen(inst.id, entry.bot.id)"
                :dd="botMenuDd"
                :groups="botMenuGroups(inst.id, entry.bot)"
                placement="bottom-end"
                role="menu"
                :title="entry.bot.name"
                test-id="bot-menu"
                @select="onBotMenuSelect(inst.id, inst.name, entry.bot, $event)"
              />
            </div>
            <div
              v-else-if="entry.kind === 'group'"
              data-test="group-row"
              class="group relative flex items-center rounded-sm transition-colors"
              :class="groupsStore.selectedGroupId === entry.group.id && groupsStore.instanceId === inst.id ? 'bg-raised shadow-select' : 'hover:bg-fill-hover'">
              <button
                class="relative flex min-h-10 min-w-0 flex-1 items-center gap-2 py-1 pl-2.5 pr-1.5 text-left"
                @click="onGroupTap(inst.id, entry.group.id)"
              >
                <GroupAvatarStack :bots="groupMemberBots(inst.id, entry.group)" :instance-id="inst.id" :size="40" :name="entry.group.title"
                                  :total-count="entry.group.botIds.length" :disabled-count="groupDisabledCount(inst.id, entry.group)"
                                  decorative
                                  :style="{ '--avatar-ring': groupsStore.selectedGroupId === entry.group.id && groupsStore.instanceId === inst.id ? 'rgb(var(--c-raised))' : 'var(--avatar-ring-default, rgb(var(--c-bg)))' }" />
                <div class="flex min-w-0 flex-1 flex-col">
                  <span class="flex min-w-0 items-center gap-1">
                    <span data-test="group-name" class="min-w-0 truncate text-ui font-medium"
                          :class="groupsStore.selectedGroupId === entry.group.id && groupsStore.instanceId === inst.id ? 'font-semibold text-fg' : 'text-fg'">
                      {{ entry.group.title }}
                    </span>
                    <Pin v-if="isGroupPinned(inst.id, entry.group.id)" :size="11" class="shrink-0 text-accent-text" data-test="group-pinned" />
                  </span>
                  <span class="truncate text-xs text-fg-muted">{{ $t("group.header.members", entry.group.botIds.length) }}</span>
                </div>
                <span v-if="entry.group.lifecycle === 'deleting'"
                      data-test="group-deleting-badge"
                      class="shrink-0 rounded-sm bg-warn/15 px-1.5 py-px text-xs font-medium text-warn">
                  {{ $t("group.list.deleting") }}
                </span>
              </button>
              <button
                type="button"
                data-test="group-menu-button"
                :aria-label="$t('common.more')"
                aria-haspopup="menu"
                :aria-expanded="groupMenuOpen(inst.id, entry.group.id)"
                class="mr-1 grid h-10 w-10 shrink-0 place-items-center rounded-sm text-fg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent lg:h-7 lg:w-7 opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:focus-visible:opacity-100"
                @click.stop="toggleGroupMenu(inst.id, entry.group.id, $event.currentTarget as HTMLElement)"
              >
                <span class="grid h-7 w-7 place-items-center rounded-sm transition-colors hover:bg-fill-hover hover:text-fg">
                  <MoreHorizontal :size="16" />
                </span>
              </button>
              <DropdownPanel
                v-if="groupMenuOpen(inst.id, entry.group.id)"
                :dd="groupMenuDd"
                :groups="groupMenuGroups(inst.id, entry.group)"
                placement="bottom-end"
                role="menu"
                :title="entry.group.title"
                test-id="group-menu"
                @select="onGroupMenuSelect(inst.id, inst.name, entry.group, $event)"
              />
            </div>
          </template>

          <!-- Mixed footer: New Bot + New Group, then manage. Same quiet-row language
               as the sessions footer — no accent fill, no borders. -->
          <div class="flex items-center gap-0.5 px-0.5 pb-px pt-1">
            <button
              type="button"
              data-test="new-bot-button"
              class="flex h-7 items-center gap-1 rounded-sm px-2 text-xs font-medium text-fg-muted transition-colors hover:bg-fill-hover hover:text-fg"
              @click="botDialogFor = { instanceId: inst.id, instanceName: inst.name }"
            >
              <Plus :size="12" />
              <span>{{ $t("bot.actions.newBot") }}</span>
            </button>
            <button
              type="button"
              data-test="new-group-button"
              class="flex h-7 items-center gap-1 rounded-sm px-2 text-xs font-medium text-fg-muted transition-colors hover:bg-fill-hover hover:text-fg"
              @click="groupDialogFor = { instanceId: inst.id, instanceName: inst.name }"
            >
              <Plus :size="12" />
              <span>{{ $t("group.manage.newGroup") }}</span>
            </button>
            <button
              data-test="manage-instance-from-bots"
              :title="$t('instance.manage')"
              :aria-label="$t('instance.manage')"
              class="grid h-7 w-7 shrink-0 place-items-center rounded-sm text-fg-muted transition-colors hover:bg-fill-hover hover:text-fg"
              @click="manageFor = { id: inst.id, name: inst.name }"
            >
              <Settings2 :size="13" />
            </button>
          </div>
        </div>

        <!-- SESSIONS MODE -->
        <template v-else-if="navMode === 'sessions'">
        <!-- "Load sessions" and its in-flight hint occupy ONE line: they are the same
             affordance before and during the fetch. Rendering the hint as a second
             row pushed every session below it down, which read as the tree jumping. -->
        <button v-if="inst.online && !inst.sessionsLoaded" data-test="load-sessions"
                :disabled="inst.sessionsLoading"
                class="flex w-full items-center gap-1.5 rounded-sm px-2.5 py-1 text-left text-xs leading-4 font-medium text-accent-text hover:bg-accent-soft disabled:text-fg-muted disabled:hover:bg-transparent"
                @click.stop="store.loadSessions(inst.id).catch(() => {})">
          <ChevronRight v-if="!inst.sessionsLoading" :size="11" />
          <span v-if="inst.sessionsLoading" data-test="sessions-loading" role="status" :aria-label="$t('instance.loading')"
                  class="flex w-full flex-col gap-1.5 py-0.5">
            <span v-for="(w, i) in [76, 54, 66]" :key="i" class="flex items-center gap-1.5"
                  :style="{ '--sk-delay': `${i * 110}ms` }">
              <span class="sk-bar h-1.5 w-1.5 shrink-0 rounded-full bg-fg/10" />
              <span class="sk-bar h-2.5 rounded-sm bg-fg/[0.08]" :style="{ width: `${w}%` }" />
            </span>
          </span>
          <template v-else>{{ $t("instance.loadSessions") }}</template>
        </button>
        <div v-for="grp in sectionsFor(inst)" :key="grp.key ?? '~flat'"
             :class="grp.key !== null ? 'rounded-sm bg-fg/[0.035] p-0.5' : 'space-y-px'"
             :data-test="grp.key !== null ? 'session-group' : undefined">
          <!-- Group header: chevron + kind icon + name + count; hover ＋ creates in-group. -->
          <div v-if="grp.key !== null" class="group/hdr flex items-center gap-0.5">
            <button data-test="group-header" :aria-expanded="!isGroupCollapsed(inst, grp.key)"
                    class="flex h-6 min-w-0 flex-1 items-center gap-1.5 rounded-sm px-1.5 text-left transition-colors hover:bg-fg/5"
                    @click="toggleGroup(inst, grp.key)">
              <ChevronRight :size="11" class="shrink-0 text-fg-muted transition-transform duration-150 ease-ui motion-reduce:transition-none" :class="isGroupCollapsed(inst, grp.key) ? '' : 'rotate-90'" />
              <Folder v-if="groupModeOf(inst) === 'workspace'" :size="12" class="shrink-0 text-fg-muted" />
              <AgentIcon v-else :driver="driverForAgentGroup(inst, grp.sessions)" :title="grp.key" :size="13" />
              <span data-test="group-name" class="min-w-0 truncate text-xs font-semibold text-fg-muted">{{ grp.key }}</span>
              <span data-test="group-count" class="shrink-0 font-mono text-xs tabular-nums text-fg-muted">{{ grp.sessions.length }}</span>
            </button>
            <button data-test="group-new-session" :title="$t('instance.groupNewSession', { name: grp.key })" :aria-label="$t('instance.groupNewSession', { name: grp.key })"
                    class="grid h-10 w-10 lg:h-5 lg:w-5 shrink-0 place-items-center rounded-sm text-accent transition-colors hover:bg-accent-soft opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/hdr:opacity-100"
                    @click.stop="openGroupDialog(inst, grp.key)"><Plus :size="12" /></button>
          </div>
          <div v-show="grp.key === null || !isGroupCollapsed(inst, grp.key)" class="space-y-px" :class="grp.key !== null ? 'pl-2' : 'lg:ml-1.5 lg:border-l lg:border-hairline lg:pl-1'">
            <div
              v-for="s in sectionRows(grp)"
              :key="s.alias"
              data-test="session-row"
              class="group relative rounded-sm"
              :class="isSelected(inst.id, s.alias) ? 'bg-raised shadow-select' : ''"
            >
            <!-- Clip layer: bounds ONLY the swipe track so the off-screen action blocks
                 stay hidden until revealed. The row itself is NOT clipped, so the ⋯
                 dropdown (rendered below as a row child) can overflow past the row. -->
            <div class="overflow-hidden rounded-sm">
            <!-- Swipe track: full-width row content followed by the off-screen action
                 blocks. Swiping right→left translates the track left to reveal them. -->
            <div
              data-test="swipe-track"
              class="flex touch-pan-y"
              :class="draggingKey === `${inst.id}:${s.alias}` ? '' : 'transition-transform duration-150 ease-ui motion-reduce:transition-none'"
              :style="{ transform: rowTransform(inst.id, s) }"
              v-on="inst.online ? rowSwipes[`${inst.id}:${s.alias}`] ?? {} : {}"
            >
              <!-- Foreground row content (spans the full row width). -->
              <div class="relative flex w-full shrink-0 items-center rounded-sm transition-colors"
                   :class="isSelected(inst.id, s.alias) ? '' : 'hover:bg-fill-hover'">
                <button
                  class="relative flex min-h-[52px] lg:min-h-0 min-w-0 flex-1 items-center gap-2 py-2 pl-2.5 pr-1.5 text-left"
                  @click="(e) => onRowTap(inst.id, s.alias, e)"
                >
                  <Loader2 v-if="s.creating || sessionActionPending(inst.id, s.alias)"
                            :data-test="s.creating ? 'session-creating' : 'session-action-pending'"
                            :size="12" class="shrink-0 animate-spin motion-reduce:animate-none text-accent" />
                  <!-- A blocking question outranks every other signal: the turn is
                       parked until someone answers, and the form itself only renders
                       inside that session's pane, so a dot here is the only thing an
                       operator looking elsewhere gets before the window closes. -->
                  <span v-else-if="!s.archived && directBotsStore.sessionQuestionPendingFor(inst.id, s.alias)" data-test="attention-dot" data-attention="question"
                        class="pulse-dot h-1.5 w-1.5 shrink-0 rounded-full bg-warn ring-2 ring-warn/25"
                        :title="t('bot.interaction.waiting')" :aria-label="t('bot.interaction.waiting')" />
                  <span v-else-if="!s.archived && chat.sessionAttention(inst.id, s.alias) === 'working'" data-test="attention-dot" data-attention="working"
                        class="pulse-dot h-1.5 w-1.5 shrink-0 rounded-full bg-run-bright ring-2 ring-run/25" />
                  <span v-else-if="!s.archived && chat.sessionAttention(inst.id, s.alias) === 'unread'" data-test="attention-dot" data-attention="unread"
                        class="h-1.5 w-1.5 shrink-0 rounded-full bg-info ring-2 ring-info/20" />
                  <span v-else-if="!s.archived && s.running" data-test="attention-dot" data-attention="running" class="h-1.5 w-1.5 shrink-0 rounded-full bg-run ring-2 ring-run/20" />
                  <!-- Agent brand glyph (driver icon) BEFORE the name, in place of a text badge —
                       saves horizontal space; the agent name stays available on hover. Redundant
                       inside an agent-mode group (the group header already carries it) → dropped.
                       Terminal-open is a corner overlay on this glyph so it does not steal title
                       space. Agent-mode pins the same badge into the button's left padding. -->
                  <span v-if="groupModeOf(inst) !== 'agent'" class="relative shrink-0">
                    <AgentIcon :driver="driverFor(inst, s)" :title="s.agent" :size="14"
                               :class="s.archived ? 'opacity-60' : ''" />
                    <span
                      v-if="hasOpenTerminal(inst.id, s.alias)"
                      data-test="terminal-open-marker"
                      class="absolute -bottom-px -right-px grid h-2.5 w-2.5 place-items-center rounded-sm bg-surface text-accent ring-1 ring-accent"
                      :title="$t('instance.sessionTerminalOpenTitle')"
                      :aria-label="$t('instance.sessionTerminalOpenTitle')"
                    ><SquareTerminal :size="8" :stroke-width="2.5" /></span>
                  </span>
                  <!-- Agent grouping: out-of-flow, in pl-2.5 (10px) × py-2 bottom padding.
                       bottom-0.5 keeps it below the vertically-centered attention-dot so
                       the two do not cover each other. -->
                  <span
                    v-else-if="hasOpenTerminal(inst.id, s.alias)"
                    data-test="terminal-open-marker"
                    class="absolute bottom-0.5 left-0.5 grid h-2.5 w-2.5 place-items-center rounded-sm bg-surface text-accent ring-1 ring-accent"
                    :title="$t('instance.sessionTerminalOpenTitle')"
                    :aria-label="$t('instance.sessionTerminalOpenTitle')"
                  ><SquareTerminal :size="8" :stroke-width="2.5" /></span>
                  <input v-if="renamingFor === `${inst.id}:${s.alias}`" data-test="rename-input"
                         v-model="renameDraft" :maxlength="60" :placeholder="$t('instance.sessionRenamePlaceholder')"
                         class="min-w-0 flex-1 rounded-sm border border-accent ui-well px-1 py-px text-ui text-fg outline-none"
                         @click.stop @keydown.enter.prevent="commitRename(inst.id, s.alias)"
                         @keydown.escape.prevent="cancelRename" @blur="commitRename(inst.id, s.alias)"
                         v-focus />
                  <!-- Single-line row. A cold session (warm process exited; next
                       message cold-starts) carries only a 12px Unplug glyph after the
                       name — the reason lives in its Tooltip. Absent `warm` (old
                       instance) shows nothing. -->
                  <div v-else class="flex min-w-0 flex-1 items-center">
                    <span data-test="session-name" class="min-w-0 truncate text-sm font-medium"
                          :title="s.displayName || s.alias"
                          :class="s.archived ? 'text-fg-muted' : (isSelected(inst.id, s.alias) ? 'font-semibold text-fg' : 'text-fg')">{{ rowName(inst, s, grp.key) }}</span>
                    <Tooltip v-if="!s.archived && s.warm === false" :text='$t("instance.sessionColdTooltip")'>
                      <Unplug data-test="cold-indicator" :size="12" tabindex="0" role="img"
                              :aria-label='$t("instance.sessionColdTooltip")'
                              class="ml-1.5 shrink-0 text-fg-muted" />
                    </Tooltip>
                  </div>
                  <!-- Archived state is shown visually by the dimmed name (no text badge), but that
                       greying carries no signal for screen readers — keep a visually-hidden label so
                       archived status is still announced. -->
                  <span v-if="s.archived" data-test="archived-label" class="sr-only">{{ $t("instance.sessionArchivedLabel") }}</span>
                  <!-- Native (agent-side / resumed) sessions get a small link glyph instead of a text
                       badge to keep the row uncluttered. -->
                  <Link2 v-if="s.native" data-test="native-badge" :size="12"
                         :aria-label="$t('instance.sessionNativeBadgeTitle')" :title="$t('instance.sessionNativeBadgeTitle')"
                         class="shrink-0 text-info" :class="s.archived ? 'opacity-60' : ''" />
                  <span v-if="!s.archived && elapsedLabel(inst.id, s.alias)" data-test="session-elapsed"
                        class="ml-auto shrink-0 font-mono text-xs tabular-nums text-run">{{ elapsedLabel(inst.id, s.alias) }}</span>
                </button>
                <!-- Row actions: desktop overflow (⋯) menu → archive / delete. Hidden when the instance is offline. -->
                <div v-if="inst.online" data-test="session-actions" class="relative mr-1 flex shrink-0 items-center">
                  <button data-test="session-split-open" :title="$t('split.openInSplit')" :aria-label="$t('split.openInSplit')"
                          class="hidden h-5 w-5 place-items-center rounded-sm text-fg-muted transition-colors hover:bg-fill-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent [@media(hover:hover)]:grid opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                          @click.stop="openSessionSplit(inst.id, s.alias)"><Columns2 :size="13" /></button>
                  <button data-test="session-menu" :aria-label="$t('common.more')"
                          :aria-haspopup="true" :aria-expanded="menuDd.open && menuFor === `${inst.id}:${s.alias}`"
                          class="grid h-10 w-10 lg:h-5 lg:w-5 place-items-center rounded-sm text-fg-muted hover:bg-fill-hover hover:text-fg opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100"
                          @click.stop="openSwipeFor = null; toggleMenuFor(`${inst.id}:${s.alias}`, $event.currentTarget as HTMLElement)"><MoreHorizontal :size="13" /></button>
                </div>
              </div>
              <!-- Swipe-revealed action blocks (touch). Sit just past the right edge; the
                   `@click.stop` prevents the row tap from also firing. -->
              <template v-if="inst.online">
                <button v-if="!s.archived" data-test="swipe-archive" :aria-label="$t('instance.archiveSession')" :title="$t('instance.sleepTooltip')"
                        class="flex w-14 shrink-0 items-center justify-center bg-warn text-on-warn transition-colors hover:bg-warn/90"
                        @click.stop="onArchive(inst.id, s.alias)"><Moon :size="16" /></button>
                <button data-test="swipe-delete" :aria-label="$t('common.delete')" :title="$t('common.delete')"
                        class="flex w-14 shrink-0 items-center justify-center bg-danger text-on-danger transition-colors hover:bg-danger/90"
                        @click.stop="askDelete(inst.id, s.alias)"><Trash2 :size="16" /></button>
              </template>
            </div>
            </div>
            <!-- ⋯ menu: the unified action panel (③ icon trigger), a child of the ROW
                 (not the clip layer) so it overflows the row downward instead of being
                 clipped to the row's height. -->
            <DropdownPanel v-if="inst.online && menuDd.open && menuFor === `${inst.id}:${s.alias}`"
                           :dd="menuDd" width="w-40" placement="bottom-end" role="menu"
                           :title="rowName(inst, s, grp.key)"
                           :groups="menuGroups(inst, s)"
                           @select="onMenuSelect(inst, s, $event)" />
            </div>
            <!-- Grouped modes page sleeping rows per group (5 at a time) while the
                 instance-level sleeping filter is on: one load-more at the group bottom. -->
            <template v-if="grp.key !== null && inst.online && archivedIsExpanded(inst.id)">
              <div v-if="grp.archivedState?.loading" data-test="group-archived-loading" role="status"
                 :aria-label="$t('instance.loading')" class="space-y-1 py-0.5 pl-2.5">
              <span v-for="(w, i) in [58, 42]" :key="i" class="flex items-center gap-1.5"
                    :style="{ '--sk-delay': `${i * 110}ms` }">
                <span class="sk-bar h-1.5 w-1.5 shrink-0 rounded-full bg-fg/10" />
                <span class="sk-bar h-2.5 rounded-sm bg-fg/[0.07]" :style="{ width: `${w}%` }" />
              </span>
            </div>
              <button v-else-if="grp.archivedState?.hasMore" data-test="group-load-more"
                      class="mt-1 flex h-8 w-full items-center justify-center rounded-lg text-ui font-medium text-accent-text transition-colors hover:bg-fill-hover"
                      @click.stop="loadMoreGroupArchived(inst, grp.key)">
                {{ $t("instance.loadMoreSessions") }}
              </button>
            </template>
          </div>
        </div>

        <!-- The row cap only applies in flat mode — grouped modes render everything
             and rely on per-group collapse to keep the list short. -->
        <button v-if="groupModeOf(inst) === 'instance' && activeSessions(inst).length > SESSION_CAP && !sessionsExpanded.has(inst.id)"
                data-test="sessions-show-more"
                class="w-full py-1 pl-2.5 text-left text-xs font-medium text-fg-muted hover:text-fg"
                @click.stop="toggleSessions(inst.id)">
          {{ $t("instance.showMoreSessions", { n: activeSessions(inst).length - SESSION_CAP }) }}
        </button>
        <button v-else-if="groupModeOf(inst) === 'instance' && activeSessions(inst).length > SESSION_CAP"
                data-test="sessions-collapse"
                class="w-full py-1 pl-2.5 text-left text-xs font-medium text-fg-muted hover:text-fg"
                @click.stop="toggleSessions(inst.id)">
          {{ $t("instance.collapseSessions") }}
        </button>

              <!-- Instance-level ACTIVE-list load-more, deliberately NOT mode-gated: grouped modes
                   still page active sessions 20 at a time, and this is their only "next page" entry. -->
              <button v-if="inst.sessionsHasMore && !inst.sessionsLoading" data-test="sessions-load-more"
                class="mt-1 flex h-8 w-full items-center justify-center rounded-lg text-ui font-medium text-accent-text transition-colors hover:bg-fill-hover"
                @click.stop="store.loadMoreSessions(inst.id).catch(() => {})">
          {{ $t("instance.loadMoreSessions") }}
        </button>
        <div v-if="inst.sessionsLoaded && !activeSessions(inst).length && !archivedIsExpanded(inst.id)" data-test="no-sessions"
             class="px-2.5 py-1 text-xs leading-4 text-fg-muted">{{ $t("instance.noSessions") }}</div>

        <!-- Per-instance footer. Both entries are quiet action rows: the sidebar's
             verbs stay muted until hovered, so the only card in the column is the
             selected row itself. -->
        <div class="flex items-center gap-0.5 px-0.5 pb-0.5 pt-1">
          <button data-test="new-session" :title="$t('instance.newSession')" :aria-label="$t('instance.newSession')"
                  class="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-sm px-2 text-xs font-medium text-fg-muted transition-colors hover:bg-fill-hover hover:text-fg"
                  @click="dialogFor = { id: inst.id, name: inst.name }"><Plus :size="12" class="shrink-0" /><span class="truncate">{{ $t("instance.newSession") }}</span></button>
          <button data-test="manage-instance" :title="$t('instance.manage')" :aria-label="$t('instance.manage')"
                  class="grid h-7 w-7 shrink-0 place-items-center rounded-sm text-fg-muted transition-colors hover:bg-fill-hover hover:text-fg"
                  @click="manageFor = { id: inst.id, name: inst.name }"><Settings2 :size="13" /></button>
        </div>
        </template>
      </div>
    </div>

    <NewSessionDialog v-if="dialogFor" :instance-id="dialogFor.id" :instance-name="dialogFor.name"
                      :preset-agent="dialogFor.presetAgent" :preset-workspace="dialogFor.presetWorkspace"
                      @close="dialogFor = null" @created="onSessionCreated" />
    <ManageInstanceDialog v-if="manageFor" :instance-id="manageFor.id" :instance-name="manageFor.name"
                          @close="manageFor = null" />
    <BotDialog v-if="botDialogFor" :instance-id="botDialogFor.instanceId" :instance-name="botDialogFor.instanceName"
               :bot="botDialogFor.bot" @close="onBotDialogClose" @saved="onBotSaved" />
    <GroupDialog v-if="groupDialogFor" :instance-id="groupDialogFor.instanceId" :group="groupDialogFor.group"
                 @close="groupDialogFor = null" @saved="onGroupSaved" @create-bot="onGroupCreateBot" />
    <BotRemovalDialog
      v-if="removalFor"
      :bot-name="removalFor.bot.name"
      :preview="() => directBotsStore.previewBotRemoval(removalFor!.instanceId, removalFor!.bot.id)"
      :remove="(input) => directBotsStore.removeBot(removalFor!.instanceId, { botId: removalFor!.bot.id, ...input })"
      :get-operation="(id) => directBotsStore.getLifecycleOperation(removalFor!.instanceId, id)"
      :abandon-run="(runId) => directBotsStore.abandonRun(removalFor!.instanceId, runId)"
      :supports-workspace-cleanup="supportsBotDedicatedWorkspaceCleanup(store.byId(removalFor!.instanceId))"
      @close="removalFor = null"
      @removed="removalFor = null"
    />
  </nav>
</template>

<style scoped>
@media (hover: none), (pointer: coarse) {
  .bot-sidebar-row { min-height: 44px; }
  .bot-menu-trigger { width: 44px; height: 44px; margin-right: 0; }
  .bot-disabled-toggle { min-height: 44px; }
}
</style>
