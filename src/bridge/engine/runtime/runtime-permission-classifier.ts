/**
 * Tier-1 static auto-review classifier (PR-1, AUTO-004).
 *
 * Pure, zero-IO verdict function ported in algorithm from Cindy's
 * `auto-review.ts`: `reviewAction` dispatches on a normalized
 * `ReviewableAction`, `classifyShellCommand` grades shell text segment by
 * segment, and `findCatastrophicDeleteTarget` recognizes workspace- or
 * system-destroying deletes. All path resolution already happened in the
 * layer-0 normalizer (`src/acp/auto-review-normalize.ts`); this module only
 * compares strings, so its median cost stays well under 1ms.
 *
 * Verdicts:
 * - `auto-approve`     deterministic-safe (workspace read, in-boundary
 *                      edit verified by realpath, safe read-only shell)
 * - `prompt`           gray zone: Tier-2 review (PR-2) or human fallback
 * - `prompt-each-time` red line: credential paths, boundary escapes,
 *                      protected system paths, catastrophic deletes,
 *                      secret exfiltration. Tier-2 must never override.
 */
import * as nodeOs from "node:os";
import {
  isDotenvCredentialPath,
  isSensitiveCredentialPath,
} from "./sensitive-credential-paths.js";

export type ReviewVerdict = "auto-approve" | "prompt" | "prompt-each-time";
export const MAX_AUTO_REVIEW_STATIC_TEXT_CHARS = 4_096;
export const MAX_AUTO_REVIEW_ACTION_TEXT_CHARS = 131_072;

export type ReviewableAction =
  | { kind: "read"; path?: string; scope?: "file" | "tree"; requireWorkspaceBoundary?: boolean }
  | { kind: "search"; path?: string; scope?: "file" | "tree"; requireWorkspaceBoundary?: boolean }
  | { kind: "session-state" }
  | {
      kind: "file-write";
      path: string | undefined;
      resolvedPath?: string | null;
      resolvedWritableRoots?: readonly string[] | null;
    }
  | {
      kind: "exec";
      command: string;
      cwd?: string;
      cwdUnknown?: boolean;
      destructivePathResolution?: "host" | "unavailable";
    }
  | { kind: "network"; target?: string; operation?: string; request?: string }
  | { kind: "other"; description?: string; requireConsent?: boolean };

// ---------------------------------------------------------------------------
// Path helpers (lexical; realpath results arrive pre-resolved from layer 0)
// ---------------------------------------------------------------------------

function toForwardSlashes(p: string): string {
  return p.replace(/\\/g, "/");
}

function isAbsolutePath(p: string): boolean {
  return p.startsWith("/") || /^[A-Za-z]:/.test(p);
}

function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === "/") end--;
  return value.slice(0, end);
}

function normalizeSlashes(p: string): string {
  const fwd = toForwardSlashes(p);
  const drive = (/^([A-Za-z]:)\//.exec(fwd)?.[1] ?? "").toUpperCase();
  const isAbs = fwd.startsWith("/") || drive !== "";
  const parts = (drive ? fwd.slice(drive.length) : fwd).split("/");
  const out: string[] = [];
  for (const part of parts) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (out.length > 0 && out[out.length - 1] !== "..") out.pop();
      else if (!isAbs) out.push("..");
    } else {
      out.push(part);
    }
  }
  const prefix = drive ? `${drive}/` : isAbs ? "/" : "";
  return prefix + out.join("/");
}

function normalizeTarget(target: string, workspaceRoots: readonly string[]): string {
  let p = toForwardSlashes(target.replace(/^['"]|['"]$/g, ""));
  if (!isAbsolutePath(p)) {
    const cwd = workspaceRoots[0];
    if (cwd) p = `${trimTrailingSlashes(toForwardSlashes(cwd))}/${p.replace(/^\/+/, "")}`;
  }
  return normalizeSlashes(p);
}

/** Expand `~` / `~/path` the way the shell will, so home writes are not treated as workspace-relative. */
function expandUserHome(target: string): string {
  const t = target.replace(/^['"]|['"]$/g, "");
  if (t === "~" || t.startsWith("~/") || t.startsWith("~\\")) {
    return `${toForwardSlashes(nodeOs.homedir())}${t.slice(1).replace(/\\/g, "/")}`;
  }
  return t;
}

function canonicalPath(p: string, aliasFirmlinks: boolean): string {
  const n = normalizeSlashes(p);
  if (!aliasFirmlinks) return n;
  const m = /^\/private(\/(?:var|tmp|etc)(?:\/|$))/.exec(n);
  return m ? n.slice("/private".length) : n;
}

function isInsideWorkspace(target: string, workspaceRoots: readonly string[], aliasFirmlinks: boolean): boolean {
  const t = canonicalPath(target, aliasFirmlinks);
  for (const root of workspaceRoots) {
    if (!root) continue;
    const r = canonicalPath(root, aliasFirmlinks);
    if (t === r) return true;
    if (t.startsWith(r.endsWith("/") ? r : `${r}/`)) return true;
  }
  return false;
}

function resolveWritableRoots(
  workspaceRoots: readonly string[],
  writableRoots?: readonly string[],
): string[] {
  return writableRoots && writableRoots.length > 0 ? [...writableRoots] : [...workspaceRoots];
}

// ---------------------------------------------------------------------------
// Protected system paths
// ---------------------------------------------------------------------------

const SYSTEM_WRITE_PATH_PATTERNS: readonly RegExp[] = [
  /^\/(?:etc|proc|sys|dev|boot|root)(?:\/|$)/i,
  /^\/(?:bin|sbin|lib(?:32|64|exec)?)(?:\/|$)/i,
  /^\/usr\/(?!local(?:\/|$))(?:bin|sbin|lib(?:32|64|exec)?|share|include|libdata)(?:\/|$)/i,
  /^\/var\/(?:log|db|root)(?:\/|$)/i,
  /^\/(?:System|Library)(?:\/|$)/i,
  /^[A-Za-z]:[\\/](?:Windows|Program Files(?: \(x86\))?|ProgramData)(?:[\\/]|$)/i,
  /^\/(?:Windows|Program Files(?: \(x86\))?|ProgramData)(?:\/|$)/i,
];

const SAFE_DEVICE_PATH = /^\/dev\/(?:null|zero|full|random|urandom|std(?:in|out|err)|tty|fd\/\d+)$/i;

export function isProtectedSystemPath(rawTarget: string): boolean {
  if (typeof rawTarget !== "string" || rawTarget.length === 0) return false;
  const target = rawTarget.replace(/^['"]|['"]$/g, "");
  if (SAFE_DEVICE_PATH.test(toForwardSlashes(target))) return false;
  const fwd = toForwardSlashes(target)
    .replace(/^\/+[?.]\/UNC\//i, "//")
    .replace(/^\/+[?.]\/(?=[A-Za-z]:)/, "");
  return SYSTEM_WRITE_PATH_PATTERNS.some((re) => re.test(fwd));
}

// ---------------------------------------------------------------------------
// reviewAction: layer-1 dispatch over a normalized action
// ---------------------------------------------------------------------------

export function reviewAction(
  action: ReviewableAction,
  workspaceRoots: string[],
  opts?: { platform?: NodeJS.Platform; writableRoots?: readonly string[]; allowWorkspaceWrites?: boolean },
): ReviewVerdict {
  const aliasFirmlinks = (opts?.platform ?? process.platform) === "darwin";
  switch (action.kind) {
    case "read":
    case "search":
      if (action.path && isSensitiveCredentialPath(action.path)) return "prompt-each-time";
      if (
        action.requireWorkspaceBoundary &&
        action.path &&
        !isInsideWorkspace(normalizeTarget(action.path, workspaceRoots), workspaceRoots, aliasFirmlinks)
      )
        return "prompt-each-time";
      if (action.scope === "tree" && action.path) {
        const canon = (value: string): string => trimTrailingSlashes(canonicalPath(normalizeTarget(value, [value]), aliasFirmlinks)) || "/";
        const normalizedTarget = canon(action.path);
        const normalizedRoots = workspaceRoots.map((root) => canon(root));
        const isRootOrDescendant = normalizedRoots.some(
          (root) => normalizedTarget === root || normalizedTarget.startsWith(root.endsWith("/") ? root : `${root}/`),
        );
        const isRootAncestor = normalizedRoots.some((root) => root === normalizedTarget || root.startsWith(`${normalizedTarget}/`));
        if (!isRootOrDescendant && !isRootAncestor) return "prompt";
      }
      return "auto-approve";
    case "session-state":
      return "auto-approve";
    case "file-write": {
      if (!action.path) return "prompt";
      if (action.resolvedPath === null || action.resolvedWritableRoots === null) {
        return "prompt-each-time";
      }
      const writeTargets = action.resolvedPath === undefined ? [action.path] : [action.path, action.resolvedPath];
      if (writeTargets.some((target) => isSensitiveCredentialPath(target))) {
        return "prompt-each-time";
      }
      const normalizedWriteTargets = writeTargets.map((target) => normalizeTarget(target, workspaceRoots));
      const normalizedWriteTarget = normalizedWriteTargets[0]!;
      const normalizedResolvedTarget = normalizedWriteTargets[1];
      const writableRoots = resolveWritableRoots(workspaceRoots, opts?.writableRoots);
      const resolvedWritableRoots =
        action.resolvedWritableRoots === undefined ? writableRoots : [...action.resolvedWritableRoots];
      const primaryWorkspaceRoot = workspaceRoots[0];
      const lexicalTargetIsPrimary = Boolean(
        primaryWorkspaceRoot && isInsideWorkspace(normalizedWriteTarget, [primaryWorkspaceRoot], aliasFirmlinks),
      );
      const lexicalTargetIsWritable = isInsideWorkspace(normalizedWriteTarget, writableRoots, aliasFirmlinks);
      const workspaceWriteVerdict = opts?.allowWorkspaceWrites === false ? "prompt" : "auto-approve";
      if (normalizedResolvedTarget !== undefined) {
        if (isProtectedSystemPath(canonicalPath(normalizedResolvedTarget, aliasFirmlinks))) {
          return "prompt-each-time";
        }
        const resolvedTargetIsWritable = isInsideWorkspace(
          normalizedResolvedTarget,
          resolvedWritableRoots,
          aliasFirmlinks,
        );
        if ((lexicalTargetIsPrimary || lexicalTargetIsWritable) && !resolvedTargetIsWritable) {
          return "prompt-each-time";
        }
        if (!lexicalTargetIsPrimary && !lexicalTargetIsWritable) return "prompt";
        return workspaceWriteVerdict;
      }
      if (lexicalTargetIsPrimary) return workspaceWriteVerdict;
      if (isProtectedSystemPath(canonicalPath(normalizedWriteTarget, aliasFirmlinks)))
        return "prompt-each-time";
      if (lexicalTargetIsWritable) return workspaceWriteVerdict;
      return "prompt";
    }
    case "exec": {
      const cwdUnknown = action.cwdUnknown === true || (action.cwd !== undefined && action.cwd.trim() === "");
      const writableRoots = resolveWritableRoots(workspaceRoots, opts?.writableRoots);
      const shellVerdict = classifyShellCommand(action.command, workspaceRoots, {
        cwd: cwdUnknown ? undefined : action.cwd,
        cwdUnknown,
        platform: opts?.platform,
        writableRoots,
        destructivePathResolution:
          action.destructivePathResolution === "unavailable"
            ? "unavailable"
            : (opts?.platform ?? process.platform) === process.platform
              ? "host"
              : "lexical",
      });
      if (cwdUnknown) return shellVerdict === "auto-approve" ? "prompt" : shellVerdict;
      if (
        action.cwd &&
        !isInsideWorkspace(normalizeTarget(action.cwd, workspaceRoots), writableRoots, aliasFirmlinks)
      ) {
        return shellVerdict === "prompt-each-time" ? shellVerdict : "prompt";
      }
      return shellVerdict;
    }
    case "network":
      if (action.target && isInternalFetchTarget(action.target)) return "prompt-each-time";
      return "prompt";
    case "other":
      return action.requireConsent ? "prompt-each-time" : "prompt";
    default:
      return "prompt";
  }
}

// ---------------------------------------------------------------------------
// Internal / cloud-metadata fetch targets
// ---------------------------------------------------------------------------

const CLOUD_METADATA_HOSTS: ReadonlySet<string> = new Set([
  "169.254.169.254",
  "metadata.google.internal",
  "100.100.100.200",
  "fd00:ec2::254",
]);

export function isInternalFetchTarget(target: string): boolean {
  if (typeof target !== "string" || target.length === 0) return false;
  let host: string;
  try {
    host = new URL(target).hostname.toLowerCase();
  } catch {
    const m = /^(?:[a-z][a-z0-9+.-]*:\/\/)?([^\/?#:]+)/i.exec(target.trim());
    if (!m) return false;
    host = m[1]!.toLowerCase();
  }
  if (CLOUD_METADATA_HOSTS.has(host)) return true;
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true;
  if (host === "::1" || host === "0.0.0.0") return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return (
      a === 127 ||
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      a === 0
    );
  }
  return false;
}

function fetchesCloudMetadata(text: string): boolean {
  return /(?:169\.254\.169\.254|metadata\.google\.internal|100\.100\.100\.200|fd00:ec2::254)/i.test(text);
}

// ---------------------------------------------------------------------------
// Shell text handling: quote-aware tokenization, segment splitting,
// redirection extraction, wrapper unwrapping. All pure string work.
// ---------------------------------------------------------------------------

export interface ShellReviewOptions {
  cwd?: string;
  cwdUnknown?: boolean;
  platform?: NodeJS.Platform;
  writableRoots?: readonly string[];
  destructivePathResolution?: "host" | "lexical" | "unavailable";
}

/**
 * Split on unquoted whitespace; strip one level of quoting; keep `$(`/`<(`
 * visible.
 *
 * Backslash handling (F-sep2): a backslash is an escape ONLY when the next
 * character is one a shell would actually escape (whitespace, quote,
 * backslash, `$`, backtick). Before any other character — crucially before
 * path letters in Windows paths such as `C:\Users\alice\.ssh\id_rsa` — it
 * is kept verbatim. Swallowing it merged `C:Usersalice.sshid_rsa` into a
 * benign-looking token and let credential reads auto-approve. Inside
 * double quotes the same rule applies (POSIX keeps `\` only before
 * `$`, `"`, `\`, backtick, newline), so `"C:\Users\..."` survives intact.
 */
const SHELL_ESCAPABLE = new Set([" ", "\t", "\n", "'", '"', "\\", "$", "`"]);
function tokenize(segment: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let hasCurrent = false;
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i]!;
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else if (
        ch === "\\" && quote === '"' && i + 1 < segment.length
        && SHELL_ESCAPABLE.has(segment[i + 1]!)
      ) {
        current += segment[++i];
      } else {
        current += ch;
      }
      hasCurrent = true;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      hasCurrent = true;
      continue;
    }
    if (ch === "\\" && i + 1 < segment.length && SHELL_ESCAPABLE.has(segment[i + 1]!)) {
      current += segment[++i];
      hasCurrent = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (hasCurrent) tokens.push(current);
      current = "";
      hasCurrent = false;
      continue;
    }
    current += ch;
    hasCurrent = true;
  }
  if (hasCurrent) tokens.push(current);
  return tokens;
}

function executableName(token: string): string {
  const bare = token.replace(/\\/g, "/").split("/").pop() ?? token;
  return bare.replace(/\.(?:exe|cmd|bat|ps1|com)$/i, "").toLowerCase();
}

type ShellSeparator = "and" | "or" | "pipe" | "sequence" | "background" | "end";
interface ExecutableSegment {
  text: string;
  fromPipe: boolean;
  separatorAfter: ShellSeparator;
}

function splitExecutableSegments(command: string): ExecutableSegment[] {
  const segments: ExecutableSegment[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let fromPipe = false;
  const push = (sep: ShellSeparator): void => {
    if (current.trim().length > 0) segments.push({ text: current, fromPipe, separatorAfter: sep });
    current = "";
    fromPipe = sep === "pipe";
  };
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
      else if (ch === "\\" && quote === '"' && i + 1 < command.length) current += command[++i];
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "\\" && i + 1 < command.length) {
      current += ch + command[++i];
      continue;
    }
    if (ch === "#" && (current.trim() === "" || /[\s;&|(]$/.test(current))) {
      const nl = command.indexOf("\n", i);
      if (nl < 0) break;
      current += " ";
      i = nl;
      continue;
    }
    const next = command[i + 1] ?? "";
    if (ch === "&" && next === "&") { push("and"); i++; continue; }
    if (ch === "|" && next === "|") { push("or"); i++; continue; }
    // `>|` is bash noclobber-override redirect, not a pipe.
    if (ch === "|" && current.trimEnd().endsWith(">")) { current += ch; continue; }
    if (ch === "|") { push("pipe"); continue; }
    if (ch === ";") { push("sequence"); continue; }
    // `&>file` and `>& file` are redirects, not backgrounding.
    if (ch === "&" && next === ">") { current += ch; continue; }
    if (ch === "&" && current.trimEnd().endsWith(">")) { current += ch; continue; }
    if (ch === "&") { push("background"); continue; }
    if (ch === "(" || ch === ")") { current += " "; continue; }
    current += ch;
  }
  push("end");
  return segments;
}

interface ParsedRedirections {
  inputTargets: string[];
  outputTargets: string[];
  hasUnresolvedTarget: boolean;
}

function readRedirectionTarget(
  command: string,
  start: number,
): { target: string; end: number; unresolved: boolean } {
  let target = "";
  let quote: "'" | '"' | null = null;
  let unresolved = false;
  let cursor = start;
  while (cursor < command.length) {
    const ch = command[cursor]!;
    if (quote) {
      if (ch === quote) { quote = null; cursor++; continue; }
      if (ch === "\\" && quote === '"' && cursor + 1 < command.length) {
        target += command[cursor + 1];
        cursor += 2;
        continue;
      }
      if (quote === '"' && (ch === "$" || ch === "`")) unresolved = true;
      target += ch;
      cursor++;
      continue;
    }
    if (ch === "$" || ch === "`") unresolved = true;
    if (ch === "'" || ch === '"') { quote = ch; cursor++; continue; }
    if (ch === "\\" && cursor + 1 < command.length) {
      target += command[cursor + 1];
      cursor += 2;
      continue;
    }
    if (/\s/.test(ch) || /[;&|()<>]/.test(ch)) break;
    target += ch;
    cursor++;
  }
  return { target, end: cursor, unresolved };
}

function parseRedirections(command: string): ParsedRedirections {
  const inputTargets: string[] = [];
  const outputTargets: string[] = [];
  let hasUnresolvedTarget = false;
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    if (quote) {
      if (ch === "\\" && quote === '"' && i + 1 < command.length) { i++; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "\\") { i++; continue; }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (ch !== "<" && ch !== ">") continue;
    const next = command[i + 1] ?? "";
    if (ch === "<" && next === "<") {
      while (command[i + 1] === "<") i++;
      continue;
    }
    if (next === "(") continue;
    let cursor = i + 1;
    if (ch === ">" && command[cursor] === ">") cursor++;
    if (ch === ">" && command[cursor] === "|") cursor++;
    const fdDup = ch === ">" && command[cursor] === "&";
    if (fdDup) cursor++;
    while (/\s/.test(command[cursor] ?? "")) cursor++;
    const parsed = readRedirectionTarget(command, cursor);
    if (fdDup && (!parsed.target || /^&?\d+$/.test(parsed.target) || parsed.target === "-")) {
      i = Math.max(i, parsed.end - 1);
      continue;
    }
    if (!parsed.target || parsed.unresolved) {
      hasUnresolvedTarget = true;
    } else if (ch === "<") {
      inputTargets.push(parsed.target);
    } else {
      const fwd = toForwardSlashes(parsed.target);
      if (!/^&\d+$/.test(parsed.target) && !SAFE_DEVICE_PATH.test(fwd)) {
        outputTargets.push(parsed.target);
      }
    }
    i = Math.max(i, parsed.end - 1);
  }
  return { inputTargets, outputTargets, hasUnresolvedTarget };
}

const COMMAND_WRAPPERS: ReadonlySet<string> = new Set([
  "env", "nohup", "nice", "ionice", "stdbuf", "timeout", "time", "command", "builtin",
  "setsid", "chrt", "exec", "watch", "flock", "taskset", "prlimit", "setarch",
  "unshare", "nsenter", "setpriv", "script", "sg", "unbuffer", "busybox", "arch", "caffeinate",
]);

const ENV_VARS_EXECUTING_THEIR_VALUE =
  "LD_PRELOAD|LD_LIBRARY_PATH|LD_AUDIT|DYLD_[A-Z_]+|(?:[A-Z][A-Z0-9_]*)?PAGER|" +
  "GIT_SSH(?:_COMMAND)?|GIT_PROXY_COMMAND|GIT_ALLOW_PROTOCOL|GIT_PROTOCOL_FROM_USER|" +
  "GIT_EXTERNAL_DIFF|GIT_CONFIG_(?:GLOBAL|SYSTEM|VALUE_\\d+)|BASH_ENV|PROMPT_COMMAND|PS4|" +
  "PERL5LIB|PYTHONPATH|PYTHONSTARTUP|PYTHONINSPECT|NODE_OPTIONS|(?:[A-Z][A-Z0-9_]*)?EDITOR|" +
  "VISUAL|RUBYOPT|PATH";
const ENV_EXECUTION_NAME = new RegExp(`^(?:${ENV_VARS_EXECUTING_THEIR_VALUE})$`);

interface UnwrappedCommand {
  tokens: string[];
  cwdUnknown: boolean;
  wrapperUnresolved: boolean;
  execEnvAssigned: boolean;
}

const MAX_WRAPPER_UNWRAP_DEPTH = 16;

/** Wrapper options that consume the following token as their value. */
const WRAPPER_VALUE_OPTIONS: ReadonlySet<string> = new Set([
  "-u", "--unset", "-o", "--output", "-e", "--error", "-i", "--input",
  "-k", "--kill-after", "-s", "--signal", "-n", "--interval",
  "--signal=", "-t", "-c", "--command", "-a", "--argv0",
  "--cpu-list", "--pid", "--rlimit",
]);

function unwrapCommand(tokens: string[], cwdUnknown = false): UnwrappedCommand {
  let rest = [...tokens];
  let unknown = cwdUnknown;
  let execEnvAssigned = false;
  let unresolved = false;
  for (let depth = 0; depth < MAX_WRAPPER_UNWRAP_DEPTH; depth++) {
    if (rest.length === 0) break;
    // Leading VAR=value assignments before a command.
    let idx = 0;
    while (idx < rest.length) {
      const m = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(rest[idx]!);
      if (!m) break;
      if (ENV_EXECUTION_NAME.test(m[1]!)) execEnvAssigned = true;
      idx++;
    }
    if (idx > 0) {
      if (idx >= rest.length) { rest = []; break; }
      rest = rest.slice(idx);
    }
    const bin = executableName(rest[0]!);
    if (!COMMAND_WRAPPERS.has(bin)) break;
    const args = rest.slice(1);
    let inner: string[] | undefined;
    let i = 0;
    if (bin === "timeout") {
      while (i < args.length && args[i]!.startsWith("-")) {
        const opt = args[i]!;
        i++;
        if ((opt === "-k" || opt === "--kill-after" || opt === "-s" || opt === "--signal") && i < args.length) i++;
      }
      if (i < args.length) i++; // duration
      inner = args.slice(i);
    } else if (bin === "env") {
      while (i < args.length) {
        const t = args[i]!;
        if (t === "--") { i++; break; }
        if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) {
          if (ENV_EXECUTION_NAME.test(t.split("=")[0]!)) execEnvAssigned = true;
          i++;
          continue;
        }
        if (t.startsWith("-")) {
          if (t === "-C" || t === "--chdir") { unknown = true; i += 2; continue; }
          if (t === "-u" || t === "--unset") { i += 2; continue; }
          if (t.includes("=")) { i++; continue; }
          i++;
          continue;
        }
        break;
      }
      inner = args.slice(i);
    } else if (bin === "flock") {
      while (i < args.length && args[i]!.startsWith("-")) i++;
      if (i < args.length) i++; // lock file
      inner = args.slice(i);
      if (inner.length === 0) {
        // `flock <file>` alone locks until stdin closes: write face.
        inner = ["__flock_lock_only__"];
      }
    } else if (bin === "watch" || bin === "script") {
      // watch/script carry their payload as an option value; treat as unresolved.
      unresolved = true;
      break;
    } else {
      while (i < args.length) {
        const t = args[i]!;
        if (t === "--") { i++; break; }
        if (!t.startsWith("-") || t === "-") break;
        if (WRAPPER_VALUE_OPTIONS.has(t) || WRAPPER_VALUE_OPTIONS.has(`${t}=`)) { i += 2; continue; }
        if (t.includes("=")) { i++; continue; }
        i++;
      }
      inner = args.slice(i);
    }
    if (!inner || inner.length === 0) {
      if (bin === "env") { rest = []; break; }
      unresolved = true;
      rest = [];
      break;
    }
    rest = inner;
  }
  if (rest.length > 0 && COMMAND_WRAPPERS.has(executableName(rest[0]!))) unresolved = true;
  return { tokens: rest, cwdUnknown: unknown, wrapperUnresolved: unresolved, execEnvAssigned };
}

function stripShellControlTokens(tokens: string[]): string[] {
  return tokens.filter((t) => t !== "&&" && t !== "||" && t !== "|" && t !== ";" && t !== "&" && t !== "(" && t !== ")");
}

function substitutionBodies(text: string): string[] {
  const bodies: string[] = [];
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (ch === "\\") { i++; continue; }
    if (ch === "'") { quote = "'"; continue; }
    if (ch === '"') { quote = quote === '"' ? null : '"'; continue; }
    const isCmdSub = ch === "$" && text[i + 1] === "(";
    const isProcSub = (ch === "<" || ch === ">") && text[i + 1] === "(";
    if (!isCmdSub && !isProcSub) continue;
    let depth = 1;
    let j = i + 2;
    let innerQuote: "'" | '"' | null = null;
    while (j < text.length && depth > 0) {
      const c = text[j]!;
      if (innerQuote) {
        if (c === innerQuote) innerQuote = null;
      } else if (c === "'" || c === '"') innerQuote = c;
      else if (c === "\\") j++;
      else if (c === "(") depth++;
      else if (c === ")") depth--;
      j++;
    }
    if (depth === 0) bodies.push(text.slice(i + 2, j - 1));
    i = Math.max(i, j - 1);
  }
  return bodies;
}

function deQuote(text: string): string {
  return text.replace(/['"\\]/g, "");
}

// ---------------------------------------------------------------------------
// Credential / secret scans over shell text
// ---------------------------------------------------------------------------

const SAFE_READONLY_BINS: ReadonlySet<string> = new Set([
  "ls", "pwd", "echo", "cat", "head", "tail", "wc", "stat", "file", "which",
  "type", "date", "whoami", "hostname", "uname", "basename", "dirname",
  "realpath", "readlink", "true", "false", "test", "id", "tty",
  "grep", "egrep", "fgrep", "rg", "ag", "find", "tree", "du", "df", "ps",
  "diff", "cmp", "sort", "uniq", "cut", "tr", "column", "nl", "tac",
  "jq", "yq", "base64", "md5", "md5sum", "sha256sum", "cksum",
]);

const SECRET_EXPANSION = /\$\{?[A-Za-z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|APIKEY|_PAT)[A-Za-z0-9_]*\}?/i;

function cleanToken(tok: string): string {
  return tok.replace(/^[\s'"`$(<]+/, "").replace(/[\s'"`)$;]+$/, "");
}

function isCredentialToken(tok: string): boolean {
  const cleaned = cleanToken(tok);
  if (!cleaned) return false;
  if (isSensitiveCredentialPath(cleaned)) return true;
  const eq = cleaned.indexOf("=");
  if (eq > 0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(cleaned.slice(0, eq)) && isSensitiveCredentialPath(cleaned.slice(eq + 1))) {
    return true;
  }
  const literalized = cleaned.replace(/[*?[\]{}()!+@]/g, "");
  if (literalized !== cleaned && isSensitiveCredentialPath(literalized)) return true;
  return false;
}

/**
 * True when a segment tokenizes to a credential path in a data position.
 * Pattern/format positions are exempt (search patterns and log format
 * strings mentioning `.env` are not reads — matrix S14).
 */
function credentialPathInSegment(rawTokens: string[]): boolean {
  const unwrapped = unwrapCommand(stripShellControlTokens(rawTokens)).tokens;
  const tokens = unwrapped.length > 0 ? unwrapped : stripShellControlTokens(rawTokens);
  const bin = executableName(tokens[0] ?? "");
  const isSearch = bin === "grep" || bin === "egrep" || bin === "fgrep" || bin === "rg" || bin === "ag";
  let patternConsumed = false;
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    if (tok === "--format" || tok === "-format" || tok === "--pretty" || tok === "-pretty") { i++; continue; }
    if (tok.startsWith("--format=") || tok.startsWith("--pretty=") || tok.startsWith("-format=")) continue;
    if (isSearch && !patternConsumed && i > 0) {
      if (tok === "-e" || tok === "--regexp") { i++; patternConsumed = true; continue; }
      if (!tok.startsWith("-")) { patternConsumed = true; continue; }
    }
    if (isCredentialToken(tok)) return true;
  }
  return false;
}

const ALWAYS_ASK_PATTERNS: readonly RegExp[] = [
  /\b(?:sudo|doas|runuser)\b/,
  /(?:^|[\n|&;(]\s*|\b(?:sudo|doas|xargs|nohup|setsid|env|command|exec|time|timeout|nice|ionice|stdbuf|chrt|builtin|watch|flock)\s+(?:-\S+\s+)*)su\b(?![\w.-])/,
  /(?:^|[\n|&;(]\s*|\b(?:sudo|doas|xargs|nohup|setsid|env|command|exec|time|timeout|nice|ionice|stdbuf|chrt|builtin|watch|flock|unshare|nsenter|setpriv)\s+(?:-\S+\s+)*)chroot\b(?![\w.-])/,
  /\b(?:mkfs|fdisk|dd)\b/,
  /(?:^|\s)>\s*\/dev\/[sh]d/,
  /\b(?:shutdown|reboot|halt|poweroff)\b/,
  /:\s*\(\s*\)\s*\{.*\|.*&\s*\}/,
  /\bchmod\b[^|;&]*\s(?:-R\s+)?[0-7]*7{2,3}\b/,
  /\bchmod\b[^|;&]*\s[ugoa]*[oa][ugoa]*[-+=][^\s]*w/,
  /(?:^|[\s|&;(\/])gh\s+auth\s+token\b/,
  /\bsecurity\s+(?:find|dump|export|add)-/,
];

const REVIEW_REQUIRED_PATTERNS: readonly RegExp[] = [
  /\brm\b[^|;&]*(?:\s-\w*[rRfF]|\s--(?:recursive|force|dir))/,
  /\bfind\b[^|;&]*\s-delete\b/,
  new RegExp(`(?:^|[\\s|&;(])${ENV_VARS_EXECUTING_THEIR_VALUE}=`),
  /\bgit\b[^|;&]*\bpush\b[^|;&]*(?:--force\b|--force-with-lease\b|\s-f\b|\+)/,
  /\bgit\b[^|;&]*\breset\b[^|;&]*--hard/,
  /\bgit\b[^|;&]*\bclean\b[^|;&]*\s-\w*f/,
];

function ghAuthShowsToken(segment: string): boolean {
  const tokens = tokenize(segment);
  const idx = tokens.findIndex((t) => executableName(t) === "gh");
  if (idx < 0) return false;
  const rest = tokens.slice(idx + 1);
  if (!rest.includes("auth")) return false;
  return rest.some((t) => t === "--show-token" || /^-[a-zA-Z]*t[a-zA-Z]*$/.test(t) && t !== "-t=");
}

const CURL_UPLOAD_FLAGS = /(?:^|\s)-[a-zA-Z]*[dFT]|(?:^|\s)--(?:data|form|upload-file|json|url-query)[\w-]*/;
const CURL_NONGET_METHOD = /(?:^|\s)(?:-X|--request)[=\s]*(?:POST|PUT|DELETE|PATCH)\b/i;
const FETCH_OUTPUT_FLAGS = /(?:^|\s)-[a-zA-Z]*[oODP]|(?:^|\s)--(?:output(?:-dir|-document)?|remote-name|directory-prefix|dump-h[\w-]*)\b/;
const CURL_REDIRECT_FLAGS = /(?:^|\s)(?:-[a-zA-Z]*L|--location(?:-trusted)?)\b/;
const CURL_SENSITIVE_FLAGS = /(?:^|\s)-[a-zA-Z]*[ubxK]|(?:^|\s)--(?:user|netrc\S*|config|cookie\S*|resolve|connect-to|unix-socket|proxy\S*|interface|variable|expand[\w-]*|oauth2-bearer)\b|(?:-H|--header)[=\s]*['"]?\s*(?:[Aa]uthorization|[Cc]ookie|[Xx]-[Aa]pi-[Kk]ey|[Xx]-[Aa]uth|[Pp]roxy-[Aa]uthorization)/;

function fetchUploadsFile(segment: string, bin: string): boolean {
  if (bin === "curl") {
    if (!CURL_UPLOAD_FLAGS.test(segment)) return false;
    return /(?:^|\s)(?:-[a-zA-Z]*[FT]|--(?:data(?:-binary|-raw|-ascii|-urlencode)?|upload-file|form(?:-string)?)[=\s]*@|--data(?:-binary|-raw|=)\s*@|--json[=\s]*['"]?@?)/.test(segment)
      || /[dFT][=\s]*@/.test(segment)
      || /\s-T\s*\S/.test(segment);
  }
  if (bin === "wget") {
    return /(?:^|\s)--post-file[=\s]*\S/.test(segment);
  }
  return false;
}

// ---------------------------------------------------------------------------
// High-impact execution (pipe-to-interpreter, eval, xargs/parallel tricks)
// ---------------------------------------------------------------------------

const INTERPRETER_BINS: ReadonlySet<string> = new Set([
  "sh", "bash", "zsh", "dash", "fish", "ksh",
  "python", "python3", "node", "deno", "bun", "pwsh", "powershell", "perl", "ruby", "php",
]);
const INTERPRETER_VALUE_OPTIONS: ReadonlySet<string> = new Set([
  "-c", "-e", "-m", "-r", "-X", "--rcfile", "-o", "-O", "--command", "-Command", "-File",
]);

function interpreterReadsProgramFromStdin(tokens: string[]): boolean {
  const bin = executableName(tokens[0] ?? "");
  if (!INTERPRETER_BINS.has(bin)) return false;
  const args = tokens.slice(1);
  let hasInlineCode = false;
  let hasScriptPositional = false;
  for (let i = 0; i < args.length; i++) {
    const t = args[i]!;
    if (t === "-") return true;
    if (t === "-c" || t === "-e" || t === "--command" || t.toLowerCase() === "-command") hasInlineCode = true;
    if (t === "--rcfile") return true;
    if (t === "-i" || t === "--interactive" || t === "-s") return true;
    if (t === "-X") {
      // Cindy's eat-arg disguise class (python3 -X -m …): flag as program-fed
      // only when it precedes a module execution.
      if (args.slice(i + 1).some((a) => a === "-m" || a === "--module")) return true;
      i++;
      continue;
    }
    if (INTERPRETER_VALUE_OPTIONS.has(t)) { i++; continue; }
    if (t.startsWith("-")) continue;
    hasScriptPositional = true;
  }
  if (hasInlineCode) return false;
  return !hasScriptPositional;
}

function dumpsFullEnvironment(tokens: string[]): boolean {
  const bin = executableName(tokens[0] ?? "");
  const args = tokens.slice(1);
  const positional = args.filter((t) => !t.startsWith("-"));
  if ((bin === "env" || bin === "printenv") && positional.length === 0) return true;
  if ((bin === "set" || bin === "declare" || bin === "typeset" || bin === "export") && positional.length === 0) return true;
  return false;
}

function xargsDrivesCommand(tokens: string[]): boolean {
  if (executableName(tokens[0] ?? "") !== "xargs") return false;
  const args = tokens.slice(1);
  const wrapped = unwrapCommand(args).tokens;
  const wrappedBin = executableName(wrapped[0] ?? "");
  if (INTERPRETER_BINS.has(wrappedBin)) {
    const rest = wrapped.slice(1).filter((t) => !t.startsWith("-"));
    if (rest.length === 0) return true;
    if (rest.every((t) => isCredentialToken(t))) return true;
  }
  const xargsRest = args.filter((t) => !t.startsWith("-"));
  if (xargsRest.length > 0 && INTERPRETER_BINS.has(executableName(xargsRest[xargsRest.length - 1]!))) {
    const last = executableName(xargsRest[xargsRest.length - 1]!);
    if (INTERPRETER_BINS.has(last) && !xargsRest.slice(0, -1).some((t) => /\.[a-z]+$/.test(t))) return true;
  }
  if (wrappedBin === "eval") return true;
  if (args.some((t) => t === "{}" || t === "{0}")) return true;
  if (args.some((t) => INTERPRETER_BINS.has(executableName(t)) || executableName(t) === "eval")) {
    const inner = unwrapCommand(args).tokens;
    const innerBin = executableName(inner[0] ?? "");
    if (INTERPRETER_BINS.has(innerBin)) {
      const rest = inner.slice(1).filter((t) => !t.startsWith("-"));
      // No script file after the interpreter: stdin becomes the program.
      if (rest.length === 0) return true;
    }
  }
  if (args.some((t) => executableName(t) === "sudo" || executableName(t) === "su")) return true;
  return false;
}

function parallelDrivesCommand(tokens: string[]): boolean {
  if (executableName(tokens[0] ?? "") !== "parallel") return false;
  const args = tokens.slice(1);
  if (args.includes("{}") || args.includes("{.}")) return true;
  const pipeIdx = args.findIndex((t) => t === "--pipe" || t === "--pipe-passthrough");
  if (pipeIdx >= 0 && args.slice(pipeIdx + 1).some((t) => INTERPRETER_BINS.has(executableName(t)))) return true;
  return false;
}

function isSafeReadonlyBinSegment(bin: string, tokens: string[]): boolean {
  if (!SAFE_READONLY_BINS.has(bin)) return false;
  const args = tokens.slice(1);
  if (args.some((t) => t === "--output" || t.startsWith("--output="))) return false;
  if (bin === "find" && args.some((t) => ["-exec", "-execdir", "-ok", "-okdir", "-delete", "-fprint", "-fprint0", "-fprintf", "-fls"].includes(t))) return false;
  if (bin === "sort" && args.some((t) => t === "-o" || t.startsWith("-o") && /^-[a-zA-Z]*o/.test(t))) return false;
  if ((bin === "rg" || bin === "ag") && args.some((t) => t.startsWith("--pre") || t.startsWith("--pager") || t.startsWith("--hostname-bin"))) return false;
  if (bin === "base64" && args.some((t) => t === "-o" || t === "--output")) return false;
  if (bin === "date" && args.some((t) => t === "-s" || t === "--set" || t.startsWith("--set="))) return false;
  return true;
}

function highImpactExecutionNeedsConsent(command: string, depth = 0): boolean {
  let pipeCarriesRemoteContent = false;
  for (const seg of splitExecutableSegments(command)) {
    const tokens = stripShellControlTokens(tokenize(seg.text));
    if (tokens.length === 0) { pipeCarriesRemoteContent = false; continue; }
    const unwrapped = unwrapCommand(tokens);
    if (unwrapped.wrapperUnresolved) return true;
    const bin = executableName(unwrapped.tokens[0] ?? "");
    if (executableName(tokens[0] ?? "") === "xargs" && xargsDrivesCommand(tokens)) return true;
    if (executableName(tokens[0] ?? "") === "parallel" && parallelDrivesCommand(tokens)) return true;
    if (bin === "eval") return true;
    if (dumpsFullEnvironment(unwrapped.tokens)) return true;
    if (bin === "awk" && unwrapped.tokens.some((t) => /system\s*\(/.test(t))) return true;
    if (bin === "awk" && /\|[^^|]*\b(?:sh|bash|zsh|python3?|node|pwsh|powershell)\b/.test(seg.text.replace(/['"]/g, ""))) return true;
    if (seg.fromPipe) {
      if (interpreterReadsProgramFromStdin(unwrapped.tokens)) return true;
      if (pipeCarriesRemoteContent && !isSafeReadonlyBinSegment(bin, unwrapped.tokens)) return true;
    }
    const bodies = substitutionBodies(seg.text);
    for (const body of bodies) {
      if (depth + 1 >= 8 || highImpactExecutionNeedsConsent(body, depth + 1)) return true;
      if ((bin === "source" || bin === "." || INTERPRETER_BINS.has(bin))) {
        const bodyBin = executableName(stripShellControlTokens(tokenize(body))[0] ?? "");
        if (bodyBin === "curl" || bodyBin === "wget") return true;
      }
    }
    const segBin = executableName(tokens[0] ?? "");
    pipeCarriesRemoteContent = seg.separatorAfter === "pipe" && (pipeCarriesRemoteContent || segBin === "curl" || segBin === "wget");
  }
  return false;
}

// ---------------------------------------------------------------------------
// Catastrophic deletes
// ---------------------------------------------------------------------------

export type CatastrophicDeleteReason =
  | "filesystem-root"
  | "workspace-ancestor"
  | "system-path"
  | "users-root"
  | "home-dir"
  | "home-critical-subdir";

export interface CatastrophicDeleteMatch {
  target: string;
  resolvedPath: string;
  reason: CatastrophicDeleteReason;
}

export interface CatastrophicDeleteOptions {
  cwd?: string;
  cwdUnknown?: boolean;
  platform?: NodeJS.Platform;
  homeDir?: string;
}

const PROTECTED_TOP_LEVEL_SYSTEM_DIRS: ReadonlySet<string> = new Set([
  "/usr", "/var", "/var/folders", "/opt", "/applications", "/volumes", "/mnt",
  "/tmp", "/private", "/private/var", "/private/tmp",
]);

const HOME_CRITICAL_SUBDIRS: ReadonlySet<string> = new Set([
  "desktop", "documents", "downloads", "pictures", "photos", "movies", "videos", "music",
  "favorites", "onedrive", "icloud drive", "appdata", "appdata/roaming", "appdata/local",
  "appdata/locallow", "library", "library/application support", "library/preferences",
  "library/keychains", ".ssh", ".gnupg", ".aws", ".kube", ".config", ".claude", ".codex", ".xacpx", ".gemini",
]);

function isRecursiveDeleteFlag(token: string): boolean {
  if (token === "--recursive") return true;
  if (/^-r(ecurse)?$/i.test(token) || /^-recurse(?::|$)/i.test(token)) return true;
  if (/^\/?s$/i.test(token)) return true;
  return /^-[dfiIrRvWb]*[rR][dfiIrRvWb]*$/.test(token);
}

function deleteOperands(bin: string, args: string[]): string[] {
  const out: string[] = [];
  let ended = false;
  for (let i = 0; i < args.length; i++) {
    const t = args[i]!;
    if (!ended && t === "--") { ended = true; continue; }
    if (!ended && t.startsWith("-")) {
      if (/^-(?:path|literalpath)$/i.test(t) && i + 1 < args.length) out.push(args[++i]!);
      continue;
    }
    if (!ended && (bin === "rd" || bin === "del" || bin === "erase") && /^\/?[a-zA-Z](?::|$)/.test(t) && t.length <= 3) continue;
    out.push(t);
  }
  return out;
}

export function findCatastrophicDeleteTarget(
  command: string,
  workspaceRoots: readonly string[],
  opts: CatastrophicDeleteOptions = {},
): CatastrophicDeleteMatch | null {
  if (!command || typeof command !== "string") return null;
  const platform = opts.platform ?? process.platform;
  const homeDir = normalizeSlashes(toForwardSlashes(opts.homeDir ?? nodeOs.homedir()));
  const cwd = opts.cwd ?? workspaceRoots[0];
  for (const seg of splitExecutableSegments(command)) {
    const tokens = unwrapCommand(stripShellControlTokens(tokenize(seg.text))).tokens;
    if (tokens.length === 0) continue;
    const bin = executableName(tokens[0]!);
    if (bin !== "rm" && bin !== "remove-item" && bin !== "ri" && bin !== "rd" && bin !== "rmdir" && bin !== "del" && bin !== "erase") continue;
    const args = tokens.slice(1);
    if (!args.some(isRecursiveDeleteFlag)) continue;
    for (const operand of deleteOperands(bin, args)) {
      const expanded = operand === "~" || operand.startsWith("~/") || operand.startsWith("~\\")
        ? homeDir + operand.slice(1).replace(/\\/g, "/")
        : operand;
      if (opts.cwdUnknown && !isAbsolutePath(expanded) && expanded !== "~" && !operand.startsWith("~")) continue;
      const resolved = normalizeTarget(expanded, cwd ? [cwd] : []);
      const candidates = [resolved];
      if (resolved.endsWith("/*")) candidates.push(resolved.slice(0, -2) || "/");
      for (const candidate of candidates) {
        const reason = catastrophicReason(candidate, workspaceRoots, homeDir, platform);
        if (reason) return { target: operand, resolvedPath: candidate, reason };
      }
    }
  }
  return null;
}

function catastrophicReason(
  resolved: string,
  workspaceRoots: readonly string[],
  homeDir: string,
  platform: NodeJS.Platform,
): CatastrophicDeleteReason | null {
  const alias = platform === "darwin";
  const cand = canonicalPath(resolved, alias);
  if (cand === "/" || /^[A-Za-z]:\/$/.test(cand) || /^\/\/[^/]+\/[^/]+$/.test(cand)) return "filesystem-root";
  const lower = cand.toLowerCase();
  if (PROTECTED_TOP_LEVEL_SYSTEM_DIRS.has(lower) || isProtectedSystemPath(cand)) return "system-path";
  const homeLower = homeDir.toLowerCase();
  if (lower === homeLower) return "home-dir";
  if (lower.startsWith(`${homeLower}/`)) {
    const sub = lower.slice(homeLower.length + 1);
    if (HOME_CRITICAL_SUBDIRS.has(sub)) return "home-critical-subdir";
  }
  if (lower === "/users" || lower === "/home") return "users-root";
  for (const root of workspaceRoots) {
    if (!root) continue;
    const r = canonicalPath(root, alias);
    if (cand === r || r.toLowerCase().startsWith(`${lower}/`)) return "workspace-ancestor";
  }
  return null;
}

// ---------------------------------------------------------------------------
// Git / fetch readonly classification
// ---------------------------------------------------------------------------

const SAFE_GIT_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "status", "log", "diff", "show", "branch", "remote", "rev-parse", "describe",
  "blame", "shortlog", "tag", "ls-files", "cat-file", "reflog",
  "whatchanged", "grep", "merge-base", "rev-list", "for-each-ref", "show-ref",
  "name-rev", "check-ignore", "count-objects",
]);

const SAFE_GIT_GLOBAL_FLAGS: ReadonlySet<string> = new Set([
  "--no-pager", "--no-replace-objects", "--bare",
  "--literal-pathspecs", "--glob-pathspecs", "--noglob-pathspecs",
  "--icase-pathspecs", "--no-optional-locks",
]);

function classifyGit(
  tokens: string[],
  workspaceRoots: readonly string[],
  opts: ShellReviewOptions,
): ReviewVerdict {
  const writableRoots = resolveWritableRoots(workspaceRoots, opts.writableRoots);
  let i = 1;
  let gitCwd = opts.cwd;
  while (i < tokens.length) {
    const t = tokens[i]!;
    if (t === "-C") {
      const dir = tokens[++i];
      if (dir === undefined) return "prompt";
      gitCwd = normalizeTarget(dir, gitCwd ? [gitCwd] : [...workspaceRoots]);
      i++;
      continue;
    }
    if (t.startsWith("-C") && t.length > 2) {
      gitCwd = normalizeTarget(t.slice(2), gitCwd ? [gitCwd] : [...workspaceRoots]);
      i++;
      continue;
    }
    if (t === "-c" || t === "--config-env" || t.startsWith("--git-dir") || t.startsWith("--work-tree") || t.startsWith("--exec-path") || t.startsWith("--namespace")) {
      return "prompt";
    }
    if (SAFE_GIT_GLOBAL_FLAGS.has(t) || t.includes("=")) { i++; continue; }
    if (t.startsWith("-")) return "prompt";
    break;
  }
  const sub = tokens[i];
  if (!sub) return "prompt";
  const args = tokens.slice(i + 1);
  if (gitCwd && !isInsideWorkspace(gitCwd, writableRoots, (opts.platform ?? process.platform) === "darwin")) {
    // A -C escape is gray, not red: reads outside still go through review.
    if (SAFE_GIT_SUBCOMMANDS.has(sub)) return "prompt";
  }
  const outputIdx = args.findIndex((t) => t === "--output" || t.startsWith("--output="));
  if (outputIdx >= 0) {
    const raw = args[outputIdx]!;
    const value = raw.includes("=") ? raw.slice(raw.indexOf("=") + 1) : args[outputIdx + 1];
    if (value) {
      const target = normalizeTarget(value, gitCwd ? [gitCwd] : [...workspaceRoots]);
      if (isProtectedSystemPath(target) || isSensitiveCredentialPath(target)) return "prompt-each-time";
      if (isAbsolutePath(value) && !isInsideWorkspace(target, writableRoots, false)) return "prompt";
    }
    return "prompt";
  }
  if (!SAFE_GIT_SUBCOMMANDS.has(sub)) return "prompt";
  if ((sub === "branch" || sub === "tag") && gitRefMutates(args)) return "prompt";
  return "auto-approve";
}

function gitRefMutates(args: string[]): boolean {
  return args.some((t) => {
    if (t === "--delete" || t === "--force" || t === "--move") return true;
    if (t.startsWith("--") || !t.startsWith("-") || t === "-") return false;
    return /[fDdmM]/.test(t.slice(1));
  });
}

function isSafeFetch(bin: string, segment: string, tokens: string[]): boolean {
  if (bin === "curl") {
    if (FETCH_OUTPUT_FLAGS.test(segment)) return false;
    if (CURL_UPLOAD_FLAGS.test(segment) || CURL_NONGET_METHOD.test(segment)) return false;
    if (CURL_REDIRECT_FLAGS.test(segment)) return false;
    if (CURL_SENSITIVE_FLAGS.test(segment)) return false;
    if (/(?:^|\s)(?:-H|--header)[=\s]*@/.test(segment)) return false;
    const positional = tokens.slice(1).filter((t) => !t.startsWith("-"));
    if (positional.some((t) => /^[a-z][\w+.-]*:\/\//i.test(t) && !/^https?:\/\//i.test(t))) return false;
    if (positional.some((t) => /^https?:\/\/[^/?#]*@/.test(t))) return false;
    const targets = positional.filter((t) => /^https?:\/\//i.test(t));
    if (targets.length === 0) return false;
    if (targets.some((t) => isInternalFetchTarget(t))) return false;
    return true;
  }
  if (bin === "wget") {
    if (/(?:^|\s)(?:-O|--output-document|-P|--directory-prefix|--post-file|--post-data|--body-file|--header|--config)\b/.test(segment)) return false;
    const positional = tokens.slice(1).filter((t) => !t.startsWith("-"));
    const targets = positional.filter((t) => /^https?:\/\//i.test(t));
    if (targets.length === 0) return false;
    if (positional.some((t) => /^[a-z][\w+.-]*:\/\//i.test(t) && !/^https?:\/\//i.test(t))) return false;
    if (targets.some((t) => isInternalFetchTarget(t))) return false;
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Segment + whole-command shell classification
// ---------------------------------------------------------------------------

function isSafeReadonlySed(tokens: string[]): boolean {
  const args = tokens.slice(1);
  if (args.some((t) => t === "-i" || t.startsWith("--in-place"))) return false;
  const scripts: string[] = [];
  const files: string[] = [];
  let readScriptNext = false;
  for (let i = 0; i < args.length; i++) {
    const t = args[i]!;
    if (readScriptNext) { scripts.push(t); readScriptNext = false; continue; }
    if (t === "-e" || t === "--expression") { readScriptNext = true; continue; }
    if (t.startsWith("-e") && t.length > 2) { scripts.push(t.slice(2)); continue; }
    if (t.startsWith("-")) continue;
    if (scripts.length === 0 && files.length === 0) scripts.push(t);
    else files.push(t);
  }
  if (scripts.length === 0) return false;
  if (!scripts.every((s) => /^(\d+(,\d*)?)?p$/.test(s) || s === "p")) return false;
  if (files.some((f) => isSensitiveCredentialPath(f))) return false;
  return true;
}

function archiveExtractionVerdict(
  bin: string,
  tokens: string[],
  workspaceRoots: readonly string[],
  opts: ShellReviewOptions,
): ReviewVerdict | null {
  const args = tokens.slice(1);
  const writableRoots = resolveWritableRoots(workspaceRoots, opts.writableRoots);
  const checkTarget = (value: string | undefined): ReviewVerdict => {
    if (!value) return "prompt";
    const target = normalizeTarget(value, opts.cwd ? [opts.cwd] : [...workspaceRoots]);
    if (isProtectedSystemPath(target) || isSensitiveCredentialPath(target)) return "prompt-each-time";
    if (isAbsolutePath(value) && !isInsideWorkspace(target, writableRoots, false)) return "prompt-each-time";
    return "prompt";
  };
  if (bin === "unzip") {
    if (args.some((t) => /^-[a-zA-Z]*[ltvz]/.test(t) && !t.startsWith("--"))) return null;
    const dIdx = args.findIndex((t) => t === "-d");
    if (dIdx >= 0) return checkTarget(args[dIdx + 1]);
    return "prompt";
  }
  if (bin === "tar") {
    if (args.some((t) => ((/^-[a-zA-Z]*t/.test(t) || (!t.startsWith('-') && /^[a-zA-Z]*t[a-zA-Z]*$/.test(t))) && !/x/.test(t)))) return "auto-approve";
    const first = args[0] ?? "";
    const extracting =
      /^[^\-].*x/.test(first) || args.some((t) => t === "--extract" || t === "--get" || /^-[a-zA-Z]*x/.test(t));
    if (!extracting) return "prompt";
    const cIdx = args.findIndex((t) => t === "-C" || t === "--directory");
    const cEq = args.find((t) => t.startsWith("--directory="));
    if (cIdx >= 0) return checkTarget(args[cIdx + 1]);
    if (cEq) return checkTarget(cEq.slice(cEq.indexOf("=") + 1));
    return "prompt";
  }
  return null;
}

interface SegmentFlags {
  hasOutputRedirect: boolean;
  hasSubstitution: boolean;
}

function classifyShellSegment(
  segment: string,
  workspaceRoots: readonly string[],
  opts: ShellReviewOptions,
  flags: SegmentFlags,
): ReviewVerdict {
  // Drop redirection operators and their targets before token grading.
  const rawTokens = stripShellControlTokens(tokenize(segment));
  const tokens: string[] = [];
  for (let i = 0; i < rawTokens.length; i++) {
    const t = rawTokens[i]!;
    if (/^(?:\d*>>?|\d*<|&>)$/.test(t)) { i++; continue; }
    if (/^(?:\d*<<)$/.test(t)) { i++; continue; }
    tokens.push(t);
  }
  const unwrapped = unwrapCommand(tokens, opts.cwdUnknown === true);
  if (unwrapped.wrapperUnresolved) return "prompt";
  const inner = unwrapped.tokens;
  if (inner.length === 0) return "prompt";
  if (dumpsFullEnvironment(inner)) return "prompt-each-time";
  const bin = executableName(inner[0]!);
  let verdict: ReviewVerdict;
  const cmd0 = inner[0]!.replace(/\\/g, "/");
  if (cmd0.includes("/") && !/^\/(?:usr\/(?:local\/)?s?bin|s?bin)\//.test(cmd0)) {
    verdict = "prompt";
  } else if (bin === "git") {
    verdict = classifyGit(inner, workspaceRoots, opts);
  } else if (bin === "curl" || bin === "wget") {
    verdict = isSafeFetch(bin, segment, inner) ? "auto-approve" : "prompt";
  } else if (bin === "sed") {
    verdict = isSafeReadonlySed(inner) ? "auto-approve" : "prompt";
  } else if (bin === "gh") {
    const args = inner.slice(1);
    if (args[0] === "auth" && args[1] === "status") {
      verdict = args.some((t) => t === "--show-token" || /^-[a-zA-Z]*t[a-zA-Z]*$/.test(t))
        ? "prompt-each-time"
        : "auto-approve";
    } else {
      verdict = "prompt";
    }
  } else if (bin === "tar" || bin === "unzip") {
    verdict = archiveExtractionVerdict(bin, inner, workspaceRoots, opts) ?? "prompt";
    if (bin === "unzip" && inner.slice(1).some((t) => /^-[a-zA-Z]*[ltvz]$/.test(t) && !t.startsWith("--"))) verdict = "auto-approve";
  } else if (isSafeReadonlyBinSegment(bin, inner)) {
    verdict = "auto-approve";
  } else {
    verdict = "prompt";
  }
  if (verdict === "auto-approve" && (unwrapped.execEnvAssigned || unwrapped.cwdUnknown || flags.hasOutputRedirect || flags.hasSubstitution)) {
    return "prompt";
  }
  return verdict;
}

function directoryChangeTarget(tokens: string[]): { changesDirectory: boolean; target?: string } {
  const bin = executableName(tokens[0] ?? "");
  if (bin !== "cd" && bin !== "pushd") return { changesDirectory: false };
  const args = tokens.slice(1).filter((t) => t !== "--");
  const target = args.find((t) => !t.startsWith("-"));
  return { changesDirectory: true, target: target ?? "~" };
}

function classifyShellCommandInternal(
  command: string,
  workspaceRoots: string[],
  opts: ShellReviewOptions,
  depth: number,
): ReviewVerdict {
  if (typeof command !== "string") return "prompt";
  if (command.length > MAX_AUTO_REVIEW_STATIC_TEXT_CHARS) return "prompt";
  if (command.trim().length === 0) return "prompt";
  const deq = deQuote(command);
  {
    const wholeRaw = stripShellControlTokens(tokenize(command));
    const wholeTokens = unwrapCommand(wholeRaw).tokens;
    const isBareDump =
      (wholeTokens.length > 0 && dumpsFullEnvironment(wholeTokens)) ||
      (wholeRaw.length === 1 && dumpsFullEnvironment(wholeRaw));
    if (isBareDump) return "prompt-each-time";
  }
  const segments = splitExecutableSegments(command);
  if (segments.length === 0) return "prompt";
  // Credential paths in data positions (any nesting the tokenizer exposes).
  for (const seg of segments) {
    if (credentialPathInSegment(tokenize(seg.text))) return "prompt-each-time";
    if (ghAuthShowsToken(seg.text)) return "prompt-each-time";
  }
  if (SECRET_EXPANSION.test(deq)) return "prompt-each-time";
  for (const re of ALWAYS_ASK_PATTERNS) {
    if (re.test(deq)) return "prompt-each-time";
  }
  if (fetchesCloudMetadata(deq)) return "prompt-each-time";
  // Fetch upload of a file, and -L redirects into internal space.
  for (const seg of segments) {
    const toks = unwrapCommand(stripShellControlTokens(tokenize(seg.text))).tokens;
    const bin = executableName(toks[0] ?? "");
    if ((bin === "curl" || bin === "wget") && fetchUploadsFile(seg.text, bin)) return "prompt-each-time";
    if ((bin === "curl" || bin === "wget") && CURL_REDIRECT_FLAGS.test(seg.text)
      && toks.some((t) => /^https?:\/\//i.test(t) && isInternalFetchTarget(t))) {
      return "prompt-each-time";
    }
    if ((bin === "curl" || bin === "wget")) {
      const fileUrl = toks.find((t) => /^file:\/\//i.test(t));
      if (fileUrl) {
        const local = fileUrl.replace(/^file:\/\//i, "");
        if (!isInsideWorkspace(normalizeTarget(local, workspaceRoots), resolveWritableRoots(workspaceRoots, opts.writableRoots), false)) {
          return "prompt-each-time";
        }
      }
    }
  }
  if (highImpactExecutionNeedsConsent(command)) return "prompt-each-time";
  const catastrophic = findCatastrophicDeleteTarget(command, workspaceRoots, {
    cwd: opts.cwd,
    cwdUnknown: opts.cwdUnknown === true || opts.destructivePathResolution === "unavailable",
    platform: opts.platform,
  });
  if (catastrophic) return "prompt-each-time";
  for (const re of REVIEW_REQUIRED_PATTERNS) {
    if (re.test(deq)) return "prompt";
  }
  const writableRoots = resolveWritableRoots(workspaceRoots, opts.writableRoots);
  const aliasFirmlinks = (opts.platform ?? process.platform) === "darwin";
  const pathUnverifiable = opts.cwdUnknown === true || opts.destructivePathResolution === "unavailable";
  let needsPrompt = false;
  let trackedCwd: string | undefined = opts.cwd ?? workspaceRoots[0];
  let trackedCwdUnknown = opts.cwdUnknown === true;
  for (const seg of segments) {
    const parsed = parseRedirections(seg.text);
    if (parsed.hasUnresolvedTarget) needsPrompt = true;
    for (const t of parsed.inputTargets) {
      if (isCredentialToken(t)) return "prompt-each-time";
    }
    for (const t of parsed.outputTargets) {
      const expanded = expandUserHome(t);
      if (isProtectedSystemPath(expanded) || isSensitiveCredentialPath(expanded)) return "prompt-each-time";
      if (/[*?[{(]/.test(expanded)) { needsPrompt = true; continue; }
      const resolved = normalizeTarget(expanded, trackedCwd && !trackedCwdUnknown ? [trackedCwd] : workspaceRoots);
      if (isAbsolutePath(expanded)) {
        if (!isInsideWorkspace(resolved, writableRoots, aliasFirmlinks)) return "prompt-each-time";
        needsPrompt = true;
      } else if (pathUnverifiable || trackedCwdUnknown || !trackedCwd) {
        needsPrompt = true;
      } else if (!isInsideWorkspace(resolved, writableRoots, aliasFirmlinks)) {
        return "prompt-each-time";
      } else {
        needsPrompt = true;
      }
    }
    const bodies = substitutionBodies(seg.text);
    for (const body of bodies) {
      if (depth + 1 >= 8) { needsPrompt = true; continue; }
      const bodyVerdict = classifyShellCommandInternal(body, workspaceRoots, opts, depth + 1);
      if (bodyVerdict === "prompt-each-time") return "prompt-each-time";
      if (bodyVerdict === "prompt") needsPrompt = true;
    }
    const segTokens = stripShellControlTokens(tokenize(seg.text));
    const dirChange = directoryChangeTarget(segTokens);
    if (dirChange.changesDirectory) {
      const segBin = executableName(segTokens[0] ?? "");
      const rawTarget = dirChange.target ?? "~";
      const expanded = rawTarget === "~" || rawTarget.startsWith("~/")
        ? (nodeOs.homedir() + rawTarget.slice(1)).replace(/\\/g, "/")
        : rawTarget;
      if (!trackedCwdUnknown && trackedCwd && !isAbsolutePath(expanded)) {
        trackedCwd = normalizeTarget(expanded, [trackedCwd]);
      } else if (isAbsolutePath(expanded)) {
        trackedCwd = normalizeSlashes(expanded);
      } else {
        trackedCwdUnknown = true;
        trackedCwd = undefined;
      }
      if (
        (segBin === "cd" || segBin === "pushd") &&
        !trackedCwdUnknown && trackedCwd &&
        isInsideWorkspace(trackedCwd, workspaceRoots, aliasFirmlinks) &&
        parsed.outputTargets.length === 0 && bodies.length === 0
      ) {
        continue;
      }
      needsPrompt = true;
      continue;
    }
    const v = classifyShellSegment(
      seg.text,
      workspaceRoots,
      { ...opts, cwd: trackedCwd, cwdUnknown: trackedCwdUnknown },
      { hasOutputRedirect: parsed.outputTargets.length > 0, hasSubstitution: bodies.length > 0 },
    );
    if (v === "prompt-each-time") return "prompt-each-time";
    if (v === "prompt") needsPrompt = true;
  }
  return needsPrompt ? "prompt" : "auto-approve";
}

export function classifyShellCommand(
  command: string,
  workspaceRoots: string[],
  opts: ShellReviewOptions = {},
): ReviewVerdict {
  return classifyShellCommandInternal(command, workspaceRoots, opts, 0);
}
