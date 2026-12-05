<script setup lang="ts">
import { computed, ref } from 'vue';
import { useData } from 'vitepress';
import UiIcon from './UiIcon.vue';
import LiveWorkbench from './LiveWorkbench.vue';

const { lang } = useData();
const zh = computed(() => lang.value.startsWith('zh'));
const prefix = computed(() => (zh.value ? '/zh' : ''));

const wbRef = ref<InstanceType<typeof LiveWorkbench> | null>(null);
const copied = ref(false);
const installCommand = 'npm i -g @ganglion/xacpx && xacpx start';

const copyInstall = async () => {
  try {
    await navigator.clipboard.writeText(installCommand);
  } catch {
    // Fallback when clipboard API is restricted
  }
  copied.value = true;
  setTimeout(() => {
    copied.value = false;
  }, 1800);
};

const scrollToWorkbench = () => {
  document.getElementById('live-workbench')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
};

const tryPluginFromShowcase = () => {
  scrollToWorkbench();
  setTimeout(() => {
    wbRef.value?.triggerMission('plugin');
  }, 360);
};

const tryRemoteFromShowcase = () => {
  scrollToWorkbench();
  setTimeout(() => {
    wbRef.value?.triggerMission('switch');
  }, 360);
};

const openMarketFromShowcase = () => {
  scrollToWorkbench();
  setTimeout(() => {
    wbRef.value?.openPluginCenter('market');
  }, 360);
};

const samplePluginCode = `// ~/.xacpx/plugins/local/focus-hud/web.js
export default function activate(ui) {
  ui.style('.hud-pill { font-variant-numeric: tabular-nums; }');

  ui.slot('topbar.right', (el, ctx) => {
    el.innerHTML = '<button class="hud-pill">Focus · 25:00</button>';
  });

  ui.openDrawer('Sprint Board', (el) => {
    ui.rpc('threads.list', {}).then((res) => { /* render live */ });
  });
}`;
</script>

<template>
  <div class="xl-page">
    <!-- Subtle Studio Grid Backdrop -->
    <div class="xl-backdrop" aria-hidden="true" />

    <!-- 1. Flagship Hero (Fits cleanly in first viewport) -->
    <section class="xl-hero" aria-labelledby="xl-hero-title">
      <div class="xl-container xl-hero-inner">
        <div class="xl-kicker">
          <span class="xl-kicker-dot" />
          <span>{{ zh ? '原生 ACP 引擎 · Cordis 4 积木内核 · 本地优先' : 'Native ACP · Cordis 4 Plugin Kernel · Local-First' }}</span>
        </div>

        <h1 id="xl-hero-title" class="xl-h1">
          <span>{{ zh ? '能自我进化的' : 'The Agent Workbench' }}</span>
          <span class="xl-h1-accent">{{ zh ? '多 Agent 编程工作台。' : 'That Rewrites Itself.' }}</span>
        </h1>

        <p class="xl-sub">
          {{
            zh
              ? '在一个 Thread 里跨机协同驱动 Claude、Codex 与 Gemini；和 Agent 聊一句，现场写出私有插件并实时改造工作台任何区域。'
              : 'Drive Claude, Codex, and Gemini across machines in one Thread. Talk to your agent to build and hot-install private plugins across any corner of the UI.'
          }}
        </p>

        <div class="xl-hero-actions">
          <button type="button" class="xl-btn xl-btn-primary" @click="scrollToWorkbench">
            {{ zh ? '直接在线试用' : 'Try Live Workbench' }}
            <UiIcon name="arrow-down" :size="15" />
          </button>

          <a class="xl-btn xl-btn-secondary" :href="`${prefix}/guide/getting-started`">
            {{ zh ? '快速开始' : 'Quick Start' }}
            <UiIcon name="arrow-right" :size="15" />
          </a>

          <div class="xl-install-pill">
            <code>{{ installCommand }}</code>
            <button
              type="button"
              class="xl-copy-btn"
              :aria-label="zh ? '复制安装命令' : 'Copy install command'"
              @click="copyInstall"
            >
              <UiIcon :name="copied ? 'check' : 'copy'" :size="14" />
              <span>{{ copied ? (zh ? '已复制' : 'Copied') : (zh ? '复制' : 'Copy') }}</span>
            </button>
          </div>
        </div>
      </div>
    </section>

    <!-- 2. Full-Width Real Interactive Workbench Studio -->
    <div class="xl-container xl-stage-wrap">
      <LiveWorkbench ref="wbRef" />
    </div>

    <!-- 3. Native Ecosystem & Real Architectural Strip -->
    <section class="xl-strip" :aria-label="zh ? '核心架构规格' : 'Core architecture'">
      <div class="xl-container xl-strip-grid">
        <div class="xl-brands">
          <div class="xl-brand-item" title="Claude Code"><UiIcon name="claude" :size="20" /><span>Claude Code</span></div>
          <div class="xl-brand-item" title="Codex / OpenAI"><UiIcon name="openai" :size="20" /><span>Codex</span></div>
          <div class="xl-brand-item" title="Gemini CLI"><UiIcon name="gemini" :size="20" /><span>Gemini</span></div>
          <div class="xl-brand-item" title="Model Context Protocol"><UiIcon name="mcp" :size="20" /><span>MCP</span></div>
        </div>

        <div class="xl-metrics">
          <div class="xl-metric">
            <strong>Cordis 4</strong>
            <span>{{ zh ? '热插拔积木内核' : 'Composable plugin kernel' }}</span>
          </div>
          <div class="xl-metric">
            <strong>9 {{ zh ? '张表' : 'Tables' }}</strong>
            <span>{{ zh ? '单一 SQLite Thread 模型' : 'Single SQLite Thread store' }}</span>
          </div>
          <div class="xl-metric">
            <strong>44 RPCs</strong>
            <span>{{ zh ? '零依赖 Schema 协议' : 'Zero-dep schema protocol' }}</span>
          </div>
          <div class="xl-metric">
            <strong>20 Slots</strong>
            <span>{{ zh ? '全区域可改造 Web 宿主' : 'Full-surface UI host' }}</span>
          </div>
        </div>
      </div>
    </section>

    <!-- 4. Asymmetric 3-Pillar Deep Dive -->
    <section class="xl-pillars" aria-labelledby="xl-pillars-title">
      <div class="xl-container">
        <div class="xl-section-head">
          <h2 id="xl-pillars-title">
            {{ zh ? '极简内核，无限外延。' : 'Minimal core. Infinite surface.' }}
          </h2>
          <p>
            {{
              zh
                ? '没有外挂 CLI 桥接，没有僵硬的固定布局。每个能力都是可热替换的 Cordis 积木，你和你的 Agent 共同拥有工作台的每一寸界面。'
                : 'No external CLI wrapper, no frozen layout. Every capability is a hot-swappable Cordis block—you and your agents own every pixel.'
            }}
          </p>
        </div>

        <div class="xl-bento">
          <!-- Cell 1 (Wide): Self-Extending Plugin Code -->
          <article class="xl-card xl-card-wide xl-card-dark">
            <div class="xl-card-copy">
              <h3>{{ zh ? '和 Agent 对话，实时重写工作台' : 'Rewrite the workbench in a single prompt' }}</h3>
              <p>
                {{
                  zh
                    ? '内置 6 个插件创作 MCP 工具。Agent 写出零编译原生 ESM `web.js` 并实时挂载到全部 20 个工作台区域，支持 `ui.slot` 追加、`ui.override` 替换原生界面与 `ui.style` 全局换肤。'
                    : 'Six built-in plugin authoring MCP tools let any agent write zero-build ESM `web.js` and hot-mount across 20 named slots—with `ui.slot`, `ui.override`, and live `ui.style`.'
                }}
              </p>
              <div class="xl-card-actions">
                <button type="button" class="xl-link-btn" @click="tryPluginFromShowcase">
                  <UiIcon name="sparkles" :size="14" />
                  {{ zh ? '在上方工作台实时运行 ↑' : 'Run this live above ↑' }}
                </button>
                <a class="xl-text-link" :href="`${prefix}/plugins/development`">
                  {{ zh ? '阅读插件 SDK →' : 'Read Plugin SDK →' }}
                </a>
              </div>
            </div>
            <div class="xl-card-code">
              <pre><code>{{ samplePluginCode }}</code></pre>
            </div>
          </article>

          <!-- Cell 2: Multi-Machine Remote Execution -->
          <article class="xl-card xl-card-half">
            <h3>{{ zh ? '代码留本机，算力与额度在远端' : 'Repo stays local. Agent runs anywhere.' }}</h3>
            <p>
              {{
                zh
                  ? '通过加密 Relay Hub 将多台设备连成一张网：代码安全留在笔记本，重型 Agent 进程与模型额度跑在 Linux 服务器，会话中途随时热切机器不丢上下文。'
                  : 'Link machines over encrypted Relay Hub. Keep source files on your laptop while running agents and model quotas on remote servers—switch mid-Thread seamlessly.'
              }}
            </p>
            <div class="xl-topo" aria-hidden="true">
              <div class="xl-node">
                <UiIcon name="laptop" :size="15" />
                <div>
                  <strong>MacBook-Local</strong>
                  <span>~/code/xacpx · Files &amp; Git</span>
                </div>
              </div>
              <div class="xl-wire">
                <span>Relay · 44 RPC</span>
              </div>
              <div class="xl-node accent">
                <UiIcon name="server" :size="15" />
                <div>
                  <strong>Linux-GPU</strong>
                  <span>Codex / OMP · Model Quota</span>
                </div>
              </div>
            </div>
            <div class="xl-card-actions">
              <button type="button" class="xl-link-btn" @click="tryRemoteFromShowcase">
                {{ zh ? '试试上方跨机热切 ↑' : 'Try remote switch above ↑' }}
              </button>
              <a class="xl-text-link" :href="`${prefix}/guide/relay-self-hosting`">
                {{ zh ? '部署 Relay Hub →' : 'Relay Hub guide →' }}
              </a>
            </div>
          </article>

          <!-- Cell 3: Equal Optional IM Channels + Triple Rescue -->
          <article class="xl-card xl-card-half">
            <h3>{{ zh ? '一键装频道插件，改崩也能秒救' : 'One-click channels. Zero-lockout safety.' }}</h3>
            <p>
              {{
                zh
                  ? '微信、飞书、Discord、元宝全部是完全平权的可选插件，在插件商店一点即装。每个 UI Slot 独立容错隔离，配合 `?safe=1` 与离线 CLI 卸载命令，绝不白屏死锁。'
                  : 'WeChat, Feishu, Discord, and Yuanbao are equal one-click plugins. Every UI slot runs inside an error boundary—backed by `?safe=1` and offline CLI removal.'
              }}
            </p>
            <div class="xl-safety-stack">
              <div class="xl-safety-row">
                <code>?safe=1</code>
                <span>{{ zh ? '跳过全部前端插件脚本，直接进入插件中心' : 'Skip all frontend plugin scripts in one URL flag' }}</span>
              </div>
              <div class="xl-safety-row">
                <code>xacpx plugin remove &lt;id&gt;</code>
                <span>{{ zh ? '离线直改 registry.json，守护进程挂了也能救回' : 'Offline registry recovery even if UI or daemon fails' }}</span>
              </div>
            </div>
            <div class="xl-card-actions">
              <button type="button" class="xl-link-btn" @click="openMarketFromShowcase">
                {{ zh ? '打开上方插件市场 ↑' : 'Open Marketplace above ↑' }}
              </button>
              <a class="xl-text-link" :href="`${prefix}/reference/cli`">
                {{ zh ? '查看 CLI 命令 →' : 'CLI Reference →' }}
              </a>
            </div>
          </article>
        </div>
      </div>
    </section>

    <!-- 5. Clean Closing Band -->
    <section class="xl-closing" aria-labelledby="xl-closing-title">
      <div class="xl-container xl-closing-inner">
        <div>
          <h2 id="xl-closing-title">
            {{ zh ? '两行命令，拥有你的本地工作台。' : 'Two commands. Your local workbench.' }}
          </h2>
          <p>
            {{
              zh
                ? '开箱即自带 Web 工作台，默认监听 127.0.0.1:7138。需要跨机再配 Relay，需要手机收发再一键装微信或飞书插件。'
                : 'Ships with the built-in Web workbench at 127.0.0.1:7138. Add Relay for multi-machine or install WeChat, Feishu, and Discord on demand.'
            }}
          </p>
        </div>

        <div class="xl-closing-right">
          <div class="xl-install-pill">
            <code>{{ installCommand }}</code>
            <button type="button" class="xl-copy-btn" @click="copyInstall">
              <UiIcon :name="copied ? 'check' : 'copy'" :size="14" />
              <span>{{ copied ? (zh ? '已复制' : 'Copied') : (zh ? '复制' : 'Copy') }}</span>
            </button>
          </div>
          <nav class="xl-closing-links" :aria-label="zh ? '文档入口' : 'Documentation links'">
            <a :href="`${prefix}/guide/getting-started`">{{ zh ? '快速开始' : 'Getting Started' }}</a>
            <a :href="`${prefix}/plugins/development`">{{ zh ? '插件开发' : 'Plugin SDK' }}</a>
            <a :href="`${prefix}/plugins/weixin`">{{ zh ? '微信插件' : 'WeChat' }}</a>
            <a :href="`${prefix}/plugins/feishu`">{{ zh ? '飞书插件' : 'Feishu' }}</a>
            <a :href="`${prefix}/plugins/discord`">Discord</a>
            <a href="https://github.com/gadzan/xacpx" target="_blank" rel="noreferrer">GitHub</a>
          </nav>
        </div>
      </div>
    </section>
  </div>
</template>
