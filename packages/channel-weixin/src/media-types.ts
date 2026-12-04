/** Media types are the core/plugin contract; no per-channel copy. */
export type {
  ChannelId,
  ChannelMediaAttachment,
  ChannelMediaKind,
  MaybeArray,
  OutboundChannelMedia,
} from "xacpx/plugin-api";
export { firstMediaOrUndefined, normalizeMediaArray } from "xacpx/plugin-api";
