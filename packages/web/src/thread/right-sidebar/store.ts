import { reactive, ref } from "vue";
import { getTabKind } from "./registry";
import type { RightSidebarTabKind, RightSidebarTabState, TeamMemberTabState } from "./types";

export const RIGHT_SIDEBAR_DEFAULT_WIDTH = 420;
export const RIGHT_SIDEBAR_MIN_WIDTH = 280;
/** The panel never eats more than this share of the window. */
export const RIGHT_SIDEBAR_MAX_RATIO = 0.72;
/** Legacy v1 key. It has no owner, so it is never read for sessions, never
 *  written, and never cleared — only its window width is reused. */
const STORAGE_KEY = "xacpx.rightSidebar.v1";
/** v2: one storage key per account namespace. */
const ACCOUNT_STORAGE_PREFIX = `${STORAGE_KEY}.v2.`;
const STORAGE_VERSION = 2;
/** Scope-less sidebar (home, or a shell with no pane yet). */
export const EMPTY_SCOPE_KEY = "__none__";

export interface RightSidebarSession {
  tabs: RightSidebarTabState[];
  activeTabId: string | null;
  open: boolean;
  width: number;
  maximized: boolean;
}

const sessions = reactive<Record<string, RightSidebarSession>>({});
/** Live window width: the panel must re-clamp when the window shrinks, not
 *  only while its edge is being dragged. */
export const rightSidebarViewport = ref(
  typeof window === "undefined" ? 1440 : window.innerWidth,
);
let hydrated = false;
/** Account whose sidebar is showing. `null` = not identified yet: nobody's
 *  drafts, recipients, receipts or side-chat ids may surface there. */
let account: string | null = "local";
// Resizing one conversation's sidebar is a habit, not a per-thread fact: a
// conversation that has never been sized opens at the width last chosen.
let lastWidth = RIGHT_SIDEBAR_DEFAULT_WIDTH;
let tabSeq = 0;

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** A terminal tab is durable only when it carries the identity of the
 *  conversation that owns it. The live terminal itself is still attached or
 *  restarted lazily after a reload; persistence only remembers the tab slot. */
function persistable(tab: RightSidebarTabState, sessionKey: string): boolean {
  if (tab.kind === "team-host") return false;
  if (tab.kind !== "terminal") return true;
  const state = tab.state;
  const key = state.scopeKey;
  const instanceId = state.instanceId;
  const threadId = state.threadId;
  if (typeof key !== "string" || !key || key !== sessionKey) return false;
  if (typeof instanceId !== "string" || !instanceId) return false;
  if (typeof threadId !== "string" || !threadId) return false;
  return key === `${instanceId}:${threadId}`;
}

function isKind(value: unknown): value is RightSidebarTabKind {
  return typeof value === "string" && value.length > 0;
}

/** Retired tab kinds: reading a persisted session drops them and rewrites
 *  storage, so an old `collab` or `team` tab cannot resurface as a dead entry. */
const RETIRED_KINDS = new Set<string>(["collab", "team"]);

function readTab(raw: unknown): RightSidebarTabState | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Partial<RightSidebarTabState>;
  if (typeof candidate.id !== "string" || !candidate.id || !isKind(candidate.kind)) return null;
  if (RETIRED_KINDS.has(candidate.kind)) return null;
  return {
    id: candidate.id,
    kind: candidate.kind,
    ...(typeof candidate.title === "string" ? { title: candidate.title } : {}),
    state: candidate.state && typeof candidate.state === "object" ? candidate.state as Record<string, unknown> : {},
  };
}

/** The session key is `${instanceId}:${threadId}`; a legacy split tab belongs
 *  to that host conversation, whose thread id becomes the lead thread id. */
function leadThreadIdFromSessionKey(sessionKey: string): string | null {
  if (!sessionKey || sessionKey === EMPTY_SCOPE_KEY) return null;
  const separator = sessionKey.indexOf(":");
  if (separator < 0) return null;
  const threadId = sessionKey.slice(separator + 1);
  return threadId || null;
}

/**
 * Split-thread was the old way to pin a conversation beside the Lead. A bound
 * tab becomes a member tab in place; an unbound tab has nothing to show and
 * is dropped. The old state never carried a team kind, so an existing bound
 * conversation enters as a partner; the host can refine it once team data loads.
 */
function migrateSplitThread(raw: unknown, sessionKey: string): RightSidebarTabState | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Partial<RightSidebarTabState>;
  if (typeof candidate.id !== "string" || !candidate.id) return null;
  const state = candidate.state && typeof candidate.state === "object"
    ? candidate.state as Record<string, unknown>
    : {};
  const instanceId = typeof state.instanceId === "string" ? state.instanceId.trim() : "";
  const memberThreadId = typeof state.threadId === "string" ? state.threadId.trim() : "";
  const leadThreadId = leadThreadIdFromSessionKey(sessionKey);
  if (!instanceId || !memberThreadId || !leadThreadId) return null;
  const title = typeof candidate.title === "string" && candidate.title.trim()
    ? candidate.title.trim()
    : memberThreadId;
  const label = title;
  return {
    id: candidate.id,
    kind: "team-member",
    title,
    state: {
      leadThreadId,
      memberThreadId,
      instanceId,
      kind: "partner",
      label,
    },
  };
}

function accountStorageKey(): string | null {
  return account === null ? null : `${ACCOUNT_STORAGE_PREFIX}${encodeURIComponent(account)}`;
}

function readJson(key: string): Record<string, unknown> | null {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : null;
  } catch {
    // Corrupt or disabled storage: start clean in memory rather than crash boot.
    return null;
  }
}

/** The legacy key's width is the one thing with no account identity in it. */
function readLegacyWidth(): number | null {
  const payload = readJson(STORAGE_KEY);
  const width = payload?.width;
  return typeof width === "number" && Number.isFinite(width) ? width : null;
}

function applySessions(stored: Record<string, unknown>): boolean {
  let pruned = false;
  for (const [key, value] of Object.entries(stored)) {
    if (!value || typeof value !== "object") continue;
    const entry = value as Partial<RightSidebarSession>;
    const rawTabs = Array.isArray(entry.tabs) ? entry.tabs : [];
    let sessionPruned = false;
    const tabs: RightSidebarTabState[] = [];
    const rawActiveId = typeof entry.activeTabId === "string" ? entry.activeTabId : null;
    for (const raw of rawTabs) {
      const rawKind = raw && typeof raw === "object" ? (raw as { kind?: unknown }).kind : undefined;
      if (rawKind === "split-thread") {
        const migrated = migrateSplitThread(raw, key);
        if (migrated === null) {
          sessionPruned = true;
          continue;
        }
        if (persistable(migrated, key)) tabs.push(migrated);
        else sessionPruned = true;
        // Rewrite storage once so the migrated tab persists as team-member.
        sessionPruned = true;
        continue;
      }
      const parsed = readTab(raw);
      if (parsed === null) {
        if (typeof rawKind === "string" && RETIRED_KINDS.has(rawKind)) sessionPruned = true;
        continue;
      }
      if (persistable(parsed, key)) {
        tabs.push(parsed);
      } else {
        sessionPruned = true;
      }
    }
    const activeRemoved = rawActiveId !== null
      && !tabs.some((tab) => tab.id === rawActiveId)
      && rawTabs.some((tab) => tab && typeof tab === "object"
        && (tab as { id?: unknown }).id === rawActiveId);
    if (activeRemoved) sessionPruned = true;
    if (sessionPruned) pruned = true;
    // A session emptied by the prune must not stay "open": a later global-only
    // tab (e.g. Terminal) would otherwise pop the panel open unprompted.
    const open = sessionPruned && tabs.length === 0 ? false : entry.open === true;
    sessions[key] = {
      tabs,
      activeTabId: typeof entry.activeTabId === "string" && tabs.some((tab) => tab.id === entry.activeTabId)
        ? entry.activeTabId
        : tabs[0]?.id ?? null,
      open,
      width: clampRightSidebarWidth(
        typeof entry.width === "number" && Number.isFinite(entry.width) ? entry.width : lastWidth,
        rightSidebarViewport.value,
      ),
      maximized: entry.maximized === true,
    };
  }
  return pruned;
}

function hydrate(): void {
  if (hydrated) return;
  hydrated = true;
  // A window width carries no account identity; legacy sessions do, so they
  // are never read. An unidentified account reads no session state at all.
  const legacyWidth = readLegacyWidth();
  if (legacyWidth !== null) lastWidth = legacyWidth;
  const key = accountStorageKey();
  const payload = key ? readJson(key) : null;
  if (payload && typeof payload.width === "number" && Number.isFinite(payload.width)) lastWidth = payload.width;
  lastWidth = clampRightSidebarWidth(lastWidth, rightSidebarViewport.value);
  if (!key || !payload || payload.version !== STORAGE_VERSION) return;
  const stored = payload.sessions;
  if (!stored || typeof stored !== "object") return;
  const pruned = applySessions(stored as Record<string, unknown>);
  // Drop retired tabs from storage right away; a crashed tab list never lingers.
  if (pruned) persist();
}

function persist(): void {
  // Nobody identified yet: an unowned session is never written anywhere.
  const key = accountStorageKey();
  const store = storage();
  if (!key || !store) return;
  try {
    store.setItem(key, JSON.stringify({
      version: STORAGE_VERSION,
      width: lastWidth,
      sessions: Object.fromEntries(
        Object.entries(sessions).map(([scope, session]) => [
          scope,
          { ...session, tabs: session.tabs.filter((tab) => persistable(tab, scope)) },
        ]),
      ),
    }));
  } catch {
    // Quota or private mode: the sidebar keeps working for this session.
  }
}

/** Follow the workbench's account namespace. The outgoing account's live tabs
 *  are saved in its own bucket before the panel forgets them, then only the new
 *  account's bucket loads — another account never sees a draft or recipient. */
export function setRightSidebarAccount(namespace: string | null): void {
  const next = typeof namespace === "string" && namespace.trim() ? namespace : null;
  if (next === account) {
    hydrate();
    return;
  }
  // Skipping the write while unhydrated keeps boot-time account handoff from
  // overwriting legacy storage before it has been read once.
  if (account !== null && hydrated) persist();
  account = next;
  for (const key of Object.keys(sessions)) delete sessions[key];
  hydrated = false;
  hydrate();
}

export function rightSidebarWidthBounds(viewportWidth?: number): { min: number; max: number } {
  const viewport = viewportWidth && viewportWidth > 0
    ? viewportWidth
    : (typeof window === "undefined" ? 1440 : window.innerWidth);
  const max = Math.max(RIGHT_SIDEBAR_MIN_WIDTH, Math.round(viewport * RIGHT_SIDEBAR_MAX_RATIO));
  return { min: RIGHT_SIDEBAR_MIN_WIDTH, max };
}

export function clampRightSidebarWidth(width: number, viewportWidth?: number): number {
  const { min, max } = rightSidebarWidthBounds(viewportWidth);
  if (!Number.isFinite(width)) return min;
  return Math.min(max, Math.max(min, Math.round(width)));
}

export function rightSidebarSession(scopeKey: string): RightSidebarSession {
  hydrate();
  const key = scopeKey || EMPTY_SCOPE_KEY;
  if (!sessions[key]) {
    sessions[key] = { tabs: [], activeTabId: null, open: false, width: lastWidth, maximized: false };
  }
  // Always hand out the reactive proxy: mutating a raw object would change the
  // data without telling any computed/watcher, leaving the panel frozen.
  return sessions[key]!;
}

function sortActive(session: RightSidebarSession): void {
  if (session.activeTabId && session.tabs.some((tab) => tab.id === session.activeTabId)) return;
  session.activeTabId = session.tabs[0]?.id ?? null;
}

export function setRightSidebarOpen(scopeKey: string, open: boolean): void {
  const session = rightSidebarSession(scopeKey);
  session.open = open;
  if (open && !session.tabs.length) session.maximized = false;
  persist();
}

export function setRightSidebarWidth(
  scopeKey: string,
  width: number,
  viewportWidth?: number,
  options: { persist?: boolean } = {},
): void {
  const session = rightSidebarSession(scopeKey);
  session.width = clampRightSidebarWidth(width, viewportWidth ?? rightSidebarViewport.value);
  lastWidth = session.width;
  // A drag streams dozens of widths: write storage once, on pointerup.
  if (options.persist !== false) persist();
}

/** Re-clamp every open conversation after the window changes size. */
export function setRightSidebarViewport(width: number): void {
  if (!Number.isFinite(width) || width <= 0) return;
  rightSidebarViewport.value = width;
  hydrate();
  lastWidth = clampRightSidebarWidth(lastWidth, width);
  for (const session of Object.values(sessions)) {
    const clamped = clampRightSidebarWidth(session.width, width);
    if (clamped !== session.width) session.width = clamped;
  }
}

export function setRightSidebarMaximized(scopeKey: string, maximized: boolean): void {
  const session = rightSidebarSession(scopeKey);
  session.maximized = maximized;
  persist();
}

export function addRightSidebarTab(
  scopeKey: string,
  kind: RightSidebarTabKind,
  options: { title?: string; state?: Record<string, unknown>; activate?: boolean } = {},
): RightSidebarTabState {
  const session = rightSidebarSession(scopeKey);
  const meta = getTabKind(kind);
  tabSeq += 1;
  const tab: RightSidebarTabState = {
    id: `${kind}-${Date.now().toString(36)}-${tabSeq}`,
    kind,
    ...(options.title ? { title: options.title } : {}),
    state: options.state ?? meta?.defaultState() ?? {},
  };
  session.tabs.push(tab);
  if (options.activate !== false) session.activeTabId = tab.id;
  session.open = true;
  session.maximized = false;
  persist();
  return tab;
}

/** Singleton kinds keep one tab: an existing one is focused, never duplicated. */
export function addOrFocusSingletonTab(scopeKey: string, kind: RightSidebarTabKind): RightSidebarTabState {
  const session = rightSidebarSession(scopeKey);
  const existing = session.tabs.find((tab) => tab.kind === kind);
  if (existing) {
    session.activeTabId = existing.id;
    session.open = true;
    persist();
    return existing;
  }
  return addRightSidebarTab(scopeKey, kind);
}

/** One member conversation keeps one tab: selecting it again only activates it. */
export function addOrFocusTeamMemberTab(
  scopeKey: string,
  member: TeamMemberTabState,
): RightSidebarTabState {
  const session = rightSidebarSession(scopeKey);
  const existing = session.tabs.find((tab) => (
    tab.kind === "team-member"
    && tab.state.memberThreadId === member.memberThreadId
    && tab.state.instanceId === member.instanceId
  ));
  if (existing) {
    session.activeTabId = existing.id;
    session.open = true;
    persist();
    return existing;
  }
  return addRightSidebarTab(scopeKey, "team-member", {
    title: member.label,
    state: { ...member },
  });
}

export function activateRightSidebarTab(scopeKey: string, tabId: string): void {
  const session = rightSidebarSession(scopeKey);
  if (!session.tabs.some((tab) => tab.id === tabId)) return;
  session.activeTabId = tabId;
  session.open = true;
  persist();
}

export function closeRightSidebarTab(scopeKey: string, tabId: string): RightSidebarTabState | null {
  const session = rightSidebarSession(scopeKey);
  const index = session.tabs.findIndex((tab) => tab.id === tabId);
  if (index < 0) return null;
  const wasActive = session.activeTabId === tabId;
  const [removed] = session.tabs.splice(index, 1);
  if (wasActive) {
    // Closing the tab on screen keeps the reader in place: the tab that slid
    // into its slot takes over, falling back to the previous one at the end.
    const next = session.tabs[index] ?? session.tabs[index - 1] ?? null;
    session.activeTabId = next?.id ?? null;
  } else {
    sortActive(session);
  }
  persist();
  return removed ?? null;
}

export function closeOtherRightSidebarTabs(scopeKey: string, tabId: string): RightSidebarTabState[] {
  const session = rightSidebarSession(scopeKey);
  const kept = session.tabs.find((tab) => tab.id === tabId);
  if (!kept) return [];
  const removed = session.tabs.filter((tab) => tab.id !== tabId);
  session.tabs = [kept];
  session.activeTabId = kept.id;
  persist();
  return removed;
}

export function closeAllRightSidebarTabs(scopeKey: string): RightSidebarTabState[] {
  const session = rightSidebarSession(scopeKey);
  const removed = [...session.tabs];
  session.tabs = [];
  session.activeTabId = null;
  persist();
  return removed;
}

export function reorderRightSidebarTabs(scopeKey: string, from: number, to: number): void {
  const session = rightSidebarSession(scopeKey);
  if (from === to) return;
  if (from < 0 || to < 0 || from >= session.tabs.length || to >= session.tabs.length) return;
  const [moved] = session.tabs.splice(from, 1);
  if (!moved) return;
  session.tabs.splice(to, 0, moved);
  persist();
}

export function patchRightSidebarTabState(
  scopeKey: string,
  tabId: string,
  patch: Record<string, unknown>,
): void {
  const session = rightSidebarSession(scopeKey);
  const tab = session.tabs.find((candidate) => candidate.id === tabId);
  if (!tab) return;
  tab.state = { ...tab.state, ...patch };
  persist();
}

export function setRightSidebarTabTitle(scopeKey: string, tabId: string, title: string): void {
  const session = rightSidebarSession(scopeKey);
  const tab = session.tabs.find((candidate) => candidate.id === tabId);
  if (!tab) return;
  tab.title = title;
  persist();
}

/** The tab whose body renders `scope`'s terminal, if this sidebar has one. */
export function rightSidebarTabForScope(
  scopeKey: string,
  kind: RightSidebarTabKind,
  targetKey: string,
): RightSidebarTabState | undefined {
  return rightSidebarSession(scopeKey).tabs.find(
    (tab) => tab.kind === kind && tab.state.scopeKey === targetKey,
  );
}

/** Forget one conversation's sidebar in memory and in the persisted bucket. */
export function deleteRightSidebarSession(scopeKey: string): void {
  hydrate();
  const key = scopeKey || EMPTY_SCOPE_KEY;
  if (!(key in sessions)) return;
  delete sessions[key];
  persist();
}

/** Test seam: forget every in-memory session (localStorage is left to the test). */
export function resetRightSidebarStore(): void {
  for (const key of Object.keys(sessions)) delete sessions[key];
  lastWidth = RIGHT_SIDEBAR_DEFAULT_WIDTH;
  account = "local";
  hydrated = false;
  tabSeq = 0;
}
