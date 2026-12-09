<script setup lang="ts">
import { ref } from "vue";
import type { BotAvatarConfig } from "../lib/bot-avatar/types";
import { useModalA11y } from "../lib/use-modal-a11y";
import BotAvatar from "./BotAvatar.vue";

// Read-only enlarged preview of the Bot's avatar, opened from the basic settings
// form. It registers its own modal layer (useModalA11y), so Escape and mobile back
// close the preview alone instead of the Bot dialog underneath, focus returns to
// the avatar trigger on close, and the paused `static` avatar keeps the preview
// from spinning up a second frame clock.
const props = defineProps<{
  avatar?: BotAvatarConfig;
  driver?: string | null;
  name?: string;
}>();

const emit = defineEmits<{ close: [] }>();

const dialogEl = ref<HTMLElement | null>(null);
useModalA11y(dialogEl, () => emit("close"));
</script>

<template>
  <Teleport to="body">
    <div class="avatar-quick-view-overlay fixed inset-0 z-dialog-nested grid place-items-center bg-scrim p-4"
         data-test="bot-avatar-quick-view-overlay"
         @click.self="emit('close')">
      <div ref="dialogEl"
           role="dialog"
           aria-modal="true"
           tabindex="-1"
           :aria-label="$t('bot.avatar.quickView')"
           class="avatar-quick-view-panel flex max-h-[calc(100dvh-2rem)] max-w-[calc(100vw-2rem)] flex-col items-center gap-3 overflow-y-auto overscroll-contain rounded-2xl bg-glass-strong p-6 text-fg shadow-glass-float backdrop-blur-glass backdrop-saturate-glass">
        <BotAvatar :avatar="props.avatar" :driver="props.driver" :name="props.name" :size="144" static />
        <p class="avatar-quick-view-name max-w-[16rem] break-words text-center text-sm font-semibold [overflow-wrap:anywhere]" :title="props.name || undefined">{{ props.name || $t('bot.avatar.preview.unnamed') }}</p>
        <button type="button"
                data-test="bot-avatar-quick-view-close"
                :aria-label="$t('common.close')"
                class="avatar-quick-view-close min-h-11 min-w-11 rounded-lg px-4 py-1.5 text-xs font-medium text-fg-muted transition-colors hover:bg-raised hover:text-fg"
                @click="emit('close')">
          {{ $t("common.close") }}
        </button>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.avatar-quick-view-panel {
  animation: quick-view-in 180ms cubic-bezier(.16, 1, .3, 1);
}
.avatar-quick-view-close:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
@keyframes quick-view-in {
  from { opacity: 0; transform: translateY(6px) scale(0.98); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
@media (prefers-reduced-motion: reduce) {
  .avatar-quick-view-panel {
    animation: none;
  }
  .avatar-quick-view-close {
    transition: none;
  }
}
</style>
