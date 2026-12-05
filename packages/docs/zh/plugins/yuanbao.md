# 元宝频道

## 概述

`@ganglion/xacpx-channel-yuanbao` 是 xacpx 的官方腾讯元宝频道插件。它通过长连接 WebSocket 接入，使用自定义签名，将消息路由至 xacpx 的命令与会话系统。回复以线性文本消息发送。

## 安装

```bash
xacpx plugin add @ganglion/xacpx-channel-yuanbao
xacpx channel add yuanbao
xacpx restart
```

## 必填选项

在 `channels[].options` 中提供以下凭据，或通过 `xacpx channel add yuanbao` 传入：

- `appKey`
- `appSecret`

配置示例：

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

## 与现有配置的兼容性

已有 `channels[].type = "yuanbao"` 的配置在安装此插件后仍然有效，无需迁移。

## Thread 与并发

每个聊天绑定一个 Thread。入站 prompt 成为该 Thread 上的 Turn，由内核调度器执行：

- 同一 Thread 的 Turn 通过 WorkItem 队列串行。
- 不同聊天拥有不同 Thread，可以并发运行。
- `/cancel` 取消当前活跃 Turn，不切换 Thread。
- `/switch`、`/model`、`/effort` 只改下一轮目标，不改运行中的 Turn。

元宝是线性文本频道：Turn 的流式输出属于发起它的聊天。没有后台会话回放，`/sessions` 也不是 Web 或元宝路由。
