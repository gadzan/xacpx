/**
 * Model/agent switch intents, graded switch plans, and the pending-handoff
 * registry.
 *
 * A switch never interrupts the running turn: the UI registers an intent
 * (bumping a monotonic revision), and the send boundary commits it with a
 * CAS check. `classifySwitchPlan` grades the move as `noop` / `hot` /
 * `rebuild`, where cross-machine moves and unreliable resume engines are
 * forced through a full handoff and parked sessions are never reused.
 */

import { wrapAgentHandoff } from "./agent-handoff";

export interface SwitchTarget {
  /** Omitted or equal to the current instance: same machine. */
  instanceId?: string;
  agent: string;
  /** Omitted: preserve on the same agent, use the new agent default after an agent change. */
  model?: string;
  /** Explicitly clear a forced model and rebuild on the adapter default. */
  resetModel?: true;
  /** Omitted: preserve on the same agent, use the new agent default after an agent change. */
  effort?: string;
  /** Explicitly clear a forced effort and rebuild on the adapter default. */
  resetEffort?: true;
}

export interface SwitchIntentRecord {
  target: SwitchTarget;
  /** Monotonic per registration; every reselection bumps it. */
  revision: number;
  /** `/clear` generation the intent belongs to; a newer epoch voids it. */
  clearEpoch: number;
  createdAt: string;
  reason?: string;
}

export interface RegisterSwitchIntentOptions {
  clearEpoch?: number;
  reason?: string;
  /** Persistent high-water revision; never reuse a revision after cancellation. */
  revision?: number;
}

/** Register (or reselect) a switch intent: always a fresh monotonic revision. */
export function registerSwitchIntent(
  previous: SwitchIntentRecord | undefined,
  target: SwitchTarget,
  options: RegisterSwitchIntentOptions = {},
): SwitchIntentRecord {
  return {
    target: { ...target },
    revision: options.revision ?? (previous?.revision ?? 0) + 1,
    clearEpoch: options.clearEpoch ?? previous?.clearEpoch ?? 0,
    createdAt: new Date().toISOString(),
    ...(options.reason !== undefined ? { reason: options.reason } : {}),
  };
}

export type CasCommitResult =
  | { ok: true; record: SwitchIntentRecord }
  | { ok: false; current: SwitchIntentRecord };

/**
 * Commit a pending intent at the send boundary. The committer must present
 * the revision it registered against; a concurrent reselection wins and the
 * stale commit loses without mutating anything.
 */
export function commitSwitchIntentCas(
  current: SwitchIntentRecord,
  expectedRevision: number,
  target: SwitchTarget,
  options: RegisterSwitchIntentOptions = {},
): CasCommitResult {
  if (current.revision !== expectedRevision) return { ok: false, current };
  return {
    ok: true,
    record: {
      target: { ...target },
      revision: current.revision + 1,
      clearEpoch: options.clearEpoch ?? current.clearEpoch,
      createdAt: new Date().toISOString(),
      ...(options.reason !== undefined ? { reason: options.reason } : {}),
    },
  };
}

export interface CurrentEngine {
  instanceId: string;
  agent: string;
  model?: string;
  effort?: string;
}

export interface SwitchCapabilities {
  /** The adapter can swap model/effort on the live session. */
  hotModelSwitch: boolean;
  /** Whether the engine's sessions can be resumed after parking. */
  resumable: boolean;
}

export type RebuildReason =
  | "hot-switch-unsupported"
  | "engine-changed"
  | "cross-machine"
  | "resume-anchor-missing";

export type SwitchPlan =
  | { kind: "noop" }
  | { kind: "hot"; changes: Array<"model" | "effort"> }
  | {
      kind: "rebuild";
      reason: RebuildReason;
      /** Same-machine resumable anchor the new engine may try first. */
      resumeAnchor?: { agentSessionId: string; transportSession?: string };
      /** Deterministic fallback when resume is unavailable or fails. */
      fallback: "full-handoff";
    };

function sameText(left: string | undefined, right: string | undefined): boolean {
  return (left ?? "") === (right ?? "");
}

/**
 * Grade a switch. Cross-machine moves (`instanceId` change) and engines
 * without a resume anchor always rebuild through a full handoff; only an
 * unchanged machine + engine + hot-capable model/effort change stays live.
 */
export function classifySwitchPlan(
  current: CurrentEngine,
  target: SwitchTarget,
  capabilities: SwitchCapabilities,
  resumeAnchor?: { agentSessionId: string; transportSession?: string },
  localInstanceId?: string,
): SwitchPlan {
  const sameMachine = target.instanceId === undefined || target.instanceId === current.instanceId;
  if (!sameMachine) {
    // Parked sessions are keyed per machine and resume is unreliable across
    // the wire: never reuse them, except a verified return to this daemon.
    if (target.instanceId === localInstanceId && resumeAnchor && capabilities.resumable) {
      return { kind: "rebuild", reason: "cross-machine", resumeAnchor, fallback: "full-handoff" };
    }
    return { kind: "rebuild", reason: "cross-machine", fallback: "full-handoff" };
  }
  if (target.agent !== current.agent) {
    if (resumeAnchor && capabilities.resumable) {
      return { kind: "rebuild", reason: "engine-changed", resumeAnchor, fallback: "full-handoff" };
    }
    return {
      kind: "rebuild",
      reason: resumeAnchor ? "engine-changed" : "resume-anchor-missing",
      ...(resumeAnchor ? { resumeAnchor } : {}),
      fallback: "full-handoff",
    };
  }
  const changes: Array<"model" | "effort"> = [];
  if (target.resetModel ? current.model !== undefined : target.model !== undefined && !sameText(target.model, current.model)) changes.push("model");
  if (target.resetEffort ? current.effort !== undefined : target.effort !== undefined && !sameText(target.effort, current.effort)) changes.push("effort");
  if (changes.length === 0) return { kind: "noop" };
  if (target.resetModel || target.resetEffort) {
    return { kind: "rebuild", reason: "hot-switch-unsupported", fallback: "full-handoff" };
  }
  if (!capabilities.hotModelSwitch) {
    return { kind: "rebuild", reason: "hot-switch-unsupported", fallback: "full-handoff" };
  }
  return { kind: "hot", changes };
}

// --- PendingHandoffRegistry -------------------------------------------------

export interface PendingHandoffEntry {
  text: string;
  clearEpoch: number;
  revision?: number;
  createdAt: string;
}

interface StoredHandoff extends PendingHandoffEntry {
  state: "pending" | "consumed";
  consumedAt?: string;
}

export type HandoffBoundaryEvent =
  | { kind: "agent_switch"; text: string; clearEpoch: number; revision?: number }
  | { kind: "user_message" }
  | { kind: "clear" };

/**
 * Holds one assembled handoff per session until the new engine accepts it.
 * `prependHandoffToUserMessage` only returns combined dispatch text — the
 * stored user message is never polluted and the DB original stays intact.
 * Consumption is two-phase: `markConsumed` tombstones, `sweepTombstones`
 * purges, so a dispatch retry inside the grace window still finds its text.
 */
export class PendingHandoffRegistry {
  private readonly entries = new Map<string, StoredHandoff>();

  setPendingHandoff(
    key: string,
    handoff: { text: string; clearEpoch: number; revision?: number },
  ): void {
    this.entries.set(key, {
      text: handoff.text,
      clearEpoch: handoff.clearEpoch,
      createdAt: new Date().toISOString(),
      ...(handoff.revision !== undefined ? { revision: handoff.revision } : {}),
      state: "pending",
    });
  }

  /** Latest pending handoff, or undefined when consumed, missing, or epoch-void. */
  peek(key: string, currentClearEpoch: number): PendingHandoffEntry | undefined {
    const stored = this.entries.get(key);
    if (!stored || stored.state !== "pending") return undefined;
    if (stored.clearEpoch !== currentClearEpoch) return undefined;
    const { state: _state, consumedAt: _consumedAt, ...entry } = stored;
    return entry;
  }

  prependHandoffToUserMessage(key: string, userText: string, currentClearEpoch: number): string {
    const pending = this.peek(key, currentClearEpoch);
    if (!pending || !pending.text) return userText;
    if (!userText) return wrapAgentHandoff(pending.text);
    return `${wrapAgentHandoff(pending.text)}\n\n${userText}`;
  }

  /** Consume only after the dispatch was accepted; failed sends must not call this. */
  markConsumed(key: string, currentClearEpoch: number): boolean {
    const stored = this.entries.get(key);
    if (!stored || stored.state !== "pending" || stored.clearEpoch !== currentClearEpoch) return false;
    stored.state = "consumed";
    stored.consumedAt = new Date().toISOString();
    return true;
  }

  /** Purge consumed tombstones older than `ttlMs`. Returns the purged count. */
  sweepTombstones(nowMs: number, ttlMs: number): number {
    let purged = 0;
    for (const [key, stored] of this.entries) {
      if (stored.state !== "consumed") continue;
      const consumedAt = stored.consumedAt ? Date.parse(stored.consumedAt) : Number.NaN;
      if (Number.isNaN(consumedAt) || nowMs - consumedAt >= ttlMs) {
        this.entries.delete(key);
        purged += 1;
      }
    }
    return purged;
  }

  /**
   * Rebuild from persisted boundary records: the last `agent_switch` wins,
   * but any newer user message or `/clear` voids it.
   */
  rebuildFromBoundary(
    key: string,
    events: readonly HandoffBoundaryEvent[],
  ): { restored: boolean; text?: string } {
    let candidate: { text: string; clearEpoch: number; revision?: number } | undefined;
    for (const event of events) {
      if (event.kind === "agent_switch") {
        candidate = {
          text: event.text,
          clearEpoch: event.clearEpoch,
          ...(event.revision !== undefined ? { revision: event.revision } : {}),
        };
      } else {
        candidate = undefined;
      }
    }
    if (!candidate) return { restored: false };
    this.setPendingHandoff(key, candidate);
    return { restored: true, text: candidate.text };
  }

  /** Merge handoff texts for fork scenarios (parent chain + new), skipping empties. */
  static compose(texts: readonly (string | undefined)[]): string {
    return texts.map((text) => text?.trim() ?? "").filter(Boolean).join("\n\n");
  }

  get size(): number {
    return this.entries.size;
  }
}
