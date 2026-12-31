<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from "vue";
import type { PluginManifest } from "@ganglion/xacpx-relay-protocol";
import { useLocaleStore } from "../../stores/locale";
import type { ThreadEngine } from "../../thread/store";
import type { RpcRouting } from "../../thread/transport";
import { PLUGIN_UI_HOST_KEY, type PluginUIHost, type WebPluginManifest } from "../../thread/plugin-ui";
import { inject } from "vue";
import UiButton from "../UiButton.vue";
import UiSwitch from "../UiSwitch.vue";
import SelectMenu, { type SelectGroup } from "../SelectMenu.vue";
import ChannelSettingsSection from "./ChannelSettingsSection.vue";
import DiscoverSettingsSection from "./DiscoverSettingsSection.vue";
import ClaudePluginsSection from "./ClaudePluginsSection.vue";
import type { ClaudePluginScope } from "../../lib/claude-plugins";

const props = defineProps<{
  store: ThreadEngine;
  /**
   * Relay: the confirmed machine plugins are managed against. Settings
   * always passes its own picker value here; the section never guesses.
   * Local mode ignores it — one daemon, one unscoped call.
   */
  instanceId?: string;
  /** Relay host? Settings passes its confirmed runtime mode. Omitted = local. */
  relay?: boolean;
  /** Deep-link into the Claude plugins segment. */
  focusSegment?: "claude";
  initialClaudeScope?: ClaudePluginScope;
  initialClaudeTarget?: string;
  initialClaudeWorkspace?: string;
  claudeReadOnly?: boolean;
}>();
const emit = defineEmits<{ "update:instanceId": [value: string] }>();
const locale = useLocaleStore();
const host = inject<PluginUIHost | null>(PLUGIN_UI_HOST_KEY, null);
const zh = computed(() => locale.locale.startsWith("zh"));

const copy = computed(() => ({
  title: zh.value ? "插件与扩展" : "Plugins & extensions",
  hint: zh.value
    ? "官方与三方插件平等管理：启停立即生效，失败自动回滚。"
    : "Official and third-party plugins share one registry: toggles apply instantly and roll back on failure.",
  loading: zh.value ? "加载中…" : "Loading…",
  failed: zh.value ? "无法加载插件列表。" : "Could not load plugins.",
  retry: zh.value ? "重试" : "Retry",
  empty: zh.value ? "还没有已安装的插件。" : "No plugins are installed yet.",
  enabled: zh.value ? "已启用" : "Enabled",
  disabled: zh.value ? "已停用" : "Disabled",
  loadFailed: zh.value ? "加载失败" : "Load failed",
  failedApply: zh.value ? "开关没有生效，请重试。" : "The toggle did not apply. Try again.",
  rpc: zh.value ? "项能力" : "capabilities",
  builtin: zh.value ? "内核内置" : "Built-in",
  web: zh.value ? "Web UI" : "Web UI",
  external: zh.value ? "外部插件" : "External",
  version: zh.value ? "版本" : "Version",
  machine: zh.value ? "机器" : "Machine",
  pickMachine: zh.value ? "先选择一台机器，再管理它的插件。" : "Pick a machine first, then manage its plugins.",
  noMachines: zh.value ? "还没有已配对的机器。" : "No paired machines yet.",
  inheritedDisabled: zh.value ? "旧版部分禁用已继承，开启即恢复全部" : "Partly disabled in an older version; enabling restores everything",
  segmentKernel: zh.value ? "内核插件" : "Kernel plugins",
  segmentChannels: zh.value ? "消息渠道" : "Message channels",
  segmentDiscover: zh.value ? "发现与安装" : "Discover & install",
  segmentClaude: zh.value ? "Claude 插件" : "Claude plugins",
}));

// IM-031 three segments in one card column: kernel plugins keep their
// existing management exactly; channels show the target machine's real
// status snapshot; discover installs official channel packages (disabled).
// All three share this section's one machine picker above, so the target
// can never disagree between segments.
type PluginsSegment = "kernel" | "channels" | "discover" | "claude";
const segment = ref<PluginsSegment>(props.focusSegment === "claude" ? "claude" : "kernel");
watch(() => props.focusSegment, (next) => { if (next === "claude") segment.value = "claude"; });
const discoverFocusType = ref("");
function showSegment(value: PluginsSegment, focusType = ""): void {
  segment.value = value;
  discoverFocusType.value = focusType;
}

// Wave 4A: the 12 official capability domains (fragment ids are retired).
const BUILTIN_PLUGIN_IDS = new Set([
  "plugin-files",
  "plugin-terminal",
  "plugin-desktop",
  "plugin-workspaces",
  "plugin-remote",
  "plugin-team",
  "plugin-agent-net",
  "plugin-remote-control",
  "plugin-usage",
  "plugin-scheduler",
  "plugin-bots",
  "plugin-prompt-prediction",
]);

let disposed = false;
let epoch = 0;
const loading = ref(false);
const failed = ref(false);
const busy = reactive<Record<string, boolean>>({});
const errors = reactive<Record<string, string>>({});

// One plugin id exists once per machine, so per-row state is keyed by
// machine + plugin id: a toggle still in flight (or a failure already
// shown) for machine A must never paint machine B's same-id switch busy
// or failed — the display guard in toggle() already drops A's late value,
// this keeps A's busy flag and error out of B's row in the first place.
// Local mode has one machine, keyed by the empty target.
function rowKey(target: string, pluginId: string): string {
  return `${target}\u0000${pluginId}`;
}
function currentRowKey(pluginId: string): string {
  return rowKey(pluginRouting()?.instanceId ?? "", pluginId);
}

const plugins = computed(() => [...localPlugins.value].sort((a, b) =>
  a.enabled === b.enabled ? a.name.localeCompare(b.name) : a.enabled ? -1 : 1));

function sourceLabel(plugin: PluginManifest): string {
  if (BUILTIN_PLUGIN_IDS.has(plugin.id)) return copy.value.builtin;
  return (plugin as WebPluginManifest).webAssetUrl ? copy.value.web : copy.value.external;
}

function statusLabel(plugin: PluginManifest): string {
  if ((plugin as WebPluginManifest).loadError) return copy.value.loadFailed;
  return plugin.enabled ? copy.value.enabled : copy.value.disabled;
}

/**
 * The one routing decision #906 established, reused here: relay calls carry
 * the confirmed instance in the envelope; without one there is no call at
 * all (the hub rejects an instance-less relay RPC, and guessing the first
 * machine could toggle the wrong daemon). Local hosts stay unscoped.
 */
function pluginRouting(): RpcRouting | undefined {
  if (!props.relay) return undefined;
  const id = props.instanceId?.trim();
  return id ? { instanceId: id } : undefined;
}
const needsMachine = computed(() => props.relay === true && !props.instanceId?.trim());
const machineGroups = computed<SelectGroup[]>(() => [{
  options: props.store.data.remoteInstances.map((instance) => ({
    value: instance.instanceId,
    label: props.store.instanceNameFor(instance.instanceId),
    disabled: !instance.online,
    hint: instance.online ? "" : (zh.value ? "离线" : "Offline"),
  })),
}]);

/**
 * Plugins come from the one machine this section is pointed at. Switching
 * machines must clear this section's own rows first —
 * otherwise the previous machine's rows (and their toggles) would linger
 * under the new machine's name until the reload lands.
 */
let shownFor = "";
// Settings is on its own route, separate from the Workbench tool surface:
// a late A reply landing after the reader returned to a B workbench must
// never become a writer of B's surface. A routed reply therefore lands in its
// own instance's directory cell (the store keeps one per machine, keyed by the
// routing envelope) and this section keeps only its own rows — a late A reply
// cannot touch B's rows or B's cell. Going through the store helpers is also
// what tells the machine cards' gate that this machine has answered.
const localPlugins = ref<PluginManifest[]>([]);

function scopedList(routing: RpcRouting): Promise<PluginManifest[]> {
  return props.store.listPlugins(routing);
}

function scopedSet(pluginId: string, enabled: boolean, routing: RpcRouting): Promise<PluginManifest> {
  return props.store.setPlugin(pluginId, enabled, undefined, routing);
}
// The picker lives inside this section so the choice and the list/toggles can
// never disagree: changing it clears the old machine's rows immediately and
// reloads for the new one.
const machineChoice = computed({
  get: () => props.instanceId?.trim() ?? "",
  set: (value: string) => { emit("update:instanceId", value); },
});
async function load(): Promise<void> {
  const current = ++epoch;
  const routing = pluginRouting();
  if (props.relay && !routing) {
    localPlugins.value = [];
    shownFor = "";
    loading.value = false;
    failed.value = false;
    return;
  }
  const target = routing?.instanceId ?? "";
  if (target !== shownFor) {
    localPlugins.value = [];
    shownFor = target;
  }
  loading.value = true;
  failed.value = false;
  try {
    const result = routing ? await scopedList(routing) : await props.store.listPlugins(routing);
    // Commit only this load's own machine and only while it is still the
    // latest load: a late A reply after the user picked B is dropped here.
    if (!disposed && current === epoch && target === (pluginRouting()?.instanceId ?? "")) {
      localPlugins.value = [...result];
    }
  } catch {
    if (!disposed && current === epoch) failed.value = true;
  } finally {
    if (!disposed && current === epoch) loading.value = false;
  }
}
// Loading used to be the page's job (an unscoped preload in SettingsView).
// The section owns it now so the request always carries the confirmed
// routing: on mount, and again whenever the picked machine changes.
watch(
  () => [props.relay === true, props.instanceId?.trim() ?? ""] as const,
  () => { void load(); },
  { immediate: true },
);

async function toggle(plugin: PluginManifest): Promise<void> {
  const routing = pluginRouting();
  // Relay without a confirmed machine: never write. The picker is empty or
  // unset, so this is unreachable in the UI — the guard is the contract.
  if (props.relay && !routing) return;
  const target = routing?.instanceId ?? "";
  const key = rowKey(target, plugin.id);
  if (busy[key]) return;
  const previous = plugin.enabled;
  busy[key] = true;
  delete errors[key];
  try {
    const next = routing
      ? await scopedSet(plugin.id, !previous, routing)
      : await props.store.setPlugin(plugin.id, !previous);
    if (disposed) return;
    // The user changed machines while this write was in flight: the answer
    // belongs to the previous machine, so it must not mutate the list now
    // shown for the new one. The write itself already landed on the machine
    // it was aimed at; only the local row update is dropped.
    if (target !== (pluginRouting()?.instanceId ?? "")) return;
    // Commit the returned manifest into this section's own rows only.
    // On the unscoped local path the store helper has already mapped it
    // into the single-daemon list; on the scoped path the reply is taken
    // straight from the routed rpc() (see scopedList/scopedSet above).
    localPlugins.value = localPlugins.value.map((row) => row.id === next.id ? next : row);
    if (next.enabled !== !previous) plugin.enabled = previous;
    try {
      await host?.refresh();
    } catch {
      // The toggle already applied; a stale web surface refreshes on reconnect.
    }
  } catch {
    if (disposed) return;
    if (target !== (pluginRouting()?.instanceId ?? "")) return;
    plugin.enabled = previous;
    errors[key] = copy.value.failedApply;
  } finally {
    // Clear only this machine's own key: a late finally from machine A
    // runs while machine B's same-id toggle may be in flight.
    if (!disposed) busy[key] = false;
  }
}

onBeforeUnmount(() => {
  disposed = true;
  epoch += 1;
});
</script>

<template>
  <section class="settings-card" data-test="plugins-setting">
    <div class="settings-card-head">
      <div class="min-w-0">
        <h2>{{ copy.title }}</h2>
        <p>{{ copy.hint }}</p>
      </div>
      <UiButton variant="secondary" size="sm" data-test="plugins-refresh" :disabled="loading || needsMachine" :busy="loading" @click="load">{{ copy.retry }}</UiButton>
    </div>
    <div
      v-if="relay"
      class="flex flex-wrap items-center gap-2 border-t border-hairline px-3 py-2.5"
      data-test="plugins-machine-row"
    >
      <label class="text-sm text-fg" for="plugins-machine-select">{{ copy.machine }}</label>
      <div class="min-w-40 flex-1 sm:max-w-64">
        <SelectMenu
          id="plugins-machine-select"
          v-model="machineChoice"
          :groups="machineGroups"
          :data-test="'plugins-machine-select'"
          :aria-label="copy.machine"
          :placeholder="copy.pickMachine"
          :disabled="!machineGroups[0]?.options.length"
        />
      </div>
      <span v-if="!machineGroups[0]?.options.length" class="text-xs text-fg-muted" data-test="plugins-no-machines">{{ copy.noMachines }}</span>
    </div>
    <div class="plugins-segments" role="tablist" :aria-label="copy.title">
      <button type="button" role="tab" :aria-selected="segment === 'kernel'" :class="{ active: segment === 'kernel' }" data-test="plugins-segment-kernel" @click="showSegment('kernel')">{{ copy.segmentKernel }}</button>
      <button type="button" role="tab" :aria-selected="segment === 'channels'" :class="{ active: segment === 'channels' }" data-test="plugins-segment-channels" @click="showSegment('channels')">{{ copy.segmentChannels }}</button>
      <button type="button" role="tab" :aria-selected="segment === 'discover'" :class="{ active: segment === 'discover' }" data-test="plugins-segment-discover" @click="showSegment('discover')">{{ copy.segmentDiscover }}</button>
      <button type="button" role="tab" :aria-selected="segment === 'claude'" :class="{ active: segment === 'claude' }" data-test="plugins-segment-claude" @click="showSegment('claude')">{{ copy.segmentClaude }}</button>
    </div>
    <ChannelSettingsSection v-if="segment === 'channels'" :store="store" :relay="relay" :instance-id="instanceId" @goto-discover="(type: string) => showSegment('discover', type)" />
    <DiscoverSettingsSection v-if="segment === 'discover'" :store="store" :relay="relay" :instance-id="instanceId" :focus-type="discoverFocusType" @installed="() => showSegment('channels')" />
    <ClaudePluginsSection
      v-if="segment === 'claude'"
      :store="store"
      :relay="relay"
      :instance-id="instanceId"
      :initial-scope="initialClaudeScope"
      :initial-target="initialClaudeTarget"
      :initial-workspace-id="initialClaudeWorkspace"
      :read-only="claudeReadOnly === true"
    />
    <template v-if="segment === 'kernel'">
    <p v-if="loading && !plugins.length" class="settings-note" data-test="plugins-loading">{{ copy.loading }}</p>
    <!-- One failure block for both shapes: a failed manual refresh keeps
         the rows already on screen and says so in place, so `failed`
         renders alongside the list rather than only in the empty branch
         below (a quiet list would read as a successful refresh). The
         list below is an independent v-if; the loading / pick-machine /
         empty notes after it are guarded by !plugins.length so exactly
         one of them shows at a time. -->
    <div v-if="failed" class="settings-inline-error" role="alert" data-test="plugins-error">
      <span>{{ copy.failed }}</span>
      <UiButton variant="secondary" size="sm" data-test="plugins-retry" :disabled="loading" :busy="loading" @click="load">{{ copy.retry }}</UiButton>
    </div>
    <ul v-if="plugins.length" class="settings-list">
      <li v-for="plugin in plugins" :key="plugin.id" class="settings-row" :data-test="`plugin-row-${plugin.id}`">
        <span class="min-w-0">
          <span class="block truncate text-sm text-fg" :title="plugin.name">{{ plugin.name }}</span>
          <span class="block truncate text-[11px] text-fg-muted">
            {{ sourceLabel(plugin) }} · {{ copy.version }} {{ plugin.version }} · {{ plugin.rpcs.length }} {{ copy.rpc }} · {{ statusLabel(plugin) }}
          </span>
          <span v-if="!plugin.enabled && plugin.inheritedDisabled" class="mt-0.5 block text-xs text-fg-muted" data-test="plugin-inherited-note">{{ copy.inheritedDisabled }}</span>
          <span v-if="errors[currentRowKey(plugin.id)]" role="alert" class="mt-0.5 block text-xs text-danger-text" :data-test="`plugin-error-${plugin.id}`">{{ errors[currentRowKey(plugin.id)] }}</span>
        </span>
        <UiSwitch
          :test-id="`plugin-toggle-${plugin.id}`"
          :checked="plugin.enabled"
          :label="plugin.name"
          :busy="busy[currentRowKey(plugin.id)]"
          :disabled="busy[currentRowKey(plugin.id)] || Boolean((plugin as WebPluginManifest).loadError)"
          @toggle="toggle(plugin)"
        />
      </li>
    </ul>
    <div v-else-if="!plugins.length && needsMachine" class="settings-note" data-test="plugins-pick-machine" role="status">
      <span>{{ copy.pickMachine }}</span>
    </div>
    <p v-else-if="!plugins.length && !failed && !loading" class="settings-note" data-test="plugins-empty">{{ copy.empty }}</p>
    </template>
  </section>
</template>

<style scoped>
.plugins-segments { display: flex; flex-wrap: wrap; gap: 0.375rem; padding: 0.75rem 1rem 0; }
.plugins-segments button { min-height: 2rem; padding: 0.25rem 0.625rem; border-radius: 999px; border: 1px solid rgb(var(--hairline)); background: transparent; color: rgb(var(--c-fg-muted)); font-size: 0.75rem; font-weight: 600; cursor: pointer; }
.plugins-segments button.active { background: rgb(var(--c-accent-soft)); color: rgb(var(--c-accent-text)); border-color: transparent; }
.plugins-segments button:focus-visible { outline: 2px solid rgb(var(--c-accent)); outline-offset: 2px; }
@media (pointer: coarse) { .plugins-segments button { min-height: 2.75rem; } }
</style>
