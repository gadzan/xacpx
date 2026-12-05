# Yuanbao Channel

## Overview

`@ganglion/xacpx-channel-yuanbao` is the official Tencent Yuanbao channel plugin for xacpx. It connects over a long-lived WebSocket, uses custom signing, and routes messages through xacpx's command and session system. Replies are sent as linear text messages.

## Install

```bash
xacpx plugin add @ganglion/xacpx-channel-yuanbao
xacpx channel add yuanbao
xacpx restart
```

## Required options

Supply these credentials in `channels[].options` or via `xacpx channel add yuanbao`:

- `appKey`
- `appSecret`

Example configuration:

```jsonc
{
  "plugins": [
    { "name": "@ganglion/xacpx-channel-yuanbao", "version": "latest", "enabled": true }
  ],
  "channels": [
    {
      "id": "yuanbao",
      "type": "yuanbao",
      "enabled": true,
      "options": {
        "appKey": "your-app-key",
        "appSecret": "your-app-secret"
      }
    }
  ]
}
```

## Compatibility with existing configs

Existing configs that already have `channels[].type = "yuanbao"` remain valid after installing this plugin — no migration needed.

## Threads and concurrency

Each chat is bound to one Thread. An inbound prompt becomes a Turn on that Thread and runs through the kernel scheduler:

- Turns on the same Thread serialize through the WorkItem queue.
- Different chats own different Threads and can run concurrently.
- `/cancel` cancels the active Turn; it does not switch Threads.
- `/switch`, `/model`, and `/effort` change the next Turn target, not an in-flight Turn.

Yuanbao is a linear-text channel: a Turn's streamed output belongs to the chat that started it. There is no background-session replay, and `/sessions` is not a Web or Yuanbao route.
