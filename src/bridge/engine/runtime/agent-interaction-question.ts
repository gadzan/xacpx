/**
 * Antigravity-style agent interaction QUESTIONS at the permission boundary.
 *
 * WHY THIS EXISTS
 *
 * Some agents (Antigravity is the one acpx names) encode a fixed-choice user
 * question as `session/request_permission` with an `interaction_` tool-call id.
 * The offered options are ANSWERS, not tool approvals, so no permission policy
 * and no allow/reject decision can pick one — answering with `allow_once` would
 * approve a tool the user never saw, and cancelling strands the turn.
 *
 * acpx refuses to guess and cancels those requests outright, so the antigravity
 * ACP shim (adapters/antigravity-shim.ts) renames the agent's self-reported
 * identity to get them delivered here at all. Everything below is what answers
 * them once they arrive.
 *
 * WHAT IT DOES
 *
 * It is NOT a permission resolver. It translates the question into the ACP
 * form-Elicitation shape the rest of xacpx already renders and validates
 * (`normalizeAcpElicitationForm`), so the agent's own options travel to the
 * user verbatim and the answer maps back onto the exact `optionId`. Every
 * failure path returns a reason instead of guessing, and the caller cancels.
 *
 * The `interaction_` tool-call id is the protocol marker, and it is the ONLY
 * discriminator used here: acpx delivers nothing else to a shimmed agent that
 * isn't an ordinary tool approval.
 */

/** ACP `PermissionOption` fields this module reads. `kind` is deliberately unused. */
export interface InteractionOfferedOption {
  optionId: string;
  name?: string;
}

/** Result of reading the offered answers out of a `session/request_permission`. */
export type InteractionQuestionOptions =
  | { ok: true; options: InteractionOfferedOption[] }
  | { ok: false; reason: string };

/** Tool-call id prefix ACP agents use for an interaction question. */
const INTERACTION_TOOL_CALL_ID_PREFIX = "interaction_";

/** Form field key for the single question the synthesized form carries. */
const INTERACTION_ANSWER_KEY = "answer";

/**
 * Local bounds, deliberately TIGHTER than `ELICITATION_SCHEMA_LIMITS` (which
 * allows 256 chars for an option value and label). Rejecting here produces a
 * precise reason instead of the normalizer's generic one; anything that slips
 * past is still cancelled by the normalizer, so this only fails closed
 * earlier — never later.
 */
const MAX_QUESTION_CHARS = 8_000;
const MAX_OPTIONS = 100;
const MAX_OPTION_VALUE_CHARS = 200;
const MAX_OPTION_LABEL_CHARS = 200;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

/**
 * True when `raw` is an agent interaction question rather than a tool approval.
 *
 * Only the tool-call id is consulted: the shim is what lets these requests
 * reach a host at all, and an ordinary tool approval must keep flowing to the
 * permission resolver untouched.
 */
export function isAgentInteractionQuestion(raw: unknown): boolean {
  const record = asRecord(raw);
  const toolCall = asRecord(record?.toolCall);
  const toolCallId = toolCall?.toolCallId;
  return typeof toolCallId === "string" && toolCallId.startsWith(INTERACTION_TOOL_CALL_ID_PREFIX);
}

/**
 * The question text the user must read before answering.
 *
 * `toolCall.title` is what the agent wrote for this question. When it is
 * absent, the first TEXT content block is the agent's own wording, and the
 * generic fallback is used only when the agent supplied neither — a form with
 * no message is refused by the normalizer, so this must never be empty.
 */
export function readInteractionQuestionText(raw: unknown): string {
  const record = asRecord(raw);
  const toolCall = asRecord(record?.toolCall);
  const title = toolCall?.title;
  if (typeof title === "string" && title.trim().length > 0) return title.trim();
  const content = toolCall?.content;
  if (Array.isArray(content)) {
    for (const block of content) {
      const entry = asRecord(block);
      const text = entry?.text;
      if (typeof text === "string" && text.trim().length > 0) return text.trim();
    }
  }
  return "The agent is waiting for your answer.";
}

/** Offered answers, validated once. An option without a usable id can never be
 * selected upstream (`decisionToResponse` matches on `optionId`), so it is
 * dropped here rather than rendered as a choosable answer. */
export function readInteractionOfferedOptions(raw: unknown): InteractionQuestionOptions {
  const record = asRecord(raw);
  const options = record?.options;
  if (!Array.isArray(options) || options.length === 0) {
    return { ok: false, reason: "interaction question offers no options" };
  }
  if (options.length > MAX_OPTIONS) {
    return { ok: false, reason: `interaction question offers ${options.length} options` };
  }
  const offered: InteractionOfferedOption[] = [];
  for (const entry of options) {
    const option = asRecord(entry);
    const optionId = option?.optionId;
    if (typeof optionId !== "string" || optionId.length === 0) continue;
    if (optionId.length > MAX_OPTION_VALUE_CHARS) {
      return { ok: false, reason: "interaction option id exceeds the form bound" };
    }
    const name = option?.name;
    if (name !== undefined && (typeof name !== "string" || name.length > MAX_OPTION_LABEL_CHARS)) {
      return { ok: false, reason: "interaction option name exceeds the form bound" };
    }
    offered.push({
      optionId,
      // The agent's own label when it wrote one. `readTitledOptions` requires a
      // title, so a missing name is filled with the id — the user still sees a
      // distinct, stable choice, and the answer maps back on the id either way.
      ...(typeof name === "string" && name.length > 0 ? { name } : {}),
    });
  }
  if (offered.length === 0) {
    return { ok: false, reason: "interaction question offers no selectable options" };
  }
  return { ok: true, options: offered };
}

/**
 * Synthesize the ACP form-mode `elicitation/create` request for an interaction
 * question, so the existing elicitation pipeline renders it unchanged.
 *
 * The option VALUE is the agent's own `optionId` and the option TITLE is its
 * own `name`: the renderer shows what the agent wrote, and the validated answer
 * is already the id upstream needs.
 */
export function buildInteractionElicitationRequest(raw: unknown): { ok: true; request: unknown } | { ok: false; reason: string } {
  if (!isAgentInteractionQuestion(raw)) {
    return { ok: false, reason: "not an interaction question" };
  }
  const offered = readInteractionOfferedOptions(raw);
  if (!offered.ok) return { ok: false, reason: offered.reason };
  const message = readInteractionQuestionText(raw);
  if (message.length > MAX_QUESTION_CHARS) {
    return { ok: false, reason: "interaction question text exceeds the form bound" };
  }
  return {
    ok: true,
    request: {
      mode: "form",
      message,
      requestedSchema: {
        type: "object",
        properties: {
          [INTERACTION_ANSWER_KEY]: {
            type: "string",
            title: message,
            oneOf: offered.options.map((option) => ({
              const: option.optionId,
              title: option.name ?? option.optionId,
            })),
          },
        },
        required: [INTERACTION_ANSWER_KEY],
      },
    },
  };
}

/**
 * The answer the user picked, or `undefined` when there is no usable string.
 *
 * This READS the answer; it does not vouch for it. The single-select field
 * constrains what the renderer can submit, but a value outside the offered set
 * still reaches upstream as `{ outcome: "selected", optionId }` — where acpx's
 * `decisionToResponse` matches it against the agent's own options and cancels
 * anything unrecognised. So an unknown id degrades to a cancel one layer up
 * rather than being silently dropped here; adding a local membership check
 * would only move that decision, not change the outcome.
 */
export function readInteractionAnswerOptionId(
  content: Record<string, unknown> | null | undefined,
): string | undefined {
  if (!content) return undefined;
  const value = content[INTERACTION_ANSWER_KEY];
  if (typeof value !== "string" || value.length === 0) return undefined;
  return value;
}
