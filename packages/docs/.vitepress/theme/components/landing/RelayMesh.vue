<script setup lang="ts">
import { computed, ref } from 'vue';
import { useData } from 'vitepress';
import UiIcon from './UiIcon.vue';

const emit = defineEmits<{
  (e: 'try-switch'): void;
  (e: 'try-crash'): void;
  (e: 'open-market'): void;
}>();

const { lang } = useData();
const zh = computed(() => lang.value.startsWith('zh'));
const prefix = computed(() => (zh.value ? '/zh' : ''));

const activeCompute = ref<'local' | 'remote'>('remote');

const toggleCompute = (mode: 'local' | 'remote') => {
  activeCompute.value = mode;
};
</script>

<template>
  <section class="xl-mesh-section" aria-labelledby="xl-mesh-title">
    <div class="xl-container">
      <!-- Part A: Living Multi-Machine Relay Mesh -->
      <div class="xl-mesh-stage xl-reveal">
        <div class="xl-mesh-copy">
          <h2 id="xl-mesh-title" class="xl-h2">
            {{ zh ? '代码留本机，算力随时热切。' : 'Repo stays local. Compute moves anywhere.' }}
          </h2>
          <p class="xl-section-sub">
            {{
              zh
                ? '通过加密 Relay Hub 将多台设备连成一张网。源代码与 Git 留在笔记本，重型 Agent 与模型额度跑在远端服务器，同一 Thread 中途无缝切换。'
                : 'Link devices over encrypted Relay Hub. Keep Git and files on your laptop while routing heavy agents and model quotas to remote servers mid-Thread.'
            }}
          </p>

          <div class="xl-compute-switch" role="group" :aria-label="zh ? '切换算力路由演示' : 'Toggle compute route'">
            <button
              type="button"
              class="xl-cs-btn"
              :class="{ active: activeCompute === 'local' }"
              @click="toggleCompute('local')"
            >
              <UiIcon name="laptop" :size="14" />
              <span>MacBook-Local</span>
            </button>
            <button
              type="button"
              class="xl-cs-btn"
              :class="{ active: activeCompute === 'remote' }"
              @click="toggleCompute('remote')"
            >
              <UiIcon name="server" :size="14" />
              <span>Linux-GPU</span>
            </button>
          </div>

          <div class="xl-mesh-actions">
            <button type="button" class="xl-btn xl-btn-primary xl-btn-sm" @click="emit('try-switch')">
              <UiIcon name="server" :size="14" />
              <span>{{ zh ? '在上方工作台实测热切' : 'Switch live in Workbench' }}</span>
            </button>
            <a class="xl-text-link" :href="`${prefix}/guide/relay-self-hosting`">
              <span>{{ zh ? '部署 Relay Hub' : 'Relay Hub Guide' }}</span>
              <UiIcon name="arrow-right" :size="14" />
            </a>
          </div>
        </div>

        <!-- Animated Spatial Topology Visualizer -->
        <div class="xl-mesh-diagram" :data-compute="activeCompute">
          <svg class="xl-mesh-svg" viewBox="0 0 640 372" fill="none" aria-hidden="true">
            <defs>
              <linearGradient id="xl-beam-main" x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stop-color="var(--x-accent)" stop-opacity="0.15" />
                <stop offset="50%" stop-color="var(--x-cyan)" stop-opacity="0.95" />
                <stop offset="100%" stop-color="var(--x-accent)" stop-opacity="0.15" />
              </linearGradient>
              <linearGradient id="xl-beam-run" x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stop-color="var(--x-run)" stop-opacity="0.15" />
                <stop offset="50%" stop-color="var(--x-run)" stop-opacity="0.95" />
                <stop offset="100%" stop-color="var(--x-run)" stop-opacity="0.15" />
              </linearGradient>
            </defs>

            <!-- Base guide rails -->
            <path d="M 150 186 C 208 186, 226 186, 282 186" class="xl-rail-base" />
            <path d="M 358 186 C 414 186, 434 92, 488 86" class="xl-rail-base" />
            <path d="M 358 186 C 414 186, 434 280, 488 286" class="xl-rail-base" />

            <!-- Active animated laser streams -->
            <path
              d="M 150 186 C 208 186, 226 186, 282 186"
              class="xl-rail-flow"
              :class="{ boosted: activeCompute === 'local' }"
            />
            <path
              d="M 358 186 C 414 186, 434 92, 488 86"
              class="xl-rail-flow xl-rail-flow-gpu"
              :class="{ boosted: activeCompute === 'remote' }"
            />
            <path
              d="M 358 186 C 414 186, 434 280, 488 286"
              class="xl-rail-flow xl-rail-flow-im"
            />
          </svg>

          <!-- Node 1: Local Laptop -->
          <div class="xl-topo-node xl-node-local" :class="{ active: activeCompute === 'local' }">
            <div class="xl-node-head">
              <div class="xl-node-ico"><UiIcon name="laptop" :size="16" /></div>
              <div class="xl-node-info">
                <strong>MacBook-Local</strong>
                <span>~/code/xacpx · Git</span>
              </div>
            </div>
            <span class="xl-node-state">{{ activeCompute === 'local' ? (zh ? '主算力' : 'Active') : (zh ? '源码宿主机' : 'Repo Host') }}</span>
          </div>

          <!-- Node 2: Relay Hub Core -->
          <div class="xl-topo-core">
            <div class="xl-core-ring" aria-hidden="true" />
            <div class="xl-core-inner">
              <UiIcon name="branch" :size="18" />
              <strong>Relay</strong>
              <span>44 RPC</span>
            </div>
          </div>

          <!-- Node 3: Remote GPU Server -->
          <div class="xl-topo-node xl-node-gpu" :class="{ active: activeCompute === 'remote' }">
            <div class="xl-node-head">
              <div class="xl-node-ico"><UiIcon name="server" :size="16" /></div>
              <div class="xl-node-info">
                <strong>Linux-GPU</strong>
                <span>Codex · OMP Quota</span>
              </div>
            </div>
            <span class="xl-node-state">{{ activeCompute === 'remote' ? (zh ? '主算力 · 24ms' : 'Active · 24ms') : (zh ? '待命' : 'Standby') }}</span>
          </div>

          <!-- Node 4: Equal Optional Channel Plugins -->
          <div class="xl-topo-node xl-node-channels">
            <div class="xl-node-head">
              <div class="xl-node-ico"><UiIcon name="message" :size="16" /></div>
              <div class="xl-node-info">
                <strong>{{ zh ? '可选频道插件' : 'Channel Plugins' }}</strong>
                <span>WeChat, Feishu, Discord</span>
              </div>
            </div>
            <button type="button" class="xl-node-mini-btn" @click="emit('open-market')">
              {{ zh ? '商店一键装' : 'Install' }}
            </button>
          </div>
        </div>
      </div>

      <!-- Part B: Zero-Lockout 3-Tier Rescue Architecture (Horizontal Defense Strip, NOT equal cards) -->
      <div class="xl-rescue-band xl-reveal">
        <div class="xl-rescue-head">
          <h3>{{ zh ? '把工作台改崩了？三重离线急救兜底。' : 'Broke the UI? Three-layer zero-lockout rescue.' }}</h3>
          <button type="button" class="xl-link-btn" @click="emit('try-crash')">
            <UiIcon name="alert" :size="14" />
            <span>{{ zh ? '在上方模拟崩溃与一键救回' : 'Simulate crash & rescue above' }}</span>
          </button>
        </div>

        <div class="xl-rescue-rail">
          <div class="xl-rescue-tier">
            <span class="xl-tier-badge">Slot Boundary</span>
            <strong>{{ zh ? '单插槽容错隔离' : 'Per-slot error boundary' }}</strong>
            <p>{{ zh ? '任一插件脚本抛错仅隔离该区域，核心对话与侧边栏照常运行。' : 'A crashing plugin only trips its own slot while chat and navigation stay alive.' }}</p>
          </div>

          <div class="xl-rescue-tier">
            <code class="xl-tier-code">?safe=1</code>
            <strong>{{ zh ? 'URL 安全启动模式' : 'One-flag Safe Mode' }}</strong>
            <p>{{ zh ? '跳过全部前端插件注入，直达插件中心一键禁用或回滚问题插件。' : 'Skip all frontend plugin scripts in one URL parameter and enter Plugin Center.' }}</p>
          </div>

          <div class="xl-rescue-tier">
            <code class="xl-tier-code">xacpx plugin remove &lt;id&gt;</code>
            <strong>{{ zh ? '离线 CLI 强拆救砖' : 'Offline CLI registry rescue' }}</strong>
            <p>{{ zh ? '即便守护进程或页面彻底无法打开，直接改写 registry.json 立刻恢复。' : 'Edits registry.json offline to recover even if both daemon and UI fail to boot.' }}</p>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>
