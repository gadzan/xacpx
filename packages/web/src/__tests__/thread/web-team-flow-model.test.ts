import { describe, expect, it } from "vitest";
import {
  flowStatusTone,
  layoutTeamFlow,
  normalizeFlowDetail,
  normalizeFlowList,
  type FlowBoardRole,
  type FlowBoardTask,
} from "../../thread/team-flow-model";

const roles: FlowBoardRole[] = [
  { key: "lead", title: "Lead", responsibility: "Plan and review" },
  { key: "dev", title: "Developer" },
];

function task(id: string, dependsOn: string[] = [], status?: string): FlowBoardTask {
  return { id, title: id.toUpperCase(), roleId: "dev", dependsOn, ...(status ? { status } : {}) };
}

describe("team flow DAG layout", () => {
  it("sorts a diamond into longest-path layers and keeps incoming order", () => {
    const board = layoutTeamFlow([
      task("spec"),
      task("api", ["spec"]),
      task("ui", ["spec"]),
      task("verify", ["api", "ui"]),
    ], roles);
    const layer = new Map(board.nodes.map((node) => [node.id, node.layer]));
    expect(layer.get("spec")).toBe(0);
    expect(layer.get("api")).toBe(1);
    expect(layer.get("ui")).toBe(1);
    expect(layer.get("verify")).toBe(2);
    expect(board.layerCount).toBe(3);
    expect(board.nodes.map((node) => node.id)).toEqual(["spec", "api", "ui", "verify"]);
    expect(board.edges).toHaveLength(4);
  });

  it("keeps the longest chain when a layer has one deep and one shallow parent", () => {
    const board = layoutTeamFlow([
      task("a"),
      task("b", ["a"]),
      task("c", ["b"]),
      task("d", ["a", "c"]),
    ], roles);
    const layer = new Map(board.nodes.map((node) => [node.id, node.layer]));
    expect(layer.get("c")).toBe(2);
    expect(layer.get("d")).toBe(3);
  });

  it("survives cycles, unknown dependencies and duplicate ids without hanging", () => {
    const board = layoutTeamFlow([
      task("a", ["b"]),
      task("b", ["a"]),
      task("ghost", ["missing"]),
      task("a", ["c"]),
      task("self", ["self"]),
    ], roles);
    expect(board.nodes.map((node) => node.id).sort()).toEqual(["a", "b", "ghost", "self"]);
    expect(board.edges.map((edge) => `${edge.from}->${edge.to}`).sort()).toEqual(["a->b", "b->a"]);
    expect(board.nodes.every((node) => Number.isFinite(node.x) && Number.isFinite(node.y))).toBe(true);
  });

  it("draws every edge as a smooth cubic curve between node anchors", () => {
    const board = layoutTeamFlow([task("a"), task("b", ["a"])], roles);
    const edge = board.edges[0]!;
    const [source, target] = board.nodes;
    expect(edge.d).toMatch(/^M .* C .*$/);
    expect(edge.d).toBe(
      `M ${source!.x + source!.width} ${source!.y + source!.height / 2} C `
      + `${source!.x + source!.width + 24} ${source!.y + source!.height / 2}, `
      + `${target!.x - 24} ${target!.y + target!.height / 2}, ${target!.x} ${target!.y + target!.height / 2}`,
    );
    expect(edge.tone).toBe("planned");
  });

  it("gives each node its role title and responsibility, and tints edges by target status", () => {
    const board = layoutTeamFlow([
      { id: "spec", title: "Spec", roleId: "lead", dependsOn: [] },
      { id: "ship", title: "Ship", roleId: "dev", dependsOn: ["spec"], status: "failed" },
      { id: "lost", title: "Lost", roleId: "nobody", dependsOn: [] },
    ], roles);
    const spec = board.nodes.find((node) => node.id === "spec")!;
    expect(spec.roleTitle).toBe("Lead");
    expect(spec.roleResponsibility).toBe("Plan and review");
    expect(board.nodes.find((node) => node.id === "lost")!.roleTitle).toBe("nobody");
    expect(board.edges[0]!.tone).toBe("failed");
  });

  it("fits a stacked compact board inside its width and grows downwards instead", () => {
    const chain = Array.from({ length: 8 }, (_, index) => task(`t${index}`, index ? [`t${index - 1}`] : []));
    const board = layoutTeamFlow(chain, roles, { compact: true, maxWidth: 290 });
    expect(board.width).toBeLessThanOrEqual(290);
    expect(board.height).toBeGreaterThan(8 * 60);
    const xs = new Set(board.nodes.map((node) => node.x));
    expect(xs.size).toBe(8);
    for (const node of board.nodes) {
      expect(node.x + node.width).toBeLessThanOrEqual(290);
    }
  });

  it("maps kernel statuses onto the five board tones", () => {
    expect(flowStatusTone(undefined)).toBe("planned");
    expect(flowStatusTone("dispatching")).toBe("running");
    expect(flowStatusTone("completed")).toBe("succeeded");
    expect(flowStatusTone("cancelled")).toBe("failed");
    expect(flowStatusTone("blocked")).toBe("blocked");
    expect(flowStatusTone("weird")).toBe("planned");
  });
});

describe("team flow RPC normalization", () => {
  it("reads the flow list defensively", () => {
    expect(normalizeFlowList(undefined)).toEqual([]);
    expect(normalizeFlowList([{ noId: true }, "junk"] as never)).toEqual([]);
    expect(normalizeFlowList([{
      flowId: "tflow_1",
      name: "Release",
      description: "Ship it",
      roleCount: 2,
      taskCount: 3,
      version: 1,
      updatedAt: "2026-12-04T00:00:00.000Z",
      lastRunAt: null,
      lastRunStatus: "completed",
    }])).toEqual([{
      flowId: "tflow_1",
      name: "Release",
      description: "Ship it",
      roleCount: 2,
      taskCount: 3,
      version: 1,
      updatedAt: "2026-12-04T00:00:00.000Z",
      lastRunAt: null,
      lastRunStatus: "completed",
    }]);
  });

  it("keeps a flow detail's roles and tasks while dropping unusable entries", () => {
    const detail = normalizeFlowDetail({
      flowId: "tflow_2",
      name: "Release",
      description: "",
      executionWorkspaceId: null,
      roles: [{ key: "lead", title: "Lead", responsibility: "Review" }, { title: "no key" }],
      tasks: [
        { id: "a", title: "A", roleId: "lead", dependsOn: [] },
        { title: "no id" },
      ],
      version: 2,
      createdAt: "2026-12-04T00:00:00.000Z",
      updatedAt: "2026-12-04T00:00:00.000Z",
      lastGoalId: null,
      lastBatchSeq: 2,
    });
    expect(detail?.roles).toEqual([{ key: "lead", title: "Lead", responsibility: "Review" }]);
    expect(detail?.tasks).toEqual([{ id: "a", title: "A", roleId: "lead", dependsOn: [] }]);
    expect(detail?.lastBatchSeq).toBe(2);
    expect(detail?.executionWorkspaceId).toBeNull();
    expect(normalizeFlowDetail({})).toBeNull();
  });
});
