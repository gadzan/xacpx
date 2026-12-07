import { reactive } from "vue";

export type CenterFileTab = {
  kind: "file";
  id: string;
  path: string;
  targetLine?: number;
  targetRev?: number;
  dirty?: boolean;
};

export type CenterDiffTab = {
  kind: "diff";
  id: string;
  path: string;
  staged?: boolean;
};

export type CenterTab = CenterFileTab | CenterDiffTab;

export interface CenterTabDisplay {
  id: string;
  kind: "chat" | "file" | "diff" | "view";
  title: string;
  path?: string;
  dirty?: boolean;
  closable?: boolean;
  hint?: string;
  staged?: boolean;
  targetLine?: number;
  targetRev?: number;
}

export const CENTER_TAB_DROP_END = "__end__";

interface SessionTabs {
  tabs: CenterTab[];
  activeId: string;
}

const sessions = reactive<Record<string, SessionTabs>>({});
const drafts = new Map<string, Map<string, string>>();
let revision = 0;

/** Stable per-pane key. The same thread on two instances never shares tabs. */
export function centerSessionKey(instanceId: string, threadId: string): string {
  return `${instanceId}::${threadId}`;
}

export function centerFileId(path: string): string {
  return `file:${path}`;
}

export function centerDiffId(path: string, staged = false): string {
  return staged ? `diff:staged:${path}` : `diff:${path}`;
}

function sessionFor(key: string): SessionTabs {
  const existing = sessions[key];
  if (existing) return existing;
  const created = reactive<SessionTabs>({ tabs: [], activeId: "chat" });
  sessions[key] = created;
  return created;
}

export function centerTabsFor(key: string): CenterTab[] {
  return sessions[key]?.tabs ?? [];
}

export function centerActiveFor(key: string): string {
  return sessions[key]?.activeId ?? "chat";
}

export function centerTabRevision(): number {
  return revision;
}

function touch(): void {
  revision += 1;
}

export function openCenterFile(key: string, path: string, line?: number): CenterFileTab {
  const session = sessionFor(key);
  const id = centerFileId(path);
  const index = session.tabs.findIndex((tab) => tab.id === id);
  const previous = index >= 0 ? session.tabs[index] : undefined;
  const tab: CenterFileTab = {
    kind: "file",
    id,
    path,
    targetLine: line,
    targetRev: ++revision,
    ...(previous?.kind === "file" && previous.dirty !== undefined ? { dirty: previous.dirty } : {}),
  };
  session.tabs = index >= 0
    ? session.tabs.map((entry, at) => (at === index ? tab : entry))
    : [...session.tabs, tab];
  session.activeId = id;
  touch();
  return tab;
}

export function openCenterDiff(key: string, path: string, staged = false): CenterDiffTab {
  const session = sessionFor(key);
  const id = centerDiffId(path, staged);
  const tab: CenterDiffTab = { kind: "diff", id, path, ...(staged ? { staged: true } : {}) };
  if (!session.tabs.some((entry) => entry.id === id)) session.tabs = [...session.tabs, tab];
  session.activeId = id;
  touch();
  return tab;
}

export function setCenterActive(key: string, id: string): void {
  const session = sessionFor(key);
  if (id !== "chat" && !session.tabs.some((tab) => tab.id === id)) return;
  if (session.activeId === id) return;
  session.activeId = id;
  touch();
}

export function closeCenterTab(key: string, id: string): void {
  const session = sessions[key];
  if (!session) return;
  const index = session.tabs.findIndex((tab) => tab.id === id);
  if (index < 0) return;
  drafts.get(key)?.delete(id);
  session.tabs = session.tabs.filter((tab) => tab.id !== id);
  if (session.activeId === id) {
    session.activeId = session.tabs[index - 1]?.id ?? session.tabs[index]?.id ?? "chat";
  }
  touch();
}

export function centerDraftFor(key: string, id: string): string | undefined {
  return drafts.get(key)?.get(id);
}

export function setCenterDraft(key: string, id: string, text: string): void {
  const current = drafts.get(key) ?? new Map<string, string>();
  current.set(id, text);
  drafts.set(key, current);
}

export function clearCenterDraft(key: string, id: string): void {
  const current = drafts.get(key);
  if (!current) return;
  current.delete(id);
  if (current.size === 0) drafts.delete(key);
}

export function setCenterTabDirty(key: string, id: string, dirty: boolean): void {
  const session = sessions[key];
  if (!session) return;
  let changed = false;
  session.tabs = session.tabs.map((tab) => {
    if (tab.id !== id || tab.kind !== "file" || tab.dirty === dirty) return tab;
    changed = true;
    return { ...tab, dirty };
  });
  if (changed) touch();
}

export function centerTabDirty(key: string, id: string): boolean {
  const tab = sessions[key]?.tabs.find((entry) => entry.id === id);
  return tab?.kind === "file" && tab.dirty === true;
}

/** Reorder a tab before another one; `targetId` may be `"__end__"`. */
export function reorderCenterTab(key: string, draggedId: string, targetId: string): void {
  const session = sessions[key];
  if (!session || draggedId === targetId) return;
  const from = session.tabs.findIndex((tab) => tab.id === draggedId);
  if (from < 0) return;
  const tabs = [...session.tabs];
  const [dragged] = tabs.splice(from, 1);
  const at = targetId === "__end__" ? tabs.length : tabs.findIndex((tab) => tab.id === targetId);
  if (at < 0) return;
  tabs.splice(at, 0, dragged!);
  session.tabs = tabs;
  touch();
}

/** Keep open tabs pointing at the new path after a rename/move. */
export function renameCenterPath(key: string, oldPath: string, newPath: string): void {
  const session = sessions[key];
  if (!session) return;
  const prefix = `${oldPath}/`;
  let activeId = session.activeId;
  session.tabs = session.tabs.map((tab) => {
    if (tab.path !== oldPath && !tab.path.startsWith(prefix)) return tab;
    const nextPath = tab.path === oldPath ? newPath : `${newPath}/${tab.path.slice(prefix.length)}`;
    const nextId = tab.kind === "file" ? centerFileId(nextPath) : centerDiffId(nextPath, tab.staged);
    if (activeId === tab.id) activeId = nextId;
    const draft = drafts.get(key)?.get(tab.id);
    if (draft !== undefined) {
      drafts.get(key)?.delete(tab.id);
      setCenterDraft(key, nextId, draft);
    }
    return { ...tab, id: nextId, path: nextPath };
  });
  session.activeId = activeId;
  touch();
}

/** Close a file/diff tab and every tab below a deleted directory. */
export function removeCenterPaths(key: string, path: string): void {
  const session = sessions[key];
  if (!session) return;
  const prefix = `${path}/`;
  const removed = new Set(
    session.tabs
      .filter((tab) => tab.path === path || tab.path.startsWith(prefix))
      .map((tab) => tab.id),
  );
  if (removed.size === 0) return;
  const index = session.tabs.findIndex((tab) => removed.has(tab.id) && tab.id === session.activeId);
  for (const id of removed) drafts.get(key)?.delete(id);
  const tabs = session.tabs.filter((tab) => !removed.has(tab.id));
  if (removed.has(session.activeId)) {
    session.activeId = index > 0 ? tabs[index - 1]?.id ?? "chat" : tabs[0]?.id ?? "chat";
  }
  session.tabs = tabs;
  touch();
}

export function clearCenterSession(key: string): void {
  drafts.delete(key);
  if (!(key in sessions)) return;
  delete sessions[key];
  touch();
}

export function clearAllCenterTabs(): void {
  drafts.clear();
  for (const key of Object.keys(sessions)) delete sessions[key];
  touch();
}
