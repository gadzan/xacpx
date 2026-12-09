<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import { Clock3, X } from "lucide-vue-next";
import type { ThreadEvent, WorkItem } from "@ganglion/xacpx-relay-protocol";

const props = withDefaults(defineProps<{
  items: readonly WorkItem[];
  events?: readonly ThreadEvent[];
  members?: ReadonlyArray<{ id: string; name?: string }>;
  locale?: "en" | "zh";
}>(), {
  events: () => [],
  members: () => [],
  locale: "en",
});

const emit = defineEmits<{ cancel: [queueItemId: string] }>();

const labels = computed(() => props.locale === "zh"
  ? {
    heading: (count: number) => `${count} 条消息排队中`,
    queued: "排队",
    blocked: "等待依赖",
    running: "正在执行",
    cancel: "取消排队消息",
    position: (index: number) => `排队位置 ${index}`,
    fallback: "排队消息",
  }
  : {
    heading: (count: number) => `${count} queued ${count === 1 ? "message" : "messages"}`,
    queued: "Queued",
    blocked: "Blocked",
    running: "Running",
    cancel: "Cancel queued message",
    position: (index: number) => `Queued position ${index}`,
    fallback: "Queued message",
  });

const previews = computed(() => {
  const map = new Map<string, string>();
  for (const item of props.items) {
    if (map.has(item.turnId)) continue;
    for (let index = props.events.length - 1; index >= 0; index -= 1) {
      const event = props.events[index]!;
      if (event.turnId !== item.turnId) continue;
      const payload = event.payload;
      const text = payload && typeof payload === "object" && !Array.isArray(payload)
        ? (payload as Record<string, unknown>).text
        : undefined;
      if (typeof text === "string" && text.trim()) {
        map.set(item.turnId, text.trim().replace(/\s+/g, " "));
        break;
      }
    }
  }
  return map;
});

const queuedOrder = computed(() => {
  const map = new Map<string, number>();
  let position = 0;
  for (const item of props.items) {
    if (item.state !== "running") map.set(item.id, ++position);
  }
  return map;
});

const pendingCount = computed(() => props.items.filter((item) => item.state !== "running").length);
const memberNames = computed(() => {
  const names = new Map<string, string>();
  for (const member of props.members) {
    const name = member.name?.trim();
    if (name) names.set(member.id, name);
  }
  return names;
});

const cancelling = ref<string[]>([]);
const cancelTimers = new Map<string, ReturnType<typeof setTimeout>>();

function stateLabel(item: WorkItem): string {
  if (item.state === "blocked") return labels.value.blocked;
  if (item.state === "running") return labels.value.running;
  return labels.value.queued;
}

function memberLabel(item: WorkItem): string | undefined {
  return item.memberId ? memberNames.value.get(item.memberId) : undefined;
}

function previewFor(item: WorkItem): string {
  return previews.value.get(item.turnId) ?? labels.value.fallback;
}

function isCancelling(id: string): boolean {
  return cancelling.value.includes(id);
}

function cancelItem(id: string): void {
  if (isCancelling(id)) return;
  cancelling.value = [...cancelling.value, id];
  emit("cancel", id);
  const timer = setTimeout(() => {
    cancelling.value = cancelling.value.filter((entry) => entry !== id);
    cancelTimers.delete(id);
  }, 1200);
  cancelTimers.set(id, timer);
}

onBeforeUnmount(() => {
  for (const timer of cancelTimers.values()) clearTimeout(timer);
  cancelTimers.clear();
});
</script>

<template>
  <section v-if="pendingCount > 0" class="queue-strip" data-test="queue-strip" aria-live="polite">
    <header class="queue-strip-header">
      <Clock3 :size="13" aria-hidden="true" />
      <span data-test="queue-count">{{ labels.heading(pendingCount) }}</span>
    </header>
    <TransitionGroup tag="ul" name="queue" class="queue-strip-list">
      <li
        v-for="item in items"
        :key="item.id"
        class="queue-strip-item"
        :data-test="`queue-item-${item.id}`"
        :data-queue-state="item.state"
      >
        <span
          v-if="queuedOrder.get(item.id)"
          class="queue-order"
          data-test="queue-order"
          :title="labels.position(queuedOrder.get(item.id)!)"
        >#{{ queuedOrder.get(item.id) }}</span>
        <span class="queue-state" :data-state="item.state">{{ stateLabel(item) }}</span>
        <span class="queue-preview" :title="previewFor(item)">{{ previewFor(item) }}</span>
        <span v-if="memberLabel(item)" class="queue-member" :title="memberLabel(item)">
          {{ memberLabel(item) }}
        </span>
        <button
          v-if="item.state !== 'running'"
          type="button"
          class="queue-cancel"
          data-test="queue-cancel"
          :aria-label="labels.cancel"
          :title="labels.cancel"
          :aria-busy="isCancelling(item.id)"
          :disabled="isCancelling(item.id)"
          @click="cancelItem(item.id)"
        >
          <X :size="14" />
        </button>
      </li>
    </TransitionGroup>
  </section>
</template>

<style scoped>
.queue-strip {
  display: grid;
  gap: 0.375rem;
  min-width: 0;
  border: 1px solid var(--border);
  border-radius: 0.75rem;
  background: var(--surface-2);
  padding: 0.5rem 0.625rem;
}
.queue-strip-header {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.queue-strip-list {
  display: grid;
  gap: 0.25rem;
  margin: 0;
  padding: 0;
  list-style: none;
}
.queue-strip-item {
  display: grid;
  grid-template-columns: auto auto minmax(0, 1fr) auto auto;
  grid-template-areas: "order state preview member cancel";
  align-items: center;
  min-width: 0;
  gap: 0.5rem;
  border-radius: 0.5rem;
  background: var(--surface);
  padding: 0.25rem 0.375rem 0.25rem 0.5rem;
  font-size: 0.75rem;
}
.queue-order {
  grid-area: order;
  display: inline-grid;
  place-items: center;
  min-width: 1.375rem;
  height: 1.375rem;
  border: 1px solid var(--border);
  border-radius: 999px;
  color: var(--fg-muted);
  font-family: var(--font-mono);
  font-size: 0.5625rem;
  font-weight: 700;
}
.queue-state {
  grid-area: state;
  flex: 0 0 auto;
  justify-self: start;
  border-radius: 999px;
  background: var(--fill-strong);
  color: var(--fg-muted);
  padding: 0.0625rem 0.375rem;
  font-size: 0.625rem;
  font-weight: 700;
}
.queue-state[data-state="running"] {
  background: var(--accent-soft);
  color: var(--accent);
}
.queue-state[data-state="blocked"] {
  color: var(--warning);
}
.queue-preview {
  grid-area: preview;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fg);
}
.queue-member {
  grid-area: member;
  min-width: 0;
  max-width: 8rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fg-muted);
  font-family: var(--font-mono);
  font-size: 0.625rem;
}
.queue-cancel {
  grid-area: cancel;
  display: grid;
  place-items: center;
  width: 1.75rem;
  height: 1.75rem;
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}
.queue-cancel:hover:not(:disabled) {
  background: color-mix(in srgb, var(--danger) 12%, transparent);
  color: var(--danger);
}
.queue-cancel:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.queue-cancel:disabled {
  cursor: default;
  opacity: 0.55;
}
.queue-cancel[aria-busy="true"] {
  color: var(--danger);
}
.queue-enter-active,
.queue-leave-active {
  transition: opacity 130ms ease, transform 130ms ease;
}
.queue-enter-from,
.queue-leave-to {
  opacity: 0;
  transform: translateY(-0.25rem);
}
.queue-move {
  transition: transform 150ms ease;
}
@media (max-width: 640px) {
  .queue-strip {
    padding: 0.5rem;
  }
  .queue-strip-item {
    grid-template-columns: auto minmax(0, 1fr) auto;
    grid-template-areas:
      "order state cancel"
      "preview preview preview"
      "member member member";
    row-gap: 0.375rem;
    padding: 0.375rem 0.375rem 0.375rem 0.5rem;
  }
  .queue-preview {
    display: -webkit-box;
    overflow: hidden;
    overflow-wrap: anywhere;
    white-space: normal;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
  }
  .queue-member {
    max-width: 100%;
  }
  .queue-cancel {
    width: 2.75rem;
    height: 2.75rem;
  }
}
@media (prefers-reduced-motion: reduce) {
  .queue-enter-active,
  .queue-leave-active,
  .queue-move { transition: none; }
}
</style>
