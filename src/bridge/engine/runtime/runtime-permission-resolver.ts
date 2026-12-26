import { parseXacpxPermissionPolicy, type XacpxPermissionPolicy } from "./runtime-permission-policy";
import { THREAD_PERMISSION_MODE_IDS, type ThreadPermissionModeId } from "../runtime-engine-contract";
import { reviewAction, type ReviewableAction, type ReviewVerdict } from "./runtime-permission-classifier";

export interface RuntimePermissionRequest {
  sessionId: string;
  raw: unknown;
  inferredKind?: string;
}
export type RuntimePermissionDecision = { outcome: "allow_once" | "allow_always" | "reject_once" | "reject_always" | "cancel" };
export type EvaluatedPermissionDecision =
  | { outcome: "allow_once" }
  | { outcome: "reject_once" }
  | { outcome: "needs_interaction"; autoReviewVerdict?: "prompt-each-time" }
  | { outcome: "needs_auto_review"; action: ReviewableAction };

export interface RuntimePermissionConfig {
  generation: number;
  permissionMode: "approve-all" | "approve-reads" | "deny-all";
  nonInteractivePermissions: "deny" | "fail";
  permissionPolicy?: XacpxPermissionPolicy;
  threadPermissionMode?: ThreadPermissionModeId;
}

function normalizeMatcher(value: string): string {
  return value.trim().toLowerCase();
}

function readStringProperty(value: unknown, keys: string[]): string | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const rec = value as Record<string, unknown>;
  for (const key of keys) {
    const entry = rec[key];
    if (typeof entry === "string" && entry.trim().length > 0) return entry.trim();
  }
  return undefined;
}

function getRawObject(req: RuntimePermissionRequest): Record<string, unknown> | undefined {
  if (!req || typeof req !== "object") return undefined;
  const raw = (req as { raw?: unknown }).raw;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  return req as unknown as Record<string, unknown>;
}

function readToolNameFromReq(req: RuntimePermissionRequest): string | undefined {
  const raw = getRawObject(req);
  if (!raw) return undefined;
  const toolCall = (raw.toolCall ?? raw.tool ?? raw) as Record<string, unknown> | undefined;
  if (!toolCall || typeof toolCall !== "object") return undefined;
  const fromRawInput = readStringProperty(toolCall.rawInput ?? toolCall.input ?? raw.rawInput ?? raw.input, ["name", "tool", "toolName"]);
  if (fromRawInput) return fromRawInput;
  const head = typeof toolCall.title === "string" ? toolCall.title.trim().split(/[:\s]/, 1)[0]?.trim() : undefined;
  return head && head.length > 0 ? head : undefined;
}

function readTitleFromReq(req: RuntimePermissionRequest): string | undefined {
  const raw = getRawObject(req);
  if (!raw) return undefined;
  const toolCall = (raw.toolCall ?? raw.tool ?? raw) as Record<string, unknown> | undefined;
  if (toolCall && typeof toolCall === "object" && typeof toolCall.title === "string" && toolCall.title.trim().length > 0) {
    return toolCall.title.trim();
  }
  return undefined;
}

function readRawKindFromReq(req: RuntimePermissionRequest): string | undefined {
  const raw = getRawObject(req);
  if (!raw) return undefined;
  const toolCall = (raw.toolCall ?? raw.tool ?? raw) as Record<string, unknown> | undefined;
  if (toolCall && typeof toolCall === "object" && typeof toolCall.kind === "string" && toolCall.kind.trim().length > 0) {
    return toolCall.kind.trim();
  }
  return undefined;
}

/**
 * Canonical real-tool-input extractor, shared by policy-adjacent readers and
 * the worker's permission-escalation payload (so the approval UI summarizes
 * the actual operation, not the ACP envelope). Precedence mirrors the
 * legacy readers first — identical results for legacy shapes — then text
 * content blocks, the ACP `subject`, and `description`. Measured boundary on
 * acpx 0.15: unknown toolCall fields are stripped and content items arrive
 * emptied, so title/kind are the guaranteed carriers there; the later
 * branches are forward-compatible for newer acpx versions.
 */
export function readToolInputFromReq(req: RuntimePermissionRequest): unknown {
  const raw = getRawObject(req);
  if (!raw) return undefined;
  const toolCall = raw.toolCall ?? raw.tool;
  if (toolCall && typeof toolCall === "object" && !Array.isArray(toolCall)) {
    const rec = toolCall as Record<string, unknown>;
    if (rec.rawInput !== undefined) return rec.rawInput;
    if (rec.input !== undefined) return rec.input;
    // acpx 0.15 strips unknown toolCall fields and empties content items at
    // SDK validation (probed on a live worker) — title/kind are the
    // guaranteed carriers there. Text content is a forward-compatible
    // carrier if future acpx versions preserve it.
    const contentText = readTextFromToolContent(rec.content);
    if (contentText !== undefined) return contentText;
  }
  if (raw.rawInput !== undefined) return raw.rawInput;
  if (raw.input !== undefined) return raw.input;
  if (raw.subject !== undefined && raw.subject !== null) return raw.subject;
  if (typeof raw.description === "string" && raw.description.trim().length > 0) {
    return raw.description;
  }
  return undefined;
}

/**
 * Best-effort text from ACP tool-call content blocks (text only, bounded
 * count here; the channel summarizer applies its own length bounds).
 */
function readTextFromToolContent(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const block of content.slice(0, 8)) {
    if (block && typeof block === "object" && !Array.isArray(block)) {
      const rec = block as Record<string, unknown>;
      if (rec.type === "text" && typeof rec.text === "string" && rec.text.trim().length > 0) {
        parts.push(rec.text);
      }
    }
  }
  if (parts.length === 0) return undefined;
  return parts.join("\n");
}

/**
 * Tool-kind inference, rebased on acpx 0.16.0 observable behavior
 * (live-checkpoint-BEfxBKCh.js): canonical-kind needle table with substring
 * match plus an "other" fallback. Previously a minimal read/search/think table
 * from the 0.13.1 era, which misclassified e.g. "Cat"/"Find"/"Grep" titles as
 * non-reads. This is black-box behavior parity, not a private-internals copy:
 * any title → kind mapping is derivable by driving the real CLI.
 */
const TOOL_KIND_TITLE_MATCHERS: Array<{ kind: string; needles: string[] }> = [
  { kind: "read", needles: ["read", "cat"] },
  { kind: "search", needles: ["search", "find", "grep"] },
  { kind: "edit", needles: ["write", "edit", "patch"] },
  { kind: "delete", needles: ["delete", "remove"] },
  { kind: "move", needles: ["move", "rename"] },
  { kind: "execute", needles: ["run", "execute", "bash"] },
  { kind: "fetch", needles: ["fetch", "http", "url"] },
  { kind: "think", needles: ["think"] },
];
function inferToolKindForReq(req: RuntimePermissionRequest): string | undefined {
  if (req.inferredKind && typeof req.inferredKind === "string" && req.inferredKind.trim().length > 0) {
    return normalizeMatcher(req.inferredKind);
  }
  const title = readTitleFromReq(req);
  if (!title) return undefined;
  const head = title.split(":", 1)[0]?.trim().toLowerCase();
  if (!head) return undefined;
  return TOOL_KIND_TITLE_MATCHERS.find(({ needles }) => needles.some((needle) => head.includes(needle)))?.kind ?? "other";
}

function permissionMatchTokens(req: RuntimePermissionRequest): string[] {
  const tokens = new Set<string>();
  const kind = inferToolKindForReq(req);
  const rawKind = readRawKindFromReq(req);
  const title = readTitleFromReq(req);
  const toolName = readToolNameFromReq(req);
  for (const value of [kind, rawKind, title, toolName] as (string | undefined)[]) {
    if (typeof value === "string" && value.trim().length > 0) tokens.add(normalizeMatcher(value));
  }
  // ACP clients that omit rawInput can still carry the operation text in
  // content, subject, or description. Keep policy matching on the same shared
  // extractor the worker uses when it forwards the permission UI payload.
  const toolInput = readToolInputFromReq(req);
  if (typeof toolInput === "string" && toolInput.trim().length > 0) tokens.add(normalizeMatcher(toolInput));
  if (title) {
    const head = title.split(/[:\s]/, 1)[0]?.trim();
    if (head) tokens.add(normalizeMatcher(head));
  }
  return [...tokens];
}

function findPolicyRule(rules: string[] | undefined, req: RuntimePermissionRequest): string | undefined {
  if (!rules || rules.length === 0) return undefined;
  const tokens = permissionMatchTokens(req);
  for (const rule of rules) {
    const normalized = normalizeMatcher(rule);
    if (normalized === "*" || tokens.includes(normalized)) return rule;
  }
  return undefined;
}

function inferIsReadOrSearch(req: RuntimePermissionRequest): boolean {
  const k = inferToolKindForReq(req);
  return k === "read" || k === "search";
}

export class RuntimePermissionResolver {
  evaluate(
    config: RuntimePermissionConfig,
    req: RuntimePermissionRequest,
    options: { signal?: AbortSignal; interactiveAvailable?: boolean; autoReviewAction?: ReviewableAction; workspaceRoots?: string[] } = {},
  ): EvaluatedPermissionDecision {
    if (options.signal?.aborted) return { outcome: "reject_once" };
    try {
      const rawObj = req.raw && typeof req.raw === "object" ? (req.raw as Record<string, unknown>) : undefined;
      const tc = rawObj?.toolCall && typeof rawObj.toolCall === "object" ? (rawObj.toolCall as Record<string, unknown>) : undefined;
      const tool = rawObj?.tool && typeof rawObj.tool === "object" ? (rawObj.tool as Record<string, unknown>) : undefined;
      const input = tc?.input ?? tool?.input ?? rawObj?.input;
      if (input !== undefined) JSON.stringify(input);
    } catch {
      throw new Error("malformed raw input");
    }
    const policy = config.permissionPolicy;

    // 1. autoDeny (highest precedence)
    const denyRule = findPolicyRule(policy?.autoDeny, req);
    if (denyRule) return { outcome: "reject_once" };

    // 2. autoApprove
    const approveRule = findPolicyRule(policy?.autoApprove, req);
    if (approveRule) return { outcome: "allow_once" };

    // 3. escalate
    const escalateRule = findPolicyRule(policy?.escalate, req);
    if (escalateRule) {
      return options.interactiveAvailable ? { outcome: "needs_interaction" } : { outcome: "reject_once" };
    }

    // 4. defaultAction
    if (policy?.defaultAction) {
      if (policy.defaultAction === "approve") return { outcome: "allow_once" };
      if (policy.defaultAction === "deny") return { outcome: "reject_once" };
      if (policy.defaultAction === "escalate") {
        return options.interactiveAvailable ? { outcome: "needs_interaction" } : { outcome: "reject_once" };
      }
    }

    // 4.5. Tier-1 static auto-review — only the `auto` thread gear reaches
    // here, and levels 1-4 above always win over it. A `prompt` verdict is
    // returned as a marker: the session layer owns the async Tier-2
    // delegate (PR-2); this evaluator stays synchronous and pure.
    if (config.threadPermissionMode === "auto" && config.permissionMode === "approve-reads" && options.autoReviewAction) {
      const verdict: ReviewVerdict = reviewAction(options.autoReviewAction, options.workspaceRoots ?? []);
      if (verdict === "auto-approve") return { outcome: "allow_once" };
      if (verdict === "prompt-each-time") {
        return options.interactiveAvailable
          ? { outcome: "needs_interaction", autoReviewVerdict: "prompt-each-time" }
          : { outcome: "reject_once" };
      }
      return { outcome: "needs_auto_review", action: options.autoReviewAction };
    }

    // 5. permissionMode
    if (config.permissionMode === "approve-all") return { outcome: "allow_once" };
    if (config.permissionMode === "deny-all") return { outcome: "reject_once" };
    if (config.permissionMode === "approve-reads") {
      if (inferIsReadOrSearch(req)) return { outcome: "allow_once" };
      return options.interactiveAvailable ? { outcome: "needs_interaction" } : { outcome: "reject_once" };
    }

    return { outcome: "reject_once" };
  }

  resolve(
    config: RuntimePermissionConfig,
    req: RuntimePermissionRequest,
    signal?: AbortSignal,
  ): RuntimePermissionDecision {
    const evaluated = this.evaluate(config, req, { signal, interactiveAvailable: false });
    return { outcome: evaluated.outcome === "allow_once" ? "allow_once" : "reject_once" };
  }

  safeResolve(config: RuntimePermissionConfig, req: RuntimePermissionRequest, signal?: AbortSignal): RuntimePermissionDecision {
    try {
      return this.resolve(config, req, signal);
    } catch {
      return { outcome: "reject_once" };
    }
  }
}

export function configFromRaw(generation: number, raw: { permissionMode: string; nonInteractivePermissions?: string; permissionPolicy?: unknown; threadPermissionMode?: unknown }): RuntimePermissionConfig {
  let policy: XacpxPermissionPolicy | undefined;
  if (raw.permissionPolicy !== undefined) {
    policy = parseXacpxPermissionPolicy(raw.permissionPolicy);
  }
  const mode = (raw.permissionMode === "approve-all" || raw.permissionMode === "approve-reads" || raw.permissionMode === "deny-all") ? raw.permissionMode : "deny-all";
  const nonInt = raw.nonInteractivePermissions === "fail" ? "fail" : "deny";
  const threadPermissionMode: ThreadPermissionModeId | undefined =
    typeof raw.threadPermissionMode === "string" && (THREAD_PERMISSION_MODE_IDS as readonly string[]).includes(raw.threadPermissionMode)
      ? (raw.threadPermissionMode as ThreadPermissionModeId)
      : undefined;
  return { generation, permissionMode: mode as RuntimePermissionConfig["permissionMode"], nonInteractivePermissions: nonInt as RuntimePermissionConfig["nonInteractivePermissions"], ...(policy ? { permissionPolicy: policy } : {}), ...(threadPermissionMode ? { threadPermissionMode } : {}) };
}
