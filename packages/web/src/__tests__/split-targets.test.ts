import { beforeEach, describe, expect, it } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { useDirectBotsStore } from "../stores/direct-bots";
import { useFilesStore } from "../stores/files";
import { useInstancesStore } from "../stores/instances";
import { splitBotDriver, splitTargetBranch, splitTargetDriver, splitTargetName, splitTargetSub } from "../lib/split-targets";

function seed(): void {
  const instances = useInstancesStore();
  instances.instances = [
    {
      id: "i1",
      name: "pc",
      online: true,
      lastSeenAt: null,
      sessions: [
        { alias: "backend", displayName: "Backend", agent: "codex", workspace: "gaia", driver: "codex" },
        { alias: "plain", agent: "claude", workspace: "gaia" },
      ],
      agents: [{ name: "codex", driver: "codex" }, { name: "claude", driver: "claude" }],
      workspaces: [{ name: "gaia", cwd: "/gaia" }],
      agentCatalog: [],
    } as never,
  ];
  const directBots = useDirectBotsStore();
  directBots.botsByInstance["i1"] = [
    { id: "b1", name: "Bee", agent: "claude", workspace: "gaia", enabled: true, updatedAt: "now" },
  ];
}

beforeEach(() => {
  setActivePinia(createPinia());
  localStorage.clear();
});

describe("split target labels", () => {
  it("names a session by its display name, falling back to the alias", () => {
    seed();
    expect(splitTargetName({ kind: "session", instanceId: "i1", sessionAlias: "backend" })).toBe("Backend");
    expect(splitTargetName({ kind: "session", instanceId: "i1", sessionAlias: "plain" })).toBe("plain");
    // A pane whose session vanished still names itself by alias.
    expect(splitTargetName({ kind: "session", instanceId: "i1", sessionAlias: "gone" })).toBe("gone");
  });

  it("names a Bot by its name, falling back to the id", () => {
    seed();
    expect(splitTargetName({ kind: "bot", instanceId: "i1", botId: "b1" })).toBe("Bee");
    expect(splitTargetName({ kind: "bot", instanceId: "i1", botId: "b9" })).toBe("b9");
  });

  it("describes a session as instance · agent and a Bot as its instance", () => {
    seed();
    expect(splitTargetSub({ kind: "session", instanceId: "i1", sessionAlias: "backend" })).toBe("pc · codex");
    expect(splitTargetSub({ kind: "bot", instanceId: "i1", botId: "b1" })).toBe("pc");
    // Unknown instance: the id stands in for the name rather than rendering blank.
    expect(splitTargetSub({ kind: "session", instanceId: "i9", sessionAlias: "x" })).toBe("i9");
  });

  it("resolves the driver from the session row, then the agent catalogue", () => {
    seed();
    const instances = useInstancesStore();
    expect(splitTargetDriver({ kind: "session", instanceId: "i1", sessionAlias: "backend" })).toBe("codex");
    // No driver on the row: the instance's agent catalogue answers.
    expect(splitTargetDriver({ kind: "session", instanceId: "i1", sessionAlias: "plain" })).toBe("claude");
    expect(splitTargetDriver({ kind: "bot", instanceId: "i1", botId: "b1" })).toBeUndefined();
    expect(splitBotDriver({ kind: "bot", instanceId: "i1", botId: "b1" }, "claude")).toBe("claude");
    expect(splitBotDriver({ kind: "bot", instanceId: "i1", botId: "b1" }, null)).toBeUndefined();
    instances.instances = [];
    expect(splitTargetDriver({ kind: "session", instanceId: "i1", sessionAlias: "backend" })).toBeUndefined();
  });

  it("never resolves a remote split target driver from the owner catalogue", () => {
    seed();
    const instances = useInstancesStore();
    instances.byId("i1")!.agents.push({ name: "shared", driver: "omp" });
    instances.byId("i1")!.sessions.push({
      alias: "remote", agent: "shared", workspace: "gaia", transportSession: "t2", running: true, archived: false,
      executionInstanceId: "i2", effectiveTarget: { instanceId: "i2", agent: "shared" },
    });
    expect(splitTargetDriver({ kind: "session", instanceId: "i1", sessionAlias: "remote" })).toBeUndefined();
    expect(splitBotDriver({ kind: "bot", instanceId: "i1", botId: "b1" }, "shared", "i2")).toBeUndefined();
  });

  it("reads a page branch from that session's own workspace", () => {
    seed();
    const files = useFilesStore();
    files.gitSummaryByKey = { ["i1\0gaia"]: { branch: "feat/split" } as never };
    expect(splitTargetBranch({ kind: "session", instanceId: "i1", sessionAlias: "backend" })).toBe("feat/split");
    // A Bot has no workspace summary; no other column's branch may leak in.
    expect(splitTargetBranch({ kind: "bot", instanceId: "i1", botId: "b1" })).toBeNull();
    files.gitSummaryByKey = { ["i1\0other"]: { branch: "feat/other" } as never };
    expect(splitTargetBranch({ kind: "session", instanceId: "i1", sessionAlias: "other-ws" })).toBeNull();
  });
});
