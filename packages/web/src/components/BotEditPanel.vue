<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ArrowLeft, Blocks, Brain, CalendarClock, ChevronRight, Cpu, FolderGit2, MessageSquareText, UserRound, X } from "lucide-vue-next";
import type { JsonValue, Thread, ThreadEvent, Workspace } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, ThreadScope } from "../thread/store";
import { extractEffortOptions } from "../thread/capabilities";
import { avatarForThread, rememberThreadAvatar, threadSettings, type BotAvatarState } from "../lib/bot-avatar-state";
import type { BotAvatarConfig } from "../lib/bot-avatar/types";
import {
  allocateBotWorkspace,
  botDisabled,
  botLinkedWorkspaces,
  botStarterPrompts,
  setBotDisabled,
  updateBot,
} from "../lib/bot-group-api";
import PluginSlot from "../thread/PluginSlot.vue";
import { PLUGIN_UI_HOST_KEY, type PluginUIHost } from "../thread/plugin-ui";
import BotAvatar from "./BotAvatar.vue";
import BotAutomationsSubpage from "./bot-settings/BotAutomationsSubpage.vue";
import BotCapabilitiesSection from "./BotCapabilitiesSection.vue";
import BotLifecycleCard from "./bot-settings/BotLifecycleCard.vue";
import BotMemoryPanel from "./BotMemoryPanel.vue";
import BotModelSubpage from "./bot-settings/BotModelSubpage.vue";
import BotPersonalitySubpage from "./bot-settings/BotPersonalitySubpage.vue";
import BotProfileSubpage from "./bot-settings/BotProfileSubpage.vue";
import BotSettingsSaveStatus from "./bot-settings/BotSettingsSaveStatus.vue";
import BotWorkspaceSubpage from "./bot-settings/BotWorkspaceSubpage.vue";
import { botSettingsText, type BotSettingsTextKey } from "./bot-settings/labels";
import "./bot-settings/styles.css";

type SettingsPage = "home" | "profile" | "personality" | "model" | "workspace" | "memory" | "automations";
type SaveStatus = "idle" | "saving" | "saved" | "error";

interface SettingsPayload {
  name: string;
  persona: string;
  instructions: string;
  starterPrompts: string[];
  linkedWorkspaces: string[];
  avatar: BotAvatarConfig | null;
  agent?: string;
  model?: string;
  effort?: string;
}

const TEXT_DEBOUNCE_MS = 600;

const props = defineProps<{
  scope: ThreadScope;
  store: ThreadEngine;
  thread: Thread;
  events?: ThreadEvent[];
  locale?: string;
}>();
const emit = defineEmits<{
  close: [];
  saved: [thread: Thread];
  remove: [];
  "disabled-changed": [disabled: boolean];
}>();

const { t, locale: i18nLocale } = useI18n();
const locale = computed(() => props.locale ?? i18nLocale.value);
const text = (key: BotSettingsTextKey) => botSettingsText(locale.value, key);
const pluginHost = inject<PluginUIHost | null>(PLUGIN_UI_HOST_KEY, null);
const hasPluginSections = computed(() => {
  void pluginHost?.revision.value;
  return (pluginHost?.hasOverride("bot.settings.sections") ?? false)
    || (((pluginHost as unknown as { channels?: Map<string, unknown[]> } | null)?.channels?.get("slot:bot.settings.sections")?.length ?? 0) > 0);
});

const page = ref<SettingsPage>("home");
const pageBack = ref<HTMLButtonElement | null>(null);
const automationsPage = ref<InstanceType<typeof BotAutomationsSubpage> | null>(null);
const capabilitiesPage = ref<InstanceType<typeof BotCapabilitiesSection> | null>(null);
const memoryPage = ref<InstanceType<typeof BotMemoryPanel> | null>(null);
const callMemoryRpc = <T>(method: string, input: unknown) => props.store.rpc<T>(method, input, { instanceId: props.scope.instanceId });
const name = ref("");
const persona = ref("");
const instructions = ref("");
const starters = ref<string[]>([]);
const linked = ref<string[]>([]);
const avatar = ref<BotAvatarConfig | undefined>();
const agent = ref("");
const model = ref("");
const effort = ref("");
const avatarPreviewState = ref<BotAvatarState>("idle");
const saveStatus = ref<SaveStatus>("idle");
const saveError = ref("");
const busy = ref(false);
const loadingRuntime = ref(false);
const refreshingModels = ref(false);
const error = ref("");
const notice = ref("");
const workspaceLabel = ref("");
const dedicatedWorkspace = ref(false);
const disabledState = ref(false);

let saveTimer: ReturnType<typeof setTimeout> | null = null;
let inFlight: Promise<void> | null = null;
let composing = false;
let baselineKey = "";
let savedLinkedKey = "[]";
let draftScope: ThreadScope = { instanceId: props.scope.instanceId, threadId: props.scope.threadId };
let draftEpoch = 0;
const savedName = ref("");
let runtimeEpoch = 0;
let summaryEpoch = 0;
let disposed = false;

const memoryCount = ref<number | null>(null);
const memoryEnabled = ref(true);
const automationCounts = ref<{ active: number; total: number } | null>(null);
const localeIsChinese = computed(() => locale.value.toLowerCase().startsWith("zh"));
const localized = (english: string, chinese: string) => localeIsChinese.value ? chinese : english;
const workspaceNavigationSummary = computed(() => {
  const count = linked.value.length;
  if (localeIsChinese.value) return `${dedicatedWorkspace.value ? "专属工作区" : "未分配专属工作区"} · ${count ? `${count} 个关联项目` : "暂无关联项目"}`;
  const projects = count ? `${count} linked ${count === 1 ? "project" : "projects"}` : "no linked projects";
  return `${dedicatedWorkspace.value ? "Private workspace" : "No private workspace"} · ${projects}`;
});
const memoryNavigationSummary = computed(() => {
  if (memoryCount.value === null) return text("memorySummary");
  const count = memoryCount.value;
  if (localeIsChinese.value) {
    if (!memoryEnabled.value) return count ? `已停用 · ${count} 条记忆` : "已停用 · 暂无记忆";
    return count ? `${count} 条记忆` : "暂无记忆";
  }
  if (!memoryEnabled.value) return count ? `Paused · ${count} ${count === 1 ? "memory" : "memories"}` : "Paused · no memories";
  return count ? `${count} ${count === 1 ? "memory" : "memories"}` : "No memories yet";
});
const automationsNavigationSummary = computed(() => {
  if (automationCounts.value === null) return text("automationsSummary");
  const { active, total } = automationCounts.value;
  if (!total) return localized("No automations", "暂无自动化");
  return localeIsChinese.value ? `${active} 项启用 / 共 ${total} 项` : `${active} active / ${total} total`;
});

const claudePluginsHref = computed(() => {
  const params = new URLSearchParams({
    panel: "plugins",
    segment: "claude",
    claudeScope: "bot",
    claudeTarget: props.scope.threadId,
    instance: props.scope.instanceId,
  });
  if (props.thread.workspaceId) params.set("claudeWorkspace", props.thread.workspaceId);
  const permissionMode = (props.thread.settings as { permissionMode?: unknown } | undefined)?.permissionMode;
  if (permissionMode === "approve-reads" || permissionMode === "deny-all") params.set("claudeReadOnly", "1");
  return `/settings?${params.toString()}`;
});
const claudePluginsLabel = computed(() => localized("Claude plugins", "Claude 插件"));
const claudePluginsSummary = computed(() => localized("Manage plugins for this Bot", "管理此 Bot 生效的插件"));
const models = computed(() => props.store.modelsFor(props.scope));
const modelsLoading = computed(() => props.store.data.runtimes[props.store.executionInstanceIdFor(props.scope)]?.modelsLoading ?? false);
const agents = computed(() => props.store.remoteAgentsFor(props.store.executionInstanceIdFor(props.scope)).map((entry) => ({
  ...entry,
  name: entry.name,
  driver: entry.driver,
})));
const efforts = computed(() => extractEffortOptions(props.store.capabilitiesFor(props.scope, agent.value)?.efforts));
const projects = computed<Workspace[]>(() => props.store.workspacesFor(props.scope).filter((workspace) => workspace.kind !== "dedicated"));
const nameInvalid = computed(() => !name.value.trim());
const displayName = computed(() => name.value.trim() || savedName.value);
const pageTitle = computed(() => page.value === "home" ? text("settings") : text(page.value));
const navRows = computed(() => [
  { id: "profile" as const, icon: UserRound, title: text("profile"), summary: persona.value.trim() || text("profileSummary") },
  { id: "personality" as const, icon: MessageSquareText, title: text("personality"), summary: `${starters.value.length}/6 · ${text("personalitySummary")}` },
  { id: "model" as const, icon: Cpu, title: text("model"), summary: [agent.value, model.value, effort.value].filter(Boolean).join(" · ") || text("modelSummary") },
  { id: "workspace" as const, icon: FolderGit2, title: text("workspace"), summary: workspaceNavigationSummary.value },
  { id: "memory" as const, icon: Brain, title: text("memory"), summary: memoryNavigationSummary.value },
  { id: "automations" as const, icon: CalendarClock, title: text("automations"), summary: automationsNavigationSummary.value },
]);

function payload(): SettingsPayload {
  return {
    name: name.value.trim(),
    persona: persona.value,
    instructions: instructions.value,
    starterPrompts: starters.value.map((entry) => entry.trim()).filter(Boolean).slice(0, 6),
    linkedWorkspaces: [...linked.value],
    avatar: avatar.value ? { ...avatar.value } : null,
    ...(agent.value ? { agent: agent.value } : {}),
    ...(model.value ? { model: model.value } : {}),
    ...(effort.value ? { effort: effort.value } : {}),
  };
}

function clearSaveTimer(): void {
  if (saveTimer === null) return;
  clearTimeout(saveTimer);
  saveTimer = null;
}

function syncDraft(): void {
  clearSaveTimer();
  draftEpoch += 1;
  summaryEpoch += 1;
  memoryCount.value = null;
  memoryEnabled.value = true;
  automationCounts.value = null;
  draftScope = { instanceId: props.scope.instanceId, threadId: props.scope.threadId };
  composing = false;
  const settings = threadSettings(props.thread, props.events ?? []);
  name.value = props.thread.title ?? "";
  persona.value = typeof settings.persona === "string" ? settings.persona : "";
  instructions.value = typeof settings.instructions === "string" ? settings.instructions : "";
  starters.value = botStarterPrompts(props.thread, props.events ?? []).map((entry) => entry.prompt);
  linked.value = botLinkedWorkspaces(props.thread, props.events ?? []);
  avatar.value = avatarForThread(props.thread, props.events ?? []);
  avatarPreviewState.value = "idle";
  agent.value = props.thread.switchTarget?.agent ?? props.thread.executionDriver ?? "";
  model.value = props.thread.switchTarget?.model ?? "";
  effort.value = props.thread.switchTarget?.effort ?? "";
  disabledState.value = botDisabled(props.thread, props.events ?? []);
  workspaceLabel.value = props.store.workspacesFor(props.scope).find((entry) => entry.id === props.thread.workspaceId)?.name
    ?? props.thread.workspaceId
    ?? "";
  const botWorkspace = typeof settings.botWorkspace === "object" && settings.botWorkspace !== null
    ? settings.botWorkspace as Record<string, unknown>
    : undefined;
  if (typeof botWorkspace?.name === "string" && botWorkspace.name) workspaceLabel.value = botWorkspace.name;
  else if (typeof botWorkspace?.path === "string" && botWorkspace.path) workspaceLabel.value = botWorkspace.path;
  dedicatedWorkspace.value = botWorkspace?.managed === true
    || settings.dedicatedWorkspace === true
    || (typeof settings.workspace === "object" && settings.workspace !== null
      && (settings.workspace as { managed?: unknown }).managed === true);
  const initial = payload();
  savedName.value = initial.name;
  savedLinkedKey = JSON.stringify(initial.linkedWorkspaces);
  baselineKey = JSON.stringify(initial);
  saveStatus.value = "idle";
  saveError.value = "";
  error.value = "";
  notice.value = "";
}

function summaryStillCurrent(epoch: number, target: ThreadScope): boolean {
  return !disposed
    && epoch === summaryEpoch
    && target.instanceId === props.scope.instanceId
    && target.threadId === props.scope.threadId;
}

/** Read-only home summaries. A missing plugin, an unavailable instance or a failed RPC
 *  all fall back to the existing static copy: the settings page never surfaces an error. */
async function loadSummaries(kind: "all" | "memory" | "automations" = "all"): Promise<void> {
  const target: ThreadScope = { instanceId: props.scope.instanceId, threadId: props.scope.threadId };
  const epoch = ++summaryEpoch;
  const requests: Promise<void>[] = [];
  if (kind !== "automations") {
    requests.push(props.store.rpc<{ enabled?: boolean; entries?: unknown[] }>("plugin.memory.list", {
      threadId: target.threadId,
    }, { instanceId: target.instanceId }).then((result) => {
      if (!summaryStillCurrent(epoch, target)) return;
      memoryCount.value = Array.isArray(result?.entries) ? result.entries.length : 0;
      memoryEnabled.value = result?.enabled !== false;
    }).catch(() => {
      if (!summaryStillCurrent(epoch, target)) return;
      memoryCount.value = null;
      memoryEnabled.value = true;
    }));
  }
  if (kind !== "memory") {
    requests.push(props.store.rpc<{ jobs?: Array<{ threadId?: string; enabled?: boolean }> }>("plugin.scheduler.list", {}, {
      instanceId: target.instanceId,
    }).then((result) => {
      if (!summaryStillCurrent(epoch, target)) return;
      const jobs = (result?.jobs ?? []).filter((job) => job.threadId === target.threadId);
      automationCounts.value = { active: jobs.filter((job) => job.enabled !== false).length, total: jobs.length };
    }).catch(() => {
      if (!summaryStillCurrent(epoch, target)) return;
      automationCounts.value = null;
    }));
  }
  await Promise.allSettled(requests);
}

async function loadRuntime(): Promise<void> {
  const current = ++runtimeEpoch;
  loadingRuntime.value = true;
  try {
    await Promise.all([
      props.store.loadRemoteAgents(props.store.executionInstanceIdFor(props.scope)).catch(() => []),
      props.store.loadWorkspaces(props.scope).catch(() => []),
    ]);
    if (!agent.value || !props.thread.workspaceId) return;
    await Promise.allSettled([
      props.store.loadModels(props.scope, { agent: agent.value, workspace: props.thread.workspaceId }),
      props.store.loadCapabilities(props.scope, { agent: agent.value, workspace: props.thread.workspaceId }),
    ]);
  } finally {
    if (current === runtimeEpoch && !disposed) loadingRuntime.value = false;
  }
}

/** Live re-probe for this Bot's current agent + workspace, keeping what is already on screen. */
async function refreshModels(): Promise<void> {
  if (!agent.value || !props.thread.workspaceId) return;
  refreshingModels.value = true;
  error.value = "";
  const workspace = props.thread.workspaceId;
  try {
    await Promise.all([
      props.store.loadModels(props.scope, { agent: agent.value, workspace, refresh: true }),
      props.store.loadCapabilities(props.scope, { agent: agent.value, workspace, refresh: true }),
    ]);
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    refreshingModels.value = false;
  }
}

function onAgentChange(): void {
  model.value = "";
  effort.value = "";
  if (agent.value) {
    void props.store.loadModels(props.scope, { agent: agent.value, workspace: props.thread.workspaceId }).catch(() => []);
    void props.store.loadCapabilities(props.scope, { agent: agent.value, workspace: props.thread.workspaceId }).catch(() => undefined);
  }
  void flush();
}

function scheduleSave(delay: number): void {
  if (composing) return;
  clearSaveTimer();
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void flush();
  }, delay);
}

async function syncSwitchTarget(thread: Thread, next: SettingsPayload, targetScope: ThreadScope): Promise<Thread> {
  const currentAgent = thread.switchTarget?.agent ?? thread.executionDriver;
  const nextAgent = next.agent || currentAgent || "";
  if (!nextAgent) return thread;
  const changed = nextAgent !== currentAgent
    || next.model !== thread.switchTarget?.model
    || next.effort !== thread.switchTarget?.effort;
  if (!changed) return thread;
  const executionInstanceId = thread.switchTarget?.executionInstanceId ?? thread.executionInstanceId;
  return props.store.switchSet(targetScope, {
    agent: nextAgent,
    ...(next.model ? { model: next.model } : {}),
    ...(next.effort ? { effort: next.effort } : {}),
    ...(executionInstanceId ? { executionInstanceId } : {}),
  }, thread.revision);
}

async function persist(
  next: SettingsPayload,
  targetScope: ThreadScope,
  linkedChanged: boolean,
  updateNotice = true,
): Promise<Thread> {
  // `plugin.bots.update` validates a strict schema without `linkedWorkspaces`, so linked
  // public projects are merged via core `threads.update` whenever they change.
  const result = await updateBot(props.store, {
    instanceId: targetScope.instanceId,
    threadId: targetScope.threadId,
    name: next.name,
    avatar: next.avatar,
    persona: next.persona,
    instructions: next.instructions,
    agent: next.agent,
    model: next.model,
    effort: next.effort,
    starterPrompts: next.starterPrompts,
  });
  if (!result.ok && !result.unavailable) throw new Error(result.message);
  let thread: Thread;
  if (!result.ok) {
    // Core fallback: settings merge on the Thread, then the documented switch RPC
    // for the next turn's agent/model/effort.
    const updated = await props.store.updateThread(targetScope, {
      title: next.name,
      settings: {
        persona: next.persona,
        instructions: next.instructions,
        avatar: next.avatar ? { ...next.avatar } as unknown as JsonValue : null,
        starterPrompts: next.starterPrompts.map((prompt) => ({ prompt })),
        linkedWorkspaces: next.linkedWorkspaces,
      },
    });
    thread = await syncSwitchTarget(updated, next, targetScope);
    if (updateNotice) notice.value = t("bot.fields.coreFallbackNotice");
  } else {
    // The lifecycle plugin writes the Bot profile; linkedWorkspaces merges into core
    // Thread settings, and switchTarget decides which agent/model the next turn runs.
    const baseThread = linkedChanged
      ? await props.store.updateThread(targetScope, {
        settings: { linkedWorkspaces: next.linkedWorkspaces },
      })
      : await props.store.loadThread(targetScope);
    thread = await syncSwitchTarget(baseThread, next, targetScope);
    if (updateNotice) notice.value = "";
  }
  rememberThreadAvatar(thread.id, next.avatar ?? undefined, thread.revision);
  return thread;
}

function isDirty(): boolean {
  return JSON.stringify(payload()) !== baselineKey;
}

/** Commit the current draft now. Edits made while a request is in flight are saved next. */
async function flush(): Promise<void> {
  clearSaveTimer();
  if (composing) return;
  const epoch = draftEpoch;
  const targetScope: ThreadScope = { ...draftScope };
  while (true) {
    if (epoch !== draftEpoch) return;
    if (inFlight) {
      await inFlight;
      if (epoch !== draftEpoch || saveStatus.value === "error") return;
      continue;
    }
    if (composing || epoch !== draftEpoch) return;
    const next = payload();
    if (!next.name) return;
    const key = JSON.stringify(next);
    if (key === baselineKey) return;
    const nextLinkedKey = JSON.stringify(next.linkedWorkspaces);
    const linkedChanged = nextLinkedKey !== savedLinkedKey;
    const run = async (): Promise<void> => {
      saveStatus.value = "saving";
      saveError.value = "";
      try {
        const thread = await persist(next, targetScope, linkedChanged, true);
        if (epoch !== draftEpoch || disposed) return;
        baselineKey = key;
        savedName.value = next.name;
        savedLinkedKey = nextLinkedKey;
        saveStatus.value = "saved";
        emit("saved", thread);
      } catch (cause) {
        if (epoch !== draftEpoch || disposed) return;
        clearSaveTimer();
        saveStatus.value = "error";
        const message = cause instanceof Error ? cause.message : String(cause);
        saveError.value = message ? `${text("saveFailed")} ${message}` : text("saveFailed");
      }
    };
    inFlight = run().finally(() => {
      inFlight = null;
    });
    await inFlight;
    if (epoch !== draftEpoch || saveStatus.value === "error") return;
  }
}

/** Save any dirty draft belonging to the Bot we are leaving, bound strictly to its own scope. */
function flushLeavingDraft(): void {
  clearSaveTimer();
  if (composing) return;
  const leavingScope: ThreadScope = { ...draftScope };
  const leavingDraft = payload();
  if (!leavingDraft.name) return;
  const leavingKey = JSON.stringify(leavingDraft);
  if (leavingKey === baselineKey) return;
  const leavingLinkedChanged = JSON.stringify(leavingDraft.linkedWorkspaces) !== savedLinkedKey;
  const prev = inFlight;
  const run = (async () => {
    if (prev) await prev.catch(() => undefined);
    await persist(leavingDraft, leavingScope, leavingLinkedChanged, false);
  })().catch(() => undefined);
  void run;
}

async function canLeave(): Promise<boolean> {
  if (composing) return false;
  if (page.value === "automations" && automationsPage.value && !(await automationsPage.value.canLeave())) return false;
  if (page.value === "automations" && capabilitiesPage.value && !(await capabilitiesPage.value.flush())) return false;
  if (page.value === "memory" && memoryPage.value && !(await memoryPage.value.flush())) return false;
  await flush();
  return !isDirty() || nameInvalid.value;
}

async function showPage(next: SettingsPage): Promise<void> {
  if (next === page.value || !(await canLeave())) return;
  page.value = next;
  await nextTick();
  pageBack.value?.focus();
}

async function goHome(): Promise<void> {
  if (page.value === "memory" && memoryPage.value && await memoryPage.value.handleBack()) return;
  const leaving = page.value;
  await showPage("home");
  if (page.value !== "home") return;
  if (leaving === "memory") void loadSummaries("memory");
  else if (leaving === "automations") void loadSummaries("automations");
}

async function close(): Promise<void> {
  if (await canLeave()) emit("close");
}

function onText(): void {
  scheduleSave(TEXT_DEBOUNCE_MS);
}

function onInstant(): void {
  void flush();
}

function onComposing(active: boolean): void {
  composing = active;
  if (active) clearSaveTimer();
}

function onBlur(): void {
  if (nameInvalid.value) name.value = savedName.value;
  void flush();
}

async function toggleDisabled(): Promise<void> {
  if (busy.value || !(await canLeave())) return;
  busy.value = true;
  error.value = "";
  notice.value = "";
  const next = !disabledState.value;
  try {
    const result = await setBotDisabled(props.store, {
      instanceId: props.scope.instanceId,
      threadId: props.scope.threadId,
      disabled: next,
    });
    if (!result.ok && !result.unavailable) throw new Error(result.message);
    if (!result.ok) await props.store.updateThread(props.scope, { settings: { botDisabled: next, disabled: next } });
    await props.store.loadThread(props.scope);
    disabledState.value = next;
    emit("disabled-changed", next);
    notice.value = next ? t("bot.lifecycle.disabled", { name: displayName.value }) : t("bot.lifecycle.enabled", { name: displayName.value });
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    busy.value = false;
  }
}

async function remove(): Promise<void> {
  if (await canLeave()) emit("remove");
}

async function allocateWorkspace(): Promise<void> {
  if (busy.value || dedicatedWorkspace.value || !(await canLeave())) return;
  busy.value = true;
  error.value = "";
  try {
    const result = await allocateBotWorkspace(props.store, {
      instanceId: props.scope.instanceId,
      threadId: props.scope.threadId,
    });
    if (!result.ok) throw new Error(result.unavailable ? t("bot.fields.workspacePluginRequired") : result.message);
    workspaceLabel.value = result.data.workspace.name ?? result.data.workspace.cwd ?? result.data.workspace.workspaceId ?? result.data.workspace.id ?? "";
    dedicatedWorkspace.value = true;
    notice.value = t("bot.fields.workspaceCreated");
    await props.store.loadThread(props.scope);
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    busy.value = false;
  }
}

onMounted(() => {
  syncDraft();
  void loadRuntime();
  void loadSummaries();
});
onBeforeUnmount(() => {
  flushLeavingDraft();
  disposed = true;
  runtimeEpoch += 1;
  draftEpoch += 1;
  summaryEpoch += 1;
});
watch(() => [props.scope.instanceId, props.scope.threadId], () => {
  flushLeavingDraft();
  page.value = "home";
  syncDraft();
  void loadRuntime();
  void loadSummaries();
});
</script>

<template>
  <aside class="bot-edit-panel" data-test="thread-persona-panel">
    <header class="bot-edit-header">
      <div class="bot-edit-title">
        <button v-if="page !== 'home'" ref="pageBack" type="button" class="bot-edit-icon" data-test="bot-settings-back" :aria-label="text('back')" @click="goHome">
          <ArrowLeft :size="17" />
        </button>
        <h2>{{ pageTitle }}</h2>
      </div>
      <div class="bot-edit-header-actions">
        <BotSettingsSaveStatus :status="saveStatus" :error="saveError" :locale="locale" @retry="flush" />
        <button type="button" class="bot-edit-icon" data-test="bot-edit-close" :aria-label="text('close')" @click="close">
          <X :size="16" />
        </button>
      </div>
    </header>

    <p v-if="disabledState" class="bot-edit-banner" data-test="bot-edit-disabled-banner">{{ t('bot.prompt.botDisabledWarning') }}</p>

    <div class="bot-edit-body">
      <template v-if="page === 'home'">
        <section class="bot-settings-hero">
          <button type="button" class="bot-settings-hero-avatar" data-test="bot-settings-home-avatar" :aria-label="text('profile')" @click="showPage('profile')">
            <BotAvatar :avatar="avatar" :driver="store.driverFor(scope)" :name="displayName" :size="88" :state="avatarPreviewState" />
          </button>
          <h3>{{ displayName || text('profile') }}</h3>
          <span class="bot-settings-status" :class="{ 'is-disabled': disabledState }" data-test="bot-settings-status">
            {{ disabledState ? text('disabled') : text('running') }}
          </span>
        </section>

        <nav class="bot-settings-nav" :aria-label="text('settings')">
          <button v-for="row in navRows" :key="row.id" type="button" :data-test="`bot-settings-nav-${row.id}`" @click="showPage(row.id)">
            <component :is="row.icon" :size="18" aria-hidden="true" />
            <span class="bot-settings-nav-copy">
              <strong>{{ row.title }}</strong>
              <small>{{ row.summary }}</small>
            </span>
            <ChevronRight :size="15" aria-hidden="true" />
          </button>
        </nav>

        <a class="bot-settings-claude-link" :href="claudePluginsHref" data-test="bot-claude-plugins-link">
          <Blocks :size="18" aria-hidden="true" />
          <span class="bot-settings-nav-copy">
            <strong>{{ claudePluginsLabel }}</strong>
            <small>{{ claudePluginsSummary }}</small>
          </span>
          <ChevronRight :size="15" aria-hidden="true" />
        </a>

        <section v-if="hasPluginSections" class="bot-settings-plugins" data-test="bot-settings-plugin-sections">
          <h3>{{ text('pluginSections') }}</h3>
          <PluginSlot name="bot.settings.sections" :context="{ scope, thread, page, linkedWorkspaces: linked }" :context-key="`${page}:${linked.join(',')}`" />
        </section>

        <BotLifecycleCard :disabled="disabledState" :busy="busy" :locale="locale" @toggle="toggleDisabled" @remove="remove" />
      </template>

      <BotProfileSubpage
        v-else-if="page === 'profile'"
        v-model:name="name"
        v-model:persona="persona"
        v-model:avatar="avatar"
        :driver="store.driverFor(scope)"
        :locale="locale"
        :name-error="nameInvalid"
        :preview-state="avatarPreviewState"
        @text="onText"
        @instant="onInstant"
        @blur="onBlur"
        @composing="onComposing"
        @update:preview-state="avatarPreviewState = $event"
      />
      <BotPersonalitySubpage
        v-else-if="page === 'personality'"
        v-model:instructions="instructions"
        v-model:starters="starters"
        :locale="locale"
        @text="onText"
        @instant="onInstant"
        @blur="onBlur"
        @composing="onComposing"
      />
      <BotModelSubpage
        v-else-if="page === 'model'"
        v-model:agent="agent"
        v-model:model="model"
        v-model:effort="effort"
        :agents="agents"
        :models="models"
        :efforts="efforts"
        :loading-agents="loadingRuntime"
        :loading-models="modelsLoading"
        :refreshing="refreshingModels"
        :locale="locale"
        @agent="onAgentChange"
        @change="onInstant"
        @refresh="refreshModels"
      />
      <BotWorkspaceSubpage
        v-else-if="page === 'workspace'"
        v-model:linked="linked"
        :projects="projects"
        :workspace-label="workspaceLabel"
        :dedicated="dedicatedWorkspace"
        :busy="busy"
        :locale="locale"
        @change="onInstant"
        @create-workspace="allocateWorkspace"
      />
      <BotMemoryPanel
        v-else-if="page === 'memory'"
        :key="`${scope.instanceId}:${scope.threadId}`"
        ref="memoryPage"
        :thread-id="scope.threadId"
        :locale="locale"
        :call-plugin-rpc="callMemoryRpc"
      />
      <template v-else>
        <BotAutomationsSubpage ref="automationsPage" :store="store" :scope="scope" :locale="locale" />
        <BotCapabilitiesSection
          ref="capabilitiesPage"
          :key="`caps-${scope.instanceId}:${scope.threadId}`"
          :store="store"
          :scope="scope"
          :locale="locale"
        />
      </template>

      <p v-if="error" class="bot-edit-error" role="alert" data-test="bot-edit-error">{{ error }}</p>
      <p v-if="notice" class="bot-edit-notice" data-test="bot-edit-notice">{{ notice }}</p>
    </div>
  </aside>
</template>

<style scoped>
.bot-edit-panel { display: flex; flex-direction: column; max-height: min(70vh, 44rem); overflow: hidden; border-bottom: 1px solid var(--border); background: color-mix(in srgb, var(--surface) 74%, var(--bg)); }
.bot-edit-header { display: flex; flex: none; align-items: center; justify-content: space-between; gap: 0.75rem; min-height: 3.5rem; padding: 0.5rem 0.75rem 0.5rem 1rem; }
.bot-edit-title, .bot-edit-header-actions { display: flex; align-items: center; gap: 0.5rem; min-width: 0; }
.bot-edit-title h2 { margin: 0; overflow: hidden; font-size: 0.9375rem; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
.bot-edit-icon { display: grid; flex: none; place-items: center; width: 2.75rem; height: 2.75rem; border: 0; border-radius: 999px; background: transparent; color: var(--fg-muted); cursor: pointer; }
.bot-edit-icon:hover { background: color-mix(in srgb, var(--fg) 7%, transparent); color: var(--fg); }
.bot-edit-banner { flex: none; margin: 0 1rem 0.75rem; border: 1px solid color-mix(in srgb, var(--warning) 35%, var(--border)); border-radius: 0.625rem; background: color-mix(in srgb, var(--warning) 9%, transparent); padding: 0.5rem 0.625rem; font-size: 0.75rem; }
.bot-edit-body { display: grid; grid-auto-rows: max-content; align-content: start; gap: 1rem; min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 0.25rem 1rem 1.25rem; }
.bot-settings-hero { display: flex; flex-direction: column; align-items: center; gap: 0.375rem; padding: 0.5rem 0 0.25rem; text-align: center; }
.bot-settings-hero-avatar { display: grid; place-items: center; min-width: 2.75rem; min-height: 2.75rem; border: 0; border-radius: 999px; background: transparent; cursor: pointer; }
.bot-settings-hero-avatar:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
.bot-settings-hero h3 { max-width: 100%; margin: 0; overflow-wrap: anywhere; font-size: 0.9375rem; font-weight: 600; }
.bot-settings-status { border-radius: 999px; background: color-mix(in srgb, var(--success) 12%, transparent); padding: 0.1875rem 0.5625rem; color: var(--success); font-size: 0.6875rem; font-weight: 600; }
.bot-settings-status.is-disabled { background: color-mix(in srgb, var(--warning) 12%, transparent); color: var(--warning); }
.bot-settings-nav { overflow: hidden; border: 1px solid var(--hairline); border-radius: 0.875rem; background: var(--raised); }
.bot-settings-nav button { display: grid; grid-template-columns: 1.25rem minmax(0, 1fr) 1rem; align-items: center; gap: 0.75rem; width: 100%; min-height: 3.25rem; border: 0; border-bottom: 1px solid var(--hairline); background: transparent; padding: 0.625rem 0.875rem; color: var(--fg-muted); text-align: left; cursor: pointer; }
.bot-settings-nav button:last-child { border-bottom: 0; }
.bot-settings-nav button:hover { background-image: linear-gradient(var(--fill-hover), var(--fill-hover)); }
.bot-settings-nav button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.bot-settings-nav-copy { display: grid; gap: 0.125rem; min-width: 0; }
.bot-settings-nav strong { color: var(--fg); font-size: 0.8125rem; font-weight: 550; }
.bot-settings-nav small { overflow: hidden; color: var(--fg-subtle); font-size: 0.6875rem; text-overflow: ellipsis; white-space: nowrap; }
.bot-settings-claude-link { display: grid; grid-template-columns: 1.25rem minmax(0, 1fr) 1rem; align-items: center; gap: 0.75rem; width: 100%; min-height: 3.25rem; border: 1px solid var(--hairline); border-radius: 0.875rem; background: var(--raised); padding: 0.625rem 0.875rem; color: var(--fg-muted); text-align: left; text-decoration: none; }
.bot-settings-claude-link:hover { background-image: linear-gradient(var(--fill-hover), var(--fill-hover)); }
.bot-settings-claude-link:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.bot-settings-plugins { display: grid; gap: 0.5rem; }
.bot-settings-plugins > h3 { margin: 0; color: var(--fg-muted); font-size: 0.6875rem; font-weight: 650; letter-spacing: 0.05em; text-transform: uppercase; }
.bot-edit-error { margin: 0; border-radius: 0.5rem; background: color-mix(in srgb, var(--danger) 9%, transparent); padding: 0.5rem 0.625rem; color: var(--danger); font-size: 0.75rem; }
.bot-edit-notice { margin: 0; color: var(--fg-muted); font-size: 0.75rem; }
@media (prefers-reduced-motion: reduce) {
  .bot-edit-icon, .bot-settings-nav button { transition: none; }
}
</style>
