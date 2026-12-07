<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { AlertCircle, CheckCircle2, Info, X } from "lucide-vue-next";
import type { RealtimeEvent } from "@ganglion/xacpx-relay-protocol";
import type { ThreadScope, ThreadEngine } from "../thread/store";
import { scopeKey } from "../thread/store";
import type { PluginToast } from "../thread/plugin-ui";

const props = withDefaults(defineProps<{
  store: ThreadEngine;
  locale?: string;
  activeScope?: ThreadScope | null;
  pluginToasts: PluginToast[];
  onDismissPlugin: (id: number) => void;
  onRunPlugin: (id: number) => void;
}>(), { locale: "en", activeScope: null });
const emit = defineEmits<{ "open-scope": [scope: ThreadScope] }>();

type Tone = "success" | "error" | "info";
interface BusinessToast {
  id: number;
  text: string;
  tone: Tone;
  scope: ThreadScope;
}
const items = ref<BusinessToast[]>([]);
const timers = new Map<number, ReturnType<typeof setTimeout>>();
const seen = new Set<string>();
let nextId = 0;
const zh = computed(() => props.locale.startsWith("zh"));

const visible = computed(() => [...items.value, ...props.pluginToasts].slice(-4));

function threadTitle(scope: ThreadScope): string {
  return props.store.pane(scope)?.thread?.title
    || props.store.data.recentThreads.find((entry) => scopeKey(entry) === scopeKey(scope))?.title
    || props.store.threadsFor(scope.instanceId).find((entry) => entry.id === scope.threadId)?.title
    || props.store.instanceNameFor(scope.instanceId);
}
function dismiss(id: number): void {
  const timer = timers.get(id);
  if (timer) clearTimeout(timer);
  timers.delete(id);
  items.value = items.value.filter((item) => item.id !== id);
}
function push(text: string, tone: Tone, scope: ThreadScope): void {
  const id = ++nextId;
  items.value = [...items.value, { id, text, tone, scope }].slice(-12);
  timers.set(id, setTimeout(() => dismiss(id), 6_000));
}
function isActive(scope: ThreadScope): boolean {
  return props.activeScope ? scopeKey(scope) === scopeKey(props.activeScope) : false;
}
function payloadRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function onThreadEvent(event: Extract<RealtimeEvent, { type: "thread.event" }>): void {
  const scope = { instanceId: event.instanceId, threadId: event.threadId };
  if (isActive(scope)) return;
  const payload = payloadRecord(event.event.payload);
  const kind = String((event.event as { kind?: unknown }).kind ?? "");
  const action = typeof payload.action === "string" ? payload.action : kind;
  const failed = action === "turn.failed" || (action === "turn.settled" && payload.status === "failed");
  const completed = action === "turn.settled" && payload.status === "completed";
  if (!failed && !completed) return;
  const key = `turn:${event.instanceId}:${event.threadId}:${event.event.turnId ?? event.event.seq}`;
  if (seen.has(key)) return;
  seen.add(key);
  if (seen.size > 200) seen.delete(seen.values().next().value!);
  push(`${threadTitle(scope)} · ${failed ? (zh.value ? "运行失败" : "Run failed") : (zh.value ? "运行完成" : "Run completed")}`, failed ? "error" : "success", scope);
}
function onInteraction(event: Extract<RealtimeEvent, { type: "interaction.updated" }>): void {
  const interaction = event.interaction;
  if (interaction.status !== "open") return;
  const scope = { instanceId: interaction.instanceId, threadId: interaction.threadId };
  if (isActive(scope)) return;
  const key = `interaction:${interaction.instanceId}:${interaction.id}`;
  if (seen.has(key)) return;
  seen.add(key);
  if (seen.size > 200) seen.delete(seen.values().next().value!);
  push(`${threadTitle(scope)} · ${zh.value ? "有待审批交互" : "Needs approval"}`, "info", scope);
}
function onEvent(event: RealtimeEvent): void {
  if (event.type === "thread.event") onThreadEvent(event);
  if (event.type === "interaction.updated") onInteraction(event);
}
function open(scope: ThreadScope): void {
  emit("open-scope", scope);
}

let off: (() => void) | undefined;
onMounted(() => { off = props.store.subscribe(onEvent); });
onBeforeUnmount(() => {
  off?.();
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
});
</script>

<template>
  <Teleport to="body">
    <TransitionGroup name="global-toast" tag="div" class="global-toast-host" data-test="global-toast-host" aria-live="polite">
      <div v-for="toast in visible" :key="`${'scope' in toast ? 'business' : 'plugin'}-${toast.id}`" class="global-toast" :class="`is-${'tone' in toast ? toast.tone : 'info'}`" data-test="global-toast">
        <CheckCircle2 v-if="'tone' in toast && toast.tone === 'success'" :size="16" />
        <AlertCircle v-else-if="'tone' in toast && toast.tone === 'error'" :size="16" />
        <Info v-else :size="16" />
        <span>{{ toast.text }}</span>
        <button v-if="'scope' in toast" type="button" class="global-toast-action" data-test="global-toast-open" @click="open(toast.scope); dismiss(toast.id)">{{ zh ? "打开" : "Open" }}</button>
        <button v-else-if="toast.action" type="button" class="global-toast-action" data-test="global-toast-action" @click="onRunPlugin(toast.id)">{{ toast.action.label }}</button>
        <button type="button" class="global-toast-dismiss" data-test="global-toast-dismiss" :aria-label="zh ? '关闭通知' : 'Dismiss notification'" @click="'scope' in toast ? dismiss(toast.id) : onDismissPlugin(toast.id)"><X :size="14" /></button>
      </div>
    </TransitionGroup>
  </Teleport>
</template>

<style scoped>
.global-toast-host { position: fixed; right: 0.75rem; bottom: calc(0.75rem + env(safe-area-inset-bottom, 0px)); z-index: 95; display: flex; width: min(24rem, calc(100vw - 1.5rem)); flex-direction: column; gap: 0.375rem; pointer-events: none; }
.global-toast { display: flex; align-items: center; gap: 0.5rem; min-height: 2.75rem; padding: 0.5rem 0.625rem; border: 1px solid var(--border); border-radius: 0.625rem; background: var(--surface); color: var(--fg); box-shadow: 0 0.75rem 2rem rgb(0 0 0 / 20%); font-size: 0.75rem; pointer-events: auto; }
.global-toast > svg { flex: none; color: var(--accent); }
.global-toast.is-success > svg { color: var(--success); }
.global-toast.is-error > svg { color: var(--danger); }
.global-toast > span { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.global-toast-action { flex: none; min-height: 2rem; padding: 0 0.5rem; border: 0; border-radius: 0.375rem; background: transparent; color: var(--accent); font: inherit; font-weight: 650; cursor: pointer; }
.global-toast-action:hover { background: var(--bg); }
.global-toast-dismiss { display: grid; width: 2rem; height: 2rem; flex: none; place-items: center; border: 0; border-radius: 0.375rem; background: transparent; color: var(--fg-muted); cursor: pointer; }
.global-toast-dismiss:hover { background: var(--bg); color: var(--fg); }
.global-toast-enter-active, .global-toast-leave-active { transition: opacity 140ms ease-out, transform 160ms ease-out; }
.global-toast-enter-from, .global-toast-leave-to { opacity: 0; transform: translateY(6px); }
.global-toast-move { transition: transform 160ms ease-out; }
@media (max-width: 720px) {
  .global-toast-host { right: 0.5rem; bottom: calc(4.75rem + env(safe-area-inset-bottom, 0px)); width: calc(100vw - 1rem); }
}
@media (prefers-reduced-motion: reduce) {
  .global-toast-enter-active, .global-toast-leave-active, .global-toast-move { transition: none; }
}
</style>
