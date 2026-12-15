import type { Context } from "../../context.js";
import type { KernelPluginDefinition } from "../../plugin-host.js";
import { teamPlugin, type TeamPluginOptions } from "./team-plugin.js";

export {
  MAX_TEAM_PLAN_ASSIGNMENTS,
  MAX_TEAM_PLAN_DEPENDENCIES,
  MAX_TEAM_ROLES,
  OFFICIAL_TEAM_PLUGIN_IDS,
  TEAM_INTERNAL_USAGE,
  TEAM_PLUGIN_ID,
} from "./ids.js";
export type {
  TeamGoal,
  TeamGoalOutcome,
  TeamGoalPlan,
  TeamGoalReport,
  TeamGoalReportStatus,
  TeamGoalTask,
  TeamGoalTaskStatus,
  TeamTaskRun,
  TeamTaskRunBinding,
  TeamTaskRunStatus,
  TeamPlanAssignmentInput,
  TeamPlanWriter,
  TeamRole,
  TeamRoleExecution,
  TeamRoleInput,
  TrustedTeamPlanExecution,
  TrustedTeamPlanRecord,
} from "./ids.js";
export { teamPlugin, type TeamPluginOptions } from "./team-plugin.js";
export { TeamStore } from "./team-store.js";
export { TeamExecutionService, type TeamExecutionOptions } from "./team-execution.js";

export interface OfficialTeamPluginsOptions {
  getInstanceId?: () => string;
  autoExecute?: boolean;
}

/** First-party team mode: durable goals, explicit role division, internal execution sessions. */
export function officialTeamPluginDefinitions(options: OfficialTeamPluginsOptions): KernelPluginDefinition[] {
  const team = Object.assign(
    (ctx: Context) => teamPlugin(ctx, {
      getInstanceId: options.getInstanceId,
      ...(options.autoExecute !== undefined ? { autoExecute: options.autoExecute } : {}),
    } satisfies TeamPluginOptions),
    { inject: teamPlugin.inject },
  );
  return [{
    id: "plugin-team-mode",
    name: "Team Mode",
    version: "1.0.0",
    component: team,
    rpcPrefixes: ["plugin.team."],
  }];
}
