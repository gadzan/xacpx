import { nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch, inject } from "vue";
import { routerKey, type Router } from "vue-router";

/**
 * Mobile back navigation. The browser history stack IS the layer stack: the top bar's
 * ←, the iOS Safari left-edge swipe and the Android back key all pop one entry.
 * Closing a layer from the UI (X, mask, Escape, picking a sheet item) calls
 * navigateBack(), which closes the top and then moves the history cursor. A system
 * Back closes the top from the popstate. History cleanup our own stack performs
 * updates the cursor only and never runs a close callback.
 *
 * Only below lg. On desktop a pane switch is not navigation and dialogs are closed
 * with Escape, so no entry is ever created there.
 *
 * Every entry we write keeps vue-router's own state fields (`back` / `current` /
 * `forward` / `position`) and adds `xacpx = { layer, id, depth }`. `depth` is the
 * 1-based position among our own entries: the pane entry is 1, so a pane entry at
 * depth >= 1 means our home entry sits below it.
 */

export type BackLayerKind = "pane" | "full" | "modal";

export interface BackLayer {
  kind: BackLayerKind;
  /** Recorded on the entry as `history.state.xacpx.id`. */
  id: string;
  /** Close the layer. Idempotent: the popstate handler calls it after the UI may
   *  already have closed itself. Return false when confirmation or release kept
   *  the layer open; a Promise lets the history stack wait for that outcome. */
  close: () => void | boolean | Promise<void | boolean>;
  /** Rendered only below lg. Crossing to ≥lg closes the layer instead of leaving it
   *  mounted and invisible, still holding the Escape stack and the focus trap. */
  mobileOnly?: boolean;
}

/** The state-derived layers, provided by the dashboard (the only surface that has
 *  a pane and full-screen layers). */
export interface BackSources {
  /** The conversation pane (session / bot / group), or null on the home list. */
  pane: () => BackLayer | null;
  /** Full-screen layers, bottom-up. */
  full: () => BackLayer[];
}

interface BackTag {
  layer: BackLayerKind;
  id: string;
  depth: number;
}

/** The Tailwind `lg` boundary as JS (matches useIsMobile in use-dropdown). */
const DESKTOP_QUERY = "(min-width: 1024px)";
/** A cancelled iOS swipe never produces a popstate: release the in-flight flag so a
 *  later ← is not dead. */
const BACK_SETTLE_MS = 1500;

/** Every open modal in mount order. Shared with useModalA11y: the Escape stack and
 *  the modal half of this stack are the same stack, both "top-most layer acts". */
export const modalLayers = shallowRef<BackLayer[]>([]);
/** Ref-counted body scroll lock, owned by the same layer stack that owns Escape
 *  and ←. Every modal overlay (DialogShell, MobileSheet via useModalA11y, the
 *  CommandPalette) takes one unit while mounted; the page behind only scrolls
 *  again once the last layer releases. Nested layers therefore never unlock
 *  early, and a sheet scrolling internally (overscroll-contain) is unaffected. */
let scrollLockCount = 0;
let prevBodyOverflow = "";

/** Take one unit of the body scroll lock. Pair with one `unlockBodyScroll`. */
export function lockBodyScroll(): void {
  if (typeof document === "undefined") return;
  if (scrollLockCount === 0) {
    prevBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
  }
  scrollLockCount++;
}

/** Release one unit; restores the previous overflow at zero. */
export function unlockBodyScroll(): void {
  if (typeof document === "undefined" || scrollLockCount <= 0) return;
  scrollLockCount--;
  if (scrollLockCount === 0) document.body.style.overflow = prevBodyOverflow;
}

/** True while a programmatic back waits for its popstate. ← is disabled so a double
 *  tap cannot skip two layers and leave the site. */
export const backInFlight = ref(false);

let sources: BackSources | null = null;
/** The layers that own the entries we wrote, bottom-up. */
let entryStack: BackLayer[] = [];
let desktop = false;
let desktopMql: MediaQueryList | null = null;
/** Set once a history write was provably ignored (Chrome's history-manipulation
 *  intervention): stop adding entries and close layers in place instead. */
let degraded = false;
let settleTimer: ReturnType<typeof setTimeout> | null = null;
let syncQueued = false;
let router: Router | undefined;
let writing = false;
/** Set while our own history traversal is in flight. Its popstate updates the
 *  cursor but must never run close(): sync already knows the live stack. */
let pendingProgrammaticPop: { targetDepth: number } | null = null;

function readTag(): BackTag | null {
  const tag = (window.history.state as { xacpx?: BackTag } | null)?.xacpx;
  return tag && typeof tag.layer === "string" && typeof tag.depth === "number" ? tag : null;
}

function historyDepth(): number {
  return readTag()?.depth ?? 0;
}

/** The live URL with only explicitly consumed query keys removed. Every history
 *  write keeps the rest of the query and the hash intact. */
function currentLocation(consume: readonly string[] = []): { path: string; query: Record<string, string | string[]>; hash: string } {
  const href = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  const resolved = router?.resolve(href);
  const query: Record<string, string | string[]> = {};
  for (const [key, value] of Object.entries(resolved?.query ?? {})) {
    if (Array.isArray(value)) query[key] = value.map((entry) => entry ?? "");
    else query[key] = value ?? "";
  }
  for (const key of consume) delete query[key];
  return {
    path: resolved?.path ?? window.location.pathname,
    query,
    hash: resolved?.hash ?? window.location.hash,
  };
}

/** Write our tag with the router (vue-router merges its own state fields). The result
 *  reads back the entry, so a browser that ignored the write fails the check. */
async function writeEntry(replace: boolean, tag: BackTag | null): Promise<boolean> {
  if (!router) return false;
  const location = currentLocation();
  await router[replace ? "replace" : "push"]({ ...location, force: true, state: { xacpx: tag ? { ...tag } : null } });
  const after = readTag();
  if (tag) return !!after && after.layer === tag.layer && after.depth === tag.depth;
  return after === null;
}

function liveLayers(): BackLayer[] {
  const out: BackLayer[] = [];
  if (!sources) {
    out.push(...modalLayers.value);
    return out;
  }
  const pane = sources.pane();
  if (pane) out.push(pane);
  out.push(...sources.full(), ...modalLayers.value);
  return out;
}

/** Mark a programmatic traversal as in flight. A cancelled iOS swipe never produces a
 *  popstate, so a timer releases the flag and ← stays usable. */
function beginTraversal(): void {
  if (settleTimer) clearTimeout(settleTimer);
  backInFlight.value = true;
  settleTimer = setTimeout(() => {
    settleTimer = null;
    pendingProgrammaticPop = null;
    backInFlight.value = false;
    scheduleSync();
  }, BACK_SETTLE_MS);
}

function backToDepth(targetDepth: number): void {
  if (backInFlight.value) return;
  const from = historyDepth();
  if (from <= 0) return;
  const target = Math.max(0, Math.min(targetDepth, from - 1));
  pendingProgrammaticPop = { targetDepth: target };
  beginTraversal();
  window.history.go(target - from);
}

function isThenable(value: unknown): value is Promise<unknown> {
  return Boolean(value && typeof (value as Promise<unknown>).then === "function");
}

function sameLayer(left: BackLayer, right: BackLayer): boolean {
  return left.kind === right.kind && left.id === right.id;
}

function matchesTag(layer: BackLayer, tag: BackTag): boolean {
  return layer.kind === tag.layer && layer.id === tag.id;
}

function onPopState(): void {
  if (settleTimer) {
    clearTimeout(settleTimer);
    settleTimer = null;
  }
  backInFlight.value = false;
  const pending = pendingProgrammaticPop;
  pendingProgrammaticPop = null;
  if (pending) {
    // Our own traversal (a lower layer closed, or navigateBack already closed the
    // top): drop only the entries above the cursor. No close callback belongs to
    // this pop; sync rebuilds the history suffix from the live stack.
    entryStack = entryStack.slice(0, Math.min(pending.targetDepth, historyDepth(), entryStack.length));
    scheduleSync();
    return;
  }
  const tag = readTag();
  const depth = tag?.depth ?? 0;
  const target = tag ? liveLayers().find((layer) => matchesTag(layer, tag)) : undefined;
  const stacked = depth > 0 ? entryStack[depth - 1] : undefined;
  if (tag && (!target || !stacked || !matchesTag(stacked, tag))) {
    // The entry we landed on belonged to a layer that was removed from the middle
    // of the stack. Never run close() for a still-live layer above it: just drop
    // the stale suffix and let sync rebuild the entries from the live stack.
    entryStack = entryStack.slice(0, Math.max(0, depth - 1));
  } else {
    // A real system Back popped these entries. Their close() may already have run
    // (the UI closed first), which is why every close is idempotent.
    const closing: Array<void | boolean | Promise<void | boolean>> = [];
    while (entryStack.length > depth) closing.push(entryStack.pop()!.close());
    if (closing.some(isThenable)) {
      void Promise.all(closing).then(() => scheduleSync());
      return;
    }
  }
  scheduleSync();
}

/** Reconcile history with the live layer stack. Runs after the flush so mount and
 *  unmount hooks have settled and the modal stack is current. */
async function sync(): Promise<void> {
  // A traversal is in flight: the history we would read is about to change. The
  // popstate (or the settle timer) reschedules us once it lands.
  if (!sources || writing || backInFlight.value) return;
  const desired = desktop ? [] : liveLayers();
  const depth = historyDepth();
  const top = desired[desired.length - 1];
  const tag = readTag();
  // Desktop owns no entries. Stale ones (a reload after the viewport grew, say) are
  // reclaimed in a single traversal that closes nothing.
  if (desktop && depth > 0) {
    reclaimEntries();
    return;
  }
  if (
    desired.length === depth
    && entryStack.length === desired.length
    && (!top || (!!tag && tag.layer === top.kind && tag.id === top.id))
  ) {
    return;
  }
  if (desired.length < depth) {
    // A layer closed on its own. Pop back to the first entry that still matches
    // the live stack, then let sync push the remaining suffix. A removed middle
    // layer must not make a still-live layer above it look like a closed top.
    let divergence = 0;
    while (divergence < desired.length && entryStack[divergence] && sameLayer(entryStack[divergence]!, desired[divergence]!)) {
      divergence += 1;
    }
    backToDepth(divergence);
    return;
  }
  if (desired.length > depth) {
    if (degraded) {
      entryStack = desired.slice(0, depth);
      return;
    }
    writing = true;
    try {
      for (let i = depth; i < desired.length; i++) {
        const layer = desired[i]!;
        if (!await writeEntry(false, { layer: layer.kind, id: layer.id, depth: i + 1 })) {
          failWrites();
          return;
        }
        entryStack = desired.slice(0, i + 1);
      }
    } finally {
      writing = false;
      scheduleSync();
    }
    return;
  }
  // Same depth, different top: reuse the entry (switching target, sheet → dialog).
  if (top && tag && (tag.layer !== top.kind || tag.id !== top.id)) {
    if (degraded) {
      entryStack = desired;
      return;
    }
    writing = true;
    try {
      if (await writeEntry(true, { layer: top.kind, id: top.id, depth: desired.length })) entryStack = desired;
      else failWrites();
    } finally {
      writing = false;
      scheduleSync();
    }
    return;
  }
  entryStack = desired;
}

function failWrites(): void {
  degraded = true;
  entryStack = [];
}

/** Drop all stack state. Called when the dashboard unmounts (route change) so the next
 *  mount starts from a clean stack. */
function resetStack(): void {
  entryStack = [];
  pendingProgrammaticPop = null;
  degraded = false;
  backInFlight.value = false;
  if (settleTimer) {
    clearTimeout(settleTimer);
    settleTimer = null;
  }
}

function scheduleSync(): void {
  if (syncQueued) return;
  syncQueued = true;
  void nextTick(() => {
    syncQueued = false;
    sync();
  });
}

/** Pop our whole entry stack in one traversal, closing nothing. Used when the object
 *  being viewed disappears and the caller has already reset the layers. */
function reclaimEntries(): void {
  // One traversal at a time; the popstate's sync reclaims whatever is left.
  if (backInFlight.value) return;
  const n = historyDepth();
  entryStack = [];
  if (n <= 0) return;
  backToDepth(0);
}

function onBreakpoint(): void {
  const next = desktopMql?.matches ?? false;
  if (next === desktop) return;
  desktop = next;
  if (!next) {
    scheduleSync();
    return;
  }
  for (const layer of liveLayers()) if (layer.mobileOnly) layer.close();
  reclaimEntries();
}

/** Cold start straight into a pane (notification deep link, new tab, PWA restore):
 *  claim the current entry as our home entry so the pane entry pushed on top of it
 *  makes ← and the Android back key return home instead of leaving the site. */
export async function adoptHomeEntry(consume: readonly string[] = []): Promise<void> {
  if (readTag() || !router) return;
  await router.replace({ ...currentLocation(consume), force: true, state: { xacpx: null } });
}

/** Register a modal layer. Returns the remover; pair it with the overlay's lifetime. */
export function pushModal(layer: Omit<BackLayer, "kind">): () => void {
  const entry: BackLayer = { kind: "modal", ...layer };
  modalLayers.value = [...modalLayers.value, entry];
  scheduleSync();
  return () => {
    modalLayers.value = modalLayers.value.filter((l) => l !== entry);
    scheduleSync();
  };
}

/**
 * The one back entry point: the top bar's ← and every overlay's close affordance.
 * Closes the top layer, then moves the history cursor; that programmatic popstate
 * never runs another close callback. With no entry of ours to pop (a cold start whose
 * entries the browser skipped), the top layer is still closed in place — never leave
 * the site.
 */
export function navigateBack(): void {
  if (backInFlight.value) return;
  const live = liveLayers();
  const top = live[live.length - 1];
  const stackTop = entryStack[entryStack.length - 1];
  const aligned = !!stackTop && !!top && stackTop.kind === top.kind && stackTop.id === top.id;
  const traverse = entryStack.length > live.length || (entryStack.length === live.length && aligned);
  const finish = (closed: boolean): void => {
    if (!closed) {
      scheduleSync();
      return;
    }
    if (traverse) {
      // The history traversal only moves the cursor and must not run any close
      // callback when its popstate lands.
      backToDepth(historyDepth() - 1);
      return;
    }
    if (top?.kind === "pane") void router?.replace({ ...currentLocation(), force: true, state: { xacpx: null } });
  };
  const result = top?.close();
  if (isThenable(result)) {
    void Promise.resolve(result).then((value) => finish(value !== false));
    return;
  }
  finish(result !== false);
}

/** Collapse our entries and go home without leaving a dead entry behind. Used when
 *  the viewed session/bot/group is deleted elsewhere. */
export function goHomeReclaiming(): void {
  for (const layer of liveLayers()) layer.close();
  reclaimEntries();
}

export function useMobileBack(next: BackSources): void {
  router = inject(routerKey, undefined);
  sources = next;
  let stops: Array<() => void> = [];
  onMounted(() => {
    window.addEventListener("popstate", onPopState);
    desktopMql = typeof window.matchMedia === "function" ? window.matchMedia(DESKTOP_QUERY) : null;
    desktop = desktopMql ? desktopMql.matches : typeof window !== "undefined" && window.innerWidth >= 1024;
    desktopMql?.addEventListener("change", onBreakpoint);
    stops = [
      watch(next.pane, scheduleSync, { flush: "post" }),
      watch(next.full, scheduleSync, { flush: "post" }),
      watch(modalLayers, scheduleSync, { flush: "post" }),
    ];
    scheduleSync();
  });
  onBeforeUnmount(() => {
    window.removeEventListener("popstate", onPopState);
    desktopMql?.removeEventListener("change", onBreakpoint);
    for (const stop of stops) stop();
    sources = null;
    stops = [];
    resetStack();
  });
}
