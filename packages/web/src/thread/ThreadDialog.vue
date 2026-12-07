<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from "vue";
import { LoaderCircle, Search, X } from "lucide-vue-next";
import type { Policy, Thread, ThreadKind } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, ThreadScope, ThreadRuntimeModels } from "./store";
import { useThreadStore } from "./store";
import { ThreadRpcError } from "./transport";
import { resolveThreadLocale, threadText, type ThreadLocale, type ThreadTextKey } from "./text";
import { displayInstanceName, ensureInstanceNames } from "./instance-name";
import AgentPicker, { type AgentOption } from "../components/AgentPicker.vue";
import ModelPicker from "../components/ModelPicker.vue";
import SelectMenu, { type SelectGroup } from "../components/SelectMenu.vue";
import BotAvatarEditor from "../components/BotAvatarEditor.vue";
import { rememberThreadAvatar, type BotAvatarState } from "../lib/bot-avatar-state";
import type { BotAvatarConfig } from "../lib/bot-avatar/types";
import { rpcUnavailable } from "../lib/attachments";
import PluginSlot from "./PluginSlot.vue";
import {
  formatNativeSessionTime,
  nativeSessionMatches,
  normalizeNativeSessions,
  type NativeSessionAttachResult,
  type NativeSessionList,
  type NativeSessionSummary,
} from "../lib/native-sessions";

type CreateKind = ThreadKind;

const props = defineProps<{
  open: boolean;
  kind: CreateKind;
  instanceId?: string;
  store?: ThreadEngine;
  locale?: ThreadLocale | string;
}>();

const emit = defineEmits<{
  close: [];
  created: [payload: { thread: Thread; scope: ThreadScope }];
}>();

const store: ThreadEngine = props.store ?? useThreadStore();
const t = (key: ThreadTextKey) => threadText(key, resolveThreadLocale(props.locale));
const instanceId = ref(props.instanceId ?? "");
const executionInstanceId = ref("");
const title = ref("");
const agent = ref("");
const model = ref("");
const effort = ref("");
const workspaceId = ref("");
const botId = ref("");
const groupId = ref("");
const memberIds = ref("");
const persona = ref("");
const avatar = ref<BotAvatarConfig | undefined>();
const avatarPreviewState = ref<BotAvatarState>("idle");
const instructions = ref("");
const policy = reactive<Policy>({
  routing: "lead",
  collaboration: "roundtable",
  memory: "on",
  isolation: "worktree",
});
const loading = ref(false);
const loadingModels = ref(false);
const submitting = ref(false);
const error = ref<string | null>(null);
const agentOptions = ref<AgentOption[]>([]);
const workspaceOptions = ref<Array<{ id: string; name: string; cwd: string }>>([]);
const modelOptions = ref<ThreadRuntimeModels>([]);
const effortOptions = ref<string[]>([]);
const createdThread = ref<Thread | null>(null);
const mode = ref<"create" | "attach">("create");
const nativeSessions = ref<NativeSessionSummary[]>([]);
const nativeSearch = ref("");
const nativeLoading = ref(false);
const nativeError = ref<string | null>(null);
const nativeUnavailable = ref(false);
const nativeUnsupported = ref(false);
const nativeSupported = ref(true);
const selectedNative = ref<string | null>(null);
const nativeNextCursor = ref<string | undefined>();
let nativeEpoch = 0;
let attachEpoch = 0;
let suppressSelectionWatch = false;
let modelProbeEpoch = 0;
let refreshEpoch = 0;

const targetInstance = computed(() => instanceId.value || props.instanceId || "");
const effectiveInstance = computed(() => executionInstanceId.value || targetInstance.value);
const machineOptions = computed(() => {
  const ids = new Set<string>();
  if (instanceId.value) ids.add(instanceId.value);
  for (const instance of store.data.remoteInstances) ids.add(instance.instanceId);
  return [...ids];
});
const onlineMachines = computed(() =>
  new Set(store.data.remoteInstances.filter((instance) => instance.online).map((instance) => instance.instanceId)),
);
const workspaces = computed(() => workspaceOptions.value);
const models = computed<ThreadRuntimeModels>(() => modelOptions.value);
const efforts = computed(() => effortOptions.value);
const selectedAgent = computed(() => agentOptions.value.find((option) => option.name === agent.value));
const modelCandidates = computed(() => selectedAgent.value?.modelCandidates ?? []);
const effortGroups = computed<SelectGroup[]>(() => [{
  options: [
    { value: "", label: t("defaultOption"), testId: "effort-option-default" },
    ...efforts.value.map((effort) => ({ value: effort, label: effort, testId: "effort-option" })),
  ],
}]);
const isGroup = computed(() => props.kind === "group");
const isDirect = computed(() => props.kind === "direct");
const canAttachNative = computed(() => props.kind === "session");
const filteredNativeSessions = computed(() =>
  nativeSessions.value.filter((session) => nativeSessionMatches(session, nativeSearch.value)),
);
const selectedNativeSession = computed(() =>
  nativeSessions.value.find((session) => session.sessionId === selectedNative.value),
);
const nativeActionAvailable = computed(() =>
  mode.value === "attach"
  && nativeSupported.value
  && !nativeUnavailable.value
  && !nativeUnsupported.value
  && !nativeLoading.value
  && Boolean(selectedNativeSession.value)
  && Boolean(effectiveInstance.value && agent.value.trim() && workspaceId.value.trim())
  && !submitting.value,
);
const dialogTitle = computed(() => {
  if (props.kind === "session") return t("kindSession");
  if (props.kind === "direct") return t("kindDirect");
  if (props.kind === "group") return t("kindGroup");
  return t("kindTopic");
});
const dialogEyebrow = computed(() => props.kind === "direct" ? t("newBot") : t("dialogEyebrow"));
const canCreate = computed(() =>
  mode.value === "attach"
    ? nativeActionAvailable.value
    : Boolean(targetInstance.value && agent.value.trim() && workspaceId.value.trim() && !submitting.value),
);

function resetDraft(): void {
  title.value = "";
  agent.value = "";
  model.value = "";
  effort.value = "";
  workspaceId.value = "";
  botId.value = "";
  groupId.value = "";
  memberIds.value = "";
  persona.value = "";
  avatar.value = undefined;
  avatarPreviewState.value = "idle";
  instructions.value = "";
  createdThread.value = null;
  modelOptions.value = [];
  effortOptions.value = [];
  modelProbeEpoch++;
  refreshEpoch++;
  mode.value = "create";
  attachEpoch++;
  nativeEpoch++;
  nativeSessions.value = [];
  nativeSearch.value = "";
  nativeLoading.value = false;
  nativeError.value = null;
  nativeUnavailable.value = false;
  nativeUnsupported.value = false;
  nativeSupported.value = true;
  nativeNextCursor.value = undefined;
  selectedNative.value = null;
  submitting.value = false;
  loadingModels.value = false;
  policy.routing = "lead";
  policy.collaboration = "roundtable";
  policy.memory = "on";
  policy.isolation = "worktree";
  error.value = null;
}

async function loadModels(): Promise<void> {
  const epoch = ++modelProbeEpoch;
  const instance = targetInstance.value;
  const target = executionInstanceId.value || instance;
  const agentName = agent.value.trim();
  const workspace = workspaceId.value.trim();
  if (!target || !agentName || !workspace) {
    modelOptions.value = [];
    effortOptions.value = [];
    model.value = "";
    effort.value = "";
    loadingModels.value = false;
    return;
  }
  loadingModels.value = true;
  try {
    const loadedModels = await store.loadExecutionModels(instance, target, agentName, workspace);
    if (epoch !== modelProbeEpoch) return;
    modelOptions.value = loadedModels;
    try {
      const capabilities = await store.loadExecutionCapabilities(instance, target, agentName, workspace);
      if (epoch !== modelProbeEpoch) return;
      effortOptions.value = Object.keys(capabilities.efforts ?? {});
    } catch {
      // Keep the last known effort list when a refresh probe is unavailable.
    }
  } catch (cause) {
    if (epoch !== modelProbeEpoch) return;
    // A cold runtime without an active probe is expected before any session runs;
    // model selection is optional and must not block or alarm the creation form.
    if (!(cause instanceof ThreadRpcError && cause.code === "runtime-probe-unavailable")) {
      error.value = cause instanceof Error ? cause.message : String(cause);
    }
  } finally {
    if (epoch === modelProbeEpoch) loadingModels.value = false;
  }
}

async function refreshTarget(initial: boolean): Promise<void> {
  const epoch = ++refreshEpoch;
  if (mode.value === "attach") {
    nativeEpoch++;
    nativeSessions.value = [];
    nativeNextCursor.value = undefined;
    selectedNative.value = null;
  }
  const target = executionInstanceId.value || targetInstance.value;
  if (!target) return;
  loading.value = true;
  error.value = null;
  try {
    agentOptions.value = [];
    workspaceOptions.value = [];
    if (!initial) {
      agent.value = "";
      workspaceId.value = "";
      model.value = "";
      effort.value = "";
    }
    const [agentsResult, workspacesResult] = await Promise.allSettled([
      store.loadRemoteAgents(target),
      store.loadInstanceWorkspaces(targetInstance.value, target),
    ]);
    if (epoch !== refreshEpoch) return;
    const loadedAgents = agentsResult.status === "fulfilled" ? agentsResult.value : [];
    const loadedWorkspaces = workspacesResult.status === "fulfilled" ? workspacesResult.value : [];
    agentOptions.value = loadedAgents;
    workspaceOptions.value = loadedWorkspaces;
    suppressSelectionWatch = true;
    if (initial || !loadedAgents.some((option) => option.name === agent.value)) {
      agent.value = loadedAgents[0]?.name ?? "";
    }
    if (initial || !loadedWorkspaces.some((option) => option.id === workspaceId.value)) {
      workspaceId.value = loadedWorkspaces[0]?.id ?? "";
    }
    suppressSelectionWatch = false;
    if (agentsResult.status === "rejected") {
      const cause = agentsResult.reason;
      error.value = cause instanceof Error ? cause.message : String(cause);
    } else if (workspacesResult.status === "rejected") {
      const cause = workspacesResult.reason;
      error.value = cause instanceof Error ? cause.message : String(cause);
    }
    // Agents and workspaces are enough to create. Model probing is optional and
    // can take seconds on a cold runtime, so it must not hold the primary button.
    loading.value = false;
    if (mode.value === "attach" && epoch === refreshEpoch) void loadNativeSessions();
    await loadModels();
  } catch (cause) {
    if (epoch === refreshEpoch) error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (epoch === refreshEpoch) {
      suppressSelectionWatch = false;
      loading.value = false;
    }
  }
}

async function loadNativeSessions(cursor?: string): Promise<void> {
  const append = Boolean(cursor);
  const epoch = ++nativeEpoch;
  nativeError.value = null;
  if (!append) {
    nativeSessions.value = [];
    nativeNextCursor.value = undefined;
    selectedNative.value = null;
    nativeUnavailable.value = false;
    nativeUnsupported.value = false;
    nativeSupported.value = true;
  }
  const instance = effectiveInstance.value;
  if (!canAttachNative.value || !instance || !agent.value.trim() || !workspaceId.value.trim()) {
    nativeSessions.value = [];
    nativeNextCursor.value = undefined;
    nativeLoading.value = false;
    return;
  }
  nativeLoading.value = true;
  try {
    const result = await store.rpc<NativeSessionList>("plugin.native_sessions.list", {
      instanceId: instance,
      agent: agent.value.trim(),
      workspace: workspaceId.value.trim(),
      ...(cursor ? { cursor } : {}),
    }, { instanceId: instance });
    if (epoch !== nativeEpoch) return;
    const normalized = normalizeNativeSessions(result);
    nativeSessions.value = append
      ? [...nativeSessions.value, ...normalized.sessions.filter((session) =>
        !nativeSessions.value.some((existing) => existing.sessionId === session.sessionId))]
      : normalized.sessions;
    nativeNextCursor.value = normalized.nextCursor && normalized.nextCursor !== cursor
      ? normalized.nextCursor
      : undefined;
    nativeSupported.value = normalized.supported;
    nativeUnsupported.value = !normalized.supported;
    nativeUnavailable.value = false;
  } catch (cause) {
    if (epoch !== nativeEpoch) return;
    if (!append) nativeSessions.value = [];
    if (rpcUnavailable(cause)) {
      nativeUnavailable.value = true;
      nativeUnsupported.value = false;
      nativeSupported.value = true;
    } else {
      nativeError.value = cause instanceof Error ? cause.message : t("attachNativeFailed");
    }
  } finally {
    if (epoch === nativeEpoch) nativeLoading.value = false;
  }
}

function attachSnapshot(): string {
  return [
    props.open ? "open" : "closed",
    effectiveInstance.value,
    agent.value.trim(),
    workspaceId.value.trim(),
    selectedNative.value ?? "",
  ].join("\u0000");
}

watch(mode, (value) => {
  attachEpoch++;
  if (!props.open) return;
  if (value === "attach") void loadNativeSessions();
  else {
    nativeEpoch++;
    nativeSessions.value = [];
    nativeSearch.value = "";
    nativeError.value = null;
    nativeUnavailable.value = false;
    nativeUnsupported.value = false;
    nativeSupported.value = true;
    nativeNextCursor.value = undefined;
    selectedNative.value = null;
    nativeLoading.value = false;
  }
});

async function attachNativeSession(): Promise<void> {
  if (submitting.value || !nativeActionAvailable.value) return;
  const session = selectedNativeSession.value;
  const instance = effectiveInstance.value;
  if (!session || !instance) return;
  const snapshot = attachSnapshot();
  const epoch = ++attachEpoch;
  submitting.value = true;
  error.value = null;
  try {
    const result = await store.rpc<NativeSessionAttachResult>("plugin.native_sessions.attach", {
      instanceId: instance,
      agent: agent.value.trim(),
      workspace: workspaceId.value.trim(),
      agentSessionId: session.sessionId,
      ...(title.value.trim() ? { title: title.value.trim() } : {}),
      ...(model.value.trim() ? { model: model.value.trim() } : {}),
      ...(effort.value.trim() ? { effort: effort.value.trim() } : {}),
    }, { instanceId: instance });
    // A late response belongs to the target that was visible when the call
    // started. Never open it after the dialog moved or closed.
    if (epoch !== attachEpoch || snapshot !== attachSnapshot()) return;
    const thread = result.thread as Thread;
    if (!thread || typeof thread.id !== "string") throw new Error("The Agent returned no Thread.");
    store.rememberThread(thread, instance);
    const scope: ThreadScope = { instanceId: instance, threadId: thread.id };
    emit("created", { thread, scope });
    emit("close");
  } catch (cause) {
    if (epoch !== attachEpoch) return;
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (epoch === attachEpoch) submitting.value = false;
  }
}

async function initialize(): Promise<void> {
  resetDraft();
  loading.value = true;
  try {
    await store.loadRemoteInstances(true);
    if (!instanceId.value) instanceId.value = props.instanceId ?? store.data.remoteInstances[0]?.instanceId ?? "";
    executionInstanceId.value = instanceId.value;
    await refreshTarget(true);
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    loading.value = false;
  }
}

onMounted(() => { void ensureInstanceNames(store); });

watch(() => props.open, (open) => {
  if (open) void initialize();
  else {
    attachEpoch++;
    nativeEpoch++;
  }
}, { immediate: true });

watch(executionInstanceId, (value, previous) => {
  if (props.open && previous && value !== previous) void refreshTarget(false);
});

watch(workspaceId, () => {
  if (props.open && !suppressSelectionWatch) {
    void loadModels();
    if (mode.value === "attach") void loadNativeSessions();
  }
}, { flush: "sync" });

watch(agent, (value, previous) => {
  if (suppressSelectionWatch || value === previous) return;
  model.value = "";
  effort.value = "";
  modelOptions.value = [];
  effortOptions.value = [];
  modelProbeEpoch++;
  if (mode.value === "attach") void loadNativeSessions();
}, { flush: "sync" });

function parseMemberIds(): string[] {
  return [...new Set(memberIds.value.split(/[\s,]+/).map((value) => value.trim()).filter(Boolean))];
}

async function submit(): Promise<void> {
  if (submitting.value) return;
  if (mode.value === "attach") {
    if (!canCreate.value) return;
    await attachNativeSession();
    return;
  }
  if (!canCreate.value) return;
  submitting.value = true;
  error.value = null;
  try {
    const target = executionInstanceId.value || targetInstance.value;
    const thread = createdThread.value ?? await store.createThread({
      instanceId: targetInstance.value,
      kind: props.kind,
      ...(agent.value.trim() ? { agent: agent.value.trim() } : {}),
      ...(workspaceId.value.trim() ? { workspace: workspaceId.value.trim() } : {}),
      ...(title.value.trim() ? { title: title.value.trim() } : {}),
      ...(isDirect.value && botId.value.trim() ? { botId: botId.value.trim() } : {}),
      ...(isGroup.value && groupId.value.trim() ? { groupId: groupId.value.trim() } : {}),
      ...(target === targetInstance.value ? {} : { executionInstanceId: target }),
    });
    createdThread.value = thread;
    const scope: ThreadScope = { instanceId: targetInstance.value, threadId: thread.id };

    if (model.value.trim() || effort.value.trim()) {
      await store.switchSet(scope, {
        agent: agent.value.trim(),
        ...(model.value.trim() ? { model: model.value.trim() } : {}),
        ...(effort.value.trim() ? { effort: effort.value.trim() } : {}),
        ...(target === targetInstance.value ? {} : { executionInstanceId: target }),
      }, thread.revision);
    }

    if (isDirect.value && (persona.value || avatar.value || instructions.value)) {
      const updated = await store.updateThread(scope, {
        settings: {
          ...(persona.value ? { persona: persona.value } : {}),
          ...(avatar.value ? { avatar: { ...avatar.value } } : { avatar: null }),
          ...(instructions.value ? { instructions: instructions.value } : {}),
        },
      });
      rememberThreadAvatar(updated.id, avatar.value, updated.revision);
    }

    if (isGroup.value) {
      for (const memberId of parseMemberIds()) {
        await store.mutateParticipant(scope, { action: "add", botId: memberId });
      }
      await store.updatePolicy(scope, {
        routing: policy.routing,
        collaboration: policy.collaboration,
        memory: policy.memory,
        isolation: policy.isolation,
      });
    }

    emit("created", { thread, scope });
    emit("close");
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    submitting.value = false;
  }
}

function close(): void {
  if (!submitting.value) emit("close");
}

type ThreadDraftPatch = {
  instanceId?: string;
  executionInstanceId?: string;
  agent?: string;
  model?: string;
  effort?: string;
  workspaceId?: string;
  title?: string;
  botId?: string;
  groupId?: string;
  memberIds?: string;
  persona?: string;
  instructions?: string;
  avatar?: BotAvatarConfig;
  policy?: Partial<Policy>;
};

function setDraft(patch: ThreadDraftPatch): void {
  if (patch.instanceId !== undefined) instanceId.value = patch.instanceId;
  if (patch.executionInstanceId !== undefined) executionInstanceId.value = patch.executionInstanceId;
  if (patch.agent !== undefined) agent.value = patch.agent;
  if (patch.model !== undefined) model.value = patch.model;
  if (patch.effort !== undefined) effort.value = patch.effort;
  if (patch.workspaceId !== undefined) workspaceId.value = patch.workspaceId;
  if (patch.title !== undefined) title.value = patch.title;
  if (patch.botId !== undefined) botId.value = patch.botId;
  if (patch.groupId !== undefined) groupId.value = patch.groupId;
  if (patch.memberIds !== undefined) memberIds.value = patch.memberIds;
  if (patch.persona !== undefined) persona.value = patch.persona;
  if (patch.instructions !== undefined) instructions.value = patch.instructions;
  if (patch.avatar !== undefined) avatar.value = patch.avatar;
  if (patch.policy) Object.assign(policy, patch.policy);
}

const overrideContext = computed(() => ({
  store,
  open: props.open,
  kind: props.kind,
  locale: props.locale,
  draft: {
    instanceId: instanceId.value,
    executionInstanceId: executionInstanceId.value,
    agent: agent.value,
    model: model.value,
    effort: effort.value,
    workspaceId: workspaceId.value,
    title: title.value,
    botId: botId.value,
    groupId: groupId.value,
    memberIds: memberIds.value,
    persona: persona.value,
    instructions: instructions.value,
    avatar: avatar.value,
    policy: { ...policy },
  },
  mode: mode.value,
  canCreate: canCreate.value,
  loading: loading.value,
  submitting: submitting.value,
  error: error.value,
  agents: agentOptions.value,
  workspaces: workspaceOptions.value,
  models: modelOptions.value,
  efforts: effortOptions.value,
  nativeSessions: filteredNativeSessions.value,
  selectedNative: selectedNative.value,
  nativeUnavailable: nativeUnavailable.value,
  nativeUnsupported: nativeUnsupported.value,
  close,
  refresh: initialize,
  submit,
  attachNativeSession,
  setMode: (next: typeof mode.value) => { mode.value = next; },
  setDraft,
}));
const overrideContextKey = computed(() => JSON.stringify({
  open: props.open,
  kind: props.kind,
  instanceId: instanceId.value,
  executionInstanceId: executionInstanceId.value,
  agent: agent.value,
  model: model.value,
  effort: effort.value,
  workspaceId: workspaceId.value,
  title: title.value,
  mode: mode.value,
  loading: loading.value,
  submitting: submitting.value,
  error: error.value,
  agents: agentOptions.value.length,
  workspaces: workspaceOptions.value.length,
  native: nativeSessions.value.length,
  selectedNative: selectedNative.value,
}));
</script>

<template>
  <PluginSlot v-if="open" name="thread-dialog" replace :context="overrideContext" :context-key="overrideContextKey">
  <div v-if="open" class="thread-dialog-backdrop" data-test="thread-dialog" @click.self="close" @keydown.esc="close">
    <section class="thread-dialog" role="dialog" aria-modal="true" :aria-label="t('newThreadAria')">
      <header class="thread-dialog-header">
        <div>
          <p class="thread-dialog-eyebrow">{{ dialogEyebrow }}</p>
          <h2 class="thread-dialog-title">{{ dialogTitle }}</h2>
        </div>
        <button type="button" class="thread-dialog-close" data-test="thread-dialog-close" aria-label="Close" :disabled="submitting" @click="close">
          <X :size="18" />
        </button>
      </header>

      <form class="thread-dialog-body" @submit.prevent="submit">
        <p v-if="error" class="thread-dialog-error" role="alert">{{ error }}</p>

        <div v-if="canAttachNative" class="thread-dialog-modes" role="tablist" :aria-label="t('attachNativeTitle')">
          <button
            type="button"
            role="tab"
            data-test="thread-dialog-mode-create"
            :aria-selected="mode === 'create'"
            :class="{ 'is-active': mode === 'create' }"
            :disabled="submitting"
            @click="mode = 'create'"
          >{{ t('createMode') }}</button>
          <button
            type="button"
            role="tab"
            data-test="thread-dialog-mode-attach"
            :aria-selected="mode === 'attach'"
            :class="{ 'is-active': mode === 'attach' }"
            :disabled="submitting"
            @click="mode = 'attach'"
          >{{ t('attachMode') }}</button>
        </div>

        <label class="thread-field">
          <span>{{ t('instance') }}</span>
          <select v-model="instanceId" data-test="thread-dialog-instance" :disabled="Boolean(props.instanceId) || submitting" @change="executionInstanceId = instanceId">
            <option v-for="id in machineOptions" :key="id" :value="id" :title="id">{{ displayInstanceName(store, id) }}</option>
          </select>
        </label>

        <label class="thread-field">
          <span>{{ t('executionMachine') }}</span>
          <select v-model="executionInstanceId" data-test="thread-dialog-execution" :disabled="submitting">
            <option v-for="id in machineOptions" :key="id" :value="id" :title="id" :disabled="!onlineMachines.has(id) && id !== targetInstance">
              {{ displayInstanceName(store, id) }}
            </option>
          </select>
        </label>

        <label class="thread-field">
          <span>{{ t('agent') }}</span>
          <AgentPicker v-model="agent" :agents="agentOptions" :loading="loading" :disabled="submitting" data-test="thread-dialog-agent" :locale="locale" @select="loadModels" @commit="loadModels" />
        </label>

        <label class="thread-field">
          <span>{{ t('workspace') }}</span>
          <select v-model="workspaceId" data-test="thread-dialog-workspace" :disabled="submitting">
            <option value="" disabled>{{ t('selectWorkspace') }}</option>
            <option v-for="workspace in workspaces" :key="workspace.id" :value="workspace.id">{{ workspace.name }} — {{ workspace.cwd }}</option>
          </select>
        </label>

        <section v-if="mode === 'attach'" class="thread-native-sessions" data-test="thread-native-sessions">
          <p class="thread-native-hint">{{ t('attachNativeHint') }}</p>
          <label class="thread-native-search">
            <Search :size="14" aria-hidden="true" />
            <input
              v-model="nativeSearch"
              type="search"
              data-test="thread-native-search"
              :placeholder="t('attachNativeSearch')"
              :aria-label="t('attachNativeSearch')"
              :disabled="submitting"
            />
          </label>
          <p v-if="nativeUnavailable" class="thread-native-note" data-test="thread-native-unavailable">
            {{ t('attachNativeUnavailable') }}
          </p>
          <p v-else-if="nativeUnsupported" class="thread-native-note" data-test="thread-native-unsupported">
            {{ t('attachNativeUnsupported') }}
          </p>
          <p v-else-if="nativeError" class="thread-native-note is-error" role="alert">{{ nativeError }}</p>
          <p v-else-if="nativeLoading" class="thread-native-note" role="status">
            <LoaderCircle :size="14" class="spinning" /> {{ t('attachNativeLoading') }}
          </p>
          <p v-else-if="!filteredNativeSessions.length" class="thread-native-note" data-test="thread-native-empty">
            {{ t('attachNativeEmpty') }}
          </p>
          <ul v-else class="thread-native-list" data-test="thread-native-list">
            <li v-for="session in filteredNativeSessions" :key="session.sessionId">
              <button
                type="button"
                class="thread-native-item"
                :class="{ 'is-selected': selectedNative === session.sessionId }"
                :aria-pressed="selectedNative === session.sessionId"
                :disabled="submitting"
                :data-test="`thread-native-session-${session.sessionId}`"
                @click="selectedNative = session.sessionId"
              >
                <span class="thread-native-item-title">{{ session.title || session.sessionId }}</span>
                <span v-if="session.summary" class="thread-native-item-summary">{{ session.summary }}</span>
                <span class="thread-native-item-meta">
                  <span v-if="session.updatedAt">{{ formatNativeSessionTime(session.updatedAt, locale === 'zh' ? 'zh' : 'en') }}</span>
                  <span v-if="session.cwd" :title="session.cwd">{{ session.cwd }}</span>
                  <span v-if="session.attachedThreadId" class="thread-native-attached">{{ t('attachNativeAttached') }}</span>
                </span>
              </button>
            </li>
          </ul>
          <button
            v-if="nativeNextCursor && !nativeLoading"
            type="button"
            class="thread-native-more"
            data-test="thread-native-more"
            :disabled="submitting"
            @click="loadNativeSessions(nativeNextCursor)"
          >{{ t('loadMore') }}</button>
        </section>

        <div class="thread-field-grid">
          <label class="thread-field">
            <span>{{ t('model') }}</span>
            <ModelPicker v-model="model" :models="models" :candidates="modelCandidates" :loading="loadingModels" :disabled="submitting" data-test="thread-dialog-model" :locale="locale" @refresh="loadModels" />
          </label>
          <label class="thread-field">
            <span>{{ t('effort') }}</span>
            <SelectMenu v-if="efforts.length" v-model="effort" :groups="effortGroups" :disabled="submitting" data-test="thread-dialog-effort" :aria-label="t('effort')" />
            <input v-else v-model="effort" data-test="thread-dialog-effort" :placeholder="t('defaultOption')" :disabled="submitting" />
          </label>
        </div>

        <label class="thread-field">
          <span>{{ t('title') }}</span>
          <input v-model="title" data-test="thread-dialog-title" maxlength="500" placeholder="Optional title" :disabled="submitting" />
        </label>

        <template v-if="isDirect">
          <label class="thread-field">
            <span>{{ t('botProfile') }}</span>
            <input v-model="botId" data-test="thread-dialog-bot" placeholder="Bot id (optional)" />
          </label>
          <label class="thread-field">
            <span>{{ t('persona') }}</span>
            <input v-model="persona" data-test="thread-dialog-persona" placeholder="Short persona" />
          </label>
          <div class="thread-field" data-test="thread-dialog-avatar">
            <span>{{ t('avatar') }}</span>
            <BotAvatarEditor v-model="avatar" :driver="agent" :name="title || botId" :preview-state="avatarPreviewState" @update:preview-state="avatarPreviewState = $event" />
          </div>
          <label class="thread-field">
            <span>{{ t('instructions') }}</span>
            <textarea v-model="instructions" data-test="thread-dialog-instructions" rows="3" placeholder="System instructions" />
          </label>
        </template>

        <template v-if="isGroup">
          <label class="thread-field">
            <span>{{ t('groupProfile') }}</span>
            <input v-model="groupId" data-test="thread-dialog-group" placeholder="Group id (optional)" />
          </label>
          <label class="thread-field">
            <span>{{ t('members') }}</span>
            <textarea v-model="memberIds" data-test="thread-dialog-members" rows="2" placeholder="Bot ids, separated by commas or spaces" />
          </label>
          <div class="thread-field-grid">
            <label class="thread-field">
              <span>{{ t('routing') }}</span>
              <select v-model="policy.routing" data-test="thread-dialog-routing">
                <option value="lead">{{ t('routingLead') }}</option>
                <option value="automatic">{{ t('routingAutomatic') }}</option>
                <option value="manual">{{ t('routingManual') }}</option>
              </select>
            </label>
            <label class="thread-field">
              <span>{{ t('collaboration') }}</span>
              <select v-model="policy.collaboration" data-test="thread-dialog-collaboration">
                <option value="none">{{ t('collaborationNone') }}</option>
                <option value="roundtable">{{ t('collaborationRoundtable') }}</option>
                <option value="dispatch">{{ t('collaborationDispatch') }}</option>
              </select>
            </label>
            <label class="thread-field">
              <span>{{ t('memory') }}</span>
              <select v-model="policy.memory" data-test="thread-dialog-memory">
                <option value="on">{{ t('memoryOn') }}</option>
                <option value="off">{{ t('memoryOff') }}</option>
              </select>
            </label>
            <label class="thread-field">
              <span>{{ t('isolation') }}</span>
              <select v-model="policy.isolation" data-test="thread-dialog-isolation">
                <option value="shared">{{ t('isolationShared') }}</option>
                <option value="dedicated">{{ t('isolationDedicated') }}</option>
                <option value="worktree">{{ t('isolationWorktree') }}</option>
              </select>
            </label>
          </div>
        </template>

        <footer class="thread-dialog-footer">
          <button type="button" class="thread-dialog-secondary" :disabled="submitting" @click="close">{{ t('cancel') }}</button>
          <button type="submit" class="thread-dialog-primary" data-test="thread-dialog-submit" :disabled="!canCreate">
            <LoaderCircle v-if="submitting || loading" :size="15" class="spinning" />
            {{ mode === 'attach' ? t('attachNativeAction') : submitting ? t('creating') : t('create') }}
          </button>
        </footer>
      </form>
    </section>
  </div>
  </PluginSlot>
</template>

<style scoped>
.thread-dialog-backdrop {
  position: fixed;
  inset: 0;
  z-index: 50;
  display: grid;
  place-items: center;
  padding: 1rem;
  background: color-mix(in srgb, var(--bg) 55%, transparent);
  backdrop-filter: blur(6px);
}
.thread-dialog {
  width: min(42rem, 100%);
  max-height: min(88vh, 56rem);
  overflow: auto;
  border: 1px solid var(--border);
  border-radius: 0.875rem;
  background: var(--surface);
  box-shadow: 0 1.5rem 4rem color-mix(in srgb, var(--bg) 60%, transparent);
}
.thread-dialog-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 1rem;
  padding: 1rem 1.125rem;
  border-bottom: 1px solid var(--border);
  position: sticky;
  top: 0;
  background: var(--surface);
  z-index: 1;
}
.thread-dialog-eyebrow {
  margin: 0 0 0.125rem;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
.thread-dialog-title {
  margin: 0;
  font-size: 1.125rem;
}
.thread-dialog-close {
  display: inline-grid;
  place-items: center;
  width: 1.875rem;
  height: 1.875rem;
  border: 0;
  border-radius: 0.5rem;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}
.thread-dialog-close:hover {
  background: var(--bg);
  color: var(--fg);
}
.thread-dialog-body {
  display: grid;
  gap: 0.75rem;
  padding: 1rem 1.125rem 1.125rem;
}
.thread-dialog-modes {
  display: inline-flex;
  justify-self: start;
  gap: 0.125rem;
  border: 1px solid var(--border);
  border-radius: 0.625rem;
  background: var(--bg);
  padding: 0.1875rem;
}
.thread-dialog-modes button {
  border: 0;
  border-radius: 0.4375rem;
  background: transparent;
  color: var(--fg-muted);
  padding: 0.3125rem 0.625rem;
  font: inherit;
  font-size: 0.75rem;
  font-weight: 600;
  cursor: pointer;
}
.thread-dialog-modes button.is-active {
  background: var(--surface);
  color: var(--fg);
  box-shadow: 0 1px 2px color-mix(in srgb, black 14%, transparent);
}
.thread-dialog-modes button:disabled {
  opacity: 0.55;
  cursor: default;
}
.thread-native-sessions {
  display: grid;
  gap: 0.5rem;
  min-width: 0;
  border: 1px solid var(--border);
  border-radius: 0.625rem;
  background: var(--bg);
  padding: 0.625rem;
}
.thread-native-hint,
.thread-native-note {
  margin: 0;
  color: var(--fg-muted);
  font-size: 0.75rem;
}
.thread-native-note {
  display: flex;
  align-items: center;
  gap: 0.375rem;
}
.thread-native-note.is-error {
  color: var(--danger);
}
.thread-native-search {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--surface);
  color: var(--fg-muted);
  padding: 0 0.5rem;
}
.thread-native-search input {
  width: 100%;
  min-width: 0;
  border: 0;
  background: transparent;
  color: var(--fg);
  padding: 0.4375rem 0;
  font: inherit;
  font-size: 0.8125rem;
  outline: none;
}
.thread-native-item:disabled {
  opacity: 0.6;
  cursor: default;
}
.thread-native-more {
  justify-self: start;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--surface);
  color: var(--fg);
  padding: 0.375rem 0.625rem;
  font: inherit;
  font-size: 0.75rem;
  font-weight: 600;
  cursor: pointer;
}
.thread-native-more:hover {
  background: var(--fill-hover);
}
.thread-native-more:disabled {
  opacity: 0.55;
  cursor: default;
}
.thread-native-list {
  display: grid;
  gap: 0.25rem;
  max-height: 16rem;
  overflow-y: auto;
  margin: 0;
  padding: 0;
  list-style: none;
}
.thread-native-item {
  display: grid;
  gap: 0.125rem;
  width: 100%;
  border: 1px solid transparent;
  border-radius: 0.5rem;
  background: var(--surface);
  color: var(--fg);
  padding: 0.4375rem 0.5rem;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.thread-native-item:hover {
  border-color: var(--border);
}
.thread-native-item.is-selected {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.thread-native-item-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 0.8125rem;
  font-weight: 600;
}
.thread-native-item-summary {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fg-muted);
  font-size: 0.75rem;
}
.thread-native-item-meta {
  display: flex;
  gap: 0.5rem;
  min-width: 0;
  color: var(--fg-muted);
  font-size: 0.6875rem;
}
.thread-native-item-meta span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.thread-native-attached {
  margin-left: auto;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent);
  padding: 0 0.375rem;
  font-weight: 700;
}
.thread-dialog-error {
  margin: 0;
  padding: 0.5rem 0.625rem;
  border-radius: 0.5rem;
  background: color-mix(in srgb, var(--danger) 12%, transparent);
  color: var(--danger);
  font-size: 0.8125rem;
}
.thread-field {
  display: grid;
  gap: 0.25rem;
  min-width: 0;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  font-weight: 600;
  letter-spacing: 0.03em;
  text-transform: uppercase;
}
.thread-field input,
.thread-field select,
.thread-field textarea {
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--bg);
  color: var(--fg);
  padding: 0.4375rem 0.5rem;
  font: inherit;
  font-size: 0.8125rem;
  letter-spacing: normal;
  text-transform: none;
}
.thread-field textarea {
  resize: vertical;
}
.thread-field input:focus,
.thread-field select:focus,
.thread-field textarea:focus {
  outline: 2px solid color-mix(in srgb, var(--accent) 45%, transparent);
  outline-offset: 1px;
}
.thread-field-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.75rem;
}
.thread-dialog-footer {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
  padding-top: 0.5rem;
}
.thread-dialog-footer button {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  border-radius: 0.5rem;
  padding: 0.4375rem 0.75rem;
  font: inherit;
  font-size: 0.8125rem;
  cursor: pointer;
}
.thread-dialog-secondary {
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--fg-muted);
}
.thread-dialog-primary {
  border: 1px solid var(--accent);
  background: var(--accent);
  color: var(--on-accent, white);
}
.thread-dialog-footer button:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}
.spinning {
  animation: spin 1s linear infinite;
}
@keyframes spin {
  to { transform: rotate(360deg); }
}
@media (max-width: 600px) {
  .thread-dialog-backdrop {
    padding: 0;
    align-items: end;
  }
  .thread-dialog {
    max-height: 92vh;
    border-radius: 1rem 1rem 0 0;
  }
  .thread-field-grid {
    grid-template-columns: 1fr;
  }
}
@media (prefers-reduced-motion: reduce) {
  .spinning { animation: none; }
}
</style>
