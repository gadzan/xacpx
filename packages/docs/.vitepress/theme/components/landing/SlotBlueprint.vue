<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useData } from 'vitepress';
import UiIcon from './UiIcon.vue';

const emit = defineEmits<{
  (e: 'run-live', pluginAction: 'plugin' | 'market' | 'theme'): void;
}>();

const { lang } = useData();
const zh = computed(() => lang.value.startsWith('zh'));
const prefix = computed(() => (zh.value ? '/zh' : ''));

interface SlotSpec {
  id: 'topbar' | 'drawer' | 'bottom' | 'theme' | 'override';
  slotName: string;
  apiMethod: string;
  titleEn: string;
  titleZh: string;
  descEn: string;
  descZh: string;
  file: string;
  lines: string[];
  highlightLines: number[];
  action: 'plugin' | 'market' | 'theme';
  ctaEn: string;
  ctaZh: string;
}

const slots: SlotSpec[] = [
  {
    id: 'topbar',
    slotName: 'topbar.right',
    apiMethod: 'ui.slot()',
    titleEn: 'Topbar HUD Injection',
    titleZh: '顶栏实时 HUD 注入',
    descEn: 'Mount live timers, token counters, or deploy indicators directly into the top chrome bar.',
    descZh: '将番茄钟、Token 仪表盘或发布状态直接挂载到顶栏控制条。',
    file: '~/.xacpx/plugins/local/focus-hud/web.js',
    lines: [
      'export default function activate(ui) {',
      "  ui.slot('topbar.right', (el, ctx) => {",
      "    el.innerHTML = '<button class=\"hud\">Focus 25:00</button>';",
      "    el.onclick = () => ctx.emit('pomodoro:toggle');",
      '  });',
      '}',
    ],
    highlightLines: [1, 2, 3],
    action: 'plugin',
    ctaEn: 'Let Agent build this live',
    ctaZh: '让 Agent 现场构建并挂载',
  },
  {
    id: 'drawer',
    slotName: 'drawer.right',
    apiMethod: 'ui.openDrawer()',
    titleEn: 'Live Side Drawer',
    titleZh: '侧边抽屉工作板',
    descEn: 'Attach Sprint boards, PR checklists, or SQL explorers synced through typed RPC calls.',
    descZh: '接入 Sprint 看板、PR 清单或数据面板，通过强类型 RPC 实时联动。',
    file: '~/.xacpx/plugins/local/sprint-kanban/web.js',
    lines: [
      'export default function activate(ui) {',
      "  ui.openDrawer('Sprint Board', async (el) => {",
      "    const threads = await ui.rpc('threads.list', {});",
      '    renderBoard(el, threads.items);',
      '  });',
      '}',
    ],
    highlightLines: [1, 2, 3],
    action: 'market',
    ctaEn: 'Open Plugin Market',
    ctaZh: '打开插件市场试用',
  },
  {
    id: 'bottom',
    slotName: 'bottom.panel',
    apiMethod: 'ui.slot()',
    titleEn: 'Bottom Telemetry Dock',
    titleZh: '底部协议遥测坞',
    descEn: 'Stream all 44 live RPC frames, tool latency, and remote machine heartbeats without leaving your Thread.',
    descZh: '无需离开当前 Thread，实时透视 44 条强类型 RPC 帧与跨机延迟。',
    file: '~/.xacpx/plugins/local/rpc-inspector/web.js',
    lines: [
      'export default function activate(ui) {',
      "  ui.slot('bottom.panel', (el) => {",
      "    ui.onEvent('rpc.frame', (frame) => {",
      '      appendTraceRow(el, frame.method, frame.ms);',
      '    });',
      '  });',
      '}',
    ],
    highlightLines: [1, 2, 3],
    action: 'market',
    ctaEn: 'Inspect RPC in Workbench',
    ctaZh: '在工作台打开 RPC 透视',
  },
  {
    id: 'theme',
    slotName: 'theme.tokens',
    apiMethod: 'ui.style()',
    titleEn: 'Global Live Reskin',
    titleZh: '全局样式实时换肤',
    descEn: 'Inject scoped or global CSS tokens with zero rebuild and instant one-click rollback.',
    descZh: '零编译注入全局 CSS 视觉变量，支持一键热切与即时回滚。',
    file: '~/.xacpx/plugins/local/cobalt-glass/web.js',
    lines: [
      'export default function activate(ui) {',
      '  ui.style(`',
      '    :root { --accent: #06b6d4; --radius: 14px; }',
      '    .workbench-shell { backdrop-filter: blur(22px); }',
      '  `);',
      '}',
    ],
    highlightLines: [1, 2, 3],
    action: 'theme',
    ctaEn: 'Toggle Cobalt Theme live',
    ctaZh: '实时体验换肤插件',
  },
  {
    id: 'override',
    slotName: 'thread.header',
    apiMethod: 'ui.override()',
    titleEn: 'Native Region Override',
    titleZh: '原生区域接管替换',
    descEn: 'Replace any built-in header, composer bar, or message renderer inside an isolated error boundary.',
    descZh: '在独立容错边界内替换任意原生头部、输入栏或消息渲染器。',
    file: '~/.xacpx/plugins/local/release-header/web.js',
    lines: [
      'export default function activate(ui) {',
      "  ui.override('thread.header', (el, ctx) => {",
      "    const branch = ctx.thread.gitBranch ?? 'main';",
      '    renderReleaseGateBar(el, branch, ctx.machine);',
      '  });',
      '}',
    ],
    highlightLines: [1, 2, 3],
    action: 'plugin',
    ctaEn: 'Run plugin authoring live',
    ctaZh: '体验对话生成插件',
  },
];

const activeId = ref<SlotSpec['id']>('topbar');
const userInteracted = ref(false);
const stageEl = ref<HTMLElement | null>(null);
let cycleTimer: ReturnType<typeof setInterval> | null = null;

const activeSlot = computed(() => slots.find((s) => s.id === activeId.value) ?? slots[0]);

const selectSlot = (id: SlotSpec['id'], manual = false) => {
  activeId.value = id;
  if (manual) userInteracted.value = true;
};

const onPointerMove = (e: PointerEvent) => {
  const el = stageEl.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  el.style.setProperty('--spot-x', `${e.clientX - rect.left}px`);
  el.style.setProperty('--spot-y', `${e.clientY - rect.top}px`);
};

onMounted(() => {
  if (typeof window === 'undefined') return;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduced) return;

  cycleTimer = setInterval(() => {
    if (userInteracted.value) return;
    const idx = slots.findIndex((s) => s.id === activeId.value);
    activeId.value = slots[(idx + 1) % slots.length].id;
  }, 4600);
});

onBeforeUnmount(() => {
  if (cycleTimer) clearInterval(cycleTimer);
});
</script>

<template>
  <section class="xl-blueprint-section" aria-labelledby="xl-blueprint-title">
    <div class="xl-container">
      <div class="xl-section-intro xl-reveal">
        <h2 id="xl-blueprint-title" class="xl-h2">
          {{ zh ? '和 Agent 聊一句，实时重写 20 个工作台区域。' : 'Rewrite all 20 workbench regions in one prompt.' }}
        </h2>
        <p class="xl-section-sub">
          {{
            zh
              ? '内置 6 个插件创作 MCP 工具。Agent 直接写出零编译原生 ESM 脚本，挂载、替换或换肤，改崩自动隔离。'
              : 'Six built-in authoring MCP tools let agents write zero-build ESM plugins to extend, override, or reskin any slot safely.'
          }}
        </p>
      </div>

      <div
        ref="stageEl"
        class="xl-bp-stage xl-reveal"
        @pointermove="onPointerMove"
        @mouseenter="userInteracted = true"
      >
        <!-- Left: Interactive Architectural Slot Blueprint -->
        <div class="xl-bp-visual">
          <div class="xl-bp-selector" role="tablist" :aria-label="zh ? '选择工作台插槽' : 'Select workbench slot'">
            <button
              v-for="slot in slots"
              :key="slot.id"
              type="button"
              role="tab"
              class="xl-bp-chip"
              :class="{ active: activeId === slot.id }"
              :aria-selected="activeId === slot.id"
              @click="selectSlot(slot.id, true)"
              @mouseenter="selectSlot(slot.id, true)"
            >
              <code>{{ slot.slotName }}</code>
              <span>{{ slot.apiMethod }}</span>
            </button>
          </div>

          <!-- Interactive Blueprint Diagram -->
          <div class="xl-bp-wireframe" :data-active-slot="activeId">
            <div class="xl-bp-scanline" aria-hidden="true" />

            <!-- Topbar Zone -->
            <button
              type="button"
              class="xl-zone xl-zone-topbar"
              :class="{ active: activeId === 'topbar' }"
              @click="selectSlot('topbar', true)"
            >
              <span class="xl-zone-brand">xacpx</span>
              <span class="xl-zone-pill">
                <span class="xl-zone-dot" />
                topbar.right
              </span>
            </button>

            <!-- Main Body -->
            <div class="xl-bp-body">
              <div class="xl-bp-rail">
                <span class="xl-rail-bar w-70" />
                <span class="xl-rail-bar w-90" />
                <span class="xl-rail-bar w-55" />
                <span class="xl-rail-bar w-80" />
              </div>

              <div class="xl-bp-center">
                <button
                  type="button"
                  class="xl-zone xl-zone-header"
                  :class="{ active: activeId === 'override' }"
                  @click="selectSlot('override', true)"
                >
                  <span>thread.header</span>
                  <span class="xl-zone-tag">ui.override</span>
                </button>

                <button
                  type="button"
                  class="xl-zone xl-zone-canvas"
                  :class="{ active: activeId === 'theme' }"
                  @click="selectSlot('theme', true)"
                >
                  <div class="xl-canvas-lines">
                    <span class="xl-line-a" />
                    <span class="xl-line-b" />
                    <span class="xl-line-c" />
                  </div>
                  <span class="xl-zone-tag">theme.tokens · ui.style</span>
                </button>

                <button
                  type="button"
                  class="xl-zone xl-zone-bottom"
                  :class="{ active: activeId === 'bottom' }"
                  @click="selectSlot('bottom', true)"
                >
                  <span>bottom.panel</span>
                  <span class="xl-zone-tag">44 RPC stream</span>
                </button>
              </div>

              <button
                type="button"
                class="xl-zone xl-zone-drawer"
                :class="{ active: activeId === 'drawer' }"
                @click="selectSlot('drawer', true)"
              >
                <span class="xl-drawer-title">drawer.right</span>
                <span class="xl-drawer-card" />
                <span class="xl-drawer-card short" />
                <span class="xl-zone-tag">ui.openDrawer</span>
              </button>
            </div>
          </div>
        </div>

        <!-- Right: Synchronized ESM Code Inspector & Action -->
        <div class="xl-bp-inspector">
          <div class="xl-bp-meta">
            <span class="xl-bp-api">{{ activeSlot.apiMethod }}</span>
            <h3>{{ zh ? activeSlot.titleZh : activeSlot.titleEn }}</h3>
            <p>{{ zh ? activeSlot.descZh : activeSlot.descEn }}</p>
          </div>

          <div class="xl-bp-code">
            <div class="xl-bp-code-bar">
              <span>{{ activeSlot.file }}</span>
              <span class="xl-bp-zero-build">{{ zh ? '零编译 ESM' : 'Zero-build ESM' }}</span>
            </div>
            <pre><code><span
              v-for="(line, idx) in activeSlot.lines"
              :key="`${activeSlot.id}-${idx}`"
              class="xl-code-line"
              :class="{ hl: activeSlot.highlightLines.includes(idx) }"
            ><span class="xl-code-ln">{{ idx + 1 }}</span><span class="xl-code-tx">{{ line }}</span></span></code></pre>
          </div>

          <div class="xl-bp-actions">
            <button
              type="button"
              class="xl-btn xl-btn-primary xl-btn-sm"
              @click="emit('run-live', activeSlot.action)"
            >
              <UiIcon name="sparkles" :size="14" />
              <span>{{ zh ? activeSlot.ctaZh : activeSlot.ctaEn }}</span>
            </button>
            <a class="xl-text-link" :href="`${prefix}/plugins/development`">
              <span>{{ zh ? '阅读插件 SDK' : 'Read Plugin SDK' }}</span>
              <UiIcon name="arrow-right" :size="14" />
            </a>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>
