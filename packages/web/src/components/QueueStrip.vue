<script setup lang="ts">
import { computed } from "vue";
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
    fallback: "排队消息",
  }
  : {
    heading: (count: number) => `${count} queued ${count === 1 ? "message" : "messages"}`,
    queued: "Queued",
    blocked: "Blocked",
    running: "Running",
    cancel: "Cancel queued message",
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
        map.set(item.turnId, text.trim().replace(/\s+/g, " ").slice(0, 120));
        break;
      }
    }
  }
  return map;
});

function stateLabel(item: WorkItem): string {
  if (item.state === "blocked") return labels.value.blocked;
  if (item.state === "running") return labels.value.running;
  return labels.value.queued;
}

const pendingCount = computed(() => props.items.filter((item) => item.state !== "running").length);
const memberNames = computed(() => {
  const names = new Map<string, string>();
  for (const member of props.members) {
    const name = member.name?.trim();
    if (name) names.set(member.id, name);
  }
  return names;
});

function memberLabel(item: WorkItem): string | undefined {
  return item.memberId ? memberNames.value.get(item.memberId) : undefined;
}
</script>

<template>
  <section v-if="pendingCount > 0" class="queue-strip" data-test="queue-strip" aria-live="polite">
    <header class="queue-strip-header">
      <Clock3 :size="13" aria-hidden="true" />
      <span>{{ labels.heading(pendingCount) }}</span>
    </header>
    <TransitionGroup tag="ul" name="queue" class="queue-strip-list">
      <li
        v-for="item in items"
        :key="item.id"
        class="queue-strip-item"
        :data-test="`queue-item-${item.id}`"
        :data-queue-state="item.state"
      >
        <span class="queue-state" :data-state="item.state">{{ stateLabel(item) }}</span>
        <span class="queue-preview">{{ previews.get(item.turnId) ?? labels.fallback }}</span>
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
          @click="emit('cancel', item.id)"
        >
          <X :size="13" />
        </button>
      </li>
    </TransitionGroup>
  </section>
</template>

<style scoped>
.queue-strip {
  display: grid;
  gap: 0.375rem;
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
  display: flex;
  align-items: center;
  min-width: 0;
  gap: 0.5rem;
  border-radius: 0.5rem;
  background: var(--surface);
  padding: 0.25rem 0.375rem 0.25rem 0.5rem;
  font-size: 0.75rem;
}
.queue-state {
  flex: 0 0 auto;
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
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fg);
}
.queue-member {
  flex: 0 0 auto;
  max-width: 8rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fg-muted);
  font-family: var(--font-mono);
  font-size: 0.625rem;
}
.queue-cancel {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: 1.5rem;
  height: 1.5rem;
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}
.queue-cancel:hover {
  background: color-mix(in srgb, var(--danger) 12%, transparent);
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
@media (prefers-reduced-motion: reduce) {
  .queue-enter-active,
  .queue-leave-active,
  .queue-move { transition: none; }
}
</style>
