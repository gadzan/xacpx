<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { flowStatusTone, type FlowNodeLayout } from "../../team-flow-model";
import TeamTaskActions from "./TeamTaskActions.vue";

const props = withDefaults(defineProps<{
  node: FlowNodeLayout | null;
  siblings?: readonly FlowNodeLayout[];
  /** Offer the fused task controls (cancel / retry) for a live goal batch. */
  showActions?: boolean;
  busy?: "cancel" | "retry" | "";
  actionError?: string;
}>(), {
  siblings: () => [],
  showActions: false,
  busy: "",
  actionError: "",
});

const emit = defineEmits<{
  cancel: [];
  retry: [note: string];
}>();

const { t } = useI18n();

const tone = computed(() => flowStatusTone(props.node?.status));
const upstream = computed(() => {
  const node = props.node;
  if (!node) return [];
  return node.dependsOn
    .map((dep) => (props.siblings ?? []).find((entry) => entry.id === dep))
    .filter((entry): entry is FlowNodeLayout => Boolean(entry))
    .map((entry) => entry.title);
});

const KNOWN_STATUS = new Set([
  "planned", "queued", "pending", "running", "dispatching", "dispatched", "succeeded",
  "completed", "failed", "blocked", "cancelled", "idle",
]);

function statusLabel(status: string | undefined): string {
  if (!status) return "";
  const key = status.trim().toLowerCase();
  return KNOWN_STATUS.has(key) ? t(`team.status.${key}`) : status;
}
</script>

<template>
  <section v-if="node" class="team-flow-node-detail" data-test="team-flow-node-detail">
    <header class="team-flow-detail-head">
      <strong>{{ node.title }}</strong>
      <span class="team-status-badge" :class="`is-${tone}`">{{ statusLabel(node.status) }}</span>
    </header>
    <p class="team-flow-detail-role">
      <span>{{ t("team.role") }}</span>
      <strong data-test="team-flow-detail-role">{{ node.roleTitle }}</strong>
    </p>
    <p v-if="node.roleResponsibility" class="team-flow-detail-duty" data-test="team-flow-detail-responsibility">
      {{ node.roleResponsibility }}
    </p>
    <p class="team-flow-detail-upstream" data-test="team-flow-detail-upstream">
      <span>{{ t("team.dependsOn") }}:</span> {{ upstream.length ? upstream.join(", ") : t("team.noDependencies") }}
    </p>
    <p v-if="node.resultSummary" class="team-flow-detail-summary" data-test="team-flow-detail-summary">
      <span>{{ t("team.progressResult") }}:</span> {{ node.resultSummary }}
    </p>
    <p v-if="node.error" class="team-flow-detail-error" data-test="team-flow-detail-error">{{ node.error }}</p>
    <TeamTaskActions
      v-if="showActions"
      :status="node.status"
      :busy="busy"
      :error="actionError"
      @cancel="emit('cancel')"
      @retry="emit('retry', $event)"
    />
  </section>
</template>

<style scoped>
.team-flow-node-detail {
  display: grid;
  gap: 0.25rem;
  border: 1px solid var(--hairline);
  border-radius: 0.75rem;
  background: var(--raised);
  padding: 0.625rem;
  min-width: 0;
}
.team-flow-detail-head { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; min-width: 0; }
.team-flow-detail-head strong { min-width: 0; font-size: 0.8125rem; font-weight: 600; overflow-wrap: anywhere; }
.team-flow-detail-role { display: flex; flex-wrap: wrap; gap: 0.3125rem; align-items: baseline; }
.team-flow-detail-role, .team-flow-detail-duty, .team-flow-detail-upstream, .team-flow-detail-summary, .team-flow-detail-error {
  margin: 0;
  color: var(--fg-muted);
  font-size: 0.75rem;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.team-flow-detail-role strong { color: var(--fg); font-weight: 550; }
.team-flow-detail-error { color: var(--danger); }
.team-status-badge {
  flex: none;
  border-radius: 999px;
  padding: 0.0625rem 0.375rem;
  background: var(--fill-hover);
  color: var(--fg-muted);
  font-size: 0.5625rem;
  font-weight: 600;
  line-height: 1.4;
}
.team-status-badge.is-running { background: color-mix(in srgb, var(--accent) 12%, transparent); color: var(--accent); }
.team-status-badge.is-succeeded { background: color-mix(in srgb, var(--success, #2f855a) 12%, transparent); color: var(--success, #2f855a); }
.team-status-badge.is-failed, .team-status-badge.is-blocked {
  background: color-mix(in srgb, var(--danger) 10%, transparent);
  color: var(--danger);
}
</style>
