import { defineRpc } from "./definitions.js";
import { s } from "./schema.js";

/**
 * IM channel status read contract (IM-008 / IM-007 B1).
 *
 * Deliberately NOT part of CORE_RPCS: this is an extensible plugin-namespace
 * read (`plugin.channel_status.list`, same family as `plugin.market.*`), so
 * the 59-entry core RPC count and the Wave 4A official snapshot are
 * untouched. The handler is bound to the local instance by construction;
 * Hub routing already selects the target instance under account ownership,
 * and `instanceId` in the input is accepted only for symmetry with the other
 * plugin reads — it never selects another machine from inside the instance.
 *
 * Every row reports observed facts only:
 * - `installed` — package present / factory registered (or a recorded load failure)
 * - `enabled` — config switch (channel level, then account level when present)
 * - `configured` — provider-owned completeness derivation; `null` = unknown
 * - `verification` — last explicit auth-verification result; B1 has no probe,
 *   so real channels report `unverified` until a runtime reports one
 * - `connection` — only runtime events may move it off `unknown`; being
 *   configured or registered is never reported as connected
 * - `verification`/`connection` facts are per-account: a fact sampled for
 *   account A is never copied onto account B's row
 * - `channelErrors` (snapshot level) — channel-level last start failure
 *   (`{ code, at }` by type); deliberately NOT an account verification
 *   verdict, and never a raw message
 */
export type ChannelInstalledState = "installed" | "not_installed" | "load_failed";

export type ChannelVerificationState =
  | { state: "unverified" }
  | { state: "verified"; verifiedAt: number }
  | { state: "failed"; verifiedAt: number; errorCode: string };

export type ChannelConnectionState =
  | { state: "unknown" }
  | {
      state: "connected" | "reconnecting" | "disconnected" | "conflict";
      errorCode?: string;
      retryAt?: number;
    };

export interface ChannelStatusRow {
  type: string;
  accountId: string | null;
  installed: ChannelInstalledState;
  enabled: boolean;
  configured: boolean | null;
  verification: ChannelVerificationState;
  connection: ChannelConnectionState;
}

export interface ChannelStatusSnapshot {
  generatedAt: number;
  channels: ChannelStatusRow[];
  /** Channel-level last start failures by type (desensitized codes only). */
  channelErrors: Record<string, { code: string; at: number }>;
}

const verificationSchema = s.union(
  s.object({ state: s.literal("unverified") }),
  s.object({ state: s.literal("verified"), verifiedAt: s.number().int().min(0) }),
  s.object({
    state: s.literal("failed"),
    verifiedAt: s.number().int().min(0),
    errorCode: s.string().min(1).max(100),
  }),
);

const connectionSchema = s.union(
  s.object({ state: s.literal("unknown") }),
  s.object({
    state: s.enum("connected", "reconnecting", "disconnected", "conflict"),
    errorCode: s.string().min(1).max(100).optional(),
    retryAt: s.number().int().min(0).optional(),
  }),
);

const channelStatusRowSchema = s.object({
  type: s.string().min(1).max(100),
  accountId: s.string().min(1).max(200).nullable(),
  installed: s.enum("installed", "not_installed", "load_failed"),
  enabled: s.boolean(),
  configured: s.boolean().nullable(),
  verification: verificationSchema,
  connection: connectionSchema,
});

const channelErrorSchema = s.object({ code: s.string().min(1).max(100), at: s.number().int().min(0) });

export const channelStatusListRpc = defineRpc(
  "plugin.channel_status.list",
  "channel-status",
  s.object({ instanceId: s.string().max(200).optional() }),
  s.object({
    generatedAt: s.number().int().min(0),
    channels: s.array(channelStatusRowSchema).max(1000),
    channelErrors: s.record(channelErrorSchema),
  }),
);
