export interface NativeSessionSummary {
  sessionId: string;
  title?: string;
  summary?: string;
  updatedAt?: string;
  cwd?: string;
  attachedThreadId?: string;
}

export interface NativeSessionList {
  supported: boolean;
  source?: string;
  cwd?: string;
  sessions: NativeSessionSummary[];
  nextCursor?: string;
}

export interface NativeSessionAttachResult {
  thread: unknown;
  created: boolean;
  agentSessionId: string;
}

export function normalizeNativeSessions(value: unknown): NativeSessionList {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { supported: false, sessions: [] };
  }
  const record = value as Record<string, unknown>;
  const sessions = Array.isArray(record.sessions)
    ? record.sessions.flatMap((entry): NativeSessionSummary[] => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
      const session = entry as Record<string, unknown>;
      if (typeof session.sessionId !== "string" || !session.sessionId) return [];
      return [{
        sessionId: session.sessionId,
        ...(typeof session.title === "string" ? { title: session.title } : {}),
        ...(typeof session.summary === "string" ? { summary: session.summary } : {}),
        ...(typeof session.updatedAt === "string" ? { updatedAt: session.updatedAt } : {}),
        ...(typeof session.cwd === "string" ? { cwd: session.cwd } : {}),
        ...(typeof session.attachedThreadId === "string" ? { attachedThreadId: session.attachedThreadId } : {}),
      }];
    })
    : [];
  return {
    supported: record.supported !== false,
    ...(typeof record.source === "string" ? { source: record.source } : {}),
    ...(typeof record.cwd === "string" ? { cwd: record.cwd } : {}),
    sessions,
    ...(typeof record.nextCursor === "string" ? { nextCursor: record.nextCursor } : {}),
  };
}

export function nativeSessionMatches(session: NativeSessionSummary, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return session.sessionId.toLowerCase().includes(needle)
    || (session.title ?? "").toLowerCase().includes(needle)
    || (session.summary ?? "").toLowerCase().includes(needle);
}

export function formatNativeSessionTime(value: string | undefined, locale: "en" | "zh"): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}
