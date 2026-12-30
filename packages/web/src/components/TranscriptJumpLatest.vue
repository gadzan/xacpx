<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { ArrowDown } from "lucide-vue-next";

const props = withDefaults(
  defineProps<{ visible: boolean; unread?: number; locale?: string; scrimVisible?: boolean }>(),
  { scrimVisible: undefined },
);
const emit = defineEmits<{ jump: []; "pointer-enter": []; "pointer-leave": []; focus: []; blur: [] }>();
const { locale: i18nLocale } = useI18n();

const zh = computed(() => (props.locale ?? i18nLocale.value).toLowerCase().startsWith("zh"));
function copy(en: string, zhText: string): string {
  return zh.value ? zhText : en;
}

const unread = computed(() => Math.max(0, Math.floor(props.unread ?? 0)));
/** The scrim belongs to how far the reader is from the bottom, not to the
 *  disc's 2s reading-intent lifecycle. Standalone callers keep the old
 *  `visible` coupling when they do not pass `scrimVisible`. */
const showScrim = computed(() => props.scrimVisible ?? props.visible);
const countText = computed(() => unread.value >= 100 ? "99+" : String(unread.value));
const ariaLabel = computed(() => unread.value
  ? (zh.value ? `${unread.value} 条新消息 · 回到底部` : `${unread.value} new message${unread.value === 1 ? "" : "s"} · Back to bottom`)
  : copy("Back to bottom", "回到底部"));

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
    <div v-if="showScrim" class="jump-scrim" aria-hidden="true" />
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
      @mouseenter="emit('pointer-enter')"
      @mouseleave="emit('pointer-leave')"
      @focus="emit('focus')"
      @blur="emit('blur')"
    >
      <ArrowDown :size="16" aria-hidden="true" />
      <span v-if="unread" class="jump-latest-badge" data-test="jump-latest-count" aria-hidden="true">{{ countText }}</span>
    </button>
  </Transition>
</template>

<style scoped>
.jump-scrim {
  position: absolute;
  inset: auto 0 0;
  height: calc(5rem + env(safe-area-inset-bottom, 0px));
  pointer-events: none;
  background: linear-gradient(to top, rgb(var(--thread-canvas-rgb, var(--c-bg))) 16%, rgb(var(--thread-canvas-rgb, var(--c-bg)) / .82) 52%, rgb(var(--thread-canvas-rgb, var(--c-bg)) / 0));
}
/* One floating arrow: no text pill, no inner medallion. The rounded glass
   square is the whole target, the number badge (when present) is the only
   extra ink. */
.jump-latest {
  position: absolute;
  inset: auto 0 calc(.75rem + env(safe-area-inset-bottom, 0px));
  z-index: 2;
  display: grid;
  width: 2.5rem;
  height: 2.5rem;
  min-height: 2.5rem;
  place-items: center;
  margin: 0 auto;
  padding: 0;
  border: 1px solid var(--glass-border);
  border-radius: 0.75rem;
  background: var(--glass-bg);
  -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));
  backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));
  box-shadow: var(--glass-shadow);
  color: var(--fg);
  cursor: pointer;
  transition: background-color var(--dur-base, 180ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), color var(--dur-base, 180ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), transform var(--dur-base, 180ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), box-shadow var(--dur-base, 180ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.jump-latest::after {
  /* Preserve a 44px touch target around the smaller visual square. */
  position: absolute;
  inset: -0.125rem;
  border-radius: inherit;
  content: "";
}
.jump-latest :deep(svg) {
  display: block;
  flex: none;
  transition: transform var(--dur-base, 180ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.jump-latest-badge {
  position: absolute;
  top: -0.3125rem;
  right: -0.3125rem;
  display: grid;
  min-width: 1.125rem;
  height: 1.125rem;
  place-items: center;
  border-radius: 999px;
  background: var(--accent);
  box-shadow: 0 0 0 2px var(--bg);
  padding: 0 0.25rem;
  color: var(--on-accent);
  font-size: 0.625rem;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
  line-height: 1;
}
.jump-latest:hover {
  background-image: linear-gradient(var(--fill-hover), var(--fill-hover));
  box-shadow: var(--shadow-pop);
}
.jump-latest:hover :deep(svg) { transform: translateY(1px); }
.jump-latest:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
  box-shadow: var(--glass-shadow), 0 0 0 4px rgb(var(--c-accent) / .16);
}
.jump-latest:active { transform: scale(.96); }
@keyframes jump-latest-lift {
  from { transform: translateY(4rem); }
  to { transform: translateY(0); }
}
@keyframes jump-latest-settle {
  from { transform: translateY(-4rem); }
  to { transform: translateY(0); }
}
@media (max-width: 720px) {
  /* A toast spans nearly the full phone width just above the composer. Lift the
     button over that band while it is present instead of letting the toast cover it.
     The layout box moves once — `bottom` is deliberately not transitioned, since
     animating it reflows the transcript on every frame — and the visible motion is
     a transform, so it runs on the compositor. The ascent is the lift keyframe
     above; when the toast goes, the button's own `bottom` returns instantly, so a
     settle keyframe plays the same 4rem in reverse and it glides home. */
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
  /* No lift animation either: the disc simply sits in its lifted position. */
  body:has(.global-toast-host .global-toast) .jump-latest { animation: none; }
  .jump-latest.is-settling { animation: none; }
}
</style>
