<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { ArrowLeft, Info, LogOut, RefreshCw } from "lucide-vue-next";
import { useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import { api } from "../api/client";
import { useAuthStore } from "../stores/auth";
import { useRuntimeStore } from "../stores/runtime";
import { useThemeStore } from "../stores/theme";
import { useLocaleStore } from "../stores/locale";
import { SUPPORTED_LOCALES } from "../i18n";
import { confirm } from "../lib/use-confirm";
import {
  pushSupported,
  fetchVapidPublicKey,
  enableDesktopNotifications,
  disableDesktopNotifications,
  subscriptionMatchesKey,
  getExistingSubscription,
  isDesktopNotificationsEnabled,
} from "../lib/web-push";
import Tooltip from "../components/Tooltip.vue";
import UiButton from "../components/UiButton.vue";
import UiSwitch from "../components/UiSwitch.vue";
import AddInstanceDialog from "../components/AddInstanceDialog.vue";
import ManageInstanceDialog from "../components/ManageInstanceDialog.vue";
import PluginSlot from "../thread/PluginSlot.vue";
import EngineSettingsSection from "../components/settings/EngineSettingsSection.vue";
import AutoReviewSettingsSection from "../components/settings/AutoReviewSettingsSection.vue";
import PromptPredictionSettingsSection from "../components/settings/PromptPredictionSettingsSection.vue";
import PluginSettingsSection from "../components/settings/PluginSettingsSection.vue";
import PluginSettingsCard from "../components/settings/PluginSettingsSectionCard.vue";
import {
  PLUGIN_UI_HOST_KEY,
  type PluginUIHost,
  type SettingsSectionGroup,
} from "../thread/plugin-ui";
import { useThreadStore } from "../thread/store";
import { isPluginCapabilityEnabled, PLUGIN_ID } from "../thread/plugin-gate";
import { isPluginUnavailable } from "../lib/bot-group-api";
import { clearTailCache, configureTailCache, readTailCacheConfig } from "../lib/session-tail-cache";

const auth = useAuthStore();
const pluginHost = inject<PluginUIHost | null>(PLUGIN_UI_HOST_KEY, null);
const runtime = useRuntimeStore();
const theme = useThemeStore();
const router = useRouter();
const route = useRoute() as ReturnType<typeof useRoute> | undefined;
const locale = useLocaleStore();
const threadStore = useThreadStore();
/** PRED-008: the suggestion card exists only while its plugin is enabled. */
const promptPredictionCardVisible = computed(() => threadStore.pluginCapabilityEnabled(PLUGIN_ID.promptPrediction));
const addInstanceOpen = ref(false);
const manageInstanceId = ref<string | null>(null);
/** UI-004: which ManageInstanceDialog tab the current opener asked for
 *  ("general" from the machines list, "agents" from the engines card). */
type ManageInstanceTab = "general" | "workspaces" | "agents" | "features";
const manageInitialTab = ref<ManageInstanceTab>("general");
const canPairInstances = computed(() => runtime.config.hostMode === "relay" && runtime.config.capabilities.pairing);
/** UI-004: WorkbenchShell's canManageInstances, verbatim — relay-managed
 *  instance chrome (rename/unpair) only exists on a pairing relay host. */
const canManageInstances = computed(() => Boolean(runtime.config.hostMode === "relay" && runtime.config.capabilities.pairing));
const { t } = useI18n();
const localeLabels: Record<string, string> = { en: "English", "zh-CN": "中文" };
const zh = computed(() => locale.locale.startsWith("zh"));
const relay = ref<{ current: string; latest: string | null; updateAvailable: boolean } | null>(null);
type RelayAutoUpdateSnapshot = {
  enabled: boolean;
  window: { startHour: number; durationHours: number } | null;
  quietPeriodSeconds: number;
  runtime: "dev" | "unsupported" | "supported";
  blockReason: string | null;
  currentVersion: string;
  latestVersion: string | null;
  failureCount: number;
};
const relayAutoUpdate = ref<RelayAutoUpdateSnapshot | null>(null);
const relayAutoWriteHint = ref("");
const tailConfig = ref(readTailCacheConfig());
const tailMaxEvents = ref(tailConfig.value.maxEvents);
const tailCleared = ref(false);
const tailSaved = ref(false);
type SettingsGroup = SettingsSectionGroup;
function queryValue(name: string): string {
  const value = route?.query?.[name];
  return Array.isArray(value) ? String(value[0] ?? "") : typeof value === "string" ? value : "";
}
const SETTINGS_GROUPS: SettingsGroup[] = ["general", "machines", "engines", "usage", "plugins", "storage", "extensions"];
function initialSettingsGroup(): SettingsGroup {
  const panel = queryValue("panel");
  return (SETTINGS_GROUPS as string[]).includes(panel) ? panel as SettingsGroup : "general";
}
const activeGroup = ref<SettingsGroup>(initialSettingsGroup());
const claudeFocusSegment = computed<"claude" | undefined>(() => (queryValue("segment") === "claude" ? "claude" : undefined));
const claudeInitialScope = computed<"instance" | "workspace" | "bot" | undefined>(() => {
  const value = queryValue("claudeScope");
  return value === "instance" || value === "workspace" || value === "bot" ? value : undefined;
});
const claudeInitialTarget = computed(() => queryValue("claudeTarget"));
const claudeInitialWorkspace = computed(() => queryValue("claudeWorkspace"));
const claudeReadOnly = computed(() => queryValue("claudeReadOnly") === "1");

/** Every string this page adds stays inline: `locales/*` is owned elsewhere. */
const copy = computed(() => ({
  accountHint: zh.value ? "当前登录到这台工作台的账号。" : "The account this workbench is signed in as.",
  signedInAs: zh.value ? "已登录" : "Signed in as",
  localAccount: zh.value ? "本地控制台" : "Local console",
  appearanceHint: zh.value ? "主题与界面语言只影响这台设备。" : "Theme and interface language stay on this device.",
  notifHintText: zh.value ? "会话需要你时，在这一台设备上提醒。" : "Get a nudge on this device when a session needs you.",
  theme: zh.value ? "主题" : "Theme",
  relayHint: zh.value ? "中继服务版本与可用更新。" : "Relay version and available updates.",
  relayAutoUpdateHint: zh.value ? "空闲时更新 Hub 并由托管进程重启。默认关闭。" : "Update the hub while idle; your supervisor relaunches it. Off by default.",
  relayAutoOn: zh.value ? "已开启" : "On",
  relayAutoOff: zh.value ? "已关闭" : "Off",
  relayAutoWindow: zh.value ? "更新窗口" : "Window",
  relayAutoQuiet: zh.value ? "静默期" : "Quiet period",
  relayAutoCliHint: zh.value ? "此页只读。在 Hub 本机用 xacpx-relay auto-update set 更改。" : "Read-only here. Change it on the hub machine with xacpx-relay auto-update set.",
  relayAutoDev: zh.value ? "开发构建不可用——此进程直接运行源码。" : "Unavailable in dev builds — this process runs from source.",
  relayAutoUnsupported: zh.value ? "此处不可用——需要以 Restart=always 托管的 systemd 并在 unit 环境声明 XACPX_RELAY_AUTO_UPDATE_RESTART=systemd（容器、pm2 默认形态与前台运行不支持）。" : "Unavailable here — needs systemd with Restart=always and XACPX_RELAY_AUTO_UPDATE_RESTART=systemd declared in the unit environment (containers, default pm2, and foreground runs are not supported).",
  instancesHint: zh.value ? "配对机器、修改名称或解除绑定。" : "Pair machines, rename them, or unpair.",
  cacheHint: zh.value ? "按账号隔离地保留最近会话事件，重开或换页时立即显示。" : "Keeps recent session events per account so a reopen paints instantly.",
  cleared: zh.value ? "已清理" : "Cleared",
  clear: zh.value ? "清理" : "Clear",
  maxEvents: zh.value ? "最多事件" : "Max events",
  manage: zh.value ? "管理" : "Manage",
  loading: zh.value ? "加载中…" : "Loading…",
  versionFailed: zh.value ? "无法读取中继版本。" : "Could not read the relay version.",
  instancesFailed: zh.value ? "无法加载已配对的实例。" : "Could not load paired instances.",
  signOutFailed: zh.value ? "退出登录失败，请重试。" : "Could not sign out. Try again.",
  notifFailed: zh.value ? "通知设置没有生效，请重试。" : "The notification change did not apply. Try again.",
  cacheFailed: zh.value ? "清理本地缓存失败。" : "Could not clear the local cache.",
  refresh: zh.value ? "刷新" : "Refresh",
  saved: zh.value ? "已保存" : "Saved",
  saving: zh.value ? "保存中…" : "Saving…",
  general: zh.value ? "通用" : "General",
  machines: zh.value ? "机器与中继" : "Machines",
  engines: zh.value ? "引擎与智能体" : "Engines",
  usage: zh.value ? "用量与额度" : "Usage",
  plugins: zh.value ? "插件与扩展" : "Plugins",
  storage: zh.value ? "存储与缓存" : "Storage",
  extensions: zh.value ? "扩展" : "Extensions",
  online: zh.value ? "在线" : "Online",
  offline: zh.value ? "离线" : "Offline",
}));

let statusTimer: ReturnType<typeof setTimeout> | null = null;
function clearStatus(): void {
  if (statusTimer) clearTimeout(statusTimer);
  statusTimer = null;
}

// Every async read on this page is tagged, and a late answer is dropped when the page
// unmounted or a newer read (account switch, manual refresh) already won.
let disposed = false;
let relayEpoch = 0;
let instancesEpoch = 0;
let notifEpoch = 0;

const relayLoading = ref(false);
const relayError = ref(false);
let relayAutoEpoch = 0;
const instancesBusy = ref(false);
const instancesError = ref(false);
const signOutBusy = ref(false);
const signOutError = ref(false);
const cacheBusy = ref(false);
const cacheError = ref(false);

const visibleGroups = computed<Array<{ id: SettingsGroup; label: string }>>(() => [
  { id: "general", label: copy.value.general },
  ...(canPairInstances.value || pluginSections.value.machines.length ? [{ id: "machines" as const, label: copy.value.machines }] : []),
  { id: "engines", label: copy.value.engines },
  { id: "usage", label: copy.value.usage },
  { id: "plugins", label: copy.value.plugins },
  { id: "storage", label: copy.value.storage },
  ...(pluginSections.value.extensions.length ? [{ id: "extensions" as const, label: copy.value.extensions }] : []),
]);
/** The machine the reader picked with the settings picker (Plugins tab). Shared
 *  by the machine cards so both surfaces speak about the same machine. Declared
 *  before every computed that reads it (pluginWorkbenchState evaluates eagerly
 *  through pluginSections, so referencing it later in the file would hit the
 *  temporal dead zone). */
const pluginMachineId = ref(queryValue("instance"));
/**
 * The machine the three cards speak to.
 *
 * Direct-local has exactly one daemon, so the cards stay on today's unscoped
 * route. A relay host only has a target once the reader picked one with the
 * page's existing machine picker: probing "local" there would silently ask the
 * hub's own machine, and guessing from pane caches or directory order would be
 * a machine the reader never chose. `null` = no explicit machine yet, so the
 * cards hold no space and nothing is asked.
 */
const machineCardInstanceId = computed<string | null>(() => {
  if (!threadStore.isConfirmedRelay()) return "local";
  const picked = pluginMachineId.value.trim();
  return picked ? picked : null;
});
const pluginWorkbenchState = computed(() => ({
  safeMode: false,
  // The machine cards scope their body reads by this instance. Settings has
  // no workbench pane, so the picked machine is the only honest scope: on a
  // relay with nothing picked the cards are gated away entirely (null), and
  // direct-local keeps "local" exactly as before. No thread is invented.
  activeScope: machineCardInstanceId.value
    ? { instanceId: machineCardInstanceId.value, threadId: "" }
    : null,
  activeView: null,
  locale: locale.locale,
  theme: theme.mode,
}));
const pluginSections = computed(() => {
  void pluginHost?.revision.value;
  const state = pluginWorkbenchState.value;
  const groups: SettingsGroup[] = ["general", "machines", "engines", "usage", "plugins", "storage", "extensions"];
  return Object.fromEntries(groups.map((group) => [
    group,
    pluginHost ? pluginHost.visibleSettingsSections(group, state) : [],
  ])) as Record<SettingsGroup, ReturnType<NonNullable<PluginUIHost>["visibleSettingsSections"]>>;
});
function groupBadge(group: SettingsGroup): string | number | undefined {
  if (!pluginHost) return undefined;
  for (const section of pluginSections.value[group]) {
    const badge = pluginHost.settingsSectionBadge(section);
    if (badge !== undefined) return badge;
  }
  return undefined;
}
function machineBadge(): number | undefined {
  return canPairInstances.value ? threadStore.data.remoteInstances.filter((instance) => instance.online).length : undefined;
}
function showGroup(group: SettingsGroup): void { activeGroup.value = group; }
watch(visibleGroups, (groups) => {
  if (!groups.some((group) => group.id === activeGroup.value)) activeGroup.value = "general";
});
function settingsContextKey(group: SettingsGroup): string {
  // The picked machine is part of the key: a machine switch must remount an
  // already-mounted card body against the new instance, not keep serving the
  // previous machine's state under the new name.
  const machine = machineCardInstanceId.value ?? "";
  return [machine, ...pluginSections.value[group].map((section) => `${section.pluginId}:${section.id}`)].join("|");
}

// --- Machine cards fold: Agent Net / Remote control / Usage each start as one
// --- row (name + live status). Only one is open at a time; the body (the real
// --- section) renders only while open. A card whose backend plugin answers
// --- "unavailable" is hidden entirely instead of leaving an empty shell.
const FOLDABLE_MACHINE_SECTION_IDS = new Set(["agent-net", "remote-control", "usage-dashboard"]);
/**
 * Which backend block each foldable card probes. A card whose block is off is
 * not rendered at all, so its summary probe must not fire either: the probe map
 * below is intersected with this table before every round.
 */
const FOLDABLE_MACHINE_SECTION_PLUGINS: Record<string, string> = {
  "agent-net": PLUGIN_ID.agentNet,
  "remote-control": PLUGIN_ID.remoteControl,
  "usage-dashboard": PLUGIN_ID.usage,
};
// Settings is its own route/frame: the machine the reader picked here is the
// confirmed instance for the app-level gate, so main.ts's built-in activation
// filter and these cards read the same cell (a late reply for a machine we
// already left lands in its own cell and cannot flip this gate). The workbench
// re-asserts its own scope when it mounts again.
watch(machineCardInstanceId, (instanceId) => {
  threadStore.setPluginGateConfirmedInstance(instanceId);
}, { immediate: true });
function machinePluginOn(id: string): boolean {
  const pluginId = FOLDABLE_MACHINE_SECTION_PLUGINS[id];
  if (!pluginId) return true;
  const instanceId = machineCardInstanceId.value;
  if (!instanceId) return false;
  // Relay reads only the picked machine's own cell; local keeps the unscoped
  // table. Either way an unanswered directory defers: we do not know whether
  // the block is on, so we must not probe a block that is about to be off.
  const registry = threadStore.pluginRegistryFor(threadStore.isConfirmedRelay() ? instanceId : undefined);
  if (!registry.loaded) return false;
  return isPluginCapabilityEnabled(registry, pluginId);
}
const openMachineSection = ref<string | null>(null);
type MachineProbe = { state: "loading" | "ready" | "unavailable" | "error"; text?: string };
const machineProbes = ref<Record<string, MachineProbe>>({});
let machineProbeEpoch = 0;

function isFoldableMachineSection(id: string): boolean {
  return FOLDABLE_MACHINE_SECTION_IDS.has(id);
}
function machineSectionVisible(id: string): boolean {
  // One gate for drawing and probing: when the block is off (or the machine is
  // not known yet) the card leaves the page at once, whether or not an earlier
  // probe for it answered; when it comes back, the probe map decides whether
  // the block is actually there.
  if (isFoldableMachineSection(id) && !machinePluginOn(id)) return false;
  return machineProbes.value[id]?.state !== "unavailable";
}
/** Sections that actually have a card to draw right now: the wrapper and the
 *  usage panel's empty state follow these, not the raw host list, so a card
 *  held back by its machine gate never leaves an empty slot behind. */
function visibleSections(sections: typeof pluginSections.value.machines) {
  return sections.filter((section) => machineSectionVisible(section.id));
}
/**
 * Focus rescue for a gate-driven card removal. When a card holding keyboard
 * focus unmounts (its block went off, here or on another client), the browser
 * drops focus to <body> and the reader loses their place. Before the removal
 * lands we remember which visible foldable card held focus; after the DOM
 * settles we move focus to the nearest surviving card toggle in the same
 * group — only when focus was inside the removed card. Focus elsewhere is
 * never touched, and reappearing cards never steal it back.
 */
let focusRescuePending: { group: SettingsGroup; index: number; id: string } | null = null;
/**
 * Locate the foldable card (if any) that currently holds `el`, by DOM
 * containment rather than by the live visible list: on the very change that
 * removes a card, the visible list already excludes it while its DOM node
 * (and its focused toggle/body control) is still mounted.
 */
function cardHolding(el: Element | null): { group: SettingsGroup; id: string; index: number } | null {
  if (!el || el === document.body) return null;
  for (const group of ["machines", "usage"] as const) {
    const panel = document.querySelector(`[data-test="settings-panel-${group}"]`);
    if (!panel || panel.hasAttribute("hidden")) continue;
    const cards = [...panel.querySelectorAll<HTMLElement>("[data-test^=settings-section-]:not([data-test$=-toggle]):not([data-test$=-summary])")];
    const card = cards.find((candidate) => candidate.contains(el));
    if (card) {
      const id = card.getAttribute("data-test")?.replace("settings-section-", "") ?? "";
      if (id) return { group, id, index: cards.indexOf(card) };
    }
  }
  return null;
}
function captureCardFocus(): void {
  const held = cardHolding(document.activeElement);
  focusRescuePending = held && activeGroup.value === held.group ? held : null;
}
// Focus movement itself is the capture signal: by the time a directory flip
// lands, the card may already be gone from the DOM, so remember where focus
// lives on every focusin (and clear it when focus leaves the cards).
function onCardFocusIn(event: FocusEvent): void {
  const held = cardHolding(event.target as HTMLElement | null);
  focusRescuePending = held && activeGroup.value === held.group ? held : null;
}
async function restoreCardFocus(): Promise<void> {
  if (!focusRescuePending) return;
  // Wait for the removal to land first: on the very change that removes the
  // card the post-flush watcher can run while focus is still on the toggle
  // (the browser drops it to <body> only when the node actually unmounts),
  // so deciding here would abandon the rescue. After the DOM has settled,
  // rescue only if focus really fell to <body>.
  await nextTick();
  const pending = focusRescuePending;
  focusRescuePending = null;
  if (!pending) return;
  const active = document.activeElement as HTMLElement | null;
  // Something else already holds focus (or it never left the body because the
  // removal kept it): only rescue a focus that fell to <body>. A group the
  // reader switched to by hand holds their focus on its nav, so the body
  // check alone keeps this from rescuing into a group they left.
  if (active && active !== document.body) return;
  // The removed card is gone by now; pick the surviving card that took its
  // former position (nearest following, else nearest preceding), still by
  // DOM order inside the active panel. When the whole group disappeared
  // with its last card, its nav is gone too: fall back to the group the page
  // itself fell back to (visibleGroups already moved activeGroup there).
  const panel = document.querySelector(`[data-test="settings-panel-${pending.group}"]`);
  const toggles = panel && !panel.hasAttribute("hidden")
    ? [...panel.querySelectorAll<HTMLElement>("[data-test^=settings-section-][data-test$=-toggle]")]
    : [];
  const target = toggles[Math.min(pending.index, toggles.length - 1)];
  (target
    ?? document.querySelector<HTMLElement>(`[data-test="settings-nav-${pending.group}"]`)
    ?? document.querySelector<HTMLElement>(`[data-test="settings-nav-${activeGroup.value}"]`))?.focus();
}
// Keep the snapshot fresh on every gate-relevant change as well, so a flip
// that arrives without a preceding focusin (programmatic focus) is covered.
watch(
  () => [threadStore.data.plugins, threadStore.data.pluginsByInstance, machineProbes.value] as const,
  () => captureCardFocus(),
  { flush: "sync" },
);
// The restore half keys off the same directory inputs (plus the probe map):
// a card can leave because its plugin flipped (directory) or because a probe
// answered unavailable (probe map), and both must rescue focus.
watch(
  () => [threadStore.data.plugins, threadStore.data.pluginsByInstance, machineProbes.value] as const,
  () => { void restoreCardFocus(); },
  { flush: "post" },
);
function onMachineSectionToggle(id: string, open: boolean): void {
  openMachineSection.value = open ? id : (openMachineSection.value === id ? null : openMachineSection.value);
}
const MACHINE_SUMMARY_KEYS: Record<string, { loading: string; unavailable: string }> = {
  "agent-net": { loading: "agentNet.summaryLoading", unavailable: "agentNet.summaryUnavailable" },
  "remote-control": { loading: "remoteControl.summaryLoading", unavailable: "remoteControl.summaryUnavailable" },
  "usage-dashboard": { loading: "usage.summaryLoading", unavailable: "usage.summaryUnavailable" },
};
function machineSummary(id: string): string | undefined {
  const keys = MACHINE_SUMMARY_KEYS[id];
  if (!keys) return undefined;
  const probe = machineProbes.value[id];
  if (!probe || probe.state === "loading") return t(keys.loading);
  if (probe.state === "unavailable") return undefined;
  if (probe.state === "error") return t(keys.unavailable);
  return probe.text;
}
function machineProbeText(id: string, result: unknown): string {
  const record = (value: unknown): Record<string, unknown> =>
    (typeof value === "object" && value !== null ? value as Record<string, unknown> : {});
  if (id === "usage-dashboard") {
    const summary = record(record(result).summary);
    const todayTokens = summary.todayTokens;
    if (typeof todayTokens === "number") {
      return t("usage.summaryToday", { tokens: Math.round(todayTokens).toLocaleString("en-US") });
    }
    const todayCost = summary.todayCostUsd;
    if (typeof todayCost === "number") {
      return t("usage.summaryTodayCost", { cost: todayCost === 0 ? "$0.00" : `$${todayCost.toFixed(2)}` });
    }
    return t("usage.summaryNone");
  }
  if (id === "agent-net") {
    const peers = Array.isArray(record(result).peers) ? record(result).peers as Array<Record<string, unknown>> : [];
    const status = record(record(result).status ?? result);
    const online = peers.length > 0
      ? peers.filter((peer) => peer.online === true).length
      : (typeof status.onlinePeers === "number" ? status.onlinePeers : 0);
    const total = peers.length > 0
      ? peers.length
      : (typeof status.totalPeers === "number" ? status.totalPeers : 0);
    if (total <= 0) return t("agentNet.summaryNoDevices");
    return t("agentNet.summaryOnline", { count: online, total });
  }
  const caps = record(record(result).capabilities ?? result);
  const webrtc = caps.webrtcSignalingReady === true;
  const rfb = caps.rfbAvailable === true;
  if (webrtc && rfb) return t("remoteControl.summaryReady");
  if (webrtc) return t("remoteControl.summaryWebrtcOnly");
  if (rfb) return t("remoteControl.summaryRfbOnly");
  return t("remoteControl.summaryNotReady");
}
async function probeOneMachineSection(id: string, epoch: number): Promise<void> {
  const instanceId = machineCardInstanceId.value;
  if (!instanceId) return;
  machineProbes.value = { ...machineProbes.value, [id]: { state: "loading" } };
  try {
    let result: unknown;
    if (id === "usage-dashboard") {
      result = await threadStore.rpc("plugin.usage.history", { instanceId, limit: 200, range: "all" });
    } else if (id === "agent-net") {
      const [status, peers] = await Promise.all([
        threadStore.rpc("plugin.agent_net.status", { instanceId }).catch(() => null),
        threadStore.rpc("plugin.agent_net.peers.list", { instanceId, includeOffline: true }),
      ]);
      result = { status, peers: (peers as { peers?: unknown } | null)?.peers };
      // Surface the peers list's own shape to machineProbeText via a merged record.
      result = {
        status,
        peers: Array.isArray((peers as { peers?: unknown } | null)?.peers)
          ? (peers as { peers: unknown }).peers
          : [],
      };
      // If peers.list answered with a bare status-like payload, keep counts honest:
      const statusRecord = (typeof status === "object" && status !== null ? status as Record<string, unknown> : {});
      const nested = (typeof statusRecord.status === "object" && statusRecord.status !== null
        ? statusRecord.status as Record<string, unknown> : statusRecord);
      if (!Array.isArray((result as { peers: unknown }).peers) || (result as { peers: unknown[] }).peers.length === 0) {
        result = { status: nested, peers: (result as { peers: unknown }).peers };
      }
      if (disposed || epoch !== machineProbeEpoch) return;
      const text = machineProbeText(id, result);
      machineProbes.value = { ...machineProbes.value, [id]: { state: "ready", text } };
      return;
    } else if (id === "remote-control") {
      result = await threadStore.rpc("plugin.remote_ctrl.capabilities", { instanceId });
    } else {
      return;
    }
    if (disposed || epoch !== machineProbeEpoch) return;
    machineProbes.value = { ...machineProbes.value, [id]: { state: "ready", text: machineProbeText(id, result) } };
  } catch (cause) {
    if (disposed || epoch !== machineProbeEpoch) return;
    machineProbes.value = {
      ...machineProbes.value,
      [id]: { state: isPluginUnavailable(cause) ? "unavailable" : "error" },
    };
  }
}
async function probeMachineSections(ids: string[]): Promise<void> {
  const epoch = ++machineProbeEpoch;
  // Second gate at the call site: a list built before the catalogue landed (or
  // before a toggle reached this tab) must still not probe a disabled block.
  const allowed = ids.filter((id) => machinePluginOn(id));
  if (allowed.length === 0) return;
  await Promise.all(allowed.map((id) => probeOneMachineSection(id, epoch)));
}
let catalogueRequested = false;
/**
 * The card gate can only answer once this instance's catalogue has landed, and
 * a fresh load of `/settings` has no workbench to fetch it: without this the
 * deferred cards would wait behind "Loading device status…" forever. Ask once
 * on a local host (exactly the route whose probes run unscoped). A relay host
 * is left alone — its settings route must not call plugins until the reader
 * picks a machine.
 */
function requestCatalogueOnce(): void {
  if (catalogueRequested) return;
  catalogueRequested = true;
  void (async () => {
    await threadStore.ensureHostMode();
    // Relay: this route deliberately makes no plugin call until the reader picks
    // a machine, so the cards keep deferring here.
    if (threadStore.isConfirmedRelay() || threadStore.pluginRegistryFor().loaded) return;
    await threadStore.listPlugins().catch(() => undefined);
  })();
}
watch(
  () => threadStore.pluginRegistryFor().loaded,
  (loaded) => { if (!loaded) requestCatalogueOnce(); },
  { immediate: true },
);
const foldableMachineSectionIds = computed(() =>
  [...pluginSections.value.machines, ...pluginSections.value.usage]
    .map((section) => section.id)
    .filter((id) => FOLDABLE_MACHINE_SECTION_IDS.has(id))
    // A card whose plugin is disabled leaves the page entirely, so it must not
    // be probed either — that would be a zero-value RPC against a dead domain.
    .filter((id) => machinePluginOn(id))
    .join("|"));
let probedMachine: string | null = null;
watch(
  () => [machineCardInstanceId.value, foldableMachineSectionIds.value] as const,
  ([instanceId, key]) => {
    // A new machine has its own answers: the previous machine's rows are not
    // this machine's status, so drop them before asking again.
    if (instanceId !== probedMachine) {
      probedMachine = instanceId;
      machineProbeEpoch += 1;
      machineProbes.value = {};
    }
    if (!key) return;
    void probeMachineSections(key.split("|"));
  },
  { immediate: true },
);
/** UI-004: "打开智能体管理" opens the instance dialog HERE on the agents
 *  tab — it used to bounce to the workbench home and never show anything.
 *  The engines card passes the instance it is actually showing; fall back
 *  to the page's picked machine, then the first known remote instance,
 *  then the configured default ("local" on a direct host). */
function openAgentsManager(target?: string): void {
  manageInitialTab.value = "agents";
  manageInstanceId.value = target?.trim()
    || machineCardInstanceId.value
    || threadStore.data.remoteInstances[0]?.instanceId
    || runtime.config.defaultInstanceId
    || "local";
}
function openManageInstance(instanceId: string): void {
  manageInitialTab.value = "general";
  manageInstanceId.value = instanceId;
}
/** UI-004: after the dialog changes/removes/closes, the engines card must
 *  show the just-edited agents immediately — refresh the instance list and
 *  re-read this machine's agent roster into the same store cell the card
 *  renders from (a removed machine's roster read failure is expected). */
function refreshAfterManage(): void {
  const target = manageInstanceId.value;
  void loadInstances();
  if (target) void threadStore.loadRemoteAgents(target).catch(() => undefined);
}
function closeManageDialog(): void {
  const target = manageInstanceId.value;
  manageInstanceId.value = null;
  void loadInstances();
  if (target) void threadStore.loadRemoteAgents(target).catch(() => undefined);
}

async function loadVersion(): Promise<void> {
  const current = ++relayEpoch;
  relayLoading.value = true;
  relayError.value = false;
  try {
    const next = await api.get<{ current: string; latest: string | null; updateAvailable: boolean }>("/api/version");
    if (disposed || current !== relayEpoch) return;
    relay.value = next;
  } catch {
    if (disposed || current !== relayEpoch) return;
    relayError.value = true;
  } finally {
    if (current === relayEpoch) relayLoading.value = false;
  }
}

const relayAutoSupported = computed(() => relayAutoUpdate.value?.runtime === "supported");
const relayAutoUnsupportedReason = computed(() => {
  if (!relayAutoUpdate.value || relayAutoSupported.value) return "";
  return relayAutoUpdate.value.runtime === "dev" ? copy.value.relayAutoDev : copy.value.relayAutoUnsupported;
});
const relayAutoReasonLabel = computed(() => {
  switch (relayAutoUpdate.value?.blockReason) {
    case "disabled": return zh.value ? "自动更新已关闭。" : "Auto-update is off.";
    case "dev": return copy.value.relayAutoDev;
    case "unsupported": return copy.value.relayAutoUnsupported;
    case "not-available": return zh.value ? "暂时没有更新的稳定版。" : "No newer stable release yet.";
    case "applying": return zh.value ? "已有一次更新在执行。" : "An update is already running.";
    case "outside-update-window": return zh.value ? "当前不在更新窗口内。" : "Outside the update window.";
    case "busy": return zh.value ? "Hub 当前正忙。" : "The hub is busy right now.";
    case "recent-busy": return zh.value ? "Hub 刚忙过，正在等静默期结束。" : "The hub was busy recently; waiting for the quiet period.";
    case "backoff": return zh.value ? "多次失败，正在退避。" : "Repeated failures — backing off.";
    default: return copy.value.relayAutoUpdateHint;
  }
});

function applyRelayAutoUpdate(snapshot: RelayAutoUpdateSnapshot, writeHint: string): void {
  relayAutoUpdate.value = snapshot;
  relayAutoWriteHint.value = writeHint;
}

async function loadRelayAutoUpdate(): Promise<void> {
  const current = ++relayAutoEpoch;
  try {
    const response = await api.get<{ autoUpdate: RelayAutoUpdateSnapshot; writable: boolean; writeHint?: string }>("/api/relay/auto-update");
    if (disposed || current !== relayAutoEpoch) return;
    applyRelayAutoUpdate(response.autoUpdate, response.writeHint ?? "");
  } catch {
    if (disposed || current !== relayAutoEpoch) return;
    relayAutoUpdate.value = null;
    relayAutoWriteHint.value = "";
  }
}

async function loadInstances(): Promise<void> {
  if (!canPairInstances.value) return;
  const current = ++instancesEpoch;
  instancesBusy.value = true;
  instancesError.value = false;
  try {
    await threadStore.loadRemoteInstances(true);
    if (disposed || current !== instancesEpoch) return;
    instancesError.value = false;
  } catch {
    if (disposed || current !== instancesEpoch) return;
    instancesError.value = true;
  } finally {
    if (current === instancesEpoch) instancesBusy.value = false;
  }
}

function saveTailConfig(): void {
  tailConfig.value = configureTailCache({ maxEvents: Number(tailMaxEvents.value) });
  tailMaxEvents.value = tailConfig.value.maxEvents;
  tailSaved.value = true;
  if (statusTimer) clearTimeout(statusTimer);
  statusTimer = setTimeout(() => {
    tailSaved.value = false;
    statusTimer = null;
  }, 1600);
}

async function clearLocalCache(): Promise<void> {
  if (cacheBusy.value) return;
  cacheBusy.value = true;
  cacheError.value = false;
  try {
    await clearTailCache();
    if (disposed) return;
    tailCleared.value = true;
    if (statusTimer) clearTimeout(statusTimer);
    statusTimer = setTimeout(() => {
      tailCleared.value = false;
      statusTimer = null;
    }, 1600);
  } catch {
    if (disposed) return;
    cacheError.value = true;
  } finally {
    cacheBusy.value = false;
  }
}

async function onLogout(): Promise<void> {
  if (signOutBusy.value) return;
  const ok = await confirm({
    title: t("settings.signOutTitle"),
    message: t("settings.signOutBody"),
    confirmLabel: t("settings.signOut"),
    tone: "default",
  });
  if (!ok || disposed) return;
  signOutBusy.value = true;
  signOutError.value = false;
  try {
    await auth.logout();
    if (disposed) return;
    router.push({ name: "login" });
  } catch {
    if (!disposed) signOutError.value = true;
  } finally {
    signOutBusy.value = false;
  }
}

type NotifState = "unsupported" | "server-disabled" | "denied" | "idle" | "subscribed";
const notifState = ref<NotifState>("idle");
const notifBusy = ref(false);
const notifError = ref(false);
let vapidKey: string | null = null;
async function probeNotifications(): Promise<void> {
  const current = ++notifEpoch;
  // Capability boundary first: no Notification API at all -> unsupported, never toggleable.
  if (typeof Notification === "undefined") {
    notifState.value = "unsupported";
    return;
  }
  // No server push channel. The row stays so the reason is visible; the browser
  // Notification API is a separate switch and is not offered from this row.
  if (!(await runtime.ensure()).capabilities.webPush) {
    notifState.value = "server-disabled";
    return;
  }
  if (Notification.permission === "denied") {
    notifState.value = "denied";
    return;
  }
  if (disposed || current !== notifEpoch) return;
  // Master switch status is purely user-intent driven
  notifState.value = isDesktopNotificationsEnabled() ? "subscribed" : "idle";

  if (!pushSupported()) return;
  try {
    const key = await fetchVapidPublicKey();
    if (disposed || current !== notifEpoch) return;
    if (!key) return;
    vapidKey = key;
    const sub = await getExistingSubscription();
    if (disposed || current !== notifEpoch) return;
    // If user has enabled notifications and a key exists, reconcile subscription
    if (sub && isDesktopNotificationsEnabled() && !subscriptionMatchesKey(sub, key)) {
      await enableDesktopNotifications(key).catch(() => {});
    }
  } catch { /* best-effort background push probe */ }
}

const isIos = typeof navigator !== "undefined" && (
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (/Macintosh/.test(navigator.userAgent) && (navigator.maxTouchPoints ?? 0) > 1)
);

async function toggleNotifications(): Promise<void> {
  if (notifBusy.value) return;
  notifBusy.value = true;
  notifError.value = false;
  try {
    // The off path is "the switch is visibly on". App intent written without a
    // granted permission still reads Off, so that tap must ask again rather than
    // silently disable a preference the user never saw enabled.
    if (notifSwitchOn.value) {
      await disableDesktopNotifications();
      notifState.value = "idle";
    } else {
      await enableDesktopNotifications(vapidKey);
      notifState.value = "subscribed";
    }
  } catch (err) {
    if (err instanceof Error && err.message === "permission-denied") {
      notifState.value = "denied";
      return;
    }
    // Web Push transport failed AFTER intent may already have been written true.
    // Always re-read the single source of truth instead of leaving stale UI.
    notifState.value = isDesktopNotificationsEnabled() ? "subscribed" : "idle";
    if (!disposed) notifError.value = true;
  } finally {
    notifBusy.value = false;
  }
}

// A switch means "this preference is on". It is on only when BOTH the browser
// permission is granted and the app intent is enabled — an app flag alone must
// never paint a success the browser will not honour.
const notifSwitchOn = computed(() =>
  notifState.value === "subscribed"
  && typeof Notification !== "undefined"
  && Notification.permission === "granted",
);
/** Only a switch that can hold a state is shown: an unsupported browser or a host
 *  without a push channel gets the explanation alone, never a dead toggle. */
const notifSwitchShown = computed(() => notifState.value === "idle" || notifState.value === "subscribed" || notifState.value === "denied");

const notifStateLabel = computed(() => ({
  unsupported: t("settings.notifUnsupported"),
  "server-disabled": t("settings.notifServerDisabled"),
  denied: t("settings.notifDenied"),
  idle: t("settings.notifOff"),
  subscribed: notifSwitchOn.value ? t("settings.notifOn") : t("settings.notifOff"),
}[notifState.value]));

/** The explanations that used to stack under the notification row, now behind one ⓘ. */
const notifHint = computed(() => {
  const parts: string[] = [];
  if (notifState.value === "denied") parts.push(t("settings.notifDeniedHint"));
  if (isIos) parts.push(t("settings.notifIosHint"));
  return parts.join(" ");
});

/** Switch activation. Off means "stop app notifications" — never claim the
 *  browser permission was revoked. On runs inside this click, so the permission
 *  prompt is user-gesture initiated. A denied permission is re-probed first: the
 *  user may have unblocked the site in browser settings since the last read. */
async function onNotifSwitch(): Promise<void> {
  if (notifBusy.value) return;
  if (notifState.value === "unsupported" || notifState.value === "server-disabled") return;
  if (notifState.value === "denied") {
    await probeNotifications();
    if (notifState.value === "denied" || notifState.value === "unsupported") return;
    // The permission now grants what the switch was missing, so this tap already
    // means "on"; falling through would run the off branch and undo the preference.
    if (notifSwitchOn.value) return;
  }
  await toggleNotifications();
}

// Browser permission can change outside this page (site settings, OS prompt in
// another tab). Re-probe on that change so a denied row recovers without a reload.
let permissionStatus: PermissionStatus | null = null;
function onPermissionChange(): void { void probeNotifications(); }

// The account can change under this page (sign-out elsewhere, a restored session);
// instances and the push binding are both per-account, so re-read them together.
watch(() => auth.account?.username, () => {
  if (disposed) return;
  void loadInstances();
  void probeNotifications();
});

// Plugins & extensions are per-machine. In relay mode this page picks the
// machine the user is aiming at — and there is no trustworthy automatic
// target to inherit here. Settings is its own route: the workbench shell
// that called openPane unmounts on navigation, so openScopes is empty,
// while data.panes still holds cached pane state for sessions that may be
// closed — cache presence and directory order say nothing about which
// daemon the user means now (#906's confirmed scope belongs to the
// mounted workbench, a different route). The picker therefore starts
// unpicked; clicking a machine is what issues the scoped values. Local
// mode has exactly one daemon, so the section stays unscoped there.
const pluginsRelay = computed(() => runtime.config.hostMode === "relay");

onMounted(async () => {
  // A cold direct-local settings page has no mounted workbench to subscribe
  // the realtime socket, so an external `plugin.changed` frame would land
  // nowhere and the machine cards would keep serving the catalogue loaded
  // above until a refresh. Open the one existing subscription (idempotent;
  // the workbench subscribes through its own pane/list paths as before).
  threadStore.ensureRealtime();
  document.addEventListener("focusin", onCardFocusIn, true);
  await runtime.ensure().catch(() => undefined);
  void loadInstances();
  void loadVersion();
  void loadRelayAutoUpdate();
  void probeNotifications();
  try {
    permissionStatus = (await navigator.permissions?.query({ name: "notifications" })) ?? null;
    permissionStatus?.addEventListener("change", onPermissionChange);
  } catch { /* older browsers: no query support, no live re-probe */ }
});

onBeforeUnmount(() => {
  document.removeEventListener("focusin", onCardFocusIn, true);
  threadStore.releaseRealtimeIfIdle();
  disposed = true;
  relayEpoch += 1;
  relayAutoEpoch += 1;
  instancesEpoch += 1;
  notifEpoch += 1;
  tailSaved.value = false;
  clearStatus();
  permissionStatus?.removeEventListener("change", onPermissionChange);
  permissionStatus = null;
});

const rowClass = "flex min-w-0 flex-wrap items-center justify-between gap-3 px-4 py-2.5";
const cardClass = "overflow-hidden rounded-card border border-hairline bg-raised";

function panelClass(group: SettingsGroup): string {
  return activeGroup.value === group ? "settings-panel is-active" : "settings-panel";
}
function navItemClass(group: SettingsGroup): string {
  return activeGroup.value === group ? "settings-nav-item is-active" : "settings-nav-item";
}
</script>

<template>
  <!-- The SPA root is a fixed-height shell (html/body/#app are 100%), so a full-page
       route owns its own scroller: without this the settings below the fold cannot be
       reached at all on a phone. The cards scroll; the page tone does not. -->
  <div class="settings-scroll h-full overflow-y-auto overscroll-contain" data-test="settings-scroll">
    <div class="settings-app mx-auto w-full max-w-5xl px-4 pb-[calc(1.5rem+env(safe-area-inset-bottom))] pt-[calc(1rem+env(safe-area-inset-top))]">
    <header class="mb-4 flex items-center gap-3 px-1">
      <router-link to="/" data-test="settings-back" :aria-label="$t('common.back')" :title="$t('common.back')"
                   class="glass-control grid h-11 w-11 shrink-0 place-items-center rounded-full text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
        <ArrowLeft :size="20" />
      </router-link>
      <div class="min-w-0">
        <h1 class="truncate font-semibold text-base text-fg">{{ $t("settings.title") }}</h1>
        <p class="truncate text-xs text-fg-muted">{{ auth.account?.username ? `${copy.signedInAs} · ${auth.account.username}` : copy.localAccount }}</p>
      </div>
    </header>

    <div class="settings-layout">
      <nav class="settings-nav" :aria-label="$t('settings.title')" data-test="settings-nav">
        <button
          v-for="group in visibleGroups"
          :key="group.id"
          type="button"
          :data-test="`settings-nav-${group.id}`"
          :class="navItemClass(group.id)"
          :aria-current="activeGroup === group.id ? 'page' : undefined"
          @click="showGroup(group.id)"
        >
          <span class="settings-nav-label">{{ group.label }}</span>
          <span v-if="groupBadge(group.id) !== undefined" class="settings-nav-badge">{{ groupBadge(group.id) }}</span>
          <span v-else-if="group.id === 'machines' && machineBadge()" class="settings-nav-badge">{{ machineBadge() }}</span>
        </button>
      </nav>

      <div class="settings-panels">
        <main :class="panelClass('general')" :hidden="activeGroup !== 'general'" data-test="settings-panel-general">
    <div class="grid gap-3">
      <section :class="cardClass" data-test="account-setting">
        <div class="px-4 pb-1 pt-3">
          <h2 class="text-sm font-semibold text-fg">{{ $t("settings.account") }}</h2>
          <p class="mt-0.5 text-xs text-fg-muted">{{ copy.accountHint }}</p>
        </div>
        <div :class="rowClass" class="border-t border-hairline">
          <p class="min-w-0 truncate font-mono text-xs text-fg" data-test="settings-account-name">{{ auth.account?.username ?? "—" }}</p>
          <UiButton v-if="runtime.config.auth.required" variant="danger-ghost" data-test="logout" :disabled="signOutBusy" :aria-busy="signOutBusy ? 'true' : 'false'" @click="onLogout">
            <RefreshCw v-if="signOutBusy" :size="15" class="animate-spin motion-reduce:animate-none" />
            <LogOut v-else :size="15" />{{ $t("settings.signOut") }}
          </UiButton>
        </div>
        <div v-if="signOutError" class="flex flex-wrap items-center justify-between gap-2 border-t border-hairline px-4 py-2">
          <p role="alert" data-test="logout-error" class="min-w-0 text-xs text-danger-text">{{ copy.signOutFailed }}</p>
          <UiButton variant="secondary" size="sm" data-test="logout-retry" :disabled="signOutBusy" @click="onLogout">{{ $t("common.retry") }}</UiButton>
        </div>
      </section>

      <section :class="cardClass">
        <div class="px-4 pb-1 pt-3">
          <h2 class="text-sm font-semibold text-fg">{{ $t("settings.appearance") }}</h2>
          <p class="mt-0.5 text-xs text-fg-muted">{{ copy.appearanceHint }}</p>
        </div>

        <!-- Segmented control: a 32px rail whose selected pill is 28px (2px inset,
             same arithmetic as the sidebar track). On a coarse pointer the button
             grows to a 44px hit box, but the paint stays on the 28px pill — the
             44 never gets a background and never covers the neighbouring row. -->
        <div data-test="theme-setting" :class="rowClass" class="border-t border-hairline">
          <h3 class="text-sm font-medium text-fg">{{ copy.theme }}</h3>
          <div class="inline-flex h-8 max-w-full items-center gap-0.5 rounded-btn border border-hairline bg-fill-track p-0.5">
            <button
              data-test="theme-system"
              class="group flex h-7 items-center justify-center rounded-sm text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-w-11"
              :aria-pressed="theme.preference === 'system'"
              @click="theme.set('system')"
            >
              <span class="grid h-7 place-items-center whitespace-nowrap rounded-sm px-3"
                    :class="theme.preference === 'system' ? 'bg-accent-soft text-accent-text' : 'text-fg-muted group-hover:bg-fg/5'">{{ $t("settings.system") }}</span>
            </button>
            <button
              data-test="theme-dark"
              class="group flex h-7 items-center justify-center rounded-sm text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-w-11"
              :aria-pressed="theme.preference === 'dark'"
              @click="theme.set('dark')"
            >
              <span class="grid h-7 place-items-center whitespace-nowrap rounded-sm px-3"
                    :class="theme.preference === 'dark' ? 'bg-accent-soft text-accent-text' : 'text-fg-muted group-hover:bg-fg/5'">{{ $t("settings.dark") }}</span>
            </button>
            <button
              data-test="theme-light"
              class="group flex h-7 items-center justify-center rounded-sm text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-w-11"
              :aria-pressed="theme.preference === 'light'"
              @click="theme.set('light')"
            >
              <span class="grid h-7 place-items-center whitespace-nowrap rounded-sm px-3"
                    :class="theme.preference === 'light' ? 'bg-accent-soft text-accent-text' : 'text-fg-muted group-hover:bg-fg/5'">{{ $t("settings.light") }}</span>
            </button>
          </div>
        </div>

        <div data-test="language-setting" :class="rowClass" class="border-t border-hairline">
          <h3 class="text-sm font-medium text-fg">{{ $t("settings.language") }}</h3>
          <div class="inline-flex h-8 items-center gap-0.5 rounded-btn border border-hairline bg-fill-track p-0.5">
            <button
              v-for="loc in SUPPORTED_LOCALES"
              :key="loc"
              :data-test="`lang-${loc}`"
              class="group flex h-7 items-center justify-center rounded-sm text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-w-11"
              :aria-pressed="locale.locale === loc"
              @click="locale.set(loc)"
            >
              <span class="grid h-7 place-items-center rounded-sm px-3"
                    :class="locale.locale === loc ? 'bg-accent-soft text-accent-text' : 'text-fg-muted group-hover:bg-fg/5'">{{ localeLabels[loc] }}</span>
            </button>
          </div>
        </div>
      </section>

      <section :class="cardClass" data-test="notif-setting">
        <div class="px-4 pb-1 pt-3">
          <h2 class="text-sm font-semibold text-fg">{{ $t("settings.notifTitle") }}</h2>
          <p class="mt-0.5 text-xs text-fg-muted">{{ copy.notifHintText }}</p>
        </div>
        <div :class="rowClass" class="border-t border-hairline">
          <div class="flex min-w-0 items-center gap-1.5">
            <!-- The state text carries the honesty: Off/On is the app preference,
                 Denied/Unsupported explain why a tap cannot turn it on. Turning the
                 switch off stops app notifications and never claims the browser
                 permission was revoked. -->
            <span data-test="notif-state" class="min-w-0 text-sm text-fg-muted">{{ notifStateLabel }}</span>
            <Tooltip v-if="notifHint" :text="notifHint">
              <button type="button" data-test="notif-info" :aria-label="$t('settings.moreInfo')" :title="$t('settings.moreInfo')"
                      class="shrink-0 rounded-sm p-1 leading-[0] text-fg-muted hover:bg-fg/5 hover:text-fg [&_svg]:block [@media(pointer:coarse)]:grid [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:place-items-center [@media(pointer:coarse)]:p-0">
                <Info :size="14" />
              </button>
            </Tooltip>
          </div>
          <UiSwitch
            v-if="notifSwitchShown"
            test-id="notif-toggle"
            :checked="notifSwitchOn"
            :label="$t('settings.notifTitle')"
            :busy="notifBusy"
            :disabled="notifBusy || notifState === 'server-disabled'"
            :muted="notifBusy || notifState === 'denied'"
            @toggle="onNotifSwitch"
          />
        </div>
        <div v-if="notifError" class="flex flex-wrap items-center justify-between gap-2 border-t border-hairline px-4 py-2">
          <p role="alert" data-test="notif-error" class="min-w-0 text-xs text-danger-text">{{ copy.notifFailed }}</p>
          <UiButton variant="secondary" size="sm" data-test="notif-retry" :disabled="notifBusy" @click="onNotifSwitch">{{ $t("common.retry") }}</UiButton>
        </div>
      </section>
    </div>
    <div v-if="pluginSections.general.length" class="mt-3 grid gap-3">
      <PluginSettingsCard
        v-for="section in pluginSections.general"
        :key="`${section.pluginId}:${section.id}`"
        :section="section"
        :context="{ state: pluginWorkbenchState }"
        :context-key="settingsContextKey('general')"
      />
    </div>
        </main>

        <main :class="panelClass('machines')" :hidden="activeGroup !== 'machines'" data-test="settings-panel-machines">
          <div class="grid gap-3">
            <section v-if="canPairInstances" :class="cardClass" data-test="instance-settings">
        <div class="flex min-w-0 flex-wrap items-start justify-between gap-3 px-4 pb-1 pt-3">
          <div class="min-w-0">
            <h2 class="text-sm font-semibold text-fg">{{ zh ? "实例" : "Instances" }}</h2>
            <p class="mt-0.5 text-xs text-fg-muted">{{ copy.instancesHint }}</p>
          </div>
          <UiButton data-test="settings-add-instance" @click="addInstanceOpen = true">{{ $t("settings.addInstance") }}</UiButton>
        </div>
        <p v-if="instancesBusy && !threadStore.data.remoteInstances.length" class="border-t border-hairline px-4 py-2.5 text-xs text-fg-muted" data-test="instances-loading">{{ copy.loading }}</p>
        <ul v-else-if="threadStore.data.remoteInstances.length" class="border-t border-hairline">
          <li v-for="instance in threadStore.data.remoteInstances" :key="instance.instanceId" class="flex min-w-0 items-center justify-between gap-3 border-b border-hairline px-4 py-2 last:border-b-0">
            <div class="min-w-0">
              <p class="truncate text-sm text-fg">{{ threadStore.instanceNameFor(instance.instanceId) }}</p>
              <p class="truncate font-mono text-[11px] text-fg-muted">{{ instance.instanceId }} · {{ instance.online ? copy.online : copy.offline }}</p>
            </div>
            <UiButton variant="secondary" size="sm" :data-test="`settings-manage-instance-${instance.instanceId}`" @click="openManageInstance(instance.instanceId)">{{ copy.manage }}</UiButton>
          </li>
        </ul>
        <div v-if="instancesError" class="flex flex-wrap items-center justify-between gap-2 border-t border-hairline px-4 py-2">
          <p role="alert" data-test="instances-error" class="min-w-0 text-xs text-danger-text">{{ copy.instancesFailed }}</p>
          <UiButton variant="secondary" size="sm" data-test="instances-retry" :disabled="instancesBusy" @click="loadInstances">{{ $t("common.retry") }}</UiButton>
        </div>
      </section>
          </div>
          <div v-if="visibleSections(pluginSections.machines).length" class="mt-3 grid gap-3">
            <template v-for="section in visibleSections(pluginSections.machines)" :key="`${section.pluginId}:${section.id}`">
              <PluginSettingsCard
                v-if="machineSectionVisible(section.id)"
                :section="section"
                :context="{ state: pluginWorkbenchState }"
                :context-key="settingsContextKey('machines')"
                :collapsible="isFoldableMachineSection(section.id)"
                :summary="machineSummary(section.id)"
                :open="openMachineSection === section.id"
                @update:open="(value: boolean) => onMachineSectionToggle(section.id, value)"
              />
            </template>
          </div>
        </main>

        <main :class="panelClass('engines')" :hidden="activeGroup !== 'engines'" data-test="settings-panel-engines">
          <div class="grid gap-3">
            <EngineSettingsSection :store="threadStore" @open-agents="openAgentsManager" />
            <AutoReviewSettingsSection :store="threadStore" />
            <PromptPredictionSettingsSection v-if="promptPredictionCardVisible" :store="threadStore" />
          </div>
          <div v-if="pluginSections.engines.length" class="mt-3 grid gap-3">
            <PluginSettingsCard
              v-for="section in pluginSections.engines"
              :key="`${section.pluginId}:${section.id}`"
              :section="section"
              :context="{ state: pluginWorkbenchState }"
              :context-key="settingsContextKey('engines')"
            />
          </div>
        </main>

        <main :class="panelClass('usage')" :hidden="activeGroup !== 'usage'" data-test="settings-panel-usage">
          <div v-if="visibleSections(pluginSections.usage).length" class="grid gap-3">
            <template v-for="section in visibleSections(pluginSections.usage)" :key="`${section.pluginId}:${section.id}`">
              <PluginSettingsCard
                v-if="machineSectionVisible(section.id)"
                :section="section"
                :context="{ state: pluginWorkbenchState }"
                :context-key="settingsContextKey('usage')"
                :collapsible="isFoldableMachineSection(section.id)"
                :summary="machineSummary(section.id)"
                :open="openMachineSection === section.id"
                @update:open="(value: boolean) => onMachineSectionToggle(section.id, value)"
              />
            </template>
          </div>
          <p v-else class="settings-note" data-test="settings-usage-empty">{{ zh ? "用量面板尚未启用。" : "The usage panel is not enabled yet." }}</p>
        </main>

        <main :class="panelClass('plugins')" :hidden="activeGroup !== 'plugins'" data-test="settings-panel-plugins">
          <div class="grid gap-3">
            <PluginSettingsSection
              :store="threadStore"
              :relay="pluginsRelay"
              :instance-id="pluginMachineId"
              :focus-segment="claudeFocusSegment"
              :initial-claude-scope="claudeInitialScope"
              :initial-claude-target="claudeInitialTarget"
              :initial-claude-workspace="claudeInitialWorkspace"
              :claude-read-only="claudeReadOnly"
              @update:instance-id="pluginMachineId = $event"
            />
          </div>
          <div v-if="pluginSections.plugins.length" class="mt-3 grid gap-3">
            <PluginSettingsCard
              v-for="section in pluginSections.plugins"
              :key="`${section.pluginId}:${section.id}`"
              :section="section"
              :context="{ state: pluginWorkbenchState }"
              :context-key="settingsContextKey('plugins')"
            />
          </div>
        </main>

        <main :class="panelClass('storage')" :hidden="activeGroup !== 'storage'" data-test="settings-panel-storage">
          <div class="grid gap-3">

      <section :class="cardClass" data-test="tail-cache-setting">
        <div class="px-4 pb-1 pt-3">
          <h2 class="text-sm font-semibold text-fg">{{ zh ? "本地时间线缓存" : "Local timeline cache" }}</h2>
          <p class="mt-0.5 text-xs text-fg-muted">{{ copy.cacheHint }}</p>
        </div>
        <div :class="rowClass">
          <label class="flex min-w-0 items-center gap-1.5 text-xs text-fg-muted">
            <span class="shrink-0">{{ copy.maxEvents }}</span>
            <input
              v-model.number="tailMaxEvents"
              data-test="tail-cache-max"
              type="number"
              min="10"
              max="2000"
              inputmode="numeric"
              class="h-8 w-20 rounded-btn border border-hairline bg-bg px-2 text-sm text-fg [@media(pointer:coarse)]:h-11"
              @change="saveTailConfig"
            />
          </label>
          <UiButton data-test="tail-cache-clear" variant="secondary" size="sm" :disabled="cacheBusy" :aria-busy="cacheBusy ? 'true' : 'false'" @click="clearLocalCache">
            <RefreshCw v-if="cacheBusy" :size="14" class="animate-spin motion-reduce:animate-none" />
            {{ tailCleared ? copy.cleared : copy.clear }}
          </UiButton>
          <span v-if="tailSaved" data-test="tail-cache-saved" class="settings-saved" role="status">{{ copy.saved }}</span>
        </div>
        <div v-if="cacheError" class="flex flex-wrap items-center justify-between gap-2 border-t border-hairline px-4 py-2">
          <p role="alert" data-test="cache-error" class="min-w-0 text-xs text-danger-text">{{ copy.cacheFailed }}</p>
          <UiButton variant="secondary" size="sm" data-test="cache-retry" :disabled="cacheBusy" @click="clearLocalCache">{{ $t("common.retry") }}</UiButton>
        </div>
      </section>
          </div>
          <div v-if="pluginSections.storage.length" class="mt-3 grid gap-3">
            <PluginSettingsCard
              v-for="section in pluginSections.storage"
              :key="`${section.pluginId}:${section.id}`"
              :section="section"
              :context="{ state: pluginWorkbenchState }"
              :context-key="settingsContextKey('storage')"
            />
          </div>
        </main>

        <main v-if="pluginSections.extensions.length" :class="panelClass('extensions')" :hidden="activeGroup !== 'extensions'" data-test="settings-panel-extensions">
          <div class="grid gap-3">
            <PluginSettingsCard
              v-for="section in pluginSections.extensions"
              :key="`${section.pluginId}:${section.id}`"
              :section="section"
              :context="{ state: pluginWorkbenchState }"
              :context-key="settingsContextKey('extensions')"
            />
          </div>
        </main>

      <div class="settings-panel-relay">
      <section :class="cardClass" data-test="relay-setting">
        <div class="px-4 pb-1 pt-3">
          <h2 class="text-sm font-semibold text-fg">{{ $t("settings.relayTitle") }}</h2>
          <p class="mt-0.5 text-xs text-fg-muted">{{ copy.relayHint }}</p>
        </div>
        <div :class="rowClass">
          <div class="min-w-0">
            <p v-if="relay || relayLoading" class="text-sm text-fg-muted" data-test="relay-version">
              {{ $t("settings.relayVersion", { version: relay?.current ?? "…" }) }}
            </p>
            <p v-if="relay?.latest && relay.updateAvailable" class="text-xs text-accent-text" data-test="relay-update">
              {{ $t("settings.relayUpdateAvailable", { latest: relay?.latest }) }}
            </p>
            <p v-if="relayError" role="alert" data-test="relay-error" class="text-xs text-danger-text">{{ copy.versionFailed }}</p>
          </div>
          <UiButton variant="secondary" size="sm" data-test="relay-refresh" :disabled="relayLoading" :aria-busy="relayLoading ? 'true' : 'false'" @click="loadVersion">
            <RefreshCw :size="14" :class="{ 'animate-spin': relayLoading, 'motion-reduce:animate-none': true }" />
            {{ relayError ? $t("common.retry") : copy.refresh }}
          </UiButton>
        </div>
        <div v-if="relayAutoUpdate" data-test="relay-auto-update">
          <div :class="rowClass" class="border-t border-hairline">
            <div class="min-w-0">
              <h3 class="text-sm font-medium text-fg">{{ zh ? "闲时自动更新" : "Idle auto-update" }}</h3>
              <p class="mt-0.5 text-xs text-fg-muted">{{ copy.relayAutoUpdateHint }}</p>
            </div>
            <p data-test="relay-auto-update-state" class="shrink-0 text-xs font-medium text-fg-muted">{{ relayAutoUpdate.enabled ? copy.relayAutoOn : copy.relayAutoOff }}</p>
          </div>
          <p v-if="relayAutoUnsupportedReason" role="alert" data-test="relay-auto-update-unsupported" class="border-t border-hairline px-4 py-2 text-xs text-danger-text">{{ relayAutoUnsupportedReason }}</p>
          <p v-else-if="relayAutoUpdate.blockReason" data-test="relay-auto-update-reason" class="border-t border-hairline px-4 py-2 text-xs text-fg-muted">{{ relayAutoReasonLabel }}</p>
          <dl class="grid grid-cols-2 gap-3 border-t border-hairline px-4 py-2.5 text-xs">
            <div class="min-w-0">
              <dt class="text-fg-muted">{{ copy.relayAutoWindow }}</dt>
              <dd class="mt-0.5 truncate text-fg" data-test="relay-auto-window">
                {{ relayAutoUpdate.window ? `${relayAutoUpdate.window.startHour}:00 +${relayAutoUpdate.window.durationHours}h` : (zh ? "全天" : "All day") }}
              </dd>
            </div>
            <div class="min-w-0">
              <dt class="text-fg-muted">{{ copy.relayAutoQuiet }}</dt>
              <dd class="mt-0.5 truncate text-fg" data-test="relay-auto-quiet">{{ relayAutoUpdate.quietPeriodSeconds }}s</dd>
            </div>
          </dl>
          <div class="flex flex-wrap items-center justify-between gap-2 border-t border-hairline px-4 py-2">
            <p class="min-w-0 text-xs text-fg-muted" data-test="relay-auto-versions">
              {{ zh ? "当前" : "Current" }}: {{ relayAutoUpdate.currentVersion || "—" }}<span v-if="relayAutoUpdate.latestVersion"> · {{ zh ? "最新" : "Latest" }}: {{ relayAutoUpdate.latestVersion }}</span>
            </p>
          </div>
          <p data-test="relay-auto-update-readonly" class="border-t border-hairline px-4 py-2 text-xs text-fg-muted">
            {{ copy.relayAutoCliHint }}<code v-if="relayAutoWriteHint" class="mt-1 block truncate font-mono text-[11px] text-fg">{{ relayAutoWriteHint }}</code>
          </p>
        </div>
      </section>
      </div>
    </div>
    <PluginSlot name="settings.footer" :context="{ state: pluginWorkbenchState }" />
      </div>
    </div>
  </div>

  <!-- Overlays sit outside the scroller so a fixed-position dialog is never measured
       against the scrolling content. -->
  <AddInstanceDialog v-if="addInstanceOpen" @close="addInstanceOpen = false" @created="addInstanceOpen = false; void loadInstances()" />
  <ManageInstanceDialog v-if="manageInstanceId" :store="threadStore" :instance-id="manageInstanceId" :locale="locale.locale" :initial-tab="manageInitialTab" :relay-managed="canManageInstances" @close="closeManageDialog" @changed="refreshAfterManage" @removed="refreshAfterManage" />
</template>

<style>
.settings-app { min-width: 0; }
.settings-layout { display: grid; gap: 0.75rem; min-width: 0; }
.settings-nav {
  display: flex; gap: 0.25rem; min-width: 0; overflow-x: auto; overscroll-behavior-x: contain;
  padding: 0.25rem; border: 1px solid rgb(var(--hairline)); border-radius: 0.75rem;
  background: rgb(var(--c-raised) / 0.72); scrollbar-width: none;
}
.settings-nav::-webkit-scrollbar { display: none; }
.settings-nav-item {
  display: inline-flex; min-height: 2rem; align-items: center; gap: 0.4rem; flex: 0 0 auto;
  border-radius: 0.5rem; padding: 0 0.65rem; color: rgb(var(--c-fg-muted)); font-size: 0.8125rem;
  transition: background-color var(--dur-micro) var(--ease), color var(--dur-micro) var(--ease), transform var(--dur-micro) var(--ease);
}
.settings-nav-item:active { transform: scale(0.97); }
.settings-nav-item.is-active { background: var(--selected); color: var(--fg); font-weight: 600; }
.settings-nav-item:focus-visible { outline: 2px solid rgb(var(--c-focus)); outline-offset: 2px; }
.settings-nav-label { white-space: nowrap; }
.settings-nav-badge {
  display: inline-grid; min-width: 1.25rem; height: 1.25rem; place-items: center; padding: 0 0.3rem;
  border-radius: 999px; background: rgb(var(--c-accent)); color: rgb(var(--c-on-accent)); font-size: 0.6875rem; font-weight: 700; line-height: 1;
}
.settings-nav-badge + .settings-nav-badge { display: none; }
.settings-panels { min-width: 0; }
.settings-panel { min-width: 0; }
.settings-panel[hidden] { display: none !important; }
.settings-panel.is-active { animation: settings-panel-in var(--dur-fast) var(--ease); }
.settings-panel-relay { margin-top: 0.75rem; }
.settings-saved {
  display: inline-flex; align-items: center; min-height: 1.25rem; padding: 0.1rem 0.45rem;
  border-radius: 999px; background: var(--selected); color: var(--fg);
  font-size: 0.6875rem; font-weight: 600; animation: settings-panel-in var(--dur-micro) var(--ease);
}
@keyframes settings-panel-in { from { opacity: 0; transform: translateY(3px); } to { opacity: 1; transform: translateY(0); } }
@media (min-width: 768px) {
  .settings-layout { grid-template-columns: 13.5rem minmax(0, 1fr); align-items: start; gap: 1rem; }
  .settings-nav { position: sticky; top: 0.75rem; flex-direction: column; overflow: visible; align-items: stretch; }
  .settings-nav-item { justify-content: flex-start; min-height: 2.25rem; width: 100%; }
}
@media (max-width: 767px) {
  .settings-layout { gap: 0.625rem; }
  .settings-nav { margin-inline: -0.25rem; }
  .settings-nav-item { min-height: 2rem; padding-inline: 0.55rem; font-size: 0.75rem; }
}
@media (max-width: 360px) {
  .settings-nav-item { padding-inline: 0.45rem; font-size: 0.6875rem; }
  .settings-nav-badge { min-width: 1rem; height: 1rem; font-size: 0.625rem; }
}
.settings-card { overflow: hidden; border: 1px solid rgb(var(--c-border)); border-radius: 0.75rem; background: rgb(var(--c-raised)); box-shadow: none; }
.settings-card-head { display: flex; min-width: 0; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 0.75rem; padding: 0.75rem 1rem 0.25rem; }
.settings-card-head h2 { font-size: 0.875rem; font-weight: 600; color: rgb(var(--c-fg)); }
.settings-card-head p { margin-top: 0.125rem; font-size: 0.75rem; color: rgb(var(--c-fg-muted)); }
.settings-note { border-top: 1px solid rgb(var(--hairline)); padding: 0.625rem 1rem; font-size: 0.75rem; color: rgb(var(--c-fg-muted)); }
.settings-list { border-top: 1px solid rgb(var(--hairline)); }
.settings-row { display: flex; min-width: 0; align-items: center; justify-content: space-between; gap: 0.75rem; border-bottom: 1px solid rgb(var(--hairline)); padding: 0.625rem 1rem; }
.settings-row:last-child { border-bottom: 0; }
.settings-inline-error { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.5rem; border-top: 1px solid rgb(var(--hairline)); padding: 0.5rem 1rem; color: rgb(var(--danger-text)); font-size: 0.75rem; }
.settings-section-mount { min-width: 0; }
@media (prefers-reduced-motion: reduce) {
  .settings-panel.is-active, .settings-saved { animation: none; }
  .settings-nav-item { transition: none; }
  .settings-nav-item:active { transform: none; }
}
</style>
