<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { MessageSquarePlus } from "lucide-vue-next";
import { resolveThreadLocale } from "../thread/text";

const props = defineProps<{
  /** The `.thread-timeline` scrollport selections must live inside. */
  container: HTMLElement | null;
  locale?: string;
}>();

const emit = defineEmits<{ quote: [text: string] }>();

type Anchor = { text: string; top: number; left: number; width: number };

let activeOwner: symbol | null = null;
let hideActiveOwner: (() => void) | null = null;

const instanceId = Symbol("selection-quote-button");
const anchor = ref<Anchor | null>(null);
const pillRef = ref<HTMLElement | null>(null);
const pillWidth = ref(160);
const pillHeight = ref(32);
let selectionTimer: ReturnType<typeof setTimeout> | null = null;
let frame: number | null = null;

const label = computed(() => resolveThreadLocale(props.locale) === "zh" ? "引用到对话" : "Quote in reply");

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

function clampLeft(left: number): number {
  const margin = 8;
  const viewportWidth = window.innerWidth;
  return clamp(left, margin, viewportWidth - pillWidth.value - margin);
}

const pillStyle = computed(() => {
  const current = anchor.value;
  if (!current) return {};
  const centered = current.left + current.width / 2;
  return {
    left: `${clampLeft(centered - pillWidth.value / 2)}px`,
    top: `${Math.max(8, current.top - pillHeight.value - 8)}px`,
  };
});

function hide(): void {
  anchor.value = null;
  if (selectionTimer !== null) {
    clearTimeout(selectionTimer);
    selectionTimer = null;
  }
  if (frame !== null) {
    cancelAnimationFrame(frame);
    frame = null;
  }
  if (activeOwner === instanceId) {
    activeOwner = null;
    hideActiveOwner = null;
  }
}

function claimOwner(): void {
  if (activeOwner === instanceId) return;
  hideActiveOwner?.();
  activeOwner = instanceId;
  hideActiveOwner = hide;
}

function isEditing(node: Node | null): boolean {
  const element = node instanceof Element ? node : node?.parentElement;
  return Boolean(element?.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])"));
}

function readSelectionInStream(): Anchor | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const container = props.container;
  if (!container) return null;
  const range = selection.getRangeAt(0);
  if (!container.contains(range.startContainer) || !container.contains(range.endContainer) || !container.contains(range.commonAncestorContainer)) return null;
  if (isEditing(range.startContainer) || isEditing(range.endContainer) || isEditing(range.commonAncestorContainer)) return null;
  const raw = selection.toString().replace(/\r\n?/g, "\n").trim();
  if (!raw) return null;
  const rect = range.getBoundingClientRect();
  return {
    text: raw,
    top: rect.top,
    left: rect.left,
    width: rect.width,
  };
}

async function updateFromSelection(): Promise<void> {
  const next = readSelectionInStream();
  if (!next) {
    hide();
    return;
  }
  claimOwner();
  anchor.value = next;
  await nextTick();
  if (!anchor.value) return;
  const pill = pillRef.value?.getBoundingClientRect();
  if (pill && pill.width > 0) pillWidth.value = pill.width;
  if (pill && pill.height > 0) pillHeight.value = pill.height;
}

function scheduleSelectionCheck(): void {
  if (selectionTimer !== null) clearTimeout(selectionTimer);
  selectionTimer = setTimeout(() => {
    selectionTimer = null;
    void updateFromSelection();
  }, 120);
}

function onMouseUp(): void {
  if (frame !== null) cancelAnimationFrame(frame);
  frame = requestAnimationFrame(() => {
    frame = null;
    void updateFromSelection();
  });
}

function onSelectionChange(): void {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    hide();
    return;
  }
  scheduleSelectionCheck();
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape") hide();
}

function onScroll(): void { hide(); }
function onResize(): void { hide(); }

function formatQuote(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").trim().split("\n");
  return `${lines.map((line) => `> ${line}`).join("\n")}\n\n`;
}

function onAdd(): void {
  const current = readSelectionInStream();
  if (!current) {
    hide();
    return;
  }
  emit("quote", formatQuote(current.text));
  window.getSelection()?.removeAllRanges();
  hide();
}

onMounted(() => {
  document.addEventListener("mouseup", onMouseUp);
  document.addEventListener("selectionchange", onSelectionChange);
  document.addEventListener("keydown", onKeydown);
  document.addEventListener("scroll", onScroll, true);
  window.addEventListener("resize", onResize);
});

onBeforeUnmount(() => {
  document.removeEventListener("mouseup", onMouseUp);
  document.removeEventListener("selectionchange", onSelectionChange);
  document.removeEventListener("keydown", onKeydown);
  document.removeEventListener("scroll", onScroll, true);
  window.removeEventListener("resize", onResize);
  hide();
});
</script>

<template>
  <Teleport to="body">
    <button
      v-if="anchor"
      ref="pillRef"
      type="button"
      class="selection-quote-button"
      data-test="selection-quote"
      :style="pillStyle"
      @mousedown.prevent
      @click="onAdd"
    >
      <MessageSquarePlus :size="14" aria-hidden="true" />
      <span>{{ label }}</span>
    </button>
  </Teleport>
</template>

<style scoped>
.selection-quote-button {
  position: fixed;
  z-index: 60;
  display: inline-flex;
  align-items: center;
  gap: 0.3125rem;
  max-width: calc(100vw - 16px);
  min-height: 1.75rem;
  border: 1px solid var(--hairline-strong);
  border-radius: var(--r-pill);
  background: var(--raised);
  box-shadow: var(--shadow-pop);
  color: var(--fg);
  padding: 0.25rem 0.625rem;
  font: inherit;
  font-size: 0.75rem;
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}
.selection-quote-button:hover { background-color: var(--raised); background-image: linear-gradient(var(--fill-hover), var(--fill-hover)); }
.selection-quote-button :deep(svg) { flex: none; }
@media (prefers-reduced-motion: reduce) {
  .selection-quote-button { transition: none; }
}
</style>
