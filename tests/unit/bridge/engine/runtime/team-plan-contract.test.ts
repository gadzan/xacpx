import { expect, test } from "bun:test";

import {
  parseTeamPlanInput,
  TEAM_PLAN_ROLE_LIMIT,
  TEAM_PLAN_TOOL_DEFINITION,
} from "../../../../../src/bridge/engine/runtime/team-plan";

function planWithRoles(count: number) {
  return {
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
});

test("team.submit_plan only promises plan submission, never dispatch or execution", () => {
  const description = TEAM_PLAN_TOOL_DEFINITION.description;
  expect(description).toContain("Submit");
  expect(description).toContain("does not dispatch or start work");
  expect(description).not.toMatch(/submits? and dispatches|dispatches work/i);
});
