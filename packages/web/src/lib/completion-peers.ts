import type { Thread } from "@ganglion/xacpx-relay-protocol";
import { botDisabled } from "./bot-group-api";
import type { CompletionPeer } from "./completion-registry";

/** Thread kinds a `@` can address: another Bot, a Group, or any other live
 *  conversation on the instance. */
export const COMPLETION_PEER_KINDS = ["direct", "group", "session", "topic"] as const;

/** Threads the `@` menu may offer: never the conversation being typed in,
 *  never an archived one, never a disabled Bot, and never a side-chat session
 *  nested under its parent. Shared by the pane (which adds the avatar and
 *  driver it resolves) and by a standalone composer, so the two cannot drift
 *  apart. */
export function peerThreadsFor(
  threads: readonly Thread[],
  currentThreadId: string,
): Thread[] {
  return threads.filter((thread) => thread.id !== currentThreadId
    && thread.status !== "archived"
    && !(thread.kind === "session" && thread.parentThreadId)
    && !botDisabled(thread));
}

/** The addressable fields of one thread; a surface may decorate the result with
 *  the avatar and driver it already resolves for its own rows. */
export function peerOfThread(thread: Thread): CompletionPeer {
  return {
    id: thread.id,
    kind: thread.kind,
    ...(thread.title ? { title: thread.title } : {}),
    ...(thread.profileId ? { profileId: thread.profileId } : {}),
    ...(thread.workspaceId ? { workspace: thread.workspaceId } : {}),
  };
}
