/**
 * Accept only an absolute path on this origin. Vue Router treats a leading `//`
 * as a protocol-relative URL, so a login redirect that allowed it would become
 * an open redirect to another site.
 */
export function safeInternalRedirect(value: unknown, fallback = "/"): string {
  const raw = Array.isArray(value) ? value[0] : value;
  return typeof raw === "string"
    && raw.startsWith("/")
    && !raw.startsWith("//")
    && !raw.includes("\\")
    && !/[\u0000-\u001f\u007f]/.test(raw)
    ? raw
    : fallback;
}
