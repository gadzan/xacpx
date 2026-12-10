<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { ArrowDown } from "lucide-vue-next";

const props = defineProps<{ visible: boolean; unread?: number; locale?: string }>();
const emit = defineEmits<{ jump: [] }>();
const { locale: i18nLocale } = useI18n();

const zh = computed(() => (props.locale ?? i18nLocale.value).toLowerCase().startsWith("zh"));
function copy(en: string, zhText: string): string {
  return zh.value ? zhText : en;
}

const unread = computed(() => Math.max(0, Math.floor(props.unread ?? 0)));
const countText = computed(() => unread.value >= 100 ? "99+" : String(unread.value));
const ariaLabel = computed(() => unread.value
  ? (zh.value ? `${unread.value} 条新消息` : `${unread.value} new message${unread.value === 1 ? "" : "s"}`)
  : copy("Back to latest", "回到底部"));

/**
 * True for one settle window after a toast that had the pill lifted disappears.
 * The lift itself is the `:has()` rule below; this only drives the descent, so the
 * layout box never moves twice and nothing reflows while it plays.
 */
const settling = ref(false);
let wasLifted = false;
let settleTimer: ReturnType<typeof setTimeout> | null = null;
let observer: MutationObserver | null = null;
function syncSettle(): void {
  const lifted = document.body?.querySelector(".global-toast-host .global-toast") !== null;
  if (wasLifted && !lifted) {
    settling.value = true;
    if (settleTimer) clearTimeout(settleTimer);
    settleTimer = setTimeout(() => { settling.value = false; }, 240);
  } else if (lifted) {
    settling.value = false;
    if (settleTimer) clearTimeout(settleTimer);
  }
  wasLifted = lifted;
}
onMounted(() => {
  syncSettle();
  observer = new MutationObserver(syncSettle);
  if (document.body) observer.observe(document.body, { childList: true, subtree: true });
});
onBeforeUnmount(() => {
  observer?.disconnect();
  observer = null;
  if (settleTimer) clearTimeout(settleTimer);
});
</script>

<template>
  <Transition name="ui-fade">
    <div v-if="visible" class="jump-scrim" aria-hidden="true" />
  </Transition>
  <Transition name="ui-float">
    <button
      v-if="visible"
      data-test="jump-latest"
      type="button"
      class="jump-latest"
      :class="{ 'is-settling': settling }"
      :aria-label="ariaLabel"
      :title="ariaLabel"
      @click="emit('jump')"
    >
      <ArrowDown :size="14" aria-hidden="true" />
      <span v-if="unread" class="jump-latest-count" data-test="jump-latest-count">{{ countText }}</span>
      <span v-if="unread" class="jump-latest-copy" data-test="jump-latest-new" aria-hidden="true">
        {{ copy("new", "新消息") }}
      </span>
      <span v-else data-test="jump-latest-label">{{ copy("Back to latest", "回到底部") }}</span>
    </button>
  </Transition>
</template>

<style scoped>
.jump-scrim {
  position: absolute;
  inset: auto 0 0;
  height: calc(5rem + env(safe-area-inset-bottom, 0px));
  pointer-events: none;
  background: linear-gradient(to top, rgb(var(--c-bg)) 16%, rgb(var(--c-bg) / .82) 52%, rgb(var(--c-bg) / 0));
}
.jump-latest {
  position: absolute;
  inset: auto 0 calc(.75rem + env(safe-area-inset-bottom, 0px));
  z-index: 2;
  display: flex;
  width: max-content;
  max-width: calc(100% - 1.5rem);
  min-height: 2.75rem;
  align-items: center;
  gap: .375rem;
  margin: 0 auto;
  border: 1px solid var(--glass-border);
  border-radius: var(--r-pill);
  background: var(--glass-bg);
  -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));
  backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));
  box-shadow: var(--glass-shadow);
  padding: 0 .75rem 0 .5rem;
  color: var(--fg);
  font: inherit;
  font-size: .75rem;
  font-weight: 550;
  line-height: 1;
  cursor: pointer;
  transition: background-color var(--dur-base, 180ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), color var(--dur-base, 180ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), transform var(--dur-base, 180ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), box-shadow var(--dur-base, 180ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.jump-latest :deep(svg) {
  display: block;
  flex: none;
  width: 1.5rem;
  height: 1.5rem;
  padding: .1875rem;
  border-radius: 999px;
  background: var(--accent-soft);
  color: rgb(var(--c-accent-text));
  transition: background-color var(--dur-base, 180ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), transform var(--dur-base, 180ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.jump-latest-count {
  display: grid;
  min-width: 1.375rem;
  height: 1.375rem;
  place-items: center;
  border-radius: 999px;
  background: var(--accent);
  padding: 0 .3125rem;
  color: var(--on-accent, #fff);
  font-size: .75rem;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
  line-height: 1;
}
.jump-latest-copy {
  color: var(--fg-muted);
  white-space: nowrap;
}
.jump-latest:hover {
  background-image: linear-gradient(var(--fill-hover), var(--fill-hover));
  box-shadow: var(--shadow-pop);
}
.jump-latest:hover :deep(svg) { transform: translateY(1px); }
.jump-latest:active { transform: scale(.98); }
@keyframes jump-latest-lift {
  from { transform: translateY(4rem); }
  to { transform: translateY(0); }
}
@keyframes jump-latest-settle {
  from { transform: translateY(-4rem); }
  to { transform: translateY(0); }
}
@media (max-width: 720px) {
  /* A toast spans nearly the full phone width just above the composer. Lift the pill over
     that band while it is present instead of letting the toast cover it. The layout box
     moves once — `bottom` is deliberately not transitioned, since animating it reflows the
     transcript on every frame — and the visible motion is a transform, so it runs on the
     compositor. The ascent is the lift keyframe above; when the toast goes, the pill's
     own `bottom` returns instantly, so a settle keyframe plays the same 4rem in reverse
     and the pill glides home instead of dropping. */
  body:has(.global-toast-host .global-toast) .jump-latest {
    bottom: calc(4.75rem + env(safe-area-inset-bottom, 0px));
    animation: jump-latest-lift 220ms var(--ease);
  }
  .jump-latest.is-settling {
    animation: jump-latest-settle 220ms var(--ease);
  }
}
/* Declared after the 720px block so equal-specificity animation: none wins the cascade. */
@media (prefers-reduced-motion: reduce) {
  .jump-latest,
  .jump-latest :deep(svg) { transition: none; }
  .jump-latest:hover :deep(svg) { transform: none; }
  .jump-latest:active { transform: none; }
  /* No lift animation either: the pill simply sits in its lifted position. */
  body:has(.global-toast-host .global-toast) .jump-latest { animation: none; }
  .jump-latest.is-settling { animation: none; }
}
</style>
