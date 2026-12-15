import { expect, test } from "bun:test";

import {
  parseTeamPlanInput,
  parseTeamRoster,
  TEAM_PLAN_ROLE_LIMIT,
  TEAM_PLAN_TOOL_DEFINITION,
} from "../../../../../src/bridge/engine/runtime/team-plan";

function planWithRoles(count: number) {
  return {
    turnMarker: "marker-contract-1",
    roles: Array.from({ length: count }, (_, index) => ({
      id: `role-${index + 1}`,
      title: `Role ${index + 1}`,
      responsibility: `Own slice ${index + 1}`,
    })),
    assignments: [
      { id: "task-1", title: "First slice", roleId: "role-1", dependsOn: [] },
    ],
  };
}

test("team plan role cap matches the 8-role team limit in both declaration and parser", () => {
  expect(TEAM_PLAN_ROLE_LIMIT).toBe(8);
  expect((TEAM_PLAN_TOOL_DEFINITION.inputSchema.properties.roles as { maxItems: number }).maxItems).toBe(8);

  const atLimit = parseTeamPlanInput(planWithRoles(8));
  expect(atLimit.ok).toBe(true);
  const overLimit = parseTeamPlanInput(planWithRoles(9));
  expect(overLimit.ok).toBe(false);
  if (!overLimit.ok) expect(overLimit.message).toContain("1-8");
  const missingMarker = parseTeamPlanInput({ roles: planWithRoles(1).roles, assignments: planWithRoles(1).assignments });
  expect(missingMarker.ok).toBe(false);
  if (!missingMarker.ok) expect(missingMarker.message).toContain("turnMarker");
});

test("team.submit_plan describes data-only plan submission while host policy dispatches and reports", () => {
  const description = TEAM_PLAN_TOOL_DEFINITION.description;
  expect(description).toContain("Submit");
  expect(description).toContain("only submits data");
  expect(description).toContain("does not choose identity, permissions, or routing");
  expect(description).toContain("automatically dispatches");
  expect(description).toContain("report");
  expect(description).not.toContain("does not dispatch or start work");
  expect(description).not.toMatch(/submits? and dispatches/i);
  expect(description).toContain("simple questions");
  expect(description).toContain("single-step requests");
  expect(description).toContain("without calling this tool");
});

test("teamRoster reuses team-plan id, length and data-only validation", () => {
  expect(parseTeamRoster(undefined)).toEqual({ ok: true, roster: [] });
  expect(parseTeamRoster([
    { id: "dev", title: "Developer", responsibility: "Implement", templateId: "developer", memberId: "mb_member-1" },
    { id: "review", title: "Reviewer", responsibility: "Read-only review" },
  ])).toEqual({
    ok: true,
    roster: [
      { id: "dev", title: "Developer", responsibility: "Implement", templateId: "developer", memberId: "mb_member-1" },
      { id: "review", title: "Reviewer", responsibility: "Read-only review" },
    ],
  });
  expect(parseTeamRoster(Array.from({ length: 9 }, (_, index) => ({
    id: `role-${index}`,
    title: `Role ${index}`,
    responsibility: "Do work",
  }))).ok).toBe(false);
  expect(parseTeamRoster([{ id: "dev", title: "Dev", responsibility: "Do", prompt: "extra" }]).ok).toBe(false);
  expect(parseTeamRoster([
    { id: "dev", title: "Dev", responsibility: "Do" },
    { id: "dev", title: "Again", responsibility: "Again" },
  ]).ok).toBe(false);
  expect(parseTeamRoster([{ id: "dev", title: "Dev", responsibility: "x".repeat(501) }]).ok).toBe(false);
  expect(parseTeamRoster([{ id: "bad id", title: "Dev", responsibility: "Do" }]).ok).toBe(false);
  expect(parseTeamRoster([{ id: "dev", title: "Dev", responsibility: "Do", memberId: "not valid" }]).ok).toBe(false);
  expect(parseTeamRoster({ id: "dev" }).ok).toBe(false);
});
