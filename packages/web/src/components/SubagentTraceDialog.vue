<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { Bot, LoaderCircle, Network, X } from "lucide-vue-next";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, ThreadScope } from "../thread/store";
import {
  pluginApiUnavailable,
  traceSubagents,
  type DispatchedTraceSession,
  type TraceSubagent,
} from "../lib/topic-worktree-trace-api";
import PluginSlot from "../thread/PluginSlot.vue";
import SubagentStepCard from "./SubagentStepCard.vue";
import DispatchedSessionCard from "./DispatchedSessionCard.vue";
import { resolveThreadLocale, threadText, type ThreadLocale, type ThreadTextKey } from "../thread/text";

const props = defineProps<{
  open: boolean;
  store: ThreadEngine;
  scope: ThreadScope;
  thread?: Thread | null;
  turnId?: string | null;
  locale?: ThreadLocale | string;
}>();

const emit = defineEmits<{
  close: [];
  openScope: [scope: ThreadScope];
}>();

const t = (key: ThreadTextKey) => threadText(key, resolveThreadLocale(props.locale));
const subagents = ref<TraceSubagent[]>([]);
const sessions = ref<DispatchedTraceSession[]>([]);
const loading = ref(false);
const unavailable = ref(false);
const error = ref<string | null>(null);
let epoch = 0;

const ordered = computed(() => subagents.value
  .map((subagent, index) => ({ subagent, index }))
  .sort((left, right) => left.subagent.depth - right.subagent.depth || left.index - right.index)
  .map((entry) => entry.subagent));

async function load(): Promise<void> {
  const current = ++epoch;
  const account = props.store.accountEpoch();
  subagents.value = [];
  sessions.value = [];
  error.value = null;
  unavailable.value = false;
  loading.value = true;
  try {
    const result = await traceSubagents(props.store, props.scope, props.turnId ?? undefined);
    if (current !== epoch || account !== props.store.accountEpoch()) return;
    subagents.value = result.subagents;
    sessions.value = result.sessions;
  } catch (cause) {
    if (current !== epoch || account !== props.store.accountEpoch()) return;
    if (pluginApiUnavailable(cause)) unavailable.value = true;
    else error.value = cause instanceof Error ? cause.message : t("traceError");
  } finally {
    if (current === epoch) loading.value = false;
  }
}

function close(): void {
  emit("close");
}

watch(
  [() => props.open, () => props.scope.instanceId, () => props.scope.threadId, () => props.turnId, () => props.store.recentNamespace()],
  () => {
    if (!props.open) {
      epoch += 1;
      subagents.value = [];
      sessions.value = [];
      loading.value = false;
      unavailable.value = false;
      error.value = null;
      return;
    }
    void load();
  },
  { immediate: true },
);
</script>

<template>
  <div v-if="open" class="subagent-backdrop" data-test="subagent-trace-dialog" @click.self="close" @keydown.esc="close">
    <section class="subagent-dialog" role="dialog" aria-modal="true" :aria-label="t('traceSubagents')">
      <header class="subagent-dialog-head">
        <Network :size="16" aria-hidden="true" />
        <h2>{{ t("traceSubagents") }}</h2>
        <span v-if="turnId" class="subagent-turn">#{{ turnId.slice(0, 8) }}</span>
        <button type="button" class="subagent-close" data-test="subagent-trace-close" :aria-label="t('cancel')" @click="close"><X :size="16" /></button>
      </header>
      <div class="subagent-dialog-body">
        <p v-if="loading" class="subagent-note" data-test="subagent-loading"><LoaderCircle :size="13" class="spinning" /> {{ t("loading") }}</p>
        <p v-else-if="unavailable" class="subagent-note" data-test="subagent-unavailable">{{ t("traceUnavailable") }}</p>
        <p v-else-if="error" class="subagent-note is-danger" role="alert" data-test="subagent-error">{{ error }}</p>
        <PluginSlot
          v-else
          name="trace.subagents"
          :context="{ scope, thread: thread ?? undefined, turnId, subagents, sessions }"
          :context-key="`${turnId}:${subagents.length}:${sessions.length}`"
        >
          <section class="subagent-section" data-test="subagent-tree">
            <h3><Bot :size="12" /> {{ t("traceSubagents") }}</h3>
            <p v-if="!ordered.length" class="subagent-note" data-test="subagent-empty">{{ t("traceNoSubagents") }}</p>
            <div v-else class="subagent-list">
              <SubagentStepCard v-for="subagent in ordered" :key="subagent.toolCallId" :subagent="subagent" :locale="locale" />
            </div>
          </section>
          <section class="subagent-section" data-test="dispatched-sessions">
            <h3>{{ t("traceDispatched") }}</h3>
            <p v-if="!sessions.length" class="subagent-note" data-test="dispatched-empty">{{ t("traceNoSessions") }}</p>
            <div v-else class="subagent-list">
              <DispatchedSessionCard
                v-for="session in sessions"
                :key="session.threadId"
                :session="session"
                :instance-id="scope.instanceId"
                :locale="locale"
                @open="emit('openScope', $event)"
              />
            </div>
          </section>
        </PluginSlot>
      </div>
    </section>
  </div>
</template>

<style scoped>
.subagent-backdrop {
  position: fixed;
  inset: 0;
  z-index: 90;
  display: grid;
  place-items: center;
  padding: 1rem;
  background: color-mix(in srgb, var(--bg) 58%, transparent);
  backdrop-filter: blur(4px);
}
.subagent-dialog {
  display: flex;
  flex-direction: column;
  width: min(34rem, 100%);
  max-height: min(86vh, 52rem);
  border: 1px solid var(--border);
  border-radius: 0.875rem;
  background: var(--surface);
  box-shadow: 0 1.5rem 4rem color-mix(in srgb, var(--bg) 55%, transparent);
}
.subagent-dialog-head { display: flex; flex: none; align-items: center; gap: 0.5rem; padding: 0.75rem 1rem; border-bottom: 1px solid var(--border); }
.subagent-dialog-head h2 { margin: 0; font-size: 0.9375rem; }
.subagent-turn { color: var(--fg-muted); font-family: var(--font-mono); font-size: 0.6875rem; }
.subagent-close { display: grid; place-items: center; width: 1.75rem; height: 1.75rem; margin-left: auto; border: 0; border-radius: 0.5rem; background: transparent; color: var(--fg-muted); cursor: pointer; }
.subagent-close:hover { background: var(--fill-hover); color: var(--fg); }
.subagent-dialog-body { display: grid; gap: 0.875rem; min-height: 0; overflow: auto; padding: 0.75rem; }
.subagent-section { display: grid; gap: 0.375rem; }
.subagent-section h3 { display: flex; align-items: center; gap: 0.25rem; margin: 0; color: var(--fg-muted); font-size: 0.6875rem; letter-spacing: 0.04em; text-transform: uppercase; }
.subagent-list { display: grid; gap: 0.375rem; }
.subagent-note { display: flex; align-items: center; gap: 0.375rem; margin: 0; color: var(--fg-muted); font-size: 0.75rem; }
.subagent-note.is-danger { color: var(--danger); }
@media (max-width: 640px) {
  .subagent-backdrop { align-items: end; padding: 0; }
  .subagent-dialog { width: 100%; max-height: 88dvh; border-radius: 1rem 1rem 0 0; padding-bottom: env(safe-area-inset-bottom, 0); }
}
</style>
