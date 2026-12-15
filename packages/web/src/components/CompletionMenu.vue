<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Command, Hash, LoaderCircle, SearchX, Sparkles, UserRound } from "lucide-vue-next";
import type { CompletionItem, CompletionItemKind } from "../lib/completion-registry";
import BotAvatar from "./BotAvatar.vue";

const props = withDefaults(defineProps<{
  open: boolean;
  items: readonly CompletionItem[];
  activeIndex: number;
  title?: string;
  testId?: string;
  optionIdPrefix?: string;
  loading?: boolean;
}>(), {
  title: "Completions",
  testId: "completion-menu",
  optionIdPrefix: "completion-option",
  loading: false,
});

const emit = defineEmits<{
  select: [index: number];
  hover: [index: number];
}>();

const { locale } = useI18n();
const zh = computed(() => locale.value.toLowerCase().startsWith("zh"));
const groupLabels = computed<Record<CompletionItemKind, string>>(() => (zh.value
  ? {
    command: "命令",
    skill: "技能",
    member: "成员",
    custom: "插件建议",
  }
  : {
    command: "Commands",
    skill: "Skills",
    member: "Members",
    custom: "Plugin suggestions",
  }));

const emptyCopy = computed(() => (zh.value
  ? { title: "没有匹配项", hint: "换个名称或命令试试。" }
  : { title: "No matches", hint: "Try another name or command." }));

const loadingCopy = computed(() => (zh.value ? "正在加载命令…" : "Loading commands…"));

const activeItem = computed(() => (
  props.activeIndex >= 0 && props.activeIndex < props.items.length
    ? props.items[props.activeIndex]
    : undefined
));
const activeDetail = computed(() => {
  const item = activeItem.value;
  if (!item || item.kind === "member") return "";
  return uniqueParts([item.description, item.detail]).join(" · ");
});
const showActiveDetail = computed(() => activeDetail.value.length > 56);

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
    .map((kind) => ({ kind, label: groupLabels.value[kind], entries: buckets.get(kind)! }));
});

const optionElements = ref<Array<HTMLElement | undefined>>([]);
const activeOptionId = computed(() => (
  props.items.length && props.activeIndex >= 0 && props.activeIndex < props.items.length
    ? `${props.optionIdPrefix}-${props.activeIndex}`
    : undefined
));

function setOptionRef(element: unknown, index: number): void {
  if (element instanceof HTMLElement) optionElements.value[index] = element;
  else delete optionElements.value[index];
}

const menuElement = ref<HTMLElement | null>(null);
const menuMaxHeight = ref<number | undefined>(undefined);

function updateMaxHeight(): void {
  const menu = menuElement.value;
  if (!menu) return;
  const viewport = window.visualViewport;
  const viewHeight = viewport?.height ?? window.innerHeight;
  const visibleTop = viewport?.offsetTop ?? 0;
  const composer = menu.closest(".thread-composer") ?? menu.parentElement;
  const composerTop = composer?.getBoundingClientRect().top ?? viewHeight;
  const available = Math.max(120, Math.floor(composerTop - visibleTop - 12));
  const cap = window.innerWidth <= 640
    ? Math.min(Math.floor(viewHeight * 0.46), 320)
    : Math.min(Math.floor(viewHeight * 0.52), 352);
  menuMaxHeight.value = Math.min(available, cap);
}

function bindViewportListeners(): void {
  window.addEventListener("resize", updateMaxHeight);
  window.visualViewport?.addEventListener("resize", updateMaxHeight);
  window.visualViewport?.addEventListener("scroll", updateMaxHeight);
}

function unbindViewportListeners(): void {
  window.removeEventListener("resize", updateMaxHeight);
  window.visualViewport?.removeEventListener("resize", updateMaxHeight);
  window.visualViewport?.removeEventListener("scroll", updateMaxHeight);
}

watch(
  [() => props.open, () => props.activeIndex, () => props.items],
  async ([open, index]) => {
    if (!open) {
      optionElements.value = [];
      menuMaxHeight.value = undefined;
      unbindViewportListeners();
      return;
    }
    await nextTick();
    if (!props.open) return;
    updateMaxHeight();
    bindViewportListeners();
    const element = optionElements.value[index];
    if (element && typeof element.scrollIntoView === "function") {
      element.scrollIntoView({ block: "nearest" });
    }
  },
  { flush: "post" },
);

onBeforeUnmount(unbindViewportListeners);

function iconFor(kind: CompletionItemKind | undefined) {
  if (kind === "member") return UserRound;
  if (kind === "skill") return Sparkles;
  if (kind === "custom") return Hash;
  return Command;
}

function uniqueParts(parts: Array<string | undefined>): string[] {
  return parts.filter((part, index, all) => Boolean(part) && all.indexOf(part) === index) as string[];
}

function secondary(item: CompletionItem): string {
  if (item.member) return item.member.profileId ?? item.detail ?? "";
  return uniqueParts([item.description, item.detail]).join(" · ");
}

function fullTitle(item: CompletionItem): string {
  return uniqueParts([item.label, item.member?.role, item.badge, secondary(item)]).join(" · ");
}
</script>

<template>
  <div
    v-if="open"
    :id="testId"
    ref="menuElement"
    :data-test="testId"
    class="completion-menu"
    role="listbox"
    :aria-label="title"
    :aria-activedescendant="activeOptionId"
    :aria-busy="loading || undefined"
    :style="menuMaxHeight ? { maxHeight: `${menuMaxHeight}px` } : undefined"
  >
    <div data-test="thread-command-menu">
      <section
        v-for="group in groups"
        :id="`${testId}-group-${group.kind}`"
        :key="group.kind"
        class="completion-group"
        role="group"
        :aria-label="group.label"
      >
        <p class="completion-group-label" aria-hidden="true">{{ group.label }}</p>
        <button
          v-for="{ item, index } in group.entries"
          :id="`${optionIdPrefix}-${index}`"
          :key="`${item.id}-${index}`"
          :ref="(element) => setOptionRef(element, index)"
          type="button"
          role="option"
          class="completion-option"
          :class="{ 'is-active': index === activeIndex, 'has-source-badge': item.kind === 'command' || item.kind === 'skill' }"
          :aria-selected="index === activeIndex"
          :aria-label="fullTitle(item)"
          :title="fullTitle(item)"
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
          <span class="completion-copy">
            <span class="completion-main">
              <span class="completion-label" :title="item.label">{{ item.label }}</span>
              <span v-if="item.badge" class="completion-badge">{{ item.badge }}</span>
              <span v-if="item.member?.role" class="completion-role" :title="item.member.role">{{ item.member.role }}</span>
            </span>
            <span v-if="secondary(item)" class="completion-detail" :title="secondary(item)">
              {{ secondary(item) }}
            </span>
          </span>
        </button>
      </section>
      <div
        v-if="loading && !items.length"
        class="completion-loading"
        role="status"
        data-test="completion-menu-loading"
      >
        <LoaderCircle :size="16" class="completion-spinner" aria-hidden="true" />
        <span>{{ loadingCopy }}</span>
      </div>
      <div
        v-if="loading && items.length"
        class="completion-loading is-inline"
        role="status"
        data-test="completion-menu-refreshing"
      >
        <LoaderCircle :size="13" class="completion-spinner" aria-hidden="true" />
        <span>{{ loadingCopy }}</span>
      </div>
      <div
        v-if="!items.length && !loading"
        class="completion-empty"
        role="status"
        :data-test="`${testId}-empty`"
      >
        <SearchX :size="18" aria-hidden="true" />
        <span class="completion-empty-copy">
          <strong>{{ emptyCopy.title }}</strong>
          <span>{{ emptyCopy.hint }}</span>
        </span>
      </div>
      <div
        v-if="showActiveDetail && activeDetail"
        class="completion-active-detail"
        data-test="completion-active-detail"
        aria-hidden="true"
      >
        <span class="completion-active-detail-label">{{ activeItem?.label }}</span>
        <span class="completion-active-detail-copy">{{ activeDetail }}</span>
      </div>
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
  max-width: 100%;
  max-height: min(22rem, 52vh);
  max-height: min(22rem, 52dvh);
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
  -webkit-overflow-scrolling: touch;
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
  min-width: 0;
  min-height: 2.375rem;
  border: 0;
  border-radius: 0.5rem;
  background: transparent;
  color: var(--fg);
  padding: 0.3125rem 0.5rem;
  font: inherit;
  font-size: 0.8125rem;
  text-align: left;
  cursor: pointer;
  touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
}
.completion-option.is-active {
  background: var(--accent-soft);
}
.completion-option:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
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
.completion-copy {
  display: grid;
  min-width: 0;
  flex: 1 1 auto;
  gap: 0.0625rem;
}
.completion-main {
  display: flex;
  align-items: center;
  min-width: 0;
  gap: 0.375rem;
}
.completion-label {
  min-width: 0;
  flex: 0 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
}
.completion-option.has-source-badge .completion-main {
  flex-wrap: wrap;
}
.completion-badge,
.completion-role {
  flex: 0 0 auto;
  border-radius: 999px;
  padding: 0.0625rem 0.375rem;
  font-size: 0.625rem;
  font-weight: 700;
  letter-spacing: 0.02em;
}
.completion-badge {
  /* A long source id wraps in place instead of truncating: the distinguishing
     tail stays visible without hover. Short badges (Skill,
     plugin-scheduler, …) still sit inline as before. */
  flex: 0 1 auto;
  min-width: 0;
  max-width: 100%;
  white-space: normal;
  overflow-wrap: anywhere;
  background: var(--accent-soft);
  color: var(--accent);
}
.completion-role {
  max-width: 6rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  background: var(--fill-strong);
  color: var(--fg-muted);
}
.completion-detail {
  display: -webkit-box;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  overflow-wrap: anywhere;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  line-height: 1.3;
}
.completion-loading {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.625rem 0.5rem;
  color: var(--fg-muted);
  font-size: 0.75rem;
}
.completion-loading.is-inline {
  margin-top: 0.125rem;
  border-top: 1px solid var(--border);
  padding: 0.375rem 0.5rem;
  font-size: 0.6875rem;
}
.completion-spinner {
  flex: 0 0 auto;
  animation: completion-spin 900ms linear infinite;
}
.completion-active-detail {
  display: grid;
  gap: 0.125rem;
  margin-top: 0.25rem;
  border-top: 1px solid var(--border);
  background: var(--surface);
  padding: 0.5rem 0.625rem;
  border-radius: 0 0 0.5rem 0.5rem;
}
.completion-active-detail-label {
  color: var(--fg-muted);
  font-size: 0.625rem;
  font-weight: 700;
  letter-spacing: 0.02em;
  overflow-wrap: anywhere;
}
.completion-active-detail-copy {
  color: var(--fg);
  font-size: 0.75rem;
  line-height: 1.4;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.completion-empty {
  display: flex;
  align-items: flex-start;
  gap: 0.5rem;
  padding: 0.625rem 0.5rem 0.5rem;
  color: var(--fg-muted);
}
.completion-empty > svg {
  flex: 0 0 auto;
  margin-top: 0.0625rem;
}
.completion-empty-copy {
  display: grid;
  min-width: 0;
  gap: 0.0625rem;
}
.completion-empty-copy strong {
  color: var(--fg);
  font-size: 0.75rem;
  font-weight: 650;
}
.completion-empty-copy span {
  font-size: 0.6875rem;
  line-height: 1.35;
}
@media (max-width: 640px) {
  .completion-menu {
    max-height: min(20rem, 46vh);
    max-height: min(20rem, 46dvh);
    padding-bottom: max(0.25rem, env(safe-area-inset-bottom));
  }
  .completion-option {
    min-height: 2.75rem;
    padding-top: 0.4375rem;
    padding-bottom: 0.4375rem;
  }
  .completion-detail {
    max-width: 100%;
  }
  .completion-group-label {
    padding-top: 0.3125rem;
  }
  .completion-active-detail {
    padding: 0.5625rem 0.625rem;
  }
}
@media (max-width: 360px) {
  .completion-option {
    gap: 0.375rem;
    padding-left: 0.375rem;
    padding-right: 0.375rem;
  }
  .completion-menu {
    border-radius: 0.625rem;
  }
}
@media (prefers-reduced-motion: reduce) {
  .completion-menu { animation: none; }
  .completion-spinner { animation: none; }
}
@keyframes completion-spin {
  to { transform: rotate(360deg); }
}
@keyframes completion-in {
  from { opacity: 0; transform: translateY(0.25rem); }
  to { opacity: 1; transform: translateY(0); }
}
</style>
