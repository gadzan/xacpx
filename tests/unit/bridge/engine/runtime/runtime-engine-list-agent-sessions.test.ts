import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AcpSessionStore } from "../../../../../src/acp/acp-session-store";
import { RuntimeEngine } from "../../../../../src/bridge/engine/runtime-engine";
import type { RuntimeWorkerClientDeps } from "../../../../../src/bridge/engine/runtime/runtime-worker-client";

const fakeWorkerClientDeps: RuntimeWorkerClientDeps = {
  platform: "win32",
  probeWindowsIdentity: async (pid) => ({ status: "found", identity: { pid, creationDate: "133500000000000000" } }),
  terminateProcessTree: async (target) => {
    try { process.kill(typeof target === "number" ? target : target.pid, "SIGKILL"); } catch {}
    return { rootOutcome: "killed", outcomes: [] };
  },
};

const sessionInput = {
  agent: "codex",
  cwd: "/repo",
  name: "demo",
  logicalSessionId: "logical-list-1",
};

test("listAgentSessions answers from a warm session of the SAME agent only", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rt-list-sessions-"));
  let engine: RuntimeEngine | undefined;
  try {
    const entry = join(dir, "worker.mjs");
    await writeFile(
      entry,
      [
        "let buffer='';",
        "process.stdin.on('data', (d) => {",
        "  buffer += d.toString();",
        "  let idx;",
        "  while ((idx = buffer.indexOf('\\n')) >= 0) {",
        "    const line = buffer.slice(0, idx); buffer = buffer.slice(idx + 1);",
        "    if (!line) continue;",
        "    try { const msg = JSON.parse(line);",
        "      const result = msg.method === 'ensure'",
        "        ? { ready: true, sessionKey: msg.params.sessionKey }",
        "        : msg.method === 'listSessions'",
        "          ? { sessions: [{ sessionId: 'codex-warm-1', cwd: '/repo', updatedAt: '2026-12-02T00:00:00.000Z' }] }",
        "          : {};",
        "      process.stdout.write(JSON.stringify({ id: msg.id, ok: true, result }) + '\\n');",
        "      if (msg.method === 'shutdown') process.exit(0);",
        "    } catch {}",
        "  }",
        "});",
      ].join("\n"),
    );

    const stateDir = join(dir, "state", "sessions");
    await mkdir(stateDir, { recursive: true });
    const store = new AcpSessionStore(stateDir);
    // A different agent's record in the SAME store must never answer a codex query.
    await store.save({
      sessionKey: "claude-rec",
      acpSessionId: "native-claude",
      agent: "claude",
      agentCommand: ["claude-code-acp"],
      cwd: "/repo",
      closed: false,
    });

    engine = new RuntimeEngine({
      workerClientDeps: fakeWorkerClientDeps,
      workerEntryPath: entry,
      permissionMode: "approve-all",
      stateDir,
      queueDir: join(dir, "queue"),
      fenceDir: join(dir, "fences"),
    });

    // Cold: no warm worker, and no codex record, so the CLI lane keeps serving.
    expect(await engine.listAgentSessions({ ...sessionInput })).toBeUndefined();

    await engine.ensureSession(sessionInput);
    // Warm: the live session's own `session/list` wins.
    expect(await engine.listAgentSessions({ ...sessionInput })).toEqual({
      source: "agent",
      sessions: [{ sessionId: "codex-warm-1", cwd: "/repo", updatedAt: "2026-12-02T00:00:00.000Z" }],
    });

    // A claude query must not be answered by the codex worker; the store has a
    // claude record, so that record answers instead.
    const claude = await engine.listAgentSessions({ ...sessionInput, agent: "claude", name: "other" });
    expect(claude?.sessions.map((session) => session.sessionId)).toEqual(["native-claude"]);

    // Unknown agent: nothing native to list.
    expect(await engine.listAgentSessions({ ...sessionInput, agent: "qoder", name: "third" })).toBeUndefined();
  } finally {
    await engine?.shutdown();
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);
