/** Stable runtime-session failures. The names/codes are shared with the engine. */
export class RuntimeSessionRpcError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "RuntimeSessionRpcError";
  }
}

export class RuntimeSessionCrashError extends Error {
  readonly code = "RUNTIME_WORKER_CRASHED";
  constructor(message: string) {
    super(message);
    this.name = "RuntimeSessionCrashError";
  }
}

export class RuntimeSessionBootstrapError extends Error {
  readonly code = "RUNTIME_WORKER_BOOTSTRAP_FAILED";
  constructor(message: string) {
    super(message);
    this.name = "RuntimeSessionBootstrapError";
  }
}

export class RuntimeSessionTeardownPendingError extends Error {
  readonly code = "RUNTIME_WORKER_TEARDOWN_PENDING";
  constructor(message: string) {
    super(message);
    this.name = "RuntimeSessionTeardownPendingError";
  }
}
