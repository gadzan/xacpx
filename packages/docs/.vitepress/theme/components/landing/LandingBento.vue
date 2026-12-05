<script setup lang="ts">
import { computed } from 'vue';
import { useData } from 'vitepress';

const { lang } = useData();
const zh = computed(() => lang.value.startsWith('zh'));
</script>

<template>
  <section class="x-bento-section" aria-labelledby="x-bento-title">
    <header class="x-section-head">
      <h2 id="x-bento-title">{{ zh ? '不是聊天壳，是一台工作台。' : 'Not a chat shell. A workbench.' }}</h2>
      <p>
        {{ zh
          ? '从分屏并行到跨机执行，所有能力都落在同一个 Thread 运行时与同一套插件内核上。'
          : 'Split panes, remote execution and plugins all land on one Thread runtime and one kernel.' }}
      </p>
    </header>

    <div class="x-bento">
      <article class="x-bento-cell x-bento-workbench">
        <div class="x-bento-copy">
          <h3>{{ zh ? '多 Agent 工作台' : 'Multi-agent workbench' }}</h3>
          <p>{{ zh
            ? '分屏 Thread、Direct、Group、Topic、Worktree、终端与桌面视图。每个面板共享同一套 Turn 和 Trace。'
            : 'Split Threads, Direct, Group, Topic, Worktree, terminal and desktop views. Every pane shares the same Turns and Trace.' }}</p>
        </div>
        <div class="x-bento-panes" aria-hidden="true">
          <div class="x-bento-pane">
            <span>auth-service</span>
            <b>Claude</b>
            <i>tool: read checkout.ts</i>
            <i>test: retry path</i>
          </div>
          <div class="x-bento-pane">
            <span>api-gateway</span>
            <b>Codex</b>
            <i>trace: 12 events</i>
            <i>worktree: clean</i>
          </div>
        </div>
        <div class="x-bento-foot">
          <span>Direct</span><span>Group</span><span>Topic</span><span>Worktree</span><span>Terminal</span><span>Desktop</span>
        </div>
        <div class="x-bento-trace" aria-hidden="true">
          <span><b>route</b> group -&gt; Claude, Codex</span>
          <span><b>turn</b> 14:02 completed, receipt stored</span>
          <span><b>tool</b> 3 calls, 0 permission prompts</span>
        </div>
      </article>

      <article class="x-bento-cell x-bento-kernel">
        <div class="x-bento-copy">
          <h3>{{ zh ? 'Cordis 4 积木内核' : 'Cordis 4 block kernel' }}</h3>
          <p>{{ zh
            ? '服务、插件、RPC、事件四块积木。20 个具名 Slot 让 UI 任意区域可被插件接管。'
            : 'Four blocks: services, plugins, RPC and events. Twenty named slots let plugins own any UI region.' }}</p>
        </div>
        <div class="x-kernel" aria-hidden="true">
          <span v-for="name in ['services', 'plugins', 'rpc', 'events']" :key="name">{{ name }}</span>
          <div class="x-kernel-core">ctx</div>
        </div>
        <div class="x-slot-strip" aria-hidden="true">
          <i v-for="n in 20" :key="n" :class="{ 'is-hot': n === 1 || n === 4 || n === 14 }" />
        </div>
        <p class="x-bento-note">{{ zh ? '商店一键装，或让 Agent 当场造一个私有插件。' : 'Install from the market, or have an Agent build a private one in place.' }}</p>
      </article>

      <article class="x-bento-cell x-bento-runtime">
        <div class="x-bento-copy">
          <h3>{{ zh ? '单层原生 ACP 运行时' : 'One native ACP runtime' }}</h3>
          <p>{{ zh
            ? '一个进程内 ACP 引擎、9 张表 SQLite、44 个 Schema RPC。没有第二套会话层，没有外部 CLI。'
            : 'One in-process ACP engine, nine SQLite tables, 44 schema RPCs. No second session layer, no external CLI.' }}</p>
        </div>
        <div class="x-runtime" aria-hidden="true">
          <div class="x-runtime-number"><b>44</b><span>schema RPCs</span></div>
          <div class="x-runtime-tables">
            <span v-for="name in ['threads', 'turns', 'work_items', 'attempts', 'events', 'receipts']" :key="name">{{ name }}</span>
          </div>
        </div>
        <div class="x-runtime-line" aria-hidden="true">adapter -&gt; ACP -&gt; process</div>
      </article>

      <article class="x-bento-cell x-bento-machines">
        <div class="x-bento-copy">
          <h3>{{ zh ? '跨机 Relay，消息通道平权' : 'Remote Relay. Equal channel plugins.' }}</h3>
          <p>{{ zh
            ? '代码留在本机，Agent 与模型额度跑在另一台机器。微信、飞书、Discord、元宝都只是可选插件，不是产品边界。'
            : 'Keep code local while the Agent and model quota run elsewhere. WeChat, Feishu, Discord and Yuanbao are optional plugins, not the product boundary.' }}</p>
        </div>
        <div class="x-machine-route" aria-hidden="true">
          <div class="x-machine-node">
            <span>MacBook-Local</span><b>{{ zh ? '仓库 / 文件' : 'repo / files' }}</b>
          </div>
          <div class="x-machine-wire"><span>{{ zh ? '加密 Relay' : 'encrypted Relay' }}</span></div>
          <div class="x-machine-node is-remote">
            <span>Linux-GPU</span><b>{{ zh ? 'Agent / 额度' : 'agent / quota' }}</b>
          </div>
        </div>
        <div class="x-channel-row">
          <span v-for="name in ['WeChat', 'Feishu', 'Discord', 'Yuanbao']" :key="name">{{ name }}</span>
        </div>
      </article>
    </div>
  </section>
</template>
