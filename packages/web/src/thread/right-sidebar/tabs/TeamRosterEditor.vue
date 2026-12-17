<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  ArrowDown,
  ArrowUp,
  Check,
  GripVertical,
  Plus,
  RotateCcw,
  Undo2,
  X,
} from "lucide-vue-next";
import type { Member, Thread } from "@ganglion/xacpx-relay-protocol";
import { scopeKey, type ThreadEngine, type ThreadScope } from "../../store";
import { threadSettings } from "../../team-model";
import {
  TEAM_ROSTER_LIMIT,
  TEAM_ROSTER_RESPONSIBILITY_MAX,
  TEAM_ROSTER_TITLE_MAX,
  botRosterId,
  builtinTeamTemplates,
  normalizeRoster,
  normalizeTeamTemplates,
  pickLocalized,
  rosterEntriesFromFormation,
  rosterEntryFromTemplate,
  validateRoster,
  type TeamFormationView,
  type TeamRoleTemplateView,
  type TeamRosterEntry,
  type TeamTemplatesCatalog,
} from "../../team-roster-model";
import {
  buildRosterDevices,
  cloneRoster,
  diffRoster,
  moveRosterEntryToSlot,
  parseRosterDraft,
  rosterDraftStorageKey,
  serializeRosterDraft,
  shiftRosterEntry,
  type StoredRosterDraft,
} from "../../team-roster-draft";
import { botDisabled, threadProfileId } from "../../../lib/bot-group-api";
import { rpcCode, rpcMessage } from "../../../lib/workspace-files";

const props = withDefaults(defineProps<{
  store: ThreadEngine;
  scope: ThreadScope | null;
  thread: Thread;
  locale?: string;
}>(), {
  locale: "en",
});

const { t } = useI18n();
const rootEl = ref<HTMLElement | null>(null);
const uiLocale = computed(() => props.locale || "en");
const scopeKeyValue = computed(() => (props.scope ? scopeKey(props.scope) : ""));
const accountNamespace = computed(() => props.store.recentNamespace());
const storageKey = computed(() => {
  const scope = props.scope;
  if (!scope) return null;
  return rosterDraftStorageKey(accountNamespace.value, scope.instanceId, scope.threadId);
});

const savedRoster = computed<TeamRosterEntry[]>(() => normalizeRoster(threadSettings(props.thread).teamRoster));
const savedSignature = computed(() => JSON.stringify(savedRoster.value));
const lastSaved = ref<TeamRosterEntry[]>([]);
const draft = ref<TeamRosterEntry[]>([]);
/** Saved roster the current local draft was derived from; persisted for offline conflict checks. */
const draftBaseline = ref<TeamRosterEntry[] | null>(null);
const baselineKnown = ref(true);
const initialized = ref(false);
const saving = ref(false);
const error = ref("");
const success = ref("");
const restored = ref(false);
const conflict = ref(false);
const applyUndo = ref<{ before: TeamRosterEntry[] } | null>(null);
const past = ref<TeamRosterEntry[][]>([]);
const future = ref<TeamRosterEntry[][]>([]);
const liveMessage = ref("");
const templatesCatalog = ref<TeamTemplatesCatalog>(builtinTeamTemplates());
const previewTemplateId = ref<string | null>(null);
const templateFeedback = ref("");
const templateError = ref("");
const saveButton = ref<HTMLButtonElement | null>(null);
const addOpen = ref(false);
const botsOpen = ref(false);
const bots = ref<Thread[]>([]);
const botsLoading = ref(false);
const botsLoaded = ref(false);
const botsError = ref("");
const dragSession = ref<{
  entryId: string;
  deviceId: string;
  slot: number;
  pointerId: number;
  startY: number;
  moved: boolean;
  blockedDeviceId: string | null;
} | null>(null);
let responsibilityStart: TeamRosterEntry[] | null = null;
let initEpoch = 0;
let templatesEpoch = 0;
let botsEpoch = 0;
let writeEpoch = 0;
let disposed = false;

const currentInstanceName = computed(() => {
  const scope = props.scope;
  if (!scope) return "";
  const named = props.store.data.instanceNames[scope.instanceId];
  if (named) return named;
  const runtime = props.store.data.remoteInstances.find((entry) => entry.instanceId === scope.instanceId);
  return runtime?.name?.trim() || "";
});

const devices = computed(() => {
  const scope = props.scope;
  if (!scope) return [];
  return buildRosterDevices(props.store.data.remoteInstances, scope.instanceId, currentInstanceName.value);
});
const currentDevice = computed(() => devices.value[0] ?? null);

const groupMembers = computed<Member[]>(() => {
  const kind = props.thread.kind;
  if (kind !== "group" && kind !== "topic") return [];
  const members = props.scope ? props.store.pane(props.scope)?.members ?? [] : [];
  return members.filter((member) => {
    if (member.role === "observer" || member.enabled === false) return false;
    const phase = (member as Member & { removalPhase?: unknown }).removalPhase;
    return !(typeof phase === "string" && ["deleting", "indeterminate", "retired", "removing", "removed"].includes(phase));
  });
});
const activeMemberIds = computed(() => new Set(groupMembers.value.map((member) => member.id)));
const membersAuthoritative = computed(() => {
  if (!props.scope) return true;
  const pane = props.store.pane(props.scope);
  return Boolean(pane?.membersLoaded) || groupMembers.value.length > 0;
});
const membersLoading = computed(() => Boolean(props.scope && props.store.pane(props.scope)?.membersLoading));
const staleBindings = computed(() => draft.value.filter((entry) => Boolean(entry.memberId && !activeMemberIds.value.has(entry.memberId))));

const leadMember = computed<Member | undefined>(() => (
  (props.scope ? props.store.pane(props.scope)?.members ?? [] : [])
    .find((member) => member.role === "lead" && member.enabled !== false)
));
const leadTarget = computed(() => leadMember.value?.profileId || props.thread.switchTarget?.agent || "");
const leadLabel = computed(() => (
  leadTarget.value
    ? t("team.editor.leadModel", { target: `@${leadTarget.value}` })
    : t("team.editor.leadAuto")
));
const leadHint = computed(() => (
  leadMember.value ? t("team.editor.leadMemberHint") : t("team.editor.leadAutoHint")
));
const conversationTitle = computed(() => props.thread.title?.trim() || t("team.editor.untitledConversation"));
const conversationKind = computed(() => t(`team.editor.kind.${props.thread.kind}`));

const templates = computed(() => {
  const catalog = templatesCatalog.value;
  return catalog.templates.length ? catalog.templates : builtinTeamTemplates().templates;
});
const formations = computed(() => {
  const catalog = templatesCatalog.value;
  return catalog.formations.length ? catalog.formations : builtinTeamTemplates().formations;
});
const recommendedFormations = computed(() => {
  const preferred = ["fast-pair", "dev-test", "standard-dev"];
  const all = formations.value;
  const ordered = [
    ...preferred.flatMap((id) => {
      const found = all.find((formation) => formation.id === id);
      return found ? [found] : [];
    }),
    ...all.filter((formation) => !preferred.includes(formation.id)),
  ];
  return ordered.slice(0, 3);
});
const previewFormation = computed<TeamFormationView | null>(() => {
  const id = previewTemplateId.value;
  return id ? formations.value.find((formation) => formation.id === id) ?? null : null;
});
const previewRoles = computed(() => (previewFormation.value?.roles ?? []).map((role, index) => ({
  key: `${role.id || role.templateId}-${index}`,
  title: pickLocalized(role.title, uiLocale.value),
  responsibility: pickLocalized(role.responsibility, uiLocale.value),
})));

const diff = computed(() => diffRoster(lastSaved.value, draft.value));
const dirty = computed(() => diff.value.total > 0);
const atLimit = computed(() => draft.value.length >= TEAM_ROSTER_LIMIT);
const savedIds = computed(() => new Set(lastSaved.value.map((entry) => entry.id)));
const editedIds = computed(() => new Set(diff.value.edited.map((entry) => entry.id)));
const pendingLines = computed(() => {
  const lines: Array<{ key: string; text: string; tone?: "danger" }> = [];
  for (const entry of diff.value.added) lines.push({ key: `add-${entry.id}`, text: t("team.editor.addedLine", { title: entry.title }) });
  for (const entry of diff.value.removed) lines.push({ key: `remove-${entry.id}`, text: t("team.editor.removedLine", { title: entry.title }), tone: "danger" });
  for (const entry of diff.value.edited) lines.push({ key: `edit-${entry.id}`, text: t("team.editor.editedLine", { title: entry.after.title }) });
  if (diff.value.reordered) {
    lines.push({
      key: "reorder",
      text: t("team.editor.reorderLine", { device: currentDeviceLabel.value }),
    });
  }
  return lines;
});
const applyLabel = computed(() => {
  if (!dirty.value) return t("team.editor.applyIdle");
  return diff.value.total === 1
    ? t("team.editor.applyOne")
    : t("team.editor.applyMany", { count: diff.value.total });
});

function pickText(text: { zh: string; en: string } | undefined): string {
  return pickLocalized(text, uiLocale.value);
}

function formationTitle(formation: TeamFormationView): string {
  return pickText(formation.name);
}

function formationDescription(formation: TeamFormationView): string {
  return pickText(formation.description);
}

function deviceName(device: { id: string; name: string; current: boolean }): string {
  if (device.current) {
    const name = device.name?.trim();
    return name && name !== device.id
      ? `${t("team.editor.deviceCurrent")} · ${name}`
      : t("team.editor.deviceCurrent");
  }
  return device.name?.trim() || device.id;
}
const currentDeviceLabel = computed(() => (
  currentDevice.value ? deviceName(currentDevice.value) : t("team.editor.deviceCurrent")
));

function deviceReason(reason: "offline" | "remote-unverified" | undefined): string {
  if (reason === "offline") return t("team.editor.deviceOfflineReason");
  return t("team.editor.deviceRemoteReason");
}

function entryTitle(id: string): string {
  return draft.value.find((entry) => entry.id === id)?.title || id;
}

function isPartnerEntry(entry: TeamRosterEntry): boolean {
  return entry.id.startsWith("bot-") && !entry.memberId;
}

function botAdded(bot: Thread): boolean {
  const base = botRosterId(bot.id, new Set());
  return draft.value.some((entry) => entry.id === base || entry.id.startsWith(`${base}-`));
}

function groupMemberAdded(member: Member): boolean {
  const base = botRosterId(member.id, new Set());
  return draft.value.some((entry) => entry.memberId === member.id
    || entry.id === base || entry.id.startsWith(`${base}-`));
}

function memberTitle(member: Member): string {
  const direct = props.scope
    ? [...props.store.threadsForKinds(props.scope.instanceId, ["direct"]), ...bots.value]
      .find((bot) => threadProfileId(bot) === member.profileId && bot.status !== "deleted")
    : undefined;
  return (direct?.title?.trim() || member.profileId || member.id).slice(0, TEAM_ROSTER_TITLE_MAX);
}

function memberResponsibility(title: string): string {
  const text = uiLocale.value.toLowerCase().startsWith("zh")
    ? `本会话成员“${title}”，添加后直接绑定到该成员执行。`
    : `Member of this conversation “${title}”; adding binds the role directly to this member's execution.`;
  return text.slice(0, TEAM_ROSTER_RESPONSIBILITY_MAX);
}

function partnerResponsibility(title: string): string {
  const text = uiLocale.value.toLowerCase().startsWith("zh")
    ? `从本地伙伴“${title}”导入的角色，在任务匹配时把它的专长纳入团队。`
    : `Role imported from local Bot partner “${title}”; bring its strengths into the team when a task fits.`;
  return text.slice(0, TEAM_ROSTER_RESPONSIBILITY_MAX);
}

function validationText(reason: "limit" | "title" | "responsibility" | "id"): string {
  if (reason === "limit") return t("team.roster.limit", { max: TEAM_ROSTER_LIMIT });
  if (reason === "title") return t("team.roster.titleTooLong", { max: TEAM_ROSTER_TITLE_MAX });
  return t("team.roster.responsibilityRequired", { max: TEAM_ROSTER_RESPONSIBILITY_MAX });
}

function memberBindingAvailable(entry: TeamRosterEntry): boolean {
  if (!entry.memberId) return true;
  if (!membersAuthoritative.value) return true;
  return activeMemberIds.value.has(entry.memberId);
}

function readStoredDraft(): StoredRosterDraft | null {
  const key = storageKey.value;
  if (!key) return null;
  try {
    return parseRosterDraft(window.localStorage.getItem(key));
  } catch {
    return null;
  }
}

function writeStoredDraft(): void {
  const key = storageKey.value;
  if (!key) return;
  try {
    window.localStorage.setItem(key, serializeRosterDraft(draft.value, draftBaseline.value));
  } catch {
    // Storage can be unavailable (quota/private mode); the in-memory draft still works.
  }
}

function clearStoredDraft(): void {
  const key = storageKey.value;
  if (!key) return;
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Storage can be unavailable (quota/private mode).
  }
}

function clearDraftStorage(): void {
  draftBaseline.value = null;
  baselineKnown.value = true;
  clearStoredDraft();
}

function persistDraft(): void {
  if (!initialized.value) return;
  const changed = diffRoster(lastSaved.value, draft.value).total > 0;
  if (!changed) {
    clearDraftStorage();
    return;
  }
  if (baselineKnown.value && draftBaseline.value === null) {
    draftBaseline.value = cloneRoster(lastSaved.value);
  }
  writeStoredDraft();
}

function pushDraftHistory(before: TeamRosterEntry[]): void {
  past.value = [...past.value.slice(-29), before];
  future.value = [];
}

function commitDraft(next: readonly TeamRosterEntry[], options: { record?: boolean; message?: string } = {}): boolean {
  if (saving.value) return false;
  const before = cloneRoster(draft.value);
  const candidate = cloneRoster(next);
  if (JSON.stringify(before) === JSON.stringify(candidate)) return false;
  if (options.record !== false) pushDraftHistory(before);
  draft.value = candidate;
  error.value = "";
  success.value = "";
  restored.value = false;
  applyUndo.value = null;
  templateFeedback.value = "";
  templateError.value = "";
  liveMessage.value = options.message ?? "";
  persistDraft();
  return true;
}

function formationButton(formationId: string): HTMLElement | null {
  return Array.from(rootEl.value?.querySelectorAll<HTMLElement>('[data-test^="team-roster-formation-"]') ?? [])
    .find((button) => button.dataset.test === `team-roster-formation-${formationId}`) ?? null;
}

function closePreview(): void {
  const formationId = previewTemplateId.value;
  previewTemplateId.value = null;
  templateError.value = "";
  templateFeedback.value = "";
  if (formationId) void nextTick(() => formationButton(formationId)?.focus());
}

function togglePreview(formationId: string): void {
  templateError.value = "";
  templateFeedback.value = "";
  previewTemplateId.value = previewTemplateId.value === formationId ? null : formationId;
}

function focusApplyAfterTemplate(): void {
  void nextTick(() => {
    const save = saveButton.value;
    if (!save || save.disabled) return;
    const reduced = typeof window.matchMedia === "function"
      && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    save.scrollIntoView?.({ block: "nearest", inline: "nearest", behavior: reduced ? "auto" : "smooth" });
    save.focus({ preventScroll: true });
  });
}

function useTemplate(formation: TeamFormationView): void {
  if (saving.value) return;
  templateError.value = "";
  templateFeedback.value = "";
  const incoming = rosterEntriesFromFormation(formation, uiLocale.value);
  const existing = new Set(draft.value.map((entry) => entry.id));
  const additions = incoming.filter((entry) => !existing.has(entry.id));
  if (!additions.length) {
    templateFeedback.value = t("team.editor.templateAlreadyAdded");
    return;
  }
  const next = [...cloneRoster(draft.value), ...additions];
  if (next.length > TEAM_ROSTER_LIMIT) {
    templateError.value = validationText("limit");
    return;
  }
  if (!commitDraft(next, { record: true })) return;
  previewTemplateId.value = null;
  success.value = t("team.editor.templateAdded", { count: additions.length, name: formationTitle(formation) });
  focusApplyAfterTemplate();
}

function templateRoleSelected(template: TeamRoleTemplateView): boolean {
  return draft.value.some((entry) => entry.id === template.id || entry.templateId === template.id);
}

function toggleRoleTemplate(template: TeamRoleTemplateView): void {
  if (saving.value) return;
  if (templateRoleSelected(template)) {
    const next = draft.value.filter((entry) => entry.id !== template.id && entry.templateId !== template.id);
    commitDraft(next, { record: true });
    return;
  }
  if (atLimit.value) {
    error.value = validationText("limit");
    success.value = "";
    return;
  }
  commitDraft([...cloneRoster(draft.value), rosterEntryFromTemplate(template, uiLocale.value)], { record: true });
}

function addPartner(bot: Thread): void {
  if (saving.value || botAdded(bot)) return;
  if (atLimit.value) {
    error.value = validationText("limit");
    success.value = "";
    return;
  }
  const title = (bot.title?.trim() || bot.id).slice(0, TEAM_ROSTER_TITLE_MAX);
  const taken = new Set(draft.value.map((entry) => entry.id));
  const entry: TeamRosterEntry = {
    id: botRosterId(bot.id, taken),
    title,
    responsibility: partnerResponsibility(title),
  };
  commitDraft([...cloneRoster(draft.value), entry], { record: true });
}

function addGroupMember(member: Member): void {
  if (saving.value || groupMemberAdded(member)) return;
  if (atLimit.value) {
    error.value = validationText("limit");
    success.value = "";
    return;
  }
  const title = memberTitle(member);
  const taken = new Set(draft.value.map((entry) => entry.id));
  const entry: TeamRosterEntry = {
    id: botRosterId(member.id, taken),
    title,
    responsibility: memberResponsibility(title),
    memberId: member.id,
  };
  commitDraft([...cloneRoster(draft.value), entry], { record: true });
}

function removeEntry(entryId: string): void {
  if (saving.value) return;
  commitDraft(draft.value.filter((entry) => entry.id !== entryId), { record: true });
}

function clearDraft(): void {
  if (saving.value || !draft.value.length) return;
  commitDraft([], { record: true });
}

async function toggleBots(): Promise<void> {
  if (botsOpen.value) {
    botsOpen.value = false;
    return;
  }
  botsOpen.value = true;
  if (botsLoaded.value || botsLoading.value) return;
  const scope = props.scope;
  if (!scope) return;
  const key = scopeKeyValue.value;
  const epoch = ++botsEpoch;
  const scopeAtStart = initEpoch;
  botsLoading.value = true;
  botsError.value = "";
  const routing = props.store.isConfirmedRelay() ? { instanceId: scope.instanceId } : undefined;
  try {
    const result = await props.store.rpc<{ items?: Thread[] }>("threads.list", {
      instanceId: scope.instanceId,
      kind: "direct",
      limit: 100,
    }, routing);
    if (disposed || epoch !== botsEpoch || scopeAtStart !== initEpoch || (props.scope ? scopeKey(props.scope) !== key : true)) return;
    const items = Array.isArray(result?.items) ? result.items : [];
    bots.value = items.filter((entry) => Boolean(entry)
      && entry.id !== scope.threadId
      && entry.kind === "direct"
      && entry.status !== "archived"
      && entry.status !== "deleted"
      && entry.status !== "deleting"
      && !(entry.executionInstanceId && entry.executionInstanceId !== scope.instanceId)
      && !botDisabled(entry, []));
    botsLoaded.value = true;
  } catch (err) {
    if (disposed || epoch !== botsEpoch || scopeAtStart !== initEpoch) return;
    botsError.value = rpcMessage(err) || t("team.roster.botsFailed");
  } finally {
    if (!disposed && epoch === botsEpoch && scopeAtStart === initEpoch) botsLoading.value = false;
  }
}

function onResponsibilityFocus(): void {
  responsibilityStart = cloneRoster(draft.value);
}

function onResponsibilityInput(entryId: string, event: Event): void {
  if (saving.value) return;
  const value = (event.target as HTMLInputElement).value;
  draft.value = draft.value.map((entry) => (entry.id === entryId ? { ...entry, responsibility: value } : entry));
  error.value = "";
  success.value = "";
  restored.value = false;
  applyUndo.value = null;
  persistDraft();
}

function onResponsibilityCommit(): void {
  const before = responsibilityStart;
  responsibilityStart = null;
  if (!before) return;
  if (JSON.stringify(before) !== JSON.stringify(draft.value)) {
    past.value = [...past.value.slice(-29), before];
    future.value = [];
  }
}

function undoDraft(): void {
  if (saving.value || !past.value.length) return;
  const previous = past.value[past.value.length - 1]!;
  future.value = [...future.value, cloneRoster(draft.value)];
  past.value = past.value.slice(0, -1);
  draft.value = cloneRoster(previous);
  error.value = "";
  success.value = "";
  restored.value = false;
  applyUndo.value = null;
  liveMessage.value = t("team.editor.undoDraft");
  persistDraft();
}

function redoDraft(): void {
  if (saving.value || !future.value.length) return;
  const next = future.value[future.value.length - 1]!;
  past.value = [...past.value.slice(-29), cloneRoster(draft.value)];
  future.value = future.value.slice(0, -1);
  draft.value = cloneRoster(next);
  error.value = "";
  success.value = "";
  restored.value = false;
  applyUndo.value = null;
  liveMessage.value = t("team.editor.redoDraft");
  persistDraft();
}

async function loadTemplates(scope: ThreadScope): Promise<void> {
  const epoch = ++templatesEpoch;
  const scopeAtStart = initEpoch;
  const key = scopeKeyValue.value;
  const routing = props.store.isConfirmedRelay() ? { instanceId: scope.instanceId } : undefined;
  try {
    const result = await props.store.rpc<unknown>("plugin.team.templates.list", {
      instanceId: scope.instanceId,
    }, routing);
    if (disposed || epoch !== templatesEpoch || scopeAtStart !== initEpoch || (props.scope && scopeKey(props.scope) !== key)) return;
    const catalog = normalizeTeamTemplates(result);
    if (catalog) templatesCatalog.value = catalog;
  } catch {
    if (disposed || epoch !== templatesEpoch || scopeAtStart !== initEpoch) return;
    // Older backends answer `unknown-rpc`: keep the built-in catalog quietly.
  }
}

function initialize(): void {
  initEpoch += 1;
  templatesEpoch += 1;
  botsEpoch += 1;
  writeEpoch += 1;
  cleanupDragListeners();
  dragSession.value = null;
  initialized.value = false;
  saving.value = false;
  error.value = "";
  success.value = "";
  restored.value = false;
  conflict.value = false;
  applyUndo.value = null;
  past.value = [];
  future.value = [];
  liveMessage.value = "";
  templatesCatalog.value = builtinTeamTemplates();
  previewTemplateId.value = null;
  addOpen.value = false;
  botsOpen.value = false;
  bots.value = [];
  botsLoading.value = false;
  botsLoaded.value = false;
  botsError.value = "";
  responsibilityStart = null;
  draftBaseline.value = null;
  baselineKnown.value = true;
  const saved = cloneRoster(savedRoster.value);
  lastSaved.value = saved;
  draft.value = saved;
  const stored = readStoredDraft();
  if (stored && diffRoster(saved, stored.roster).total > 0) {
    draft.value = stored.roster;
    restored.value = true;
    if (stored.baseline) {
      draftBaseline.value = cloneRoster(stored.baseline);
      baselineKnown.value = true;
      if (diffRoster(stored.baseline, saved).total > 0) conflict.value = true;
    } else {
      // Legacy v1 drafts carry no saved baseline, so we cannot prove they
      // apply cleanly over the current server copy; ask before overwriting.
      draftBaseline.value = null;
      baselineKnown.value = false;
      conflict.value = true;
    }
  } else if (stored) {
    clearDraftStorage();
  }
  initialized.value = true;
  if (props.scope) void loadTemplates(props.scope);
}

const editorIdentity = computed(() => `${accountNamespace.value ?? ""}|${scopeKeyValue.value}|${props.thread.id}`);
watch(
  editorIdentity,
  () => { initialize(); },
  { immediate: true },
);

watch(savedSignature, () => {
  if (!initialized.value) return;
  const next = cloneRoster(savedRoster.value);
  if (JSON.stringify(next) === JSON.stringify(lastSaved.value)) return;
  const previous = lastSaved.value;
  lastSaved.value = next;
  if (saving.value) return;
  if (diffRoster(previous, draft.value).total === 0) {
    draft.value = next;
    past.value = [];
    future.value = [];
    conflict.value = false;
    restored.value = false;
    success.value = "";
    applyUndo.value = null;
    clearDraftStorage();
    return;
  }
  if (diffRoster(next, draft.value).total === 0) {
    past.value = [];
    future.value = [];
    conflict.value = false;
    restored.value = false;
    applyUndo.value = null;
    clearDraftStorage();
    return;
  }
  conflict.value = true;
  applyUndo.value = null;
  if (baselineKnown.value && draftBaseline.value === null) {
    draftBaseline.value = cloneRoster(previous);
  }
  persistDraft();
});

async function applyTarget(targetRoster: TeamRosterEntry[], options: { undoBefore?: TeamRosterEntry[]; successText: string }): Promise<void> {
  if (saving.value) return;
  const validation = validateRoster(targetRoster);
  if (!validation.ok) {
    error.value = validationText(validation.reason);
    success.value = "";
    return;
  }
  const scope = props.scope;
  if (!scope) return;
  const key = scopeKey(scope);
  const scopeAtStart = initEpoch;
  const epoch = ++writeEpoch;
  const before = options.undoBefore ?? cloneRoster(lastSaved.value);
  const normalized = cloneRoster(validation.roster);
  const invalidBindings = normalized.filter((entry) => !memberBindingAvailable(entry));
  if (invalidBindings.length) {
    error.value = t("team.editor.invalidBindingApply", { count: invalidBindings.length });
    success.value = "";
    return;
  }
  if (baselineKnown.value && draftBaseline.value === null && diffRoster(lastSaved.value, normalized).total > 0) {
    draftBaseline.value = cloneRoster(lastSaved.value);
  }
  applyUndo.value = null;
  draft.value = normalized;
  saving.value = true;
  error.value = "";
  success.value = "";
  conflict.value = false;
  try {
    await props.store.updateThread(scope, {
      expectedRevision: props.thread.revision,
      settings: { teamRoster: normalized } as never,
    });
    if (disposed || epoch !== writeEpoch || scopeAtStart !== initEpoch || (props.scope ? scopeKey(props.scope) !== key : true)) return;
    lastSaved.value = cloneRoster(normalized);
    draft.value = cloneRoster(normalized);
    past.value = [];
    future.value = [];
    restored.value = false;
    conflict.value = false;
    clearDraftStorage();
    const changed = diffRoster(before, normalized).total > 0;
    applyUndo.value = changed && options.undoBefore === undefined ? { before: cloneRoster(before) } : null;
    success.value = options.successText;
  } catch (err) {
    if (disposed || epoch !== writeEpoch || scopeAtStart !== initEpoch || (props.scope ? scopeKey(props.scope) !== key : true)) return;
    if (rpcCode(err) === "revision-conflict") {
      await props.store.loadThread(scope).catch(() => undefined);
      if (disposed || epoch !== writeEpoch || scopeAtStart !== initEpoch) return;
      conflict.value = true;
      applyUndo.value = null;
      const latest = cloneRoster(savedRoster.value);
      lastSaved.value = latest;
      persistDraft();
    } else {
      error.value = rpcMessage(err) || t("team.roster.saveFailed");
      persistDraft();
    }
  } finally {
    if (!disposed && epoch === writeEpoch && scopeAtStart === initEpoch) saving.value = false;
  }
}

async function applyDraft(): Promise<void> {
  if (conflict.value) return;
  await applyTarget(draft.value, { successText: t("team.roster.saved") });
}

async function reapplyToLatest(): Promise<void> {
  await applyTarget(draft.value, { successText: t("team.roster.saved") });
}

async function undoApply(): Promise<void> {
  const undo = applyUndo.value;
  if (!undo || saving.value || conflict.value) return;
  if (diffRoster(lastSaved.value, draft.value).total > 0) return;
  await applyTarget(undo.before, {
    undoBefore: cloneRoster(lastSaved.value),
    successText: t("team.editor.appliedUndone"),
  });
}

function reloadLatest(): void {
  if (saving.value) return;
  const latest = cloneRoster(savedRoster.value);
  lastSaved.value = latest;
  draft.value = cloneRoster(latest);
  past.value = [];
  future.value = [];
  conflict.value = false;
  restored.value = false;
  error.value = "";
  success.value = t("team.editor.conflictReloaded");
  applyUndo.value = null;
  clearDraftStorage();
}

function discardDraft(): void {
  if (saving.value) return;
  const latest = cloneRoster(lastSaved.value);
  draft.value = latest;
  past.value = [];
  future.value = [];
  conflict.value = false;
  restored.value = false;
  error.value = "";
  success.value = t("team.editor.draftDiscarded");
  applyUndo.value = null;
  clearDraftStorage();
}

function rebindMember(entryId: string, event: Event): void {
  if (saving.value) return;
  const memberId = (event.target as HTMLSelectElement).value;
  if (!memberId || !activeMemberIds.value.has(memberId)) return;
  const current = draft.value.find((entry) => entry.id === entryId);
  if (!current || current.memberId === memberId) return;
  commitDraft(draft.value.map((entry) => (entry.id === entryId ? { ...entry, memberId } : entry)), { record: true });
}

function unbindMember(entryId: string): void {
  if (saving.value) return;
  const next = draft.value.map((entry) => {
    if (entry.id !== entryId) return entry;
    const { memberId: _memberId, ...rest } = entry;
    return rest;
  });
  commitDraft(next, { record: true });
}

function findGroupElement(deviceId: string): HTMLElement | null {
  const groups = rootEl.value?.querySelectorAll<HTMLElement>("[data-team-device-group]");
  if (!groups) return null;
  for (const group of Array.from(groups)) {
    if (group.dataset.teamDeviceGroup === deviceId) return group;
  }
  return null;
}

function dropPosition(entry: TeamRosterEntry): "" | "before" | "after" {
  const session = dragSession.value;
  if (!session || session.entryId === entry.id) return "";
  if (!currentDevice.value || session.deviceId !== currentDevice.value.id) return "";
  const remaining = draft.value.filter((item) => item.id !== session.entryId);
  const index = remaining.findIndex((item) => item.id === entry.id);
  if (index < 0) return "";
  if (index === session.slot) return "before";
  if (session.slot === remaining.length && index === remaining.length - 1) return "after";
  return "";
}

function cleanupDragListeners(): void {
  window.removeEventListener("pointermove", onDragPointerMove);
  window.removeEventListener("pointerup", onDragPointerUp);
  window.removeEventListener("pointercancel", onDragPointerCancel);
  window.removeEventListener("keydown", onDragKeydown);
}

function onDragKeydown(event: KeyboardEvent): void {
  const session = dragSession.value;
  if (!session) return;
  if (event.key === "Escape") {
    event.preventDefault();
    finishDrag(false);
    return;
  }
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    finishDrag(true);
  }
}

function onDragPointerMove(event: PointerEvent): void {
  const session = dragSession.value;
  if (!session || event.pointerId !== session.pointerId) return;
  if (event.cancelable) event.preventDefault();
  const moved = session.moved || Math.abs(event.clientY - session.startY) > 3;
  const element = typeof document.elementFromPoint === "function"
    ? document.elementFromPoint(event.clientX, event.clientY)
    : null;
  const hoveredGroup = (element?.closest?.("[data-team-device-group]") as HTMLElement | null) ?? null;
  const hoveredDeviceId = hoveredGroup?.dataset.teamDeviceGroup ?? null;
  if (hoveredDeviceId && hoveredDeviceId !== session.deviceId) {
    const device = devices.value.find((entry) => entry.id === hoveredDeviceId);
    const label = device ? deviceName(device) : hoveredDeviceId;
    const reason = device ? deviceReason(device.reason) : t("team.editor.deviceRemoteReason");
    dragSession.value = { ...session, moved, blockedDeviceId: hoveredDeviceId };
    if (session.blockedDeviceId !== hoveredDeviceId || !session.moved) {
      liveMessage.value = t("team.editor.liveDragBlocked", {
        title: entryTitle(session.entryId),
        device: label,
        reason,
      });
    }
    return;
  }
  const group = findGroupElement(session.deviceId);
  if (!group) return;
  const items = Array.from(group.querySelectorAll<HTMLElement>("[data-team-drag-item]"))
    .filter((element) => element.dataset.entryId !== session.entryId);
  let slot = items.length;
  for (let index = 0; index < items.length; index += 1) {
    const rect = items[index]!.getBoundingClientRect();
    if (event.clientY < rect.top + rect.height / 2) {
      slot = index;
      break;
    }
  }
  dragSession.value = { ...session, slot, moved, blockedDeviceId: null };
  if (!moved) return;
  const title = entryTitle(session.entryId);
  if (slot < items.length) {
    const targetId = items[slot]?.dataset.entryId ?? "";
    liveMessage.value = t("team.editor.liveDragBefore", { title, target: entryTitle(targetId) });
  } else {
    liveMessage.value = t("team.editor.liveDragEnd", { title });
  }
}

function onDragPointerUp(event: PointerEvent): void {
  const session = dragSession.value;
  if (!session || event.pointerId !== session.pointerId) return;
  finishDrag(true);
}

function onDragPointerCancel(event: PointerEvent): void {
  const session = dragSession.value;
  if (!session || event.pointerId !== session.pointerId) return;
  finishDrag(false);
}

function finishDrag(drop: boolean): void {
  const session = dragSession.value;
  if (!session) return;
  const title = entryTitle(session.entryId);
  cleanupDragListeners();
  dragSession.value = null;
  if (!drop) {
    liveMessage.value = t("team.editor.liveDragCancel", { title });
    return;
  }
  if (session.blockedDeviceId) {
    const device = devices.value.find((entry) => entry.id === session.blockedDeviceId);
    const label = device ? deviceName(device) : session.blockedDeviceId;
    const reason = device ? deviceReason(device.reason) : t("team.editor.deviceRemoteReason");
    liveMessage.value = t("team.editor.liveDragBlocked", { title, device: label, reason });
    return;
  }
  if (!session.moved) return;
  const next = moveRosterEntryToSlot(draft.value, session.entryId, session.slot);
  if (commitDraft(next, { record: true })) {
    const position = next.findIndex((entry) => entry.id === session.entryId) + 1;
    liveMessage.value = t("team.editor.liveMoved", { title, position, total: next.length });
  }
}

function startDrag(event: PointerEvent, entry: TeamRosterEntry): void {
  if (saving.value || dragSession.value) return;
  if (event.pointerType === "mouse" && event.button !== 0) return;
  if (draft.value.length <= 1) return;
  const device = currentDevice.value;
  if (!device) return;
  (event.currentTarget as HTMLElement | null)?.focus?.();
  event.preventDefault();
  const index = draft.value.findIndex((item) => item.id === entry.id);
  dragSession.value = {
    entryId: entry.id,
    deviceId: device.id,
    slot: index < 0 ? 0 : index,
    pointerId: event.pointerId,
    startY: event.clientY,
    moved: false,
    blockedDeviceId: null,
  };
  liveMessage.value = t("team.editor.liveDragStart", {
    title: entry.title,
    device: deviceName(device),
  });
  window.addEventListener("pointermove", onDragPointerMove, { passive: false });
  window.addEventListener("pointerup", onDragPointerUp);
  window.addEventListener("pointercancel", onDragPointerCancel);
  window.addEventListener("keydown", onDragKeydown);
}

function focusHandle(entryId: string): void {
  const items = rootEl.value?.querySelectorAll<HTMLElement>("[data-team-drag-item]");
  const target = items
    ? Array.from(items).find((item) => item.dataset.entryId === entryId)?.querySelector<HTMLElement>('[data-test="team-roster-drag-handle"]')
    : null;
  target?.focus?.();
}

function shiftEntry(entry: TeamRosterEntry, delta: -1 | 1): void {
  if (saving.value) return;
  const from = draft.value.findIndex((item) => item.id === entry.id);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= draft.value.length) {
    liveMessage.value = t("team.editor.liveMoveEdge", { title: entry.title });
    return;
  }
  const next = shiftRosterEntry(draft.value, entry.id, delta);
  if (commitDraft(next, { record: true })) {
    liveMessage.value = t("team.editor.liveMoved", {
      title: entry.title,
      position: to + 1,
      total: next.length,
    });
    void nextTick(() => focusHandle(entry.id));
  }
}

function onHandleKeydown(event: KeyboardEvent, entry: TeamRosterEntry): void {
  if (event.key === "ArrowUp") {
    event.preventDefault();
    shiftEntry(entry, -1);
  } else if (event.key === "ArrowDown") {
    event.preventDefault();
    shiftEntry(entry, 1);
  }
}

function onBeforeUnmountCleanup(): void {
  disposed = true;
  initEpoch += 1;
  templatesEpoch += 1;
  botsEpoch += 1;
  writeEpoch += 1;
  cleanupDragListeners();
}

onBeforeUnmount(onBeforeUnmountCleanup);
</script>

<template>
  <section ref="rootEl" class="tr-editor" data-test="team-roster">
    <header class="tr-context" data-test="team-roster-conversation">
      <div class="tr-context-main">
        <span class="tr-eyebrow">{{ t("team.editor.conversation") }}</span>
        <strong class="tr-conversation-title">{{ conversationTitle }}</strong>
        <span class="tr-kind">{{ conversationKind }}</span>
      </div>
      <div class="tr-lead" data-test="team-roster-lead">
        <span class="tr-lead-badge">{{ t("team.editor.lead") }}</span>
        <span class="tr-lead-text">
          <strong>{{ leadLabel }}</strong>
          <span>{{ leadHint }}</span>
        </span>
      </div>
    </header>

    <div class="tr-toolbar">
      <div class="tr-toolbar-title">
        <h3>{{ t("team.roster.title") }}</h3>
        <span class="tr-count" data-test="team-roster-count">{{ t("team.roster.count", { count: draft.length, max: TEAM_ROSTER_LIMIT }) }}</span>
      </div>
      <div class="tr-toolbar-actions">
        <button
          v-if="past.length"
          type="button"
          class="tr-icon-button"
          data-test="team-roster-undo"
          :disabled="saving"
          :aria-label="t('team.editor.undoDraft')"
          :title="t('team.editor.undoDraft')"
          @click="undoDraft"
        >
          <Undo2 :size="14" />
        </button>
        <button
          v-if="future.length"
          type="button"
          class="tr-icon-button"
          data-test="team-roster-redo"
          :disabled="saving"
          :aria-label="t('team.editor.redoDraft')"
          :title="t('team.editor.redoDraft')"
          @click="redoDraft"
        >
          <RotateCcw :size="14" />
        </button>
        <button
          type="button"
          class="tr-icon-button tr-add-trigger"
          data-test="team-roster-add-open"
          :aria-expanded="addOpen"
          :aria-label="t('team.editor.addMember')"
          :title="t('team.editor.addMember')"
          :disabled="saving || atLimit"
          @click="addOpen = !addOpen"
        >
          <Plus :size="14" />
          <span>{{ t('team.editor.addMember') }}</span>
        </button>
      </div>
    </div>

    <p v-if="restored" class="tr-status tr-status--restored" data-test="team-roster-draft-restored" role="status">
      {{ t("team.editor.draftRestored") }}
    </p>

    <div v-if="addOpen" class="tr-add-panel" data-test="team-roster-add-panel">
      <header class="tr-section-head">
        <strong>{{ t("team.editor.addPanelTitle") }}</strong>
        <button
          type="button"
          class="tr-icon-button"
          data-test="team-roster-add-close"
          :aria-label="t('team.editor.addPanelClose')"
          :title="t('team.editor.addPanelClose')"
          @click="addOpen = false"
        >
          <X :size="14" />
        </button>
      </header>
      <p class="tr-hint">{{ t("team.editor.addRolesHint") }}</p>
      <div class="tr-chip-grid" data-test="team-roster-templates">
        <button
          v-for="template in templates"
          :key="template.id"
          type="button"
          class="tr-chip"
          :class="{ 'is-selected': templateRoleSelected(template) }"
          :aria-pressed="templateRoleSelected(template)"
          :data-test="`team-roster-template-${template.id}`"
          :disabled="saving"
          :title="pickText(template.description)"
          @click="toggleRoleTemplate(template)"
        >
          <Check v-if="templateRoleSelected(template)" :size="12" />
          <span>{{ pickText(template.name) }}</span>
        </button>
      </div>

      <div v-if="groupMembers.length" class="tr-add-subsection" data-test="team-roster-thread-members">
        <p class="tr-label">{{ t("team.editor.addConversationMembers") }}</p>
        <p class="tr-hint">{{ t("team.editor.addConversationMembersHint") }}</p>
        <ul class="tr-add-list">
          <li
            v-for="member in groupMembers"
            :key="member.id"
            class="tr-add-row"
            data-test="team-roster-thread-member"
            :data-member-id="member.id"
          >
            <span class="tr-add-row-title">{{ memberTitle(member) }}</span>
            <button
              type="button"
              class="tr-text-button"
              :data-test="`team-roster-thread-member-add-${member.id}`"
              :disabled="saving || groupMemberAdded(member)"
              @click="addGroupMember(member)"
            >{{ groupMemberAdded(member) ? t("team.roster.added") : t("team.roster.add") }}</button>
          </li>
        </ul>
      </div>

      <div class="tr-add-subsection">
        <button
          type="button"
          class="tr-text-button"
          data-test="team-roster-bots-open"
          :aria-expanded="botsOpen"
          :disabled="saving"
          @click="toggleBots"
        >{{ botsOpen ? t("team.editor.addPartnersHide") : t("team.editor.addPartnersShow") }}</button>
        <p class="tr-hint">{{ t("team.editor.addPartnersHint") }}</p>
        <div v-if="botsOpen" class="tr-add-subsection" data-test="team-roster-bots">
          <p v-if="botsLoading" class="tr-hint">{{ t("team.loading") }}</p>
          <p v-else-if="botsError" class="tr-error" role="alert">{{ botsError }}</p>
          <p v-else-if="!bots.length" class="tr-hint" data-test="team-roster-bots-empty">{{ t("team.roster.botsEmpty") }}</p>
          <ul v-else class="tr-add-list">
            <li
              v-for="bot in bots"
              :key="bot.id"
              class="tr-add-row"
              data-test="team-roster-bot"
              :data-bot-id="bot.id"
            >
              <span class="tr-add-row-title">{{ bot.title?.trim() || bot.id }}</span>
              <button
                type="button"
                class="tr-text-button"
                :data-test="`team-roster-bot-add-${bot.id}`"
                :disabled="saving || botAdded(bot)"
                @click="addPartner(bot)"
              >{{ botAdded(bot) ? t("team.roster.added") : t("team.roster.add") }}</button>
            </li>
          </ul>
        </div>
      </div>
    </div>

    <div v-if="draft.length === 0" class="tr-empty" data-test="team-roster-empty">
      <strong>{{ t("team.editor.emptyTitle") }}</strong>
      <p class="tr-hint">{{ t("team.editor.emptyBody") }}</p>
    </div>
    <div class="tr-templates" data-test="team-roster-formations">
      <p class="tr-label">{{ t("team.editor.templatesTitle") }}</p>
      <p class="tr-hint">{{ t("team.editor.templatesHint") }}</p>
      <div class="tr-template-cards">
        <button
          v-for="formation in recommendedFormations"
          :key="formation.id"
          type="button"
          class="tr-template-card"
          :class="{ 'is-selected': previewTemplateId === formation.id }"
          :aria-pressed="previewTemplateId === formation.id"
          :data-test="`team-roster-formation-${formation.id}`"
          :disabled="saving"
          @click="togglePreview(formation.id)"
        >
          <strong>{{ formationTitle(formation) }}</strong>
          <span>{{ formationDescription(formation) }}</span>
        </button>
      </div>
    </div>

    <div v-if="previewFormation" class="tr-preview" data-test="team-roster-preview">
      <header class="tr-section-head">
        <div>
          <span class="tr-eyebrow">{{ t("team.editor.templatePreview") }}</span>
          <strong>{{ formationTitle(previewFormation) }}</strong>
        </div>
        <button
          type="button"
          class="tr-icon-button"
          data-test="team-roster-preview-close"
          :aria-label="t('team.editor.templateClose')"
          :title="t('team.editor.templateClose')"
          @click="closePreview"
        >
          <X :size="14" />
        </button>
      </header>
      <p class="tr-hint">{{ t("team.editor.templatePreviewHint") }}</p>
      <ul class="tr-preview-roles">
        <li v-for="role in previewRoles" :key="role.key" data-test="team-roster-preview-role">
          <strong>{{ role.title }}</strong>
          <span>{{ role.responsibility }}</span>
        </li>
      </ul>
      <p v-if="templateFeedback" class="tr-hint" data-test="team-roster-template-feedback" role="status">{{ templateFeedback }}</p>
      <p v-if="templateError" class="tr-error" data-test="team-roster-template-error" role="alert">{{ templateError }}</p>
      <button
        type="button"
        class="tr-primary tr-preview-use"
        data-test="team-roster-template-use"
        :disabled="saving"
        @click="useTemplate(previewFormation)"
      >{{ t("team.editor.templateUse") }}</button>
    </div>

    <div class="tr-devices" data-test="team-roster-devices">
      <section
        v-for="device in devices"
        :key="device.id"
        class="tr-device"
        :class="{ 'is-current': device.current, 'is-blocked': !device.available }"
        :data-test="device.current ? 'team-roster-device-current' : 'team-roster-device-disabled'"
        :data-team-device-group="device.id"
        :data-device-id="device.id"
        :aria-disabled="!device.available ? 'true' : undefined"
      >
        <header class="tr-device-head">
          <div class="tr-device-title">
            <strong>{{ deviceName(device) }}</strong>
            <span class="tr-device-tags">
              <span v-if="device.current" class="tr-tag">{{ t("team.editor.deviceHere") }}</span>
              <span v-if="!device.available" class="tr-tag tr-tag--warning">{{ device.reason === "offline" ? t("team.editor.deviceOffline") : t("team.editor.deviceRemoteUnverified") }}</span>
              <span v-else class="tr-tag tr-tag--ok">{{ t("team.editor.deviceAvailable") }}</span>
            </span>
          </div>
          <button
            v-if="!device.available"
            type="button"
            class="tr-text-button"
            :disabled="true"
            :title="`${t('team.editor.addMemberFor', { device: deviceName(device) })} · ${deviceReason(device.reason)}`"
          >{{ t("team.editor.addMemberFor", { device: deviceName(device) }) }}</button>
        </header>
        <template v-if="device.current">
          <p v-if="!draft.length" class="tr-hint">{{ t("team.roster.empty") }}</p>
          <ol v-if="draft.length" class="tr-member-list">
            <li
              v-for="(entry, index) in draft"
              :key="entry.id"
              class="tr-member"
              :class="{
                'is-dragging': dragSession?.entryId === entry.id,
                'is-drop-before': dropPosition(entry) === 'before',
                'is-drop-after': dropPosition(entry) === 'after',
                'is-new': !savedIds.has(entry.id),
                'is-edited': editedIds.has(entry.id),
              }"
              data-test="team-roster-member"
              data-team-drag-item
              :data-entry-id="entry.id"
              :data-member-id="entry.id"
            >
              <div class="tr-member-row">
                <button
                  type="button"
                  class="tr-drag-handle"
                  data-test="team-roster-drag-handle"
                  :aria-label="t('team.editor.dragHandle', { title: entry.title, device: deviceName(device) })"
                  :title="t('team.editor.dragHandle', { title: entry.title, device: deviceName(device) })"
                  :disabled="saving"
                  @pointerdown="startDrag($event, entry)"
                  @keydown="onHandleKeydown($event, entry)"
                >
                  <GripVertical :size="14" />
                </button>
                <div class="tr-member-content">
                  <div class="tr-member-title-row">
                    <strong class="tr-member-title">{{ entry.title }}</strong>
                    <span class="tr-member-badges">
                      <span v-if="!savedIds.has(entry.id)" class="tr-badge tr-badge--new">{{ t("team.editor.newBadge") }}</span>
                      <span v-else-if="editedIds.has(entry.id)" class="tr-badge">{{ t("team.editor.editedBadge") }}</span>
                      <span v-if="isPartnerEntry(entry)" class="tr-badge">{{ t("team.editor.partnerBadge") }}</span>
                      <span
                        v-if="entry.memberId && !membersAuthoritative"
                        class="tr-badge tr-badge--pending"
                        :data-test="membersLoading ? 'team-roster-binding-pending' : 'team-roster-binding-unknown'"
                      >{{ t(membersLoading ? "team.editor.boundPendingBadge" : "team.editor.boundUnknownBadge") }}</span>
                      <span
                        v-else-if="entry.memberId && memberBindingAvailable(entry)"
                        class="tr-badge tr-badge--bound"
                        data-test="team-roster-bound"
                      >{{ t("team.editor.boundBadge") }}</span>
                      <span
                        v-else-if="entry.memberId"
                        class="tr-badge tr-badge--danger"
                        data-test="team-roster-invalid-binding-badge"
                      >{{ t("team.editor.boundInvalidBadge") }}</span>
                    </span>
                  </div>
                  <div
                    v-if="entry.memberId && !memberBindingAvailable(entry)"
                    class="tr-binding-invalid"
                    data-test="team-roster-invalid-binding"
                  >
                    <p class="tr-hint tr-binding-note">{{ t("team.editor.invalidBinding", { id: entry.memberId }) }}</p>
                    <div class="tr-binding-actions">
                      <select
                        class="tr-binding-select"
                        :data-test="`team-roster-rebind-${entry.id}`"
                        :value="entry.memberId"
                        :disabled="saving || !groupMembers.length"
                        :aria-label="t('team.editor.rebindLabel')"
                        @change="rebindMember(entry.id, $event)"
                      >
                        <option value="" disabled>{{ groupMembers.length ? t("team.editor.rebindChoose") : t("team.editor.rebindNone") }}</option>
                        <option v-for="member in groupMembers" :key="member.id" :value="member.id">{{ memberTitle(member) }}</option>
                      </select>
                      <button
                        type="button"
                        class="tr-text-button"
                        :data-test="`team-roster-unbind-${entry.id}`"
                        :disabled="saving"
                        @click="unbindMember(entry.id)"
                      >{{ t("team.editor.unbindAction") }}</button>
                    </div>
                  </div>
                  <label class="tr-duty-field">
                    <span class="sr-only">{{ t("team.roster.responsibility") }}</span>
                    <textarea
                      class="tr-duty"
                      :data-test="`team-roster-responsibility-${entry.id}`"
                      :aria-label="t('team.roster.responsibility')"
                      :title="entry.title"
                      :value="entry.responsibility"
                      :disabled="saving"
                      rows="2"
                      maxlength="500"
                      @focus="onResponsibilityFocus"
                      @input="onResponsibilityInput(entry.id, $event)"
                      @change="onResponsibilityCommit"
                      @blur="onResponsibilityCommit"
                    />
                  </label>
                </div>
                <div class="tr-member-actions">
                  <button
                    type="button"
                    class="tr-icon-button"
                    data-test="team-roster-move-up"
                    :disabled="saving || index === 0"
                    :aria-label="t('team.editor.moveUp', { title: entry.title })"
                    :title="t('team.editor.moveUp', { title: entry.title })"
                    @click="shiftEntry(entry, -1)"
                  >
                    <ArrowUp :size="13" />
                  </button>
                  <button
                    type="button"
                    class="tr-icon-button"
                    data-test="team-roster-move-down"
                    :disabled="saving || index === draft.length - 1"
                    :aria-label="t('team.editor.moveDown', { title: entry.title })"
                    :title="t('team.editor.moveDown', { title: entry.title })"
                    @click="shiftEntry(entry, 1)"
                  >
                    <ArrowDown :size="13" />
                  </button>
                  <button
                    type="button"
                    class="tr-icon-button tr-remove"
                    :data-test="`team-roster-remove-${entry.id}`"
                    :disabled="saving"
                    :aria-label="t('team.roster.remove')"
                    :title="t('team.roster.remove')"
                    @click="removeEntry(entry.id)"
                  >
                    <X :size="13" />
                  </button>
                </div>
              </div>
            </li>
          </ol>
        </template>
        <template v-else>
          <p class="tr-device-reason" data-test="team-roster-device-reason">
            {{ deviceReason(device.reason) }}
          </p>
          <p v-if="device.online" class="tr-hint">{{ t("team.editor.deviceRemoteNote") }}</p>
        </template>
      </section>
    </div>

    <div v-if="pendingLines.length" class="tr-pending" data-test="team-roster-pending">
      <div class="tr-pending-head">
        <strong>{{ t("team.editor.pendingTitle") }}</strong>
        <button
          type="button"
          class="tr-text-button"
          data-test="team-roster-discard"
          :disabled="saving"
          @click="discardDraft"
        >{{ t("team.editor.discard") }}</button>
      </div>
      <ul class="tr-pending-list">
        <li
          v-for="line in pendingLines"
          :key="line.key"
          :class="{ 'is-danger': line.tone === 'danger' }"
          :data-test="line.key.startsWith('remove-') ? 'team-roster-diff-removed' : line.key.startsWith('add-') ? 'team-roster-diff-added' : 'team-roster-diff-edited'"
        >{{ line.text }}</li>
        <li v-if="diff.removed.length" class="tr-impact">{{ t("team.editor.removeImpact") }}</li>
      </ul>
    </div>
    <div v-if="conflict" class="tr-conflict" data-test="team-roster-conflict" role="alert">
      <strong>{{ t("team.editor.conflictTitle") }}</strong>
      <p>{{ t("team.editor.conflictBody", { count: savedRoster.length }) }}</p>
      <div class="tr-conflict-actions">
        <button
          type="button"
          class="tr-secondary"
          data-test="team-roster-conflict-reload"
          :disabled="saving"
          @click="reloadLatest"
        >{{ t("team.editor.conflictReload") }}</button>
        <button
          type="button"
          class="tr-primary"
          data-test="team-roster-conflict-reapply"
          :disabled="saving"
          @click="reapplyToLatest"
        >{{ t("team.editor.conflictReapply") }}</button>
      </div>
    </div>

    <p v-if="error" class="tr-error" data-test="team-roster-error" role="alert">{{ error }}</p>
    <p v-if="success && !conflict" class="tr-success" data-test="team-roster-success" role="status">{{ success }}</p>

    <div class="tr-actions">
      <div class="tr-actions-secondary">
        <button
          type="button"
          class="tr-secondary is-danger"
          data-test="team-roster-clear"
          :disabled="saving || !draft.length"
          @click="clearDraft"
        >{{ t("team.roster.clear") }}</button>
        <button
          v-if="applyUndo"
          type="button"
          class="tr-secondary"
          data-test="team-roster-undo-apply"
          :disabled="saving"
          @click="undoApply"
        >{{ t("team.editor.undoApply") }}</button>
      </div>
      <button
        ref="saveButton"
        type="button"
        class="tr-primary"
        data-test="team-roster-save"
        :disabled="saving || !dirty || conflict"
        @click="applyDraft"
      >{{ saving ? t("team.roster.saving") : applyLabel }}</button>
    </div>
    <p class="tr-boundary" data-test="team-roster-boundary">{{ t("team.editor.boundary") }}</p>
    <p class="tr-hint">{{ t("team.roster.clearHint") }}</p>
    <p class="sr-only" aria-live="polite" data-test="team-roster-live">{{ liveMessage }}</p>
  </section>
</template>

<style scoped>
.tr-editor {
  display: grid;
  gap: 0.625rem;
  min-width: 0;
  max-width: 100%;
  color: var(--fg);
  overflow-wrap: anywhere;
}

.tr-context {
  display: grid;
  gap: 0.5rem;
  min-width: 0;
  border: 1px solid var(--hairline);
  border-radius: var(--r-card, 12px);
  background: var(--surface);
  padding: 0.625rem 0.75rem;
}

.tr-context-main {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.375rem 0.5rem;
  min-width: 0;
}

.tr-eyebrow,
.tr-label {
  margin: 0;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  font-weight: 600;
  letter-spacing: 0.01em;
}

.tr-conversation-title {
  min-width: 0;
  font-size: 0.8125rem;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.tr-kind {
  border-radius: var(--r-pill, 999px);
  background: var(--fill-hover);
  color: var(--fg-muted);
  padding: 0.0625rem 0.375rem;
  font-size: 0.6875rem;
  white-space: nowrap;
}

.tr-lead {
  display: flex;
  align-items: flex-start;
  gap: 0.5rem;
  min-width: 0;
  border-top: 1px solid var(--hairline);
  padding-top: 0.5rem;
}

.tr-lead-badge {
  flex: none;
  border-radius: var(--r-pill, 999px);
  background: rgb(var(--c-accent) / 0.12);
  color: rgb(var(--c-accent-text));
  padding: 0.125rem 0.4375rem;
  font-size: 0.6875rem;
  font-weight: 600;
}

.tr-lead-text {
  display: grid;
  gap: 0.125rem;
  min-width: 0;
  font-size: 0.75rem;
  line-height: 1.4;
}

.tr-lead-text strong {
  font-weight: 600;
  overflow-wrap: anywhere;
}

.tr-lead-text span,
.tr-hint {
  margin: 0;
  color: var(--fg-muted);
  font-size: 0.75rem;
  line-height: 1.45;
}

.tr-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.375rem;
  min-width: 0;
}

.tr-toolbar-title {
  display: flex;
  align-items: baseline;
  gap: 0.375rem;
  min-width: 0;
}

.tr-toolbar-title h3 {
  margin: 0;
  font-size: 0.8125rem;
  font-weight: 600;
}

.tr-count {
  color: var(--fg-muted);
  font-size: 0.6875rem;
}

.tr-toolbar-actions {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  min-width: 0;
}

.tr-icon-button.tr-add-trigger {
  width: auto;
  flex: none;
  gap: 0.3125rem;
  border: 1px solid var(--hairline);
  background: var(--raised);
  padding: 0 0.5rem;
  white-space: nowrap;
}

.tr-add-trigger span {
  font-size: 0.75rem;
  font-weight: 500;
}

.tr-icon-button {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 1.75rem;
  height: 1.75rem;
  border: 1px solid transparent;
  border-radius: var(--r-btn, 8px);
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
  transition: background var(--dur-micro, 100ms) var(--ease, ease), color var(--dur-micro, 100ms) var(--ease, ease), border-color var(--dur-micro, 100ms) var(--ease, ease);
}

.tr-icon-button:hover:not(:disabled) {
  background: var(--fill-hover);
  color: var(--fg);
}

.tr-icon-button:active:not(:disabled) {
  background: var(--fill-active, var(--fill-hover));
}

.tr-icon-button:disabled {
  opacity: 0.4;
  cursor: default;
}

.tr-icon-button:focus-visible,
.tr-chip:focus-visible,
.tr-template-card:focus-visible,
.tr-text-button:focus-visible,
.tr-primary:focus-visible,
.tr-secondary:focus-visible,
.tr-drag-handle:focus-visible,
.tr-duty:focus-visible {
  outline: 2px solid rgb(var(--c-accent));
  outline-offset: 2px;
}

.tr-add-panel,
.tr-preview,
.tr-pending,
.tr-conflict {
  display: grid;
  gap: 0.4375rem;
  min-width: 0;
  border: 1px solid var(--hairline);
  border-radius: var(--r-card, 12px);
  background: var(--surface);
  padding: 0.625rem 0.75rem;
  animation: tr-reveal var(--dur-fast, 140ms) var(--ease, ease);
}

.tr-preview {
  background: var(--raised);
  box-shadow: var(--shadow-card);
}

.tr-section-head,
.tr-pending-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.5rem;
  min-width: 0;
}

.tr-section-head > div {
  display: grid;
  gap: 0.125rem;
  min-width: 0;
}

.tr-section-head strong {
  font-size: 0.75rem;
  font-weight: 600;
}

.tr-chip-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3125rem;
  min-width: 0;
}

.tr-chip {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  min-height: 1.875rem;
  border: 1px solid var(--hairline);
  border-radius: var(--r-pill, 999px);
  background: var(--raised);
  color: var(--fg);
  padding: 0 0.5625rem;
  font-size: 0.75rem;
  cursor: pointer;
  transition: background var(--dur-micro, 100ms) var(--ease, ease), border-color var(--dur-micro, 100ms) var(--ease, ease), color var(--dur-micro, 100ms) var(--ease, ease);
}

.tr-chip:hover:not(:disabled) {
  background: var(--fill-hover);
}

.tr-chip.is-selected {
  border-color: rgb(var(--c-accent) / 0.4);
  background: rgb(var(--c-accent) / 0.1);
  color: rgb(var(--c-accent-text));
}

.tr-chip:disabled {
  opacity: 0.55;
  cursor: default;
}

.tr-add-subsection {
  display: grid;
  gap: 0.25rem;
  min-width: 0;
  border-top: 1px solid var(--hairline);
  padding-top: 0.4375rem;
}

.tr-add-list,
.tr-preview-roles,
.tr-pending-list {
  display: grid;
  gap: 0.25rem;
  margin: 0;
  padding: 0;
  list-style: none;
  min-width: 0;
}

.tr-add-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  min-width: 0;
  border: 1px solid var(--hairline);
  border-radius: var(--r-item, 5px);
  background: var(--raised);
  padding: 0.3125rem 0.4375rem;
}

.tr-add-row-title {
  min-width: 0;
  font-size: 0.75rem;
  overflow-wrap: anywhere;
}

.tr-text-button {
  flex: none;
  border: 0;
  background: transparent;
  color: rgb(var(--c-accent-text));
  padding: 0.1875rem 0.25rem;
  font-size: 0.75rem;
  font-weight: 500;
  text-align: left;
  cursor: pointer;
  border-radius: var(--r-item, 5px);
}

.tr-text-button:hover:not(:disabled) {
  background: rgb(var(--c-accent) / 0.08);
}

.tr-text-button:disabled {
  color: var(--fg-muted);
  opacity: 0.65;
  cursor: default;
}

.tr-empty {
  display: grid;
  gap: 0.25rem;
  border: 1px dashed var(--hairline);
  border-radius: var(--r-card, 12px);
  padding: 0.75rem;
  min-width: 0;
}

.tr-empty strong {
  font-size: 0.8125rem;
}

.tr-templates {
  display: grid;
  gap: 0.3125rem;
  min-width: 0;
}

.tr-template-cards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(9rem, 1fr));
  gap: 0.375rem;
  min-width: 0;
}

.tr-template-card {
  display: grid;
  gap: 0.1875rem;
  min-width: 0;
  border: 1px solid var(--hairline);
  border-radius: var(--r-card, 12px);
  background: var(--raised);
  color: var(--fg);
  padding: 0.5rem 0.5625rem;
  text-align: left;
  cursor: pointer;
  transition: border-color var(--dur-fast, 140ms) var(--ease, ease), background var(--dur-fast, 140ms) var(--ease, ease), transform var(--dur-fast, 140ms) var(--ease-spring, ease);
}

.tr-template-card:hover:not(:disabled) {
  border-color: rgb(var(--c-accent) / 0.32);
  background: var(--surface);
}

.tr-template-card:active:not(:disabled) {
  transform: scale(0.985);
}

.tr-template-card.is-selected {
  border-color: rgb(var(--c-accent) / 0.55);
  background: rgb(var(--c-accent) / 0.07);
}

.tr-template-card strong {
  font-size: 0.75rem;
  font-weight: 600;
}

.tr-template-card span {
  color: var(--fg-muted);
  font-size: 0.6875rem;
  line-height: 1.4;
}

.tr-template-card:disabled {
  opacity: 0.55;
  cursor: default;
}

.tr-preview-roles li {
  display: grid;
  gap: 0.125rem;
  min-width: 0;
  border-left: 2px solid rgb(var(--c-accent) / 0.35);
  padding-left: 0.5rem;
}

.tr-preview-roles strong {
  font-size: 0.75rem;
  font-weight: 600;
}

.tr-preview-roles span {
  color: var(--fg-muted);
  font-size: 0.6875rem;
  line-height: 1.45;
}

.tr-preview-use {
  justify-self: start;
}

.tr-devices {
  display: grid;
  gap: 0.5rem;
  min-width: 0;
}

.tr-device {
  display: grid;
  gap: 0.4375rem;
  min-width: 0;
  border: 1px solid var(--hairline);
  border-radius: var(--r-card, 12px);
  padding: 0.5rem 0.5625rem;
}

.tr-device.is-current {
  background: var(--surface);
}

.tr-device.is-blocked {
  border-style: dashed;
  background: transparent;
  color: var(--fg-muted);
}

.tr-device-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.25rem 0.5rem;
  min-width: 0;
}

.tr-device-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.25rem 0.375rem;
  min-width: 0;
}

.tr-device-title strong {
  font-size: 0.75rem;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.tr-device-tags {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 0.1875rem;
}

.tr-tag,
.tr-badge {
  display: inline-flex;
  align-items: center;
  border-radius: var(--r-pill, 999px);
  background: var(--fill-hover);
  color: var(--fg-muted);
  padding: 0.0625rem 0.375rem;
  font-size: 0.625rem;
  font-weight: 600;
  white-space: nowrap;
}

.tr-tag--warning {
  background: rgb(var(--c-warn) / 0.12);
  color: rgb(var(--c-warn));
}

.tr-tag--ok {
  background: rgb(var(--c-run) / 0.1);
  color: rgb(var(--c-run));
}

.tr-badge--new,
.tr-badge--bound {
  background: rgb(var(--c-accent) / 0.1);
  color: rgb(var(--c-accent-text));
}

.tr-badge--danger {
  background: rgb(var(--c-danger-text) / 0.1);
  color: rgb(var(--c-danger-text));
}

.tr-binding-invalid {
  display: grid;
  gap: 0.25rem;
  min-width: 0;
  border: 1px solid rgb(var(--c-warn) / 0.3);
  border-radius: var(--r-item, 5px);
  background: rgb(var(--c-warn) / 0.07);
  padding: 0.375rem 0.4375rem;
}

.tr-binding-note {
  margin: 0;
  color: rgb(var(--c-warn));
  font-size: 0.6875rem;
  line-height: 1.45;
}

.tr-binding-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.375rem;
  min-width: 0;
}

.tr-binding-select {
  flex: 1 1 8rem;
  min-width: 0;
  min-height: 1.875rem;
  max-width: 100%;
  border: 1px solid var(--hairline);
  border-radius: var(--r-btn, 8px);
  background: var(--raised);
  color: var(--fg);
  padding: 0 0.375rem;
  font: inherit;
  font-size: 0.75rem;
}

.tr-device-reason {
  margin: 0;
  color: var(--fg-muted);
  font-size: 0.75rem;
  line-height: 1.45;
}

.tr-member-list {
  display: grid;
  gap: 0.375rem;
  margin: 0;
  padding: 0;
  list-style: none;
  min-width: 0;
}

.tr-member {
  position: relative;
  min-width: 0;
  border: 1px solid var(--hairline);
  border-radius: var(--r-btn, 8px);
  background: var(--raised);
  transition: border-color var(--dur-micro, 100ms) var(--ease, ease), box-shadow var(--dur-micro, 100ms) var(--ease, ease), opacity var(--dur-micro, 100ms) var(--ease, ease), transform var(--dur-fast, 140ms) var(--ease, ease);
}

.tr-member.is-new,
.tr-member.is-edited {
  border-color: rgb(var(--c-accent) / 0.28);
}

.tr-member.is-dragging {
  opacity: 0.5;
  box-shadow: var(--shadow-card);
  transform: scale(0.995);
}

.tr-member.is-drop-before::before,
.tr-member.is-drop-after::after {
  content: "";
  position: absolute;
  left: 0.375rem;
  right: 0.375rem;
  height: 2px;
  border-radius: 999px;
  background: rgb(var(--c-accent));
  pointer-events: none;
}

.tr-member.is-drop-before::before {
  top: -0.1875rem;
}

.tr-member.is-drop-after::after {
  bottom: -0.1875rem;
}

.tr-member-row {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: start;
  gap: 0.375rem;
  min-width: 0;
  padding: 0.4375rem 0.4375rem 0.4375rem 0.25rem;
}

.tr-drag-handle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.5rem;
  height: 1.75rem;
  margin-top: 0.0625rem;
  border: 0;
  border-radius: var(--r-item, 5px);
  background: transparent;
  color: var(--fg-muted);
  cursor: grab;
  touch-action: none;
  user-select: none;
}

.tr-drag-handle:hover:not(:disabled) {
  background: var(--fill-hover);
  color: var(--fg);
}

.tr-drag-handle:active:not(:disabled) {
  cursor: grabbing;
}

.tr-drag-handle:disabled {
  opacity: 0.4;
  cursor: default;
}

.tr-member-content {
  display: grid;
  gap: 0.3125rem;
  min-width: 0;
}

.tr-member-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.25rem 0.375rem;
  min-width: 0;
}

.tr-member-title {
  min-width: 0;
  font-size: 0.75rem;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.tr-member-badges {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 0.1875rem;
}

.tr-duty-field {
  display: block;
  min-width: 0;
}

.tr-duty {
  display: block;
  width: 100%;
  min-width: 0;
  min-height: 2.5rem;
  resize: vertical;
  border: 1px solid transparent;
  border-radius: var(--r-input, 7px);
  background: var(--surface);
  color: var(--fg);
  padding: 0.3125rem 0.4375rem;
  font: inherit;
  font-size: 0.75rem;
  line-height: 1.45;
  transition: border-color var(--dur-micro, 100ms) var(--ease, ease), background var(--dur-micro, 100ms) var(--ease, ease);
}

.tr-duty:hover:not(:disabled) {
  border-color: var(--hairline);
}

.tr-duty:focus {
  border-color: rgb(var(--c-accent) / 0.5);
  background: var(--raised);
  outline: none;
}

.tr-duty:disabled {
  opacity: 0.6;
}

.tr-member-actions {
  display: flex;
  flex-direction: column;
  gap: 0.0625rem;
  min-width: 0;
}

.tr-member-actions .tr-icon-button {
  width: 1.5rem;
  height: 1.4375rem;
}

.tr-remove:hover:not(:disabled) {
  color: rgb(var(--c-danger-text));
}

.tr-pending {
  background: var(--raised);
}

.tr-pending-list li {
  font-size: 0.75rem;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.tr-pending-list li.is-danger {
  color: rgb(var(--c-danger-text));
}

.tr-pending-list .tr-impact {
  color: var(--fg-muted);
  font-size: 0.6875rem;
}

.tr-conflict {
  border-color: rgb(var(--c-warn) / 0.35);
  background: rgb(var(--c-warn) / 0.07);
}

.tr-conflict strong {
  font-size: 0.75rem;
  font-weight: 600;
}

.tr-conflict p {
  margin: 0;
  font-size: 0.75rem;
  line-height: 1.45;
}

.tr-conflict-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.375rem;
}

.tr-status,
.tr-success,
.tr-error {
  margin: 0;
  font-size: 0.75rem;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.tr-status {
  color: rgb(var(--c-accent-text));
}

.tr-status--restored {
  border: 1px solid rgb(var(--c-accent) / 0.22);
  border-radius: var(--r-btn, 8px);
  background: rgb(var(--c-accent) / 0.07);
  padding: 0.375rem 0.5rem;
}

.tr-success {
  color: rgb(var(--c-run));
}

.tr-error {
  color: rgb(var(--c-danger-text));
}

.tr-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 0.375rem;
  min-width: 0;
}
.tr-actions-secondary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.375rem;
  min-width: 0;
}

.tr-primary,
.tr-secondary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 1.875rem;
  border-radius: var(--r-btn, 8px);
  padding: 0 0.625rem;
  font-size: 0.75rem;
  font-weight: 500;
  cursor: pointer;
  transition: background var(--dur-micro, 100ms) var(--ease, ease), border-color var(--dur-micro, 100ms) var(--ease, ease), transform var(--dur-fast, 140ms) var(--ease, ease), opacity var(--dur-micro, 100ms) var(--ease, ease);
}

.tr-primary {
  border: 1px solid transparent;
  background: rgb(var(--c-accent));
  color: rgb(var(--c-on-accent));
}

.tr-primary:hover:not(:disabled) {
  background: rgb(var(--c-accent-hover));
}

.tr-primary:active:not(:disabled),
.tr-secondary:active:not(:disabled) {
  transform: scale(0.985);
}

.tr-primary:disabled,
.tr-secondary:disabled {
  opacity: 0.45;
  cursor: default;
}

.tr-secondary {
  border: 1px solid var(--hairline);
  background: var(--raised);
  color: var(--fg);
}

.tr-secondary:hover:not(:disabled) {
  background: var(--fill-hover);
}

.tr-secondary.is-danger {
  color: rgb(var(--c-danger-text));
}

.tr-secondary.is-danger:hover:not(:disabled) {
  background: color-mix(in srgb, rgb(var(--c-danger-text)) 7%, transparent);
  border-color: color-mix(in srgb, rgb(var(--c-danger-text)) 30%, var(--hairline));
}

.tr-boundary {
  margin: 0;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  line-height: 1.45;
}

@keyframes tr-reveal {
  from { opacity: 0; transform: translateY(2px); }
  to { opacity: 1; transform: translateY(0); }
}

@media (max-width: 480px), (pointer: coarse) {
  .tr-drag-handle {
    width: 2.75rem;
    height: 2.75rem;
    margin-top: 0;
  }

  .tr-icon-button,
  .tr-member-actions .tr-icon-button {
    width: 2.75rem;
    height: 2.75rem;
  }

  .tr-text-button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 2.75rem;
    min-height: 2.75rem;
    padding: 0 0.5rem;
  }

  .tr-chip,
  .tr-binding-select,
  .tr-primary,
  .tr-secondary {
    min-height: 2.75rem;
  }

  .tr-add-row {
    min-height: 3rem;
  }

  .tr-member-actions {
    gap: 0.25rem;
  }
}

@media (max-width: 420px) {
  .tr-member-row {
    grid-template-columns: auto minmax(0, 1fr);
  }

  .tr-member-actions {
    grid-column: 2;
    flex-direction: row;
    justify-content: flex-end;
    gap: 0.125rem;
  }

  .tr-template-cards {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 480px) {
  .tr-actions {
    display: grid;
    grid-template-columns: 1fr;
    justify-content: stretch;
    gap: 0.5rem;
  }

  .tr-actions-secondary {
    padding-bottom: 0.5rem;
    border-bottom: 1px solid var(--hairline);
  }

  .tr-actions .tr-primary {
    width: 100%;
  }

  .tr-actions-secondary .tr-secondary {
    flex: 1 1 auto;
  }
}

@media (prefers-reduced-motion: reduce) {
  .tr-editor *,
  .tr-editor *::before,
  .tr-editor *::after {
    animation: none !important;
    transition: none !important;
  }

  .tr-member.is-dragging,
  .tr-template-card:active:not(:disabled),
  .tr-primary:active:not(:disabled),
  .tr-secondary:active:not(:disabled) {
    transform: none;
  }
}
</style>
