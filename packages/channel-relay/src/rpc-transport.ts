/**
 * Connector-side frame names for the unified RPC transport. They travel inside
 * the existing relay envelope, so no new protocol message type is required and
 * an older hub simply never sends them.
 */
export const RELAY_RPC_REQUEST_TYPE = "rpc.unified";
export const RELAY_RPC_EVENT_TYPE = "rpc.event";
export const RELAY_PLUGIN_ASSET_REQUEST_TYPE = "plugin.web.asset";
