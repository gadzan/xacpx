<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { CheckCircle2, ChevronDown, Pencil, Plus, RefreshCw, Save, Stethoscope, Trash2, TriangleAlert, OctagonX, X } from "lucide-vue-next";
import {
  adminAgents,
  removeAdminAgent,
  upsertAdminAgent,
  type AdminAgent,
  type AdminAgentTemplate,
} from "../lib/terminal-admin-api";
import PluginSlot from "../thread/PluginSlot.vue";
import type { ThreadEngine, ThreadRemoteAgent } from "../thread/store";
import UiButton from "./UiButton.vue";
import AgentIcon from "./AgentIcon.vue";

const props = withDefaults(defineProps<{
  store: ThreadEngine;
  instanceId: string;
  locale?: string;
}>(), { locale: "en" });

const { t } = useI18n();
const agents = ref<AdminAgent[]>([]);
const templates = ref<AdminAgentTemplate[]>([]);
const loading = ref(true);
const busy = ref(false);
const error = ref("");
const notice = ref("");
const readOnly = ref(false);
const formOpen = ref(false);
const editingName = ref("");
const name = ref("");
const driver = ref("");
const templateName = ref("");
const command = ref("");
const args = ref("");
const envText = ref("");
const model = ref("");
const settingsPolicy = ref("");
const removingName = ref("");
let epoch = 0;
let scopeEpoch = 0;
let disposed = false;
let lifecycleEpoch = 0;

interface LifecycleRecord {
  driver: string;
  name?: string;
  configured?: boolean;
  status?: string;
  source?: string;
  binaryPath?: string;
  installedVersion?: string;
  latestVersion?: string;
  updateAvailable?: boolean;
  executable?: boolean;
  packageSpec?: { manager?: string; packageName?: string; binaryName?: string; installCmd?: string[]; upgradeCmd?: string[] };
  lastScannedAt?: string;
  lastError?: string;
  diagnostics?: Array<{ code?: string; level?: string; message?: string; hint?: string }>;
}

interface LifecycleJob {
  id: string;
  driver: string;
  action?: string;
  status?: string;
  command?: string[];
  fromVersion?: string;
  toVersion?: string;
  outputTail?: string;
  error?: string;
  startedAt?: string;
  finishedAt?: string;
}

interface DoctorResult {
  driver: string;
  healthy?: boolean;
  record?: LifecycleRecord;
  checks?: Array<{ code?: string; level?: string; message?: string; hint?: string }>;
  suggestedAction?: string;
}

const lifecycleRecords = ref<LifecycleRecord[]>([]);
const lifecycleAvailable = ref(false);
const lifecycleOffline = ref(false);
const lifecycleBusy = ref<Record<string, boolean>>({});
const lifecycleChecking = ref(false);
const doctorResults = ref<Record<string, DoctorResult>>({});
const doctorOpen = ref<Record<string, boolean>>({});
const lastJobs = ref<LifecycleJob[]>([]);

function lifecycleFor(agent: AdminAgent): LifecycleRecord | undefined {
  return lifecycleRecords.value.find((record) => record.driver === agent.driver);
}

function canAutoManage(record: LifecycleRecord | undefined): boolean {
  return Boolean(record?.packageSpec?.manager && record.packageSpec.manager !== "manual");
}

function isLifecycleBusy(driver: string): boolean {
  return Boolean(lifecycleBusy.value[driver]);
}

const lifecycleSummary = computed(() => {
  const records = lifecycleRecords.value;
  return {
    ready: records.filter((record) => record.status === "ready" || record.source === "npx-builtin" || record.source === "uvx-builtin").length,
    upgradable: records.filter((record) => record.updateAvailable || record.status === "outdated").length,
    notInstalled: records.filter((record) => record.status === "not-installed").length,
  };
});

function lifecycleBadge(agent: AdminAgent): { text: string; tone: string } {
  const record = lifecycleFor(agent);
  if (!record) {
    const probe = probes.value.find((item) => item.name === agent.name);
    if (probe?.installed === "yes" || probe?.installed === "builtin") return { text: zh.value ? "可用" : "Available", tone: "ok" };
    if (probe?.installed === "unknown") return { text: zh.value ? "状态未知" : "Availability unknown", tone: "warn" };
    return { text: "", tone: "" };
  }
  const version = record.installedVersion ? `v${record.installedVersion}` : "";
  if (record.source === "npx-builtin" || record.source === "uvx-builtin") {
    return { text: `${t("agents.lifecycleBuiltin")}${version ? ` ${version}` : ""}`, tone: "ok" };
  }
  switch (record.status) {
    case "ready": return { text: `${t("agents.lifecycleReady")}${version ? ` ${version}` : ""}`, tone: "ok" };
    case "outdated": {
      const arrow = record.latestVersion ? ` ${version} → v${record.latestVersion}` : version ? ` ${version}` : "";
      return { text: `${t("agents.lifecycleUpdateAvailable")}${arrow}`, tone: "warn" };
    }
    case "not-installed": return { text: t("agents.lifecycleNotInstalled"), tone: "bad" };
    case "broken": return { text: t("agents.lifecycleBroken"), tone: "bad" };
    case "unknown": return record.lastError ? { text: t("agents.lifecycleBroken"), tone: "bad" } : { text: zh.value ? "状态未知" : "Availability unknown", tone: "warn" };
    default:
      return record.updateAvailable
        ? { text: `${t("agents.lifecycleUpdateAvailable")}${version ? ` ${version}` : ""}`, tone: "warn" }
        : { text: version, tone: "ok" };
  }
}

function suggestedActionLabel(action?: string): string {
  if (action === "install") return t("agents.lifecycleSuggestedInstall");
  if (action === "upgrade") return t("agents.lifecycleSuggestedUpgrade");
  if (action === "fix-path") return t("agents.lifecycleSuggestedFixPath");
  return t("agents.lifecycleSuggestedNone");
}

function lastJobFor(driver: string): LifecycleJob | undefined {
  return lastJobs.value.find((job) => job.driver === driver);
}

function setLifecycleBusy(driver: string, value: boolean): void {
  lifecycleBusy.value = { ...lifecycleBusy.value, [driver]: value };
}

async function refreshLifecycle(): Promise<void> {
  const current = ++lifecycleEpoch;
  try {
    const result = await props.store.rpc<{ items?: LifecycleRecord[]; activeJobs?: LifecycleJob[]; recentJobs?: LifecycleJob[] }>(
      "plugin.agent_lifecycle.status", {},
    );
    if (disposed || current !== lifecycleEpoch) return;
    lifecycleRecords.value = result?.items ?? [];
    lastJobs.value = [...(result?.activeJobs ?? []), ...(result?.recentJobs ?? [])];
    lifecycleAvailable.value = true;
  } catch {
    if (!disposed && current === lifecycleEpoch) lifecycleAvailable.value = false;
  }
}

async function scanLifecycle(force = true): Promise<void> {
  const current = ++lifecycleEpoch;
  try {
    const result = await props.store.rpc<{ items?: LifecycleRecord[] }>(
      "plugin.agent_lifecycle.scan", { force },
    );
    if (disposed || current !== lifecycleEpoch) return;
    if (result?.items) lifecycleRecords.value = result.items;
    lifecycleAvailable.value = true;
  } catch {
    if (!disposed && current === lifecycleEpoch) lifecycleAvailable.value = false;
  }
}

async function checkUpdates(): Promise<void> {
  if (lifecycleChecking.value) return;
  lifecycleChecking.value = true;
  const scanEpoch = lifecycleEpoch;
  try {
    const result = await props.store.rpc<{ items?: LifecycleRecord[]; offlineFallback?: boolean }>(
      "plugin.agent_lifecycle.checkUpdates", { force: true },
    );
    lifecycleChecking.value = false;
    if (disposed || scanEpoch !== lifecycleEpoch) return;
    if (result?.items) lifecycleRecords.value = result.items;
    lifecycleOffline.value = Boolean(result?.offlineFallback);
    lifecycleAvailable.value = true;
    if (!result?.offlineFallback) notice.value = t("agents.lifecycleChecked");
  } catch {
    if (!disposed) lifecycleChecking.value = false;
  }
}

async function runLifecycleAction(agent: AdminAgent, action: "install" | "upgrade"): Promise<void> {
  const driver = agent.driver;
  if (isLifecycleBusy(driver)) return;
  setLifecycleBusy(driver, true);
  error.value = "";
  notice.value = action === "install" ? t("agents.lifecycleInstallStarted", { name: agent.name }) : t("agents.lifecycleUpgradeStarted", { name: agent.name });
  try {
    const result = await props.store.rpc<{ ok?: boolean; job?: LifecycleJob; record?: LifecycleRecord }>(
      `plugin.agent_lifecycle.${action}`, { driver },
    );
    setLifecycleBusy(driver, false);
    if (disposed) return;
    if (result?.record) {
      lifecycleRecords.value = lifecycleRecords.value.map((record) => record.driver === driver ? result.record! : record);
    }
    if (result?.job) {
      lastJobs.value = [result.job, ...lastJobs.value.filter((job) => job.id !== result.job!.id)];
    }
    void refreshLifecycle();
  } catch (cause) {
    if (!disposed) {
      setLifecycleBusy(driver, false);
      error.value = cause instanceof Error ? cause.message : String(cause);
    }
  }
}

async function toggleDoctor(agent: AdminAgent): Promise<void> {
  const driver = agent.driver;
  if (doctorOpen.value[driver]) {
    doctorOpen.value = { ...doctorOpen.value, [driver]: false };
    return;
  }
  doctorOpen.value = { ...doctorOpen.value, [driver]: true };
  if (doctorResults.value[driver]) return;
  if (isLifecycleBusy(driver)) return;
  setLifecycleBusy(driver, true);
  try {
    const result = await props.store.rpc<DoctorResult>("plugin.agent_lifecycle.doctor", { driver });
    setLifecycleBusy(driver, false);
    if (disposed) return;
    doctorResults.value = { ...doctorResults.value, [driver]: result };
    if (result?.record) {
      lifecycleRecords.value = lifecycleRecords.value.map((record) => record.driver === driver ? result.record! : record);
      lifecycleAvailable.value = true;
    }
    void refreshLifecycle();
  } catch (cause) {
    if (!disposed) {
      setLifecycleBusy(driver, false);
      error.value = cause instanceof Error ? cause.message : String(cause);
    }
  }
}
const filter = ref("");
const probes = ref<ThreadRemoteAgent[]>([]);
const probeFailed = ref(false);
const zh = computed(() => props.locale.startsWith("zh"));
const visible = computed(() => {
  const query = filter.value.trim().toLowerCase();
  return agents.value.filter((agent) => `${agent.name} ${agent.driver}`.toLowerCase().includes(query));
});
/** UI-007 §3: templates default-collapsed behind a one-line summary AFTER
 *  the configured list, so the first configured agent is always on the
 *  first screen. A non-empty search auto-expands and filters pills with
 *  the same query semantics as `visible`; clearing the search restores
 *  the user's manual state. */
const templatesManualOpen = ref(false);
const templateQuery = computed(() => filter.value.trim().toLowerCase());
const visibleTemplates = computed(() => {
  const query = templateQuery.value;
  if (!query) return templates.value;
  return templates.value.filter((template) => `${template.name} ${template.driver ?? ""}`.toLowerCase().includes(query));
});
const templatesOpen = computed(() => {
  if (templateQuery.value) return visibleTemplates.value.length > 0;
  return templatesManualOpen.value;
});
const templatesSummaryText = computed(() => {
  const label = t("agents.templates");
  if (templateQuery.value) {
    const count = visibleTemplates.value.length;
    return zh.value ? `${label} · ${count} 个匹配` : `${label} · ${count} matching`;
  }
  const count = templates.value.length;
  return zh.value ? `${label} · 共 ${count} 个` : `${label} · ${count} total`;
});
function toggleTemplates(): void {
  if (templateQuery.value) return;
  templatesManualOpen.value = !templatesManualOpen.value;
}

function probeStatus(agent: AdminAgent): string {
  const badge = lifecycleBadge(agent);
  if (badge.text) return badge.text;
  return "";
}

const slotKey = computed(() => JSON.stringify({
  agents: agents.value.map((agent) => ({
    name: agent.name,
    driver: agent.driver,
    command: agent.command,
    argv: agent.argv,
    env: agent.env,
    model: agent.model,
    settingsPolicy: agent.settingsPolicy,
  })),
  templates: templates.value.map((template) => template.name),
}));

function closeForm(): void {
  formOpen.value = false;
  editingName.value = "";
  name.value = "";
  driver.value = "";
  templateName.value = "";
  command.value = "";
  args.value = "";
  envText.value = "";
  model.value = "";
  settingsPolicy.value = "";
}

function startCreate(template?: AdminAgentTemplate): void {
  if (readOnly.value) return;
  closeForm();
  formOpen.value = true;
  if (template) {
    name.value = template.name;
    driver.value = template.driver;
    templateName.value = template.name;
  }
}

function startEdit(agent: AdminAgent): void {
  if (readOnly.value) return;
  closeForm();
  formOpen.value = true;
  editingName.value = agent.name;
  name.value = agent.name;
  driver.value = agent.driver;
  command.value = agent.command ?? "";
  args.value = agent.argv?.join("\n") ?? "";
  envText.value = Object.entries(agent.env ?? {}).map(([key, value]) => `${key}=${value}`).join("\n");
  model.value = agent.model ?? "";
  settingsPolicy.value = agent.settingsPolicy ?? "";
}

function parseArgs(): string[] {
  return args.value.split(/\r?\n/).map((entry) => entry.trim()).filter(Boolean);
}

function parseEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const raw of envText.value.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const index = line.indexOf("=");
    if (index <= 0) throw new Error(t("agents.envInvalid", { line }));
    const key = line.slice(0, index).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error(t("agents.envInvalid", { line }));
    env[key] = line.slice(index + 1);
  }
  return env;
}

async function load(): Promise<void> {
  const current = ++epoch;
  const account = props.store.accountEpoch();
  const instanceId = props.instanceId;
  loading.value = true;
  error.value = "";
  probeFailed.value = false;
  try {
    const [response, probe] = await Promise.all([
      adminAgents(props.store, { instanceId }),
      props.store.rpc<{ agents: ThreadRemoteAgent[] }>("remote.agents.list", { executionInstanceId: instanceId })
        .then((result) => ({ agents: result.agents, failed: false }))
        .catch(() => ({ agents: [] as ThreadRemoteAgent[], failed: true })),
    ]);
    if (disposed || current !== epoch || instanceId !== props.instanceId || account !== props.store.accountEpoch()) return;
    probes.value = probe.agents;
    probeFailed.value = probe.failed;
    if (response.ok) {
      readOnly.value = false;
      agents.value = response.data.agents;
      templates.value = response.data.templates.length ? response.data.templates : response.data.catalog;
    } else if (response.unavailable) {
      readOnly.value = true;
      templates.value = [];
      agents.value = (probe.failed ? props.store.remoteAgentsFor(instanceId) : probe.agents).map((agent) => ({
        name: agent.name,
        driver: agent.driver ?? agent.name,
      }));
    } else {
      throw new Error(response.message);
    }
    void scanLifecycle(true);
  } catch (cause) {
    if (disposed || current !== epoch || instanceId !== props.instanceId || account !== props.store.accountEpoch()) return;
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (!disposed && current === epoch && instanceId === props.instanceId && account === props.store.accountEpoch()) loading.value = false;
  }
}

async function createFromTemplate(template: AdminAgentTemplate): Promise<void> {
  if (busy.value || readOnly.value) return;
  busy.value = true;
  error.value = "";
  notice.value = "";
  const current = scopeEpoch;
  const instanceId = props.instanceId;
  const account = props.store.accountEpoch();
  try {
    const response = await upsertAdminAgent(props.store, {
      instanceId,
      name: template.name,
      template: template.name,
    });
    if (disposed || current !== scopeEpoch || account !== props.store.accountEpoch()) return;
    if (!response.ok) throw new Error(response.message);
    notice.value = t("agents.saved", { name: response.data.agent.name });
    await load();
  } catch (cause) {
    if (!disposed && current === scopeEpoch && account === props.store.accountEpoch()) error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (!disposed && current === scopeEpoch && account === props.store.accountEpoch()) busy.value = false;
  }
}

async function save(): Promise<void> {
  if (busy.value || readOnly.value) return;
  const trimmedName = name.value.trim();
  if (!trimmedName) return;
  busy.value = true;
  error.value = "";
  notice.value = "";
  const current = scopeEpoch;
  const instanceId = props.instanceId;
  const account = props.store.accountEpoch();
  try {
    const parsedArgs = parseArgs();
    if (command.value.trim() && parsedArgs.length) throw new Error(t("agents.commandArgsConflict"));
    const env = parseEnv();
    const response = await upsertAdminAgent(props.store, {
      instanceId,
      name: trimmedName,
      ...(templateName.value ? { template: templateName.value } : {}),
      ...(driver.value.trim() ? { driver: driver.value.trim() } : {}),
      ...(command.value.trim() ? { command: command.value.trim() } : {}),
      ...(parsedArgs.length ? { args: parsedArgs } : {}),
      // Always send the field: an omitted env keeps the backend's previous
      // values, so clearing every row must be expressed as {} explicitly.
      env,
      model: model.value.trim(),
      ...(settingsPolicy.value ? { settingsPolicy: settingsPolicy.value as AdminAgent["settingsPolicy"] } : {}),
    });
    if (disposed || current !== scopeEpoch || account !== props.store.accountEpoch()) return;
    if (!response.ok) throw new Error(response.message);
    notice.value = t("agents.saved", { name: response.data.agent.name });
    closeForm();
    await load();
  } catch (cause) {
    if (!disposed && current === scopeEpoch && account === props.store.accountEpoch()) error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (!disposed && current === scopeEpoch && account === props.store.accountEpoch()) busy.value = false;
  }
}

async function remove(agent: AdminAgent): Promise<void> {
  if (busy.value || readOnly.value) return;
  if (removingName.value !== agent.name) {
    removingName.value = agent.name;
    return;
  }
  busy.value = true;
  error.value = "";
  notice.value = "";
  const current = scopeEpoch;
  const instanceId = props.instanceId;
  const account = props.store.accountEpoch();
  try {
    const response = await removeAdminAgent(props.store, { instanceId, name: agent.name });
    if (disposed || current !== scopeEpoch || account !== props.store.accountEpoch()) return;
    if (!response.ok) throw new Error(response.message);
    notice.value = t("agents.removed", { name: agent.name });
    removingName.value = "";
    await load();
  } catch (cause) {
    if (!disposed && current === scopeEpoch && account === props.store.accountEpoch()) error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (!disposed && current === scopeEpoch && account === props.store.accountEpoch()) busy.value = false;
  }
}

function agentSummary(agent: AdminAgent): string {
  if (agent.command) return agent.command;
  if (agent.argv?.length) return agent.argv.join(" ");
  return agent.driver;
}

watch(() => props.instanceId, () => {
  ++scopeEpoch;
  ++lifecycleEpoch;
  busy.value = false;
  lifecycleRecords.value = [];
  lifecycleAvailable.value = false;
  lifecycleOffline.value = false;
  lifecycleBusy.value = {};
  lifecycleChecking.value = false;
  doctorResults.value = {};
  doctorOpen.value = {};
  lastJobs.value = [];
  agents.value = [];
  templates.value = [];
  probes.value = [];
  filter.value = "";
  notice.value = "";
  removingName.value = "";
  closeForm();
  void load();
}, { flush: "sync" });
onMounted(() => void load());
onBeforeUnmount(() => { disposed = true; ++epoch; ++scopeEpoch; ++lifecycleEpoch; });
</script>

<template>
  <section class="agents-manager" data-test="agents-manager">
    <PluginSlot name="admin.agents" :context-key="slotKey" :context="{ instanceId, agents, templates, readOnly }" />

    <div class="agents-manager-head">
      <div>
        <h3>{{ t("agents.title") }}</h3>
        <p>{{ t("agents.managerHint") }}</p>
      </div>
      <button v-if="!readOnly && !formOpen" type="button" class="agents-add" data-test="agents-add-toggle" :disabled="busy || loading" @click="startCreate()">
        <Plus :size="14" />{{ t("agents.add") }}
      </button>
    </div>
    <div class="agents-search"><input v-model="filter" data-test="agents-filter" :aria-label="zh ? '搜索引擎或驱动' : 'Search engines or drivers'" :placeholder="zh ? '搜索引擎或驱动…' : 'Search engines or drivers…'" /><button v-if="lifecycleAvailable" type="button" class="agents-check-updates" data-test="agents-lifecycle-check" :disabled="lifecycleChecking || loading" @click="void checkUpdates()"><RefreshCw :size="13" :class="lifecycleChecking ? 'is-spinning' : ''" />{{ t("agents.lifecycleCheckUpdates") }}</button><button type="button" data-test="agents-refresh" :disabled="busy || loading" :aria-label="zh ? '刷新' : 'Refresh'" @click="load"><RefreshCw :size="15" /></button></div>
    <p class="agents-count">{{ zh ? `${visible.length} 个引擎` : `${visible.length} engine${visible.length === 1 ? '' : 's'}` }}</p>
    <div v-if="lifecycleAvailable" class="agents-lifecycle-summary" data-test="agents-lifecycle-summary">
      <span class="agents-summary-chip" data-test="agents-summary-ready">{{ t("agents.lifecycleSummaryReady", { count: lifecycleSummary.ready }) }}</span>
      <span class="agents-summary-chip is-warn" data-test="agents-summary-upgradable">{{ t("agents.lifecycleSummaryUpgradable", { count: lifecycleSummary.upgradable }) }}</span>
      <span class="agents-summary-chip" data-test="agents-summary-not-installed">{{ t("agents.lifecycleSummaryNotInstalled", { count: lifecycleSummary.notInstalled }) }}</span>
      <span v-if="lifecycleOffline" class="agents-summary-offline" data-test="agents-lifecycle-offline">{{ t("agents.lifecycleOffline") }}</span>
    </div>

    <p v-if="readOnly" class="agents-notice" data-test="agents-readonly">{{ t("agents.managementUnavailable") }}</p>
    <p v-if="error" class="agents-error" data-test="agents-error">{{ error }}</p>
    <p v-if="probeFailed" class="agents-notice">{{ zh ? "无法读取引擎可用状态，可刷新重试。" : "Engine availability could not be checked. Refresh to retry." }}</p>
    <p v-if="notice" class="agents-notice" data-test="agents-notice">{{ notice }}</p>
    <p v-if="loading" class="agents-empty">{{ t("common.loading") }}</p>

    <template v-else>
      <div v-if="!visible.length" class="agents-empty" data-test="agents-empty"><p>{{ filter.trim() ? (zh ? "没有匹配的引擎" : "No matching engines") : t("agents.empty") }}</p><button v-if="filter.trim()" type="button" data-test="agents-clear-filter" @click="filter = ''">{{ zh ? "清除搜索" : "Clear search" }}</button></div>
      <ul v-else class="agents-list">
        <li v-for="agent in visible" :key="agent.name" class="agents-row" :data-test="`agents-row-${agent.name}`">
          <AgentIcon :driver="agent.driver" :size="28" />
          <div class="agents-main">
            <strong>{{ agent.name }}</strong>
            <small v-if="agentSummary(agent) !== agent.driver">{{ agentSummary(agent) }}</small>
            <span class="agents-driver">{{ agent.driver }}</span><span v-if="probeStatus(agent)" class="agents-status" :class="`is-${lifecycleBadge(agent).tone}`" :data-test="`agents-status-${agent.name}`">{{ probeStatus(agent) }}</span>
            <span v-if="lifecycleFor(agent)?.binaryPath" class="agents-path" :title="lifecycleFor(agent)?.binaryPath">{{ t("agents.lifecyclePath") }}: {{ lifecycleFor(agent)?.binaryPath }}</span>
            <span v-if="lifecycleFor(agent)?.source" class="agents-path" :title="lifecycleFor(agent)?.source">{{ t("agents.lifecycleSource") }}: {{ lifecycleFor(agent)?.source }}</span>
            <div v-if="lifecycleAvailable && lifecycleFor(agent)" class="agents-lifecycle-actions">
              <button
                v-if="lifecycleFor(agent)?.status === 'not-installed' && canAutoManage(lifecycleFor(agent))"
                type="button"
                class="agents-lifecycle-action"
                :data-test="`agents-install-${agent.name}`"
                :disabled="isLifecycleBusy(agent.driver)"
                @click="void runLifecycleAction(agent, 'install')"
              >{{ t("agents.lifecycleInstall") }}</button>
              <button
                v-else-if="lifecycleFor(agent)?.updateAvailable && canAutoManage(lifecycleFor(agent))"
                type="button"
                class="agents-lifecycle-action is-primary"
                :data-test="`agents-upgrade-${agent.name}`"
                :disabled="isLifecycleBusy(agent.driver)"
                @click="void runLifecycleAction(agent, 'upgrade')"
              >{{ t("agents.lifecycleUpgrade") }}</button>
              <button
                type="button"
                class="agents-lifecycle-action"
                :data-test="`agents-doctor-${agent.name}`"
                :aria-expanded="Boolean(doctorOpen[agent.driver])"
                :disabled="isLifecycleBusy(agent.driver)"
                @click="void toggleDoctor(agent)"
              ><Stethoscope :size="13" />{{ isLifecycleBusy(agent.driver) ? t("agents.lifecycleDoctorBusy") : t("agents.lifecycleDoctor") }}</button>
            </div>
          </div>
        <div v-if="doctorOpen[agent.driver]" class="agents-doctor" :data-test="`agents-doctor-panel-${agent.name}`">
          <template v-if="doctorResults[agent.driver]">
            <p class="agents-doctor-suggested" :data-test="`agents-doctor-suggested-${agent.name}`">{{ suggestedActionLabel(doctorResults[agent.driver]?.suggestedAction) }}</p>
            <ul class="agents-doctor-checks">
              <li v-for="(check, index) in doctorResults[agent.driver]?.checks ?? []" :key="check.code || index" class="agents-doctor-check" :class="`is-${check.level || 'ok'}`" :data-test="`agents-doctor-check-${agent.name}`">
                <CheckCircle2 v-if="check.level === 'ok'" :size="13" />
                <TriangleAlert v-else-if="check.level === 'warn'" :size="13" />
                <OctagonX v-else :size="13" />
                <span>
                  <strong>{{ check.message }}</strong>
                  <small v-if="check.hint">{{ check.hint }}</small>
                </span>
              </li>
            </ul>
            <pre v-if="lastJobFor(agent.driver)?.outputTail" class="agents-doctor-output" :data-test="`agents-last-command-${agent.name}`">{{ t("agents.lifecycleLastCommand") }}
{{ lastJobFor(agent.driver)?.error || lastJobFor(agent.driver)?.outputTail }}</pre>
          </template>
          <p v-else class="agents-doctor-loading">{{ t("agents.lifecycleDoctorBusy") }}</p>
        </div>
        <div v-if="!readOnly" class="agents-row-actions">
          <button type="button" :disabled="busy" :data-test="`agents-edit-${agent.name}`" :aria-label="t('agents.edit', { name: agent.name })" @click="startEdit(agent)">
            <Pencil :size="13" />
          </button>
          <button
            type="button"
            class="agents-remove"
            :class="{ confirm: removingName === agent.name }"
            :data-test="`agents-remove-${agent.name}`"
            :title="removingName === agent.name ? t('agents.removeConfirmHint') : t('agents.remove', { name: agent.name })"
            :aria-label="t('agents.removeAria', { name: agent.name })"
            :disabled="busy"
            @click="void remove(agent)"
          >
            <Trash2 :size="13" />
          </button>
        </div>
        </li>
      </ul>

      <div v-if="!readOnly && templates.length" class="agents-templates" data-test="agents-templates">
        <button
          type="button"
          class="agents-templates-toggle"
          data-test="agents-templates-toggle"
          :aria-expanded="templatesOpen"
          :disabled="Boolean(templateQuery) && !visibleTemplates.length"
          @click="toggleTemplates"
        >
          <Plus :size="13" aria-hidden="true" />
          <span class="agents-templates-toggle-label">{{ templatesSummaryText }}</span>
          <ChevronDown :size="13" class="agents-templates-chevron" :class="{ 'is-open': templatesOpen }" aria-hidden="true" />
        </button>
        <div v-if="templatesOpen" class="agents-templates-wall">
          <button
            v-for="template in visibleTemplates"
            :key="template.name"
            type="button"
            :data-test="`agents-template-${template.name}`"
            :disabled="busy"
            @click="void createFromTemplate(template)"
          >
            <Plus :size="12" />{{ template.name }}
          </button>
        </div>
      </div>

      <form v-if="formOpen && !readOnly" class="agents-form" data-test="agents-form" @submit.prevent="save">
        <div class="agents-form-grid">
          <label>
            <span>{{ t("agents.name") }}</span>
            <input v-model="name" data-test="agents-name" :readonly="Boolean(editingName)" required />
          </label>
          <label>
            <span>{{ t("agents.driver") }}</span>
            <input v-model="driver" data-test="agents-driver" :placeholder="t('agents.driverPlaceholder')" />
          </label>
          <label>
            <span>{{ t("agents.template") }}</span>
            <select v-model="templateName" data-test="agents-template" :disabled="Boolean(editingName)">
              <option value="">{{ t("common.none") }}</option>
              <option v-for="template in templates" :key="template.name" :value="template.name">{{ template.name }}</option>
            </select>
          </label>
          <label>
            <span>{{ t("agents.model") }}</span>
            <input v-model="model" data-test="agents-model" :placeholder="t('agents.optional')" />
          </label>
        </div>
        <label class="agents-wide">
          <span>{{ t("agents.command") }}</span>
          <input v-model="command" data-test="agents-command" :placeholder="t('agents.commandPlaceholder')" />
        </label>
        <label class="agents-wide">
          <span>{{ t("agents.args") }}</span>
          <textarea v-model="args" data-test="agents-args" rows="2" :placeholder="t('agents.argsPlaceholder')" />
        </label>
        <label class="agents-wide">
          <span>{{ t("agents.env") }}</span>
          <textarea v-model="envText" data-test="agents-env" rows="2" :placeholder="t('agents.envPlaceholder')" />
        </label>
        <label>
          <span>{{ t("agents.settingsPolicy") }}</span>
          <select v-model="settingsPolicy" data-test="agents-policy">
            <option value="">{{ t("common.default") }}</option>
            <option value="provider-only">provider-only</option>
            <option value="isolated">isolated</option>
            <option value="full-user">full-user</option>
          </select>
        </label>
        <p class="agents-form-hint">{{ t("agents.commandArgsHint") }}</p>
        <div class="agents-form-actions">
          <UiButton type="submit" data-test="agents-save" :disabled="busy || !name.trim()">
            <Save :size="14" />{{ busy ? t("common.saving") : t("common.save") }}
          </UiButton>
          <UiButton variant="secondary" data-test="agents-cancel" @click="closeForm">
            <X :size="14" />{{ t("common.cancel") }}
          </UiButton>
        </div>
      </form>
    </template>
  </section>
</template>

<style scoped>
.agents-manager { color: var(--fg); }
.agents-manager-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 0.75rem; }
.agents-manager-head h3 { margin: 0; font-size: 0.875rem; }
.agents-manager-head p { margin: 0.25rem 0 0; color: var(--fg-muted); font-size: 0.75rem; line-height: 1.5; }
.agents-search { display: flex; gap: .5rem; margin-top: .75rem; }
.agents-search input { min-width: 0; flex: 1; min-height: 2rem; padding: 0 .5rem; border: 1px solid var(--border); border-radius: .5rem; background: var(--bg); color: var(--fg); font: inherit; font-size: .8125rem; }
/* UI-007 C-1: desktop square tools are 32px; the check-updates button gets
   its own 12px/padded/gapped rule below instead of inheriting this. */
.agents-search button, .agents-empty button { display: inline-flex; align-items: center; justify-content: center; min-height: 2rem; min-width: 2rem; border: 1px solid var(--border); border-radius: .5rem; background: var(--bg); color: var(--fg); cursor: pointer; }
.agents-search .agents-check-updates { min-height: 2rem; padding: 0 .625rem; gap: .375rem; font-size: .75rem; white-space: nowrap; }
.agents-count { margin: .35rem 0; color: var(--fg-muted); font-size: .75rem; }
.agents-add,
.agents-row button {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--bg);
  color: var(--fg);
  cursor: pointer;
  font: inherit;
  font-size: 0.75rem;
}
.agents-add { flex: 0 0 auto; min-height: 2rem; padding: 0 0.625rem; font-size: 0.75rem; }
.agents-notice { margin: 0.5rem 0 0; color: var(--fg-muted); font-size: 0.75rem; line-height: 1.5; }
.agents-error { margin: 0.5rem 0 0; color: var(--danger); font-size: 0.75rem; }
.agents-empty { padding: 1rem 0; color: var(--fg-muted); text-align: center; font-size: 0.8125rem; }
.agents-templates { margin-top: 0.75rem; }
.agents-templates-toggle { display: flex; align-items: center; gap: 0.375rem; width: 100%; min-height: 2rem; padding: 0 0.625rem; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--bg); color: var(--fg-muted); font: inherit; font-size: 0.75rem; cursor: pointer; }
.agents-templates-toggle:hover { background: var(--fill-hover); border-color: var(--border-hover); color: var(--fg); }
.agents-templates-toggle-label { flex: 1; text-align: left; }
.agents-templates-chevron { transition: transform 150ms ease; }
.agents-templates-chevron.is-open { transform: rotate(180deg); }
.agents-templates-wall { display: flex; flex-wrap: wrap; align-items: center; gap: 0.375rem; margin-top: 0.5rem; }
.agents-templates-wall button {
  display: inline-flex;
  align-items: center;
  gap: 0.1875rem;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg);
  color: var(--fg-muted);
  padding: 0.125rem 0.4375rem;
  font: inherit;
  font-size: 0.6875rem;
  cursor: pointer;
  min-height: 1.75rem;
}
.agents-templates-wall button:hover { background: var(--fill-hover); border-color: var(--border-hover); color: var(--fg); }
.agents-list { margin: 0.5rem 0 0; padding: 0; list-style: none; }
.agents-row { display: flex; align-items: flex-start; gap: 0.5rem; padding: .625rem; border: 1px solid var(--border); border-radius: .75rem; background: var(--surface); margin-bottom: .5rem; }
.agents-row > svg { flex: none; margin-top: 0.125rem; }
.agents-main { min-width: 0; flex: 1; }
.agents-main strong,
.agents-main small { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.agents-main strong { font-size: 0.8125rem; }
.agents-main small { margin-top: 0.125rem; color: var(--fg-muted); font-family: ui-monospace, monospace; font-size: 0.6875rem; }
.agents-driver, .agents-status { display: inline-block; margin: .25rem .25rem 0 0; padding: .125rem .4rem; border-radius: 999px; background: var(--bg); color: var(--fg-muted); font-size: 0.6875rem; overflow-wrap: anywhere; }
.agents-row button { width: 2rem; height: 2rem; flex: 0 0 2rem; justify-content: center; padding: 0; }
/* UI-007 R2 blocker 3: this compound selector outranks the shared
   .agents-row button font:inherit (0,1,1) that flattened the pill to the
   16px root. Pin the 11px step and the 32px desktop height here. */
.agents-row button.agents-lifecycle-action { width: auto; height: auto; min-height: 2rem; flex: 0 1 auto; padding: .25rem .625rem; font-size: .6875rem; }
.agents-row button.agents-remove { color: var(--danger); }
.agents-row button.agents-remove.confirm { border-color: var(--danger); background: color-mix(in srgb, var(--danger) 12%, var(--bg)); }
.agents-form { display: grid; gap: 0.5rem; margin-top: 0.75rem; padding: 0.75rem; border: 1px solid var(--border); border-radius: 0.625rem; background: var(--bg); }
.agents-form-grid { display: grid; gap: 0.5rem; grid-template-columns: repeat(2, minmax(0, 1fr)); }
.agents-form label { display: flex; flex-direction: column; gap: 0.25rem; color: var(--fg-muted); font-size: 0.6875rem; }
.agents-form input,
.agents-form select {
  min-height: 2rem;
  line-height: 1.25;
}
.agents-form input,
.agents-form select,
.agents-form textarea {
  min-width: 0;
  border: 1px solid var(--border);
  border-radius: 0.375rem;
  background: var(--surface);
  color: var(--fg);
  padding: 0 0.5rem;
  font: inherit;
  font-size: 0.75rem;
}
.agents-form textarea { resize: vertical; }
.agents-wide { grid-column: 1 / -1; }
.agents-form-hint { margin: 0; color: var(--fg-muted); font-size: 0.6875rem; }
.agents-form-actions { display: flex; gap: 0.5rem; }
/* UI-007 C-5: save/cancel are UiButton md (32px). The shared rule above
   deliberately excludes them — its font:inherit would flatten UiButton's
   text-ui to the 16px root. They carry their own 12px step here. */
.agents-form-actions button { font-size: 0.75rem; }
button:disabled { opacity: .55; cursor: default; }
.agents-lifecycle-summary { display: flex; flex-wrap: wrap; align-items: center; gap: .375rem; margin-top: .25rem; min-width: 0; }
.agents-summary-chip { display: inline-flex; align-items: center; min-height: 1.5rem; padding: .125rem .5rem; border-radius: 999px; background: var(--bg); border: 1px solid var(--border); color: var(--fg-muted); font-size: .6875rem; white-space: nowrap; }
.agents-summary-chip.is-warn { border-color: var(--accent); color: var(--accent); }
.agents-summary-offline { color: var(--fg-muted); font-size: .6875rem; }
.agents-status.is-ok { color: var(--accent); border-color: var(--accent); }
.agents-status.is-warn { color: var(--fg); border-color: var(--border); background: var(--fill-strong); }
.agents-status.is-bad { color: var(--danger); border-color: var(--danger); }
.agents-status.is- { color: var(--fg-muted); }
.agents-path { display: block; margin-top: .25rem; overflow: hidden; color: var(--fg-muted); font-family: ui-monospace, monospace; font-size: .6875rem; text-overflow: ellipsis; white-space: nowrap; }
.agents-lifecycle-actions { display: flex; flex-wrap: wrap; gap: .375rem; margin-top: .5rem; }
.agents-lifecycle-action { display: inline-flex; align-items: center; gap: .25rem; min-height: 2rem; min-width: 0; padding: .25rem .625rem; border: 1px solid var(--border); border-radius: 999px; background: var(--bg); color: var(--fg); font: inherit; font-size: .6875rem; white-space: nowrap; cursor: pointer; transition: background-color var(--dur-fast, 140ms) var(--ease, ease), border-color var(--dur-fast, 140ms) var(--ease, ease), transform var(--dur-micro, 100ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)); }
.agents-lifecycle-action:hover:not(:disabled) { background: var(--fill-hover); border-color: var(--border-hover); }
.agents-lifecycle-action:active:not(:disabled) { transform: scale(0.97); }
.agents-lifecycle-action.is-primary { border-color: var(--accent); color: var(--accent); }
.agents-row { flex-wrap: wrap; }
.agents-row-actions { display: flex; align-items: flex-start; gap: .5rem; flex: 0 0 auto; }
.agents-row-actions button { width: 2rem; height: 2rem; flex: 0 0 2rem; display: inline-flex; align-items: center; justify-content: center; padding: 0; border: 1px solid var(--border); border-radius: .5rem; background: var(--bg); color: var(--fg); cursor: pointer; }
.agents-doctor { flex: 1 1 100%; min-width: 0; margin-top: .75rem; padding: .625rem; border: 1px solid var(--border); border-radius: .625rem; background: var(--bg); }
.agents-doctor-suggested { margin: 0 0 .5rem; color: var(--fg); font-size: .75rem; font-weight: 600; }
.agents-doctor-checks { margin: 0; padding: 0; list-style: none; display: grid; gap: .375rem; }
.agents-doctor-check { display: flex; align-items: flex-start; gap: .375rem; min-width: 0; font-size: .75rem; }
.agents-doctor-check svg { flex: none; margin-top: .125rem; }
.agents-doctor-check strong { display: block; overflow-wrap: anywhere; }
.agents-doctor-check small { display: block; color: var(--fg-muted); overflow-wrap: anywhere; }
.agents-doctor-check.is-ok svg { color: var(--accent); }
.agents-doctor-check.is-warn svg { color: var(--fg-muted); }
.agents-doctor-check.is-error svg { color: var(--danger); }
.agents-doctor-output { margin: .5rem 0 0; padding: .5rem; border-radius: .375rem; background: var(--surface); color: var(--fg-muted); font-family: ui-monospace, monospace; font-size: .6875rem; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 10rem; overflow-y: auto; }
.agents-doctor-loading { margin: 0; color: var(--fg-muted); font-size: .75rem; }
.is-spinning { animation: agents-spin 900ms linear infinite; }
@keyframes agents-spin { to { transform: rotate(360deg); } }
@media (max-width: 640px) {
  .agents-form-grid { grid-template-columns: minmax(0, 1fr); }
}
@media (pointer: coarse) {
  .agents-search input, .agents-form input, .agents-form select { min-height: 44px; }
  .agents-search button, .agents-empty button, .agents-add { min-height: 44px; min-width: 44px; }
  .agents-row button { width: 44px; height: 44px; flex-basis: 44px; }
  .agents-row button.agents-lifecycle-action { min-height: 44px; }
  .agents-lifecycle-action { min-height: 44px; }
  .agents-templates-wall button { min-height: 44px; }
  .agents-templates-toggle { min-height: 44px; }
}
@media (prefers-reduced-motion: reduce) {
  .agents-lifecycle-action { transition: none; }
  .agents-templates-chevron { transition: none; }
  .is-spinning { animation: none; }
}
</style>
