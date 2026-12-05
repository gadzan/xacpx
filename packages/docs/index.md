---
layout: home

hero:
  name: xacpx
  text: Local-first AI coding workbench
  tagline: Multi-Agent, Multi-Machine, and seamless in-Thread switching — one Cordis kernel, one native ACP engine.
  actions:
    - theme: brand
      text: Quick Start
      link: /guide/getting-started
    - theme: alt
      text: Multi-Machine Relay
      link: /guide/relay-self-hosting
    - theme: alt
      text: View on GitHub
      link: https://github.com/gadzan/xacpx

features:
  - icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="18" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>'
    title: Multi-Agent Workbench
    details: Split Threads, Direct Threads, Agent groups and roundtables, Trace execution, Git Worktree isolation, terminal, and desktop views.
    link: /guide/group-usage
    linkText: Explore the workbench
  - icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="7" height="6" rx="1.5"/><rect x="15" y="14" width="7" height="6" rx="1.5"/><path d="M9 7h5a4 4 0 0 1 4 4v3"/><path d="m15 11 3 3 3-3"/></svg>'
    title: Multi-Machine Remote Agent
    details: Keep code and files on machine A while the Agent process and model quota run on machine B over an encrypted Relay connection.
    link: /guide/relay-self-hosting
    linkText: Connect your machines
  - icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h11"/><path d="m12 4 3 3-3 3"/><path d="M20 17H9"/><path d="m12 14-3 3 3 3"/><circle cx="4" cy="7" r="2"/><circle cx="20" cy="17" r="2"/></svg>'
    title: Seamless In-Thread Switching
    details: Switch models, Agents, or execution machines inside one Thread. The Thread stays; only the next Turn's execution target moves.
    link: /guide/getting-started#seamless-in-thread-switching
    linkText: Switch without losing context
  - icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m8 6-6 6 6 6"/><path d="m16 6 6 6-6 6"/><path d="m14 3-4 18"/></svg>'
    title: Native ACP + Plugin Kernel
    details: One in-process native ACP engine and a Cordis plugin kernel. Claude Code, Codex, OMP, Gemini, and OpenCode stay first-class; WeChat, Feishu, Discord, and Yuanbao are optional plugins.
    link: /plugins/weixin
    linkText: See the WeChat plugin
---

## Your agents, without the machinery

xacpx is an open-source workbench for running serious agent work across projects and machines. It is not a chat bridge and it does not depend on an external `acpx` CLI. Every conversation is a Thread in one SQLite store; a Cordis kernel owns services, plugins, RPCs, and the in-process runtime. The runtime speaks ACP directly, so streaming, tools, permissions, model control, and native session reuse stay first-class.

## One-minute Quick Start

```bash
npm i -g @ganglion/xacpx
xacpx start
```

Open **http://127.0.0.1:7138**. `@ganglion/xacpx` ships the Web workbench, so a fresh `channels: []` config starts it automatically. Use `xacpx run` for foreground mode; `start`, `run` and `status` print the effective address. No Relay Hub, messaging account, or extra plugin command is required.

## Choose your path

| Local workbench | Multi-machine | Message channels |
|---|---|---|
| Run agents on this machine and split your work across Threads. | Keep the repository local while the Agent runs on another machine through Relay Hub. | Add WeChat, Feishu, Discord, or Yuanbao as optional plugins. |
| [Quick Start](/guide/getting-started) | [Relay Hub](/guide/relay-self-hosting) | [WeChat](/plugins/weixin) · [Feishu](/plugins/feishu) · [Discord](/plugins/discord) · [Yuanbao](/plugins/yuanbao) |

## Local-first by default

Your repositories, configuration, Thread history, and runtime remain under your control. Add a Relay Hub only when you want cross-machine execution, and add a channel plugin only when you want another messaging surface.
