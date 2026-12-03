<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { X, AlertTriangle, FolderOpen } from "lucide-vue-next";
import { needsSetupCapability, type AgentCapabilityState, type NativeSessionDto } from "@ganglion/xacpx-relay-protocol";
import { useInstancesStore } from "../stores/instances";
import DialogShell from "./DialogShell.vue";
import UiButton from "./UiButton.vue";
import { navigateBack } from "../lib/mobile-back";
import { mergeEffortRefresh } from "../lib/capability-view";
import { genAlias, uniqueName, workspaceNameFromPath } from "../lib/session-form";
import { fmtDateTime } from "../lib/format";
import { isAdapterAuthError } from "../lib/adapter-auth-error";
import SelectMenu, { type SelectGroup } from "./SelectMenu.vue";
import ExecutionMachineSelect from "./ExecutionMachineSelect.vue";
import DirectoryPicker from "./DirectoryPicker.vue";
import ModelPicker from "./ModelPicker.vue";

// presetAgent / presetWorkspace: seed the pickers (group-header ＋ in the grouped
// sidebar prefills its own group). Still changeable — they only override the default
// first-option selection.
const props = defineProps<{ instanceId: string; instanceName: string; presetAgent?: string; presetWorkspace?: string }>();
const emit = defineEmits<{ created: [alias: string]; close: [] }>();

const { t } = useI18n();
const store = useInstancesStore();
const inst = computed(() => store.byId(props.instanceId));

const alias = ref("");
const executionInstanceId = ref("");
const executionAgents = ref<Array<{ name: string; driver: string }>>([]);
const executionAgentsLoading = ref(false);
const executionAgentsError = ref("");
let executionAgentsSeq = 0;
const agentValue = ref("");           // chosen agent NAME or un-configured driver
const sessionSource = ref<"new" | "native">("new"); // fresh transport session vs attach existing native session
const wsMode = ref<"existing" | "path">("existing");
const workspaceSel = ref("");
const workspacePath = ref("");
const browsing = ref(false);           // directory picker overlay (new-path mode)
// The picker emits confirm then close itself, but closing here too keeps the
// invariant local to the parent: a confirmed path always dismisses the picker.
function onBrowseConfirm(p: string): void {
  workspacePath.value = p;
  browsing.value = false;
}
const model = ref("");
const capability = ref<{ status: "loading" } | AgentCapabilityState>({ status: "loading" });
const carriedEfforts = ref<Array<{ id: string; name: string }>>([]);
let lastSettledCapability: AgentCapabilityState | undefined;
const capabilityRefreshing = ref(false);
const capabilityFailure = ref<{ message: string; recovery: string } | undefined>();
let capabilitySeq = 0;
const submitting = ref(false);
const error = ref("");
const loading = ref(true);

// Native ("agent-side") session attach: pick an existing acpx-owned rollout to resume.
const nativeSessions = ref<NativeSessionDto[]>([]);
const nativeSel = ref("");            // chosen agentSessionId
const nativeLoading = ref(false);
const nativeError = ref("");

onMounted(async () => {
  try {
    await store.loadFormOptions(props.instanceId);
  } catch (e) {
    error.value = e instanceof Error ? e.message : t("session.failedLoadOptions");
  } finally {
    loading.value = false;
  }
  // default selections — a preset (from the grouped sidebar's group ＋) wins when it
  // still exists in the loaded options; otherwise fall back to the first option.
  await loadExecutionAgents("", props.presetAgent);
  const workspaces = inst.value?.workspaces ?? [];
  workspaceSel.value =
    (props.presetWorkspace && workspaces.some((w) => w.name === props.presetWorkspace) ? props.presetWorkspace : undefined)
    ?? workspaces[0]?.name
    ?? "";
});

async function loadExecutionAgents(targetInstanceId: string, preferredAgent?: string): Promise<void> {
  const seq = ++executionAgentsSeq;
  if (!targetInstanceId) {
    const agents = inst.value?.agents ?? [];
    executionAgents.value = agents;
    executionAgentsError.value = agents.length ? "" : t("execution.noAgents");
    executionAgentsLoading.value = false;
    agentValue.value = (preferredAgent && agents.some((a) => a.name === preferredAgent) ? preferredAgent : undefined)
      ?? agents[0]?.name
      ?? inst.value?.agentCatalog.find((c) => c.installed !== "unknown")?.driver
      ?? "";
    return;
  }
  executionAgentsLoading.value = true;
  executionAgentsError.value = "";
  try {
    const agents = await store.loadExecutionAgents(props.instanceId, targetInstanceId || undefined);
    if (seq !== executionAgentsSeq) return;
    executionAgents.value = agents;
    agentValue.value = (preferredAgent && agents.some((a) => a.name === preferredAgent) ? preferredAgent : undefined)
      ?? agents[0]?.name
      ?? (targetInstanceId ? "" : inst.value?.agentCatalog.find((c) => c.installed !== "unknown")?.driver)
      ?? "";
    if (!agents.length) executionAgentsError.value = t("execution.noAgents");
  } catch (e) {
    if (seq !== executionAgentsSeq) return;
    executionAgents.value = [];
    agentValue.value = "";
    executionAgentsError.value = e instanceof Error ? e.message : String(e);
  } finally {
    if (seq === executionAgentsSeq) executionAgentsLoading.value = false;
  }
}

watch(executionInstanceId, (target) => {
  if (target) {
    sessionSource.value = "new";
    model.value = "";
  }
  void loadExecutionAgents(target, agentValue.value);
});
watch(sessionSource, (source) => {
  if (source === "native" && executionInstanceId.value) executionInstanceId.value = "";
});

// configured agent NAMEs (to know if a chosen value needs agent auto-create)
const configuredNames = computed(() => new Set(executionAgents.value.map((a) => a.name)));
// catalog drivers not already configured (shown after configured agents)
const extraDrivers = computed(() =>
  executionInstanceId.value ? [] : (inst.value?.agentCatalog ?? []).filter((c) => !c.configured),
);

// Agent picker groups: configured agents first, then un-configured catalog drivers.
// Mirrors the old <optgroup> layout. Display collapses a name that equals its
// driver (`codex · codex` reads twice), and an undetected CLI is only a WEAK
// second-line hint — never a disable. The catalog carries no eligibility signal
// beyond `installed`, so removing the driver from the list would hide choices a
// remote/configured setup can still honour.
const agentGroups = computed<SelectGroup[]>(() => {
  const groups: SelectGroup[] = [];
  const configured = executionAgents.value;
  if (configured.length) {
    groups.push({
      label: t("session.configured"),
      options: configured.map((a) => ({
        value: a.name,
        label: a.name === a.driver ? a.name : `${a.name} · ${a.driver}`,
      })),
    });
  }
  if (extraDrivers.value.length) {
    groups.push({
      label: t("session.availableDrivers"),
      options: extraDrivers.value.map((c) => ({
        value: c.driver,
        label: c.driver,
        sub: c.installed === "unknown" ? t("agents.cliNotDetected") : undefined,
      })),
    });
  }
  return groups;
});
// Workspace rows are two lines: the name, then the path (kept whole for the
// row's title, middle-ellipsized on screen so the differing tail survives).
const workspaceGroups = computed<SelectGroup[]>(() => [
  { options: (inst.value?.workspaces ?? []).map((w) => ({ value: w.name, label: w.name, sub: w.cwd })) },
]);
// The row ellipsizes a long path, so the chosen workspace's cwd is also shown in
// full under the picker: a phone has no hover for the row's `title`.
const selectedWorkspacePath = computed(
  () => (inst.value?.workspaces ?? []).find((w) => w.name === workspaceSel.value)?.cwd ?? "",
);

const resolvedWorkspaceName = computed(() =>
  wsMode.value === "path"
    ? (workspacePath.value.trim() ? workspaceNameFromPath(workspacePath.value) : "")
    : workspaceSel.value,
);
const aliasPlaceholder = computed(() =>
  resolvedWorkspaceName.value && agentValue.value ? genAlias(resolvedWorkspaceName.value, agentValue.value) : t("session.autoAlias"),
);

// Native attach resolves the agent + workspace from config to list the agent's own
// rollouts, so it requires a CONFIGURED agent and an EXISTING workspace.
const agentIsConfigured = computed(() => configuredNames.value.has(agentValue.value));

// Stale-response guard: switching agent/workspace fires a new list RPC while the
// previous one may still be in flight; without a generation check, the slower
// earlier response lands last and shows the previous selection's rollouts.
let nativeReqSeq = 0;

async function loadNativeSessions(): Promise<void> {
  const seq = ++nativeReqSeq;
  nativeSel.value = "";
  nativeSessions.value = [];
  nativeError.value = "";
  if (sessionSource.value !== "native" || !agentValue.value || !workspaceSel.value) return;
  if (!agentIsConfigured.value) {
    nativeError.value = t("session.pickConfiguredAgent");
    return;
  }
  nativeLoading.value = true;
  try {
    const sessions = await store.listNativeSessions(props.instanceId, agentValue.value, workspaceSel.value);
    if (seq !== nativeReqSeq) return; // superseded by a newer selection
    nativeSessions.value = sessions;
    nativeSel.value = nativeSessions.value[0]?.sessionId ?? "";
  } catch (e) {
    if (seq !== nativeReqSeq) return;
    nativeError.value = e instanceof Error ? e.message : t("session.failedListNative");
  } finally {
    if (seq === nativeReqSeq) nativeLoading.value = false;
  }
}

// (Re)fetch the native list whenever the source/agent/workspace changes while in native
// mode. Native mode forces an existing workspace (a brand-new path has no rollouts yet).
watch([sessionSource, agentValue, workspaceSel], () => {
  if (sessionSource.value === "native") {
    wsMode.value = "existing";
    void loadNativeSessions();
  }
});

async function loadCapabilities(probe = false): Promise<void> {
  const seq = ++capabilitySeq;
  // Fenced-off reads never reach their own clear, so every pre-fetch return
  // clears here or the icon spins forever.
  if (sessionSource.value !== "new") {
    capabilityRefreshing.value = false;
    capabilityFailure.value = undefined;
    return;
  }
  if (!agentValue.value || wsMode.value !== "existing" || !workspaceSel.value) {
    capabilityRefreshing.value = false;
    capabilityFailure.value = undefined;
    capability.value = needsSetupCapability(
      { code: "discovery-available", message: "Choose a saved workspace before fetching models." },
      "Model discovery uses a configured workspace. A new path can still take a custom id.",
      { fetchedAt: new Date().toISOString() },
    );
    return;
  }
  capabilityRefreshing.value = true;
  try {
    const next = await store.getAgentCapabilities(props.instanceId, {
      agent: agentValue.value,
      workspace: workspaceSel.value,
      ...(executionInstanceId.value ? { instanceId: executionInstanceId.value } : {}),
      ...(probe ? { probe: true } : {}),
    });
    if (seq !== capabilitySeq) return;
    const picked = model.value.trim();
    const scopeId = picked && picked.toLowerCase() !== "default"
      ? picked
      : (next.status === "ready" ? next.appliedModelId : undefined);
    const merged = mergeEffortRefresh(lastSettledCapability, next, scopeId);
    if (merged.state.status === "error") {
      capabilityFailure.value = { message: merged.state.reason.message, recovery: merged.state.recovery };
      if (lastSettledCapability) capability.value = lastSettledCapability;
      else capability.value = merged.state;
    } else {
      capabilityFailure.value = undefined;
      lastSettledCapability = merged.state;
      capability.value = merged.state;
    }
    carriedEfforts.value = merged.efforts?.status === "known"
      ? merged.efforts.options.map((option) => ({ id: option.id, name: option.name }))
      : [];
  } finally {
    if (seq === capabilitySeq) capabilityRefreshing.value = false;
  }
}
function onModelPick(value: string): void {
  model.value = value;
  void loadCapabilities(false);
}
watch([agentValue, workspaceSel, wsMode, sessionSource, executionInstanceId], () => {
  // A new agent/workspace is a new capability scope: drop the previous
  // scope's settled list and effort carry before the loud read replaces them.
  if (sessionSource.value === "new") {
    lastSettledCapability = undefined;
    carriedEfforts.value = [];
    capabilityFailure.value = undefined;
  }
  void loadCapabilities(false);
});
// An invalidation that touches exactly this scope re-reads while the dialog is
// open; anything else leaves the shown list alone.
watch(
  () => store.capabilityEpochFor(props.instanceId, agentValue.value, workspaceSel.value, undefined, executionInstanceId.value || undefined),
  () => { void loadCapabilities(false); },
);

// Turn a raw backend error into a friendlier hint. Listing an agent's native sessions
// shells out to its CLI, which can fail because the CLI isn't authenticated (e.g. codex
// needs a login on the host) — surface that as a clear next step rather than a raw code.
const nativeErrorHint = computed(() => {
  const e = nativeError.value;
  if (!e) return "";
  if (isAdapterAuthError(e)) {
    return t("session.authHint", { agent: agentValue.value || t("session.thisAgent") });
  }
  return "";
});

function nativeLabel(s: NativeSessionDto): string {
  const title = (s.title ?? "").trim() || s.sessionId;
  const tail = s.sessionId.length > 8 ? `…${s.sessionId.slice(-8)}` : s.sessionId;
  const when = s.updatedAt ? ` · ${fmtDateTime(s.updatedAt)}` : "";
  return `${title} (${tail})${when}`;
}
const nativeGroups = computed<SelectGroup[]>(() => [
  { options: nativeSessions.value.map((s) => ({ value: s.sessionId, label: nativeLabel(s) })) },
]);

const canSubmit = computed(() => {
  if (submitting.value || !agentValue.value) return false;
  if (sessionSource.value === "native") return !!nativeSel.value && !executionInstanceId.value;
  if (wsMode.value === "existing") return !!workspaceSel.value;
  return !!workspacePath.value.trim();
});

async function submit(): Promise<void> {
  if (!canSubmit.value) return;
  submitting.value = true;
  error.value = "";
  try {
    const agentName = agentValue.value;
    const existingAliases = (inst.value?.sessions ?? []).map((s) => s.alias);

    // NATIVE: attach an existing agent-owned rollout. Agent + workspace are already
    // configured (the picker only lists for those), so nothing new is written here —
    // we just resume the chosen agentSessionId under a new logical alias.
    if (sessionSource.value === "native") {
      const workspaceName = workspaceSel.value;
      const finalAlias = alias.value.trim() || uniqueName(genAlias(workspaceName, agentName), existingAliases);
      if (!workspaceName || !finalAlias || !nativeSel.value) {
        error.value = t("session.pickNativeAndAlias");
        return;
      }
      if (existingAliases.includes(finalAlias)) {
        error.value = t("session.aliasTaken", { alias: finalAlias });
        return;
      }
      // Optimistic: switch to the new session right away; creation runs in the
      // background (a cold agent start can block for 10–40s — see beginSessionCreation).
      // A false return means the alias was taken (e.g. a race) — surface it, don't switch.
      if (!store.beginSessionCreation(props.instanceId, finalAlias, agentName, workspaceName, nativeSel.value)) {
        error.value = t("session.aliasTaken", { alias: finalAlias });
        return;
      }
      emit("created", finalAlias);
      emit("close");
      return;
    }

    // NEW: create a fresh transport session.
    // 1) derive the workspace + alias names up front
    let workspaceName = workspaceSel.value;
    if (wsMode.value === "path") {
      const existing = (inst.value?.workspaces ?? []).map((w) => w.name);
      workspaceName = uniqueName(workspaceNameFromPath(workspacePath.value), existing);
    }
    const finalAlias = alias.value.trim() || uniqueName(genAlias(workspaceName, agentName), existingAliases);
    // 2) guard against empty derived names (e.g. an all-symbols path/alias)
    //    BEFORE creating anything (agent/workspace), so nothing is written on bad input.
    if (!workspaceName || !finalAlias) {
      error.value = t("session.couldNotDeriveName");
      return;
    }
    // 2b) reject a user-typed alias that collides with an existing session BEFORE any
    //     side effects (agent/workspace creation). A generated alias is already de-duped.
    if (existingAliases.includes(finalAlias)) {
      error.value = t("session.aliasTaken", { alias: finalAlias });
      return;
    }
    // 3) auto-create the config agent if an un-configured driver was picked
    if (!executionInstanceId.value && !configuredNames.value.has(agentName)) {
      await store.createAgent(props.instanceId, agentName, agentName);
    }
    // 4) create the workspace from path once names are confirmed valid
    if (wsMode.value === "path") {
      await store.createWorkspace(props.instanceId, workspaceName, workspacePath.value.trim());
    }
    // 5) create the session (preserve PR #31 pending handling)
    //    A blank or "default" model means "use the agent's default" — send nothing.
    const modelOverride = model.value.trim();
    const modelArg = modelOverride && modelOverride.toLowerCase() !== "default" ? modelOverride : undefined;
    // A false return means the alias was taken between the guard above and now (race) —
    // surface it rather than emitting/closing onto the wrong (existing) session.
    const remoteExecution = executionInstanceId.value || undefined;
    const started = remoteExecution
      ? store.beginSessionCreation(props.instanceId, finalAlias, agentName, workspaceName, undefined, modelArg, remoteExecution)
      : store.beginSessionCreation(props.instanceId, finalAlias, agentName, workspaceName, undefined, modelArg);
    if (!started) {
      error.value = t("session.aliasTaken", { alias: finalAlias });
      return;
    }
    emit("created", finalAlias);
    emit("close");
  } catch (e) {
    error.value = e instanceof Error ? e.message : t("session.createFailed");
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <!-- Teleport to body: the mobile instance drawer uses `transform`, which would
       otherwise make this fixed overlay resolve against the drawer (narrow,
       off-canvas) instead of the viewport. -->
  <Teleport to="body">
  <DialogShell
    panel-class="w-full max-w-md lg:max-w-xl rounded-2xl focus:outline-none"
    labelledby="new-session-title"
    test-id="new-session-dialog"
    @close="emit('close')"
  >
      <header class="flex items-center justify-between border-b border-hairline px-5 py-3">
        <h2 id="new-session-title" class="text-base font-semibold text-fg">{{ $t("session.newSession") }} <span class="font-normal text-fg-muted-overlay">· {{ instanceName }}</span></h2>
        <button class="rounded-sm p-1 text-fg-muted-overlay hover:bg-fill-hover hover:text-fg" :aria-label='$t("session.close")' @click="navigateBack"><X :size="16" /></button>
      </header>

      <div class="space-y-4 px-5 py-4">
        <!-- Field-shaped skeleton: three label/control pairs instead of a centred caption. -->
        <div v-if="loading" role="status" :aria-label="$t('session.loadingOptions')" class="space-y-4 py-1">
          <div v-for="i in 3" :key="i" class="space-y-1.5" :style="{ '--sk-delay': `${(i - 1) * 110}ms` }">
            <span class="sk-bar block h-2.5 w-16 rounded-sm bg-fg/[0.07]" />
            <span class="sk-bar block h-9 w-full rounded-lg bg-fg/[0.05]" />
          </div>
        </div>
        <template v-else>
          <div class="block">
            <span class="mb-1 block text-xs font-medium text-fg-muted">{{ $t("session.source") }}</span>
            <div class="flex gap-0.5 rounded-md border border-hairline bg-fill-track p-0.5">
              <button type="button" data-test="ns-source-new"
                      class="flex-1 rounded-sm px-2 py-1 text-xs"
                      :class="sessionSource === 'new' ? 'bg-raised text-fg font-semibold shadow-select' : 'text-fg-muted font-medium hover:text-fg'"
                      @click="sessionSource = 'new'">{{ $t("session.newSession") }}</button>
              <button type="button" data-test="ns-source-native"
                      :disabled="!!executionInstanceId"
                      class="flex-1 rounded-sm px-2 py-1 text-xs disabled:opacity-50"
                      :class="sessionSource === 'native' ? 'bg-raised text-fg font-semibold shadow-select' : 'text-fg-muted font-medium hover:text-fg'"
                      @click="sessionSource = 'native'">{{ $t("session.nativeSession") }}</button>
            </div>
          </div>

          <div class="block">
            <label for="ns-execution-machine" class="mb-1 block text-xs font-medium text-fg-muted">{{ $t("execution.machine") }}</label>
            <ExecutionMachineSelect v-model="executionInstanceId" :owner-instance-id="instanceId" test-id="ns-execution-machine" :disabled="sessionSource === 'native' || loading" />
            <p v-if="executionAgentsError" data-test="ns-execution-agents-error" class="mt-1 text-xs text-danger-overlay">{{ executionAgentsError }}</p>
            <p v-else-if="executionAgentsLoading" class="mt-1 text-xs text-fg-muted">{{ $t("execution.loadingAgents") }}</p>
          </div>

          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label class="block">
              <span class="mb-1 block text-xs font-medium text-fg-muted">{{ $t("session.sessionAlias") }} <span class="font-normal text-fg-muted">{{ $t("session.optional") }}</span></span>
              <input v-model="alias" data-test="ns-alias" :placeholder="aliasPlaceholder"
                     class="w-full rounded-lg ui-well px-3 py-2 text-sm text-fg placeholder:text-fg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                     @keydown.enter="submit" />
            </label>

            <div class="block">
              <span class="mb-1 block text-xs font-medium text-fg-muted">{{ $t("session.agent") }}</span>
              <SelectMenu v-model="agentValue" :groups="agentGroups" data-test="ns-agent" :aria-label='$t("session.agent")' :placeholder='$t("session.selectAgent")' />
            </div>
          </div>

          <div class="block">
            <div class="mb-1 flex items-center justify-between">
              <span class="text-xs font-medium text-fg-muted">{{ $t("session.workspace") }}</span>
              <div v-if="sessionSource === 'new'" class="flex gap-0.5 rounded-md border border-hairline bg-fill-track p-0.5">
                <button type="button" data-test="ns-ws-mode-existing"
                        class="rounded-sm px-2 py-0.5 text-xs"
                        :class="wsMode === 'existing' ? 'bg-raised text-fg font-semibold shadow-select' : 'text-fg-muted font-medium hover:text-fg'"
                        @click="wsMode = 'existing'">{{ $t("session.existing") }}</button>
                <button type="button" data-test="ns-ws-mode-path"
                        class="rounded-sm px-2 py-0.5 text-xs"
                        :class="wsMode === 'path' ? 'bg-raised text-fg font-semibold shadow-select' : 'text-fg-muted font-medium hover:text-fg'"
                        @click="wsMode = 'path'">{{ $t("session.newPath") }}</button>
              </div>
            </div>
            <SelectMenu v-if="wsMode === 'existing'" v-model="workspaceSel" :groups="workspaceGroups" data-test="ns-workspace" :aria-label='$t("session.workspace")' :placeholder='$t("session.selectWorkspace")' />
            <div v-else class="flex gap-2">
              <input v-model="workspacePath" data-test="ns-ws-path" :placeholder='$t("session.pathPlaceholder")'
                     class="min-w-0 flex-1 rounded-lg ui-well px-3 py-2 text-sm text-fg placeholder:text-fg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent" />
              <button type="button" data-test="ns-ws-browse" :title='$t("session.browsePath")' :aria-label='$t("session.browsePath")'
                      class="grid h-[38px] w-[38px] shrink-0 place-items-center rounded-lg text-fg-muted hover:bg-fg/5 hover:text-fg"
                      @click="browsing = true"><FolderOpen :size="16" /></button>
            </div>
            <p v-if="wsMode === 'existing' && selectedWorkspacePath" data-test="ns-workspace-path"
               class="mt-1 break-all font-mono text-xs text-fg-muted">{{ selectedWorkspacePath }}</p>
          </div>
          <DirectoryPicker v-if="browsing" :instance-id="instanceId" :initial-path="workspacePath.trim() || undefined"
                           @confirm="onBrowseConfirm" @close="browsing = false" />

          <ModelPicker
            v-if="sessionSource === 'new'"
            audience="session"
            :show-effort="false"
            :state="capability"
            :refreshing="capabilityRefreshing"
            :failure="capabilityFailure"
            :model="model"
            effort=""
            :carried-efforts="carriedEfforts"
            model-test-id="ns-model"
            list-test-id="ns-model-list"
            @update:model="onModelPick"
            @fetch="loadCapabilities(true)"
          />

          <!-- Native attach: pick an existing acpx-owned rollout for the chosen agent + workspace. -->
          <div v-if="sessionSource === 'native'" class="block">
            <span class="mb-1 block text-xs font-medium text-fg-muted">{{ $t("session.nativeSession") }}</span>
            <!-- Loading: animated spinner + shimmering skeleton rows (the list can take a while). -->
            <div v-if="nativeLoading" data-test="ns-native-loading" role="status" :aria-label="$t('session.listingNative')"
       class="space-y-1.5">
          <div v-for="(w, n) in [92, 80, 68]" :key="n" class="sk-bar h-7 rounded-lg bg-fg/[0.06]"
               :style="{ width: `${w}%`, '--sk-delay': `${n * 110}ms` }" />
            </div>
            <SelectMenu v-else-if="nativeSessions.length" v-model="nativeSel" :groups="nativeGroups"
                        data-test="ns-native" :aria-label='$t("session.nativeSession")' :placeholder='$t("session.selectNative")' />
            <!-- Error: distinct danger block with a friendly hint (e.g. agent not authenticated). -->
            <div v-else-if="nativeError" data-test="ns-native-error" class="rounded-lg bg-danger/[0.08] px-3 py-2 text-xs text-danger-overlay">
              <div class="flex items-start gap-1.5">
                <AlertTriangle :size="13" class="mt-0.5 shrink-0" />
                <div class="min-w-0">
                  <p class="break-words font-medium">{{ nativeError }}</p>
                  <p v-if="nativeErrorHint" class="mt-1 text-danger-overlay">{{ nativeErrorHint }}</p>
                </div>
              </div>
            </div>
            <p v-else data-test="ns-native-empty" class="rounded-lg bg-bg px-3 py-2 text-xs text-fg-muted">
              {{ $t("session.noNativeSessions") }}
            </p>
          </div>

          <p v-if="error" data-test="ns-error" class="rounded-lg bg-danger/[0.08] px-3 py-2 text-xs text-danger-overlay">{{ error }}</p>
        </template>
      </div>

      <footer class="flex justify-end gap-2 border-t border-hairline bg-bg/30 px-5 py-3">
        <UiButton variant="secondary" @click="navigateBack">{{ $t("common.cancel") }}</UiButton>
        <UiButton data-test="ns-create" :disabled="!canSubmit" @click="submit">
          {{ submitting ? $t("session.creatingButton") : $t("session.create") }}
        </UiButton>
      </footer>
  </DialogShell>
  </Teleport>
</template>
