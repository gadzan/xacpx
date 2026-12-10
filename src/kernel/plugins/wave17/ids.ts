export const COLLAB_BUS_PLUGIN_ID = "plugin-collab-bus";

export const OFFICIAL_WAVE17_PLUGIN_IDS: ReadonlySet<string> = new Set([
  COLLAB_BUS_PLUGIN_ID,
]);

export const COLLAB_MODES = [
  "message",
  "broadcast",
  "delegate",
  "handoff",
  "review_request",
  "review_verdict",
] as const;

export type CollabMode = (typeof COLLAB_MODES)[number];

export const COLLAB_STATUSES = [
  "sent",
  "running",
  "completed",
  "failed",
  "cancelled",
] as const;

export type CollabStatus = (typeof COLLAB_STATUSES)[number];

export type CollabThreadKind = "session" | "direct" | "group" | "topic";

export type CollabVerdict = "request" | "approve" | "request_changes";

export interface CollabEnvelope {
  id: string;
  sourceThreadId: string;
  sourceTitle: string;
  sourceKind: CollabThreadKind;
  targetThreadId: string;
  targetTitle: string;
  targetKind: CollabThreadKind;
  mode: CollabMode;
  status: CollabStatus;
  correlationId: string;
  parentEnvelopeId?: string;
  depth: number;
  autoReturn: boolean;
  round?: number;
  maxRounds?: number;
  verdict?: CollabVerdict;
  summary: string;
  targetTurnId?: string;
  replyText?: string;
  createdAt: string;
  updatedAt: string;
  settledAt?: string;
}

export interface CollabGraphNode {
  threadId: string;
  title: string;
  kind: CollabThreadKind;
}

export interface CollabGraphEdge {
  id: string;
  sourceThreadId: string;
  targetThreadId: string;
  mode: CollabMode;
  status: CollabStatus;
  updatedAt: string;
}

export const MAX_COLLAB_DEPTH = 4;
export const DEFAULT_COLLAB_DEPTH_LIMIT = 4;
export const MAX_COLLAB_ROUNDS = 5;
