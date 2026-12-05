<script setup lang="ts">
import { computed } from 'vue';
import { useData } from 'vitepress';
import githubIcon from '@lobehub/icons-static-svg/icons/github.svg?raw';
import InstallBar from './InstallBar.vue';
import MiniWorkbench from './MiniWorkbench.vue';
import LandingBento from './LandingBento.vue';
import PluginShowcase from './PluginShowcase.vue';

const { lang } = useData();
const zh = computed(() => lang.value.startsWith('zh'));
const prefix = computed(() => (zh.value ? '/zh' : ''));
</script>

<template>
  <div class="x-landing-inner">
    <section class="x-hero" aria-labelledby="x-hero-title">
      <div class="x-hero-copy">
        <p class="x-eyebrow">{{ zh ? '开源 · 原生 ACP · 本地优先' : 'Open source · native ACP · local first' }}</p>
        <h1 id="x-hero-title" :aria-label="zh ? '所有 Agent。一个 Thread。' : 'Every agent. One Thread.'">
          <span aria-hidden="true">{{ zh ? '所有 Agent。' : 'Every agent.' }}</span>
          <span class="x-hero-line" aria-hidden="true">{{ zh ? '一个 Thread。' : 'One Thread.' }}</span>
        </h1>
        <p class="x-hero-sub">
          {{ zh
            ? '面向并行 Agent、跨机执行与可改造 UI 的本地优先编程工作台。'
            : 'A local-first workbench for parallel agents, remote machines and a UI you can rewrite.' }}
        </p>
        <div class="x-hero-actions">
          <a class="x-btn x-btn-primary" :href="`${prefix}/guide/getting-started`">{{ zh ? '快速开始' : 'Quick start' }}</a>
          <a class="x-btn x-btn-secondary" :href="`${prefix}/plugins/development`">{{ zh ? '插件 SDK' : 'Plugin SDK' }}</a>
          <a class="x-github-link" href="https://github.com/gadzan/xacpx" target="_blank" rel="noreferrer">
            <span class="x-github-icon" aria-hidden="true" v-html="githubIcon" />
            GitHub
          </a>
        </div>
        <InstallBar />
      </div>

      <div class="x-hero-demo">
        <MiniWorkbench />
      </div>
    </section>

    <LandingBento />
    <PluginShowcase />

    <section class="x-final" aria-labelledby="x-final-title">
      <div>
        <h2 id="x-final-title">{{ zh ? '先在本机跑起来。需要时再加一台机器。' : 'Start locally. Add a machine when you need one.' }}</h2>
        <p>{{ zh
          ? '不需要 Relay，不需要消息账号，不需要第二套 CLI。一个 npm 包就是完整工作台。'
          : 'No Relay, no chat account, no second CLI. One npm package is the whole workbench.' }}</p>
      </div>
      <InstallBar compact />
      <nav class="x-final-links" :aria-label="zh ? '下一步' : 'Next steps'">
        <a :href="`${prefix}/guide/getting-started`">{{ zh ? '阅读快速开始' : 'Read the quick start' }}</a>
        <a :href="`${prefix}/guide/relay-self-hosting`">{{ zh ? '连接另一台机器' : 'Connect another machine' }}</a>
        <a :href="`${prefix}/plugins/development`">{{ zh ? '构建一个插件' : 'Build a plugin' }}</a>
      </nav>
    </section>
  </div>
</template>
