<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted } from "vue";
import { AlertCircle, CheckCircle2, Info, X } from "lucide-vue-next";
import type { RealtimeEvent } from "@ganglion/xacpx-relay-protocol";
import type { ThreadScope, ThreadEngine } from "../thread/store";
import { scopeKey } from "../thread/store";
import type { PluginToast, PluginUIHost } from "../thread/plugin-ui";
import {
  readTeamTurnMarker,
  teamBatchSeenKey,
  teamBatchToastKey,
  teamBatchToastMessage,
  type TeamReportMarker,
} from "../thread/team-notifications";

type ToastQueue = Pick<PluginUIHost, "toasts" | "toast" | "dismissToast" | "runToastAction">;
type Tone = NonNullable<PluginToast["tone"]>;

const props = withDefaults(defineProps<{
  store: ThreadEngine;
  host: ToastQueue;
  locale?: string;
  activeScope?: ThreadScope | null;
  sidebarOpen?: boolean;
  sidebarWidth?: number;
  hideTeamToasts?: boolean;
}>(), { locale: "en", activeScope: null, sidebarOpen: false, sidebarWidth: 0, hideTeamToasts: false });
const emit = defineEmits<{
  "open-scope": [scope: ThreadScope];
  "open-team": [payload: { scope: ThreadScope; goalId: string; batchSeq: number }];
}>();

const zh = computed(() => props.locale.startsWith("zh"));
const dismissLabel = computed(() => (zh.value ? "关闭通知" : "Dismiss notification"));
const isTeamToast = (toast: PluginToast): boolean => toast.key?.startsWith("team-batch:") === true;
const visible = computed(() => props.host.toasts.value.filter((toast) => !isTeamToast(toast)).slice(-4));
const teamVisible = computed(() => (
  props.hideTeamToasts ? [] : props.host.toasts.value.filter(isTeamToast).slice(-1)
));
const teamHostStyle = computed(() => (
  props.sidebarOpen && props.sidebarWidth > 0
    ? { "--team-toast-right": `${props.sidebarWidth + 16}px` }
    : undefined
));
const seen = new Set<string>();

function remember(key: string): void {
  seen.add(key);
  if (seen.size > 200) seen.delete(seen.values().next().value!);
}

function scopeThread(scope: ThreadScope) {
  return props.store.pane(scope)?.thread
    ?? props.store.data.recentThreads.find((entry) => scopeKey(entry) === scopeKey(scope))
    ?? props.store.threadsFor(scope.instanceId).find((entry) => entry.id === scope.threadId);
}
function threadTitle(scope: ThreadScope): string {
  return scopeThread(scope)?.title || props.store.instanceNameFor(scope.instanceId);
}
function isInternalThread(scope: ThreadScope): boolean {
  return (scopeThread(scope) as { usage?: string } | undefined)?.usage === "team-internal";
}
function push(text: string, tone: Tone, scope: ThreadScope): void {
  props.host.toast(text, {
    tone,
    duration: 6_000,
    scope,
    action: {
      label: zh.value ? "打开" : "Open",
      run: () => emit("open-scope", scope),
    },
  });
}
function pushTeamReport(scope: ThreadScope, marker: TeamReportMarker): void {
  props.host.toast(teamBatchToastMessage(marker, zh.value), {
    key: teamBatchToastKey(scope.instanceId, marker),
    tone: marker.outcome === "failed" ? "error" : "success",
    duration: 8_000,
    scope,
    action: {
      label: zh.value ? "查看" : "View",
      run: () => emit("open-team", { scope, goalId: marker.goalId, batchSeq: marker.batchSeq }),
    },
  });
}
function isActive(scope: ThreadScope): boolean {
  return props.activeScope ? scopeKey(scope) === scopeKey(props.activeScope) : false;
}
function payloadRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function onThreadEvent(event: Extract<RealtimeEvent, { type: "thread.event" }>): void {
  const scope = { instanceId: event.instanceId, threadId: event.threadId };
  const payload = payloadRecord(event.event.payload);
  const kind = String((event.event as { kind?: unknown }).kind ?? "");
  const action = typeof payload.action === "string" ? payload.action : kind;
  if (action !== "turn.settled" && action !== "turn.failed") return;
  if (payload.turnTerminal !== true) return;
  const turnStatus = typeof payload.turnStatus === "string" ? payload.turnStatus : "";
  if (turnStatus !== "completed" && turnStatus !== "failed") return;
  const team = readTeamTurnMarker(payload);
  if (team.present) {
    const marker = team.marker;
    if (!marker || marker.kind === "task") return;
    if (event.threadId !== marker.leadThreadId) return;
    const summaryKey = teamBatchSeenKey(event.instanceId, marker);
    if (seen.has(summaryKey)) return;
    remember(summaryKey);
    if (isActive(scope)) return;
    pushTeamReport(scope, marker);
    return;
  }
  if (isActive(scope)) return;
  if (isInternalThread(scope)) return;
  const key = `turn:${event.instanceId}:${event.threadId}:${event.event.turnId ?? event.event.seq}`;
  if (seen.has(key)) return;
  remember(key);
  push(`${threadTitle(scope)} · ${turnStatus === "failed" ? (zh.value ? "运行失败" : "Run failed") : (zh.value ? "运行完成" : "Run completed")}`, turnStatus === "failed" ? "error" : "success", scope);
}
function onInteraction(event: Extract<RealtimeEvent, { type: "interaction.updated" }>): void {
  const interaction = event.interaction;
  if (interaction.status !== "open") return;
  const scope = { instanceId: interaction.instanceId, threadId: interaction.threadId };
  if (isActive(scope)) return;
  const key = `interaction:${interaction.instanceId}:${interaction.id}`;
  if (seen.has(key)) return;
  remember(key);
  push(`${threadTitle(scope)} · ${zh.value ? "有待审批交互" : "Needs approval"}`, "info", scope);
}
function onEvent(event: RealtimeEvent): void {
  if (event.type === "thread.event") onThreadEvent(event);
  if (event.type === "interaction.updated") onInteraction(event);
}

let off: (() => void) | undefined;
onMounted(() => { off = props.store.subscribe(onEvent); });
onBeforeUnmount(() => { off?.(); });
</script>

<template>
  <Teleport to="body">
    <TransitionGroup
      name="global-toast"
      tag="div"
      class="global-toast-host"
      data-test="global-toast-host"
      aria-live="polite"
      aria-atomic="false"
      aria-relevant="additions text"
    >
      <div v-for="toast in visible" :key="toast.id" class="global-toast" :class="`is-${toast.tone ?? 'info'}`" data-test="global-toast">
        <span class="global-toast-icon" data-test="global-toast-icon" aria-hidden="true">
          <CheckCircle2 v-if="toast.tone === 'success'" :size="15" />
          <AlertCircle v-else-if="toast.tone === 'error'" :size="15" />
          <Info v-else :size="15" />
        </span>
        <span class="global-toast-message" data-test="global-toast-message" :title="toast.text">{{ toast.text }}</span>
        <span class="global-toast-actions">
          <button
            v-if="toast.action"
            type="button"
            class="global-toast-action"
            :data-test="toast.scope ? 'global-toast-open' : 'global-toast-action'"
            :title="toast.action.label"
            @click="host.runToastAction(toast.id)"
          >{{ toast.action.label }}</button>
          <button
            type="button"
            class="global-toast-dismiss"
            data-test="global-toast-dismiss"
            :aria-label="dismissLabel"
            :title="dismissLabel"
            @click="host.dismissToast(toast.id)"
          ><X :size="14" /></button>
        </span>
      </div>
    </TransitionGroup>
    <TransitionGroup
      name="global-toast"
      tag="div"
      class="global-toast-host global-toast-host-team"
      data-test="global-toast-host-team"
      :style="teamHostStyle"
      aria-live="polite"
      aria-atomic="false"
      aria-relevant="additions text"
    >
      <div
        v-for="toast in teamVisible"
        :key="toast.id"
        class="global-toast is-team-batch"
        :class="`is-${toast.tone ?? 'info'}`"
        data-test="global-toast"
        data-team-batch="true"
      >
        <span class="global-toast-icon" data-test="global-toast-icon" aria-hidden="true">
          <CheckCircle2 v-if="toast.tone === 'success'" :size="15" />
          <AlertCircle v-else-if="toast.tone === 'error'" :size="15" />
          <Info v-else :size="15" />
        </span>
        <span class="global-toast-message" data-test="global-toast-message" :title="toast.text">{{ toast.text }}</span>
        <span class="global-toast-actions">
          <button
            v-if="toast.action"
            type="button"
            class="global-toast-action"
            data-test="global-toast-open"
            :title="toast.action.label"
            @click="host.runToastAction(toast.id)"
          >{{ toast.action.label }}</button>
          <button
            type="button"
            class="global-toast-dismiss"
            data-test="global-toast-dismiss"
            :aria-label="dismissLabel"
            :title="dismissLabel"
            @click="host.dismissToast(toast.id)"
          ><X :size="14" /></button>
        </span>
      </div>
    </TransitionGroup>
  </Teleport>
</template>

<style scoped>
.global-toast-host {
  position: fixed;
  right: 0.75rem;
  bottom: calc(8.5rem + env(safe-area-inset-bottom, 0px));
  z-index: 95;
  display: flex;
  width: min(25rem, calc(100vw - 1.5rem));
  flex-direction: column;
  gap: 0.375rem;
  pointer-events: none;
}
.global-toast-host-team {
  right: var(--team-toast-right, 0.75rem);
  width: min(25rem, calc(100vw - var(--team-toast-right, 0.75rem) - 0.75rem));
  max-width: calc(100vw - 1.5rem);
  z-index: 96;
}
.global-toast.is-team-batch .global-toast-message {
  font-weight: 550;
}
.global-toast {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-height: 2.75rem;
  padding: 0.5rem 0.5rem 0.5rem 0.625rem;
  border: 1px solid var(--glass-border);
  border-radius: 0.75rem;
  background: var(--glass-bg);
  -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));
  backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));
  box-shadow: var(--glass-shadow);
  color: var(--fg);
  font-size: 0.75rem;
  pointer-events: auto;
}
.global-toast-icon {
  display: grid;
  flex: none;
  place-items: center;
  width: 1.75rem;
  height: 1.75rem;
  border-radius: 999px;
  background: var(--accent-soft);
  color: rgb(var(--c-accent-text));
}
.global-toast.is-success .global-toast-icon {
  background: color-mix(in srgb, var(--success) 12%, transparent);
  color: var(--success);
}
.global-toast.is-error .global-toast-icon {
  background: color-mix(in srgb, var(--danger) 12%, transparent);
  color: var(--danger);
}
.global-toast-message {
  min-width: 0;
  flex: 1;
  overflow-wrap: anywhere;
  word-break: break-word;
  white-space: normal;
  line-height: 1.4;
}
.global-toast-actions {
  display: flex;
  align-items: center;
  flex: none;
  gap: 0.125rem;
  margin: -0.125rem -0.125rem -0.125rem 0;
}
.global-toast-action {
  max-width: 7.5rem;
  min-height: 2rem;
  padding: 0 0.5rem;
  overflow: hidden;
  border: 0;
  border-radius: 0.5rem;
  background: transparent;
  color: rgb(var(--c-accent-text));
  font: inherit;
  font-weight: 650;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}
.global-toast-action:hover {
  background: var(--fill-hover);
}
.global-toast-dismiss {
  display: grid;
  width: 2rem;
  height: 2rem;
  flex: none;
  place-items: center;
  border: 0;
  border-radius: 0.5rem;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}
.global-toast-dismiss:hover {
  background: var(--fill-hover);
  color: var(--fg);
}
.global-toast-action:focus-visible,
.global-toast-dismiss:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent) 52%, transparent);
  outline-offset: 1px;
}
.global-toast-enter-active {
  transition: opacity var(--dur-base, 180ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), transform var(--dur-base, 180ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.global-toast-enter-from,
.global-toast-leave-to {
  opacity: 0;
  transform: translateY(8px) scale(.985);
}
.global-toast-leave-active {
  transition: opacity var(--dur-fast, 140ms) var(--ease-exit, cubic-bezier(0.4, 0, 1, 1)), transform var(--dur-fast, 140ms) var(--ease-exit, cubic-bezier(0.4, 0, 1, 1));
  pointer-events: none;
}
.global-toast-move {
  transition: transform var(--dur-base, 180ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
@media (max-width: 720px) {
  .global-toast-host {
    right: 0.5rem;
    bottom: calc(4.75rem + env(safe-area-inset-bottom, 0px));
    width: calc(100vw - 1rem);
  }
}
@media (max-width: 720px), (pointer: coarse) {
  .global-toast-action {
    min-height: 2.75rem;
    padding: 0 0.625rem;
  }
  .global-toast-dismiss {
    width: 2.75rem;
    height: 2.75rem;
  }
}
@media (prefers-reduced-motion: reduce) {
  .global-toast-enter-active,
  .global-toast-leave-active,
  .global-toast-move {
    transition: opacity var(--dur-fast, 140ms) linear;
  }
  .global-toast-enter-from,
  .global-toast-leave-to {
    transform: none;
  }
}
</style>
