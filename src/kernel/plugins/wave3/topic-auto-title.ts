/**
 * Bot topic auto-title engine (TOPIC-004).
 *
 * Subscribes to `thread/after-turn` (via the topic-manager plugin) and
 * names a blank-created topic from its first completed turn. The listener
 * itself is strictly synchronous: the kernel `settle()` path awaits the
 * registered callback, so every network/model step runs on a detached
 * promise guarded by an AbortController registered in `inFlight`.
 *
 * Naming pipeline:
 * 1. admission check (`kind === "topic"`, not archived, `policy.autoTitle
 *    .pending === true`, no in-flight run for the thread);
 * 2. source extraction (first-turn user text + assistant text, 400 chars
 *    each);
 * 3. model call through the shared direct-utility resolver and
 *    `requestUtilityText` (`maxTokens: 64`, `timeoutMs: 4000`), or a
 *    zero-network deterministic fallback when no light model is configured;
 * 4. pre-commit re-read guard: pending still true, thread still active,
 *    revision unchanged;
 * 5. `threads.update` (manual-title path clears the marker) or an
 *    untitled terminal marker with a standard `thread.updated` event.
 */
import type { UtilityTextConfig, UtilityTextDeps, UtilityTextOutcome, UtilityTextRequestOptions } from "../../../bridge/engine/runtime/utility-text.js";
import { requestUtilityText } from "../../../bridge/engine/runtime/utility-text.js";
import { toRpcEvent } from "../../../threads/plugin/protocol.js";
import { emitThreadEvent } from "../../../threads/plugin/realtime.js";
import { appendEvent, messageText } from "../../../threads/plugin/store.js";
import type { DbService, DbSession } from "../../../threads/db.js";
import { toThread, type ThreadRow } from "../../../threads/rows.js";
import type { ThreadAfterTurnEvent } from "../../../threads/types.js";
import type { Context } from "../../context.js";
import { AUTO_REVIEW_DIRECT_SETTINGS_KEY } from "../auto-review-settings.js";
import {
  DIRECT_UTILITY_SETTINGS_KEY,
  resolveDirectUtilityConfig,
  type ResolvedDirectUtilityConfig,
} from "../direct-utility-config.js";
import type { SettingsStore } from "../settings-plugin.js";
import { recordValue } from "./shared.js";

export const AUTO_TITLE_MAX_CODE_POINTS = 60;
export const AUTO_TITLE_MAX_TOKENS = 64;
export const AUTO_TITLE_TIMEOUT_MS = 4_000;
export const AUTO_TITLE_CONTEXT_CHARS = 400;

const AUTO_TITLE_PROMPT_SYSTEM = "You write a concise title for a chat topic. "
  + "Reply with only the title, in the same language as the user's message. "
  + "Do not use quotes, markdown, or any prefix. "
  + "Keep it under 60 characters, on a single line, with no trailing punctuation.";

const GENERIC_TITLES = new Set(["topic", "untitled", "new topic", "title"]);

const QUOTE_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ["\"", "\""],
  ["'", "'"],
  ["`", "`"],
  ["\u201c", "\u201d"],
  ["\u2018", "\u2019"],
  ["\u300c", "\u300d"],
  ["\u300e", "\u300f"],
];

const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function graphemes(text: string): string[] {
  return Array.from(graphemeSegmenter.segment(text), (entry) => entry.segment);
}

function clipText(text: string, limit: number): string {
  const parts = graphemes(text);
  return parts.length <= limit ? text : parts.slice(0, limit).join("");
}

function truncateTitle(text: string): string {
  const parts = graphemes(text);
  if (parts.length <= AUTO_TITLE_MAX_CODE_POINTS) return parts.join("");
  let cut = parts.slice(0, AUTO_TITLE_MAX_CODE_POINTS);
  const last = cut[cut.length - 1] ?? "";
  const next = parts[AUTO_TITLE_MAX_CODE_POINTS] ?? "";
  // Do not split an ASCII word in half when a nearby space exists.
  if (/[A-Za-z0-9]/.test(last) && /[A-Za-z0-9]/.test(next)) {
    for (let index = cut.length - 1; index >= Math.floor(AUTO_TITLE_MAX_CODE_POINTS / 2); index -= 1) {
      if (/\s/.test(cut[index] ?? "")) {
        cut = cut.slice(0, index);
        break;
      }
    }
  }
  return cut.join("").replace(/[\s.,;:!?\u3002\uff0c\uff1b\uff1a\uff01\uff1f]+$/u, "").trim();
}

function stripWrappingQuotes(text: string): string {
  let current = text.trim();
  for (let round = 0; round < 3; round += 1) {
    const first = current[0];
    const last = current[current.length - 1];
    if (current.length >= 2 && first !== undefined && last !== undefined
      && QUOTE_PAIRS.some(([open, close]) => first === open && last === close)) {
      current = current.slice(1, -1).trim();
      continue;
    }
    break;
  }
  return current;
}

/** Validate/clean one model-produced title. Returns null when unusable. */
export function sanitizeAutoTitle(raw: string): string | null {
  if (typeof raw !== "string" || raw.length === 0) return null;
  const withoutFences = raw.replace(/```[^\n]*\n?/g, " ").replace(/```/g, " ");
  const firstLine = withoutFences.split(/\r?\n/).map((line) => line.trim()).find((line) => line.length > 0) ?? "";
  if (firstLine.length === 0) return null;
  let title = firstLine;
  title = title.replace(/^\s{0,3}#{1,6}\s+/, "");
  title = title.replace(/^\s{0,3}>\s?/, "");
  title = title.replace(/^\s{0,3}(?:[-*+]|\d+[.)])\s+/, "");
  title = title.replace(/^(?:title|topic|name|subject)\s*[:\uff1a-]\s*/i, "");
  title = title.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
  title = title.replace(/`([^`]*)`/g, "$1");
  title = title.replace(/[*_~]{1,3}/g, " ");
  title = stripWrappingQuotes(title);
  title = title.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  title = title.replace(/[\s.,;:!?\u3002\uff0c\uff1b\uff1a\uff01\uff1f\u3001]+$/u, "").trim();
  if (title.length === 0) return null;
  if (!/[\p{L}\p{N}]/u.test(title)) return null;
  if (/^https?:\/\/\S+$/i.test(title)) return null;
  const lowered = title.toLowerCase();
  if (GENERIC_TITLES.has(lowered)) return null;
  const truncated = truncateTitle(title);
  return truncated.length > 0 ? truncated : null;
}

/** Deterministic smart-truncation fallback. Returns "" when no usable text. */
export function smartFallbackTitle(raw: string): string {
  if (typeof raw !== "string") return "";
  let text = raw.replace(/\r\n?/g, "\n");
  text = text.replace(/```[\s\S]*?```/g, " ");
  text = text.replace(/`([^`]*)`/g, "$1");
  text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, " ");
  text = text.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
  text = text.replace(/https?:\/\/\S+/gi, " ");
  text = text.replace(/<\/?[a-z][^>]*>/gi, " ");
  text = text.replace(/^\s{0,3}#{1,6}\s+/gm, "");
  text = text.replace(/^\s{0,3}>\s?/gm, "");
  text = text.replace(/^\s{0,3}(?:[-*+]|\d+[.)])\s+/gm, "");
  text = text.replace(/[*_~]{1,3}/g, " ");
  text = text.replace(/[\u0000-\u001f\u007f]/g, " ");
  text = text.replace(/\s+/g, " ").trim();
  if (text.length === 0) return "";
  const terminator = /[\u3002\uff01\uff1f\uff1b]|[.!?;](?=\s|$)/u.exec(text);
  let first = terminator ? text.slice(0, terminator.index) : text;
  first = first.replace(/[\s.,;:!?\u3002\uff0c\uff1b\uff1a\uff01\uff1f\u3001]+$/u, "").trim();
  if (!/[\p{L}\p{N}]/u.test(first)) {
    first = text.replace(/[\s.,;:!?\u3002\uff0c\uff1b\uff1a\uff01\uff1f\u3001]+$/u, "").trim();
  }
  if (!/[\p{L}\p{N}]/u.test(first)) return "";
  return truncateTitle(first);
}

/** Build the pure-ASCII naming prompt (the model mirrors the user's language). */
export function buildAutoTitlePrompt(source: { userText: string; assistantText: string }): { system: string; user: string } {
  const user = [
    "User message:",
    clipText(source.userText, AUTO_TITLE_CONTEXT_CHARS),
    "",
    "Assistant reply:",
    clipText(source.assistantText, AUTO_TITLE_CONTEXT_CHARS),
    "",
    "Title:",
  ].join("\n");
  return { system: AUTO_TITLE_PROMPT_SYSTEM, user };
}

export interface TopicAutoTitleOptions {
  /** Host/test seam replacing the SettingsStore-backed direct-config resolution. */
  resolveDirectConfig?: (predictionStored: unknown, autoReviewStored: unknown) => ResolvedDirectUtilityConfig | undefined;
  /** Host/test seam replacing the direct HTTP transport. */
  requestText?: (
    config: UtilityTextConfig,
    options: UtilityTextRequestOptions,
    deps?: UtilityTextDeps,
  ) => Promise<UtilityTextOutcome>;
  /** Host/test fetch implementation passed to `requestUtilityText`. */
  fetchImpl?: typeof fetch;
  deps?: UtilityTextDeps;
  maxTokens?: number;
  timeoutMs?: number;
}

export interface TopicAutoTitleDeps {
  ctx: Context;
  db: DbService;
  instanceId: () => string;
  store?: Pick<SettingsStore, "get">;
  options?: TopicAutoTitleOptions;
}

export interface TopicAutoTitleEngine {
  onAfterTurn(event: ThreadAfterTurnEvent): void;
  dispose(): void;
}

function readThreadRow(db: DbService, threadId: string): ThreadRow | undefined {
  return db.transaction((session) => session.get<ThreadRow>("SELECT * FROM threads WHERE id = ?", [threadId]), "deferred");
}

function pendingOf(thread: { policy: Record<string, unknown> }): Record<string, unknown> {
  return recordValue(thread.policy.autoTitle);
}

export function createTopicAutoTitle(deps: TopicAutoTitleDeps): TopicAutoTitleEngine {
  const { ctx, db } = deps;
  // Emit from the threads scheduler's own context so the per-context
  // "already emitted" ledger stays consistent and the scheduler does not
  // republish the same seq as a missing event.
  const threadCtx = (ctx.threads as unknown as {
    scheduler?: { eventContext?: Context };
  } | undefined)?.scheduler?.eventContext ?? ctx;
  const options = deps.options ?? {};
  const maxTokens = options.maxTokens ?? AUTO_TITLE_MAX_TOKENS;
  const timeoutMs = options.timeoutMs ?? AUTO_TITLE_TIMEOUT_MS;
  const request = options.requestText ?? requestUtilityText;
  const requestDeps: UtilityTextDeps = {
    ...(options.deps ?? {}),
    ...(options.fetchImpl ? { fetchFn: options.fetchImpl } : {}),
  };
  const inFlight = new Map<string, AbortController>();
  let disposed = false;

  const resolveConfig = async (): Promise<UtilityTextConfig | undefined> => {
    const instanceId = deps.instanceId();
    const predictionStored = await deps.store?.get("instance", instanceId, DIRECT_UTILITY_SETTINGS_KEY);
    const autoReviewStored = await deps.store?.get("instance", instanceId, AUTO_REVIEW_DIRECT_SETTINGS_KEY);
    const resolved = options.resolveDirectConfig
      ? options.resolveDirectConfig(predictionStored, autoReviewStored)
      : resolveDirectUtilityConfig(predictionStored, autoReviewStored, timeoutMs);
    return resolved?.config;
  };

  const collectSource = (event: ThreadAfterTurnEvent): { userText: string; assistantText: string } => {
    return db.transaction((session: DbSession) => {
      let userText = event.turnId ? messageText(session, event.turnId) : "";
      if (userText.trim().length === 0) {
        const first = session.get<{ turn_id: string | null }>(
          "SELECT turn_id FROM events WHERE thread_id = ? AND kind = 'message' AND actor = 'human' ORDER BY seq ASC LIMIT 1",
          [event.threadId],
        );
        if (first?.turn_id) userText = messageText(session, first.turn_id);
      }
      let assistantText = typeof event.text === "string" ? event.text : "";
      if (assistantText.trim().length === 0 && event.turnId) {
        const rows = session.all<{ payload_json: string }>(
          "SELECT payload_json FROM events WHERE thread_id = ? AND turn_id = ? AND kind = 'trace' ORDER BY seq ASC",
          [event.threadId, event.turnId],
        );
        const parts: string[] = [];
        for (const row of rows) {
          let payload: Record<string, unknown>;
          try {
            payload = recordValue(JSON.parse(row.payload_json));
          } catch {
            continue;
          }
          const stream = recordValue(payload.stream);
          if (stream.type === "prompt.segment" && typeof stream.text === "string") parts.push(stream.text);
        }
        assistantText = parts.join("");
      }
      return { userText, assistantText };
    }, "deferred");
  };

  const clearPendingMarker = (threadId: string, expectedRevision: number, untitled: boolean): void => {
    db.transaction((session: DbSession) => {
      const row = session.get<ThreadRow>("SELECT * FROM threads WHERE id = ?", [threadId]);
      if (!row) return;
      const thread = toThread(row);
      if (thread.archived || thread.revision !== expectedRevision) return;
      if (pendingOf(thread).pending !== true) return;
      const timestamp = new Date().toISOString();
      const nextPolicy = { ...thread.policy, autoTitle: { pending: false, untitled } };
      session.run(
        "UPDATE threads SET policy_json = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND revision = ? AND archived = 0",
        [JSON.stringify(nextPolicy), timestamp, threadId, expectedRevision],
      );
    }, "immediate");
  };

  const writeUntitledTerminal = (threadId: string, expectedRevision: number): void => {
    const written = db.transaction((session: DbSession) => {
      const row = session.get<ThreadRow>("SELECT * FROM threads WHERE id = ?", [threadId]);
      if (!row) return undefined;
      const thread = toThread(row);
      if (thread.archived || thread.revision !== expectedRevision) return undefined;
      if (pendingOf(thread).pending !== true) return undefined;
      const timestamp = new Date().toISOString();
      const nextPolicy = { ...thread.policy, autoTitle: { pending: false, untitled: true } };
      const changed = session.run(
        "UPDATE threads SET policy_json = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND revision = ? AND archived = 0",
        [JSON.stringify(nextPolicy), timestamp, threadId, expectedRevision],
      );
      if (Number(changed.changes) !== 1) return undefined;
      return appendEvent(session, threadId, {
        kind: "thread.updated",
        actor: "system",
        payload: { action: "thread.updated", detail: { title: thread.title, autoTitle: { pending: false, untitled: true } } },
      });
    }, "immediate");
    if (written) emitThreadEvent(threadCtx, deps.instanceId(), toRpcEvent(written));
  };

  const finalize = async (
    threadId: string,
    expectedRevision: number,
    controller: AbortController,
    title: string | null,
  ): Promise<void> => {
    if (disposed || controller.signal.aborted) return;
    const latestRow = readThreadRow(db, threadId);
    if (!latestRow) return;
    const latest = toThread(latestRow);
    if (latest.archived || pendingOf(latest).pending !== true) return;
    if (latest.revision !== expectedRevision) {
      // Something else moved the thread while the model was working
      // (settings/policy/clear); never overwrite the title, just close the
      // marker so a later turn cannot retry or loop.
      clearPendingMarker(threadId, latest.revision, true);
      return;
    }
    if (!title) {
      writeUntitledTerminal(threadId, expectedRevision);
      return;
    }
    try {
      await ctx.rpc.dispatch("threads.update", {
        instanceId: deps.instanceId(),
        threadId,
        title,
        expectedRevision,
      });
    } catch {
      const afterRow = readThreadRow(db, threadId);
      if (!afterRow) return;
      const after = toThread(afterRow);
      if (!after.archived && pendingOf(after).pending === true) {
        clearPendingMarker(threadId, after.revision, true);
      }
    }
  };

  const runAutoTitle = async (
    threadId: string,
    expectedRevision: number,
    controller: AbortController,
    source: { userText: string; assistantText: string },
  ): Promise<void> => {
    try {
      if (disposed || controller.signal.aborted) return;
      if (source.userText.trim().length === 0) {
        // Pure attachment / empty user prompt: never call the model.
        writeUntitledTerminal(threadId, expectedRevision);
        return;
      }
      let title: string | null = null;
      const config = await resolveConfig();
      if (disposed || controller.signal.aborted) return;
      if (config) {
        const prompt = buildAutoTitlePrompt(source);
        try {
          const outcome = await request(config, {
            system: prompt.system,
            user: prompt.user,
            maxTokens,
            disableReasoning: true,
            timeoutMs,
            signal: controller.signal,
            beforeDispatch: () => {
              if (disposed || controller.signal.aborted) return false;
              const row = readThreadRow(db, threadId);
              if (!row || row.archived === 1) return false;
              const thread = toThread(row);
              return pendingOf(thread).pending === true && thread.revision === expectedRevision;
            },
          }, requestDeps);
          if (disposed || controller.signal.aborted) return;
          if (outcome.kind === "text") title = sanitizeAutoTitle(outcome.text);
        } catch {
          title = null;
        }
      }
      if (disposed || controller.signal.aborted) return;
      if (!title) {
        const fallback = smartFallbackTitle(source.userText) || smartFallbackTitle(source.assistantText);
        title = fallback.length > 0 ? fallback : null;
      }
      await finalize(threadId, expectedRevision, controller, title);
    } catch {
      if (disposed || controller.signal.aborted) return;
      const row = readThreadRow(db, threadId);
      if (!row || row.archived === 1) return;
      const thread = toThread(row);
      if (pendingOf(thread).pending === true) clearPendingMarker(threadId, thread.revision, true);
    }
  };

  const onAfterTurn = (event: ThreadAfterTurnEvent): void => {
    if (disposed || event.status !== "completed") return;
    const threadId = event.threadId;
    if (!threadId || inFlight.has(threadId)) return;
    const row = readThreadRow(db, threadId);
    if (!row || row.archived === 1) return;
    const thread = toThread(row);
    if (thread.kind !== "topic") return;
    if (pendingOf(thread).pending !== true) return;
    const controller = new AbortController();
    inFlight.set(threadId, controller);
    const expectedRevision = thread.revision;
    let source: { userText: string; assistantText: string };
    try {
      source = collectSource(event);
    } catch {
      source = { userText: "", assistantText: typeof event.text === "string" ? event.text : "" };
    }
    void runAutoTitle(threadId, expectedRevision, controller, source).catch(() => {}).finally(() => {
      if (inFlight.get(threadId) === controller) inFlight.delete(threadId);
    });
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    for (const controller of inFlight.values()) controller.abort();
    inFlight.clear();
  };

  return { onAfterTurn, dispose };
}
