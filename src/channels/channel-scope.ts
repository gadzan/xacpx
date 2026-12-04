import { isProductOwnedSessionAlias } from "../domain/ids.js";

const KNOWN_CHANNEL_IDS = new Set<string>();

export function registerKnownChannelId(channelId: string): void {
  const normalized = channelId.trim();
  if (!normalized || normalized.includes(":")) {
    throw new Error("channel id must be non-empty and must not contain ':'");
  }
  KNOWN_CHANNEL_IDS.add(normalized);
}

export function listKnownChannelIds(): string[] {
  return Array.from(KNOWN_CHANNEL_IDS);
}

/** Remove a plugin-provided channel id from the known-channel report. */
export function unregisterKnownChannelId(channelId: string): void {
  KNOWN_CHANNEL_IDS.delete(channelId.trim());
}

/**
 * Which channel a chatKey belongs to.
 *
 * A Direct Conversation isolation key (`bot:<conversationId>:<topicId>`) does not
 * start with a channel id — `bot` is the product kind, not a channel. It resolves
 * to the relay channel, because a Direct Bot turn is reached through the relay
 * connector and its card-callback channel.
 *
 * The relay id is handled here as a PREFIX RULE rather than an entry in
 * `KNOWN_CHANNEL_IDS`: that set reports which channels are registered before
 * plugins load, and pre-registering relay there would claim the channel exists
 * without its plugin. The rule only affects routing, not the built-in report.
 *
 * Falling through to "weixin" would be a silent misroute: the request would reach
 * a channel that cannot render the interaction, and the broker would cancel with
 * "channel cannot render form elicitation" — a fail-closed result, but one that
 * looks like an unsupported channel rather than a routing bug.
 */
export function getChannelIdFromChatKey(chatKey: string): string {
  if (chatKey.startsWith("bot:")) return "relay";
  const first = chatKey.split(":", 1)[0];
  return first && KNOWN_CHANNEL_IDS.has(first) ? first : "weixin";
}

export function isLegacyWeixinChatKey(chatKey: string): boolean {
  return getChannelIdFromChatKey(chatKey) === "weixin" && !chatKey.startsWith("weixin:");
}

export function toInternalSessionAlias(channelId: string, displayAlias: string): string {
  const normalized = displayAlias.trim();
  if (normalized.length === 0) {
    throw new Error("display session alias must be non-empty");
  }
  if (normalized.startsWith(`${channelId}:`)) {
    return normalized;
  }
  return `${channelId}:${normalized}`;
}

export function toDisplaySessionAlias(internalAlias: string): string {
  const [first, ...rest] = internalAlias.split(":");
  if (first && (first === "weixin" || KNOWN_CHANNEL_IDS.has(first)) && rest.length > 0) {
    return rest.join(":");
  }
  return internalAlias;
}

/**
 * Channels that present the same session list to the user.
 *
 * The relay hub and the local web console are two doors onto one machine: a
 * session created in either must be visible in both. Which door opened it is an
 * implementation detail, not something the user should have to remember, so
 * their aliases stay channel-prefixed (the prefix is the transport session name
 * and must not be rewritten) but the visibility rule treats the pair as one
 * scope.
 *
 * Every other channel keeps its own prefix: Feishu, Discord and Yuanbao are
 * separate accounts, where an identical display alias must not collide.
 */
const SHARED_SESSION_SCOPE: ReadonlySet<string> = new Set(["relay", "web"]);

/**
 * Whether a live session key is addressable from `channelId`.
 *
 * Listing already uses `isSessionAliasVisibleInChannel`. Lookup must apply the
 * same rule: a weixin session is stored unprefixed, so a bare `resolve(alias)`
 * hit is the weixin record, and the relay/web doors would otherwise prompt,
 * cancel, or recover history against the WeChat session that happens to share
 * the display name the dashboard just showed.
 *
 * Product-owned Direct/Group aliases (`brt_…`) are also stored unprefixed, but
 * they are the join key for a Conversation binding reached through relay/web,
 * so they stay addressable from those doors.
 *
 * `relay` / `web` prefixes are a routing rule, not a built-in report, so they
 * may be absent from `KNOWN_CHANNEL_IDS` until the plugin loads. Treat them as
 * in-scope here the same way listing treats the shared session list.
 */
function liveAliasIsAddressable(alias: string, channelId: string): boolean {
  if (isProductOwnedSessionAlias(alias)) return true;
  if (isSessionAliasVisibleInChannel(alias, channelId)) return true;
  const [first] = alias.split(":", 1);
  if (first && SHARED_SESSION_SCOPE.has(first) && alias.startsWith(`${first}:`)) {
    return sessionScopeFor(channelId) === "relay";
  }
  return false;
}

/**
 * Internal alias for `displayAlias` addressed from `channelId`, preferring a live
 * record over a guessed prefix.
 *
 * The functions above answer "what should the key be"; this one answers "which key
 * already exists", which is what every lookup needs. Inside the shared scope the
 * stored record may carry the sibling's prefix, so a lookup that only tries this
 * channel's own form misses a session the list just showed.
 *
 * A live hit is accepted only when that record is visible in this channel
 * (or is a product-owned Direct/Group alias). Weixin sessions are stored
 * unprefixed, so taking any bare `resolve(alias)` would bind a dashboard
 * prompt to the WeChat session of the same display name.
 *
 * `resolve` tests whether a candidate alias names a live session; callers pass the
 * session service lookup so this file stays free of that dependency.
 */
export function resolveAddressableAlias(
  channelId: string,
  displayAlias: string,
  resolve: (candidate: string) => string | undefined,
): string {
  const normalized = displayAlias.trim();
  if (normalized.length === 0) return scopeDisplayAliasToInternal(channelId, normalized);
  const take = (candidate: string | undefined): string | undefined => {
    if (!candidate) return undefined;
    return liveAliasIsAddressable(candidate, channelId) ? candidate : undefined;
  };
  // An already-scoped alias names its own channel; never re-scope it — but only
  // when that channel shares this door's session list. A `feishu:…` key from
  // web/relay is a foreign session, not a sibling.
  const [first] = normalized.split(":", 1);
  if (first && (KNOWN_CHANNEL_IDS.has(first) || SHARED_SESSION_SCOPE.has(first))) {
    if (liveAliasIsAddressable(normalized, channelId)) {
      return take(resolve(normalized)) ?? normalized;
    }
  } else {
    const direct = take(resolve(normalized));
    if (direct) return direct;
  }
  const scoped = scopeDisplayAliasToInternal(channelId, normalized);
  const scopedHit = take(resolve(scoped));
  if (scopedHit) return scopedHit;
  const siblingChannel = sharedScopeSibling(channelId);
  if (siblingChannel) {
    const siblingAlias = toInternalSessionAlias(siblingChannel, normalized);
    const siblingHit = take(resolve(siblingAlias));
    if (siblingHit) return siblingHit;
  }
  return scoped;
}

/** The scope a channel's session list belongs to; itself unless it shares one. */
function sessionScopeFor(channelId: string): string {
  return SHARED_SESSION_SCOPE.has(channelId) ? "relay" : channelId;
}

/**
 * The other channel in this channel's shared session scope, if it has one.
 *
 * `relay` and `web` see the same sessions, so an alias stored under one prefix
 * must be findable from the other. Channels outside the set have no sibling:
 * their display aliases are separate accounts and must never cross.
 */
function sharedScopeSibling(channelId: string): string | undefined {
  if (!SHARED_SESSION_SCOPE.has(channelId)) return undefined;
  for (const id of SHARED_SESSION_SCOPE) {
    if (id !== channelId) return id;
  }
  return undefined;
}

export function isSessionAliasVisibleInChannel(alias: string, channelId: string): boolean {
  const [first] = alias.split(":", 1);
  if (first && KNOWN_CHANNEL_IDS.has(first)) {
    return sessionScopeFor(first) === sessionScopeFor(channelId);
  }
  return sessionScopeFor(channelId) === "weixin";
}

export function resolveSessionAliasForInput(
  channelId: string,
  displayAlias: string,
  existingAliases: Iterable<string>,
): string {
  const normalized = displayAlias.trim();
  if (normalized.length === 0) {
    throw new Error("display session alias must be non-empty");
  }
  if (normalized.startsWith(`${channelId}:`)) {
    return normalized;
  }
  const scopedAlias = toInternalSessionAlias(channelId, normalized);
  for (const alias of existingAliases) {
    if (alias === scopedAlias) return scopedAlias;
  }
  // The relay hub and the local web console share one session list, so an alias
  // created through the other door must resolve here too. Without this, listing
  // shows a session that every alias-addressed action then fails to find: opening
  // a terminal resolves `web:<alias>` for a record stored as `relay:<alias>`,
  // gets no match, and the open is refused.
  //
  // The stored record keeps its own prefix — that prefix is the transport session
  // name — so this returns the sibling alias rather than a new one.
  const siblingChannel = sharedScopeSibling(channelId);
  if (siblingChannel) {
    const siblingAlias = toInternalSessionAlias(siblingChannel, normalized);
    for (const alias of existingAliases) {
      if (alias === siblingAlias) return siblingAlias;
    }
  }
  // A Direct Conversation product alias is stored UNscoped, so the channel-
  // scoped form can never match and the fallback below must look for the bare
  // alias instead of returning a key no record has.
  //
  // This is not a convenience for one caller: the alias is how a Conversation
  // binding addresses its session, and the chatKey of that turn maps to the
  // relay channel. Scoping it produces `relay:brt_…`, and every prompt on the
  // turn then fails with `session "brt_…" does not exist` — the bot turn can
  // never run, so the elicitation path behind it is unreachable.
  if (isProductOwnedSessionAlias(normalized)) {
    for (const alias of existingAliases) {
      if (alias === normalized) return alias;
    }
    // No record yet: the bare alias is still the right key, because that is
    // where the record will be created.
    return normalized;
  }
  if (channelId === "weixin") {
    for (const alias of existingAliases) {
      if (alias === normalized) return alias;
    }
  }
  return scopedAlias;
}

/**
 * Internal alias for a display alias entered in `channelId`. The default
 * channel (weixin) stays unprefixed for backwards compatibility; every other
 * channel is namespaced as `channelId:alias`. Idempotent — an already-scoped
 * alias is not double-prefixed. This is the single home for the rule that
 * handlers must not re-implement inline.
 */
export function scopeDisplayAliasToInternal(channelId: string, displayAlias: string): string {
  const normalized = displayAlias.trim();
  if (normalized.length === 0) {
    throw new Error("display session alias must be non-empty");
  }
  if (channelId === "weixin") return normalized;
  // A Direct Conversation product alias (`brt_<bindingId>`) is ALREADY the internal
  // alias and must never be re-prefixed.
  //
  // It is not a channel-scoped display alias: the product mints it unscoped
  // (`ownedDirectSessionAlias`), and the session record is stored under exactly
  // that key. Scoping it with the chatKey's channel id — which for a Direct Bot
  // turn is `relay` — produces `relay:brt_…`, a key that no record ever had, so
  // every prompt on that turn fails with `session "brt_…" does not exist`.
  //
  // This is not a naming coincidence to be tidied later: the alias is a durable
  // join key between a Conversation binding and its session, and the product's
  // own naming is the only one that matches the stored record.
  if (isProductOwnedSessionAlias(normalized)) return normalized;
  return toInternalSessionAlias(channelId, normalized);
}

export function buildDefaultTransportSession(channelId: string, displayAlias: string): string {
  const normalized = displayAlias.trim();
  if (normalized.length === 0) {
    throw new Error("display session alias must be non-empty");
  }
  return channelId === "weixin" ? normalized : toInternalSessionAlias(channelId, normalized);
}
