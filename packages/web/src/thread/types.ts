export interface ThreadMentionDraft {
  range: [number, number];
  handle: string;
}

export interface ThreadComposerPayload {
  text: string;
  mentions?: ThreadMentionDraft[];
}

/** A slash command advertised by the kernel `CommandsPlugin`. */
export interface ThreadCommandSummary {
  name: string;
  aliases: string[];
  description: string;
  usage?: string;
}

/** Result of `plugin.commands.exec`; `handled === false` falls back to `turns.send`. */
export interface ThreadCommandResult {
  handled: boolean;
  reply?: string;
}

/** Local command feedback, shown without inventing a server timeline event. */
export interface ThreadCommandNotice {
  id: string;
  text: string;
  createdAt: string;
}
