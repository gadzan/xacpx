import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  IdempotencyCache,
  createLoopbackTransport,
  createTaskCredentials,
  encodeRemoteRequest,
} from "../../../src/remote-agent/tunnel-protocol";
import {
  createRemoteExecutorDispatcher,
  createRemoteFsHandler,
  createRemoteTerminalHandler,
} from "../../../src/remote-agent/remote-handlers";
import { RemoteWorkspaceExecutor } from "../../../src/remote-agent/workspace-executor";

describe("tunnel-protocol", () => {
  test("encodes versioned envelopes with fresh credentials", () => {
    const credentials = createTaskCredentials();
    expect(credentials.taskToken).not.toBe(credentials.leaseId);
    const envelope = encodeRemoteRequest("fs/read_text_file", { path: "a.txt" }, credentials, "call-1");
    expect(envelope).toMatchObject({
      version: 1,
      callId: "call-1",
      taskToken: credentials.taskToken,
      leaseId: credentials.leaseId,
      method: "fs/read_text_file",
    });
  });

  test("idempotency cache evicts the oldest entry when full", () => {
    const cache = new IdempotencyCache(2);
    const response = (callId: string) => ({ version: 1 as const, callId, ok: true as const, result: {} });
    cache.set("a", response("a"));
    cache.set("b", response("b"));
    cache.set("c", response("c"));
    expect(cache.get("a")).toBeUndefined();
    expect(cache.get("c")?.callId).toBe("c");
    expect(cache.size).toBe(2);
  });

  test("dispatcher rejects bad credentials, dedupes callIds, and reports stats", async () => {
    const workspace = await mkdtemp(path.join(tmpdir(), "xacpx-dispatch-"));
    const executor = new RemoteWorkspaceExecutor({ workspaceCwd: workspace });
    const credentials = createTaskCredentials();
    const dispatcher = createRemoteExecutorDispatcher(executor, { credentials });
    const transport = createLoopbackTransport(dispatcher.dispatch);
    try {
      await writeFile(path.join(workspace, "note.txt"), "dispatched\n", "utf8");
      const fs = createRemoteFsHandler(transport, { credentials });
      const first = await fs.readTextFile!({ sessionId: "s", path: "note.txt" });
      expect(first.content).toBe("dispatched\n");

      // Wrong token fails closed without touching the executor.
      const badTransport = createLoopbackTransport(dispatcher.dispatch);
      const badFs = createRemoteFsHandler(badTransport, {
        credentials: { ...credentials, taskToken: "wrong" },
      });
      let rejected: Error | undefined;
      try {
        await badFs.readTextFile!({ sessionId: "s", path: "note.txt" });
      } catch (error) {
        rejected = error instanceof Error ? error : new Error(String(error));
      }
      expect(rejected?.message).toMatch(/credentials rejected/);

      // Same callId twice executes once and replays the cached response.
      const envelope = encodeRemoteRequest("fs/read_text_file", { path: "note.txt" }, credentials, "dup-1");
      const once = await dispatcher.dispatch(envelope);
      const twice = await dispatcher.dispatch(envelope);
      expect(once).toEqual(twice);
      expect(dispatcher.stats()).toMatchObject({ executed: 2, deduplicated: 1, rejected: 1 });

      // Unknown methods and malformed envelopes fail without throwing.
      const unknown = await dispatcher.dispatch(
        encodeRemoteRequest("nope/method" as never, {}, credentials),
      );
      expect(unknown.ok).toBe(false);
      const malformed = await dispatcher.dispatch({} as never);
      expect(malformed.ok).toBe(false);

      // Terminal handlers proxy every lifecycle call.
      const terminals = createRemoteTerminalHandler(transport, { credentials });
      const created = await terminals.createTerminal!({
        sessionId: "s",
        command: process.execPath,
        args: ["-e", "process.stdout.write('proxy-ok')"],
      });
      const waited = await terminals.waitForTerminalExit!({ sessionId: "s", terminalId: created.terminalId });
      expect(waited.exitCode).toBe(0);
      const output = await terminals.terminalOutput!({ sessionId: "s", terminalId: created.terminalId });
      expect(output.output).toBe("proxy-ok");
      expect(await terminals.killTerminal!({ sessionId: "s", terminalId: created.terminalId })).toEqual({});
      expect(await terminals.releaseTerminal!({ sessionId: "s", terminalId: created.terminalId })).toEqual({});
    } finally {
      executor.dispose();
      await rm(workspace, { recursive: true, force: true });
    }
  });
});
