import { ref } from "vue";
import type { ThreadKind } from "@ganglion/xacpx-relay-protocol";

export interface ThreadKindCapabilities {
  participants: boolean;
  policies: boolean;
  switchTarget: boolean;
  fork: boolean;
  worktree: boolean;
  mentions: boolean;
  roundtable: boolean;
  stopAll: boolean;
  persona: boolean;
  topicDrawer: boolean;
}

export interface ThreadKindAdapter {
  kind: ThreadKind;
  /** The pane title falls back to this when the Thread has none. */
  fallbackTitle: string;
  capabilities: ThreadKindCapabilities;
  composer: {
    placeholder: string;
    showAttachments: boolean;
    showMentions: boolean;
  };
  header: {
    showExecutionMachine: boolean;
    showParticipants: boolean;
    showPersona: boolean;
    showTopicDrawer: boolean;
    showStopAll: boolean;
  };
}

export interface ThreadKindRegistration {
  kind: ThreadKind;
  adapter: Omit<ThreadKindAdapter, "kind">;
  create?: Readonly<{ label: string }> | false;
  priority?: number;
}

const base: ThreadKindCapabilities = {
  participants: false,
  policies: false,
  switchTarget: true,
  fork: true,
  worktree: false,
  mentions: false,
  roundtable: false,
  stopAll: false,
  persona: false,
  topicDrawer: false,
};

/** One table, four thin rows. New presentation differences belong here, never
 *  in a second copy of the pane components. */
export const KIND_ADAPTERS: Record<ThreadKind, ThreadKindAdapter> = {
  session: {
    kind: "session",
    fallbackTitle: "Session",
    capabilities: { ...base },
    composer: { placeholder: "Message the agent…", showAttachments: true, showMentions: false },
    header: { showExecutionMachine: true, showParticipants: false, showPersona: false, showTopicDrawer: false, showStopAll: false },
  },
  direct: {
    kind: "direct",
    fallbackTitle: "Bot",
    // A 1v1 Bot has no routing/collaboration policy: memory, workspace isolation,
    // persona and automations are all owned by BotSettingsDrawer.
    capabilities: { ...base, persona: true, topicDrawer: true },
    composer: { placeholder: "Message this Bot…", showAttachments: true, showMentions: false },
    header: { showExecutionMachine: true, showParticipants: false, showPersona: true, showTopicDrawer: true, showStopAll: false },
  },
  group: {
    kind: "group",
    fallbackTitle: "Group",
    capabilities: { ...base, participants: true, policies: true, mentions: true, roundtable: true, stopAll: true, worktree: true },
    composer: { placeholder: "Message the group…", showAttachments: true, showMentions: true },
    header: { showExecutionMachine: true, showParticipants: true, showPersona: false, showTopicDrawer: false, showStopAll: true },
  },
  topic: {
    kind: "topic",
    fallbackTitle: "Topic",
    capabilities: { ...base, participants: true, policies: true, mentions: true, roundtable: true, stopAll: true, worktree: true, topicDrawer: true },
    composer: { placeholder: "Message the topic…", showAttachments: true, showMentions: true },
    header: { showExecutionMachine: true, showParticipants: true, showPersona: false, showTopicDrawer: true, showStopAll: true },
  },
};

/** Safe presentation for unknown kinds and for a kind whose providers were all
 *  removed. Core Thread operations stay available; optional capability doors
 *  disappear until a provider returns. */
export const GENERIC_THREAD_ADAPTER: ThreadKindAdapter = {
  kind: "session",
  fallbackTitle: "Thread",
  capabilities: { ...base },
  composer: { placeholder: "Message the thread…", showAttachments: true, showMentions: false },
  header: { showExecutionMachine: true, showParticipants: false, showPersona: false, showTopicDrawer: false, showStopAll: false },
};

interface KindEntry {
  ownerId: string;
  registration: ThreadKindRegistration;
  priority: number;
  sequence: number;
  active: boolean;
}

const BUILTIN_OWNER = "builtin";

function adapterWithoutKind(kind: ThreadKind): Omit<ThreadKindAdapter, "kind"> {
  const { kind: _kind, ...adapter } = KIND_ADAPTERS[kind];
  return adapter;
}

/** Reactive registry of built-in and plugin-owned Thread presentation. */
export class KindRegistry {
  readonly revision = ref(0);
  private readonly entries: KindEntry[] = [];
  private sequence = 0;

  constructor() {
    this.register({ kind: "session", adapter: adapterWithoutKind("session"), create: { label: "Session" } }, BUILTIN_OWNER);
    this.register({ kind: "direct", adapter: adapterWithoutKind("direct"), create: { label: "Bot" } }, BUILTIN_OWNER);
    this.register({ kind: "group", adapter: adapterWithoutKind("group"), create: { label: "Group" } }, BUILTIN_OWNER);
    this.register({ kind: "topic", adapter: adapterWithoutKind("topic"), create: false }, BUILTIN_OWNER);
  }

  register(registration: ThreadKindRegistration, ownerId: string): () => void {
    const entry: KindEntry = {
      ownerId,
      registration,
      priority: registration.priority ?? 0,
      sequence: ++this.sequence,
      active: true,
    };
    this.entries.push(entry);
    this.revision.value += 1;
    return () => {
      if (!entry.active) return;
      entry.active = false;
      this.revision.value += 1;
    };
  }

  adapterFor(kind: string | undefined): ThreadKindAdapter {
    void this.revision.value;
    const resolved = kind ?? "session";
    const winner = this.entriesFor(resolved)[0];
    if (winner) return { ...winner.registration.adapter, kind: resolved as ThreadKind };
    return { ...GENERIC_THREAD_ADAPTER, kind: resolved as ThreadKind };
  }

  creatableKinds(): ReadonlyArray<{ kind: ThreadKind; label: string; pluginId: string }> {
    void this.revision.value;
    const result: Array<{ kind: ThreadKind; label: string; pluginId: string }> = [];
    for (const kind of Object.keys(KIND_ADAPTERS) as ThreadKind[]) {
      const decision = this.entriesFor(kind).find((entry) => entry.registration.create !== undefined);
      const create = decision?.registration.create;
      if (!decision || !create) continue;
      result.push({ kind, label: create.label, pluginId: decision.ownerId });
    }
    return result;
  }

  hasCustomProvider(kind: string): boolean {
    void this.revision.value;
    return this.entries.some((entry) => entry.active && entry.ownerId !== BUILTIN_OWNER && entry.registration.kind === kind);
  }

  private entriesFor(kind: string): KindEntry[] {
    return this.entries
      .filter((entry) => entry.active && entry.registration.kind === kind)
      .sort((left, right) =>
        right.priority - left.priority
        || (left.ownerId < right.ownerId ? -1 : left.ownerId > right.ownerId ? 1 : 0)
        || right.sequence - left.sequence);
  }
}

export const defaultKindRegistry = new KindRegistry();

/** Backward-compatible top-level query. Unknown values are always safe. */
export function adapterFor(kind: string | undefined): ThreadKindAdapter {
  return defaultKindRegistry.adapterFor(kind);
}

export function creatableKinds(): ReadonlyArray<{ kind: ThreadKind; label: string; pluginId: string }> {
  return defaultKindRegistry.creatableKinds();
}
