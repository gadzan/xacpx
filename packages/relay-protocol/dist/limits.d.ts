export declare const STATE_SYNC_TEXT_CAP: number;
/** Ordered activity entries retained for one recovered running turn. */
export declare const STATE_SYNC_PARTS_CAP = 1000;
export declare const MAX_TOOL_STEPS = 200;
/** Upper bound on a single structured Group `members` target.
 *
 *  This is a mutual-exclusion budget, not a Group-size limit: one Run may not
 *  pin more than this many Bots at once, so `everyone` — which expands to the
 *  ELIGIBLE membership (live Group membership filtered by the Bot being
 *  enabled) — must respect the same ceiling or a Group with 65 enabled members
 *  would be addressable as `everyone` but not as an explicit `members` list.
 *  Group membership itself stays unbounded here, and disabled members never
 *  count toward the budget because they never get a MemberTurn: a Group larger
 *  than this is usable through sequential explicit member subsets when many
 *  members are enabled, while `everyone` is refused with `target_too_large`
 *  once its eligible probe set exceeds the budget. */
export declare const MAX_GROUP_TARGET_MEMBERS = 64;
/** Roundtable bounds (design §5.3). Mirrored by the daemon's
 *  `conversation-roundtable.ts`; the wire refuses anything either side would
 *  truncate, so an over-limit plan never reaches accept. */
export declare const MAX_ROUNDTABLE_ROUNDS = 3;
export declare const MAX_ROUNDTABLE_MEMBER_TURNS = 24;
export declare const MAX_BOT_ID_LENGTH = 128;
export declare const REASONING_CAP = 16000;
/** How long a finished turn may wait for its persistence ack. The CONNECTOR evicts
 *  `pendingFinished` entries older than this (state-mirror), and the hub's maintenance
 *  prunes recovery receipts past it + a clock-skew grace (packages/relay/maintenance.ts).
 *  The two sides MUST share this horizon: if the hub pruned a receipt while its entry
 *  could still be re-delivered, a reconnect after a long idle would re-append the same
 *  reply as a duplicate. The connector drops the entry first, so the receipt is never
 *  needed past this age (the grace absorbs delivery delay + clock skew between the two
 *  hosts). */
export declare const RECOVERY_RETENTION_MS: number;
export declare const MAX_TERMINAL_REQUEST_ID_LENGTH = 128;
export declare const MAX_TERMINAL_ID_LENGTH = 128;
export declare const MAX_TERMINAL_ATTACHMENT_ID_LENGTH = 128;
export declare const MAX_TERMINAL_GENERATION_LENGTH = 128;
export declare const MAX_TERMINAL_SESSION_ALIAS_LENGTH = 256;
export declare const MAX_TERMINAL_VIEWER_ID_LENGTH = 128;
export declare const MAX_TERMINAL_ERROR_MESSAGE_LENGTH = 512;
export declare const MIN_TERMINAL_COLS = 1;
export declare const MAX_TERMINAL_COLS = 500;
export declare const MIN_TERMINAL_ROWS = 1;
export declare const MAX_TERMINAL_ROWS = 300;
/** Decoded input frame cap. */
export declare const MAX_TERMINAL_INPUT_BYTES: number;
/** Fixed decoded rebase chunk size. */
export declare const TERMINAL_REBASE_CHUNK_BYTES: number;
/** Single rebase keyframe cap. */
export declare const MAX_TERMINAL_REBASE_TOTAL_BYTES: number;
/** Per-attachment outbound queue cap before the recovery stream is closed. */
export declare const MAX_TERMINAL_ATTACHMENT_QUEUE_BYTES: number;
/** Hub → connector terminal RPC deadline (open / take-control / resync / terminate). */
export declare const TERMINAL_HUB_REQUEST_TIMEOUT_MS = 45000;
/**
 * Browser → hub terminal RPC deadline. Must be strictly longer than
 * `TERMINAL_HUB_REQUEST_TIMEOUT_MS` so a slow open cannot bind an attachment
 * after the browser has already dropped the pending request.
 */
export declare const TERMINAL_RPC_TIMEOUT_MS = 60000;
/** RMUX kill confirmation wait inside terminate. */
export declare const TERMINAL_KILL_CONFIRM_TIMEOUT_MS = 5000;
/** Max capability strings accepted on instance register/auth. */
export declare const MAX_CAPABILITIES = 32;
/** Max length of a single capability string. */
export declare const MAX_CAPABILITY_LENGTH = 128;
/** Browser → hub desktop-open request id. */
export declare const MAX_DESKTOP_REQUEST_ID_LENGTH = 128;
/** Hub-minted desktop stream identity (prepare payload, cancel payload, web DTOs). */
export declare const MAX_DESKTOP_STREAM_ID_LENGTH = 128;
/** Hub-minted single-use desktop ticket (prepare payload + binary wsPath query). */
export declare const MAX_DESKTOP_TICKET_LENGTH = 128;
/** `desktop-opened` wsPath (`/desktop/observe?ticket=…`); tickets stay opaque in the query. */
export declare const MAX_DESKTOP_WS_PATH_LENGTH = 512;
export declare const MAX_DESKTOP_ERROR_MESSAGE_LENGTH = 512;
export declare const MAX_DESKTOP_CREDENTIAL_FIELD_BYTES = 63;
/** Single-use desktop ticket TTL (hub ticket store + `expiresAt` stamped on prepare). */
export declare const DESKTOP_TICKET_TTL_MS = 60000;
/** Hub → connector `instance.desktop.prepare` deadline. Far below the 120s generic
 *  agent RPC timeout: a hung RFB probe must fail fast, not pin a stream slot. */
export declare const DESKTOP_HUB_REQUEST_TIMEOUT_MS = 10000;
/**
 * Browser → hub desktop RPC deadline. Must be strictly longer than
 * `DESKTOP_HUB_REQUEST_TIMEOUT_MS` so a slow prepare cannot bind a stream
 * after the browser has already dropped the pending request.
 */
export declare const DESKTOP_RPC_TIMEOUT_MS = 15000;
/** v1 single-viewer: at most one active/preparing desktop stream per instance. */
export declare const DESKTOP_MAX_STREAMS_PER_INSTANCE = 1;
/** Hub-wide cap on concurrent active desktop streams per account. */
export declare const DESKTOP_MAX_STREAMS_PER_ACCOUNT = 8;
/** Desktop binary WebSocket max inbound frame (hub + connector). Framebuffer never enters JSON. */
export declare const DESKTOP_WS_MAX_PAYLOAD_BYTES: number;
/** Connector single TCP read/forward chunk between loopback RFB and the binary WS. */
export declare const DESKTOP_TCP_CHUNK_BYTES: number;
/** Destination bufferedAmount that pauses the source side (TCP pause / WS backpressure). */
export declare const DESKTOP_BUFFERED_SOFT_PAUSE_BYTES: number;
/** Destination bufferedAmount that closes both sides (hub never queues unbounded). */
export declare const DESKTOP_BUFFERED_HARD_CLOSE_BYTES: number;
/** Upper bound on `conversations.router.command`. The wire rejects anything longer
 *  before the config layer parses it, so an overlong path can never be persisted. */
export declare const ROUTER_COMMAND_MAX_LENGTH = 4096;
/** Legal environment variable name for `conversations.router.authEnv`. The wire bounds
 *  the length only (the pattern's ceiling is 128 characters); the pattern itself is a
 *  semantic check that stays in `parseConversationsConfig`. */
export declare const ROUTER_AUTH_ENV_PATTERN: RegExp;
/** Max base64 wire length that can decode to `maxDecodedBytes` (with padding). */
export declare function maxBase64EncodedLength(maxDecodedBytes: number): number;
export declare const MAX_REMOTE_ID_LENGTH = 256;
export declare const MAX_REMOTE_SESSION_ID_LENGTH = 512;
export declare const MAX_REMOTE_AGENT_LENGTH = 256;
export declare const MAX_REMOTE_MODEL_LENGTH = 512;
export declare const MAX_REMOTE_HANDOFF_CHARS = 100000;
export declare const MAX_REMOTE_PROMPT_CHARS: number;
export declare const MAX_REMOTE_EVENT_TEXT_CHARS: number;
export declare const MAX_REMOTE_PARAMS_BYTES: number;
export declare const MAX_REMOTE_SEQ: number;
export declare const REMOTE_SESSION_LEASE_TTL_MS: number;
export declare const REMOTE_SESSION_MAX_LEASES = 10000;
