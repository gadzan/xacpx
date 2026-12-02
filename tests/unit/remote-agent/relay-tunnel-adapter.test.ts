import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  RemoteEventOrderer,
  createRelayExecutorDispatcher,
  createRelayReverseTransport,
  decodeRemoteSessionEvent,
  encodeRemoteSessionEvent,
} from "../../../src/remote-agent/relay-tunnel-adapter";
import { RemoteWorkspaceExecutor } from "../../../src/remote-agent/workspace-executor";
import { createTaskCredentials, encodeRemoteRequest } from "../../../src/remote-agent/tunnel-protocol";

describe("relay tunnel adapter", () => {
  test("projects out-of-order events by seq, ignores duplicates, and preserves machine tool identity", () => {
    const orderer = new RemoteEventOrderer();
    const seen: number[] = [];
    const frame = (seq: number, text: string) => encodeRemoteSessionEvent("lease", "run", seq, { type: "text_delta", text });
    orderer.project(frame(0, "zero"), (event) => seen.push(event.seq));
    orderer.project(frame(2, "two"), (event) => seen.push(event.seq));
    orderer.project(frame(1, "one"), (event) => seen.push(event.seq));
    orderer.project(frame(0, "duplicate"), (event) => seen.push(event.seq));
    expect(seen).toEqual([0, 1, 2]);
    orderer.project(frame(1, "duplicate"), (event) => seen.push(event.seq));
    expect(seen).toEqual([0, 1, 2]);

    const tool = encodeRemoteSessionEvent("lease", "run", 3, {
      type: "tool_call", text: "Read", toolCallId: "t", status: "completed",
      rawInput: { _toolName: "Read", path: "a.txt" }, rawOutput: { content: "x" },
    });
    expect(decodeRemoteSessionEvent(tool).event).toMatchObject({ type: "tool_call", machineToolName: "Read", rawInput: { path: "a.txt" } });
  });

  test("reverse transport rejects a foreign lease and maps structured hub errors", async () => {
    const credentials = createTaskCredentials();
    const envelope = encodeRemoteRequest("fs/read_text_file", { path: "a.txt" }, credentials, "call-1");
    const denied = await createRelayReverseTransport({
      leaseId: "other",
      sendCall: async () => ({ ok: true }),
    }).send(envelope);
    expect(denied).toMatchObject({ ok: false, error: { code: -32602 } });

    const mapped = await createRelayReverseTransport({
      leaseId: credentials.leaseId,
      sendCall: async () => ({ error: { code: "DELIVERY_DENIED", message: "no route" } }),
    }).send(envelope);
    expect(mapped).toMatchObject({ ok: false, callId: "call-1", error: { message: "DELIVERY_DENIED: no route" } });
  });

  test("A-side dispatcher deduplicates callId and rejects inactive leases", async () => {
    const workspace = await mkdtemp(path.join(tmpdir(), "xacpx-relay-adapter-"));
    const credentials = createTaskCredentials();
    try {
      await writeFile(path.join(workspace, "a.txt"), "content", "utf8");
      const executor = new RemoteWorkspaceExecutor({ workspaceCwd: workspace });
      const dispatcher = createRelayExecutorDispatcher(executor, credentials, (leaseId) => leaseId === credentials.leaseId);
      const envelope = encodeRemoteRequest("fs/read_text_file", { path: "a.txt" }, credentials, "same-call");
      const first = await dispatcher.dispatch(envelope);
      const second = await dispatcher.dispatch(envelope);
      expect(first).toEqual(second);
      expect(dispatcher.stats()).toMatchObject({ executed: 1, deduplicated: 1 });
      const inactive = createRelayExecutorDispatcher(executor, credentials, () => false);
      expect((await inactive.dispatch(envelope)).ok).toBe(false);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});
