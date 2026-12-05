<script setup lang="ts">
import claudeIcon from '@lobehub/icons-static-svg/icons/claudecode.svg?raw';
import openaiIcon from '@lobehub/icons-static-svg/icons/openai.svg?raw';
import geminiIcon from '@lobehub/icons-static-svg/icons/gemini.svg?raw';
import mcpIcon from '@lobehub/icons-static-svg/icons/mcp.svg?raw';
import githubIcon from '@lobehub/icons-static-svg/icons/github.svg?raw';

defineProps<{
  name:
    | 'claude'
    | 'openai'
    | 'gemini'
    | 'mcp'
    | 'github'
    | 'plus'
    | 'split'
    | 'terminal'
    | 'blocks'
    | 'shield'
    | 'maximize'
    | 'minimize'
    | 'copy'
    | 'check'
    | 'send'
    | 'sparkles'
    | 'search'
    | 'server'
    | 'laptop'
    | 'x'
    | 'refresh'
    | 'trash'
    | 'download'
    | 'folder'
    | 'play'
    | 'pause'
    | 'rotate'
    | 'alert'
    | 'chevron-right'
    | 'chevron-down'
    | 'branch'
    | 'sliders'
    | 'message'
    | 'users'
    | 'bot'
    | 'arrow-right'
    | 'arrow-down'
    | 'sidebar';
  size?: number;
}>();

const brands: Record<string, string> = {
  claude: claudeIcon,
  openai: openaiIcon,
  gemini: geminiIcon,
  mcp: mcpIcon,
  github: githubIcon,
};
</script>

<template>
  <span
    v-if="brands[name]"
    class="x-ico x-ico-brand"
    :style="{ width: `${size ?? 16}px`, height: `${size ?? 16}px` }"
    aria-hidden="true"
    v-html="brands[name]"
  />
  <svg
    v-else
    class="x-ico"
    :width="size ?? 16"
    :height="size ?? 16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.75"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <template v-if="name === 'plus'"><path d="M12 5v14M5 12h14" /></template>
    <template v-else-if="name === 'split'"><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M12 4v16" /></template>
    <template v-else-if="name === 'terminal'"><rect x="3" y="4" width="18" height="16" rx="2" /><path d="m8 9 3 3-3 3M13 15h4" /></template>
    <template v-else-if="name === 'blocks'"><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /></template>
    <template v-else-if="name === 'shield'"><path d="M12 3 4 6.5v5.5c0 4.6 3.4 7.9 8 9 4.6-1.1 8-4.4 8-9V6.5L12 3Z" /></template>
    <template v-else-if="name === 'maximize'"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" /></template>
    <template v-else-if="name === 'minimize'"><path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7" /></template>
    <template v-else-if="name === 'copy'"><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></template>
    <template v-else-if="name === 'check'"><path d="m5 13 4 4L19 7" /></template>
    <template v-else-if="name === 'send'"><path d="m22 2-7 20-4-9-9-4Z" /><path d="M22 2 11 13" /></template>
    <template v-else-if="name === 'sparkles'"><path d="m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z" /><path d="M19 3v3M20.5 4.5h-3M5 17v3M6.5 18.5h-3" /></template>
    <template v-else-if="name === 'search'"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></template>
    <template v-else-if="name === 'server'"><rect x="3" y="4" width="18" height="6" rx="1.5" /><rect x="3" y="14" width="18" height="6" rx="1.5" /><path d="M7 7h.01M7 17h.01" /></template>
    <template v-else-if="name === 'laptop'"><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M2 20h20" /></template>
    <template v-else-if="name === 'x'"><path d="M18 6 6 18M6 6l12 12" /></template>
    <template v-else-if="name === 'refresh'"><path d="M21 12a9 9 0 1 1-2.64-6.36L21 8" /><path d="M21 3v5h-5" /></template>
    <template v-else-if="name === 'trash'"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6" /></template>
    <template v-else-if="name === 'download'"><path d="M12 3v12m0 0-4-4m4 4 4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" /></template>
    <template v-else-if="name === 'folder'"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" /></template>
    <template v-else-if="name === 'play'"><polygon points="6 4 20 12 6 20 6 4" /></template>
    <template v-else-if="name === 'pause'"><rect x="6" y="4" width="4" height="16" rx="1" /><rect x="14" y="4" width="4" height="16" rx="1" /></template>
    <template v-else-if="name === 'rotate'"><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" /></template>
    <template v-else-if="name === 'alert'"><path d="M12 9v4m0 4h.01M10.3 3.9 2.6 17.5A1.5 1.5 0 0 0 3.9 19.7h16.2a1.5 1.5 0 0 0 1.3-2.2L13.7 3.9a1.9 1.9 0 0 0-3.4 0Z" /></template>
    <template v-else-if="name === 'chevron-right'"><path d="m9 18 6-6-6-6" /></template>
    <template v-else-if="name === 'chevron-down'"><path d="m6 9 6 6 6-6" /></template>
    <template v-else-if="name === 'branch'"><circle cx="6" cy="6" r="2.5" /><circle cx="18" cy="6" r="2.5" /><circle cx="6" cy="18" r="2.5" /><path d="M6 8.5v7M18 8.5c0 4-3 5-12 5" /></template>
    <template v-else-if="name === 'sliders'"><path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M2 14h4M10 8h4M18 16h4" /></template>
    <template v-else-if="name === 'message'"><path d="M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z" /></template>
    <template v-else-if="name === 'users'"><circle cx="9" cy="8" r="3" /><circle cx="17" cy="9" r="2.5" /><path d="M3 19c0-3 2.7-5 6-5s6 2 6 5M15 14c2.8 0 5 1.6 5 4.2" /></template>
    <template v-else-if="name === 'bot'"><rect x="4" y="7" width="16" height="12" rx="3" /><path d="M12 3v4M9 13h.01M15 13h.01" /></template>
    <template v-else-if="name === 'arrow-right'"><path d="M5 12h14m-6-6 6 6-6 6" /></template>
    <template v-else-if="name === 'arrow-down'"><path d="M12 5v14m-6-6 6 6 6-6" /></template>
    <template v-else-if="name === 'sidebar'"><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M9 4v16" /></template>
  </svg>
</template>

<style scoped>
.x-ico {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.x-ico-brand :deep(svg) {
  width: 100%;
  height: 100%;
  display: block;
}
</style>
