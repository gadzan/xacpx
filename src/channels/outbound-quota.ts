/** A pre-formatted outbound final chunk queued for a later quota window. */
export interface PendingFinalChunk {
  /** Pre-formatted body, already carrying any pagination prefix. */
  text: string;
  /** 1-based chunk index. */
  seq: number;
  /** Total chunk count for this final answer. */
  total: number;
  contextToken?: string;
  accountId?: string;
}

/**
 * Optional channel-owned outbound budget. Core transports use this structural
 * contract for paginated text delivery; each channel decides its own limits.
 */
export interface OutboundQuota {
  onInbound(chatKey: string): void;
  reserveMidSegment(chatKey: string): boolean;
  reserveFinal(chatKey: string): boolean;
  finalRemaining(chatKey: string): number;
  hasPendingFinal(chatKey: string): boolean;
  drainPendingFinalUpToBudget(chatKey: string, available: number): PendingFinalChunk[];
  prependPendingFinal(chatKey: string, chunks: PendingFinalChunk[]): void;
  enqueuePendingFinal(chatKey: string, chunks: PendingFinalChunk[]): void;
  clearPendingFinal(chatKey: string): void;
  /** Optional channel-specific snapshot used to adapt streaming flush timing. */
  snapshot?(chatKey: string): {
    remaining: number;
    midUsed: number;
    finalUsed: number;
    midRemaining: number;
    finalRemaining: number;
  };
}

/** Signals a deferred outbound delivery rather than a permanent send failure. */
export class QuotaDeferredError extends Error {
  readonly chatKey: string;

  constructor(input: { chatKey: string; reason: string }) {
    super(`outbound quota exhausted for "${input.chatKey}": ${input.reason}`);
    this.name = "QuotaDeferredError";
    this.chatKey = input.chatKey;
  }
}

export function isQuotaDeferredError(error: unknown): error is QuotaDeferredError {
  return error instanceof QuotaDeferredError;
}
