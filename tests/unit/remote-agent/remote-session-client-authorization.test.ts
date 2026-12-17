import { expect, test } from "bun:test";
import { MSG, type RemoteExecCallPayload } from "@ganglion/xacpx-relay-protocol";

import { RemoteSessionClient } from "../../../src/remote-agent/remote-session-client";
import type { RemoteSessionTransport } from "../../../src/remote-agent/remote-agent-contract";

test("a RemoteSessionClient without a reverse authorizer denies executor calls by default", async () => {
  let reverse: ((payload: RemoteExecCallPayload) => Promise<unknown>) | undefined;
  const transport: RemoteSessionTransport = {
    async request<T>(type: string): Promise<T> {
      if (type === MSG.remoteSessionOpen) {
        return { sessionId: "session-b", mirrorRoot: process.cwd() } as T;
      }
      return {} as T;
    },
    onEvent: () => () => {},
    onReverseCall: (listener) => {
      reverse = listener;
      return () => {};
    },
  };
  const client = new RemoteSessionClient({ workspaceCwd: process.cwd(), transport });
  try {
    const opened = await client.openSession({ targetInstanceId: "instance-b", agent: "mock" });
    expect(reverse).toBeDefined();
    await expect(reverse!({
      leaseId: opened.leaseId,
      callId: "call-1",
      method: "fs/read_text_file",
      params: { path: "a.txt" },
    })).rejects.toThrow("REMOTE_REVERSE_EXECUTION_DENIED");
  } finally {
    client.dispose();
  }
});
