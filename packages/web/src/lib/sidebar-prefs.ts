export const THREAD_PINS_STORAGE_KEY = "relay.sidebar." + "pins.v1";
export const THREAD_READ_SEQUENCES_STORAGE_KEY = "xacpx-sidebar-read-sequences";
export const THREAD_BOTS_VIEW_STORAGE_KEY = "relay.sidebar." + "bots-view.v1";
const PINS_KEY = THREAD_PINS_STORAGE_KEY;
const READ_SEQUENCES_KEY = THREAD_READ_SEQUENCES_STORAGE_KEY;
const BOTS_VIEW_KEY = THREAD_BOTS_VIEW_STORAGE_KEY;

export type SidebarBotViewMode = "list" | "grid";

export function threadPinKey(instanceId: string, threadId: string): string {
  return `${instanceId}:${threadId}`;
}

export function loadPinnedThreads(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(PINS_KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
  } catch {
    return [];
  }
}

export function savePinnedThreads(pins: readonly string[]): void {
  try {
    localStorage.setItem(PINS_KEY, JSON.stringify(pins));
  } catch {
    // Browser storage is optional; pinning still works for this session.
  }
}

export function loadReadSequences(): Record<string, number> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(READ_SEQUENCES_KEY) ?? "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, number] => (
      typeof entry[1] === "number" && Number.isFinite(entry[1]) && entry[1] >= 0
    )));
  } catch {
    return {};
  }
}

export function saveReadSequences(sequences: Record<string, number>): void {
  try {
    localStorage.setItem(READ_SEQUENCES_KEY, JSON.stringify(sequences));
  } catch {
    // Browser storage is optional; unread state still works for this session.
  }
}

export function loadBotsViewMode(): SidebarBotViewMode {
  try {
    return localStorage.getItem(BOTS_VIEW_KEY) === "grid" ? "grid" : "list";
  } catch {
    return "list";
  }
}

export function saveBotsViewMode(mode: SidebarBotViewMode): void {
  try {
    localStorage.setItem(BOTS_VIEW_KEY, mode);
  } catch {
    // Browser storage is optional; the chosen view still works for this session.
  }
}
