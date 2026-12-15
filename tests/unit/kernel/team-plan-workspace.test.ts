import { expect, test } from "bun:test";

import { resolveTeamPlanWorkspace } from "../../../src/kernel/team-plan-host";

function usable(...workspaceIds: string[]): (workspaceId: string) => boolean {
  const allowed = new Set(workspaceIds);
  return (workspaceId) => allowed.has(workspaceId);
}

test("ordinary team conversations keep the current authorized project even with a saved selection", () => {
  expect(resolveTeamPlanWorkspace({
    threadKind: "group",
    currentWorkspaceId: "current",
    teamWorkspaceId: "other",
    canUseWorkspace: usable("current", "other"),
  })).toEqual({ available: true, workspaceId: "current", source: "current" });
});

test("a private Bot without a selection reports that a project is required", () => {
  expect(resolveTeamPlanWorkspace({
    threadKind: "direct",
    currentWorkspaceId: "private",
    teamWorkspaceId: undefined,
    canUseWorkspace: usable("public"),
  })).toEqual({ available: false, reason: "project-required" });
});

test("a private Bot may use exactly its saved public project", () => {
  expect(resolveTeamPlanWorkspace({
    threadKind: "direct",
    currentWorkspaceId: "private",
    teamWorkspaceId: "public",
    canUseWorkspace: usable("public"),
  })).toEqual({ available: true, workspaceId: "public", source: "selected" });
});

test("invalid, revoked, private, or non-Bot selections stay unavailable with no fallback", () => {
  expect(resolveTeamPlanWorkspace({
    threadKind: "direct",
    currentWorkspaceId: "private",
    teamWorkspaceId: "missing",
    canUseWorkspace: usable("public"),
  })).toEqual({ available: false, reason: "project-unavailable" });
  expect(resolveTeamPlanWorkspace({
    threadKind: "direct",
    currentWorkspaceId: "private",
    teamWorkspaceId: "private",
    canUseWorkspace: usable("public"),
  })).toEqual({ available: false, reason: "project-unavailable" });
  expect(resolveTeamPlanWorkspace({
    threadKind: "group",
    currentWorkspaceId: "private",
    teamWorkspaceId: "public",
    canUseWorkspace: usable("public"),
  })).toEqual({ available: false, reason: "project-unavailable" });
});
