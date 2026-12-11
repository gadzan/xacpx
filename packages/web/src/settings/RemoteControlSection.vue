<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ChevronDown, LoaderCircle, MonitorSmartphone, Power, RefreshCw } from "lucide-vue-next";
import { isPluginUnavailable } from "../lib/bot-group-api";
import UiSwitch from "../components/UiSwitch.vue";
import type { MachineSettingsRpc } from "./machine-settings-render";
import type { WorkbenchState } from "../thread/plugin-ui";

type TransportPreference = "auto" | "webrtc" | "rfb";
type IceRouteOverride = "auto" | "direct" | "relay";
type IdleTimeoutMinutes = 0 | 1 | 5 | 10 | 15 | 30;

interface RemotePolicy {
  idleTimeoutMinutes?: IdleTimeoutMinutes | number;
  clipboardSyncEnabled?: boolean;
  privacyScreenEnabled?: boolean;
  awayGuardEnabled?: boolean;
  allowTakeover?: boolean;
  preferredTransport?: TransportPreference;
  iceRouteOverride?: IceRouteOverride;
}

interface RemoteDisplay {
  id: string;
  name?: string;
  width?: number;
  height?: number;
}

interface RemoteCapabilities {
  instanceId?: string;
  transports?: string[];
  preferredTransport?: TransportPreference;
  rfbAvailable?: boolean;
  webrtcSignalingReady?: boolean;
  displays?: RemoteDisplay[];
  policy?: RemotePolicy;
}

interface AuditEntry {
  id: string;
  action?: string;
  actor?: string;
  at?: string | number;
  createdAt?: string | number;
  detail?: string;
}

const props = defineProps<{
  rpc: MachineSettingsRpc;
  store?: {
    loadRemoteInstances?: (includeOffline?: boolean) => Promise<unknown>;
    data?: { remoteInstances?: Array<{ instanceId: string; online: boolean }> };
  };
  workbenchState?: WorkbenchState;
}>();

const { t } = useI18n();
const instanceId = computed(() => props.workbenchState?.activeScope?.instanceId ?? "local");

const capabilities = ref<RemoteCapabilities | null>(null);
const policy = ref<RemotePolicy>({});
const unavailable = ref(false);
const loading = ref(false);
const savingKey = ref("");
const error = ref("");
const notice = ref("");
const auditOpen = ref(false);
const auditEntries = ref<AuditEntry[]>([]);
const auditLoading = ref(false);
const waking = ref(false);
const MAC_PATTERN = /^([0-9a-fA-F]{2}[:-]){5}[0-9a-fA-F]{2}$/;
const WOL_MAC_STORAGE_KEY = "xacpx.remoteControl.wolMac";

function readStoredMac(): string {
  try {
    const stored = localStorage.getItem(WOL_MAC_STORAGE_KEY) ?? "";
    return MAC_PATTERN.test(stored.trim()) ? stored.trim() : "";
  } catch {
    return "";
  }
}

const wolMac = ref(readStoredMac());
const wolError = ref("");

let disposed = false;
let epoch = 0;

const displayCount = computed(() => Array.isArray(capabilities.value?.displays) ? capabilities.value!.displays!.length : 0);
const preferredTransport = computed(() => policy.value.preferredTransport ?? capabilities.value?.preferredTransport ?? "auto");
const policySummary = computed(() => {
  const transport = preferredTransport.value === "webrtc" ? t("remoteControl.policyTransportWebrtc") : preferredTransport.value === "rfb" ? t("remoteControl.policyTransportRfb") : t("remoteControl.policyTransportAuto");
  const clipboard = policy.value.clipboardSyncEnabled ? t("remoteControl.policyClipboardOn") : t("remoteControl.policyClipboardOff");
  const takeover = policy.value.allowTakeover ? t("remoteControl.policyTakeoverOn") : t("remoteControl.policyTakeoverOff");
  return `${transport} · ${clipboard} · ${takeover}`;
});
function displayAspect(display: RemoteDisplay): Record<string, string> {
  if (!display.width || !display.height) return { width: "100%", aspectRatio: "16 / 9" };
  return { width: "100%", aspectRatio: `${display.width} / ${display.height}` };
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function applyPolicy(next: RemotePolicy | undefined): void {
  policy.value = {
    idleTimeoutMinutes: (next?.idleTimeoutMinutes ?? 0) as IdleTimeoutMinutes,
    clipboardSyncEnabled: next?.clipboardSyncEnabled ?? false,
    privacyScreenEnabled: next?.privacyScreenEnabled ?? false,
    awayGuardEnabled: next?.awayGuardEnabled ?? false,
    allowTakeover: next?.allowTakeover ?? false,
    preferredTransport: next?.preferredTransport ?? "auto",
    iceRouteOverride: next?.iceRouteOverride ?? "auto",
  };
}

async function load(): Promise<void> {
  const current = ++epoch;
  loading.value = true;
  error.value = "";
  try {
    const [nextCapabilities, nextPolicy] = await Promise.all([
      props.rpc<{ capabilities?: RemoteCapabilities }>("plugin.remote_ctrl.capabilities", { instanceId: instanceId.value }),
      props.rpc<{ policy?: RemotePolicy }>("plugin.remote_ctrl.policy.get", { instanceId: instanceId.value }).catch(() => null),
    ]);
    if (disposed || current !== epoch) return;
    capabilities.value = nextCapabilities?.capabilities ?? (nextCapabilities as RemoteCapabilities | undefined) ?? null;
    applyPolicy(nextPolicy?.policy ?? capabilities.value?.policy);
    unavailable.value = false;
  } catch (cause) {
    if (disposed || current !== epoch) return;
    capabilities.value = null;
    applyPolicy(undefined);
    if (isPluginUnavailable(cause)) unavailable.value = true;
    else error.value = errorMessage(cause);
  } finally {
    if (!disposed && current === epoch) loading.value = false;
  }
}

async function savePolicy(patch: Partial<RemotePolicy>, key: string): Promise<void> {
  if (savingKey.value) return;
  const current = epoch;
  const previous = { ...policy.value };
  policy.value = { ...policy.value, ...patch };
  savingKey.value = key;
  error.value = "";
  notice.value = "";
  try {
    const result = await props.rpc<{ policy?: RemotePolicy }>("plugin.remote_ctrl.policy.set", {
      instanceId: instanceId.value,
      ...policy.value,
    });
    if (disposed || current !== epoch) return;
    if (result?.policy) applyPolicy(result.policy);
    notice.value = t("remoteControl.saved");
  } catch (cause) {
    if (disposed || current !== epoch) return;
    policy.value = previous;
    if (isPluginUnavailable(cause)) unavailable.value = true;
    else error.value = errorMessage(cause);
  } finally {
    if (!disposed && current === epoch) savingKey.value = "";
  }
}

async function loadAudit(): Promise<void> {
  if (auditLoading.value) return;
  const current = epoch;
  auditLoading.value = true;
  error.value = "";
  try {
    const result = await props.rpc<{ entries?: AuditEntry[]; audit?: AuditEntry[] }>("plugin.remote_ctrl.audit.list", {
      instanceId: instanceId.value,
      limit: 20,
    });
    if (disposed || current !== epoch) return;
    auditEntries.value = Array.isArray(result?.entries) ? result.entries : Array.isArray(result?.audit) ? result.audit : [];
  } catch (cause) {
    if (disposed || current !== epoch) return;
    if (isPluginUnavailable(cause)) unavailable.value = true;
    else error.value = errorMessage(cause);
  } finally {
    if (!disposed && current === epoch) auditLoading.value = false;
  }
}

async function toggleAudit(): Promise<void> {
  auditOpen.value = !auditOpen.value;
  if (auditOpen.value && !auditEntries.value.length) await loadAudit();
}

async function wake(): Promise<void> {
  const mac = wolMac.value.trim();
  wolError.value = "";
  if (!MAC_PATTERN.test(mac)) {
    wolError.value = t("remoteControl.invalidMac");
    return;
  }
  if (waking.value) return;
  const current = epoch;
  waking.value = true;
  error.value = "";
  notice.value = "";
  try {
    await props.rpc("plugin.remote_ctrl.wol.wake", { instanceId: instanceId.value, mac });
    if (disposed || current !== epoch) return;
    try { localStorage.setItem(WOL_MAC_STORAGE_KEY, mac); } catch { /* ignore */ }
    notice.value = t("remoteControl.wakeSent");
  } catch (cause) {
    if (disposed || current !== epoch) return;
    if (isPluginUnavailable(cause)) unavailable.value = true;
    else error.value = errorMessage(cause);
  } finally {
    if (!disposed && current === epoch) waking.value = false;
  }
}

function auditTime(entry: AuditEntry): string {
  const value = entry.at ?? entry.createdAt;
  if (!value) return "";
  const date = typeof value === "number" ? new Date(value) : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString() : "";
}

watch(instanceId, () => { void load(); }, { immediate: true });
onBeforeUnmount(() => { disposed = true; epoch += 1; });
</script>

<template>
  <section class="remote-control-card" data-test="remote-control-section" aria-labelledby="remote-control-title">
    <div class="remote-control-head">
      <div class="remote-control-heading">
        <span class="remote-control-icon" aria-hidden="true"><MonitorSmartphone :size="16" /></span>
        <div class="min-w-0">
          <h3 id="remote-control-title">{{ t("remoteControl.title") }}</h3>
          <p>{{ t("remoteControl.subtitle") }}</p>
        </div>
      </div>
      <button type="button" class="remote-control-icon-button" data-test="remote-control-refresh" :disabled="loading" :aria-label="t('common.retry')" @click="load">
        <RefreshCw :size="15" :class="{ spinning: loading }" aria-hidden="true" />
      </button>
    </div>

    <p v-if="unavailable" class="remote-control-unavailable" data-test="remote-control-unavailable" role="status">{{ t("remoteControl.unavailable") }}</p>

    <template v-else>
      <div class="remote-control-badges" data-test="remote-control-capabilities">
        <span>{{ preferredTransport === "webrtc" ? "WebRTC" : preferredTransport === "rfb" ? "RFB" : t("remoteControl.transportAuto") }}</span>
        <span>{{ displayCount }} {{ t("remoteControl.displays") }}</span>
        <span v-if="capabilities?.rfbAvailable">{{ t("remoteControl.rfbAvailable") }}</span>
        <span v-if="capabilities?.webrtcSignalingReady">WebRTC</span>
      </div>

      <div class="remote-readiness" data-test="remote-readiness">
        <div class="remote-readiness-head">
          <h4>{{ t("remoteControl.readinessTitle") }}</h4>
          <span class="remote-policy-summary" data-test="remote-policy-summary">{{ t("remoteControl.policySummary") }}: {{ policySummary }}</span>
        </div>
        <div class="remote-transport-row">
          <span class="remote-transport-badge" :class="{ ready: capabilities?.webrtcSignalingReady }" data-test="remote-transport-webrtc">
            WebRTC · {{ capabilities?.webrtcSignalingReady ? t("remoteControl.transportWebrtcReady") : t("remoteControl.transportOff") }}
          </span>
          <span class="remote-transport-badge" :class="{ ready: capabilities?.rfbAvailable }" data-test="remote-transport-rfb">
            RFB · {{ capabilities?.rfbAvailable ? t("remoteControl.transportRfbReady") : t("remoteControl.transportOff") }}
          </span>
        </div>
        <div v-if="capabilities?.displays?.length" class="remote-displays" data-test="remote-displays">
          <div
            v-for="(display, index) in capabilities.displays"
            :key="display.id"
            class="remote-display-card"
            :data-test="`remote-display-${display.id}`"
          >
            <span class="remote-display-screen" aria-hidden="true">
              <i :style="displayAspect(display)" />
            </span>
            <strong :title="display.name || display.id">{{ display.name || display.id }}</strong>
            <small v-if="display.width && display.height">{{ display.width }}×{{ display.height }}</small>
            <small v-if="index === 0" class="remote-display-primary">{{ t("remoteControl.displayPrimary") }}</small>
          </div>
        </div>
      </div>

      <div class="remote-control-grid">
        <label class="remote-control-field">
          <span>{{ t("remoteControl.transport") }}</span>
          <select
            :value="preferredTransport"
            data-test="remote-control-transport"
            :disabled="savingKey === 'transport'"
            @change="savePolicy({ preferredTransport: ($event.target as HTMLSelectElement).value as TransportPreference }, 'transport')"
          >
            <option value="auto">{{ t("remoteControl.transportAuto") }}</option>
            <option value="webrtc">WebRTC</option>
            <option value="rfb">RFB</option>
          </select>
        </label>
        <label class="remote-control-field">
          <span>{{ t("remoteControl.iceRoute") }}</span>
          <select
            :value="policy.iceRouteOverride ?? 'auto'"
            data-test="remote-control-ice-route"
            :disabled="savingKey === 'ice'"
            @change="savePolicy({ iceRouteOverride: ($event.target as HTMLSelectElement).value as IceRouteOverride }, 'ice')"
          >
            <option value="auto">{{ t("remoteControl.pathAuto") }}</option>
            <option value="direct">{{ t("remoteControl.pathDirect") }}</option>
            <option value="relay">{{ t("remoteControl.pathRelay") }}</option>
          </select>
        </label>
        <label class="remote-control-field">
          <span>{{ t("remoteControl.idleTimeout") }}</span>
          <select
            :value="String(policy.idleTimeoutMinutes ?? 0)"
            data-test="remote-control-idle-timeout"
            :disabled="savingKey === 'idle'"
            @change="savePolicy({ idleTimeoutMinutes: Number(($event.target as HTMLSelectElement).value) as IdleTimeoutMinutes }, 'idle')"
          >
            <option v-for="minutes in [0, 1, 5, 10, 15, 30]" :key="minutes" :value="minutes">
              {{ minutes === 0 ? t("remoteControl.idleNever") : t("remoteControl.idleMinutes", { count: minutes }) }}
            </option>
          </select>
        </label>
      </div>

      <div class="remote-control-switches">
        <div class="remote-control-switch-row">
          <span>{{ t("remoteControl.clipboardSync") }}</span>
          <UiSwitch
            :checked="Boolean(policy.clipboardSyncEnabled)"
            :label="t('remoteControl.clipboardSync')"
            :busy="savingKey === 'clipboard'"
            :disabled="savingKey === 'clipboard'"
            test-id="remote-control-clipboard"
            @toggle="savePolicy({ clipboardSyncEnabled: !policy.clipboardSyncEnabled }, 'clipboard')"
          />
        </div>
        <div class="remote-control-switch-row">
          <span>{{ t("remoteControl.privacyScreen") }}</span>
          <UiSwitch
            :checked="Boolean(policy.privacyScreenEnabled)"
            :label="t('remoteControl.privacyScreen')"
            :busy="savingKey === 'privacy'"
            :disabled="savingKey === 'privacy'"
            test-id="remote-control-privacy"
            @toggle="savePolicy({ privacyScreenEnabled: !policy.privacyScreenEnabled }, 'privacy')"
          />
        </div>
        <div class="remote-control-switch-row">
          <span>{{ t("remoteControl.awayGuard") }}</span>
          <UiSwitch
            :checked="Boolean(policy.awayGuardEnabled)"
            :label="t('remoteControl.awayGuard')"
            :busy="savingKey === 'away'"
            :disabled="savingKey === 'away'"
            test-id="remote-control-away-guard"
            @toggle="savePolicy({ awayGuardEnabled: !policy.awayGuardEnabled }, 'away')"
          />
        </div>
        <div class="remote-control-switch-row">
          <span>{{ t("remoteControl.allowTakeover") }}</span>
          <UiSwitch
            :checked="Boolean(policy.allowTakeover)"
            :label="t('remoteControl.allowTakeover')"
            :busy="savingKey === 'takeover'"
            :disabled="savingKey === 'takeover'"
            test-id="remote-control-takeover"
            @toggle="savePolicy({ allowTakeover: !policy.allowTakeover }, 'takeover')"
          />
        </div>
      </div>

      <div class="remote-control-wol" data-test="remote-control-wol">
        <label class="remote-control-field">
          <span>{{ t("remoteControl.macAddress") }}</span>
          <input v-model="wolMac" data-test="remote-control-wol-mac" type="text" autocomplete="off" spellcheck="false" :placeholder="t('remoteControl.macPlaceholder')">
        </label>
        <button type="button" class="remote-control-wake" data-test="remote-control-wake" :disabled="waking" @click="wake">
          <LoaderCircle v-if="waking" :size="14" class="spinning" aria-hidden="true" />
          <Power v-else :size="14" aria-hidden="true" />
          {{ t("remoteControl.wakeLan") }}
        </button>
        <p v-if="wolError" class="remote-control-wol-error" role="alert" data-test="remote-control-wol-error">{{ wolError }}</p>
      </div>

      <div class="remote-control-audit">
        <button
          type="button"
          class="remote-control-audit-toggle"
          data-test="remote-control-audit-toggle"
          :aria-expanded="auditOpen"
          @click="toggleAudit"
        >
          <span>{{ t("remoteControl.audit") }}</span>
          <ChevronDown :size="15" :class="{ open: auditOpen }" aria-hidden="true" />
        </button>
        <div v-if="auditOpen" class="remote-control-audit-body" data-test="remote-control-audit-body">
          <button type="button" class="remote-control-audit-refresh" data-test="remote-control-audit-refresh" :disabled="auditLoading" @click="loadAudit">{{ t("common.retry") }}</button>
          <p v-if="auditLoading" class="remote-control-empty">{{ t("common.loading") }}</p>
          <p v-else-if="!auditEntries.length" class="remote-control-empty">{{ t("remoteControl.auditEmpty") }}</p>
          <ul v-else class="remote-control-audit-list">
            <li v-for="entry in auditEntries" :key="entry.id" class="remote-control-audit-entry">
              <span class="remote-control-audit-main">
                <strong>{{ entry.action || entry.id }}</strong>
                <small v-if="entry.detail">{{ entry.detail }}</small>
              </span>
              <span class="remote-control-audit-meta">
                <span v-if="entry.actor">{{ entry.actor }}</span>
                <time v-if="auditTime(entry)">{{ auditTime(entry) }}</time>
              </span>
            </li>
          </ul>
        </div>
      </div>
    </template>

    <p v-if="error" class="remote-control-error" role="alert" data-test="remote-control-error">{{ error }}</p>
    <p v-if="notice" class="remote-control-notice" role="status" data-test="remote-control-notice">{{ notice }}</p>
  </section>
</template>

<style scoped>
.remote-control-card { display: grid; min-width: 0; gap: 0.875rem; padding: 1rem; }
.remote-control-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 0.75rem; min-width: 0; }
.remote-control-heading { display: flex; align-items: flex-start; gap: 0.625rem; min-width: 0; }
.remote-control-heading h3 { margin: 0; font-size: 0.9375rem; font-weight: 650; }
.remote-control-heading p { margin: 0.25rem 0 0; color: var(--fg-muted); font-size: 0.75rem; line-height: 1.45; }
.remote-control-icon { display: grid; flex: none; place-items: center; width: 2rem; height: 2rem; border-radius: 0.625rem; background: color-mix(in srgb, var(--accent) 12%, transparent); color: var(--accent); }
.remote-control-icon-button { display: grid; flex: none; place-items: center; width: 2.25rem; height: 2.25rem; border: 0; border-radius: 999px; background: transparent; color: var(--fg-muted); cursor: pointer; transition: background-color var(--dur-micro, 100ms) linear, transform var(--dur-micro, 100ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)); }
.remote-control-icon-button:hover { background: var(--fill-hover); color: var(--fg); }
.remote-control-icon-button:active:not(:disabled) { transform: scale(0.94); }
.remote-control-icon-button:disabled { opacity: 0.45; cursor: default; }
.remote-control-badges { display: flex; flex-wrap: wrap; gap: 0.375rem; }
.remote-control-badges span { border-radius: 999px; background: var(--fill-track); color: var(--fg-muted); padding: 0.125rem 0.5rem; font-size: 0.6875rem; font-weight: 650; }
.remote-control-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0.625rem; min-width: 0; }
.remote-control-field { display: grid; min-width: 0; gap: 0.25rem; color: var(--fg-muted); font-size: 0.75rem; font-weight: 600; }
.remote-control-field select { min-width: 0; min-height: 2rem; border: 1px solid var(--hairline); border-radius: 0.625rem; background: var(--bg); padding: 0.375rem 0.5rem; color: var(--fg); font: inherit; font-size: 0.8125rem; }
.remote-control-switches { display: grid; gap: 0.25rem; }
.remote-control-switch-row { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; min-height: 2.75rem; color: var(--fg); font-size: 0.8125rem; font-weight: 600; }
.remote-control-wol { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: end; gap: 0.625rem; min-width: 0; }
.remote-control-field input { min-width: 0; min-height: 2rem; border: 1px solid var(--hairline); border-radius: 0.625rem; background: var(--bg); padding: 0.375rem 0.5rem; color: var(--fg); font: inherit; font-size: 0.8125rem; }
.remote-control-wol-error { grid-column: 1 / -1; margin: 0; color: var(--danger); font-size: 0.75rem; }
.remote-control-audit-refresh { justify-self: start; min-height: 2rem; border: 1px solid var(--hairline-strong); border-radius: 999px; background: transparent; color: var(--fg); padding: 0 0.75rem; font: inherit; font-size: 0.75rem; font-weight: 650; cursor: pointer; }
.remote-control-wake { display: inline-flex; align-items: center; justify-content: center; gap: 0.375rem; justify-self: start; min-height: 2rem; border: 1px solid var(--hairline-strong); border-radius: 999px; background: transparent; color: var(--fg); padding: 0 0.75rem; font: inherit; font-size: 0.75rem; font-weight: 650; cursor: pointer; transition: background-color var(--dur-micro, 100ms) linear, transform var(--dur-micro, 100ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)); }
.remote-control-wake:hover:not(:disabled) { background: var(--fill-hover); }
.remote-control-wake:active:not(:disabled) { transform: scale(0.97); }
.remote-control-wake:disabled { opacity: 0.5; cursor: default; }
.remote-control-audit { display: grid; gap: 0.5rem; min-width: 0; }
.remote-control-audit-toggle { display: flex; align-items: center; justify-content: space-between; min-height: 2.75rem; border: 0; border-top: 1px solid var(--hairline); background: transparent; color: var(--fg); padding: 0.5rem 0; font: inherit; font-size: 0.8125rem; font-weight: 650; cursor: pointer; }
.remote-control-audit-toggle svg { transition: transform var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)); }
.remote-control-audit-toggle svg.open { transform: rotate(180deg); }
.remote-control-audit-body { display: grid; min-width: 0; }
.remote-control-audit-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.5rem; }
.remote-control-audit-entry { display: flex; align-items: flex-start; justify-content: space-between; gap: 0.75rem; min-width: 0; border: 1px solid var(--hairline); border-radius: 0.75rem; background: var(--surface); padding: 0.5rem 0.625rem; }
.remote-control-audit-main { display: grid; min-width: 0; }
.remote-control-audit-main strong, .remote-control-audit-main small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.remote-control-audit-main strong { font-size: 0.8125rem; }
.remote-control-audit-main small, .remote-control-audit-meta { color: var(--fg-muted); font-size: 0.6875rem; }
.remote-control-audit-meta { display: grid; flex: none; text-align: right; font-variant-numeric: tabular-nums; }
.remote-control-empty { margin: 0; color: var(--fg-muted); font-size: 0.8125rem; }
.remote-control-unavailable, .remote-control-notice { margin: 0; border-radius: 0.625rem; padding: 0.5rem 0.625rem; font-size: 0.8125rem; line-height: 1.45; }
.remote-control-unavailable { border: 1px solid var(--hairline); background: var(--fill-track); color: var(--fg-muted); }
.remote-control-notice { background: color-mix(in srgb, var(--accent) 12%, transparent); color: var(--accent); }
.remote-control-error { margin: 0; border-radius: 0.625rem; background: color-mix(in srgb, var(--danger) 12%, transparent); color: var(--danger); padding: 0.5rem 0.625rem; font-size: 0.8125rem; }
.spinning { animation: remote-control-spin 900ms linear infinite; }
@keyframes remote-control-spin { to { transform: rotate(360deg); } }
@media (max-width: 640px) {
  .remote-control-grid { grid-template-columns: minmax(0, 1fr); }
  .remote-control-wake, .remote-control-icon-button { min-height: 2.75rem; min-width: 2.75rem; }
}
@media (pointer: coarse) {
  .remote-control-field select, .remote-control-field input, .remote-control-wake, .remote-control-audit-refresh, .remote-control-icon-button, .remote-control-audit-toggle { min-width: 44px; min-height: 44px; }
}
@media (prefers-reduced-motion: reduce) {
  .spinning { animation: none; }
  .remote-control-icon-button, .remote-control-wake, .remote-control-audit-toggle svg { transition: none; }
  .remote-control-icon-button:active:not(:disabled), .remote-control-wake:active:not(:disabled) { transform: none; }
}
.remote-readiness { display: grid; min-width: 0; gap: 0.5rem; border: 1px solid var(--hairline); border-radius: 0.75rem; background: var(--surface); padding: 0.625rem; }
.remote-readiness-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 0.375rem 0.75rem; min-width: 0; }
.remote-readiness-head h4 { margin: 0; font-size: 0.8125rem; font-weight: 650; }
.remote-policy-summary { color: var(--fg-muted); font-size: 0.6875rem; overflow-wrap: anywhere; }
.remote-transport-row { display: flex; flex-wrap: wrap; gap: 0.375rem; }
.remote-transport-badge { border-radius: 999px; background: var(--fill-track); color: var(--fg-muted); padding: 0.1875rem 0.5625rem; font-size: 0.6875rem; font-weight: 650; white-space: nowrap; }
.remote-transport-badge.ready { background: color-mix(in srgb, var(--accent) 14%, transparent); color: var(--accent); }
.remote-displays { display: flex; flex-wrap: wrap; gap: 0.5rem; min-width: 0; }
.remote-display-card { display: grid; min-width: 0; flex: 1 1 7.5rem; max-width: 11rem; gap: 0.125rem; border: 1px solid var(--hairline); border-radius: 0.625rem; background: var(--bg); padding: 0.5rem; }
.remote-display-screen { display: block; overflow: hidden; border-radius: 0.375rem; background: var(--fill-track); margin-bottom: 0.25rem; }
.remote-display-screen i { display: block; background: color-mix(in srgb, var(--accent) 35%, var(--fill-track)); }
.remote-display-card strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 0.75rem; }
.remote-display-card small { color: var(--fg-muted); font-size: 0.6875rem; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.remote-display-primary { color: var(--accent); font-weight: 650; }
</style>
