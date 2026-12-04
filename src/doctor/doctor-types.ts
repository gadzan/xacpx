export type DoctorSeverity = "pass" | "warn" | "fail" | "skip";
export interface DoctorFixOutcome {
  ok: boolean;
  message: string;
}
export interface DoctorFix {
  id: string;
  title: string;
  withheld?: string;
  run: () => Promise<DoctorFixOutcome>;
}
export interface DoctorCheckResult {
  id: string;
  label: string;
  severity: DoctorSeverity;
  summary: string;
  details?: string[];
  suggestions?: string[];
  metadata?: Record<string, unknown>;
  fixes?: DoctorFix[];
}
export interface DoctorRunOptions {
  verbose?: boolean;
  smoke?: boolean;
  agent?: string;
  workspace?: string;
  fix?: boolean;
}
export interface DoctorRepairOutcome {
  checkId: string;
  fixId: string;
  title: string;
  status: "applied" | "failed" | "skipped";
  message: string;
}
export interface DoctorReport {
  checks: DoctorCheckResult[];
  repairs?: DoctorRepairOutcome[];
}
