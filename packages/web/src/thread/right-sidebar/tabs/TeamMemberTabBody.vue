<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ArrowUpRight, Monitor, MoreHorizontal, WifiOff } from "lucide-vue-next";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, ThreadScope } from "../../store";
import ThreadPane from "../../ThreadPane.vue";
import BotAvatar from "../../../components/BotAvatar.vue";
import { avatarForThread } from "../../../lib/bot-avatar-state";
import { rpcMessage } from "../../../lib/workspace-files";
import {
  attachTeamMember,
  deriveMemberState,
  detachTeamMember,
  listTeamDispatches,
  memberScopeKeyOf,
  teamMemberInstanceId,
  type TeamDispatch,
  type TeamMember,
  type TeamMemberKind,
  type TeamMemberState,
} from "../../team-client";
import {
  isTeamMultiMachine,
  machineDisplayName,
  teamMachineChoice,
  teamRemoteInstances,
} from "../../team-remote";
import type { TeamMemberDetachedPayload } from "../types";
import { attachRoleSnapshotForMember, teamRoleErrorText } from "../../team-role-templates";
import TeamMemberStatusIcon from "../TeamMemberStatusIcon.vue";
import TeamMemberDetachDialog from "./TeamMemberDetachDialog.vue";
import TeamMemberRoleDialog from "./TeamMemberRoleDialog.vue";

const props = withDefaults(defineProps<{
  store: ThreadEngine;
  /** The Lead conversation that owns this member tab. */
  scope: ThreadScope | null;
  tabId: string;
  active: boolean;
  locale?: string;
  state?: Record<string, unknown>;
  /** Optional authoritative member row; state fields are the fallback. */
  member?: TeamMember;
  dispatches?: TeamDispatch[];
}>(), {
  locale: "en",
  state: () => ({}),
  member: undefined,
  dispatches: undefined,
});

const emit = defineEmits<{
  patchState: [patch: Record<string, unknown>];
  openScope: [scope: ThreadScope];
  titleChange: [title: string];
  "open-main": [payload: { leadScope: ThreadScope; memberScope: ThreadScope }];
  detached: [payload: TeamMemberDetachedPayload];
  "close-tab": [];
  "detach-begin": [memberThreadId: string];
  "detach-end": [memberThreadId: string];
}>();

const { t: i18nT, locale: i18nLocale } = useI18n();
const localeCode = computed(() => (
  String(props.locale ?? i18nLocale.value ?? "en").toLowerCase().startsWith("zh") ? "zh-CN" : "en"
));
const tr = (key: string, params: Record<string, unknown> = {}): string =>
  i18nT(`teamMember.${key}`, params, { locale: localeCode.value });

function stateString(key: string): string {
  const value = props.state?.[key];
  return typeof value === "string" ? value.trim() : "";
}

const rootRef = ref<HTMLElement | null>(null);
const menuButton = ref<HTMLButtonElement | null>(null);
const menuRef = ref<HTMLElement | null>(null);
const menuOpen = ref(false);
const detachDialogOpen = ref(false);
const detachDialogError = ref("");
const roleDialogOpen = ref(false);
const detaching = ref(false);
const stopping = ref(false);
const error = ref("");
const memberMissing = ref(false);
const memberLoading = ref(false);
const memberLoadFailed = ref(false);
const memberFocused = ref(false);
const internalDispatches = ref<TeamDispatch[]>([]);
const loadedScopeKey = ref("");
let detachRestoreFocus: HTMLElement | null = null;
let loadEpoch = 0;
let dispatchEpoch = 0;
let disposed = false;

const teamInstanceId = computed(() => (
  props.member?.instanceId
  || props.scope?.instanceId
  || stateString("teamInstanceId")
  || stateString("instanceId")
  || ""
));
const instanceId = computed(() => {
  if (props.member) return teamMemberInstanceId(props.member);
  return stateString("instanceId") || props.scope?.instanceId || teamInstanceId.value;
});
const memberThreadId = computed(() => props.member?.memberThreadId || stateString("memberThreadId"));
const leadThreadId = computed(() => props.member?.leadThreadId || stateString("leadThreadId") || props.scope?.threadId || "");
const memberKind = computed<TeamMemberKind>(() => {
  const raw = props.member?.kind ?? stateString("kind");
  return raw === "worker" ? "worker" : "partner";
});
const memberScope = computed<ThreadScope | null>(() => (
  instanceId.value && memberThreadId.value
    ? { instanceId: instanceId.value, threadId: memberThreadId.value }
    : null
));
const leadScope = computed<ThreadScope | null>(() => {
  if (props.scope) return props.scope;
  return teamInstanceId.value && leadThreadId.value
    ? { instanceId: teamInstanceId.value, threadId: leadThreadId.value }
    : null;
});
const memberScopeKey = computed(() => (memberScope.value ? memberScopeKeyOf(memberScope.value.instanceId, memberScope.value.threadId) : ""));
const teamScopeInstanceId = computed(() => leadScope.value?.instanceId || teamInstanceId.value || props.scope?.instanceId || "");
const multiMachineEnabled = computed(() => isTeamMultiMachine(props.store, teamScopeInstanceId.value));
const memberIsRemote = computed(() => Boolean(instanceId.value) && instanceId.value !== teamScopeInstanceId.value);
const memberMachineChoice = computed(() => (
  multiMachineEnabled.value && memberIsRemote.value
    ? teamMachineChoice(props.store, teamScopeInstanceId.value, instanceId.value, localeCode.value)
    : undefined
));
const memberMachineLabel = computed(() => (
  multiMachineEnabled.value && memberIsRemote.value
    ? machineDisplayName(memberMachineChoice.value, instanceId.value, localeCode.value)
    : ""
));
const memberMachineOffline = computed(() => (
  multiMachineEnabled.value && memberIsRemote.value
  && (!memberMachineChoice.value || memberMachineChoice.value.online !== true)
));
const targetInstanceOnline = computed(() => {
  if (!memberIsRemote.value) return true;
  const instance = teamRemoteInstances(props.store, teamScopeInstanceId.value).find((entry) => entry.instanceId === instanceId.value);
  return instance?.online === true;
});
const pane = computed(() => (memberScope.value ? props.store.pane(memberScope.value) : undefined));
const targetThread = computed<Thread | null>(() => pane.value?.thread ?? null);
const archived = computed(() => targetThread.value?.status === "archived");
const memberLabel = computed(() => (
  props.member?.label
  || stateString("label")
  || targetThread.value?.title?.trim()
  || memberThreadId.value
  || "Member"
));
const memberRoleName = computed(() => (
  props.member?.roleName?.trim() || stateString("roleName")
));
const memberReadOnly = computed(() => (
  memberKind.value === "worker" && (props.member?.readOnly === true || props.state?.readOnly === true)
));
const memberRoleTemplateId = computed(() => (
  props.member?.roleTemplateId?.trim() || stateString("roleTemplateId")
));
const member = computed<TeamMember>(() => {
  const base: TeamMember = props.member
    ? {
        ...props.member,
        instanceId: teamInstanceId.value || props.member.instanceId,
        ...(props.member.memberInstanceId
          ? { memberInstanceId: teamMemberInstanceId(props.member) }
          : memberIsRemote.value ? { memberInstanceId: instanceId.value } : {}),
      }
    : {
        id: `${leadThreadId.value}:${memberThreadId.value}`,
        instanceId: teamInstanceId.value || instanceId.value,
        ...(memberIsRemote.value && instanceId.value !== teamInstanceId.value
          ? { memberInstanceId: instanceId.value }
          : {}),
        leadThreadId: leadThreadId.value,
        memberThreadId: memberThreadId.value,
        kind: memberKind.value,
        label: memberLabel.value,
        createdAt: "",
        updatedAt: "",
      };
  return {
    ...base,
    ...(memberRoleTemplateId.value ? { roleTemplateId: memberRoleTemplateId.value } : {}),
    ...(memberRoleName.value ? { roleName: memberRoleName.value } : {}),
    ...(memberReadOnly.value ? { readOnly: true } : {}),
  };
});
const memberTypeLabel = computed(() => {
  if (memberKind.value !== "worker") return tr("partner");
  return memberRoleName.value || tr("worker");
});
const allDispatches = computed(() => props.dispatches ?? internalDispatches.value);
const memberState = computed<TeamMemberState>(() => (
  memberScope.value
    ? deriveMemberState(props.store, memberScope.value, allDispatches.value, memberThreadId.value, instanceId.value)
    : "idle"
));
const activeTurn = computed(() => (memberScope.value ? props.store.activeTurn(memberScope.value) : undefined));
const isRunning = computed(() => (
  Boolean(activeTurn.value) || memberState.value === "running" || memberState.value === "needs_approval"
));
const avatar = computed(() => (
  targetThread.value ? avatarForThread(targetThread.value, pane.value?.events ?? []) : undefined
));
const driver = computed(() => {
  const thread = targetThread.value;
  if (!thread) return "";
  return thread.switchTarget?.agent
    ?? thread.executionDriver
    ?? props.store.driverForThread(thread, instanceId.value)
    ?? "";
});

async function ensureMemberLoaded(force = false, epoch?: number): Promise<void> {
  const scope = memberScope.value;
  if (!props.active || !scope) return;
  const key = `${scope.instanceId}:${scope.threadId}`;
  if (!force && loadedScopeKey.value === key && !memberMissing.value) return;
  if (force) {
    error.value = "";
    memberMissing.value = false;
  }
  const requestEpoch = epoch ?? ++loadEpoch;
  loadedScopeKey.value = key;
  memberMissing.value = false;
  memberLoading.value = true;
  try {
    const results = await Promise.allSettled([
      props.store.loadThread(scope),
      props.store.loadTimeline(scope),
      props.store.loadQueue(scope),
      props.store.loadInteractions(scope),
    ]);
    if (disposed || requestEpoch !== loadEpoch) return;
    const threadResult = results[0];
    if (!props.store.pane(scope)?.thread) {
      memberMissing.value = true;
      if (memberIsRemote.value && threadResult.status === "rejected") {
        memberLoadFailed.value = true;
        const message = rpcMessage(threadResult.reason);
        if (message) error.value = message;
      }
    } else if (memberIsRemote.value && threadResult.status === "rejected") {
      memberLoadFailed.value = true;
      const message = rpcMessage(threadResult.reason);
      if (message) error.value = message;
    } else {
      memberLoadFailed.value = false;
    }
  } finally {
    if (!disposed && requestEpoch === loadEpoch) memberLoading.value = false;
  }
}

function retryMemberLoad(): void {
  if (!props.active || memberLoading.value) return;
  void ensureMemberLoaded(true);
}

async function loadDispatches(epoch?: number): Promise<void> {
  if (!props.active || props.dispatches !== undefined) return;
  const lead = leadScope.value;
  const instance = lead?.instanceId ?? instanceId.value;
  if (!instance || !leadThreadId.value) return;
  const requestEpoch = epoch ?? ++dispatchEpoch;
  try {
    const result = await listTeamDispatches(props.store, {
      instanceId: instance,
      leadThreadId: leadThreadId.value,
    });
    if (disposed || requestEpoch !== dispatchEpoch) return;
    internalDispatches.value = result.dispatches;
  } catch {
    // A failed background refresh must not block the embedded conversation.
  }
}

// One ordered watcher owns both the active flag and the member scope: a scope
// switch invalidates old work exactly once, then the fresh load/dispatch
// requests reuse those epochs instead of being invalidated by a second watcher.
watch([() => props.active, memberScopeKey], ([active, key], previous) => {
  const changed = previous !== undefined && previous[1] !== key;
  if (changed) {
    loadEpoch += 1;
    dispatchEpoch += 1;
    loadedScopeKey.value = "";
    memberMissing.value = false;
    memberLoading.value = false;
    memberLoadFailed.value = false;
    internalDispatches.value = [];
    error.value = "";
    detachDialogOpen.value = false;
    detachDialogError.value = "";
    roleDialogOpen.value = false;
    menuOpen.value = false;
  }
  if (!active) {
    memberFocused.value = false;
    menuOpen.value = false;
    return;
  }
  if (key) void ensureMemberLoaded(changed, changed ? loadEpoch : undefined);
  void loadDispatches(changed ? dispatchEpoch : undefined);
}, { immediate: true });

watch([() => instanceId.value, targetInstanceOnline], ([currentInstance, online], previous) => {
  if (!previous || previous[0] !== currentInstance) return;
  if (online !== true || previous[1] !== false) return;
  if (!props.active || !memberIsRemote.value) return;
  if (!error.value && !memberLoadFailed.value && !memberMissing.value && !memberMachineOffline.value) return;
  error.value = "";
  memberLoadFailed.value = false;
  memberMissing.value = false;
  void ensureMemberLoaded(true);
});

function onFocusIn(): void {
  memberFocused.value = true;
}

function onFocusOut(event: FocusEvent): void {
  const next = event.relatedTarget as Node | null;
  const root = rootRef.value;
  if (root && next && root.contains(next)) return;
  memberFocused.value = false;
}

function closeMenu(restoreFocus = false): void {
  if (!menuOpen.value) return;
  menuOpen.value = false;
  if (restoreFocus) void nextTick(() => menuButton.value?.focus());
}

function toggleMenu(): void {
  menuOpen.value = !menuOpen.value;
  if (menuOpen.value) {
    void nextTick(() => {
      menuRef.value?.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])')?.focus();
    });
  }
}

function openRoleDialog(): void {
  closeMenu(false);
  roleDialogOpen.value = true;
}

function closeRoleDialog(): void {
  roleDialogOpen.value = false;
  void nextTick(() => {
    if (menuButton.value?.isConnected) menuButton.value.focus({ preventScroll: true });
  });
}

function openMain(): void {
  const memberTarget = memberScope.value;
  const leadTarget = leadScope.value;
  if (!memberTarget || !leadTarget) return;
  emit("open-main", { leadScope: leadTarget, memberScope: memberTarget });
}

async function stopCurrentTurn(): Promise<void> {
  const scope = memberScope.value;
  if (!scope || stopping.value) return;
  closeMenu(false);
  const turn = activeTurn.value;
  if (!turn) {
    error.value = tr("stopFailed");
    void nextTick(() => menuButton.value?.focus());
    return;
  }
  stopping.value = true;
  error.value = "";
  try {
    await props.store.cancel(scope, { runId: turn.turnId });
  } catch (cause) {
    const message = rpcMessage(cause);
    error.value = tr("stopFailed") + (message ? ` ${message}` : "");
  } finally {
    stopping.value = false;
    void nextTick(() => menuButton.value?.focus());
  }
}

async function performDetach(stopActiveTurn: boolean): Promise<boolean> {
  const memberTarget = memberScope.value;
  const leadTarget = leadScope.value;
  if (!memberTarget || !leadTarget || detaching.value) return false;
  const target = member.value;
  detaching.value = true;
  error.value = "";
  const teamInstance = teamScopeInstanceId.value || target.instanceId;
  const memberInstance = teamMemberInstanceId(target);
  emit("detach-begin", memberScopeKey.value);
  try {
    await detachTeamMember(props.store, {
      instanceId: teamInstance,
      leadThreadId: leadTarget.threadId,
      memberThreadId: target.memberThreadId,
      ...(stopActiveTurn ? { stopActiveTurn: true } : {}),
    });
    emit("close-tab");
    emit("detached", {
      member: target,
      leadScope: leadTarget,
      memberScope: memberTarget,
      undo: async () => {
        const roleSnapshot = await attachRoleSnapshotForMember(props.store, target, localeCode.value);
        const result = await attachTeamMember(props.store, {
          instanceId: teamInstance,
          leadThreadId: leadTarget.threadId,
          memberThreadId: target.memberThreadId,
          ...(memberInstance !== teamInstance ? { memberInstanceId: memberInstance } : {}),
          label: target.label,
          ...roleSnapshot,
        });
        return result.member;
      },
    });
    return true;
  } catch (cause) {
    emit("detach-end", memberScopeKey.value);
    const message = teamRoleErrorText(cause, localeCode.value, rpcMessage(cause));
    error.value = tr("detachFailed", { name: memberLabel.value }) + (message ? ` ${message}` : "");
    return false;
  } finally {
    detaching.value = false;
  }
}

function restoreDetachFocus(): void {
  const target = detachRestoreFocus?.isConnected ? detachRestoreFocus : menuButton.value;
  detachRestoreFocus = null;
  void nextTick(() => target?.focus());
}

function requestDetach(): void {
  if (detaching.value) return;
  detachRestoreFocus = menuButton.value;
  closeMenu(false);
  if (isRunning.value) {
    detachDialogError.value = "";
    detachDialogOpen.value = true;
    return;
  }
  // closeMenu removes the focused menu item in the next render. Put focus back
  // on the still-connected trigger first so the pane remains the focus origin
  // when a successful detach closes the tab.
  const trigger = menuButton.value;
  if (trigger?.isConnected) trigger.focus();
  const scopeAtStart = memberScopeKey.value;
  void performDetach(false).then((ok) => {
    if (memberScopeKey.value !== scopeAtStart) return;
    if (ok || !detachDialogOpen.value) restoreDetachFocus();
  });
}

function cancelDetachDialog(): void {
  if (detaching.value) return;
  detachDialogOpen.value = false;
  detachDialogError.value = "";
  restoreDetachFocus();
}

async function confirmDetach(stopActiveTurn: boolean): Promise<void> {
  if (detaching.value) return;
  detachDialogError.value = "";
  const ok = await performDetach(stopActiveTurn);
  if (ok) {
    detachDialogOpen.value = false;
    restoreDetachFocus();
  } else {
    detachDialogError.value = error.value;
  }
}

function onMemberGone(scope: ThreadScope): void {
  const current = memberScope.value;
  if (!current || current.instanceId !== scope.instanceId || current.threadId !== scope.threadId) return;
  memberMissing.value = true;
}

function onDocumentPointerDown(event: PointerEvent): void {
  const target = event.target as HTMLElement | null;
  if (target?.closest(".team-member-menu") || target?.closest(".team-member-menu-button")) return;
  if (menuOpen.value) closeMenu(false);
}

function onDocumentKeydown(event: KeyboardEvent): void {
  if (event.key !== "Escape" || !menuOpen.value) return;
  event.preventDefault();
  closeMenu(true);
}

onMounted(() => {
  document.addEventListener("pointerdown", onDocumentPointerDown, true);
  document.addEventListener("keydown", onDocumentKeydown);
});

onBeforeUnmount(() => {
  disposed = true;
  loadEpoch += 1;
  dispatchEpoch += 1;
  document.removeEventListener("pointerdown", onDocumentPointerDown, true);
  document.removeEventListener("keydown", onDocumentKeydown);
});
</script>

<template>
  <div
    ref="rootRef"
    v-show="active"
    class="team-member-tab"
    data-test="team-member-tab"
    :data-tab-id="tabId"
    :data-member-state="memberState"
    @focusin="onFocusIn"
    @focusout="onFocusOut"
  >
    <header class="team-member-head" data-test="team-member-header">
      <span class="team-member-avatar-wrap" data-test="team-member-avatar">
        <BotAvatar
          :avatar="avatar"
          :driver="driver"
          :name="memberLabel"
          :size="22"
          static
        />
        <TeamMemberStatusIcon
          class="team-member-avatar-status"
          :state="memberState"
          data-test="team-member-header-status-icon"
        />
      </span>
      <span class="team-member-identity">
        <span class="team-member-name" data-test="team-member-name" :title="memberLabel">{{ memberLabel }}</span>
        <span class="team-member-meta" data-test="team-member-meta"><span class="team-member-status" data-test="team-member-status" :data-state="memberState">{{ tr(`status.${memberState}`) }}</span><span class="team-member-meta-sep" aria-hidden="true"> · </span><span class="team-member-type" data-test="team-member-type" :data-role="memberRoleName || undefined">{{ memberTypeLabel }}</span><template v-if="memberReadOnly"><span class="team-member-meta-sep" aria-hidden="true"> · </span><span class="team-member-readonly" data-test="team-member-readonly">{{ tr("readOnly") }}</span></template><template v-if="multiMachineEnabled && memberIsRemote"><span class="team-member-meta-sep" aria-hidden="true"> · </span><span class="team-member-machine" data-test="team-member-machine" :title="memberMachineLabel"><WifiOff v-if="memberMachineOffline" :size="11" data-test="team-member-machine-offline" :aria-label="tr('remote.offline')" /><Monitor v-else :size="11" aria-hidden="true" /><span>{{ memberMachineLabel }}</span></span></template></span>
      </span>
      <span class="team-member-actions">
        <button
          type="button"
          class="team-member-icon-button"
          data-test="team-member-open-main"
          :aria-label="tr('openMain')"
          :title="`${tr('openMain')} — ${tr('openMainHint')}`"
          @click="openMain"
        >
          <ArrowUpRight :size="15" aria-hidden="true" />
        </button>
        <button
          ref="menuButton"
          type="button"
          class="team-member-icon-button team-member-menu-button"
          data-test="team-member-menu"
          :aria-label="tr('more')"
          :title="tr('more')"
          aria-haspopup="menu"
          :aria-expanded="menuOpen"
          @click.stop="toggleMenu"
        >
          <MoreHorizontal :size="16" aria-hidden="true" />
        </button>
      </span>
      <div
        v-if="menuOpen"
        ref="menuRef"
        class="team-member-menu"
        role="menu"
        data-test="team-member-menu-list"
        tabindex="-1"
      >
        <button
          type="button"
          role="menuitem"
          class="team-member-menu-item"
          data-test="team-member-menu-role"
          @click="openRoleDialog"
        >{{ tr("roleInfo.menu") }}</button>
        <button
          v-if="isRunning"
          type="button"
          role="menuitem"
          class="team-member-menu-item"
          data-test="team-member-menu-stop"
          :disabled="stopping"
          @click="stopCurrentTurn"
        >{{ stopping ? tr("stopping") : tr("stopTurn") }}</button>
        <button
          type="button"
          role="menuitem"
          class="team-member-menu-item"
          data-test="team-member-menu-detach"
          :disabled="detaching"
          @click="requestDetach"
        >{{ detaching ? tr("detaching") : tr("detach") }}</button>
      </div>
    </header>

    <p v-if="error" class="team-member-error" role="alert" data-test="team-member-error">
      <span>{{ error }}</span>
      <button
        type="button"
        class="team-member-retry"
        data-test="team-member-retry"
        :disabled="memberLoading"
        @click="retryMemberLoad"
      >{{ tr("retry") }}</button>
    </p>
    <p v-if="memberMachineOffline" class="team-member-note team-member-offline" role="status" data-test="team-member-offline">
      <WifiOff :size="13" aria-hidden="true" />
      <span>{{ tr("remote.memberOffline") }}</span>
      <button
        v-if="!error"
        type="button"
        class="team-member-retry"
        data-test="team-member-retry"
        :disabled="memberLoading"
        @click="retryMemberLoad"
      >{{ tr("retry") }}</button>
    </p>
    <p
      v-if="archived || (memberMissing && !error)"
      class="team-member-note"
      role="status"
      data-test="team-member-unavailable"
    >{{ archived ? tr("archived") : tr("unavailable") }}</p>

    <div class="team-member-pane" data-test="team-member-pane">
      <ThreadPane
        v-if="memberScope"
        :key="`${memberScope.instanceId}:${memberScope.threadId}`"
        :scope="memberScope"
        :store="store"
        :locale="locale"
        :auto-load="false"
        :shortcut-active="active && memberFocused"
        :hide-header="true"
        @open="emit('openScope', $event)"
        @deleted="onMemberGone"
        @removed="onMemberGone"
      />
    </div>

    <TeamMemberDetachDialog
      v-if="detachDialogOpen"
      :member-name="memberLabel"
      :locale="locale"
      :busy="detaching"
      :error="detachDialogError"
      @cancel="cancelDetachDialog"
      @keep="confirmDetach(false)"
      @stop="confirmDetach(true)"
    />
    <TeamMemberRoleDialog
      v-if="roleDialogOpen"
      :store="store"
      :scope="memberScope"
      :team-scope="leadScope"
      :member="member"
      :locale="locale"
      :return-focus="menuButton"
      @close="closeRoleDialog"
    />
  </div>
</template>

<style scoped>
.team-member-tab {
  position: relative;
  display: flex;
  min-width: 0;
  min-height: 0;
  height: 100%;
  flex-direction: column;
  color: var(--fg);
}
.team-member-head {
  position: relative;
  display: flex;
  min-width: 0;
  min-height: 40px;
  flex: none;
  align-items: center;
  gap: 0.5rem;
  padding: 0 0.5rem;
  border-bottom: 1px solid var(--hairline);
  background: var(--surface);
}
.team-member-avatar-wrap {
  position: relative;
  display: grid;
  width: 22px;
  height: 22px;
  flex: none;
  place-items: center;
}
.team-member-avatar-status { position: absolute; right: -4px; bottom: -4px; }
.team-member-identity {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 0.0625rem;
  line-height: 1.15;
}
.team-member-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 0.8125rem;
  font-weight: 600;
}
.team-member-meta {
  display: flex;
  min-width: 0;
  max-width: 100%;
  flex-wrap: wrap;
  align-items: center;
  column-gap: 0.25rem;
  row-gap: 0.0625rem;
  overflow: hidden;
  color: var(--fg-muted);
  font-size: 0.6875rem;
}
.team-member-status { white-space: nowrap; }
.team-member-status[data-state="running"] { color: rgb(var(--c-run)); }
.team-member-status[data-state="needs_approval"] { color: rgb(var(--c-warn)); }
.team-member-status[data-state="failed"] { color: rgb(var(--c-danger-text)); }
.team-member-status[data-state="completed"] { color: rgb(var(--c-run)); }
.team-member-type {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.team-member-meta-sep { flex: none; color: var(--fg-muted); }
.team-member-readonly {
  flex: none;
  color: var(--fg-muted);
  white-space: nowrap;
}
.team-member-machine {
  display: inline-flex;
  min-width: 0;
  max-width: 100%;
  flex: 0 1 auto;
  align-items: center;
  gap: 0.1875rem;
  overflow: hidden;
  color: var(--fg-muted);
  white-space: nowrap;
}
.team-member-machine > span {
  max-width: 7.5rem;
  overflow: hidden;
  text-overflow: ellipsis;
}
.team-member-machine svg { flex: none; }
.team-member-offline { display: flex; align-items: flex-start; gap: 0.3125rem; }
.team-member-offline svg { flex: none; margin-top: 0.0625rem; }
.team-member-actions { display: flex; flex: none; align-items: center; gap: 0.125rem; }
.team-member-icon-button {
  display: grid;
  width: 24px;
  height: 24px;
  flex: none;
  place-items: center;
  border: 0;
  border-radius: var(--r-btn);
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
  transition: background var(--dur-micro) var(--ease), color var(--dur-micro) var(--ease);
}
.team-member-icon-button:hover { background: var(--fill-hover); color: var(--fg); }
.team-member-icon-button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.team-member-menu {
  position: absolute;
  top: calc(100% + 0.25rem);
  right: 0.375rem;
  z-index: 20;
  display: grid;
  min-width: 10rem;
  padding: 0.25rem;
  border: 1px solid var(--hairline);
  border-radius: var(--r-menu);
  background: var(--raised);
  box-shadow: var(--shadow-press);
}
.team-member-menu-item {
  min-height: 30px;
  padding: 0.375rem 0.5rem;
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  color: var(--fg);
  font: inherit;
  font-size: 0.75rem;
  text-align: left;
  cursor: pointer;
}
.team-member-menu-item:hover:not(:disabled) { background: var(--fill-hover); }
.team-member-menu-item:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.team-member-menu-item:disabled { opacity: 0.5; cursor: default; }
.team-member-error,
.team-member-note {
  margin: 0;
  padding: 0.5rem 0.625rem;
  border-bottom: 1px solid var(--hairline);
  font-size: 0.75rem;
  line-height: 1.45;
}
.team-member-error,
.team-member-offline {
  display: flex;
  min-width: 0;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.25rem 0.5rem;
}
.team-member-error { background: var(--surface); color: rgb(var(--c-danger-text)); }
.team-member-note { background: var(--surface); color: var(--fg-muted); }
.team-member-retry {
  display: inline-flex;
  min-height: 1.75rem;
  min-width: 1.75rem;
  flex: none;
  align-items: center;
  justify-content: center;
  padding: 0 0.25rem;
  border: 0;
  background: transparent;
  color: rgb(var(--c-accent-text));
  font: inherit;
  font-size: 0.6875rem;
  text-decoration: underline;
  cursor: pointer;
}
.team-member-retry:hover:not(:disabled) { color: var(--fg); }
.team-member-retry:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.team-member-retry:disabled { opacity: 0.5; cursor: default; }
.team-member-pane {
  display: flex;
  min-width: 0;
  min-height: 0;
  flex: 1;
}
.team-member-pane > * {
  min-width: 0;
  min-height: 0;
  flex: 1;
}
@media (max-width: 639px) {
  .team-member-retry { min-height: 44px; min-width: 44px; padding: 0 0.5rem; }
}
@media (pointer: coarse) {
  .team-member-icon-button { width: 44px; height: 44px; }
  .team-member-head { min-height: 44px; }
  .team-member-menu-item { min-height: 44px; }
  .team-member-retry { min-height: 44px; min-width: 44px; padding: 0 0.5rem; }
}
@media (prefers-reduced-motion: reduce) {
  .team-member-icon-button { transition: none; }
}
</style>
