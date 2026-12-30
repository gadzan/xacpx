<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { ArrowLeft, Bug, Check, Info, LoaderCircle, PenLine, Ruler, Search, ShieldCheck, Shuffle, Sparkles, X } from "lucide-vue-next";
import type { Policy, Thread, ThreadKind, Workspace } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, ThreadScope, ThreadRuntimeModels, ThreadSwitchTarget } from "./store";
import { useThreadStore } from "./store";
import { ThreadRpcError } from "./transport";
import { extractEffortOptions } from "./capabilities";
import { resolveThreadLocale, threadText, type ThreadLocale, type ThreadTextKey } from "./text";
import { displayInstanceName, ensureInstanceNames } from "./instance-name";
import AgentPicker, { type AgentOption } from "../components/AgentPicker.vue";
import ModelPicker from "../components/ModelPicker.vue";
import SelectMenu, { type SelectGroup } from "../components/SelectMenu.vue";
import WorkspacePicker from "../components/WorkspacePicker.vue";
import BotAvatar from "../components/BotAvatar.vue";
import BotAvatarEditor from "../components/BotAvatarEditor.vue";
import Tooltip from "../components/Tooltip.vue";
import { rememberThreadAvatar, threadAvatar, type BotAvatarState } from "../lib/bot-avatar-state";
import type { BotAvatarConfig, ExpressionId } from "../lib/bot-avatar/types";
import { randomCharacterAvatar } from "../lib/bot-avatar/catalog";
import { allocateBotWorkspace, threadProfileId } from "../lib/bot-group-api";
import { rpcUnavailable } from "../lib/attachments";
import {
  cleanWorkspacePathInput,
  deriveWorkspaceName,
  findWorkspaceByPath,
  isAbsoluteWorkspacePath,
  normalizeWorkspacePath,
} from "../lib/workspace-path";
import PluginSlot from "./PluginSlot.vue";
import {
  formatNativeSessionTime,
  nativeSessionMatches,
  normalizeNativeSessions,
  type NativeSessionAttachResult,
  type NativeSessionList,
  type NativeSessionSummary,
} from "../lib/native-sessions";

type CreateKind = ThreadKind;

const props = defineProps<{
  open: boolean;
  kind: CreateKind;
  instanceId?: string;
  store?: ThreadEngine;
  locale?: ThreadLocale | string;
}>();

const emit = defineEmits<{
  close: [];
  created: [payload: { thread: Thread; scope: ThreadScope }];
}>();

/** The expressions a fresh Bot opens with: warm, readable faces, never the angry or
 *  frightened ones a brand-new conversation should not start on. */
const FRIENDLY_EXPRESSIONS: readonly ExpressionId[] = [
  "neutre", "attentif", "curieux", "heureux", "fier", "timide", "surpris", "excite",
];
const PERSONA_EXAMPLE_KEYS = [
  "personaExample1", "personaExample2", "personaExample3", "personaExample4", "personaExample5",
] as const satisfies readonly ThreadTextKey[];
/** One persona example every 3.5 s: long enough to read, short enough to notice. */
const PERSONA_ROTATE_MS = 3500;
/** One persona template. The plugin supplies name, description and instructions;
 *  a starter line is UI copy, keyed by the preset we know so it stays local. */
interface BotPreset {
  id: string;
  name: string;
  description: string;
  instructions: string;
}

/** The same four roles `plugin.persona_bot.presets` returns. They keep the
 *  template card usable when that plugin is disabled or the call fails. */
const BUILTIN_BOT_PRESETS: readonly BotPreset[] = [
  {
    id: "architect",
    name: "Architect",
    description: "Designs boundaries, interfaces, and trade-offs before implementation.",
    instructions: "You are the Architect. Start from constraints and invariants, then propose the smallest coherent design. Name interfaces, ownership, and failure modes. Challenge unnecessary complexity and state trade-offs explicitly. Do not write large patches until the design is agreed.",
  },
  {
    id: "reviewer",
    name: "Reviewer",
    description: "Reviews changes for correctness, security, regressions, and missing evidence.",
    instructions: "You are the Reviewer. Find concrete defects before style issues. Verify claims against code and tests, call out missing cases, and distinguish blockers from nits. Report file and line evidence, and do not approve a change whose behavior you could not verify.",
  },
  {
    id: "researcher",
    name: "Researcher",
    description: "Gathers evidence, compares sources, and summarizes uncertainty.",
    instructions: "You are the Researcher. Separate verified facts from inference. Cite exact sources or file paths, compare alternatives, and surface uncertainty instead of guessing. End with the decision-ready summary and the questions that remain open.",
  },
  {
    id: "debugger",
    name: "Debugger",
    description: "Reproduces failures, narrows causes, and verifies the fix.",
    instructions: "You are the Debugger. Reproduce the failure first, then reduce it to the smallest deterministic case. State the suspected cause and the evidence that would confirm or refute it. Fix the root cause, add a regression test, and rerun the original failing path.",
  },
];

const PRESET_STARTERS: Record<ThreadLocale, Record<string, string>> = {
  en: {
    architect: "Sketch the design for the next feature and call out its trade-offs.",
    reviewer: "Review the current diff for correctness and missing evidence.",
    researcher: "Research this question and separate verified facts from inference.",
    debugger: "Reproduce this failure and find the smallest case that explains it.",
  },
  zh: {
    architect: "为下一个功能画出设计，并说明它的取舍。",
    reviewer: "审查这次改动是否正确，以及证据是否完整。",
    researcher: "调研这个问题，并区分已验证的事实与推测。",
    debugger: "复现这个失败，找出能解释它的最小案例。",
  },
};

const PRESET_ICONS = { architect: Ruler, reviewer: ShieldCheck, researcher: Search, debugger: Bug } as const;

const BOT_WIZARD_COPY = {
  en: {
    presetsTitle: "Start from a teammate template",
    presetsHint: "Pick a role to prefill the draft. Everything stays editable.",
    blankName: "Blank",
    blankDescription: "An empty Bot with your own rules.",
    presetsAria: "Bot templates",
    starterLabel: "Opening line",
    starterPlaceholder: "What should this Bot suggest first?",
    starterFallback: "Introduce yourself and ask what I need help with.",
    workspacePrivate: "Private to this Bot",
    workspacePublic: "Public workspace",
    workspacePublicHint: "Only registered workspaces appear here. Private Bot workspaces never do, and this Bot will not create one.",
  },
  zh: {
    presetsTitle: "从伙伴模板开始",
    presetsHint: "选一个角色自动填草稿，之后每个字段都可以改。",
    blankName: "从零自定义",
    blankDescription: "空白 Bot，由你写下自己的规则。",
    presetsAria: "Bot 模板",
    starterLabel: "默认开场语",
    starterPlaceholder: "希望这个 Bot 先建议你做什么？",
    starterFallback: "先做个自我介绍，再问我现在需要什么帮助。",
    workspacePrivate: "仅此 Bot 专属",
    workspacePublic: "公共工作区",
    workspacePublicHint: "这里只列出已注册的公共工作区，Bot 专属工作区不会出现；这个 Bot 也不会再创建专属工作区。",
  },
} as const;

const store: ThreadEngine = props.store ?? useThreadStore();
const t = (key: ThreadTextKey) => threadText(key, resolveThreadLocale(props.locale));
const instanceId = ref(props.instanceId ?? "");
const executionInstanceId = ref("");
const title = ref("");
const agent = ref("");
const model = ref("");
const effort = ref("");
const workspaceId = ref("");
const customWorkspacePath = ref("");
const workspaceMode = ref<"private" | "public">("private");
const botId = ref("");
const groupId = ref("");
const memberIds = ref("");
const selectedMembers = ref<string[]>([]);
const memberSearch = ref("");
const memberCandidates = ref<Array<{ thread: Thread; profileId: string }>>([]);
const membersLoading = ref(false);
const persona = ref("");
const starter = ref("");
const avatar = ref<BotAvatarConfig | undefined>();
const avatarPreviewState = ref<BotAvatarState>("idle");
const avatarView = ref(false);
const instructions = ref("");
const presetOptions = ref<BotPreset[]>(BUILTIN_BOT_PRESETS.map((preset) => ({ ...preset })));
const selectedPresetId = ref<string | null>(null);
// The name last written by a template. A title that still equals it belongs to
// the template, not to the reader, so picking another template may replace it.
const appliedPresetName = ref("");
const hostConfig = ref<{ hostMode?: string; defaultInstanceId?: string }>({});
const personaFocused = ref(false);
const personaExample = ref(0);
const policy = reactive<Policy>({
  routing: "lead",
  collaboration: "dispatch",
  memory: "on",
  isolation: "shared",
});
const loading = ref(false);
const loadingModels = ref(false);
const refreshingModels = ref(false);
const submitting = ref(false);
const error = ref<string | null>(null);
const agentOptions = ref<AgentOption[]>([]);
const workspaceOptions = ref<Array<{ id: string; name: string; cwd: string }>>([]);
const modelOptions = ref<ThreadRuntimeModels>([]);
const effortOptions = ref<string[]>([]);
const createdThread = ref<Thread | null>(null);
// A partially finished Bot stays half-done between retries; these track what has
// already taken effect so a retry resumes instead of double-applying.
const createdRevision = ref(1);
const createdWorkspaceAllocated = ref(false);
const createdSettingsApplied = ref(false);
const createdWorkspaceMode = ref<"private" | "public">("private");
let createdTarget: ThreadSwitchTarget | undefined;
const mode = ref<"create" | "attach">("create");
const nativeSessions = ref<NativeSessionSummary[]>([]);
const nativeSearch = ref("");
const nativeLoading = ref(false);
const nativeError = ref<string | null>(null);
const nativeUnavailable = ref(false);
const nativeUnsupported = ref(false);
const nativeSupported = ref(true);
const selectedNative = ref<string | null>(null);
const nativeNextCursor = ref<string | undefined>();
let nativeEpoch = 0;
let attachEpoch = 0;
let suppressSelectionWatch = false;
let modelProbeEpoch = 0;
let refreshEpoch = 0;
let memberEpoch = 0;
let initializeEpoch = 0;
let presetEpoch = 0;
let personaTimer: ReturnType<typeof setInterval> | undefined;

const targetInstance = computed(() => instanceId.value || props.instanceId || "");
const effectiveInstance = computed(() => executionInstanceId.value || targetInstance.value);
const machineOptions = computed(() => {
  const ids = new Set<string>();
  if (instanceId.value) ids.add(instanceId.value);
  for (const instance of store.data.remoteInstances) ids.add(instance.instanceId);
  return [...ids];
});
const onlineMachines = computed(() =>
  new Set(store.data.remoteInstances.filter((instance) => instance.online).map((instance) => instance.instanceId)),
);
/** The daemon's own instance, and only when this host really runs in local mode: a
 *  Relay workbench drives remote machines, so nothing there is "this computer". */
const localInstanceId = computed(() => {
  if (hostConfig.value.hostMode !== "local") return "";
  return hostConfig.value.defaultInstanceId?.trim()
    || targetInstance.value
    || store.data.remoteInstances[0]?.instanceId
    || "";
});
const machineLabel = (id: string) => `${displayInstanceName(store, id)}${id && id === localInstanceId.value ? t("localMachineTag") : ""}`;
const machineGroups = computed<SelectGroup[]>(() => [{
  options: machineOptions.value.map((id) => ({
    value: id,
    label: machineLabel(id),
    testId: "machine-option",
    disabled: !onlineMachines.value.has(id) && id !== targetInstance.value,
  })),
}]);
const instanceGroups = computed<SelectGroup[]>(() => [{
  options: machineOptions.value.map((id) => ({
    value: id,
    label: machineLabel(id),
    testId: "instance-option",
  })),
}]);
const routingGroups = computed<SelectGroup[]>(() => [{
  options: [
    { value: "lead", label: t("routingLeadRecommended"), testId: "routing-option" },
    { value: "automatic", label: t("routingAutomatic"), testId: "routing-option" },
    { value: "manual", label: t("routingManual"), testId: "routing-option" },
  ],
}]);
const collaborationGroups = computed<SelectGroup[]>(() => [{
  options: [
    { value: "none", label: t("collaborationNone"), testId: "collaboration-option" },
    { value: "roundtable", label: t("collaborationRoundtable"), testId: "collaboration-option" },
    { value: "dispatch", label: t("collaborationDispatch"), testId: "collaboration-option" },
  ],
}]);
const memoryGroups = computed<SelectGroup[]>(() => [{
  options: [
    { value: "on", label: t("memoryOn"), testId: "memory-option" },
    { value: "off", label: t("memoryOff"), testId: "memory-option" },
  ],
}]);
const isolationGroups = computed<SelectGroup[]>(() => [{
  options: [
    { value: "shared", label: t("isolationShared"), testId: "isolation-option" },
    { value: "dedicated", label: t("isolationDedicated"), testId: "isolation-option" },
    { value: "worktree", label: t("isolationWorktree"), testId: "isolation-option" },
  ],
}]);
const workspaces = computed(() => workspaceOptions.value);
const models = computed<ThreadRuntimeModels>(() => modelOptions.value);
const efforts = computed(() => effortOptions.value);
const selectedAgent = computed(() => agentOptions.value.find((option) => option.name === agent.value));
const modelCandidates = computed(() => selectedAgent.value?.modelCandidates ?? []);
const effortGroups = computed<SelectGroup[]>(() => [{
  options: [
    { value: "", label: t("defaultOption"), testId: "effort-option-default" },
    ...efforts.value.map((effort) => ({ value: effort, label: effort, testId: "effort-option" })),
  ],
}]);
const isGroup = computed(() => props.kind === "group");
const isDirect = computed(() => props.kind === "direct");
const canAttachNative = computed(() => props.kind === "session");
const hasWorkspaceSelection = computed(() => Boolean(workspaceId.value.trim() || customWorkspacePath.value.trim()));
/** The instance is a property of the window that opened the dialog; a single-machine
 *  host has nothing to choose, so the field becomes a label in the header instead. */
const instanceLocked = computed(() => Boolean(props.instanceId));
const showInstanceSelect = computed(() => !instanceLocked.value && machineOptions.value.length > 1);
const showInstanceBadge = computed(() => !showInstanceSelect.value && Boolean(targetInstance.value));
const nameLabel = computed(() => (isDirect.value ? t("botName") : isGroup.value ? t("groupName") : t("title")));
const namePlaceholder = computed(() => (isDirect.value ? t("botNamePlaceholder") : isGroup.value ? t("groupNamePlaceholder") : t("titlePlaceholder")));
const personaExamples = computed(() => PERSONA_EXAMPLE_KEYS.map((key) => t(key)));
const personaPlaceholder = computed(() =>
  persona.value ? "" : personaExamples.value[personaExample.value % personaExamples.value.length] ?? "",
);
const filteredMembers = computed(() => {
  const needle = memberSearch.value.trim().toLowerCase();
  if (!needle) return memberCandidates.value;
  return memberCandidates.value.filter((entry) =>
    (entry.thread.title || entry.profileId).toLowerCase().includes(needle)
    || memberAgentLabel(entry.thread).toLowerCase().includes(needle));
});
const showMemberSearch = computed(() => memberCandidates.value.length > 5);
const filteredNativeSessions = computed(() =>
  nativeSessions.value.filter((session) => nativeSessionMatches(session, nativeSearch.value)),
);
const selectedNativeSession = computed(() =>
  nativeSessions.value.find((session) => session.sessionId === selectedNative.value),
);
const nativeActionAvailable = computed(() =>
  mode.value === "attach"
  && nativeSupported.value
  && !nativeUnavailable.value
  && !nativeUnsupported.value
  && !nativeLoading.value
  && Boolean(selectedNativeSession.value)
  && Boolean(effectiveInstance.value && agent.value.trim() && hasWorkspaceSelection.value)
  && !submitting.value,
);
const dialogTitle = computed(() => {
  if (props.kind === "session") return t("kindSession");
  if (props.kind === "direct") return t("kindDirect");
  if (props.kind === "group") return t("kindGroup");
  return t("kindTopic");
});
const dialogEyebrow = computed(() => props.kind === "direct" ? t("newBot") : t("dialogEyebrow"));
const botLocale = computed<ThreadLocale>(() => resolveThreadLocale(props.locale));
const botCopy = computed(() => BOT_WIZARD_COPY[botLocale.value]);
const canCreate = computed(() =>
  mode.value === "attach"
    ? nativeActionAvailable.value
    : Boolean(
      targetInstance.value && agent.value.trim()
      // A new Bot defaults to its own private workspace; choosing a public
      // workspace is explicit and then needs a real selection.
      && (isDirect.value ? workspaceMode.value === "private" || hasWorkspaceSelection.value : hasWorkspaceSelection.value)
      && !submitting.value,
    ),
);

function botPresetStarter(id: string): string {
  return PRESET_STARTERS[botLocale.value][id] ?? botCopy.value.starterFallback;
}

function botPresetIcon(id: string) {
  return PRESET_ICONS[id as keyof typeof PRESET_ICONS] ?? Sparkles;
}

function filled(key: ThreadTextKey, value: string | number): string {
  return t(key).replace("{count}", String(value)).replace("{size}", String(value));
}

function memberAgentLabel(thread: Thread): string {
  return thread.executionDriver || thread.switchTarget?.agent || threadProfileId(thread) || "";
}

function stopPersonaRotation(): void {
  if (personaTimer === undefined) return;
  clearInterval(personaTimer);
  personaTimer = undefined;
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Cycle the Persona examples while the field is empty, and stop the moment a reader
 *  starts typing into it: text under a caret must never change on its own. */
function startPersonaRotation(): void {
  stopPersonaRotation();
  personaExample.value = 0;
  if (!isDirect.value || prefersReducedMotion()) return;
  personaTimer = setInterval(() => {
    if (persona.value.trim() || personaFocused.value) return;
    personaExample.value = (personaExample.value + 1) % personaExamples.value.length;
  }, PERSONA_ROTATE_MS);
}

function resetDraft(): void {
  stopPersonaRotation();
  title.value = "";
  agent.value = "";
  model.value = "";
  effort.value = "";
  workspaceId.value = "";
  customWorkspacePath.value = "";
  workspaceMode.value = "private";
  botId.value = "";
  groupId.value = "";
  memberIds.value = "";
  selectedMembers.value = [];
  memberSearch.value = "";
  memberCandidates.value = [];
  membersLoading.value = false;
  memberEpoch++;
  persona.value = "";
  starter.value = "";
  avatar.value = props.kind === "direct" ? randomCharacterAvatar(FRIENDLY_EXPRESSIONS) : undefined;
  avatarPreviewState.value = "idle";
  avatarView.value = false;
  instructions.value = "";
  presetEpoch++;
  presetOptions.value = BUILTIN_BOT_PRESETS.map((preset) => ({ ...preset }));
  selectedPresetId.value = null;
  appliedPresetName.value = "";
  createdThread.value = null;
  createdRevision.value = 1;
  createdWorkspaceAllocated.value = false;
  createdSettingsApplied.value = false;
  createdTarget = undefined;
  createdWorkspaceMode.value = "private";
  modelOptions.value = [];
  effortOptions.value = [];
  modelProbeEpoch++;
  refreshEpoch++;
  mode.value = "create";
  attachEpoch++;
  nativeEpoch++;
  nativeSessions.value = [];
  nativeSearch.value = "";
  nativeLoading.value = false;
  nativeError.value = null;
  nativeUnavailable.value = false;
  nativeUnsupported.value = false;
  nativeSupported.value = true;
  nativeNextCursor.value = undefined;
  selectedNative.value = null;
  submitting.value = false;
  loadingModels.value = false;
  refreshingModels.value = false;
  policy.routing = "lead";
  policy.collaboration = "dispatch";
  policy.memory = "on";
  policy.isolation = "shared";
  error.value = null;
}

function shuffleAvatar(): void {
  avatar.value = randomCharacterAvatar(FRIENDLY_EXPRESSIONS);
  avatarPreviewState.value = "idle";
}

function normalizeBotPresets(value: unknown): BotPreset[] {
  const record = typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as { presets?: unknown }
    : undefined;
  if (!Array.isArray(record?.presets)) return [];
  const seen = new Set<string>();
  const presets: BotPreset[] = [];
  for (const entry of record.presets) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) continue;
    const candidate = entry as Record<string, unknown>;
    const id = typeof candidate.id === "string" ? candidate.id.trim() : "";
    const name = typeof candidate.name === "string" ? candidate.name.trim() : "";
    if (!id || id === "blank" || !name || seen.has(id)) continue;
    seen.add(id);
    presets.push({
      id,
      name,
      description: typeof candidate.description === "string" ? candidate.description.trim() : "",
      instructions: typeof candidate.instructions === "string" ? candidate.instructions.trim() : "",
    });
    if (presets.length >= 50) break;
  }
  return presets;
}

/** Presets decorate the draft; they never gate it. The four built-ins are already
 *  on screen, and a missing plugin or a failed call leaves them there silently. */
async function loadBotPresets(): Promise<void> {
  const epoch = ++presetEpoch;
  presetOptions.value = BUILTIN_BOT_PRESETS.map((preset) => ({ ...preset }));
  if (!isDirect.value) return;
  const instance = targetInstance.value;
  if (!instance) return;
  try {
    const result = await store.rpc<unknown>("plugin.persona_bot.presets", {}, { instanceId: instance });
    if (epoch !== presetEpoch) return;
    const presets = normalizeBotPresets(result);
    if (presets.length) presetOptions.value = presets;
  } catch {
    // The built-in roster above is the fallback; never surface a template error.
  }
}

function selectBotPreset(id: string): void {
  const preset = id === "blank" ? undefined : presetOptions.value.find((entry) => entry.id === id);
  if (id !== "blank" && !preset) return;
  // A title the reader typed is theirs. Only an empty or still-untouched
  // template name follows the template being picked.
  if (!title.value.trim() || title.value.trim() === appliedPresetName.value) {
    title.value = preset?.name ?? "";
  }
  if (preset) {
    persona.value = preset.description;
    instructions.value = preset.instructions;
    starter.value = botPresetStarter(preset.id);
    selectedPresetId.value = preset.id;
    appliedPresetName.value = preset.name;
  } else {
    persona.value = "";
    instructions.value = "";
    starter.value = "";
    selectedPresetId.value = null;
    appliedPresetName.value = "";
  }
}

function chooseWorkspaceMode(next: "private" | "public"): void {
  if (workspaceMode.value === next) return;
  workspaceMode.value = next;
  customWorkspacePath.value = "";
  if (next === "public" && !workspaceId.value.trim()) {
    workspaceId.value = workspaceOptions.value[0]?.id ?? "";
  }
}

function openAvatarView(): void {
  avatarView.value = true;
}

function closeAvatarView(): void {
  avatarView.value = false;
}

function groupCandidates(instance: string): Array<{ thread: Thread; profileId: string }> {
  return store.threadsForKinds(instance, ["direct"])
    .filter((thread) => thread.status !== "deleted")
    .map((thread) => ({ thread, profileId: threadProfileId(thread) }))
    .filter((entry): entry is { thread: Thread; profileId: string } => Boolean(entry.profileId));
}

async function loadMemberCandidates(): Promise<void> {
  const epoch = ++memberEpoch;
  const account = store.accountEpoch();
  const instance = targetInstance.value;
  if (!instance) {
    memberCandidates.value = [];
    membersLoading.value = false;
    return;
  }
  const cached = groupCandidates(instance);
  memberCandidates.value = cached;
  if (cached.length) {
    membersLoading.value = false;
    return;
  }
  membersLoading.value = true;
  try {
    await store.loadThreads({ instanceId: instance, kind: "direct", limit: 100 }).catch(() => undefined);
  } finally {
    if (epoch === memberEpoch && account === store.accountEpoch()) {
      memberCandidates.value = groupCandidates(instance);
      membersLoading.value = false;
    }
  }
}

function toggleMember(profileId: string): void {
  selectedMembers.value = selectedMembers.value.includes(profileId)
    ? selectedMembers.value.filter((id) => id !== profileId)
    : [...selectedMembers.value, profileId];
  memberIds.value = selectedMembers.value.join(", ");
}

function onInstanceChange(next: string): void {
  if (next === instanceId.value) return;
  instanceId.value = next;
  executionInstanceId.value = next;
  customWorkspacePath.value = "";
  selectedMembers.value = [];
  memberIds.value = "";
  memberSearch.value = "";
  memberCandidates.value = [];
  if (isGroup.value) void loadMemberCandidates();
}

async function loadModels(forceRefresh = false): Promise<void> {
  const epoch = ++modelProbeEpoch;
  const instance = targetInstance.value;
  const target = executionInstanceId.value || instance;
  const agentName = agent.value.trim();
  // A new Bot has no workspace picker; probe against any existing one just for
  // model suggestions, and simply skip suggestions when none exists. Sessions
  // and Groups probe against the chosen registered workspace; a staged custom
  // path is not registered yet and must never be sent as a workspace id.
  const selectedWorkspace = workspaceId.value.trim();
  const fallbackWorkspace = workspaceOptions.value[0]?.id.trim() ?? "";
  const workspace = isDirect.value
    ? fallbackWorkspace
    : selectedWorkspace || (customWorkspacePath.value.trim() ? "" : fallbackWorkspace);
  if (!target || !agentName || !workspace) {
    if (!forceRefresh) {
      modelOptions.value = [];
      effortOptions.value = [];
      model.value = "";
      effort.value = "";
    }
    loadingModels.value = false;
    refreshingModels.value = false;
    return;
  }
  if (!forceRefresh) {
    // Reuse anything already known for this machine + agent while the sync runs
    // (and in case nothing new comes back); don't flash an empty list.
    const cachedModels = store.cachedModelsFor(target, agentName, workspace);
    if (cachedModels?.length) modelOptions.value = cachedModels;
    const cachedCapabilities = store.cachedCapabilitiesFor(target, agentName, workspace);
    if (cachedCapabilities) {
      const cachedEfforts = extractEffortOptions(cachedCapabilities.efforts);
      if (cachedEfforts.length) effortOptions.value = cachedEfforts;
    }
  }
  loadingModels.value = true;
  if (forceRefresh) refreshingModels.value = true;
  try {
    const loadedModels = await store.loadExecutionModels(
      instance,
      target,
      agentName,
      workspace,
      forceRefresh ? { refresh: true } : undefined,
    );
    if (epoch !== modelProbeEpoch) return;
    modelOptions.value = loadedModels;
    try {
      const capabilities = await store.loadExecutionCapabilities(
        instance,
        target,
        agentName,
        workspace,
        undefined,
        forceRefresh ? { refresh: true } : undefined,
      );
      if (epoch !== modelProbeEpoch) return;
      effortOptions.value = extractEffortOptions(capabilities.efforts);
    } catch {
      // Keep the last known effort list when a refresh probe is unavailable.
    }
  } catch (cause) {
    if (epoch !== modelProbeEpoch) return;
    if (isDirect.value) {
      // Model hints are optional for a new Bot; keep what we have, never block it.
      return;
    }
    // A cold runtime without an active probe is expected before any session runs;
    // model selection is optional and must not block or alarm the creation form.
    if (!(cause instanceof ThreadRpcError && cause.code === "runtime-probe-unavailable")) {
      error.value = cause instanceof Error ? cause.message : String(cause);
    }
  } finally {
    if (epoch === modelProbeEpoch) {
      loadingModels.value = false;
      refreshingModels.value = false;
    }
  }
}

async function refreshTarget(initial: boolean): Promise<void> {
  const epoch = ++refreshEpoch;
  if (mode.value === "attach") {
    nativeEpoch++;
    nativeSessions.value = [];
    nativeNextCursor.value = undefined;
    selectedNative.value = null;
  }
  const target = executionInstanceId.value || targetInstance.value;
  if (!target) return;
  loading.value = true;
  error.value = null;
  try {
    agentOptions.value = [];
    workspaceOptions.value = [];
    if (!initial) {
      agent.value = "";
      workspaceId.value = "";
      customWorkspacePath.value = "";
      model.value = "";
      effort.value = "";
    }
    const [agentsResult, workspacesResult] = await Promise.allSettled([
      store.loadRemoteAgents(target),
      store.loadInstanceWorkspaces(targetInstance.value, target),
    ]);
    if (epoch !== refreshEpoch) return;
    const loadedAgents = agentsResult.status === "fulfilled" ? agentsResult.value : [];
    const loadedWorkspaces = workspacesResult.status === "fulfilled" ? workspacesResult.value : [];
    const publicWorkspaces = loadedWorkspaces.filter((workspace) => workspace.kind !== "dedicated");
    agentOptions.value = loadedAgents;
    workspaceOptions.value = publicWorkspaces;
    suppressSelectionWatch = true;
    if (initial || !loadedAgents.some((option) => option.name === agent.value)) {
      agent.value = loadedAgents[0]?.name ?? "";
    }
    if (initial || !publicWorkspaces.some((option) => option.id === workspaceId.value)) {
      workspaceId.value = publicWorkspaces[0]?.id ?? "";
    }
    suppressSelectionWatch = false;
    if (agentsResult.status === "rejected") {
      const cause = agentsResult.reason;
      error.value = cause instanceof Error ? cause.message : String(cause);
    } else if (!isDirect.value && workspacesResult.status === "rejected") {
      // A new Bot never touches existing workspaces; it creates its own.
      const cause = workspacesResult.reason;
      error.value = cause instanceof Error ? cause.message : String(cause);
    }
    // Agents and workspaces are enough to create. Model probing is optional and
    // can take seconds on a cold runtime, so it must not hold the primary button.
    loading.value = false;
    if (mode.value === "attach" && epoch === refreshEpoch) void loadNativeSessions();
    await loadModels();
  } catch (cause) {
    if (epoch === refreshEpoch) error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (epoch === refreshEpoch) {
      suppressSelectionWatch = false;
      loading.value = false;
    }
  }
}

async function loadNativeSessions(cursor?: string): Promise<void> {
  const append = Boolean(cursor);
  const epoch = ++nativeEpoch;
  nativeError.value = null;
  if (!append) {
    nativeSessions.value = [];
    nativeNextCursor.value = undefined;
    selectedNative.value = null;
    nativeUnavailable.value = false;
    nativeUnsupported.value = false;
    nativeSupported.value = true;
  }
  const instance = effectiveInstance.value;
  if (!canAttachNative.value || !instance || !agent.value.trim() || !workspaceId.value.trim()) {
    nativeSessions.value = [];
    nativeNextCursor.value = undefined;
    nativeLoading.value = false;
    return;
  }
  nativeLoading.value = true;
  try {
    const result = await store.rpc<NativeSessionList>("plugin.native_sessions.list", {
      instanceId: instance,
      agent: agent.value.trim(),
      workspace: workspaceId.value.trim(),
      ...(cursor ? { cursor } : {}),
    }, { instanceId: instance });
    if (epoch !== nativeEpoch) return;
    const normalized = normalizeNativeSessions(result);
    nativeSessions.value = append
      ? [...nativeSessions.value, ...normalized.sessions.filter((session) =>
        !nativeSessions.value.some((existing) => existing.sessionId === session.sessionId))]
      : normalized.sessions;
    nativeNextCursor.value = normalized.nextCursor && normalized.nextCursor !== cursor
      ? normalized.nextCursor
      : undefined;
    nativeSupported.value = normalized.supported;
    nativeUnsupported.value = !normalized.supported;
    nativeUnavailable.value = false;
  } catch (cause) {
    if (epoch !== nativeEpoch) return;
    if (!append) nativeSessions.value = [];
    if (rpcUnavailable(cause)) {
      nativeUnavailable.value = true;
      nativeUnsupported.value = false;
      nativeSupported.value = true;
    } else {
      nativeError.value = cause instanceof Error ? cause.message : t("attachNativeFailed");
    }
  } finally {
    if (epoch === nativeEpoch) nativeLoading.value = false;
  }
}

function attachSnapshot(): string {
  return [
    props.open ? "open" : "closed",
    effectiveInstance.value,
    agent.value.trim(),
    workspaceId.value.trim(),
    selectedNative.value ?? "",
  ].join("\u0000");
}

watch(mode, (value) => {
  attachEpoch++;
  customWorkspacePath.value = "";
  if (!props.open) return;
  if (value === "attach") void loadNativeSessions();
  else {
    nativeEpoch++;
    nativeSessions.value = [];
    nativeSearch.value = "";
    nativeError.value = null;
    nativeUnavailable.value = false;
    nativeUnsupported.value = false;
    nativeSupported.value = true;
    nativeNextCursor.value = undefined;
    selectedNative.value = null;
    nativeLoading.value = false;
  }
});

function selectWorkspaceId(id: string): void {
  suppressSelectionWatch = true;
  workspaceId.value = id;
  customWorkspacePath.value = "";
  suppressSelectionWatch = false;
}

function rememberCreatedWorkspace(workspace: Workspace, machineId: string): void {
  if (workspace.kind === "dedicated") return;
  const stored = store.data.workspaces[machineId] ?? [];
  const storedIndex = stored.findIndex((entry) => entry.id === workspace.id);
  store.data.workspaces[machineId] = storedIndex < 0
    ? [...stored, workspace]
    : stored.map((entry, index) => index === storedIndex ? workspace : entry);
  const option = { id: workspace.id, name: workspace.name, cwd: workspace.cwd };
  const optionIndex = workspaceOptions.value.findIndex((entry) => entry.id === workspace.id);
  workspaceOptions.value = optionIndex < 0
    ? [...workspaceOptions.value, option]
    : workspaceOptions.value.map((entry, index) => index === optionIndex ? option : entry);
}

async function refreshWorkspaceOptionsFor(machineId: string): Promise<Array<{ id: string; name: string; cwd: string }>> {
  const loaded = await store.loadInstanceWorkspaces(targetInstance.value, machineId);
  const publicWorkspaces = loaded
    .filter((workspace) => workspace.kind !== "dedicated")
    .map((workspace) => ({ id: workspace.id, name: workspace.name, cwd: workspace.cwd }));
  workspaceOptions.value = publicWorkspaces;
  return publicWorkspaces;
}

function workspaceCreateError(cause: unknown): Error {
  const code = cause instanceof ThreadRpcError ? cause.code : "";
  const detail = cause instanceof Error ? cause.message : String(cause ?? "");
  const haystack = `${code} ${detail}`.toLowerCase();
  if (code === "dedicated-workspace-restricted") return new Error(t("workspaceDedicatedRestricted"));
  if (code === "workspace-conflict") return new Error(t("workspaceConflictFailed"));
  if (/not[-_ ]?absolute|invalid[-_ ]?workspace[-_ ]?path|workspace[-_ ]?invalid[-_ ]?path/.test(haystack)
    || haystack.includes("absolute path")) {
    return new Error(t("workspaceInvalidPath"));
  }
  if (/enoent|no such file|not a directory|not[-_ ]?directory|does not exist|directory[-_ ]?missing|directory[-_ ]?not[-_ ]?found|workspace[-_ ]?not[-_ ]?found|workspace[-_ ]?missing|not-found/.test(haystack)) {
    return new Error(t("workspaceDirectoryMissing"));
  }
  return new Error(detail ? `${t("workspaceCreateFailed")} ${detail}` : t("workspaceCreateFailed"));
}

/** Make sure the staged custom folder is a registered workspace before a
 *  Thread or native session references it. A successful create is committed
 *  to `workspaceId` immediately so a later retry never registers a second copy. */
async function ensureSelectedWorkspace(machineId: string): Promise<string> {
  if (isDirect.value && workspaceMode.value === "private") return "";
  const existingId = workspaceId.value.trim();
  if (existingId) return existingId;
  const staged = customWorkspacePath.value.trim();
  if (!staged) return "";
  const cleaned = cleanWorkspacePathInput(staged);
  if (!isAbsoluteWorkspacePath(cleaned)) throw new Error(t("workspaceInvalidPath"));
  const normalized = normalizeWorkspacePath(cleaned);
  if (!normalized) throw new Error(t("workspaceInvalidPath"));
  const duplicate = findWorkspaceByPath(workspaceOptions.value, normalized);
  if (duplicate) {
    selectWorkspaceId(duplicate.id);
    return duplicate.id;
  }
  const existingNames = new Set(workspaceOptions.value.map((workspace) => workspace.name));
  let name = deriveWorkspaceName(normalized, existingNames);
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const routing = machineId !== targetInstance.value ? { instanceId: machineId } : undefined;
    try {
      const result = await store.rpc<{ workspace: Workspace }>("workspaces.mutate", {
        instanceId: machineId,
        action: "create",
        name,
        cwd: normalized,
      }, routing);
      const created = result?.workspace;
      if (!created || !created.id) throw new Error(t("workspaceCreateFailed"));
      rememberCreatedWorkspace(created, machineId);
      selectWorkspaceId(created.id);
      return created.id;
    } catch (cause) {
      lastError = cause;
      if (cause instanceof ThreadRpcError && cause.code === "workspace-conflict") {
        existingNames.add(name);
        let refreshed = workspaceOptions.value;
        try {
          refreshed = await refreshWorkspaceOptionsFor(machineId);
        } catch {
          refreshed = workspaceOptions.value;
        }
        for (const workspace of refreshed) existingNames.add(workspace.name);
        const duplicateAfter = findWorkspaceByPath(refreshed, normalized);
        if (duplicateAfter) {
          selectWorkspaceId(duplicateAfter.id);
          return duplicateAfter.id;
        }
        if (attempt < 2) {
          name = deriveWorkspaceName(normalized, existingNames);
          continue;
        }
      }
      break;
    }
  }
  throw workspaceCreateError(lastError);
}

async function attachNativeSession(): Promise<void> {
  if (submitting.value || !nativeActionAvailable.value) return;
  const session = selectedNativeSession.value;
  const instance = effectiveInstance.value;
  if (!session || !instance) return;
  const epoch = ++attachEpoch;
  submitting.value = true;
  error.value = null;
  try {
    await ensureSelectedWorkspace(instance);
    if (epoch !== attachEpoch || !props.open) return;
    const workspace = workspaceId.value.trim();
    if (!workspace) throw new Error(t("workspaceInvalidPath"));
    const snapshot = attachSnapshot();
    const result = await store.rpc<NativeSessionAttachResult>("plugin.native_sessions.attach", {
      instanceId: instance,
      agent: agent.value.trim(),
      workspace,
      agentSessionId: session.sessionId,
      ...(title.value.trim() ? { title: title.value.trim() } : {}),
      ...(model.value.trim() ? { model: model.value.trim() } : {}),
      ...(effort.value.trim() ? { effort: effort.value.trim() } : {}),
    }, { instanceId: instance });
    // A late response belongs to the target that was visible when the call
    // started. Never open it after the dialog moved or closed.
    if (epoch !== attachEpoch || snapshot !== attachSnapshot()) return;
    const thread = result.thread as Thread;
    if (!thread || typeof thread.id !== "string") throw new Error("The Agent returned no Thread.");
    store.rememberThread(thread, instance);
    const scope: ThreadScope = { instanceId: instance, threadId: thread.id };
    emit("created", { thread, scope });
    emit("close");
  } catch (cause) {
    if (epoch !== attachEpoch) return;
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (epoch === attachEpoch) submitting.value = false;
  }
}

async function initialize(): Promise<void> {
  const dialogEpoch = ++initializeEpoch;
  resetDraft();
  loading.value = true;
  startPersonaRotation();
  const host = await store.client.config?.().catch(() => undefined);
  if (dialogEpoch !== initializeEpoch) return;
  hostConfig.value = host ?? {};
  try {
    await store.loadRemoteInstances(true);
    if (dialogEpoch !== initializeEpoch) return;
    if (!instanceId.value) instanceId.value = props.instanceId ?? store.data.remoteInstances[0]?.instanceId ?? "";
    executionInstanceId.value = instanceId.value;
    await refreshTarget(true);
    if (dialogEpoch !== initializeEpoch) return;
    if (isDirect.value) void loadBotPresets();
    if (isGroup.value) void loadMemberCandidates();
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (dialogEpoch === initializeEpoch) loading.value = false;
  }
}

onMounted(() => { void ensureInstanceNames(store); });
onBeforeUnmount(() => { stopPersonaRotation(); });

watch(() => props.open, (open) => {
  if (open) void initialize();
  else {
    initializeEpoch++;
    attachEpoch++;
    nativeEpoch++;
    memberEpoch++;
    presetEpoch++;
    customWorkspacePath.value = "";
    stopPersonaRotation();
  }
}, { immediate: true });

watch(executionInstanceId, (value, previous) => {
  if (props.open && previous && value !== previous) void refreshTarget(false);
});

watch(targetInstance, () => {
  if (props.open && isDirect.value) void loadBotPresets();
  if (props.open && isGroup.value) void loadMemberCandidates();
});

watch(workspaceId, () => {
  if (props.open && !suppressSelectionWatch) {
    void loadModels();
    if (mode.value === "attach" && !customWorkspacePath.value.trim()) void loadNativeSessions();
  }
}, { flush: "sync" });

watch(workspaceMode, () => {
  error.value = "";
});

watch(agent, (value, previous) => {
  if (suppressSelectionWatch || value === previous) return;
  model.value = "";
  effort.value = "";
  modelOptions.value = [];
  effortOptions.value = [];
  modelProbeEpoch++;
  if (mode.value === "attach") void loadNativeSessions();
}, { flush: "sync" });

function parseMemberIds(): string[] {
  return [...new Set(memberIds.value.split(/[\s,]+/).map((value) => value.trim()).filter(Boolean))];
}

/** The target this dialog is creating with: agent plus optional model, effort
 *  and remote execution machine. It becomes the thread's initial target in
 *  threads.create instead of a follow-up pending switch. */
function initialTargetFor(target: string, agentOnly = true): ThreadSwitchTarget | undefined {
  const chosenAgent = agent.value.trim();
  if (!chosenAgent) return undefined;
  const chosenModel = model.value.trim();
  const chosenEffort = effort.value.trim();
  // Existing Bot profiles keep their own agent unless the user explicitly
  // changes model or effort; only new sessions/Bots synthesize agent-only.
  if ((!agentOnly || botId.value.trim()) && !chosenModel && !chosenEffort) return undefined;
  return {
    agent: chosenAgent,
    ...(chosenModel ? { model: chosenModel } : {}),
    ...(chosenEffort ? { effort: chosenEffort } : {}),
    ...(target === targetInstance.value ? {} : { executionInstanceId: target }),
  };
}

function sameTarget(left: ThreadSwitchTarget | undefined, right: ThreadSwitchTarget | undefined): boolean {
  return left?.agent === right?.agent
    && (left?.model ?? "") === (right?.model ?? "")
    && (left?.effort ?? "") === (right?.effort ?? "")
    && (left?.executionInstanceId ?? "") === (right?.executionInstanceId ?? "");
}

/** A new Bot defaults to its own private workspace. Choosing a public workspace
 *  is an explicit opt-out, so the two paths never mix. Everything before
 *  `emit("created")` runs in steps, and a retry after any failure resumes at the
 *  first step that has not taken effect — the same Bot, the same workspace, no
 *  orphan second copy, no `revision-conflict`. */
async function submitBot(target: string): Promise<void> {
  if (createdThread.value && !createdWorkspaceAllocated.value && workspaceMode.value !== createdWorkspaceMode.value) {
    createdThread.value = null;
    createdRevision.value = 0;
    createdWorkspaceMode.value = workspaceMode.value;
    createdWorkspaceAllocated.value = false;
    createdSettingsApplied.value = false;
    createdTarget = undefined;
  }
  if (!createdThread.value) {
    const publicWorkspace = workspaceMode.value === "public" ? workspaceId.value.trim() : "";
    const initialTarget = initialTargetFor(target);
    const created = await store.createThread({
      instanceId: targetInstance.value,
      kind: "direct",
      ...(agent.value.trim() ? { agent: agent.value.trim() } : {}),
      ...(title.value.trim() ? { title: title.value.trim() } : {}),
      ...(botId.value.trim() ? { botId: botId.value.trim() } : {}),
      ...(publicWorkspace ? { workspace: publicWorkspace } : {}),
      ...(target === targetInstance.value ? {} : { executionInstanceId: target }),
      ...(initialTarget ? { target: initialTarget } : {}),
    });
    createdThread.value = created;
    createdRevision.value = created.revision;
    createdWorkspaceMode.value = workspaceMode.value;
    createdWorkspaceAllocated.value = Boolean(publicWorkspace);
    createdTarget = initialTarget;
    createdSettingsApplied.value = false;
  }
  const created = createdThread.value;
  const scope: ThreadScope = { instanceId: targetInstance.value, threadId: created.id };

  if (!createdWorkspaceAllocated.value && createdWorkspaceMode.value === "private") {
    const allocated = await allocateBotWorkspace(store, { instanceId: targetInstance.value, threadId: created.id });
    if (!allocated.ok) {
      error.value = allocated.unavailable
        ? t("botWorkspaceUnavailable")
        : `${t("botWorkspaceFailed")} ${allocated.message}`.trim();
      // Fail closed: keep the Bot for retry, show why, create nothing more.
      return;
    }
    const data = allocated.data as {
      workspace?: { id?: string };
      bot?: { revision?: number; workspaceId?: string };
    };
    const bot = data.bot;
    createdRevision.value = typeof bot?.revision === "number" ? bot.revision : createdRevision.value + 1;
    createdWorkspaceAllocated.value = true;
    const workspaceId = bot?.workspaceId ?? data.workspace?.id;
    createdThread.value = {
      ...created,
      revision: createdRevision.value,
      ...(workspaceId ? { workspaceId } : {}),
    };
  }

  let emittedThread: Thread = createdThread.value;

  const targetNow = initialTargetFor(target);
  if (targetNow && !sameTarget(createdTarget, targetNow)) {
    const updated = await store.switchSet(scope, targetNow, createdRevision.value);
    createdRevision.value = updated.revision;
    createdTarget = targetNow;
    createdThread.value = {
      ...(createdThread.value ?? created),
      revision: createdRevision.value,
      switchTarget: updated.switchTarget,
    };
    emittedThread = updated;
  }

  if ((persona.value || avatar.value || instructions.value || starter.value.trim()) && !createdSettingsApplied.value) {
    const updated = await store.updateThread(scope, {
      settings: {
        ...(persona.value ? { persona: persona.value } : {}),
        ...(avatar.value ? { avatar: { ...avatar.value } } : { avatar: null }),
        ...(instructions.value ? { instructions: instructions.value } : {}),
        ...(starter.value.trim() ? { starterPrompts: [starter.value.trim()] } : {}),
      },
    });
    createdRevision.value = updated.revision;
    createdSettingsApplied.value = true;
    createdThread.value = { ...(createdThread.value ?? created), revision: createdRevision.value };
    emittedThread = updated;
    rememberThreadAvatar(updated.id, avatar.value, updated.revision);
  }

  // Emit the Bot as it actually stands: workspace attached, latest revision.
  const finalThread = await store.loadThread(scope).catch(() => null) ?? emittedThread;
  createdThread.value = finalThread;
  createdRevision.value = finalThread.revision;
  emit("created", { thread: finalThread, scope });
  emit("close");
}

async function submit(): Promise<void> {
  if (submitting.value) return;
  if (!canCreate.value) return;
  if (mode.value === "attach") {
    await attachNativeSession();
    return;
  }
  submitting.value = true;
  error.value = null;
  try {
    const target = executionInstanceId.value || targetInstance.value;
    await ensureSelectedWorkspace(target);

    if (isDirect.value) {
      await submitBot(target);
      return;
    }

    const initialTarget = initialTargetFor(target, !isGroup.value);
    let thread = createdThread.value;
    if (!thread) {
      thread = await store.createThread({
        instanceId: targetInstance.value,
        kind: props.kind,
        ...(agent.value.trim() ? { agent: agent.value.trim() } : {}),
        ...(workspaceId.value.trim() ? { workspace: workspaceId.value.trim() } : {}),
        ...(title.value.trim() ? { title: title.value.trim() } : {}),
        ...(isGroup.value && groupId.value.trim() ? { groupId: groupId.value.trim() } : {}),
        ...(target === targetInstance.value ? {} : { executionInstanceId: target }),
        ...(initialTarget ? { target: initialTarget } : {}),
      });
      createdTarget = initialTarget;
    } else if (initialTarget && !sameTarget(createdTarget, initialTarget)) {
      thread = await store.switchSet({ instanceId: targetInstance.value, threadId: thread.id }, initialTarget, thread.revision);
      createdTarget = initialTarget;
    }
    createdThread.value = thread;
    const scope: ThreadScope = { instanceId: targetInstance.value, threadId: thread.id };

    if (isGroup.value) {
      for (const memberId of parseMemberIds()) {
        await store.mutateParticipant(scope, { action: "add", botId: memberId });
      }
      await store.updatePolicy(scope, {
        routing: policy.routing,
        collaboration: policy.collaboration,
        memory: policy.memory,
        isolation: policy.isolation,
      });
    }

    emit("created", { thread, scope });
    emit("close");
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    submitting.value = false;
  }
}

function close(): void {
  if (!submitting.value) emit("close");
}

type ThreadDraftPatch = {
  instanceId?: string;
  executionInstanceId?: string;
  agent?: string;
  model?: string;
  effort?: string;
  workspaceId?: string;
  title?: string;
  botId?: string;
  groupId?: string;
  memberIds?: string;
  persona?: string;
  instructions?: string;
  starter?: string;
  workspaceMode?: "private" | "public";
  avatar?: BotAvatarConfig;
  policy?: Partial<Policy>;
};

function setDraft(patch: ThreadDraftPatch): void {
  if (patch.instanceId !== undefined) instanceId.value = patch.instanceId;
  if (patch.executionInstanceId !== undefined) executionInstanceId.value = patch.executionInstanceId;
  if (patch.agent !== undefined) agent.value = patch.agent;
  if (patch.model !== undefined) model.value = patch.model;
  if (patch.effort !== undefined) effort.value = patch.effort;
  if (patch.workspaceId !== undefined) workspaceId.value = patch.workspaceId;
  if (patch.title !== undefined) title.value = patch.title;
  if (patch.botId !== undefined) botId.value = patch.botId;
  if (patch.groupId !== undefined) groupId.value = patch.groupId;
  if (patch.memberIds !== undefined) {
    memberIds.value = patch.memberIds;
    selectedMembers.value = parseMemberIds();
  }
  if (patch.persona !== undefined) persona.value = patch.persona;
  if (patch.instructions !== undefined) instructions.value = patch.instructions;
  if (patch.starter !== undefined) starter.value = patch.starter;
  if (patch.workspaceMode !== undefined) workspaceMode.value = patch.workspaceMode;
  if (patch.avatar !== undefined) avatar.value = patch.avatar;
  if (patch.policy) Object.assign(policy, patch.policy);
}

const overrideContext = computed(() => ({
  store,
  open: props.open,
  kind: props.kind,
  locale: props.locale,
  draft: {
    instanceId: instanceId.value,
    executionInstanceId: executionInstanceId.value,
    agent: agent.value,
    model: model.value,
    effort: effort.value,
    workspaceId: workspaceId.value,
    title: title.value,
    botId: botId.value,
    groupId: groupId.value,
    memberIds: memberIds.value,
    persona: persona.value,
    instructions: instructions.value,
    starter: starter.value,
    workspaceMode: workspaceMode.value,
    avatar: avatar.value,
    policy: { ...policy },
  },
  mode: mode.value,
  avatarView: avatarView.value,
  members: selectedMembers.value,
  memberCandidates: memberCandidates.value.map((entry) => entry.profileId),
  loadingMembers: membersLoading.value,
  canCreate: canCreate.value,
  loading: loading.value,
  submitting: submitting.value,
  error: error.value,
  agents: agentOptions.value,
  workspaces: workspaceOptions.value,
  models: modelOptions.value,
  efforts: effortOptions.value,
  nativeSessions: filteredNativeSessions.value,
  selectedNative: selectedNative.value,
  nativeUnavailable: nativeUnavailable.value,
  nativeUnsupported: nativeUnsupported.value,
  close,
  refresh: initialize,
  submit,
  attachNativeSession,
  setMode: (next: typeof mode.value) => { mode.value = next; },
  setDraft,
  shuffleAvatar,
  openAvatarView,
  closeAvatarView,
  toggleMember,
}));
const overrideContextKey = computed(() => JSON.stringify({
  open: props.open,
  kind: props.kind,
  instanceId: instanceId.value,
  executionInstanceId: executionInstanceId.value,
  agent: agent.value,
  model: model.value,
  effort: effort.value,
  workspaceId: workspaceId.value,
  workspaceMode: workspaceMode.value,
  title: title.value,
  mode: mode.value,
  avatarView: avatarView.value,
  members: selectedMembers.value,
  loading: loading.value,
  submitting: submitting.value,
  error: error.value,
  agents: agentOptions.value.length,
  workspaces: workspaceOptions.value.length,
  native: nativeSessions.value.length,
  selectedNative: selectedNative.value,
}));
</script>

<template>
  <PluginSlot v-if="open" name="thread-dialog" replace :context="overrideContext" :context-key="overrideContextKey">
  <div v-if="open" class="thread-dialog-backdrop" data-test="thread-dialog" @click.self="close" @keydown.esc="close">
    <section class="thread-dialog" role="dialog" aria-modal="true" :aria-label="t('newThreadAria')">
      <header class="thread-dialog-header">
        <div class="thread-dialog-heading">
          <p class="thread-dialog-eyebrow">{{ dialogEyebrow }}</p>
          <div class="thread-dialog-title-row">
            <h2 class="thread-dialog-title">{{ dialogTitle }}</h2>
            <span
              v-if="showInstanceBadge"
              class="thread-dialog-instance"
              data-test="thread-dialog-instance-badge"
              :data-instance-id="targetInstance"
              :title="targetInstance"
            >{{ machineLabel(targetInstance) }}</span>
          </div>
        </div>
        <button type="button" class="thread-dialog-close" data-test="thread-dialog-close" :aria-label="t('cancel')" :disabled="submitting" @click="close">
          <X :size="18" />
        </button>
      </header>

      <form class="thread-dialog-form" @submit.prevent="submit">
        <div class="thread-dialog-body thin-scroll">
          <p v-if="error" class="thread-dialog-error" role="alert" data-test="thread-dialog-error">{{ error }}</p>

          <section v-if="avatarView" class="thread-avatar-view" data-test="thread-dialog-avatar-view">
            <p class="thread-avatar-hint">{{ t('avatarEditorHint') }}</p>
            <BotAvatarEditor
              v-model="avatar"
              :driver="agent"
              :name="title"
              :preview-state="avatarPreviewState"
              @update:preview-state="avatarPreviewState = $event"
            />
          </section>

          <template v-else>
            <div v-if="canAttachNative" class="thread-dialog-modes" role="tablist" :aria-label="t('attachNativeTitle')">
              <button
                type="button"
                role="tab"
                data-test="thread-dialog-mode-create"
                :aria-selected="mode === 'create'"
                :class="{ 'is-active': mode === 'create' }"
                :disabled="submitting"
                @click="mode = 'create'"
              >{{ t('createMode') }}</button>
              <button
                type="button"
                role="tab"
                data-test="thread-dialog-mode-attach"
                :aria-selected="mode === 'attach'"
                :class="{ 'is-active': mode === 'attach' }"
                :disabled="submitting"
                @click="mode = 'attach'"
              >{{ t('attachMode') }}</button>
            </div>

            <section v-if="isDirect" class="thread-presets" data-test="bot-preset-strip" :aria-label="botCopy.presetsAria">
              <div class="thread-presets-head">
                <span class="thread-presets-title">{{ botCopy.presetsTitle }}</span>
                <span class="thread-presets-hint">{{ botCopy.presetsHint }}</span>
              </div>
              <div class="thread-preset-strip" role="group" :aria-label="botCopy.presetsAria">
                <button
                  type="button"
                  class="thread-preset-card"
                  :class="{ 'is-selected': selectedPresetId === null }"
                  :aria-pressed="selectedPresetId === null"
                  data-test="bot-preset-blank"
                  :disabled="submitting"
                  @click="selectBotPreset('blank')"
                >
                  <span class="thread-preset-icon"><PenLine :size="14" /></span>
                  <span class="thread-preset-name">{{ botCopy.blankName }}</span>
                  <span class="thread-preset-description">{{ botCopy.blankDescription }}</span>
                  <Check v-if="selectedPresetId === null" :size="12" class="thread-preset-check" />
                </button>
                <button
                  v-for="preset in presetOptions"
                  :key="preset.id"
                  type="button"
                  class="thread-preset-card"
                  :class="{ 'is-selected': selectedPresetId === preset.id }"
                  :aria-pressed="selectedPresetId === preset.id"
                  :data-test="`bot-preset-${preset.id}`"
                  :disabled="submitting"
                  @click="selectBotPreset(preset.id)"
                >
                  <span class="thread-preset-icon"><component :is="botPresetIcon(preset.id)" :size="14" /></span>
                  <span class="thread-preset-name">{{ preset.name }}</span>
                  <span class="thread-preset-description">{{ preset.description }}</span>
                  <Check v-if="selectedPresetId === preset.id" :size="12" class="thread-preset-check" />
                </button>
              </div>
            </section>

            <section v-if="isDirect" class="thread-card thread-identity" data-test="thread-dialog-identity">
              <div class="thread-identity-avatar">
                <BotAvatar
                  :avatar="avatar"
                  :driver="agent"
                  :name="title"
                  :size="64"
                  :state="avatarPreviewState"
                  follow
                  preview
                />
              </div>
              <div class="thread-identity-body">
                <label class="thread-field">
                  <span class="thread-label">{{ t('botName') }}</span>
                  <input v-model="title" data-test="thread-dialog-title" maxlength="500" :placeholder="namePlaceholder" :disabled="submitting" />
                </label>
                <div class="thread-identity-actions">
                  <button type="button" class="thread-chip" data-test="thread-dialog-avatar-shuffle" :disabled="submitting" @click="shuffleAvatar">
                    <Shuffle :size="14" /> {{ t('avatarShuffle') }}
                  </button>
                  <button type="button" class="thread-chip" data-test="thread-dialog-avatar-edit" :disabled="submitting" @click="openAvatarView">
                    <Sparkles :size="14" /> {{ t('avatarEdit') }}
                  </button>
                </div>
              </div>
            </section>

            <section v-else class="thread-card">
              <label class="thread-field">
                <span class="thread-label">{{ nameLabel }}</span>
                <input v-model="title" data-test="thread-dialog-title" maxlength="500" :placeholder="namePlaceholder" :disabled="submitting" />
              </label>
            </section>

            <section class="thread-card thread-grid-2">
              <div v-if="showInstanceSelect" class="thread-field">
                <span class="thread-label">{{ t('instance') }}</span>
                <SelectMenu
                  :model-value="instanceId"
                  :groups="instanceGroups"
                  :disabled="submitting"
                  data-test="thread-dialog-instance"
                  :aria-label="t('instance')"
                  :locale="locale"
                  @update:model-value="onInstanceChange"
                />
              </div>

              <div class="thread-field">
                <span class="thread-label">
                  {{ t('executionMachine') }}
                  <Tooltip :text="t('executionMachineInfo')">
                    <button type="button" class="thread-info" :aria-label="t('executionMachineInfo')" @click.prevent @mousedown.prevent>
                      <Info :size="13" />
                    </button>
                  </Tooltip>
                </span>
                <SelectMenu
                  v-model="executionInstanceId"
                  :groups="machineGroups"
                  :disabled="submitting"
                  data-test="thread-dialog-execution"
                  :aria-label="t('executionMachine')"
                  :locale="locale"
                />
              </div>

              <div class="thread-field">
                <span class="thread-label">{{ t('agent') }}</span>
                <AgentPicker v-model="agent" :agents="agentOptions" :loading="loading" :disabled="submitting" data-test="thread-dialog-agent" :locale="locale" @select="() => loadModels(false)" @commit="() => loadModels(false)" />
              </div>

              <div v-if="!isDirect" class="thread-field">
                <span class="thread-label">{{ t('workspace') }}</span>
                <WorkspacePicker
                  v-model="workspaceId"
                  v-model:custom-path="customWorkspacePath"
                  :workspaces="workspaceOptions"
                  :store="store"
                  :instance-id="executionInstanceId || targetInstance"
                  :placeholder="t('selectWorkspace')"
                  :disabled="submitting"
                  data-test="thread-dialog-workspace"
                  :aria-label="t('workspace')"
                  :locale="locale"
                />
              </div>
              <div v-else class="thread-field">
                <span class="thread-label">{{ t('workspace') }}</span>
                <div class="thread-workspace-switch" role="group" :aria-label="t('workspace')">
                  <button
                    type="button"
                    class="thread-chip thread-workspace-choice"
                    :class="{ 'is-active': workspaceMode === 'private' }"
                    :aria-pressed="workspaceMode === 'private'"
                    data-test="bot-workspace-private"
                    :disabled="submitting"
                    @click="chooseWorkspaceMode('private')"
                  >{{ botCopy.workspacePrivate }}</button>
                  <button
                    type="button"
                    class="thread-chip thread-workspace-choice"
                    :class="{ 'is-active': workspaceMode === 'public' }"
                    :aria-pressed="workspaceMode === 'public'"
                    data-test="bot-workspace-public"
                    :disabled="submitting"
                    @click="chooseWorkspaceMode('public')"
                  >{{ botCopy.workspacePublic }}</button>
                </div>
                <p v-if="workspaceMode === 'private'" class="thread-dedicated-note" data-test="thread-dialog-dedicated-workspace">
                  <strong>{{ t('dedicatedWorkspaceTitle') }}</strong>
                  <span>{{ t('dedicatedWorkspaceNote') }}</span>
                </p>
                <template v-else>
                  <WorkspacePicker
                    v-model="workspaceId"
                    v-model:custom-path="customWorkspacePath"
                    :workspaces="workspaceOptions"
                    :store="store"
                    :instance-id="executionInstanceId || targetInstance"
                    :placeholder="t('selectWorkspace')"
                    :disabled="submitting"
                    data-test="thread-dialog-workspace"
                    :aria-label="t('workspace')"
                    :locale="locale"
                  />
                  <p class="thread-workspace-hint" data-test="bot-public-workspace-note">{{ botCopy.workspacePublicHint }}</p>
                </template>
              </div>

              <div class="thread-field">
                <span class="thread-label">{{ t('model') }}</span>
                <ModelPicker v-model="model" :models="models" :candidates="modelCandidates" :loading="loadingModels" :refreshing="refreshingModels" :disabled="submitting" data-test="thread-dialog-model" :locale="locale" @refresh="loadModels(true)" />
              </div>
              <div class="thread-field">
                <span class="thread-label">{{ t('effort') }}</span>
                <SelectMenu v-if="efforts.length" v-model="effort" :groups="effortGroups" :disabled="submitting" data-test="thread-dialog-effort" :aria-label="t('effort')" :locale="locale" />
                <input v-else v-model="effort" data-test="thread-dialog-effort" :placeholder="t('defaultOption')" :disabled="submitting" />
              </div>
            </section>

            <section v-if="mode === 'attach'" class="thread-native-sessions" data-test="thread-native-sessions">
              <p class="thread-native-hint">{{ t('attachNativeHint') }}</p>
              <label class="thread-native-search">
                <Search :size="14" aria-hidden="true" />
                <input
                  v-model="nativeSearch"
                  type="search"
                  data-test="thread-native-search"
                  :placeholder="t('attachNativeSearch')"
                  :aria-label="t('attachNativeSearch')"
                  :disabled="submitting"
                />
              </label>
              <p v-if="nativeUnavailable" class="thread-native-note" data-test="thread-native-unavailable">
                {{ t('attachNativeUnavailable') }}
              </p>
              <p v-else-if="nativeUnsupported" class="thread-native-note" data-test="thread-native-unsupported">
                {{ t('attachNativeUnsupported') }}
              </p>
              <p v-else-if="nativeError" class="thread-native-note is-error" role="alert">{{ nativeError }}</p>
              <p v-else-if="nativeLoading" class="thread-native-note" role="status">
                <LoaderCircle :size="14" class="spinning" /> {{ t('attachNativeLoading') }}
              </p>
              <p v-else-if="!filteredNativeSessions.length" class="thread-native-note" data-test="thread-native-empty">
                {{ t('attachNativeEmpty') }}
              </p>
              <ul v-else class="thread-native-list" data-test="thread-native-list">
                <li v-for="session in filteredNativeSessions" :key="session.sessionId">
                  <button
                    type="button"
                    class="thread-native-item"
                    :class="{ 'is-selected': selectedNative === session.sessionId }"
                    :aria-pressed="selectedNative === session.sessionId"
                    :disabled="submitting"
                    :data-test="`thread-native-session-${session.sessionId}`"
                    @click="selectedNative = session.sessionId"
                  >
                    <span class="thread-native-item-title">{{ session.title || session.sessionId }}</span>
                    <span v-if="session.summary" class="thread-native-item-summary">{{ session.summary }}</span>
                    <span class="thread-native-item-meta">
                      <span v-if="session.updatedAt">{{ formatNativeSessionTime(session.updatedAt, resolveThreadLocale(locale) === 'zh' ? 'zh' : 'en') }}</span>
                      <span v-if="session.cwd" :title="session.cwd">{{ session.cwd }}</span>
                      <span v-if="session.attachedThreadId" class="thread-native-attached">{{ t('attachNativeAttached') }}</span>
                    </span>
                  </button>
                </li>
              </ul>
              <button
                v-if="nativeNextCursor && !nativeLoading"
                type="button"
                class="thread-native-more"
                data-test="thread-native-more"
                :disabled="submitting"
                @click="loadNativeSessions(nativeNextCursor)"
              >{{ t('loadMore') }}</button>
            </section>

            <section v-if="isDirect" class="thread-card">
              <div class="thread-field">
                <span class="thread-label">
                  {{ t('persona') }}
                  <Tooltip :text="t('personaInfo')">
                    <button type="button" class="thread-info" :aria-label="t('personaInfo')" @click.prevent @mousedown.prevent>
                      <Info :size="13" />
                    </button>
                  </Tooltip>
                </span>
                <textarea
                  v-model="persona"
                  data-test="thread-dialog-persona"
                  rows="4"
                  :placeholder="personaPlaceholder"
                  :aria-label="t('persona')"
                  :disabled="submitting"
                  @focus="personaFocused = true"
                  @blur="personaFocused = false"
                />
              </div>
            </section>

            <section v-if="isDirect" class="thread-card">
              <div class="thread-field">
                <span class="thread-label">
                  {{ t('instructions') }}
                  <Tooltip :text="t('instructionsInfo')">
                    <button type="button" class="thread-info" :aria-label="t('instructionsInfo')" @click.prevent @mousedown.prevent>
                      <Info :size="13" />
                    </button>
                  </Tooltip>
                </span>
                <textarea
                  v-model="instructions"
                  data-test="thread-dialog-instructions"
                  rows="5"
                  :placeholder="t('instructionsPlaceholder')"
                  :aria-label="t('instructions')"
                  :disabled="submitting"
                />
              </div>
              <div class="thread-field">
                <span class="thread-label">{{ botCopy.starterLabel }}</span>
                <input
                  v-model="starter"
                  data-test="thread-dialog-starter"
                  maxlength="500"
                  :placeholder="botCopy.starterPlaceholder"
                  :aria-label="botCopy.starterLabel"
                  :disabled="submitting"
                />
              </div>
            </section>

            <section v-if="isGroup" class="thread-card" data-test="thread-dialog-members">
              <div class="thread-members-head">
                <span class="thread-label">{{ t('members') }}</span>
                <span v-if="selectedMembers.length" class="thread-members-count" data-test="thread-dialog-members-count">
                  {{ filled('membersSelected', selectedMembers.length) }}
                </span>
              </div>
              <label v-if="showMemberSearch" class="thread-members-search">
                <Search :size="14" aria-hidden="true" />
                <input
                  v-model="memberSearch"
                  type="search"
                  data-test="thread-dialog-members-search"
                  :placeholder="t('membersSearch')"
                  :aria-label="t('membersSearch')"
                  :disabled="submitting"
                />
              </label>
              <p v-if="membersLoading" class="thread-members-note" role="status">{{ t('membersLoading') }}</p>
              <p v-else-if="!memberCandidates.length" class="thread-members-note" data-test="thread-dialog-members-empty">
                {{ t('membersEmpty') }}
              </p>
              <p v-else-if="!filteredMembers.length" class="thread-members-note">{{ t('noMatches') }}</p>
              <ul v-else class="thread-members-list">
                <li v-for="entry in filteredMembers" :key="entry.profileId">
                  <button
                    type="button"
                    class="thread-member"
                    :class="{ 'is-selected': selectedMembers.includes(entry.profileId) }"
                    :aria-pressed="selectedMembers.includes(entry.profileId)"
                    :data-test="`thread-dialog-member-${entry.profileId}`"
                    :disabled="submitting"
                    @click="toggleMember(entry.profileId)"
                  >
                    <BotAvatar :avatar="threadAvatar(entry.thread)" :driver="entry.thread.executionDriver" :name="entry.thread.title" :size="28" static />
                    <span class="thread-member-body">
                      <span class="thread-member-name">{{ entry.thread.title || entry.profileId }}</span>
                      <span class="thread-member-agent">{{ memberAgentLabel(entry.thread) }}</span>
                    </span>
                    <Check v-if="selectedMembers.includes(entry.profileId)" :size="15" class="thread-member-check" />
                  </button>
                </li>
              </ul>
              <p v-if="!selectedMembers.length && memberCandidates.length" class="thread-members-note">{{ t('membersNone') }}</p>
            </section>

            <section v-if="isGroup" class="thread-card thread-grid-2">
              <div class="thread-field">
                <span class="thread-label">
                  {{ t('routing') }}
                  <Tooltip :text="t('routingInfo')">
                    <button type="button" class="thread-info" :aria-label="t('routingInfo')" @click.prevent @mousedown.prevent>
                      <Info :size="13" />
                    </button>
                  </Tooltip>
                </span>
                <SelectMenu v-model="policy.routing" :groups="routingGroups" data-test="thread-dialog-routing" :aria-label="t('routing')" :locale="locale" />
              </div>
              <div class="thread-field">
                <span class="thread-label">
                  {{ t('collaboration') }}
                  <Tooltip :text="t('collaborationInfo')">
                    <button type="button" class="thread-info" :aria-label="t('collaborationInfo')" @click.prevent @mousedown.prevent>
                      <Info :size="13" />
                    </button>
                  </Tooltip>
                </span>
                <SelectMenu v-model="policy.collaboration" :groups="collaborationGroups" data-test="thread-dialog-collaboration" :aria-label="t('collaboration')" :locale="locale" />
              </div>
              <div class="thread-field">
                <span class="thread-label">
                  {{ t('memory') }}
                  <Tooltip :text="t('memoryInfo')">
                    <button type="button" class="thread-info" :aria-label="t('memoryInfo')" @click.prevent @mousedown.prevent>
                      <Info :size="13" />
                    </button>
                  </Tooltip>
                </span>
                <SelectMenu v-model="policy.memory" :groups="memoryGroups" data-test="thread-dialog-memory" :aria-label="t('memory')" :locale="locale" />
              </div>
              <div class="thread-field">
                <span class="thread-label">
                  {{ t('isolation') }}
                  <Tooltip :text="t('isolationInfo')">
                    <button type="button" class="thread-info" :aria-label="t('isolationInfo')" @click.prevent @mousedown.prevent>
                      <Info :size="13" />
                    </button>
                  </Tooltip>
                </span>
                <SelectMenu v-model="policy.isolation" :groups="isolationGroups" data-test="thread-dialog-isolation" :aria-label="t('isolation')" :locale="locale" />
              </div>
            </section>
          </template>
        </div>

        <footer class="thread-dialog-footer">
          <template v-if="avatarView">
            <button type="button" class="thread-dialog-secondary" data-test="thread-dialog-avatar-back" @click="closeAvatarView">
              <ArrowLeft :size="15" /> {{ t('avatarBack') }}
            </button>
            <button type="button" class="thread-dialog-primary" data-test="thread-dialog-avatar-done" @click="closeAvatarView">
              <Check :size="15" /> {{ t('avatarDone') }}
            </button>
          </template>
          <template v-else>
            <button type="button" class="thread-dialog-secondary" :disabled="submitting" @click="close">{{ t('cancel') }}</button>
            <button type="submit" class="thread-dialog-primary" data-test="thread-dialog-submit" :disabled="!canCreate">
              <LoaderCircle v-if="submitting || loading" :size="15" class="spinning" />
              {{ mode === 'attach' ? t('attachNativeAction') : submitting ? t('creating') : t('create') }}
            </button>
          </template>
        </footer>
      </form>
    </section>
  </div>
  </PluginSlot>
</template>

<style scoped>
.thread-dialog-backdrop {
  position: fixed;
  inset: 0;
  z-index: 50;
  display: grid;
  place-items: center;
  padding: 1rem;
  background: color-mix(in srgb, var(--bg) 55%, transparent);
  backdrop-filter: blur(6px);
  animation: thread-dialog-scrim-in var(--dur-open) var(--ease-out-smooth) both;
}
/* The dialog is a column: header and footer never scroll, only the body does, so the
   scrollbar can never ride over the title or the primary button. */
.thread-dialog {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  width: min(48rem, 100%);
  max-height: min(90vh, 60rem);
  border: 1px solid var(--border);
  border-radius: 0.875rem;
  background: var(--surface);
  box-shadow: var(--shadow-dialog);
  animation: thread-dialog-panel-in var(--dur-open) var(--ease-out-smooth) both;
}
@keyframes thread-dialog-scrim-in { from { opacity: 0; } to { opacity: 1; } }
@keyframes thread-dialog-panel-in { from { opacity: 0; transform: translateY(6px) scale(var(--scale-modal)); } to { opacity: 1; transform: none; } }
.thread-dialog-header {
  display: flex;
  flex-shrink: 0;
  align-items: flex-start;
  justify-content: space-between;
  gap: 1rem;
  padding: 0.875rem 1.125rem;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
}
.thread-dialog-heading {
  min-width: 0;
}
.thread-dialog-eyebrow {
  margin: 0 0 0.125rem;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
.thread-dialog-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  min-width: 0;
}
.thread-dialog-title {
  margin: 0;
  font-size: 0.9375rem;
}
.thread-dialog-instance {
  max-width: 16rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border: 0;
  border-radius: 999px;
  background: var(--fill-track);
  color: var(--fg-muted);
  padding: 0.0625rem 0.5rem;
  font-size: 0.6875rem;
  font-weight: 600;
  letter-spacing: 0.01em;
}
.thread-dialog-close {
  display: inline-grid;
  flex-shrink: 0;
  place-items: center;
  width: 1.875rem;
  height: 1.875rem;
  border: 0;
  border-radius: 0.5rem;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}
.thread-dialog-close:hover {
  background: var(--fill-hover);
  color: var(--fg);
}
.thread-dialog-form {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}
.thread-dialog-body {
  display: grid;
  flex: 1;
  align-content: start;
  gap: 0.75rem;
  min-height: 0;
  overflow-y: auto;
  padding: 0.875rem 1.125rem 1rem;
}
.thread-dialog-modes {
  display: inline-flex;
  justify-self: start;
  gap: 0.125rem;
  border: 0;
  border-radius: 0.625rem;
  background: var(--seg-track-bg);
  box-shadow: var(--bevel-pill);
  padding: 0.1875rem;
}
.thread-dialog-modes button {
  border: 0;
  border-radius: 0.4375rem;
  background: transparent;
  color: var(--fg-muted);
  padding: 0.3125rem 0.625rem;
  font: inherit;
  font-size: 0.75rem;
  font-weight: 600;
  cursor: pointer;
}
.thread-dialog-modes button.is-active {
  background: var(--seg-pill-bg);
  box-shadow: var(--bevel-pill);
  color: var(--fg);
  font-weight: 600;
}
.thread-dialog-modes button:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: -2px;
}
.thread-dialog-modes button:disabled {
  opacity: 0.55;
  cursor: default;
}
/* UI-045 C: section cards are pure layout now — no box, no tint, no frame.
   Fields sit directly on the dialog canvas; only each control's own edge
   remains. Preset cards keep their material edge (scrollable content). */
.thread-card {
  display: grid;
  gap: 0.625rem;
  min-width: 0;
}
.thread-grid-2 {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.625rem 0.75rem;
}
.thread-presets {
  display: grid;
  gap: 0.5rem;
  min-width: 0;
}
.thread-presets-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.125rem 0.5rem;
  min-width: 0;
}
.thread-presets-title {
  color: var(--fg);
  font-size: 0.75rem;
  font-weight: 650;
  letter-spacing: 0.01em;
}
.thread-presets-hint {
  color: var(--fg-muted);
  font-size: 0.6875rem;
}
.thread-preset-strip {
  display: flex;
  gap: 0.375rem;
  min-width: 0;
  overflow-x: auto;
  padding-bottom: 0.125rem;
  scrollbar-width: thin;
  scroll-snap-type: x proximity;
}
.thread-preset-card {
  position: relative;
  display: grid;
  flex: 1 0 8rem;
  align-content: start;
  gap: 0.1875rem;
  min-width: 0;
  min-height: 5.5rem;
  border: 1px solid var(--border);
  border-radius: 0.625rem;
  background: var(--surface);
  color: var(--fg);
  padding: 0.5rem 0.5625rem;
  font: inherit;
  text-align: left;
  cursor: pointer;
  scroll-snap-align: start;
  transition: border-color 120ms ease, background-color 120ms ease, box-shadow 120ms ease, transform 120ms ease;
}
.thread-preset-card:hover {
  border-color: color-mix(in srgb, var(--fg-muted) 55%, var(--border));
}
.thread-preset-card:active {
  transform: scale(0.985);
}
.thread-preset-card.is-selected {
  border-color: var(--fg);
  background: var(--selected);
  box-shadow: inset 0 0 0 1px var(--fg);
}
.thread-preset-card:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 1px;
}
.thread-preset-card:disabled {
  opacity: 0.55;
  cursor: default;
}
.thread-preset-icon {
  display: inline-grid;
  place-items: center;
  width: 1.5rem;
  height: 1.5rem;
  border-radius: 0.5rem;
  background: var(--bg);
  color: var(--fg-muted);
  transition: background-color 120ms ease, color 120ms ease;
}
.thread-preset-card.is-selected .thread-preset-icon {
  background: var(--surface);
  color: var(--fg);
}
.thread-preset-name {
  overflow: hidden;
  padding-right: 0.75rem;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 0.75rem;
  font-weight: 650;
  line-height: 1.3;
}
.thread-preset-description {
  display: -webkit-box;
  overflow: hidden;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  font-weight: 500;
  line-height: 1.35;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
}
.thread-preset-check {
  position: absolute;
  top: 0.5rem;
  right: 0.5rem;
  color: var(--fg);
}
.thread-chip.is-active {
  border-color: var(--fg);
  background: var(--selected);
  color: var(--fg);
}
.thread-workspace-switch {
  display: flex;
  flex-wrap: wrap;
  gap: 0.375rem;
  min-width: 0;
}
.thread-workspace-choice {
  min-height: 2.25rem;
}
.thread-workspace-hint {
  margin: 0.125rem 0 0;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  font-weight: 500;
  letter-spacing: normal;
  text-transform: none;
  line-height: 1.4;
}
.thread-identity {
  grid-template-columns: auto minmax(0, 1fr);
  align-items: center;
  gap: 0.875rem;
}
.thread-identity-avatar {
  display: grid;
  place-items: center;
  width: 4.5rem;
  height: 4.5rem;
  border: 1px solid var(--border);
  border-radius: 1rem;
  background: var(--bg);
}
.thread-identity-body {
  display: grid;
  gap: 0.5rem;
  min-width: 0;
}
.thread-identity-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.375rem;
}
.thread-chip {
  display: inline-flex;
  align-items: center;
  gap: 0.3125rem;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--surface);
  color: var(--fg-muted);
  padding: 0.25rem 0.625rem;
  font: inherit;
  font-size: 0.75rem;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
}
.thread-chip:hover {
  border-color: var(--fg);
  background: var(--selected);
  color: var(--fg);
}
.thread-chip:disabled {
  opacity: 0.55;
  cursor: default;
}
.thread-avatar-view {
  display: grid;
  gap: 0.75rem;
  min-width: 0;
}
.thread-avatar-hint {
  margin: 0;
  color: var(--fg-muted);
  font-size: 0.75rem;
}
.thread-field {
  display: grid;
  gap: 0.25rem;
  min-width: 0;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  font-weight: 600;
  letter-spacing: 0.03em;
  text-transform: uppercase;
}
.thread-label {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  min-width: 0;
}
.thread-info {
  display: inline-grid;
  place-items: center;
  width: 1.125rem;
  height: 1.125rem;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--fg-muted);
  cursor: help;
  transition: color 120ms ease, background-color 120ms ease;
}
.thread-info:hover,
.thread-info:focus-visible {
  background: var(--fill-hover);
  color: var(--fg);
}
.thread-field input,
.thread-field select,
.thread-field textarea {
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--bg);
  color: var(--fg);
  padding: 0.4375rem 0.5rem;
  font: inherit;
  font-size: 0.8125rem;
  letter-spacing: normal;
  text-transform: none;
}
.thread-field textarea {
  min-height: 4.5rem;
  line-height: 1.5;
  resize: vertical;
}
.thread-dedicated-note {
  display: flex;
  flex-direction: column;
  gap: 0.125rem;
  min-width: 0;
  box-sizing: border-box;
  min-height: 2.25rem;
  margin: 0;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--bg);
  color: var(--fg-muted);
  padding: 0.4375rem 0.5rem;
  font-size: 0.75rem;
  font-weight: 500;
  letter-spacing: normal;
  text-transform: none;
  line-height: 1.45;
}
.thread-dedicated-note strong {
  color: var(--fg);
  font-weight: 600;
}
.thread-field input:focus,
.thread-field select:focus,
.thread-field textarea:focus {
  border-color: var(--border-focus);
  outline: none;
  box-shadow: none;
}
.thread-members-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  font-weight: 600;
  letter-spacing: 0.03em;
  text-transform: uppercase;
}
.thread-members-count {
  border-radius: 999px;
  background: var(--selected);
  color: var(--fg);
  padding: 0 0.5rem;
  font-size: 0.6875rem;
  font-weight: 700;
  letter-spacing: normal;
  text-transform: none;
}
.thread-members-search {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--surface);
  color: var(--fg-muted);
  padding: 0 0.5rem;
}
.thread-members-search input {
  border: 0;
  background: transparent;
  padding: 0.375rem 0;
  outline: none;
}
.thread-members-list {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.375rem;
  max-height: 15rem;
  overflow-y: auto;
  margin: 0;
  padding: 0;
  list-style: none;
}
.thread-members-note {
  margin: 0;
  color: var(--fg-muted);
  font-size: 0.75rem;
  font-weight: 500;
  letter-spacing: normal;
  text-transform: none;
}
.thread-member {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  width: 100%;
  min-width: 0;
  border: 1px solid var(--border);
  border-radius: 0.625rem;
  background: var(--surface);
  color: var(--fg);
  padding: 0.375rem 0.5rem;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: border-color 120ms ease, background-color 120ms ease;
}
.thread-member:hover {
  border-color: var(--fg-muted);
}
.thread-member.is-selected {
  border-color: var(--fg);
  background: var(--selected);
}
.thread-member:disabled {
  opacity: 0.55;
  cursor: default;
}
.thread-member-body {
  display: grid;
  min-width: 0;
  gap: 0.0625rem;
}
.thread-member-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 0.8125rem;
  font-weight: 600;
  letter-spacing: normal;
  text-transform: none;
}
.thread-member-agent {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  font-weight: 500;
  letter-spacing: normal;
  text-transform: none;
}
.thread-member-check {
  flex-shrink: 0;
  margin-left: auto;
  color: var(--fg);
}
.thread-native-sessions {
  display: grid;
  gap: 0.5rem;
  min-width: 0;
  border: 1px solid var(--border);
  border-radius: 0.625rem;
  background: var(--bg);
  padding: 0.625rem;
}
.thread-native-hint,
.thread-native-note {
  margin: 0;
  color: var(--fg-muted);
  font-size: 0.75rem;
}
.thread-native-note {
  display: flex;
  align-items: center;
  gap: 0.375rem;
}
.thread-native-note.is-error {
  color: var(--danger);
}
.thread-native-search {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--surface);
  color: var(--fg-muted);
  padding: 0 0.5rem;
}
.thread-native-search input {
  width: 100%;
  min-width: 0;
  border: 0;
  background: transparent;
  color: var(--fg);
  padding: 0.4375rem 0;
  font: inherit;
  font-size: 0.8125rem;
  outline: none;
}
.thread-native-item:disabled {
  opacity: 0.6;
  cursor: default;
}
.thread-native-more {
  justify-self: start;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--surface);
  color: var(--fg);
  padding: 0.375rem 0.625rem;
  font: inherit;
  font-size: 0.75rem;
  font-weight: 600;
  cursor: pointer;
}
.thread-native-more:hover {
  background: var(--fill-hover);
}
.thread-native-more:disabled {
  opacity: 0.55;
  cursor: default;
}
.thread-native-list {
  display: grid;
  gap: 0.25rem;
  max-height: 16rem;
  overflow-y: auto;
  margin: 0;
  padding: 0;
  list-style: none;
}
.thread-native-item {
  display: grid;
  gap: 0.125rem;
  width: 100%;
  border: 0;
  border-radius: 0.5rem;
  background: transparent;
  color: var(--fg);
  padding: 0.4375rem 0.5rem;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.thread-native-item:hover {
  background: var(--fill-hover);
}
.thread-native-item.is-selected {
  background: var(--selected);
}
.thread-native-item-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 0.8125rem;
  font-weight: 600;
}
.thread-native-item-summary {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fg-muted);
  font-size: 0.75rem;
}
.thread-native-item-meta {
  display: flex;
  gap: 0.5rem;
  min-width: 0;
  color: var(--fg-muted);
  font-size: 0.6875rem;
}
.thread-native-item-meta span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.thread-native-attached {
  margin-left: auto;
  border-radius: 999px;
  background: var(--selected);
  color: var(--fg);
  padding: 0 0.375rem;
  font-weight: 700;
}
.thread-dialog-error {
  margin: 0;
  padding: 0.5rem 0.625rem;
  border-radius: 0.5rem;
  background: color-mix(in srgb, var(--danger) 12%, transparent);
  color: var(--danger);
  font-size: 0.8125rem;
}
.thread-dialog-footer {
  display: flex;
  flex-shrink: 0;
  justify-content: flex-end;
  gap: 0.5rem;
  border-top: 1px solid var(--border);
  padding: 0.75rem 1.125rem;
}
.thread-dialog-footer button {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  border-radius: 0.5rem;
  padding: 0.4375rem 0.75rem;
  font: inherit;
  font-size: 0.8125rem;
  cursor: pointer;
}
.thread-dialog-secondary {
  border: 1px solid var(--hairline);
  background: var(--fill-track);
  color: var(--fg-muted);
}
.thread-dialog-primary {
  border: 1px solid var(--accent);
  background: var(--accent);
  color: var(--on-accent);
}
.thread-dialog-footer button:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}
.spinning {
  animation: spin 1s linear infinite;
}
@keyframes spin {
  to { transform: rotate(360deg); }
}
@media (max-width: 600px) {
  .thread-dialog-backdrop {
    padding: 0;
    align-items: end;
  }
  .thread-dialog {
    width: 100%;
    max-height: 92vh;
    border-radius: 1rem 1rem 0 0;
  }
  .thread-grid-2 {
    grid-template-columns: 1fr;
  }
  .thread-preset-card {
    flex: 0 0 8.25rem;
    min-height: 5.75rem;
  }
  .thread-preset-description {
    -webkit-line-clamp: 4;
  }
  .thread-workspace-choice {
    min-height: 2.75rem;
  }
  .thread-members-list {
    grid-template-columns: 1fr;
  }
  .thread-identity {
    gap: 0.75rem;
  }
  .thread-identity-avatar {
    width: 3.5rem;
    height: 3.5rem;
  }
}
@media (prefers-reduced-motion: reduce) {
  .spinning,
  .thread-dialog-backdrop,
  .thread-dialog { animation: none; }
  .thread-chip,
  .thread-info,
  .thread-member,
  .thread-preset-card,
  .thread-preset-icon { transition: none; }
}
</style>
