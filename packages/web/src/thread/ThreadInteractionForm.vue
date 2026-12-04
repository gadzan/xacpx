<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type {
  Interaction,
  InteractionRequestDto,
  InteractionValueDto,
  JsonValue,
} from "@ganglion/xacpx-relay-protocol";
import ConversationInteractionForm from "../components/ConversationInteractionForm.vue";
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

const answers = ref<Record<string, InteractionValueDto>>({});
const submitting = ref(false);
const outcome = ref<"accepted" | "declined" | "cancelled" | "withdrawn" | "gone" | null>(null);
const errorCode = ref<string | null>(null);
const t = (key: ThreadTextKey) => threadText(key, resolveThreadLocale(props.locale));
const isPermission = computed(() => props.interaction.kind === "permission" || props.interaction.kind === "approval");
const permissionOutcomes = computed<Array<{ value: string; label: string }>>(() => [
  { value: "allow_once", label: t("permissionAllowOnce") },
  { value: "allow_always", label: t("permissionAllowAlways") },
  { value: "reject_once", label: t("permissionRejectOnce") },
  { value: "reject_always", label: t("permissionRejectAlways") },
  { value: "cancel", label: t("permissionCancel") },
]);

/**
 * Adapt the thread kernel's plain question to the existing web interaction
 * renderer. The renderer is the one surface that already enforces the ACP
 * answer rules (unanswered required fields, bounded text, one submit), so the
 * workbench feeds it a one-field elicitation rather than growing a second form
 * implementation. Permission and approval questions render the five canonical
 * ACP outcomes instead, so a decision is one click and always matches the
 * scheduler's accepted vocabulary.
 */
const request = ref<InteractionRequestDto>(buildRequest());

function buildRequest(): InteractionRequestDto {
  const interaction = props.interaction;
  const parsed = interaction.expiresAt ? Date.parse(interaction.expiresAt) : Number.NaN;
  return {
    requestId: interaction.id,
    kind: "elicitation",
    expiresAt: Number.isFinite(parsed) ? parsed : Date.now() + 24 * 60 * 60 * 1000,
    elicitation: {
      mode: "form",
      message: interaction.prompt,
      fields: [{
        kind: "text",
        key: "answer",
        title: "Answer",
        required: true,
        maxLength: 4_000,
      }],
      agent: { name: props.agentName },
    },
  };
}

watch(
  () => [props.interaction.id, props.interaction.prompt, props.agentName],
  () => {
    request.value = buildRequest();
    answers.value = {};
    submitting.value = false;
    outcome.value = null;
    errorCode.value = null;
  },
);

function answer(key: string, value: InteractionValueDto): void {
  answers.value = { ...answers.value, [key]: value };
}

function submit(): void {
  const value = answers.value.answer;
  if (typeof value !== "string" || value.length === 0 || submitting.value) return;
  submitting.value = true;
  errorCode.value = null;
  emit("submit", value);
}

function choosePermission(outcome: string): void {
  if (submitting.value) return;
  submitting.value = true;
  errorCode.value = null;
  emit("submit", outcome);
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
      <p class="thread-permission-prompt">{{ interaction.prompt || t('permissionRequired') }}</p>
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
      <p v-if="errorCode" class="thread-permission-error" role="alert">{{ errorCode }}</p>
      <p v-else-if="outcome" class="thread-permission-outcome">{{ outcome }}</p>
    </div>
    <ConversationInteractionForm
      v-else
      :request="request"
      :answers="answers"
      :submitting="submitting"
      :error-code="errorCode"
      :outcome="outcome"
      @answer="answer"
      @submit="submit"
      @decline="settle('declined')"
      @cancel="settle('cancelled')"
    />
  </div>
</template>

<style scoped>
.thread-interaction {
  border-top: 1px solid var(--border);
  padding: 0.75rem 1rem;
  background: color-mix(in srgb, var(--accent) 5%, var(--surface));
}
.thread-permission-prompt {
  margin: 0 0 0.625rem;
  font-size: 0.875rem;
  color: var(--fg);
}
.thread-permission-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.375rem;
}
.thread-permission-action {
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--surface);
  color: var(--fg);
  padding: 0.375rem 0.75rem;
  font: inherit;
  cursor: pointer;
}
.thread-permission-action.allow {
  border-color: color-mix(in srgb, var(--accent) 55%, var(--border));
  background: var(--accent);
  color: white;
}
.thread-permission-action:disabled {
  opacity: 0.6;
  cursor: default;
}
.thread-permission-error {
  margin: 0.5rem 0 0;
  color: var(--danger);
  font-size: 0.75rem;
}
.thread-permission-outcome {
  margin: 0.5rem 0 0;
  color: var(--fg-muted);
  font-size: 0.75rem;
}
</style>
