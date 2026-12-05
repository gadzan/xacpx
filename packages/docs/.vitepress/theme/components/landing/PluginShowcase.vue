<script setup lang="ts">
import { computed, ref } from 'vue';
import { useData } from 'vitepress';

type Tab = 'market' | 'native' | 'rescue';
const { lang } = useData();
const zh = computed(() => lang.value.startsWith('zh'));
const tab = ref<Tab>('market');

const tabs = computed(() => [
  { id: 'market' as const, label: zh.value ? '插件中心' : 'Plugin Center' },
  { id: 'native' as const, label: zh.value ? '25 行原生插件' : '25-line native plugin' },
  { id: 'rescue' as const, label: zh.value ? '防崩急救' : 'Safe recovery' },
]);

const snippets = computed(() => ({
  market: [
    '# Plugin Center -> kernel',
    'plugin.market.catalog',
    '  -> { plugins: [ ... ] }',
    '',
    'plugin.market.install',
    '  { kind: "npm", spec: "@scope/xacpx-plugin" }',
    '',
    'plugin.market.reload',
    '  { pluginId: "pomodoro" }',
    '',
    'plugin.market.uninstall',
    '  { pluginId: "pomodoro", purgeFiles: true }',
  ],
  native: [
    '{',
    '  "id": "pomodoro",',
    '  "name": "Pomodoro",',
    '  "version": "0.1.0",',
    '  "web": "web.js",',
    '  "style": "style.css"',
    '}',
    '',
    'export function activate(ui) {',
    '  ui.slot("topbar.right", (el) => {',
    '    const timer = document.createElement("button");',
    '    timer.textContent = "25:00";',
    '    el.append(timer);',
    '    return () => timer.remove();',
    '  });',
    '  ui.openDrawer("Focus board", (el) => {',
    '    el.textContent = "No tasks yet";',
    '  });',
    '  ui.toast("Pomodoro installed", {',
    '    action: { label: "Disable", run: () => ui.rpc("plugin.market.uninstall", {',
    '      pluginId: "pomodoro" },',
    '    }) },',
    '  });',
    '}',
  ],
  rescue: [
    '# 1. skip every plugin frontend asset',
    'http://127.0.0.1:7138/?safe=1',
    '',
    '# 2. inspect the registry directly',
    'xacpx plugin list',
    '',
    '# 3. stop the plugin without deleting it',
    'xacpx plugin disable pomodoro',
    '',
    '# 4. remove it, and purge local source',
    'xacpx plugin remove pomodoro --purge',
    '',
    '~/.xacpx/plugins/registry.json',
  ],
}));

const plugins = ref([
  { id: 'pomodoro', name: 'Pomodoro', detail: zh.value ? '顶栏计时器与专注抽屉' : 'Topbar timer and focus drawer', web: true, on: true },
  { id: 'trace-lens', name: 'Trace Lens', detail: zh.value ? '把 Trace 折成可读时间线' : 'Fold Trace into a readable timeline', web: true, on: true },
  { id: 'weixin', name: 'WeChat channel', detail: zh.value ? '官方通道插件' : 'Official channel plugin', web: false, on: false },
]);
</script>

<template>
  <section class="x-extend-section" aria-labelledby="x-extend-title">
    <header class="x-section-head">
      <h2 id="x-extend-title">{{ zh ? '即装即改，也留好退路。' : 'Install it. Change it. Keep a way out.' }}</h2>
      <p>
        {{ zh
          ? '插件不是一个封闭的应用商店条目。它是工作台的一块积木，可以来自商店，也可以由 Agent 在当前对话里现场写出来。'
          : 'A plugin is not a sealed store listing. It is a workbench block from the market, or one an Agent writes in the current conversation.' }}
      </p>
    </header>

    <div class="x-extend-tabs" role="tablist" :aria-label="zh ? '插件工作流' : 'Plugin workflows'">
      <button
        v-for="item in tabs"
        :key="item.id"
        type="button"
        role="tab"
        :aria-selected="tab === item.id"
        :data-testid="`extend-tab-${item.id}`"
        class="x-extend-tab"
        :class="{ 'is-active': tab === item.id }"
        @click="tab = item.id"
      >
        {{ item.label }}
      </button>
    </div>

    <div class="x-extend-grid">
      <div class="x-extend-code">
        <div class="x-extend-code-head">
          <span>{{ tab === 'native' ? 'pomodoro / xacpx-plugin.json + web.js' : tab === 'market' ? 'plugin.market.*' : 'recovery / terminal' }}</span>
          <span>{{ tab === 'native' ? 'ESM · no build step' : tab === 'market' ? 'typed RPC' : 'offline capable' }}</span>
        </div>
        <pre class="x-code-block" :data-testid="`extend-code-${tab}`"><code>{{ snippets[tab].join('\n') }}</code></pre>
      </div>

      <div v-if="tab === 'market'" class="x-extend-panel" data-testid="extend-panel-market">
        <h3>{{ zh ? '一键插件中心' : 'One-click Plugin Center' }}</h3>
        <p>{{ zh
          ? '官方插件与任意 npm 包走同一条安装路径。Web UI、服务端积木与配置 schema 一起到位。'
          : 'Official plugins and any npm package share one install path. Web UI, server block and config schema arrive together.' }}</p>
        <div class="x-plugin-list">
          <div v-for="plugin in plugins" :key="plugin.id" class="x-plugin-row">
            <span class="x-plugin-icon" aria-hidden="true">{{ plugin.name.slice(0, 1) }}</span>
            <span class="x-plugin-copy"><b>{{ plugin.name }}</b><small>{{ plugin.detail }}</small></span>
            <span v-if="plugin.web" class="x-plugin-badge">Web UI</span>
            <button type="button" class="x-toggle" :class="{ 'is-on': plugin.on }" :aria-pressed="plugin.on" :aria-label="`${plugin.on ? 'Disable' : 'Enable'} ${plugin.name}`" @click="plugin.on = !plugin.on">
              <span />
            </button>
          </div>
        </div>
      </div>

      <div v-else-if="tab === 'native'" class="x-extend-panel" data-testid="extend-panel-native">
        <h3>{{ zh ? '没有构建步骤的 UI 插件' : 'A UI plugin with no build step' }}</h3>
        <p>{{ zh
          ? '一个清单、一个原生 ESM 文件。activate(ui) 直接拿到 20 个 Slot、RPC、Toast、Drawer 与完整清理生命周期。'
          : 'One manifest, one native ESM file. activate(ui) receives 20 slots, RPC, toasts, drawers and deterministic cleanup.' }}</p>
        <ul class="x-check-list">
          <li>{{ zh ? '禁用插件即移除样式、监听器与注册' : 'Disable removes styles, listeners and registrations' }}</li>
          <li>{{ zh ? 'reload 会带上新的 revision，避免模块缓存' : 'Reload carries a new revision to defeat module cache' }}</li>
          <li>{{ zh ? '渲染错误只影响当前区域' : 'A failed renderer degrades only its own region' }}</li>
        </ul>
      </div>

      <div v-else class="x-extend-panel" data-testid="extend-panel-rescue">
        <h3>{{ zh ? '界面坏了，也拿得回来' : 'A broken UI is still recoverable' }}</h3>
        <p>{{ zh
          ? '?safe=1 跳过所有插件前端脚本，保留插件中心。CLI 直接读写 registry.json，即使守护进程崩溃也能离线救回。'
          : '?safe=1 skips every plugin frontend script while keeping Plugin Center. The CLI writes registry.json directly, so recovery works even when the daemon is down.' }}</p>
        <div class="x-rescue-steps">
          <div><b>01</b><span>{{ zh ? '打开安全模式' : 'Open safe mode' }}</span></div>
          <div><b>02</b><span>{{ zh ? '停用或移除插件' : 'Disable or remove it' }}</span></div>
          <div><b>03</b><span>{{ zh ? '在线时自动热卸载' : 'Hot-uninstall when online' }}</span></div>
        </div>
      </div>
    </div>
  </section>
</template>
