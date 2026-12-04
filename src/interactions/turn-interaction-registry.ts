import type { ConversationTurnCorrelation } from "../control/conversation-control-dtos";
export type HumanInteractionOrigin = "human" | "scheduled" | "peer" | "orchestration";
export type TurnInteractionKind = "permission" | "elicitation";
export interface TurnInteractionContext {
  interactionId: string;
  kind?: TurnInteractionKind;
  chatKey: string;
  accountId?: string;
  replyContextToken?: string;
  senderId?: string;
  senderName?: string;
  isOwner?: boolean;
  origin: HumanInteractionOrigin;
  conversation?: Readonly<ConversationTurnCorrelation>;
  chatType?: "direct" | "group";
  sessionAlias?: string;
}
export interface TurnInteractionRegistry {
  bindTurn(context: TurnInteractionContext, abortSignal?: AbortSignal, kind?: TurnInteractionKind): () => void;
  resolve(interactionId: string, kind?: TurnInteractionKind): TurnInteractionContext | undefined;
  subscribeAbort(interactionId: string, listener: () => void): () => void;
  clear(): void;
  readonly boundTurnCount: number;
}
function livenessKey(interactionId: string): string {
  return interactionId;
}
function routeKey(interactionId: string, kind: TurnInteractionKind): string {
  return `${interactionId}\u0000${kind}`;
}
function interactionIdOf(routeKeyStr: string): string {
  const index = routeKeyStr.indexOf("\u0000");
  return index === -1 ? routeKeyStr : routeKeyStr.slice(0, index);
}
class TurnInteractionRegistryImpl implements TurnInteractionRegistry {
  private readonly turns = new Map<string, TurnInteractionContext>();
  private readonly abortListeners = new Map<string, Set<() => void>>();
  bindTurn(context: TurnInteractionContext, abortSignal?: AbortSignal, kindArg?: TurnInteractionKind): () => void {
    const kind = kindArg ?? context.kind ?? "permission";
    const key = routeKey(context.interactionId, kind);
    if (this.turns.has(key)) {
      throw new Error(`duplicate turn interaction binding: ${context.interactionId} (${kind})`);
    }
    this.turns.set(key, context);
    let disposed = false;
    const onAbort = (): void => {
      this.unbind(context.interactionId, kind, context);
    };
    if (abortSignal) {
      if (abortSignal.aborted) {
        onAbort();
      } else {
        abortSignal.addEventListener("abort", onAbort, { once: true });
      }
    }
    return () => {
      if (disposed) return;
      disposed = true;
      abortSignal?.removeEventListener("abort", onAbort);
      this.unbind(context.interactionId, kind, context);
    };
  }
  resolve(interactionId: string, kind: TurnInteractionKind = "permission"): TurnInteractionContext | undefined {
    return this.turns.get(routeKey(interactionId, kind));
  }
  subscribeAbort(interactionId: string, listener: () => void): () => void {
    const live = livenessKey(interactionId);
    let listeners = this.abortListeners.get(live);
    if (!listeners) {
      listeners = new Set();
      this.abortListeners.set(live, listeners);
    }
    listeners.add(listener);
    return () => {
      const set = this.abortListeners.get(live);
      if (!set) return;
      set.delete(listener);
      if (set.size === 0) this.abortListeners.delete(live);
    };
  }
  get boundTurnCount(): number {
    return this.turns.size;
  }
  private unbind(interactionId: string, kind: TurnInteractionKind, context: TurnInteractionContext): void {
    const key = routeKey(interactionId, kind);
    if (this.turns.get(key) !== context) return;
    this.turns.delete(key);
    if (this.turnsAlive(interactionId)) return;
    const live = livenessKey(interactionId);
    const listeners = this.abortListeners.get(live);
    if (!listeners) return;
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        /* subscriber failures never break the registry */
      }
    }
    if (this.abortListeners.get(live) === listeners) {
      this.abortListeners.delete(live);
    }
  }
  private turnsAlive(interactionId: string): boolean {
    const prefix = `${interactionId}\u0000`;
    for (const key of this.turns.keys()) {
      if (key.startsWith(prefix)) return true;
    }
    return false;
  }
  clear(): void {
    const notifications: Array<Set<() => void>> = [];
    const dying = new Set<string>();
    for (const key of this.turns.keys()) {
      dying.add(interactionIdOf(key));
    }
    this.turns.clear();
    for (const interactionId of dying) {
      const listeners = this.abortListeners.get(livenessKey(interactionId));
      if (listeners !== undefined && listeners.size > 0) {
        notifications.push(listeners);
      }
    }
    this.abortListeners.clear();
    for (const listeners of notifications) {
      for (const listener of [...listeners]) {
        try {
          listener();
        } catch {}
      }
    }
  }
}
export function createTurnInteractionRegistry(): TurnInteractionRegistry {
  return new TurnInteractionRegistryImpl();
}
export { TurnInteractionRegistryImpl };
