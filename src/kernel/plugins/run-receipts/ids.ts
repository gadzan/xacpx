export const RUN_RECEIPTS_PLUGIN_ID = "plugin-run-receipts";

export const OFFICIAL_RUN_RECEIPTS_PLUGIN_IDS: ReadonlySet<string> = new Set([RUN_RECEIPTS_PLUGIN_ID]);

export const RUN_RECEIPT_STATUSES = ["passed", "failed", "uncovered"] as const;
export type RunReceiptStatus = (typeof RUN_RECEIPT_STATUSES)[number];

/** Host-owned test execution seam. The plugin never runs a client command string. */
export interface RunReceiptTestProviderInput {
  goalId: string;
  stepKey: string;
  runId: string;
  workspaceId: string;
  workspacePath: string;
}

export interface RunReceiptWorkspaceSnapshot {
  head: string;
  dirty: boolean;
}

/** Only host code produces these values; no RPC accepts them from a client or agent. */
export interface RunReceiptTestProviderResult {
  exitCode: number;
  output: string;
  /** Host snapshot taken immediately before the fixed test command runs. */
  before: RunReceiptWorkspaceSnapshot;
  /** Host snapshot taken immediately after the fixed test command finishes. */
  after: RunReceiptWorkspaceSnapshot;
}

export interface RunReceiptTestProvider {
  run(input: RunReceiptTestProviderInput): Promise<RunReceiptTestProviderResult>;
}

export interface RunReceiptTaskScope {
  goalId: string;
  leadThreadId: string;
  workspaceId: string;
}

/** Host-injected task identity check, used when the team block is unavailable. */
export type RunReceiptTaskVerifier = (input: {
  instanceId: string;
  goalId: string;
}) => Promise<RunReceiptTaskScope | undefined>;

export interface RunReceipt {
  id: string;
  instanceId: string;
  goalId: string;
  stepKey: string;
  workspaceId: string;
  head?: string;
  dirty: boolean;
  status: RunReceiptStatus;
  exitCode?: number;
  reason?: string;
  reportId?: string;
  startedAt: string;
  finishedAt: string;
}

export interface RunReport {
  id: string;
  runId: string;
  instanceId: string;
  goalId: string;
  name: string;
  content: string;
  truncated: boolean;
  createdAt: string;
}

export const MAX_REPORT_CHARS = 256 * 1024;
