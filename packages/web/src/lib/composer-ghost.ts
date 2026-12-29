import { ref, type Ref } from "vue";

/**
 * Zero-privilege composer ghost suggestions (PRED-001 §4.2 / PRED-008).
 *
 * A registration is only data + callbacks: the host owns the ghost text,
 * the DOM, the timers and the request sequencing, so built-in and
 * third-party providers look and behave identically and unregistering a
 * plugin cannot leave a stray suggestion, timer or listener behind.
 * Plugins return plain text (or a retryable miss); they never receive a
 * DOM element or a render function.
 */
export interface GhostSuggestionContext {
  instanceId?: string;
  threadId?: string;
  kind?: string;
  agent?: string;
  workspaceId?: string;
  executionInstanceId?: string;
  revision: number;
  clearEpoch: number;
  resurfaceSeq: number;
  /** True when the host only asks for an already-cached suggestion. */
  cacheOnly?: boolean;
}

export type GhostSuggestionResult =
  | string
  | { prediction: string | null; retryable?: boolean }
  | null;

export interface GhostSuggestionRegistration {
  /** Stable identity. A higher-priority registration wins; ties keep the earlier one. */
  id: string;
  priority?: number;
  when?: (ctx: GhostSuggestionContext) => boolean;
  suggest: (ctx: GhostSuggestionContext) => Promise<GhostSuggestionResult>;
  /** The user dismissed this suggestion (Esc / close / swipe). */
  onDismiss?: (ctx: GhostSuggestionContext) => void;
  /** The in-flight generation was cancelled (Stop). */
  onCancel?: (ctx: GhostSuggestionContext) => void;
}

export interface GhostSuggestionEntry extends GhostSuggestionRegistration {
  pluginId: string;
  order: number;
}

/** Turn-completion settle before a live (paid) suggestion request. */
export const GHOST_COMPLETION_SETTLE_MS = 500;
/** Bounded cache-retry backoff for retryable misses (same revision, never a new paid call). */
export const GHOST_RETRY_DELAYS_MS = [1_000, 2_000, 4_000] as const;

/**
 * Reactive registry mirroring `QuickActionRegistry`: same owner + same id
 * replaces, unregister is idempotent and bumps `revision` so the host can
 * drop the visible suggestion and any in-flight response in the same tick.
 */
export class ComposerGhostRegistry {
  readonly revision = ref(0);
  private entries: GhostSuggestionEntry[] = [];
  private nextOrder = 0;

  register(ownerId: string, registration: GhostSuggestionRegistration, priority = 0): () => void {
    if (!ownerId || !registration?.id || typeof registration.suggest !== "function") {
      return () => {};
    }
    this.entries = this.entries.filter((entry) => !(entry.pluginId === ownerId && entry.id === registration.id));
    const entry: GhostSuggestionEntry = {
      ...registration,
      pluginId: ownerId,
      priority: registration.priority ?? priority,
      order: ++this.nextOrder,
    };
    this.entries = [...this.entries, entry];
    this.revision.value += 1;
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      this.entries = this.entries.filter((candidate) => candidate !== entry);
      this.revision.value += 1;
    };
  }

  /** Every visible provider, best first. Empty means no ghost at all. */
  providers(ctx: GhostSuggestionContext): GhostSuggestionEntry[] {
    return this.entries
      .filter((entry) => this.visible(entry, ctx))
      .sort((left, right) => this.precedence(left, right) || left.order - right.order);
  }

  /** The one winning provider for this context, if any. */
  winner(ctx: GhostSuggestionContext): GhostSuggestionEntry | null {
    return this.providers(ctx)[0] ?? null;
  }

  private precedence(candidate: GhostSuggestionEntry, current: GhostSuggestionEntry): number {
    const priority = (candidate.priority ?? 0) - (current.priority ?? 0);
    if (priority !== 0) return -priority;
    return candidate.order - current.order;
  }

  private visible(entry: GhostSuggestionEntry, ctx: GhostSuggestionContext): boolean {
    if (!entry.when) return true;
    try {
      return entry.when(ctx) === true;
    } catch (error) {
      console.warn(`ghost suggestion ${entry.pluginId}/${entry.id} predicate failed`, error);
      return false;
    }
  }
}

function contextKey(ctx: GhostSuggestionContext): string {
  return `${ctx.instanceId ?? ""}\u0000${ctx.threadId ?? ""}\u0000${ctx.revision}\u0000${ctx.clearEpoch}\u0000${ctx.resurfaceSeq}`;
}

/**
 * The host-side ghost state machine for one composer surface.
 *
 * Fencing is triple: a response is applied only when its request `seq`,
 * the registry `revision` and the context key all still match, so a late
 * answer after a thread switch, a hot-disable or a newer completion can
 * never paint over the current suggestion. A consumed or dismissed
 * `(thread, revision, clearEpoch)` is spent forever: clearing the draft
 * or switching away and back never resurrects it.
 */
export class ComposerGhostController {
  readonly candidate: Ref<string | null> = ref(null);
  private readonly spent = new Set<string>();
  private seq = 0;
  private candidateKey: string | null = null;
  private settleTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryCount = 0;
  private disposed = false;

  constructor(
    private readonly registry: ComposerGhostRegistry,
    private readonly getContext: () => GhostSuggestionContext | null,
    private readonly eligible: () => boolean = () => true,
  ) {}

  /** Ask the winner for a suggestion. `cacheOnly` never pays for generation. */
  async fetch(options: { cacheOnly: boolean }): Promise<string | null> {
    if (this.disposed) return null;
    const ctx = this.getContext();
    if (!ctx) return null;
    const key = contextKey(ctx);
    if (this.spent.has(key)) {
      this.candidate.value = null;
      this.candidateKey = null;
      return null;
    }
    if (!this.eligible()) return null;
    const winner = this.registry.winner({ ...ctx, cacheOnly: options.cacheOnly });
    if (!winner) {
      this.candidate.value = null;
      this.candidateKey = null;
      return null;
    }
    const mySeq = ++this.seq;
    const registryRevision = this.registry.revision.value;
    let result: GhostSuggestionResult;
    try {
      result = await winner.suggest({ ...ctx, cacheOnly: options.cacheOnly });
    } catch {
      if (this.isStale(mySeq, registryRevision, key)) return null;
      this.candidate.value = null;
      this.candidateKey = null;
      return null;
    }
    if (this.isStale(mySeq, registryRevision, key)) return null;
    const text = typeof result === "string" ? result : result?.prediction ?? null;
    const retryable = typeof result === "object" && result !== null && result.retryable === true;
    if (text && text.trim()) {
      this.candidate.value = text;
      this.candidateKey = key;
      this.retryCount = 0;
      this.clearRetryTimer();
      return text;
    }
    this.candidate.value = null;
    this.candidateKey = null;
    if (retryable) this.scheduleRetry(key);
    return null;
  }

  /** 500ms settle after a real running -> ended transition, then one live fetch. */
  scheduleSettledFetch(): void {
    if (this.disposed) return;
    this.clearSettleTimer();
    this.settleTimer = setTimeout(() => {
      this.settleTimer = null;
      // The store's active-turn reconciliation can lag the raw terminal
      // event by a tick; if eligibility still reads busy, retry the live
      // fetch once after a short beat instead of dropping the suggestion.
      if (!this.eligible()) {
        this.settleTimer = setTimeout(() => {
          this.settleTimer = null;
          void this.fetch({ cacheOnly: false });
        }, 250);
        return;
      }
      void this.fetch({ cacheOnly: false });
    }, GHOST_COMPLETION_SETTLE_MS);
  }

  /** Mount-time recovery: cached suggestion only, never a paid call. */
  mountCacheFetch(): void {
    void this.fetch({ cacheOnly: true });
  }

  /** Take the candidate for editing/sending. Synchronous (F2.11): the
   *  revision is spent before any await in the send path. */
  consume(): string | null {
    const text = this.candidate.value;
    if (this.candidateKey) this.spent.add(this.candidateKey);
    this.seq += 1;
    this.clearTimers();
    this.candidate.value = null;
    this.candidateKey = null;
    return text && text.trim() ? text : null;
  }

  /** Dismiss (Esc / close / swipe): spend the revision and notify the provider. */
  dismiss(): void {
    const ctx = this.getContext();
    if (this.candidateKey) this.spent.add(this.candidateKey);
    this.seq += 1;
    this.clearTimers();
    this.candidate.value = null;
    this.candidateKey = null;
    if (ctx) {
      const winner = this.registry.winner(ctx);
      winner?.onDismiss?.(ctx);
    }
  }

  /** Manual Stop: drop everything and notify the provider to cancel. */
  cancel(): void {
    const ctx = this.getContext();
    if (this.candidateKey) this.spent.add(this.candidateKey);
    this.seq += 1;
    this.clearTimers();
    this.candidate.value = null;
    this.candidateKey = null;
    if (ctx) this.registry.winner(ctx)?.onCancel?.(ctx);
  }

  /** Suppress the current revision without provider callbacks (cancelled/failed turn). */
  suppressCurrent(): void {
    const ctx = this.getContext();
    if (ctx) this.spent.add(contextKey(ctx));
    if (this.candidateKey) this.spent.add(this.candidateKey);
    this.invalidate();
  }

  /** Drop the visible candidate and any in-flight response; keep spent marks.
   *  A pending settle timer survives: it re-checks eligibility and the
   *  live fingerprint when it fires, so a completion batch that races a
   *  running-turn invalidation cannot silently lose the suggestion. */
  invalidate(): void {
    this.seq += 1;
    this.clearRetryTimer();
    this.retryCount = 0;
    this.candidate.value = null;
    this.candidateKey = null;
  }

  /** Snapshot for thread-switch parking; pair with {@link restore}. */
  snapshot(): { key: string; text: string } | null {
    return this.candidate.value && this.candidateKey
      ? { key: this.candidateKey, text: this.candidate.value }
      : null;
  }

  restore(key: string, text: string): void {
    if (this.spent.has(key) || !text.trim()) return;
    this.candidate.value = text;
    this.candidateKey = key;
  }

  /** True when this revision can never suggest again from this controller. */
  isSpentForCurrent(): boolean {
    const ctx = this.getContext();
    return ctx ? this.spent.has(contextKey(ctx)) : false;
  }

  dispose(): void {
    this.disposed = true;
    this.clearSettleTimer();
    this.invalidate();
  }

  private scheduleRetry(key: string): void {
    this.clearRetryTimer();
    if (this.retryCount >= GHOST_RETRY_DELAYS_MS.length) return;
    const delay = GHOST_RETRY_DELAYS_MS[this.retryCount]!;
    this.retryCount += 1;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      const ctx = this.getContext();
      if (!ctx || contextKey(ctx) !== key || this.disposed) return;
      void this.fetch({ cacheOnly: true });
    }, delay);
  }

  private isStale(seq: number, registryRevision: number, key: string): boolean {
    if (this.disposed || seq !== this.seq) return true;
    if (registryRevision !== this.registry.revision.value) return true;
    const ctx = this.getContext();
    return !ctx || contextKey(ctx) !== key;
  }

  private clearSettleTimer(): void {
    if (this.settleTimer) { clearTimeout(this.settleTimer); this.settleTimer = null; }
  }

  private clearRetryTimer(): void {
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
  }

  private clearTimers(): void {
    this.clearSettleTimer();
    this.clearRetryTimer();
  }
}
