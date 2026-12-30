<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useModalA11y } from "../../../lib/use-modal-a11y";

const props = withDefaults(defineProps<{
  memberName: string;
  locale?: string;
  busy?: boolean;
  error?: string;
}>(), {
  locale: "en",
  busy: false,
  error: "",
});

const emit = defineEmits<{
  cancel: [];
  keep: [];
  stop: [];
}>();

const { t: i18nT, locale: i18nLocale } = useI18n();
const localeCode = computed(() => (
  String(props.locale ?? i18nLocale.value ?? "en").toLowerCase().startsWith("zh") ? "zh-CN" : "en"
));
const tr = (key: string, params: Record<string, unknown> = {}): string =>
  i18nT(`teamMember.${key}`, params, { locale: localeCode.value });
const titleId = `team-detach-title-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
const dialogEl = ref<HTMLElement | null>(null);
const cancelRef = ref<HTMLButtonElement | null>(null);
const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

function cancel(): void {
  if (props.busy) return;
  emit("cancel");
}

function focusInsideDialog(): void {
  const dialog = dialogEl.value;
  if (!dialog) return;
  if (props.busy) {
    dialog.focus();
    return;
  }
  const cancelButton = cancelRef.value;
  if (cancelButton && !cancelButton.disabled) {
    cancelButton.focus();
    return;
  }
  (dialog.querySelector<HTMLElement>(FOCUSABLE) ?? dialog).focus();
}

function onDocumentKeydown(event: KeyboardEvent): void {
  if (event.key !== "Tab") return;
  const dialog = dialogEl.value;
  if (!dialog) return;
  if (props.busy) {
    event.preventDefault();
    dialog.focus();
    return;
  }
  const active = document.activeElement;
  if (active instanceof HTMLElement && active !== dialog && dialog.contains(active)) return;
  event.preventDefault();
  const focusables = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE));
  const target = event.shiftKey ? focusables[focusables.length - 1] : focusables[0];
  (target ?? dialog).focus();
}

watch(() => props.busy, (busy) => {
  const dialog = dialogEl.value;
  if (!dialog) return;
  const active = document.activeElement;
  if (busy) {
    if (active !== dialog) dialog.focus();
    return;
  }
  if (!(active instanceof HTMLElement) || !dialog.contains(active) || active === dialog) {
    focusInsideDialog();
  }
}, { flush: "post" });

onMounted(() => {
  document.addEventListener("keydown", onDocumentKeydown);
});

onBeforeUnmount(() => {
  document.removeEventListener("keydown", onDocumentKeydown);
});

useModalA11y(dialogEl, cancel, {
  initialFocus: () => (props.busy ? dialogEl.value : cancelRef.value),
  onEscape: () => {
    cancel();
    return true;
  },
});
</script>

<template>
  <Teleport to="body">
    <div class="team-detach-layer" data-test="team-member-detach-layer">
      <div class="team-detach-scrim" @click="cancel" />
      <div
        ref="dialogEl"
        class="team-detach-dialog thin-scroll"
        role="alertdialog"
        aria-modal="true"
        :aria-labelledby="titleId"
        data-test="team-member-detach-dialog"
        tabindex="-1"
      >
        <h2 :id="titleId" class="team-detach-title">{{ tr("detachConfirmTitle") }}</h2>
        <p class="team-detach-body">{{ tr("detachConfirmBody", { name: memberName }) }}</p>
        <p v-if="error" class="team-detach-error" role="alert" data-test="team-member-detach-error">{{ error }}</p>
        <div class="team-detach-actions">
          <button
            ref="cancelRef"
            type="button"
            class="team-detach-button is-cancel"
            data-test="team-member-detach-cancel"
            :disabled="busy"
            @click="cancel"
          >{{ tr("cancel") }}</button>
          <button
            type="button"
            class="team-detach-button is-safe"
            data-test="team-member-detach-keep"
            :disabled="busy"
            @click="emit('keep')"
          >{{ tr("detachKeep") }}</button>
          <button
            type="button"
            class="team-detach-button is-danger"
            data-test="team-member-detach-stop"
            :disabled="busy"
            @click="emit('stop')"
          >{{ tr("detachStop") }}</button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.team-detach-layer {
  position: fixed;
  inset: 0;
  z-index: 100;
  display: grid;
  place-items: center;
  padding: 1rem;
}
.team-detach-scrim {
  position: absolute;
  inset: 0;
  background: var(--scrim);
}
.team-detach-dialog {
  position: relative;
  display: grid;
  width: min(24rem, calc(100vw - 2rem));
  max-height: calc(100dvh - 2rem);
  overflow-y: auto;
  gap: 0.75rem;
  padding: 1.125rem;
  border: 1px solid var(--hairline);
  border-radius: var(--r-dialog);
  background: var(--raised);
  color: var(--fg);
  box-shadow: var(--shadow-press);
}
.team-detach-dialog:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.team-detach-title { margin: 0; font-size: 0.9375rem; font-weight: 650; line-height: 1.3; }
.team-detach-body { margin: 0; color: var(--fg-muted); font-size: 0.8125rem; line-height: 1.55; }
.team-detach-error {
  margin: 0;
  padding: 0.5rem 0.625rem;
  border: 1px solid var(--hairline);
  border-radius: var(--r-btn);
  background: var(--surface);
  color: rgb(var(--c-danger-text));
  font-size: 0.75rem;
  line-height: 1.45;
}
.team-detach-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 0.5rem;
  margin-top: 0.25rem;
}
.team-detach-button {
  min-height: 2rem;
  padding: 0.375rem 0.625rem;
  border: 1px solid var(--hairline);
  border-radius: var(--r-btn);
  background: transparent;
  color: var(--fg);
  font: inherit;
  font-size: 0.75rem;
  line-height: 1.3;
  cursor: pointer;
}
.team-detach-button:hover:not(:disabled) { background: var(--fill-hover); }
.team-detach-button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.team-detach-button:disabled { opacity: 0.5; cursor: default; }
.team-detach-button.is-cancel { border-color: transparent; color: var(--fg-muted); }
.team-detach-button.is-safe { background: var(--surface); }
.team-detach-button.is-danger {
  border-color: transparent;
  background: rgb(var(--c-danger));
  color: rgb(var(--c-on-danger));
  font-weight: 600;
}
.team-detach-button.is-danger:hover:not(:disabled) { background: color-mix(in srgb, rgb(var(--c-danger)) 88%, black); }
@media (max-width: 420px) {
  .team-detach-actions { flex-direction: column; align-items: stretch; }
  .team-detach-button { min-height: 44px; }
}
@media (pointer: coarse) {
  .team-detach-button { min-height: 44px; }
}
</style>
