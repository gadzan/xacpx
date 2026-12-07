<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Pencil, Plus, Save, Trash2, X } from "lucide-vue-next";
import {
  adminAgents,
  removeAdminAgent,
  upsertAdminAgent,
  type AdminAgent,
  type AdminAgentTemplate,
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
  loading.value = true;
  error.value = "";
  notice.value = "";
  try {
    const response = await adminAgents(props.store, { instanceId: props.instanceId });
    if (current !== epoch || account !== props.store.accountEpoch()) return;
    if (response.ok) {
      readOnly.value = false;
      agents.value = response.data.agents;
      templates.value = response.data.templates.length ? response.data.templates : response.data.catalog;
    } else if (response.unavailable) {
      readOnly.value = true;
      templates.value = [];
      agents.value = props.store.remoteAgentsFor(props.instanceId).map((agent) => ({
        name: agent.name,
        driver: agent.driver ?? agent.name,
      }));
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

async function createFromTemplate(template: AdminAgentTemplate): Promise<void> {
  if (busy.value || readOnly.value) return;
  busy.value = true;
  error.value = "";
  notice.value = "";
  const current = epoch;
  const account = props.store.accountEpoch();
  try {
    const response = await upsertAdminAgent(props.store, {
      instanceId: props.instanceId,
      name: template.name,
      template: template.name,
    });
    if (current !== epoch || account !== props.store.accountEpoch()) return;
    if (!response.ok) throw new Error(response.message);
    notice.value = t("agents.saved", { name: response.data.agent.name });
    await load();
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    busy.value = false;
  }
}

async function save(): Promise<void> {
  if (busy.value || readOnly.value) return;
  const trimmedName = name.value.trim();
  if (!trimmedName) return;
  busy.value = true;
  error.value = "";
  notice.value = "";
  const current = epoch;
  const account = props.store.accountEpoch();
  try {
    const parsedArgs = parseArgs();
    if (command.value.trim() && parsedArgs.length) throw new Error(t("agents.commandArgsConflict"));
    const env = parseEnv();
    const response = await upsertAdminAgent(props.store, {
      instanceId: props.instanceId,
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
    if (current !== epoch || account !== props.store.accountEpoch()) return;
    if (!response.ok) throw new Error(response.message);
    notice.value = t("agents.saved", { name: response.data.agent.name });
    closeForm();
    await load();
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    busy.value = false;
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
  const current = epoch;
  const account = props.store.accountEpoch();
  try {
    const response = await removeAdminAgent(props.store, { instanceId: props.instanceId, name: agent.name });
    if (current !== epoch || account !== props.store.accountEpoch()) return;
    if (!response.ok) throw new Error(response.message);
    notice.value = t("agents.removed", { name: agent.name });
    removingName.value = "";
    await load();
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    busy.value = false;
  }
}

function agentSummary(agent: AdminAgent): string {
  if (agent.command) return agent.command;
  if (agent.argv?.length) return agent.argv.join(" ");
  return agent.driver;
}

watch(() => props.instanceId, () => void load());
onMounted(() => void load());
</script>

<template>
  <section class="agents-manager" data-test="agents-manager">
    <PluginSlot name="admin.agents" :context-key="slotKey" :context="{ instanceId, agents, templates, readOnly }" />

    <div class="agents-manager-head">
      <div>
        <h3>{{ t("agents.title") }}</h3>
        <p>{{ t("agents.managerHint") }}</p>
      </div>
      <button v-if="!readOnly && !formOpen" type="button" class="agents-add" data-test="agents-add-toggle" @click="startCreate()">
        <Plus :size="14" />{{ t("agents.add") }}
      </button>
    </div>

    <p v-if="readOnly" class="agents-notice" data-test="agents-readonly">{{ t("agents.managementUnavailable") }}</p>
    <p v-if="error" class="agents-error" data-test="agents-error">{{ error }}</p>
    <p v-if="notice" class="agents-notice" data-test="agents-notice">{{ notice }}</p>
    <p v-if="loading" class="agents-empty">{{ t("common.loading") }}</p>

    <template v-else>
      <div v-if="!readOnly && templates.length" class="agents-templates" data-test="agents-templates">
        <span>{{ t("agents.templates") }}</span>
        <button
          v-for="template in templates"
          :key="template.name"
          type="button"
          :data-test="`agents-template-${template.name}`"
          @click="void createFromTemplate(template)"
        >
          <Plus :size="12" />{{ template.name }}
        </button>
      </div>

      <p v-if="!agents.length" class="agents-empty" data-test="agents-empty">{{ t("agents.empty") }}</p>
      <ul v-else class="agents-list">
        <li v-for="agent in agents" :key="agent.name" class="agents-row" :data-test="`agents-row-${agent.name}`">
          <div class="agents-main">
            <strong>{{ agent.name }}</strong>
            <small>{{ agentSummary(agent) }}</small>
          </div>
          <span class="agents-driver">{{ agent.driver }}</span>
          <template v-if="!readOnly">
            <button type="button" :data-test="`agents-edit-${agent.name}`" :aria-label="t('agents.edit', { name: agent.name })" @click="startEdit(agent)">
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
          </template>
        </li>
      </ul>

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
.agents-add,
.agents-row button,
.agents-form-actions button {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--bg);
  color: var(--fg);
  cursor: pointer;
  font: inherit;
}
.agents-add { flex: 0 0 auto; min-height: 1.875rem; padding: 0 0.625rem; font-size: 0.75rem; }
.agents-notice { margin: 0.5rem 0 0; color: var(--fg-muted); font-size: 0.75rem; line-height: 1.5; }
.agents-error { margin: 0.5rem 0 0; color: var(--danger); font-size: 0.75rem; }
.agents-empty { padding: 1rem 0; color: var(--fg-muted); text-align: center; font-size: 0.8125rem; }
.agents-templates { display: flex; flex-wrap: wrap; align-items: center; gap: 0.375rem; margin-top: 0.75rem; }
.agents-templates > span { margin-right: 0.125rem; color: var(--fg-muted); font-size: 0.6875rem; }
.agents-templates button {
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
}
.agents-templates button:hover { border-color: var(--accent); color: var(--accent); }
.agents-list { margin: 0.5rem 0 0; padding: 0; list-style: none; }
.agents-row { display: flex; align-items: center; gap: 0.5rem; padding: 0.5rem 0; border-bottom: 1px solid var(--border); }
.agents-main { min-width: 0; flex: 1; }
.agents-main strong,
.agents-main small { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.agents-main strong { font-size: 0.8125rem; }
.agents-main small { margin-top: 0.125rem; color: var(--fg-muted); font-family: ui-monospace, monospace; font-size: 0.6875rem; }
.agents-driver { flex: 0 0 auto; color: var(--fg-muted); font-size: 0.6875rem; }
.agents-row button { width: 1.75rem; height: 1.75rem; justify-content: center; padding: 0; }
.agents-row button.agents-remove { color: var(--danger); }
.agents-row button.agents-remove.confirm { border-color: var(--danger); background: color-mix(in srgb, var(--danger) 12%, var(--bg)); }
.agents-form { display: grid; gap: 0.5rem; margin-top: 0.75rem; padding: 0.75rem; border: 1px solid var(--border); border-radius: 0.625rem; background: var(--bg); }
.agents-form-grid { display: grid; gap: 0.5rem; grid-template-columns: repeat(2, minmax(0, 1fr)); }
.agents-form label { display: flex; flex-direction: column; gap: 0.25rem; color: var(--fg-muted); font-size: 0.6875rem; }
.agents-form input,
.agents-form select,
.agents-form textarea {
  min-width: 0;
  border: 1px solid var(--border);
  border-radius: 0.375rem;
  background: var(--surface);
  color: var(--fg);
  padding: 0.375rem 0.5rem;
  font: inherit;
  font-size: 0.75rem;
}
.agents-form textarea { resize: vertical; }
.agents-wide { grid-column: 1 / -1; }
.agents-form-hint { margin: 0; color: var(--fg-muted); font-size: 0.6875rem; }
.agents-form-actions { display: flex; gap: 0.5rem; }
@media (max-width: 640px) {
  .agents-form-grid { grid-template-columns: minmax(0, 1fr); }
}
</style>
