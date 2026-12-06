<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { useData } from 'vitepress';
import UiIcon from './UiIcon.vue';
import HeroField from './HeroField.vue';
import LiveWorkbench from './LiveWorkbench.vue';
import SlotBlueprint from './SlotBlueprint.vue';
import RelayMesh from './RelayMesh.vue';
import type { AgentId } from './sandbox-engine';

const { lang } = useData();
const zh = computed(() => lang.value.startsWith('zh'));
const prefix = computed(() => (zh.value ? '/zh' : ''));

const pageRef = ref<HTMLElement | null>(null);
const wbRef = ref<InstanceType<typeof LiveWorkbench> | null>(null);
const copied = ref(false);
const installCommand = 'npm i -g @ganglion/xacpx && xacpx start';

interface AgentOrbitNode {
  id: AgentId;
  icon: 'claude' | 'openai' | 'gemini';
  name: string;
  roleEn: string;
  roleZh: string;
  hostEn: string;
  hostZh: string;
  modeEn: string;
  modeZh: string;
}

const orbitAgents: AgentOrbitNode[] = [
  {
    id: 'claude',
    icon: 'claude',
    name: 'Claude Code',
    roleEn: 'Native ACP worker on MacBook-Local',
    roleZh: '本机原生 ACP 引擎驱动',
    hostEn: 'MacBook-Local',
    hostZh: 'MacBook 本机',
    modeEn: 'Plugin Authoring MCP',
    modeZh: '内置插件创作 MCP',
  },
  {
    id: 'codex',
    icon: 'openai',
    name: 'Codex',
    roleEn: 'Remote compute over 44-RPC Relay',
    roleZh: '44 条 RPC 跨机算力路由',
    hostEn: 'Linux-GPU',
    hostZh: 'Linux-GPU 远端',
    modeEn: 'Hot-Switch Mid-Thread',
    modeZh: '会话中途无缝热切',
  },
  {
    id: 'gemini',
    icon: 'gemini',
    name: 'Gemini',
    roleEn: 'Shared SQLite Thread & split panes',
    roleZh: '单一 SQLite Thread 分屏协同',
    hostEn: 'Multi-Repo',
    hostZh: '多仓库上下文',
    modeEn: 'Unified Tool Trace',
    modeZh: '统一工具调用轨迹',
  },
];

const selectedAgentId = ref<AgentId>('claude');
const selectedAgent = computed(
  () => orbitAgents.find((a) => a.id === selectedAgentId.value) ?? orbitAgents[0],
);

const metrics = reactive({
  cordis: 4,
  tables: 9,
  rpcs: 44,
  slots: 20,
});
let countersAnimated = false;
let revealObserver: IntersectionObserver | null = null;
let counterRaf = 0;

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

const launchAgentInWorkbench = (agent: AgentId) => {
  scrollToWorkbench();
  setTimeout(() => {
    wbRef.value?.focusAgentThread(agent);
  }, 380);
};

const handleBlueprintRun = (action: 'plugin' | 'market' | 'theme') => {
  scrollToWorkbench();
  setTimeout(() => {
    if (action === 'plugin') {
      wbRef.value?.triggerMission('plugin');
    } else if (action === 'theme') {
      wbRef.value?.toggleThemePlugin();
    } else {
      wbRef.value?.openPluginCenter('market');
    }
  }, 380);
};

const tryRemoteFromShowcase = () => {
  scrollToWorkbench();
  setTimeout(() => {
    wbRef.value?.triggerMission('switch');
  }, 380);
};

const tryCrashFromShowcase = () => {
  scrollToWorkbench();
  setTimeout(() => {
    wbRef.value?.triggerMission('crash');
  }, 380);
};

const openMarketFromShowcase = () => {
  scrollToWorkbench();
  setTimeout(() => {
    wbRef.value?.openPluginCenter('market');
  }, 380);
};

// Pure DOM magnetic button physics (zero Vue state re-renders)
const onMagnetMove = (e: PointerEvent) => {
  const el = e.currentTarget as HTMLElement | null;
  if (!el) return;
  if (typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    return;
  }
  const rect = el.getBoundingClientRect();
  const x = e.clientX - rect.left;
  const y = e.clientY - rect.top;
  const dx = ((x / rect.width) - 0.5) * 8;
  const dy = ((y / rect.height) - 0.5) * 6;
  el.style.setProperty('--mx', `${x}px`);
  el.style.setProperty('--my', `${y}px`);
  el.style.setProperty('--tx', `${dx.toFixed(2)}px`);
  el.style.setProperty('--ty', `${dy.toFixed(2)}px`);
};

const onMagnetLeave = (e: PointerEvent) => {
  const el = e.currentTarget as HTMLElement | null;
  if (!el) return;
  el.style.setProperty('--tx', '0px');
  el.style.setProperty('--ty', '0px');
};

const animateCounters = () => {
  if (countersAnimated) return;
  countersAnimated = true;
  if (typeof window === 'undefined' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    metrics.cordis = 4;
    metrics.tables = 9;
    metrics.rpcs = 44;
    metrics.slots = 20;
    return;
  }
  const start = performance.now();
  const duration = 900;
  const tick = (now: number) => {
    const p = Math.min(1, (now - start) / duration);
    const ease = 1 - Math.pow(1 - p, 3);
    metrics.cordis = Math.max(1, Math.round(4 * ease));
    metrics.tables = Math.max(1, Math.round(9 * ease));
    metrics.rpcs = Math.max(1, Math.round(44 * ease));
    metrics.slots = Math.max(1, Math.round(20 * ease));
    if (p < 1) {
      counterRaf = window.requestAnimationFrame(tick);
    }
  };
  counterRaf = window.requestAnimationFrame(tick);
};

onMounted(() => {
  if (typeof window === 'undefined' || !pageRef.value) return;
  const els = Array.from(pageRef.value.querySelectorAll<HTMLElement>('.xl-reveal'));
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || !('IntersectionObserver' in window)) {
    els.forEach((el) => el.classList.add('is-visible'));
    return;
  }
  revealObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          if (entry.target.hasAttribute('data-metrics-trigger')) {
            animateCounters();
          }
          revealObserver?.unobserve(entry.target);
        }
      }
    },
    { threshold: 0.12, rootMargin: '0px 0px -40px 0px' },
  );
  els.forEach((el) => revealObserver?.observe(el));
});

onBeforeUnmount(() => {
  revealObserver?.disconnect();
  if (counterRaf) window.cancelAnimationFrame(counterRaf);
});

const marqueeItems = [
  { icon: 'claude' as const, label: 'Claude Code' },
  { icon: 'openai' as const, label: 'Codex' },
  { icon: 'gemini' as const, label: 'Gemini CLI' },
  { icon: 'mcp' as const, label: 'Native ACP & MCP' },
  { icon: 'blocks' as const, label: 'Cordis 4 Kernel' },
  { icon: 'server' as const, label: '44-RPC Relay Mesh' },
  { icon: 'github' as const, label: 'Open Source MIT' },
];
</script>

<template>
  <div ref="pageRef" class="xl-page">
    <!-- Subtle fixed architectural grain overlay (pointer-events: none) -->
    <div class="xl-grain" aria-hidden="true" />

    <!-- 1. Atmospheric Kinetic Asymmetric Hero -->
    <section class="xl-hero" aria-labelledby="xl-hero-title">
      <HeroField />
      <div class="xl-hero-glow" aria-hidden="true" />

      <div class="xl-container xl-hero-grid">
        <!-- Left Column: Kinetic Headline + Magnetic CTAs -->
        <div class="xl-hero-left">
          <div class="xl-eyebrow xl-enter" style="--d: 0ms">
            <span>{{ zh ? '原生 ACP 引擎 · Bot 乐高 · 插件独立存储' : 'Native ACP Engine · Bot Lego · Per-Plugin Storage' }}</span>
          </div>

          <h1 id="xl-hero-title" class="xl-h1">
            <span class="xl-line-mask">
              <span class="xl-line-inner" style="--d: 90ms">
                {{ zh ? '能自我进化的' : 'The Agent Workbench' }}
              </span>
            </span>
            <span class="xl-line-mask">
              <span class="xl-line-inner xl-h1-kinetic" style="--d: 190ms">
                {{ zh ? '多 Agent 编程工作台。' : 'That Rewrites Itself.' }}
              </span>
            </span>
          </h1>

          <p class="xl-sub xl-enter" style="--d: 300ms">
            {{
              zh
                ? '五个官方乐高插件自由组合 Bot 行为，每个插件拥有独立 SQLite 空间，整站 Web 可替换，也能让 Agent 现场重写。一个 Thread 跨机驱动 Claude、Codex 与 Gemini。'
                : 'Compose Bot behavior with five official Lego plugins, give each plugin its own SQLite space, and replace the whole Web shell or let an Agent rewrite it live. One Thread drives Claude, Codex, and Gemini across machines.'
            }}
          </p>

          <div class="xl-hero-actions xl-enter" style="--d: 400ms">
            <button
              type="button"
              class="xl-btn xl-btn-primary xl-magnet"
              @pointermove="onMagnetMove"
              @pointerleave="onMagnetLeave"
              @click="scrollToWorkbench"
            >
              <span>{{ zh ? '立即在线试用' : 'Try Live Workbench' }}</span>
              <UiIcon name="arrow-down" :size="15" />
            </button>

            <a
              class="xl-btn xl-btn-secondary xl-magnet"
              :href="`${prefix}/guide/getting-started`"
              @pointermove="onMagnetMove"
              @pointerleave="onMagnetLeave"
            >
              <span>{{ zh ? '快速开始' : 'Quick Start' }}</span>
              <UiIcon name="arrow-right" :size="15" />
            </a>
          </div>
        </div>

        <!-- Right Column: Interactive Orbital Agent Telemetry Instrument + Install Dock -->
        <div class="xl-hero-right xl-enter" style="--d: 260ms">
          <div class="xl-orbit-pod">
            <!-- Animated Orbital Field -->
            <div class="xl-orbit-stage">
              <div class="xl-orbit-ring xl-ring-outer" aria-hidden="true" />
              <div class="xl-orbit-ring xl-ring-inner" aria-hidden="true" />
              <div class="xl-orbit-sweep" aria-hidden="true" />

              <!-- Central Cordis 4 Prism Core -->
              <div class="xl-orbit-core">
                <UiIcon name="blocks" :size="20" />
                <span>Cordis 4</span>
              </div>

              <!-- Interactive Brand Satellites -->
              <button
                v-for="(agent, idx) in orbitAgents"
                :key="agent.id"
                type="button"
                class="xl-satellite"
                :class="[`xl-sat-${idx}`, { active: selectedAgentId === agent.id }]"
                :aria-label="agent.name"
                :aria-pressed="selectedAgentId === agent.id"
                @click="selectedAgentId = agent.id"
                @mouseenter="selectedAgentId = agent.id"
              >
                <UiIcon :name="agent.icon" :size="20" />
                <span>{{ agent.name }}</span>
              </button>
            </div>

            <!-- Synchronized Telemetry Readout -->
            <div class="xl-pod-readout">
              <div class="xl-pod-readout-top">
                <span class="xl-pod-agent">
                  <UiIcon :name="selectedAgent.icon" :size="15" />
                  <strong>{{ selectedAgent.name }}</strong>
                </span>
                <button
                  type="button"
                  class="xl-pod-launch"
                  @click="launchAgentInWorkbench(selectedAgent.id)"
                >
                  {{ zh ? '在下方切到此 Agent' : 'Open below' }}
                  <UiIcon name="arrow-down" :size="12" />
                </button>
              </div>
              <p class="xl-pod-desc">{{ zh ? selectedAgent.roleZh : selectedAgent.roleEn }}</p>
              <div class="xl-pod-tags">
                <span>{{ zh ? selectedAgent.hostZh : selectedAgent.hostEn }}</span>
                <span>{{ zh ? selectedAgent.modeZh : selectedAgent.modeEn }}</span>
              </div>
            </div>

            <!-- Copyable Zero-Config Install Bar -->
            <div class="xl-install-dock">
              <span class="xl-install-prompt" aria-hidden="true">$</span>
              <code>{{ installCommand }}</code>
              <button
                type="button"
                class="xl-copy-btn"
                :class="{ copied }"
                :aria-label="zh ? '复制安装命令' : 'Copy install command'"
                @click="copyInstall"
              >
                <UiIcon :name="copied ? 'check' : 'copy'" :size="14" />
                <span>{{ copied ? (zh ? '已复制' : 'Copied') : (zh ? '复制' : 'Copy') }}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- 2. Full-Width Levitating Interactive Workbench Studio -->
    <div class="xl-container xl-stage-wrap xl-reveal xl-stage-reveal">
      <LiveWorkbench ref="wbRef" />
    </div>

    <!-- 3. Single Kinetic Ecosystem Marquee & Animated Telemetry Strip -->
    <section class="xl-ecosystem" :aria-label="zh ? '生态与内核规格' : 'Ecosystem and kernel architecture'">
      <div class="xl-marquee" aria-hidden="true">
        <div class="xl-marquee-track">
          <div v-for="rep in 2" :key="rep" class="xl-marquee-group">
            <div v-for="item in marqueeItems" :key="`${rep}-${item.label}`" class="xl-marquee-item">
              <UiIcon :name="item.icon" :size="18" />
              <span>{{ item.label }}</span>
            </div>
          </div>
        </div>
      </div>

      <div class="xl-container">
        <div class="xl-telemetry-grid xl-reveal" data-metrics-trigger>
          <div class="xl-stat">
            <strong class="xl-stat-num">Cordis {{ metrics.cordis }}</strong>
            <span>{{ zh ? '热插拔积木内核' : 'Composable plugin kernel' }}</span>
          </div>
          <div class="xl-stat">
            <strong class="xl-stat-num">{{ metrics.tables }} {{ zh ? '张表' : 'Tables' }}</strong>
            <span>{{ zh ? '单一 SQLite Thread 存储' : 'Single SQLite Thread store' }}</span>
          </div>
          <div class="xl-stat">
            <strong class="xl-stat-num">{{ metrics.rpcs }} RPCs</strong>
            <span>{{ zh ? '零依赖 Schema 契约协议' : 'Zero-dep schema protocol' }}</span>
          </div>
          <div class="xl-stat">
            <strong class="xl-stat-num">{{ metrics.slots }} Slots</strong>
            <span>{{ zh ? '全区域可改造 Web 宿主' : 'Full-surface UI host' }}</span>
          </div>
        </div>
      </div>
    </section>

    <!-- 4. Interactive 20-Slot Blueprint Explorer & Live ESM Inspector -->
    <SlotBlueprint @run-live="handleBlueprintRun" />

    <!-- 5. Living Multi-Machine Relay Topology & 3-Layer Rescue Architecture -->
    <RelayMesh
      @try-switch="tryRemoteFromShowcase"
      @try-crash="tryCrashFromShowcase"
      @open-market="openMarketFromShowcase"
    />

    <!-- 6. Atmospheric Horizon Closing CTA -->
    <section class="xl-closing" aria-labelledby="xl-closing-title">
      <div class="xl-closing-horizon" aria-hidden="true" />
      <div class="xl-container xl-closing-inner xl-reveal">
        <div class="xl-closing-copy">
          <h2 id="xl-closing-title">
            {{ zh ? '两行命令，启动你的本地工作台。' : 'Two commands. Your local workbench.' }}
          </h2>
          <p>
            {{
              zh
                ? '零配置内置 Web 工作台，默认监听 127.0.0.1:7138。按需接入 Relay 跨机协同，或一键安装微信、飞书与 Discord 插件。'
                : 'Zero-config Web workbench listening at 127.0.0.1:7138. Add Relay for remote compute or install WeChat, Feishu, and Discord plugins on demand.'
            }}
          </p>
        </div>

        <div class="xl-closing-right">
          <div class="xl-install-dock xl-install-dock-lg">
            <span class="xl-install-prompt" aria-hidden="true">$</span>
            <code>{{ installCommand }}</code>
            <button
              type="button"
              class="xl-copy-btn"
              :class="{ copied }"
              @click="copyInstall"
            >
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
