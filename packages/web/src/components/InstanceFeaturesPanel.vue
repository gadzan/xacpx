<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { AlertTriangle, LoaderCircle, RotateCw, Save } from "lucide-vue-next";
import {
  adminAutoUpdate,
  adminFeatures,
  updateAdminAutoUpdate,
  updateAdminFeatures,
  type AdminFeaturesResult,
  type AutoUpdateBlockReason,
  type AutoUpdateSnapshot,
  type FeatureDiagnostic,
  type FeatureSnapshot,
} from "../lib/terminal-admin-api";
import PluginSlot from "../thread/PluginSlot.vue";
import type { ThreadEngine } from "../thread/store";
import UiButton from "./UiButton.vue";
import UiSwitch from "./UiSwitch.vue";

const props = withDefaults(defineProps<{
  store: ThreadEngine;
  instanceId: string;
  locale?: string;
}>(), { locale: "en" });

const { t, locale: i18nLocale } = useI18n();
const zh = computed(() => String(i18nLocale.value ?? "").toLowerCase().startsWith("zh"));
const features = ref<FeatureSnapshot | null>(null);
const diagnostics = ref<AdminFeaturesResult["diagnostics"] | null>(null);
const restartRequired = ref(false);
const loading = ref(true);
const saving = ref(false);
const error = ref("");
const notice = ref("");
const unavailable = ref(false);
const permissionMode = ref<FeatureSnapshot["permissionMode"]>("approve-all");
const remoteEnabled = ref(false);
const allowedAgents = ref("");
const desktopEnabled = ref(false);
const terminalEnabled = ref(false);
const idleTimeoutSeconds = ref(900);
const shell = ref("");
const autoUpdate = ref<AutoUpdateSnapshot | null>(null);
const autoUpdateAvailable = ref(false);
const autoUpdateEnabledDraft = ref(false);
const autoUpdateWindowStart = ref(2);
const autoUpdateWindowHours = ref(4);
const autoUpdateQuietSeconds = ref(300);
const autoUpdateSaving = ref(false);
const autoUpdateError = ref("");
const autoUpdateNotice = ref("");
let epoch = 0;
let disposed = false;

type RowKey = "remote" | "desktop" | "terminal";
const rowBusy = ref<Record<RowKey, boolean>>({ remote: false, desktop: false, terminal: false });
const rowErrors = ref<Record<RowKey, string>>({ remote: "", desktop: "", terminal: "" });
const anyRowBusy = computed(() => rowBusy.value.remote || rowBusy.value.desktop || rowBusy.value.terminal);

const slotKey = computed(() => JSON.stringify({
  features: features.value,
  diagnostics: diagnostics.value,
  restartRequired: restartRequired.value,
}));

function syncDraft(value: FeatureSnapshot): void {
  permissionMode.value = value.permissionMode;
  remoteEnabled.value = value.remote.enabled;
  allowedAgents.value = value.remote.allowedAgents.join(", ");
  desktopEnabled.value = value.desktop.enabled;
  terminalEnabled.value = value.terminal.enabled;
  idleTimeoutSeconds.value = value.terminal.idleTimeoutSeconds;
  shell.value = value.terminal.shell ?? "";
}

const autoUpdateSupported = computed(() => autoUpdate.value?.runtime === "supported");
const autoUpdateUnsupportedReason = computed(() => {
  if (!autoUpdate.value || autoUpdateSupported.value) return "";
  return autoUpdate.value.runtime === "dev" ? t("features.autoUpdateDev") : t("features.autoUpdateUnsupported");
});

function autoUpdateReasonLabel(reason: AutoUpdateBlockReason | null): string {
  switch (reason) {
    case "disabled": return t("features.autoUpdateReasonDisabled");
    case "dev": return t("features.autoUpdateDev");
    case "unsupported": return t("features.autoUpdateUnsupported");
    case "not-available": return t("features.autoUpdateReasonNotAvailable");
    case "applying": return t("features.autoUpdateReasonApplying");
    case "outside-update-window": return t("features.autoUpdateReasonWindow");
    case "busy": return t("features.autoUpdateReasonBusy");
    case "recent-busy": return t("features.autoUpdateReasonRecentBusy");
    case "backoff": return t("features.autoUpdateReasonBackoff");
    default: return t("features.autoUpdateHint");
  }
}

function clearRowState(): void {
  rowBusy.value = { remote: false, desktop: false, terminal: false };
  rowErrors.value = { remote: "", desktop: "", terminal: "" };
}

function payload(row?: RowKey, enabled?: boolean): Record<string, unknown> {
  const remote = row === "remote" ? enabled === true : remoteEnabled.value;
  const desktop = row === "desktop" ? enabled === true : desktopEnabled.value;
  const terminal = row === "terminal" ? enabled === true : terminalEnabled.value;
  return {
    permissionMode: permissionMode.value,
    remote: {
      enabled: remote,
      allowedAgents: allowedAgents.value.split(/[\n,]/).map((entry) => entry.trim()).filter(Boolean),
    },
    desktop: { enabled: desktop },
    terminal: {
      enabled: terminal,
      idleTimeoutSeconds: Math.max(0, Math.round(idleTimeoutSeconds.value || 0)),
      shell: shell.value.trim(),
    },
  };
}

function applyResult(response: AdminFeaturesResult): void {
  features.value = response.features;
  diagnostics.value = response.diagnostics;
  restartRequired.value = response.restartRequired === true;
}

async function loadAutoUpdate(current: number, account: number): Promise<void> {
  try {
    const response = await adminAutoUpdate(props.store, { instanceId: props.instanceId });
    if (disposed || current !== epoch || account !== props.store.accountEpoch()) return;
    if (response.ok) {
      autoUpdate.value = response.data;
      autoUpdateAvailable.value = true;
      autoUpdateEnabledDraft.value = response.data.enabled;
      autoUpdateWindowStart.value = response.data.window?.startHour ?? 2;
      autoUpdateWindowHours.value = response.data.window?.durationHours ?? 4;
      autoUpdateQuietSeconds.value = response.data.quietPeriodSeconds;
      autoUpdateError.value = "";
    } else if (response.unavailable) {
      // Plugin missing: this section simply does not appear.
      autoUpdateAvailable.value = false;
      autoUpdate.value = null;
    } else {
      autoUpdateAvailable.value = false;
      autoUpdate.value = null;
      autoUpdateError.value = response.message;
    }
  } catch (cause) {
    if (disposed || current !== epoch) return;
    autoUpdateAvailable.value = false;
    autoUpdateError.value = cause instanceof Error ? cause.message : String(cause);
  }
}

async function saveAutoUpdate(): Promise<void> {
  if (autoUpdateSaving.value || !autoUpdateSupported.value) return;
  const current = epoch;
  const account = props.store.accountEpoch();
  autoUpdateSaving.value = true;
  autoUpdateError.value = "";
  autoUpdateNotice.value = "";
  try {
    const response = await updateAdminAutoUpdate(props.store, {
      instanceId: props.instanceId,
      autoUpdate: {
        enabled: autoUpdateEnabledDraft.value,
        window: {
          startHour: Math.min(23, Math.max(0, Math.round(autoUpdateWindowStart.value))),
          durationHours: Math.min(24, Math.max(1, Math.round(autoUpdateWindowHours.value))),
        },
        quietPeriodSeconds: Math.max(0, Math.round(autoUpdateQuietSeconds.value)),
      },
    });
    if (disposed || current !== epoch || account !== props.store.accountEpoch()) return;
    if (!response.ok) throw new Error(response.message);
    autoUpdate.value = response.data.autoUpdate;
    autoUpdateEnabledDraft.value = response.data.autoUpdate.enabled;
    autoUpdateNotice.value = t("features.autoUpdateSaved");
  } catch (cause) {
    if (disposed || current !== epoch) return;
    autoUpdateError.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (!disposed && current === epoch) autoUpdateSaving.value = false;
  }
}

async function load(): Promise<void> {
  const current = ++epoch;
  const account = props.store.accountEpoch();
  loading.value = true;
  error.value = "";
  notice.value = "";
  unavailable.value = false;
  autoUpdateError.value = "";
  autoUpdateNotice.value = "";
  void loadAutoUpdate(current, account);
  clearRowState();
  try {
    const response = await adminFeatures(props.store, { instanceId: props.instanceId });
    if (disposed || current !== epoch || account !== props.store.accountEpoch()) return;
    if (response.ok) {
      applyResult(response.data);
      syncDraft(response.data.features);
    } else if (response.unavailable) {
      unavailable.value = true;
      features.value = null;
      diagnostics.value = null;
    } else {
      throw new Error(response.message);
    }
  } catch (cause) {
    if (disposed || current !== epoch) return;
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (!disposed && current === epoch) loading.value = false;
  }
}

async function save(): Promise<void> {
  if (saving.value || anyRowBusy.value || !features.value) return;
  const current = epoch;
  const account = props.store.accountEpoch();
  saving.value = true;
  error.value = "";
  notice.value = "";
  try {
    const response = await updateAdminFeatures(props.store, {
      instanceId: props.instanceId,
      features: payload(),
    });
    if (disposed || current !== epoch || account !== props.store.accountEpoch()) return;
    if (!response.ok) throw new Error(response.message);
    applyResult(response.data);
    syncDraft(response.data.features);
    notice.value = t("features.saved");
  } catch (cause) {
    if (disposed || current !== epoch || account !== props.store.accountEpoch()) return;
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (!disposed && current === epoch) saving.value = false;
  }
}

const rowValue: Record<RowKey, () => boolean> = {
  remote: () => remoteEnabled.value,
  desktop: () => desktopEnabled.value,
  terminal: () => terminalEnabled.value,
};
const rowSetter: Record<RowKey, (next: boolean) => void> = {
  remote: (next) => { remoteEnabled.value = next; },
  desktop: (next) => { desktopEnabled.value = next; },
  terminal: (next) => { terminalEnabled.value = next; },
};
const rowEnabled = (source: FeatureSnapshot, row: RowKey): boolean => row === "remote"
  ? source.remote.enabled
  : row === "desktop"
    ? source.desktop.enabled
    : source.terminal.enabled;

/** Row switches persist immediately — one request per flip, guarded by the row's
 *  own busy flag, and rolled back to the last server snapshot when the write fails. */
async function toggleRow(row: RowKey): Promise<void> {
  if (!features.value || anyRowBusy.value || saving.value) return;
  const current = epoch;
  const account = props.store.accountEpoch();
  const next = !rowValue[row]();
  const before = rowEnabled(features.value, row);
  rowSetter[row](next);
  rowBusy.value = { ...rowBusy.value, [row]: true };
  rowErrors.value = { ...rowErrors.value, [row]: "" };
  error.value = "";
  notice.value = "";
  try {
    const response = await updateAdminFeatures(props.store, {
      instanceId: props.instanceId,
      features: payload(row, next),
    });
    if (disposed || current !== epoch || account !== props.store.accountEpoch()) return;
    if (!response.ok) throw new Error(response.message);
    applyResult(response.data);
    // Only the flipped row's draft follows the server; text fields keep whatever
    // the user is still editing.
    if (row === "remote") remoteEnabled.value = response.data.features.remote.enabled;
    if (row === "desktop") desktopEnabled.value = response.data.features.desktop.enabled;
    if (row === "terminal") terminalEnabled.value = response.data.features.terminal.enabled;
    notice.value = t("features.saved");
  } catch (cause) {
    if (disposed || current !== epoch) return;
    rowSetter[row](before);
    rowErrors.value = {
      ...rowErrors.value,
      [row]: cause instanceof Error ? cause.message : String(cause),
    };
  } finally {
    if (!disposed && current === epoch) rowBusy.value = { ...rowBusy.value, [row]: false };
  }
}

function retryRow(row: RowKey): void {
  rowErrors.value = { ...rowErrors.value, [row]: "" };
  void toggleRow(row);
}

function diagnosticTone(value: FeatureDiagnostic): string {
  if (!value.available) return "unavailable";
  if (value.configured) return "ready";
  return "idle";
}

function diagnosticLabel(value: FeatureDiagnostic): string {
  if (!value.available) return t("features.diagnosticUnavailable");
  if (value.configured) return t("features.diagnosticConfigured");
  return t("features.diagnosticNotConfigured");
}

function statusLabel(enabled: boolean): string {
  return enabled
    ? zh.value ? "已启用" : "On"
    : zh.value ? "已停用" : "Off";
}

watch(() => props.instanceId, () => {
  // Drop the previous instance's snapshot before its late response can arrive.
  features.value = null;
  diagnostics.value = null;
  autoUpdate.value = null;
  autoUpdateAvailable.value = false;
  restartRequired.value = false;
  error.value = "";
  notice.value = "";
  void load();
});
onMounted(() => void load());
onBeforeUnmount(() => {
  disposed = true;
  epoch += 1;
});
</script>

<template>
  <section class="features-panel" data-test="instance-features-panel">
    <PluginSlot name="admin.features" :context-key="slotKey" :context="{ instanceId, features, diagnostics, restartRequired }" />

    <div class="features-head">
      <div>
        <h3>{{ t("features.title") }}</h3>
        <p>{{ t("features.hint") }}</p>
      </div>
      <UiButton data-test="features-save" :disabled="saving || anyRowBusy || !features" @click="void save()">
        <LoaderCircle v-if="saving" :size="14" class="spinning" /><Save v-else :size="14" />{{ saving ? t("common.saving") : t("common.save") }}
      </UiButton>
    </div>

    <p v-if="loading" class="features-empty">{{ t("common.loading") }}</p>
    <p v-else-if="unavailable" class="features-notice" data-test="features-unavailable">{{ t("features.pluginRequired") }}</p>
    <p v-if="error" class="features-error" data-test="features-error">{{ error }}</p>
    <p v-if="notice" class="features-notice" data-test="features-notice">{{ notice }}</p>
    <div v-if="restartRequired" class="features-restart" data-test="features-restart">
      <AlertTriangle :size="15" />
      <span>{{ t("features.restartRequired") }}</span>
    </div>

    <template v-if="features">
      <article class="feature-card" data-test="features-card-permissions">
        <header class="feature-card-head">
          <h4>{{ t("features.permissions") }}</h4>
          <span class="feature-badge" :data-on="permissionMode !== 'deny-all' ? 'true' : 'false'">{{ permissionMode }}</span>
        </header>
        <label class="feature-field">
          <span>{{ t("features.permissionMode") }}</span>
          <select v-model="permissionMode" data-test="features-permission-mode">
            <option value="approve-all">approve-all</option>
            <option value="approve-reads">approve-reads</option>
            <option value="deny-all">deny-all</option>
          </select>
        </label>

        <div class="feature-row" :data-busy="rowBusy.remote ? 'true' : 'false'" data-test="features-row-remote">
          <div class="feature-row-copy">
            <strong>{{ t("features.remoteEnabled") }}</strong>
            <span class="feature-badge" :data-on="remoteEnabled ? 'true' : 'false'">{{ statusLabel(remoteEnabled) }}</span>
          </div>
          <input
            v-model="remoteEnabled"
            class="feature-legacy-input"
            data-test="features-remote-enabled"
            type="checkbox"
            hidden
            aria-hidden="true"
            tabindex="-1"
          />
          <UiSwitch
            test-id="features-remote-switch"
            :checked="remoteEnabled"
            :label="t('features.remoteEnabled')"
            :busy="rowBusy.remote"
            :disabled="saving || anyRowBusy"
            @toggle="void toggleRow('remote')"
          />
        </div>
        <p v-if="rowErrors.remote" class="feature-row-error" role="alert" data-test="features-row-error-remote">
          <span>{{ rowErrors.remote }}</span>
          <button type="button" class="feature-row-retry" :disabled="rowBusy.remote" @click="retryRow('remote')">
            <RotateCw :size="12" />{{ zh ? "重试" : "Retry" }}
          </button>
        </p>

        <label class="feature-field">
          <span>{{ t("features.allowedAgents") }}</span>
          <input
            v-model="allowedAgents"
            data-test="features-allowed-agents"
            :disabled="!remoteEnabled"
            :placeholder="t('features.allowedAgentsHint')"
          />
        </label>
      </article>

      <article class="feature-card" data-test="features-card-desktop">
        <header class="feature-card-head">
          <h4>{{ t("features.desktop") }}</h4>
          <span class="feature-badge" :data-on="desktopEnabled ? 'true' : 'false'">{{ statusLabel(desktopEnabled) }}</span>
        </header>
        <div class="feature-row" :data-busy="rowBusy.desktop ? 'true' : 'false'" data-test="features-row-desktop">
          <div class="feature-row-copy">
            <strong>{{ t("features.desktopEnabled") }}</strong>
            <small :class="features.desktop.available ? 'ready' : 'unavailable'">
              {{ features.desktop.available ? t("features.available") : t("features.unavailable") }}
            </small>
          </div>
          <input
            v-model="desktopEnabled"
            class="feature-legacy-input"
            data-test="features-desktop-enabled"
            type="checkbox"
            hidden
            aria-hidden="true"
            tabindex="-1"
          />
          <UiSwitch
            test-id="features-desktop-switch"
            :checked="desktopEnabled"
            :label="t('features.desktopEnabled')"
            :busy="rowBusy.desktop"
            :disabled="saving || anyRowBusy"
            @toggle="void toggleRow('desktop')"
          />
        </div>
        <p v-if="rowErrors.desktop" class="feature-row-error" role="alert" data-test="features-row-error-desktop">
          <span>{{ rowErrors.desktop }}</span>
          <button type="button" class="feature-row-retry" :disabled="rowBusy.desktop" @click="retryRow('desktop')">
            <RotateCw :size="12" />{{ zh ? "重试" : "Retry" }}
          </button>
        </p>
      </article>

      <article class="feature-card" data-test="features-card-terminal">
        <header class="feature-card-head">
          <h4>{{ t("features.terminal") }}</h4>
          <span class="feature-badge" :data-on="terminalEnabled ? 'true' : 'false'">{{ statusLabel(terminalEnabled) }}</span>
        </header>
        <div class="feature-row" :data-busy="rowBusy.terminal ? 'true' : 'false'" data-test="features-row-terminal">
          <div class="feature-row-copy">
            <strong>{{ t("features.terminalEnabled") }}</strong>
          </div>
          <input
            v-model="terminalEnabled"
            class="feature-legacy-input"
            data-test="features-terminal-enabled"
            type="checkbox"
            hidden
            aria-hidden="true"
            tabindex="-1"
          />
          <UiSwitch
            test-id="features-terminal-switch"
            :checked="terminalEnabled"
            :label="t('features.terminalEnabled')"
            :busy="rowBusy.terminal"
            :disabled="saving || anyRowBusy"
            @toggle="void toggleRow('terminal')"
          />
        </div>
        <p v-if="rowErrors.terminal" class="feature-row-error" role="alert" data-test="features-row-error-terminal">
          <span>{{ rowErrors.terminal }}</span>
          <button type="button" class="feature-row-retry" :disabled="rowBusy.terminal" @click="retryRow('terminal')">
            <RotateCw :size="12" />{{ zh ? "重试" : "Retry" }}
          </button>
        </p>
        <div class="features-row">
          <label>
            <span>{{ t("features.idleTimeout") }}</span>
            <input v-model.number="idleTimeoutSeconds" data-test="features-idle-timeout" type="number" min="0" max="86400" />
          </label>
          <label>
            <span>{{ t("features.shell") }}</span>
            <input v-model="shell" data-test="features-shell" :placeholder="t('features.shellHint')" />
          </label>
        </div>
      </article>

      <article v-if="autoUpdateAvailable && autoUpdate" class="feature-card" data-test="features-card-auto-update">
        <header class="feature-card-head">
          <h4>{{ t("features.autoUpdate") }}</h4>
          <span class="feature-badge" :data-on="autoUpdateEnabledDraft ? 'true' : 'false'">{{ statusLabel(autoUpdateEnabledDraft) }}</span>
        </header>
        <div class="feature-row" data-test="features-row-auto-update">
          <div class="feature-row-copy">
            <strong>{{ t("features.autoUpdate") }}</strong>
            <small>{{ t("features.autoUpdateHint") }}</small>
          </div>
          <UiSwitch
            test-id="features-auto-update-switch"
            :checked="autoUpdateEnabledDraft"
            :label="t('features.autoUpdate')"
            :busy="autoUpdateSaving"
            :disabled="!autoUpdateSupported || autoUpdateSaving || saving || anyRowBusy"
            @toggle="autoUpdateEnabledDraft = !autoUpdateEnabledDraft"
          />
        </div>
        <p v-if="autoUpdateUnsupportedReason" class="feature-row-error" data-test="features-auto-update-unsupported-reason">
          {{ autoUpdateUnsupportedReason }}
        </p>
        <p v-else-if="autoUpdate.blockReason" class="features-readonly" data-test="features-auto-update-reason">
          {{ autoUpdateReasonLabel(autoUpdate.blockReason) }}
        </p>
        <div class="features-row">
          <label>
            <span>{{ t("features.autoUpdateWindowStart") }}</span>
            <input v-model.number="autoUpdateWindowStart" data-test="features-auto-update-window-start" type="number" min="0" max="23" :disabled="!autoUpdateSupported || autoUpdateSaving" />
          </label>
          <label>
            <span>{{ t("features.autoUpdateWindowHours") }}</span>
            <input v-model.number="autoUpdateWindowHours" data-test="features-auto-update-window-hours" type="number" min="1" max="24" :disabled="!autoUpdateSupported || autoUpdateSaving" />
          </label>
        </div>
        <label class="feature-field">
          <span>{{ t("features.autoUpdateQuiet") }}</span>
          <input v-model.number="autoUpdateQuietSeconds" data-test="features-auto-update-quiet" type="number" min="0" max="86400" :disabled="!autoUpdateSupported || autoUpdateSaving" />
        </label>
        <p class="features-readonly" data-test="features-auto-update-versions">
          {{ t("features.autoUpdateCurrent", { version: autoUpdate.currentVersion || "—" }) }}
          <span v-if="autoUpdate.latestVersion"> · {{ t("features.autoUpdateLatest", { version: autoUpdate.latestVersion }) }}</span>
        </p>
        <p v-if="autoUpdateError" class="feature-row-error" role="alert" data-test="features-auto-update-error">{{ autoUpdateError }}</p>
        <p v-if="autoUpdateNotice" class="features-notice" data-test="features-auto-update-notice">{{ autoUpdateNotice }}</p>
        <UiButton data-test="features-auto-update-save" :disabled="!autoUpdateSupported || autoUpdateSaving" @click="void saveAutoUpdate()">
          <LoaderCircle v-if="autoUpdateSaving" :size="14" class="spinning" /><Save v-else :size="14" />{{ t("features.autoUpdateSave") }}
        </UiButton>
      </article>

      <article class="feature-card" data-test="features-card-files">
        <header class="feature-card-head">
          <h4>{{ t("features.files") }}</h4>
          <span class="feature-badge" :data-on="features.files.writeEnabled ? 'true' : 'false'">{{ features.files.writeEnabled ? t("features.enabled") : t("features.disabled") }}</span>
        </header>
        <p class="features-readonly">{{ t("features.filesWrite", { value: features.files.writeEnabled ? t("features.enabled") : t("features.disabled") }) }}</p>
      </article>
    </template>

    <section v-if="diagnostics" class="features-diagnostics" data-test="features-diagnostics">
      <h4>{{ t("features.diagnostics") }}</h4>
      <div class="features-diagnostic-grid">
        <article
          v-for="entry in [{ key: 'autoCollab', label: t('features.autoCollab'), value: diagnostics.autoCollab }, { key: 'jev', label: t('features.jev'), value: diagnostics.jev }]"
          :key="entry.key"
          :data-test="`features-diag-${entry.key}`"
          :data-tone="diagnosticTone(entry.value)"
        >
          <div>
            <strong>{{ entry.label }}</strong>
            <span>{{ diagnosticLabel(entry.value) }}</span>
          </div>
          <small>{{ entry.value.detail || `${entry.value.config} · ${entry.value.probe}` }}</small>
        </article>
      </div>
    </section>
  </section>
</template>

<style scoped>
.features-panel { display: grid; gap: 0.75rem; color: var(--fg); }
.features-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 0.75rem; }
.features-head h3 { margin: 0; font-size: 0.875rem; }
.features-head p { margin: 0.25rem 0 0; color: var(--fg-muted); font-size: 0.75rem; line-height: 1.5; }
.features-empty { padding: 1rem 0; color: var(--fg-muted); text-align: center; font-size: 0.8125rem; }
.features-notice { margin: 0; color: var(--fg-muted); font-size: 0.75rem; line-height: 1.5; }
.features-error { margin: 0; color: var(--danger); font-size: 0.75rem; }
.features-restart { display: flex; align-items: flex-start; gap: 0.5rem; padding: 0.625rem 0.75rem; border: 1px solid color-mix(in srgb, var(--warning, var(--accent)) 45%, var(--border)); border-radius: 0.5rem; background: color-mix(in srgb, var(--warning, var(--accent)) 10%, var(--bg)); color: var(--fg); font-size: 0.75rem; line-height: 1.5; }
.feature-card { display: grid; gap: 0.625rem; padding: 0.75rem; border: 1px solid var(--border); border-radius: 0.75rem; background: var(--bg); transition: border-color 160ms ease; }
.feature-card-head { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; }
.feature-card-head h4, .features-diagnostics h4 { margin: 0; color: var(--fg-muted); font-size: 0.6875rem; font-weight: 600; letter-spacing: 0.02em; text-transform: uppercase; }
.feature-badge { border-radius: 999px; background: var(--fill-track); padding: 0.0625rem 0.4375rem; color: var(--fg-muted); font-size: 0.625rem; font-weight: 600; line-height: 1.5; }
.feature-badge[data-on="true"] { background: color-mix(in srgb, var(--success) 14%, transparent); color: color-mix(in srgb, var(--success) 80%, var(--fg)); }
.feature-field { display: flex; flex-direction: column; gap: 0.25rem; color: var(--fg-muted); font-size: 0.6875rem; }
.feature-field input,
.feature-field select,
.features-row input { min-width: 0; min-height: 2.25rem; border: 1px solid var(--border); border-radius: 0.375rem; background: var(--surface); color: var(--fg); padding: 0.375rem 0.5rem; font: inherit; font-size: 0.75rem; outline: none; transition: border-color 120ms ease, box-shadow 120ms ease; }
.feature-field input:focus-visible,
.feature-field select:focus-visible,
.features-row input:focus-visible { border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 14%, transparent); }
.feature-row { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; min-height: 2.75rem; }
.feature-row-copy { display: flex; align-items: center; flex-wrap: wrap; gap: 0.375rem; min-width: 0; }
.feature-row-copy strong { font-size: 0.75rem; font-weight: 600; }
.feature-row-copy small { font-size: 0.6875rem; }
.feature-row-copy small.ready { color: var(--success); }
.feature-row-copy small.unavailable { color: var(--fg-muted); }
.feature-legacy-input { display: none; }
.feature-row-error { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; margin: 0; color: var(--danger); font-size: 0.75rem; line-height: 1.5; }
.feature-row-retry { display: inline-flex; align-items: center; gap: 0.25rem; min-height: 2rem; padding: 0 0.5rem; border: 1px solid color-mix(in srgb, var(--danger) 40%, var(--border)); border-radius: 0.375rem; background: transparent; color: var(--danger); font: inherit; font-size: 0.75rem; cursor: pointer; }
.feature-row-retry:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.features-row { display: grid; gap: 0.5rem; grid-template-columns: minmax(0, 7rem) minmax(0, 1fr); }
.features-row label { display: flex; flex-direction: column; gap: 0.25rem; min-width: 0; color: var(--fg-muted); font-size: 0.6875rem; }
.features-readonly { margin: 0; color: var(--fg-muted); font-size: 0.75rem; }
.features-diagnostics { display: grid; gap: 0.375rem; }
.features-diagnostic-grid { display: grid; gap: 0.5rem; grid-template-columns: repeat(2, minmax(0, 1fr)); }
.features-diagnostic-grid article { min-width: 0; padding: 0.625rem; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--bg); }
.features-diagnostic-grid article[data-tone="ready"] { border-color: color-mix(in srgb, var(--success, var(--accent)) 35%, var(--border)); }
.features-diagnostic-grid article[data-tone="unavailable"] { opacity: 0.75; }
.features-diagnostic-grid article > div { display: flex; align-items: center; justify-content: space-between; gap: 0.375rem; }
.features-diagnostic-grid strong { font-size: 0.75rem; }
.features-diagnostic-grid span { color: var(--fg-muted); font-size: 0.625rem; }
.features-diagnostic-grid small { display: block; margin-top: 0.25rem; overflow: hidden; color: var(--fg-muted); font-size: 0.625rem; line-height: 1.4; text-overflow: ellipsis; }
.spinning { animation: features-spin 900ms linear infinite; }
@keyframes features-spin { to { transform: rotate(360deg); } }
@media (pointer: coarse) {
  .feature-row-retry { min-height: 2.75rem; }
}
@media (max-width: 640px) {
  .features-diagnostic-grid, .features-row { grid-template-columns: minmax(0, 1fr); }
}
@media (prefers-reduced-motion: reduce) {
  .feature-card, .feature-field input, .feature-field select, .features-row input { transition: none; }
  .spinning { animation: none; }
}
</style>
