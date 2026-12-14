import type {
  SessionResourceCatalog,
  SessionResourceDescriptor,
  SessionResourceLifecycleEvent,
} from "../channels/types";
import type { DbService } from "../threads/db";
import { toThread, type ThreadRow } from "../threads/rows";
import type { Thread } from "../threads/types";
import type { Context } from "./context";
import type { WorkspaceRef } from "./ports/workspace-fs";

const CATALOG_CHANNEL_IDS = new Set(["relay", "web"]);
const CATALOG_POLL_MS = 250;

interface ThreadBinding {
  channel_id: string;
  account_id: string;
  chat_key: string;
  thread_id: string;
}

type BindingLookup =
  | { kind: "bound"; threadId: string }
  | { kind: "absent" }
  | { kind: "ambiguous" }
  | { kind: "foreign" };

interface WorkspaceRow {
  id: string;
  name: string;
  path: string;
}

export interface KernelSessionResourceCatalogOptions {
  ctx: Context;
  db: DbService;
  workspaces: () => readonly WorkspaceRef[];
}

export class KernelSessionResourceCatalog implements SessionResourceCatalog {
  private readonly listeners = new Set<(event: SessionResourceLifecycleEvent) => void>();
  private snapshot = new Map<string, SessionResourceDescriptor>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly threadRows: () => ThreadRow[];
  private readonly bindings: () => ThreadBinding[];

  constructor(private readonly options: KernelSessionResourceCatalogOptions) {
    this.threadRows = () => options.db.transaction((session) => session.all<ThreadRow>(
      "SELECT * FROM threads WHERE COALESCE(usage, 'chat') = 'chat' ORDER BY updated_at DESC",
    ), "deferred");
    this.bindings = () => options.db.transaction((session) => session.all<ThreadBinding>(
      "SELECT channel_id, account_id, chat_key, thread_id FROM channel_threads",
    ), "deferred");
    options.ctx.on("thread.event", () => this.reconcile());
  }

  async resolve(chatKey: string, alias: string): Promise<SessionResourceDescriptor | null> {
    const channelId = channelIdForChatKey(chatKey);
    const rows = this.threadsFor(channelId);
    const bareAlias = alias.startsWith(`${channelId}:`) ? alias.slice(channelId.length + 1) : alias;
    const explicit = rows.find((row) => row.id === alias || row.id === bareAlias);
    if (explicit) return this.descriptor(channelId, explicit);
    const binding = this.boundThreadId(channelId, chatKey);
    if (binding.kind !== "absent") {
      if (binding.kind !== "bound") return null;
      const bound = rows.find((row) => row.id === binding.threadId);
      return bound ? this.descriptor(channelId, bound) : null;
    }
    const titleMatches = rows.filter((row) => row.title === alias || row.title === bareAlias);
    return titleMatches.length === 1 ? this.descriptor(channelId, titleMatches[0]!) : null;
  }

  async list(channelId: string): Promise<SessionResourceDescriptor[]> {
    return this.threadsFor(channelId).flatMap((thread) => {
      const descriptor = this.descriptor(channelId, thread);
      return descriptor ? [descriptor] : [];
    });
  }

  subscribe(listener: (event: SessionResourceLifecycleEvent) => void): () => void {
    this.listeners.add(listener);
    if (!this.timer) {
      this.snapshot = this.snapshotNow();
      this.timer = setInterval(() => this.reconcile(), CATALOG_POLL_MS);
      this.timer.unref?.();
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) this.stopPolling();
    };
  }

  /** Compare the current database with the last broadcast state. */
  reconcile(): void {
    if (this.listeners.size === 0) return;
    const next = this.snapshotNow();
    for (const [key, descriptor] of next) {
      const previous = this.snapshot.get(key);
      if (previous && previous.archived !== descriptor.archived) {
        this.broadcast({
          type: descriptor.archived ? "archived" : "restored",
          session: descriptor,
        });
      }
    }
    for (const [key, descriptor] of this.snapshot) {
      if (!next.has(key)) this.broadcast({ type: "removed", session: descriptor });
    }
    this.snapshot = next;
  }

  dispose(): void {
    this.stopPolling();
    this.listeners.clear();
    this.snapshot.clear();
  }

  private stopPolling(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.snapshot = new Map();
  }

  private broadcast(event: SessionResourceLifecycleEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // A lifecycle observer must not break the catalog or other observers.
      }
    }
  }

  private snapshotNow(): Map<string, SessionResourceDescriptor> {
    const snapshot = new Map<string, SessionResourceDescriptor>();
    const bindings = this.bindings();
    const channelByThread = new Map(bindings.map((binding) => [binding.thread_id, binding.channel_id]));
    for (const thread of this.threadRows()) {
      const descriptor = this.descriptor(channelByThread.get(thread.id) ?? "relay", thread);
      if (descriptor) snapshot.set(descriptor.logicalSessionId, descriptor);
    }
    return snapshot;
  }

  private threadsFor(channelId: string): ThreadRow[] {
    if (CATALOG_CHANNEL_IDS.has(channelId)) return this.threadRows();
    const bound = new Set(
      this.bindings()
        .filter((binding) => binding.channel_id === channelId)
        .map((binding) => binding.thread_id),
    );
    return this.threadRows().filter((thread) => bound.has(thread.id));
  }

  private boundThreadId(channelId: string, chatKey: string): BindingLookup {
    const rows = this.options.db.transaction((session) => session.all<ThreadBinding>(
      "SELECT channel_id, account_id, chat_key, thread_id FROM channel_threads WHERE channel_id = ? AND chat_key = ?",
      [channelId, chatKey],
    ), "deferred");
    if (rows.length === 0) return accountIdForChatKey(chatKey) ? { kind: "foreign" } : { kind: "absent" };
    const accountId = accountIdForChatKey(chatKey);
    const candidates = accountId ? rows.filter((row) => row.account_id === accountId) : rows;
    if (candidates.length === 0) return { kind: "foreign" };
    return new Set(candidates.map((row) => row.thread_id)).size === 1
      ? { kind: "bound", threadId: candidates[0]!.thread_id }
      : { kind: "ambiguous" };
  }

  private descriptor(channelId: string, row: ThreadRow): SessionResourceDescriptor | null {
    const thread: Thread = toThread(row);
    const workspace = this.workspaceFor(thread);
    if (!workspace) return null;
    return {
      channelId,
      logicalSessionId: thread.id,
      internalAlias: thread.id,
      displayAlias: thread.title || thread.id,
      workspace: workspace.name,
      cwd: workspace.cwd,
      archived: thread.archived,
    };
  }

  private workspaceFor(thread: Thread): { name: string; cwd: string } | null {
    const row = this.workspaceRow(thread.workspaceId);
    if (row) return { name: row.name, cwd: row.path };
    const ref = this.options.workspaces().find((workspace) => workspace.name === thread.workspaceId);
    return ref ? { name: ref.name, cwd: ref.cwd } : null;
  }

  private workspaceRow(workspaceId: string): WorkspaceRow | undefined {
    return this.options.db.transaction((session) => session.get<WorkspaceRow>(
      "SELECT id, name, path FROM workspaces WHERE id = ? OR name = ? LIMIT 1",
      [workspaceId, workspaceId],
    ), "deferred");
  }
}

function channelIdForChatKey(chatKey: string): string {
  if (chatKey.startsWith("bot:")) return "relay";
  const separator = chatKey.indexOf(":");
  return separator > 0 ? chatKey.slice(0, separator) : "weixin";
}

function accountIdForChatKey(chatKey: string): string | undefined {
  const parts = chatKey.split(":");
  return parts.length >= 3 ? parts[1] : undefined;
}
