<script setup lang="ts">
import { computed } from 'vue';
import DefaultTheme from 'vitepress/theme';
import { useData } from 'vitepress';
import VPNav from 'vitepress/dist/client/theme-default/components/VPNav.vue';
import VPFooter from 'vitepress/dist/client/theme-default/components/VPFooter.vue';
import LandingPage from './components/landing/LandingPage.vue';

const { Layout: VitePressLayout } = DefaultTheme;
const { frontmatter, lang } = useData();
const isLanding = computed(() => frontmatter.value.layout === 'xacpx-home');
const zh = computed(() => lang.value.startsWith('zh'));
</script>

<template>
  <div v-if="isLanding" class="x-site">
    <a class="x-skip" href="#x-main">{{ zh ? '跳到正文' : 'Skip to content' }}</a>
    <VPNav />
    <main id="x-main" class="x-landing">
      <LandingPage />
    </main>
    <VPFooter />
  </div>
  <VitePressLayout v-else />
</template>
