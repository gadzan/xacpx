import { randomUUID } from "node:crypto";

import { RpcError, defineRpc, s } from "@ganglion/xacpx-relay-protocol";

import type { DbService } from "../../../threads/db.js";
import { toThread, type ThreadRow, type WorkspaceRow } from "../../../threads/rows.js";
import type { ThreadService } from "../../../threads/types.js";
import type { Context } from "../../context.js";
import { assertLocalInstance, type KernelPlugin } from "../shared.js";
import {
  MAX_REPORT_CHARS,
  type RunReceipt,
  type RunReceiptStatus,
  type RunReceiptTaskVerifier,
  type RunReceiptTestProvider,
  type RunReport,
} from "./ids.js";
import { RunReceiptStore } from "./run-receipts-store.js";

export interface RunReceiptsPluginOptions {
  instanceId?: string;
  getInstanceId?: () => string;
  /** Host-owned test runner. Without it, run RPCs fail instead of reporting green. */
  provider?: RunReceiptTestProvider;
  /** Optional host task verifier; defaults to the team goal contract. */
  verifyTask?: RunReceiptTaskVerifier;
  /** Host-fixed project test step; defaults to "verify". Clients cannot pick another step. */
  stepKey?: string;
}

const idField = s.string().min(1).max(200);
const headField = s.string().min(40).max(64);

const receiptSchema = s.object({
  id: idField,
  instanceId: idField,
  goalId: idField,
  stepKey: s.string().min(1).max(200),
  workspaceId: idField,
  head: headField.optional(),
  dirty: s.boolean(),
  status: s.enum("passed", "failed", "uncovered"),
  exitCode: s.number().int().min(-1).max(255).optional(),
  reason: s.string().min(1).max(300).optional(),
  reportId: idField.optional(),
  startedAt: s.string(),
  finishedAt: s.string(),
});

const reportSchema = s.object({
  id: idField,
  runId: idField,
  instanceId: idField,
  goalId: idField,
  name: s.string().min(1).max(200),
  content: s.string().max(MAX_REPORT_CHARS),
  truncated: s.boolean(),
  createdAt: s.string(),
});

const runRpc = defineRpc(
  "plugin.run-receipts.run",
  "run-receipts",
  s.object({
    instanceId: idField,
    goalId: idField,
    stepKey: s.string().min(1).max(200).optional(),
  }),
  s.object({ receipt: receiptSchema, report: reportSchema.optional() }),
);

const getRpc = defineRpc(
  "plugin.run-receipts.get",
  "run-receipts",
  s.object({ instanceId: idField, runId: idField }),
  s.object({ receipt: receiptSchema, reports: s.array(reportSchema).max(20) }),
);

const listRpc = defineRpc(
  "plugin.run-receipts.list",
  "run-receipts",
  s.object({
    instanceId: idField,
    goalId: idField,
    stepKey: s.string().min(1).max(200).optional(),
    limit: s.number().int().min(1).max(200).optional(),
  }),
  s.object({ receipts: s.array(receiptSchema).max(200) }),
);

const reportRpc = defineRpc(
  "plugin.run-receipts.report.get",
  "run-receipts",
  s.object({
    instanceId: idField,
    runId: idField,
    name: s.string().min(1).max(200).optional(),
  }),
  s.object({ reports: s.array(reportSchema).max(20) }),
);

const now = (): string => new Date().toISOString();
const HEAD_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

interface ResolvedTask {
  goalId: string;
  leadThreadId: string;
  workspaceId: string;
  workspacePath: string;
}

interface ResolvedWorkspace {
  id: string;
  path: string;
}

function boundedText(value: unknown): { content: string; truncated: boolean } {
  const text = typeof value === "string" ? value : "";
  if (text.length <= MAX_REPORT_CHARS) return { content: text, truncated: false };
  return { content: text.slice(0, MAX_REPORT_CHARS), truncated: true };
}

function readSnapshot(value: unknown): { head: string; dirty: boolean } | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.head !== "string" || typeof record.dirty !== "boolean") return undefined;
  return { head: record.head, dirty: record.dirty };
}

export const runReceiptsPlugin: KernelPlugin<RunReceiptsPluginOptions> = (ctx, options) => {
  const db = ctx.db as unknown as DbService;
  const threads = (ctx.threads as unknown as { core: ThreadService }).core;
  const local = (): string => options.getInstanceId?.() ?? options.instanceId ?? "local";
  const fixedStep = options.stepKey ?? "verify";
  if (!ctx.storage) throw new RpcError("plugin-storage-unavailable", "run receipts require plugin storage");
  const store = new RunReceiptStore(ctx.storage.openSqlite("receipts"));

  const authorizeWorkspace = (workspaceId: string): ResolvedWorkspace => {
    const row = db.transaction((session) => session.get<WorkspaceRow>(
      "SELECT * FROM workspaces WHERE id = ?", [workspaceId],
    ), "deferred");
    if (!row || !row.path) {
      throw new RpcError("task-verification-invalid", `verified task workspace not found: ${workspaceId}`);
    }
    try {
      // Re-check the original session permission boundary every run; never fall back to the Lead workspace.
      threads.assertThreadCreatable({ kind: "session", workspaceId });
    } catch (error) {
      throw new RpcError(
        "task-verification-invalid",
        error instanceof Error ? error.message : `workspace is not authorized: ${workspaceId}`,
      );
    }
    return { id: row.id, path: row.path };
  };

  const readTaskThread = async (instanceId: string, goalId: string): Promise<ResolvedTask> => {
    let goal: { leadThreadId?: unknown; executionWorkspaceId?: unknown };
    try {
      const result = await ctx.rpc.dispatch("plugin.team.goal.get", { instanceId, goalId }) as {
        goal?: { leadThreadId?: unknown; executionWorkspaceId?: unknown };
      };
      goal = result.goal ?? {};
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "not-found") throw new RpcError("goal-not-found", `team goal not found: ${goalId}`);
      throw new RpcError(
        "task-verification-unavailable",
        "no verified task identity: the team goal contract is unavailable",
      );
    }
    const leadThreadId = typeof goal.leadThreadId === "string" ? goal.leadThreadId : "";
    if (!leadThreadId) throw new RpcError("task-verification-invalid", "verified task has no lead thread");
    const executionWorkspaceId = typeof goal.executionWorkspaceId === "string" ? goal.executionWorkspaceId : "";
    if (!executionWorkspaceId) {
      throw new RpcError("task-verification-invalid", "verified task has no execution project");
    }
    const row = db.transaction((session) => session.get<ThreadRow>(
      "SELECT * FROM threads WHERE id = ?", [leadThreadId],
    ), "deferred");
    if (!row) throw new RpcError("task-verification-invalid", "verified task lead thread does not exist");
    const thread = toThread(row);
    const policyInstance = typeof thread.policy.instanceId === "string" ? thread.policy.instanceId : undefined;
    if (policyInstance && policyInstance !== "local" && policyInstance !== instanceId) {
      throw new RpcError("task-verification-invalid", "verified task belongs to another instance");
    }
    if (thread.archived || thread.policy.status === "deleting") {
      throw new RpcError("task-verification-invalid", "verified task lead thread is not usable");
    }
    const workspace = authorizeWorkspace(executionWorkspaceId);
    return {
      goalId,
      leadThreadId: thread.id,
      workspaceId: workspace.id,
      workspacePath: workspace.path,
    };
  };

  const resolveTask = async (instanceId: string, goalId: string): Promise<ResolvedTask> => {
    if (options.verifyTask) {
      const scope = await options.verifyTask({ instanceId, goalId });
      if (!scope) throw new RpcError("goal-not-found", `team goal not found: ${goalId}`);
      if (scope.goalId !== goalId || !scope.leadThreadId || !scope.workspaceId) {
        throw new RpcError("task-verification-invalid", "verified task scope is incomplete");
      }
      const workspace = authorizeWorkspace(scope.workspaceId);
      return {
        goalId,
        leadThreadId: scope.leadThreadId,
        workspaceId: workspace.id,
        workspacePath: workspace.path,
      };
    }
    return await readTaskThread(instanceId, goalId);
  };

  const requireReceipt = (instanceId: string, runId: string): RunReceipt => {
    const receipt = store.get(instanceId, runId);
    if (!receipt) throw new RpcError("not-found", `run receipt not found: ${runId}`);
    return receipt;
  };

  ctx.rpc.register(runRpc, async (input) => {
    assertLocalInstance(input.instanceId, local());
    const instanceId = local();
    const stepKey = input.stepKey ?? fixedStep;
    if (stepKey !== fixedStep) {
      throw new RpcError("unsupported-step", `only the fixed "${fixedStep}" project test step is supported`);
    }
    if (!options.provider) {
      throw new RpcError("provider-unavailable", "no authorized test provider is attached to this instance");
    }
    const task = await resolveTask(instanceId, input.goalId);
    const startedAt = now();
    const runId = `rr_${randomUUID()}`;
    let status: RunReceiptStatus;
    let reason: string | undefined;
    let exitCode: number | undefined;
    let head: string | undefined;
    let dirty = false;
    let output = "";
    try {
      const result = await options.provider.run({
        goalId: task.goalId,
        stepKey,
        runId,
        workspaceId: task.workspaceId,
        workspacePath: task.workspacePath,
      });
      const before = readSnapshot(result?.before);
      const after = readSnapshot(result?.after);
      const rawExit = result?.exitCode;
      const validExit = Number.isInteger(rawExit) && rawExit >= 0 && rawExit <= 255;
      const shapeValid = validExit && typeof result?.output === "string" && before !== undefined && after !== undefined;
      output = typeof result?.output === "string" ? result.output : "";
      exitCode = shapeValid ? rawExit : undefined;
      if (shapeValid) {
        const beforeHead = before.head.trim();
        const afterHead = after.head.trim();
        const headBefore = HEAD_PATTERN.test(beforeHead) ? beforeHead : undefined;
        const headAfter = HEAD_PATTERN.test(afterHead) ? afterHead : undefined;
        dirty = before.dirty || after.dirty;
        if (headBefore && headAfter && headBefore === headAfter) head = headBefore;
        if (!headBefore || !headAfter) {
          status = "uncovered";
          reason = "unknown-version";
        } else if (headBefore !== headAfter) {
          status = "uncovered";
          reason = "version-changed";
        } else if (before.dirty || after.dirty) {
          status = "uncovered";
          reason = "unclean-tree";
        } else {
          status = exitCode === 0 ? "passed" : "failed";
        }
      } else {
        status = "uncovered";
        reason = "provider-result-invalid";
      }
    } catch {
      status = "uncovered";
      reason = "provider-error";
    }
    const finishedAt = now();
    const reportText = boundedText(output);
    const report: RunReport = {
      id: `rp_${randomUUID()}`,
      runId,
      instanceId,
      goalId: task.goalId,
      name: stepKey,
      content: reportText.content,
      truncated: reportText.truncated,
      createdAt: finishedAt,
    };
    const receipt: RunReceipt = {
      id: runId,
      instanceId,
      goalId: task.goalId,
      stepKey,
      workspaceId: task.workspaceId,
      ...(head ? { head } : {}),
      dirty,
      status,
      ...(exitCode !== undefined ? { exitCode } : {}),
      ...(reason ? { reason } : {}),
      reportId: report.id,
      startedAt,
      finishedAt,
    };
    store.insert(receipt, report);
    return { receipt, report };
  });

  ctx.rpc.register(getRpc, async (input) => {
    assertLocalInstance(input.instanceId, local());
    const receipt = requireReceipt(local(), input.runId);
    return { receipt, reports: store.reports(local(), receipt.id) };
  });

  ctx.rpc.register(listRpc, async (input) => {
    assertLocalInstance(input.instanceId, local());
    // History is read-only by instance/goal/step/run id; it must not need an
    // active Lead, the team block, or current execution authorization.
    return {
      receipts: store.list(local(), input.goalId, input.stepKey, input.limit ?? 50),
    };
  });

  ctx.rpc.register(reportRpc, async (input) => {
    assertLocalInstance(input.instanceId, local());
    const receipt = requireReceipt(local(), input.runId);
    return { reports: store.reports(local(), receipt.id, input.name) };
  });
};

runReceiptsPlugin.inject = ["rpc", "db", "threads"];
