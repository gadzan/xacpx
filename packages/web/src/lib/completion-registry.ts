import { ref } from "vue";
import type { BotAvatarConfig } from "./bot-avatar/types";

/** A trigger character such as `/`, `@`, or a plugin-owned prefix like `#`. */
export type CompletionTrigger = string;

export type CompletionItemKind = "command" | "skill" | "member" | "custom";

export interface CompletionMember {
  id: string;
  name?: string;
  profileId?: string;
  avatar?: BotAvatarConfig;
  driver?: string | null;
  role?: string;
  enabled?: boolean;
  /** Team member live state label when this member is a transparent-team participant. */
  status?: string;
  /** Stable insertion handle reserved for this team member. */
  handle?: string;
  /** Present only for transparent-team members. */
  teamMemberId?: string;
}

/** Another conversation on the same instance that this composer can address
 *  with `@`. A peer is not a member: it names a Bot, a Group, or another
 *  active Session/Topic rather than a participant of the current Thread. */
export interface CompletionPeer {
  id: string;
  kind: "direct" | "group" | "session" | "topic";
  title?: string;
  handle?: string;
  profileId?: string;
  avatar?: BotAvatarConfig;
  driver?: string | null;
  workspace?: string;
  enabled?: boolean;
}

export interface CompletionContext {
  instanceId?: string;
  threadId?: string;
  kind?: string;
  agent?: string;
  workspace?: string;
  executionInstanceId?: string;
  locale?: string;
  /** Commands already known for this runtime, including their command/skill kind. */
  commands?: readonly CompletionCommand[];
  members?: readonly CompletionMember[];
  /** Addressable conversations on this instance, offered after group members. */
  peers?: readonly CompletionPeer[];
  /** Visible members of the Lead's transparent team; offered first on @. */
  teamMembers?: readonly CompletionMember[];
  [key: string]: unknown;
}

export interface CompletionCommand {
  name: string;
  aliases?: readonly string[];
  description?: string;
  hasInput?: boolean;
  kind?: "command" | "skill";
  /** Owning plugin id when the trusted catalog attributes the row. */
  sourcePluginId?: string;
}

export interface CompletionQuery {
  /** The trigger character that opened this query. */
  trigger: CompletionTrigger;
  /** Text typed after the trigger, up to the caret. */
  query: string;
  /** Absolute offsets in the composer text. */
  start: number;
  end: number;
}

export interface CompletionItem {
  /** Unique within one provider. The registry prefixes it with the provider id. */
  id: string;
  label: string;
  /** Text that replaces `[start, end)`. */
  insert: string;
  kind?: CompletionItemKind;
  description?: string;
  detail?: string;
  badge?: string;
  hasInput?: boolean;
  /** Set to false to keep the caret next to the insertion instead of adding a space. */
  trailingSpace?: boolean;
  member?: CompletionMember;
  /** Provider-owned payload for custom renderers. */
  data?: Record<string, unknown>;
  /** Lower-level ordering inside one provider. */
  priority?: number;
}

export interface CompletionProviderRegistration {
  id: string;
  trigger: CompletionTrigger | readonly CompletionTrigger[];
  /** Higher priority providers are consulted and displayed first. */
  priority?: number;
  provide(
    query: CompletionQuery,
    context: CompletionContext,
  ): readonly CompletionItem[] | Promise<readonly CompletionItem[]>;
}

export interface RegisteredCompletion {
  providerId: string;
  ownerId: string;
  trigger: CompletionTrigger;
  priority: number;
  sequence: number;
}

interface Entry extends RegisteredCompletion {
  registration: CompletionProviderRegistration;
}

const BUILTIN_OWNER = "builtin";
const PROVIDER_TIMEOUT_MS = 500;

async function withProviderTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out`)), PROVIDER_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function triggersOf(trigger: CompletionTrigger | readonly CompletionTrigger[]): CompletionTrigger[] {
  const values = typeof trigger === "string" ? [trigger] : [...trigger];
  return [...new Set(values.filter((value) => typeof value === "string" && value.length > 0))];
}

function trimTrigger(value: string, trigger: CompletionTrigger): string {
  return value.startsWith(trigger) ? value.slice(trigger.length) : value;
}

const SEPARATOR_RE = /[\s\-_:./\\]+/;
const BOUNDARY_BEFORE_RE = /[\s\-_:./\\]/;

function stripCommandSlash(value: string): string {
  return value.trim().replace(/^\/+/, "").toLowerCase();
}

function isSubsequence(needle: string, haystack: string): boolean {
  let position = 0;
  for (const char of haystack) {
    if (char === needle[position]) position += 1;
    if (position === needle.length) return true;
  }
  return needle.length === 0;
}

/** Lower score is better for one text field: exact > prefix > word boundary
 *  > substring > subsequence. Boundary matching treats `-`, `_`, `:`, `.`,
 *  `/` and whitespace as word separators, so `rev` finds `code-review` and
 *  CJK descriptions match by substring. */
function fieldMatchScore(text: string, query: string, kind: "command" | "description", fuzzy: boolean): number | null {
  if (!text) return null;
  const lower = text.toLowerCase();
  const base = kind === "command" ? 0 : 50;
  if (lower === query) return base;
  if (lower.startsWith(query)) return base + 10;
  let index = lower.indexOf(query, 1);
  while (index > 0) {
    if (BOUNDARY_BEFORE_RE.test(lower[index - 1]!)) return base + 20;
    index = lower.indexOf(query, index + 1);
  }
  if (lower.includes(query)) return base + 30;
  if (fuzzy && query.length >= 2 && isSubsequence(query, lower)) {
    // Prefer tighter subsequences so `hlp` ranks `help` before scattered matches.
    let cursor = 0;
    let gaps = 0;
    let last = -1;
    for (const char of query) {
      const found = lower.indexOf(char, cursor);
      if (found < 0) return null;
      if (last >= 0) gaps += found - last - 1;
      last = found;
      cursor = found + 1;
    }
    return base + 40 + Math.min(gaps, 18);
  }
  return null;
}

/** Ranked slash-command match score (lower wins) or null when the query does
 *  not reach the command at all. Searches the name, aliases and description
 *  without hard-coded prefixes, so English and CJK descriptions both work. */
export function commandMatchScore(command: CompletionCommand, rawQuery: string): number | null {
  const query = stripCommandSlash(trimTrigger(rawQuery, "/"));
  if (!query) return 0;
  let best: number | null = null;
  const consider = (score: number | null): void => {
    if (score !== null && (best === null || score < best)) best = score;
  };
  const name = stripCommandSlash(command.name);
  consider(fieldMatchScore(name, query, "command", true));
  for (const alias of command.aliases ?? []) {
    const score = fieldMatchScore(stripCommandSlash(alias), query, "command", true);
    // An exact alias is still a deliberate match; sit it just under an exact
    // command name but above every weaker match.
    consider(score === null ? null : score === 0 ? 1 : score + 2);
  }
  // Fuzzy matching against free-form descriptions produces noise; exact word
  // boundary/prefix/substring search keeps CJK and English descriptions useful.
  // A single or two-letter Latin query would match nearly every description,
  // so description search starts at three characters (or any CJK character).
  if (query.length >= 3 || /[\u3400-\u9fff]/.test(query)) {
    consider(fieldMatchScore(command.description ?? "", query, "description", false));
  }
  return best;
}

/** Category order for an empty `@` query: a Bot first, then a Group, then any
 *  other conversation. Ranking is by category, never by title, so the list
 *  reads the same way every time the menu opens. */
const PEER_KIND_RANK: Record<CompletionPeer["kind"], number> = {
  direct: 0,
  group: 1,
  session: 2,
  topic: 2,
};

const PEER_BADGES = {
  zh: { direct: "伙伴", group: "群聊", session: "会话", topic: "话题" },
  en: { direct: "Bot", group: "Group", session: "Session", topic: "Topic" },
} as const;

/** The token inserted after `@`. A single-token display name (a Chinese name,
 *  for example) is kept verbatim; a display name with whitespace can never
 *  survive the composer's `@([^\s@]+)` mention parser, so such a peer falls
 *  back to its profile id — or, with none, to a hyphenated form of the title
 *  that still reads like the conversation it names. */
export function completionPeerHandle(peer: CompletionPeer): string {
  const clean = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
  const handle = clean(peer.handle);
  if (handle && !/[\s@]/.test(handle)) return handle;
  const title = clean(peer.title);
  if (title && !/[\s@]/.test(title)) return title;
  const profile = clean(peer.profileId);
  if (profile && !/[\s@]/.test(profile)) return profile;
  const slug = title.replace(/[\s@\u0000-\u001f\u007f]+/g, "-").replace(/^-+|-+$/g, "");
  if (slug) return slug;
  const fallback = clean(peer.profileId).replace(/[\s@\u0000-\u001f\u007f]+/g, "-");
  return fallback || peer.id;
}

/**
 * One completion registry per workbench. Built-in `/` and `@` providers use the
 * same path as third-party providers, so a plugin can add prefixes, replace the
 * ordering, or contribute rows without patching the composer.
 */
export class CompletionRegistry {
  readonly revision = ref(0);
  private readonly entries: Entry[] = [];
  private sequence = 0;

  constructor() {
    this.register(BUILTIN_OWNER, {
      id: "commands",
      trigger: "/",
      priority: 0,
      provide: (query, context) => {
        const commandQuery = trimTrigger(query.query, "/");
        return (context.commands ?? [])
          .map((command, index) => ({ command, index, score: commandMatchScore(command, commandQuery) }))
          .filter((entry): entry is { command: CompletionCommand; index: number; score: number } => entry.score !== null)
          .sort((left, right) => left.score - right.score || left.index - right.index)
          .map(({ command }) => ({
            id: `command:${command.name}`,
            label: command.name.startsWith("/") ? command.name : `/${command.name}`,
            insert: command.name.startsWith("/") ? command.name : `/${command.name}`,
            kind: command.kind === "skill" ? "skill" : "command",
            description: command.description,
            hasInput: command.hasInput,
            trailingSpace: command.hasInput !== false,
            // /status is special: quick-action insert and session
            // execution are two levels, so its row never carries a
            // source badge that could be read as naming the executor.
            badge: command.kind === "skill"
              ? "Skill"
              : (typeof command.sourcePluginId === "string" && command.sourcePluginId.trim()
                  && command.name.trim().replace(/^\/+/, "").toLowerCase() !== "status"
                  ? command.sourcePluginId.trim()
                  : undefined),
          }));
      },
    });
    this.register(BUILTIN_OWNER, {
      id: "members",
      trigger: "@",
      priority: 0,
      provide: (query, context) => {
        // A Lead with visible team members addresses only that team from @.
        // Generic group members and other conversations stay in the menu for
        // conversations that are not running a transparent team.
        if ((context.teamMembers?.length ?? 0) > 0) return [];
        const memberQuery = trimTrigger(query.query, "@").toLowerCase();
        const members = (context.members ?? []).filter((member) => {
          if (member.enabled === false) return false;
          if (!memberQuery) return true;
          return (member.name ?? "").toLowerCase().startsWith(memberQuery)
            || (member.profileId ?? "").toLowerCase().startsWith(memberQuery);
        }).slice(0, 24);
        const duplicateNames = new Set<string>();
        const seen = new Set<string>();
        for (const member of members) {
          const name = member.name ?? member.profileId ?? member.id;
          if (seen.has(name)) duplicateNames.add(name);
          seen.add(name);
        }
        return members.map((member) => {
          const name = member.name ?? member.profileId ?? member.id;
          const handle = (member.profileId ?? member.name ?? member.id).replace(/[^a-zA-Z0-9_.-]/g, "");
          return {
            id: `member:${member.id}`,
            label: `@${name}`,
            insert: `@${handle || member.id}`,
            kind: "member",
            description: member.role,
            detail: duplicateNames.has(name) ? (member.profileId ?? member.id) : member.profileId,
            member,
            trailingSpace: true,
          };
        });
      },
    });
    // Transparent-team members are the first @ targets on a Lead conversation:
    // choosing one routes the message through team.members.dispatch instead of
    // adding a normal group mention to the Lead's own prompt.
    this.register(BUILTIN_OWNER, {
      id: "team-members",
      trigger: "@",
      priority: 15,
      provide: (query, context) => {
        const needle = trimTrigger(query.query, "@").trim().toLowerCase();
        const zh = typeof context.locale === "string" && context.locale.toLowerCase().startsWith("zh");
        const seenNames = new Map<string, number>();
        const members = context.teamMembers ?? [];
        for (const member of members) {
          const name = (member.name ?? member.profileId ?? member.id).trim();
          seenNames.set(name, (seenNames.get(name) ?? 0) + 1);
        }
        return members
          .filter((member) => {
            if (member.enabled === false) return false;
            if (!needle) return true;
            const fields = [member.name, member.handle, member.profileId, member.id, member.status]
              .filter((value): value is string => typeof value === "string" && value.length > 0)
              .map((value) => value.toLowerCase());
            return fields.some((value) => value.startsWith(needle) || value.includes(needle));
          })
          .slice(0, 24)
          .map((member) => {
            const name = (member.name ?? member.profileId ?? member.id).trim();
            const duplicate = (seenNames.get(name) ?? 0) > 1;
            const handle = member.handle || name.replace(/[^a-zA-Z0-9_.-]+/g, "-");
            return {
              id: `team-member:${member.teamMemberId ?? member.id}`,
              label: `@${name}`,
              insert: `@${handle}`,
              kind: "member" as const,
              badge: member.status,
              description: duplicate ? handle : undefined,
              detail: duplicate ? handle : member.profileId,
              member,
              data: { teamMemberId: member.teamMemberId, handle },
              trailingSpace: true,
            };
          });
      },
    });
    // Peers sit below the group members (priority -10): inside a Group or Topic
    // the participants the `@` actually routes to must stay on top, while every
    // other conversation is still reachable one scroll down.
    this.register(BUILTIN_OWNER, {
      id: "peers",
      trigger: "@",
      priority: -10,
      provide: (query, context) => {
        if ((context.teamMembers?.length ?? 0) > 0) return [];
        const peers = context.peers ?? [];
        if (!peers.length) return [];
        const zh = typeof context.locale === "string" && context.locale.toLowerCase().startsWith("zh");
        const badges = zh ? PEER_BADGES.zh : PEER_BADGES.en;
        const needle = trimTrigger(query.query, "@").trim().toLowerCase();
        // A peer already present as a member of this Thread would be a second
        // row for the same participant, so members win and the peer is dropped.
        const memberIds = new Set<string>();
        const memberProfiles = new Set<string>();
        for (const member of context.members ?? []) {
          if (member.id) memberIds.add(member.id);
          if (member.profileId) memberProfiles.add(member.profileId);
        }
        const scored: Array<{ peer: CompletionPeer; rank: number; score: number }> = [];
        for (const peer of peers) {
          if (!peer || typeof peer.id !== "string" || !peer.id) continue;
          if (peer.enabled === false) continue;
          // Never offer the conversation being typed in.
          if (context.threadId && peer.id === context.threadId) continue;
          if (memberIds.has(peer.id)) continue;
          if (peer.profileId && memberProfiles.has(peer.profileId)) continue;
          const label = (peer.title ?? peer.handle ?? peer.profileId ?? peer.id).trim();
          let score = 0;
          if (needle) {
            let prefix = false;
            let contains = false;
            for (const field of [label, peer.handle, peer.profileId, peer.id]) {
              if (typeof field !== "string" || !field) continue;
              const lower = field.toLowerCase();
              if (lower.startsWith(needle)) prefix = true;
              else if (lower.includes(needle)) contains = true;
            }
            if (!prefix && !contains) continue;
            score = prefix ? 0 : 1;
          }
          scored.push({ peer, rank: PEER_KIND_RANK[peer.kind] ?? 3, score });
        }
        scored.sort((left, right) => left.score - right.score
          || left.rank - right.rank
          || (left.peer.title ?? "").localeCompare(right.peer.title ?? ""));
        return scored.slice(0, 24).map(({ peer }) => {
          const name = (peer.title ?? peer.handle ?? peer.profileId ?? peer.id).trim();
          return {
            id: `peer:${peer.id}`,
            label: `@${name}`,
            insert: `@${completionPeerHandle(peer)}`,
            kind: "member" as const,
            badge: badges[peer.kind],
            ...(peer.workspace ? { description: peer.workspace } : {}),
            ...(peer.profileId ? { detail: peer.profileId } : {}),
            member: {
              id: peer.id,
              name,
              ...(peer.profileId ? { profileId: peer.profileId } : {}),
              ...(peer.avatar ? { avatar: peer.avatar } : {}),
              driver: peer.driver ?? null,
            },
            trailingSpace: true,
          };
        });
      },
    });
  }

  /** Register a provider. The returned function is safe to call more than once. */
  register(ownerId: string, registration: CompletionProviderRegistration): () => void {
    if (!ownerId || !registration?.id || typeof registration.provide !== "function") {
      return () => {};
    }
    const triggers = triggersOf(registration.trigger);
    if (!triggers.length) return () => {};
    const priority = Number.isFinite(registration.priority) ? registration.priority! : 0;
    const created: Entry[] = [];
    for (const trigger of triggers) {
      const key = `${ownerId}\u0000${registration.id}\u0000${trigger}`;
      this.removeByKey(key);
      const entry: Entry = {
        ownerId,
        providerId: registration.id,
        trigger,
        priority,
        sequence: ++this.sequence,
        registration,
      };
      this.entries.push(entry);
      created.push(entry);
    }
    this.revision.value += 1;
    return () => {
      let removed = false;
      for (const entry of created) {
        const index = this.entries.indexOf(entry);
        if (index === -1) continue;
        this.entries.splice(index, 1);
        removed = true;
      }
      if (removed) this.revision.value += 1;
    };
  }

  unregisterOwner(ownerId: string): void {
    const before = this.entries.length;
    for (let index = this.entries.length - 1; index >= 0; index -= 1) {
      if (this.entries[index]!.ownerId === ownerId) this.entries.splice(index, 1);
    }
    if (this.entries.length !== before) this.revision.value += 1;
  }

  triggers(): CompletionTrigger[] {
    return [...new Set(this.entries.map((entry) => entry.trigger))];
  }

  providers(trigger?: CompletionTrigger): RegisteredCompletion[] {
    return this.entries
      .filter((entry) => trigger === undefined || entry.trigger === trigger)
      .sort((left, right) => right.priority - left.priority || left.sequence - right.sequence)
      .map(({ registration: _registration, ...entry }) => ({ ...entry }));
  }

  /**
   * Run every provider for a trigger. A broken provider contributes nothing and
   * cannot prevent the built-ins or other plugins from answering.
   */
  async complete(
    trigger: CompletionTrigger,
    query: string,
    context: CompletionContext,
    start = 0,
    end = start + query.length,
  ): Promise<CompletionItem[]> {
    const snapshot = this.entries
      .filter((entry) => entry.trigger === trigger)
      .sort((left, right) => right.priority - left.priority || left.sequence - right.sequence);
    if (!snapshot.length) return [];
    const completedQuery: CompletionQuery = { trigger, query, start, end };
    const results = await Promise.all(snapshot.map(async (entry) => {
      try {
        const items = await withProviderTimeout(
          Promise.resolve(entry.registration.provide(completedQuery, context)),
          `completion provider ${entry.ownerId}/${entry.providerId}`,
        );
        return Array.isArray(items) ? items : [];
      } catch (error) {
        console.warn(`completion provider ${entry.ownerId}/${entry.providerId} failed`, error);
        return [];
      }
    }));
    const seen = new Set<string>();
    const merged: CompletionItem[] = [];
    for (let index = 0; index < results.length; index += 1) {
      const provider = snapshot[index]!;
      for (const item of results[index] ?? []) {
        if (!item || typeof item.label !== "string" || typeof item.insert !== "string") continue;
        const key = `${provider.ownerId}:${provider.providerId}:${item.id}:${item.label}:${item.insert}`;
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push({
          ...item,
          kind: item.kind ?? "custom",
          data: { ...item.data, providerId: provider.providerId, ownerId: provider.ownerId },
        });
      }
    }
    return merged;
  }

  private removeByKey(key: string): void {
    const index = this.entries.findIndex((entry) =>
      `${entry.ownerId}\u0000${entry.providerId}\u0000${entry.trigger}` === key);
    if (index !== -1) this.entries.splice(index, 1);
  }
}

/** Fallback for standalone composer mounts (tests, embeds, custom shells). */
export const defaultCompletionRegistry = new CompletionRegistry();

/** Find the trigger token at the caret, if any. */
export function completionQueryAt(
  text: string,
  caret: number,
  triggers: readonly CompletionTrigger[],
): CompletionQuery | null {
  const cursor = Math.max(0, Math.min(caret, text.length));
  const ordered = [...triggers].filter(Boolean).sort((left, right) => right.length - left.length);
  for (const trigger of ordered) {
    const start = text.lastIndexOf(trigger, cursor - 1);
    if (start === -1 || start >= cursor) continue;
    const before = text.slice(0, start);
    if (trigger === "/") {
      // A slash command starts a line or follows real whitespace. `https://`,
      // `src/foo`, `./path` and `//` keep their preceding character and never
      // open the command menu.
      const previous = start > 0 ? before[start - 1] : undefined;
      if (previous !== undefined && !/\s/.test(previous)) continue;
    }
    if (trigger === "@" && start > 0 && !/[\s(]/.test(before[start - 1]!)) continue;
    const query = text.slice(start + trigger.length, cursor);
    if (/[\s\n]/.test(query)) continue;
    // A second slash in the token is a path (`/etc/hosts`), not a command.
    if (trigger === "/" && query.includes("/")) continue;
    return { trigger, query, start, end: cursor };
  }
  return null;
}

/** Replace a completion token and return the next caret position. */
export function applyCompletion(
  text: string,
  query: CompletionQuery,
  item: CompletionItem,
): { text: string; caret: number } {
  const start = Math.max(0, Math.min(query.start, text.length));
  const end = Math.max(start, Math.min(query.end, text.length));
  const wantsSpace = item.trailingSpace
    ?? (item.kind === "member" || item.kind === "custom" || item.hasInput === true);
  const insertion = `${item.insert}${wantsSpace && !/[\s]$/.test(item.insert) ? " " : ""}`;
  return {
    text: text.slice(0, start) + insertion + text.slice(end),
    caret: start + insertion.length,
  };
}
