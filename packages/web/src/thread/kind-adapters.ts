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
    fallbackTitle: "Direct",
    capabilities: { ...base, persona: true, topicDrawer: true },
    composer: { placeholder: "Message this bot…", showAttachments: true, showMentions: false },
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

export function adapterFor(kind: ThreadKind | undefined): ThreadKindAdapter {
  return KIND_ADAPTERS[kind ?? "session"];
}
