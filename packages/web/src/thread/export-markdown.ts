/**
 * Pure conversation-to-Markdown export. Layout-free and DOM-free: it walks
 * the same event shapes `ThreadTimeline.rowsFor` renders, applies the same
 * `message.revised` overlay (final revised text wins), and emits only real
 * message bodies — lifecycle/trace/empty events never reach the file.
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

function turnIdFor(event: ThreadEvent): string | undefined {
  const value = payload(event).turnId;
  return event.turnId ?? (typeof value === "string" && value ? value : undefined);
}

/** Same own/agent split as ThreadTimeline.messageOwn: explicit own/role,
 *  a human actor, or a bare message without member/speaker markers. */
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
  const memberId = event.memberId ?? (typeof value.memberId === "string" ? value.memberId : undefined);
  const member = memberId ? members.find((entry) => entry.id === memberId) : undefined;
  if (member?.name?.trim()) return member.name.trim();
  const speaker = value.speaker ?? value.author;
  return typeof speaker === "string" && speaker.trim() ? speaker.trim() : undefined;
}

/**
 * Render the thread as clean GFM. Headings are `# title`, a one-line meta
 * row, then one `##` section per message in order. Message bodies are
 * emitted verbatim after trimming surrounding blank lines, so code fences
 * and lists survive intact; only a body that IS an empty/whitespace string
 * is skipped.
 */
export function formatThreadMarkdown(input: FormatThreadMarkdownInput): FormatThreadMarkdownResult {
  const zh = resolveThreadLocale(input.locale) === "zh";
  const members = input.members ?? [];
  const exportedAt = input.exportedAt ?? new Date();
  const stamp = Number.isNaN(exportedAt.getTime()) ? "" : exportedAt.toISOString();

  // message.revised overlay, mirroring ThreadTimeline: indexed by turn.
  const revisedByTurn = new Map<string, string>();
  for (const event of input.events) {
    const data = payload(event);
    const isRevision = (event.kind === "lifecycle" && data.action === "message.revised")
      || (event.kind as string) === "message.revised";
    if (!isRevision) continue;
    const turnId = turnIdFor(event);
    if (turnId && typeof data.text === "string") revisedByTurn.set(turnId, data.text);
  }

  const sections: string[] = [];
  for (const event of input.events) {
    if (event.kind !== "message") continue;
    const own = messageOwn(event);
    const turnId = turnIdFor(event);
    const revised = turnId ? revisedByTurn.get(turnId) : undefined;
    const raw = revised !== undefined ? revised : (typeof payload(event).text === "string" ? (payload(event).text as string) : "");
    const body = raw.trim();
    if (!body) continue;
    let heading: string;
    if (own) {
      heading = zh ? "我" : "You";
      if (schedulerSourced(event)) heading += zh ? "（定时任务）" : " (Scheduled)";
    } else {
      heading = speakerName(event, members) ?? (zh ? "助手" : "Assistant");
    }
    sections.push(`## ${heading}\n\n${body}`);
  }

  const title = input.title.trim() || (zh ? "会话" : "Conversation");
  const meta = stamp
    ? (zh ? `导出于 ${stamp} · 共 ${sections.length} 条消息` : `Exported at ${stamp} · ${sections.length} message${sections.length === 1 ? "" : "s"}`)
    : (zh ? `共 ${sections.length} 条消息` : `${sections.length} message${sections.length === 1 ? "" : "s"}`);
  const markdown = [`# ${title}`, "", `> ${meta}`, ...sections.flatMap((section) => ["", "---", "", section])].join("\n") + "\n";
  return { markdown, messageCount: sections.length };
}

const ILLEGAL_FILENAME = /[<>:\"/\\|?*\u0000-\u001f\u007f]/g;

/**
 * A download filename for the export: illegal Windows/macOS characters and
 * control chars removed, whitespace collapsed, truncated by Unicode code
 * point (never splitting a surrogate pair), with a `.md` suffix. Falls back
 * to `fallbackId` (sanitized the same way) or `"conversation"`.
 */
export function buildExportFilename(title: string, fallbackId?: string): string {
  const clean = (value: string): string => value.replace(ILLEGAL_FILENAME, " ").replace(/\s+/g, " ").trim().replace(/[. ]+$/u, "");
  const base = clean(title) || clean(fallbackId ?? "") || "conversation";
  const points = Array.from(base);
  const maxPoints = 80;
  const truncated = points.length > maxPoints ? points.slice(0, maxPoints).join("").trim() : base;
  return `${truncated || "conversation"}.md`;
}
