<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { taskCanCancel, taskCanRetry } from "../../team-model";

const props = withDefaults(defineProps<{
  /** Current execution status of the task (progress or planned fallback). */
  status?: string;
  /** The action currently in flight for this task, if any. */
  busy?: "cancel" | "retry" | "";
  /** Failure message for the last action on this task (already localized). */
  error?: string;
}>(), {
  status: "",
  busy: "",
  error: "",
});

const emit = defineEmits<{
  cancel: [];
  retry: [note: string];
}>();

const { t } = useI18n();
const noteOpen = ref(false);
const note = ref("");
const showCancel = computed(() => taskCanCancel(props.status));
const showRetry = computed(() => taskCanRetry(props.status));

function openRetry(): void {
  if (props.busy) return;
  noteOpen.value = true;
}

function closeRetry(): void {
  if (props.busy) return;
  noteOpen.value = false;
  note.value = "";
}

function confirmRetry(): void {
  if (props.busy) return;
  const next = note.value.trim();
  // The request is on its way; the row shows the outcome, so the form steps aside.
  noteOpen.value = false;
  note.value = "";
  emit("retry", next);
}

// A status change means the action landed or the task moved on; drop the form.
watch(() => props.status, () => {
  noteOpen.value = false;
  note.value = "";
});
</script>

<template>
  <div v-if="showCancel || showRetry" class="team-task-actions" data-test="team-task-actions">
    <button
      v-if="showCancel"
      type="button"
      class="team-task-action is-danger"
      data-test="team-task-cancel"
      :disabled="Boolean(busy)"
      @click="emit('cancel')"
    >{{ busy === "cancel" ? t("team.task.cancelling") : t("team.task.cancel") }}</button>
    <template v-if="showRetry">
      <button
        v-if="!noteOpen"
        type="button"
        class="team-task-action"
        data-test="team-task-retry"
        :disabled="Boolean(busy)"
        @click="openRetry"
      >{{ busy === "retry" ? t("team.task.retrying") : t("team.task.retry") }}</button>
      <form v-else class="team-task-retry-form" data-test="team-task-retry-form" @submit.prevent="confirmRetry">
        <input
          v-model="note"
          type="text"
          class="team-task-retry-note"
          data-test="team-task-retry-note"
          :placeholder="t('team.task.retryNotePlaceholder')"
          :aria-label="t('team.task.retryNotePlaceholder')"
          :disabled="Boolean(busy)"
          maxlength="500"
        >
        <div class="team-task-retry-form-actions">
          <button type="button" class="team-inline-action" data-test="team-task-retry-dismiss" :disabled="Boolean(busy)" @click="closeRetry">
            {{ t("team.flow.cancel") }}
          </button>
          <button type="submit" class="team-task-action is-primary" data-test="team-task-retry-confirm" :disabled="Boolean(busy)">
            {{ busy === "retry" ? t("team.task.retrying") : t("team.task.retryConfirm") }}
          </button>
        </div>
      </form>
    </template>
    <p v-if="error" class="team-task-action-error" data-test="team-task-action-error" role="alert">{{ error }}</p>
  </div>
</template>

<style scoped>
.team-task-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 0.375rem; margin-top: 0.375rem; min-width: 0; }
.team-task-action {
  flex: none;
  border: 1px solid var(--hairline);
  border-radius: 999px;
  background: transparent;
  color: var(--fg);
  padding: 0.1875rem 0.5rem;
  font: inherit;
  font-size: 0.6875rem;
  font-weight: 550;
  cursor: pointer;
  transition: background-color var(--dur-fast, 140ms) ease, opacity var(--dur-fast, 140ms) ease;
}
.team-task-action:hover { background: var(--fill-hover); }
.team-task-action.is-danger { color: var(--danger); }
.team-task-action.is-primary { border-color: transparent; background: var(--accent); color: var(--on-accent); }
.team-task-action:disabled { opacity: 0.5; cursor: default; }
.team-task-action:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.team-inline-action {
  flex: none;
  border: 0;
  background: transparent;
  color: inherit;
  padding: 0.1875rem 0.25rem;
  font: inherit;
  font-size: 0.6875rem;
  text-decoration: underline;
  cursor: pointer;
}
.team-inline-action:disabled { opacity: 0.5; cursor: default; }
.team-task-retry-form {
  display: flex;
  flex: 1 1 12rem;
  flex-wrap: wrap;
  gap: 0.375rem;
  min-width: 0;
}
.team-task-retry-note {
  min-width: 0;
  flex: 1 1 7rem;
  border: 1px solid var(--hairline);
  border-radius: 0.5rem;
  background: var(--surface);
  padding: 0.3125rem 0.5rem;
  color: var(--fg);
  font: inherit;
  font-size: 0.75rem;
}
.team-task-retry-note:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.team-task-retry-form-actions { display: flex; align-items: center; gap: 0.25rem; }
.team-task-action-error {
  flex: 1 1 100%;
  margin: 0;
  color: var(--danger);
  font-size: 0.6875rem;
  line-height: 1.4;
}
@media (prefers-reduced-motion: reduce) {
  .team-task-action { transition: none; }
}
</style>
