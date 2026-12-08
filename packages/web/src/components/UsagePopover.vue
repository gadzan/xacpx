<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import { Teleport } from "vue";
import { useI18n } from "vue-i18n";
import type { UsageSnapshot } from "../lib/turn-parts";
import { useIsMobile } from "../lib/use-dropdown";
import MobileSheet from "./MobileSheet.vue";
import UsageBody from "./UsageBody.vue";

const props = defineProps<{
  usage: UsageSnapshot | null;
  /** A plugin may be installed but disabled: show the trace-derived value only. */
  source?: "rpc" | "trace" | "none";
  /** Viewport rect of the trigger; without it the card centers. */
  anchor?: { top: number; left: number; width: number; height: number } | null;
  /** Clicking the trigger itself toggles the popover; it is not "outside". */
  trigger?: HTMLElement | null;
  locale?: string;
}>();
const emit = defineEmits<{ dismiss: [] }>();
const { t } = useI18n();
const isMobile = useIsMobile();
const card = ref<HTMLElement | null>(null);
const style = ref<Record<string, string>>({ visibility: "hidden" });
let pointerListenerTimer: ReturnType<typeof setTimeout> | undefined;

function reposition(): void {
  const element = card.value;
  if (!element) return;
  const width = element.offsetWidth || 240;
  const height = element.offsetHeight || 160;
  const anchor = props.anchor;
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  // The trigger lives at the bottom of the conversation, so prefer opening
  // upward whenever the card would otherwise be clamped over the composer.
  const below = anchor ? viewport.height - (anchor.top + anchor.height) : 0;
  const above = anchor ? anchor.top : 0;
  const openUp = anchor ? below < height + 8 && above >= below : false;
  const top = anchor
    ? openUp
      ? Math.max(8, anchor.top - height - 6)
      : Math.min(viewport.height - height - 8, anchor.top + anchor.height + 6)
    : viewport.height / 2 - height / 2;
  const left = anchor ? Math.min(viewport.width - width - 8, Math.max(8, anchor.left)) : viewport.width / 2 - width / 2;
  style.value = { top: `${Math.max(8, top)}px`, left: `${Math.max(8, left)}px`, visibility: "visible" };
}
function onKey(event: KeyboardEvent): void { if (event.key === "Escape") emit("dismiss"); }
function onDocPointer(event: PointerEvent): void {
  if (isMobile.value) return;
  if (props.trigger?.contains(event.target as Node)) return;
  if (card.value && !card.value.contains(event.target as Node)) emit("dismiss");
}

onMounted(() => {
  reposition();
  window.addEventListener("keydown", onKey);
  window.addEventListener("resize", reposition);
  pointerListenerTimer = setTimeout(() => {
    pointerListenerTimer = undefined;
    document.addEventListener("pointerdown", onDocPointer);
  }, 0);
});
onBeforeUnmount(() => {
  if (pointerListenerTimer !== undefined) clearTimeout(pointerListenerTimer);
  pointerListenerTimer = undefined;
  window.removeEventListener("keydown", onKey);
  window.removeEventListener("resize", reposition);
  document.removeEventListener("pointerdown", onDocPointer);
});
</script>

<template>
  <MobileSheet
    v-if="isMobile"
    :title="t('chat.usage.contextWindow')"
    test-id="usage-sheet"
    :locale="locale"
    @close="emit('dismiss')"
  >
    <UsageBody :usage="usage" :source="source" :show-title="false" />
  </MobileSheet>
  <Teleport v-else to="body">
    <div
      ref="card"
      class="usage-popover thin-scroll"
      :style="style"
      role="dialog"
      :aria-label="t('chat.usage.contextWindow')"
    >
      <UsageBody :usage="usage" :source="source" />
    </div>
  </Teleport>
</template>

<style scoped>
.usage-popover { position: fixed; z-index: 60; width: 15rem; max-width: calc(100vw - 1rem); max-height: calc(100vh - 2rem); overflow: auto; border: 1px solid var(--hairline); border-radius: var(--r-menu); background: rgb(var(--c-raised)); box-shadow: var(--shadow-pop); padding: .75rem; color: var(--fg); font-size: .8125rem; }
</style>
