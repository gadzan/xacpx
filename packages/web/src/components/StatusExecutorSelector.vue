<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { Check, SquareTerminal } from "lucide-vue-next";
import { useDropdown, useIsMobile } from "../lib/use-dropdown";
import MobileSheet from "./MobileSheet.vue";

export type StatusExecutorPreference = "instance" | "official";

interface StatusExecutorOption {
  id: StatusExecutorPreference;
  labelZh: string;
  labelEn: string;
  descZh: string;
  descEn: string;
}

const OPTIONS: readonly StatusExecutorOption[] = [
  {
    id: "instance",
    labelZh: "沿用实例当前实现",
    labelEn: "Use the instance's current implementation",
    descZh: "本会话不保存偏好；实例当前由谁执行 /status，本会话就用谁。",
    descEn: "Save no preference for this session; /status follows whoever runs it on this instance now.",
  },
  {
    id: "official",
    labelZh: "本会话使用官方 /status",
    labelEn: "Use the official /status in this session",
    descZh: "只在当前会话保存；切回沿用实例实现即可撤销，其他会话不变。",
    descEn: "Saved only for this session; choose the instance option again to undo it. Other sessions are unchanged.",
  },
];

const props = withDefaults(defineProps<{
  modelValue?: StatusExecutorPreference;
  disabled?: boolean;
  busy?: boolean;
  locale?: string;
}>(), {
  modelValue: "instance",
  disabled: false,
  busy: false,
});

const emit = defineEmits<{
  "update:modelValue": [value: StatusExecutorPreference];
}>();

const isMobile = useIsMobile();
const zh = computed(() => (props.locale ?? "en").toLowerCase().startsWith("zh"));
const dd = useDropdown();
const current = computed(() => OPTIONS.find((option) => option.id === props.modelValue) ?? OPTIONS[0]!);
const triggerLabel = computed(() => zh.value ? current.value.labelZh : current.value.labelEn);
const triggerTitle = computed(() => `${triggerLabel.value} — ${zh.value ? current.value.descZh : current.value.descEn}`);
const listAriaLabel = computed(() => zh.value ? "选择本会话的 /status 执行实现" : "Choose this session's /status executor");

function registerNav(): void {
  dd.setNav(OPTIONS.length, (index) => {
    const option = OPTIONS[index];
    if (option) selectValue(option.id);
  });
  dd.highlight = Math.max(0, OPTIONS.findIndex((option) => option.id === props.modelValue));
}

watch(() => dd.open, async (open) => {
  if (!open) return;
  registerNav();
  await nextTick();
  const selected = document.querySelector<HTMLButtonElement>('[data-test="status-executor-menu"] [role="option"][aria-selected="true"]');
  selected?.focus({ preventScroll: true });
});

watch(() => props.disabled, (disabled) => {
  if (disabled && dd.open) dd.closeMenu();
});

function onTriggerClick(): void {
  // Busy is not disabled: the trigger stays focusable so a selection in
  // flight never drops this pane's focus to <body>, but it must not
  // reopen the menu (the parent's busy guard also bars a second write).
  if (props.busy) return;
  dd.toggle();
}

function selectValue(value: StatusExecutorPreference): void {
  if (props.disabled || props.busy) return;
  dd.closeMenu();
  if (value !== props.modelValue) emit("update:modelValue", value);
  void nextTick(() => dd.trigger?.focus({ preventScroll: true }));
}
</script>

<template>
  <div class="status-selector">
    <button
      :ref="(el) => { dd.trigger = el as HTMLElement | null; }"
      type="button"
      class="status-trigger"
      :class="{ 'is-open': dd.open, 'is-busy': busy, 'is-official': current.id === 'official' }"
      data-test="status-executor-trigger"
      :data-status-executor="current.id"
      :disabled="disabled"
      :aria-busy="busy ? true : undefined"
      :aria-disabled="busy ? true : undefined"
      :aria-expanded="dd.open && !disabled"
      aria-haspopup="listbox"
      :aria-label="`${listAriaLabel}: ${triggerLabel}`"
      :title="triggerTitle"
      @click="onTriggerClick"
    >
      <SquareTerminal :size="16" aria-hidden="true" />
      <span class="status-trigger-label">/status</span>
    </button>

    <MobileSheet
      v-if="dd.open && isMobile"
      :title="listAriaLabel"
      test-id="status-executor-sheet"
      :locale="locale"
      @close="dd.closeMenu()"
    >
      <div role="listbox" class="status-list is-sheet" :aria-label="listAriaLabel">
        <button
          v-for="option in OPTIONS"
          :key="option.id"
          type="button"
          role="option"
          :data-test="`status-executor-option-${option.id}`"
          :data-status-executor="option.id"
          :aria-selected="current.id === option.id"
          :class="{ 'is-selected': current.id === option.id, 'is-highlighted': OPTIONS[dd.highlight]?.id === option.id }"
          class="status-option"
          @click="selectValue(option.id)"
        >
          <span class="status-option-copy">
            <span class="status-option-label">{{ zh ? option.labelZh : option.labelEn }}</span>
            <span class="status-option-desc">{{ zh ? option.descZh : option.descEn }}</span>
          </span>
          <Check v-if="current.id === option.id" :size="14" class="status-option-check" aria-hidden="true" />
        </button>
      </div>
    </MobileSheet>

    <div v-else-if="dd.open" data-dd-panel class="status-popover" data-test="status-executor-menu">
      <div role="listbox" class="status-list" :aria-label="listAriaLabel">
        <button
          v-for="option in OPTIONS"
          :key="option.id"
          type="button"
          role="option"
          :data-test="`status-executor-option-${option.id}`"
          :data-status-executor="option.id"
          :aria-selected="current.id === option.id"
          :class="{ 'is-selected': current.id === option.id, 'is-highlighted': OPTIONS[dd.highlight]?.id === option.id }"
          class="status-option"
          @click="selectValue(option.id)"
        >
          <span class="status-option-copy">
            <span class="status-option-label">{{ zh ? option.labelZh : option.labelEn }}</span>
            <span class="status-option-desc">{{ zh ? option.descZh : option.descEn }}</span>
          </span>
          <Check v-if="current.id === option.id" :size="14" class="status-option-check" aria-hidden="true" />
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.status-selector { position: relative; display: inline-flex; align-items: center; flex: none; }
.status-trigger { display: inline-flex; align-items: center; justify-content: center; gap: .25rem; padding: 0 .375rem; width: auto; min-width: 1.875rem; height: 1.875rem; flex: none; border: 1px solid transparent; border-radius: 999px; background: transparent; color: var(--fg-muted); cursor: pointer; transition: background-color var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), border-color var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)); }
.status-trigger:hover:not(:disabled):not([aria-disabled="true"]), .status-trigger.is-open { border-color: var(--hairline); background: var(--fill-hover); color: var(--fg); }
.status-trigger[aria-disabled="true"] { cursor: wait; }
.status-trigger:focus-visible { outline: 1px solid var(--hairline-strong); outline-offset: 2px; }
.status-trigger:disabled { opacity: .45; cursor: not-allowed; }
.status-trigger.is-busy { opacity: .7; }
.status-trigger.is-official { border-style: dashed; border-color: var(--hairline-strong); color: var(--fg); }
.status-trigger:active:not(:disabled):not([aria-disabled="true"]) { transform: scale(.97); }
.status-popover { position: absolute; bottom: calc(100% + .5rem); left: 0; z-index: 60; width: 18.75rem; max-width: calc(100vw - 1rem); max-height: min(26rem, calc(100dvh - 6rem)); overflow-y: auto; border: 1px solid var(--hairline); border-radius: 10px; background: rgb(var(--c-raised)); box-shadow: var(--shadow-pop); padding: .5rem; transform-origin: bottom left; animation: status-popover-pop var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)); }
.status-list { display: flex; flex-direction: column; gap: .125rem; }
.status-option { display: flex; width: 100%; align-items: center; gap: .75rem; border: 0; border-radius: .5rem; background: transparent; padding: .5rem .75rem; color: var(--fg); font: inherit; text-align: left; cursor: pointer; transition: background-color var(--dur-micro, 100ms) linear, transform var(--dur-micro, 100ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)); }
.status-option:hover, .status-option:focus-visible, .status-option.is-highlighted { background: var(--fill-hover); outline: none; }
.status-option.is-selected { background: var(--fill-strong); }
.status-trigger-label { font: inherit; font-size: .6875rem; font-weight: 600; line-height: 1; }
.status-option-copy { display: flex; min-width: 0; flex: 1 1 auto; flex-direction: column; gap: .1875rem; }
.status-option-label { font-size: .8125rem; font-weight: 500; line-height: 1.3; color: var(--fg); }
.status-option-desc { font-size: .75rem; font-weight: 400; line-height: 1.48; color: var(--fg-muted); white-space: normal; }
.status-option-check { flex: none; color: var(--fg-muted); }
.status-list.is-sheet .status-option { min-height: 3rem; padding: .625rem .75rem; }
@media (max-width: 1023px) { .status-trigger { min-width: 2rem; height: 2rem; } }
@media (pointer: coarse) { .status-trigger { min-width: 2.75rem; height: 2.75rem; } }
@keyframes status-popover-pop { from { transform: scale(var(--scale-pop-in, .97)); opacity: 0; } to { transform: scale(1); opacity: 1; } }
@media (prefers-reduced-motion: reduce) { .status-trigger, .status-option { transition: none; } .status-popover { animation: none; } .status-trigger:active:not(:disabled) { transform: none; } }
</style>
