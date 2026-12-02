import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import type { AppConfig } from "../../../src/config/types";
import { createEmptyState } from "../../../src/state/types";
import type { StateStore } from "../../../src/state/state-store";
import { SessionService } from "../../../src/sessions/session-service";
import { readTransportSessionHistory } from "../../../src/transport/native-session-history";
import { resolveSessionForkNode, sessionForkPromptDigest } from "../../../src/sessions/session-fork-node";
import { AcpSessionStore } from "../../../src/acp/acp-session-store";

class MemoryStateStore implements Pick<StateStore, "save"> {
  async save(): Promise<void> {}
  async saveNow(): Promise<void> {}
}

const PROMPT = "build the thing";

function config(): AppConfig {
  return {
    agents: { omp: { driver: "omp" } },
    workspaces: { home: { cwd: "~" } },
    transport: { type: "acpx-bridge", permissionMode: "approve-all", nonInteractivePermissions: "deny" },
  } as AppConfig;
}

test("a `~` workspace reads the record a fork needs from the native ACP store", async () => {
  const sessionsDir = await mkdtemp(join(homedir(), ".xacpx-fork-cwd-test-"));
  try {
    const sessions = new SessionService(config(), new MemoryStateStore(), createEmptyState());
    await sessions.createSession("at-home", "omp", "home");
    const resolved = (await sessions.getSession("at-home"))!;
    expect(resolved.cwd).toBe(homedir());

    // A record shaped exactly like the Runtime persists one: the store keys on
    // the transport session the daemon actually launched, and the `~` workspace
    // resolved to the physical home path above.
    await new AcpSessionStore(sessionsDir).save({
      sessionKey: resolved.transportSession,
      acpSessionId: "acp-1",
      agent: "omp",
      agentCommand: resolved.agentCommand ?? "omp",
      cwd: resolved.cwd,
      closed: false,
      messages: [
        { role: "user", parts: [{ type: "text", text: PROMPT }] },
        { role: "agent", parts: [{ type: "text", text: "forked reply" }] },
      ],
    });

    const history = await readTransportSessionHistory({
      transportSession: resolved.transportSession,
      cwd: resolved.cwd,
      agentCommand: resolved.agentCommand,
      sessionsDir,
    });
    expect(history.map((message) => message.role)).toEqual(["user", "agent"]);

    // The recorded node digest is what a per-message fork resolves against.
    const node = {
      nodeId: "node-1",
      sessionId: "logical-1",
      sequence: 0,
      promptDigest: sessionForkPromptDigest(PROMPT),
      createdAt: "2026-11-17T00:00:00.000Z",
    };
    expect(resolveSessionForkNode({ history, nodes: [node], nodeId: node.nodeId })).toMatchObject({ ok: true });
  } finally {
    await rm(sessionsDir, { recursive: true, force: true });
  }
});
