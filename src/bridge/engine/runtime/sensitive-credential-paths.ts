/**
 * Sensitive credential path tables for the Tier-1 static auto-review
 * classifier (PR-1, AUTO-004).
 *
 * Ported from Cindy's `sensitive-credential-paths.ts` (pattern specs kept
 * verbatim where they describe generic developer credential locations),
 * localized for xacpx: Cindy-org-specific entries (plugin-engine accounts,
 * pi-* homes, antigravity OAuth, `.xdt-server`) are dropped, and xacpx's
 * own credential-bearing surfaces are added (`~/.xacpx/config.json`,
 * `~/.xacpx/acp-sessions/` native session records). Paths are matched as
 * strings only — this module performs no IO and never reads file contents.
 */

export const DOTENV_CREDENTIAL_PATH_PATTERN_SPEC = {
  source: String.raw`(?:^|[\\/])\.env(?:\.[^\\/]+)?$`,
  flags: "i",
} as const;

export const SENSITIVE_CREDENTIAL_PATH_PATTERN_SPECS = [
  {
    source: String.raw`(?:^|[\\/\s'"~])\.(?:ssh|aws|gnupg|kube|docker|azure|claude|codex)\b`,
    flags: "i",
  },
  {
    source: String.raw`(?:^|[\\/\s'"~])\.(?:netrc|npmrc|pgpass|pypirc|git-credentials)\b`,
    flags: "i",
  },
  DOTENV_CREDENTIAL_PATH_PATTERN_SPEC,
  { source: String.raw`[\\/]\.cargo[\\/]credentials(?:\.toml)?\b`, flags: "i" },
  {
    source: String.raw`[\\/]\.m2[\\/]settings(?:-security)?\.xml\b`,
    flags: "i",
  },
  { source: String.raw`\bapplication_default_credentials\b`, flags: "i" },
  { source: String.raw`\bcredentials\.json\b`, flags: "i" },
  {
    source: String.raw`[\\/](?:codex|claude|gcloud|containers)[\\/]auth\.json\b`,
    flags: "i",
  },
  {
    source: String.raw`[\\/]\.config[\\/](?:gh|hub|glab|op|gcloud)\b`,
    flags: "i",
  },
  { source: String.raw`/proc/[^\s]*/environ\b`, flags: "i" },
  {
    source: String.raw`\bid_rsa\b|\bid_ed25519\b|\bid_ecdsa\b|\bid_dsa\b|\.pem\b|\.p12\b|\.pfx\b|\.key\b`,
    flags: "i",
  },
  // xacpx-localized credential surfaces: daemon config (holds channel and
  // relay secrets), native ACP session records (conversation history), the
  // core SQLite store (kernel_settings holds auto-review API keys), and
  // per-plugin SQLite under plugin-data/.
  {
    source: String.raw`(?:^|[\\/])\.xacpx[\\/]config\.json\b`,
    flags: "i",
  },
  {
    source: String.raw`(?:^|[\\/])\.xacpx[\\/]acp-sessions(?:[\\/]|$)`,
    flags: "i",
  },
  {
    source: String.raw`(?:^|[\\/])\.xacpx[\\/]xacpx\.sqlite(?:-wal|-shm)?\b`,
    flags: "i",
  },
  {
    source: String.raw`(?:^|[\\/])\.xacpx[\\/]plugin-data(?:[\\/]|$)`,
    flags: "i",
  },
] as const;

export const REVIEW_SENSITIVE_CREDENTIAL_PATH_PATTERN_SPECS = [
  ...SENSITIVE_CREDENTIAL_PATH_PATTERN_SPECS,
  { source: String.raw`(?:^|[\\/])\.git(?:[\\/]|$)`, flags: "i" },
  { source: String.raw`(?:^|[\\/])node_modules(?:[\\/]|$)`, flags: "i" },
  { source: String.raw`(?:^|[\\/])\.vite(?:[\\/]|$)`, flags: "i" },
] as const;

export const SENSITIVE_CREDENTIAL_GLOB_PATTERNS = [
  "**/.env",
  "**/.env.*",
  "**/.ssh/**",
  "**/.aws/**",
  "**/.gnupg/**",
  "**/.kube/**",
  "**/.docker/**",
  "**/.azure/**",
  "**/.claude/**",
  "**/.codex/**",
  "**/.netrc",
  "**/.npmrc",
  "**/.pgpass",
  "**/.pypirc",
  "**/.git-credentials",
  "**/.cargo/credentials",
  "**/.cargo/credentials.toml",
  "**/.m2/settings.xml",
  "**/.m2/settings-security.xml",
  "**/application_default_credentials*",
  "**/credentials.json",
  "**/codex/auth.json",
  "**/claude/auth.json",
  "**/gcloud/auth.json",
  "**/containers/auth.json",
  "**/.config/gh/**",
  "**/.config/hub/**",
  "**/.config/glab/**",
  "**/.config/op/**",
  "**/.config/gcloud/**",
  "**/environ",
  "**/*.pem",
  "**/*.p12",
  "**/*.pfx",
  "**/*.key",
  "**/id_rsa",
  "**/id_ed25519",
  "**/id_ecdsa",
  "**/id_dsa",
  "**/.xacpx/config.json",
  "**/.xacpx/acp-sessions",
  "**/.xacpx/acp-sessions/**",
  "**/.xacpx/xacpx.sqlite",
  "**/.xacpx/xacpx.sqlite-*",
  "**/.xacpx/plugin-data/**",
] as const;

export const REVIEW_SENSITIVE_CREDENTIAL_GLOB_PATTERNS = [
  ...SENSITIVE_CREDENTIAL_GLOB_PATTERNS,
  "**/auth.json",
  "**/.git",
  "**/.git/**",
  "**/node_modules",
  "**/node_modules/**",
  "**/.vite/**",
] as const;

const DOTENV_CREDENTIAL_PATH_PATTERN = new RegExp(
  DOTENV_CREDENTIAL_PATH_PATTERN_SPEC.source,
  DOTENV_CREDENTIAL_PATH_PATTERN_SPEC.flags,
);

export function isDotenvCredentialPath(target: string): boolean {
  return (
    typeof target === "string" &&
    (DOTENV_CREDENTIAL_PATH_PATTERN.test(target) || DOTENV_CREDENTIAL_PATH_PATTERN.test(normalizeSeparators(target)))
  );
}

export const SENSITIVE_CREDENTIAL_PATH_PATTERNS: readonly RegExp[] =
  SENSITIVE_CREDENTIAL_PATH_PATTERN_SPECS.map(({ source, flags }) => new RegExp(source, flags));

/** Windows separators fold to `/` before matching so `C:\\Users\\a\\.ssh\\id_rsa` hits the same table as its POSIX spelling. */
function normalizeSeparators(target: string): string {
  return target.split(String.fromCharCode(92)).join("/");
}

export function isSensitiveCredentialPath(target: string): boolean {
  return (
    typeof target === "string" &&
    SENSITIVE_CREDENTIAL_PATH_PATTERNS.some((pattern) => pattern.test(target) || pattern.test(normalizeSeparators(target)))
  );
}

const REVIEW_SENSITIVE_CREDENTIAL_PATH_PATTERNS: readonly RegExp[] =
  REVIEW_SENSITIVE_CREDENTIAL_PATH_PATTERN_SPECS.map(({ source, flags }) => new RegExp(source, flags));

export function isReviewSensitiveCredentialPath(target: string): boolean {
  return (
    typeof target === "string" &&
    REVIEW_SENSITIVE_CREDENTIAL_PATH_PATTERNS.some(
      (pattern) => pattern.test(target) || pattern.test(normalizeSeparators(target)),
    )
  );
}

export function isReviewSensitiveCredentialSelector(selector: string): boolean {
  if (typeof selector !== "string") return false;
  const candidates = [selector, ...selector.split(/[{},|]/)];
  return candidates.some((candidate) => {
    if (isReviewSensitiveCredentialPath(candidate)) return true;
    const literalized = candidate.replace(/[*?[\]{}()!+@]/g, "");
    return literalized !== candidate && isReviewSensitiveCredentialPath(literalized);
  });
}
