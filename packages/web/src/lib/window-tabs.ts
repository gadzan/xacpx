import type { ThreadScope } from "../thread/store";

/**
 * Account-scoped persistence for the workbench's open window tabs.
 *
 * The store is intentionally small and forgiving: a broken or disabled
 * localStorage degrades to an empty tab strip instead of blocking boot, and an
 * unknown account never touches the browser's storage at all.
 */
export const WINDOW_TABS_STORAGE_PREFIX = "xacpx.windowTabs.v1.";
const STORAGE_VERSION = 1;
const MAX_WINDOW_TABS = 32;

export interface PersistedWindowTab extends ThreadScope {
  /** Root Bot thread this tab belongs to (its stable identity). */
  rootThreadId?: string;
  /** Currently active topic inside this Bot tab, when the tab sits on a topic. */
  activeTopicId?: string;
}

export interface PersistedWindowTabs {
  tabs: PersistedWindowTab[];
  activeKey: string | null;
}

function storageKey(account: string | null): string | null {
  if (typeof account !== "string" || !account.trim()) return null;
  return `${WINDOW_TABS_STORAGE_PREFIX}${encodeURIComponent(account)}`;
}

function storageOrNull(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function tabKey(tab: ThreadScope): string {
  return `${tab.instanceId}:${tab.threadId}`;
}

function normalizeTab(raw: unknown): PersistedWindowTab | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  const instanceId = typeof value.instanceId === "string" ? value.instanceId.trim() : "";
  const threadId = typeof value.threadId === "string" ? value.threadId.trim() : "";
  if (!instanceId || !threadId) return null;
  const rootThreadId = typeof value.rootThreadId === "string" && value.rootThreadId.trim() ? value.rootThreadId.trim() : undefined;
  const activeTopicId = typeof value.activeTopicId === "string" && value.activeTopicId.trim() && value.activeTopicId !== rootThreadId
    ? value.activeTopicId.trim()
    : undefined;
  return {
    instanceId,
    threadId,
    ...(rootThreadId ? { rootThreadId } : {}),
    ...(activeTopicId ? { activeTopicId } : {}),
  };
}

function cleanTabs(rawTabs: unknown, rawActiveKey: unknown): PersistedWindowTabs {
  const tabs: PersistedWindowTab[] = [];
  const seen = new Set<string>();
  if (Array.isArray(rawTabs)) {
    for (const raw of rawTabs) {
      if (tabs.length >= MAX_WINDOW_TABS) break;
      const tab = normalizeTab(raw);
      if (!tab) continue;
      const key = tabKey(tab);
      if (seen.has(key)) continue;
      seen.add(key);
      tabs.push(tab);
    }
  }
  // An active tab that did not survive validation falls back to the first
  // kept tab, so callers never receive an activeKey pointing at nothing.
  const requested = typeof rawActiveKey === "string" ? rawActiveKey : null;
  const activeKey = requested !== null && tabs.some((tab) => tabKey(tab) === requested)
    ? requested
    : tabs[0]
      ? tabKey(tabs[0])
      : null;
  return { tabs, activeKey };
}

export function readWindowTabs(account: string | null): PersistedWindowTabs {
  const key = storageKey(account);
  if (!key) return { tabs: [], activeKey: null };
  const store = storageOrNull();
  if (!store) return { tabs: [], activeKey: null };
  try {
    const raw = store.getItem(key);
    if (!raw) return { tabs: [], activeKey: null };
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { tabs: [], activeKey: null };
    }
    const payload = parsed as Record<string, unknown>;
    if (payload.version !== STORAGE_VERSION || !Array.isArray(payload.tabs)) {
      return { tabs: [], activeKey: null };
    }
    return cleanTabs(payload.tabs, payload.activeKey);
  } catch {
    // Corrupt or blocked storage: start with a clean strip rather than crash.
    return { tabs: [], activeKey: null };
  }
}

export function writeWindowTabs(
  account: string | null,
  tabs: readonly PersistedWindowTab[],
  activeKey: string | null,
): void {
  const key = storageKey(account);
  if (!key) return;
  const store = storageOrNull();
  if (!store) return;
  const cleaned = cleanTabs(tabs, activeKey);
  try {
    store.setItem(key, JSON.stringify({
      version: STORAGE_VERSION,
      tabs: cleaned.tabs,
      activeKey: cleaned.activeKey,
    }));
  } catch {
    // Quota or private mode: tabs keep working in memory for this session.
  }
}

export function clearWindowTabsStorage(account: string | null): void {
  const key = storageKey(account);
  if (!key) return;
  const store = storageOrNull();
  if (!store) return;
  try {
    store.removeItem(key);
  } catch {
    // Removing a key from a disabled store has nothing useful to report.
  }
}

/** Stable DOM ids shared with the Shell so tabs can control their panels. */
export function windowTabButtonId(key: string): string {
  return `window-tab-button-${encodeURIComponent(key)}`;
}

export function windowTabPanelId(key: string): string {
  return `window-tab-panel-${encodeURIComponent(key)}`;
}
