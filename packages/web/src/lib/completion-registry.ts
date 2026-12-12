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

function commandMatches(command: CompletionCommand, query: string): boolean {
  const needle = query.toLowerCase();
  return command.name.toLowerCase().startsWith(needle)
    || (command.aliases ?? []).some((alias) => alias.toLowerCase().startsWith(needle));
}

function trimTrigger(value: string, trigger: CompletionTrigger): string {
  return value.startsWith(trigger) ? value.slice(trigger.length) : value;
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
          .filter((command) => commandMatches(command, commandQuery))
          .slice(0, 24)
          .map((command) => ({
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
    if (trigger === "/" && /\S/.test(before.slice(before.lastIndexOf("\n") + 1))) continue;
    if (trigger === "@" && start > 0 && !/[\s(]/.test(before[start - 1]!)) continue;
    const query = text.slice(start + trigger.length, cursor);
    if (/[\s\n]/.test(query)) continue;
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
