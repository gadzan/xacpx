import { createHash } from "node:crypto";

export const SEAMLESS_SWITCH_PLUGIN_ID = "plugin-seamless-switch";

export const OFFICIAL_WAVE20_SEAMLESS_SWITCH_PLUGIN_IDS: ReadonlySet<string> = new Set([
  SEAMLESS_SWITCH_PLUGIN_ID,
]);

export const HANDOFF_MODES = ["native", "delta", "full"] as const;
export type HandoffMode = (typeof HANDOFF_MODES)[number];

export const HANDOFF_REASONS = [
  "agent-switch",
  "model-window-switch",
  "context-overflow",
  "idle-gap",
  "manual",
] as const;
export type HandoffReason = (typeof HANDOFF_REASONS)[number];

export const HANDOFF_HISTORY_STATUSES = ["injected", "delivered", "rolled-back"] as const;
export type HandoffHistoryStatus = (typeof HANDOFF_HISTORY_STATUSES)[number];

export interface ParkedSessionRecord {
  threadId: string;
  memberId: string;
  agentKey: string;
  agent: string;
  driver: string;
  model?: string;
  executionInstanceId?: string;
  clearEpoch: number;
  logicalSessionId: string;
  watermarkSeq: number;
  lastTurnId?: string;
  estimatedContextTokens: number;
  nativeResumeSupported: boolean;
  parkedAt: string;
  updatedAt: string;
}

export interface SwitchHistoryEntry {
  id: string;
  threadId: string;
  memberId: string;
  clearEpoch: number;
  fromAgent?: string;
  toAgent: string;
  mode: HandoffMode;
  reason: HandoffReason;
  fromSeq: number;
  toSeq: number;
  includedMessages: number;
  charCount: number;
  utf8Bytes: number;
  estimatedTokens: number;
  turnId?: string;
  status: HandoffHistoryStatus;
  createdAt: string;
}

export interface SwitchPreviewResult {
  threadId: string;
  fromAgent: string | null;
  toAgent: string;
  mode: HandoffMode;
  reason: HandoffReason;
  deltaMessages: number;
  totalMessages: number;
  estimatedTokens: number;
  estimatedUtf8Bytes: number;
  parkedSession: ParkedSessionRecord | null;
  budgetCapped: boolean;
}

export interface SeamlessSwitchPolicy {
  contextWindowRatio: number;
  maxCrossEngineTokens: number;
  maxUtf8Bytes: number;
  idleGapMinutes: number;
  autoDeltaOnReturn: boolean;
}

export const DEFAULT_SEAMLESS_SWITCH_POLICY: SeamlessSwitchPolicy = {
  contextWindowRatio: 0.3,
  maxCrossEngineTokens: 32_000,
  maxUtf8Bytes: 100_000,
  idleGapMinutes: 120,
  autoDeltaOnReturn: true,
};

export const SEAMLESS_SWITCH_POLICY_LIMITS = {
  contextWindowRatio: { min: 0.05, max: 0.8 },
  maxCrossEngineTokens: { min: 1024, max: 128_000 },
  maxUtf8Bytes: { min: 4096, max: 180_000 },
  idleGapMinutes: { min: 5, max: 10_080 },
} as const;

/** Provider-only handoff fences, byte-compatible with stripAgentHandoff. */
export const HANDOFF_START = "\u0000xacpx-handoff\u0000";
export const HANDOFF_END_LINE = ">>>END HISTORY";

/**
 * Map an agent/model identifier onto the logical-session namespace. Special
 * characters collapse to `-`, which would collide `vendor/model` with
 * `vendor-model`; append a short deterministic hash of the original whenever
 * cleaning changed the string so distinct engines keep distinct sessions.
 */
export function sanitizeAgentKey(agent: string): string {
  const cleaned = agent.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  const base = cleaned.length > 0 ? cleaned : "agent";
  return base === agent ? base : `${base}-${createHash("sha256").update(agent).digest("hex").slice(0, 8)}`;
}

export function agentKeyFor(agent: string, model?: string, executionInstanceId?: string): string {
  const parts = [sanitizeAgentKey(agent)];
  if (model) parts.push(sanitizeAgentKey(model));
  if (executionInstanceId) parts.push(sanitizeAgentKey(executionInstanceId));
  return parts.join("@");
}

export function logicalSessionIdFor(
  baseSessionId: string,
  agentKey: string,
): string {
  return `${baseSessionId}:engine:${sanitizeAgentKey(agentKey)}`;
}
