import { parseStoredBotAvatar } from "@ganglion/xacpx-relay-protocol";
import { randomUUID } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";

import { parseBotRemovalRecord, type BotRemovalRecord } from "../bots/bot-removal";
import { isDedicatedWorkspaceMarker } from "../bots/bot-types";
import type { BotProfile, BotRuntimeBinding } from "../bots/bot-types";
import type { ConversationRecord, ConversationTopic } from "../conversations/conversation-types";
import { classifyConversationRoot } from "../conversations/conversation-roots";
import { isMemberConcurrencyLimit } from "../conversations/conversation-scheduling-policy";
import { writePrivateFileAtomic } from "../util/private-file.js";
import { createEmptyState, type AppState, type LogicalSession, type LogicalSessionOwner } from "./types";
import { createDirectConversationId, createScopedGroupMemberBindingId } from "../domain/ids";
import type { ScheduledTaskRecord, ScheduledTaskStatus } from "../scheduled/scheduled-types";
import {
  createEmptyOrchestrationState,
  type OrchestrationCorrectionPendingRecord,
  type OrchestrationCoordinatorQuestionStateRecord,
  type OrchestrationCoordinatorRouteContextRecord,
  type ExternalCoordinatorRecord,
  type OrchestrationGroupRecord,
  type OrchestrationHumanQuestionPackageMessageRecord,
  type OrchestrationHumanQuestionPackageRecord,
  type OrchestrationOpenQuestionRecord,
  type OrchestrationReviewPendingRecord,
  type OrchestrationSourceKind,
  type OrchestrationState,
  type OrchestrationTaskRecord,
  type OrchestrationTaskEventRecord,
  type OrchestrationTaskStatus,
  type OrchestrationQueuedQuestionRecord,
  type WorkerBindingRecord,
} from "../orchestration/orchestration-types";
import { sameCoordinatorSession } from "../orchestration/coordinator-identity";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Format version written on every save. The parser tolerates files without it
 * (older releases) and ignores it on load; no migration chain exists yet.
 */
export const STATE_FILE_VERSION = 1;

/** A record or section that was skipped/repaired while loading state.json. */
export interface StateLoadDroppedRecord {
  section: string;
  key: string;
  reason: string;
}

export interface StateLoadReport {
  dropped: StateLoadDroppedRecord[];
  /**
   * Legacy records that were assigned a stable identity during load. Kept
   * separate from {@link dropped}: a migrated record is healthy and survives,
   * a dropped record is corrupt and was removed.
   */
  migrated?: StateLoadDroppedRecord[];
  /** Backup copy of the original file, written because records were dropped. */
  quarantinePath?: string;
  /** Unreadable original renamed aside (whole-file JSON corruption). */
  corruptPath?: string;
  /** Best-effort backup/rename failure; load still returned the cleaned state. */
  backupError?: string;
}

/**
 * A section that must be an object map. A wrong-typed section degrades to an
 * empty map (and is reported) instead of bricking the whole load; a missing
 * section is simply empty (older files legitimately omit newer sections).
 */
function sectionRecord(
  value: unknown,
  section: string,
  dropped: StateLoadDroppedRecord[],
): Record<string, unknown> {
  if (value === undefined) {
    return {};
  }
  if (!isRecord(value)) {
    dropped.push({
      section,
      key: "",
      reason: `field "${section}" is not an object; reset to empty`,
    });
    return {};
  }
  return value;
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === "string";
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function isOptionalBoolean(value: unknown): value is boolean | undefined {
  return value === undefined || typeof value === "boolean";
}

function isAgentEndpointId(value: unknown): value is string {
  return (
    typeof value === "string"
    && /^endpoint_[A-Za-z0-9_-]{1,128}$/.test(value)
  );
}

function createAgentEndpointId(): string {
  return "endpoint_" + randomUUID();
}

function isTaskStatus(value: unknown): value is OrchestrationTaskStatus {
  return (
    value === "needs_confirmation" ||
    value === "queued" ||
    value === "running" ||
    value === "blocked" ||
    value === "waiting_for_human" ||
    value === "completed" ||
    value === "failed" ||
    value === "cancelled"
  );
}

function isSourceKind(value: unknown): value is OrchestrationSourceKind {
  return value === "human" || value === "coordinator" || value === "worker";
}

function isOptionalNumber(value: unknown): value is number | undefined {
  return value === undefined || typeof value === "number";
}

function isTaskEventRecord(value: unknown): value is OrchestrationTaskEventRecord {
  if (!isRecord(value)) {
    return false;
  }

  return (
    typeof value.seq === "number" &&
    isString(value.at) &&
    (
      value.type === "created" ||
      value.type === "progress" ||
      value.type === "status_changed" ||
      value.type === "attention_required" ||
      value.type === "cancel_requested"
    ) &&
    (value.status === undefined || isTaskStatus(value.status)) &&
    isOptionalString(value.summary) &&
    isOptionalString(value.message)
  );
}

function isOpenQuestionRecord(value: unknown): value is OrchestrationOpenQuestionRecord {
  if (!isRecord(value)) {
    return false;
  }

  return (
    isString(value.questionId) &&
    isString(value.question) &&
    isString(value.whyBlocked) &&
    isString(value.whatIsNeeded) &&
    isString(value.askedAt) &&
    (value.status === "open" || value.status === "answered" || value.status === "superseded") &&
    isOptionalString(value.answeredAt) &&
    (value.answerSource === undefined || value.answerSource === "coordinator" || value.answerSource === "human") &&
    isOptionalString(value.answerText) &&
    isOptionalString(value.packageId) &&
    isOptionalString(value.lastWakeError) &&
    isOptionalString(value.lastResumeError)
  );
}

function isReviewPendingRecord(value: unknown): value is OrchestrationReviewPendingRecord {
  if (!isRecord(value)) {
    return false;
  }

  return (
    isString(value.reviewId) &&
    value.reason === "misrouted_answer" &&
    isString(value.createdAt) &&
    isString(value.resultId) &&
    isString(value.resultText)
  );
}

function isCorrectionPendingRecord(value: unknown): value is OrchestrationCorrectionPendingRecord {
  if (!isRecord(value)) {
    return false;
  }

  return isString(value.requestedAt) && value.reason === "misrouted_answer";
}

function isTaskRecord(value: unknown): value is OrchestrationTaskRecord {
  if (!isRecord(value)) {
    return false;
  }

  return (
    isString(value.taskId) &&
    isString(value.sourceHandle) &&
    isSourceKind(value.sourceKind) &&
    isString(value.coordinatorSession) &&
    isOptionalString(value.workerSession) &&
    isString(value.workspace) &&
    isOptionalString(value.cwd) &&
    isString(value.targetAgent) &&
    isOptionalString(value.role) &&
    isString(value.task) &&
    isTaskStatus(value.status) &&
    isString(value.summary) &&
    isString(value.resultText) &&
    isString(value.createdAt) &&
    isString(value.updatedAt) &&
    isOptionalString(value.chatKey) &&
    isOptionalString(value.replyContextToken) &&
    isOptionalString(value.accountId) &&
    isOptionalString(value.deliveryAccountId) &&
    isOptionalString(value.coordinatorInjectedAt) &&
    isOptionalString(value.cancelRequestedAt) &&
    isOptionalString(value.cancelCompletedAt) &&
    isOptionalString(value.lastCancelError) &&
    isOptionalBoolean(value.noticePending) &&
    isOptionalString(value.noticeSentAt) &&
    isOptionalString(value.lastNoticeError) &&
    isOptionalBoolean(value.injectionPending) &&
    isOptionalBoolean(value.ephemeralWorkerSession) &&
    isOptionalBoolean(value.ephemeralWorkerSessionClosed) &&
    isOptionalString(value.injectionAppliedAt) &&
    isOptionalString(value.lastInjectionError) &&
    isOptionalString(value.lastProgressAt) &&
    isOptionalString(value.lastProgressSummary) &&
    isOptionalString(value.groupId) &&
    (value.openQuestion === undefined || isOpenQuestionRecord(value.openQuestion)) &&
    (value.reviewPending === undefined || isReviewPendingRecord(value.reviewPending)) &&
    (value.correctionPending === undefined || isCorrectionPendingRecord(value.correctionPending)) &&
    isOptionalNumber(value.eventSeq) &&
    (value.events === undefined || (Array.isArray(value.events) && value.events.every(isTaskEventRecord)))
  );
}


function isExternalCoordinatorRecord(value: unknown): value is ExternalCoordinatorRecord {
  if (!isRecord(value)) {
    return false;
  }

  return (
    isString(value.coordinatorSession) &&
    (value.agentEndpointId === undefined || isAgentEndpointId(value.agentEndpointId)) &&
    isOptionalString(value.workspace) &&
    isString(value.createdAt) &&
    isString(value.updatedAt) &&
    isOptionalString(value.defaultTargetAgent)
  );
}

function isWorkerBindingRecord(value: unknown): value is WorkerBindingRecord {
  if (!isRecord(value)) {
    return false;
  }

  return (
    isString(value.sourceHandle) &&
    (value.agentEndpointId === undefined || isAgentEndpointId(value.agentEndpointId)) &&
    isString(value.coordinatorSession) &&
    isString(value.workspace) &&
    isOptionalString(value.cwd) &&
    isString(value.targetAgent) &&
    isOptionalString(value.launchAgentCommand) &&
    isOptionalString(value.launchAcpxAgent) &&
    isOptionalString(value.launchRawCommand) &&
    isOptionalString(value.role) &&
    isOptionalBoolean(value.ephemeral) &&
    isOptionalBoolean(value.guardAcpOutput) &&
    // Identity follows the ordinary-session rule: absent enters migration,
    // but present-but-invalid is corruption (quarantine/drop) — never
    // silently re-minted, which would switch an existing identity.
    (value.logicalSessionId === undefined || isLogicalSessionId(value.logicalSessionId)) &&
    (value.transportEngine === undefined || value.transportEngine === "cli" || value.transportEngine === "runtime")
  );
}

function isGroupRecord(value: unknown): value is OrchestrationGroupRecord {
  if (!isRecord(value)) {
    return false;
  }

  return (
    isString(value.groupId) &&
    isString(value.coordinatorSession) &&
    isString(value.title) &&
    isString(value.createdAt) &&
    isString(value.updatedAt) &&
    isOptionalString(value.coordinatorInjectedAt) &&
    isOptionalBoolean(value.injectionPending) &&
    isOptionalString(value.injectionAppliedAt) &&
    isOptionalString(value.lastInjectionError)
  );
}

function isQueuedQuestionRecord(value: unknown): value is OrchestrationQueuedQuestionRecord {
  if (!isRecord(value)) {
    return false;
  }

  return isString(value.taskId) && isString(value.questionId) && isString(value.enqueuedAt);
}

function isCoordinatorQuestionStateRecord(value: unknown): value is OrchestrationCoordinatorQuestionStateRecord {
  if (!isRecord(value)) {
    return false;
  }

  const queuedQuestions = value.queuedQuestions;
  if (queuedQuestions !== undefined && !Array.isArray(queuedQuestions)) {
    return false;
  }

  return (
    (value.activePackageId === undefined || isString(value.activePackageId)) &&
    (queuedQuestions === undefined || queuedQuestions.every(isQueuedQuestionRecord))
  );
}

function isCoordinatorRouteContextRecord(value: unknown): value is OrchestrationCoordinatorRouteContextRecord {
  if (!isRecord(value)) {
    return false;
  }

  return (
    isString(value.coordinatorSession) &&
    isString(value.chatKey) &&
    isOptionalString(value.sessionAlias) &&
    isOptionalString(value.accountId) &&
    isOptionalString(value.replyContextToken) &&
    isOptionalString(value.channel) &&
    (value.chatType === undefined || value.chatType === "direct" || value.chatType === "group") &&
    isOptionalString(value.senderId) &&
    isOptionalString(value.senderName) &&
    isOptionalString(value.groupId) &&
    isOptionalBoolean(value.isOwner) &&
    isString(value.updatedAt)
  );
}

function isHumanQuestionPackageMessageRecord(value: unknown): value is OrchestrationHumanQuestionPackageMessageRecord {
  if (!isRecord(value)) {
    return false;
  }

  return (
    isString(value.messageId) &&
    (value.kind === "initial" || value.kind === "follow_up") &&
    isString(value.promptText) &&
    isString(value.createdAt) &&
    isOptionalString(value.deliveredAt) &&
    isOptionalString(value.deliveredChatKey) &&
    isOptionalString(value.deliveryAccountId) &&
    isOptionalString(value.lastDeliveryError)
  );
}

function isHumanQuestionPackageRecord(value: unknown): value is OrchestrationHumanQuestionPackageRecord {
  if (!isRecord(value)) {
    return false;
  }

  const initialTaskIds = value.initialTaskIds;
  const openTaskIds = value.openTaskIds;
  const resolvedTaskIds = value.resolvedTaskIds;
  const messages = value.messages;

  return (
    isString(value.packageId) &&
    isString(value.coordinatorSession) &&
    (value.status === "active" || value.status === "closed") &&
    isString(value.createdAt) &&
    isString(value.updatedAt) &&
    isOptionalString(value.closedAt) &&
    Array.isArray(initialTaskIds) && initialTaskIds.every(isString) &&
    Array.isArray(openTaskIds) && openTaskIds.every(isString) &&
    Array.isArray(resolvedTaskIds) && resolvedTaskIds.every(isString) &&
    Array.isArray(messages) && messages.every(isHumanQuestionPackageMessageRecord) &&
    isOptionalString(value.awaitingReplyMessageId)
  );
}

function parseOrchestrationState(
  raw: unknown,
  dropped: StateLoadDroppedRecord[],
  migrated: StateLoadDroppedRecord[],
): OrchestrationState {
  if (raw === undefined) {
    return createEmptyOrchestrationState();
  }

  if (!isRecord(raw)) {
    dropped.push({
      section: "orchestration",
      key: "",
      reason: 'field "orchestration" is not an object; reset to empty',
    });
    return createEmptyOrchestrationState();
  }

  const tasks = sectionRecord(raw.tasks, "orchestration.tasks", dropped);
  const workerBindings = sectionRecord(raw.workerBindings, "orchestration.workerBindings", dropped);
  const groups = sectionRecord(raw.groups, "orchestration.groups", dropped);
  const humanQuestionPackages = sectionRecord(
    raw.humanQuestionPackages,
    "orchestration.humanQuestionPackages",
    dropped,
  );
  const coordinatorQuestionState = sectionRecord(
    raw.coordinatorQuestionState,
    "orchestration.coordinatorQuestionState",
    dropped,
  );
  const coordinatorRoutes = sectionRecord(raw.coordinatorRoutes, "orchestration.coordinatorRoutes", dropped);
  const externalCoordinators = sectionRecord(
    raw.externalCoordinators,
    "orchestration.externalCoordinators",
    dropped,
  );

  const parsedTasks: OrchestrationState["tasks"] = {};
  for (const [taskId, task] of Object.entries(tasks)) {
    if (!isTaskRecord(task)) {
      dropped.push({
        section: "orchestration.tasks",
        key: taskId,
        reason: "malformed orchestration task record",
      });
      continue;
    }
    parsedTasks[taskId] = task;
  }

  const parsedWorkerBindings: OrchestrationState["workerBindings"] = {};
  for (const [workerSession, binding] of Object.entries(workerBindings)) {
    if (!isWorkerBindingRecord(binding)) {
      dropped.push({
        section: "orchestration.workerBindings",
        key: workerSession,
        reason: "malformed orchestration worker binding record",
      });
      continue;
    }
    if (binding.agentEndpointId === undefined) {
      migrated.push({
        section: "orchestration.workerBindings",
        key: workerSession,
        reason: "legacy worker binding missing agentEndpointId; assigned a new endpoint id",
      });
    }
    if (binding.transportEngine === undefined) {
      migrated.push({
        section: "orchestration.workerBindings",
        key: workerSession,
        reason: "legacy worker binding missing transportEngine; resolved to runtime",
      });
    }
    if (binding.logicalSessionId === undefined) {
      // Assign the immutable identity at load so every later dispatch sees a
      // stable id and restart is idempotent (no per-dispatch minting).
      migrated.push({
        section: "orchestration.workerBindings",
        key: workerSession,
        reason: "legacy worker binding missing logicalSessionId; assigned a new UUIDv4",
      });
    }
    parsedWorkerBindings[workerSession] = {
      ...binding,
      agentEndpointId: binding.agentEndpointId ?? createAgentEndpointId(),
      logicalSessionId: binding.logicalSessionId ?? randomUUID(),
      // Single engine: a legacy "cli" binding reads as runtime in memory (no
      // migration note — the value is valid legacy data, and the next save
      // persists the collapse).
      transportEngine: "runtime",
    };
  }
  const parsedGroups: OrchestrationState["groups"] = {};
  for (const [groupId, group] of Object.entries(groups)) {
    if (!isGroupRecord(group)) {
      dropped.push({
        section: "orchestration.groups",
        key: groupId,
        reason: "malformed orchestration group record",
      });
      continue;
    }
    parsedGroups[groupId] = group;
  }

  const parsedHumanQuestionPackages: OrchestrationState["humanQuestionPackages"] = {};
  for (const [packageId, packageRecord] of Object.entries(humanQuestionPackages)) {
    if (!isHumanQuestionPackageRecord(packageRecord)) {
      dropped.push({
        section: "orchestration.humanQuestionPackages",
        key: packageId,
        reason: "malformed human question package record",
      });
      continue;
    }
    parsedHumanQuestionPackages[packageId] = packageRecord;
  }

  const parsedCoordinatorQuestionState: OrchestrationState["coordinatorQuestionState"] = {};
  for (const [coordinatorSession, questionState] of Object.entries(coordinatorQuestionState)) {
    if (!isCoordinatorQuestionStateRecord(questionState)) {
      dropped.push({
        section: "orchestration.coordinatorQuestionState",
        key: coordinatorSession,
        reason: "malformed coordinator question state record",
      });
      continue;
    }
    parsedCoordinatorQuestionState[coordinatorSession] = {
      activePackageId: questionState.activePackageId,
      queuedQuestions: (questionState.queuedQuestions ?? []).map((question) => ({ ...question })),
    };
  }

  const parsedCoordinatorRoutes: OrchestrationState["coordinatorRoutes"] = {};
  for (const [coordinatorSession, route] of Object.entries(coordinatorRoutes)) {
    if (!isCoordinatorRouteContextRecord(route)) {
      dropped.push({
        section: "orchestration.coordinatorRoutes",
        key: coordinatorSession,
        reason: "malformed coordinator route record",
      });
      continue;
    }
    parsedCoordinatorRoutes[coordinatorSession] = route;
  }

  const parsedExternalCoordinators: OrchestrationState["externalCoordinators"] = {};
  for (const [coordinatorSession, externalCoordinator] of Object.entries(externalCoordinators)) {
    if (!isExternalCoordinatorRecord(externalCoordinator)) {
      dropped.push({
        section: "orchestration.externalCoordinators",
        key: coordinatorSession,
        reason: "malformed external coordinator record",
      });
      continue;
    }
    if (externalCoordinator.coordinatorSession !== coordinatorSession) {
      dropped.push({
        section: "orchestration.externalCoordinators",
        key: coordinatorSession,
        reason: `coordinatorSession "${externalCoordinator.coordinatorSession}" does not match map key`,
      });
      continue;
    }
    if (externalCoordinator.agentEndpointId === undefined) {
      migrated.push({
        section: "orchestration.externalCoordinators",
        key: coordinatorSession,
        reason: "legacy external coordinator missing agentEndpointId; assigned a new endpoint id",
      });
    }
    parsedExternalCoordinators[coordinatorSession] = {
      ...externalCoordinator,
      agentEndpointId: externalCoordinator.agentEndpointId ?? createAgentEndpointId(),
    };
  }

  repairAgentEndpointIdCollisions(
    parsedWorkerBindings,
    parsedExternalCoordinators,
    dropped,
    migrated,
  );

  return {
    tasks: parsedTasks,
    workerBindings: parsedWorkerBindings,
    groups: parsedGroups,
    humanQuestionPackages: parsedHumanQuestionPackages,
    coordinatorQuestionState: parsedCoordinatorQuestionState,
    coordinatorRoutes: parsedCoordinatorRoutes,
    externalCoordinators: parsedExternalCoordinators,
  };
}

type AgentEndpointIdentityRef =
  | { section: "orchestration.workerBindings"; key: string }
  | { section: "orchestration.externalCoordinators"; key: string };

/**
 * A duplicated endpoint identity makes every participant ambiguous. Drop all
 * colliding current records so no caller can route to an arbitrary winner;
 * StateStore.load() will quarantine the original bytes before publishing the
 * cleaned state.
 */
function repairAgentEndpointIdCollisions(
  workerBindings: OrchestrationState["workerBindings"],
  externalCoordinators: OrchestrationState["externalCoordinators"],
  dropped: StateLoadDroppedRecord[],
  migrated: StateLoadDroppedRecord[],
): void {
  const refsByEndpointId = new Map<string, AgentEndpointIdentityRef[]>();
  const addRef = (agentEndpointId: string | undefined, ref: AgentEndpointIdentityRef) => {
    if (agentEndpointId === undefined) {
      return;
    }
    const refs = refsByEndpointId.get(agentEndpointId) ?? [];
    refs.push(ref);
    refsByEndpointId.set(agentEndpointId, refs);
  };

  for (const [workerSession, binding] of Object.entries(workerBindings)) {
    addRef(binding.agentEndpointId, {
      section: "orchestration.workerBindings",
      key: workerSession,
    });
  }
  for (const [coordinatorSession, externalCoordinator] of Object.entries(externalCoordinators)) {
    addRef(externalCoordinator.agentEndpointId, {
      section: "orchestration.externalCoordinators",
      key: coordinatorSession,
    });
  }

  for (const [agentEndpointId, refs] of refsByEndpointId) {
    if (refs.length < 2) {
      continue;
    }
    for (const ref of refs) {
      if (ref.section === "orchestration.workerBindings") {
        delete workerBindings[ref.key];
      } else {
        delete externalCoordinators[ref.key];
      }
      // A quarantined record must not claim any migration: remove every
      // migrated entry for the dropped key (a binding can carry several).
      for (let i = migrated.length - 1; i >= 0; i--) {
        if (migrated[i]!.section === ref.section && migrated[i]!.key === ref.key) {
          migrated.splice(i, 1);
        }
      }
      dropped.push({
        section: ref.section,
        key: ref.key,
        reason: `duplicate agentEndpointId "${agentEndpointId}"; all colliding records dropped`,
      });
    }
  }
}

function isReplyMode(value: unknown): value is AppState["sessions"][string]["reply_mode"] {
  return value === "stream" || value === "final" || value === "verbose";
}

/**
 * A logical_session_id is always a UUIDv4 (randomUUID). Present-but-invalid
 * values are treated as corruption and quarantined with the record; only a
 * genuinely MISSING field (legacy record) enters the load-time migration.
 */
export function isLogicalSessionId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
  );
}

function isSessionSource(value: unknown): value is AppState["sessions"][string]["source"] {
  return value === undefined || value === "weacpx" || value === "xacpx" || value === "agent-side";
}

function isSwitchIntentRecord(value: unknown): value is NonNullable<LogicalSession["pending_switch"]> {
  if (!isRecord(value) || !isRecord(value.target)) return false;
  const target = value.target;
  return (
    isString(target.agent) && target.agent.length > 0
    && isOptionalString(target.instanceId)
    && isOptionalString(target.model)
    && isOptionalString(target.effort)
    && (target.resetModel === undefined || target.resetModel === true)
    && (target.resetEffort === undefined || target.resetEffort === true)
    && !(target.resetModel === true && target.model !== undefined)
    && !(target.resetEffort === true && target.effort !== undefined)
    && Number.isSafeInteger(value.revision) && (value.revision as number) >= 1
    && Number.isSafeInteger(value.clearEpoch) && (value.clearEpoch as number) >= 0
    && isString(value.createdAt)
    && isOptionalString(value.reason)
  );
}

function isParkedEngineAnchor(value: unknown): value is NonNullable<LogicalSession["parked_engines"]>[string] {
  return isRecord(value)
    && isString(value.instanceId)
    && isString(value.agent)
    && isString(value.agentLaunchKey)
    && isString(value.cwd)
    && isString(value.agentSessionId) && value.agentSessionId.length > 0
    && isOptionalString(value.transportSession)
    && Number.isSafeInteger(value.anchorSeq) && (value.anchorSeq as number) >= 0
    && isString(value.parkedAt);
}

/** A parsed session record: legacy files may genuinely lack logical_session_id. */
type MaybeLegacySession = Omit<LogicalSession, "logical_session_id"> & { logical_session_id?: string };

function isSessionRecord(value: unknown): value is MaybeLegacySession {
  if (!isRecord(value)) {
    return false;
  }

  return (
    isString(value.alias) &&
    isString(value.agent) &&
    isString(value.workspace) &&
    isString(value.transport_session) &&
    (value.logical_session_id === undefined || isLogicalSessionId(value.logical_session_id)) &&
    isSessionSource(value.source) &&
    isOptionalString(value.agent_session_id) &&
    isOptionalString(value.agent_session_title) &&
    isOptionalString(value.agent_session_updated_at) &&
    isOptionalString(value.attached_at) &&
    isOptionalString(value.transport_agent_command) &&
    isOptionalString(value.transport_acpx_agent) &&
    (value.transport_agent_argv === undefined || isStringArray(value.transport_agent_argv)) &&
    (value.transport_engine === undefined || value.transport_engine === "cli" || value.transport_engine === "runtime") &&
    (value.execution_policy === undefined || value.execution_policy === "claude-read-only-v1") &&
    (value.execution_worktree === undefined || (isRecord(value.execution_worktree)
      && isString(value.execution_worktree.runId) && value.execution_worktree.runId.length > 0
      && isString(value.execution_worktree.worktreeId) && value.execution_worktree.worktreeId.length > 0
      && Number.isSafeInteger(value.execution_worktree.generation) && (value.execution_worktree.generation as number) >= 1
      && isRecord(value.owner) && value.owner.kind === "group-member")) &&
    isOptionalString(value.mode_id) &&
    isOptionalString(value.model) &&
    (value.model_reset === undefined || value.model_reset === true) &&
    isOptionalString(value.effort) &&
    (value.pending_switch === undefined || isSwitchIntentRecord(value.pending_switch)) &&
    (value.parked_engines === undefined || (isRecord(value.parked_engines)
      && Object.values(value.parked_engines).every(isParkedEngineAnchor))) &&
    (value.clear_epoch === undefined || (Number.isSafeInteger(value.clear_epoch) && (value.clear_epoch as number) >= 0)) &&
    (value.switch_revision === undefined || (Number.isSafeInteger(value.switch_revision) && (value.switch_revision as number) >= 0)) &&
    (value.consumed_switch_revision === undefined || (Number.isSafeInteger(value.consumed_switch_revision) && (value.consumed_switch_revision as number) >= 0)) &&
    (value.execution_instance_id === undefined || isOptionalString(value.execution_instance_id)) &&
    isOptionalString(value.execution_driver) &&
    (value.reply_mode === undefined || isReplyMode(value.reply_mode)) &&
    isString(value.created_at) &&
    isString(value.last_used_at) &&
    (value.owner === undefined || isLogicalSessionOwner(value.owner))
  );
}

function isLogicalSessionOwner(value: unknown): value is LogicalSessionOwner {
  if (!isRecord(value)) {
    return false;
  }
  if (
    (value.kind !== "bot-direct" && value.kind !== "group-member" && value.kind !== "group-controller")
    || !isString(value.bindingId)
    || value.bindingId.length === 0
  ) {
    return false;
  }
  const optional = (field: "botId" | "conversationId" | "topicId"): boolean => (
    value[field] === undefined || (isString(value[field]) && value[field].length > 0)
  );
  return optional("botId") && optional("conversationId") && optional("topicId");
}

function parseSessions(
  raw: Record<string, unknown>,
  dropped: StateLoadDroppedRecord[],
  migrated: StateLoadDroppedRecord[],
): AppState["sessions"] {
  const sessions: AppState["sessions"] = {};
  for (const [alias, value] of Object.entries(raw)) {
    if (!isSessionRecord(value)) {
      dropped.push({ section: "sessions", key: alias, reason: "malformed session record" });
      continue;
    }
    if (value.alias !== alias) {
      // Storage identity is the map key: SessionService removes by key and
      // every destructive ownership scan releases by key. A record whose
      // inner alias disagrees would let a second row masquerade as the
      // primary (same record.alias, different key) and defeat exactly-one
      // checks, or send physical release at the wrong key on retry. Keep
      // the row as the physical cleanup handle but quarantine it from
      // ownership attribution: activation and destructive teardowns treat
      // key-mismatched product owners as corruption and fail closed.
      dropped.push({
        section: "sessions",
        key: alias,
        reason: `session map key "${alias}" does not match record alias "${value.alias}"; kept for operator recovery, excluded from ownership`,
      });
    }
    if (value.logical_session_id === undefined) {
      // Legacy record from before logical_session_id existed: assign a fresh
      // UUIDv4 exactly once. StateStore.load() persists this synchronously
      // before returning (failing closed when the save fails); inspect()
      // keeps it in-memory only.
      migrated.push({
        section: "sessions",
        key: alias,
        reason: "legacy record missing logical_session_id; assigned a new UUIDv4",
      });
    }
    if (value.transport_engine === undefined) {
      migrated.push({
        section: "sessions",
        key: alias,
        reason: "legacy record missing transport_engine; resolved to runtime",
      });
    }
    sessions[alias] = {
      ...value,
      logical_session_id: value.logical_session_id ?? randomUUID(),
      transport_engine: "runtime",
      parked_engines: value.parked_engines ?? {},
      clear_epoch: value.clear_epoch ?? 0,
      switch_revision: Math.max(value.switch_revision ?? 0, value.pending_switch?.revision ?? 0),
    };
  }
  return sessions;
}

function isChatContextRecord(value: unknown): value is AppState["chat_contexts"][string] {
  return isRecord(value) && isString(value.current_session);
}

function parseChatContexts(
  raw: Record<string, unknown>,
  dropped: StateLoadDroppedRecord[],
): AppState["chat_contexts"] {
  const chatContexts: AppState["chat_contexts"] = {};
  for (const [chatKey, value] of Object.entries(raw)) {
    if (!isChatContextRecord(value)) {
      dropped.push({ section: "chat_contexts", key: chatKey, reason: "malformed chat context record" });
      continue;
    }
    chatContexts[chatKey] = value;
  }
  return chatContexts;
}

function isNativeSessionCacheEntry(value: unknown): value is AppState["native_session_lists"][string]["sessions"][number] {
  if (!isRecord(value)) {
    return false;
  }

  return (
    isString(value.session_id) &&
    isOptionalString(value.cwd) &&
    (value.title === undefined || value.title === null || isString(value.title)) &&
    isOptionalString(value.updated_at)
  );
}

function isNativeSessionListCacheRecord(
  value: unknown,
): value is AppState["native_session_lists"][string] {
  if (!isRecord(value)) {
    return false;
  }

  return (
    isString(value.created_at) &&
    isString(value.agent) &&
    isOptionalString(value.workspace) &&
    isString(value.cwd) &&
    Array.isArray(value.sessions) &&
    value.sessions.every(isNativeSessionCacheEntry) &&
    (value.next_cursor === undefined || value.next_cursor === null || isString(value.next_cursor))
  );
}

function parseNativeSessionLists(raw: unknown): AppState["native_session_lists"] {
  // native_session_lists is a regenerable, TTL'd cache — a corrupt entry must
  // never fail the whole state load (which would block daemon startup). A
  // missing or non-object field resets to empty; individual malformed entries
  // are silently dropped. Real state (sessions/chat_contexts) stays strict.
  if (!isRecord(raw)) {
    return {};
  }

  const nativeSessionLists: AppState["native_session_lists"] = {};
  for (const [chatKey, value] of Object.entries(raw)) {
    if (isNativeSessionListCacheRecord(value)) {
      nativeSessionLists[chatKey] = value;
    }
  }
  return nativeSessionLists;
}

function isCapabilityCacheRecord(value: unknown): value is AppState["capability_lists"][string] {
  if (!isRecord(value)) {
    return false;
  }
  return (
    isString(value.fetched_at) &&
    typeof value.effort_known === "boolean" &&
    isStringArray(value.efforts) &&
    Array.isArray(value.models) &&
    value.models.every((entry): entry is AppState["capability_lists"][string]["models"][number] =>
      isRecord(entry) && isString(entry.model_id) && isOptionalString(entry.name))
  );
}

function parseCapabilityLists(raw: unknown): AppState["capability_lists"] {
  // Same lenient contract as native_session_lists: a regenerable cache must
  // never block daemon startup. A bad entry is dropped, not quarantined.
  if (!isRecord(raw)) {
    return {};
  }

  const capabilityLists: AppState["capability_lists"] = {};
  for (const [fingerprint, value] of Object.entries(raw)) {
    if (isCapabilityCacheRecord(value) && value.models.length > 0) {
      capabilityLists[fingerprint] = value;
    }
  }
  return capabilityLists;
}

function isScheduledTaskStatus(value: unknown): value is ScheduledTaskStatus {
  return (
    value === "pending" ||
    value === "triggering" ||
    value === "executed" ||
    value === "cancelled" ||
    value === "missed" ||
    value === "failed"
  );
}

function isOptionalScheduledSessionMode(value: unknown): boolean {
  return value === undefined || value === "temp" || value === "bound";
}

function isScheduledTaskRecord(value: unknown): value is ScheduledTaskRecord {
  if (!isRecord(value)) return false;
  return (
    isString(value.id) &&
    isString(value.chat_key) &&
    isString(value.session_alias) &&
    isString(value.execute_at) &&
    isString(value.message) &&
    isScheduledTaskStatus(value.status) &&
    isString(value.created_at) &&
    isOptionalString(value.account_id) &&
    isOptionalString(value.reply_context_token) &&
    isOptionalString(value.source_label) &&
    isOptionalString(value.triggered_at) &&
    isOptionalString(value.executed_at) &&
    isOptionalString(value.cancelled_at) &&
    isOptionalString(value.missed_at) &&
    isOptionalString(value.failed_at) &&
    isOptionalString(value.last_error) &&
    isOptionalScheduledSessionMode(value.session_mode) &&
    isOptionalString(value.agent) &&
    isOptionalString(value.workspace)
  );
}

function parseScheduledTasks(
  raw: unknown,
  dropped: StateLoadDroppedRecord[],
): Record<string, ScheduledTaskRecord> {
  const source = sectionRecord(raw, "scheduled_tasks", dropped);
  const tasks: Record<string, ScheduledTaskRecord> = {};
  for (const [id, value] of Object.entries(source)) {
    if (!isScheduledTaskRecord(value) || value.id !== id) {
      dropped.push({ section: "scheduled_tasks", key: id, reason: "malformed scheduled task record" });
      continue;
    }
    tasks[id] = value;
  }
  return tasks;
}

function isBotProfile(value: unknown): value is Omit<BotProfile, "avatar"> & { avatar?: unknown } {
  if (!isRecord(value)) {
    return false;
  }
  return (
    isString(value.id) &&
    isString(value.name) &&
    isOptionalString(value.role) &&
    isOptionalString(value.instructions) &&
    isString(value.agent) &&
    isString(value.workspace) &&
    isOptionalString(value.cwd) &&
    isOptionalString(value.model) &&
    isOptionalString(value.effort) &&
    isOptionalString(value.executionInstanceId) &&
    typeof value.enabled === "boolean" &&
    (value.profileRevision === undefined
      || (typeof value.profileRevision === "number" && Number.isInteger(value.profileRevision) && value.profileRevision >= 1)) &&
    (value.dedicatedWorkspace === undefined || isDedicatedWorkspaceMarker(value.dedicatedWorkspace)) &&
    isString(value.createdAt) &&
    isString(value.updatedAt)
  );
}

function parseBotProfiles(
  raw: unknown,
  dropped: StateLoadDroppedRecord[],
): Record<string, BotProfile> {
  const source = sectionRecord(raw, "bots", dropped);
  const bots: Record<string, BotProfile> = {};
  for (const [id, value] of Object.entries(source)) {
    if (!isBotProfile(value) || value.id !== id) {
      dropped.push({ section: "bots", key: id, reason: "malformed bot profile" });
      continue;
    }
    const avatar = parseStoredBotAvatar(value.avatar);
    if (avatar === null) {
      dropped.push({ section: "bots", key: id, reason: "malformed bot profile" });
      continue;
    }
    bots[id] = {
      ...value,
      avatar,
      profileRevision: value.profileRevision ?? 1,
    };
  }
  return bots;
}

function parseBotRemovals(
  raw: unknown,
  dropped: StateLoadDroppedRecord[],
): Record<string, BotRemovalRecord> {
  const source = sectionRecord(raw, "bot_removals", dropped);
  const removals: Record<string, BotRemovalRecord> = {};
  for (const [id, value] of Object.entries(source)) {
    const parsed = parseBotRemovalRecord(value, id);
    if (!parsed) {
      dropped.push({ section: "bot_removals", key: id, reason: "malformed bot removal record" });
      continue;
    }
    // A completed removal is residue (the catalog never surfaces it), so the
    // load boundary drops it the same way BotService converges state that
    // bypassed this parse. In-flight phases stay as live barriers.
    if (parsed.phase === "retired") {
      continue;
    }
    removals[id] = parsed;
  }
  return removals;
}

function isUniqueStringArray(value: unknown): value is string[] {
  return isStringArray(value) && new Set(value).size === value.length;
}

function isConversationRecord(value: unknown): value is ConversationRecord {
  if (!isRecord(value)) {
    return false;
  }
  if (
    !isString(value.id) ||
    !isString(value.title) ||
    !isOptionalString(value.description) ||
    !isUniqueStringArray(value.botIds) ||
    !isOptionalString(value.leadBotId) ||
    !isString(value.createdAt) ||
    !isString(value.updatedAt)
  ) {
    return false;
  }
  if (value.lifecycle !== undefined && value.lifecycle !== "active" && value.lifecycle !== "deleting") {
    return false;
  }
  // Malformed rather than defaulted: a wrong mode would silently re-target
  // accepted member work to another directory.
  if (value.workspaceMode !== undefined && value.workspaceMode !== "shared" && value.workspaceMode !== "per-member") {
    return false;
  }
  if (value.handoffMemory !== undefined && value.handoffMemory !== "off" && value.handoffMemory !== "summary") {
    return false;
  }
  // Malformed rather than defaulted: a typo must not silently turn projection
  // back on for a Group the operator switched off (or off for one they did not).
  if (value.publicMemoryProjection !== undefined
    && value.publicMemoryProjection !== "on" && value.publicMemoryProjection !== "off") {
    return false;
  }
  // Malformed rather than defaulted: a typo must not silently turn a Group's
  // automatic default into the lead (or the reverse) on the next load.
  if (value.defaultRouting !== undefined && value.defaultRouting !== "lead" && value.defaultRouting !== "automatic") {
    return false;
  }
  if (value.leadBotId !== undefined && !value.botIds.includes(value.leadBotId)) {
    return false;
  }
  if (value.kind === "bot") {
    return value.botIds.length === 1;
  }
  if (value.kind === "group") {
    return value.botIds.length >= 2;
  }
  return false;
}

function parseConversations(
  raw: unknown,
  dropped: StateLoadDroppedRecord[],
): Record<string, ConversationRecord> {
  const source = sectionRecord(raw, "conversations", dropped);
  const conversations: Record<string, ConversationRecord> = {};
  for (const [id, value] of Object.entries(source)) {
    if (!isConversationRecord(value) || value.id !== id) {
      dropped.push({ section: "conversations", key: id, reason: "malformed conversation record" });
      continue;
    }
    conversations[id] = value;
  }
  return conversations;
}

function isExecutionTarget(value: unknown): value is ConversationTopic["executionTarget"] {
  if (value === undefined) {
    return true;
  }
  if (!isRecord(value)) {
    return false;
  }
  return (
    isString(value.workspace) &&
    (value.cwd === undefined || isString(value.cwd)) &&
    (value.isolation === "shared" ||
      value.isolation === "shared-single-writer" ||
      value.isolation === "worktree-per-member")
  );
}
function isConversationTopicFork(value: unknown): value is ConversationTopic["forkedFrom"] {
  if (value === undefined) {
    return true;
  }
  if (!isRecord(value)) {
    return false;
  }
  const required = [
    value.requestId,
    value.sourceConversationId,
    value.sourceTopicId,
    value.sourceTitle,
    value.rootTopicId,
    value.createdAt,
  ];
  const counts = [value.throughSeq, value.copiedMessages, value.omittedMessages];
  // Absent `mode` reads as `snapshot`: every pre-Direct fork row predates it.
  const modeOk = value.mode === undefined || value.mode === "snapshot" || value.mode === "handoff";
  const sourceMessageOk = value.sourceMessageId === undefined
    || (isString(value.sourceMessageId) && value.sourceMessageId.length > 0);
  return (
    required.every((field) => isString(field) && field.length > 0) &&
    modeOk &&
    sourceMessageOk &&
    (value.sourceRunId === undefined || (isString(value.sourceRunId) && value.sourceRunId.length > 0)) &&
    counts.every((field) => typeof field === "number" && Number.isInteger(field) && field >= 0)
  );
}

function isConversationTopic(value: unknown): value is ConversationTopic {
  if (!isRecord(value)) {
    return false;
  }
  return (
    isString(value.id) &&
    isString(value.conversationId) &&
    isString(value.title) &&
    (value.status === "active" || value.status === "archived" || value.status === "deleting") &&
    isString(value.createdAt) &&
    isString(value.updatedAt) &&
    isExecutionTarget(value.executionTarget) &&
    (!(typeof value.id === "string" && value.id.startsWith("topic_peer_")) || value.peerScope !== undefined) &&
    (value.peerScope === undefined || (isRecord(value.peerScope)
      && [value.peerScope.sourceConversationId, value.peerScope.sourceTopicId, value.peerScope.sourceBotId].every(isString))) &&
    (value.maxConcurrentMemberTurns === undefined || isMemberConcurrencyLimit(value.maxConcurrentMemberTurns)) &&
    (value.contextGeneration === undefined
      || (typeof value.contextGeneration === "number"
        && Number.isInteger(value.contextGeneration)
        && value.contextGeneration >= 1)) &&
    (value.managedAt === undefined || isString(value.managedAt)) &&
    isConversationTopicFork(value.forkedFrom)
  );
}

function parseConversationTopics(
  raw: unknown,
  dropped: StateLoadDroppedRecord[],
): Record<string, ConversationTopic> {
  const source = sectionRecord(raw, "conversation_topics", dropped);
  const topics: Record<string, ConversationTopic> = {};
  for (const [id, value] of Object.entries(source)) {
    if (!isConversationTopic(value) || value.id !== id) {
      dropped.push({ section: "conversation_topics", key: id, reason: "malformed conversation topic" });
      continue;
    }
    topics[id] = value;
  }
  return topics;
}

function isBotRuntimeBinding(value: unknown): value is BotRuntimeBinding {
  if (!isRecord(value)) {
    return false;
  }
  if (
    !isString(value.id) ||
    !isString(value.conversationId) ||
    !isString(value.topicId) ||
    !isString(value.logicalSessionId) ||
    !isString(value.sessionAlias) ||
    !isString(value.createdAt) ||
    !isString(value.updatedAt) ||
    (value.contextGeneration !== undefined
      && (typeof value.contextGeneration !== "number"
        || !Number.isInteger(value.contextGeneration)
        || value.contextGeneration < 1))
  ) {
    return false;
  }
  if (value.scope === "bot-direct" || value.scope === "group-member") {
    return isString(value.botId) && value.botId.length > 0;
  }
  if (value.scope === "group-controller") {
    return value.botId === undefined;
  }
  return false;
}

function parseBotRuntimeBindings(
  raw: unknown,
  dropped: StateLoadDroppedRecord[],
): Record<string, BotRuntimeBinding> {
  const source = sectionRecord(raw, "bot_runtime_bindings", dropped);
  const bindings: Record<string, BotRuntimeBinding> = {};
  for (const [id, value] of Object.entries(source)) {
    if (!isBotRuntimeBinding(value) || value.id !== id) {
      dropped.push({ section: "bot_runtime_bindings", key: id, reason: "malformed bot runtime binding" });
      continue;
    }
    bindings[id] = value;
  }
  return bindings;
}

/**
 * Lenient state parser: a malformed record (or wrong-typed section) is skipped
 * and collected in `dropped` instead of throwing, so one bad record can never
 * brick daemon startup. The per-record shape checks themselves stay strict — an
 * invalid record is quarantined, it never flows into dispatch logic. Only a
 * non-object top level still throws (StateStore.load treats that as a corrupt
 * file and renames it aside).
 */
export function parseState(
  raw: unknown,
  path: string,
  dropped: StateLoadDroppedRecord[] = [],
  migrated: StateLoadDroppedRecord[] = [],
): AppState {
  if (!isRecord(raw)) {
    throw new Error(`state file "${path}" must contain a JSON object`);
  }

  const parsedSessions = parseSessions(sectionRecord(raw.sessions, "sessions", dropped), dropped, migrated);
  const orchestration = parseOrchestrationState(raw.orchestration, dropped, migrated);
  repairExternalCoordinatorIdentityCollisions(parsedSessions, orchestration, dropped);

  const bots = parseBotProfiles(raw.bots, dropped);
  const botRemovals = parseBotRemovals(raw.bot_removals, dropped);
  const conversations = parseConversations(raw.conversations, dropped);
  const conversationTopics = parseConversationTopics(raw.conversation_topics, dropped);
  const bindings = parseBotRuntimeBindings(raw.bot_runtime_bindings, dropped);
  reconcileProductOwnershipGraph(parsedSessions, conversations, conversationTopics, bindings, bots, dropped);

  return {
    sessions: parsedSessions,
    chat_contexts: parseChatContexts(sectionRecord(raw.chat_contexts, "chat_contexts", dropped), dropped),
    native_session_lists: parseNativeSessionLists(raw.native_session_lists),
    capability_lists: parseCapabilityLists(raw.capability_lists),
    orchestration,
    scheduled_tasks: parseScheduledTasks(raw.scheduled_tasks, dropped),
    bots,
    bot_removals: botRemovals,
    conversations,
    conversation_topics: conversationTopics,
    bot_runtime_bindings: bindings,
  };
}

/**
 * Cross-record recovery for the product-owned ownership graph
 * (Conversation → Topic → binding → owned session). Per-record parsers
 * above only check shape; without this step a quarantined Group record
 * would leave its Topics/bindings/sessions loaded with no cleanup root,
 * and a dropped Topic/Bot would strand runtime no teardown can address.
 * Physical-release-preserving: descendants of a missing root are NEVER
 * dropped as live state here, and ambiguous ownership is NEVER reinterpreted
 * as unowned (that would resurface possibly-live product runtime as an
 * ordinary session without a verified release). Rootless Topics/bindings
 * drop into the load report (pure metadata, no physical handle). A rootless
 * CANONICAL exact group-member session is KEPT with ownership intact as the
 * physical cleanup handle for the activation orphan sweep
 * (recoverRootlessGroupMemberSessions). A triple-less or non-canonical
 * group-member owner is AMBIGUOUS: kept verbatim (stays hidden, ordinary
 * ops reject it) and reported, and activation fails closed on it until an
 * operator repairs the triple or explicitly releases the alias. Bots
 * themselves are never dropped here — membership edits, not load, own
 * that transition.
 */
function reconcileProductOwnershipGraph(
  sessions: AppState["sessions"],
  conversations: Record<string, ConversationRecord>,
  topics: Record<string, ConversationTopic>,
  bindings: Record<string, BotRuntimeBinding>,
  bots: Record<string, BotProfile>,
  dropped: StateLoadDroppedRecord[],
): void {
  // Dangling Group membership: a Bot quarantined at load leaves Groups
  // referencing it. The Group record itself is KEPT (updateGroup can repair
  // the membership — old members that no longer exist gate nothing); every
  // dangling reference is reported so the operator sees which Groups need
  // the repair edit. Never drops the Group: dropping it would quarantine a
  // repairable record and strand its Topics/bindings rootlessly.
  for (const conversation of Object.values(conversations)) {
    if (conversation.kind !== "group") {
      continue;
    }
    for (const botId of conversation.botIds) {
      if (!bots[botId]) {
        dropped.push({
          section: "conversations",
          key: conversation.id,
          reason: `group references missing bot "${botId}"; membership kept — remove it via updateGroup`,
        });
      }
    }
  }
  const groupReferencedTopics = new Set<string>();
  for (const binding of Object.values(bindings)) {
    if (binding.scope === "group-member") {
      groupReferencedTopics.add(binding.topicId);
    }
  }
  for (const session of Object.values(sessions)) {
    const owner = session.owner;
    if (owner?.kind === "group-member" && owner.topicId !== undefined) {
      groupReferencedTopics.add(owner.topicId);
    }
  }
  for (const [id, topic] of Object.entries(topics)) {
    // executionTarget is Group-only: Direct execution resolves from the
    // owning Bot profile and never reads it, so a Direct-kind root carrying
    // one is a cross-kind Topic shape. Strip the unenforced field at load
    // and report it — but keep the row: deleting it would downgrade a live
    // cross-kind contradiction into a missing root the activation sweep may
    // physical-release. Bot-existence is intentionally not required here —
    // that is the shared classifier's job — only the kind contradiction.
    const directConversation = conversations[topic.conversationId];
    const isDirectConversation = directConversation?.kind === "bot"
      || (!directConversation && Object.values(bots).some((bot) => createDirectConversationId(bot.id) === topic.conversationId));
    if (topic.executionTarget !== undefined && isDirectConversation) {
      delete topic.executionTarget;
      dropped.push({
        section: "conversation_topics",
        key: id,
        reason: `direct topic carries group-only executionTarget; executionTarget stripped and quarantined — row kept, requires operator review`,
      });
      continue;
    }
    // Group topics carry executionTarget (direct topics never do) or are
    // referenced by group-member runtime. Either marker with a missing
    // conversation means the cleanup root is gone → drop with report,
    // unless the shared classifier still sees a live synthetic Direct root
    // (live Bot + deterministic conversation + linked custom Topic row):
    // that row is the cross-kind evidence the activation gate must see,
    // so load must keep it instead of mutating it away.

    // A `per-member` Group's Topics carry no target and may have no runtime, so
    // they present neither marker and are kept here as inert rows — but the
    // loss of their cleanup root is still reported, like every other anomaly
    // below, so a quarantined/crashed Group never leaves invisible residue.
    const isGroupTopic = topic.executionTarget !== undefined || groupReferencedTopics.has(id);
    if (!conversations[topic.conversationId] && isGroupTopic) {
      if (classifyConversationRoot(conversations, topics, bots, topic.conversationId, id) !== "missing") {
        continue;
      }
      delete topics[id];
      dropped.push({
        section: "conversation_topics",
        key: id,
        reason: `topic references missing conversation "${topic.conversationId}"; dropped (cleanup root gone)`,
      });
    } else if (!conversations[topic.conversationId] && !isDirectConversation) {
      dropped.push({
        section: "conversation_topics",
        key: id,
        reason: `topic references missing conversation "${topic.conversationId}"; no group marker (per-member Topic?) — row kept, requires operator review`,
      });
    }
  }
  for (const [id, binding] of Object.entries(bindings)) {
    // Only group-member bindings resolve through persisted Conversation +
    // Topic rows. Direct bindings resolve through the deterministic Bot plan
    // (synthetic conversations); group-controller is provisional/unused.
    if (binding.scope !== "group-member") {
      continue;
    }
    const conversation = conversations[binding.conversationId];
    const topic = topics[binding.topicId];
    // The Conversation must be a live GROUP: a group-member binding pointing
    // at a Direct Conversation is corrupted ownership — Direct teardown
    // never sweeps it, so keeping it would strand it with no cleanup entry.
    if (
      !conversation
      || conversation.kind !== "group"
      || !topic
      || topic.conversationId !== binding.conversationId
    ) {
      delete bindings[id];
      dropped.push({
        section: "bot_runtime_bindings",
        key: id,
        reason: `binding references missing/non-group conversation/topic (conversation "${binding.conversationId}", topic "${binding.topicId}"); dropped (cleanup root gone)`,
      });
    }
  }
  // Owned sessions are NEVER dropped here, even when their root is gone: the
  // row IS the physical cleanup handle (strict release resolves the alias).
  // A rootless CANONICAL group-member session stays owned for the activation
  // orphan sweep (recoverRootlessGroupMemberSessions); an ambiguous owner
  // (triple-less or non-canonical) stays verbatim-hidden and fails
  // activation closed — never demoted to a plain session.
  for (const [alias, session] of Object.entries(sessions)) {
    const owner = session.owner;
    if (owner?.kind !== "group-member") {
      continue;
    }
    const bound = owner.bindingId !== undefined ? bindings[owner.bindingId] : undefined;
    const conversationId = owner.conversationId ?? bound?.conversationId;
    const topicId = owner.topicId ?? bound?.topicId;
    if (conversationId === undefined || topicId === undefined) {
      // Legacy partial owner that resolves no triple: destructive authority
      // can never be established, so no sweep may release it — but deleting
      // the ownership record without a verified physical release would be
      // fail-open (the session would resurface as an ordinary session).
      // Keep the owner verbatim (stays hidden, ordinary ops reject it) and
      // report: activation fails closed on it (see
      // assertNoAmbiguousGroupMemberSessions) until an operator repairs the
      // triple from the quarantine backup or explicitly releases the alias.
      dropped.push({
        section: "sessions",
        key: alias,
        reason: `owned session cannot resolve conversation/topic (binding "${owner.bindingId}"); ambiguous ownership kept hidden — requires operator recovery`,
      });
      continue;
    }
    const conversation = conversations[conversationId];
    const topic = topics[topicId];
    // A group-member owner resolves ONLY through a live GROUP root: a
    // group-member session pointing at a Direct Conversation is corrupted
    // cross-kind ownership (same class as the binding fence above — Direct
    // teardown only sweeps bot-direct owners, Group teardown requires a
    // Group record, ordinary ops reject it as hidden). Missing root and
    // cross-kind root are both "no valid Group cleanup root": keep the owner
    // verbatim-hidden and report it as ambiguous — never auto-release under
    // a kind contradiction, and never reinterpret as unowned.
    const rootValid = conversation?.kind === "group"
      && topic !== undefined
      && topic.conversationId === conversationId;
    if (!rootValid) {
      // Missing root and cross-kind root are both "no valid Group cleanup
      // root": keep the owner verbatim-hidden and report it as ambiguous —
      // never auto-release under a kind contradiction, and never reinterpret
      // as unowned. A CANONICAL exact owner whose root is merely MISSING
      // stays as the physical cleanup handle for the activation orphan sweep;
      // every other shape (non-canonical bindingId, or a Direct-kind root)
      // fails activation closed until an operator repairs/releases it.
      // Reversible via quarantine.
      const missing = !conversation || !topic || topic.conversationId !== conversationId;
      const canonical = owner.botId !== undefined
        && owner.bindingId === createScopedGroupMemberBindingId(conversationId, topicId, owner.botId);
      if (missing && canonical) {
        dropped.push({
          section: "sessions",
          key: alias,
          reason: `owned session references missing conversation/topic (conversation "${conversationId}", topic "${topicId}"); kept for verified release`,
        });
        continue;
      }
      dropped.push({
        section: "sessions",
        key: alias,
        reason: `owned session references invalid group root (conversation "${conversationId}", topic "${topicId}"); ambiguous cross-kind ownership kept hidden — requires operator recovery`,
      });
    }
  }
}

/**
 * Cross-record repair: an external coordinator handle that collides with a
 * logical session, worker binding, or active task worker session is dropped
 * (the coordinator record is the regenerable side — it is re-registered the
 * next time the coordinator connects) instead of failing the whole load.
 */
function repairExternalCoordinatorIdentityCollisions(
  sessions: AppState["sessions"],
  orchestration: OrchestrationState,
  dropped: StateLoadDroppedRecord[],
): void {
  for (const coordinatorSession of Object.keys(orchestration.externalCoordinators)) {
    const conflict = findExternalCoordinatorConflict(coordinatorSession, sessions, orchestration);
    if (!conflict) {
      continue;
    }
    delete orchestration.externalCoordinators[coordinatorSession];
    dropped.push({
      section: "orchestration.externalCoordinators",
      key: coordinatorSession,
      reason: `conflicts with ${conflict}; dropped (re-registered on next coordinator connect)`,
    });
  }
}

function findExternalCoordinatorConflict(
  coordinatorSession: string,
  sessions: AppState["sessions"],
  orchestration: OrchestrationState,
): string | null {
  if (Object.values(sessions).some((session) =>
    sameCoordinatorSession(session.transport_session, coordinatorSession),
  )) {
    return "a logical session";
  }
  if (orchestration.workerBindings[coordinatorSession]) {
    return "a worker binding";
  }
  if (Object.values(orchestration.tasks).some(
    (task) =>
      task.workerSession === coordinatorSession &&
      (!isTerminalTaskStatus(task.status) || task.reviewPending !== undefined),
  )) {
    return "an active task worker session";
  }
  return null;
}

function isTerminalTaskStatus(status: OrchestrationTaskStatus): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

export interface StateStoreOptions {
  /** Injectable clock used for quarantine/corrupt backup file names. */
  now?: () => Date;
  /**
   * Injectable backup writer (tests simulate backup failures). May return the
   * path actually written when it differs from the requested one (the default
   * writer suffix-retries instead of overwriting an existing backup).
   */
  writeBackup?: (targetPath: string, content: string) => Promise<string | void>;
  /**
   * Injectable durable writer for the legacy logical_session_id migration
   * (tests simulate write failures). Defaults to the regular atomic save.
   */
  writeMigration?: (state: AppState) => Promise<void>;
}

/** Result of a side-effect-free {@link StateStore.inspect}. */
export interface StateLoadInspection {
  state: AppState;
  /** Null when the file is fully valid (or missing/empty). */
  report: StateLoadReport | null;
}

type ParsedStateFile =
  | { kind: "absent" }
  | { kind: "corrupt"; reason: string }
  | {
      kind: "parsed";
      state: AppState;
      dropped: StateLoadDroppedRecord[];
      migrated: StateLoadDroppedRecord[];
      content: string;
    };

export class StateStore {
  private loadReport: StateLoadReport | null = null;

  constructor(
    private readonly path: string,
    private readonly options: StateStoreOptions = {},
  ) {}

  /**
   * Report of the most recent load(): null when the file was fully valid (or
   * missing/empty), otherwise the dropped/repaired records plus the quarantine
   * or corrupt backup path. Callers log/print this so silent repair is visible.
   */
  get lastLoadReport(): StateLoadReport | null {
    return this.loadReport;
  }

  async load(): Promise<AppState> {
    this.loadReport = null;

    const read = await this.readAndParse();
    if (read.kind === "absent") {
      return createEmptyState();
    }
    if (read.kind === "corrupt") {
      return await this.recoverFromCorruptFile(read.reason);
    }
    if (read.dropped.length === 0 && read.migrated.length === 0) {
      // Happy path: no report, no backup I/O.
      return read.state;
    }

    const report: StateLoadReport = { dropped: read.dropped };
    if (read.migrated.length > 0) {
      report.migrated = read.migrated;
    }

    if (read.dropped.length > 0) {
      // Something was dropped/repaired. Back up the ORIGINAL bytes before
      // returning: debounced saves fire shortly after load and would otherwise
      // overwrite the only copy of the quarantined records.
      const quarantinePath = `${this.path}.quarantine-${this.fileTimestamp()}`;
      try {
        const written = await (this.options.writeBackup ?? defaultWriteBackup)(quarantinePath, read.content);
        report.quarantinePath = typeof written === "string" ? written : quarantinePath;
      } catch (error) {
        // Best-effort: losing the backup must not re-introduce the startup brick.
        report.backupError = error instanceof Error ? error.message : String(error);
      }
    }

    if (read.migrated.length > 0) {
      // Durable, fail-closed migration: newly assigned logical_session_id
      // values must reach disk BEFORE any caller sees the state. If this save
      // fails, load() rejects (buildApp then fails and no channel/plugin
      // starts) rather than publishing in-memory-only temporary ids.
      await this.persistMigration(read.state);
    }

    this.loadReport = report;
    return read.state;
  }

  /** Synchronous (awaited) atomic write of a migrated state, via the private-file writer. */
  private async persistMigration(state: AppState): Promise<void> {
    await (this.options.writeMigration ?? ((next: AppState) => this.save(next)))(state);
  }

  /**
   * Side-effect-free variant of load() for diagnostic callers (doctor): parses
   * and reports exactly what load() would drop/repair/migrate, but never writes
   * a quarantine backup, never renames a corrupt file, never persists pending
   * logical_session_id migrations, and does not touch {@link lastLoadReport}.
   */
  async inspect(): Promise<StateLoadInspection> {
    const read = await this.readAndParse();
    if (read.kind === "absent") {
      return { state: createEmptyState(), report: null };
    }
    if (read.kind === "corrupt") {
      return {
        state: createEmptyState(),
        report: { dropped: [{ section: "file", key: this.path, reason: read.reason }] },
      };
    }
    return {
      state: read.state,
      report:
        read.dropped.length > 0 || read.migrated.length > 0
          ? {
              dropped: read.dropped,
              ...(read.migrated.length > 0 ? { migrated: read.migrated } : {}),
            }
          : null,
    };
  }

  private async readAndParse(): Promise<ParsedStateFile> {
    let content: string;
    try {
      content = await readFile(this.path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { kind: "absent" };
      }
      throw error;
    }
    if (content.trim() === "") {
      return { kind: "absent" };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(content) as unknown;
    } catch (error) {
      return {
        kind: "corrupt",
        reason: `invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    if (!isRecord(parsed)) {
      return { kind: "corrupt", reason: "top-level value is not an object" };
    }

    const dropped: StateLoadDroppedRecord[] = [];
    const migrated: StateLoadDroppedRecord[] = [];
    return { kind: "parsed", state: parseState(parsed, this.path, dropped, migrated), dropped, migrated, content };
  }

  async save(state: AppState): Promise<void> {
    await writePrivateFileAtomic(
      this.path,
      JSON.stringify({ version: STATE_FILE_VERSION, ...state }, null, 2),
    );
  }

  private fileTimestamp(): string {
    const now = this.options.now?.() ?? new Date();
    // Filesystem-safe ISO timestamp (":" and "." are not portable in names).
    return now.toISOString().replace(/[:.]/g, "-");
  }

  /**
   * Whole-file corruption (JSON syntax error / non-object top level): rename
   * the file aside — not copy — so the next save does not fight the corrupt
   * bytes, then start from an empty state.
   */
  private async recoverFromCorruptFile(reason: string): Promise<AppState> {
    const corruptPath = `${this.path}.corrupt-${this.fileTimestamp()}`;
    const report: StateLoadReport = {
      dropped: [{ section: "file", key: this.path, reason }],
    };
    try {
      await rename(this.path, corruptPath);
      report.corruptPath = corruptPath;
    } catch (error) {
      report.backupError = error instanceof Error ? error.message : String(error);
    }
    this.loadReport = report;
    return createEmptyState();
  }
}

async function defaultWriteBackup(targetPath: string, content: string): Promise<string> {
  // state.json is 0600 (it can reference private chat keys); keep backups
  // private too. "wx" + suffix retry: a same-millisecond load (e.g. a second
  // process) must never overwrite an existing quarantine backup.
  for (let attempt = 0; ; attempt += 1) {
    const candidate = attempt === 0 ? targetPath : `${targetPath}-${attempt}`;
    try {
      await writeFile(candidate, content, { encoding: "utf8", mode: 0o600, flag: "wx" });
      return candidate;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || attempt >= 9) {
        throw error;
      }
    }
  }
}
