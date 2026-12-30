<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { Layers, Monitor, Save, UserPlus, UsersRound, WifiOff } from "lucide-vue-next";
import type { RightSidebarTabKind, RightSidebarTabKindMeta, TeamMemberTabInfo } from "./types";
import type { TeamMemberState } from "../team-client";
import BotAvatar from "../../components/BotAvatar.vue";
import TeamMemberStatusIcon from "./TeamMemberStatusIcon.vue";

const props = withDefaults(defineProps<{
  kinds: RightSidebarTabKindMeta[];
  openKinds: RightSidebarTabKind[];
  locale?: string;
  members?: TeamMemberTabInfo[];
  openMemberIds?: string[];
  canCreateMember?: boolean;
  createMemberReason?: string;
  showMemberActions?: boolean;
  canSavePreset?: boolean;
}>(), {
  locale: "en",
  members: () => [],
  openMemberIds: () => [],
  canCreateMember: true,
  createMemberReason: "",
  showMemberActions: true,
  canSavePreset: false,
});

const emit = defineEmits<{
  pick: [kind: RightSidebarTabKind];
  "create-worker": [];
  "open-presets": [];
  "save-team-template": [];
  "pick-member": [];
  "reopen-member": [member: TeamMemberTabInfo];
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
const isOpen = (kind: RightSidebarTabKind): boolean =>
  props.kinds.find((meta) => meta.kind === kind)?.singleton === true && props.openKinds.includes(kind);
const memberScopeKey = (member: TeamMemberTabInfo): string => (
  `${member.instanceId}:${member.memberThreadId}`
);
const hiddenMembers = computed(() => {
  const open = new Set(props.openMemberIds);
  return props.members.filter((member) => (
    !open.has(memberScopeKey(member)) && !open.has(member.memberThreadId)
  ));
});
const statusOf = (member: TeamMemberTabInfo): TeamMemberState => member.status ?? "idle";
</script>

<template>
  <div class="rsb-add-menu thin-scroll" role="menu" data-test="right-sidebar-add-menu" :aria-label="tr('addTab')">
    <section v-if="showMemberActions" class="rsb-add-group" data-test="right-sidebar-add-group-members">
      <p class="rsb-add-eyebrow">{{ tr("membersGroup") }}</p>
      <button
        type="button"
        role="menuitem"
        class="rsb-add-item"
        data-test="right-sidebar-add-create-worker"
        :aria-label="tr('createWorker')"
        :title="canCreateMember ? tr('createWorkerHint') : (createMemberReason || tr('noAgents'))"
        :disabled="!canCreateMember"
        @click="emit('create-worker')"
      >
        <UserPlus :size="14" class="rsb-add-icon" aria-hidden="true" />
        <span class="rsb-add-label">{{ tr("createWorker") }}</span>
      </button>
      <button
        type="button"
        role="menuitem"
        class="rsb-add-item"
        data-test="right-sidebar-add-presets"
        :aria-label="tr('createPreset')"
        :title="tr('createPresetHint')"
        @click="emit('open-presets')"
      >
        <Layers :size="14" class="rsb-add-icon" aria-hidden="true" />
        <span class="rsb-add-label">{{ tr("createPreset") }}</span>
      </button>
      <button
        v-if="canSavePreset"
        type="button"
        role="menuitem"
        class="rsb-add-item"
        data-test="right-sidebar-add-save-preset"
        :aria-label="tr('savePreset')"
        :title="tr('savePresetHint')"
        @click="emit('save-team-template')"
      >
        <Save :size="14" class="rsb-add-icon" aria-hidden="true" />
        <span class="rsb-add-label">{{ tr("savePreset") }}</span>
      </button>
      <button
        type="button"
        role="menuitem"
        class="rsb-add-item"
        data-test="right-sidebar-add-pick-member"
        :aria-label="tr('pickMember')"
        :title="tr('pickMemberHint')"
        @click="emit('pick-member')"
      >
        <UsersRound :size="14" class="rsb-add-icon" aria-hidden="true" />
        <span class="rsb-add-label">{{ tr("pickMember") }}</span>
      </button>
      <button
        v-for="member in hiddenMembers"
        :key="`${member.instanceId}:${member.memberThreadId}`"
        type="button"
        role="menuitem"
        class="rsb-add-item rsb-add-member"
        :data-test="`right-sidebar-add-reopen-${member.memberThreadId}`"
        :aria-label="tr('reopenMember', { name: member.label })"
        :title="member.label"
        @click="emit('reopen-member', member)"
      >
        <span class="rsb-add-member-avatar">
          <BotAvatar
            :avatar="member.avatar"
            :driver="member.driver"
            :name="member.label"
            :size="16"
            static
          />
          <TeamMemberStatusIcon
            class="rsb-add-member-status"
            :state="statusOf(member)"
            data-test="right-sidebar-add-member-status"
          />
        </span>
        <span class="rsb-add-label">{{ member.label }}</span>
        <span
          v-if="member.machineName"
          class="rsb-add-machine"
          :title="member.machineName"
        >
          <WifiOff v-if="member.machineOnline === false" :size="10" data-test="right-sidebar-add-member-machine-offline" aria-hidden="true" />
          <Monitor v-else :size="10" aria-hidden="true" />
          <span class="rsb-add-machine-name">{{ member.machineName }}</span>
        </span>
      </button>
      <p v-if="!canCreateMember" class="rsb-add-note" data-test="right-sidebar-add-no-agents">
        {{ createMemberReason || tr("noAgents") }}
        <button
          type="button"
          class="rsb-add-link"
          data-test="right-sidebar-add-configure-agents"
          @click="emit('configure-agents')"
        >{{ tr("configureAgents") }}</button>
      </p>
    </section>
    <div v-if="showMemberActions" class="rsb-add-divider" role="separator" />
    <section class="rsb-add-group" data-test="right-sidebar-add-group-tools">
      <p class="rsb-add-eyebrow">{{ tr("toolsGroup") }}</p>
      <button
        v-for="meta in kinds"
        :key="meta.kind"
        type="button"
        role="menuitem"
        class="rsb-add-item"
        :data-test="`right-sidebar-add-${meta.kind}`"
        :aria-label="label(meta)"
        @click="emit('pick', meta.kind)"
      >
        <component :is="meta.icon" :size="14" class="rsb-add-icon" aria-hidden="true" />
        <span class="rsb-add-label">{{ label(meta) }}</span>
        <span v-if="isOpen(meta.kind)" class="rsb-add-state">{{ tr("openState") }}</span>
      </button>
    </section>
  </div>
</template>

<style scoped>
.rsb-add-menu {
  position: absolute;
  top: calc(100% + 0.375rem);
  left: 0;
  z-index: 45;
  display: grid;
  min-width: 13.5rem;
  max-height: min(26rem, calc(100dvh - 5rem));
  overflow-y: auto;
  padding: 0.25rem;
  border: 1px solid var(--hairline);
  border-radius: 10px;
  background: var(--raised);
  box-shadow: var(--shadow-pop);
  transform-origin: top left;
}
.rsb-add-group { display: grid; min-width: 0; }
.rsb-add-eyebrow {
  margin: 0;
  padding: 0.375rem 0.5rem 0.25rem;
  color: var(--fg-muted);
  font-size: 0.625rem;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
.rsb-add-item {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 0.5rem;
  padding: 0.4375rem 0.5rem;
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  color: var(--fg);
  font-size: 0.75rem;
  text-align: left;
  cursor: pointer;
}
.rsb-add-item:hover:not(:disabled) { background: var(--fill-hover); }
.rsb-add-item:disabled { cursor: default; opacity: 0.5; }
.rsb-add-item:focus-visible { outline: 2px solid var(--focus); outline-offset: -2px; }
.rsb-add-icon { flex: none; color: var(--fg-muted); }
.rsb-add-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rsb-add-state { flex: none; color: var(--fg-muted); font-size: 0.6875rem; }
.rsb-add-member-avatar {
  position: relative;
  display: grid;
  width: 16px;
  height: 16px;
  flex: none;
  place-items: center;
}
.rsb-add-member-status { position: absolute; right: -4px; bottom: -4px; }
.rsb-add-divider { height: 1px; margin: 0.25rem 0.125rem; background: var(--hairline); }
.rsb-add-note {
  margin: 0.25rem 0.5rem 0.375rem;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  line-height: 1.45;
}
.rsb-add-link {
  margin-left: 0.25rem;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--fg);
  font: inherit;
  text-decoration: underline;
  cursor: pointer;
}
.rsb-add-link:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
@media (pointer: coarse) {
  .rsb-add-item { min-height: 44px; }
  .rsb-add-link { min-height: 44px; padding: 0 0.25rem; }
}
.rsb-add-machine {
  display: inline-flex;
  min-width: 0;
  max-width: 7.5em;
  flex: 0 1 auto;
  align-items: center;
  gap: 0.1875rem;
  color: var(--fg-muted);
  font-size: 0.625rem;
  line-height: 1;
}
.rsb-add-machine-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
