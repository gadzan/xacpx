import { MSG, type ControlEventDto, type InstanceNoticePayload, type WebServerEvent } from "@ganglion/xacpx-relay-protocol";

import { LOCAL_INSTANCE_ID } from "./config.js";

/**
 * A missing key is global. `bot:` is a conversation. Anything else must belong to
 * this console.
 *
 * `relay:` is deliberately NOT admitted wholesale. The shared session scope makes
 * relay-prefixed sessions appear in this console's list, but a `relay:<accountId>`
 * key names a specific relay account, and several can run against one daemon —
 * forwarding all of them would stream another account's turns into this browser.
 * Session actions reach those sessions through alias resolution instead, which
 * maps a display alias onto the one stored record.
 *
 * `relay:agent-message:<alias>` is the exception: peer-triggered turns (Bot ↔ Bot,
 * Session → Bot) run under that key, and dropping them here would silently lose
 * every interconnect reply in this console. `topic_peer_*` stays hidden — that
 * filtering happens on the topic timeline, not on this chat-key gate.
 */
export function isLocalScope(chatKey: unknown): boolean {
  if (typeof chatKey !== "string" || chatKey.length === 0) return true;
  return chatKey.startsWith("web:") || chatKey.startsWith("bot:") || chatKey.startsWith("relay:agent-message:");
}

export function eventChatKey(type: string, payload: unknown): unknown {
  if (!payload || typeof payload !== "object") return undefined;
  if (type === MSG.instanceEvent) {
    const event = (payload as { event?: { chatKey?: unknown } }).event;
    return event?.chatKey;
  }
  return (payload as { chatKey?: unknown }).chatKey;
}

/** Unwrap a control-bridge event into the shape the dashboard already parses. */
export function toWebEvent(type: string, payload: unknown): WebServerEvent | null {
  if (type === MSG.instanceEvent) {
    const event = payload && typeof payload === "object" ? (payload as { event?: unknown }).event : undefined;
    if (!event || typeof event !== "object") return null;
    return { kind: "control-event", instanceId: LOCAL_INSTANCE_ID, event: event as ControlEventDto };
  }
  if (type === MSG.instanceNotice) {
    return { kind: "notice", instanceId: LOCAL_INSTANCE_ID, notice: payload as InstanceNoticePayload };
  }
  return null;
}
