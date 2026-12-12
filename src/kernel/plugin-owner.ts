import type { Context } from "cordis";

/**
 * The plugin host's record of which plugin an activation belongs to.
 *
 * The host issues one opaque token per activation and keeps the token → id
 * mapping private to this module. A reader therefore never trusts anything
 * about a token's shape or fields: the value on a context must be the very
 * object the host handed out, looked up by identity. Commands registered
 * below a token are attributed to that plugin; the kernel's own built-ins sit
 * below no token and report no source.
 *
 * This is attribution, not isolation. Plugins run in the same process and are
 * trusted code: nothing here constrains what a plugin can do to the host, and
 * it cannot be the basis for a security claim.
 */
const ACTIVATION = Symbol("xacpx.pluginActivation");

const issued = new WeakMap<object, string>();

/** Property bag the host merges into a plugin's own scoped context. */
export function activationScope(pluginId: string): Record<symbol, object> {
  const token = Object.freeze({});
  issued.set(token, pluginId);
  return { [ACTIVATION]: token };
}

/** The plugin whose activation the host recorded for this context, if any. */
export function pluginIdOfContext(context: Context | undefined): string | undefined {
  if (!context) return undefined;
  const token = (context as unknown as Record<symbol, unknown>)[ACTIVATION];
  return typeof token === "object" && token !== null ? issued.get(token) : undefined;
}
