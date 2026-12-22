/** Host-owned Lead team tool binding injected over loopback HTTP MCP. */
export type TeamToolName =
  | "list_members"
  | "create_worker"
  | "attach_partner"
  | "send_to_member"
  | "read_member";

/** Host-authoritative caller identity; never accepted from tool arguments. */
export interface TeamToolContext {
  readonly instanceId: string;
  readonly leadThreadId: string;
  readonly leadMemberId: string;
  readonly leadTurnId: string;
  readonly leadAttemptId: string;
  readonly sessionKey: string;
}

export type TeamToolAuthorization =
  | { ok: true; context: TeamToolContext }
  | { ok: false; reason: string };

/**
 * Host-side binding for one ACP session. `authorize` and `callTool` re-check
 * the live running Lead attempt on every request, so the same warm session can
 * use the tools across turns without any per-turn prompt marker.
 */
export interface TeamToolsSessionBinding {
  readonly bindingId: string;
  authorize(): TeamToolAuthorization | Promise<TeamToolAuthorization>;
  callTool(name: TeamToolName, args: unknown, context: TeamToolContext): Promise<unknown>;
}

export interface TeamToolsHost {
  /** Resolved at ACP ensure when a running local Lead is eligible. */
  resolveSessionBinding(input: { sessionKey: string; agent: string }): TeamToolsSessionBinding | undefined;
  /** Whether a warm session should keep its injected endpoint between turns. */
  sessionBindingRetained?(input: { sessionKey: string; agent: string }): boolean;
}
