<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { AlertTriangle, Save } from "lucide-vue-next";
import {
  adminFeatures,
  updateAdminFeatures,
  type AdminFeaturesResult,
  type FeatureDiagnostic,
  type FeatureSnapshot,
} from "../lib/terminal-admin-api";
import PluginSlot from "../thread/PluginSlot.vue";
import type { ThreadEngine } from "../thread/store";
import UiButton from "./UiButton.vue";

const props = withDefaults(defineProps<{
  store: ThreadEngine;
  instanceId: string;
  locale?: string;
}>(), { locale: "en" });

const { t } = useI18n();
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
let epoch = 0;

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

async function load(): Promise<void> {
  const current = ++epoch;
  const account = props.store.accountEpoch();
  loading.value = true;
  error.value = "";
  notice.value = "";
  unavailable.value = false;
  try {
    const response = await adminFeatures(props.store, { instanceId: props.instanceId });
    if (current !== epoch || account !== props.store.accountEpoch()) return;
    if (response.ok) {
      features.value = response.data.features;
      diagnostics.value = response.data.diagnostics;
      restartRequired.value = response.data.restartRequired === true;
      syncDraft(response.data.features);
    } else if (response.unavailable) {
      unavailable.value = true;
      features.value = null;
      diagnostics.value = null;
    } else {
      throw new Error(response.message);
    }
  } catch (cause) {
    if (current !== epoch) return;
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (current === epoch) loading.value = false;
  }
}

async function save(): Promise<void> {
  if (saving.value || !features.value) return;
  const current = epoch;
  const account = props.store.accountEpoch();
  saving.value = true;
  error.value = "";
  notice.value = "";
  try {
    const response = await updateAdminFeatures(props.store, {
      instanceId: props.instanceId,
      features: {
        permissionMode: permissionMode.value,
        remote: {
          enabled: remoteEnabled.value,
          allowedAgents: allowedAgents.value.split(/[\n,]/).map((entry) => entry.trim()).filter(Boolean),
        },
        desktop: { enabled: desktopEnabled.value },
        terminal: {
          enabled: terminalEnabled.value,
          idleTimeoutSeconds: Math.max(0, Math.round(idleTimeoutSeconds.value || 0)),
          shell: shell.value.trim(),
        },
      },
    });
    if (current !== epoch || account !== props.store.accountEpoch()) return;
    if (!response.ok) throw new Error(response.message);
    features.value = response.data.features;
    diagnostics.value = response.data.diagnostics;
    restartRequired.value = response.data.restartRequired === true;
    syncDraft(response.data.features);
    notice.value = t("features.saved");
  } catch (cause) {
    if (current !== epoch || account !== props.store.accountEpoch()) return;
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (current === epoch) saving.value = false;
  }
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

watch(() => props.instanceId, () => void load());
onMounted(() => void load());
</script>

<template>
  <section class="features-panel" data-test="instance-features-panel">
    <PluginSlot name="admin.features" :context-key="slotKey" :context="{ instanceId, features, diagnostics, restartRequired }" />

    <div class="features-head">
      <div>
        <h3>{{ t("features.title") }}</h3>
        <p>{{ t("features.hint") }}</p>
      </div>
      <UiButton data-test="features-save" :disabled="saving || !features" @click="void save()">
        <Save :size="14" />{{ saving ? t("common.saving") : t("common.save") }}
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
      <fieldset class="features-group">
        <legend>{{ t("features.permissions") }}</legend>
        <label>
          <span>{{ t("features.permissionMode") }}</span>
          <select v-model="permissionMode" data-test="features-permission-mode">
            <option value="approve-all">approve-all</option>
            <option value="approve-reads">approve-reads</option>
            <option value="deny-all">deny-all</option>
          </select>
        </label>
        <label class="features-check">
          <input v-model="remoteEnabled" data-test="features-remote-enabled" type="checkbox" />
          <span>{{ t("features.remoteEnabled") }}</span>
        </label>
        <label>
          <span>{{ t("features.allowedAgents") }}</span>
          <input
            v-model="allowedAgents"
            data-test="features-allowed-agents"
            :disabled="!remoteEnabled"
            :placeholder="t('features.allowedAgentsHint')"
          />
        </label>
      </fieldset>

      <fieldset class="features-group">
        <legend>{{ t("features.desktop") }}</legend>
        <label class="features-check">
          <input
            v-model="desktopEnabled"
            data-test="features-desktop-enabled"
            type="checkbox"
          />
          <span>{{ t("features.desktopEnabled") }}</span>
          <small :class="features.desktop.available ? 'ready' : 'unavailable'">
            {{ features.desktop.available ? t("features.available") : t("features.unavailable") }}
          </small>
        </label>
      </fieldset>

      <fieldset class="features-group">
        <legend>{{ t("features.terminal") }}</legend>
        <label class="features-check">
          <input v-model="terminalEnabled" data-test="features-terminal-enabled" type="checkbox" />
          <span>{{ t("features.terminalEnabled") }}</span>
        </label>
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
      </fieldset>

      <fieldset class="features-group">
        <legend>{{ t("features.files") }}</legend>
        <p class="features-readonly">{{ t("features.filesWrite", { value: features.files.writeEnabled ? t("features.enabled") : t("features.disabled") }) }}</p>
      </fieldset>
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
.features-panel { color: var(--fg); }
.features-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 0.75rem; }
.features-head h3 { margin: 0; font-size: 0.875rem; }
.features-head p { margin: 0.25rem 0 0; color: var(--fg-muted); font-size: 0.75rem; line-height: 1.5; }
.features-empty { padding: 1rem 0; color: var(--fg-muted); text-align: center; font-size: 0.8125rem; }
.features-notice { margin: 0.5rem 0 0; color: var(--fg-muted); font-size: 0.75rem; line-height: 1.5; }
.features-error { margin: 0.5rem 0 0; color: var(--danger); font-size: 0.75rem; }
.features-restart { display: flex; align-items: flex-start; gap: 0.5rem; margin-top: 0.75rem; padding: 0.625rem 0.75rem; border: 1px solid color-mix(in srgb, var(--warning, var(--accent)) 45%, var(--border)); border-radius: 0.5rem; background: color-mix(in srgb, var(--warning, var(--accent)) 10%, var(--bg)); color: var(--fg); font-size: 0.75rem; line-height: 1.5; }
.features-group { display: grid; gap: 0.5rem; margin: 0.75rem 0 0; padding: 0.75rem; border: 1px solid var(--border); border-radius: 0.625rem; }
.features-group legend { padding: 0 0.25rem; color: var(--fg-muted); font-size: 0.6875rem; }
.features-group label { display: flex; flex-direction: column; gap: 0.25rem; color: var(--fg-muted); font-size: 0.6875rem; }
.features-group input,
.features-group select { min-width: 0; border: 1px solid var(--border); border-radius: 0.375rem; background: var(--bg); color: var(--fg); padding: 0.375rem 0.5rem; font: inherit; font-size: 0.75rem; }
.features-check { flex-direction: row !important; align-items: center; gap: 0.5rem !important; color: var(--fg) !important; font-size: 0.75rem !important; }
.features-check input { width: 1rem; height: 1rem; padding: 0; accent-color: var(--accent); }
.features-check small { margin-left: auto; font-size: 0.6875rem; }
.features-check small.ready { color: var(--success, var(--accent)); }
.features-check small.unavailable { color: var(--fg-muted); }
.features-row { display: grid; gap: 0.5rem; grid-template-columns: minmax(0, 7rem) minmax(0, 1fr); }
.features-readonly { margin: 0; color: var(--fg-muted); font-size: 0.75rem; }
.features-diagnostics { margin-top: 0.75rem; }
.features-diagnostics h4 { margin: 0 0 0.375rem; color: var(--fg-muted); font-size: 0.6875rem; font-weight: 500; }
.features-diagnostic-grid { display: grid; gap: 0.5rem; grid-template-columns: repeat(2, minmax(0, 1fr)); }
.features-diagnostic-grid article { min-width: 0; padding: 0.625rem; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--bg); }
.features-diagnostic-grid article[data-tone="ready"] { border-color: color-mix(in srgb, var(--success, var(--accent)) 35%, var(--border)); }
.features-diagnostic-grid article[data-tone="unavailable"] { opacity: 0.75; }
.features-diagnostic-grid article > div { display: flex; align-items: center; justify-content: space-between; gap: 0.375rem; }
.features-diagnostic-grid strong { font-size: 0.75rem; }
.features-diagnostic-grid span { color: var(--fg-muted); font-size: 0.625rem; }
.features-diagnostic-grid small { display: block; margin-top: 0.25rem; overflow: hidden; color: var(--fg-muted); font-size: 0.625rem; line-height: 1.4; text-overflow: ellipsis; }
@media (max-width: 640px) {
  .features-diagnostic-grid, .features-row { grid-template-columns: minmax(0, 1fr); }
}
</style>
