<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useLocaleStore } from "../../stores/locale";
import { useRuntimeStore } from "../../stores/runtime";
import type { ThreadEngine } from "../../thread/store";
import {
  autoReviewSettingsCopy,
  autoReviewSettingsErrorText,
  type AutoReviewUnavailableReason,
} from "../../thread/auto-review-copy";
import { resolveThreadLocale } from "../../thread/text";
import UiButton from "../UiButton.vue";

/**
 * AUTO-017 §5: the Auto-review settings card (Engines group, below the
 * engine status card). All RPC traffic goes through `settings.get`/
 * `settings.update` on the reserved `autoReview.direct` key plus the
 * `plugin.auto_review.probe` RPC. The stored value's apiKey is
 * write-only: the read prefix carries only `hasApiKey`, so the saved key
 * is physically absent from every response this card ever renders
 * (S-1–S-3 sentinel discipline).
 */
const props = defineProps<{ store: ThreadEngine; instanceId?: string }>();
const locale = useLocaleStore();
const runtime = useRuntimeStore();
const threadLocale = computed(() => resolveThreadLocale(locale.locale));
const copy = computed(() => autoReviewSettingsCopy(threadLocale.value));

type Transport = "openai-chat" | "anthropic";
interface DirectView {
  enabled: boolean;
  transport: Transport;
  baseUrl?: string;
  model?: string;
  hasApiKey: boolean;
}
interface Staged {
  baseUrl: string;
  model: string;
}

const SETTINGS_KEY = "autoReview.direct";
const PROBE_RPC = "plugin.auto_review.probe";

let disposed = false;
let epoch = 0;
// Per-machine staging (S-7): switching machines discards unsaved form
// state and re-reads that machine's saved view; an epoch guard drops any
// late response from the previous machine so no residue can flash.
const stagedByInstance = ref<Record<string, Staged>>({});

const instanceId = computed(() => props.instanceId?.trim() || props.store.data.remoteInstances[0]?.instanceId || runtime.config.defaultInstanceId || "local");
const instanceOnline = computed(() => {
  const entry = props.store.data.remoteInstances.find((item) => item.instanceId === instanceId.value);
  return entry ? entry.online !== false : true;
});
const readOnly = computed(() => !instanceOnline.value);

/** AUTO-021 S-2: the LAST SAVED view (load/save/restore only). The
 *  effective-route line reads ONLY this — unsaved draft edits must never
 *  fake an effective-route change before persistence lands. */
const savedView = ref<DirectView>({ enabled: false, transport: "openai-chat", hasApiKey: false });
const enabled = ref(false);
const transport = ref<Transport>("openai-chat");
const hasApiKey = ref(false);
const baseUrl = ref("");
const model = ref("");
const apiKeyDraft = ref("");
const loading = ref(false);
const loaded = ref(false);
const probing = ref(false);
const saving = ref(false);
const probeOutcome = ref<"" | "ok" | "auth_failed" | "network_error" | "model_unavailable">("");
const probeErrorText = ref("");
const saveErrorText = ref("");
const saveOk = ref(false);
const restored = ref(false);
const fieldErrors = ref<{ baseUrl?: string; apiKey?: string; model?: string }>({});
/** §5.4: restore-defaults is an in-card one-line confirm, not a modal. */
const restoreConfirmOpen = ref(false);
/** AUTO-021 S-2: saved-route validation (mirrors validateForm rules but
 *  reads savedView only, never the draft refs). */
function savedRouteInvalid(): boolean {
  const v = savedView.value;
  if (!v.enabled) return false;
  if (v.baseUrl && !validateBaseUrl(v.baseUrl)) return true;
  if (!v.model?.trim()) return true;
  if (!v.hasApiKey) return true;
  return false;
}
const routeDirectText = computed(() => {
  const v = savedView.value;
  const provider = v.transport === "anthropic" ? copy.value.providerAnthropic : copy.value.providerOpenAi;
  const m = v.model?.trim();
  return m ? `${copy.value.currentDirect}：${provider} · ${m}` : copy.value.currentDirect;
});

const effectiveRoute = computed<"direct" | "local-agent" | "unavailable">(() => {
  if (!savedView.value.enabled) return "local-agent";
  return savedRouteInvalid() ? "unavailable" : "direct";
});

/** AUTO-021 S-2: local ACP agent name from the same source EngineSettingsSection
 *  uses (remoteAgentsFor) — zero new RPCs. Prefers a configured+available
 *  agent; falls back to the first configured, then the first listed. */
const localAgentName = computed(() => {
  const agents = props.store.remoteAgentsFor(instanceId.value) ?? [];
  if (!agents.length) return null;
  const usable = (a: (typeof agents)[number]) => a.configured !== false;
  const preferred = agents.find((a) => usable(a) && (a.installed === "builtin" || a.installed === "yes"))
    ?? agents.find(usable)
    ?? agents[0];
  return preferred?.name?.trim() || null;
});
const routeLocalAgentText = computed(() => {
  const name = localAgentName.value;
  if (!name) return copy.value.currentLocalAgent;
  return threadLocale.value === "zh"
    ? `${copy.value.currentLocalAgent}（${name}）`
    : `${copy.value.currentLocalAgent} (${name})`;
});

function savedApiKeyPresent(): boolean {
  return hasApiKey.value;
}

function validateBaseUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol === "https:") return true;
  if (parsed.protocol === "http:" && (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")) return true;
  return false;
}

function validateForm(collect: boolean): { baseUrl?: string; apiKey?: string; model?: string } {
  const errors: { baseUrl?: string; apiKey?: string; model?: string } = {};
  if (!enabled.value) return errors;
  if (!validateBaseUrl(baseUrl.value)) {
    errors.baseUrl = autoReviewSettingsErrorText(threadLocale.value, "invalidBaseUrl");
  }
  if (!model.value.trim()) {
    errors.model = autoReviewSettingsErrorText(threadLocale.value, "missingModel");
  }
  if (!apiKeyDraft.value.trim() && !savedApiKeyPresent()) {
    errors.apiKey = autoReviewSettingsErrorText(threadLocale.value, "missingApiKey");
  }
  if (collect) fieldErrors.value = errors;
  return errors;
}

function currentStaged(): Staged {
  return { baseUrl: baseUrl.value, model: model.value };
}

async function load(): Promise<void> {
  const target = instanceId.value;
  if (!target) return;
  const current = ++epoch;
  loading.value = true;
  loaded.value = false;
  probeOutcome.value = "";
  probeErrorText.value = "";
  saveErrorText.value = "";
  saveOk.value = false;
  restored.value = false;
  fieldErrors.value = {};
  if (!instanceOnline.value) {
    loading.value = false;
    return;
  }
  try {
    const value = await props.store.getSetting({ scope: "instance", instanceId: target, key: SETTINGS_KEY });
    if (disposed || current !== epoch) return;
    const view = (value && typeof value === "object" && !Array.isArray(value) ? value : {}) as Partial<DirectView>;
    // AUTO-021 S-2: persist the loaded view as the saved truth.
    savedView.value = {
      enabled: view.enabled === true,
      transport: view.transport === "anthropic" ? "anthropic" : "openai-chat",
      ...(typeof view.baseUrl === "string" && view.baseUrl ? { baseUrl: view.baseUrl } : {}),
      ...(typeof view.model === "string" && view.model ? { model: view.model } : {}),
      hasApiKey: view.hasApiKey === true,
    };
    enabled.value = view.enabled === true;
    transport.value = view.transport === "anthropic" ? "anthropic" : "openai-chat";
    baseUrl.value = typeof view.baseUrl === "string" ? view.baseUrl : "";
    model.value = typeof view.model === "string" ? view.model : "";
    hasApiKey.value = view.hasApiKey === true;
    apiKeyDraft.value = "";
    stagedByInstance.value = {
      ...stagedByInstance.value,
      [target]: { baseUrl: baseUrl.value, model: model.value },
    };
    loaded.value = true;
    // AUTO-021 S-2 fallback: seed the local agent directory (same source
    // EngineSettingsSection reads) so the route line can name the agent.
    // Fire-and-forget with epoch guard — failures leave the generic copy.
    if (!props.store.remoteAgentsFor(target).length) {
      void props.store.loadRemoteAgents(target).catch(() => undefined);
    }
  } catch {
    if (disposed || current !== epoch) return;
    // Unreadable machine: keep the card read-only-visible, never guess a
    // config (S-7: offline/unknown shows the offline hint path).
    loaded.value = false;
  } finally {
    if (!disposed && current === epoch) loading.value = false;
  }
}

function onTransportChange(next: Transport): void {
  if (readOnly.value || transport.value === next) return;
  // §5.2: per-type staged URL/Model survives a switch; the Key box clears.
  stagedByInstance.value = {
    ...stagedByInstance.value,
    [`${instanceId.value}:${transport.value}`]: currentStaged(),
  };
  transport.value = next;
  const staged = stagedByInstance.value[`${instanceId.value}:${next}`];
  baseUrl.value = staged?.baseUrl ?? "";
  model.value = staged?.model ?? "";
  apiKeyDraft.value = "";
  probeOutcome.value = "";
  probeErrorText.value = "";
  fieldErrors.value = {};
}

function probeErrorKey(outcome: string): "probeAuthFailed" | "probeNetworkError" | "probeModelUnavailable" {
  if (outcome === "auth_failed") return "probeAuthFailed";
  if (outcome === "model_unavailable") return "probeModelUnavailable";
  return "probeNetworkError";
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
    // §5.3: seen-is-tested — the probe sends the CURRENT form values,
    // including an unsaved key typed in the box (never persisted here).
    const input: Record<string, unknown> = {
      instanceId: instanceId.value,
      transport: transport.value,
      ...(baseUrl.value.trim() ? { baseUrl: baseUrl.value.trim() } : {}),
      model: model.value.trim(),
      ...(apiKeyDraft.value.trim() ? { apiKey: apiKeyDraft.value } : {}),
    };
    const result = await props.store.rpc<Record<string, unknown>>(PROBE_RPC, input);
    if (disposed || current !== epoch) return;
    const outcome = typeof result?.outcome === "string" ? result.outcome : "network_error";
    if (outcome === "ok") {
      probeOutcome.value = "ok";
      probeErrorText.value = autoReviewSettingsErrorText(threadLocale.value, "probeOk");
    } else {
      probeOutcome.value = outcome === "auth_failed" || outcome === "model_unavailable" ? outcome : "network_error";
      probeErrorText.value = autoReviewSettingsErrorText(threadLocale.value, probeErrorKey(outcome));
    }
  } catch {
    if (disposed || current !== epoch) return;
    probeOutcome.value = "network_error";
    probeErrorText.value = autoReviewSettingsErrorText(threadLocale.value, "probeNetworkError");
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
    const value: Record<string, unknown> = {
      enabled: enabled.value,
      transport: transport.value,
      ...(baseUrl.value.trim() ? { baseUrl: baseUrl.value.trim() } : { baseUrl: "" }),
      ...(model.value.trim() ? { model: model.value.trim() } : { model: "" }),
      ...(apiKeyDraft.value.trim() ? { apiKey: apiKeyDraft.value } : {}),
    };
    await props.store.updateSetting({ scope: "instance", instanceId: instanceId.value, key: SETTINGS_KEY, value: value as never });
    if (disposed || current !== epoch) return;
    if (apiKeyDraft.value.trim()) hasApiKey.value = true;
    apiKeyDraft.value = "";
    // AUTO-021 S-2: only a successful save advances the effective route.
    savedView.value = {
      enabled: enabled.value,
      transport: transport.value,
      ...(baseUrl.value.trim() ? { baseUrl: baseUrl.value.trim() } : {}),
      ...(model.value.trim() ? { model: model.value.trim() } : {}),
      hasApiKey: hasApiKey.value,
    };
    saveOk.value = true;
  } catch {
    if (disposed || current !== epoch) return;
    saveErrorText.value = autoReviewSettingsErrorText(threadLocale.value, "saveFailed");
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
    await props.store.updateSetting({ scope: "instance", instanceId: instanceId.value, key: SETTINGS_KEY, value: null as never });
    if (disposed || current !== epoch) return;
    // AUTO-021 S-2: restore-defaults is a save — advance saved truth too.
    savedView.value = { enabled: false, transport: "openai-chat", hasApiKey: false };
    enabled.value = false;
    transport.value = "openai-chat";
    baseUrl.value = "";
    model.value = "";
    apiKeyDraft.value = "";
    hasApiKey.value = false;
    probeOutcome.value = "";
    probeErrorText.value = "";
    fieldErrors.value = {};
    restored.value = true;
  } catch {
    if (disposed || current !== epoch) return;
    saveErrorText.value = autoReviewSettingsErrorText(threadLocale.value, "saveFailed");
  } finally {
    if (!disposed && current === epoch) saving.value = false;
  }
}

onMounted(() => { void load(); });
watch(instanceId, (next, previous) => {
  if (disposed || !next || next === previous) return;
  void load();
});
watch([baseUrl, model, apiKeyDraft, transport, enabled], () => {
  probeOutcome.value = "";
  probeErrorText.value = "";
  saveOk.value = false;
});
onBeforeUnmount(() => { disposed = true; epoch += 1; });

defineExpose({ load, runProbe, save, restoreDefaults, effectiveRoute });
</script>

<template>
  <section class="settings-card" data-test="auto-review-settings">
    <div class="settings-card-head">
      <div class="min-w-0">
        <h2>{{ copy.title }}</h2>
        <p>{{ copy.subtitle }}</p>
      </div>
    </div>

    <div class="auto-review-body">
    <p v-if="readOnly" class="settings-note" data-test="auto-review-offline" role="note">{{ copy.offline }}</p>

    <div class="auto-review-route" data-test="auto-review-route">
      <span v-if="effectiveRoute === 'direct'" class="auto-review-route-direct" data-test="auto-review-route-direct">{{ routeDirectText }}</span>
      <span v-else-if="effectiveRoute === 'local-agent'" data-test="auto-review-route-local">{{ routeLocalAgentText }}</span>
      <span v-else class="auto-review-route-unavailable" data-test="auto-review-route-unavailable">{{ copy.currentUnavailable }}</span>
    </div>
    <p v-if="effectiveRoute === 'unavailable'" class="auto-review-hint">{{ copy.unavailableHint }}</p>

    <div class="auto-review-field">
      <label class="auto-review-switch">
        <input
          type="checkbox"
          v-model="enabled"
          data-test="auto-review-enabled"
          :disabled="readOnly || loading"
        />
        <span>{{ copy.useDirect }}</span>
      </label>
      <p class="auto-review-hint">{{ copy.useDirectHint }}</p>
    </div>

    <div class="auto-review-fields" :class="{ 'is-disabled': !enabled }" :aria-disabled="!enabled">
      <div class="auto-review-field">
        <span class="auto-review-label" id="auto-review-provider-label">{{ copy.provider }}</span>
        <div class="auto-review-segmented" role="radiogroup" :aria-labelledby="'auto-review-provider-label'">
          <button
            type="button"
            role="radio"
            data-test="auto-review-transport-openai"
            :aria-checked="transport === 'openai-chat'"
            :disabled="readOnly || !enabled"
            @click="onTransportChange('openai-chat')"
          >{{ copy.providerOpenAi }}</button>
          <button
            type="button"
            role="radio"
            data-test="auto-review-transport-anthropic"
            :aria-checked="transport === 'anthropic'"
            :disabled="readOnly || !enabled"
            @click="onTransportChange('anthropic')"
          >{{ copy.providerAnthropic }}</button>
        </div>
      </div>

      <div class="auto-review-field">
        <label class="auto-review-label" for="auto-review-base-url">{{ copy.baseUrl }}</label>
        <input
          id="auto-review-base-url"
          v-model="baseUrl"
          type="url"
          inputmode="url"
          autocomplete="off"
          spellcheck="false"
          data-test="auto-review-base-url"
          :placeholder="transport === 'anthropic' ? 'https://api.anthropic.com' : 'https://api.openai.com/v1'"
          :disabled="readOnly || !enabled || loading"
          :aria-invalid="Boolean(fieldErrors.baseUrl)"
          :aria-describedby="fieldErrors.baseUrl ? 'auto-review-base-url-error' : undefined"
        />
        <p v-if="fieldErrors.baseUrl" id="auto-review-base-url-error" class="auto-review-field-error" role="alert" data-test="auto-review-base-url-error">{{ fieldErrors.baseUrl }}</p>
      </div>

      <div class="auto-review-field">
        <label class="auto-review-label" for="auto-review-api-key">
          {{ copy.apiKey }}
          <span v-if="hasApiKey" class="auto-review-key-badge" data-test="auto-review-key-configured">{{ copy.apiKeyConfigured }}</span>
        </label>
        <input
          id="auto-review-api-key"
          v-model="apiKeyDraft"
          type="password"
          autocomplete="off"
          data-test="auto-review-api-key"
          :disabled="readOnly || !enabled || loading"
          :placeholder="hasApiKey ? copy.apiKeyPlaceholderConfigured : '••••••••'"
          :aria-describedby="fieldErrors.apiKey ? 'auto-review-api-key-error' : undefined"
        />
        <p v-if="fieldErrors.apiKey" id="auto-review-api-key-error" class="auto-review-field-error" role="alert" data-test="auto-review-api-key-error">{{ fieldErrors.apiKey }}</p>
      </div>

      <div class="auto-review-field">
        <label class="auto-review-label" for="auto-review-model">{{ copy.model }}</label>
        <input
          id="auto-review-model"
          v-model="model"
          type="text"
          autocomplete="off"
          spellcheck="false"
          data-test="auto-review-model"
          :disabled="readOnly || !enabled || loading"
          :placeholder="transport === 'anthropic' ? 'claude-haiku-4-5' : 'gpt-4o-mini'"
          :aria-describedby="fieldErrors.model ? 'auto-review-model-error' : 'auto-review-model-hint'"
        />
        <p v-if="fieldErrors.model" id="auto-review-model-error" class="auto-review-field-error" role="alert" data-test="auto-review-model-error">{{ fieldErrors.model }}</p>
        <p v-else id="auto-review-model-hint" class="auto-review-hint">{{ transport === 'anthropic' ? copy.modelHintAnthropic : copy.modelHintOpenAi }}</p>
      </div>
    </div>

    <div v-if="probeErrorText" class="auto-review-probe-result" :class="{ 'is-ok': probeOutcome === 'ok' }" role="status" data-test="auto-review-probe-result">
      {{ probeErrorText }}
    </div>
    <p v-if="saveErrorText" class="auto-review-field-error" role="alert" data-test="auto-review-save-error">{{ saveErrorText }}</p>
    <p v-if="saveOk" class="settings-note" data-test="auto-review-saved">{{ copy.saved }}</p>
    <p v-if="restored" class="settings-note" data-test="auto-review-restored">{{ copy.currentLocalAgent }}</p>

    <div class="auto-review-actions">
      <UiButton variant="secondary" size="sm" data-test="auto-review-test-connection" :disabled="readOnly || loading || probing || !enabled" @click="runProbe">{{ probing ? copy.testing : copy.testConnection }}</UiButton>
      <UiButton variant="primary" size="sm" data-test="auto-review-save" :disabled="readOnly || loading || saving" @click="save">{{ copy.save }}</UiButton>
      <button type="button" class="auto-review-restore" data-test="auto-review-restore" :disabled="readOnly || loading || saving" @click="restoreDefaults">{{ copy.restoreDefaults }}</button>
    </div>
    <div v-if="restoreConfirmOpen" class="auto-review-restore-confirm" data-test="auto-review-restore-confirm" role="alertdialog" :aria-label="copy.restoreConfirm">
      <span>{{ copy.restoreConfirm }}</span>
      <button type="button" class="auto-review-restore-confirm-yes" data-test="auto-review-restore-confirm-yes" :disabled="saving" @click="confirmRestoreDefaults">{{ copy.restoreConfirmAction }}</button>
      <button type="button" class="auto-review-restore-confirm-no" data-test="auto-review-restore-confirm-no" :disabled="saving" @click="restoreConfirmOpen = false">{{ copy.cancel }}</button>
    </div>
    </div>
  </section>
</template>

<style scoped>
/* UI-004: the card itself carries no padding (only the head does), so the
   whole body below the head gets one shared inset matching
   .settings-card-head/.settings-row instead of hugging the card edges. */
.auto-review-body { border-top: 1px solid var(--hairline); padding: 0.75rem 1rem 1rem; }
.auto-review-body .settings-note { border-top: 0; padding: 0; margin-bottom: 0.5rem; }
.auto-review-route { font-size: 0.8125rem; font-weight: 550; color: var(--fg); }
.auto-review-route-direct { color: var(--fg); }
.auto-review-route-unavailable { color: var(--warning); }
.auto-review-hint { margin: 0; font-size: 0.75rem; line-height: 1.5; color: var(--fg-muted); }
.auto-review-field { display: flex; flex-direction: column; gap: 0.375rem; margin: 0.5rem 0; }
.auto-review-switch { display: inline-flex; align-items: center; gap: 0.5rem; font-size: 0.8125rem; color: var(--fg); cursor: pointer; }
.auto-review-fields.is-disabled { opacity: 0.55; }
.auto-review-label { font-size: 0.75rem; font-weight: 550; color: var(--fg); }
.auto-review-key-badge {
  display: inline-flex;
  margin-left: 0.375rem;
  border: 1px solid var(--hairline);
  border-radius: 999px;
  padding: 0.0625rem 0.5rem;
  font-size: 0.6875rem;
  color: var(--fg-muted);
}
.auto-review-fields input[type="url"],
.auto-review-fields input[type="password"],
.auto-review-fields input[type="text"] {
  min-height: 2rem;
  width: 100%;
  border: 1px solid var(--hairline);
  border-radius: 0.5rem;
  background: rgb(var(--c-raised));
  color: var(--fg);
  padding: 0 0.625rem;
  font: inherit;
  font-size: 0.8125rem;
}
.auto-review-fields input:focus-visible { border-color: var(--border-focus); outline: none; box-shadow: none; }
.auto-review-segmented { display: inline-flex; align-self: flex-start; border: 1px solid var(--hairline); border-radius: 0.5rem; overflow: hidden; background: var(--seg-track-bg); }
.auto-review-segmented button {
  min-height: 2rem;
  padding: 0 0.75rem;
  font: inherit;
  font-size: 0.75rem;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}
.auto-review-segmented button[aria-checked="true"] {
  background: color-mix(in srgb, var(--accent) 12%, var(--surface));
  color: var(--fg);
  font-weight: 550;
  box-shadow: var(--bevel-pill);
}
.auto-review-segmented button:focus-visible { outline: 2px solid var(--focus); outline-offset: -2px; }
.auto-review-field-error { margin: 0; font-size: 0.75rem; color: var(--danger); }
.auto-review-probe-result { font-size: 0.8125rem; margin: 0.5rem 0 0; }
.auto-review-probe-result.is-ok { color: var(--fg); }
.auto-review-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; margin-top: 0.75rem; }
.auto-review-restore {
  font: inherit;
  font-size: 0.8125rem;
  color: var(--fg-muted);
  background: none;
  border: 0;
  text-decoration: underline;
  text-underline-offset: 0.1875rem;
  cursor: pointer;
  padding: 0.25rem 0.5rem;
}
.auto-review-restore:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
.auto-review-restore-confirm {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  margin-top: 0.5rem;
  font-size: 0.8125rem;
  color: var(--fg);
}
.auto-review-restore-confirm-yes,
.auto-review-restore-confirm-no {
  min-height: 1.75rem;
  border-radius: 0.375rem;
  padding: 0 0.625rem;
  font: inherit;
  font-size: 0.75rem;
  cursor: pointer;
}
.auto-review-restore-confirm-yes { border: 1px solid var(--danger); background: transparent; color: var(--danger); }
.auto-review-restore-confirm-no { border: 1px solid var(--hairline); background: rgb(var(--c-raised)); color: var(--fg); }
.auto-review-restore-confirm-yes:focus-visible,
.auto-review-restore-confirm-no:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
@media (pointer: coarse) {
  .auto-review-fields input[type="url"],
  .auto-review-fields input[type="password"],
  .auto-review-fields input[type="text"],
  .auto-review-segmented button { min-height: 2.75rem; }
}
</style>
