import { parseDesktopCredential } from "./desktop-credential.js";
import {
  MAX_DESKTOP_STREAM_ID_LENGTH,
  MAX_DESKTOP_TICKET_LENGTH,
  MAX_TERMINAL_ATTACHMENT_ID_LENGTH,
  MAX_TERMINAL_COLS,
  MAX_TERMINAL_ERROR_MESSAGE_LENGTH,
  MAX_TERMINAL_GENERATION_LENGTH,
  MAX_TERMINAL_ID_LENGTH,
  MAX_TERMINAL_INPUT_BYTES,
  MAX_TERMINAL_REBASE_TOTAL_BYTES,
  MAX_TERMINAL_ROWS,
  MAX_TERMINAL_SESSION_ALIAS_LENGTH,
  MAX_TERMINAL_VIEWER_ID_LENGTH,
  MIN_TERMINAL_COLS,
  MIN_TERMINAL_ROWS,
  TERMINAL_REBASE_CHUNK_BYTES,
} from "./limits.js";
import {
  MSG,
  isDesktopSecurityKind,
  type DesktopCancelPayload,
  type DesktopPreparePayload,
  type TerminalDetachPayload,
  type TerminalHeartbeatPayload,
  type TerminalInputPayload,
  type TerminalOpenPayload,
  type TerminalResizePayload,
  type TerminalResyncPayload,
  type TerminalResourceExitPayload,
  type TerminalStreamStartPayload,
  type TerminalTakeControlPayload,
  type TerminalTerminatePayload,
  type TerminalViewerEventInner,
  type TerminalViewerEventPayload,
} from "./messages.js";
import {
  hasOnlyKeys,
  isBoundedStr,
  isIntInRange,
  isNonNegInt,
  isObj,
  isStr,
  optNum,
  optStr,
  parseCanonicalBase64,
} from "./validate-primitives.js";

export type Validator<T> = (payload: unknown) => T | null;

const validateTerminalOpen: Validator<TerminalOpenPayload> = (payload) => {
  const value = isObj(payload) ? payload : null;
  return value
    && isStr(value.chatKey)
    && isBoundedStr(value.sessionAlias, MAX_TERMINAL_SESSION_ALIAS_LENGTH)
    && isBoundedStr(value.viewerId, MAX_TERMINAL_VIEWER_ID_LENGTH)
    && isIntInRange(value.cols, MIN_TERMINAL_COLS, MAX_TERMINAL_COLS)
    && isIntInRange(value.rows, MIN_TERMINAL_ROWS, MAX_TERMINAL_ROWS)
    && value.cwd === undefined
    ? value as unknown as TerminalOpenPayload
    : null;
};

const validateTerminalTakeControl: Validator<TerminalTakeControlPayload> = (payload) => {
  const value = isObj(payload) ? payload : null;
  return value
    && isBoundedStr(value.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH)
    && isBoundedStr(value.generation, MAX_TERMINAL_GENERATION_LENGTH)
    && isBoundedStr(value.viewerId, MAX_TERMINAL_VIEWER_ID_LENGTH)
    ? value as unknown as TerminalTakeControlPayload
    : null;
};

const validateTerminalResync: Validator<TerminalResyncPayload> = (payload) => {
  const value = isObj(payload) ? payload : null;
  return value
    && isBoundedStr(value.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH)
    && isBoundedStr(value.generation, MAX_TERMINAL_GENERATION_LENGTH)
    && isBoundedStr(value.viewerId, MAX_TERMINAL_VIEWER_ID_LENGTH)
    ? value as unknown as TerminalResyncPayload
    : null;
};

const validateTerminalTerminate: Validator<TerminalTerminatePayload> = (payload) => {
  const value = isObj(payload) ? payload : null;
  return value
    && isBoundedStr(value.terminalId, MAX_TERMINAL_ID_LENGTH)
    && isBoundedStr(value.generation, MAX_TERMINAL_GENERATION_LENGTH)
    ? value as unknown as TerminalTerminatePayload
    : null;
};

const DESKTOP_PREPARE_KEYS = { streamId: true, ticket: true, expiresAt: true, credential: true } satisfies Record<keyof DesktopPreparePayload, true>;

const validateDesktopPrepare: Validator<DesktopPreparePayload> = (payload) => {
  const value = isObj(payload) ? payload : null;
  if (!value || !hasOnlyKeys(value, DESKTOP_PREPARE_KEYS)) return null;
  if (!isBoundedStr(value.streamId, MAX_DESKTOP_STREAM_ID_LENGTH)
    || !isBoundedStr(value.ticket, MAX_DESKTOP_TICKET_LENGTH)
    || !isNonNegInt(value.expiresAt)) return null;
  const prepare = { streamId: value.streamId, ticket: value.ticket, expiresAt: value.expiresAt };
  if (value.credential === undefined) return prepare;
  const credential = parseDesktopCredential(value.credential);
  return credential ? { ...prepare, credential } : null;
};

const validateDesktopCancel: Validator<DesktopCancelPayload> = (payload) => {
  const value = isObj(payload) ? payload : null;
  return value && isBoundedStr(value.streamId, MAX_DESKTOP_STREAM_ID_LENGTH)
    ? value as unknown as DesktopCancelPayload
    : null;
};

export type TunnelControlType =
  | typeof MSG.terminalOpen
  | typeof MSG.terminalTakeControl
  | typeof MSG.terminalResync
  | typeof MSG.terminalTerminate
  | typeof MSG.desktopPrepare;

export const CONTROL_PAYLOAD_VALIDATORS = {
  [MSG.terminalOpen]: validateTerminalOpen,
  [MSG.terminalTakeControl]: validateTerminalTakeControl,
  [MSG.terminalResync]: validateTerminalResync,
  [MSG.terminalTerminate]: validateTerminalTerminate,
  [MSG.desktopPrepare]: validateDesktopPrepare,
} satisfies Record<TunnelControlType, Validator<unknown>>;

export type PayloadFor<T extends TunnelControlType> = NonNullable<ReturnType<(typeof CONTROL_PAYLOAD_VALIDATORS)[T]>>;

export function parseControlPayload<T extends TunnelControlType>(type: T, payload: unknown): PayloadFor<T> | null {
  return (CONTROL_PAYLOAD_VALIDATORS[type] as unknown as Validator<PayloadFor<T>>)(payload);
}

function validTerminalViewerEventInner(event: unknown): event is TerminalViewerEventInner {
  if (!isObj(event) || typeof event.kind !== "string") return false;
  switch (event.kind) {
    case "terminal-rebase-start":
      return isBoundedStr(event.generation, MAX_TERMINAL_GENERATION_LENGTH)
        && isNonNegInt(event.epoch)
        && isNonNegInt(event.nextSequence)
        && isIntInRange(event.cols, MIN_TERMINAL_COLS, MAX_TERMINAL_COLS)
        && isIntInRange(event.rows, MIN_TERMINAL_ROWS, MAX_TERMINAL_ROWS)
        && typeof event.alternate === "boolean"
        && isIntInRange(event.totalBytes, 0, MAX_TERMINAL_REBASE_TOTAL_BYTES)
        && isNonNegInt(event.chunkCount)
        && event.chunkCount === (event.totalBytes === 0 ? 0 : Math.ceil(event.totalBytes / TERMINAL_REBASE_CHUNK_BYTES));
    case "terminal-rebase-chunk":
      return isBoundedStr(event.generation, MAX_TERMINAL_GENERATION_LENGTH)
        && isNonNegInt(event.epoch)
        && isNonNegInt(event.index)
        && parseCanonicalBase64(event.dataBase64, TERMINAL_REBASE_CHUNK_BYTES) !== null;
    case "terminal-rebase-end":
      return isBoundedStr(event.generation, MAX_TERMINAL_GENERATION_LENGTH)
        && isNonNegInt(event.epoch);
    case "terminal-bytes":
      return isBoundedStr(event.generation, MAX_TERMINAL_GENERATION_LENGTH)
        && isNonNegInt(event.epoch)
        && isNonNegInt(event.sequence)
        && parseCanonicalBase64(event.dataBase64, MAX_TERMINAL_INPUT_BYTES) !== null;
    case "terminal-role-changed":
      return isBoundedStr(event.terminalId, MAX_TERMINAL_ID_LENGTH)
        && (event.role === "controller" || event.role === "spectator")
        && isNonNegInt(event.viewerCount);
    case "terminal-request-failed":
      return optStr(event.requestId)
        && (event.requestId === undefined || isBoundedStr(event.requestId, MAX_TERMINAL_ID_LENGTH))
        && isBoundedStr(event.code, 128)
        && typeof event.message === "string"
        && event.message.length <= MAX_TERMINAL_ERROR_MESSAGE_LENGTH;
    case "terminal-recovery-failed":
      return isBoundedStr(event.generation, MAX_TERMINAL_GENERATION_LENGTH)
        && isBoundedStr(event.code, 128)
        && typeof event.message === "string"
        && event.message.length <= MAX_TERMINAL_ERROR_MESSAGE_LENGTH;
    default:
      return false;
  }
}

const validateTerminalStreamStart: Validator<TerminalStreamStartPayload> = (payload) => {
  const value = isObj(payload) ? payload : null;
  return value
    && isBoundedStr(value.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH)
    && isBoundedStr(value.viewerId, MAX_TERMINAL_VIEWER_ID_LENGTH)
    ? value as unknown as TerminalStreamStartPayload
    : null;
};

const validateTerminalInput: Validator<TerminalInputPayload> = (payload) => {
  const value = isObj(payload) ? payload : null;
  return value
    && isBoundedStr(value.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH)
    && isBoundedStr(value.generation, MAX_TERMINAL_GENERATION_LENGTH)
    && isBoundedStr(value.viewerId, MAX_TERMINAL_VIEWER_ID_LENGTH)
    && parseCanonicalBase64(value.dataBase64, MAX_TERMINAL_INPUT_BYTES) !== null
    && value.terminalId === undefined
    && value.data === undefined
    ? value as unknown as TerminalInputPayload
    : null;
};

const validateTerminalResize: Validator<TerminalResizePayload> = (payload) => {
  const value = isObj(payload) ? payload : null;
  return value
    && isBoundedStr(value.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH)
    && isBoundedStr(value.generation, MAX_TERMINAL_GENERATION_LENGTH)
    && isBoundedStr(value.viewerId, MAX_TERMINAL_VIEWER_ID_LENGTH)
    && isIntInRange(value.cols, MIN_TERMINAL_COLS, MAX_TERMINAL_COLS)
    && isIntInRange(value.rows, MIN_TERMINAL_ROWS, MAX_TERMINAL_ROWS)
    && value.terminalId === undefined
    ? value as unknown as TerminalResizePayload
    : null;
};

const validateTerminalHeartbeat: Validator<TerminalHeartbeatPayload> = (payload) => {
  const value = isObj(payload) ? payload : null;
  return value
    && isBoundedStr(value.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH)
    && isBoundedStr(value.viewerId, MAX_TERMINAL_VIEWER_ID_LENGTH)
    ? value as unknown as TerminalHeartbeatPayload
    : null;
};

const validateTerminalDetach: Validator<TerminalDetachPayload> = (payload) => {
  const value = isObj(payload) ? payload : null;
  return value
    && isBoundedStr(value.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH)
    && isBoundedStr(value.viewerId, MAX_TERMINAL_VIEWER_ID_LENGTH)
    ? value as unknown as TerminalDetachPayload
    : null;
};

const validateTerminalViewerEvent: Validator<TerminalViewerEventPayload> = (payload) => {
  const value = isObj(payload) ? payload : null;
  return value
    && isBoundedStr(value.viewerId, MAX_TERMINAL_VIEWER_ID_LENGTH)
    && isBoundedStr(value.attachmentId, MAX_TERMINAL_ATTACHMENT_ID_LENGTH)
    && validTerminalViewerEventInner(value.event)
    ? value as unknown as TerminalViewerEventPayload
    : null;
};

const validateTerminalResourceExit: Validator<TerminalResourceExitPayload> = (payload) => {
  const value = isObj(payload) ? payload : null;
  return value
    && isBoundedStr(value.terminalId, MAX_TERMINAL_ID_LENGTH)
    && isBoundedStr(value.generation, MAX_TERMINAL_GENERATION_LENGTH)
    && isBoundedStr(value.reason, 128)
    && optNum(value.code)
    && (value.code === undefined || Number.isInteger(value.code))
    ? value as unknown as TerminalResourceExitPayload
    : null;
};

export type TerminalEventType =
  | typeof MSG.terminalStreamStart
  | typeof MSG.terminalInput
  | typeof MSG.terminalResize
  | typeof MSG.terminalHeartbeat
  | typeof MSG.terminalDetach
  | typeof MSG.terminalViewerEvent
  | typeof MSG.terminalResourceExit;

export const TERMINAL_EVENT_PAYLOAD_VALIDATORS = {
  [MSG.terminalStreamStart]: validateTerminalStreamStart,
  [MSG.terminalInput]: validateTerminalInput,
  [MSG.terminalResize]: validateTerminalResize,
  [MSG.terminalHeartbeat]: validateTerminalHeartbeat,
  [MSG.terminalDetach]: validateTerminalDetach,
  [MSG.terminalViewerEvent]: validateTerminalViewerEvent,
  [MSG.terminalResourceExit]: validateTerminalResourceExit,
} satisfies Record<TerminalEventType, Validator<unknown>>;

export type TerminalEventPayloadFor<T extends TerminalEventType> = NonNullable<ReturnType<(typeof TERMINAL_EVENT_PAYLOAD_VALIDATORS)[T]>>;

export function parseTerminalEventPayload<T extends TerminalEventType>(type: T, payload: unknown): TerminalEventPayloadFor<T> | null {
  return (TERMINAL_EVENT_PAYLOAD_VALIDATORS[type] as unknown as Validator<TerminalEventPayloadFor<T>>)(payload);
}

export function parseDesktopEventPayload(_type: typeof MSG.desktopCancel, payload: unknown): DesktopCancelPayload | null {
  return validateDesktopCancel(payload);
}
