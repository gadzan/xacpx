<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { ChevronRight, Layers, Save, UserPlus, UsersRound } from "lucide-vue-next";
import type { RightSidebarTabKind, RightSidebarTabKindMeta } from "./types";

const props = withDefaults(defineProps<{
  kinds: RightSidebarTabKindMeta[];
  locale?: string;
  canCreateMember?: boolean;
  createMemberReason?: string;
  hasScope?: boolean;
  canSavePreset?: boolean;
}>(), {
  locale: "en",
  canCreateMember: true,
  createMemberReason: "",
  hasScope: true,
  canSavePreset: false,
});

const emit = defineEmits<{
  pick: [kind: RightSidebarTabKind];
  "create-worker": [];
  "open-presets": [];
  "save-team-template": [];
  "pick-member": [];
  "configure-agents": [];
}>();

const { t: i18nT, locale: i18nLocale } = useI18n();
const localeCode = computed(() => (
  String(props.locale ?? i18nLocale.value ?? "en").toLowerCase().startsWith("zh") ? "zh-CN" : "en"
));
const tr = (key: string, params: Record<string, unknown> = {}): string =>
  i18nT(`teamMember.${key}`, params, { locale: localeCode.value });
const zh = computed(() => localeCode.value === "zh-CN");
const label = (meta: RightSidebarTabKindMeta): string => (zh.value ? meta.labelZh : meta.labelEn);
</script>

<template>
  <div class="rsb-empty thin-scroll" data-test="right-sidebar-empty">
    <div class="rsb-empty-copy">
      <span class="rsb-empty-eyebrow">{{ tr("rightSidebar") }}</span>
      <strong class="rsb-empty-title" data-test="right-sidebar-empty-title">{{ tr("emptyTitle") }}</strong>
      <span class="rsb-empty-desc">{{ tr("emptyDesc") }}</span>
    </div>

    <div v-if="hasScope" class="rsb-empty-members" data-test="right-sidebar-empty-members">
      <button
        type="button"
        class="rsb-empty-member"
        data-test="right-sidebar-empty-create-worker"
        :aria-label="tr('emptyCreateWorker')"
        :title="canCreateMember ? tr('emptyCreateWorkerHint') : (createMemberReason || tr('noAgents'))"
        :disabled="!canCreateMember"
        @click="emit('create-worker')"
      >
        <span class="rsb-empty-member-icon"><UserPlus :size="16" aria-hidden="true" /></span>
        <span class="rsb-empty-member-copy">
          <strong>{{ tr("emptyCreateWorker") }}</strong>
          <small>{{ tr("emptyCreateWorkerHint") }}</small>
        </span>
      </button>
      <button
        type="button"
        class="rsb-empty-member"
        data-test="right-sidebar-empty-presets"
        :aria-label="tr('emptyCreatePreset')"
        :title="tr('emptyCreatePresetHint')"
        @click="emit('open-presets')"
      >
        <span class="rsb-empty-member-icon"><Layers :size="16" aria-hidden="true" /></span>
        <span class="rsb-empty-member-copy">
          <strong>{{ tr("emptyCreatePreset") }}</strong>
          <small>{{ tr("emptyCreatePresetHint") }}</small>
        </span>
      </button>
      <button
        v-if="canSavePreset"
        type="button"
        class="rsb-empty-member"
        data-test="right-sidebar-empty-save-preset"
        :aria-label="tr('emptySavePreset')"
        :title="tr('emptySavePresetHint')"
        @click="emit('save-team-template')"
      >
        <span class="rsb-empty-member-icon"><Save :size="16" aria-hidden="true" /></span>
        <span class="rsb-empty-member-copy">
          <strong>{{ tr("emptySavePreset") }}</strong>
          <small>{{ tr("emptySavePresetHint") }}</small>
        </span>
      </button>
      <button
        type="button"
        class="rsb-empty-member"
        data-test="right-sidebar-empty-pick-member"
        :aria-label="tr('emptyPickMember')"
        :title="tr('emptyPickMemberHint')"
        @click="emit('pick-member')"
      >
        <span class="rsb-empty-member-icon"><UsersRound :size="16" aria-hidden="true" /></span>
        <span class="rsb-empty-member-copy">
          <strong>{{ tr("emptyPickMember") }}</strong>
          <small>{{ tr("emptyPickMemberHint") }}</small>
        </span>
      </button>
      <p
        v-if="!canCreateMember"
        class="rsb-empty-no-agents"
        data-test="right-sidebar-empty-no-agents"
        role="status"
      >
        <span>{{ createMemberReason || tr("noAgents") }}</span>
        <button
          type="button"
          class="rsb-empty-config"
          data-test="right-sidebar-empty-configure-agents"
          @click="emit('configure-agents')"
        >{{ tr("configureAgents") }}</button>
      </p>
    </div>

    <div class="rsb-empty-tools" data-test="right-sidebar-empty-tools">
      <p class="rsb-empty-eyebrow">{{ tr("toolsGroup") }}</p>
      <div class="rsb-empty-list">
        <button
          v-for="meta in kinds"
          :key="meta.kind"
          type="button"
          class="rsb-empty-item"
          :data-test="`right-sidebar-empty-${meta.kind}`"
          :aria-label="label(meta)"
          @click="emit('pick', meta.kind)"
        >
          <component :is="meta.icon" :size="16" class="rsb-empty-icon" aria-hidden="true" />
          <span class="rsb-empty-label">{{ label(meta) }}</span>
          <ChevronRight :size="14" class="rsb-empty-chevron" aria-hidden="true" />
        </button>
      </div>
    </div>
    <p class="rsb-empty-hint">{{ tr("emptyHint") }}</p>
  </div>
</template>

<style scoped>
.rsb-empty {
  display: flex;
  flex: 1;
  min-height: 0;
  flex-direction: column;
  gap: 1.25rem;
  overflow-y: auto;
  padding: 1.5rem 0.75rem 1rem;
}
.rsb-empty-copy { display: grid; gap: 0.5rem; }
.rsb-empty-eyebrow {
  margin: 0;
  color: var(--fg-muted);
  font-size: 0.625rem;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
.rsb-empty-title { color: var(--fg); font-size: 0.875rem; font-weight: 550; line-height: 1.25; }
.rsb-empty-desc { color: var(--fg-muted); font-size: 0.8125rem; line-height: 1.6; }
.rsb-empty-members { display: grid; gap: 0.5rem; }
.rsb-empty-member {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 0.625rem;
  padding: 0.625rem 0.75rem;
  border: 1px solid var(--hairline);
  border-radius: var(--r-card);
  background: var(--raised);
  color: var(--fg);
  text-align: left;
  cursor: pointer;
  transition: background var(--dur-micro) var(--ease);
}
.rsb-empty-member:hover:not(:disabled) { background: var(--fill-hover); }
.rsb-empty-member:disabled { cursor: default; opacity: 0.55; }
.rsb-empty-member:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.rsb-empty-member-icon {
  display: grid;
  width: 2rem;
  height: 2rem;
  flex: none;
  place-items: center;
  border-radius: var(--r-btn);
  background: var(--fill-hover);
  color: var(--fg-muted);
}
.rsb-empty-member-copy { display: grid; min-width: 0; gap: 0.125rem; }
.rsb-empty-member-copy strong { font-size: 0.8125rem; font-weight: 600; }
.rsb-empty-member-copy small { color: var(--fg-muted); font-size: 0.6875rem; line-height: 1.4; }
.rsb-empty-no-agents {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.375rem;
  margin: 0;
  padding: 0.5rem 0.625rem;
  border: 1px solid var(--hairline);
  border-radius: var(--r-btn);
  background: var(--surface);
  color: var(--fg-muted);
  font-size: 0.6875rem;
  line-height: 1.45;
}
.rsb-empty-config {
  padding: 0;
  border: 0;
  background: transparent;
  color: rgb(var(--c-accent-text));
  font: inherit;
  text-decoration: underline;
  cursor: pointer;
}
.rsb-empty-config:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.rsb-empty-tools { display: grid; gap: 0.25rem; }
.rsb-empty-list { display: grid; }
.rsb-empty-item {
  display: flex;
  align-items: center;
  gap: 0.625rem;
  padding: 0.75rem 0.25rem;
  border: 0;
  border-bottom: 1px solid var(--hairline);
  background: transparent;
  color: var(--fg);
  font-size: 0.875rem;
  text-align: left;
  cursor: pointer;
}
.rsb-empty-item:hover { background: var(--fill-hover); }
.rsb-empty-item:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.rsb-empty-icon { flex: none; color: var(--fg-muted); }
.rsb-empty-label { flex: 1; min-width: 0; }
.rsb-empty-chevron { flex: none; color: var(--fg-muted); }
.rsb-empty-hint { margin: 0; color: var(--fg-muted); font-size: 0.6875rem; }
@media (pointer: coarse) {
  .rsb-empty-item { min-height: 44px; }
  .rsb-empty-member { min-height: 56px; }
  .rsb-empty-config { min-height: 44px; padding: 0 0.25rem; }
}
@media (prefers-reduced-motion: reduce) {
  .rsb-empty-member { transition: none; }
}
</style>
