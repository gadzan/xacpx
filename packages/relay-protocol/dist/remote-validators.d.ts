import { MSG, type RemoteExecCallPayload, type RemoteAgentsListResult, type RemoteSessionEventPayload, type RemoteSessionRequestPayload } from "./messages.js";
/** Remote wire frames are instance-scoped (not browser ControlRpcType). */
export type RemoteSessionRequestType = typeof MSG.remoteSessionOpen | typeof MSG.remoteSessionPrompt | typeof MSG.remoteSessionCancel | typeof MSG.remoteSessionClose | typeof MSG.remoteSessionSetModel | typeof MSG.remoteSessionSetEffort | typeof MSG.remoteModelCatalogRead | typeof MSG.remoteAgentsList | typeof MSG.remoteSessionNativeHistory;
export type RemoteReverseType = typeof MSG.remoteExecCall | typeof MSG.remoteSessionEvent;
/** Validate the B-side directory result without guessing a driver when omitted. */
export declare function parseRemoteAgentsListResult(value: unknown): RemoteAgentsListResult | null;
export declare function parseRemoteSessionPayload(type: RemoteSessionRequestType, payload: unknown): RemoteSessionRequestPayload | null;
export declare function isRemoteSessionRequestType(type: string): type is RemoteSessionRequestType;
export declare function parseRemoteExecCallPayload(payload: unknown): RemoteExecCallPayload | null;
export declare function parseRemoteSessionEventPayload(payload: unknown): RemoteSessionEventPayload | null;
