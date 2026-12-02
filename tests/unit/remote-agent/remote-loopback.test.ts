import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { AcpClient, type AcpRuntimeEvent } from "../../../src/acp/acp-client";
import {
  collectProjectInstructionSnapshot,
  materializeShadowWorkspace,
} from "../../../src/remote-agent/project-snapshot";
import {
  createRemoteExecutorDispatcher,
  createRemoteFsHandler,
  createRemoteTerminalHandler,
} from "../../../src/remote-agent/remote-handlers";
import { createLoopbackTransport, createTaskCredentials } from "../../../src/remote-agent/tunnel-protocol";
import { RemoteWorkspaceExecutor } from "../../../src/remote-agent/workspace-executor";

/**
 * Full reverse-execution loopback over a REAL ACP connection:
 * a real Node mock ACP agent runs on the B-side shadow mirror and drives
 * `fs/*` + `terminal/*` through a real `AcpClient` whose handlers proxy over
 * an in-memory tunnel to the A-side `RemoteWorkspaceExecutor`.
 */

const MOCK_AGENT_SOURCE = String.raw`
import { createInterface } from "node:readline";

function send(message) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
}
function respond(id, result) { send({ id, result }); }
function fail(id, code, message) { send({ id, error: { code, message } }); }
function update(sessionId, value) {
  send({ method: "session/update", params: { sessionId, update: value } });
}

const pending = new Map();
let nextId = 1000;
function agentRequest(method, params) {
  const id = nextId++;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    send({ id, method, params });
  });
}

let nextSession = 1;
async function handle(message) {
  if (!message.method) {
    const resolve = pending.get(message.id);
    if (resolve) {
      pending.delete(message.id);
      resolve(message);
    }
    return;
  }
  const { id, method, params } = message;
  switch (method) {
    case "initialize":
      respond(id, {
        protocolVersion: 1,
        agentCapabilities: { terminal: true, fs: true },
      });
      return;
    case "session/new": {
      const sessionId = "acp-" + nextSession++;
      respond(id, { sessionId });
      return;
    }
    case "session/prompt": {
      const sessionId = params.sessionId;
      const report = {};
      const read = await agentRequest("fs/read_text_file", { sessionId, path: "hello.txt" });
      report.read = read.result ?? { error: read.error?.message };
      const write = await agentRequest("fs/write_text_file", {
        sessionId,
        path: "from-agent.txt",
        content: "agent-was-here",
      });
      report.write = write.result ?? { error: write.error?.message };
      const created = await agentRequest("terminal/create", {
        sessionId,
        command: process.execPath,
        args: ["-e", "process.stdout.write('term-e2e')"],
        outputByteLimit: 1024,
      });
      report.terminalId = created.result?.terminalId ?? null;
      report.createError = created.error?.message ?? null;
      if (created.result?.terminalId) {
        const waited = await agentRequest("terminal/wait_for_exit", {
          sessionId,
          terminalId: created.result.terminalId,
        });
        const output = await agentRequest("terminal/output", {
          sessionId,
          terminalId: created.result.terminalId,
        });
        await agentRequest("terminal/release", {
          sessionId,
          terminalId: created.result.terminalId,
        });
        report.waited = waited.result ?? { error: waited.error?.message };
        report.output = output.result ?? { error: output.error?.message };
      }
      const targets = JSON.parse(process.env.MOCK_TARGETS ?? "[]");
      report.rejections = [];
      for (const target of targets) {
        const attempt = await agentRequest("fs/read_text_file", { sessionId, path: target });
        report.rejections.push(
          attempt.error ? { target, rejected: attempt.error.message } : { target, leaked: attempt.result },
        );
      }
      update(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "REMOTE-REPORT:" + JSON.stringify(report) },
      });
      respond(id, { stopReason: "end_turn" });
      return;
    }
    default:
      if (id !== undefined) fail(id, -32601, "method not found");
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  void handle(JSON.parse(line)).catch((error) => fail(undefined, -32603, String(error)));
});
`;

const clients: AcpClient[] = [];
const executors: RemoteWorkspaceExecutor[] = [];

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
  for (const executor of executors.splice(0)) executor.dispose();
});

async function collectEvents(events: AsyncIterable<AcpRuntimeEvent>): Promise<AcpRuntimeEvent[]> {
  const collected: AcpRuntimeEvent[] = [];
  for await (const event of events) collected.push(event);
  return collected;
}

describe("remote-agent ACP loopback", () => {
  test("agent on the shadow mirror drives A-side files and terminals, escapes fail closed", async () => {
    const base = await mkdtemp(path.join(tmpdir(), "xacpx-remote-e2e-"));
    const workspaceA = path.join(base, "workspaceA");
    const mirrorB = path.join(base, "mirrorB");
    await mkdir(workspaceA, { recursive: true });
    await writeFile(path.join(workspaceA, "AGENTS.md"), "# guide for agents\n", "utf8");
    await writeFile(path.join(workspaceA, "hello.txt"), "hello-from-A\n", "utf8");
    await writeFile(path.join(base, "evil.txt"), "evil-outside\n", "utf8");
    const outside = path.join(base, "outside");
    await mkdir(outside, { recursive: true });
    await writeFile(path.join(outside, "secret.txt"), "top-secret\n", "utf8");
    await symlink(outside, path.join(workspaceA, "link"), process.platform === "win32" ? "junction" : "dir");

    const snapshot = await collectProjectInstructionSnapshot(workspaceA);
    const shadow = await materializeShadowWorkspace(mirrorB, snapshot);
    // The B-side agent binary lives next to the mirror, never inside fs/.
    const agentPath = path.join(mirrorB, "mock-agent.mjs");
    await writeFile(agentPath, MOCK_AGENT_SOURCE, "utf8");

    const executor = new RemoteWorkspaceExecutor({ workspaceCwd: workspaceA });
    executors.push(executor);
    const credentials = createTaskCredentials();
    const dispatcher = createRemoteExecutorDispatcher(executor, { credentials });
    const transport = createLoopbackTransport(dispatcher.dispatch);
    const client = await AcpClient.connect({
      command: process.execPath,
      args: [agentPath],
      cwd: shadow.fsRoot,
      fsHandler: createRemoteFsHandler(transport, { credentials }),
      terminalHandler: createRemoteTerminalHandler(transport, { credentials }),
      agentProcessEnv: {
        MOCK_TARGETS: JSON.stringify([
          "../evil.txt",
          "link/secret.txt",
          path.join(workspaceA, "evil.txt"),
        ]),
      },
    });
    clients.push(client);

    try {
      await client.initialize();
      const session = await client.newSession({ cwd: shadow.fsRoot });
      const turn = client.prompt({ sessionId: session.sessionId, prompt: [{ type: "text", text: "run" }] });
      const events = await collectEvents(turn.events);
      const result = await turn.result;
      expect(result.stopReason).toBe("end_turn");
      const reportText = events
        .filter((event) => event.type === "text_delta")
        .map((event) => (event as { text: string }).text)
        .join("");
      const marker = "REMOTE-REPORT:";
      const markerIndex = reportText.indexOf(marker);
      expect(markerIndex).toBeGreaterThanOrEqual(0);
      const report = JSON.parse(reportText.slice(markerIndex + marker.length)) as {
        read: { content?: string };
        write: unknown;
        waited: { exitCode?: number };
        output: { output?: string };
        terminalId: string;
        createError: null;
        rejections: Array<{ target: string; rejected?: string; leaked?: unknown }>;
      };

      // B read A's real file; B wrote through to A's disk.
      expect(report.read.content).toBe("hello-from-A\n");
      expect(report.write).toEqual({});
      expect(await readFile(path.join(workspaceA, "from-agent.txt"), "utf8")).toBe("agent-was-here");
      // The shadow mirror holds instructions only — no source or write-back copies.
      const shadowEntries = await readdir(shadow.fsRoot);
      expect(shadowEntries.sort()).toEqual(["AGENTS.md"]);

      // The terminal ran on A and returned its exit code plus output.
      expect(typeof report.terminalId).toBe("string");
      expect(report.createError).toBeNull();
      expect(report.waited.exitCode).toBe(0);
      expect(report.output.output).toBe("term-e2e");

      // Traversal, symlink jailbreak, and absolute-A reads all fail closed.
      expect(report.rejections).toHaveLength(3);
      for (const rejection of report.rejections) {
        expect(rejection.rejected).toMatch(/escapes remote workspace|not readable/);
        expect(rejection.leaked).toBeUndefined();
      }
    } finally {
      await client.close().catch(() => {});
      executor.dispose();
      await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });
});
