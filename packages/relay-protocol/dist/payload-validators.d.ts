import { MSG, type DesktopCancelPayload, type DesktopPreparePayload, type TerminalDetachPayload, type TerminalHeartbeatPayload, type TerminalInputPayload, type TerminalOpenPayload, type TerminalResizePayload, type TerminalResyncPayload, type TerminalResourceExitPayload, type TerminalStreamStartPayload, type TerminalTakeControlPayload, type TerminalTerminatePayload, type TerminalViewerEventPayload } from "./messages.js";
export type Validator<T> = (payload: unknown) => T | null;
export type TunnelControlType = typeof MSG.terminalOpen | typeof MSG.terminalTakeControl | typeof MSG.terminalResync | typeof MSG.terminalTerminate | typeof MSG.desktopPrepare;
export declare const CONTROL_PAYLOAD_VALIDATORS: {
    "instance.terminal.open": Validator<TerminalOpenPayload>;
    "instance.terminal.take-control": Validator<TerminalTakeControlPayload>;
    "instance.terminal.resync": Validator<TerminalResyncPayload>;
    "instance.terminal.terminate": Validator<TerminalTerminatePayload>;
    "instance.desktop.prepare": Validator<DesktopPreparePayload>;
};
export type PayloadFor<T extends TunnelControlType> = NonNullable<ReturnType<(typeof CONTROL_PAYLOAD_VALIDATORS)[T]>>;
export declare function parseControlPayload<T extends TunnelControlType>(type: T, payload: unknown): PayloadFor<T> | null;
export type TerminalEventType = typeof MSG.terminalStreamStart | typeof MSG.terminalInput | typeof MSG.terminalResize | typeof MSG.terminalHeartbeat | typeof MSG.terminalDetach | typeof MSG.terminalViewerEvent | typeof MSG.terminalResourceExit;
export declare const TERMINAL_EVENT_PAYLOAD_VALIDATORS: {
    "instance.terminal.stream-start": Validator<TerminalStreamStartPayload>;
    "instance.terminal.input": Validator<TerminalInputPayload>;
    "instance.terminal.resize": Validator<TerminalResizePayload>;
    "instance.terminal.heartbeat": Validator<TerminalHeartbeatPayload>;
    "instance.terminal.detach": Validator<TerminalDetachPayload>;
    "instance.terminal.viewer-event": Validator<TerminalViewerEventPayload>;
    "instance.terminal.resource-exit": Validator<TerminalResourceExitPayload>;
};
export type TerminalEventPayloadFor<T extends TerminalEventType> = NonNullable<ReturnType<(typeof TERMINAL_EVENT_PAYLOAD_VALIDATORS)[T]>>;
export declare function parseTerminalEventPayload<T extends TerminalEventType>(type: T, payload: unknown): TerminalEventPayloadFor<T> | null;
export declare function parseDesktopEventPayload(_type: typeof MSG.desktopCancel, payload: unknown): DesktopCancelPayload | null;
