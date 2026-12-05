<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { useData } from 'vitepress';
import UiIcon from './UiIcon.vue';
import {
  AGENT_LABELS,
  MODELS_BY_AGENT,
  createWorkbenchSandbox,
  type AgentId,
  type MachineId,
  type ThreadKind,
} from './sandbox-engine';

const { lang } = useData();
const zh = computed(() => lang.value.startsWith('zh'));

const sb = createWorkbenchSandbox(() => zh.value);

const sidebarOpen = ref(true);
const searchQuery = ref('');
const drafts = reactive<Record<string, string>>({});
const expandedTraces = reactive<Record<string, boolean>>({});
const npmInput = ref('');
const localInput = ref('~/.xacpx/plugins/local/my-widget');
const kanbanInput = ref('');
const terminalInput = ref('');
const timelineRefs = ref<Record<string, HTMLElement | null>>({});

const newThreadForm = reactive<{
  title: string;
  kind: ThreadKind;
  machine: MachineId;
  agent: AgentId;
  workspace: string;
}>({
  title: '',
  kind: 'session',
  machine: 'macbook-local',
  agent: 'claude',
  workspace: '~/code/xacpx',
});

const filteredThreads = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  if (!q) return sb.threads;
  return sb.threads.filter(
    (t) =>
      t.title.toLowerCase().includes(q) ||
      t.agent.toLowerCase().includes(q) ||
      t.machine.toLowerCase().includes(q),
  );
});

const installedPlugins = computed(() => sb.plugins.filter((p) => p.installed));
const activePluginCount = computed(() => sb.plugins.filter((p) => p.installed && p.enabled).length);
const channelPlugins = computed(() => sb.plugins.filter((p) => p.category === 'channel'));
const marketPlugins = computed(() => sb.plugins.filter((p) => p.id !== 'core-commands'));

const isMidnightTheme = computed(() => sb.isPluginActive('cobalt-glass-theme'));
const showPomodoro = computed(() => sb.isPluginActive('pomodoro-topbar'));
const showKanban = computed(() => sb.isPluginActive('sprint-kanban') && sb.drawerOpen.value);
const showRpcInspector = computed(() => sb.isPluginActive('rpc-inspector'));
const showBrokenBanner = computed(() => sb.isPluginActive('broken-demo-plugin'));
const customTopbarPlugins = computed(() =>
  sb.safeMode.value
    ? []
    : sb.plugins.filter(
        (p) =>
          p.installed &&
          p.enabled &&
          p.hasWebUi &&
          p.slots.includes('topbar.right') &&
          !['pomodoro-topbar', 'sprint-kanban'].includes(p.id),
      ),
);

const pomodoroFormatted = computed(() => {
  const m = Math.floor(sb.pomodoroSeconds.value / 60);
  const s = sb.pomodoroSeconds.value % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
});

const availableAgentsForMachine = (machineId: MachineId): AgentId[] => {
  return sb.machines.find((m) => m.id === machineId)?.agents ?? ['claude'];
};

watch(
  () => newThreadForm.machine,
  (m) => {
    const allowed = availableAgentsForMachine(m);
    if (!allowed.includes(newThreadForm.agent)) {
      newThreadForm.agent = allowed[0];
    }
  },
);

const slashSuggestions = (threadId: string) => {
  const val = (drafts[threadId] ?? '').trimStart();
  if (!val.startsWith('/')) return [];
  const token = val.split(/\s+/)[0].toLowerCase();
  if (val.includes(' ')) return [];
  return sb.slashCommands().filter((c) => c.name.startsWith(token));
};

const submitDraft = (threadId: string) => {
  const val = (drafts[threadId] ?? '').trim();
  if (!val) return;
  drafts[threadId] = '';
  sb.sendMessage(threadId, val);
  scrollTimelineToBottom(threadId);
};

const pickSlashCommand = (threadId: string, cmdName: string) => {
  if (['/help', '/status', '/plugins', '/clear'].includes(cmdName)) {
    drafts[threadId] = '';
    sb.sendMessage(threadId, cmdName);
    scrollTimelineToBottom(threadId);
  } else {
    drafts[threadId] = `${cmdName} `;
  }
};

const scrollTimelineToBottom = (threadId: string) => {
  nextTick(() => {
    const el = timelineRefs.value[threadId];
    if (el) el.scrollTop = el.scrollHeight;
  });
};

const handleCreateThread = () => {
  sb.createThread({ ...newThreadForm });
  newThreadForm.title = '';
  sb.createDialogOpen.value = false;
};

const handleNpmInstall = () => {
  if (!npmInput.value.trim()) return;
  sb.installCustomNpmOrLocal(npmInput.value, 'npm');
  npmInput.value = '';
};

const handleLocalInstall = () => {
  if (!localInput.value.trim()) return;
  sb.installCustomNpmOrLocal(localInput.value, 'local');
};

const handleAskAgentBuild = () => {
  sb.pluginsOpen.value = false;
  const thId = sb.activeThreadId();
  if (thId) {
    sb.triggerAgentPluginBuild(thId);
    scrollTimelineToBottom(thId);
  }
};

const handleAddKanban = () => {
  if (!kanbanInput.value.trim()) return;
  sb.addKanbanTask(kanbanInput.value);
  kanbanInput.value = '';
};

const handleTerminalSubmit = () => {
  if (!terminalInput.value.trim()) return;
  sb.runTerminalCommand(terminalInput.value);
  terminalInput.value = '';
};

const pulseKind = ref<'plugin' | 'switch' | 'permission' | 'crash' | null>(null);
let pulseTimer: ReturnType<typeof setTimeout> | null = null;

const triggerPulse = (kind: 'plugin' | 'switch' | 'permission' | 'crash') => {
  pulseKind.value = null;
  if (pulseTimer) clearTimeout(pulseTimer);
  nextTick(() => {
    pulseKind.value = kind;
    pulseTimer = setTimeout(() => {
      pulseKind.value = null;
    }, 1500);
  });
};

const runMission = (mission: 'plugin' | 'switch' | 'permission' | 'crash') => {
  sb.pluginsOpen.value = false;
  triggerPulse(mission);
  if (mission === 'plugin') {
    const thId = sb.activeThreadId() ?? sb.threads[0].id;
    sb.openThread(thId);
    sb.triggerAgentPluginBuild(thId);
    scrollTimelineToBottom(thId);
  } else if (mission === 'switch') {
    sb.openThread('thr_release_guard');
    const th = sb.getThread('thr_release_guard');
    if (th) {
      const nextMachine: MachineId = th.machine === 'macbook-local' ? 'linux-gpu' : 'macbook-local';
      const nextAgent: AgentId = nextMachine === 'linux-gpu' ? 'codex' : 'claude';
      sb.switchTarget(th.id, { machine: nextMachine, agent: nextAgent });
      scrollTimelineToBottom(th.id);
    }
  } else if (mission === 'permission') {
    const thId = sb.activeThreadId() ?? sb.threads[0].id;
    sb.openThread(thId);
    sb.triggerPermissionDemo(thId);
    scrollTimelineToBottom(thId);
  } else if (mission === 'crash') {
    sb.safeMode.value = false;
    sb.triggerBrokenPluginDemo();
  }
};

const toggleThemePlugin = () => {
  sb.pluginsOpen.value = false;
  triggerPulse('plugin');
  const p = sb.getPlugin('cobalt-glass-theme');
  if (!p) return;
  if (!p.installed) {
    sb.installPlugin('cobalt-glass-theme');
  } else {
    sb.togglePlugin('cobalt-glass-theme');
  }
};

const focusAgentThread = (agent: AgentId) => {
  sb.pluginsOpen.value = false;
  triggerPulse('switch');
  const existing = sb.threads.find((t) => t.agent === agent);
  if (existing) {
    sb.openThread(existing.id);
  } else {
    const th = sb.threads[0];
    if (th) {
      const machine: MachineId = agent === 'codex' ? 'linux-gpu' : 'macbook-local';
      sb.openThread(th.id);
      sb.switchTarget(th.id, { machine, agent });
    }
  }
};

const formatInline = (raw: string) => {
  const escaped = raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return escaped
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\n/g, '<br>');
};

const agentIcon = (agent?: AgentId) => {
  if (agent === 'codex') return 'openai';
  if (agent === 'gemini') return 'gemini';
  if (agent === 'omp') return 'mcp';
  return 'claude';
};

defineExpose({
  triggerMission: runMission,
  installPlugin: (id: string) => sb.installPlugin(id),
  toggleThemePlugin,
  focusAgentThread,
  openPluginCenter: (tab: 'installed' | 'market' | 'local' = 'market') => {
    sb.pluginsTab.value = tab;
    sb.pluginsOpen.value = true;
  },
});

onBeforeUnmount(() => {
  if (pulseTimer) clearTimeout(pulseTimer);
  sb.dispose();
});
</script>

<template>
  <section id="live-workbench" class="xw-section" :class="{ 'is-fullscreen': sb.fullscreen.value }">
    <!-- Quick Mission Strip above the live window -->
    <div v-if="!sb.fullscreen.value" class="xw-missions" role="region" :aria-label="zh ? '在线互动体验' : 'Interactive demos'">
      <span class="xw-missions-label">
        <span class="xw-live-dot" />
        {{ zh ? '真实可交互工作台 · 任意点击或输入' : 'Live interactive workbench · click or type anything' }}
      </span>
      <div class="xw-mission-pills">
        <button type="button" class="xw-pill xw-pill-accent" data-mission="plugin" @click="runMission('plugin')">
          <UiIcon name="sparkles" :size="13" />
          {{ zh ? '让 Agent 现场造插件' : 'Ask Agent to build a plugin' }}
        </button>
        <button type="button" class="xw-pill" data-mission="switch" @click="runMission('switch')">
          <UiIcon name="server" :size="13" />
          {{ zh ? '跨机无缝热切' : 'Switch machine & agent' }}
        </button>
        <button type="button" class="xw-pill" data-mission="permission" @click="runMission('permission')">
          <UiIcon name="shield" :size="13" />
          {{ zh ? '体验 ACP 权限审批' : 'Test ACP permission' }}
        </button>
        <button type="button" class="xw-pill" data-mission="crash" @click="runMission('crash')">
          <UiIcon name="alert" :size="13" />
          {{ zh ? '模拟插件崩溃与急救' : 'Crash & rescue demo' }}
        </button>
      </div>
    </div>

    <!-- Main Workbench Application Window with Animated Optical Chassis -->
    <div
      class="xw-chassis"
      :class="{
        'is-midnight': isMidnightTheme,
        'is-safe': sb.safeMode.value,
      }"
      :data-pulse="pulseKind ?? undefined"
    >
      <div class="xw-chassis-beam" aria-hidden="true" />
      <div
        class="xw-shell"
        :class="{
          'is-midnight': isMidnightTheme,
          'is-safe': sb.safeMode.value,
        }"
      >
      <!-- Top Chrome Bar (topbar.left / topbar.center / topbar.right) -->
      <header class="xw-topbar">
        <div class="xw-topbar-left">
          <div class="xw-traffic" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
          <button
            type="button"
            class="xw-icon-btn"
            :title="zh ? '展开/收起侧边栏' : 'Toggle sidebar'"
            @click="sidebarOpen = !sidebarOpen"
          >
            <UiIcon name="sidebar" :size="15" />
          </button>
          <span class="xw-brand-chip">xacpx</span>
          <span class="xw-url-chip">127.0.0.1:7138{{ sb.safeMode.value ? '/?safe=1' : '' }}</span>
        </div>

        <div class="xw-topbar-right">
          <!-- REAL LIVE PLUGIN SLOT: topbar.right -->
          <div v-if="showPomodoro" class="xw-slot-widget xw-pomo" data-slot="topbar.right">
            <span class="xw-pomo-dot" :class="{ active: sb.pomodoroRunning.value }" />
            <span class="xw-pomo-label">{{ sb.getPlugin('pomodoro-topbar')?.config.label || 'Focus' }}</span>
            <span class="xw-pomo-time">{{ pomodoroFormatted }}</span>
            <button
              type="button"
              class="xw-mini-btn"
              :title="sb.pomodoroRunning.value ? 'Pause' : 'Start'"
              @click="sb.pomodoroRunning.value ? sb.stopPomodoro() : sb.startPomodoro()"
            >
              <UiIcon :name="sb.pomodoroRunning.value ? 'pause' : 'play'" :size="11" />
            </button>
            <button type="button" class="xw-mini-btn" title="Reset" @click="sb.resetPomodoro()">
              <UiIcon name="rotate" :size="11" />
            </button>
          </div>

          <button
            v-if="sb.isPluginActive('sprint-kanban')"
            type="button"
            class="xw-slot-widget xw-slot-btn"
            :class="{ active: sb.drawerOpen.value }"
            data-slot="topbar.right"
            @click="sb.drawerOpen.value = !sb.drawerOpen.value"
          >
            <UiIcon name="blocks" :size="12" />
            {{ sb.getPlugin('sprint-kanban')?.config.title || 'Sprint Board' }}
            <span class="xw-badge">{{ sb.kanbanTasks.filter((t) => !t.done).length }}</span>
          </button>

          <span
            v-for="cp in customTopbarPlugins"
            :key="cp.id"
            class="xw-slot-widget"
            data-slot="topbar.right"
          >
            <UiIcon name="sparkles" :size="11" />
            {{ cp.name }}
          </span>

          <div class="xw-topbar-actions">
            <button
              type="button"
              class="xw-tool-btn"
              :class="{ active: sb.splitMode.value }"
              :title="zh ? '分屏切换' : 'Split panes'"
              @click="sb.toggleSplit()"
            >
              <UiIcon name="split" :size="14" />
              <span class="xw-hide-sm">{{ zh ? '分屏' : 'Split' }}</span>
            </button>

            <button
              type="button"
              class="xw-tool-btn"
              :class="{ active: sb.terminalOpen.value }"
              :title="zh ? '终端' : 'Terminal'"
              @click="sb.terminalOpen.value = !sb.terminalOpen.value"
            >
              <UiIcon name="terminal" :size="14" />
              <span class="xw-hide-sm">{{ zh ? '终端' : 'Terminal' }}</span>
            </button>

            <button
              type="button"
              class="xw-tool-btn"
              :class="{ active: sb.pluginsOpen.value }"
              data-open-plugins
              @click="sb.pluginsOpen.value = !sb.pluginsOpen.value"
            >
              <UiIcon name="blocks" :size="14" />
              <span>{{ zh ? '插件' : 'Plugins' }}</span>
              <span class="xw-badge">{{ activePluginCount }}</span>
            </button>

            <button
              type="button"
              class="xw-tool-btn"
              :class="{ warn: sb.safeMode.value }"
              :title="zh ? '切换 ?safe=1 安全模式' : 'Toggle ?safe=1 safe mode'"
              data-toggle-safe
              @click="sb.safeMode.value = !sb.safeMode.value"
            >
              <UiIcon name="shield" :size="14" />
              <span class="xw-hide-md">?safe=1</span>
            </button>

            <button
              type="button"
              class="xw-icon-btn"
              :title="sb.fullscreen.value ? (zh ? '退出全屏' : 'Exit fullscreen') : (zh ? '全屏试用' : 'Fullscreen trial')"
              @click="sb.fullscreen.value = !sb.fullscreen.value"
            >
              <UiIcon :name="sb.fullscreen.value ? 'minimize' : 'maximize'" :size="14" />
            </button>
          </div>
        </div>
      </header>

      <!-- Safe Mode Escape Hatch Banner -->
      <div v-if="sb.safeMode.value" class="xw-safe-banner" role="status">
        <div class="xw-safe-text">
          <UiIcon name="shield" :size="14" />
          <span>
            {{
              zh
                ? '安全模式（?safe=1）已开启：已跳过全部前端插件脚本与样式。随时打开插件中心禁用，或终端执行 xacpx plugin remove <id>。'
                : 'Safe Mode (?safe=1) active: all frontend plugin scripts & styles skipped. Open Plugin Center or run `xacpx plugin remove <id>`.'
            }}
          </span>
        </div>
        <div class="xw-safe-actions">
          <button type="button" class="xw-mini-action" @click="sb.pluginsOpen.value = true">
            {{ zh ? '插件中心' : 'Plugin Center' }}
          </button>
          <button type="button" class="xw-mini-action primary" @click="sb.safeMode.value = false">
            {{ zh ? '恢复插件' : 'Exit Safe Mode' }}
          </button>
        </div>
      </div>

      <!-- Main Body Grid -->
      <div class="xw-body" :class="{ 'no-sidebar': !sidebarOpen }">
        <!-- Left Sidebar -->
        <aside v-if="sidebarOpen" class="xw-sidebar">
          <div class="xw-sidebar-head">
            <div class="xw-search">
              <UiIcon name="search" :size="13" />
              <input
                v-model="searchQuery"
                type="text"
                :placeholder="zh ? '筛选 Threads…' : 'Filter threads…'"
                :aria-label="zh ? '筛选线程' : 'Filter threads'"
              />
            </div>
            <button
              type="button"
              class="xw-new-btn"
              :title="zh ? '新建 Thread' : 'New Thread'"
              data-new-thread
              @click="sb.createDialogOpen.value = true"
            >
              <UiIcon name="plus" :size="14" />
            </button>
          </div>

          <!-- Connected Machines -->
          <div class="xw-side-group">
            <div class="xw-side-label">{{ zh ? '在线机器' : 'Machines' }}</div>
            <div class="xw-machine-list">
              <div v-for="m in sb.machines" :key="m.id" class="xw-machine-row">
                <UiIcon :name="m.role === 'local' ? 'laptop' : 'server'" :size="13" />
                <span class="xw-machine-name">{{ m.name }}</span>
                <span class="xw-machine-meta">{{ m.role === 'local' ? 'local' : `${m.latencyMs}ms` }}</span>
                <span class="xw-dot-online" />
              </div>
            </div>
          </div>

          <!-- Threads List -->
          <div class="xw-side-group xw-side-threads">
            <div class="xw-side-label">
              <span>Threads</span>
              <span class="xw-count">{{ filteredThreads.length }}</span>
            </div>
            <div class="xw-thread-list">
              <div
                v-for="th in filteredThreads"
                :key="th.id"
                class="xw-thread-row"
                :class="{ active: sb.openPaneIds.value.includes(th.id) }"
                @click="sb.openThread(th.id, false)"
              >
                <div class="xw-thread-main">
                  <div class="xw-thread-title-row">
                    <UiIcon
                      :name="th.kind === 'group' ? 'users' : th.kind === 'direct' ? 'bot' : 'message'"
                      :size="13"
                    />
                    <span class="xw-thread-title">{{ th.title }}</span>
                  </div>
                  <div class="xw-thread-sub">
                    <span>{{ th.machine === 'linux-gpu' ? 'Linux-GPU' : 'Local' }}</span>
                    <span>·</span>
                    <span>{{ AGENT_LABELS[th.agent] }}</span>
                  </div>
                </div>
                <button
                  type="button"
                  class="xw-split-open"
                  :title="zh ? '在右侧分屏打开' : 'Open in split pane'"
                  @click.stop="sb.openThread(th.id, true)"
                >
                  <UiIcon name="split" :size="12" />
                </button>
              </div>
            </div>
          </div>

          <!-- Optional IM Channels Slot (sidebar.bottom) -->
          <div class="xw-side-bottom">
            <div class="xw-side-label">{{ zh ? '外部 IM 频道插件' : 'Channel Plugins' }}</div>
            <div class="xw-channel-chips">
              <button
                v-for="ch in channelPlugins"
                :key="ch.id"
                type="button"
                class="xw-ch-chip"
                :class="{ on: ch.installed && ch.enabled }"
                @click="ch.installed ? sb.togglePlugin(ch.id) : (sb.pluginsTab.value = 'market', sb.pluginsOpen.value = true)"
              >
                <span class="xw-ch-dot" />
                {{ ch.name.replace(' Channel', '') }}
              </button>
            </div>
          </div>
        </aside>

        <!-- Center Stage: Split Panes + Optional Bottom Panel / Terminal -->
        <div class="xw-stage">
          <div class="xw-panes" :class="{ split: sb.openPaneIds.value.length > 1 }">
            <article
              v-for="(tid, idx) in sb.openPaneIds.value"
              :key="`${tid}-${idx}`"
              class="xw-pane"
              :class="{ focused: sb.focusedPaneIndex.value === idx }"
              @mousedown="sb.focusedPaneIndex.value = idx"
            >
              <template v-if="sb.getThread(tid)">
                <!-- Pane Header with Live Machine / Agent / Model Switcher -->
                <div class="xw-pane-head">
                  <div class="xw-pane-id">
                    <span class="xw-kind-tag">{{ sb.getThread(tid)!.kind }}</span>
                    <strong class="xw-pane-title">{{ sb.getThread(tid)!.title }}</strong>
                    <span class="xw-pane-ws">{{ sb.getThread(tid)!.workspace }}</span>
                  </div>

                  <div class="xw-switcher">
                    <select
                      class="xw-select"
                      :value="sb.getThread(tid)!.machine"
                      :aria-label="zh ? '切换执行机器' : 'Switch execution machine'"
                      @change="sb.switchTarget(tid, { machine: ($event.target as HTMLSelectElement).value as MachineId })"
                    >
                      <option v-for="m in sb.machines" :key="m.id" :value="m.id">
                        {{ m.name }}
                      </option>
                    </select>

                    <select
                      class="xw-select"
                      :value="sb.getThread(tid)!.agent"
                      :aria-label="zh ? '切换 Agent' : 'Switch agent'"
                      @change="sb.switchTarget(tid, { agent: ($event.target as HTMLSelectElement).value as AgentId })"
                    >
                      <option
                        v-for="ag in availableAgentsForMachine(sb.getThread(tid)!.machine)"
                        :key="ag"
                        :value="ag"
                      >
                        {{ AGENT_LABELS[ag] }}
                      </option>
                    </select>

                    <select
                      class="xw-select xw-hide-sm"
                      :value="sb.getThread(tid)!.model"
                      :aria-label="zh ? '切换模型' : 'Switch model'"
                      @change="sb.switchTarget(tid, { model: ($event.target as HTMLSelectElement).value })"
                    >
                      <option
                        v-for="mod in MODELS_BY_AGENT[sb.getThread(tid)!.agent]"
                        :key="mod"
                        :value="mod"
                      >
                        {{ mod }}
                      </option>
                    </select>

                    <button
                      type="button"
                      class="xw-icon-btn"
                      :title="zh ? 'Fork 分叉到分屏' : 'Fork into split pane'"
                      @click="sb.forkThread(tid)"
                    >
                      <UiIcon name="branch" :size="13" />
                    </button>

                    <button
                      v-if="sb.openPaneIds.value.length > 1"
                      type="button"
                      class="xw-icon-btn"
                      :title="zh ? '关闭分屏' : 'Close pane'"
                      @click.stop="sb.closePane(idx)"
                    >
                      <UiIcon name="x" :size="13" />
                    </button>
                  </div>
                </div>

                <!-- REAL PLUGIN SLOT: pane.banner with Error Boundary -->
                <div v-if="showBrokenBanner" class="xw-error-boundary" data-error-boundary="broken-demo-plugin">
                  <div class="xw-eb-head">
                    <UiIcon name="alert" :size="14" />
                    <strong>
                      {{
                        zh
                          ? '插件故障已隔离（pane.banner）— 工作台正常运行'
                          : 'Plugin error isolated in pane.banner — Workbench unaffected'
                      }}
                    </strong>
                  </div>
                  <code class="xw-eb-stack">TypeError: Cannot read properties of undefined (reading 'mountBanner') at broken-demo-plugin/web.js:14</code>
                  <div class="xw-eb-actions">
                    <button type="button" class="xw-mini-action" @click="sb.uninstallPlugin('broken-demo-plugin')">
                      {{ zh ? '一键卸载插件' : 'Disable & Remove' }}
                    </button>
                    <button type="button" class="xw-mini-action primary" @click="sb.askAgentToFixBroken()">
                      <UiIcon name="sparkles" :size="12" />
                      {{ zh ? '交给 Agent 修复' : 'Ask Agent to Fix' }}
                    </button>
                  </div>
                </div>

                <!-- Timeline -->
                <div
                  :ref="(el) => { timelineRefs[tid] = el as HTMLElement | null; }"
                  class="xw-timeline"
                >
                  <div
                    v-for="item in sb.getThread(tid)!.items"
                    :key="item.id"
                    class="xw-msg"
                    :class="`is-${item.kind}`"
                  >
                    <template v-if="item.kind === 'handoff' || item.kind === 'system'">
                      <div class="xw-divider-pill">
                        <UiIcon v-if="item.kind === 'handoff'" name="server" :size="12" />
                        <span>{{ item.text }}</span>
                      </div>
                    </template>

                    <template v-else-if="item.kind === 'command'">
                      <div class="xw-cmd-block">
                        <div class="xw-cmd-head">
                          <code>{{ item.speaker }}</code>
                          <span>plugin.commands.exec</span>
                        </div>
                        <pre>{{ item.text }}</pre>
                      </div>
                    </template>

                    <template v-else-if="item.kind === 'user'">
                      <div class="xw-user-bubble">{{ item.text }}</div>
                    </template>

                    <template v-else>
                      <div class="xw-assistant-card">
                        <div class="xw-asst-meta">
                          <UiIcon :name="agentIcon(item.agent)" :size="14" />
                          <strong>{{ item.speaker }}</strong>
                          <span v-if="item.model" class="xw-model-pill">{{ item.model }}</span>
                          <span class="xw-time">{{ item.timestamp }}</span>
                        </div>

                        <!-- Collapsible Tool Traces -->
                        <div v-if="item.traces?.length" class="xw-traces">
                          <div v-for="tr in item.traces" :key="tr.id" class="xw-trace">
                            <button
                              type="button"
                              class="xw-trace-btn"
                              @click="expandedTraces[tr.id] = !expandedTraces[tr.id]"
                            >
                              <UiIcon :name="expandedTraces[tr.id] ? 'chevron-down' : 'chevron-right'" :size="12" />
                              <span class="xw-trace-dot" :class="tr.status" />
                              <code class="xw-trace-tool">{{ tr.tool }}</code>
                              <span class="xw-trace-args">{{ tr.args }}</span>
                              <span v-if="tr.durationMs" class="xw-trace-ms">{{ tr.durationMs }}ms</span>
                            </button>
                            <pre v-if="expandedTraces[tr.id]" class="xw-trace-out">{{ tr.output }}</pre>
                          </div>
                        </div>

                        <div v-if="item.text" class="xw-asst-body" v-html="formatInline(item.text)" />
                        <span v-if="item.streaming" class="xw-cursor" aria-hidden="true" />

                        <!-- Interactive ACP Permission Card -->
                        <div v-if="item.permission" class="xw-perm-card" :class="item.permission.decision">
                          <div class="xw-perm-head">
                            <UiIcon name="shield" :size="13" />
                            <span>{{ zh ? 'ACP 权限审批' : 'ACP Permission Request' }}</span>
                            <code class="xw-perm-tool">{{ item.permission.tool }}</code>
                          </div>
                          <pre class="xw-perm-cmd">{{ item.permission.command }}</pre>
                          <p class="xw-perm-reason">{{ item.permission.reason }}</p>
                          <div v-if="item.permission.decision === 'pending'" class="xw-perm-actions">
                            <button
                              type="button"
                              class="xw-perm-btn allow"
                              data-perm-allow
                              @click="sb.resolvePermission(tid, item.id, 'allow_once')"
                            >
                              {{ zh ? '本次允许' : 'Allow once' }}
                            </button>
                            <button
                              type="button"
                              class="xw-perm-btn"
                              @click="sb.resolvePermission(tid, item.id, 'allow_always')"
                            >
                              {{ zh ? '始终允许' : 'Allow always' }}
                            </button>
                            <button
                              type="button"
                              class="xw-perm-btn danger"
                              @click="sb.resolvePermission(tid, item.id, 'reject_once')"
                            >
                              {{ zh ? '拒绝' : 'Reject' }}
                            </button>
                          </div>
                          <div v-else class="xw-perm-settled">
                            <UiIcon name="check" :size="12" />
                            <span>{{ zh ? '已决策：' : 'Outcome: ' }}<code>{{ item.permission.decision }}</code></span>
                          </div>
                        </div>
                      </div>
                    </template>
                  </div>
                </div>

                <!-- Composer with Live Slash Command Autocomplete -->
                <div class="xw-composer-wrap">
                  <div v-if="slashSuggestions(tid).length" class="xw-slash-menu" role="listbox">
                    <button
                      v-for="cmd in slashSuggestions(tid)"
                      :key="cmd.name"
                      type="button"
                      class="xw-slash-item"
                      @click="pickSlashCommand(tid, cmd.name)"
                    >
                      <code>{{ cmd.usage }}</code>
                      <span>{{ cmd.description }}</span>
                    </button>
                  </div>

                  <form class="xw-composer" @submit.prevent="submitDraft(tid)">
                    <input
                      v-model="drafts[tid]"
                      type="text"
                      class="xw-input"
                      :placeholder="
                        zh
                          ? '直接对话、输入 /help 跑斜杠命令，或说「帮我写个番茄钟插件」…'
                          : 'Message agent, type /help, or ask “build a Pomodoro & Kanban plugin”…'
                      "
                      :aria-label="zh ? '向 Agent 发送消息' : 'Message agent'"
                    />
                    <button type="submit" class="xw-send-btn" :disabled="!(drafts[tid] ?? '').trim()">
                      <UiIcon name="send" :size="14" />
                    </button>
                  </form>

                  <div class="xw-quick-prompts">
                    <button type="button" @click="sb.sendMessage(tid, zh ? '帮我写个番茄钟和看板插件' : 'Build a Pomodoro & Kanban plugin'); scrollTimelineToBottom(tid)">
                      {{ zh ? '+ 造番茄钟和看板插件' : '+ Build Pomodoro & Kanban' }}
                    </button>
                    <button type="button" @click="sb.sendMessage(tid, zh ? '换个 Midnight 主题' : 'Switch to Midnight theme'); scrollTimelineToBottom(tid)">
                      {{ zh ? '+ 注入 Midnight 主题' : '+ Inject Midnight theme' }}
                    </button>
                    <button type="button" @click="sb.sendMessage(tid, '/status'); scrollTimelineToBottom(tid)">
                      /status
                    </button>
                    <button type="button" @click="sb.sendMessage(tid, zh ? '打开 RPC 监控面板' : 'Open RPC Inspector'); scrollTimelineToBottom(tid)">
                      {{ zh ? '+ 打开 RPC 监控' : '+ Live RPC Inspector' }}
                    </button>
                  </div>
                </div>
              </template>
            </article>
          </div>

          <!-- Bottom Slot: Live RPC Inspector Plugin (panel.bottom) -->
          <div v-if="showRpcInspector" class="xw-bottom-panel" data-slot="panel.bottom">
            <div class="xw-bp-head">
              <div class="xw-bp-title">
                <span class="xw-live-dot" />
                <strong>Live RPC Inspector</strong>
                <span class="xw-bp-sub">panel.bottom · 44 Schema RPCs</span>
              </div>
              <button type="button" class="xw-icon-btn" @click="sb.togglePlugin('rpc-inspector', false)">
                <UiIcon name="x" :size="13" />
              </button>
            </div>
            <div class="xw-rpc-list">
              <div v-for="entry in sb.rpcLogs.slice(0, 6)" :key="entry.id" class="xw-rpc-row">
                <span class="xw-rpc-time">{{ entry.time }}</span>
                <code class="xw-rpc-name">{{ entry.name }}</code>
                <span class="xw-rpc-inst">{{ entry.instanceId }}</span>
                <span class="xw-rpc-sum">{{ entry.summary }}</span>
                <span class="xw-rpc-ms">{{ entry.durationMs }}ms</span>
              </div>
            </div>
          </div>

          <!-- Interactive Terminal Drawer -->
          <div v-if="sb.terminalOpen.value" class="xw-terminal">
            <div class="xw-bp-head">
              <div class="xw-bp-title">
                <UiIcon name="terminal" :size="13" />
                <strong>Terminal · MacBook-Local</strong>
                <span class="xw-bp-sub">RMUX PTY · try: xacpx plugin list / xacpx plugin remove &lt;id&gt;</span>
              </div>
              <button type="button" class="xw-icon-btn" @click="sb.terminalOpen.value = false">
                <UiIcon name="x" :size="13" />
              </button>
            </div>
            <div class="xw-term-log">
              <div v-for="line in sb.terminalLines" :key="line.id" class="xw-term-line" :class="line.kind">
                {{ line.text }}
              </div>
            </div>
            <form class="xw-term-form" @submit.prevent="handleTerminalSubmit">
              <span class="xw-term-prompt">$</span>
              <input
                v-model="terminalInput"
                type="text"
                class="xw-term-input"
                placeholder="xacpx status | xacpx plugin list | xacpx plugin remove broken-demo-plugin"
                aria-label="Terminal input"
              />
            </form>
          </div>
        </div>

        <!-- REAL PLUGIN SLOT: drawer.right (Sprint Kanban Board) -->
        <aside v-if="showKanban" class="xw-drawer" data-slot="drawer.right">
          <div class="xw-drawer-head">
            <div>
              <strong>{{ sb.getPlugin('sprint-kanban')?.config.title || 'Sprint Board' }}</strong>
              <span>drawer.right · sprint-kanban</span>
            </div>
            <button type="button" class="xw-icon-btn" @click="sb.drawerOpen.value = false">
              <UiIcon name="x" :size="13" />
            </button>
          </div>
          <form class="xw-kanban-add" @submit.prevent="handleAddKanban">
            <input
              v-model="kanbanInput"
              type="text"
              :placeholder="zh ? '添加任务…' : 'Add a task…'"
              :aria-label="zh ? '添加看板任务' : 'Add kanban task'"
            />
            <button type="submit"><UiIcon name="plus" :size="13" /></button>
          </form>
          <div class="xw-kanban-list">
            <label v-for="task in sb.kanbanTasks" :key="task.id" class="xw-kanban-item" :class="{ done: task.done }">
              <input type="checkbox" :checked="task.done" @change="sb.toggleKanbanTask(task.id)" />
              <span class="xw-kanban-title">{{ task.title }}</span>
              <span class="xw-kanban-tag">{{ task.tag }}</span>
            </label>
          </div>
        </aside>
      </div>

      <!-- 3-Tab Plugin Center Overlay -->
      <div v-if="sb.pluginsOpen.value" class="xw-overlay" @click.self="sb.pluginsOpen.value = false">
        <div class="xw-modal xw-plugins-modal" role="dialog" :aria-label="zh ? '插件中心' : 'Plugin Center'">
          <div class="xw-modal-head">
            <div class="xw-modal-title">
              <UiIcon name="blocks" :size="16" />
              <strong>{{ zh ? 'Cordis 插件中心' : 'Cordis Plugin Center' }}</strong>
              <span class="xw-modal-sub">{{ zh ? '热安装 · 零重启 · 20 UI Slots' : 'Hot install · zero restart · 20 UI slots' }}</span>
            </div>
            <button type="button" class="xw-icon-btn" @click="sb.pluginsOpen.value = false">
              <UiIcon name="x" :size="15" />
            </button>
          </div>

          <div class="xw-tabs" role="tablist">
            <button type="button" :class="{ active: sb.pluginsTab.value === 'installed' }" @click="sb.pluginsTab.value = 'installed'">
              {{ zh ? `已安装 (${installedPlugins.length})` : `Installed (${installedPlugins.length})` }}
            </button>
            <button type="button" :class="{ active: sb.pluginsTab.value === 'market' }" @click="sb.pluginsTab.value = 'market'">
              {{ zh ? '插件市场' : 'Marketplace' }}
            </button>
            <button type="button" :class="{ active: sb.pluginsTab.value === 'local' }" @click="sb.pluginsTab.value = 'local'">
              {{ zh ? '本地私有 / Agent 造插件' : 'Local & Agent Authoring' }}
            </button>
          </div>

          <div class="xw-modal-body">
            <!-- Tab 1: Installed -->
            <template v-if="sb.pluginsTab.value === 'installed'">
              <div v-for="p in installedPlugins" :key="p.id" class="xw-plugin-card">
                <div class="xw-plugin-top">
                  <div>
                    <div class="xw-plugin-name-row">
                      <strong>{{ p.name }}</strong>
                      <span class="xw-ver">v{{ p.version }}</span>
                      <span v-if="p.hasWebUi" class="xw-ui-tag">Web UI</span>
                      <span v-if="p.broken" class="xw-err-tag">Error Boundary</span>
                    </div>
                    <p>{{ p.description }}</p>
                  </div>
                  <div class="xw-plugin-controls">
                    <button
                      type="button"
                      class="xw-toggle"
                      :class="{ on: p.enabled }"
                      :aria-pressed="p.enabled"
                      @click="sb.togglePlugin(p.id)"
                    >
                      <span />
                    </button>
                    <button type="button" class="xw-icon-btn" :title="zh ? '热重载' : 'Hot reload'" @click="sb.reloadPlugin(p.id)">
                      <UiIcon name="refresh" :size="13" />
                    </button>
                    <button
                      v-if="p.id !== 'core-commands'"
                      type="button"
                      class="xw-icon-btn danger"
                      :title="zh ? '卸载' : 'Uninstall'"
                      @click="sb.uninstallPlugin(p.id)"
                    >
                      <UiIcon name="trash" :size="13" />
                    </button>
                  </div>
                </div>

                <!-- Dynamic JSON-Schema Config Preview -->
                <div v-if="p.id === 'pomodoro-topbar'" class="xw-plugin-cfg">
                  <label>
                    <span>{{ zh ? '专注时长（分钟）' : 'Focus duration (min)' }}</span>
                    <input
                      type="number"
                      min="1"
                      max="90"
                      :value="p.config.minutes"
                      @input="sb.updatePluginConfig(p.id, 'minutes', Number(($event.target as HTMLInputElement).value))"
                    />
                  </label>
                  <label>
                    <span>{{ zh ? '标签名' : 'Label' }}</span>
                    <input
                      type="text"
                      :value="p.config.label"
                      @input="sb.updatePluginConfig(p.id, 'label', ($event.target as HTMLInputElement).value)"
                    />
                  </label>
                </div>
              </div>
              <div class="xw-cli-hint">
                <UiIcon name="terminal" :size="13" />
                <span>{{ zh ? '离线急救：' : 'Offline CLI rescue: ' }}<code>xacpx plugin remove &lt;id&gt; --purge</code></span>
              </div>
            </template>

            <!-- Tab 2: Marketplace -->
            <template v-else-if="sb.pluginsTab.value === 'market'">
              <form class="xw-install-form" @submit.prevent="handleNpmInstall">
                <input
                  v-model="npmInput"
                  type="text"
                  :placeholder="zh ? '输入任意 npm 插件包名，例如 @acme/xacpx-git-hud…' : 'Install any npm package, e.g. @acme/xacpx-git-hud…'"
                />
                <button type="submit" class="xw-mini-action primary">
                  <UiIcon name="download" :size="13" />
                  {{ zh ? '安装 npm 包' : 'Install npm' }}
                </button>
              </form>

              <div class="xw-market-grid">
                <div v-for="p in marketPlugins" :key="p.id" class="xw-market-card">
                  <div class="xw-plugin-name-row">
                    <strong>{{ p.name }}</strong>
                    <span class="xw-ver">{{ p.category }}</span>
                  </div>
                  <p>{{ p.description }}</p>
                  <div class="xw-market-foot">
                    <code>{{ p.spec || p.sourcePath }}</code>
                    <button
                      v-if="!p.installed"
                      type="button"
                      class="xw-mini-action primary"
                      :data-install-plugin="p.id"
                      @click="sb.installPlugin(p.id)"
                    >
                      {{ zh ? '一键安装' : 'Install' }}
                    </button>
                    <button
                      v-else
                      type="button"
                      class="xw-mini-action"
                      @click="sb.uninstallPlugin(p.id)"
                    >
                      {{ zh ? '已安装 · 卸载' : 'Installed · Remove' }}
                    </button>
                  </div>
                </div>
              </div>
            </template>

            <!-- Tab 3: Local & Agent Authoring -->
            <template v-else>
              <div class="xw-agent-cta">
                <div>
                  <strong>{{ zh ? '和 Agent 聊一句，现场写出并热装私有插件' : 'Describe what you want — your Agent builds & hot-installs it' }}</strong>
                  <p>
                    {{
                      zh
                        ? 'Agent 自动调用 plugin_sdk_docs → plugin_scaffold → plugin_install_local，零构建秒级生效。'
                        : 'Agent calls plugin_sdk_docs → plugin_scaffold → plugin_install_local with zero build step.'
                    }}
                  </p>
                </div>
                <button type="button" class="xw-mini-action primary" @click="handleAskAgentBuild">
                  <UiIcon name="sparkles" :size="13" />
                  {{ zh ? '立即用 Agent 创造插件' : 'Create with Agent' }}
                </button>
              </div>

              <form class="xw-install-form" @submit.prevent="handleLocalInstall">
                <input v-model="localInput" type="text" :aria-label="zh ? '本地插件路径' : 'Local plugin path'" />
                <button type="submit" class="xw-mini-action">
                  <UiIcon name="folder" :size="13" />
                  {{ zh ? '热加载本地目录' : 'Load local folder' }}
                </button>
              </form>

              <div class="xw-code-preview">
                <div class="xw-code-bar">
                  <span>~/.xacpx/plugins/local/pomodoro-topbar/web.js</span>
                  <span>Zero-build browser ESM</span>
                </div>
                <pre><code>{{ sb.getPlugin('pomodoro-topbar')?.webCode }}</code></pre>
              </div>
            </template>
          </div>
        </div>
      </div>

      <!-- New Thread Modal -->
      <div v-if="sb.createDialogOpen.value" class="xw-overlay" @click.self="sb.createDialogOpen.value = false">
        <form class="xw-modal xw-create-modal" @submit.prevent="handleCreateThread">
          <div class="xw-modal-head">
            <div class="xw-modal-title">
              <UiIcon name="plus" :size="15" />
              <strong>{{ zh ? '新建 Thread' : 'Create Thread' }}</strong>
            </div>
            <button type="button" class="xw-icon-btn" @click="sb.createDialogOpen.value = false">
              <UiIcon name="x" :size="14" />
            </button>
          </div>
          <div class="xw-modal-body xw-form-grid">
            <label class="xw-field">
              <span>{{ zh ? '类型' : 'Kind' }}</span>
              <div class="xw-seg">
                <button
                  v-for="k in (['session', 'direct', 'group'] as ThreadKind[])"
                  :key="k"
                  type="button"
                  :class="{ active: newThreadForm.kind === k }"
                  @click="newThreadForm.kind = k"
                >
                  {{ k }}
                </button>
              </div>
            </label>
            <label class="xw-field">
              <span>{{ zh ? '标题' : 'Title' }}</span>
              <input v-model="newThreadForm.title" type="text" :placeholder="zh ? '例如：重构支付网关' : 'e.g. Refactor auth gateway'" />
            </label>
            <div class="xw-field-row">
              <label class="xw-field">
                <span>{{ zh ? '执行机器' : 'Execution Machine' }}</span>
                <select v-model="newThreadForm.machine">
                  <option v-for="m in sb.machines" :key="m.id" :value="m.id">{{ m.name }}</option>
                </select>
              </label>
              <label class="xw-field">
                <span>Agent</span>
                <select v-model="newThreadForm.agent">
                  <option v-for="ag in availableAgentsForMachine(newThreadForm.machine)" :key="ag" :value="ag">
                    {{ AGENT_LABELS[ag] }}
                  </option>
                </select>
              </label>
            </div>
            <div class="xw-modal-foot">
              <button type="button" class="xw-mini-action" @click="sb.createDialogOpen.value = false">
                {{ zh ? '取消' : 'Cancel' }}
              </button>
              <button type="submit" class="xw-mini-action primary">
                {{ zh ? '创建并进入' : 'Create Thread' }}
              </button>
            </div>
          </div>
        </form>
      </div>

      <!-- Hot-load Toasts with 1-Click Rollback -->
      <div v-if="sb.toasts.length" class="xw-toasts" aria-live="polite">
        <div v-for="t in sb.toasts" :key="t.id" class="xw-toast">
          <span>{{ t.message }}</span>
          <button
            v-if="t.canRollback && t.pluginId"
            type="button"
            class="xw-toast-rollback"
            @click="sb.uninstallPlugin(t.pluginId); sb.dismissToast(t.id)"
          >
            {{ zh ? '一键回滚' : 'Rollback' }}
          </button>
          <button type="button" class="xw-icon-btn" @click="sb.dismissToast(t.id)">
            <UiIcon name="x" :size="12" />
          </button>
        </div>
      </div>
    </div>
    </div>
  </section>
</template>
