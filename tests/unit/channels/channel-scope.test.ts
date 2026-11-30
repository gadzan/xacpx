import { beforeAll, expect, test } from "bun:test";

import {
  buildDefaultTransportSession,
  getChannelIdFromChatKey,
  isLegacyWeixinChatKey,
  isSessionAliasVisibleInChannel,
  registerKnownChannelId,
  resolveAddressableAlias,
  resolveSessionAliasForInput,
  scopeDisplayAliasToInternal,
  toDisplaySessionAlias,
  toInternalSessionAlias,
} from "../../../src/channels/channel-scope";
import { ownedDirectSessionAlias } from "../../../src/domain/ids";

// After Phase C2, feishu is plugin-provided. These tests cover scope helpers
// for known channel ids; register feishu as a known id so the existing
// expectations continue to model the post-plugin-registration runtime state.
beforeAll(() => {
  registerKnownChannelId("feishu");
});

test("a Direct Conversation isolation key resolves to the relay channel", () => {
  // `bot` is the product kind, not a channel id, so there is no prefix to match
  // against the known set. Falling through to the weixin default would send a
  // Direct Bot turn to a channel that cannot render an interaction, and the
  // broker would cancel with a message that looks like an unsupported channel.
  expect(getChannelIdFromChatKey("bot:conv_1:topic_1")).toBe("relay");
  // An unrelated key with the same first segment is NOT a bot key.
  expect(getChannelIdFromChatKey("botzone:default:chat")).toBe("weixin");
  // And the ordinary channels are unaffected.
  expect(getChannelIdFromChatKey("feishu:default:oc_chat")).toBe("feishu");
  expect(getChannelIdFromChatKey("weixin:default:wxid_alice")).toBe("weixin");
  expect(getChannelIdFromChatKey("wxid_alice")).toBe("weixin");
});

test("extracts channel id from prefixed chat keys and treats legacy keys as weixin", () => {
  expect(getChannelIdFromChatKey("feishu:default:oc_chat")).toBe("feishu");
  expect(getChannelIdFromChatKey("weixin:default:wxid_alice")).toBe("weixin");
  expect(getChannelIdFromChatKey("wxid_alice")).toBe("weixin");
  expect(isLegacyWeixinChatKey("wxid_alice")).toBe(true);
  expect(isLegacyWeixinChatKey("feishu:default:oc_chat")).toBe(false);
});

test("registered plugin channel ids are recognized as chat key prefixes", () => {
  registerKnownChannelId("custom-review-channel");

  expect(getChannelIdFromChatKey("custom-review-channel:default:chat")).toBe("custom-review-channel");
  expect(getChannelIdFromChatKey("unknown-review-channel:default:chat")).toBe("weixin");
});

test("converts internal and display aliases", () => {
  expect(toInternalSessionAlias("feishu", "backend:codex")).toBe("feishu:backend:codex");
  expect(toInternalSessionAlias("weixin", "backend:codex")).toBe("weixin:backend:codex");
  expect(toDisplaySessionAlias("feishu:backend:codex")).toBe("backend:codex");
  expect(toDisplaySessionAlias("weixin:backend:codex")).toBe("backend:codex");
  expect(toDisplaySessionAlias("backend:codex")).toBe("backend:codex");
});

test("filters aliases visible in each channel", () => {
  expect(isSessionAliasVisibleInChannel("backend:codex", "weixin")).toBe(true);
  expect(isSessionAliasVisibleInChannel("weixin:backend:codex", "weixin")).toBe(true);
  expect(isSessionAliasVisibleInChannel("feishu:backend:codex", "weixin")).toBe(false);
  expect(isSessionAliasVisibleInChannel("backend:codex", "feishu")).toBe(false);
  expect(isSessionAliasVisibleInChannel("feishu:backend:codex", "feishu")).toBe(true);
});

test("the relay hub and the local web console share one session list", () => {
  registerKnownChannelId("relay");
  registerKnownChannelId("web");

  // Two doors onto one machine: which one opened a session is not something the
  // user should have to remember, so each must list the other's sessions.
  expect(isSessionAliasVisibleInChannel("relay:backend", "web")).toBe(true);
  expect(isSessionAliasVisibleInChannel("web:backend", "relay")).toBe(true);
  expect(isSessionAliasVisibleInChannel("relay:backend", "relay")).toBe(true);
  expect(isSessionAliasVisibleInChannel("web:backend", "web")).toBe(true);

  // The shared scope is closed: it does not leak into any other channel, whose
  // identical display aliases must stay separate accounts.
  expect(isSessionAliasVisibleInChannel("relay:backend", "feishu")).toBe(false);
  expect(isSessionAliasVisibleInChannel("feishu:backend", "web")).toBe(false);
  expect(isSessionAliasVisibleInChannel("weixin:backend", "web")).toBe(false);
});

test("resolves an alias stored under the other door's prefix", () => {
  const existing = ["relay:backend", "web:made-locally"];

  // Listing shows these sessions in both places, so every alias-addressed action
  // must resolve them too — otherwise a listed session cannot open its terminal.
  expect(resolveSessionAliasForInput("web", "backend", existing)).toBe("relay:backend");
  expect(resolveSessionAliasForInput("relay", "made-locally", existing)).toBe("web:made-locally");

  // An alias with no record keeps this channel's own prefix, so a new session is
  // created under the door the user is actually using.
  expect(resolveSessionAliasForInput("web", "brand-new", existing)).toBe("web:brand-new");

  // The shared scope stays closed: another channel never inherits its aliases.
  expect(resolveSessionAliasForInput("feishu", "backend", existing)).toBe("feishu:backend");
});

test("lookup from web/relay does not bind a weixin session of the same display name", () => {
  registerKnownChannelId("relay");
  registerKnownChannelId("web");
  const live = new Set(["backend", "relay:backend", "feishu:backend"]);
  const resolve = (candidate: string) => (live.has(candidate) ? candidate : undefined);

  // The dashboard lists `relay:backend` as display alias `backend`. Prompt,
  // cancel, and history recovery must not land on the WeChat session stored
  // under the bare name — listing already hides that record from this door.
  expect(resolveAddressableAlias("web", "backend", resolve)).toBe("relay:backend");
  expect(resolveAddressableAlias("relay", "backend", resolve)).toBe("relay:backend");

  // A foreign prefix is the same class of miss: the hub/web client must not
  // address a Feishu session by sending `feishu:backend`.
  expect(resolveAddressableAlias("web", "feishu:backend", resolve)).toBe("web:feishu:backend");
  expect(resolveAddressableAlias("relay", "feishu:backend", resolve)).toBe("relay:feishu:backend");

  // Weixin still finds its own unprefixed record, and a Direct Bot alias stays
  // reachable from the relay door that actually runs the turn.
  expect(resolveAddressableAlias("weixin", "backend", resolve)).toBe("backend");
  const botAlias = ownedDirectSessionAlias("bind_lookup");
  live.add(botAlias);
  expect(resolveAddressableAlias("web", botAlias, resolve)).toBe(botAlias);
  expect(resolveAddressableAlias("relay", botAlias, resolve)).toBe(botAlias);
});

test("resolves input aliases with legacy weixin preference", () => {
  expect(resolveSessionAliasForInput("weixin", "backend:codex", ["backend:codex"])).toBe("backend:codex");
  expect(resolveSessionAliasForInput("weixin", "backend:codex", [])).toBe("weixin:backend:codex");
  expect(resolveSessionAliasForInput("weixin", "backend:codex", ["weixin:backend:codex"])).toBe("weixin:backend:codex");
  expect(resolveSessionAliasForInput("feishu", "backend:codex", ["backend:codex"])).toBe("feishu:backend:codex");
  expect(resolveSessionAliasForInput("feishu", "backend:codex", [])).toBe("feishu:backend:codex");
  expect(resolveSessionAliasForInput("feishu", "feishu:backend:codex", [])).toBe("feishu:backend:codex");
});

test("scopes a display alias to an internal alias, leaving the default weixin channel unprefixed", () => {
  expect(scopeDisplayAliasToInternal("weixin", "fix-ci")).toBe("fix-ci");
  expect(scopeDisplayAliasToInternal("feishu", "fix-ci")).toBe("feishu:fix-ci");
  // Idempotent: an already-scoped alias must not be double-prefixed.
  expect(scopeDisplayAliasToInternal("feishu", "feishu:fix-ci")).toBe("feishu:fix-ci");
  expect(() => scopeDisplayAliasToInternal("feishu", "   ")).toThrow();
});

test("builds default transport session names per channel", () => {
  expect(buildDefaultTransportSession("weixin", "backend:codex")).toBe("backend:codex");
  expect(buildDefaultTransportSession("feishu", "backend:codex")).toBe("feishu:backend:codex");
  expect(buildDefaultTransportSession("dingtalk", "backend:codex")).toBe("dingtalk:backend:codex");
});
