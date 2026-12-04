/** Deterministic FNV-1a 32-bit hash rendered as eight lowercase hex chars. */
export function stableHash8(input: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/** True when the input contains at least one Unicode letter or digit. */
export function hasWorkspaceNameChars(input: string): boolean {
  return /[\p{L}\p{N}]/u.test(input);
}

/** Opaque `<fallback>-<8 hex>` name for inputs without a usable ASCII slug. */
export function workspaceNameFallback(input: string, fallback = "workspace"): string {
  const prefix = fallback.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "workspace";
  return `${prefix}-${stableHash8(input.trim())}`;
}
