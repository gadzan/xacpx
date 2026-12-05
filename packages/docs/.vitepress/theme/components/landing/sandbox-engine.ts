import { reactive, ref } from 'vue';

export type ThreadKind = 'session' | 'direct' | 'group';
export type MachineId = 'macbook-local' | 'linux-gpu';
export type AgentId = 'claude' | 'codex' | 'omp' | 'gemini';

export interface SandboxMachine {
  id: MachineId;
  name: string;
  role: string;
  online: boolean;
  agents: AgentId[];
  latencyMs: number;
}

export interface TraceStep {
  id: string;
  tool: string;
  args: string;
  status: 'running' | 'done' | 'denied';
  durationMs: number;
  output: string;
}

export interface PermissionCard {
  id: string;
  tool: string;
  command: string;
  reason: string;
  decision: 'pending' | 'allow_once' | 'allow_always' | 'reject_once' | 'cancel';
}

export interface TimelineItem {
  id: string;
  seq: number;
  kind: 'user' | 'assistant' | 'system' | 'handoff' | 'command';
  speaker?: string;
  agent?: AgentId;
  machine?: MachineId;
  model?: string;
  text: string;
  streaming?: boolean;
  traces?: TraceStep[];
  permission?: PermissionCard;
  timestamp: string;
}

export interface SandboxThread {
  id: string;
  title: string;
  kind: ThreadKind;
  workspace: string;
  machine: MachineId;
  agent: AgentId;
  model: string;
  members?: string[];
  clearEpoch: number;
  nextSeq: number;
  unread: boolean;
  items: TimelineItem[];
}

export interface SandboxPlugin {
  id: string;
  name: string;
  description: string;
  version: string;
  category: 'channel' | 'workbench' | 'tool';
  kind: 'official' | 'local';
  spec?: string;
  sourcePath?: string;
  installed: boolean;
  enabled: boolean;
  hasWebUi: boolean;
  slots: string[];
  webRevision: number;
  broken?: boolean;
  config: Record<string, string | number | boolean>;
  webCode?: string;
}

export interface RpcLogEntry {
  id: string;
  time: string;
  name: string;
  instanceId: string;
  durationMs: number;
  ok: boolean;
  summary: string;
}

export interface KanbanTask {
  id: string;
  title: string;
  tag: string;
  done: boolean;
}

export interface TerminalLine {
  id: string;
  kind: 'cmd' | 'out' | 'ok' | 'err' | 'muted';
  text: string;
}

export interface SandboxToast {
  id: string;
  message: string;
  pluginId?: string;
  canRollback?: boolean;
}

export interface SlashCommandItem {
  name: string;
  usage: string;
  description: string;
  pluginId?: string;
}

export const MODELS_BY_AGENT: Record<AgentId, string[]> = {
  claude: ['claude-sonnet-4', 'claude-opus-4'],
  codex: ['gpt-5.4', 'o3'],
  omp: ['omp-router-v2', 'claude-sonnet-4'],
  gemini: ['gemini-2.5-pro', 'gemini-2.5-flash'],
};

export const AGENT_LABELS: Record<AgentId, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  omp: 'OMP',
  gemini: 'Gemini CLI',
};

const nowTime = () => {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
};

export function createWorkbenchSandbox(isZh: () => boolean) {
  let seqCounter = 100;
  const timers = new Set<ReturnType<typeof setTimeout>>();

  const schedule = (fn: () => void, ms: number) => {
    const t = setTimeout(() => {
      timers.delete(t);
      fn();
    }, ms);
    timers.add(t);
    return t;
  };

  const machines = reactive<SandboxMachine[]>([
    {
      id: 'macbook-local',
      name: 'MacBook-Local',
      role: 'local',
      online: true,
      agents: ['claude', 'gemini'],
      latencyMs: 2,
    },
    {
      id: 'linux-gpu',
      name: 'Linux-GPU',
      role: 'relay',
      online: true,
      agents: ['codex', 'omp', 'claude'],
      latencyMs: 18,
    },
  ]);

  const initialThreads = (): SandboxThread[] => {
    const zh = isZh();
    return [
      {
        id: 'thr_release_guard',
        title: zh ? '内核重塑 · 代码瘦身' : 'Kernel & Thread Refactor',
        kind: 'session',
        workspace: '~/code/xacpx',
        machine: 'macbook-local',
        agent: 'claude',
        model: 'claude-sonnet-4',
        clearEpoch: 1,
        nextSeq: 3,
        unread: false,
        items: [
          {
            id: 'm1',
            seq: 1,
            kind: 'user',
            text: zh
              ? '检查 src/threads 的并发事务隔离，并确认切换机器时不会泄漏本机 driver。'
              : 'Audit transaction isolation in src/threads and confirm remote switches never leak the local driver.',
            timestamp: '16:12:04',
          },
          {
            id: 'm2',
            seq: 2,
            kind: 'assistant',
            speaker: 'Claude Code',
            agent: 'claude',
            machine: 'macbook-local',
            model: 'claude-sonnet-4',
            text: zh
              ? '已完成核查：`accept()` 在单一 `BEGIN IMMEDIATE` 事务内同时写入 receipt、event 与 attempt，`next_seq` 严格单调递增；切换 `executionInstanceId` 时强制清空旧 `executionDriver`，由目标执行机目录重新确认。'
              : 'Verified: `accept()` writes receipt, event, and initial attempt inside one `BEGIN IMMEDIATE` transaction with monotonic `next_seq`. Changing `executionInstanceId` clears stale `executionDriver` until the target machine confirms.',
            traces: [
              {
                id: 'tr1',
                tool: 'read_file',
                args: 'src/threads/thread-service.ts:118-194',
                status: 'done',
                durationMs: 24,
                output: 'BEGIN IMMEDIATE -> receipt CAS -> next_seq++ -> attempts.insert',
              },
              {
                id: 'tr2',
                tool: 'run_tests',
                args: 'tests/unit/threads (73 specs)',
                status: 'done',
                durationMs: 412,
                output: '73 passed, 0 failed (0.41s)',
              },
            ],
            timestamp: '16:12:06',
          },
        ],
      },
      {
        id: 'thr_remote_bench',
        title: zh ? '跨机评测 · Linux-GPU' : 'Remote Eval · Linux-GPU',
        kind: 'direct',
        workspace: '~/code/xacpx',
        machine: 'linux-gpu',
        agent: 'codex',
        model: 'gpt-5.4',
        clearEpoch: 1,
        nextSeq: 3,
        unread: false,
        items: [
          {
            id: 'rm1',
            seq: 1,
            kind: 'user',
            text: zh
              ? '代码留在本机 MacBook，用远端 Linux-GPU 的 Codex 跑完协议差分测试。'
              : 'Keep the repo on MacBook-Local and run the 44-RPC differential suite on Linux-GPU Codex.',
            timestamp: '16:14:11',
          },
          {
            id: 'rm2',
            seq: 2,
            kind: 'assistant',
            speaker: 'Codex · Linux-GPU',
            agent: 'codex',
            machine: 'linux-gpu',
            model: 'gpt-5.4',
            text: zh
              ? '已通过加密 Relay 挂载本机工作区并执行 44-RPC Schema 差分测试：453 项全部通过，零未知字段泄漏。你可以随时在顶部切换回本机 Claude 继续改代码。'
              : 'Mounted your local workspace over encrypted Relay and ran the 44-RPC differential suite: 453/453 passed with strict unknown-key rejection. Switch back to local Claude in the header anytime without losing context.',
            traces: [
              {
                id: 'tr3',
                tool: 'remote.exec',
                args: 'linux-gpu · bun test tests/unit/packages/relay-protocol',
                status: 'done',
                durationMs: 680,
                output: '453 pass, 0 fail · workspace files stayed on MacBook-Local',
              },
            ],
            timestamp: '16:14:13',
          },
        ],
      },
      {
        id: 'thr_group_arch',
        title: zh ? '架构圆桌 · 3 Agent 群组' : 'Architecture Roundtable',
        kind: 'group',
        workspace: '~/code/xacpx',
        machine: 'macbook-local',
        agent: 'claude',
        model: 'claude-sonnet-4',
        members: ['Claude · Lead', 'Codex · Impl', 'Gemini · Audit'],
        clearEpoch: 1,
        nextSeq: 4,
        unread: false,
        items: [
          {
            id: 'gm1',
            seq: 1,
            kind: 'user',
            text: zh
              ? '@Codex 起草 Cordis 插件热重载边界，@Gemini 审查路径穿越与白屏隔离。'
              : '@Codex draft the Cordis hot-reload boundary, @Gemini audit path traversal and UI crash isolation.',
            timestamp: '16:16:02',
          },
          {
            id: 'gm2',
            seq: 2,
            kind: 'assistant',
            speaker: 'Codex · Impl',
            agent: 'codex',
            machine: 'linux-gpu',
            model: 'gpt-5.4',
            text: zh
              ? '路由命中 `Codex`：`ctx.registry.replace` 触发 fiber 逆序清理，所有 `ctx.rpc.register` 与 `ctx.commands.register` 自动注销，并递增 `webRevision` 强制浏览器拉取最新 ESM 模块。'
              : 'Routed to `Codex`: `ctx.registry.replace` disposes the fiber in reverse order, auto-unregistering RPCs and commands, then bumps `webRevision` so browsers import fresh ESM.',
            timestamp: '16:16:04',
          },
          {
            id: 'gm3',
            seq: 3,
            kind: 'assistant',
            speaker: 'Gemini · Audit',
            agent: 'gemini',
            machine: 'macbook-local',
            model: 'gemini-2.5-pro',
            text: zh
              ? '安全审计通过：静态资源强制 `realpath` 限制 + 扩展名白名单；浏览器每个 `<PluginSlot>` 独立 Error Boundary，配合 `?safe=1` 和离线 `xacpx plugin remove`，绝不会把工作台锁死。'
              : 'Audit passed: static web assets enforce `realpath` containment + extension allowlist. Per-slot Error Boundaries, `?safe=1`, and offline `xacpx plugin remove` guarantee zero UI lockouts.',
            timestamp: '16:16:06',
          },
        ],
      },
    ];
  };

  const threads = reactive<SandboxThread[]>(initialThreads());
  const openPaneIds = ref<string[]>(['thr_release_guard']);
  const focusedPaneIndex = ref(0);
  const splitMode = ref(false);
  const pluginsOpen = ref(false);
  const pluginsTab = ref<'installed' | 'market' | 'local'>('installed');
  const terminalOpen = ref(false);
  const drawerOpen = ref(false);
  const safeMode = ref(false);
  const fullscreen = ref(false);
  const createDialogOpen = ref(false);

  const plugins = reactive<SandboxPlugin[]>([
    {
      id: 'core-commands',
      name: 'CommandsPlugin',
      description: 'Built-in declarative /slash commands for Web & IM channels',
      version: '0.25.0',
      category: 'tool',
      kind: 'official',
      installed: true,
      enabled: true,
      hasWebUi: false,
      slots: [],
      webRevision: 1,
      config: {},
    },
    {
      id: 'rpc-inspector',
      name: 'Live RPC Inspector',
      description: 'Streams every real-time 44-RPC call into panel.bottom',
      version: '0.3.0',
      category: 'workbench',
      kind: 'official',
      spec: '@xacpx/plugin-rpc-inspector',
      installed: true,
      enabled: false,
      hasWebUi: true,
      slots: ['panel.bottom'],
      webRevision: 1,
      config: { maxRows: 12 },
    },
    {
      id: 'pomodoro-topbar',
      name: 'Pomodoro Focus Timer',
      description: 'Injects a live interactive focus timer into topbar.right',
      version: '0.1.0',
      category: 'workbench',
      kind: 'local',
      sourcePath: '~/.xacpx/plugins/local/pomodoro-topbar',
      installed: false,
      enabled: false,
      hasWebUi: true,
      slots: ['topbar.right'],
      webRevision: 1,
      config: { minutes: 25, label: isZh() ? '专注' : 'Focus' },
      webCode: `export default function activate(ui) {
  ui.style('.x-pomo-pill { font-variant-numeric: tabular-nums; }');
  ui.slot('topbar.right', (el, ctx) => {
    const mins = ctx.config.minutes ?? 25;
    el.innerHTML = '<button class="x-pomo-pill">● ' + mins + ':00</button>';
  });
}`,
    },
    {
      id: 'sprint-kanban',
      name: 'Sprint Kanban Drawer',
      description: 'Adds a live interactive task board to drawer.right',
      version: '0.1.0',
      category: 'workbench',
      kind: 'local',
      sourcePath: '~/.xacpx/plugins/local/sprint-kanban',
      installed: false,
      enabled: false,
      hasWebUi: true,
      slots: ['drawer.right', 'topbar.right'],
      webRevision: 1,
      config: { title: isZh() ? '任务看板' : 'Sprint Board' },
      webCode: `export default function activate(ui) {
  ui.openDrawer('Sprint Board', (el) => {
    // Renders interactive checklist synced to plugin.kanban.* RPC
  });
}`,
    },
    {
      id: 'cobalt-glass-theme',
      name: 'Midnight Studio Theme',
      description: 'Re-skins the entire workbench via ui.style() CSS variables',
      version: '1.0.0',
      category: 'workbench',
      kind: 'official',
      spec: '@xacpx/theme-midnight-studio',
      installed: false,
      enabled: false,
      hasWebUi: true,
      slots: ['style.global'],
      webRevision: 1,
      config: { accent: '#06b6d4', glow: true },
      webCode: `export default function activate(ui) {
  ui.style(\`
    .xw-shell { --xw-accent: #06b6d4; --xw-accent-soft: rgba(6,182,212,0.14); }
    .xw-shell { box-shadow: 0 0 0 1px rgba(6,182,212,0.35), 0 32px 90px -24px rgba(6,182,212,0.28); }
  \`);
}`,
    },
    {
      id: 'channel-weixin',
      name: 'WeChat Channel',
      description: 'Connect WeChat personal account with QR login & 24h quota safety',
      version: '0.25.0',
      category: 'channel',
      kind: 'official',
      spec: '@ganglion/xacpx-channel-weixin',
      installed: false,
      enabled: false,
      hasWebUi: false,
      slots: ['sidebar.bottom'],
      webRevision: 1,
      config: {},
    },
    {
      id: 'channel-feishu',
      name: 'Feishu Channel',
      description: 'Interactive Feishu cards, streaming replies & group mentions',
      version: '0.25.0',
      category: 'channel',
      kind: 'official',
      spec: '@ganglion/xacpx-channel-feishu',
      installed: true,
      enabled: true,
      hasWebUi: false,
      slots: ['sidebar.bottom'],
      webRevision: 1,
      config: {},
    },
    {
      id: 'channel-discord',
      name: 'Discord Channel',
      description: 'Multi-account Discord gateway, preview stream & slash commands',
      version: '0.25.0',
      category: 'channel',
      kind: 'official',
      spec: '@ganglion/xacpx-channel-discord',
      installed: false,
      enabled: false,
      hasWebUi: false,
      slots: ['sidebar.bottom'],
      webRevision: 1,
      config: {},
    },
    {
      id: 'channel-yuanbao',
      name: 'Yuanbao Channel',
      description: 'Tencent Yuanbao WS channel plugin',
      version: '0.25.0',
      category: 'channel',
      kind: 'official',
      spec: '@ganglion/xacpx-channel-yuanbao',
      installed: false,
      enabled: false,
      hasWebUi: false,
      slots: ['sidebar.bottom'],
      webRevision: 1,
      config: {},
    },
    {
      id: 'broken-demo-plugin',
      name: 'Buggy Banner Demo',
      description: 'Intentionally throws in pane.banner to showcase Error Boundary & recovery',
      version: '0.0.1',
      category: 'workbench',
      kind: 'local',
      sourcePath: '~/.xacpx/plugins/local/broken-demo-plugin',
      installed: false,
      enabled: false,
      hasWebUi: true,
      slots: ['pane.banner'],
      webRevision: 1,
      broken: true,
      config: {},
    },
  ]);

  const rpcLogs = reactive<RpcLogEntry[]>([
    {
      id: 'rpc_0',
      time: '16:12:00',
      name: 'threads.list',
      instanceId: 'macbook-local',
      durationMs: 4,
      ok: true,
      summary: '3 threads · SQLite 9-table store',
    },
    {
      id: 'rpc_1',
      time: '16:12:01',
      name: 'plugin.market.catalog',
      instanceId: 'macbook-local',
      durationMs: 6,
      ok: true,
      summary: 'Cordis 4 kernel · 44 core RPCs',
    },
  ]);

  const kanbanTasks = reactive<KanbanTask[]>(
    isZh()
      ? [
          { id: 'k1', title: '完成 44-RPC Schema 协议层', tag: '内核', done: true },
          { id: 'k2', title: '热安装顶栏番茄钟私有插件', tag: '插件', done: false },
          { id: 'k3', title: '在 Linux-GPU 跑 Codex 跨机评测', tag: 'Relay', done: false },
        ]
      : [
          { id: 'k1', title: 'Ship 44-RPC schema layer', tag: 'Core', done: true },
          { id: 'k2', title: 'Hot-install private Pomodoro plugin', tag: 'Plugin', done: false },
          { id: 'k3', title: 'Run remote Codex eval on Linux-GPU', tag: 'Relay', done: false },
        ],
  );

  const customCssInjected = ref('');
  const pomodoroSeconds = ref(25 * 60);
  const pomodoroRunning = ref(false);
  let pomodoroInterval: ReturnType<typeof setInterval> | null = null;

  const toasts = reactive<SandboxToast[]>([]);

  const terminalLines = reactive<TerminalLine[]>([
    { id: 'tl0', kind: 'muted', text: 'xacpx local shell · try: xacpx status | xacpx plugin list | xacpx plugin remove <id> | help' },
  ]);

  const logRpc = (name: string, instanceId: string, summary: string, ok = true) => {
    rpcLogs.unshift({
      id: `rpc_${++seqCounter}`,
      time: nowTime(),
      name,
      instanceId,
      durationMs: Math.floor(4 + Math.random() * 19),
      ok,
      summary,
    });
    if (rpcLogs.length > 24) rpcLogs.pop();
  };

  const pushToast = (message: string, pluginId?: string, canRollback = false) => {
    const id = `toast_${++seqCounter}`;
    toasts.unshift({ id, message, pluginId, canRollback });
    if (toasts.length > 3) toasts.pop();
    schedule(() => {
      const idx = toasts.findIndex((t) => t.id === id);
      if (idx !== -1) toasts.splice(idx, 1);
    }, 6500);
  };

  const dismissToast = (id: string) => {
    const idx = toasts.findIndex((t) => t.id === id);
    if (idx !== -1) toasts.splice(idx, 1);
  };

  const getPlugin = (id: string) => plugins.find((p) => p.id === id);
  const isPluginActive = (id: string) => {
    if (safeMode.value) return false;
    const p = getPlugin(id);
    return Boolean(p && p.installed && p.enabled);
  };

  const getThread = (id: string) => threads.find((t) => t.id === id);
  const activeThreadId = () => openPaneIds.value[focusedPaneIndex.value] ?? openPaneIds.value[0] ?? threads[0]?.id;

  const openThread = (threadId: string, inSecondPane = false) => {
    if (inSecondPane) {
      splitMode.value = true;
      if (openPaneIds.value.length < 2) {
        openPaneIds.value = [openPaneIds.value[0] ?? threads[0].id, threadId];
      } else {
        openPaneIds.value = [openPaneIds.value[0], threadId];
      }
      focusedPaneIndex.value = 1;
    } else {
      const idx = openPaneIds.value.indexOf(threadId);
      if (idx !== -1) {
        focusedPaneIndex.value = idx;
      } else {
        const next = [...openPaneIds.value];
        next[focusedPaneIndex.value] = threadId;
        openPaneIds.value = next;
      }
    }
    const th = getThread(threadId);
    if (th) {
      th.unread = false;
      logRpc('threads.timeline.get', th.machine, `${th.id} (seq 1..${th.nextSeq - 1})`);
    }
  };

  const toggleSplit = () => {
    if (splitMode.value) {
      const keep = openPaneIds.value[focusedPaneIndex.value] ?? openPaneIds.value[0];
      openPaneIds.value = [keep];
      focusedPaneIndex.value = 0;
      splitMode.value = false;
    } else {
      const first = openPaneIds.value[0] ?? threads[0].id;
      const other = threads.find((t) => t.id !== first)?.id ?? first;
      openPaneIds.value = [first, other];
      splitMode.value = true;
    }
  };

  const closePane = (paneIdx: number) => {
    if (openPaneIds.value.length <= 1) return;
    openPaneIds.value.splice(paneIdx, 1);
    splitMode.value = openPaneIds.value.length > 1;
    focusedPaneIndex.value = Math.min(focusedPaneIndex.value, openPaneIds.value.length - 1);
  };

  const createThread = (opts: { title: string; kind: ThreadKind; machine: MachineId; agent: AgentId; workspace: string }) => {
    const id = `thr_${Date.now().toString(36).slice(-4)}`;
    const model = MODELS_BY_AGENT[opts.agent][0];
    const th: SandboxThread = {
      id,
      title: opts.title.trim() || (isZh() ? '新对话 Thread' : 'New Thread'),
      kind: opts.kind,
      workspace: opts.workspace || '~/code/xacpx',
      machine: opts.machine,
      agent: opts.agent,
      model,
      members: opts.kind === 'group' ? ['Claude · Lead', 'Codex · Impl', 'Gemini · Audit'] : undefined,
      clearEpoch: 1,
      nextSeq: 2,
      unread: false,
      items: [
        {
          id: `sys_${++seqCounter}`,
          seq: 1,
          kind: 'system',
          text: isZh()
            ? `已创建 ${opts.kind} Thread · 执行机 ${opts.machine} · ${AGENT_LABELS[opts.agent]} (${model})`
            : `Created ${opts.kind} Thread · ${opts.machine} · ${AGENT_LABELS[opts.agent]} (${model})`,
          timestamp: nowTime(),
        },
      ],
    };
    threads.unshift(th);
    openThread(th.id, false);
    logRpc('threads.create', opts.machine, `${th.id} (${opts.kind} · ${opts.agent})`);
    return th;
  };

  const switchTarget = (threadId: string, next: { machine?: MachineId; agent?: AgentId; model?: string }) => {
    const th = getThread(threadId);
    if (!th) return;
    const machine = next.machine ?? th.machine;
    const machineObj = machines.find((m) => m.id === machine)!;
    let agent = next.agent ?? th.agent;
    if (!machineObj.agents.includes(agent)) {
      agent = machineObj.agents[0];
    }
    const modelList = MODELS_BY_AGENT[agent];
    const model = next.model && modelList.includes(next.model) ? next.model : modelList[0];
    if (machine === th.machine && agent === th.agent && model === th.model) return;
    th.machine = machine;
    th.agent = agent;
    th.model = model;
    th.items.push({
      id: `ho_${++seqCounter}`,
      seq: th.nextSeq++,
      kind: 'handoff',
      machine,
      agent,
      model,
      text: isZh()
        ? `无缝热切 → ${machineObj.name} · ${AGENT_LABELS[agent]} (${model}) · 上下文自动交接`
        : `Seamless handoff → ${machineObj.name} · ${AGENT_LABELS[agent]} (${model}) · context preserved`,
      timestamp: nowTime(),
    });
    logRpc('threads.switch.set', machine, `${th.id} -> ${agent}/${model}`);
  };

  const forkThread = (threadId: string) => {
    const src = getThread(threadId);
    if (!src) return;
    const id = `thr_fork_${++seqCounter}`;
    const copy: SandboxThread = {
      ...src,
      id,
      title: `${src.title} (fork)`,
      items: src.items.map((it) => ({ ...it })),
    };
    copy.items.push({
      id: `fk_${++seqCounter}`,
      seq: copy.nextSeq++,
      kind: 'system',
      text: isZh()
        ? `已从 ${src.id} 分叉（handoffMode: summary），可独立切换模型或机器。`
        : `Forked from ${src.id} (handoffMode: summary). Switch models or machines independently.`,
      timestamp: nowTime(),
    });
    threads.unshift(copy);
    openThread(copy.id, true);
    logRpc('threads.fork', copy.machine, `${src.id} -> ${copy.id}`);
  };

  const clearThread = (threadId: string) => {
    const th = getThread(threadId);
    if (!th) return;
    th.clearEpoch += 1;
    th.items = [
      {
        id: `clr_${++seqCounter}`,
        seq: th.nextSeq++,
        kind: 'system',
        text: isZh()
          ? `上下文已重置（clearEpoch=${th.clearEpoch}，seq 保持单调递增至 #${th.nextSeq - 1}）。`
          : `Context cleared (clearEpoch=${th.clearEpoch}, monotonic seq preserved at #${th.nextSeq - 1}).`,
        timestamp: nowTime(),
      },
    ];
    logRpc('threads.update', th.machine, `${th.id} clearEpoch=${th.clearEpoch}`);
  };

  const startPomodoro = () => {
    if (pomodoroRunning.value) return;
    pomodoroRunning.value = true;
    pomodoroInterval = setInterval(() => {
      if (pomodoroSeconds.value > 0) pomodoroSeconds.value -= 1;
      else stopPomodoro();
    }, 1000);
  };

  const stopPomodoro = () => {
    pomodoroRunning.value = false;
    if (pomodoroInterval) {
      clearInterval(pomodoroInterval);
      pomodoroInterval = null;
    }
  };

  const resetPomodoro = () => {
    stopPomodoro();
    const p = getPlugin('pomodoro-topbar');
    const mins = Number(p?.config.minutes ?? 25);
    pomodoroSeconds.value = Math.max(1, mins) * 60;
  };

  const installPlugin = (pluginId: string, opts?: { silent?: boolean }) => {
    const p = getPlugin(pluginId);
    if (!p) return false;
    p.installed = true;
    p.enabled = true;
    p.webRevision += 1;
    if (pluginId === 'pomodoro-topbar') {
      resetPomodoro();
      startPomodoro();
    }
    if (pluginId === 'sprint-kanban') {
      drawerOpen.value = true;
    }
    logRpc('plugin.market.install', 'macbook-local', `${p.id}@${p.version} (rev ${p.webRevision})`);
    if (!opts?.silent) {
      pushToast(
        isZh()
          ? `插件 ${p.name} 已热加载生效（rev ${p.webRevision}）`
          : `Hot-loaded ${p.name} (rev ${p.webRevision})`,
        p.id,
        true,
      );
    }
    return true;
  };

  const togglePlugin = (pluginId: string, force?: boolean) => {
    const p = getPlugin(pluginId);
    if (!p || !p.installed) return;
    p.enabled = force ?? !p.enabled;
    if (pluginId === 'pomodoro-topbar' && !p.enabled) stopPomodoro();
    if (pluginId === 'sprint-kanban') drawerOpen.value = p.enabled;
    logRpc('plugins.set', 'macbook-local', `${p.id} enabled=${p.enabled}`);
  };

  const reloadPlugin = (pluginId: string) => {
    const p = getPlugin(pluginId);
    if (!p || !p.installed) return;
    p.webRevision += 1;
    if (pluginId === 'pomodoro-topbar') resetPomodoro();
    logRpc('plugin.market.reload', 'macbook-local', `${p.id} -> rev ${p.webRevision}`);
    pushToast(
      isZh() ? `已热重载 ${p.name}（rev ${p.webRevision}）` : `Hot-reloaded ${p.name} (rev ${p.webRevision})`,
      p.id,
      true,
    );
  };

  const uninstallPlugin = (pluginId: string) => {
    const p = getPlugin(pluginId);
    if (!p) return false;
    if (p.id === 'core-commands') return false;
    p.installed = false;
    p.enabled = false;
    if (pluginId === 'pomodoro-topbar') stopPomodoro();
    if (pluginId === 'sprint-kanban') drawerOpen.value = false;
    logRpc('plugin.market.uninstall', 'macbook-local', `${p.id} disposed`);
    pushToast(isZh() ? `已卸载并回收 ${p.name}` : `Uninstalled & disposed ${p.name}`);
    return true;
  };

  const installCustomNpmOrLocal = (specOrPath: string, kind: 'npm' | 'local') => {
    const clean = specOrPath.trim();
    if (!clean) return null;
    const rawId = clean.split('/').pop()!.replace(/^xacpx-plugin-/, '').replace(/[^a-z0-9-]/gi, '-').toLowerCase() || 'custom-plugin';
    const existing = getPlugin(rawId);
    if (existing) {
      installPlugin(existing.id);
      return existing;
    }
    const created: SandboxPlugin = {
      id: rawId,
      name: clean.split('/').pop() || rawId,
      description: kind === 'local'
        ? (isZh() ? `来自本地目录 ${clean} 的私有插件` : `Local private plugin from ${clean}`)
        : (isZh() ? `来自 npm 的扩展插件 ${clean}` : `Installed from npm: ${clean}`),
      version: '0.1.0',
      category: 'workbench',
      kind: kind === 'local' ? 'local' : 'official',
      spec: kind === 'npm' ? clean : undefined,
      sourcePath: kind === 'local' ? clean : undefined,
      installed: true,
      enabled: true,
      hasWebUi: true,
      slots: ['topbar.right'],
      webRevision: 1,
      config: { badge: rawId },
    };
    plugins.push(created);
    logRpc('plugin.market.install', 'macbook-local', `${kind}:${clean}`);
    pushToast(
      isZh() ? `已实时安装 ${created.name}` : `Live-installed ${created.name}`,
      created.id,
      true,
    );
    return created;
  };

  const updatePluginConfig = (pluginId: string, key: string, value: string | number | boolean) => {
    const p = getPlugin(pluginId);
    if (!p) return;
    p.config[key] = value;
    if (pluginId === 'pomodoro-topbar' && key === 'minutes') {
      resetPomodoro();
    }
    logRpc('settings.update', 'macbook-local', `plugin.${pluginId}.${key}=${String(value)}`);
  };

  const slashCommands = (): SlashCommandItem[] => {
    const zh = isZh();
    const list: SlashCommandItem[] = [
      { name: '/help', usage: '/help', description: zh ? '列出当前全部可用命令（含插件注册命令）' : 'List all registered commands (including plugin commands)' },
      { name: '/status', usage: '/status', description: zh ? '查看当前 Thread、执行机与内核状态' : 'Show active Thread, execution machine & kernel health' },
      { name: '/model', usage: '/model <name>', description: zh ? '会话内热切当前模型' : 'Switch active model mid-thread' },
      { name: '/switch', usage: '/switch <claude|codex|omp|gemini>', description: zh ? '无缝热切 Agent 与执行机' : 'Seamlessly switch Agent & execution machine' },
      { name: '/thread', usage: '/thread new <title>', description: zh ? '创建或管理 Thread' : 'Create or manage a Thread' },
      { name: '/plugins', usage: '/plugins', description: zh ? '列出已加载 Cordis 插件状态' : 'List installed Cordis plugins' },
      { name: '/clear', usage: '/clear', description: zh ? '推进 clearEpoch 清空上下文' : 'Bump clearEpoch and reset context' },
    ];
    if (isPluginActive('pomodoro-topbar')) {
      list.push({ name: '/pomo', usage: '/pomo [start|pause|reset]', description: zh ? '由 Pomodoro 插件注册的计时命令' : 'Registered by Pomodoro Focus Timer plugin', pluginId: 'pomodoro-topbar' });
    }
    return list;
  };

  const streamAssistantText = (th: SandboxThread, item: TimelineItem, fullText: string, onDone?: () => void) => {
    item.streaming = true;
    const chunks = fullText.match(/.{1,14}/g) ?? [fullText];
    let idx = 0;
    const step = () => {
      if (idx < chunks.length) {
        item.text += chunks[idx++];
        schedule(step, 28);
      } else {
        item.streaming = false;
        onDone?.();
      }
    };
    schedule(step, 120);
  };

  const resolvePermission = (threadId: string, itemId: string, decision: PermissionCard['decision']) => {
    const th = getThread(threadId);
    if (!th) return;
    const item = th.items.find((i) => i.id === itemId);
    if (!item?.permission || item.permission.decision !== 'pending') return;
    item.permission.decision = decision;
    logRpc('interactions.respond', th.machine, `${item.permission.id} -> ${decision}`);
    const allowed = decision === 'allow_once' || decision === 'allow_always';
    if (item.traces?.[0]) {
      item.traces[0].status = allowed ? 'done' : 'denied';
      item.traces[0].output = allowed
        ? 'Command exited 0 · 142 tests passed · worktree clean'
        : `Blocked by ACP permission outcome: ${decision}`;
    }
    const follow: TimelineItem = {
      id: `m_${++seqCounter}`,
      seq: th.nextSeq++,
      kind: 'assistant',
      speaker: AGENT_LABELS[th.agent],
      agent: th.agent,
      machine: th.machine,
      model: th.model,
      text: '',
      timestamp: nowTime(),
    };
    th.items.push(follow);
    const reply = allowed
      ? (isZh()
        ? `收到 \`${decision}\` 授权，已执行目标命令并通过全部回归测试，变更已准备好。`
        : `Permission \`${decision}\` granted. Command executed cleanly and all regression tests passed.`)
      : (isZh()
        ? `收到 \`${decision}\`，已安全中止写操作，工作区未做任何改动。`
        : `Received \`${decision}\`. Aborted safely with zero workspace mutations.`);
    streamAssistantText(th, follow, reply);
  };

  const triggerPermissionDemo = (threadId: string) => {
    const th = getThread(threadId);
    if (!th) return;
    const zh = isZh();
    th.items.push({
      id: `u_${++seqCounter}`,
      seq: th.nextSeq++,
      kind: 'user',
      text: zh ? '运行全量迁移脚本并写入更新后的 schema 快照。' : 'Run the schema migration script and write the updated snapshot.',
      timestamp: nowTime(),
    });
    logRpc('turns.send', th.machine, `${th.id} (acp permission check)`);
    const item: TimelineItem = {
      id: `p_${++seqCounter}`,
      seq: th.nextSeq++,
      kind: 'assistant',
      speaker: AGENT_LABELS[th.agent],
      agent: th.agent,
      machine: th.machine,
      model: th.model,
      text: zh
        ? '准备执行具有副作用的命令，等待你的 ACP 权限确认：'
        : 'Ready to execute a mutating command. Waiting for your canonical ACP permission outcome:',
      traces: [
        {
          id: `tr_${++seqCounter}`,
          tool: 'shell.exec',
          args: 'bun run scripts/update-schema-snapshot.ts --write',
          status: 'running',
          durationMs: 0,
          output: 'Awaiting interaction response…',
        },
      ],
      permission: {
        id: `perm_${++seqCounter}`,
        tool: 'shell.exec',
        command: 'bun run scripts/update-schema-snapshot.ts --write',
        reason: zh ? '将修改仓库中的 schema-snapshot.sql' : 'Will modify schema-snapshot.sql in workspace',
        decision: 'pending',
      },
      timestamp: nowTime(),
    };
    th.items.push(item);
  };

  const triggerAgentPluginBuild = (threadId: string, promptText?: string) => {
    const th = getThread(threadId);
    if (!th) return;
    const zh = isZh();
    const userPrompt = promptText || (zh
      ? '帮我写两个私有插件：在顶栏右侧加一个可点击的番茄钟，再在右侧抽屉加一个任务看板，写完直接本地热安装！'
      : 'Build two private plugins: a live Pomodoro timer in topbar.right and a Sprint Kanban board in drawer.right, then hot-install them!');

    th.items.push({
      id: `u_${++seqCounter}`,
      seq: th.nextSeq++,
      kind: 'user',
      text: userPrompt,
      timestamp: nowTime(),
    });
    logRpc('turns.send', th.machine, `${th.id} (agent plugin authoring)`);

    const replyItem: TimelineItem = {
      id: `a_${++seqCounter}`,
      seq: th.nextSeq++,
      kind: 'assistant',
      speaker: AGENT_LABELS[th.agent],
      agent: th.agent,
      machine: th.machine,
      model: th.model,
      text: '',
      traces: [
        { id: `t1_${seqCounter}`, tool: 'plugin_sdk_docs', args: '{}', status: 'running', durationMs: 0, output: 'Reading 20-slot WorkbenchUI contract…' },
      ],
      timestamp: nowTime(),
    };
    th.items.push(replyItem);

    schedule(() => {
      replyItem.traces![0].status = 'done';
      replyItem.traces![0].durationMs = 14;
      replyItem.traces![0].output = 'Loaded 20 WorkbenchUI slots + Cordis Service API';
      replyItem.traces!.push({
        id: `t2_${seqCounter}`,
        tool: 'plugin_scaffold',
        args: '~/.xacpx/plugins/local/{pomodoro-topbar,sprint-kanban}',
        status: 'running',
        durationMs: 0,
        output: 'Writing xacpx-plugin.json + zero-build web.js…',
      });
      logRpc('plugin.mcp.call', th.machine, 'plugin_scaffold');
    }, 360);

    schedule(() => {
      replyItem.traces![1].status = 'done';
      replyItem.traces![1].durationMs = 31;
      replyItem.traces![1].output = 'Created manifest + web.js (24 lines, zero Vue build)';
      replyItem.traces!.push({
        id: `t3_${seqCounter}`,
        tool: 'plugin_install_local',
        args: 'enable: true (hot mount)',
        status: 'running',
        durationMs: 0,
        output: 'Mounting Cordis fiber & broadcasting plugin.changed…',
      });
      logRpc('plugin.mcp.call', th.machine, 'plugin_install_local');
    }, 820);

    schedule(() => {
      replyItem.traces![2].status = 'done';
      replyItem.traces![2].durationMs = 46;
      replyItem.traces![2].output = 'Activated topbar.right + drawer.right live in browser';
      installPlugin('pomodoro-topbar', { silent: true });
      installPlugin('sprint-kanban', { silent: false });
      const msg = zh
        ? '已写完并实时热安装！看右上角顶栏的 **番茄钟**（可直接点暂停/重置）和右侧弹出的 **任务看板**（可直接勾选或新增任务）。不满意随时点下方 Toast 一键回滚，或在插件中心修改配置。'
        : 'Built and hot-installed live! Check the **Pomodoro timer** in `topbar.right` (clickable) and the interactive **Sprint Board** in `drawer.right` (add or check tasks). Roll back anytime from the toast or Plugin Center.';
      streamAssistantText(th, replyItem, msg);
    }, 1250);
  };

  const sendMessage = (threadId: string, rawText: string) => {
    const text = rawText.trim();
    if (!text) return;
    const th = getThread(threadId);
    if (!th) return;
    const zh = isZh();

    // 1. Slash commands via plugin.commands.exec
    if (text.startsWith('/')) {
      const [cmd, ...rest] = text.split(/\s+/);
      const arg = rest.join(' ').trim();
      const known = slashCommands().some((c) => c.name === cmd.toLowerCase());
      if (known) {
        logRpc('plugin.commands.exec', th.machine, text);
        let reply = '';
        const lower = cmd.toLowerCase();
        if (lower === '/help') {
          reply = slashCommands().map((c) => `${c.usage} — ${c.description}`).join('\n');
        } else if (lower === '/status') {
          const activePlugs = plugins.filter((p) => p.installed && p.enabled).map((p) => p.id).join(', ');
          reply = `Thread: ${th.id} (${th.kind}) · Machine: ${th.machine}\nAgent: ${AGENT_LABELS[th.agent]} (${th.model}) · clearEpoch: ${th.clearEpoch}\nActive plugins: ${activePlugs || 'none'}`;
        } else if (lower === '/plugins') {
          reply = plugins.filter((p) => p.installed).map((p) => `• ${p.id} (${p.enabled ? 'enabled' : 'disabled'})`).join('\n');
        } else if (lower === '/clear') {
          clearThread(th.id);
          return;
        } else if (lower === '/model') {
          const targetModel = arg || MODELS_BY_AGENT[th.agent][1] || MODELS_BY_AGENT[th.agent][0];
          switchTarget(th.id, { model: targetModel });
          return;
        } else if (lower === '/switch') {
          const nextAgent = (['claude', 'codex', 'omp', 'gemini'].includes(arg) ? arg : (th.agent === 'claude' ? 'codex' : 'claude')) as AgentId;
          const targetMachine: MachineId = nextAgent === 'codex' || nextAgent === 'omp' ? 'linux-gpu' : 'macbook-local';
          switchTarget(th.id, { machine: targetMachine, agent: nextAgent });
          return;
        } else if (lower === '/thread') {
          const title = arg.replace(/^new\s+/i, '').trim() || (zh ? '快捷新建 Thread' : 'Quick Thread');
          createThread({ title, kind: 'session', machine: th.machine, agent: th.agent, workspace: th.workspace });
          return;
        } else if (lower === '/pomo') {
          if (arg === 'pause') stopPomodoro();
          else if (arg === 'reset') resetPomodoro();
          else startPomodoro();
          reply = zh ? `Pomodoro 状态已更新（${pomodoroRunning.value ? '计时中' : '已暂停'}）` : `Pomodoro updated (${pomodoroRunning.value ? 'running' : 'paused'})`;
        }
        th.items.push({
          id: `cmd_${++seqCounter}`,
          seq: th.nextSeq++,
          kind: 'command',
          speaker: text,
          text: reply,
          timestamp: nowTime(),
        });
        return;
      }
    }

    // 2. Smart intent detection: user asks Agent to build/install a plugin or theme!
    const wantsPlugin = /plugin|插件|番茄|pomodoro|看板|kanban|主题|theme|改造|顶栏|topbar|drawer|inspector|rpc/i.test(text);
    const wantsTheme = /主题|theme|皮肤|换肤|赛博|midnight|cyan/i.test(text);
    const wantsInspector = /inspector|rpc|监控|日志/i.test(text);
    const wantsPerm = /权限|permission|审批|migrate|迁移/i.test(text);

    if (wantsTheme) {
      th.items.push({ id: `u_${++seqCounter}`, seq: th.nextSeq++, kind: 'user', text, timestamp: nowTime() });
      logRpc('turns.send', th.machine, `${th.id} (theme plugin)`);
      const replyItem: TimelineItem = {
        id: `a_${++seqCounter}`,
        seq: th.nextSeq++,
        kind: 'assistant',
        speaker: AGENT_LABELS[th.agent],
        agent: th.agent,
        machine: th.machine,
        model: th.model,
        text: '',
        traces: [
          { id: `th_${seqCounter}`, tool: 'plugin_install_local', args: 'cobalt-glass-theme (ui.style)', status: 'done', durationMs: 28, output: 'Injected CSS variables via <style data-xacpx-plugin>' },
        ],
        timestamp: nowTime(),
      };
      th.items.push(replyItem);
      installPlugin('cobalt-glass-theme');
      streamAssistantText(
        th,
        replyItem,
        zh
          ? '已通过 `ui.style()` 实时注入 **Midnight Studio** 主题样式！工作台强调色和边缘高光已即时刷新；禁用或卸载插件会立刻恢复默认配色。'
          : 'Injected **Midnight Studio** live via `ui.style()`! Accent tokens and studio framing updated immediately — disabling the plugin restores defaults cleanly.',
      );
      return;
    }

    if (wantsInspector) {
      th.items.push({ id: `u_${++seqCounter}`, seq: th.nextSeq++, kind: 'user', text, timestamp: nowTime() });
      installPlugin('rpc-inspector');
      const replyItem: TimelineItem = {
        id: `a_${++seqCounter}`,
        seq: th.nextSeq++,
        kind: 'assistant',
        speaker: AGENT_LABELS[th.agent],
        agent: th.agent,
        machine: th.machine,
        model: th.model,
        text: '',
        timestamp: nowTime(),
      };
      th.items.push(replyItem);
      streamAssistantText(
        th,
        replyItem,
        zh
          ? '已在 `panel.bottom` 挂载 **Live RPC Inspector**！现在你在工作台做的每一次点击，都能在底部实时看到真实的 44-RPC 调用流。'
          : 'Mounted **Live RPC Inspector** in `panel.bottom`! Every action you take in the workbench now streams live 44-RPC telemetry below.',
      );
      return;
    }

    if (wantsPlugin) {
      triggerAgentPluginBuild(th.id, text);
      return;
    }

    if (wantsPerm) {
      triggerPermissionDemo(th.id);
      return;
    }

    // 3. General interactive Agent streaming response
    th.items.push({
      id: `u_${++seqCounter}`,
      seq: th.nextSeq++,
      kind: 'user',
      text,
      timestamp: nowTime(),
    });
    logRpc('turns.send', th.machine, `${th.id} -> ${th.agent}`);

    const replyItem: TimelineItem = {
      id: `a_${++seqCounter}`,
      seq: th.nextSeq++,
      kind: 'assistant',
      speaker: th.kind === 'group' ? 'Claude · Lead' : AGENT_LABELS[th.agent],
      agent: th.agent,
      machine: th.machine,
      model: th.model,
      text: '',
      traces: [
        {
          id: `tr_${++seqCounter}`,
          tool: th.machine === 'linux-gpu' ? 'remote.acp.prompt' : 'acp.prompt',
          args: `${th.machine} · ${th.model}`,
          status: 'done',
          durationMs: th.machine === 'linux-gpu' ? 142 : 68,
          output: `streamed over native ACP · clearEpoch=${th.clearEpoch}`,
        },
      ],
      timestamp: nowTime(),
    };
    th.items.push(replyItem);

    const responseText = zh
      ? `收到！当前正在 **${th.machine === 'linux-gpu' ? 'Linux-GPU（远端 Relay）' : 'MacBook-Local（本机）'}** 上由 **${AGENT_LABELS[th.agent]} (${th.model})** 处理「${text.slice(0, 36)}」。\n\n提示：你可以直接对我说「**帮我写个番茄钟和看板插件**」或「**换个赛博主题**」，也可以输入 \`/help\` 或在顶栏随时切换模型与机器！`
      : `Got it! Running on **${th.machine === 'linux-gpu' ? 'Linux-GPU (Remote Relay)' : 'MacBook-Local'}** via **${AGENT_LABELS[th.agent]} (${th.model})** for "${text.slice(0, 36)}".\n\nTip: Ask me to **"build a Pomodoro & Kanban plugin"** or **"switch to Midnight theme"**, type \`/help\`, or hot-switch Agent & Machine in the header!`;

    streamAssistantText(th, replyItem, responseText);
  };

  const runTerminalCommand = (raw: string) => {
    const cmd = raw.trim();
    if (!cmd) return;
    terminalLines.push({ id: `tl_${++seqCounter}`, kind: 'cmd', text: `$ ${cmd}` });
    const parts = cmd.split(/\s+/);
    if (cmd === 'clear') {
      terminalLines.splice(0, terminalLines.length);
      return;
    }
    if (cmd === 'help') {
      terminalLines.push({
        id: `tl_${++seqCounter}`,
        kind: 'out',
        text: 'Commands: xacpx status | xacpx plugin list | xacpx plugin install <id> | xacpx plugin disable <id> | xacpx plugin remove <id> | clear',
      });
      return;
    }
    if (cmd === 'xacpx status') {
      const enabledCount = plugins.filter((p) => p.installed && p.enabled).length;
      terminalLines.push({
        id: `tl_${++seqCounter}`,
        kind: 'ok',
        text: `xacpx running (in-process ACP · Cordis 4 · 44 RPCs)\nLocal Web Workbench: http://127.0.0.1:7138\nActive plugins: ${enabledCount} · SQLite: ~/.xacpx/xacpx.sqlite`,
      });
      return;
    }
    if (parts[0] === 'xacpx' && parts[1] === 'plugin') {
      const sub = parts[2];
      const target = parts[3];
      if (sub === 'list') {
        const rows = plugins
          .filter((p) => p.installed)
          .map((p) => `  ${p.enabled ? '●' : '○'} ${p.id.padEnd(20)} v${p.version}  ${p.broken ? '[ERROR]' : p.enabled ? 'enabled' : 'disabled'}${p.hasWebUi ? '  (Web UI)' : ''}`);
        terminalLines.push({ id: `tl_${++seqCounter}`, kind: 'out', text: rows.join('\n') || '  (no plugins installed)' });
        return;
      }
      if ((sub === 'remove' || sub === 'uninstall') && target) {
        const ok = uninstallPlugin(target);
        terminalLines.push({
          id: `tl_${++seqCounter}`,
          kind: ok ? 'ok' : 'err',
          text: ok
            ? `Removed ${target} from ~/.xacpx/plugins/registry.json and notified live daemon.`
            : `Plugin "${target}" not found or protected.`,
        });
        return;
      }
      if (sub === 'disable' && target) {
        const p = getPlugin(target);
        if (p && p.installed) {
          togglePlugin(target, false);
          terminalLines.push({ id: `tl_${++seqCounter}`, kind: 'ok', text: `Disabled ${target}. UI slots cleaned immediately.` });
        } else {
          terminalLines.push({ id: `tl_${++seqCounter}`, kind: 'err', text: `Plugin "${target}" is not installed.` });
        }
        return;
      }
      if (sub === 'install' && target) {
        const hit = plugins.find((p) => p.id === target || p.spec === target);
        if (hit) {
          installPlugin(hit.id);
          terminalLines.push({ id: `tl_${++seqCounter}`, kind: 'ok', text: `Hot-installed ${hit.id}@${hit.version} into running Cordis kernel.` });
        } else {
          const created = installCustomNpmOrLocal(target, target.startsWith('/') || target.startsWith('~') || target.startsWith('.') ? 'local' : 'npm');
          terminalLines.push({ id: `tl_${++seqCounter}`, kind: 'ok', text: `Hot-installed ${created?.id} into running Cordis kernel.` });
        }
        return;
      }
    }
    terminalLines.push({ id: `tl_${++seqCounter}`, kind: 'muted', text: `zsh: try "xacpx status", "xacpx plugin list", or "help"` });
  };

  const addKanbanTask = (title: string) => {
    const clean = title.trim();
    if (!clean) return;
    kanbanTasks.unshift({ id: `k_${++seqCounter}`, title: clean, tag: 'New', done: false });
    logRpc('plugin.kanban.add', 'macbook-local', clean);
  };

  const toggleKanbanTask = (id: string) => {
    const task = kanbanTasks.find((t) => t.id === id);
    if (!task) return;
    task.done = !task.done;
    logRpc('plugin.kanban.toggle', 'macbook-local', `${id} done=${task.done}`);
  };

  const triggerBrokenPluginDemo = () => {
    installPlugin('broken-demo-plugin', { silent: true });
    pushToast(
      isZh()
        ? '已触发故障插件测试：仅 pane.banner 被隔离，工作台毫发无伤！'
        : 'Broken plugin triggered: isolated inside pane.banner Error Boundary!',
      'broken-demo-plugin',
      true,
    );
  };

  const askAgentToFixBroken = () => {
    uninstallPlugin('broken-demo-plugin');
    const thId = activeThreadId();
    if (thId) {
      triggerAgentPluginBuild(
        thId,
        isZh()
          ? 'broken-demo-plugin 在 pane.banner 抛出 TypeError，请帮我卸载它并换装稳定的番茄钟与看板插件。'
          : 'broken-demo-plugin threw a TypeError in pane.banner. Replace it with working Pomodoro & Kanban plugins.',
      );
    }
  };

  const dispose = () => {
    stopPomodoro();
    timers.forEach((t) => clearTimeout(t));
    timers.clear();
  };

  return {
    machines,
    threads,
    openPaneIds,
    focusedPaneIndex,
    splitMode,
    pluginsOpen,
    pluginsTab,
    terminalOpen,
    drawerOpen,
    safeMode,
    fullscreen,
    createDialogOpen,
    plugins,
    rpcLogs,
    kanbanTasks,
    customCssInjected,
    pomodoroSeconds,
    pomodoroRunning,
    toasts,
    terminalLines,
    getPlugin,
    isPluginActive,
    getThread,
    activeThreadId,
    openThread,
    toggleSplit,
    closePane,
    createThread,
    switchTarget,
    forkThread,
    clearThread,
    startPomodoro,
    stopPomodoro,
    resetPomodoro,
    installPlugin,
    togglePlugin,
    reloadPlugin,
    uninstallPlugin,
    installCustomNpmOrLocal,
    updatePluginConfig,
    slashCommands,
    sendMessage,
    resolvePermission,
    triggerPermissionDemo,
    triggerAgentPluginBuild,
    triggerBrokenPluginDemo,
    askAgentToFixBroken,
    runTerminalCommand,
    addKanbanTask,
    toggleKanbanTask,
    dismissToast,
    dispose,
  };
}

export type WorkbenchSandbox = ReturnType<typeof createWorkbenchSandbox>;
