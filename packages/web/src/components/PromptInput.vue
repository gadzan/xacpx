<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from "vue";
import {
  Bot,
  Brain,
  Check,
  ChevronDown,
  Gauge,
  Paperclip,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  X,
} from "lucide-vue-next";
import type { PromptAttachmentRef, SwitchTargetDto } from "@ganglion/xacpx-relay-protocol";
import {
  rankAgentMentions,
  type AgentAutocompleteContext,
} from "../lib/agent-mention-ranking";
import { completionKey, mentionQueryAt, replaceRange, slashQuery } from "../lib/composer-completion";
import { loadDraft, saveDraft } from "../lib/composer-drafts";
import { createDebouncedFlush } from "../lib/debounce-flush";
import { clampPanelWidth, createBottomPanelResize } from "../lib/resize-panel";
import UsagePopover from "./UsagePopover.vue";
import ConversationComposer from "./ConversationComposer.vue";
import { useComposerStore } from "../stores/composer";
import { useSessionControlsStore } from "../stores/session-controls";
import { useChatStore } from "../stores/chat";
import { useInstancesStore } from "../stores/instances";
import { formatModelLabel } from "../lib/model-label";
import { isOmpModelRestoreFailure } from "../lib/omp-model-recovery";
import { pushToast } from "../lib/use-toasts";
import { confirm } from "../lib/use-confirm";
import {
  sessionPresentationName,
  shortestUniqueSuffix,
} from "../lib/sidebar-group-mode";
import { useI18n } from "vue-i18n";
import DropdownPanel from "./DropdownPanel.vue";
import SeamlessSwitchControl from "./SeamlessSwitchControl.vue";
import { useDropdown } from "../lib/use-dropdown";
import type { DropdownGroup } from "../lib/use-dropdown";

const { t } = useI18n();
const props = defineProps<{
  busy?: boolean;
  draftKey?: string;
  instanceId?: string | null;
  sessionAlias?: string | null;
}>();
const emit = defineEmits<{
  send: [
    text: string,
    media: PromptAttachmentRef[],
    agentMentions?: Array<{ range: [number, number]; handle: string }>,
  ];
  cancel: [];
}>();

const composer = useComposerStore();
const controls = useSessionControlsStore();
const chat = useChatStore();
const instancesStore = useInstancesStore();

// Context-usage meter (ACP usage_update) for the current session. Null when the agent
// doesn't report it (e.g. codex) or the window is unknown — the chip then hides.
const context = computed(() => {
  const u = chat.sessionUsage;
  if (!u || u.size <= 0) return null;
  const pct = Math.min(100, Math.round((u.used / u.size) * 100));
  const tone = pct >= 90 ? "danger" : pct >= 75 ? "warn" : "accent";
  return {
    used: u.used,
    size: u.size,
    pct,
    tone,
    cost: u.cost,
    breakdown: u.breakdown,
  };
});

// Click the meter to open a popover with the cost & per-turn token breakdown.
const usageOpen = ref(false);
const usageAnchor = ref<{
  top: number;
  left: number;
  width: number;
  height: number;
} | null>(null);
function toggleUsage(e: MouseEvent) {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  usageAnchor.value = {
    top: r.top,
    left: r.left,
    width: r.width,
    height: r.height,
  };
  usageOpen.value = !usageOpen.value;
}

// Load the session's model for the composer chip whenever the session changes.
const modelDd = useDropdown();
const effortDd = useDropdown();
const modelApplying = ref(false);
const modelApplyToken = ref(0);
const sessionDriver = computed(() => {
  if (!props.instanceId || !props.sessionAlias) return undefined;
  const row = instancesStore.findSessionRow(props.instanceId, props.sessionAlias);
  return row?.driver ?? instancesStore.byId(props.instanceId)?.agents.find((agent) => agent.name === row?.agent)?.driver;
});
const modelRecovery = computed(() => isOmpModelRestoreFailure(sessionDriver.value, chat.error));
const switchSession = computed(() => props.instanceId && props.sessionAlias
  ? instancesStore.findSessionRow(props.instanceId, props.sessionAlias)
  : undefined);
const pendingSwitch = computed(() => controls.sessionPendingSwitch(props.instanceId ?? null, props.sessionAlias ?? null));
const effectiveSwitchTarget = computed(() => props.instanceId && props.sessionAlias && controls.hasControlSnapshots(props.instanceId, props.sessionAlias)
  ? controls.sessionEffectiveTarget(props.instanceId, props.sessionAlias)
  : undefined);
const modelUnavailable = computed(() => !controls.modelAvailable.length
  || !!controls.modelError
  || (!!controls.modelCurrent && !controls.modelAvailable.includes(controls.modelCurrent)));
async function refreshModels() {
  const instanceId = props.instanceId;
  const sessionAlias = props.sessionAlias;
  if (!instanceId || !sessionAlias) return;
  const isValid = () => props.instanceId === instanceId && props.sessionAlias === sessionAlias;
  const loaded = await controls.loadModel(instanceId, sessionAlias, isValid, { refresh: true });
  if (loaded && isValid() && controls.modelAvailable.length) modelDd.openMenu();
}
defineExpose({ refreshModels });
const modelGroups = computed<DropdownGroup[]>(() => [
  {
    rows: controls.modelAvailable.map((m) => ({
      value: m,
      label: formatModelLabel(m),
      mono: true,
      testId: "model-option",
      selected: m === controls.modelCurrent,
    })),
  },
]);
const effortGroups = computed<DropdownGroup[]>(() => [
  {
    rows: controls.effortAvailable.map((effort) => ({
      value: effort,
      label: effort,
      mono: true,
      testId: "effort-option",
      selected: effort === controls.effortCurrent,
    })),
  },
]);
watch(
  () => [props.instanceId, props.sessionAlias] as const,
  ([id, alias]) => {
    void controls.loadModel(id ?? null, alias ?? null);
    void controls.loadEffort(id ?? null, alias ?? null);
    modelDd.closeMenu();
    effortDd.closeMenu();
    modelApplyToken.value += 1;
    modelApplying.value = false;
  },
  { immediate: true },
);
async function pickModel(id: string) {
  modelDd.closeMenu();
  const instanceId = props.instanceId;
  const sessionAlias = props.sessionAlias;
  if (!instanceId || !sessionAlias) return;
  const recoveryError = modelRecovery.value ? chat.error : "";
  const token = ++modelApplyToken.value;
  modelApplying.value = true;
  try {
    const applied = await controls.setModel(instanceId, sessionAlias, id, { optimistic: false });
    if (token !== modelApplyToken.value) return;
    if (props.instanceId !== instanceId || props.sessionAlias !== sessionAlias) return;
    if (applied) {
      if (recoveryError && chat.error === recoveryError) {
        chat.error = "";
        pushToast("success", "chat.modelRecoveryApplied");
      }
      await controls.loadEffort(instanceId, sessionAlias);
    }
  } finally {
    // Only the newest apply op may clear the flag: a deferred set that lands
    // after a session switch must not disable the new session's picker.
    if (token === modelApplyToken.value) modelApplying.value = false;
  }
}
async function pickEffort(effort: string) {
  effortDd.closeMenu();
  if (props.instanceId && props.sessionAlias) {
    await controls.setEffort(props.instanceId, props.sessionAlias, effort);
  }
}
async function applySessionSwitch(target: SwitchTargetDto): Promise<void> {
  if (props.instanceId && props.sessionAlias) await controls.setSessionSwitch(props.instanceId, props.sessionAlias, target);
}
async function cancelSessionSwitch(revision: number): Promise<void> {
  if (props.instanceId && props.sessionAlias) await controls.cancelSessionSwitch(props.instanceId, props.sessionAlias, revision);
}
const text = ref(loadDraft(props.draftKey ?? ""));
const fileInput = ref<HTMLInputElement | null>(null);

// Desktop-only: drag the strip above the composer to resize the textarea height.
// Mobile keeps the fixed rows="2" textarea, so `isDesktop` gates both the handle
// and the inline height (an inline height would otherwise override rows on mobile).
const HEIGHT_MIN = 60;
const HEIGHT_MAX = 480;
const HEIGHT_DEFAULT = 120;
const HEIGHT_VIEWPORT_FRACTION = 0.5;
// `matchMedia` is absent in some test/embedded runtimes; treat its absence as
// "not desktop" so the resize handle and inline height simply don't engage.
function queryDesktop(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(min-width: 1024px)").matches
  );
}
const isDesktop = ref(queryDesktop());
const composerHeight = ref(
  clampPanelWidth(
    Number(localStorage.getItem("xacpx.composerHeight")) || HEIGHT_DEFAULT,
    HEIGHT_MIN,
    HEIGHT_MAX,
    typeof window !== "undefined" ? window.innerHeight : undefined,
    HEIGHT_VIEWPORT_FRACTION,
  ),
);
const heightDragging = ref(false);
watch(composerHeight, (v) =>
  localStorage.setItem("xacpx.composerHeight", String(v)),
);

const heightResize = createBottomPanelResize({
  getHeight: () => composerHeight.value,
  setHeight: (h) => {
    composerHeight.value = h;
  },
  min: HEIGHT_MIN,
  max: HEIGHT_MAX,
  maxViewportFraction: HEIGHT_VIEWPORT_FRACTION,
  isEnabled: () => isDesktop.value,
  // Lock the cursor + suppress text selection for the whole document while
  // dragging, so a fast drag that outruns the thin handle still feels solid.
  onDragStart: () => {
    heightDragging.value = true;
    document.body.style.cursor = "row-resize";
    document.body.style.userSelect = "none";
  },
  onDragEnd: () => {
    heightDragging.value = false;
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
  },
});

let desktopMql: MediaQueryList | null = null;
function onDesktopChange(e: MediaQueryListEvent | MediaQueryList) {
  isDesktop.value = e.matches;
}

// Agent slash-command autocomplete: when the composer holds a single `/`-token, offer the
// session's advertised commands. Selecting one inserts `/name `; it then sends as a normal
// prompt (the agent interprets it). No commands / no match → no menu, composer unchanged.
const cmdMenuOpen = ref(false);
const cmdActiveIdx = ref(0);
const composing = ref(false);
const cmdQuery = computed(() => slashQuery(text.value)?.query ?? null);
const cmdMatches = computed(() => {
  const q = cmdQuery.value;
  if (q === null) return [];
  return chat.sessionCommands
    .filter((c) => c.name.toLowerCase().startsWith(q))
    .slice(0, 8);
});
watch(cmdMatches, (m) => {
  cmdMenuOpen.value = m.length > 0;
  cmdActiveIdx.value = 0;
});
function pickCommand(name: string) {
  const query = slashQuery(text.value);
  const replaced = replaceRange(text.value, query?.range ?? { start: 0, end: text.value.length }, `/${name} `);
  text.value = replaced.text;
  cmdMenuOpen.value = false;
  void nextTick(() => {
    composerCard.value?.focus();
    composerCard.value?.setSelectionRange(replaced.cursor, replaced.cursor);
  });
}

interface AgentMentionItem {
  handle: string;
  displayName: string;
  sessionAlias?: string;
  presentationSessionAlias?: string;
  hasCustomDisplayName: boolean;
  agent: string;
  workspace?: string;
  groupMode?: "instance" | "workspace" | "agent";
  nodeLabel?: string;
  instanceId?: string;
  nodeId: string;
  endpointId: string;
  // v0.3 directory context metadata (absent on legacy peers) — drives
  // collaboration-tier ranking and the low-priority source label.
  // "bot" widened for the M1 directory (M2 renders the Bot badge).
  endpointKind?: "logical" | "worker" | "bot";
  channelId?: string;
  activity?: {
    status: "idle" | "working" | "waiting";
    summary?: string;
  };
}

const availableAgents = computed<AgentMentionItem[]>(() => {
  return instancesStore.agentDirectory.map((ep) => {
    const inst = ep.instanceId
      ? instancesStore.instances.find((i) => i.id === ep.instanceId)
      : undefined;
    const nodeLabel = inst?.name;
    const groupMode = ep.instanceId
      ? instancesStore.groupModeFor(ep.instanceId)
      : undefined;
    const baseAlias = ep.sessionAlias || ep.agent;
    const primaryName = sessionPresentationName({
      displayName: ep.displayName,
      alias: baseAlias,
      workspace: ep.workspace,
      agent: ep.agent,
      groupMode,
    });
    const hasCustomDisplayName = Boolean(
      ep.displayName && ep.sessionAlias && ep.displayName !== ep.sessionAlias,
    );
    const presentationSessionAlias = ep.sessionAlias
      ? sessionPresentationName({
          alias: ep.sessionAlias,
          workspace: ep.workspace,
          agent: ep.agent,
          groupMode,
        })
      : undefined;
    const normalizedActivity = ep.activity ?? {
      status: ep.state === "running" ? "working" : "idle",
    };
    return {
      handle: `agent:${ep.nodeId}:${ep.endpointId}`,
      displayName: primaryName,
      sessionAlias: ep.sessionAlias,
      presentationSessionAlias,
      hasCustomDisplayName,
      agent: ep.agent,
      workspace: ep.workspace,
      groupMode,
      nodeLabel,
      instanceId: ep.instanceId,
      nodeId: ep.nodeId,
      endpointId: ep.endpointId,
      endpointKind: ep.endpointKind,
      channelId: ep.channelId,
      activity: normalizedActivity,
    };
  });
});

// Composer context the @Agent ranking is relative to (spec §14). instanceId and
// sessionAlias arrive as props from ChatPane (the chat store's selection); the
// workspace is looked up from the sidebar's already-loaded session rows — no
// extra fetch. Everything optional: with no selection (or sessions not yet
// loaded) ranking degrades to instance/channel/kind facts only.
const autocompleteContext = computed<AgentAutocompleteContext>(() => {
  const inst = props.instanceId
    ? instancesStore.instances.find((i) => i.id === props.instanceId)
    : undefined;
  const sessionRow = props.sessionAlias
    ? (inst?.sessions ?? []).find(
        (s) => s.alias === props.sessionAlias && !s.archived,
      ) ??
      (inst?.sessions ?? []).find((s) => s.alias === props.sessionAlias)
    : undefined;
  return {
    currentInstanceId: props.instanceId ?? undefined,
    currentSessionAlias: props.sessionAlias ?? undefined,
    currentWorkspace: sessionRow?.workspace || undefined,
  };
});

function secondaryIdentityParts(item: AgentMentionItem): string[] {
  const parts: string[] = [];

  if (
    item.hasCustomDisplayName &&
    item.presentationSessionAlias &&
    item.presentationSessionAlias !== item.displayName
  ) {
    parts.push(item.presentationSessionAlias);
  }

  if (item.workspace) {
    parts.push(item.workspace);
  }
  if (item.agent && item.agent !== item.displayName) {
    parts.push(item.agent);
  }

  if (item.endpointKind === "worker") {
    parts.push(t("chat.mentionSource.worker"));
  } else if (item.channelId && item.channelId !== "relay") {
    const key = `chat.mentionSource.${item.channelId}`;
    const label = t(key);
    // vue-i18n returns the key itself for missing messages — fall back to the
    // raw channel id, which is still more informative than a wrong label.
    parts.push(label === key ? item.channelId : label);
  }

  return parts;
}

function formatSecondaryLine(
  item: AgentMentionItem,
  allItems: AgentMentionItem[],
): string {
  const parts = secondaryIdentityParts(item);

  const duplicates = allItems.filter(
    (other) =>
      other.displayName === item.displayName && other.handle !== item.handle,
  );

  if (duplicates.length > 0) {
    const baseKey = secondaryIdentityParts(item).join("::");
    const sameBaseDuplicates = duplicates.filter(
      (d) => secondaryIdentityParts(d).join("::") === baseKey,
    );

    if (sameBaseDuplicates.length > 0) {
      if (item.nodeLabel) {
        parts.push(item.nodeLabel);
      }

      const sameInstanceDuplicates = sameBaseDuplicates.filter(
        (d) => (d.nodeLabel ?? "") === (item.nodeLabel ?? ""),
      );

      if (sameInstanceDuplicates.length > 0) {
        const allCollidingRoutingKeys = [item, ...sameInstanceDuplicates].map(
          (i) => `${i.nodeId}:${i.endpointId}`,
        );
        const targetRoutingKey = `${item.nodeId}:${item.endpointId}`;
        const suffix = shortestUniqueSuffix(
          targetRoutingKey,
          allCollidingRoutingKeys,
          5,
        );
        parts.push(suffix);
      }
    }
  }
  return parts.join(" · ");
}

function activityLabel(activity?: {
  status: "idle" | "working" | "waiting";
  summary?: string;
}): string {
  if (!activity?.status) return "";
  switch (activity.status) {
    case "working":
      return t("chat.mentionActivity.working");
    case "waiting":
      return t("chat.mentionActivity.waiting");
    case "idle":
      return t("chat.mentionActivity.idle");
    default:
      return "";
  }
}
function activityClass(status?: "idle" | "working" | "waiting"): string {
  switch (status) {
    case "working":
      return "text-run-bright";
    case "waiting":
      return "text-warn";
    case "idle":
      return "text-fg-muted";
    default:
      return "text-fg-muted";
  }
}

const mentionMenuOpen = ref(false);
const mentionActiveIdx = ref(0);
const mentionQuery = ref<string | null>(null);
const mentionCursorPos = ref(0);
const mentionStartPos = ref(-1);
interface BoundMention {
  handle: string;
  displayName: string;
  start: number;
  end: number;
}
const recordedMentions = ref<BoundMention[]>([]);
const composerCard = ref<InstanceType<typeof ConversationComposer> | null>(null);
const caretStart = ref(0);
const caretEnd = ref(0);

/**
 * Clear this session's context from the composer's action row.
 *
 * Sits next to the attach button because both act on "this composer's session", and
 * the composer is the one surface every pane already shares. The reset keeps the
 * session and throws away what it remembers, so it asks first: the transcript cannot
 * be recovered afterwards.
 */
const clearingContext = ref(false);
const canClearContext = computed(() =>
  !!props.instanceId && !!props.sessionAlias && !props.busy && !clearingContext.value,
);
async function clearContext(): Promise<void> {
  if (!canClearContext.value) return;
  const ok = await confirm({
    title: t("chat.clearContext.title"),
    message: t("chat.clearContext.body"),
    confirmLabel: t("chat.clearContext.confirm"),
    tone: "danger",
  });
  if (!ok) return;
  clearingContext.value = true;
  try {
    await chat.clearContext();
    pushToast("success", "chat.clearContext.done");
  } catch (error: unknown) {
    pushToast("error", error instanceof Error ? error.message : String(error));
  } finally {
    clearingContext.value = false;
  }
}
function onCaret(selection: { start: number; end: number }) {
  caretStart.value = selection.start;
  caretEnd.value = selection.end;
  const pos = selection.start;
  mentionCursorPos.value = pos;
  const query = mentionQueryAt(text.value, pos);
  if (!query) {
    mentionMenuOpen.value = false;
    mentionQuery.value = null;
    mentionStartPos.value = -1;
    return;
  }
  mentionStartPos.value = query.range.start;
  mentionQuery.value = query.query;
}

const mentionMatches = computed(() => {
  if (mentionQuery.value === null) return [];
  return rankAgentMentions(
    availableAgents.value,
    mentionQuery.value,
    autocompleteContext.value,
  ).slice(0, 8);
});

watch(mentionMatches, (m) => {
  mentionMenuOpen.value = m.length > 0 && mentionQuery.value !== null;
  mentionActiveIdx.value = 0;
});

function pickMention(agentItem: AgentMentionItem) {
  if (mentionStartPos.value < 0) return;
  const targetToken = `@${agentItem.displayName}`;
  const insertion = `${targetToken} `;
  const replaced = replaceRange(text.value, { start: mentionStartPos.value, end: mentionCursorPos.value }, insertion);
  const start = mentionStartPos.value;
  const end = start + targetToken.length;
  text.value = replaced.text;
  recordedMentions.value.push({
    handle: agentItem.handle,
    displayName: agentItem.displayName,
    start,
    end,
  });
  mentionMenuOpen.value = false;
  mentionQuery.value = null;
  mentionStartPos.value = -1;
  void nextTick(() => {
    composerCard.value?.focus();
    composerCard.value?.setSelectionRange(replaced.cursor, replaced.cursor);
  });
}

function openPicker() {
  fileInput.value?.click();
}
async function onFilesPicked(e: Event) {
  const input = e.target as HTMLInputElement;
  if (input.files) await composer.addFiles(Array.from(input.files));
  input.value = "";
}
async function onPaste(e: ClipboardEvent) {
  const files = Array.from(e.clipboardData?.files ?? []);
  if (files.length > 0) {
    e.preventDefault();
    await composer.addFiles(files);
  }
}
async function onDrop(e: DragEvent) {
  const files = Array.from(e.dataTransfer?.files ?? []);
  if (files.length > 0) {
    e.preventDefault();
    await composer.addFiles(files);
  }
}

// Persist the draft per session and restore on switch: when the key changes, stash the
// current text under the previous key, then load the incoming session's draft.
// Writes are debounced (parse+stringify of the whole draft map per keystroke is a hot
// path), with a synchronous flush on pagehide/unmount so a reload right after typing
// still restores the very last input. The key+text are captured at schedule time so a
// late-firing write can never land under the wrong session.
let pendingDraft: { key: string; text: string } | null = null;
const draftPersist = createDebouncedFlush(() => {
  const p = pendingDraft;
  pendingDraft = null;
  if (p) saveDraft(p.key, p.text);
}, 300);
watch(text, (t) => {
  pendingDraft = { key: props.draftKey ?? "", text: t };
  draftPersist.schedule();
});
watch(
  () => props.draftKey,
  (next, prev) => {
    // The old session's text is stashed synchronously below — drop the pending write.
    pendingDraft = null;
    draftPersist.cancel();
    if (prev) saveDraft(prev, text.value);
    text.value = loadDraft(next ?? "");
  },
);
function flushDraft(): void {
  draftPersist.flush();
}

onMounted(() => {
  window.addEventListener("pagehide", flushDraft);
  if (typeof window.matchMedia === "function") {
    desktopMql = window.matchMedia("(min-width: 1024px)");
    isDesktop.value = desktopMql.matches;
    desktopMql.addEventListener("change", onDesktopChange);
  }
});
onBeforeUnmount(() => {
  window.removeEventListener("pagehide", flushDraft);
  desktopMql?.removeEventListener("change", onDesktopChange);
  flushDraft();
});

// External insert requests (e.g. command palette) targeted at this session.
watch(
  () => composer.insertRequest,
  (req) => {
    if (!req || req.key !== (props.draftKey ?? "")) return;
    text.value = text.value.trim()
      ? `${text.value.trimEnd()} ${req.text}`
      : req.text;
    void nextTick(() => composerCard.value?.focus());
  },
);

// Sent-message history (↑/↓ recall, à la a shell prompt).
const history = ref<string[]>([]);
let historyIdx = -1; // -1 = editing a fresh line

// A keystroke means the user is writing a new line, so the recall cursor goes
// back to rest. Without this, ArrowUp then typing keeps ArrowDown navigating
// history the user already left.
function onInput(): void {
  historyIdx = -1;
}

function submit() {
  if (composer.uploading) return;
  const value = text.value.trim();
  const { media } = composer.snapshot();
  if (!value && media.length === 0) return;

  const rawText = text.value;
  const mentions: Array<{ range: [number, number]; handle: string }> = [];
  const seenRanges = new Set<string>();

  for (const item of recordedMentions.value) {
    const targetToken = `@${item.displayName}`;
    if (
      rawText.slice(item.start, item.start + targetToken.length) === targetToken
    ) {
      const key = `${item.start}:${item.handle}`;
      if (!seenRanges.has(key)) {
        seenRanges.add(key);
        mentions.push({
          range: [item.start, item.start + targetToken.length],
          handle: item.handle,
        });
      }
    }
  }

  mentions.sort((a, b) => a.range[0] - b.range[0]);

  if (mentions.length > 0) {
    emit("send", value, media, mentions);
  } else {
    emit("send", value, media);
  }
  composer.clearAttachments();
  recordedMentions.value = [];
  if (value && history.value[history.value.length - 1] !== value)
    history.value.push(value);
  historyIdx = -1;
  text.value = "";
  mentionMenuOpen.value = false;
  mentionQuery.value = null;
}

function recallHistory(dir: -1 | 1) {
  if (history.value.length === 0) return;
  if (dir === -1) {
    historyIdx =
      historyIdx === -1
        ? history.value.length - 1
        : Math.max(0, historyIdx - 1);
  } else {
    if (historyIdx === -1) return;
    historyIdx = historyIdx + 1;
    if (historyIdx >= history.value.length) {
      historyIdx = -1;
      text.value = "";
      return;
    }
  }
  text.value = history.value[historyIdx];
}

function onKeydown(e: KeyboardEvent) {
  const caretAtStart = caretStart.value === 0 && caretEnd.value === 0;
  const collapsed = caretStart.value === caretEnd.value;
  const mentionOpen = mentionMenuOpen.value && mentionMatches.value.length > 0;
  const slashOpen = !mentionOpen && cmdMenuOpen.value && cmdMatches.value.length > 0;
  const action = completionKey({
    key: e.key,
    shiftKey: e.shiftKey,
    isComposing: e.isComposing,
    composing: composing.value,
    menu: mentionOpen ? "mention" : slashOpen ? "slash" : "closed",
    itemCount: mentionOpen ? mentionMatches.value.length : slashOpen ? cmdMatches.value.length : 0,
    activeIndex: mentionOpen ? mentionActiveIdx.value : cmdActiveIdx.value,
    holdKeys: false,
    collapsedCaret: collapsed,
    busy: props.busy,
    caretAtStart,
    historyArmed: historyIdx !== -1,
  });
  if (action.type === "ignore" || action.type === "passthrough") return;
  if (action.type === "blocked") {
    e.preventDefault();
    return;
  }
  if (action.type === "move") {
    if (mentionOpen) mentionActiveIdx.value = action.index;
    else cmdActiveIdx.value = action.index;
    e.preventDefault();
    return;
  }
  if (action.type === "commit") {
    if (mentionOpen) {
      const row = mentionMatches.value[action.index];
      if (row) pickMention(row);
    } else {
      const row = cmdMatches.value[action.index];
      if (row) pickCommand(row.name);
    }
    e.preventDefault();
    return;
  }
  if (action.type === "dismiss") {
    mentionMenuOpen.value = false;
    cmdMenuOpen.value = false;
    e.preventDefault();
    return;
  }
  if (action.type === "cancel") {
    emit("cancel");
    e.preventDefault();
    return;
  }
  if (action.type === "send") {
    submit();
    e.preventDefault();
    return;
  }
  if (action.type === "history") {
    recallHistory(action.dir);
    e.preventDefault();
  }
}

</script>

<template>
  <!-- No bottom padding on the form: the parent composer wrapper (ChatPane) owns the bottom
       spacing via max(1rem, env(safe-area-inset-bottom)), so the composer sits flush above the
       iOS home indicator (like native input bars) instead of leaving an extra gap below it. -->
  <!-- No form-level border-t / top padding: ChatPane stacks status/plan against this
       form's top edge, which must be the message card's top border — not a resize-handle
       gutter above it. Separation comes from bg distinction (redesign PR2). -->
  <form
    class="relative px-0"
    @submit.prevent="submit"
    @drop.prevent="onDrop"
    @dragover.prevent
  >
    <!-- hidden file picker -->
    <input
      ref="fileInput"
      type="file"
      multiple
      class="hidden"
      data-test="attach-input"
      @change="onFilesPicked"
    />
    <ConversationComposer
      ref="composerCard"
      v-model="text"
      :pin-expanded="modelDd.open || effortDd.open || usageOpen"
      :busy="busy"
      :disabled="false"
      :send-disabled="composer.uploading"
      :has-attachments="composer.pending.some((entry) => entry.status === 'ready')"
      :placeholder="busy ? $t('chat.working') : $t('chat.message')"
      :height="isDesktop ? composerHeight : undefined"
      send-test-id="composer-send"
      stop-test-id="cancel-turn"
      allow-stop
      @send="submit"
      @cancel="emit('cancel')"
      @keydown="onKeydown"
      @input="onInput"
      @paste="onPaste"
      @caret="onCaret"
      @compositionstart="composing = true"
      @compositionend="composing = false"
    >
      <template #menus>
        <div
          data-test="composer-resize"
          aria-hidden="true"
          :title="$t('chat.resizeComposer')"
          class="absolute inset-x-0 top-0 z-10 hidden h-2 cursor-row-resize touch-none select-none rounded-t-2xl transition-colors lg:block"
          :class="heightDragging ? 'bg-accent/50' : 'hover:bg-accent/30'"
          @pointerdown.prevent="heightResize.onPointerDown"
        />
        <!-- Pending attachment chips -->
        <div
          v-if="composer.pending.length"
          class="flex flex-wrap gap-2 px-2.5 pt-2.5 pb-1"
        >
          <div
            v-for="p in composer.pending"
            :key="p.id"
            class="flex items-center gap-1.5 rounded-sm ui-well px-2 py-1 text-ui"
          >
            <img
              v-if="p.previewUrl"
              :src="p.previewUrl"
              class="h-6 w-6 rounded-sm object-cover"
              :alt="p.filename"
            />
            <span class="max-w-[120px] truncate text-fg">{{ p.filename }}</span>
            <span v-if="p.status === 'uploading'" class="text-fg-muted">…</span>
            <button v-else-if="p.status === 'error'" type="button" class="text-danger-text font-semibold"
              :aria-label="$t('common.retry')" :title="$t('common.retry')" @click="composer.retryAttachment(p.id)">↻</button>
            <button
              type="button"
              :title="$t('chat.attach.remove')"
              class="text-fg-muted hover:text-fg transition-colors"
              @click="composer.removeAttachment(p.id)"
            >
              <X :size="12" />
            </button>
          </div>
        </div>
        <!-- Inline feedback when an attachment is rejected (cap or size limit). -->
        <span
          v-if="composer.rejection"
          data-test="attach-rejected"
          class="block px-3 pt-2 text-xs text-danger-text"
        >
          {{
            composer.rejection.reason === "too-many"
              ? $t("chat.attach.tooMany")
              : $t("chat.attach.tooLarge", { name: composer.rejection.filename })
          }}
        </span>
        <!-- Agent slash-command autocomplete -->
        <ul
          v-if="cmdMenuOpen && cmdMatches.length"
          data-test="cmd-menu"
          role="listbox"
          class="absolute bottom-full inset-x-2.5 z-20 mb-2 max-h-80 overflow-y-auto rounded-lg bg-surface p-1 shadow-float"
        >
          <li
            v-for="(c, i) in cmdMatches"
            :key="c.name"
            data-test="cmd-item"
            role="option"
            :aria-selected="i === cmdActiveIdx"
            class="flex h-8 cursor-pointer items-center gap-2 rounded-sm px-2 text-sm"
            :class="i === cmdActiveIdx ? 'bg-fill-strong' : 'hover:bg-fill-hover'"
            @mousedown.prevent="pickCommand(c.name)"
            @mouseenter="cmdActiveIdx = i"
          >
            <span class="shrink-0 font-medium text-fg">/{{ c.name }}</span>
            <span v-if="c.description" class="truncate text-xs text-fg-muted">{{
              c.description
            }}</span>
          </li>
        </ul>
        <!-- Agent @ mention autocomplete -->
        <ul
          v-if="mentionMenuOpen && mentionMatches.length"
          data-test="mention-menu"
          role="listbox"
          class="absolute bottom-full inset-x-2.5 z-20 mb-2 max-h-80 overflow-y-auto rounded-lg bg-surface p-1 shadow-float"
        >
          <li
            v-for="(agentItem, i) in mentionMatches"
            :key="agentItem.handle"
            data-test="mention-item"
            role="option"
            :aria-selected="i === mentionActiveIdx"
            class="flex min-h-8 cursor-pointer items-center justify-between gap-2 rounded-sm px-2 py-1 text-sm"
            :class="i === mentionActiveIdx ? 'bg-fill-strong' : 'hover:bg-fill-hover'"
            @mousedown.prevent="pickMention(agentItem)"
            @mouseenter="mentionActiveIdx = i"
          >
            <div class="flex min-w-0 flex-1 flex-col">
              <div class="flex min-w-0 items-center justify-between gap-2">
                <span class="flex min-w-0 items-center gap-1.5">
                  <span
                    class="font-semibold text-accent-text truncate"
                    data-test="mention-primary"
                    >@{{ agentItem.displayName }}</span
                  >
                  <span
                    v-if="agentItem.endpointKind === 'bot'"
                    data-test="mention-badge"
                    class="inline-flex shrink-0 items-center gap-0.5 rounded-sm bg-accent/10 px-1 py-px text-[11px] font-semibold text-accent-text"
                    ><Bot :size="11" />{{ t("chat.mentionSource.bot") }}</span
                  >
                </span>
                <span
                  v-if="activityLabel(agentItem.activity)"
                  data-test="mention-activity"
                  :data-status="agentItem.activity?.status"
                  class="shrink-0 text-xs font-medium"
                  :class="activityClass(agentItem.activity?.status)"
                >
                  {{ activityLabel(agentItem.activity) }}
                </span>
              </div>
              <div
                v-if="formatSecondaryLine(agentItem, availableAgents)"
                data-test="mention-secondary"
                class="truncate text-xs text-fg-muted"
              >
                {{ formatSecondaryLine(agentItem, availableAgents) }}
              </div>
            </div>
          </li>
        </ul>
      </template>

      <template #controls>
        <!-- model chip (left) -->
        <div
          v-if="instanceId && sessionAlias"
          class="relative flex min-w-0 flex-1 items-center gap-2"
        >
          <button
            type="button"
            :ref="(el) => (modelDd.trigger = el as HTMLElement | null)"
            data-test="model-chip"
            :aria-haspopup="true"
            :aria-expanded="modelDd.open"
            class="flex min-w-0 items-center gap-1.5 rounded-md border border-hairline bg-raised/70 px-1.5 py-0.5 text-xs transition-colors disabled:opacity-60 dark:bg-white/[0.04]"
            :class="modelDd.open ? 'bg-fill-strong text-fg' : 'text-fg-muted hover:bg-fill-hover hover:text-fg'"
            :disabled="!controls.modelAvailable.length || controls.modelLoading || modelApplying"
            @click="modelDd.toggle()"
          >
            <Brain :size="14" class="shrink-0 text-accent" />
            <span class="min-w-0 truncate font-mono font-medium text-fg">{{
                controls.modelCurrent
                  ? formatModelLabel(controls.modelCurrent)
                  : $t("chat.model")
              }}</span>
            <ChevronDown v-if="controls.modelAvailable.length" :size="12"
                         class="shrink-0 transition-transform duration-150 ease-ui motion-reduce:transition-none" :class="modelDd.open ? 'rotate-180' : ''" />
          </button>
          <DropdownPanel v-if="controls.modelAvailable.length"
                         :dd="modelDd" width="min-w-40" placement="top"
                         :title='$t("chat.model")' test-id="model-menu"
                         :groups="modelGroups" @select="pickModel" />
          <button v-if="modelUnavailable || modelRecovery" type="button" data-test="model-refresh"
                  class="grid h-7 w-7 shrink-0 place-items-center rounded-sm text-fg-muted hover:bg-fill-hover hover:text-fg disabled:opacity-60"
                  :disabled="controls.modelLoading || modelApplying" :title="$t('chat.modelRefresh')" :aria-label="$t('chat.modelRefresh')" @click="refreshModels">
            <RefreshCw :size="14" :class="{ 'animate-spin motion-reduce:animate-none': controls.modelLoading }" />
          </button>
          <div v-if="controls.effortAvailable.length" class="relative shrink-0">
            <button
              type="button"
              :ref="(el) => (effortDd.trigger = el as HTMLElement | null)"
              data-test="effort-chip"
              :aria-haspopup="true"
              :aria-expanded="effortDd.open"
              class="flex items-center gap-1.5 rounded-md border border-hairline bg-raised/70 px-1.5 py-0.5 text-xs transition-colors dark:bg-white/[0.04]"
              :class="effortDd.open ? 'bg-fill-strong text-fg' : 'text-fg-muted hover:bg-fill-hover hover:text-fg'"
              :title="$t('chat.effort')"
              @click="effortDd.toggle()"
            >
              <SlidersHorizontal :size="14" class="text-accent" />
              <span class="font-mono font-medium text-fg">{{
                controls.effortCurrent ?? $t("chat.effort")
              }}</span>
              <ChevronDown :size="12" class="shrink-0 transition-transform duration-150 ease-ui motion-reduce:transition-none" :class="effortDd.open ? 'rotate-180' : ''" />
            </button>
            <DropdownPanel :dd="effortDd" width="min-w-32" placement="top"
                           :title='$t("chat.effort")' test-id="effort-menu"
                           :groups="effortGroups" @select="pickEffort" />
          </div>
          <SeamlessSwitchControl
            v-if="switchSession"
            :instance-id="props.instanceId ?? null"
            :agent="effectiveSwitchTarget?.agent ?? switchSession.agent"
            :workspace="switchSession.workspace"
            :effective-target="effectiveSwitchTarget"
            :pending="pendingSwitch"
            :disabled="!effectiveSwitchTarget"
            @apply="applySessionSwitch"
            @cancel="cancelSessionSwitch"
          />
          <!-- context-usage meter: click to open the cost / token-breakdown popover -->
          <button
            v-if="context"
            type="button"
            data-test="context-meter"
            class="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-sm pl-0.5 hover:opacity-80"
            :title="
              $t('chat.contextUsage', {
                used: context.used.toLocaleString(),
                size: context.size.toLocaleString(),
              })
            "
            @click="toggleUsage"
          >
            <Gauge
              :size="13"
              class="shrink-0"
              :class="
                context.tone === 'danger'
                  ? 'text-danger'
                  : context.tone === 'warn'
                    ? 'text-warn'
                    : 'text-accent'
              "
            />
            <span
              class="relative h-1 w-8 shrink-0 overflow-hidden rounded-full bg-fill-track"
            >
              <span
                class="absolute inset-y-0 left-0 rounded-full"
                :class="
                  context.tone === 'danger'
                    ? 'bg-danger'
                    : context.tone === 'warn'
                      ? 'bg-warn'
                      : 'bg-accent'
                "
                :style="{ width: context.pct + '%' }"
              />
            </span>
            <span
              class="shrink-0 text-xs font-medium tabular-nums text-fg-muted"
              >{{ context.pct }}%</span
            >
          </button>
          <UsagePopover
            v-if="context && usageOpen"
            :used="context.used"
            :size="context.size"
            :pct="context.pct"
            :cost="context.cost"
            :breakdown="context.breakdown"
            :anchor="usageAnchor"
            @dismiss="usageOpen = false"
          />
        </div>
        <span v-else />
      </template>

      <template #actions>
        <!-- Clears this session's context. Disabled while a turn runs: the reset
             would race the turn it is meant to discard. -->
        <button
          type="button"
          data-test="clear-context-btn"
          :title="$t('chat.clearContext.title')"
          :aria-label="$t('chat.clearContext.title')"
          :disabled="!canClearContext"
          class="flex items-center gap-1.5 rounded-sm px-1.5 py-1 text-fg-muted transition-colors hover:bg-raised hover:text-fg disabled:cursor-not-allowed disabled:opacity-40"
          @click="clearContext"
        >
          <RotateCcw :size="15" />
        </button>
        <!-- attach button -->
        <button
          type="button"
          data-test="attach-btn"
          :title="$t('chat.attach.add')"
          class="flex items-center gap-1.5 px-1.5 py-1 rounded-sm text-fg-muted hover:bg-raised transition-colors"
          @click="openPicker"
        >
          <Paperclip :size="15" />
        </button>
      </template>
    </ConversationComposer>
  </form>
</template>
