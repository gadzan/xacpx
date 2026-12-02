import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { createXacpxRuntimeAdapter, type XacpxRuntimeSessionHandle } from "../../../../../src/bridge/engine/runtime/runtime-adapter";
import { AcpSessionStore } from "../../../../../src/acp/acp-session-store";
import { MOCK_ACP_AGENT } from "../../../../helpers/acpx-cli-spawn";
import { rmTemp } from "../../../../helpers/rm-temp";

const MOCK_AGENT = MOCK_ACP_AGENT;

test("Runtime close preserves or discards persistent state and releases the agent process", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "close-parity-rt-"));
  const store = new AcpSessionStore(stateDir);
  const pids: number[] = [];
  const handles: XacpxRuntimeSessionHandle[] = [];
  const adapter = createXacpxRuntimeAdapter({
    stateDir,
    agentOverrides: { mock: [process.execPath, MOCK_AGENT] },
    permissionMode: "approve-all",
    processLifecycle: {
      onSpawned: (started) => {
        pids.push(started.pid);
      },
    },
  });

  try {
    for (const sessionKey of ["close-keep", "close-discard"]) {
      const handle = await adapter.ensure({ sessionKey, agent: "mock", cwd: stateDir });
      handles.push(handle);
      const turn = adapter.startTurn({ handle, text: "hello world" });
      await turn.promptStarted;
      for await (const _event of turn.events) {
        /* drain */
      }
      expect((await turn.result).status).toBe("completed");
      expect(pids[sessionKey === "close-keep" ? 0 : 1]).toBeGreaterThan(0);
      expect(await store.load(sessionKey)).toMatchObject({ sessionKey, closed: false });
    }

    // Ordinary close releases the child but keeps a resumable record.
    const [keep, discard] = handles;
    await adapter.close(keep!);
    expect(await store.load("close-keep")).toMatchObject({
      sessionKey: "close-keep",
      closed: true,
    });
    expect((await store.list()).map((record) => record.sessionKey)).toContain("close-keep");
    expect(() => process.kill(pids[0]!, 0)).toThrow();
    await expect(adapter.getStatus(keep!)).rejects.toThrow("ACP session not found: close-keep");
    expect(() => adapter.startTurn({ handle: keep!, text: "after close" })).toThrow(
      "ACP session not found: close-keep",
    );

    // Explicit discard removes the record as well as releasing the child.
    await adapter.close(discard!, { discardPersistentState: true });
    expect(await store.load("close-discard")).toBeUndefined();
    expect((await store.list()).map((record) => record.sessionKey)).not.toContain("close-discard");
    expect(() => process.kill(pids[1]!, 0)).toThrow();
  } finally {
    for (const handle of handles) {
      await adapter.close(handle, { discardPersistentState: true }).catch(() => {});
    }
    await rmTemp(stateDir);
  }
}, 30_000);
