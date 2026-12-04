/** Discord keeps longer retention than the shared 12h default. */
import { MessageDedup as SharedMessageDedup } from "xacpx/plugin-api";
import type { MessageDedupOptions } from "xacpx/plugin-api";

export { isMessageExpired } from "xacpx/plugin-api";
export type { MessageDedupOptions } from "xacpx/plugin-api";

export class MessageDedup extends SharedMessageDedup {
  constructor(options: MessageDedupOptions = {}) {
    super({ ttlMs: 24 * 60 * 60 * 1000, maxEntries: 10_000, ...options });
  }
}
