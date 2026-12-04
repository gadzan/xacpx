/** Media storage is core-owned; see `xacpx/plugin-api`'s Channel Kit media. */
export {
  DEFAULT_ATTACHMENT_MAX_BYTES,
  DEFAULT_IMAGE_MAX_BYTES,
  DEFAULT_MAX_ATTACHMENTS_PER_MESSAGE,
  DEFAULT_MEDIA_RETENTION_MS,
  RuntimeMediaStore,
  sanitizeMediaFileName,
} from "xacpx/plugin-api";
export type { RuntimeMediaStoreOptions, SaveMediaBufferInput } from "xacpx/plugin-api";
