import { describe, expect, it } from "vitest";
import {
  flowDraftContentSignature,
  flowDraftMatchesDetail,
  flowEditorDraftStorageKey,
  normalizeFlowDraft,
  parseFlowDraftSnapshot,
  serializeFlowDraftSnapshot,
} from "../../thread/team-flow-editor-host";
import { createFlowDraft } from "../../thread/team-flow-draft";
import type { TeamFlowDetail } from "../../thread/team-flow-model";

function makeDetail(overrides: Partial<TeamFlowDetail> = {}): TeamFlowDetail {
  return {
    flowId: "f1",
    instanceId: "i1",
    name: "Release flow",
    description: "Ship a release",
    executionWorkspaceId: "w1",
    roles: [
      { key: "lead", title: "Lead", responsibility: "Plan and review" },
      { key: "dev", title: "Developer", responsibility: "Build the slice" },
    ],
    tasks: [
      { id: "plan", title: "Plan", roleId: "lead", dependsOn: [] },
      { id: "ship", title: "Ship", roleId: "dev", dependsOn: ["plan"] },
    ],
    version: 3,
    createdAt: "2026-12-04T00:00:00.000Z",
    updatedAt: "2026-12-04T01:00:00.000Z",
    lastGoalId: null,
    lastBatchSeq: null,
    ...overrides,
  };
}

describe("team flow editor host storage", () => {
  it("keys drafts by account, scope and flow identity", () => {
    const base = flowEditorDraftStorageKey("alice", "i1:t1", "f1");
    expect(base).toBe("xacpx.teamFlowDraft.v1.alice.i1%3At1.f1");
    expect(flowEditorDraftStorageKey("bob", "i1:t1", "f1")).not.toBe(base);
    expect(flowEditorDraftStorageKey("alice", "i1:t2", "f1")).not.toBe(base);
    expect(flowEditorDraftStorageKey("alice", "i1:t1", "f2")).not.toBe(base);
    expect(flowEditorDraftStorageKey("", "i1:t1", "f1")).toBeNull();
    expect(flowEditorDraftStorageKey("alice", "", "f1")).toBeNull();
    expect(flowEditorDraftStorageKey("alice", "i1:t1", "")).toBeNull();
  });

  it("round-trips a valid draft and rejects corrupt or wrong-identity snapshots", () => {
    const detail = makeDetail();
    const draft = createFlowDraft(detail);
    draft.tasks[0]!.title = "Plan carefully";
    const raw = serializeFlowDraftSnapshot(draft);
    expect(parseFlowDraftSnapshot(raw, "f1")).toEqual(draft);
    expect(parseFlowDraftSnapshot(raw, "f2")).toBeNull();
    expect(parseFlowDraftSnapshot(null, "f1")).toBeNull();
    expect(parseFlowDraftSnapshot("{not json", "f1")).toBeNull();

    const badVersion = JSON.parse(raw) as Record<string, unknown>;
    badVersion.version = 99;
    expect(parseFlowDraftSnapshot(JSON.stringify(badVersion), "f1")).toBeNull();

    const badBase = JSON.parse(raw) as { draft: Record<string, unknown> };
    badBase.draft.baseVersion = 0;
    expect(parseFlowDraftSnapshot(JSON.stringify(badBase), "f1")).toBeNull();

    const duplicateTask = JSON.parse(raw) as { draft: { tasks: Array<Record<string, unknown>> } };
    duplicateTask.draft.tasks.push({ ...duplicateTask.draft.tasks[0]! });
    expect(parseFlowDraftSnapshot(JSON.stringify(duplicateTask), "f1")).toBeNull();

    const unknownRole = JSON.parse(raw) as { draft: { tasks: Array<Record<string, unknown>> } };
    unknownRole.draft.tasks[0]!.roleId = "ghost";
    expect(parseFlowDraftSnapshot(JSON.stringify(unknownRole), "f1")).toBeNull();

    const danglingDependency = JSON.parse(raw) as { draft: { tasks: Array<Record<string, unknown>> } };
    danglingDependency.draft.tasks[1]!.dependsOn = ["missing"];
    expect(parseFlowDraftSnapshot(JSON.stringify(danglingDependency), "f1")).toBeNull();

    const cyclic = JSON.parse(raw) as { draft: { tasks: Array<Record<string, unknown>> } };
    cyclic.draft.tasks[0]!.dependsOn = ["ship"];
    expect(parseFlowDraftSnapshot(JSON.stringify(cyclic), "f1")).toBeNull();

    expect(normalizeFlowDraft({
      ...createFlowDraft(detail),
      tasks: [{ id: "bad id!", title: "Plan", roleId: "lead", dependsOn: [] }],
    }, "f1")).toBeNull();
  });

  it("compares editable content but ignores the bookkeeping baseVersion", () => {
    const detail = makeDetail({ version: 4 });
    const draft = createFlowDraft(detail);
    draft.baseVersion = 2;
    expect(flowDraftMatchesDetail(draft, detail)).toBe(true);
    expect(flowDraftContentSignature(draft)).toContain("Release flow");

    draft.tasks[0]!.title = "Plan v2";
    expect(flowDraftMatchesDetail(draft, detail)).toBe(false);
    expect(flowDraftMatchesDetail(draft, { ...detail, flowId: "f2" })).toBe(false);
    expect(flowDraftMatchesDetail(draft, null)).toBe(false);
  });
});
