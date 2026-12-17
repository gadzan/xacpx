import { describe, expect, it } from "vitest";
import type { TeamFlowDetail } from "../../thread/team-flow-model";
import {
  addFlowDependency,
  addFlowTask,
  canRedoFlowDraft,
  canUndoFlowDraft,
  cloneFlowDraft,
  commitFlowDraftHistory,
  createFlowDraft,
  createFlowDraftHistory,
  findFlowDraftDependencyCycle,
  flowDraftSaveInput,
  flowDraftTasksInLane,
  moveFlowTaskInLane,
  moveFlowTaskToRole,
  redoFlowDraftHistory,
  removeFlowDependency,
  removeFlowTask,
  setFlowTaskDependencies,
  undoFlowDraftHistory,
  updateFlowTask,
} from "../../thread/team-flow-draft";

function makeFlow(overrides: Partial<TeamFlowDetail> = {}): TeamFlowDetail {
  return {
    flowId: "tflow_editor",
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
      { id: "build", title: "Build", roleId: "dev", dependsOn: ["plan"] },
      { id: "review", title: "Review", roleId: "lead", dependsOn: [] },
      { id: "docs", title: "Docs", roleId: "dev", dependsOn: [] },
    ],
    version: 3,
    createdAt: "2026-12-04T00:00:00.000Z",
    updatedAt: "2026-12-04T00:00:00.000Z",
    lastGoalId: null,
    lastBatchSeq: null,
    ...overrides,
  };
}

describe("flow draft model", () => {
  it("derives an independent draft from the saved flow without mutating it", () => {
    const flow = makeFlow();
    const before = JSON.stringify(flow);
    const draft = createFlowDraft(flow);
    const result = updateFlowTask(draft, "plan", { title: "Plan carefully" });
    expect(result.ok).toBe(true);
    expect(JSON.stringify(flow)).toBe(before);
    expect(flow.tasks[0]!.title).toBe("Plan");
    expect(draft.tasks[0]!.title).toBe("Plan");
    expect(draft.baseVersion).toBe(3);
    expect(result.ok && result.draft.tasks[0]!.title).toBe("Plan carefully");
  });

  it("same-lane reorder changes only display order and keeps task fields untouched", () => {
    const draft = createFlowDraft(makeFlow());
    const before = cloneFlowDraft(draft);
    const result = moveFlowTaskInLane(draft, "plan", 1);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.draft.tasks.map((task) => task.id)).toEqual(["review", "build", "plan", "docs"]);
    expect(flowDraftTasksInLane(result.draft, "lead").map((task) => task.id)).toEqual(["review", "plan"]);
    const sortedBefore = [...before.tasks].sort((a, b) => a.id.localeCompare(b.id));
    const sortedAfter = [...result.draft.tasks].sort((a, b) => a.id.localeCompare(b.id));
    expect(sortedAfter).toEqual(sortedBefore);
    expect(result.draft.tasks.find((task) => task.id === "build")).toEqual(before.tasks.find((task) => task.id === "build"));
    expect(findFlowDraftDependencyCycle(result.draft.tasks)).toBeNull();
  });

  it("cross-lane move changes only roleId and keeps dependencies and order", () => {
    const draft = createFlowDraft(makeFlow());
    const before = cloneFlowDraft(draft);
    const result = moveFlowTaskToRole(draft, "build", "lead");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.draft.tasks.map((task) => task.id)).toEqual(before.tasks.map((task) => task.id));
    const moved = result.draft.tasks.find((task) => task.id === "build")!;
    expect(moved).toEqual({ ...before.tasks.find((task) => task.id === "build"), roleId: "lead" });
    expect(moved.dependsOn).toEqual(["plan"]);
    expect(result.draft.tasks.filter((task) => task.id !== "build"))
      .toEqual(before.tasks.filter((task) => task.id !== "build"));
  });

  it("adds, edits, and deletes steps with domain validation", () => {
    const draft = createFlowDraft(makeFlow({ tasks: [] }));
    const added = addFlowTask(draft, { title: "  Draft spec  ", roleId: "lead" });
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    expect(added.draft.tasks).toEqual([{ id: "task-1", title: "Draft spec", roleId: "lead", dependsOn: [] }]);

    const blank = addFlowTask(added.draft, { title: "   ", roleId: "lead" });
    expect(blank.ok).toBe(false);
    expect(blank.ok ? null : blank.error.code).toBe("blank-title");

    const unknownRole = addFlowTask(added.draft, { title: "Mystery", roleId: "ghost" });
    expect(unknownRole.ok).toBe(false);
    expect(unknownRole.ok ? null : unknownRole.error.code).toBe("unknown-role");

    const renamed = updateFlowTask(added.draft, "task-1", { title: "Draft the spec" });
    expect(renamed.ok).toBe(true);
    expect(renamed.ok && renamed.draft.tasks[0]!.title).toBe("Draft the spec");
    expect(added.draft.tasks[0]!.title).toBe("Draft spec");

    const removed = removeFlowTask(renamed.ok ? renamed.draft : added.draft, "task-1");
    expect(removed.ok && removed.draft.tasks).toEqual([]);
  });

  it("supports multiple prerequisites, removes one without deleting the task, and rejects self/three-node cycles", () => {
    let draft = createFlowDraft(makeFlow({ tasks: [] }));
    for (const id of ["a", "b", "c"]) {
      const added = addFlowTask(draft, { id, title: id.toUpperCase(), roleId: "dev" });
      expect(added.ok).toBe(true);
      if (added.ok) draft = added.draft;
    }
    const bWaitsA = addFlowDependency(draft, "b", "a");
    expect(bWaitsA.ok).toBe(true);
    if (bWaitsA.ok) draft = bWaitsA.draft;
    const cWaitsB = addFlowDependency(draft, "c", "b");
    expect(cWaitsB.ok).toBe(true);
    if (cWaitsB.ok) draft = cWaitsB.draft;
    const multi = addFlowDependency(draft, "c", "a");
    expect(multi.ok).toBe(true);
    if (multi.ok) draft = multi.draft;
    expect(draft.tasks.find((task) => task.id === "c")!.dependsOn).toEqual(["b", "a"]);

    const cycleBefore = JSON.stringify(draft.tasks);
    const cycle = addFlowDependency(draft, "a", "c");
    expect(cycle.ok).toBe(false);
    if (!cycle.ok) {
      expect(cycle.error.code).toBe("dependency-cycle");
      expect(cycle.error.taskId).toBe("a");
      expect(cycle.error.cycle?.[0]).toBe("a");
      expect(cycle.error.cycle?.at(-1)).toBe("a");
      expect(cycle.error.cycle?.length).toBe(4);
      expect(cycle.error.messageKey).toBe("team.flowEditor.error.dependencyCycle");
    }
    expect(JSON.stringify(draft.tasks)).toBe(cycleBefore);

    const self = addFlowDependency(draft, "a", "a");
    expect(self.ok).toBe(false);
    expect(self.ok ? null : self.error.code).toBe("self-dependency");

    const duplicate = addFlowDependency(draft, "c", "b");
    expect(duplicate.ok).toBe(false);
    expect(duplicate.ok ? null : duplicate.error.code).toBe("duplicate-dependency");

    const removedDep = removeFlowDependency(draft, "c", "b");
    expect(removedDep.ok).toBe(true);
    if (removedDep.ok) {
      expect(removedDep.draft.tasks.find((task) => task.id === "c")).toMatchObject({
        id: "c",
        title: "C",
        dependsOn: ["a"],
      });
      expect(removedDep.draft.tasks).toHaveLength(3);
    }

    const direct = setFlowTaskDependencies(draft, "b", []);
    expect(direct.ok && direct.draft.tasks.find((task) => task.id === "b")!.dependsOn).toEqual([]);
  });

  it("removes references to a deleted task from downstream prerequisites", () => {
    const draft = createFlowDraft(makeFlow());
    const result = removeFlowTask(draft, "plan");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.draft.tasks.find((task) => task.id === "build")!.dependsOn).toEqual([]);
    expect(result.draft.tasks.map((task) => task.id)).toEqual(["build", "review", "docs"]);
  });

  it("keeps undo/redo scoped to the draft and clears redo after a new edit", () => {
    const initial = createFlowDraft(makeFlow());
    const first = updateFlowTask(initial, "plan", { title: "Plan v2" });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    let history = commitFlowDraftHistory(createFlowDraftHistory(initial), first.draft);
    expect(history.present.tasks[0]!.title).toBe("Plan v2");
    expect(canUndoFlowDraft(history)).toBe(true);
    expect(canRedoFlowDraft(history)).toBe(false);

    const second = moveFlowTaskToRole(history.present, "plan", "dev");
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    history = commitFlowDraftHistory(history, second.draft);
    expect(history.present.tasks[0]!.roleId).toBe("dev");

    history = undoFlowDraftHistory(history);
    expect(history.present.tasks[0]!.roleId).toBe("lead");
    expect(history.present.tasks[0]!.title).toBe("Plan v2");
    history = undoFlowDraftHistory(history);
    expect(history.present).toEqual(initial);
    expect(canUndoFlowDraft(history)).toBe(false);

    history = redoFlowDraftHistory(history);
    expect(history.present.tasks[0]!.title).toBe("Plan v2");
    expect(history.present.tasks[0]!.roleId).toBe("lead");

    const branch = addFlowTask(history.present, { title: "Extra", roleId: "dev" });
    expect(branch.ok).toBe(true);
    if (!branch.ok) return;
    history = commitFlowDraftHistory(history, branch.draft);
    expect(canRedoFlowDraft(history)).toBe(false);
    expect(history.present.tasks.at(-1)?.title).toBe("Extra");
  });

  it("builds structured save input with expectedVersion for saved flows only", () => {
    const draft = createFlowDraft(makeFlow());
    const saved = flowDraftSaveInput(draft);
    expect(saved).toMatchObject({
      flowId: "tflow_editor",
      name: "Release flow",
      description: "Ship a release",
      workspaceId: "w1",
      expectedVersion: 3,
    });
    expect(saved).not.toHaveProperty("instanceId");
    expect(saved.tasks).toEqual(draft.tasks);
    expect(saved.roles).toEqual(draft.roles);

    const unsaved = flowDraftSaveInput(createFlowDraft(null));
    expect(unsaved).not.toHaveProperty("flowId");
    expect(unsaved).not.toHaveProperty("expectedVersion");
    expect(unsaved.roles).toEqual([]);
    expect(unsaved.tasks).toEqual([]);
    expect(unsaved.workspaceId).toBeNull();
  });
});
