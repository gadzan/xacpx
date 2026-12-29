<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { Check, ClipboardList, CodeXml, FolderOpen, Globe, Hand, LockOpen, Sparkles, Terminal, TriangleAlert } from "lucide-vue-next";
import { useIsMobile } from "../lib/use-dropdown";
import { modalLayers, pushModal } from "../lib/mobile-back";
import MobileSheet from "./MobileSheet.vue";
import {
  autoReviewInheritedLabel,
  fullAccessConfirmCopy,
  permissionGearDesc,
  permissionGearLabel,
  requiresFullAccessConfirmation,
} from "../thread/auto-review-copy";
import { resolveThreadLocale } from "../thread/text";

export type ThreadPermissionMode = "default" | "acceptEdits" | "plan" | "auto" | "bypassPermissions";

/** Any string id is accepted at the boundary; unknown ids render Hand + raw title. */
export type ThreadPermissionModeInput = ThreadPermissionMode | (string & {});

interface PermissionOption {
  id: ThreadPermissionMode;
  icon: typeof Hand;
}

const OPTIONS: readonly PermissionOption[] = [
  { id: "default", icon: Hand },
  { id: "acceptEdits", icon: CodeXml },
  { id: "plan", icon: ClipboardList },
  { id: "auto", icon: Sparkles },
  { id: "bypassPermissions", icon: LockOpen },
];

const FULL_ACCESS_ROW_ICONS = [FolderOpen, Terminal, Globe] as const;

const props = withDefaults(defineProps<{
  modelValue?: ThreadPermissionModeInput;
  disabled?: boolean;
  busy?: boolean;
  locale?: string;
  /** No explicit thread override is stored: the session follows the
   *  new-session default (`auto`, AUTO-002 §3.4 / D-U1). */
  inherited?: boolean;
  /** AUTO-021 F-5: optional async commit for the §3.6 Full-access dialog.
   *  When supplied, confirming awaits it: success closes the dialog,
   *  failure keeps it open with an in-dialog error row (gear unchanged,
   *  focus stays inside). Absent callers keep the legacy emit behavior. */
  onCommitMode?: (mode: ThreadPermissionMode) => Promise<void>;
}>(), {
  modelValue: "auto",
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

const threadLocale = computed(() => resolveThreadLocale(props.locale));

/** Unknown/future ids fall back to Hand; the raw id stays visible in the title. */
const current = computed(() =>
  OPTIONS.find((option) => option.id === props.modelValue) ?? ({ id: props.modelValue, icon: Hand } as PermissionOption),
);

/** Inherited state (AUTO-002 §3.4/D-U1): the dashed ring hangs on the
 *  new-session default `auto` only. An explicit pick — including hand-
 *  picking `default` — clears the ring and restores the tier's own copy. */
const isInheritedAuto = computed(() => props.inherited && current.value.id === "auto");

function labelOf(option: PermissionOption): string {
  if (props.inherited && option.id === "auto") return autoReviewInheritedLabel(threadLocale.value);
  return permissionGearLabel(threadLocale.value, option.id);
}

function descriptionOf(option: PermissionOption): string {
  return permissionGearDesc(threadLocale.value, option.id);
}

const triggerLabel = computed(() => (isInheritedAuto.value ? autoReviewInheritedLabel(threadLocale.value) : labelOf(current.value)));
const triggerTitle = computed(() => isInheritedAuto.value
  ? `${triggerLabel.value} — ${zh.value ? "本会话未单独设置，按新会话默认权限执行。" : "No override for this session; the new-session default applies."}`
  : `${triggerLabel.value} — ${descriptionOf(current.value)}`);
const listAriaLabel = computed(() => (zh.value ? "选择权限模式" : "Permission mode"));

// §3.6 Full-access confirmation state. Selecting `bypassPermissions` from
// any other gear parks the choice, opens the dialog (initial focus on
// Cancel, Enter never confirms from Cancel), and only emits on confirm.
const fullAccessPending = ref<ThreadPermissionMode | null>(null);
const fullAccessCopy = computed(() => fullAccessConfirmCopy(threadLocale.value));
const fullAccessCancelEl = ref<HTMLButtonElement | null>(null);
const fullAccessConfirmEl = ref<HTMLButtonElement | null>(null);
let releaseConfirmLayer: (() => void) | null = null;
/** AUTO-021 F-5/C-3: dialog close refocuses the trigger when it is a real
 *  focus target; on mobile-resting surfaces the trigger is display:none
 *  (focus() no-ops into BODY), so fall back to this pane's composer. */
function refocusAfterDialog(): void {
  const t = trigger.value;
  if (t && t.isConnected && t.offsetParent !== null) {
    t.focus({ preventScroll: true });
    return;
  }
  const pane = root.value?.closest<HTMLElement>(".thread-pane");
  const composer = pane?.querySelector<HTMLTextAreaElement>('[data-test="thread-composer-text"]');
  if (composer && !composer.disabled && composer.isConnected) composer.focus({ preventScroll: true });
  else t?.focus({ preventScroll: true });
}
const fullAccessSubmitting = ref(false);
const fullAccessError = ref<string | null>(null);
function closeFullAccessDialog(): void {
  if (!fullAccessPending.value || fullAccessSubmitting.value) return;
  fullAccessPending.value = null;
  fullAccessError.value = null;
  releaseConfirmLayer?.();
  releaseConfirmLayer = null;
  void nextTick(() => refocusAfterDialog());
}
async function confirmFullAccess(): Promise<void> {
  const next = fullAccessPending.value;
  if (!next || fullAccessSubmitting.value) return;
  // AUTO-021 F-5: with an async commit callback the dialog STAYS OPEN
  // while submitting; failure renders the in-dialog error row and keeps
  // focus inside (never BODY), gear unchanged unless the commit succeeded.
  if (props.onCommitMode) {
    fullAccessSubmitting.value = true;
    fullAccessError.value = null;
    try {
      await props.onCommitMode(next);
    } catch (error) {
      if (!fullAccessPending.value) return;
      fullAccessSubmitting.value = false;
      const detail = error instanceof Error ? error.message : String(error);
      fullAccessError.value = detail ? `${fullAccessCopy.value.switchFailed}（${detail}）` : fullAccessCopy.value.switchFailed;
      // Re-assert focus after the error row renders AND after `submitting`
      // re-enables the button (a disabled focused button drops to BODY).
      // Double tick: the re-enable flush and the error-row flush can land
      // in separate microtask rounds on mobile sheet stacks.
      void nextTick(() => nextTick(() => fullAccessConfirmEl.value?.focus({ preventScroll: true })));
      return;
    }
    fullAccessSubmitting.value = false;
    if (!fullAccessPending.value) return;
    fullAccessPending.value = null;
    fullAccessError.value = null;
    releaseConfirmLayer?.();
    releaseConfirmLayer = null;
    void nextTick(() => refocusAfterDialog());
    return;
  }
  fullAccessPending.value = null;
  releaseConfirmLayer?.();
  releaseConfirmLayer = null;
  if (next !== props.modelValue) emit("update:modelValue", next);
  void nextTick(() => refocusAfterDialog());
}
function onFullAccessKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    closeFullAccessDialog();
    return;
  }
  if (event.key !== "Tab") return;
  const buttons = [fullAccessCancelEl.value, fullAccessConfirmEl.value].filter(Boolean) as HTMLButtonElement[];
  if (!buttons.length) return;
  const active = document.activeElement as HTMLElement | null;
  const idx = buttons.indexOf(active as HTMLButtonElement);
  if (idx < 0 || (event.shiftKey && idx === 0) || (!event.shiftKey && idx === buttons.length - 1)) {
    event.preventDefault();
    buttons[(idx + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length]?.focus({ preventScroll: true });
  }
}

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

async function selectMode(mode: ThreadPermissionMode): Promise<void> {
  if (props.disabled || props.busy) return;
  // §3.6: entering Full access from any other gear requires confirmation.
  // The menu stays mounted underneath (mobile layer stack: dialog above
  // sheet); cancelling returns focus to the trigger with the gear unchanged.
  if (requiresFullAccessConfirmation(props.modelValue, mode)) {
    fullAccessPending.value = mode;
    releaseConfirmLayer = pushModal({ id: "composer-permission-full-access", close: closeFullAccessDialog });
    void nextTick(() => fullAccessCancelEl.value?.focus({ preventScroll: true }));
    return;
  }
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
  releaseConfirmLayer?.();
  releaseConfirmLayer = null;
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

    <!-- §3.6 Full-access confirmation: parked above the menu/sheet layer.
         Initial focus is Cancel; Enter on Cancel cancels (never confirms);
         Esc / scrim cancel and return focus to the trigger, gear unchanged. -->
    <Teleport to="body">
      <div v-if="fullAccessPending" class="permfa-scrim" data-test="permission-full-access-scrim" @click.self="closeFullAccessDialog">
        <div
          class="permfa-panel"
          role="alertdialog"
          aria-modal="true"
          data-test="permission-full-access-dialog"
          :aria-label="fullAccessCopy.title"
          @keydown="onFullAccessKeydown"
        >
          <h3 class="permfa-title">{{ fullAccessCopy.title }}</h3>
          <p class="permfa-desc">{{ fullAccessCopy.description }}</p>
          <ul class="permfa-rows">
            <li v-for="(row, index) in fullAccessCopy.rows" :key="index" class="permfa-row">
              <component :is="FULL_ACCESS_ROW_ICONS[index]" :size="16" class="permfa-row-icon" aria-hidden="true" />
              <span class="permfa-row-copy">
                <span class="permfa-row-title">{{ row.title }}</span>
                <span class="permfa-row-desc">{{ row.desc }}</span>
              </span>
            </li>
          </ul>
          <p class="permfa-footnote">{{ fullAccessCopy.footnote }}</p>
          <p v-if="fullAccessError" class="permfa-error" role="alert" data-test="permission-full-access-error">{{ fullAccessError }}</p>
          <div class="permfa-actions">
            <button ref="fullAccessCancelEl" type="button" class="permfa-cancel" data-test="permission-full-access-cancel" :aria-disabled="fullAccessSubmitting" @click="closeFullAccessDialog">{{ fullAccessCopy.cancelLabel }}</button>
            <button ref="fullAccessConfirmEl" type="button" class="permfa-confirm" data-test="permission-full-access-confirm" :aria-disabled="fullAccessSubmitting" @click="confirmFullAccess">
              <TriangleAlert :size="14" aria-hidden="true" />{{ fullAccessCopy.confirmLabel }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>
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
  border-radius: 10px;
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

.perm-option.is-selected {
  background: var(--fill-strong);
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

/* §3.6 Full-access confirmation: <=440px, outlined danger confirm (no red
   fill), focus ring always visible, buttons >=44px on coarse pointers. */
.permfa-scrim {
  position: fixed;
  inset: 0;
  z-index: 120;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 1rem;
  background: color-mix(in srgb, var(--fg) 12%, transparent);
}
.permfa-panel {
  width: min(27.5rem, calc(100vw - 2rem));
  max-height: calc(100dvh - 2rem);
  overflow-y: auto;
  border: 1px solid var(--hairline);
  border-radius: 0.75rem;
  background: rgb(var(--c-raised));
  box-shadow: var(--shadow-pop);
  padding: 1.25rem;
}
.permfa-title {
  margin: 0;
  font-size: 1rem;
  font-weight: 650;
  color: var(--fg);
}
.permfa-desc {
  margin: 0.5rem 0 0;
  font-size: 0.8125rem;
  line-height: 1.5;
  color: var(--fg-muted);
}
.permfa-rows {
  margin: 0.75rem 0 0;
  padding: 0;
  list-style: none;
}
.permfa-row {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  padding: 0.625rem 0;
  border-bottom: 1px solid var(--hairline);
}
.permfa-row:last-child { border-bottom: 0; }
.permfa-row-icon { flex: none; color: var(--fg-muted); }
.permfa-row-copy { display: flex; min-width: 0; flex-direction: column; gap: 0.125rem; }
.permfa-row-title { font-size: 0.8125rem; font-weight: 500; color: var(--fg); }
.permfa-row-desc { font-size: 0.75rem; line-height: 1.45; color: var(--fg-muted); }
.permfa-footnote {
  margin: 0.75rem 0 0;
  font-size: 0.75rem;
  line-height: 1.5;
  color: var(--fg-muted);
}
/* AUTO-021 F-5: in-dialog switch failure (role=alert), gear unchanged. */
.permfa-error {
  margin: 0.75rem 0 0;
  font-size: 0.8125rem;
  line-height: 1.5;
  color: var(--danger);
  overflow-wrap: anywhere;
}
.permfa-actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
  margin-top: 1rem;
}
.permfa-cancel,
.permfa-confirm {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  min-height: 2rem;
  border-radius: 0.5rem;
  padding: 0 0.875rem;
  font: inherit;
  font-size: 0.8125rem;
  cursor: pointer;
}
.permfa-cancel {
  border: 1px solid var(--hairline);
  background: rgb(var(--c-raised));
  color: var(--fg);
}
.permfa-confirm {
  border: 1px solid var(--danger);
  background: transparent;
  color: var(--danger);
}
.permfa-cancel:focus-visible,
.permfa-confirm:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.permfa-cancel:active:not(:disabled),
.permfa-confirm:active:not(:disabled) { transform: scale(0.97); }
/* Keep submitting buttons focusable (aria-disabled): removing focus from a
   disabled button would drop it to BODY, violating the dialog focus trap. */
.permfa-cancel[aria-disabled="true"],
.permfa-confirm[aria-disabled="true"] { opacity: 0.55; cursor: wait; }
@media (pointer: coarse) {
  .permfa-cancel,
  .permfa-confirm { min-height: 2.75rem; }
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
  .permfa-cancel:active,
  .permfa-confirm:active { transform: none; }
}
</style>
