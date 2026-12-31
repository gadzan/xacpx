<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { ShieldAlert } from "lucide-vue-next";
import { useI18n } from "vue-i18n";
import UiButton from "../UiButton.vue";
import { useModalA11y } from "../../lib/use-modal-a11y";
import { auditChecklist, type ClaudeCapabilityAudit, type ClaudeMcpToolItem } from "../../lib/claude-plugins";

const props = withDefaults(defineProps<{
  open: boolean;
  mode: "enable" | "install" | "update";
  pluginName: string;
  audit: ClaudeCapabilityAudit | null;
  riskEscalated?: boolean;
  busy?: boolean;
}>(), { riskEscalated: false, busy: false });

const emit = defineEmits<{ confirm: []; cancel: [] }>();
const { t } = useI18n();
const panel = ref<HTMLElement | null>(null);
const checked = reactive<Record<string, boolean>>({});

function requestClose(): void {
  if (props.busy) return;
  emit("cancel");
}

useModalA11y(panel, requestClose, { onEscape: () => { if (props.busy) return true; return false; } });

const checklist = computed<ClaudeMcpToolItem[]>(() => (props.audit ? auditChecklist(props.audit) : []));
const groupOrder: Array<{ id: ClaudeMcpToolItem["group"]; titleKey: string }> = [
  { id: "hooks", titleKey: "claudePlugins.audit.groupHooks" },
  { id: "mcp", titleKey: "claudePlugins.audit.groupMcp" },
  { id: "mod", titleKey: "claudePlugins.audit.groupMod" },
  { id: "risk", titleKey: "claudePlugins.audit.groupRisk" },
];
const groups = computed(() => groupOrder
  .map((group) => ({
    ...group,
    items: checklist.value.filter((item) => item.group === group.id),
  }))
  .filter((group) => group.items.length > 0));
const allChecked = computed(() => props.audit !== null
  && checklist.value.length > 0
  && checklist.value.every((item) => checked[item.id] === true));

const title = computed(() => {
  if (props.mode === "install") return t("claudePlugins.audit.installTitle");
  if (props.mode === "update") return t("claudePlugins.audit.updateTitle");
  return t("claudePlugins.audit.enableTitle");
});
const confirmLabel = computed(() => {
  if (props.mode === "install") return t("claudePlugins.audit.confirmInstall");
  if (props.mode === "update") return t("claudePlugins.audit.confirmUpdate");
  return t("claudePlugins.audit.confirmEnable");
});

watch(
  () => [props.open, props.audit, props.mode] as const,
  () => {
    for (const key of Object.keys(checked)) delete checked[key];
  },
  { immediate: true },
);

function groupTitle(key: string, count: number): string {
  return t(key, { count });
}

function confirm(): void {
  if (!allChecked.value || props.busy) return;
  emit("confirm");
}
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="claude-audit-layer">
      <div class="claude-audit-backdrop" data-test="claude-audit-backdrop" @click="requestClose" />
      <section
        ref="panel"
        class="claude-audit-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="claude-audit-title"
        tabindex="-1"
        data-test="claude-audit-dialog"
      >
        <header class="claude-audit-head">
          <span class="claude-audit-icon" aria-hidden="true"><ShieldAlert :size="18" /></span>
          <div class="min-w-0">
            <h2 id="claude-audit-title" class="claude-audit-title" data-test="claude-audit-title">{{ title }}</h2>
            <p class="claude-audit-plugin" data-test="claude-audit-plugin">{{ pluginName }}</p>
          </div>
        </header>

        <p v-if="riskEscalated" class="claude-audit-escalated" role="status" data-test="claude-audit-escalated">
          {{ t("claudePlugins.audit.auditEscalated") }}
        </p>
        <p class="claude-audit-hint">{{ t("claudePlugins.audit.hint") }}</p>

        <div v-if="!audit" class="claude-audit-unavailable" role="alert" data-test="claude-audit-unavailable">
          <strong>{{ t("claudePlugins.audit.auditUnavailableTitle") }}</strong>
          <p>{{ t("claudePlugins.audit.auditUnavailableBody") }}</p>
        </div>

        <div v-else class="claude-audit-groups">
          <p v-if="!groups.length" class="claude-audit-hint">{{ t("claudePlugins.audit.noItems") }}</p>
          <section
            v-for="group in groups"
            :key="group.id"
            class="claude-audit-group"
            :data-test="`claude-audit-group-${group.id}`"
          >
            <h3>{{ groupTitle(group.titleKey, group.items.length) }}</h3>
            <label
              v-for="item in group.items"
              :key="item.id"
              class="claude-audit-item"
            >
              <input
                v-model="checked[item.id]"
                type="checkbox"
                :data-test="`claude-audit-check-${item.id}`"
                :aria-label="t('claudePlugins.audit.checkItem', { title: item.title })"
              />
              <span class="claude-audit-item-copy">
                <strong>{{ item.title }}</strong>
                <code v-if="item.detail">{{ item.detail }}</code>
                <small v-if="group.id === 'mod' && audit?.mod.hasPane" class="claude-audit-pane-hint">
                  {{ t("claudePlugins.audit.paneHint") }}
                </small>
              </span>
            </label>
          </section>
        </div>

        <footer class="claude-audit-actions">
          <UiButton variant="secondary" size="sm" data-test="claude-audit-cancel" :disabled="busy" @click="requestClose">
            {{ t("claudePlugins.audit.cancel") }}
          </UiButton>
          <UiButton
            size="sm"
            data-test="claude-audit-confirm"
            :disabled="!allChecked || busy"
            :busy="busy"
            :title="!allChecked ? t('claudePlugins.audit.disabledConfirm') : undefined"
            @click="confirm"
          >{{ confirmLabel }}</UiButton>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.claude-audit-layer {
  position: fixed;
  inset: 0;
  z-index: 85;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 1rem;
}
.claude-audit-backdrop {
  position: absolute;
  inset: 0;
  background: color-mix(in srgb, var(--bg) 55%, transparent);
  backdrop-filter: blur(2px);
}
.claude-audit-dialog {
  position: relative;
  display: flex;
  flex-direction: column;
  width: min(560px, calc(100vw - 2rem));
  max-height: calc(100dvh - 2rem);
  overflow: auto;
  border: 1px solid var(--hairline);
  border-radius: 14px;
  background: var(--raised);
  box-shadow: var(--shadow-dialog);
  padding: 1rem;
  color: var(--fg);
  outline: none;
}
.claude-audit-head {
  display: flex;
  align-items: flex-start;
  gap: 0.625rem;
}
.claude-audit-icon {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: 2rem;
  height: 2rem;
  border-radius: 8px;
  background: color-mix(in srgb, var(--warning) 14%, transparent);
  color: var(--warning);
}
.claude-audit-title {
  margin: 0;
  font-size: 0.9375rem;
  font-weight: 600;
  line-height: 1.3;
}
.claude-audit-plugin {
  margin: 0.125rem 0 0;
  color: var(--fg-muted);
  font-family: var(--font-mono);
  font-size: 0.6875rem;
  overflow-wrap: anywhere;
}
.claude-audit-hint {
  margin: 0.625rem 0 0;
  color: var(--fg-muted);
  font-size: 0.75rem;
  line-height: 1.45;
}
.claude-audit-escalated {
  margin: 0.625rem 0 0;
  padding: 0.5rem 0.625rem;
  border: 1px solid color-mix(in srgb, var(--warning) 35%, var(--border));
  border-radius: 8px;
  background: color-mix(in srgb, var(--warning) 9%, transparent);
  font-size: 0.75rem;
  line-height: 1.45;
}
.claude-audit-unavailable {
  margin-top: 0.75rem;
  padding: 0.625rem;
  border: 1px solid color-mix(in srgb, var(--danger) 35%, var(--border));
  border-radius: 10px;
  background: color-mix(in srgb, var(--danger) 7%, transparent);
  font-size: 0.75rem;
  line-height: 1.45;
}
.claude-audit-unavailable strong { color: var(--danger); }
.claude-audit-unavailable p { margin: 0.25rem 0 0; color: var(--fg-muted); }
.claude-audit-groups { display: grid; gap: 0.75rem; margin-top: 0.75rem; }
.claude-audit-group { display: grid; gap: 0.375rem; }
.claude-audit-group h3 {
  margin: 0;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.claude-audit-item {
  display: flex;
  align-items: flex-start;
  gap: 0.5rem;
  padding: 0.5rem 0.625rem;
  border: 1px solid var(--hairline);
  border-radius: 9px;
  background: var(--surface);
  cursor: pointer;
}
.claude-audit-item input {
  flex: 0 0 auto;
  width: 1rem;
  height: 1rem;
  margin-top: 0.125rem;
  accent-color: var(--accent);
}
.claude-audit-item:focus-within { border-color: var(--border-focus); }
.claude-audit-item-copy {
  display: grid;
  min-width: 0;
  gap: 0.1875rem;
  font-size: 0.75rem;
}
.claude-audit-item-copy strong { font-weight: 550; overflow-wrap: anywhere; }
.claude-audit-item-copy code {
  color: var(--fg-muted);
  font-family: var(--font-mono);
  font-size: 0.6875rem;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.claude-audit-pane-hint { color: var(--fg-muted); font-size: 0.6875rem; }
.claude-audit-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 0.5rem;
  margin-top: 1rem;
  padding-top: 0.75rem;
  border-top: 1px solid var(--hairline);
}
@media (max-width: 640px) {
  .claude-audit-layer { padding: 0.5rem; }
  .claude-audit-dialog { width: 100%; max-height: calc(100dvh - 1rem); }
  .claude-audit-actions :deep(button) { min-height: 44px; flex: 1 1 auto; }
  .claude-audit-item { min-height: 44px; align-items: center; }
}
@media (prefers-reduced-motion: reduce) {
  .claude-audit-dialog { transition: none; }
}
</style>
