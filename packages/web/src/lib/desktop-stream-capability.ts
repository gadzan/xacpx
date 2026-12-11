import {
  desktopEntryDecision,
  desktopEntryDecisionFromError,
  type DesktopEntryDecision,
} from "./desktop-entry";
import type { DesktopStreamStatus } from "./desktop-stream";

/**
 * Shared "can this instance show a desktop, and how" probe used by both the
 * desktop menu (`WorkbenchShell`) and the mobile details sheet
 * (`MobileSessionDetailsSheet`, via `ThreadPane`).
 *
 * The cache is per instance for the session, so the two surfaces never disagree
 * within one visit; concurrent probes share one in-flight answer. A fresh probe
 * happens after `forgetDesktopEntry` (a retry) or a test reset.
 */

type Rpc = (name: string, input: unknown) => Promise<unknown>;

const cache = new Map<string, DesktopEntryDecision>();
const inFlight = new Map<string, Promise<DesktopEntryDecision>>();

export function resetDesktopEntryCache(): void {
  cache.clear();
  inFlight.clear();
}

export function forgetDesktopEntry(instanceId: string): void {
  cache.delete(instanceId);
}

function errorCode(error: unknown): string {
  if (error && typeof error === "object") {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && code.trim()) return code;
  }
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return (/^\s*([a-z][a-z0-9_.-]*)\s*:/.exec(message)?.[1] ?? "").toLowerCase();
}

export async function loadDesktopEntry(
  rpc: Rpc,
  instanceId: string,
): Promise<DesktopEntryDecision> {
  const cached = cache.get(instanceId);
  if (cached) return cached;
  const pending = inFlight.get(instanceId);
  if (pending) return pending;
  const work = (async (): Promise<DesktopEntryDecision> => {
    try {
      const status = await rpc("plugin.desktop_stream.status", { instanceId }) as DesktopStreamStatus | undefined;
      if (!status || typeof status !== "object") {
        return { mode: "none", unknown: true, reason: "invalid desktop stream status" };
      }
      return desktopEntryDecision({
        available: status.available === true,
        captureSupported: status.capture?.supported,
        captureReason: status.capture?.reason,
        encoderPresent: status.encoder?.present,
        encoderError: status.encoder?.error,
      });
    } catch (error) {
      return desktopEntryDecisionFromError(errorCode(error));
    }
  })();
  inFlight.set(instanceId, work);
  const decision = await work;
  inFlight.delete(instanceId);
  cache.set(instanceId, decision);
  return decision;
}

/** True when the entry should be offered at all (stream or legacy). */
export function desktopEntryVisible(decision: DesktopEntryDecision | null | undefined): boolean {
  return Boolean(decision) && decision!.mode !== "none";
}
