import { randomUUID } from "node:crypto";
import type { ChannelElicitationDecision, ChannelElicitationRequest, MessageChannelRuntime } from "../channels/types.js";
import type { AppLogger } from "../logging/app-logger.js";
import { normalizeAcpElicitationForm, summarizeElicitationSchema, validateElicitationAnswer, type NormalizedElicitationForm } from "./elicitation-schema.js";
import type { ChannelElicitationField, ChannelElicitationValue, MessageChannelElicitationRuntime } from "./elicitation-types.js";
import { createTurnInteractionRegistry, type TurnInteractionContext, type TurnInteractionRegistry } from "./turn-interaction-registry.js";
export const ELICITATION_INTERACTION_TIMEOUT_MS = 300_000;
export const ELICITATION_RPC_TIMEOUT_MS = 305_000;
export type RuntimeElicitationRequest = {
  promptRequestId: string;
  elicitationRequestId: string;
  interactionId?: string;
  agentName?: string;
  request: unknown;
};
export type ElicitationResult =
  | {
      action: "accept";
      content: Record<string, string | number | boolean | string[]> | null;
    }
  | { action: "decline" }
  | { action: "cancel" };
export type ElicitationChannelResolver = (chatKey: string) => MessageChannelRuntime | null;
export interface ElicitationInteractionBrokerOptions {
  getChannelByChatKey: ElicitationChannelResolver;
  logger?: AppLogger;
  timeoutMs?: number;
  registry?: TurnInteractionRegistry;
}
interface PendingElicitation {
  interactionId: string;
  route: TurnInteractionContext;
  channelRequest: ChannelElicitationRequest;
  form: NormalizedElicitationForm;
  settled: boolean;
  controller: AbortController;
  timer?: ReturnType<typeof setTimeout>;
  startedAt: number;
}
function isPlainDecision(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  for (const key of ["action", "responderId", "content"]) {
    if (!Object.hasOwn(value, key)) continue;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor) return false;
    if ("get" in descriptor || "set" in descriptor) return false;
  }
  return true;
}
function readOwnDataProperty(holder: Record<string, unknown>, key: string): unknown {
  if (!Object.hasOwn(holder, key)) return undefined;
  return Object.getOwnPropertyDescriptor(holder, key)?.value;
}
interface ElicitationLogFields {
  fieldCount: number;
  fieldKinds: string;
  durationMs?: number;
  action?: string;
}
export class ElicitationInteractionBroker {
  private readonly turns: TurnInteractionRegistry;
  private readonly pending = new Map<string, PendingElicitation>();
  private readonly getChannelByChatKey: ElicitationChannelResolver;
  private readonly logger?: AppLogger;
  private readonly timeoutMs: number;
  private shutDown = false;
  constructor(options: ElicitationInteractionBrokerOptions) {
    this.turns = options.registry ?? createTurnInteractionRegistry();
    this.getChannelByChatKey = options.getChannelByChatKey;
    if (options.logger) this.logger = options.logger;
    this.timeoutMs = options.timeoutMs ?? ELICITATION_INTERACTION_TIMEOUT_MS;
  }
  get turnRegistry(): TurnInteractionRegistry {
    return this.turns;
  }
  bindTurn(context: TurnInteractionContext, abortSignal?: AbortSignal): () => void {
    return this.turns.bindTurn({ ...context, kind: "elicitation" }, abortSignal, "elicitation");
  }
  get pendingCount(): number {
    return this.pending.size;
  }
  static createInteractionId(): string {
    return randomUUID();
  }
  async resolveElicitation(input: RuntimeElicitationRequest, abortSignal?: AbortSignal): Promise<ElicitationResult> {
    const requestId = input.elicitationRequestId;
    if (!requestId || this.shutDown) {
      await this.log("elicitation.interaction.rejected_unavailable", "broker unavailable", { requestId, fieldCount: 0, fieldKinds: "" });
      return { action: "cancel" };
    }
    if (this.pending.has(requestId)) {
      await this.log("elicitation.interaction.stale", "duplicate elicitation request id", { requestId, fieldCount: 0, fieldKinds: "" });
      return { action: "cancel" };
    }
    const interactionId = input.interactionId;
    const route = typeof interactionId === "string" ? this.turns.resolve(interactionId, "elicitation") : undefined;
    if (!interactionId || !route) {
      await this.log("elicitation.interaction.rejected_unavailable", "missing interaction route", { requestId, fieldCount: 0, fieldKinds: "" });
      return { action: "cancel" };
    }
    if (route.origin !== "human") {
      await this.log("elicitation.interaction.rejected_unavailable", "non-human origin is non-interactive", {
        requestId,
        origin: route.origin,
        fieldCount: 0,
        fieldKinds: "",
      });
      return { action: "cancel" };
    }
    if (!route.senderId) {
      await this.log("elicitation.interaction.rejected_unavailable", "missing initiator identity", { requestId, fieldCount: 0, fieldKinds: "" });
      return { action: "cancel" };
    }
    let channel: MessageChannelRuntime | null = null;
    try {
      channel = this.getChannelByChatKey(route.chatKey);
    } catch (error) {
      void error;
      await this.log("elicitation.interaction.channel_failed", "channel lookup threw", {
        requestId,
        errorType: "thrown",
        fieldCount: 0,
        fieldKinds: "",
      });
      return { action: "cancel" };
    }
    const runtime = channel as MessageChannelElicitationRuntime | null;
    const declared = Array.isArray(runtime?.elicitationModes) ? runtime!.elicitationModes! : [];
    const canRenderForm = declared.includes("form") && typeof runtime?.requestElicitation === "function";
    if (!runtime || !canRenderForm) {
      await this.log("elicitation.interaction.rejected_unavailable", "channel cannot render form elicitation", { requestId, fieldCount: 0, fieldKinds: "" });
      return { action: "cancel" };
    }
    const normalized = normalizeAcpElicitationForm(input.request);
    if (!normalized.ok) {
      await this.log("elicitation.interaction.invalid_schema", "acp form schema rejected", {
        requestId,
        reason: normalized.reason,
        fieldCount: 0,
        fieldKinds: "",
      });
      return { action: "cancel" };
    }
    const validationSnapshot = cloneFormForValidation(normalized.form);
    const presentation = deepFreezeForm(cloneFormForValidation(normalized.form));
    const fields = validationSnapshot.fields;
    if (!input.agentName || input.agentName.length === 0) {
      await this.log("elicitation.interaction.rejected_unavailable", "missing requesting agent identity", {
        requestId,
        fieldCount: 0,
        fieldKinds: "",
      });
      return { action: "cancel" };
    }
    const controller = new AbortController();
    let unsubscribeExternalSignal: (() => void) | undefined;
    if (abortSignal) {
      if (abortSignal.aborted) {
        controller.abort(abortSignal.reason);
      } else {
        const onAbort = (): void => {
          try {
            controller.abort(abortSignal.reason);
          } catch {}
        };
        abortSignal.addEventListener("abort", onAbort, { once: true });
        unsubscribeExternalSignal = () => abortSignal.removeEventListener("abort", onAbort);
      }
    }
    const startedAt = Date.now();
    const expiresAt = startedAt + this.timeoutMs;
    const pending: PendingElicitation = {
      interactionId,
      route,
      channelRequest: {
        requestId,
        chatKey: route.chatKey,
        ...(route.accountId !== undefined ? { accountId: route.accountId } : {}),
        ...(route.replyContextToken !== undefined ? { replyContextToken: route.replyContextToken } : {}),
        ...(route.conversation !== undefined ? { conversation: Object.freeze({ ...route.conversation }) } : {}),
        ...(route.chatType !== undefined ? { chatType: route.chatType } : {}),
        requester: {
          senderId: route.senderId,
          ...(route.senderName !== undefined ? { senderName: route.senderName } : {}),
          ...(route.isOwner !== undefined ? { isOwner: route.isOwner } : {}),
        },
        agent: {
          name: input.agentName,
          ...(route.sessionAlias !== undefined ? { sessionAlias: route.sessionAlias } : {}),
        },
        message: normalized.form.message,
        mode: "form",
        fields: presentation.fields,
        ...(normalized.form.schemaTitle !== undefined ? { schemaTitle: normalized.form.schemaTitle } : {}),
        ...(normalized.form.schemaDescription !== undefined ? { schemaDescription: normalized.form.schemaDescription } : {}),
        expiresAt,
        signal: controller.signal,
      },
      form: validationSnapshot,
      settled: false,
      controller,
      startedAt,
    };
    this.pending.set(requestId, pending);
    pending.timer = setTimeout(() => {
      pending.settled = true;
      controller.abort();
    }, this.timeoutMs);
    if (typeof pending.timer.unref === "function") pending.timer.unref();
    const unsubscribeTurnAbort = this.turns.subscribeAbort(interactionId, () => {
      const current = this.pending.get(requestId);
      if (current !== pending || current.settled) return;
      current.settled = true;
      try {
        controller.abort();
      } catch {}
      if (current.timer !== undefined) {
        clearTimeout(current.timer);
        current.timer = undefined;
      }
    });
    await this.log("elicitation.interaction.dispatched", "elicitation interaction dispatched", {
      requestId,
      ...this.describe(fields),
    });
    const routeGone = (): boolean => this.turns.resolve(interactionId, "elicitation") !== route;
    if (pending.settled || this.pending.get(requestId) !== pending || controller.signal.aborted || Date.now() >= expiresAt || routeGone() || this.shutDown) {
      unsubscribeTurnAbort();
      unsubscribeExternalSignal?.();
      return this.settleStale(requestId, fields, startedAt);
    }
    try {
      const aborted = new Promise<never>((_, reject) => {
        if (controller.signal.aborted) {
          reject(new Error("elicitation interaction aborted"));
          return;
        }
        controller.signal.addEventListener("abort", () => reject(new Error("elicitation interaction aborted")), { once: true });
      });
      const decision = (await Promise.race([runtime.requestElicitation!(pending.channelRequest), aborted])) as ChannelElicitationDecision | undefined;
      if (pending.settled || this.pending.get(requestId) !== pending || controller.signal.aborted || Date.now() >= expiresAt || routeGone() || this.shutDown) {
        unsubscribeTurnAbort();
        return this.settleStale(requestId, fields, startedAt);
      }
      if (!decision || !isPlainDecision(decision)) {
        await this.log("elicitation.interaction.channel_failed", "malformed channel decision", {
          requestId,
          ...this.describe(fields),
        });
        unsubscribeTurnAbort();
        return this.settleStale(requestId, fields, startedAt);
      }
      const decisionAction = readOwnDataProperty(decision, "action");
      const decisionResponderId = readOwnDataProperty(decision, "responderId");
      const decisionContent = readOwnDataProperty(decision, "content");
      if (typeof decisionResponderId !== "string" || decisionResponderId !== route.senderId) {
        await this.log("elicitation.interaction.channel_failed", "responder is not the turn initiator", {
          requestId,
          ...this.describe(fields),
        });
        unsubscribeTurnAbort();
        return this.settleStale(requestId, fields, startedAt);
      }
      if (decisionAction !== "accept" && decisionAction !== "decline" && decisionAction !== "cancel") {
        await this.log("elicitation.interaction.channel_failed", "malformed channel decision", {
          requestId,
          ...this.describe(fields),
        });
        unsubscribeTurnAbort();
        return this.settleStale(requestId, fields, startedAt);
      }
      if (decisionAction !== "accept") {
        const result: ElicitationResult = decisionAction === "decline" ? { action: "decline" } : { action: "cancel" };
        unsubscribeTurnAbort();
        return this.commit(requestId, result, fields, startedAt);
      }
      const submitted = decisionContent === undefined ? undefined : decisionContent;
      const validated = validateElicitationAnswer(fields, submitted as Record<string, ChannelElicitationValue> | null | undefined);
      if (!validated.ok) {
        await this.log("elicitation.interaction.invalid_answer", "accepted elicitation answer failed validation", {
          requestId,
          reason: validated.reason,
          ...this.describe(fields),
        });
        unsubscribeTurnAbort();
        return this.settleStale(requestId, fields, startedAt);
      }
      const content = decisionContent === null ? null : validated.content;
      unsubscribeTurnAbort();
      return this.commit(requestId, { action: "accept", content }, fields, startedAt);
    } catch (error) {
      void error;
      if (controller.signal.aborted) {
        await this.log("elicitation.interaction.aborted", "elicitation interaction aborted before decision", {
          requestId,
        });
      } else {
        await this.log("elicitation.interaction.channel_failed", "channel request failed", {
          requestId,
          errorType: "thrown",
        });
      }
      unsubscribeTurnAbort();
      return this.settleStale(requestId, fields, startedAt);
    } finally {
      if (pending.timer !== undefined) {
        clearTimeout(pending.timer);
        pending.timer = undefined;
      }
      unsubscribeExternalSignal?.();
    }
  }
  abortInteraction(interactionId: string, reason = "turn_disposed"): void {
    for (const [requestId, pending] of [...this.pending]) {
      if (pending.interactionId !== interactionId || pending.settled) continue;
      pending.settled = true;
      try {
        pending.controller.abort();
      } catch {}
      if (pending.timer !== undefined) {
        clearTimeout(pending.timer);
        pending.timer = undefined;
      }
      void this.log("elicitation.interaction.aborted", "elicitation interaction aborted", {
        requestId,
        reason,
        ...this.describe(pending.form.fields),
      });
    }
  }
  cancelElicitationRequest(requestId: string, options?: { reason?: string }): boolean {
    const pending = this.pending.get(requestId);
    if (!pending || pending.settled) return false;
    pending.settled = true;
    try {
      pending.controller.abort(options?.reason);
    } catch {}
    if (pending.timer !== undefined) {
      clearTimeout(pending.timer);
      pending.timer = undefined;
    }
    void this.log("elicitation.interaction.aborted", "elicitation aborted by agent request", {
      requestId,
      reason: options?.reason ?? "agent_cancel_request",
      ...this.describe(pending.form.fields),
    });
    return true;
  }
  shutdown(): void {
    if (this.shutDown) return;
    this.shutDown = true;
    for (const pending of this.pending.values()) {
      if (pending.settled) continue;
      pending.settled = true;
      try {
        pending.controller.abort();
      } catch {}
      if (pending.timer !== undefined) {
        clearTimeout(pending.timer);
        pending.timer = undefined;
      }
    }
    this.turns.clear();
  }
  private async settleStale(requestId: string, fields: NormalizedElicitationForm["fields"], startedAt: number): Promise<ElicitationResult> {
    await this.log("elicitation.interaction.expired", "elicitation interaction settled as cancel", {
      requestId,
      ...this.describe(fields),
      durationMs: Date.now() - startedAt,
    });
    return this.commit(requestId, { action: "cancel" }, fields, startedAt, true);
  }
  private commit(requestId: string, result: ElicitationResult, fields: NormalizedElicitationForm["fields"], startedAt: number, alreadyLogged = false): ElicitationResult {
    const pending = this.pending.get(requestId);
    if (pending) {
      if (pending.settled && result.action !== "cancel") {
        this.pending.delete(requestId);
        return { action: "cancel" };
      }
      pending.settled = true;
      if (pending.timer !== undefined) {
        clearTimeout(pending.timer);
        pending.timer = undefined;
      }
      this.pending.delete(requestId);
    }
    if (!alreadyLogged) {
      void this.log("elicitation.interaction.resolved", "elicitation interaction resolved", {
        requestId,
        action: result.action,
        ...this.describe(fields),
        durationMs: Date.now() - startedAt,
      });
    }
    return result;
  }
  private describe(fields: NormalizedElicitationForm["fields"]): Omit<ElicitationLogFields, "action"> {
    const summary = summarizeElicitationSchema(fields);
    return { fieldCount: summary.fieldCount, fieldKinds: summary.kinds.join(",") };
  }
  private async log(event: string, message: string, fields: Record<string, string | number | boolean | undefined>): Promise<void> {
    try {
      await this.logger?.info(event, message, fields);
    } catch {}
  }
}
function cloneFormForValidation(form: NormalizedElicitationForm): NormalizedElicitationForm {
  return {
    ...(form.schemaTitle !== undefined ? { schemaTitle: form.schemaTitle } : {}),
    ...(form.schemaDescription !== undefined ? { schemaDescription: form.schemaDescription } : {}),
    message: form.message,
    fields: form.fields.map((field): ChannelElicitationField => {
      switch (field.kind) {
        case "single-select":
          return {
            ...field,
            options: field.options.map((option) => ({ ...option })),
            ...(field.defaultValue !== undefined ? { defaultValue: field.defaultValue } : {}),
          };
        case "multi-select":
          return {
            ...field,
            options: field.options.map((option) => ({ ...option })),
            ...(field.defaultValue !== undefined ? { defaultValue: [...field.defaultValue] } : {}),
          };
        default:
          return { ...field };
      }
    }),
  };
}
function deepFreezeForm(form: NormalizedElicitationForm): NormalizedElicitationForm {
  for (const field of form.fields) {
    Object.freeze(field);
    if (field.kind === "single-select" || field.kind === "multi-select") {
      for (const option of field.options) Object.freeze(option);
      Object.freeze(field.options);
      if (field.defaultValue !== undefined && Array.isArray(field.defaultValue)) {
        Object.freeze(field.defaultValue);
      }
    }
  }
  Object.freeze(form.fields);
  return Object.freeze(form);
}
let globalBroker: ElicitationInteractionBroker | null = null;
export function setGlobalElicitationBroker(broker: ElicitationInteractionBroker | null): void {
  globalBroker = broker;
}
export function getGlobalElicitationBroker(): ElicitationInteractionBroker | null {
  return globalBroker;
}
export function resetGlobalElicitationBrokerForTests(): void {
  try {
    globalBroker?.shutdown();
  } catch {}
  globalBroker = null;
}
