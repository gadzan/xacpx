import { satisfiesElicitationFormat } from "../../interactions/elicitation-schema.js";
import type {
  ChannelElicitationField,
  ChannelElicitationRequest,
  ChannelElicitationValue,
} from "../../interactions/elicitation-types.js";

/**
 * Channel Kit — the platform-independent half of a form Elicitation.
 *
 * Both Feishu and Discord keep answers in memory and follow the same protocol
 * rules: first terminal decision wins, a skipped optional field is DONE, and a
 * skipped field is ABSENT from the submitted content (an empty string is a real
 * answer). Platform code owns only transport, cards and button ids.
 */
export interface ElicitationAnswerState {
  request: ChannelElicitationRequest;
  values: Record<string, ChannelElicitationValue>;
  skipped: Set<string>;
  settled: boolean;
}

/**
 * Correlation handle for a form. A platform echoes it back on every control, so
 * it must be unguessable rather than merely unique; 32 hex chars matches the
 * shape both renderers have always used.
 */
export function createElicitationToken(): string {
  const nodeCrypto = globalThis.crypto;
  if (nodeCrypto && typeof nodeCrypto.randomUUID === "function") {
    return nodeCrypto.randomUUID().replace(/-/g, "");
  }
  // A deterministic-looking fallback is not acceptable for a correlation handle;
  // absence of Web Crypto in a Node runtime is a broken environment.
  throw new Error("crypto.randomUUID unavailable: cannot mint an elicitation token");
}

/** Null-prototype: field keys are arbitrary JSON property names. */
export function createAnswerMap(): Record<string, ChannelElicitationValue> {
  return Object.create(null) as Record<string, ChannelElicitationValue>;
}

/** Settle atomically; the synchronous check-and-set is the whole guarantee. */
export function trySettle(state: Pick<ElicitationAnswerState, "settled">): boolean {
  if (state.settled) return false;
  state.settled = true;
  return true;
}

export function hasAnswer(state: ElicitationAnswerState, fieldKey: string): boolean {
  return Object.hasOwn(state.values, fieldKey);
}

export function isResolved(state: ElicitationAnswerState, fieldKey: string): boolean {
  return hasAnswer(state, fieldKey) || state.skipped.has(fieldKey);
}

export function nextUnresolvedFieldKey(state: ElicitationAnswerState): string | undefined {
  return state.request.fields.find((field) => !isResolved(state, field.key))?.key;
}

export function recordAnswer(
  state: ElicitationAnswerState,
  fieldKey: string,
  value: ChannelElicitationValue,
): void {
  state.values[fieldKey] = value;
  state.skipped.delete(fieldKey);
}

/** Clearing the old answer is required: review-and-modify can go back to omitted. */
export function markSkipped(state: ElicitationAnswerState, fieldKey: string): void {
  delete state.values[fieldKey];
  state.skipped.add(fieldKey);
}

export function isFormComplete(
  state: ElicitationAnswerState,
  options: { countSkipped: boolean } = { countSkipped: false },
): boolean {
  return state.request.fields.every((field) =>
    options.countSkipped ? isResolved(state, field.key) : hasAnswer(state, field.key),
  );
}

export function remainingFieldCount(
  state: ElicitationAnswerState,
  options: { countSkipped: boolean } = { countSkipped: false },
): number {
  return state.request.fields.filter((field) =>
    options.countSkipped ? !isResolved(state, field.key) : !hasAnswer(state, field.key),
  ).length;
}

export function buildAnswerContent(
  state: ElicitationAnswerState,
  options: { dropEmptyArrays: boolean } = { dropEmptyArrays: false },
): Record<string, ChannelElicitationValue> | null {
  const collected = createAnswerMap();
  for (const field of state.request.fields) {
    if (!hasAnswer(state, field.key) || state.skipped.has(field.key)) continue;
    const value = state.values[field.key];
    if (value === undefined) continue;
    if (options.dropEmptyArrays && Array.isArray(value) && value.length === 0) continue;
    collected[field.key] = value;
  }
  return Object.keys(collected).length === 0 ? null : collected;
}

/** Would core accept this exact offered option as an answer? */
export function optionViolatesFieldConstraints(
  field: Extract<ChannelElicitationField, { kind: "single-select" }>,
  value: string,
): boolean {
  const length = [...value].length;
  if (field.minLength !== undefined && length < field.minLength) return true;
  if (field.maxLength !== undefined && length > field.maxLength) return true;
  return !satisfiesElicitationFormat(field.format, value);
}

/**
 * The first collected answer core is guaranteed to reject, or null.
 *
 * This runs before a review is committed, while the form is still editable, so
 * the user can fix a value instead of watching the broker cancel afterwards.
 */
export function findRejectedAnswer(
  fields: readonly ChannelElicitationField[],
  values: Readonly<Record<string, unknown>>,
  options: { allowMultiSelect: boolean },
): { key: string; reason: string } | null {
  for (const field of fields) {
    if (!Object.hasOwn(values, field.key)) continue;
    const value = values[field.key];
    if (field.kind === "text") {
      if (typeof value !== "string") continue;
      const length = [...value].length;
      if (field.minLength !== undefined && length < field.minLength) {
        return { key: field.key, reason: `shorter than ${field.minLength} characters` };
      }
      if (field.maxLength !== undefined && length > field.maxLength) {
        return { key: field.key, reason: `longer than ${field.maxLength} characters` };
      }
      if (!satisfiesElicitationFormat(field.format, value)) {
        return { key: field.key, reason: `not a valid ${field.format ?? "string"}` };
      }
      continue;
    }
    if (field.kind === "single-select") {
      if (typeof value !== "string") continue;
      if (!field.options.some((option) => option.value === value)) {
        return { key: field.key, reason: "not an offered option" };
      }
      if (!satisfiesElicitationFormat(field.format, value)) {
        return { key: field.key, reason: `not a valid ${field.format ?? "string"}` };
      }
      continue;
    }
    if (options.allowMultiSelect && field.kind === "multi-select") {
      if (!Array.isArray(value)) continue;
      if (value.some((item) => typeof item !== "string" || !field.options.some((option) => option.value === item))) {
        return { key: field.key, reason: "not an offered option" };
      }
      if (field.minItems !== undefined && value.length < field.minItems) {
        return { key: field.key, reason: `selects fewer than ${field.minItems}` };
      }
      if (field.maxItems !== undefined && value.length > field.maxItems) {
        return { key: field.key, reason: `selects more than ${field.maxItems}` };
      }
    }
  }
  return null;
}

export function displayElicitationValue(value: ChannelElicitationValue | readonly string[]): string {
  if (Array.isArray(value)) return value.join(", ");
  return String(value);
}

/**
 * Convert one raw input into a text/number/boolean answer.
 *
 * Type-directed and NON-COERCING. Text is passed through EXACTLY as typed:
 * trimming would make `"  foo  "` a different answer from the one core sees.
 * Only number parsing trims, because whitespace is a spelling of a number, not
 * part of its value. `""` is a legal text answer (`minLength: 0`); “no answer”
 * is represented by the field being ABSENT, never by an empty conversion.
 */
export function parseScalarElicitationAnswer(
  field: ChannelElicitationField,
  raw: string,
): ChannelElicitationValue | undefined {
  switch (field.kind) {
    case "number": {
      const trimmed = raw.trim();
      if (trimmed.length === 0) return undefined;
      const parsed = Number(trimmed);
      if (!Number.isFinite(parsed)) return undefined;
      if (field.integer && !Number.isInteger(parsed)) return undefined;
      if (field.minimum !== undefined && parsed < field.minimum) return undefined;
      if (field.maximum !== undefined && parsed > field.maximum) return undefined;
      return parsed;
    }
    case "boolean": {
      const trimmed = raw.trim();
      if (/^(true|yes|y|1)$/i.test(trimmed)) return true;
      if (/^(false|no|n|0)$/i.test(trimmed)) return false;
      return undefined;
    }
    default:
      return raw;
  }
}
