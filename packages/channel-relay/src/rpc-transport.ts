/**
 * Connector-side frame names for the unified RPC, plugin asset, Web Shell,
 * and RPC schema transports. They travel inside the existing relay envelope.
 */
export const RELAY_RPC_REQUEST_TYPE = "rpc.unified";
export const RELAY_RPC_EVENT_TYPE = "rpc.event";
export const RELAY_PLUGIN_ASSET_REQUEST_TYPE = "plugin.web.asset";
export { RPC_SCHEMA_REQUEST_TYPE, WEB_SHELL_ASSET_REQUEST_TYPE } from "@ganglion/xacpx-relay-protocol";
