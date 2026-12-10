<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { Check, ClipboardList, CodeXml, Hand, LockOpen } from "lucide-vue-next";
import { useIsMobile } from "../lib/use-dropdown";
import { modalLayers, pushModal } from "../lib/mobile-back";
import MobileSheet from "./MobileSheet.vue";

export type ThreadPermissionMode = "default" | "acceptEdits" | "plan" | "bypassPermissions";

interface PermissionOption {
  id: ThreadPermissionMode;
  icon: typeof Hand;
  labelZh: string;
  labelEn: string;
  descZh: string;
  descEn: string;
}

const OPTIONS: readonly PermissionOption[] = [
  {
    id: "default",
    icon: Hand,
    labelZh: "默认权限",
    labelEn: "Default permissions",
    // What this tier actually means on a host whose default is approve-all: reads go
    // through on their own, writes and commands are the ones you sign off on. Never
    // promise a confirmation the host policy does not ask for.
    descZh: "读取自动放行；写文件与执行命令前由你确认。",
    descEn: "Reads go through automatically; you confirm writes and commands before they run.",
  },
  {
    id: "acceptEdits",
    icon: CodeXml,
    labelZh: "允许编辑",
    labelEn: "Accept edits",
    descZh: "Agent 直接修改文件；其他请求权限的操作由你确认。",
    descEn: "Agent edits files directly; ask you to confirm other permission requests.",
  },
  {
    id: "plan",
    icon: ClipboardList,
    labelZh: "计划模式",
    labelEn: "Plan mode",
    descZh: "Agent 只分析和制定计划，不修改文件。",
    descEn: "Agent analyzes and plans only, without modifying files.",
  },
  {
    id: "bypassPermissions",
    icon: LockOpen,
    labelZh: "完全访问",
    labelEn: "Full access",
    descZh: "Agent 请求的权限一律自动允许。",
    descEn: "Automatically allow all Agent permission requests.",
  },
];

const props = withDefaults(defineProps<{
  modelValue?: ThreadPermissionMode;
  disabled?: boolean;
  busy?: boolean;
  locale?: string;
  /** No explicit thread override is stored: the default option follows the host. */
  inherited?: boolean;
}>(), {
  modelValue: "default",
  disabled: false,
  busy: false,
  inherited: false,
});

const emit = defineEmits<{
  "update:modelValue": [mode: ThreadPermissionMode];
}>();

const isMobile = useIsMobile();
const zh = computed(() => (props.locale ?? "en").toLowerCase().startsWith("zh"));
const open = ref(false);
const root = ref<HTMLElement | null>(null);
const trigger = ref<HTMLButtonElement | null>(null);
const listEl = ref<HTMLElement | null>(null);

const current = computed(() =>
  OPTIONS.find((option) => option.id === props.modelValue) ?? OPTIONS[0]!,
);

/** When no thread override is stored the trigger only states the fact — this thread
 *  follows the machine policy — and makes no promise about what that policy asks for. */
const inheritedCopy = computed(() => zh.value
  ? { label: "默认权限（跟随本机策略）", description: "本会话未单独设置，按这台机器的策略执行。" }
  : { label: "Default permissions (follows this machine)", description: "No override for this session; the machine policy applies." });

/** The inherited marker stays on the label (it is a fact about this session), but the
 *  description is always the tier's own meaning — the menu must never describe the
 *  default tier in terms of "following the machine". */
function labelOf(option: PermissionOption): string {
  if (props.inherited && option.id === "default") return inheritedCopy.value.label;
  return zh.value ? option.labelZh : option.labelEn;
}

function descriptionOf(option: PermissionOption): string {
  return zh.value ? option.descZh : option.descEn;
}

/** Trigger wording: in the inherited state the control itself says "follows this
 *  machine" and states only that fact — no promise about what that policy asks for. */
const isInheritedDefault = computed(() => props.inherited && current.value.id === "default");
const triggerLabel = computed(() => (isInheritedDefault.value ? inheritedCopy.value.label : labelOf(current.value)));
const triggerTitle = computed(() => `${triggerLabel.value} — ${isInheritedDefault.value ? inheritedCopy.value.description : descriptionOf(current.value)}`);
const listAriaLabel = computed(() => (zh.value ? "选择权限模式" : "Permission mode"));

let releaseLayer: (() => void) | null = null;
const closeFromLayer = (): void => {
  closeMenu({ focusTrigger: true });
};

function isTopmostDesktop(): boolean {
  return open.value && !isMobile.value && modalLayers.value.at(-1)?.close === closeFromLayer;
}

function closeMenu(options: { focusTrigger?: boolean } = {}): void {
  if (!open.value) return;
  open.value = false;
  if (options.focusTrigger) {
    void nextTick(() => trigger.value?.focus({ preventScroll: true }));
  }
}

function toggleMenu(): void {
  if (props.disabled || props.busy) return;
  if (open.value) {
    closeMenu();
    return;
  }
  open.value = true;
}

function selectMode(mode: ThreadPermissionMode): void {
  if (props.disabled || props.busy) return;
  if (mode !== props.modelValue) emit("update:modelValue", mode);
  closeMenu({ focusTrigger: true });
}

function onListKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape") {
    if (!isTopmostDesktop()) return;
    event.preventDefault();
    event.stopPropagation();
    closeMenu({ focusTrigger: true });
    return;
  }
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  const container = listEl.value;
  if (!container) return;
  const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="option"]:not(:disabled)'));
  if (!buttons.length) return;
  event.preventDefault();
  const activeIdx = buttons.indexOf(document.activeElement as HTMLButtonElement);
  let nextIdx = 0;
  if (event.key === "Home") nextIdx = 0;
  else if (event.key === "End") nextIdx = buttons.length - 1;
  else if (event.key === "ArrowDown") nextIdx = activeIdx < 0 ? 0 : (activeIdx + 1) % buttons.length;
  else nextIdx = activeIdx < 0 ? buttons.length - 1 : (activeIdx - 1 + buttons.length) % buttons.length;
  buttons[nextIdx]?.focus({ preventScroll: true });
}

function onDocumentPointerDown(event: PointerEvent): void {
  if (!isTopmostDesktop()) return;
  const target = event.target;
  if (target instanceof Node && root.value?.contains(target)) return;
  closeMenu();
}

function onWindowKeydown(event: KeyboardEvent): void {
  if (event.key !== "Escape" || event.defaultPrevented || !isTopmostDesktop()) return;
  event.preventDefault();
  closeMenu({ focusTrigger: true });
}

watch([open, isMobile], async ([isOpen, mobile]) => {
  if (releaseLayer) {
    releaseLayer();
    releaseLayer = null;
  }
  if (isOpen && !mobile) {
    releaseLayer = pushModal({ id: "composer-permission-menu", close: closeFromLayer });
    await nextTick();
    const selected = listEl.value?.querySelector<HTMLButtonElement>('[role="option"][aria-selected="true"]');
    selected?.focus({ preventScroll: true });
  }
});

watch(() => props.disabled, (disabled) => {
  if (disabled) closeMenu();
});

onMounted(() => {
  document.addEventListener("pointerdown", onDocumentPointerDown, true);
  window.addEventListener("keydown", onWindowKeydown);
});

onBeforeUnmount(() => {
  if (releaseLayer) {
    releaseLayer();
    releaseLayer = null;
  }
  document.removeEventListener("pointerdown", onDocumentPointerDown, true);
  window.removeEventListener("keydown", onWindowKeydown);
});
</script>

<template>
  <div ref="root" class="perm-selector">
    <button
      ref="trigger"
      type="button"
      class="perm-trigger"
      :class="{ 'is-open': open, 'is-busy': busy, 'is-inherited': inherited }"
      data-test="composer-permission-trigger"
      :data-permission-mode="current.id"
      :data-inherited="inherited ? 'true' : undefined"
      :disabled="disabled || busy"
      :aria-expanded="open && !disabled && !busy"
      aria-haspopup="listbox"
      :aria-label="`${listAriaLabel}: ${triggerLabel}`"
      :title="triggerTitle"
      @click="toggleMenu"
    >
      <component :is="current.icon" :size="16" class="perm-trigger-icon" aria-hidden="true" />
    </button>

    <MobileSheet
      v-if="open && isMobile"
      :title="listAriaLabel"
      test-id="composer-permission-sheet"
      :locale="locale"
      @close="closeMenu()"
    >
      <div
        ref="listEl"
        role="listbox"
        class="perm-list is-sheet"
        :aria-label="listAriaLabel"
        @keydown="onListKeydown"
      >
        <button
          v-for="option in OPTIONS"
          :key="option.id"
          type="button"
          role="option"
          class="perm-option"
          data-test="permission-option"
          :data-permission-mode="option.id"
          :aria-selected="current.id === option.id"
          :class="{ 'is-selected': current.id === option.id }"
          @click="selectMode(option.id)"
        >
          <component :is="option.icon" :size="17" class="perm-option-icon" aria-hidden="true" />
          <span class="perm-option-copy">
            <span class="perm-option-label">{{ labelOf(option) }}</span>
            <span class="perm-option-desc">{{ descriptionOf(option) }}</span>
          </span>
          <Check v-if="current.id === option.id" :size="14" class="perm-option-check" aria-hidden="true" />
        </button>
      </div>
    </MobileSheet>

    <div
      v-else-if="open"
      class="perm-popover"
      data-test="composer-permission-menu"
    >
      <div
        ref="listEl"
        role="listbox"
        class="perm-list"
        :aria-label="listAriaLabel"
        @keydown="onListKeydown"
      >
        <button
          v-for="option in OPTIONS"
          :key="option.id"
          type="button"
          role="option"
          class="perm-option"
          data-test="permission-option"
          :data-permission-mode="option.id"
          :aria-selected="current.id === option.id"
          :class="{ 'is-selected': current.id === option.id }"
          @click="selectMode(option.id)"
        >
          <component :is="option.icon" :size="17" class="perm-option-icon" aria-hidden="true" />
          <span class="perm-option-copy">
            <span class="perm-option-label">{{ labelOf(option) }}</span>
            <span class="perm-option-desc">{{ descriptionOf(option) }}</span>
          </span>
          <Check v-if="current.id === option.id" :size="14" class="perm-option-check" aria-hidden="true" />
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.perm-selector {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex: none;
}

.perm-trigger {
  display: inline-grid;
  place-items: center;
  width: 1.875rem;
  height: 1.875rem;
  flex: none;
  border: 1px solid transparent;
  border-radius: 999px;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
  transition: background-color var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), border-color var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), color var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}

.perm-trigger:hover:not(:disabled),
.perm-trigger.is-open {
  border-color: var(--hairline);
  background: var(--fill-hover);
  color: var(--fg);
}

.perm-trigger:focus-visible {
  outline: 1px solid var(--hairline-strong);
  outline-offset: 2px;
}

.perm-trigger:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.perm-trigger.is-busy {
  opacity: 0.7;
}

/* "Follows this machine" must be legible without reading the tooltip: a dashed ring
   instead of the plain hairline an explicit session override gets. Quiet, but it
   separates inherited state from a tier this session actually chose. */
.perm-trigger.is-inherited {
  border-style: dashed;
  border-color: var(--hairline-strong);
  color: var(--fg);
}

.perm-trigger.is-inherited:hover:not(:disabled),
.perm-trigger.is-inherited.is-open {
  border-color: var(--fg-muted);
}

.perm-popover {
  position: absolute;
  bottom: calc(100% + 0.5rem);
  left: 0;
  z-index: 60;
  width: 18.75rem;
  max-width: calc(100vw - 1rem);
  max-height: min(26rem, calc(100dvh - 6rem));
  overflow-y: auto;
  border: 1px solid var(--hairline);
  border-radius: 0.75rem;
  background: rgb(var(--c-raised));
  box-shadow: var(--shadow-pop);
  padding: 0.5rem;
  transform-origin: bottom left;
  animation: perm-popover-pop var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}

.perm-list {
  display: flex;
  flex-direction: column;
  gap: 0.125rem;
}

.perm-option {
  display: flex;
  width: 100%;
  align-items: center;
  gap: 0.75rem;
  border: 0;
  border-radius: 0.5rem;
  background: transparent;
  padding: 0.5rem 0.75rem;
  color: var(--fg);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color var(--dur-micro, 100ms) linear, transform var(--dur-micro, 100ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}

.perm-trigger:active:not(:disabled) {
  transform: scale(0.97);
}

.perm-option:hover,
.perm-option:focus-visible {
  background: var(--fill-hover);
  outline: none;
}

.perm-option-icon {
  flex: none;
  color: var(--fg-muted);
}

.perm-option.is-selected .perm-option-icon {
  color: var(--fg);
}

.perm-option-copy {
  display: flex;
  min-width: 0;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 0.1875rem;
}

.perm-option-label {
  font-size: 0.8125rem;
  font-weight: 500;
  line-height: 1.3;
  color: var(--fg);
}

.perm-option-desc {
  font-size: 0.75rem;
  font-weight: 400;
  line-height: 1.48;
  color: var(--fg-muted);
  white-space: normal;
}

.perm-option-check {
  flex: none;
  color: var(--fg-muted);
}

.perm-list.is-sheet .perm-option {
  min-height: 3rem;
  padding: 0.625rem 0.75rem;
}

@media (max-width: 1023px) {
  .perm-trigger {
    width: 2rem;
    height: 2rem;
  }
}

@keyframes perm-popover-pop {
  from {
    transform: scale(0.96) translateY(-4px);
    opacity: 0;
  }
  to {
    transform: scale(1) translateY(0);
    opacity: 1;
  }
}

@media (prefers-reduced-motion: reduce) {
  .perm-trigger,
  .perm-option {
    transition: none;
  }
  .perm-popover {
    animation: none;
  }
  .perm-trigger:active:not(:disabled) {
    transform: none;
  }
}
</style>
