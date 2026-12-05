# Feishu Channel

## Overview

`@ganglion/xacpx-channel-feishu` is the official Feishu channel plugin for xacpx. It connects to a Feishu self-built app and routes messages through xacpx's command and session system. Replies can be rendered as streaming interactive cards, static text messages, or a mix of both depending on chat type.

## Install

```bash
xacpx plugin add @ganglion/xacpx-channel-feishu
xacpx channel add feishu
xacpx restart
```

The channel requires a Feishu self-built app `appId` and `appSecret`.

## Required app credentials

Configure the channel with your Feishu app ID and secret:

```jsonc
{
  "channels": [
    {
      "id": "feishu",
      "type": "feishu",
      "options": {
        "appId": "cli_xxx",
        "appSecret": "yyy"
      }
    }
  ]
}
```

Or supply them via `xacpx channel add feishu --app-id cli_xxx --app-secret yyy`.

## Reply rendering modes

The channel supports three reply modes controlled by `options.replyMode`:

| Mode | Behavior |
|------|-----------|
| `"auto"` (default) | Streaming for direct (p2p) chats; static for groups. Group chats already present messages sequentially in a thread, so the multi-message static path stays simpler there. |
| `"streaming"` | The channel creates one CardKit v2 interactive card per turn and updates it in place: thinking → streaming → complete (or aborted/error). Output appears progressively in a single message slot. |
| `"static"` | Every `reply()` chunk plus the final agent response are sent as separate text messages, each replying to the user's incoming message. |

Set globally:

```jsonc
{
  "channels": [
    {
      "id": "feishu",
      "type": "feishu",
      "options": {
        "appId": "cli_xxx",
        "appSecret": "yyy",
        "replyMode": "streaming"
      }
    }
  ]
}
```

Or per account:

```jsonc
{
  "options": {
    "replyMode": "streaming",
    "accounts": {
      "main":   { "appId": "...", "appSecret": "...", "replyMode": "streaming" },
      "legacy": { "appId": "...", "appSecret": "...", "replyMode": "static" }
    }
  }
}
```

## Streaming cards

While streaming, the card uses two CardKit endpoints intelligently:

- `cardElement.content` for pure-text deltas — smaller payload, native typewriter animation.
- Full `card.update` on state transitions, image-key arrival, reasoning panel toggles, and the final state.

Final-state cards display the elapsed turn time in the footer (e.g. `Done · 3.4s`). Live streaming cards also show a ticking elapsed footer (`⏳ Processing... 8.2s`) so long-running tasks provide a continuous time signal.

> Status strings shown below are the English locale (`config.language: "en"`). Under `"zh"` the card shows the Chinese equivalents (`Done` → `已完成`, `Processing...` → `处理中...`, `Stopped` → `已停止`, etc.).

Models that emit `<think>...</think>` / `<thinking>...</thinking>` blocks (or a `Reasoning:\n_…_` prefix) have the reasoning rendered above the answer in a separate notation-sized block, with a horizontal divider before the answer body.

Markdown image URLs (`![alt](https://...)`) are resolved to Feishu `image_key` references on the fly so the card renders images inline. URLs that do not resolve within the configurable timeout are stripped.

The streaming card terminates gracefully on daemon shutdown: SIGINT/SIGTERM/`beforeExit` drives every in-flight card to its `Stopped` state before the process exits. A killed xacpx daemon no longer leaves cards stuck at `Processing...` in the user's Feishu chat.

### Required bot scopes

Streaming mode requires the bot to have **`cardkit:card:write`** plus **`im:message:send_as_bot`** scopes. If the initial `cardkit.v1.card.create` call fails (most commonly: missing scope), the channel logs `feishu.streaming.fallback` and falls back to the static path for that turn. When the failure is a Feishu permission error (code `99991672`), the grant URL is also sent to the user once per 5-minute cooldown.

## Tool call rendering

When `channel.replyMode: "verbose"` — the xacpx session reply mode (config path `channel.replyMode`, values `stream` / `final` / `verbose`), which is separate from Feishu's `options.replyMode` (auto / streaming / static) documented above — is paired with streaming mode, tool calls are rendered as a collapsible **🔧 Tool calls (N)** panel above the answer body instead of inline text segments. Each step shows:

- Status: ✅ / ⏳ / ❌
- Kind icon: 📖 read · 🔍 search · 💻 execute · ✏️ edit · 🧠 think · 🔧 other
- Tool name
- A one-line summary derived from the call's input (e.g. file path, command, search pattern)
- Duration once finished

The streaming card consumes the structured tool-use side-channel by registering an `onToolEvent` callback. The transport defaults to `toolEventMode: "structured"` whenever a handler is provided, so events flow into the collapsible card panel instead of the legacy text bubbles.

Static mode keeps the legacy inline behavior — each tool call appears as its own text message.

## Cancellation

While the agent is processing, the user can send any of: `stop`, `/stop`, `abort`, `停止` ("stop"), `取消` ("cancel"), etc. The channel:

1. Aborts the per-turn `AbortController`, which the router forwards to `transport.cancel()` so the underlying `acpx` process is interrupted.
2. Renders a `Stopped` final state on the streaming card, or sends a `Stopped current task.` reply in static mode.
3. Removes the typing reaction added to the user's original message.

`/cancel [runId]` targets the active Turn; the alias form and fuzzy session resolution were removed with the old Session model.

## Background execution semantics

Each chat is bound to one Thread. An inbound prompt becomes a Turn on that Thread and runs through the kernel scheduler:

- Turns on the same Thread serialize through the WorkItem queue.
- Different chats own different Threads and can run concurrently.
- `/cancel` cancels the active Turn; it does not switch Threads.
- Switching models/agents (`/switch`, `/model`, `/effort`) changes the next Turn target, not an in-flight Turn.

Feishu uses card-based progress. The streaming card belongs to the current Turn; there is no separate background-session card to switch back to, and `/sessions` is not a Web or Feishu route.

## Permissions and fallback behavior

The channel surfaces missing-scope errors automatically: when the Feishu API returns a permission error, the bot extracts the missing scope from the grant URL and sends that URL to the user (once per 5-minute cooldown), so the exact scope your app needs is reported at runtime.

Two scopes are explicitly required by the channel's reply paths:

| Scope | Required for |
| --- | --- |
| `im:message:send_as_bot` | Sending replies (all reply modes) |
| `cardkit:card:write` | Streaming card creation and updates |

Beyond these, the bot also needs the standard Feishu message-receiving scopes for the chat types you use (typically the direct-message and group-message read scopes). Configure these in the Feishu developer console; the channel's runtime grant prompt will name any that are missing.

If `cardkit:card:write` is missing, the channel automatically falls back to static mode for that turn and logs `feishu.streaming.fallback`. A grant URL is sent to the user on the first failure within each 5-minute window.

## Configuration examples

Minimal configuration (static mode):

```jsonc
{
  "plugins": [
    { "name": "@ganglion/xacpx-channel-feishu", "version": "latest", "enabled": true }
  ],
  "channels": [
    {
      "id": "feishu",
      "type": "feishu",
      "enabled": true,
      "options": {
        "appId": "cli_xxx",
        "appSecret": "yyy"
      }
    }
  ]
}
```

Streaming mode with mention requirement:

```jsonc
{
  "channels": [
    {
      "id": "feishu",
      "type": "feishu",
      "enabled": true,
      "options": {
        "appId": "cli_xxx",
        "appSecret": "yyy",
        "replyMode": "streaming",
        "requireMention": true
      }
    }
  ]
}
```

`requireMention: true` means the bot only processes group messages that explicitly @-mention the bot. Direct messages are always processed regardless of this setting.
