<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { AlertCircle, CheckCircle2, Info, X } from "lucide-vue-next";
import type { RealtimeEvent } from "@ganglion/xacpx-relay-protocol";
import {
  dispatchMemberScope,
  dispatchMemberScopeKey,
  type TeamDispatch,
  type TeamDispatchStatus,
} from "../thread/team-client";
import type { ThreadScope, ThreadEngine } from "../thread/store";
import { scopeKey } from "../thread/store";
import type { PluginToast, PluginUIHost } from "../thread/plugin-ui";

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
  /** Lead scope key when its team surface is currently visible. */
  activeTeamLeadKey?: string;
  /** Member threads of the visible team, so their turns never double-notify. */
  activeTeamMemberIds?: string[];
  /** All member threads of the active Lead team as `${instanceId}:${threadId}` keys. */
  teamMemberThreadIds?: string[];
}>(), {
  locale: "en",
  activeScope: null,
  sidebarOpen: false,
  sidebarWidth: 0,
  hideTeamToasts: false,
  activeTeamLeadKey: "",
  activeTeamMemberIds: () => [],
  teamMemberThreadIds: () => [],
});
const emit = defineEmits<{
  "open-scope": [scope: ThreadScope];
  "open-team": [payload: {
    scope: ThreadScope;
    memberThreadId?: string;
    memberInstanceId?: string;
    target?: "approval" | "error" | "member";
  }];
}>();

const zh = computed(() => props.locale.startsWith("zh"));
const dismissLabel = computed(() => (zh.value ? "关闭通知" : "Dismiss notification"));
const isTeamToast = (toast: PluginToast): boolean => toast.key?.startsWith("team-summary:") === true;
const visible = computed(() => {
  // A full-screen mobile member surface hides ordinary toasts too, so they
  // never sit on top of the member layer or its menus.
  if (props.hideTeamToasts) return [];
  return props.host.toasts.value.filter((toast) => !isTeamToast(toast)).slice(-4);
});
const composerInset = ref(0);
const normalClearance = ref(0);
const teamHasSpace = ref(true);
// One stable slot so a newer batch patches the visible summary instead of overlap/leave+enter.
const teamImmediateHide = computed(() => props.hideTeamToasts || !teamHasSpace.value);
const teamToast = computed(() => {
  if (teamImmediateHide.value) return null;
  return props.host.toasts.value.filter(isTeamToast).slice(-1)[0] ?? null;
});
const teamHostStyle = computed(() => {
  const style: Record<string, string> = {};
  if (props.sidebarOpen && props.sidebarWidth > 0) style["--team-toast-right"] = `${props.sidebarWidth + 16}px`;
  const bottom = Math.max(composerInset.value > 0 ? composerInset.value + 8 : 0, normalClearance.value);
  if (bottom > 0) style["--team-toast-bottom"] = `${bottom}px`;
  return Object.keys(style).length ? style : undefined;
});
const seen = new Set<string>();
const latestBatch = new Map<string, number>();

function remember(key: string): void {
  seen.add(key);
  if (seen.size > 200) seen.delete(seen.values().next().value!);
}
function rememberBatch(key: string, batchSeq: number): void {
  latestBatch.set(key, batchSeq);
  if (latestBatch.size > 200) latestBatch.delete(latestBatch.keys().next().value!);
}

function scopeThread(scope: ThreadScope) {
  return props.store.pane(scope)?.thread
    ?? props.store.data.recentThreads.find((entry) => scopeKey(entry) === scopeKey(scope))
    ?? props.store.threadsFor(scope.instanceId).find((entry) => entry.id === scope.threadId);
}
function threadTitle(scope: ThreadScope): string {
  return scopeThread(scope)?.title || props.store.instanceNameFor(scope.instanceId);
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
interface TeamSummaryMember {
  status: TeamDispatchStatus;
  dispatchId: string;
  memberThreadId: string;
  memberInstanceId?: string;
  memberKey: string;
  updatedAt: string;
}
const teamSummaries = new Map<string, Map<string, TeamSummaryMember>>();
const summarySeen = new Set<string>();
const TERMINAL_DISPATCH = new Set<TeamDispatchStatus>(["completed", "failed", "stopped"]);

function dispatchRecord(value: unknown): TeamDispatch | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const candidate = value as Partial<TeamDispatch>;
  if (typeof candidate.id !== "string" || typeof candidate.leadThreadId !== "string"
    || typeof candidate.memberThreadId !== "string" || typeof candidate.status !== "string") return null;
  if (!["delivered", "running", "needs_approval", "completed", "failed", "stopped"].includes(candidate.status)) return null;
  return candidate as TeamDispatch;
}

function summaryMemberLabel(dispatch: TeamDispatch): string {
  const scope = dispatchMemberScope(dispatch);
  const fromThread = threadTitle(scope);
  return fromThread && fromThread !== scope.instanceId ? fromThread : (zh.value ? "成员" : "Member");
}

function pushTeamSummary(leadScope: ThreadScope, member: TeamSummaryMember, dispatch: TeamDispatch): void {
  const key = `team-summary:${scopeKey(leadScope)}`;
  const map = teamSummaries.get(key) ?? new Map<string, TeamSummaryMember>();
  const existing = map.get(member.memberKey);
  if (existing && TERMINAL_DISPATCH.has(existing.status) && !TERMINAL_DISPATCH.has(member.status)) return;
  if (existing && existing.dispatchId === member.dispatchId && existing.status === member.status) return;
  map.set(member.memberKey, member);
  teamSummaries.set(key, map);
  const entries = [...map.values()];
  const need = entries.filter((entry) => entry.status === "needs_approval" || entry.status === "failed");
  const completed = entries.filter((entry) => entry.status === "completed");
  if (need.length === 0 && completed.length === 0) return;
  const singleNeed = need.length === 1 ? (() => {
    const only = need[0]!;
    const label = only.memberKey === member.memberKey
      ? summaryMemberLabel(dispatch)
      : (zh.value ? "成员" : "Member");
    if (only.status === "failed") return zh.value ? `${label} 异常` : `${label} failed`;
    return zh.value ? `${label} 待审批` : `${label} needs approval`;
  })() : "";
  const parts: string[] = [];
  if (need.length > 0) parts.push(singleNeed || (zh.value ? `${need.length} 位成员需处理` : `${need.length} members need attention`));
  if (completed.length > 0) parts.push(zh.value ? `${completed.length} 位完成` : `${completed.length} completed`);
  const text = `${parts.join(" · ")} · ${zh.value ? "查看" : "View"}`;
  const focus = need[0] ?? completed[0] ?? member;
  const target = focus.status === "needs_approval" ? "approval" : focus.status === "failed" ? "error" : "member";
  props.host.toast(text, {
    key,
    tone: entries.some((entry) => entry.status === "failed") ? "error" : "info",
    duration: 8_000,
    scope: leadScope,
    action: {
      label: zh.value ? "查看" : "View",
      run: () => emit("open-team", {
        scope: leadScope,
        memberThreadId: focus.memberThreadId,
        ...(focus.memberInstanceId ? { memberInstanceId: focus.memberInstanceId } : {}),
        target,
      }),
    },
  });
}

function isTeamMemberThread(scope: ThreadScope): boolean {
  const key = scopeKey(scope);
  return props.teamMemberThreadIds.includes(key)
    || props.teamMemberThreadIds.includes(scope.threadId)
    || props.activeTeamMemberIds.includes(key)
    || props.activeTeamMemberIds.includes(scope.threadId);
}
function isActive(scope: ThreadScope): boolean {
  if (props.activeScope && scopeKey(scope) === scopeKey(props.activeScope)) return true;
  return props.activeTeamMemberIds.includes(scopeKey(scope)) || props.activeTeamMemberIds.includes(scope.threadId);
}
function payloadRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function onThreadEvent(event: Extract<RealtimeEvent, { type: "thread.event" }>): void {
  const scope = { instanceId: event.instanceId, threadId: event.threadId };
  const payload = payloadRecord(event.event.payload);
  const kind = String((event.event as { kind?: unknown }).kind ?? "");
  const action = typeof payload.action === "string" ? payload.action : kind;
  if (action === "team.dispatch.updated") {
    const dispatch = dispatchRecord(payload.dispatch);
    if (!dispatch) return;
    if (dispatch.status !== "needs_approval" && !TERMINAL_DISPATCH.has(dispatch.status)) return;
    const leadScope = { instanceId: dispatch.instanceId, threadId: dispatch.leadThreadId };
    if (props.hideTeamToasts) return;
    if (isActive(leadScope)) return;
    if (props.activeTeamLeadKey && props.activeTeamLeadKey === scopeKey(leadScope)) return;
    const dispatchScope = dispatchMemberScope(dispatch);
    const memberKey = dispatchMemberScopeKey(dispatch);
    if (props.activeTeamMemberIds.includes(memberKey) || props.activeTeamMemberIds.includes(dispatch.memberThreadId)) return;
    const seenKey = `team-dispatch:${memberKey}:${dispatch.id}:${dispatch.status}`;
    if (summarySeen.has(seenKey)) return;
    summarySeen.add(seenKey);
    if (summarySeen.size > 300) summarySeen.delete(summarySeen.values().next().value!);
    pushTeamSummary(leadScope, {
      status: dispatch.status,
      dispatchId: dispatch.id,
      memberThreadId: dispatch.memberThreadId,
      ...(dispatchScope.instanceId ? { memberInstanceId: dispatchScope.instanceId } : {}),
      memberKey,
      updatedAt: dispatch.updatedAt ?? "",
    }, dispatch);
    return;
  }
  if (action !== "turn.settled" && action !== "turn.failed") return;
  if (payload.teamMember === true) return;
  if (payload.turnTerminal !== true) return;
  const turnStatus = typeof payload.turnStatus === "string" ? payload.turnStatus : "";
  if (turnStatus !== "completed" && turnStatus !== "failed") return;
  if (payload.threadInternal === true) return;
  if (isTeamMemberThread(scope)) return;
  if (isActive(scope)) return;
  const key = `turn:${event.instanceId}:${event.threadId}:${event.event.turnId ?? event.event.seq}`;
  if (seen.has(key)) return;
  remember(key);
  push(`${threadTitle(scope)} · ${turnStatus === "failed" ? (zh.value ? "运行失败" : "Run failed") : (zh.value ? "运行完成" : "Run completed")}`, turnStatus === "failed" ? "error" : "success", scope);
}
function onInteraction(event: Extract<RealtimeEvent, { type: "interaction.updated" }>): void {
  const interaction = event.interaction;
  if (interaction.teamMember === true) return;
  if (interaction.status !== "open") return;
  const scope = { instanceId: interaction.instanceId, threadId: interaction.threadId };
  if (isTeamMemberThread(scope)) return;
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
let composerObserver: ResizeObserver | undefined;
let composerMutation: MutationObserver | undefined;
let composerRaf = 0;
const observedComposers = new WeakSet<Element>();

function visibleComposer(): HTMLElement | null {
  const visible = (el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < window.innerHeight;
  };
  const focused = document.querySelector<HTMLElement>('.workbench-pane.focused [data-test="thread-composer"]');
  if (focused && visible(focused)) return focused;
  return Array.from(document.querySelectorAll<HTMLElement>('[data-test="thread-composer"]')).find(visible) ?? null;
}
function measureComposer(): void {
  const el = visibleComposer();
  if (!el) {
    composerInset.value = 0;
    teamHasSpace.value = true;
    return;
  }
  const rect = el.getBoundingClientRect();
  composerInset.value = Math.max(0, Math.ceil(window.innerHeight - rect.top));
  teamHasSpace.value = rect.top >= 76;
}
function measureNormalToasts(): void {
  const host = document.querySelector<HTMLElement>('[data-test="global-toast-host"]');
  const rect = host?.getBoundingClientRect();
  normalClearance.value = rect && rect.height > 0 ? Math.max(0, Math.ceil(window.innerHeight - rect.top) + 6) : 0;
}
function applyTeamHostStyleNow(): void {
  const host = document.querySelector<HTMLElement>('[data-test="global-toast-host-team"]');
  if (!host) return;
  const style = teamHostStyle.value ?? {};
  for (const key of ["--team-toast-right", "--team-toast-bottom"]) {
    const value = style[key];
    if (value === undefined) host.style.removeProperty(key);
    else host.style.setProperty(key, value);
  }
}
function measureLayout(): void {
  measureComposer();
  measureNormalToasts();
  applyTeamHostStyleNow();
}
function syncComposers(): void {
  if (composerObserver) {
    for (const el of document.querySelectorAll<HTMLElement>('[data-test="thread-composer"], [data-test="global-toast-host"]')) {
      if (observedComposers.has(el)) continue;
      observedComposers.add(el);
      composerObserver.observe(el);
    }
  }
  measureLayout();
}
function scheduleComposerMeasure(): void {
  if (composerRaf) return;
  if (typeof requestAnimationFrame !== "function") {
    syncComposers();
    return;
  }
  composerRaf = requestAnimationFrame(() => {
    composerRaf = 0;
    syncComposers();
  });
}
function onComposerLayoutEvent(): void {
  syncComposers();
  scheduleComposerMeasure();
}
function insideComposer(node: Node | null): boolean {
  if (!node || node.nodeType !== Node.ELEMENT_NODE) return false;
  const el = node as Element;
  return el.matches('[data-test="thread-composer"]') || Boolean(el.closest('[data-test="thread-composer"]'));
}
function touchesComposerLayout(node: Node): boolean {
  if (node.nodeType !== Node.ELEMENT_NODE) return false;
  const el = node as Element;
  return insideComposer(el) || Boolean(el.querySelector('[data-test="thread-composer"]'));
}
function composerLayoutMutation(record: MutationRecord): boolean {
  if (record.type === "attributes") return insideComposer(record.target as Node);
  if (record.type !== "childList") return false;
  if (insideComposer(record.target as Node)) return true;
  return Array.from(record.addedNodes).some(touchesComposerLayout)
    || Array.from(record.removedNodes).some(touchesComposerLayout);
}
watch(visible, () => { syncComposers(); }, { flush: "post" });
onMounted(() => {
  off = props.store.subscribe(onEvent);
  if (typeof ResizeObserver !== "undefined") composerObserver = new ResizeObserver(measureLayout);
  syncComposers();
  if (typeof MutationObserver !== "undefined" && document.body) {
    composerMutation = new MutationObserver((records) => {
      if (!records.some(composerLayoutMutation)) return;
      syncComposers();
      scheduleComposerMeasure();
    });
    composerMutation.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "style", "hidden"],
    });
  }
  document.addEventListener("focusin", onComposerLayoutEvent, true);
  document.addEventListener("focusout", onComposerLayoutEvent, true);
  window.addEventListener("resize", onComposerLayoutEvent);
  window.visualViewport?.addEventListener("resize", onComposerLayoutEvent);
});
onBeforeUnmount(() => {
  off?.();
  composerObserver?.disconnect();
  composerMutation?.disconnect();
  if (composerRaf && typeof cancelAnimationFrame === "function") cancelAnimationFrame(composerRaf);
  document.removeEventListener("focusin", onComposerLayoutEvent, true);
  document.removeEventListener("focusout", onComposerLayoutEvent, true);
  window.removeEventListener("resize", onComposerLayoutEvent);
  window.visualViewport?.removeEventListener("resize", onComposerLayoutEvent);
});
</script>

<template>
  <Teleport to="body">
    <TransitionGroup
      name="global-toast"
      :css="!hideTeamToasts"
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
    <!-- Plain wrapper, not TransitionGroup: its FLIP move lags this host when the measured bottom follows the composer. -->
    <div
      class="global-toast-host global-toast-host-team"
      data-test="global-toast-host-team"
      :style="teamHostStyle"
      aria-live="polite"
      aria-atomic="false"
      aria-relevant="additions text"
    >
      <Transition name="global-toast" :css="!teamImmediateHide">
        <div
          v-if="teamToast"
          :key="'team-summary-slot'"
          class="global-toast is-team-summary"
          :class="`is-${teamToast.tone ?? 'info'}`"
          data-test="global-toast"
          data-team-summary="true"
        >
          <span class="global-toast-icon" data-test="global-toast-icon" aria-hidden="true">
            <CheckCircle2 v-if="teamToast.tone === 'success'" :size="15" />
            <AlertCircle v-else-if="teamToast.tone === 'error'" :size="15" />
            <Info v-else :size="15" />
          </span>
          <span class="global-toast-message" data-test="global-toast-message" :title="teamToast.text">{{ teamToast.text }}</span>
          <span class="global-toast-actions">
            <button
              v-if="teamToast.action"
              type="button"
              class="global-toast-action"
              data-test="global-toast-open"
              :title="teamToast.action.label"
              @click="host.runToastAction(teamToast.id)"
            >{{ teamToast.action.label }}</button>
            <button
              type="button"
              class="global-toast-dismiss"
              data-test="global-toast-dismiss"
              :aria-label="dismissLabel"
              :title="dismissLabel"
              @click="host.dismissToast(teamToast.id)"
            ><X :size="14" /></button>
          </span>
        </div>
      </Transition>
    </div>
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
  bottom: var(--team-toast-bottom, calc(8.5rem + env(safe-area-inset-bottom, 0px)));
  width: min(25rem, calc(100vw - var(--team-toast-right, 0.75rem) - 0.75rem));
  max-width: calc(100vw - 1.5rem);
  z-index: 96;
}
.global-toast.is-team-summary .global-toast-message {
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
  .global-toast-host-team {
    bottom: var(--team-toast-bottom, calc(4.75rem + env(safe-area-inset-bottom, 0px)));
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
