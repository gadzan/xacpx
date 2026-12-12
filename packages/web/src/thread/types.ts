import type { ManagedAttachment } from "../lib/attachments";

export interface ThreadMentionDraft {
  range: [number, number];
  handle: string;
}

export interface ThreadComposerPayload {
  text: string;
  mentions?: ThreadMentionDraft[];
  attachments?: ManagedAttachment[];
}

/** A slash command advertised by the kernel `CommandsPlugin`. */
export interface ThreadCommandSummary {
  name: string;
  aliases: string[];
  description: string;
  /** Positive evidence from a newer kernel that this row can report which
   *  implementation is currently effective. Absent on older daemons. */
  executor?: "official" | "instance";
  /** Owning plugin id on plugin-contributed rows (kernel `sourcePluginId`
   *  contract); absent on built-in and older-daemon rows. Display only —
   *  never an execution or permission signal. */
  sourcePluginId?: string;
  usage?: string;
  /** Agent-advertised commands may require a parameter after the name. */
  hasInput?: boolean;
  /** `/` entries are either a static command or an Agent skill. */
  kind?: "command" | "skill";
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
