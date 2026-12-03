import {
  MSG,
  errorPayload,
  isBotAvatarWriteConfig,
  parseControlPayload,
  type AgentMessageCompletionPayload,
  type AgentMessageDeliverPayload,
  type InteractionRequestDto,
  type InteractionResult,
  type OrchestrationTaskDto,
  type RelayEnvelope,
  type ScheduledTaskDto,
  type SessionHistoryRowDto,
  type SwitchTargetDto,
} from "@ganglion/xacpx-relay-protocol";
import type { PublicControlService } from "xacpx/plugin-api";
import { toolUseEventToStepDto } from "./tool-presentation";

// Wire mappers live here (not in relay-protocol) so the protocol package stays
// free of xacpx imports. Field lists mirror the "Keep in sync" notes in dtos.ts.
export function scheduledTaskToDto(
  record: ReturnType<PublicControlService["listScheduledTasks"]>[number],
): ScheduledTaskDto {
  return {
    id: record.id,
    sessionAlias: record.session_alias,
    executeAt: record.execute_at,
    message: record.message,
    status: record.status,
    createdAt: record.created_at,
    ...(record.executed_at ? { executedAt: record.executed_at } : {}),
    ...(record.failed_at ? { failedAt: record.failed_at } : {}),
    ...(record.last_error ? { lastError: record.last_error } : {}),
  };
}

export function orchestrationTaskToDto(
  record: Awaited<ReturnType<PublicControlService["listOrchestrationTasks"]>>[number],
): OrchestrationTaskDto {
  return {
    taskId: record.taskId,
    status: record.status,
    targetAgent: record.targetAgent,
    workspace: record.workspace,
    task: record.task,
    summary: record.summary,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export type ControlBridge = (
  envelope: RelayEnvelope,
  respond: (payload: unknown) => void,
) => void;

/**
 * Default time bound for one control RPC dispatch. A hung `await control.*`
 * would otherwise leave the hub-side pending entry waiting out its full
 * request timeout (120s default) with no signal from the connector. The
 * timeout only bounds the RPC *response* — the underlying control operation
 * is not cancelled and keeps running.
 */
export const CONTROL_RPC_TIMEOUT_MS = 60_000;

// RPC types the connector must NOT bound, because a dispatch timeout here does
// not cancel the underlying control operation — it only stops waiting and
// returns a spurious error while the op keeps running. Bounding these below
// their real ceiling only preempts legitimate slow work:
//   - prompt: awaits the whole interactive turn (bounding = a turn watchdog,
//     policy-sensitive, out of scope).
//   - sessionsCreate / sessionsNativeList: wrap a core operation that already
//     carries its own timeout at the hub's 120s ceiling (agent cold start /
//     session-init defaults to 120s, native-history listing is core-bounded).
//     A 110s connector bound would fire ~10s early on a slow first-run cold
//     start, reporting failure while the session still gets created.
//   - commandExecute: runs a slash command / agent command that is prompt-like
//     in duration.
//   - sessionModelSet: a 30s set timeout can be followed by a 30s authoritative
//     status read (or two 45s bridge backstops). A 60s connector response timer
//     would race that reconciliation without cancelling the underlying work;
//     the Hub envelope budget instead prevents stale queued mutations from starting.
//   - sessionEffortSet: discovers the adapter's config id, then applies it; both
//     management commands have their own 30s subprocess timeout.
// For all of these the hub's own 120s request timeout is the real backstop.
const CONNECTOR_TIMEOUT_EXEMPT_TYPES: ReadonlySet<string> = new Set([
  MSG.prompt,
  MSG.sessionsCreate,
  MSG.sessionsFork,
  MSG.sessionsNativeList,
  MSG.commandExecute,
  MSG.sessionModelSet,
  MSG.sessionEffortSet,
  MSG.agentsCapabilitiesGet,
  MSG.conversationWorktree,
  // `interactionRequest` is NOT here: it is a connector→hub request made through
  // `RelayClient.sendRequest` with its own ceiling (the window's `expiresAt` +
  // the shared response reserve), so this bridge never bounds it at all.
  // `interactionRespond` never arrives as a request in this direction either.
]);

/** Optional on older daemons; the dispatch guards each method before calling it. */
interface SwitchIntentControl {
  setSessionSwitchIntent(
    chatKey: string,
    sessionAlias: string,
    target: SwitchTargetDto,
    reason?: string,
  ): unknown;
  cancelSessionSwitchIntent(
    chatKey: string,
    sessionAlias: string,
    expectedRevision?: number,
  ): unknown;
  setTopicSwitchIntent(
    conversationId: string,
    topicId: string,
    target: SwitchTargetDto,
    reason?: string,
  ): unknown;
  cancelTopicSwitchIntent(
    conversationId: string,
    topicId: string,
    expectedRevision?: number,
  ): unknown;
}

export interface ControlBridgeOptions {
  trustedConversationPolicyPrompt?: (
    input: import("@ganglion/xacpx-relay-protocol").ConversationPolicyPromptPayload,
    ingress: Parameters<NonNullable<ControlBridgeOptions["trustedConversationPrompt"]>>[1],
  ) => Promise<unknown>;
  timeoutMs?: number;
  /** Test seams for the dispatch timeout timer and request-deadline conversion. */
  setTimeoutFn?: (fn: () => void, ms: number) => unknown;
  clearTimeoutFn?: (timer: unknown) => void;
  now?: () => number;
  /**
   * Hub-authenticated Conversation accept. Ingress is overwritten by
   * the Hub; public `control.promptConversation` never takes it.
   */
  trustedConversationPrompt?: (
    input: {
      conversationId: string;
      topicId: string;
      requestId: string;
      text: string;
      target?: { botId: string } | { mode: "members"; botIds: string[] } | { mode: "everyone" }
        | { mode: "automatic" } | { mode: "roundtable"; botIds: string[]; rounds?: number };
    },
    ingress: {
      chatKey: string;
      senderId: string;
      accountId?: string;
      senderName?: string;
      isOwner?: boolean;
    },
  ) => Promise<unknown>;
}

function controlRpcTimeoutMs(
  type: string,
  options: ControlBridgeOptions,
): number | undefined {
  if (CONNECTOR_TIMEOUT_EXEMPT_TYPES.has(type)) return undefined;
  return options.timeoutMs ?? CONTROL_RPC_TIMEOUT_MS;
}

function modelSetDeadlineAt(
  envelope: RelayEnvelope,
  now: () => number,
): number | undefined {
  if (envelope.type !== MSG.sessionModelSet) return undefined;
  const receivedAt = now();
  const absolute = envelope.requestDeadlineAt;
  const budget = envelope.requestBudgetMs;
  // The pair is intentional: the absolute cutoff preserves the Hub's response
  // reserve across delivery delay, while the relative budget caps clock skew.
  // A partial/legacy envelope cannot provide both guarantees, so fail closed.
  if (
    typeof absolute !== "number" ||
    !Number.isFinite(absolute) ||
    absolute <= 0 ||
    typeof budget !== "number" ||
    !Number.isFinite(budget) ||
    budget <= 0
  ) {
    return receivedAt;
  }
  return Math.min(absolute, receivedAt + budget);
}

export function createControlBridge(
  control: PublicControlService,
  options: ControlBridgeOptions = {},
): ControlBridge {
  const setTimeoutFn =
    options.setTimeoutFn ??
    ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimeoutFn =
    options.clearTimeoutFn ??
    ((timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  const now = options.now ?? Date.now;
  return (envelope, respond) => {
    let settled = false;
    let timer: unknown;
    const respondOnce = (payload: unknown) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) {
        clearTimeoutFn(timer);
        timer = undefined;
      }
      respond(payload);
    };

    const timeoutMs = controlRpcTimeoutMs(envelope.type, options);
    if (timeoutMs !== undefined) {
      timer = setTimeoutFn(() => {
        respondOnce(
          errorPayload(
            "timeout",
            `rpc ${envelope.type} timed out after ${timeoutMs}ms in the connector`,
          ),
        );
      }, timeoutMs);
    }

    const deadlineAt = modelSetDeadlineAt(envelope, now);
    void dispatchControlRequest(
      control,
      envelope,
      deadlineAt,
      options.trustedConversationPrompt,
      options.trustedConversationPolicyPrompt,
    )
      .then(respondOnce)
      .catch((error: unknown) => {
        const code = (error as Error & { code?: string }).code ?? "internal";
        respondOnce(
          errorPayload(
            code,
            error instanceof Error ? error.message : String(error),
          ),
        );
      });
  };
}

function readHubHumanIngress(payload: unknown): {
  chatKey: string;
  senderId: string;
  accountId?: string;
  senderName?: string;
  isOwner?: boolean;
  chatType?: "direct";
} | undefined {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return undefined;
  }
  const raw = (payload as { humanIngress?: unknown }).humanIngress;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }
  const ingress = raw as Record<string, unknown>;
  if (typeof ingress.chatKey !== "string" || !ingress.chatKey.trim()) {
    return undefined;
  }
  if (typeof ingress.senderId !== "string" || !ingress.senderId.trim()) {
    return undefined;
  }
  if (ingress.chatKey.startsWith("bot:")) {
    return undefined;
  }
  return {
    chatKey: ingress.chatKey.trim(),
    senderId: ingress.senderId.trim(),
    ...(typeof ingress.accountId === "string" && ingress.accountId.trim()
      ? { accountId: ingress.accountId.trim() }
      : {}),
    ...(typeof ingress.senderName === "string" && ingress.senderName.trim()
      ? { senderName: ingress.senderName.trim() }
      : {}),
    ...(typeof ingress.isOwner === "boolean" ? { isOwner: ingress.isOwner } : {}),
    ...(ingress.chatType === "direct" ? { chatType: "direct" as const } : {}),
  };
}

async function dispatchControlRequest(
  control: PublicControlService,
  envelope: RelayEnvelope,
  deadlineAt?: number,
  trustedConversationPrompt?: ControlBridgeOptions["trustedConversationPrompt"],
  trustedConversationPolicyPrompt?: ControlBridgeOptions["trustedConversationPolicyPrompt"],
): Promise<unknown> {
  const payload = envelope.payload;
  const switchControl = control as unknown as SwitchIntentControl;
  switch (envelope.type) {
    case MSG.sessionsList: {
      const input = parseControlPayload(MSG.sessionsList, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.sessionsList}: malformed payload`,
        );
      const hasFilters =
        input.includeArchived !== undefined ||
        input.archivedOnly !== undefined ||
        input.workspace !== undefined ||
        input.agent !== undefined;
      if (
        input.offset !== undefined ||
        input.limit !== undefined ||
        hasFilters
      ) {
        return control.listSessionsPage(
          input.chatKey,
          input.offset,
          input.limit,
          input.includeArchived,
          {
            archivedOnly: input.archivedOnly,
            workspace: input.workspace,
            agent: input.agent,
          },
        );
      }
      return { sessions: control.listSessions(input.chatKey) }; // ControlSessionInfo is field-identical to SessionDto
    }
    case MSG.sessionsCreate: {
      const input = parseControlPayload(MSG.sessionsCreate, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.sessionsCreate}: malformed payload`,
        );
      return await control.createSession(
        input.chatKey,
        input.alias,
        input.agent,
        input.workspace,
        input.agentSessionId,
        input.model,
        input.executionInstanceId,
      );
    }
    case MSG.sessionsNativeList: {
      const input = parseControlPayload(MSG.sessionsNativeList, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.sessionsNativeList}: malformed payload`,
        );
      return {
        sessions: await control.listNativeSessions(
          input.chatKey,
          input.agent,
          input.workspace,
        ),
      };
    }
    case MSG.sessionsHistory: {
      const input = parseControlPayload(MSG.sessionsHistory, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.sessionsHistory}: malformed payload`,
        );
      return await control.readSessionHistory(
        input.chatKey,
        input.sessionAlias,
        input.limit,
      );
    }
    case MSG.sessionsRemove: {
      const input = parseControlPayload(MSG.sessionsRemove, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.sessionsRemove}: malformed payload`,
        );
      return await control.removeSession(input.chatKey, input.alias);
    }
    case MSG.sessionsArchive: {
      const input = parseControlPayload(MSG.sessionsArchive, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.sessionsArchive}: malformed payload`,
        );
      await control.archiveSession(input.chatKey, input.alias);
      return {};
    }
    case MSG.sessionsClear: {
      const input = parseControlPayload(MSG.sessionsClear, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.sessionsClear}: malformed payload`,
        );
      return await control.clearSessionContext(input.chatKey, input.alias);
    }
    case MSG.sessionsUnarchive: {
      const input = parseControlPayload(MSG.sessionsUnarchive, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.sessionsUnarchive}: malformed payload`,
        );
      await control.unarchiveSession(input.chatKey, input.alias);
      return {};
    }
    case MSG.sessionsRename: {
      const input = parseControlPayload(MSG.sessionsRename, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.sessionsRename}: malformed payload`,
        );
      if (!input.alias) return errorPayload("bad-request", "alias is required");
      await control.setSessionDisplayName(
        input.chatKey,
        input.alias,
        input.displayName ?? "",
      );
      return { ok: true };
    }
    case MSG.sessionsFork: {
      const input = parseControlPayload(MSG.sessionsFork, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.sessionsFork}: malformed payload`,
        );
      return await control.forkSession(input);
    }
    case MSG.sessionSwitchSet: {
      const input = parseControlPayload(MSG.sessionSwitchSet, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.sessionSwitchSet}: malformed payload`);
      if (typeof switchControl.setSessionSwitchIntent !== "function") {
        return errorPayload("unsupported-rpc", "daemon does not support Session switch intents");
      }
      return await switchControl.setSessionSwitchIntent(
        input.chatKey,
        input.sessionAlias,
        { ...input.target, ...(input.targetInstanceId ? { instanceId: input.targetInstanceId } : {}) },
        input.reason,
      );
    }
    case MSG.sessionSwitchCancel: {
      const input = parseControlPayload(MSG.sessionSwitchCancel, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.sessionSwitchCancel}: malformed payload`);
      if (typeof switchControl.cancelSessionSwitchIntent !== "function") {
        return errorPayload("unsupported-rpc", "daemon does not support Session switch intents");
      }
      return await switchControl.cancelSessionSwitchIntent(
        input.chatKey,
        input.sessionAlias,
        input.expectedRevision ?? input.controlRevision,
      );
    }
    case MSG.agentsList: {
      const input = parseControlPayload(MSG.agentsList, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.agentsList}: malformed payload`);
      if (input.instanceId && typeof control.listAgentsForInstance !== "function") {
        return errorPayload("unsupported-rpc", "remote agent discovery is unavailable");
      }
      const agents = typeof control.listAgentsForInstance === "function"
        ? await control.listAgentsForInstance(input.instanceId)
        : control.listAgents();
      return { agents };
    }
    case MSG.workspacesList:
      return { workspaces: control.listWorkspaces() };
    case MSG.workspacesCreate: {
      const input = parseControlPayload(MSG.workspacesCreate, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.workspacesCreate}: malformed payload`,
        );
      const name = typeof input.name === "string" ? input.name.trim() : "";
      const cwd = typeof input.cwd === "string" ? input.cwd.trim() : "";
      if (!name || !cwd)
        return errorPayload(
          "bad-request",
          "workspace name and cwd are required",
        );
      return {
        workspace: await control.createWorkspace(name, cwd, input.description),
      };
    }
    case MSG.agentsCatalog:
      return { agents: control.listAgentCatalog() };
    case MSG.agentsCreate: {
      const input = parseControlPayload(MSG.agentsCreate, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.agentsCreate}: malformed payload`,
        );
      const name = typeof input.name === "string" ? input.name.trim() : "";
      const driver =
        typeof input.driver === "string" ? input.driver.trim() : "";
      if (!name || !driver)
        return errorPayload(
          "bad-request",
          "agent name and driver are required",
        );
      return { agent: await control.createAgent(name, driver) };
    }
    case MSG.agentsRemove: {
      const input = parseControlPayload(MSG.agentsRemove, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.agentsRemove}: malformed payload`,
        );
      const name = typeof input.name === "string" ? input.name.trim() : "";
      if (!name) return errorPayload("bad-request", "agent name is required");
      await control.removeAgent(name);
      return { ok: true };
    }
    case MSG.workspacesRemove: {
      const input = parseControlPayload(MSG.workspacesRemove, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.workspacesRemove}: malformed payload`,
        );
      const name = typeof input.name === "string" ? input.name.trim() : "";
      if (!name)
        return errorPayload("bad-request", "workspace name is required");
      await control.removeWorkspace(name);
      return { ok: true };
    }
    case MSG.prompt: {
      const input = parseControlPayload(MSG.prompt, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.prompt}: malformed payload`,
        );
      return await control.prompt(input);
    }
    case MSG.promptCancel: {
      const input = parseControlPayload(MSG.promptCancel, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.promptCancel}: malformed payload`,
        );
      return {
        cancelled: control.cancelTurn(input.chatKey, input.sessionAlias),
      };
    }
    case MSG.queueCancel: {
      const input = parseControlPayload(MSG.queueCancel, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.queueCancel}: malformed payload`,
        );
      return control.cancelQueuedItem(
        input.chatKey,
        input.sessionAlias,
        input.itemId,
      );
    }
    case MSG.commandExecute: {
      const input = parseControlPayload(MSG.commandExecute, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.commandExecute}: malformed payload`,
        );
      return { output: await control.executeCommand(input) };
    }
    case MSG.scheduledList: {
      const input = parseControlPayload(MSG.scheduledList, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.scheduledList}: malformed payload`,
        );
      return {
        tasks: control
          .listScheduledTasks(input.chatKey)
          .map(scheduledTaskToDto),
      };
    }
    case MSG.scheduledCreate: {
      const input = parseControlPayload(MSG.scheduledCreate, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.scheduledCreate}: malformed payload`,
        );
      const ms = Date.parse(input.executeAt);
      if (Number.isNaN(ms))
        return errorPayload(
          "bad-request",
          "executeAt is not a valid ISO timestamp",
        );
      const task = await control.createScheduledTask({
        chatKey: input.chatKey,
        sessionAlias: input.sessionAlias,
        executeAt: new Date(ms),
        message: input.message,
      });
      return scheduledTaskToDto(task);
    }
    case MSG.scheduledCancel: {
      const input = parseControlPayload(MSG.scheduledCancel, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.scheduledCancel}: malformed payload`,
        );
      return {
        cancelled: await control.cancelScheduledTask(input.id, input.chatKey),
      };
    }
    case MSG.orchestrationList:
      return {
        tasks: (await control.listOrchestrationTasks()).map(
          orchestrationTaskToDto,
        ),
      };
    case MSG.orchestrationGet: {
      const input = parseControlPayload(MSG.orchestrationGet, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.orchestrationGet}: malformed payload`,
        );
      const task = await control.getOrchestrationTask(input.taskId);
      return { task: task ? orchestrationTaskToDto(task) : null };
    }
    case MSG.orchestrationCancel: {
      const input = parseControlPayload(MSG.orchestrationCancel, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.orchestrationCancel}: malformed payload`,
        );
      return orchestrationTaskToDto(
        await control.cancelOrchestrationTask({ taskId: input.taskId }),
      );
    }
    case MSG.fsList: {
      const input = parseControlPayload(MSG.fsList, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.fsList}: malformed payload`,
        );
      if (!input.workspace)
        return errorPayload("bad-request", "workspace is required");
      return await control.listDirectory(input.workspace, input.path); // DirListing ≅ FsListResult
    }
    case MSG.fsBrowse: {
      const input = parseControlPayload(MSG.fsBrowse, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.fsBrowse}: malformed payload`,
        );
      return await control.browseDirectories(input.path); // BrowseDirsResult ≅ FsBrowseResult
    }
    case MSG.fsRead: {
      const input = parseControlPayload(MSG.fsRead, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.fsRead}: malformed payload`,
        );
      if (!input.workspace || !input.path)
        return errorPayload("bad-request", "workspace and path are required");
      return await control.readWorkspaceFile(input.workspace, input.path); // FileContent ≅ FsReadResult
    }
    case MSG.fsDiff: {
      const input = parseControlPayload(MSG.fsDiff, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.fsDiff}: malformed payload`,
        );
      if (!input.workspace)
        return errorPayload("bad-request", "workspace is required");
      return await control.workspaceGitDiff(input.workspace, input.path); // WorkspaceDiff ≅ FsDiffResult
    }
    case MSG.gitStatus: {
      const input = parseControlPayload(MSG.gitStatus, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.gitStatus}: malformed payload`,
        );
      return await control.workspaceGitStatus(input.workspace);
    }
    case MSG.gitStage: {
      const input = parseControlPayload(MSG.gitStage, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.gitStage}: malformed payload`,
        );
      await control.gitStage(input.workspace, input.paths);
      return { ok: true };
    }
    case MSG.gitUnstage: {
      const input = parseControlPayload(MSG.gitUnstage, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.gitUnstage}: malformed payload`,
        );
      await control.gitUnstage(input.workspace, input.paths);
      return { ok: true };
    }
    case MSG.gitUntrack: {
      const input = parseControlPayload(MSG.gitUntrack, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.gitUntrack}: malformed payload`,
        );
      await control.gitUntrack(input.workspace, input.paths);
      return { ok: true };
    }
    case MSG.gitDiscard: {
      const input = parseControlPayload(MSG.gitDiscard, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.gitDiscard}: malformed payload`,
        );
      await control.gitDiscard(input.workspace, input.paths);
      return { ok: true };
    }
    case MSG.gitCommit: {
      const input = parseControlPayload(MSG.gitCommit, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.gitCommit}: malformed payload`,
        );
      return await control.gitCommit(input.workspace, input.message);
    }
    case MSG.gitFetch: {
      const input = parseControlPayload(MSG.gitFetch, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.gitFetch}: malformed payload`,
        );
      await control.gitFetch(input.workspace, input.remote);
      return { ok: true };
    }
    case MSG.gitPull: {
      const input = parseControlPayload(MSG.gitPull, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.gitPull}: malformed payload`,
        );
      await control.gitPull(input.workspace);
      return { ok: true };
    }
    case MSG.gitPush: {
      const input = parseControlPayload(MSG.gitPush, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.gitPush}: malformed payload`,
        );
      await control.gitPush(input.workspace, {
        ...(input.setUpstream !== undefined
          ? { setUpstream: input.setUpstream }
          : {}),
        ...(input.remote !== undefined ? { remote: input.remote } : {}),
      });
      return { ok: true };
    }
    case MSG.gitCheckout: {
      const input = parseControlPayload(MSG.gitCheckout, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.gitCheckout}: malformed payload`,
        );
      await control.gitCheckout(input.workspace, {
        branch: input.branch,
        ...(input.create !== undefined ? { create: input.create } : {}),
        ...(input.startPoint !== undefined
          ? { startPoint: input.startPoint }
          : {}),
      });
      return { ok: true };
    }
    case MSG.gitWorktreeCreate: {
      const input = parseControlPayload(MSG.gitWorktreeCreate, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.gitWorktreeCreate}: malformed payload`,
        );
      return await control.gitCreateWorktree(input.workspace, {
        workspaceName: input.workspaceName,
        branch: input.branch,
        ...(input.createBranch !== undefined
          ? { createBranch: input.createBranch }
          : {}),
        ...(input.startPoint !== undefined
          ? { startPoint: input.startPoint }
          : {}),
      });
    }
    case MSG.fsSearch: {
      const input = parseControlPayload(MSG.fsSearch, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.fsSearch}: malformed payload`,
        );
      if (!input.workspace)
        return errorPayload("bad-request", "workspace is required");
      return await control.searchWorkspace(input.workspace, {
        query: input.query ?? "",
        mode: input.mode,
        matchCase: input.matchCase,
        wholeWord: input.wholeWord,
        regex: input.regex,
        include: input.include,
        exclude: input.exclude,
        path: input.path,
      }); // SearchResult ≅ FsSearchResult
    }
    case MSG.fsCreate: {
      const i = parseControlPayload(MSG.fsCreate, payload);
      if (!i)
        return errorPayload(
          "invalid-payload",
          `${MSG.fsCreate}: malformed payload`,
        );
      if (!i.workspace || !i.path)
        return errorPayload("bad-request", "workspace and path are required");
      if (i.kind !== "file" && i.kind !== "dir")
        return errorPayload("bad-request", "kind must be file or dir");
      return await control.fsCreate(i.workspace, i.path, i.kind);
    }
    case MSG.fsRename: {
      const i = parseControlPayload(MSG.fsRename, payload);
      if (!i)
        return errorPayload(
          "invalid-payload",
          `${MSG.fsRename}: malformed payload`,
        );
      if (!i.workspace || !i.path || !i.newName)
        return errorPayload(
          "bad-request",
          "workspace, path and newName are required",
        );
      return await control.fsRename(i.workspace, i.path, i.newName);
    }
    case MSG.fsDelete: {
      const i = parseControlPayload(MSG.fsDelete, payload);
      if (!i)
        return errorPayload(
          "invalid-payload",
          `${MSG.fsDelete}: malformed payload`,
        );
      if (!i.workspace || !i.path)
        return errorPayload("bad-request", "workspace and path are required");
      return await control.fsDelete(i.workspace, i.path);
    }
    case MSG.fsCopy: {
      const i = parseControlPayload(MSG.fsCopy, payload);
      if (!i)
        return errorPayload(
          "invalid-payload",
          `${MSG.fsCopy}: malformed payload`,
        );
      if (!i.workspace || !i.path)
        return errorPayload("bad-request", "workspace and path are required");
      return await control.fsCopy(i.workspace, i.path);
    }
    case MSG.fsDownload: {
      const i = parseControlPayload(MSG.fsDownload, payload);
      if (!i)
        return errorPayload(
          "invalid-payload",
          `${MSG.fsDownload}: malformed payload`,
        );
      if (!i.workspace || !i.path)
        return errorPayload("bad-request", "workspace and path are required");
      return await control.fsDownload(i.workspace, i.path);
    }
    case MSG.fsWrite: {
      const i = parseControlPayload(MSG.fsWrite, payload);
      if (!i)
        return errorPayload(
          "invalid-payload",
          `${MSG.fsWrite}: malformed payload`,
        );
      if (!i.workspace || !i.path)
        return errorPayload("bad-request", "workspace and path are required");
      if (typeof i.content !== "string")
        return errorPayload("bad-request", "content must be a string");
      if (
        !i.expected ||
        typeof i.expected.mtimeMs !== "number" ||
        typeof i.expected.size !== "number"
      ) {
        return errorPayload(
          "bad-request",
          "expected {mtimeMs,size} is required",
        );
      }
      return await control.fsWrite(i.workspace, i.path, i.content, i.expected);
    }
    case MSG.conversationCompletionsGet: {
      const input = parseControlPayload(MSG.conversationCompletionsGet, payload);
      if (!input) return errorPayload("invalid-payload", "expected Conversation/Topic scope");
      if (typeof control.getConversationCompletions !== "function") return errorPayload("unsupported", "Direct completions require a newer daemon");
      return await control.getConversationCompletions(input);
    }
    case MSG.conversationRouterGet: {
      const input = parseControlPayload(MSG.conversationRouterGet, payload ?? {});
      if (!input) {
        return errorPayload(
          "invalid-payload",
          `${MSG.conversationRouterGet}: malformed payload`,
        );
      }
      return control.getConversationRouterAvailability();
    }
    case MSG.conversationRouterSet: {
      const input = parseControlPayload(MSG.conversationRouterSet, payload);
      if (!input) {
        return errorPayload(
          "invalid-payload",
          `${MSG.conversationRouterSet}: malformed payload`,
        );
      }
      return await control.setConversationRouterEnabled(input.enabled);
    }
    case MSG.conversationRouterUpdate: {
      const input = parseControlPayload(MSG.conversationRouterUpdate, payload);
      if (!input) {
        return errorPayload(
          "invalid-payload",
          `${MSG.conversationRouterUpdate}: malformed payload`,
        );
      }
      return await control.updateConversationRouter(input);
    }
    case MSG.jevGet: {
      const input = parseControlPayload(MSG.jevGet, payload ?? {});
      if (!input) {
        return errorPayload(
          "invalid-payload",
          `${MSG.jevGet}: malformed payload`,
        );
      }
      if (typeof control.getJevSettings !== "function") return errorPayload("unsupported", "Jev settings require a newer daemon");
      return await control.getJevSettings();
    }
    case MSG.jevUpdate: {
      const input = parseControlPayload(MSG.jevUpdate, payload);
      if (!input) {
        return errorPayload(
          "invalid-payload",
          `${MSG.jevUpdate}: malformed payload`,
        );
      }
      if (typeof control.updateJevSettings !== "function") return errorPayload("unsupported", "Jev settings require a newer daemon");
      return await control.updateJevSettings(input);
    }
    case MSG.jevTest: {
      const input = parseControlPayload(MSG.jevTest, payload ?? {});
      if (!input) {
        return errorPayload(
          "invalid-payload",
          `${MSG.jevTest}: malformed payload`,
        );
      }
      if (typeof control.testJevConnection !== "function") return errorPayload("unsupported", "Jev settings require a newer daemon");
      return await control.testJevConnection(input);
    }
    case MSG.terminalSettingsGet: {
      const input = parseControlPayload(MSG.terminalSettingsGet, payload);
      if (!input) return errorPayload("invalid-payload", "expected empty terminal settings payload");
      if (typeof control.getTerminalSettings !== "function") return errorPayload("unsupported", "Relay terminal settings are unavailable in this embedding");
      return await control.getTerminalSettings();
    }
    case MSG.terminalSettingsUpdate: {
      const input = parseControlPayload(MSG.terminalSettingsUpdate, payload);
      if (!input) return errorPayload("invalid-payload", "expected terminal settings enabled boolean");
      if (typeof control.updateTerminalSettings !== "function") return errorPayload("unsupported", "Relay terminal settings are unavailable in this embedding");
      return await control.updateTerminalSettings(input.enabled);
    }
    case MSG.filesSettingsGet: {
      const input = parseControlPayload(MSG.filesSettingsGet, payload);
      if (!input) return errorPayload("invalid-payload", "expected empty files settings payload");
      if (typeof control.getFilesSettings !== "function") return errorPayload("unsupported", "File write settings require a newer daemon");
      return await control.getFilesSettings();
    }
    case MSG.filesSettingsUpdate: {
      const input = parseControlPayload(MSG.filesSettingsUpdate, payload);
      if (!input) return errorPayload("invalid-payload", "expected files settings enabled boolean");
      if (typeof control.updateFilesSettings !== "function") return errorPayload("unsupported", "File write settings require a newer daemon");
      return await control.updateFilesSettings(input.enabled);
    }
    case MSG.agentsCapabilitiesGet: {
      const input = parseControlPayload(MSG.agentsCapabilitiesGet, payload);
      if (!input) {
        return errorPayload(
          "invalid-payload",
          `${MSG.agentsCapabilitiesGet}: malformed payload`,
        );
      }
      return await control.getAgentCapabilities({
        agent: input.agent,
        workspace: input.workspace,
        ...(input.botId !== undefined ? { botId: input.botId } : {}),
        ...(input.probe !== undefined ? { probe: input.probe } : {}),
        ...(input.instanceId !== undefined ? { instanceId: input.instanceId } : {}),
      });
    }
    case MSG.sessionModelGet: {
      const input = parseControlPayload(MSG.sessionModelGet, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.sessionModelGet}: malformed payload`,
        );
      if (!input.sessionAlias)
        return errorPayload("bad-request", "sessionAlias is required");
      return await control.getSessionModel(
        input.chatKey,
        input.sessionAlias,
        input.refresh !== undefined ? { refresh: input.refresh } : undefined,
      ); // ≅ SessionModelResult
    }
    case MSG.sessionModelSet: {
      const input = parseControlPayload(MSG.sessionModelSet, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.sessionModelSet}: malformed payload`,
        );
      if (!input.sessionAlias || !input.modelId)
        return errorPayload(
          "bad-request",
          "sessionAlias and modelId are required",
        );
      const result =
        deadlineAt === undefined
          ? await control.setSessionModel(
              input.chatKey,
              input.sessionAlias,
              input.modelId,
            )
          : await control.setSessionModel(
              input.chatKey,
              input.sessionAlias,
              input.modelId,
              { deadlineAt },
            );
      return {
        ok: result.applied,
        current: result.current ?? null,
        ...(result.pending ? { pending: true } : {}),
      };
    }
    case MSG.sessionEffortGet: {
      const input = parseControlPayload(MSG.sessionEffortGet, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.sessionEffortGet}: malformed payload`,
        );
      if (!input.sessionAlias)
        return errorPayload("bad-request", "sessionAlias is required");
      return await control.getSessionEffort(input.chatKey, input.sessionAlias);
    }
    case MSG.sessionEffortSet: {
      const input = parseControlPayload(MSG.sessionEffortSet, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.sessionEffortSet}: malformed payload`,
        );
      if (!input.sessionAlias || !input.effort)
        return errorPayload(
          "bad-request",
          "sessionAlias and effort are required",
        );
      const result = await control.setSessionEffort(
        input.chatKey,
        input.sessionAlias,
        input.effort,
      );
      return { ok: result.applied, current: result.current ?? null };
    }
    case MSG.terminalCreate: {
      const input = parseControlPayload(MSG.terminalCreate, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.terminalCreate}: malformed payload`,
        );
      if (!input.sessionAlias)
        return errorPayload("bad-request", "sessionAlias is required");
      return await control.createTerminal(
        input.chatKey,
        input.sessionAlias,
        input.cols ?? 80,
        input.rows ?? 24,
      );
    }
    case MSG.terminalAttach: {
      const input = parseControlPayload(MSG.terminalAttach, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.terminalAttach}: malformed payload`,
        );
      if (!input.terminalId)
        return errorPayload("bad-request", "terminalId is required");
      return control.attachTerminal(input.terminalId);
    }
    case MSG.agentMessageDeliver: {
      const input = payload as AgentMessageDeliverPayload | undefined;
      if (
        !input ||
        typeof input !== "object" ||
        !input.targetEndpointId ||
        !input.content
      ) {
        return errorPayload(
          "invalid-payload",
          `${MSG.agentMessageDeliver}: malformed payload`,
        );
      }
      if (
        "deliverAgentMessage" in control &&
        typeof (
          control as unknown as {
            deliverAgentMessage: (i: unknown) => Promise<unknown>;
          }
        ).deliverAgentMessage === "function"
      ) {
        try {
          return await (
            control as unknown as {
              deliverAgentMessage: (i: unknown) => Promise<unknown>;
            }
          ).deliverAgentMessage(input);
        } catch (error) {
          const code = (error as Error & { code?: string }).code ?? "DELIVERY_FAILED";
          return errorPayload(code, (error as Error).message);
        }
      }
      return errorPayload(
        "ROUTE_UNAVAILABLE",
        "Remote agent message delivery is not implemented in this connector runtime",
      );
    }
    case MSG.agentMessageCompletion: {
      const input = payload as AgentMessageCompletionPayload | undefined;
      if (
        !input ||
        typeof input !== "object" ||
        !input.requestMessageId ||
        !input.source ||
        !input.target ||
        !input.status
      ) {
        return errorPayload(
          "invalid-payload",
          `${MSG.agentMessageCompletion}: malformed payload`,
        );
      }
      if (
        "deliverPeerCompletion" in control &&
        typeof (
          control as unknown as {
            deliverPeerCompletion: (i: unknown) => Promise<unknown>;
          }
        ).deliverPeerCompletion === "function"
      ) {
        try {
          return await (
            control as unknown as {
              deliverPeerCompletion: (i: unknown) => Promise<unknown>;
            }
          ).deliverPeerCompletion(input);
        } catch (error) {
          const code = (error as Error & { code?: string }).code ?? "DELIVERY_FAILED";
          return errorPayload(code, (error as Error).message);
        }
      }
      return errorPayload(
        "ROUTE_UNAVAILABLE",
        "Remote peer completion delivery is not implemented in this connector runtime",
      );
    }
    case MSG.upload: {
      const input = parseControlPayload(MSG.upload, payload);
      if (!input)
        return errorPayload(
          "invalid-payload",
          `${MSG.upload}: malformed payload`,
        );
      if (!input.filename || !input.content || !input.mimeType) {
        return errorPayload(
          "bad-request",
          "filename, content and mimeType are required",
        );
      }
      return await control.uploadFile(input);
    }
    case MSG.botsList:
      return { bots: control.listBots() };
    case MSG.botsGet: {
      const input = parseControlPayload(MSG.botsGet, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.botsGet}: malformed payload`);
      return { bot: control.getBot(input.id) };
    }
    case MSG.botsCreate: {
      if (payload && typeof payload === "object" && "avatar" in payload
        && payload.avatar !== undefined && !isBotAvatarWriteConfig(payload.avatar)) {
        return errorPayload("avatar_invalid", "bot avatar must be a valid version 1 avatar configuration");
      }
      const input = parseControlPayload(MSG.botsCreate, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.botsCreate}: malformed payload`);
      return { bot: await control.createBot(input) };
    }
    case MSG.botsUpdate: {
      if (payload && typeof payload === "object" && "avatar" in payload
        && payload.avatar !== undefined && payload.avatar !== null && !isBotAvatarWriteConfig(payload.avatar)) {
        return errorPayload("avatar_invalid", "bot avatar must be a valid version 1 avatar configuration");
      }
      const input = parseControlPayload(MSG.botsUpdate, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.botsUpdate}: malformed payload`);
      const { id, ...patch } = input;
      return { bot: await control.updateBot(id, patch) };
    }
    case MSG.botsDelete: {
      const input = parseControlPayload(MSG.botsDelete, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.botsDelete}: malformed payload`);
      return await control.deleteBot(input.id);
    }
    case MSG.botsRemovePreview: {
      const input = parseControlPayload(MSG.botsRemovePreview, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.botsRemovePreview}: malformed payload`);
      return { impact: await control.previewBotRemoval(input.id) };
    }
    case MSG.botsRemove: {
      const input = parseControlPayload(MSG.botsRemove, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.botsRemove}: malformed payload`);
      return await control.removeBot({
        botId: input.id,
        requestId: input.requestId,
        previewRevision: input.previewRevision,
        ...(input.clearDirectHistory !== undefined ? { clearDirectHistory: input.clearDirectHistory } : {}),
        ...(input.releaseDirectBindings !== undefined ? { releaseDirectBindings: input.releaseDirectBindings } : {}),
        ...(input.deleteDedicatedWorkspace !== undefined ? { deleteDedicatedWorkspace: input.deleteDedicatedWorkspace } : {}),
      });
    }
    case MSG.lifecycleOperationsGet: {
      const input = parseControlPayload(MSG.lifecycleOperationsGet, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.lifecycleOperationsGet}: malformed payload`);
      return { operation: control.getLifecycleOperation(input.id) };
    }
    case MSG.conversationsList: {
      const input = parseControlPayload(MSG.conversationsList, payload ?? {});
      if (!input) return errorPayload("invalid-payload", `${MSG.conversationsList}: malformed payload`);
      return {
        conversations: control.listConversations(
          input.botId ? { botId: input.botId } : undefined,
        ),
      };
    }
    case MSG.conversationsGet: {
      const input = parseControlPayload(MSG.conversationsGet, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.conversationsGet}: malformed payload`);
      return { conversation: control.getConversation(input.conversationId) };
    }
    case MSG.topicsList: {
      const input = parseControlPayload(MSG.topicsList, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.topicsList}: malformed payload`);
      return { topics: control.listTopics(input.conversationId) };
    }
    case MSG.topicsCreate: {
      const input = parseControlPayload(MSG.topicsCreate, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.topicsCreate}: malformed payload`);
      return { topic: await control.createTopic(input.conversationId, input.title, { maxConcurrentMemberTurns: input.maxConcurrentMemberTurns }) };
    }
    case MSG.topicsUpdate: {
      const input = parseControlPayload(MSG.topicsUpdate, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.topicsUpdate}: malformed payload`);
      return { topic: await control.updateTopic(input.conversationId, input.topicId, input.title) };
    }
    case MSG.topicsArchive: {
      const input = parseControlPayload(MSG.topicsArchive, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.topicsArchive}: malformed payload`);
      return { topic: await control.archiveTopic(input.conversationId, input.topicId) };
    }
    case MSG.topicsRestore: {
      const input = parseControlPayload(MSG.topicsRestore, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.topicsRestore}: malformed payload`);
      return { topic: await control.restoreTopic(input.conversationId, input.topicId) };
    }
    case MSG.topicsTeardown: {
      const input = parseControlPayload(MSG.topicsTeardown, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.topicsTeardown}: malformed payload`);
      return await control.teardownTopic(input.conversationId, input.topicId, {
        requestId: input.requestId,
        ...(input.releaseBindings !== undefined ? { releaseBindings: input.releaseBindings } : {}),
      });
    }
    case MSG.topicsClear: {
      const input = parseControlPayload(MSG.topicsClear, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.topicsClear}: malformed payload`);
      return await control.clearTopic(input.conversationId, input.topicId, {
        requestId: input.requestId,
        confirm: true,
        ...(input.releaseBindings !== undefined ? { releaseBindings: input.releaseBindings } : {}),
      });
    }
    case MSG.topicsPreview: {
      const input = parseControlPayload(MSG.topicsPreview, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.topicsPreview}: malformed payload`);
      return { impact: control.previewTopic(input.conversationId, input.topicId) };
    }
    case MSG.topicsSwitchSet: {
      const input = parseControlPayload(MSG.topicsSwitchSet, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.topicsSwitchSet}: malformed payload`);
      if (typeof switchControl.setTopicSwitchIntent !== "function") {
        return errorPayload("unsupported-rpc", "daemon does not support Topic switch intents");
      }
      return await switchControl.setTopicSwitchIntent(
        input.conversationId,
        input.topicId,
        { ...input.target, ...(input.targetInstanceId ? { instanceId: input.targetInstanceId } : {}) },
        input.reason,
      );
    }
    case MSG.topicsSwitchCancel: {
      const input = parseControlPayload(MSG.topicsSwitchCancel, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.topicsSwitchCancel}: malformed payload`);
      if (typeof switchControl.cancelTopicSwitchIntent !== "function") {
        return errorPayload("unsupported-rpc", "daemon does not support Topic switch intents");
      }
      return await switchControl.cancelTopicSwitchIntent(
        input.conversationId,
        input.topicId,
        input.expectedRevision ?? input.controlRevision,
      );
    }
    case MSG.groupsCreate: {
      const input = parseControlPayload(MSG.groupsCreate, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.groupsCreate}: malformed payload`);
      return { group: await control.createGroup(input) };
    }
    case MSG.groupsUpdate: {
      const input = parseControlPayload(MSG.groupsUpdate, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.groupsUpdate}: malformed payload`);
      return { group: await control.updateGroup(input.id, input) };
    }
    case MSG.groupsDelete: {
      const input = parseControlPayload(MSG.groupsDelete, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.groupsDelete}: malformed payload`);
      return await control.deleteGroup(input.id);
    }
    case MSG.groupsGet: {
      const input = parseControlPayload(MSG.groupsGet, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.groupsGet}: malformed payload`);
      return { group: control.getGroup(input.id) };
    }
    case MSG.groupsList: {
      const input = parseControlPayload(MSG.groupsList, payload ?? {});
      if (!input) return errorPayload("invalid-payload", `${MSG.groupsList}: malformed payload`);
      return { groups: control.listGroups() };
    }
    case MSG.groupTopicsCreate: {
      const input = parseControlPayload(MSG.groupTopicsCreate, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.groupTopicsCreate}: malformed payload`);
      return { topic: await control.createGroupTopic(input.conversationId, input.title, input.target, { maxConcurrentMemberTurns: input.maxConcurrentMemberTurns }) };
    }
    case MSG.groupTopicsSetIsolation: {
      const input = parseControlPayload(MSG.groupTopicsSetIsolation, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.groupTopicsSetIsolation}: malformed payload`);
      if (typeof control.setGroupTopicIsolation !== "function") {
        return errorPayload("unsupported-rpc", "daemon does not support Group topic isolation switching");
      }
      return { topic: await control.setGroupTopicIsolation(input.conversationId, input.topicId, input.isolation) };
    }
    case MSG.groupTopicsArchive: {
      const input = parseControlPayload(MSG.groupTopicsArchive, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.groupTopicsArchive}: malformed payload`);
      return { topic: await control.archiveGroupTopic(input.conversationId, input.topicId) };
    }
    case MSG.groupTopicsTeardown: {
      const input = parseControlPayload(MSG.groupTopicsTeardown, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.groupTopicsTeardown}: malformed payload`);
      return await control.teardownGroupTopic(input.conversationId, input.topicId);
    }
    case MSG.groupTopicsFork: {
      const input = parseControlPayload(MSG.groupTopicsFork, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.groupTopicsFork}: malformed payload`);
      if (typeof control.forkGroupTopic !== "function") {
        return errorPayload("unsupported-rpc", "daemon does not support Group topic forking");
      }
      return { topic: await control.forkGroupTopic(input) };
    }
    case MSG.directTopicsFork: {
      const input = parseControlPayload(MSG.directTopicsFork, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.directTopicsFork}: malformed payload`);
      if (typeof control.forkDirectTopic !== "function") {
        return errorPayload("unsupported-rpc", "daemon does not support Direct topic forking");
      }
      return { topic: await control.forkDirectTopic(input) };
    }
    case MSG.conversationPrompt:
    case MSG.conversationPromptWithPolicy: {
      const policyOperation = envelope.type === MSG.conversationPromptWithPolicy;
      const input = policyOperation ? parseControlPayload(MSG.conversationPromptWithPolicy, payload) : parseControlPayload(MSG.conversationPrompt, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.conversationPrompt}: malformed payload`);
      if (input.agentMentions?.length && typeof control.getConversationCompletions !== "function") {
        return errorPayload("unsupported-agent-mentions", "daemon does not support durable Direct references");
      }
      const publicInput = {
        ...(policyOperation && "memberPolicies" in input ? { memberPolicies: input.memberPolicies } : {}),
        conversationId: input.conversationId,
        topicId: input.topicId,
        requestId: input.requestId,
        text: input.text,
        ...(input.media !== undefined ? { media: input.media } : {}),
        ...(input.agentMentions !== undefined ? { agentMentions: input.agentMentions } : {}),
        ...(input.target ? { target: input.target } : {}),
      };
      const ingress = readHubHumanIngress(payload);
      if (policyOperation) {
        if (!("memberPolicies" in publicInput) || typeof control.promptConversationWithPolicy !== "function") {
          return errorPayload("unsupported-effect-policy", "daemon does not support policy-aware Conversation execution");
        }
        const policyInput = { ...publicInput, memberPolicies: publicInput.memberPolicies as { botId: string; filesystem: "read-only" | "read-write" }[] };
        if (ingress) {
          if (!trustedConversationPolicyPrompt) {
            return errorPayload("unsupported-effect-policy", "trusted policy-aware Conversation ingress is not configured");
          }
          return await trustedConversationPolicyPrompt(policyInput, ingress);
        }
        return await control.promptConversationWithPolicy(policyInput);
      }
      if (ingress && trustedConversationPrompt) return await trustedConversationPrompt(publicInput, ingress);
      return await control.promptConversation(publicInput);
    }
    case MSG.conversationBindingsList: {
      if (!parseControlPayload(MSG.conversationBindingsList, payload ?? {})) {
        return errorPayload("invalid-payload", `${MSG.conversationBindingsList}: malformed payload`);
      }
      return { bindings: control.listConversationBindings() };
    }
    case MSG.conversationBindingsSet: {
      const input = parseControlPayload(MSG.conversationBindingsSet, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.conversationBindingsSet}: malformed payload`);
      return { binding: await control.bindConversation(input) };
    }
    case MSG.conversationBindingsDelete: {
      const input = parseControlPayload(MSG.conversationBindingsDelete, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.conversationBindingsDelete}: malformed payload`);
      await control.unbindConversation(input.chatKey);
      return { ok: true };
    }
    case MSG.conversationHistory: {
      const input = parseControlPayload(MSG.conversationHistory, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.conversationHistory}: malformed payload`);
      return control.conversationHistory({
        conversationId: input.conversationId,
        topicId: input.topicId,
        ...(input.afterSeq !== undefined ? { afterSeq: input.afterSeq } : {}),
        ...(input.beforeSeq !== undefined ? { beforeSeq: input.beforeSeq } : {}),
        ...(input.limit !== undefined ? { limit: input.limit } : {}),
        ...(input.direction !== undefined ? { direction: input.direction } : {}),
      });
    }
    case MSG.conversationTimeline: {
      const input = parseControlPayload(MSG.conversationTimeline, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.conversationTimeline}: malformed payload`);
      if (typeof control.conversationTimeline !== "function") {
        return errorPayload("unsupported-rpc", "daemon does not support the Conversation timeline");
      }
      return control.conversationTimeline({
        conversationId: input.conversationId,
        topicId: input.topicId,
        ...(input.afterSeq !== undefined ? { afterSeq: input.afterSeq } : {}),
        ...(input.beforeSeq !== undefined ? { beforeSeq: input.beforeSeq } : {}),
        ...(input.limit !== undefined ? { limit: input.limit } : {}),
        ...(input.direction !== undefined ? { direction: input.direction } : {}),
      });
    }
    case MSG.runsGet: {
      const input = parseControlPayload(MSG.runsGet, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.runsGet}: malformed payload`);
      return { run: control.getRun(input.runId) };
    }
    case MSG.runsDetailsBatch: {
      const input = parseControlPayload(MSG.runsDetailsBatch, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.runsDetailsBatch}: malformed payload`);
      if (typeof control.getRunDetailsBatch !== "function") return errorPayload("unsupported-rpc", "daemon does not support Run history details");
      return control.getRunDetailsBatch(input);
    }
    case MSG.runsTraceGet: {
      const input = parseControlPayload(MSG.runsTraceGet, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.runsTraceGet}: malformed payload`);
      if (typeof control.getRunTrace !== "function") return errorPayload("unsupported-rpc", "daemon does not support Run traces");
      return control.getRunTrace(input);
    }
    case MSG.conversationWorktree: {
      const input = parseControlPayload(MSG.conversationWorktree, payload);
      if (!input) return errorPayload("invalid-payload", "malformed worktree operation");
      if (typeof control.operateConversationWorktree !== "function") return errorPayload("unsupported-worktree-operation", "daemon does not support Conversation worktrees");
      return { worktree: await control.operateConversationWorktree(input) };
    }
    case MSG.runsList: {
      const input = parseControlPayload(MSG.runsList, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.runsList}: malformed payload`);
      const limit = input.limit === undefined
        ? undefined
        : Math.min(200, Math.max(1, Math.floor(input.limit)));
      const listed = control.listTopicRuns(input.conversationId, input.topicId, limit) as { runs: unknown[]; activeRunId?: string; activeRun?: unknown };
      return {
        conversationId: input.conversationId,
        topicId: input.topicId,
        runs: listed.runs,
        ...(typeof listed.activeRunId === "string" ? { activeRunId: listed.activeRunId } : {}),
        ...(listed.activeRun && typeof listed.activeRun === "object" ? { activeRun: listed.activeRun } : {}),
      };
    }
    case MSG.runsCancel: {
      const input = parseControlPayload(MSG.runsCancel, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.runsCancel}: malformed payload`);
      return { run: await control.cancelRun(input.runId) };
    }
    case MSG.runsCancelMember: {
      const input = parseControlPayload(MSG.runsCancelMember, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.runsCancelMember}: malformed payload`);
      if (typeof control.cancelMemberTurn !== "function") return errorPayload("unsupported-rpc", "daemon does not support scoped MemberTurn cancellation");
      return { run: await control.cancelMemberTurn(input.runId, input.memberTurnId) };
    }
    case MSG.runsPause: {
      const input = parseControlPayload(MSG.runsPause, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.runsPause}: malformed payload`);
      if (typeof control.pauseRun !== "function") return errorPayload("unsupported-rpc", "daemon does not support pausing Runs");
      return control.pauseRun(input);
    }
    case MSG.runsResume: {
      const input = parseControlPayload(MSG.runsResume, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.runsResume}: malformed payload`);
      if (typeof control.resumeRun !== "function") return errorPayload("unsupported-rpc", "daemon does not support resuming Runs");
      return control.resumeRun(input);
    }
    case MSG.runsAbandon: {
      const input = parseControlPayload(MSG.runsAbandon, payload);
      if (!input) return errorPayload("invalid-payload", `${MSG.runsAbandon}: malformed payload`);
      if (typeof control.abandonRun !== "function") return errorPayload("unsupported-rpc", "daemon does not support abandoning an unknown Run result");
      return { run: await control.abandonRun(input) };
    }
    default:
      return errorPayload(
        "unknown-type",
        `unsupported rpc type: ${envelope.type}`,
      );
    }
  }

// Map recovered native-session history (neutral core shape) to wire rows. User turns
// become plain `in` rows; agent turns carry the ordered transcript (text / reasoning /
// tool) plus the flat fallbacks, reusing the same tool-step presentation as live turns.
// Exported because the dashboard's on-demand history read (control.sessions.history)
// must produce the SAME rows as this event: two mappings drifted apart once already,
// and the narrower one dropped every tool step.
export function historyMessagesToRows(
  messages: Extract<
    Parameters<Parameters<PublicControlService["events"]["subscribe"]>[0]>[0],
    { type: "session-history" }
  >["messages"],
): SessionHistoryRowDto[] {
  return messages.map((m) => {
    if (m.role === "user") return { direction: "in", text: m.text };
    const parts: NonNullable<SessionHistoryRowDto["structured"]>["parts"] = [];
    const toolSteps: NonNullable<
      SessionHistoryRowDto["structured"]
    >["toolSteps"] = [];
    const reasoningChunks: string[] = [];
    for (const p of m.parts ?? []) {
      if (p.kind === "text") parts!.push({ type: "text", text: p.text });
      // Skip blank reasoning parts so an imported native session never seeds an empty
      // reasoning block (same invariant the live-turn path enforces in relay/server.ts).
      else if (p.kind === "reasoning") {
        if (!p.text.trim()) continue;
        parts!.push({ type: "reasoning", text: p.text });
        reasoningChunks.push(p.text);
      } else if (p.kind === "tool") {
        const step = toolUseEventToStepDto(p.tool);
        parts!.push({ type: "tool", step });
        toolSteps!.push(step);
      }
    }
    const hasStructured =
      toolSteps!.length > 0 || reasoningChunks.length > 0 || parts!.length > 0;
    const structured = hasStructured
      ? {
          ...(toolSteps!.length ? { toolSteps } : {}),
          ...(reasoningChunks.length
            ? { reasoning: reasoningChunks.join("\n") }
            : {}),
          ...(parts!.length ? { parts } : {}),
        }
      : undefined;
    return {
      direction: "out" as const,
      text: m.text,
      ...(structured ? { structured } : {}),
    };
  });
}

/** Routes hub→connector downward terminal event frames to the PublicControlService. Fire-and-forget. */
export function dispatchControlEvent(
  control: PublicControlService,
  envelope: RelayEnvelope,
): void {
  const p = (envelope.payload ?? {}) as {
    terminalId?: string;
    data?: string;
    cols?: number;
    rows?: number;
  };
  if (!p.terminalId) return;
  switch (envelope.type) {
    case MSG.terminalInput:
      if (typeof p.data === "string")
        control.writeTerminal(p.terminalId, p.data);
      return;
    case MSG.terminalResize:
      if (typeof p.cols === "number" && typeof p.rows === "number")
        control.resizeTerminal(p.terminalId, p.cols, p.rows);
      return;
    case MSG.terminalClose:
      control.closeTerminal(p.terminalId);
      return;
    default:
      return;
  }
}

function toDisplaySessionAlias(internalAlias: string): string {
  const colon = internalAlias.indexOf(":");
  return colon >= 0 ? internalAlias.slice(colon + 1) : internalAlias;
}

export function subscribeControlEvents(
  control: PublicControlService,
  sendEvent: (type: string, payload: unknown) => void,
): () => void {
  return control.events.subscribe((event) => {
    if ("conversation" in event && event.conversation && control.isPrivateConversationTopic?.(event.conversation.topicId)) return;
    if (event.type === "queue-overflow-tip") {
      sendEvent(MSG.instanceNotice, {
        kind: "queue-overflow",
        text: event.text,
        chatKey: event.chatKey,
      });
      return;
    }
    if (event.type === "tool-event") {
      sendEvent(MSG.instanceEvent, {
        event: {
          type: "tool-event",
          chatKey: event.chatKey,
          sessionAlias: toDisplaySessionAlias(event.sessionAlias),
          step: toolUseEventToStepDto(event.event),
          ...(event.conversation ? { conversation: event.conversation } : {}),
        },
      });
      return;
    }
    if (event.type === "session-history") {
      sendEvent(MSG.instanceEvent, {
        event: {
          type: "session-history",
          chatKey: event.chatKey,
          sessionAlias: toDisplaySessionAlias(event.sessionAlias),
          messages: historyMessagesToRows(event.messages),
        },
      });
      return;
    }
    if ("sessionAlias" in event && typeof event.sessionAlias === "string") {
      // sessionAlias on a conversation-correlated event is legacy transport
      // plumbing for old clients. Product liveness / ownership / routing use
      // event.conversation (runId / memberTurnId), never this display alias.
      sendEvent(MSG.instanceEvent, {
        event: {
          ...event,
          sessionAlias: toDisplaySessionAlias(event.sessionAlias),
        },
      });
      return;
    }
    sendEvent(MSG.instanceEvent, { event });
  });
}
