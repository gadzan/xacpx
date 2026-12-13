/**
 * Pure conversation-to-Markdown export. Layout-free and DOM-free.
 *
 * Real kernel shapes (as the browser receives them after `toRpcEvent`):
 * - user questions: `kind: "message"` (own; `payload.text`, optional
 *   `payload.metadata.source === "scheduler"`). The queue-edit overlay
 *   arrives as `message.revised` and rewrites only the own row's text.
 * - settled assistant replies: `kind: "lifecycle"` with
 *   `payload.action === "turn.settled"` and `payload.result.text`
 *   (the kernel writes `kind: "turn.settled"`, the protocol maps it).
 * - unsettled/interrupted replies: `kind: "trace"` text shards
 *   (`payload.stream.type === "prompt.segment"`, `payload.stream.text`),
 *   concatenated like the timeline's `turnPartsFromEvents`. When the same
 *   (turnId, workItemId/member) already settled, the settled text wins and
 *   shards are never double-exported.
 * - slash-command receipts: `kind: "lifecycle"`,
 *   `payload.action === "command.exec"`, `payload.command` (the triggering
 *   command text, kernel-truncated) and non-empty `payload.reply`.
 * - non-own `kind: "message"` rows (legacy shapes) export as assistant text.
 */
import type { ThreadEvent } from "@ganglion/xacpx-relay-protocol";
import type { ThreadLocale } from "./text";
import { resolveThreadLocale } from "./text";

export interface ExportMember {
  id: string;
  name?: string;
}

export interface FormatThreadMarkdownInput {
  title: string;
  events: readonly ThreadEvent[];
  members?: ReadonlyArray<ExportMember>;
  locale?: ThreadLocale;
  exportedAt?: Date;
}

export interface FormatThreadMarkdownResult {
  markdown: string;
  messageCount: number;
}

function payload(event: ThreadEvent): Record<string, unknown> {
  return typeof event.payload === "object" && event.payload !== null && !Array.isArray(event.payload)
    ? (event.payload as Record<string, unknown>)
    : {};
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function turnIdFor(event: ThreadEvent): string | undefined {
  const value = payload(event).turnId;
  return event.turnId ?? (typeof value === "string" && value ? value : undefined);
}

function memberIdFor(event: ThreadEvent): string | undefined {
  const value = payload(event);
  return event.memberId ?? (typeof value.memberId === "string" ? value.memberId : undefined);
}

/** Same own/agent split as ThreadTimeline.messageOwn. */
function messageOwn(event: ThreadEvent): boolean {
  const value = payload(event);
  if (value.own === true || value.role === "user") return true;
  if ((event as { actor?: unknown }).actor === "human") return true;
  if (event.kind !== "message") return false;
  if (event.memberId !== undefined || value.memberId !== undefined || value.speaker !== undefined || value.author !== undefined) return false;
  return !["assistant", "agent", "bot", "system"].includes(typeof value.role === "string" ? value.role : "");
}

function schedulerSourced(event: ThreadEvent): boolean {
  const metadata = payload(event).metadata;
  return !!metadata && typeof metadata === "object" && !Array.isArray(metadata)
    && (metadata as Record<string, unknown>).source === "scheduler";
}

function speakerName(event: ThreadEvent, members: ReadonlyArray<ExportMember>): string | undefined {
  const value = payload(event);
  const memberId = memberIdFor(event);
  const member = memberId ? members.find((entry) => entry.id === memberId) : undefined;
  if (member?.name?.trim()) return member.name.trim();
  const speaker = value.speaker ?? value.author;
  return typeof speaker === "string" && speaker.trim() ? speaker.trim() : undefined;
}

function settledText(event: ThreadEvent): string | null {
  const data = payload(event);
  if (event.kind !== "lifecycle" || data.action !== "turn.settled") return null;
  const result = asRecord(data.result);
  const text = typeof result?.text === "string" ? (result.text as string)
    : typeof data.text === "string" ? (data.text as string) : null;
  return text && text.trim() ? text : null;
}

function traceText(event: ThreadEvent): string | null {
  if (event.kind !== "trace") return null;
  const data = payload(event);
  const stream = asRecord(data.stream) ?? data;
  const type = typeof stream.type === "string" ? stream.type
    : typeof stream.event === "string" ? stream.event : undefined;
  if (type !== "prompt.segment") return null;
  const text = typeof stream.text === "string" ? (stream.text as string) : "";
  return text.trim() ? text : null;
}

function commandReceipt(event: ThreadEvent): { command?: string; reply: string } | null {
  const data = payload(event);
  if (event.kind !== "lifecycle" || data.action !== "command.exec") return null;
  if (typeof data.reply !== "string" || !data.reply.trim()) return null;
  const command = typeof data.command === "string" && data.command.trim() ? data.command.trim() : undefined;
  return { command, reply: data.reply };
}

/** Dedup key for agent text: one reply per (turn, work item or member). */
function agentKey(event: ThreadEvent): string |
  null {
  const turnId = turnIdFor(event);
  const workItemId = event.workItemId;
  const memberId = memberIdFor(event);
  if (!turnId && !workItemId && !memberId) return null;
  return [turnId ?? "", workItemId ?? memberId ?? ""].join("\u0000");
}

interface SectionDraft {
  heading: string;
  body: string;
}

/**
 * Render the thread as clean GFM: `# title`, a meta line, then one `##`
 * section per exported message in event order. Bodies are verbatim after
 * trimming surrounding whitespace (nested code fences stay intact; only a
 * fully-blank body is skipped). Settled replies replace their trace shards;
 * unsettled replies fall back to concatenated shards.
 */
export function formatThreadMarkdown(input: FormatThreadMarkdownInput): FormatThreadMarkdownResult {
  const zh = resolveThreadLocale(input.locale) === "zh";
  const members = input.members ?? [];
  const exportedAt = input.exportedAt ?? new Date();
  const stamp = Number.isNaN(exportedAt.getTime()) ? "" : exportedAt.toISOString();
  // Export in authoritative timeline order even if a caller hands over a
  // shuffled page: revisions, shard assembly, and latest-settled dedup all
  // key off seq order rather than array position.
  const events = [...input.events].sort((left, right) => left.seq - right.seq);

  // message.revised overlay — own user messages only (mirrors the timeline:
  // the revision rewrites the queued prompt row, never an assistant reply
  // that merely shares the turnId).
  const revisedByTurn = new Map<string, string>();
  for (const event of events) {
    const data = payload(event);
    const isRevision = (event.kind === "lifecycle" && data.action === "message.revised")
      || (event.kind as string) === "message.revised";
    if (!isRevision) continue;
    const turnId = turnIdFor(event);
    if (turnId && typeof data.text === "string") revisedByTurn.set(turnId, data.text);
  }

  // Settled agent replies indexed by dedup key; also collect trace shards
  // per key so unsettled replies can be assembled at the end.
  const settledByKey = new Map<string, { event: ThreadEvent; text: string }>();
  const settledKeys = new Set<string>();
  const shardsByKey = new Map<string, { event: ThreadEvent; text: string }>();
  for (const event of events) {
    const settled = settledText(event);
    if (settled !== null) {
      const key = agentKey(event);
      if (key) {
        settledByKey.set(key, { event, text: settled });
        settledKeys.add(key);
      }
    }
    const shard = traceText(event);
    if (shard !== null) {
      const key = agentKey(event);
      if (key) {
        const prior = shardsByKey.get(key);
        shardsByKey.set(key, { event: prior?.event ?? event, text: (prior?.text ?? "") + shard });
      }
    }
  }

  const agentHeading = (event: ThreadEvent): string =>
    speakerName(event, members) ?? (zh ? "助手" : "Assistant");

  const sections: SectionDraft[] = [];
  const emittedAgentKeys = new Set<string>();
  for (const event of events) {
    if (event.kind === "message") {
      const own = messageOwn(event);
      if (own) {
        const turnId = turnIdFor(event);
        const revised = turnId ? revisedByTurn.get(turnId) : undefined;
        const raw = revised !== undefined ? revised : (typeof payload(event).text === "string" ? (payload(event).text as string) : "");
        const body = raw.trim();
        if (!body) continue;
        let heading = zh ? "我" : "You";
        if (schedulerSourced(event)) heading += zh ? "（定时任务）" : " (Scheduled)";
        sections.push({ heading, body });
      } else {
        const body = (typeof payload(event).text === "string" ? (payload(event).text as string) : "").trim();
        if (!body) continue;
        sections.push({ heading: agentHeading(event), body });
      }
      continue;
    }
    if (event.kind === "lifecycle") {
      const settled = settledText(event);
      if (settled !== null) {
        const key = agentKey(event);
        if (key) {
          const latest = settledByKey.get(key);
          // A retry settles the same key again: only the latest settled
          // event renders, at its own position in the timeline.
          if (!latest || latest.event !== event) continue;
          if (emittedAgentKeys.has(key)) continue;
          emittedAgentKeys.add(key);
          sections.push({ heading: agentHeading(event), body: latest.text.trim() });
        } else {
          sections.push({ heading: agentHeading(event), body: settled.trim() });
        }
        continue;
      }
      const receipt = commandReceipt(event);
      if (receipt) {
        const quoted = receipt.command
          ? `${receipt.command.split(/\r?\n/).map((line) => `> ${line}`).join("\n")}\n\n`
          : "";
        sections.push({ heading: agentHeading(event), body: `${quoted}${receipt.reply.trim()}` });
      }
      continue;
    }
    if (event.kind === "trace") {
      const shard = traceText(event);
      if (shard === null) continue;
      const key = agentKey(event);
      if (key) {
        if (settledKeys.has(key) || emittedAgentKeys.has(key)) continue;
        // Emit the full concatenated shard text once, at the first shard.
        const assembled = shardsByKey.get(key);
        if (!assembled || assembled.event !== event) continue;
        emittedAgentKeys.add(key);
        sections.push({ heading: agentHeading(event), body: assembled.text.trim() });
      } else {
        sections.push({ heading: agentHeading(event), body: shard.trim() });
      }
    }
  }

  const title = input.title.trim() || (zh ? "会话" : "Conversation");
  const meta = stamp
    ? (zh ? `导出于 ${stamp} · 共 ${sections.length} 条消息` : `Exported at ${stamp} · ${sections.length} message${sections.length === 1 ? "" : "s"}`)
    : (zh ? `共 ${sections.length} 条消息` : `${sections.length} message${sections.length === 1 ? "" : "s"}`);
  const rendered = sections.map((section) => `## ${section.heading}\n\n${section.body}`);
  const markdown = [`# ${title}`, "", `> ${meta}`, ...rendered.flatMap((section) => ["", "---", "", section])].join("\n") + "\n";
  return { markdown, messageCount: sections.length };
}

const ILLEGAL_FILENAME = /[<>:\"/\\|?*\u0000-\u001f\u007f]/g;
const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

/**
 * A download filename for the export: illegal Windows/macOS characters and
 * control chars removed, whitespace collapsed, Windows reserved device
 * names (`CON`, `PRN`, …) guarded, truncated by Unicode code point (never
 * splitting a surrogate pair) with a second trailing dot/space cleanup so
 * truncation cannot leave a `..` tail. Falls back to `fallbackId`
 * (sanitized the same way) or `"conversation"`; always `.md`.
 */
export function buildExportFilename(title: string, fallbackId?: string): string {
  const clean = (value: string): string => value.replace(ILLEGAL_FILENAME, " ").replace(/\s+/g, " ").trim().replace(/[. ]+$/u, "");
  let base = clean(title) || clean(fallbackId ?? "") || "conversation";
  if (WINDOWS_RESERVED.test(base)) base = `${base}_`;
  const points = Array.from(base);
  const maxPoints = 80;
  let truncated = points.length > maxPoints
    ? points.slice(0, maxPoints).join("").trim().replace(/[. ]+$/u, "")
    : base;
  truncated = truncated.replace(/[. ]+$/u, "");
  if (!truncated) truncated = "conversation";
  // Guard after truncation too, but only once: `CON` (already suffixed
  // above) must not become `CON__`.
  if (WINDOWS_RESERVED.test(truncated) && !truncated.endsWith("_")) truncated = `${truncated}_`;
  return `${truncated}.md`;
}
