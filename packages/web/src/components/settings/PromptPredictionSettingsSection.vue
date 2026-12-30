<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useLocaleStore } from "../../stores/locale";
import { useRuntimeStore } from "../../stores/runtime";
import type { ThreadEngine } from "../../thread/store";
import {
  promptPredictionProbeErrorKey,
  promptPredictionSettingsCopy,
  promptPredictionSettingsErrorText,
  type PromptPredictionProbeOutcome,
} from "../../thread/prompt-prediction-copy";
import { resolveThreadLocale } from "../../thread/text";
import UiButton from "../UiButton.vue";

/**
 * PRED-008: the next-message suggestion settings card (Engines group,
 * directly below the auto-review card). Same discipline as
 * `AutoReviewSettingsSection`: the `promptPrediction.direct` read view
 * carries only `hasApiKey` (the key itself is write-only and never
 * rendered), the effective-route line reads only the last saved view,
 * and an epoch guard drops late answers after a machine switch.
 * The probe sends the CURRENT form values, unsaved key included.
 */
const props = defineProps<{ store: ThreadEngine; instanceId?: string }>();
const locale = useLocaleStore();
const runtime = useRuntimeStore();
const threadLocale = computed(() => resolveThreadLocale(locale.locale));
const copy = computed(() => promptPredictionSettingsCopy(threadLocale.value));

type Transport = "openai-chat" | "anthropic";
type Source = "follow" | "direct";

const DIRECT_KEY = "promptPrediction.direct";
const GENERAL_KEY = "promptPrediction.general";
const PROBE_RPC = "plugin.prompt_prediction.probe";

let disposed = false;
let suppressDraftWatch = false;
let epoch = 0;

const instanceId = computed(() => props.instanceId?.trim() || props.store.data.remoteInstances[0]?.instanceId || runtime.config.defaultInstanceId || "local");
const instanceOnline = computed(() => {
  const entry = props.store.data.remoteInstances.find((item) => item.instanceId === instanceId.value);
  return entry ? entry.online !== false : true;
});
const readOnly = computed(() => !instanceOnline.value);

const savedView = ref<{ source: Source; transport: Transport; model: string }>({ source: "follow", transport: "openai-chat", model: "" });
const enabled = ref(true);
const source = ref<Source>("follow");
const transport = ref<Transport>("openai-chat");
const allowLoopbackHttp = ref(false);
const hasApiKey = ref(false);
const baseUrl = ref("");
const model = ref("");
const apiKeyDraft = ref("");
const loading = ref(false);
const probing = ref(false);
const saving = ref(false);
const probeOutcome = ref<"" | PromptPredictionProbeOutcome>("");
const probeErrorText = ref("");
const saveErrorText = ref("");
const saveOk = ref(false);
const fieldErrors = ref<{ baseUrl?: string; apiKey?: string; model?: string }>({});
const restoreConfirmOpen = ref(false);
let savedFallbackToAcp = false;

const routeText = computed(() => {
  const v = savedView.value;
  if (v.source !== "direct") return copy.value.currentFollow;
  const provider = v.transport === "anthropic" ? copy.value.providerAnthropic : copy.value.providerOpenAi;
  return v.model ? `${copy.value.currentDirect}：${provider} · ${v.model}` : copy.value.currentDirect;
});

function validateBaseUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  let parsed: URL;
  try { parsed = new URL(trimmed); } catch { return false; }
  if (parsed.protocol === "https:") return true;
  if (parsed.protocol === "http:" && (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1" || parsed.hostname === "::1")) {
    return allowLoopbackHttp.value;
  }
  return false;
}

function validateForm(collect: boolean): { baseUrl?: string; apiKey?: string; model?: string } {
  const errors: { baseUrl?: string; apiKey?: string; model?: string } = {};
  if (!enabled.value || source.value !== "direct") { if (collect) fieldErrors.value = errors; return errors; }
  if (!validateBaseUrl(baseUrl.value)) errors.baseUrl = promptPredictionSettingsErrorText(threadLocale.value, "invalidBaseUrl");
  if (!model.value.trim()) errors.model = promptPredictionSettingsErrorText(threadLocale.value, "missingModel");
  if (!apiKeyDraft.value.trim() && !hasApiKey.value) errors.apiKey = promptPredictionSettingsErrorText(threadLocale.value, "missingApiKey");
  if (collect) fieldErrors.value = errors;
  return errors;
}

async function load(): Promise<void> {
  const target = instanceId.value;
  if (!target) return;
  const current = ++epoch;
  loading.value = true;
  probeOutcome.value = "";
  probeErrorText.value = "";
  saveErrorText.value = "";
  saveOk.value = false;
  fieldErrors.value = {};
  if (!instanceOnline.value) { loading.value = false; return; }
  try {
    const [generalRaw, directRaw] = await Promise.all([
      props.store.getSetting({ scope: "instance", instanceId: target, key: GENERAL_KEY }),
      props.store.getSetting({ scope: "instance", instanceId: target, key: DIRECT_KEY }),
    ]);
    if (disposed || current !== epoch) return;
    const general = (generalRaw && typeof generalRaw === "object" && !Array.isArray(generalRaw) ? generalRaw : {}) as Record<string, unknown>;
    const direct = (directRaw && typeof directRaw === "object" && !Array.isArray(directRaw) ? directRaw : {}) as Record<string, unknown>;
    enabled.value = general.enabled !== false;
    allowLoopbackHttp.value = general.allowLoopbackHttp === true;
    savedFallbackToAcp = general.fallbackToAcp === true;
    const directEnabled = direct.enabled === true;
    transport.value = direct.transport === "anthropic" ? "anthropic" : "openai-chat";
    baseUrl.value = typeof direct.baseUrl === "string" ? direct.baseUrl : "";
    model.value = typeof direct.model === "string" ? direct.model : "";
    hasApiKey.value = direct.hasApiKey === true;
    apiKeyDraft.value = "";
    source.value = directEnabled ? "direct" : "follow";
    savedView.value = {
      source: source.value,
      transport: transport.value,
      model: model.value,
    };
  } catch {
    if (disposed || current !== epoch) return;
    // Unreadable machine: stay read-only-visible, never guess a config.
  } finally {
    if (!disposed && current === epoch) loading.value = false;
  }
}

async function runProbe(): Promise<void> {
  if (probing.value || readOnly.value) return;
  const errors = validateForm(true);
  if (errors.baseUrl || errors.apiKey || errors.model) return;
  probing.value = true;
  probeOutcome.value = "";
  probeErrorText.value = "";
  const current = epoch;
  try {
    const input: Record<string, unknown> = {
      instanceId: instanceId.value,
      transport: transport.value,
      ...(baseUrl.value.trim() ? { baseUrl: baseUrl.value.trim() } : {}),
      model: model.value.trim(),
      ...(apiKeyDraft.value.trim() ? { apiKey: apiKeyDraft.value } : {}),
      ...(allowLoopbackHttp.value ? { allowLoopbackHttp: true } : {}),
    };
    const result = await props.store.rpc<Record<string, unknown>>(PROBE_RPC, input);
    if (disposed || current !== epoch) return;
    const outcome = typeof result?.outcome === "string" ? result.outcome : "network_error";
    if (outcome === "ok") {
      probeOutcome.value = "ok";
      probeErrorText.value = promptPredictionSettingsErrorText(threadLocale.value, "probeOk");
    } else {
      probeOutcome.value = outcome === "auth_failed" || outcome === "model_unavailable" ? outcome : "network_error";
      probeErrorText.value = promptPredictionSettingsErrorText(threadLocale.value, promptPredictionProbeErrorKey(outcome));
    }
  } catch {
    if (disposed || current !== epoch) return;
    probeOutcome.value = "network_error";
    probeErrorText.value = promptPredictionSettingsErrorText(threadLocale.value, "probeNetworkError");
  } finally {
    if (!disposed && current === epoch) probing.value = false;
  }
}

async function save(): Promise<void> {
  if (saving.value || readOnly.value) return;
  const errors = validateForm(true);
  if (errors.baseUrl || errors.apiKey || errors.model) return;
  saving.value = true;
  saveErrorText.value = "";
  saveOk.value = false;
  const current = epoch;
  try {
    const target = instanceId.value;
    await props.store.updateSetting({
      scope: "instance", instanceId: target, key: GENERAL_KEY,
      value: { enabled: enabled.value, fallbackToAcp: savedFallbackToAcp, allowLoopbackHttp: allowLoopbackHttp.value } as never,
    });
    await props.store.updateSetting({
      scope: "instance", instanceId: target, key: DIRECT_KEY,
      value: {
        enabled: source.value === "direct" && enabled.value,
        transport: transport.value,
        ...(baseUrl.value.trim() ? { baseUrl: baseUrl.value.trim() } : { baseUrl: "" }),
        ...(model.value.trim() ? { model: model.value.trim() } : { model: "" }),
        ...(apiKeyDraft.value.trim() ? { apiKey: apiKeyDraft.value } : {}),
      } as never,
    });
    if (disposed || current !== epoch) return;
    if (apiKeyDraft.value.trim()) hasApiKey.value = true;
    // Clearing the secret box must not trip the draft watcher below,
    // which would instantly erase the just-shown success note.
    suppressDraftWatch = true;
    apiKeyDraft.value = "";
    savedView.value = { source: source.value, transport: transport.value, model: model.value };
    saveOk.value = true;
  } catch {
    if (disposed || current !== epoch) return;
    saveErrorText.value = promptPredictionSettingsErrorText(threadLocale.value, "saveFailed");
  } finally {
    if (!disposed && current === epoch) saving.value = false;
  }
}

function restoreDefaults(): void {
  if (readOnly.value || saving.value) return;
  restoreConfirmOpen.value = true;
}

async function confirmRestoreDefaults(): Promise<void> {
  if (readOnly.value || saving.value || !restoreConfirmOpen.value) return;
  restoreConfirmOpen.value = false;
  saving.value = true;
  saveErrorText.value = "";
  saveOk.value = false;
  const current = epoch;
  try {
    const target = instanceId.value;
    await props.store.updateSetting({ scope: "instance", instanceId: target, key: GENERAL_KEY, value: null as never });
    await props.store.updateSetting({ scope: "instance", instanceId: target, key: DIRECT_KEY, value: null as never });
    if (disposed || current !== epoch) return;
    enabled.value = true;
    source.value = "follow";
    transport.value = "openai-chat";
    allowLoopbackHttp.value = false;
    savedFallbackToAcp = false;
    baseUrl.value = "";
    model.value = "";
    // Clearing the secret box must not trip the draft watcher below,
    // which would instantly erase the just-shown success note.
    suppressDraftWatch = true;
    apiKeyDraft.value = "";
    hasApiKey.value = false;
    probeOutcome.value = "";
    probeErrorText.value = "";
    fieldErrors.value = {};
    savedView.value = { source: "follow", transport: "openai-chat", model: "" };
    saveOk.value = true;
  } catch {
    if (disposed || current !== epoch) return;
    saveErrorText.value = promptPredictionSettingsErrorText(threadLocale.value, "saveFailed");
  } finally {
    if (!disposed && current === epoch) saving.value = false;
  }
}

onMounted(() => { void load(); });
watch(instanceId, (next, previous) => {
  if (disposed || !next || next === previous) return;
  void load();
});
watch([baseUrl, model, apiKeyDraft, transport, enabled, source, allowLoopbackHttp], () => {
  if (suppressDraftWatch || saving.value) return;
  probeOutcome.value = "";
  probeErrorText.value = "";
  saveOk.value = false;
});
onBeforeUnmount(() => { disposed = true; epoch += 1; });

defineExpose({ load, runProbe, save, restoreDefaults });
</script>

<template>
  <section class="settings-card" data-test="prompt-prediction-settings">
    <div class="settings-card-head">
      <div class="min-w-0">
        <h2>{{ copy.title }}</h2>
        <p>{{ copy.subtitle }}</p>
      </div>
    </div>
    <div class="prompt-prediction-body">
      <p v-if="readOnly" class="settings-note" data-test="prompt-prediction-offline" role="note">{{ copy.offline }}</p>
      <div class="prompt-prediction-route" data-test="prompt-prediction-route">{{ routeText }}</div>

      <div class="prompt-prediction-field">
        <label class="prompt-prediction-switch">
          <input type="checkbox" v-model="enabled" data-test="prompt-prediction-enabled" :disabled="readOnly || loading" />
          <span>{{ copy.enable }}</span>
        </label>
        <p class="prompt-prediction-hint">{{ copy.enableHint }}</p>
      </div>

      <div class="prompt-prediction-fields" :class="{ 'is-disabled': !enabled }" :aria-disabled="!enabled">
        <div class="prompt-prediction-field">
          <span class="prompt-prediction-label" id="prompt-prediction-source-label">{{ copy.source }}</span>
          <div class="prompt-prediction-segmented" role="radiogroup" :aria-labelledby="'prompt-prediction-source-label'">
            <button type="button" role="radio" data-test="prompt-prediction-source-follow" :aria-checked="source === 'follow'" :disabled="readOnly || !enabled" @click="source = 'follow'">{{ copy.sourceFollow }}</button>
            <button type="button" role="radio" data-test="prompt-prediction-source-direct" :aria-checked="source === 'direct'" :disabled="readOnly || !enabled" @click="source = 'direct'">{{ copy.sourceDirect }}</button>
          </div>
          <p v-if="source === 'follow'" class="prompt-prediction-hint">{{ copy.sourceFollowHint }}</p>
        </div>

        <template v-if="source === 'direct'">
          <div class="prompt-prediction-field">
            <span class="prompt-prediction-label" id="prompt-prediction-provider-label">{{ copy.provider }}</span>
            <div class="prompt-prediction-segmented" role="radiogroup" :aria-labelledby="'prompt-prediction-provider-label'">
              <button type="button" role="radio" data-test="prompt-prediction-transport-openai" :aria-checked="transport === 'openai-chat'" :disabled="readOnly || !enabled" @click="transport = 'openai-chat'">{{ copy.providerOpenAi }}</button>
              <button type="button" role="radio" data-test="prompt-prediction-transport-anthropic" :aria-checked="transport === 'anthropic'" :disabled="readOnly || !enabled" @click="transport = 'anthropic'">{{ copy.providerAnthropic }}</button>
            </div>
          </div>

          <div class="prompt-prediction-field">
            <label class="prompt-prediction-label" for="prompt-prediction-base-url">{{ copy.baseUrl }}</label>
            <input id="prompt-prediction-base-url" v-model="baseUrl" type="url" inputmode="url" autocomplete="off" spellcheck="false" data-test="prompt-prediction-base-url" :placeholder="transport === 'anthropic' ? 'https://api.anthropic.com' : 'https://api.openai.com/v1'" :disabled="readOnly || !enabled || loading" :aria-invalid="Boolean(fieldErrors.baseUrl)" :aria-describedby="fieldErrors.baseUrl ? 'prompt-prediction-base-url-error' : undefined" />
            <p v-if="fieldErrors.baseUrl" id="prompt-prediction-base-url-error" class="prompt-prediction-field-error" role="alert" data-test="prompt-prediction-base-url-error">{{ fieldErrors.baseUrl }}</p>
          </div>

          <div class="prompt-prediction-field">
            <label class="prompt-prediction-label" for="prompt-prediction-api-key">
              {{ copy.apiKey }}
              <span v-if="hasApiKey" class="prompt-prediction-key-badge" data-test="prompt-prediction-key-configured">{{ copy.apiKeyConfigured }}</span>
            </label>
            <input id="prompt-prediction-api-key" v-model="apiKeyDraft" type="password" autocomplete="off" data-test="prompt-prediction-api-key" :disabled="readOnly || !enabled || loading" :placeholder="hasApiKey ? copy.apiKeyPlaceholderConfigured : '••••••••'" :aria-describedby="fieldErrors.apiKey ? 'prompt-prediction-api-key-error' : undefined" />
            <p v-if="fieldErrors.apiKey" id="prompt-prediction-api-key-error" class="prompt-prediction-field-error" role="alert" data-test="prompt-prediction-api-key-error">{{ fieldErrors.apiKey }}</p>
          </div>

          <div class="prompt-prediction-field">
            <label class="prompt-prediction-label" for="prompt-prediction-model">{{ copy.model }}</label>
            <input id="prompt-prediction-model" v-model="model" type="text" autocomplete="off" spellcheck="false" data-test="prompt-prediction-model" :disabled="readOnly || !enabled || loading" :placeholder="transport === 'anthropic' ? 'claude-haiku-4-5' : 'gpt-4o-mini'" :aria-describedby="fieldErrors.model ? 'prompt-prediction-model-error' : undefined" />
            <p v-if="fieldErrors.model" id="prompt-prediction-model-error" class="prompt-prediction-field-error" role="alert" data-test="prompt-prediction-model-error">{{ fieldErrors.model }}</p>
          </div>

          <div class="prompt-prediction-field">
            <label class="prompt-prediction-switch">
              <input type="checkbox" v-model="allowLoopbackHttp" data-test="prompt-prediction-allow-loopback" :disabled="readOnly || !enabled || loading" />
              <span>{{ copy.allowLoopbackHttp }}</span>
            </label>
          </div>
        </template>
      </div>

      <div v-if="probeErrorText" class="prompt-prediction-probe-result" :class="{ 'is-ok': probeOutcome === 'ok' }" role="status" data-test="prompt-prediction-probe-result">{{ probeErrorText }}</div>
      <p v-if="saveErrorText" class="prompt-prediction-field-error" role="alert" data-test="prompt-prediction-save-error">{{ saveErrorText }}</p>
      <p v-if="saveOk" class="settings-note" data-test="prompt-prediction-saved">{{ copy.saved }}</p>

      <div class="prompt-prediction-actions">
        <UiButton variant="secondary" size="sm" data-test="prompt-prediction-test-connection" :disabled="readOnly || loading || probing || !enabled || source !== 'direct'" @click="runProbe">{{ probing ? copy.testing : copy.testConnection }}</UiButton>
        <UiButton variant="primary" size="sm" data-test="prompt-prediction-save" :disabled="readOnly || loading || saving" @click="save">{{ copy.save }}</UiButton>
        <button type="button" class="prompt-prediction-restore" data-test="prompt-prediction-restore" :disabled="readOnly || loading || saving" @click="restoreDefaults">{{ copy.restoreDefaults }}</button>
      </div>
      <div v-if="restoreConfirmOpen" class="prompt-prediction-restore-confirm" data-test="prompt-prediction-restore-confirm" role="alertdialog" :aria-label="copy.restoreConfirm">
        <span>{{ copy.restoreConfirm }}</span>
        <button type="button" class="prompt-prediction-restore-confirm-yes" data-test="prompt-prediction-restore-confirm-yes" :disabled="saving" @click="confirmRestoreDefaults">{{ copy.restoreConfirmAction }}</button>
        <button type="button" class="prompt-prediction-restore-confirm-no" data-test="prompt-prediction-restore-confirm-no" :disabled="saving" @click="restoreConfirmOpen = false">{{ copy.cancel }}</button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.prompt-prediction-body { border-top: 1px solid var(--hairline); padding: 0.75rem 1rem 1rem; }
.prompt-prediction-body .settings-note { border-top: 0; padding: 0; margin-bottom: 0.5rem; }
.prompt-prediction-route { font-size: 0.8125rem; font-weight: 550; color: var(--fg); }
.prompt-prediction-hint { margin: 0; font-size: 0.75rem; line-height: 1.5; color: var(--fg-muted); }
.prompt-prediction-field { display: flex; flex-direction: column; gap: 0.375rem; margin: 0.5rem 0; }
.prompt-prediction-switch { display: inline-flex; align-items: center; gap: 0.5rem; font-size: 0.8125rem; color: var(--fg); cursor: pointer; }
.prompt-prediction-fields.is-disabled { opacity: 0.55; }
.prompt-prediction-label { font-size: 0.75rem; font-weight: 550; color: var(--fg); }
.prompt-prediction-key-badge { display: inline-flex; margin-left: 0.375rem; border: 1px solid var(--hairline); border-radius: 999px; padding: 0.0625rem 0.5rem; font-size: 0.6875rem; color: var(--fg-muted); }
.prompt-prediction-fields input[type="url"],
.prompt-prediction-fields input[type="password"],
.prompt-prediction-fields input[type="text"] { min-height: 2rem; width: 100%; border: 1px solid var(--hairline); border-radius: 0.5rem; background: rgb(var(--c-raised)); color: var(--fg); padding: 0 0.625rem; font: inherit; font-size: 0.8125rem; }
.prompt-prediction-fields input:focus-visible { border-color: var(--border-focus); outline: none; box-shadow: none; }
.prompt-prediction-segmented { display: inline-flex; align-self: flex-start; border: 1px solid var(--hairline); border-radius: 0.5rem; overflow: hidden; background: var(--seg-track-bg); }
.prompt-prediction-segmented button { min-height: 2rem; padding: 0 0.75rem; font: inherit; font-size: 0.75rem; background: transparent; color: var(--fg-muted); cursor: pointer; }
.prompt-prediction-segmented button[aria-checked="true"] { background: color-mix(in srgb, var(--accent) 12%, var(--surface)); color: var(--fg); font-weight: 550; box-shadow: var(--bevel-pill); }
.prompt-prediction-segmented button:focus-visible { outline: 2px solid var(--focus); outline-offset: -2px; }
.prompt-prediction-field-error { margin: 0; font-size: 0.75rem; color: var(--danger); }
.prompt-prediction-probe-result { font-size: 0.8125rem; margin: 0.5rem 0 0; }
.prompt-prediction-probe-result.is-ok { color: var(--fg); }
.prompt-prediction-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; margin-top: 0.75rem; }
.prompt-prediction-restore { font: inherit; font-size: 0.8125rem; color: var(--fg-muted); background: none; border: 0; text-decoration: underline; text-underline-offset: 0.1875rem; cursor: pointer; padding: 0.25rem 0.5rem; }
.prompt-prediction-restore:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
.prompt-prediction-restore-confirm { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; margin-top: 0.5rem; font-size: 0.8125rem; color: var(--fg); }
.prompt-prediction-restore-confirm-yes,
.prompt-prediction-restore-confirm-no { min-height: 1.75rem; border-radius: 0.375rem; padding: 0 0.625rem; font: inherit; font-size: 0.75rem; cursor: pointer; }
.prompt-prediction-restore-confirm-yes { border: 1px solid var(--danger); background: transparent; color: var(--danger); }
.prompt-prediction-restore-confirm-no { border: 1px solid var(--hairline); background: rgb(var(--c-raised)); color: var(--fg); }
.prompt-prediction-restore-confirm-yes:focus-visible,
.prompt-prediction-restore-confirm-no:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
@media (pointer: coarse) {
  .prompt-prediction-fields input[type="url"],
  .prompt-prediction-fields input[type="password"],
  .prompt-prediction-fields input[type="text"],
  .prompt-prediction-segmented button { min-height: 2.75rem; }
}
</style>
