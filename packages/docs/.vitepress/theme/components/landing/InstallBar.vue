<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue';
import { useData } from 'vitepress';

defineProps<{ compact?: boolean }>();
const { lang } = useData();
const zh = computed(() => lang.value.startsWith('zh'));
const copied = ref(false);
let timer: ReturnType<typeof setTimeout> | undefined;

const lines = ['npm i -g @ganglion/xacpx', 'xacpx start'];

function fallbackCopy(text: string): boolean {
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.append(area);
  area.select();
  const ok = document.execCommand('copy');
  area.remove();
  return ok;
}

async function copy(): Promise<void> {
  const text = lines.join('\n');
  try {
    await navigator.clipboard.writeText(text);
    copied.value = true;
  } catch {
    copied.value = fallbackCopy(text);
  }
  if (!copied.value) return;
  clearTimeout(timer);
  timer = setTimeout(() => { copied.value = false; }, 1800);
}

onUnmounted(() => clearTimeout(timer));
</script>

<template>
  <div class="x-install" :class="{ 'is-compact': compact }">
    <div class="x-install-code" aria-label="Install commands">
      <code v-for="line in lines" :key="line"><span aria-hidden="true">$ </span>{{ line }}</code>
    </div>
    <button
      type="button"
      class="x-install-copy"
      data-testid="install-copy"
      :aria-label="copied ? (zh ? '已复制' : 'Copied') : (zh ? '复制安装命令' : 'Copy install commands')"
      @click="copy"
    >
      <span aria-live="polite">{{ copied ? (zh ? '已复制' : 'Copied') : (zh ? '复制' : 'Copy') }}</span>
    </button>
  </div>
</template>
