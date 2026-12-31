<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { FolderInput } from "lucide-vue-next";
import { useI18n } from "vue-i18n";
import UiButton from "../UiButton.vue";
import { useModalA11y } from "../../lib/use-modal-a11y";
import {
  auditNeedsConfirmation,
  compatibilityBadge,
  type ClaudeLocalImportRow,
} from "../../lib/claude-plugins";

const props = withDefaults(defineProps<{
  open: boolean;
  loading: boolean;
  rows: ClaudeLocalImportRow[];
  marketplaceCount: number;
  busy?: boolean;
  error?: string;
}>(), { busy: false, error: "" });

const emit = defineEmits<{ confirm: [keys: string[]]; cancel: [] }>();
const { t } = useI18n();
const panel = ref<HTMLElement | null>(null);
const selected = reactive<Record<string, boolean>>({});

function requestClose(): void {
  if (props.busy) return;
  emit("cancel");
}

useModalA11y(panel, requestClose, { onEscape: () => { if (props.busy) return true; return false; } });

watch(
  () => [props.open, props.rows] as const,
  () => {
    for (const key of Object.keys(selected)) delete selected[key];
    for (const row of props.rows) selected[row.item.key] = row.checked === true;
  },
  { immediate: true },
);

const selectedKeys = computed(() => props.rows
  .filter((row) => selected[row.item.key] === true)
  .map((row) => row.item.key));
const canConfirm = computed(() => !props.loading && !props.busy && selectedKeys.value.length > 0);

function isLowRisk(row: ClaudeLocalImportRow): boolean {
  return row.audit !== null && !auditNeedsConfirmation(row.audit);
}

function compatLabel(row: ClaudeLocalImportRow): string {
  const badge = compatibilityBadge(row.audit, undefined);
  if (badge === "pane-ui") return t("claudePlugins.compatibilityPane");
  if (badge === "all-engines") return t("claudePlugins.compatibilityAllEngines");
  return t("claudePlugins.compatibilityNative");
}

function riskLabel(row: ClaudeLocalImportRow): string {
  if (!row.audit) return t("claudePlugins.riskUnknown");
  if (row.audit.riskLevel === "high") return t("claudePlugins.riskHigh");
  if (row.audit.riskLevel === "medium") return t("claudePlugins.riskMedium");
  return t("claudePlugins.riskLow");
}

function confirm(): void {
  if (!canConfirm.value) return;
  emit("confirm", [...selectedKeys.value]);
}
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="claude-import-layer">
      <div class="claude-import-backdrop" data-test="claude-local-import-backdrop" @click="requestClose" />
      <section
        ref="panel"
        class="claude-import-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="claude-local-import-title"
        tabindex="-1"
        data-test="claude-local-import-dialog"
      >
        <header class="claude-import-head">
          <span class="claude-import-icon" aria-hidden="true"><FolderInput :size="18" /></span>
          <div class="min-w-0">
            <h2 id="claude-local-import-title">{{ t("claudePlugins.localImport.title") }}</h2>
            <p>{{ t("claudePlugins.localImport.hint") }}</p>
          </div>
        </header>

        <p class="claude-import-nowrite" data-test="claude-local-import-no-write">{{ t("claudePlugins.localImport.noWrite") }}</p>
        <p v-if="marketplaceCount > 0" class="claude-import-meta" data-test="claude-local-import-marketplaces">
          {{ t("claudePlugins.localImport.marketplaces", { count: marketplaceCount }) }}
        </p>

        <p v-if="loading" class="claude-import-status" data-test="claude-local-import-loading">{{ t("claudePlugins.localImport.loading") }}</p>
        <p v-else-if="!rows.length" class="claude-import-status" data-test="claude-local-import-empty">{{ t("claudePlugins.localImport.empty") }}</p>
        <ul v-else class="claude-import-list">
          <li v-for="row in rows" :key="row.item.key" class="claude-import-row" :data-test="`claude-local-import-row-${row.item.key}`">
            <label class="claude-import-item">
              <input
                v-model="selected[row.item.key]"
                type="checkbox"
                :disabled="row.audit === null"
                :data-test="`claude-local-import-check-${row.item.key}`"
                :aria-label="t('claudePlugins.localImport.checkItem', { name: row.item.name })"
              />
              <span class="claude-import-copy">
                <strong>{{ row.item.name }}</strong>
                <small>{{ row.item.version ? `v${row.item.version}` : "" }}{{ row.item.marketplaceId ? ` · ${row.item.marketplaceId}` : "" }}</small>
                <span class="claude-import-badges">
                  <span class="claude-badge">{{ compatLabel(row) }}</span>
                  <span class="claude-badge" :data-tone="row.audit ? row.audit.riskLevel : 'unknown'">{{ riskLabel(row) }}</span>
                </span>
                <span class="claude-import-default">
                  {{ !row.audit ? t("claudePlugins.localImport.unavailable") : isLowRisk(row) ? t("claudePlugins.localImport.lowDefault") : t("claudePlugins.localImport.highDefault") }}
                </span>
              </span>
            </label>
          </li>
        </ul>

        <p v-if="error" class="claude-import-error" role="alert" data-test="claude-local-import-error">{{ error }}</p>

        <footer class="claude-import-actions">
          <UiButton variant="secondary" size="sm" data-test="claude-local-import-cancel" :disabled="busy" @click="requestClose">
            {{ t("claudePlugins.localImport.close") }}
          </UiButton>
          <UiButton
            size="sm"
            data-test="claude-local-import-confirm"
            :disabled="!canConfirm"
            :busy="busy"
            @click="confirm"
          >{{ busy ? t("claudePlugins.localImport.importing") : t("claudePlugins.localImport.confirm") }}</UiButton>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.claude-import-layer {
  position: fixed;
  inset: 0;
  z-index: 86;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 1rem;
}
.claude-import-backdrop {
  position: absolute;
  inset: 0;
  background: color-mix(in srgb, var(--bg) 55%, transparent);
  backdrop-filter: blur(2px);
}
.claude-import-dialog {
  position: relative;
  display: flex;
  flex-direction: column;
  width: min(600px, calc(100vw - 2rem));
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
.claude-import-head { display: flex; align-items: flex-start; gap: 0.625rem; }
.claude-import-icon {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: 2rem;
  height: 2rem;
  border-radius: 8px;
  background: var(--fill-track);
  color: var(--fg-muted);
}
.claude-import-head h2 { margin: 0; font-size: 0.9375rem; font-weight: 600; }
.claude-import-head p { margin: 0.25rem 0 0; color: var(--fg-muted); font-size: 0.75rem; line-height: 1.45; }
.claude-import-nowrite {
  margin: 0.625rem 0 0;
  padding: 0.5rem 0.625rem;
  border: 1px solid var(--hairline);
  border-radius: 8px;
  background: var(--surface);
  color: var(--fg-muted);
  font-size: 0.75rem;
}
.claude-import-meta, .claude-import-status { margin: 0.5rem 0 0; color: var(--fg-muted); font-size: 0.75rem; }
.claude-import-list { display: grid; gap: 0.5rem; margin: 0.75rem 0 0; padding: 0; list-style: none; }
.claude-import-item {
  display: flex;
  align-items: flex-start;
  gap: 0.5rem;
  padding: 0.625rem;
  border: 1px solid var(--hairline);
  border-radius: 10px;
  background: var(--surface);
  cursor: pointer;
}
.claude-import-item input { flex: 0 0 auto; width: 1rem; height: 1rem; margin-top: 0.125rem; accent-color: var(--accent); }
.claude-import-item:focus-within { border-color: var(--border-focus); }
.claude-import-copy { display: grid; min-width: 0; gap: 0.25rem; font-size: 0.75rem; }
.claude-import-copy strong { font-weight: 600; overflow-wrap: anywhere; }
.claude-import-copy small { color: var(--fg-muted); font-family: var(--font-mono); font-size: 0.6875rem; overflow-wrap: anywhere; }
.claude-import-badges { display: flex; flex-wrap: wrap; gap: 0.25rem; }
.claude-badge {
  display: inline-flex;
  align-items: center;
  min-height: 1.25rem;
  padding: 0.0625rem 0.375rem;
  border: 1px solid var(--hairline);
  border-radius: 999px;
  color: var(--fg-muted);
  font-size: 0.625rem;
  white-space: nowrap;
}
.claude-badge[data-tone="high"] { border-color: color-mix(in srgb, var(--warning) 40%, var(--border)); color: var(--warning); }
.claude-badge[data-tone="medium"] { color: var(--warning); }
.claude-badge[data-tone="unknown"] { border-color: color-mix(in srgb, var(--danger) 40%, var(--border)); color: var(--danger); }
.claude-import-default { color: var(--fg-muted); font-size: 0.6875rem; }
.claude-import-error { margin: 0.75rem 0 0; color: var(--danger); font-size: 0.75rem; }
.claude-import-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 0.5rem;
  margin-top: 1rem;
  padding-top: 0.75rem;
  border-top: 1px solid var(--hairline);
}
@media (max-width: 640px) {
  .claude-import-layer { padding: 0.5rem; }
  .claude-import-dialog { width: 100%; max-height: calc(100dvh - 1rem); }
  .claude-import-actions :deep(button) { min-height: 44px; flex: 1 1 auto; }
  .claude-import-item { min-height: 44px; align-items: center; }
}
@media (pointer: coarse) {
  .claude-import-item input { width: 1.25rem; height: 1.25rem; }
}
</style>
