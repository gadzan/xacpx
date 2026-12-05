<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue';
import { useData } from 'vitepress';

type SceneId = 'split' | 'remote' | 'switch' | 'plugin';
type Agent = 'Claude' | 'Codex' | 'OMP';
type Machine = 'local' | 'remote';
type SwitchEvent = { id: number; kind: 'message' | 'divider'; agent?: Agent; text: string };

const { lang } = useData();
const zh = computed(() => lang.value.startsWith('zh'));

const scenes = computed(() => [
  { id: 'split' as const, label: zh.value ? '分屏与群组' : 'Split & group' },
  { id: 'remote' as const, label: zh.value ? '跨机协同' : 'Remote agent' },
  { id: 'switch' as const, label: zh.value ? '无缝热切' : 'Seamless switch' },
  { id: 'plugin' as const, label: zh.value ? 'Agent 造插件' : 'Agent builds a plugin' },
]);

const scene = ref<SceneId>('split');
const agent = ref<Agent>('Claude');
const machine = ref<Machine>('local');
const groupStep = ref(-1);
const remoteBusy = ref(false);
const remoteTurns = ref(1);

let eventSeed = 3;
const switchEvents = ref<SwitchEvent[]>([
  { id: 1, kind: 'message', agent: 'Claude', text: zh.value ? '计费测试失败，问题在迁移里。' : 'The billing test fails inside the migration.' },
  { id: 2, kind: 'message', agent: 'Codex', text: zh.value ? '我来接手这次迁移。' : 'I can take the migration from here.' },
]);

const groupSteps = computed(() => [
  { name: 'Router', detail: zh.value ? '选择成员' : 'select member' },
  { name: 'Claude', detail: zh.value ? '分析失败' : 'inspect failure' },
  { name: 'Codex', detail: zh.value ? '修复迁移' : 'repair migration' },
  { name: 'Thread', detail: zh.value ? '合并结果' : 'merge result' },
]);
const groupRunning = computed(() => groupStep.value >= 0 && groupStep.value < groupSteps.value.length);

const pluginPhase = ref<'idle' | 'building' | 'installed'>('idle');
const pluginToast = ref(false);
const drawerOpen = ref(false);
const pluginLogs = ref<Array<{ tool: string; detail: string; done: boolean }>>([]);

const timers: Array<ReturnType<typeof setTimeout>> = [];
const later = (fn: () => void, ms: number) => {
  timers.push(setTimeout(fn, ms));
};

function runGroup(): void {
  if (groupRunning.value) return;
  groupStep.value = 0;
  for (let i = 1; i < groupSteps.value.length; i += 1) {
    later(() => { groupStep.value = i; }, i * 420);
  }
  later(() => { groupStep.value = groupSteps.value.length; }, groupSteps.value.length * 420 + 240);
}

function setAgent(next: Agent): void {
  if (next === agent.value) return;
  agent.value = next;
  switchEvents.value.push({
    id: eventSeed++,
    kind: 'divider',
    agent: next,
    text: zh.value ? `下一轮切换到 ${next}` : `Next turn switches to ${next}`,
  });
}

function setMachine(next: Machine): void {
  if (next === machine.value) return;
  machine.value = next;
  switchEvents.value.push({
    id: eventSeed++,
    kind: 'divider',
    text: zh.value
      ? `执行机切换到 ${next === 'remote' ? 'Linux-GPU' : 'MacBook-Local'}`
      : `Execution moves to ${next === 'remote' ? 'Linux-GPU' : 'MacBook-Local'}`,
  });
}

function runSwitchTurn(): void {
  switchEvents.value.push({
    id: eventSeed++,
    kind: 'message',
    agent: agent.value,
    text: zh.value
      ? `${agent.value} 在 ${machine.value === 'remote' ? 'Linux-GPU' : '本机'} 继续，Thread 不变。`
      : `${agent.value} continues on ${machine.value === 'remote' ? 'Linux-GPU' : 'this machine'}. Same Thread.`,
  });
  if (switchEvents.value.length > 7) switchEvents.value.shift();
}

function sendRemoteTurn(): void {
  if (remoteBusy.value) return;
  remoteBusy.value = true;
  later(() => {
    remoteBusy.value = false;
    remoteTurns.value += 1;
  }, 760);
}

function runPlugin(): void {
  if (pluginPhase.value !== 'idle') return;
  pluginPhase.value = 'building';
  pluginLogs.value = [
    { tool: 'plugin_sdk_docs', detail: zh.value ? '读取 20 个 Slot 与 UI API' : 'read 20 slots and the UI API', done: true },
  ];
  later(() => {
    pluginLogs.value.push({ tool: 'plugin_scaffold', detail: 'pomodoro/xacpx-plugin.json + web.js', done: true });
  }, 520);
  later(() => {
    pluginLogs.value.push({ tool: 'plugin_install_local', detail: zh.value ? '校验清单、热安装' : 'validate manifest, hot install', done: true });
  }, 1040);
  later(() => {
    pluginPhase.value = 'installed';
    pluginToast.value = true;
    drawerOpen.value = true;
  }, 1580);
}

function rollbackPlugin(): void {
  for (const timer of timers.splice(0)) clearTimeout(timer);
  pluginPhase.value = 'idle';
  pluginToast.value = false;
  drawerOpen.value = false;
  pluginLogs.value = [];
}

onUnmounted(() => {
  for (const timer of timers) clearTimeout(timer);
});
</script>

<template>
  <div class="x-demo" data-testid="mini-workbench">
    <div class="x-demo-titlebar">
      <div class="x-demo-brand">
        <span class="x-demo-mark" aria-hidden="true">x</span>
        <span>xacpx</span>
        <span class="x-demo-crumb">/ {{ scene === 'plugin' ? 'plugin-lab' : 'auth-service' }}</span>
      </div>
      <div class="x-demo-status">
        <span>{{ machine === 'remote' ? 'Linux-GPU' : 'MacBook-Local' }}</span>
        <span class="x-demo-live">{{ zh ? '本地优先' : 'local first' }}</span>
      </div>
      <Transition name="x-grow">
        <button
          v-if="pluginPhase === 'installed'"
          type="button"
          class="x-demo-pomodoro"
          data-testid="plugin-pomodoro"
          :aria-label="zh ? '番茄钟插件已加载' : 'Pomodoro plugin loaded'"
        >
          <span class="x-demo-pomodoro-time">25:00</span>
          <span>{{ zh ? '专注' : 'Focus' }}</span>
        </button>
      </Transition>
    </div>

    <div class="x-demo-tabs" role="tablist" :aria-label="zh ? '工作台演示场景' : 'Workbench demo scenes'">
      <button
        v-for="item in scenes"
        :key="item.id"
        type="button"
        role="tab"
        class="x-demo-tab"
        :class="{ 'is-active': scene === item.id }"
        :aria-selected="scene === item.id"
        :data-testid="`scene-${item.id}`"
        @click="scene = item.id"
      >
        {{ item.label }}
      </button>
    </div>

    <div class="x-demo-body">
      <aside class="x-demo-side" aria-hidden="true">
        <p class="x-demo-side-label">{{ zh ? 'Threads' : 'Threads' }}</p>
        <div class="x-demo-thread is-active"><span>auth-service</span><em>Claude</em></div>
        <div class="x-demo-thread"><span>api-gateway</span><em>Codex</em></div>
        <div class="x-demo-thread"><span>plugin-lab</span><em>OMP</em></div>
        <p class="x-demo-side-label x-demo-side-label-2">{{ zh ? '工作区' : 'Workspace' }}</p>
        <div class="x-demo-tree">apps/<br />packages/<br />infra/</div>
      </aside>

      <div class="x-demo-stage">
        <div v-if="scene === 'split'" class="x-demo-scene" data-testid="scene-panel-split">
          <div class="x-demo-panes">
            <div class="x-demo-pane">
              <div class="x-demo-pane-head"><span>auth-service</span><em>Claude</em></div>
              <p class="x-demo-user">{{ zh ? '给 checkout 加幂等键。' : 'Add idempotency keys to checkout.' }}</p>
              <p class="x-demo-tool">read src/api/checkout.ts</p>
              <p class="x-demo-reply">{{ zh ? '找到三个写入点。先改重试路径。' : 'Found three write sites. Starting with retry.' }}</p>
            </div>
            <div class="x-demo-pane">
              <div class="x-demo-pane-head"><span>api-gateway</span><em>Codex</em></div>
              <p class="x-demo-user">{{ zh ? '检查限流回归。' : 'Check the rate-limit regression.' }}</p>
              <p class="x-demo-tool">run pnpm test:gateway</p>
              <p class="x-demo-reply">{{ zh ? '12 个测试通过，1 个失败。' : '12 tests pass. One failure left.' }}</p>
            </div>
          </div>
          <div class="x-demo-group">
            <div class="x-demo-group-head">
              <span>{{ zh ? '群组路由' : 'Group router' }}</span>
              <button type="button" class="x-demo-run" data-testid="run-group" :disabled="groupRunning" @click="runGroup">
                {{ groupRunning ? (zh ? '运行中' : 'Running') : groupStep >= groupSteps.length ? (zh ? '再跑一轮' : 'Replay') : (zh ? '运行一轮' : 'Run a turn') }}
              </button>
            </div>
            <div class="x-demo-route">
              <span
                v-for="(step, i) in groupSteps"
                :key="step.name"
                class="x-demo-route-step"
                :class="{ 'is-done': groupStep > i, 'is-current': groupStep === i }"
              >
                <b>{{ step.name }}</b><small>{{ step.detail }}</small>
              </span>
            </div>
          </div>
        </div>

        <div v-else-if="scene === 'remote'" class="x-demo-scene" data-testid="scene-panel-remote">
          <div class="x-demo-remote">
            <div class="x-demo-machine">
              <div class="x-demo-machine-head"><span>MacBook-Local</span><em>{{ zh ? '代码在这里' : 'code lives here' }}</em></div>
              <div class="x-demo-file"><span>src</span><span>tests</span><span>package.json</span></div>
              <p class="x-demo-note">{{ zh ? '仓库与文件不离开本机。' : 'The repository never leaves this machine.' }}</p>
            </div>
            <div class="x-demo-link" aria-hidden="true"><span /></div>
            <div class="x-demo-machine is-remote">
              <div class="x-demo-machine-head"><span>Linux-GPU</span><em>{{ zh ? 'Agent 在这里' : 'agent runs here' }}</em></div>
              <div class="x-demo-quota"><span>Codex</span><b>{{ zh ? '额度可用' : 'quota ready' }}</b></div>
              <p class="x-demo-note">{{ zh ? '进程、工具与模型额度在远端执行。' : 'Process, tools and model quota run remotely.' }}</p>
            </div>
          </div>
          <div class="x-demo-remote-actions">
            <button type="button" class="x-demo-run" data-testid="remote-send" :disabled="remoteBusy" @click="sendRemoteTurn">
              {{ remoteBusy ? (zh ? '执行中' : 'Running') : (zh ? '在远端运行一轮' : 'Run a remote turn') }}
            </button>
            <span class="x-demo-remote-count">{{ remoteTurns }} {{ zh ? '轮已完成，Thread 未移动' : 'turns completed. Thread never moved.' }}</span>
          </div>
          <div class="x-demo-trace">
            <span>{{ zh ? 'Trace' : 'Trace' }}</span>
            <code>threads.send -&gt; relay -&gt; codex -&gt; stream</code>
          </div>
        </div>

        <div v-else-if="scene === 'switch'" class="x-demo-scene" data-testid="scene-panel-switch">
          <div class="x-demo-switch-controls">
            <div>
              <p class="x-demo-control-label">{{ zh ? 'Agent' : 'Agent' }}</p>
              <div class="x-demo-segment">
                <button
                  v-for="item in (['Claude', 'Codex', 'OMP'] as Agent[])"
                  :key="item"
                  type="button"
                  :aria-pressed="agent === item"
                  :data-testid="`switch-${item}`"
                  @click="setAgent(item)"
                >
                  {{ item }}
                </button>
              </div>
            </div>
            <div>
              <p class="x-demo-control-label">{{ zh ? '执行机' : 'Execution' }}</p>
              <div class="x-demo-segment">
                <button type="button" :aria-pressed="machine === 'local'" @click="setMachine('local')">Local</button>
                <button type="button" :aria-pressed="machine === 'remote'" data-testid="switch-remote" @click="setMachine('remote')">Linux-GPU</button>
              </div>
            </div>
            <button type="button" class="x-demo-run" data-testid="switch-send" @click="runSwitchTurn">
              {{ zh ? '继续本轮' : 'Continue turn' }}
            </button>
          </div>
          <TransitionGroup name="x-event" tag="div" class="x-demo-events">
            <div v-for="event in switchEvents" :key="event.id" class="x-demo-event" :class="`is-${event.kind}`" :data-testid="event.kind === 'divider' ? 'switch-divider' : 'switch-message'">
              <template v-if="event.kind === 'divider'">
                <span>{{ event.text }}</span>
              </template>
              <template v-else>
                <b>{{ event.agent }}</b><span>{{ event.text }}</span>
              </template>
            </div>
          </TransitionGroup>
        </div>

        <div v-else class="x-demo-scene x-demo-plugin" data-testid="scene-panel-plugin">
          <div class="x-demo-plugin-grid">
            <div class="x-demo-tasklist">
              <div class="x-demo-task"><span>render Trace rows</span><em>done</em></div>
              <div class="x-demo-task"><span>wire permission card</span><em>done</em></div>
              <div class="x-demo-task"><span>pomodoro plugin</span><em>{{ pluginPhase === 'installed' ? 'live' : 'next' }}</em></div>
            </div>
            <div class="x-demo-console">
              <div class="x-demo-console-head">
                <span>Agent</span>
                <button
                  type="button"
                  class="x-demo-run"
                  data-testid="run-plugin"
                  :disabled="pluginPhase !== 'idle'"
                  @click="runPlugin"
                >
                  {{ pluginPhase === 'building' ? (zh ? '正在安装' : 'Installing') : pluginPhase === 'installed' ? (zh ? '已安装' : 'Installed') : (zh ? '运行 Agent 造插件' : 'Ask Agent to build it') }}
                </button>
              </div>
              <div v-if="pluginLogs.length" class="x-demo-logs">
                <div v-for="log in pluginLogs" :key="log.tool" class="x-demo-log">
                  <code>{{ log.tool }}</code><span>{{ log.detail }}</span>
                </div>
              </div>
              <p v-else class="x-demo-empty">
                {{ zh ? '让 Agent 造一个番茄钟插件，并热装进当前工作台。' : 'Ask the Agent for a pomodoro plugin and hot-install it into this workbench.' }}
              </p>
              <p v-if="pluginPhase === 'installed'" class="x-demo-installed">
                {{ zh ? 'topbar.right 与 drawer.right 已实时出现。' : 'topbar.right and drawer.right are live now.' }}
              </p>
            </div>
          </div>
        </div>
      </div>

      <Transition name="x-drawer">
        <aside v-if="drawerOpen" class="x-demo-drawer" data-testid="plugin-drawer">
          <div class="x-demo-drawer-head">
            <span>{{ zh ? '专注看板' : 'Focus board' }}</span>
            <button type="button" :aria-label="zh ? '关闭看板' : 'Close board'" @click="drawerOpen = false">x</button>
          </div>
          <div class="x-demo-focus">
            <p>25:00</p>
            <span>{{ zh ? '一个番茄钟，由插件注册' : 'One timer, registered by a plugin' }}</span>
          </div>
          <div class="x-demo-task"><span>Write the migration</span><em>now</em></div>
          <div class="x-demo-task"><span>Review Trace output</span><em>next</em></div>
        </aside>
      </Transition>
    </div>

    <Transition name="x-toast">
      <div v-if="pluginToast" class="x-demo-toast" data-testid="plugin-toast" role="status">
        <div><b>{{ zh ? '番茄钟已热装' : 'Pomodoro hot-installed' }}</b><span>{{ zh ? '顶栏与抽屉由插件实时注册。' : 'Topbar and drawer registered live.' }}</span></div>
        <button type="button" data-testid="plugin-rollback" @click="rollbackPlugin">{{ zh ? '一键回滚' : 'Disable & rollback' }}</button>
      </div>
    </Transition>
  </div>
</template>
