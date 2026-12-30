<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { Lock, Monitor, WifiOff, X } from "lucide-vue-next";
import type { ThreadEngine, ThreadScope } from "../../store";
import {
  listTeamTemplates,
  type TeamMember,
  type TeamRoleTemplate,
} from "../../team-client";
import { isZhLocale, mergeRoleTemplates, teamRoleErrorText } from "../../team-role-templates";
import {
  isTeamMultiMachine,
  machineDisplayName,
  teamMachineChoice,
} from "../../team-remote";
import { useModalA11y } from "../../../lib/use-modal-a11y";
import { rpcMessage } from "../../../lib/workspace-files";

const props = withDefaults(defineProps<{
  store: ThreadEngine;
  /** Member execution scope (which machine runs the thread). */
  scope: ThreadScope | null;
  /** Lead/team scope for templates; falls back to member.instanceId. */
  teamScope?: ThreadScope | null;
  member: TeamMember;
  locale?: string;
  templates?: TeamRoleTemplate[];
  returnFocus?: HTMLElement | null;
}>(), {
  teamScope: null,
  locale: "en",
  templates: undefined,
  returnFocus: null,
});

const emit = defineEmits<{ close: [] }>();

const { t: i18nT, locale: i18nLocale } = useI18n();
const localeCode = computed(() => (
  String(props.locale ?? i18nLocale.value ?? "en").toLowerCase().startsWith("zh") ? "zh-CN" : "en"
));
const zh = computed(() => isZhLocale(localeCode.value));
const tr = (key: string, params: Record<string, unknown> = {}): string =>
  i18nT(`teamMember.roleInfo.${key}`, params, { locale: localeCode.value });

const dialogEl = ref<HTMLElement | null>(null);
const closeRef = ref<HTMLButtonElement | null>(null);
const serverTemplates = ref<TeamRoleTemplate[]>([]);
const loadError = ref("");
let disposed = false;

const merged = computed(() => mergeRoleTemplates(localeCode.value, props.templates ?? serverTemplates.value));
const positioning = computed(() => {
  const id = props.member.roleTemplateId?.trim();
  if (!id) return "";
  return merged.value.all.find((template) => template.id === id)?.description?.trim() ?? "";
});
const displayName = computed(() => props.member.label || props.member.roleName || "Worker");
const roleName = computed(() => (
  props.member.roleName?.trim()
  || (zh.value ? "无角色（自由）" : "No role (free)")
));
const readOnly = computed(() => props.member.readOnly === true);
const readOnlyLabel = computed(() => (
  readOnly.value
    ? (zh.value ? "只读（角色约束）" : "Read-only (role constraint)")
    : (zh.value ? "可写" : "Writable")
));
const boundary = computed(() => (
  readOnly.value
    ? (zh.value
      ? "只读由角色模板约束，用于限制该成员的工作方式；这是 xacpx 权限门禁，不是 OS 级只读。"
      : "Read-only is enforced by the role template to constrain how this member works. This is an xacpx permission gate, not OS-level read-only.")
    : (zh.value
      ? "该成员当前可写。如果角色模板设为只读，它仍只是 xacpx 权限门禁，不是 OS 级只读。"
      : "This member is currently writable. When a role is read-only, it is still an xacpx permission gate, not OS-level read-only.")
));
const teamInstanceId = computed(() => (
  props.teamScope?.instanceId || props.member.instanceId || props.scope?.instanceId || ""
));
const memberExecutionInstanceId = computed(() => (
  props.member.memberInstanceId?.trim() || props.scope?.instanceId || props.member.instanceId
));
const multiMachineEnabled = computed(() => isTeamMultiMachine(props.store, teamInstanceId.value));
const memberIsRemote = computed(() => Boolean(memberExecutionInstanceId.value) && memberExecutionInstanceId.value !== teamInstanceId.value);
const machineChoice = computed(() => (
  multiMachineEnabled.value && memberIsRemote.value
    ? teamMachineChoice(props.store, teamInstanceId.value, memberExecutionInstanceId.value, localeCode.value)
    : undefined
));
const machineText = computed(() => (
  multiMachineEnabled.value && memberIsRemote.value
    ? machineDisplayName(machineChoice.value, memberExecutionInstanceId.value, localeCode.value)
    : ""
));
const machineOffline = computed(() => (
  multiMachineEnabled.value && memberIsRemote.value
  && (!machineChoice.value || machineChoice.value.online !== true)
));
const thread = computed(() => (props.scope ? props.store.pane(props.scope)?.thread ?? null : null));
const agentText = computed(() => {
  const value = thread.value;
  if (!value) return "—";
  return value.switchTarget?.agent?.trim() || value.executionDriver?.trim() || value.profileId?.trim() || "—";
});
const modelText = computed(() => {
  const value = thread.value;
  if (!value) return "—";
  const modelId = value.switchTarget?.model?.trim() || "";
  if (!modelId) return zh.value ? "默认" : "Default";
  const known = props.store.modelsFor(props.scope!).find((entry) => entry.modelId === modelId)?.name?.trim();
  return known || modelId;
});
const workspaceText = computed(() => {
  const value = thread.value;
  if (!value || !props.scope) return "—";
  const workspaceId = value.workspaceId?.trim() || "";
  if (!workspaceId) return zh.value ? "未指定" : "Unspecified";
  return props.store.workspacesFor(props.scope).find((entry) => entry.id === workspaceId)?.name?.trim() || workspaceId;
});

function close(): void {
  emit("close");
}

function onWindowKeydown(event: KeyboardEvent): void {
  if (event.key !== "Escape" || event.defaultPrevented) return;
  event.preventDefault();
  close();
}

onMounted(async () => {
  window.addEventListener("keydown", onWindowKeydown);
  if (props.templates === undefined && props.member.roleTemplateId && teamInstanceId.value) {
    try {
      const result = await listTeamTemplates(props.store, { instanceId: teamInstanceId.value });
      if (!disposed) serverTemplates.value = result.roles;
    } catch {
      // Builtin fallback still renders positioning; a deleted custom template stays absent.
    }
  }
  if (props.scope && !thread.value && typeof props.store.loadThread === "function") {
    try {
      await props.store.loadThread(props.scope);
    } catch (cause) {
      if (!disposed && memberIsRemote.value) loadError.value = teamRoleErrorText(cause, localeCode.value, rpcMessage(cause));
    }
  }
  if (props.scope && teamInstanceId.value && typeof props.store.loadInstanceWorkspaces === "function") {
    try {
      await props.store.loadInstanceWorkspaces(
        teamInstanceId.value,
        memberExecutionInstanceId.value || props.scope.instanceId,
      );
    } catch (cause) {
      // Fall back to the workspace id when the name cannot be loaded.
      if (!disposed && memberIsRemote.value && !loadError.value) {
        loadError.value = teamRoleErrorText(cause, localeCode.value, rpcMessage(cause));
      }
    }
  }
});

useModalA11y(dialogEl, close, {
  initialFocus: () => closeRef.value ?? dialogEl.value,
  onEscape: () => {
    close();
    return true;
  },
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onWindowKeydown);
  disposed = true;
  const target = props.returnFocus;
  if (target?.isConnected) {
    (target as HTMLElement).focus({ preventScroll: true });
  }
});
</script>

<template>
  <Teleport to="body">
    <div class="mri-layer" data-test="team-member-role-info-layer">
      <div class="mri-scrim" @click="close" />
      <section
        ref="dialogEl"
        class="mri-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="team-member-role-info-title"
        data-test="team-member-role-info-dialog"
        tabindex="-1"
      >
        <header class="mri-header">
          <h2 id="team-member-role-info-title" data-test="team-member-role-info-title">{{ tr("title") }}</h2>
          <button
            ref="closeRef"
            type="button"
            class="mri-close"
            data-test="team-member-role-info-close"
            :aria-label="tr('close')"
            :title="tr('close')"
            @click="close"
          ><X :size="18" aria-hidden="true" /></button>
        </header>
        <div class="mri-body thin-scroll">
          <p v-if="loadError" class="mri-error" role="alert" data-test="team-member-role-info-error">{{ loadError }}</p>
          <dl class="mri-list">
            <div class="mri-row">
              <dt>{{ tr("member") }}</dt>
              <dd data-test="team-member-role-info-name">{{ displayName }}</dd>
            </div>
            <div class="mri-row">
              <dt>{{ tr("role") }}</dt>
              <dd data-test="team-member-role-info-role">{{ roleName }}</dd>
            </div>
            <div class="mri-row">
              <dt>{{ tr("access") }}</dt>
              <dd class="mri-access" data-test="team-member-role-info-readonly" :data-readonly="readOnly ? 'true' : 'false'">
                <Lock v-if="readOnly" :size="14" aria-hidden="true" />
                <span>{{ readOnlyLabel }}</span>
              </dd>
            </div>
            <div v-if="positioning" class="mri-row">
              <dt>{{ tr("positioning") }}</dt>
              <dd data-test="team-member-role-info-positioning">{{ positioning }}</dd>
            </div>
            <div v-if="machineText" class="mri-row">
              <dt>{{ tr("machine") }}</dt>
              <dd class="mri-machine" data-test="team-member-role-info-machine">
                <WifiOff v-if="machineOffline" :size="13" data-test="team-member-role-info-offline" :aria-label="tr('remote.offline')" />
                <Monitor v-else :size="13" aria-hidden="true" />
                <span>{{ machineText }}</span>
              </dd>
            </div>
          </dl>
          <p class="mri-boundary" data-test="team-member-role-info-boundary">{{ boundary }}</p>
          <section class="mri-runtime" aria-labelledby="mri-runtime-title">
            <h3 id="mri-runtime-title">{{ tr("runtime") }}</h3>
            <dl class="mri-list">
              <div class="mri-row">
                <dt>{{ tr("agent") }}</dt>
                <dd data-test="team-member-role-info-agent">{{ agentText }}</dd>
              </div>
              <div class="mri-row">
                <dt>{{ tr("model") }}</dt>
                <dd data-test="team-member-role-info-model">{{ modelText }}</dd>
              </div>
              <div class="mri-row">
                <dt>{{ tr("workspace") }}</dt>
                <dd data-test="team-member-role-info-workspace">{{ workspaceText }}</dd>
              </div>
            </dl>
          </section>
        </div>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.mri-layer {
  position: fixed;
  inset: 0;
  z-index: 140;
  display: grid;
  place-items: center;
  padding: 1rem;
}
.mri-scrim { position: absolute; inset: 0; background: var(--scrim); }
.mri-dialog {
  position: relative;
  display: flex;
  width: min(30rem, calc(100vw - 2rem));
  max-height: min(calc(100dvh - 2rem), 38rem);
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--hairline);
  border-radius: var(--r-dialog);
  background: var(--raised);
  color: var(--fg);
  box-shadow: var(--shadow-press);
}
.mri-dialog:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.mri-header {
  display: flex;
  min-height: 3rem;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.5rem 0.5rem 0.5rem 1rem;
  border-bottom: 1px solid var(--hairline);
}
.mri-header h2 { margin: 0; font-size: 0.9375rem; font-weight: 650; }
.mri-close {
  display: inline-grid;
  width: 2.25rem;
  height: 2.25rem;
  place-items: center;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}
.mri-close:hover { background: var(--fill-hover); color: var(--fg); }
.mri-close:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.mri-body {
  display: grid;
  min-height: 0;
  gap: 0.75rem;
  overflow-y: auto;
  padding: 0.8125rem 1rem 1rem;
}
.mri-list { display: grid; gap: 0.5rem; margin: 0; }
.mri-row {
  display: grid;
  grid-template-columns: 5.5rem minmax(0, 1fr);
  gap: 0.625rem;
  align-items: start;
}
.mri-row dt { color: var(--fg-muted); font-size: 0.75rem; line-height: 1.5; }
.mri-row dd {
  min-width: 0;
  margin: 0;
  color: var(--fg);
  font-size: 0.75rem;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.mri-access { display: flex; align-items: center; gap: 0.3125rem; }
.mri-machine { display: flex; min-width: 0; align-items: flex-start; gap: 0.3125rem; }
.mri-machine svg { flex: none; margin-top: 0.1875rem; }
.mri-machine span { min-width: 0; overflow-wrap: anywhere; }
.mri-boundary {
  margin: 0;
  padding: 0.5625rem 0.625rem;
  border: 1px solid var(--hairline);
  border-radius: var(--r-btn);
  background: var(--surface);
  color: var(--fg-muted);
  font-size: 0.6875rem;
  line-height: 1.55;
}
.mri-runtime {
  display: grid;
  gap: 0.5rem;
  padding-top: 0.5rem;
  border-top: 1px solid var(--hairline);
}
.mri-runtime h3 {
  margin: 0;
  color: var(--fg-muted);
  font-size: 0.625rem;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
@media (max-width: 639px) {
  .mri-layer { padding: 0; place-items: stretch; }
  .mri-dialog {
    width: 100vw;
    max-width: 100vw;
    height: 100dvh;
    max-height: 100dvh;
    border: 0;
    border-radius: 0;
    box-shadow: none;
  }
  .mri-header {
    min-height: 44px;
    padding: env(safe-area-inset-top, 0px) 0.25rem 0 0.75rem;
  }
  .mri-close { width: 44px; height: 44px; }
  .mri-body { padding: 0.75rem; }
  .mri-row { grid-template-columns: 4.75rem minmax(0, 1fr); }
}
@media (pointer: coarse) {
  .mri-close { width: 44px; height: 44px; }
}
.mri-error {
  margin: 0;
  padding: 0.5rem 0.625rem;
  border: 1px solid var(--hairline);
  border-radius: var(--r-btn);
  color: rgb(var(--c-danger-text));
  font-size: 0.75rem;
  line-height: 1.45;
}
</style>
