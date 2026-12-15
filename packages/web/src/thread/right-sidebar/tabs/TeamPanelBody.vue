<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RefreshCw, UsersRound } from "lucide-vue-next";
import type { Thread, Workspace } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, ThreadScope } from "../../store";
import {
  goalBatchReports,
  goalForThread,
  goalPlanSummaries,
  goalRoles,
  goalTasks,
  probeTeamPlugin,
  taskDisplayStatus,
  teamModeEnabled,
  teamProjectState,
  type TeamGoalView,
  type TeamTaskView,
  type TeamWorkspaceOption,
} from "../../team-model";
import { rpcCode, rpcMessage } from "../../../lib/workspace-files";

const props = withDefaults(defineProps<{
  store: ThreadEngine;
  scope: ThreadScope | null;
  tabId?: string;
  active?: boolean;
  locale?: string;
  state?: Record<string, unknown>;
  /** A host entry click asks the fresh panel to perform the one-step enable. */
  activationToken?: string | number | null;
}>(), {
  tabId: "team",
  active: true,
  locale: "en",
  state: () => ({}),
  activationToken: null,
});

const { t } = useI18n();

const pluginAvailable = ref<boolean | null>(null);
const loading = ref(true);
const saving = ref(false);
const goalsLoading = ref(false);
const goalsError = ref("");
const workspaces = ref<Workspace[]>([]);
const goals = ref<TeamGoalView[]>([]);
const selectedWorkspaceId = ref("");
const notice = ref<{ tone: "error" | "info"; kind?: "conflict" | "generic"; text: string } | null>(null);

let loadEpoch = 0;
let disposed = false;
let handledActivation: string | null = null;

const thread = computed<Thread | null>(() => (
  props.scope ? props.store.pane(props.scope)?.thread ?? null : null
));
const enabled = computed(() => teamModeEnabled(thread.value));
const project = computed(() => teamProjectState(thread.value, workspaces.value));
const publicWorkspaces = computed<TeamWorkspaceOption[]>(() => project.value.publicWorkspaces);
const selectedWorkspace = computed(() => publicWorkspaces.value.find((item) => item.id === selectedWorkspaceId.value));
const selectedValid = computed(() => Boolean(selectedWorkspace.value));
const savedWorkspaceId = computed(() => project.value.savedWorkspaceId ?? "");

const activeGoal = computed<TeamGoalView | null>(() => goalForThread(goals.value, props.scope?.threadId ?? ""));
const activeRoles = computed(() => goalRoles(activeGoal.value));
const activeTasks = computed(() => goalTasks(activeGoal.value));
const planSummaries = computed(() => goalPlanSummaries(activeGoal.value));
const batchReports = computed(() => goalBatchReports(activeGoal.value));
const hasPlan = computed(() => activeTasks.value.length > 0 || planSummaries.value.length > 0 || batchReports.value.length > 0);

const currentProjectLabel = computed(() => workspaceLabel(project.value.targetWorkspaceId ?? thread.value?.workspaceId));
const goalProjectLabel = computed(() => workspaceLabel(activeGoal.value?.executionWorkspaceId));
const projectIssueLabel = computed(() => {
  if (project.value.issue === "unavailable") return t("team.projectUnavailable");
  if (project.value.issue === "required") return t("team.projectRequired");
  return "";
});
const switchDisabled = computed(() => (
  loading.value
  || saving.value
  || pluginAvailable.value !== true
  || (!enabled.value && project.value.privateBot && !selectedValid.value && !project.value.savedValid)
));
const projectActionDisabled = computed(() => (
  saving.value
  || !selectedValid.value
  || (enabled.value && project.value.savedValid && selectedWorkspaceId.value === savedWorkspaceId.value)
));
const projectActionLabel = computed(() => {
  if (enabled.value && project.value.savedValid && selectedWorkspaceId.value === savedWorkspaceId.value) {
    return t("team.projectSaved");
  }
  return enabled.value ? t("team.updateProject") : t("team.enableWithProject");
});

function workspaceLabel(workspaceId: string | undefined): string {
  if (!workspaceId) return t("team.noProject");
  const match = workspaces.value.find((workspace) => workspace.id === workspaceId)
    ?? publicWorkspaces.value.find((workspace) => workspace.id === workspaceId);
  if (match) return match.name?.trim() || match.id;
  return workspaceId;
}

function roleTitle(roleId: string | undefined): string {
  if (!roleId) return t("team.unassignedRole");
  const role = activeRoles.value.find((entry) => (entry.key ?? entry.id) === roleId || entry.id === roleId);
  return role?.title?.trim() || role?.key?.trim() || roleId;
}

function dependsLabel(task: TeamTaskView): string {
  return task.dependsOn.map((dependency) => {
    const target = activeTasks.value.find((entry) => entry.id === dependency);
    return target?.title?.trim() || dependency;
  }).join(", ");
}

function statusLabel(status: string | undefined): string {
  if (!status) return "";
  const key = status.trim().toLowerCase();
  const known = new Set(["planned", "queued", "pending", "running", "completed", "failed", "blocked", "cancelled", "idle"]);
  return known.has(key) ? t(`team.status.${key}`) : status;
}

function taskStatus(task: TeamTaskView): string | undefined {
  return taskDisplayStatus(activeGoal.value, task);
}

function syncSelectedWorkspace(forceSaved = false): void {
  const saved = project.value.privateBot && project.value.savedValid ? project.value.savedWorkspaceId ?? "" : "";
  if (forceSaved && saved) {
    selectedWorkspaceId.value = saved;
    return;
  }
  if (!publicWorkspaces.value.some((item) => item.id === selectedWorkspaceId.value)) {
    selectedWorkspaceId.value = saved;
  }
}

async function loadGoalsFor(scope: ThreadScope, epoch = loadEpoch): Promise<void> {
  goalsLoading.value = true;
  goalsError.value = "";
  const routing = props.store.isConfirmedRelay() ? { instanceId: scope.instanceId } : undefined;
  try {
    const result = await props.store.rpc<{ goals?: TeamGoalView[] }>("plugin.team.goal.list", {
      instanceId: scope.instanceId,
      leadThreadId: scope.threadId,
      limit: 50,
    }, routing);
    if (disposed || epoch !== loadEpoch) return;
    const list = Array.isArray(result?.goals) ? result.goals : [];
    const picked = goalForThread(list, scope.threadId);
    if (!picked) {
      goals.value = [];
      return;
    }
    try {
      const detail = await props.store.rpc<{ goal?: TeamGoalView }>("plugin.team.goal.get", {
        instanceId: scope.instanceId,
        goalId: picked.id,
      }, routing);
      if (disposed || epoch !== loadEpoch) return;
      goals.value = [detail?.goal ?? picked];
    } catch {
      if (disposed || epoch !== loadEpoch) return;
      goals.value = [picked];
    }
  } catch (error) {
    if (disposed || epoch !== loadEpoch) return;
    const code = rpcCode(error).toLowerCase();
    if (code === "unknown-rpc" || code === "plugin-disabled" || code === "method-not-found" || code === "not-found") {
      pluginAvailable.value = false;
      goals.value = [];
    } else {
      goalsError.value = rpcMessage(error) || t("team.goalsLoadFailed");
    }
  } finally {
    if (!disposed && epoch === loadEpoch) goalsLoading.value = false;
  }
}

async function writeTeam(mode: boolean, targetWorkspaceId?: string): Promise<void> {
  const scope = props.scope;
  const current = thread.value;
  if (!scope || !current || saving.value) return;
  const state = project.value;
  if (mode && state.privateBot) {
    const target = targetWorkspaceId?.trim();
    if (!target || !publicWorkspaces.value.some((workspace) => workspace.id === target)) {
      notice.value = {
        tone: "error",
        text: state.savedWorkspaceId ? t("team.projectUnavailable") : t("team.projectRequired"),
      };
      return;
    }
  }
  const settings: Record<string, unknown> = { teamMode: mode };
  if (mode && state.privateBot) settings.teamWorkspaceId = targetWorkspaceId;
  saving.value = true;
  notice.value = null;
  try {
    await props.store.updateThread(scope, {
      expectedRevision: current.revision,
      settings: settings as never,
    });
    if (mode && state.privateBot && targetWorkspaceId) selectedWorkspaceId.value = targetWorkspaceId;
    await loadGoalsFor(scope);
  } catch (error) {
    if (rpcCode(error) === "revision-conflict") {
      await props.store.loadThread(scope).catch(() => undefined);
      notice.value = { tone: "error", kind: "conflict", text: t("team.conflict") };
    } else {
      notice.value = { tone: "error", text: rpcMessage(error) || t("team.saveFailed") };
    }
  } finally {
    saving.value = false;
  }
}

async function onToggle(): Promise<void> {
  if (switchDisabled.value || !props.scope || !thread.value) return;
  if (enabled.value) {
    await writeTeam(false);
    return;
  }
  if (project.value.privateBot) {
    const target = selectedValid.value
      ? selectedWorkspaceId.value
      : project.value.savedValid
        ? project.value.savedWorkspaceId
        : undefined;
    if (!target) {
      notice.value = {
        tone: "error",
        text: project.value.savedWorkspaceId ? t("team.projectUnavailable") : t("team.projectRequired"),
      };
      return;
    }
    await writeTeam(true, target);
    return;
  }
  await writeTeam(true);
}

async function applyProject(): Promise<void> {
  if (projectActionDisabled.value) return;
  await writeTeam(true, selectedWorkspaceId.value);
}

async function refresh(): Promise<void> {
  const scope = props.scope;
  if (!scope) return;
  const epoch = loadEpoch;
  await loadGoalsFor(scope, epoch);
}

async function maybeAutoActivate(): Promise<void> {
  const token = props.activationToken;
  if (token === null || token === undefined) return;
  const key = String(token);
  if (handledActivation === key) return;
  if (loading.value || pluginAvailable.value !== true || !thread.value || !props.scope) return;
  handledActivation = key;
  if (enabled.value) return;
  if (project.value.privateBot) {
    if (!project.value.savedValid) {
      syncSelectedWorkspace();
      return;
    }
    await writeTeam(true, project.value.savedWorkspaceId);
    return;
  }
  await writeTeam(true);
}

async function loadAll(): Promise<void> {
  const scope = props.scope;
  const epoch = ++loadEpoch;
  if (!scope) {
    pluginAvailable.value = false;
    loading.value = false;
    return;
  }
  loading.value = true;
  notice.value = null;
  goalsError.value = "";
  goals.value = [];
  workspaces.value = [];
  selectedWorkspaceId.value = "";
  try {
    const available = await probeTeamPlugin(props.store, scope);
    if (disposed || epoch !== loadEpoch) return;
    pluginAvailable.value = available;
    if (!available) {
      loading.value = false;
      return;
    }
    if (!props.store.pane(scope)?.thread) {
      await props.store.loadThread(scope).catch(() => undefined);
      if (disposed || epoch !== loadEpoch) return;
    }
    const target = props.store.executionInstanceIdFor(scope);
    const wsResult = await props.store.rpc<{ workspaces?: Workspace[] }>("workspaces.list", {
      instanceId: scope.instanceId,
      ...(target !== scope.instanceId ? { executionInstanceId: target } : {}),
    });
    if (disposed || epoch !== loadEpoch) return;
    workspaces.value = Array.isArray(wsResult?.workspaces) ? wsResult.workspaces : [];
    syncSelectedWorkspace(true);
    await loadGoalsFor(scope, epoch);
    if (disposed || epoch !== loadEpoch) return;
    loading.value = false;
    await maybeAutoActivate();
  } catch (error) {
    if (disposed || epoch !== loadEpoch) return;
    if (pluginAvailable.value === null) pluginAvailable.value = false;
    notice.value = { tone: "error", text: rpcMessage(error) || t("team.loadFailed") };
    loading.value = false;
  }
}

watch(
  () => (props.scope ? `${props.scope.instanceId}:${props.scope.threadId}` : ""),
  () => {
    handledActivation = null;
    void loadAll();
  },
  { immediate: true },
);

watch(
  () => props.activationToken,
  () => { void maybeAutoActivate(); },
  { immediate: true },
);

watch(
  () => [props.active, thread.value?.revision] as const,
  ([active], previous) => {
    if (!active || !props.scope || pluginAvailable.value !== true) return;
    const wasInactive = previous?.[0] === false;
    const revisionChanged = previous && previous[1] !== thread.value?.revision;
    if (wasInactive || revisionChanged) void loadGoalsFor(props.scope);
  },
);

watch(
  () => [project.value.privateBot, project.value.savedWorkspaceId, project.value.savedValid, thread.value?.workspaceId] as const,
  () => { syncSelectedWorkspace(); },
);

onBeforeUnmount(() => {
  disposed = true;
  loadEpoch += 1;
});
</script>

<template>
  <div class="team-panel thin-scroll" data-test="team-panel" :data-tab-id="tabId">
    <header class="team-panel-head">
      <div class="team-panel-title">
        <span class="team-panel-mark" aria-hidden="true"><UsersRound :size="16" /></span>
        <div>
          <h2>{{ t("team.title") }}</h2>
          <p>{{ t("team.subtitle") }}</p>
        </div>
      </div>
      <button
        v-if="pluginAvailable !== false"
        type="button"
        role="switch"
        class="team-switch"
        :class="{ 'is-on': enabled }"
        data-test="team-toggle"
        :aria-checked="enabled"
        :aria-label="t('team.toggle')"
        :disabled="switchDisabled"
        @click="onToggle"
      >
        <span class="team-switch-knob" aria-hidden="true" />
      </button>
    </header>

    <p v-if="pluginAvailable === false" class="team-unavailable" data-test="team-unavailable" role="status">
      {{ t("team.unavailable") }}
    </p>

    <template v-else>
      <p v-if="loading" class="team-muted" data-test="team-loading">{{ t("team.loading") }}</p>
      <template v-else>
        <p
          v-if="notice"
          class="team-notice"
          :class="`is-${notice.tone}`"
          :data-test="notice.kind === 'conflict' ? 'team-conflict' : 'team-notice'"
          :role="notice.tone === 'error' ? 'alert' : 'status'"
        >{{ notice.text }}</p>

        <section class="team-card team-project-card" data-test="team-project">
          <div class="team-card-head">
            <h3>{{ t("team.project") }}</h3>
            <span v-if="project.privateBot && project.issue !== 'none'" class="team-project-state" data-test="team-project-state">
              {{ projectIssueLabel }}
            </span>
          </div>
          <p class="team-project-current" data-test="team-project-current">{{ currentProjectLabel }}</p>
          <p v-if="project.privateBot && project.issue === 'required'" class="team-hint is-warning" data-test="team-project-required">
            {{ t("team.projectRequired") }}
          </p>
          <p v-else-if="project.privateBot && project.issue === 'unavailable'" class="team-hint is-error" data-test="team-project-unavailable">
            {{ t("team.projectUnavailable") }}
          </p>

          <template v-if="project.privateBot">
            <p v-if="!publicWorkspaces.length" class="team-hint is-error" data-test="team-no-projects">
              {{ t("team.noPublicProjects") }}
            </p>
            <template v-else>
              <label class="team-select-field">
                <span>{{ t("team.selectProject") }}</span>
                <select
                  v-model="selectedWorkspaceId"
                  class="team-select"
                  data-test="team-project-select"
                  :disabled="saving"
                >
                  <option value="" disabled>{{ t("team.selectProjectPlaceholder") }}</option>
                  <option v-for="workspace in publicWorkspaces" :key="workspace.id" :value="workspace.id">
                    {{ workspace.name }}
                  </option>
                </select>
              </label>
              <button
                type="button"
                class="team-primary"
                data-test="team-project-apply"
                :disabled="projectActionDisabled"
                @click="applyProject"
              >
                {{ projectActionLabel }}
              </button>
            </template>
          </template>
        </section>

        <section v-if="!enabled" class="team-off-guide" data-test="team-off-guide">
          <p>{{ t("team.offHint") }}</p>
        </section>

        <template v-else>
          <div v-if="goalsError" class="team-notice is-error" data-test="team-goals-error" role="alert">
            <span>{{ goalsError }}</span>
            <button type="button" class="team-inline-action" data-test="team-refresh" @click="refresh">{{ t("team.retry") }}</button>
          </div>

          <section v-if="!hasPlan" class="team-card team-ready" data-test="team-ready">
            <h3>{{ t("team.readyTitle") }}</h3>
            <p>{{ t("team.readyBody") }}</p>
            <p class="team-ready-project">
              <span>{{ t("team.project") }}</span>
              <strong>{{ currentProjectLabel }}</strong>
            </p>
          </section>

          <section v-else-if="activeGoal" class="team-goal" data-test="team-goal">
            <header class="team-card team-goal-head">
              <div>
                <h3 data-test="team-goal-title">{{ activeGoal.title || t("team.goal") }}</h3>
                <p class="team-goal-project" data-test="team-goal-project">
                  <span>{{ t("team.project") }}</span>
                  <strong>{{ goalProjectLabel }}</strong>
                </p>
              </div>
              <button type="button" class="team-icon-button" data-test="team-refresh" :aria-label="t('team.refresh')" :title="t('team.refresh')" :disabled="goalsLoading" @click="refresh">
                <RefreshCw :size="14" :class="{ 'is-spinning': goalsLoading }" aria-hidden="true" />
              </button>
            </header>

            <div v-if="planSummaries.length" class="team-plan-meta" data-test="team-plan-meta">
              <div class="team-plan-chips" data-test="team-plans">
                <span v-for="(plan, index) in planSummaries" :key="`${plan.source ?? 'plan'}-${index}`" class="team-plan-chip">
                  <span>{{ plan.source || plan.title || t("team.plan") }}</span>
                  <em v-if="plan.status">{{ statusLabel(plan.status) }}</em>
                </span>
              </div>
              <span v-if="planSummaries.length > 1" class="team-batch-count" data-test="team-plan-batches">
                {{ t("team.batchCount", { count: planSummaries.length }) }}
              </span>
            </div>

            <section class="team-card team-roles" data-test="team-roles">
              <h3>{{ t("team.roles") }}</h3>
              <p v-if="goalsLoading && !activeRoles.length" class="team-muted">{{ t("team.loading") }}</p>
              <p v-else-if="!activeRoles.length" class="team-muted" data-test="team-no-roles">{{ t("team.noRoles") }}</p>
              <ul v-else class="team-role-list">
                <li v-for="(role, index) in activeRoles" :key="role.id ?? role.key ?? index" class="team-role-row" data-test="team-role" :data-role-key="role.key ?? role.id">
                  <div class="team-role-head">
                    <strong>{{ role.title?.trim() || role.key || role.id }}</strong>
                    <span v-if="role.key && role.title" class="team-role-key">{{ role.key }}</span>
                  </div>
                  <p v-if="role.responsibility" class="team-role-duty" data-test="team-role-responsibility">{{ role.responsibility }}</p>
                </li>
              </ul>
            </section>

            <section class="team-card team-tasks" data-test="team-tasks">
              <h3>{{ t("team.tasks") }}</h3>
              <p v-if="goalsLoading && !activeTasks.length" class="team-muted">{{ t("team.loading") }}</p>
              <p v-else-if="!activeTasks.length" class="team-muted" data-test="team-no-tasks">{{ t("team.noTasks") }}</p>
              <ul v-else class="team-task-list">
                <li v-for="task in activeTasks" :key="task.id" class="team-task-row" data-test="team-task" :data-task-id="task.id">
                  <div class="team-task-head">
                    <strong>{{ task.title?.trim() || task.id }}</strong>
                    <span v-if="taskStatus(task)" class="team-status-badge" :class="`is-${String(taskStatus(task)).toLowerCase()}`" data-test="team-task-status">
                      {{ statusLabel(taskStatus(task)) }}
                    </span>
                  </div>
                  <p class="team-task-meta">{{ t("team.role") }} · {{ roleTitle(task.roleId) }}</p>
                  <p class="team-task-deps" data-test="team-task-deps">
                    <template v-if="task.dependsOn.length">{{ t("team.dependsOn") }}: {{ dependsLabel(task) }}</template>
                    <template v-else>{{ t("team.noDependencies") }}</template>
                  </p>
                </li>
              </ul>
            </section>

            <section v-if="batchReports.length" class="team-card team-reports" data-test="team-reports">
              <h3>{{ t("team.batchReports") }}</h3>
              <ul class="team-report-list">
                <li v-for="(report, index) in batchReports" :key="report.id ?? index" class="team-report-row" data-test="team-batch-report">
                  <div class="team-report-head">
                    <strong>{{ report.title || report.source || report.id || t("team.batch") }}</strong>
                    <span v-if="report.status" class="team-status-badge" data-test="team-batch-status">{{ statusLabel(report.status) }}</span>
                  </div>
                  <p v-if="report.summary" class="team-report-summary" data-test="team-batch-summary">{{ report.summary }}</p>
                </li>
              </ul>
            </section>
          </section>
        </template>
      </template>
    </template>
  </div>
</template>

<style scoped>
.team-panel {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  min-width: 0;
  max-width: 100%;
  flex: 1 1 auto;
  overflow-x: hidden;
  overflow-y: auto;
  padding: 0.75rem 0.75rem 1rem;
  color: var(--fg);
  overflow-wrap: anywhere;
}
.team-panel-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.75rem;
  min-width: 0;
}
.team-panel-title { display: flex; align-items: flex-start; gap: 0.625rem; min-width: 0; }
.team-panel-mark {
  display: grid;
  flex: none;
  width: 2rem;
  height: 2rem;
  place-items: center;
  border-radius: 0.625rem;
  background: var(--fill-hover);
  color: var(--fg-muted);
}
.team-panel-title h2 { margin: 0; font-size: 0.9375rem; line-height: 1.3; font-weight: 650; }
.team-panel-title p { margin: 0.1875rem 0 0; color: var(--fg-muted); font-size: 0.75rem; line-height: 1.4; }
.team-switch {
  position: relative;
  display: inline-flex;
  flex: none;
  width: 2.75rem;
  height: 1.625rem;
  align-items: center;
  padding: 0.1875rem;
  border: 1px solid var(--hairline);
  border-radius: 999px;
  background: var(--fill-track, var(--fill-hover));
  cursor: pointer;
  transition: background-color var(--dur-fast, 140ms) var(--ease, cubic-bezier(0.2, 0.8, 0.2, 1)), border-color var(--dur-fast, 140ms) var(--ease, cubic-bezier(0.2, 0.8, 0.2, 1));
}
.team-switch.is-on { border-color: transparent; background: var(--accent); }
.team-switch:disabled { cursor: default; opacity: 0.5; }
.team-switch:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.team-switch-knob {
  width: 1.125rem;
  height: 1.125rem;
  border-radius: 999px;
  background: var(--surface);
  box-shadow: 0 1px 3px rgb(0 0 0 / 18%);
  transition: transform var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.team-switch.is-on .team-switch-knob { transform: translateX(1.125rem); }
.team-card {
  border: 1px solid var(--hairline);
  border-radius: 0.875rem;
  background: var(--raised);
  padding: 0.75rem;
  min-width: 0;
}
.team-card h3 { margin: 0; font-size: 0.8125rem; font-weight: 600; }
.team-card-head { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; }
.team-project-state {
  border-radius: 999px;
  padding: 0.0625rem 0.4375rem;
  background: color-mix(in srgb, var(--warning, #b7791f) 14%, transparent);
  color: var(--warning, #b7791f);
  font-size: 0.625rem;
  font-weight: 600;
}
.team-project-current { margin: 0.375rem 0 0; font-size: 0.8125rem; font-weight: 550; }
.team-hint { margin: 0.375rem 0 0; font-size: 0.75rem; line-height: 1.45; color: var(--fg-muted); }
.team-hint.is-warning { color: var(--warning, #b7791f); }
.team-hint.is-error { color: var(--danger); }
.team-select-field { display: grid; gap: 0.3125rem; margin-top: 0.625rem; font-size: 0.75rem; color: var(--fg-muted); }
.team-select {
  width: 100%;
  max-width: 100%;
  min-width: 0;
  min-height: 2.5rem;
  border: 1px solid var(--hairline);
  border-radius: 0.625rem;
  background: var(--bg);
  color: var(--fg);
  padding: 0 0.5rem;
  font: inherit;
  font-size: 0.8125rem;
}
.team-select:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.team-primary {
  width: 100%;
  min-height: 2.5rem;
  margin-top: 0.625rem;
  border: 0;
  border-radius: 0.625rem;
  background: var(--accent);
  color: var(--on-accent);
  padding: 0 0.75rem;
  font: inherit;
  font-size: 0.8125rem;
  font-weight: 600;
  cursor: pointer;
  transition: opacity var(--dur-fast, 140ms) ease, transform var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.team-primary:active:not(:disabled) { transform: scale(0.985); }
.team-primary:disabled { opacity: 0.45; cursor: default; }
.team-primary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.team-off-guide { padding: 0 0.125rem; color: var(--fg-muted); font-size: 0.75rem; line-height: 1.5; }
.team-off-guide p { margin: 0; }
.team-unavailable, .team-muted {
  margin: 0;
  color: var(--fg-muted);
  font-size: 0.8125rem;
  line-height: 1.5;
}
.team-unavailable {
  border: 1px dashed var(--hairline);
  border-radius: 0.875rem;
  padding: 0.75rem;
  background: var(--surface);
}
.team-notice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  margin: 0;
  border-radius: 0.75rem;
  padding: 0.5rem 0.625rem;
  font-size: 0.75rem;
  line-height: 1.45;
}
.team-notice.is-error { background: color-mix(in srgb, var(--danger) 10%, transparent); color: var(--danger); }
.team-notice.is-info { background: var(--fill-hover); color: var(--fg-muted); }
.team-inline-action, .team-icon-button {
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
  font: inherit;
}
.team-inline-action { flex: none; text-decoration: underline; font-size: 0.75rem; }
.team-icon-button {
  display: grid;
  flex: none;
  width: 2rem;
  height: 2rem;
  place-items: center;
  border-radius: 999px;
  color: var(--fg-muted);
}
.team-icon-button:hover { background: var(--fill-hover); color: var(--fg); }
.team-icon-button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.team-icon-button:disabled { opacity: 0.5; cursor: default; }
.team-icon-button svg.is-spinning { animation: team-spin 0.9s linear infinite; }
@keyframes team-spin { to { transform: rotate(360deg); } }
.team-ready h3 { margin: 0; font-size: 0.875rem; }
.team-ready p { margin: 0.375rem 0 0; color: var(--fg-muted); font-size: 0.75rem; line-height: 1.5; }
.team-ready-project { display: flex; flex-wrap: wrap; gap: 0.25rem; align-items: baseline; }
.team-ready-project strong { color: var(--fg); font-weight: 550; }
.team-goal { display: grid; gap: 0.625rem; min-width: 0; }
.team-goal-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 0.5rem; }
.team-goal-head > div { min-width: 0; }
.team-goal-head h3 { margin: 0; font-size: 0.875rem; }
.team-goal-project { display: flex; flex-wrap: wrap; gap: 0.25rem; margin: 0.25rem 0 0; color: var(--fg-muted); font-size: 0.75rem; }
.team-goal-project strong { color: var(--fg); font-weight: 550; }
.team-plan-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 0.375rem; }
.team-plan-chips { display: flex; flex-wrap: wrap; gap: 0.3125rem; min-width: 0; }
.team-plan-chip {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  max-width: 100%;
  border-radius: 999px;
  background: var(--fill-hover);
  padding: 0.125rem 0.5rem;
  color: var(--fg-muted);
  font-size: 0.6875rem;
}
.team-plan-chip span { overflow: hidden; text-overflow: ellipsis; }
.team-plan-chip em { font-style: normal; color: var(--fg-subtle, var(--fg-muted)); }
.team-batch-count { color: var(--fg-muted); font-size: 0.6875rem; }
.team-roles h3, .team-tasks h3, .team-reports h3 { margin: 0 0 0.5rem; }
.team-role-list, .team-task-list, .team-report-list { display: grid; gap: 0.5rem; margin: 0; padding: 0; list-style: none; }
.team-role-row, .team-task-row, .team-report-row { min-width: 0; }
.team-role-row + .team-role-row, .team-task-row + .team-task-row, .team-report-row + .team-report-row {
  border-top: 1px solid var(--hairline);
  padding-top: 0.5rem;
}
.team-role-head, .team-task-head, .team-report-head { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; min-width: 0; }
.team-role-head strong, .team-task-head strong, .team-report-head strong { min-width: 0; font-size: 0.8125rem; font-weight: 600; }
.team-role-key { flex: none; color: var(--fg-subtle, var(--fg-muted)); font-size: 0.6875rem; }
.team-role-duty, .team-task-meta, .team-task-deps, .team-report-summary {
  margin: 0.25rem 0 0;
  color: var(--fg-muted);
  font-size: 0.75rem;
  line-height: 1.45;
}
.team-status-badge {
  flex: none;
  border-radius: 999px;
  padding: 0.0625rem 0.4375rem;
  background: var(--fill-hover);
  color: var(--fg-muted);
  font-size: 0.625rem;
  font-weight: 600;
  line-height: 1.4;
}
.team-status-badge.is-running, .team-status-badge.is-queued, .team-status-badge.is-pending {
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  color: var(--accent);
}
.team-status-badge.is-completed { background: color-mix(in srgb, var(--success, #2f855a) 12%, transparent); color: var(--success, #2f855a); }
.team-status-badge.is-failed, .team-status-badge.is-blocked, .team-status-badge.is-cancelled { background: color-mix(in srgb, var(--danger) 10%, transparent); color: var(--danger); }
@media (max-width: 390px) {
  .team-panel { padding: 0.625rem 0.625rem 0.875rem; }
}
@media (prefers-reduced-motion: reduce) {
  .team-switch, .team-switch-knob, .team-primary { transition: none; }
  .team-primary:active:not(:disabled) { transform: none; }
  .team-icon-button svg.is-spinning { animation: none; }
}
</style>
