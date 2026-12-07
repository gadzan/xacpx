<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { GitFork } from "lucide-vue-next";
import type { Thread, ThreadEvent } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, ThreadScope } from "../thread/store";
import { rememberForkOrigin } from "../lib/topic-nav";
import { resolveThreadLocale, threadText, type ThreadLocale, type ThreadTextKey } from "../thread/text";

export interface ForkBoundary {
  /** Timeline event id, forwarded as `threads.fork.atMessageId`. */
  eventId?: string;
  /** Run id, forwarded as `threads.fork.atRunId`. */
  runId?: string;
  seq?: number;
}

const props = defineProps<{
  open: boolean;
  store: ThreadEngine;
  scope: ThreadScope;
  thread?: Thread | null;
  events?: readonly ThreadEvent[];
  boundary?: ForkBoundary | null;
  locale?: ThreadLocale | string;
}>();

const emit = defineEmits<{
  close: [];
  created: [scope: ThreadScope];
}>();

const t = (key: ThreadTextKey) => threadText(key, resolveThreadLocale(props.locale));
const title = ref("");
const handoff = ref<"none" | "summary" | "full">("none");
const cutoff = ref("latest");
const creating = ref(false);
const error = ref<string | null>(null);
let submitEpoch = 0;

function eventText(event: ThreadEvent): string {
  const payload = event.payload;
  const value = payload && typeof payload === "object" && !Array.isArray(payload)
    ? (payload as Record<string, unknown>).text
    : undefined;
  return typeof value === "string" && value.trim() ? value.trim().replace(/\s+/g, " ").slice(0, 80) : event.kind;
}

const cutOptions = computed(() => {
  const options: Array<{ key: string; label: string; eventId?: string; runId?: string; seq?: number }> = [
    { key: "latest", label: t("forkLatest") },
  ];
  const seen = new Set<string>();
  for (const event of [...(props.events ?? [])].reverse()) {
    if (event.kind !== "message" || seen.has(event.id)) continue;
    seen.add(event.id);
    options.push({
      key: `event:${event.id}`,
      label: `#${event.seq} · ${eventText(event)}`,
      eventId: event.id,
      seq: event.seq,
    });
    if (options.length >= 30) break;
  }
  const boundary = props.boundary;
  if (boundary?.runId) {
    options.unshift({
      key: `run:${boundary.runId}`,
      label: boundary.seq === undefined ? t("forkFromHere") : `#${boundary.seq} · ${t("forkFromHere")}`,
      runId: boundary.runId,
      ...(boundary.seq === undefined ? {} : { seq: boundary.seq }),
    });
  } else if (boundary?.eventId && !seen.has(boundary.eventId)) {
    options.unshift({
      key: `event:${boundary.eventId}`,
      label: boundary.seq === undefined ? t("forkFromHere") : `#${boundary.seq} · ${t("forkFromHere")}`,
      eventId: boundary.eventId,
      ...(boundary.seq === undefined ? {} : { seq: boundary.seq }),
    });
  }
  return options;
});

function initialCutoff(): string {
  const boundary = props.boundary;
  if (boundary?.runId) return `run:${boundary.runId}`;
  if (boundary?.eventId && (props.events ?? []).some((event) => event.id === boundary.eventId)) {
    return `event:${boundary.eventId}`;
  }
  if (boundary?.eventId) return `event:${boundary.eventId}`;
  return "latest";
}

function reset(): void {
  submitEpoch += 1;
  title.value = props.thread?.title ? `${props.thread.title} fork` : t("forkTitle");
  handoff.value = "none";
  cutoff.value = initialCutoff();
  creating.value = false;
  error.value = null;
}

const canSubmit = computed(() => Boolean(title.value.trim() && props.thread && !creating.value));

function close(): void {
  if (creating.value) return;
  emit("close");
}

async function submit(): Promise<void> {
  if (!canSubmit.value || !props.thread) return;
  const selected = cutOptions.value.find((option) => option.key === cutoff.value);
  const epoch = ++submitEpoch;
  const account = props.store.accountEpoch();
  const snapshot = `${props.open ? "open" : "closed"}\u0000${props.scope.instanceId}\u0000${props.scope.threadId}`;
  creating.value = true;
  error.value = null;
  try {
    const forked = await props.store.forkThread(props.scope, {
      ...(selected?.eventId ? { atMessageId: selected.eventId } : {}),
      ...(selected?.runId ? { atRunId: selected.runId } : {}),
      ...(handoff.value === "none" ? {} : { handoffMode: handoff.value }),
    });
    if (epoch !== submitEpoch || account !== props.store.accountEpoch()) return;
    if (snapshot !== `${props.open ? "open" : "closed"}\u0000${props.scope.instanceId}\u0000${props.scope.threadId}`) return;
    const scope: ThreadScope = { instanceId: props.scope.instanceId, threadId: forked.id };
    const nextTitle = title.value.trim();
    if (nextTitle && nextTitle !== forked.title) {
      try {
        await props.store.updateThread(scope, { title: nextTitle });
      } catch {
        // The fork already exists; a cosmetic title failure must not strand it.
        if (epoch !== submitEpoch || account !== props.store.accountEpoch()) return;
        if (snapshot !== `${props.open ? "open" : "closed"}\u0000${props.scope.instanceId}\u0000${props.scope.threadId}`) return;
      }
    }
    if (epoch !== submitEpoch || account !== props.store.accountEpoch()) return;
    rememberForkOrigin(scope, {
      scope: props.scope,
      title: props.thread.title || props.thread.id,
      ...(selected?.seq === undefined ? {} : { throughSeq: selected.seq }),
    }, props.store.recentNamespace() ?? "");
    emit("created", scope);
    emit("close");
  } catch (cause) {
    if (epoch !== submitEpoch) return;
    error.value = cause instanceof Error ? cause.message : t("forkFailed");
  } finally {
    if (epoch === submitEpoch) creating.value = false;
  }
}

watch(() => props.open, (open) => { if (open) reset(); }, { immediate: true });
</script>

<template>
  <div v-if="open" class="fork-dialog-backdrop" data-test="fork-topic-dialog" @click.self="close" @keydown.esc="close">
    <section class="fork-dialog" role="dialog" aria-modal="true" :aria-label="t('forkTitle')">
      <header class="fork-dialog-header">
        <GitFork :size="17" aria-hidden="true" />
        <h2>{{ t("forkTitle") }}</h2>
      </header>
      <form class="fork-dialog-body" @submit.prevent="submit">
        <p class="fork-dialog-hint">{{ t("forkHint") }}</p>
        <label class="fork-field">
          <span>{{ t("title") }}</span>
          <input v-model="title" data-test="fork-topic-title" maxlength="500" :disabled="creating" />
        </label>
        <label class="fork-field">
          <span>{{ t("forkBoundary") }}</span>
          <select v-model="cutoff" data-test="fork-topic-boundary" :disabled="creating">
            <option v-for="option in cutOptions" :key="option.key" :value="option.key">{{ option.label }}</option>
          </select>
        </label>
        <label class="fork-field">
          <span>{{ t("forkHandoff") }}</span>
          <select v-model="handoff" data-test="fork-topic-handoff" :disabled="creating">
            <option value="none">{{ t("forkHandoffNone") }}</option>
            <option value="summary">{{ t("forkHandoffSummary") }}</option>
            <option value="full">{{ t("forkHandoffFull") }}</option>
          </select>
        </label>
        <p v-if="error" class="fork-dialog-error" role="alert" data-test="fork-topic-error">{{ error }}</p>
        <footer class="fork-dialog-actions">
          <button type="button" class="fork-secondary" data-test="fork-topic-cancel" :disabled="creating" @click="close">{{ t("cancel") }}</button>
          <button type="submit" class="fork-primary" data-test="fork-topic-submit" :disabled="!canSubmit">
            {{ creating ? t("creating") : t("forkAction") }}
          </button>
        </footer>
      </form>
    </section>
  </div>
</template>

<style scoped>
.fork-dialog-backdrop {
  position: fixed;
  inset: 0;
  z-index: 70;
  display: grid;
  place-items: center;
  padding: 1rem;
  background: color-mix(in srgb, var(--bg) 58%, transparent);
  backdrop-filter: blur(4px);
}
.fork-dialog {
  width: min(30rem, 100%);
  border: 1px solid var(--border);
  border-radius: 0.875rem;
  background: var(--surface);
  box-shadow: 0 1.5rem 4rem color-mix(in srgb, var(--bg) 55%, transparent);
}
.fork-dialog-header {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.875rem 1rem;
  border-bottom: 1px solid var(--border);
}
.fork-dialog-header h2 { margin: 0; font-size: 1rem; }
.fork-dialog-body { display: grid; gap: 0.75rem; padding: 1rem; }
.fork-dialog-hint { margin: 0; color: var(--fg-muted); font-size: 0.8125rem; line-height: 1.5; }
.fork-field { display: grid; gap: 0.375rem; color: var(--fg-muted); font-size: 0.75rem; }
.fork-field input, .fork-field select {
  width: 100%;
  min-height: 2.25rem;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--bg);
  color: var(--fg);
  padding: 0 0.625rem;
  font: inherit;
}
.fork-dialog-error { margin: 0; color: var(--danger); font-size: 0.75rem; }
.fork-dialog-actions { display: flex; justify-content: flex-end; gap: 0.5rem; margin-top: 0.25rem; }
.fork-secondary, .fork-primary {
  min-height: 2rem;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  padding: 0 0.75rem;
  font: inherit;
  font-size: 0.8125rem;
  cursor: pointer;
}
.fork-secondary { background: transparent; color: var(--fg); }
.fork-primary { background: var(--accent); border-color: var(--accent); color: var(--on-accent); }
.fork-secondary:disabled, .fork-primary:disabled { opacity: 0.55; cursor: default; }
@media (max-width: 640px) {
  .fork-dialog-backdrop { align-items: end; padding: 0; }
  .fork-dialog { width: 100%; border-radius: 1rem 1rem 0 0; padding-bottom: env(safe-area-inset-bottom, 0); }
}
</style>
