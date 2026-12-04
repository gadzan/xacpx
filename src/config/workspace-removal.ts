export type WorkspaceRemovalRefusal = "in_use" | "cwd_mismatch";
export class WorkspaceRemovalRefusedError extends Error {
  readonly reason: WorkspaceRemovalRefusal;
  readonly workspace: string;
  constructor(reason: WorkspaceRemovalRefusal, workspace: string, message: string) {
    super(message);
    this.name = "WorkspaceRemovalRefusedError";
    this.reason = reason;
    this.workspace = workspace;
  }
}
export function isWorkspaceRemovalRefused(error: unknown): error is WorkspaceRemovalRefusedError {
  if (error instanceof WorkspaceRemovalRefusedError) return true;
  if (typeof error !== "object" || error === null) return false;
  if (!("reason" in error) || !("workspace" in error) || !("name" in error)) return false;
  return error.name === "WorkspaceRemovalRefusedError" && (error.reason === "in_use" || error.reason === "cwd_mismatch") && typeof error.workspace === "string";
}
