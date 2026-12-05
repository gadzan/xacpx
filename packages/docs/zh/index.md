---
layout: home

hero:
  name: xacpx
  text: 本地优先的 AI 编程工作台
  tagline: 多 Agent、多机器、Thread 内无缝热切 —— 一个 Cordis 内核，一个原生 ACP 引擎。
  actions:
    - theme: brand
      text: 快速开始
      link: /zh/guide/getting-started
    - theme: alt
      text: 跨机 Relay
      link: /zh/guide/relay-self-hosting
    - theme: alt
      text: 在 GitHub 查看
      link: https://github.com/gadzan/xacpx

features:
  - icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="18" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>'
    title: Multi-Agent Workbench
    details: 多 Thread 分屏、Direct Thread、Agent 群组与圆桌协作、Trace 执行追踪、Git Worktree 隔离、终端与桌面视图。
    link: /zh/guide/group-usage
    linkText: 探索工作台
  - icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="7" height="6" rx="1.5"/><rect x="15" y="14" width="7" height="6" rx="1.5"/><path d="M9 7h5a4 4 0 0 1 4 4v3"/><path d="m15 11 3 3 3-3"/></svg>'
    title: Multi-Machine Remote Agent
    details: 代码与文件留在本机 A，Agent 进程与模型额度运行在远端 B，通过 Relay 加密直连。
    link: /zh/guide/relay-self-hosting
    linkText: 连接多台机器
  - icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h11"/><path d="m12 4 3 3-3 3"/><path d="M20 17H9"/><path d="m12 14-3 3 3 3"/><circle cx="4" cy="7" r="2"/><circle cx="20" cy="17" r="2"/></svg>'
    title: Seamless In-Thread Switching
    details: 在同一 Thread 内切换模型、Agent 或执行机器。Thread 不变，只移动下一轮的执行目标。
    link: /zh/guide/getting-started#thread-内无缝热切
    linkText: 不丢上下文地切换
  - icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m8 6-6 6 6 6"/><path d="m16 6 6 6-6 6"/><path d="m14 3-4 18"/></svg>'
    title: Native ACP + Plugin Kernel
    details: 一个进程内原生 ACP 引擎与一个 Cordis 插件内核。Claude Code、Codex、OMP、Gemini、OpenCode 保持一等支持；微信、飞书、Discord、元宝是可选插件。
    link: /zh/plugins/weixin
    linkText: 查看微信插件
---

## 让 Agent 工作，而不是操作工具

xacpx 是一个开源工作台，用于跨项目、跨机器运行真正的 Agent 工作。它不是聊天桥接层，也不依赖外部 `acpx` CLI。所有对话都是同一个 SQLite 存储里的 Thread；Cordis 内核持有服务、插件、RPC 与进程内运行时。运行时直接使用 ACP，让流式输出、工具事件、权限、模型控制与原生会话复用都是一等能力。

## 一分钟快速开始

```bash
npm i -g @ganglion/xacpx
xacpx start
```

打开 **http://127.0.0.1:7138**。`@ganglion/xacpx` 已内置 Web 工作台，全新 `channels: []` 配置会自动启动它。前台运行用 `xacpx run`；`start`、`run`、`status` 都会打印实际地址。不需要 Relay Hub、消息账号或额外插件命令。

## 选择你的路径

| 本地工作台 | 多机器协同 | 消息通道 |
|---|---|---|
| 在本机运行 Agent，用分屏并行处理多个会话。 | 仓库留在本机，Agent 通过 Relay Hub 在另一台机器运行。 | 按需添加微信、飞书、Discord 或元宝插件。 |
| [快速开始](/zh/guide/getting-started) | [Relay Hub](/zh/guide/relay-self-hosting) | [微信](/zh/plugins/weixin) · [飞书](/zh/plugins/feishu) · [Discord](/zh/plugins/discord) · [元宝](/zh/plugins/yuanbao) |

## 默认本地优先

仓库、配置、会话历史和运行时都由你掌控。需要跨机执行时再添加 Relay Hub，需要新的消息入口时再安装通道插件。
