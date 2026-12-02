import { resolve } from "node:path";

import { AcpSessionStore, defaultAcpStateDir } from "../acp/acp-session-store";
import type { ResolvedSession } from "./types";

export type SessionAgentCommandResolver = (session: ResolvedSession) => Promise<string | undefined>;

/**
 * Resolve the agent command a logical session was last launched with, from the
 * xacpx-owned ACP session store.
 *
 * A record matches when its key equals the session's transport session and its
 * cwd resolves to the session's cwd. When several matching records disagree on
 * the command the answer is ambiguous, so this returns undefined rather than
 * guessing: a wrong command would launch a different agent for the session.
 */
export async function resolveSessionAgentCommandFromRecord(
  session: ResolvedSession,
  stateDir = defaultAcpStateDir(),
): Promise<string | undefined> {
  const records = await new AcpSessionStore(stateDir).list();
  const targetCwd = resolve(session.cwd);
  const commands = records
    .filter((record) => record.sessionKey === session.transportSession && resolve(record.cwd) === targetCwd)
    .map((record) => (Array.isArray(record.agentCommand) ? record.agentCommand.join(" ") : record.agentCommand).trim())
    .filter((command) => command.length > 0);

  if (commands.length === 0) return undefined;
  const first = commands[0]!;
  return commands.every((command) => command === first) ? first : undefined;
}
