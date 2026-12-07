import { ref } from "vue";

// A `registerType: "prompt"` service worker prepares an update without
// taking over the open tab. These checks force discovery on an interval and when
// the tab becomes visible again; `registerPwa` only records that an update is
// ready, and the current page keeps running until the user reloads it.

/** Minimal shape we need from a ServiceWorkerRegistration — keeps this testable. */
export interface UpdatableRegistration {
  update: () => unknown;
}

export const PWA_UPDATE_READY_EVENT = "xacpx:pwa-update-ready";
export const pwaUpdateReady = ref(false);

export type PwaUpdateWorker = (reloadPage?: boolean) => void | Promise<void>;

let updateSW: PwaUpdateWorker | undefined;
let applyingUpdate = false;

export interface PwaUpdateTarget {
  document: { documentElement: { dataset: Record<string, string | undefined> } };
  location?: { reload(): void };
  dispatchEvent(event: Event): boolean;
}

export interface PwaSwRegisterOptions {
  immediate: boolean;
  onNeedRefresh: () => void;
  /** Called when the worker takes control; reloads only after an explicit user action. */
  onNeedReload: () => void;
  onRegisteredSW: (swUrl: string, registration: UpdatableRegistration | undefined) => void;
}

export interface RegisterPwaOptions {
  /** Test seam / host window. Defaults to the browser window when present. */
  target?: PwaUpdateTarget;
  /** Test seam; defaults to the periodic/visibility update checks. */
  schedule?: typeof schedulePwaUpdateChecks;
}

/**
 * Register the service worker without ever reloading the current document on its
 * own. The generated prompt-mode registrar falls back to `location.reload()` when
 * a worker takes control unless `onNeedReload` is supplied; that callback only
 * reloads after `applyPwaUpdate()` was called by an explicit user action.
 */
export function registerPwa(
  registerSW: (options: PwaSwRegisterOptions) => unknown,
  opts: RegisterPwaOptions = {},
): PwaUpdateWorker | undefined {
  pwaUpdateReady.value = false;
  updateSW = undefined;
  applyingUpdate = false;
  const target = () => opts.target ?? (typeof window !== "undefined" ? window : undefined);
  const markUpdateReady = () => {
    pwaUpdateReady.value = true;
    const current = target();
    if (!current) return;
    current.document.documentElement.dataset.pwaUpdateReady = "true";
    current.dispatchEvent(new Event(PWA_UPDATE_READY_EVENT));
  };
  const onNeedReload = () => {
    if (!applyingUpdate) {
      markUpdateReady();
      return;
    }
    applyingUpdate = false;
    target()?.location?.reload();
  };

  const registered = registerSW({
    immediate: true,
    onNeedRefresh: markUpdateReady,
    onNeedReload,
    onRegisteredSW(_swUrl, registration) {
      if (registration) (opts.schedule ?? schedulePwaUpdateChecks)(registration);
    },
  });
  updateSW = typeof registered === "function" ? registered as PwaUpdateWorker : undefined;
  return updateSW;
}

/** Apply a waiting worker only after the user explicitly asks to refresh. */
export async function applyPwaUpdate(): Promise<void> {
  if (!pwaUpdateReady.value || !updateSW) return;
  applyingUpdate = true;
  try {
    await updateSW(true);
  } catch (error) {
    applyingUpdate = false;
    throw error;
  }
}

/** Minimal slice of `document` we use — narrow so a fake is assignable in tests
 *  while the real `document` (a superset) still satisfies it. */
export interface VisibilityDoc {
  visibilityState: DocumentVisibilityState;
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
}

export interface SchedulePwaUpdateOptions {
  /** Poll interval in ms (default 60s). */
  intervalMs?: number;
  /** Injected for tests; defaults to the global document. */
  doc?: VisibilityDoc;
  /** Injected for tests; defaults to global setInterval/clearInterval. */
  setIntervalFn?: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
  clearIntervalFn?: (handle: ReturnType<typeof setInterval>) => void;
}

/**
 * Periodically ask the service worker registration to check for a new worker, and
 * also check the moment the tab regains visibility. Returns a teardown function that
 * stops the timer and removes the listener. No-ops (returns a no-op teardown) when no
 * registration is available, e.g. in browsers without service-worker support.
 */
export function schedulePwaUpdateChecks(
  registration: UpdatableRegistration | undefined,
  opts: SchedulePwaUpdateOptions = {},
): () => void {
  if (!registration) return () => {};

  const intervalMs = opts.intervalMs ?? 60_000;
  const doc = opts.doc ?? (typeof document !== "undefined" ? document : undefined);
  const setIntervalFn = opts.setIntervalFn ?? ((fn, ms) => setInterval(fn, ms));
  const clearIntervalFn = opts.clearIntervalFn ?? ((h) => clearInterval(h));

  const check = () => {
    // update() rejects (e.g. offline) far more often than it throws; swallow both so
    // a failed poll never bubbles into an unhandled rejection.
    try {
      void Promise.resolve(registration.update()).catch(() => {});
    } catch {
      /* ignore */
    }
  };

  const timer = setIntervalFn(check, intervalMs);

  // The visibility listener is only attached when a document exists, so `doc` is
  // always defined inside the handler.
  if (!doc) return () => clearIntervalFn(timer);
  const visibleDoc = doc;
  const onVisible = () => {
    if (visibleDoc.visibilityState === "visible") check();
  };
  visibleDoc.addEventListener("visibilitychange", onVisible);

  return () => {
    clearIntervalFn(timer);
    visibleDoc.removeEventListener("visibilitychange", onVisible);
  };
}
