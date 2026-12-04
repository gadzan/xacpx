<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { Interaction, JsonValue } from "@ganglion/xacpx-relay-protocol";
import { resolveThreadLocale, threadText, type ThreadLocale, type ThreadTextKey } from "./text";

const props = defineProps<{
  interaction: Interaction;
  agentName: string;
  locale?: ThreadLocale | string;
}>();

const emit = defineEmits<{
  submit: [answer: string | Record<string, JsonValue>];
  decline: [];
  cancel: [];
}>();

const t = (key: ThreadTextKey) => threadText(key, resolveThreadLocale(props.locale));
const answer = ref("");
const submitting = ref(false);
const outcome = ref<"accepted" | "declined" | "cancelled" | "withdrawn" | "gone" | null>(null);
const errorCode = ref<string | null>(null);
const isPermission = computed(() => props.interaction.kind === "permission" || props.interaction.kind === "approval");
const permissionOutcomes = computed<Array<{ value: string; label: string }>>(() => [
  { value: "allow_once", label: t("permissionAllowOnce") },
  { value: "allow_always", label: t("permissionAllowAlways") },
  { value: "reject_once", label: t("permissionRejectOnce") },
  { value: "reject_always", label: t("permissionRejectAlways") },
  { value: "cancel", label: t("permissionCancel") },
]);

watch(
  () => [props.interaction.id, props.interaction.prompt] as const,
  () => {
    answer.value = "";
    submitting.value = false;
    outcome.value = null;
    errorCode.value = null;
  },
);

function submit(): void {
  const value = answer.value.trim();
  if (!value || submitting.value) return;
  submitting.value = true;
  errorCode.value = null;
  emit("submit", value);
}

function choosePermission(value: string): void {
  if (submitting.value) return;
  submitting.value = true;
  errorCode.value = null;
  emit("submit", value);
}

function settle(next: "declined" | "cancelled"): void {
  if (submitting.value) return;
  submitting.value = true;
  errorCode.value = null;
  if (next === "declined") emit("decline");
  else emit("cancel");
}

/** Called by the pane once the kernel confirms the decision. */
function finish(value: "accepted" | "declined" | "cancelled" | "gone"): void {
  submitting.value = false;
  outcome.value = value;
}

/** Called by the pane when the kernel rejects the answer. */
function fail(code: string): void {
  submitting.value = false;
  errorCode.value = code;
}

defineExpose({ finish, fail });
</script>

<template>
  <div class="thread-interaction" data-test="thread-interaction">
    <div v-if="isPermission" class="thread-permission" data-test="thread-permission">
      <p class="thread-interaction-prompt">{{ interaction.prompt || t('permissionRequired') }}</p>
      <div class="thread-permission-actions">
        <button
          v-for="option in permissionOutcomes"
          :key="option.value"
          type="button"
          class="thread-permission-action"
          :class="{ allow: option.value.startsWith('allow') }"
          :data-test="`thread-permission-${option.value}`"
          :disabled="submitting"
          @click="choosePermission(option.value)"
        >{{ option.label }}</button>
      </div>
      <p v-if="errorCode" class="thread-interaction-error" role="alert" data-test="thread-interaction-error">{{ errorCode }}</p>
      <p v-else-if="outcome" class="thread-interaction-outcome" data-test="thread-interaction-outcome">{{ outcome }}</p>
    </div>

    <form v-else class="thread-question" data-test="thread-question" @submit.prevent="submit">
      <p class="thread-interaction-prompt">{{ interaction.prompt }}</p>
      <p class="thread-agent">{{ agentName }}</p>
      <input
        v-model="answer"
        class="thread-interaction-input"
        data-test="thread-question-answer"
        :aria-label="t('answer')"
        :disabled="submitting || outcome !== null"
        maxlength="4000"
      />
      <p v-if="errorCode" class="thread-interaction-error" role="alert" data-test="thread-interaction-error">{{ errorCode }}</p>
      <p v-else-if="outcome" class="thread-interaction-outcome" data-test="thread-interaction-outcome">{{ outcome }}</p>
      <div class="thread-question-actions">
        <button type="button" class="thread-interaction-primary" data-test="thread-question-submit" :disabled="submitting || !answer.trim()" @click="submit">
          {{ t('submitAnswer') }}
        </button>
        <button type="button" class="thread-interaction-secondary" data-test="thread-question-decline" :disabled="submitting" @click="settle('declined')">
          {{ t('declineAction') }}
        </button>
        <button type="button" class="thread-interaction-secondary" data-test="thread-question-cancel" :disabled="submitting" @click="settle('cancelled')">
          {{ t('cancel') }}
        </button>
      </div>
    </form>
  </div>
</template>

<style scoped>
.thread-interaction {
  border-top: 1px solid var(--border);
  padding: 0.75rem 1rem;
  background: color-mix(in srgb, var(--accent) 5%, var(--surface));
}
.thread-interaction-prompt {
  margin: 0 0 0.5rem;
  font-size: 0.875rem;
  color: var(--fg);
}
.thread-agent {
  margin: 0 0 0.375rem;
  color: var(--fg-muted);
  font-size: 0.75rem;
}
.thread-interaction-input {
  width: 100%;
  min-width: 0;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--bg);
  color: var(--fg);
  padding: 0.5rem;
  font: inherit;
}
.thread-permission-actions,
.thread-question-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.375rem;
}
.thread-permission-action,
.thread-interaction-primary,
.thread-interaction-secondary {
  min-height: 2rem;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--surface);
  color: var(--fg);
  padding: 0 0.75rem;
  font: inherit;
  cursor: pointer;
}
.thread-permission-action.allow,
.thread-interaction-primary {
  border-color: color-mix(in srgb, var(--accent) 55%, var(--border));
  background: var(--accent);
  color: white;
}
.thread-permission-action:disabled,
.thread-interaction-primary:disabled,
.thread-interaction-secondary:disabled {
  opacity: 0.55;
  cursor: default;
}
.thread-question-actions {
  margin-top: 0.5rem;
}
.thread-interaction-error {
  margin: 0.5rem 0 0;
  color: var(--danger);
  font-size: 0.75rem;
}
.thread-interaction-outcome {
  margin: 0.5rem 0 0;
  color: var(--fg-muted);
  font-size: 0.75rem;
}
</style>
