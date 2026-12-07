<script setup lang="ts">
import { computed } from "vue";
import { Command, Hash, Sparkles, UserRound } from "lucide-vue-next";
import type { CompletionItem, CompletionItemKind } from "../lib/completion-registry";
import BotAvatar from "./BotAvatar.vue";

const props = withDefaults(defineProps<{
  open: boolean;
  items: readonly CompletionItem[];
  activeIndex: number;
  title?: string;
  testId?: string;
  optionIdPrefix?: string;
}>(), {
  title: "Completions",
  testId: "completion-menu",
  optionIdPrefix: "completion-option",
});

const emit = defineEmits<{
  select: [index: number];
  hover: [index: number];
}>();

const GROUP_LABELS: Record<CompletionItemKind, string> = {
  command: "Commands",
  skill: "Skills",
  member: "Members",
  custom: "Plugin suggestions",
};

const groups = computed(() => {
  const order: CompletionItemKind[] = ["command", "skill", "member", "custom"];
  const buckets = new Map<CompletionItemKind, Array<{ item: CompletionItem; index: number }>>();
  props.items.forEach((item, index) => {
    const kind = item.kind ?? "custom";
    const list = buckets.get(kind) ?? [];
    list.push({ item, index });
    buckets.set(kind, list);
  });
  return order
    .filter((kind) => buckets.has(kind))
    .map((kind) => ({ kind, label: GROUP_LABELS[kind], entries: buckets.get(kind)! }));
});

function iconFor(kind: CompletionItemKind | undefined) {
  if (kind === "member") return UserRound;
  if (kind === "skill") return Sparkles;
  if (kind === "custom") return Hash;
  return Command;
}

function secondary(item: CompletionItem): string {
  return [item.description, item.detail].filter(Boolean).join(" · ");
}
</script>

<template>
  <div
    v-if="open && items.length"
    :id="testId"
    :data-test="testId"
    class="completion-menu"
    role="listbox"
    :aria-label="title"
  >
    <div data-test="thread-command-menu">
      <section v-for="group in groups" :key="group.kind" class="completion-group">
        <p class="completion-group-label">{{ group.label }}</p>
        <button
        v-for="{ item, index } in group.entries"
        :id="`${optionIdPrefix}-${index}`"
        :key="`${item.id}-${index}`"
        type="button"
        role="option"
        class="completion-option"
        :class="{ 'is-active': index === activeIndex }"
        :aria-selected="index === activeIndex"
        :data-test="item.kind === 'command' || item.kind === 'skill' ? 'thread-command-item' : `${testId}-item`"
        :data-completion-kind="item.kind"
        @mouseenter="emit('hover', index)"
        @mousedown.prevent
        @click="emit('select', index)"
      >
        <BotAvatar
          v-if="item.member"
          :avatar="item.member.avatar"
          :driver="item.member.driver"
          :name="item.member.name ?? item.member.profileId ?? item.member.id"
          :size="20"
          static
        />
        <span v-else class="completion-icon" aria-hidden="true">
          <component :is="iconFor(item.kind)" :size="15" />
        </span>
        <span class="completion-label">{{ item.label }}</span>
        <span v-if="item.badge" class="completion-badge">{{ item.badge }}</span>
        <span v-if="item.member?.role" class="completion-role">{{ item.member.role }}</span>
        <span v-if="secondary(item)" class="completion-detail">{{ secondary(item) }}</span>
        </button>
      </section>
    </div>
  </div>
</template>

<style scoped>
.completion-menu {
  position: absolute;
  z-index: 30;
  left: 0;
  right: 0;
  bottom: calc(100% + 0.4rem);
  max-height: min(22rem, 52vh);
  overflow-y: auto;
  overscroll-behavior: contain;
  border: 1px solid var(--border);
  border-radius: 0.75rem;
  background: var(--surface);
  box-shadow: 0 12px 34px color-mix(in srgb, black 24%, transparent);
  padding: 0.25rem;
  animation: completion-in 110ms ease-out;
}
.completion-group + .completion-group {
  margin-top: 0.125rem;
  padding-top: 0.25rem;
  border-top: 1px solid var(--border);
}
.completion-group-label {
  margin: 0;
  padding: 0.25rem 0.5rem 0.125rem;
  color: var(--fg-muted);
  font-size: 0.625rem;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}
.completion-option {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  width: 100%;
  min-height: 2rem;
  border: 0;
  border-radius: 0.5rem;
  background: transparent;
  color: var(--fg);
  padding: 0.25rem 0.5rem;
  font: inherit;
  font-size: 0.8125rem;
  text-align: left;
  cursor: pointer;
}
.completion-option.is-active {
  background: var(--accent-soft);
}
.completion-icon {
  display: inline-grid;
  place-items: center;
  width: 1.25rem;
  height: 1.25rem;
  flex: 0 0 auto;
  color: var(--fg-muted);
}
.completion-option.is-active .completion-icon {
  color: var(--accent);
}
.completion-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
}
.completion-badge,
.completion-role {
  flex: 0 0 auto;
  border-radius: 999px;
  padding: 0.0625rem 0.375rem;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 0.625rem;
  font-weight: 700;
  letter-spacing: 0.02em;
}
.completion-role {
  background: var(--fill-strong);
  color: var(--fg-muted);
}
.completion-detail {
  min-width: 0;
  margin-left: auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fg-muted);
  font-size: 0.75rem;
}
@media (max-width: 600px) {
  .completion-menu {
    max-height: min(20rem, 46vh);
  }
  .completion-option {
    min-height: 2.75rem;
  }
  .completion-detail {
    max-width: 45%;
  }
}
@media (prefers-reduced-motion: reduce) {
  .completion-menu { animation: none; }
}
@keyframes completion-in {
  from { opacity: 0; transform: translateY(0.25rem); }
  to { opacity: 1; transform: translateY(0); }
}
</style>
