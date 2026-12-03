import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { StateStore } from "../../../src/state/state-store";
import { createEmptyState, type LogicalSession } from "../../../src/state/types";

test("ordinary-session switch state roundtrips and legacy rows receive defaults", async () => {
  const dir = await mkdtemp(join(tmpdir(), "xacpx-switch-state-"));
  const path = join(dir, "state.json");
  try {
    const state = createEmptyState();
    const session: LogicalSession = {
      alias: "relay:backend",
      agent: "codex",
      workspace: "backend",
      transport_session: "backend:relay:backend",
      logical_session_id: "8b7c8f2d-7f4f-4d8d-9a3e-2f4f8f6f1a2b",
      created_at: new Date().toISOString(),
      last_used_at: new Date().toISOString(),
      pending_switch: {
        target: { agent: "claude", model: "model-b", effort: "high" },
        revision: 3,
        clearEpoch: 2,
        createdAt: new Date().toISOString(),
        reason: "user selection",
      },
      parked_engines: {
        anchor: {
          instanceId: "local", agent: "codex", agentLaunchKey: "codex-launch", cwd: "/tmp/backend",
          agentSessionId: "native-a", transportSession: "old", anchorSeq: 4, parkedAt: new Date().toISOString(),
        },
      },
      clear_epoch: 2,
      switch_revision: 7,
      consumed_switch_revision: 6,
    };
    state.sessions[session.alias] = session;
    const legacy = { ...session, alias: "legacy", logical_session_id: undefined, pending_switch: undefined, parked_engines: undefined, clear_epoch: undefined, switch_revision: undefined, consumed_switch_revision: undefined };
    state.sessions.legacy = legacy as LogicalSession;
    await Bun.write(path, JSON.stringify(state));

    const store = new StateStore(path);
    const loaded = await store.load();
    expect(loaded.sessions["relay:backend"]).toMatchObject({
      pending_switch: session.pending_switch,
      parked_engines: session.parked_engines,
      clear_epoch: 2,
      switch_revision: 7,
      consumed_switch_revision: 6,
    });
    expect(loaded.sessions.legacy?.parked_engines).toEqual({});
    expect(loaded.sessions.legacy?.clear_epoch).toBe(0);
    expect(loaded.sessions.legacy?.switch_revision).toBe(0);
    expect(loaded.sessions.legacy?.consumed_switch_revision).toBeUndefined();

    const reloaded = await new StateStore(path).load();
    expect(reloaded.sessions["relay:backend"]?.pending_switch?.target.model).toBe("model-b");
    expect(JSON.parse(await readFile(path, "utf8")).sessions.legacy.clear_epoch).toBe(0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
