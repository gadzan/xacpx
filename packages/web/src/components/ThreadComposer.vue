<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import {
  ArrowUp,
  Check,
  Images,
  LoaderCircle,
  Pencil,
  Plus,
  Square,
  SquareX,
  X,
} from "lucide-vue-next";
import type { ThreadEvent, WorkItem } from "@ganglion/xacpx-relay-protocol";
import type { ThreadKindAdapter } from "../thread/kind-adapters";
import type { ThreadCommandSummary, ThreadComposerPayload, ThreadMentionDraft } from "../thread/types";
import { resolveThreadLocale, threadText, type ThreadLocale, type ThreadTextKey } from "../thread/text";
import PluginSlot from "../thread/PluginSlot.vue";
import CompletionMenu from "./CompletionMenu.vue";
import QueueStrip from "./QueueStrip.vue";
import ComposerAttachments from "./ComposerAttachments.vue";
import ComposerPastedSnippets from "./ComposerPastedSnippets.vue";
import AttachmentViewer from "./AttachmentViewer.vue";
import type { ThreadEngine, ThreadScope, ThreadSwitchTarget } from "../thread/store";
import type { UsageSnapshot } from "../lib/turn-parts";
import { ThreadRpcError } from "../thread/client";
import type { UsageSource } from "./usage-state";
import { PLUGIN_UI_HOST_KEY, type PluginUIHost } from "../thread/plugin-ui";
import { ComposerGhostController, ComposerGhostRegistry, type GhostSuggestionContext } from "../lib/composer-ghost";
import { PLUGIN_ID } from "../thread/plugin-gate";
import {
  applyCompletion,
  completionQueryAt,
  defaultCompletionRegistry,
  type CompletionCommand,
  type CompletionContext,
  type CompletionItem,
  type CompletionMember,
  type CompletionQuery,
  type CompletionRegistry,
} from "../lib/completion-registry";
import {
  attachmentsFromEvents,
  fileToBase64,
  rpcUnavailable,
  validateAttachmentFile,
  type ManagedAttachment,
  type StagedAttachment,
} from "../lib/attachments";
import { composerAutogrowCap } from "../lib/composer-prefs";
import {
  computeTextareaListBackspace,
  computeTextareaListContinuation,
  normalizeComposerNewlines,
  type TextareaListEdit,
} from "../lib/composer-list";
import type { QuickActionEntry } from "../lib/quick-actions";
import { isStatusCommandName, pinsOfficialStatus } from "../lib/status-executor";
import { completionPeerHandle, type CompletionPeer } from "../lib/completion-registry";
import { COMPLETION_PEER_KINDS, peerOfThread, peerThreadsFor } from "../lib/completion-peers";
import { computePasteUrlLinkEdit } from "../lib/composer-paste-link";
import { computeSurroundSelectionEdit, computeToggleInlineCodeEdit } from "../lib/composer-surround";
import {
  appendComposerHistory,
  readComposerHistory,
  writeComposerHistory,
} from "../lib/composer-history";
import {
  composeTextWithPastedSnippets,
  createPastedTextSnippet,
  isLongPasteText,
  parsePastedDraft,
  serializePastedDraft,
  type PastedTextSnippet,
} from "../lib/pasted-text";
import { randomUuid } from "../lib/random-id";
import { useIsMobile } from "../lib/use-dropdown";

const props = defineProps<{
  adapter: ThreadKindAdapter;
  disabled?: boolean;
  controls?: boolean;
  streaming?: boolean;
  placeholder?: string;
  /** Stable `instanceId:threadId`; when absent the draft lives in memory only. */
  draftKey?: string;
  /** Commands advertised by `plugin.commands.list`; empty when unavailable. */
  commands?: ThreadCommandSummary[];
  scope?: ThreadScope;
  thread?: unknown;
  locale?: ThreadLocale | string;
  store?: ThreadEngine;
  members?: readonly CompletionMember[];
  /** Addressable conversations for `@`. The pane passes them explicitly; a
   *  standalone mount derives them from the store when a scope is given. */
  peers?: readonly CompletionPeer[];
  /** Members of the Lead's transparent team; offered first when typing @. */
  teamMembers?: readonly CompletionMember[];
  queue?: readonly WorkItem[];
  queuePaused?: boolean;
  events?: readonly ThreadEvent[];
  usage?: UsageSnapshot | null;
  usageSource?: UsageSource;
  switchTarget?: ThreadSwitchTarget | null;
  /** Optional pre-send validation; returning false keeps the draft and attachments. */
  beforeSend?: (payload: ThreadComposerPayload) => boolean;
  /** Stage-1 Claude terminal takeover pauses Web sends while preserving the draft. */
  takeoverPaused?: boolean;
  /** Test/embed override; the workbench host registry is used by default. */
  completionRegistry?: CompletionRegistry;
}>();

const emit = defineEmits<{
  send: [payload: ThreadComposerPayload];
  stop: [];
  stopAll: [];
  commandsNeeded: [];
  openUsage: [];
  switch: [target: ThreadSwitchTarget];
}>();

const text = ref("");
const pastedSnippets = ref<PastedTextSnippet[]>([]);
const PASTED_DRAFT_PREFIX = "xacpx.thread.pasted:";
const textarea = ref<HTMLTextAreaElement | null>(null);
const fileInput = ref<HTMLInputElement | null>(null);
const t = (key: ThreadTextKey) => threadText(key, resolveThreadLocale(props.locale));
const placeholder = computed(() => props.placeholder ?? props.adapter.composer.placeholder);
const pluginHost = inject<PluginUIHost | null>(PLUGIN_UI_HOST_KEY, null);
const completionRegistry = props.completionRegistry
  ?? pluginHost?.completionRegistry
  ?? defaultCompletionRegistry;

/** The one public quick-action id whose current winner the slash menu may
 *  discover. Registered by the official activation and takeable by a plugin
 *  through the same `ui.registerQuickAction` contract. */
const STATUS_DISCOVERY_ACTION_ID = "core:status";

/**
 * The one description a conversation pinned to the official handler may read
 * on the /status surfaces: the thread's exact server preference plus the
 * instance's `executor: "instance"` marker are both required, and neither
 * surface belongs to the replacement then. Absent for every other
 * conversation, and for a daemon that does not publish the marker.
 */
const officialStatusCopy = computed<string | undefined>(() => pinsOfficialStatus(props.thread)
  && (props.commands ?? []).some((command) => isStatusCommandName(command.name) && command.executor === "instance")
  ? t("statusRunsOfficial")
  : undefined);

const allCommands = computed<CompletionCommand[]>(() => {
  const merged = new Map<string, CompletionCommand>();
  const add = (command: ThreadCommandSummary) => {
    // Every command keeps the name it arrived with. Only the canonical
    // /status row is projected to its clean spelling, so the rest of this
    // function (and the whole catalog) treats it as the one row it is even
    // when a replacement was registered with surrounding whitespace.
    const isCanonicalStatus = isStatusCommandName(command.name);
    const name = isCanonicalStatus ? "status" : command.name.replace(/^\/+/, "");
    if (!name) return;
    const existing = merged.get(name.toLowerCase());
    if (existing) {
      if (isCanonicalStatus) existing.name = "status";
      if (!existing.description && command.description) existing.description = command.description;
      if (existing.hasInput === undefined && command.hasInput !== undefined) existing.hasInput = command.hasInput;
      if (!existing.kind && command.kind) existing.kind = command.kind;
      if (!existing.sourcePluginId && command.sourcePluginId) existing.sourcePluginId = command.sourcePluginId;
      if (command.aliases?.length) {
        existing.aliases = [...new Set([...(existing.aliases ?? []), ...command.aliases])];
      }
      return;
    }
    merged.set(name.toLowerCase(), {
      name: isCanonicalStatus ? "status" : name,
      aliases: command.aliases ?? [],
      description: command.description,
      ...(command.hasInput === undefined ? {} : { hasInput: command.hasInput }),
      ...(command.sourcePluginId ? { sourcePluginId: command.sourcePluginId } : {}),
      kind: command.kind === "skill" ? "skill" : "command",
    });
  };
  for (const command of props.commands ?? []) add(command);
  const capabilities = props.scope && props.store ? props.store.capabilitiesFor(props.scope) : undefined;
  const rawCommands = capabilities?.commands as Record<string, unknown> | undefined;
  const runtimeCommands = Array.isArray(rawCommands?.items)
    ? rawCommands.items
    : Array.isArray(rawCommands?.commands) ? rawCommands.commands : [];
  for (const raw of runtimeCommands) {
    if (!raw || typeof raw !== "object") continue;
    const record = raw as Record<string, unknown>;
    if (typeof record.name !== "string") continue;
    add({
      name: record.name,
      aliases: [],
      description: typeof record.description === "string" ? record.description : "",
      ...(typeof record.hasInput === "boolean" ? { hasInput: record.hasInput } : {}),
      ...(record.kind === "skill" ? { kind: "skill" as const } : record.kind === "command" ? { kind: "command" as const } : {}),
    });
  }
  const commands = [...merged.values()];
  // A conversation pinned to the official handler still sees the instance's
  // replacement on this row, and every description reachable here describes
  // that replacement — the catalog one and the winner's own copy alike. When
  // both confirmed facts hold (the thread's exact preference and the canonical
  // row's `executor`), the row says what this conversation will actually run.
  // Only the description changes: text, aliases and the send path stay.
  const officialCopy = officialStatusCopy.value;
  // Command discovery, scoped to the one public action this slice covers:
  // the current effective `core:status` winner. When its text still names
  // the `/status` command, that single menu row carries the winner's own
  // text instead of the bare runtime command, so typing `/st…` finds the
  // implementation this thread would run via the chip. The exact key
  // (`status`) locates the row in place on the array, no Map rebuild; the
  // replaced row's aliases survive, and the winner's text is complete, so
  // `hasInput` stays false — selection fills the draft, only a real
  // submit sends. Every other quick action, whatever its text, leaves the
  // command list untouched.
  const statusWinner = quickActions.value.find((action) => action.id === STATUS_DISCOVERY_ACTION_ID);
  let statusClaimSettled = false;
  if (statusWinner) {
    // The registered text itself must already be the command: check the
    // first complete token on the trimmed original, stripped of exactly
    // one leading slash. A plain phrase (`status update`) or a doubled
    // slash (`//status summary`) is a chip-only text and never becomes a
    // command row, however it is normalized afterwards.
    const trimmed = statusWinner.text.trim();
    const firstToken = trimmed.split(/\s+/, 1)[0]?.toLowerCase();
    if (firstToken === "/status") {
      const normalized = trimmed.replace(/^\//, "").trim();
      const index = commands.findIndex((command) => command.name.toLowerCase() === "status");
      if (index >= 0) {
        const replaced = commands[index]!;
        commands[index] = {
          name: normalized,
          aliases: replaced.aliases ?? [],
          // A winner that inserts the bare command changes nothing about
          // what the command does, so the kernel's own description (which
          // a kernel plugin may have updated) stays. Only a different
          // insert text brings its own description along.
          description: officialCopy ?? (normalized.toLowerCase() === "status"
            ? replaced.description
            : statusWinner.description ?? statusWinner.label),
          hasInput: false,
          kind: "command",
        };
        statusClaimSettled = true;
      }
    }
  }
  // No winner rewrote the row: it still carries the catalog description, which
  // is the replacement's when one is in charge. A pinned conversation must not
  // read that either. When discovery already settled the row's claim (with the
  // winner's own copy or the official one), it is not written again.
  if (officialCopy && !statusClaimSettled) {
    const index = commands.findIndex((command) => command.name.toLowerCase() === "status");
    if (index >= 0) commands[index] = { ...commands[index]!, description: officialCopy };
  }
  return commands;
});

const completionMembers = computed<CompletionMember[]>(() =>
  props.adapter.composer.showMentions ? [...(props.members ?? [])] : [],
);

/** Conversations offered after the group members. An explicit prop wins; a
 *  standalone composer falls back to the instance's own thread lists. */
const completionPeers = computed<CompletionPeer[]>(() => {
  if (props.peers) return [...props.peers];
  const store = props.store;
  const scope = props.scope;
  if (!store || !scope) return [];
  return peerThreadsFor(store.threadsForKinds(scope.instanceId, [...COMPLETION_PEER_KINDS]), scope.threadId)
    .map(peerOfThread);
});

/** One lightweight warm-up per instance/kind, asked only when `@` actually
 *  opens: the sidebar loads an unfiltered page, so the per-kind lists
 *  `threadsForKinds` reads may not exist yet. A fetched (even empty) list is
 *  never re-requested, while a failed one is retried the next time. */
const peerWarmups = new Set<string>();
function warmPeerLists(): void {
  const store = props.store;
  const scope = props.scope;
  if (!store || !scope) return;
  if (completionPeers.value.length > 0) return;
  for (const kind of COMPLETION_PEER_KINDS) {
    if (store.threadsForKinds(scope.instanceId, [kind]).length > 0) continue;
    const key = `${scope.instanceId}\u0000${kind}`;
    if (peerWarmups.has(key)) continue;
    peerWarmups.add(key);
    void store.loadThreads({ instanceId: scope.instanceId, kind, limit: 200 })
      .catch(() => { peerWarmups.delete(key); });
  }
}

/**
 * Read-only registry lookup kept for the `/` discovery contract (see
 * allCommands). Recommended-command chips are no longer rendered above the
 * input; only the current `/status` winner feeds the slash menu.
 */
const quickActions = computed<QuickActionEntry[]>(() => {
  const registry = pluginHost?.quickActionRegistry;
  if (!registry) return [];
  // Reading the revision keeps the discovery live through enable, replace and undo.
  void registry.revision.value;
  return registry.list(pluginHost.getState());
});

const completionContext = computed<CompletionContext>(() => {
  const thread = props.thread as {
    switchTarget?: { agent?: string };
    executionDriver?: string;
    workspaceId?: string;
    executionInstanceId?: string;
  } | undefined;
  const agent = thread?.switchTarget?.agent ?? thread?.executionDriver;
  const workspace = thread?.workspaceId;
  const executionInstanceId = thread?.executionInstanceId ?? props.scope?.instanceId;
  return {
    ...(props.scope?.instanceId ? { instanceId: props.scope.instanceId } : {}),
    ...(props.scope?.threadId ? { threadId: props.scope.threadId } : {}),
    kind: props.adapter.kind,
    ...(agent ? { agent } : {}),
    ...(workspace ? { workspace } : {}),
    ...(executionInstanceId ? { executionInstanceId } : {}),
    ...(typeof props.locale === "string" ? { locale: props.locale } : {}),
    commands: allCommands.value,
    members: completionMembers.value,
    peers: completionPeers.value,
    teamMembers: [...(props.teamMembers ?? [])],
  };
});

const completion = ref<{ query: CompletionQuery; items: CompletionItem[] } | null>(null);
const activeCompletionQuery = ref<CompletionQuery | null>(null);
const activeCompletion = ref(0);
const completionDismissed = ref(false);
const composing = ref(false);
const completionPending = ref(false);
let completionEpoch = 0;
let slashWarmKey = "";
let peerWarmKey = "";

const slashCatalogLoading = computed(() => {
  if (!props.store || !props.scope) return false;
  return props.store.capabilitiesLoadingFor(props.scope)
    || props.store.commandsLoadingFor(props.scope.instanceId);
});

const completionLoading = computed(() => {
  const query = completion.value?.query;
  const catalog = query?.trigger === "/" && slashCatalogLoading.value;
  const pending = completionPending.value && (!query || query.trigger === "/" || query.query.trim().length > 0);
  return Boolean(pending || catalog);
});

const completionOpen = computed(() =>
  !props.disabled
  && !composing.value
  && !completionDismissed.value
  && completion.value !== null
  && (completion.value.items.length > 0
    || completionLoading.value
    || completion.value.query.query.trim().length > 0),
);

function completionKey(query: CompletionQuery): string {
  return `${query.trigger}\u0000${query.start}\u0000${query.query}`;
}

function warmSlashCatalog(query: CompletionQuery): void {
  if (query.trigger !== "/") return;
  const resolvedAgent = props.store && props.scope ? props.store.agentForThread(props.scope) : undefined;
  const key = [
    props.scope?.instanceId ?? "", props.scope?.threadId ?? "",
    resolvedAgent
      ?? (props.thread as { switchTarget?: { agent?: string } } | undefined)?.switchTarget?.agent
      ?? (props.thread as { executionDriver?: string } | undefined)?.executionDriver
      ?? "",
    (props.thread as { workspaceId?: string } | undefined)?.workspaceId ?? "",
  ].join("\u0000");
  if (slashWarmKey === key) return;
  slashWarmKey = key;
  if (!props.store || !props.scope) return;
  // A `/` menu opened again after clearing the input must not re-probe a
  // catalog this Thread already has; a new Thread, Agent, or workspace gets
  // its own key and loads normally.
  if (props.store.capabilitiesFor(props.scope) !== undefined) return;
  if (props.store.capabilitiesLoadingFor(props.scope)) return;
  void props.store.loadCapabilities(props.scope).catch(() => {});
}

function dismissCompletion(clear: boolean): void {
  completionEpoch += 1;
  completionPending.value = false;
  completionDismissed.value = true;
  if (clear) completion.value = null;
}

async function syncCompletion(): Promise<void> {
  if (props.disabled || composing.value) {
    completionEpoch += 1;
    activeCompletionQuery.value = null;
    completionPending.value = false;
    completion.value = null;
    return;
  }
  const element = textarea.value;
  const rawCaret = element?.selectionStart ?? text.value.length;
  // Programmatic v-model updates (draft restore, tests, voice input) may leave
  // selectionStart at 0 even though the new text was appended at the end.
  const caret = element && document.activeElement !== element && rawCaret === 0 && text.value.length > 0
    ? text.value.length
    : rawCaret;
  const query = completionQueryAt(text.value, caret, completionRegistry.triggers());
  if (!query) {
    completionEpoch += 1;
    activeCompletionQuery.value = null;
    completion.value = null;
    completionDismissed.value = false;
    completionPending.value = false;
    slashWarmKey = "";
    peerWarmKey = "";
    return;
  }
  activeCompletionQuery.value = query;
  // Opening `@` is the moment peers become useful; fetch the per-kind lists
  // once if the workbench has not loaded them yet. Store updates while the
  // same `@` query is open must not retry a failed warm-up.
  if (query.trigger === "@") {
    const warmKey = `${props.scope?.instanceId ?? ""}\u0000${props.scope?.threadId ?? ""}`;
    if (peerWarmKey !== warmKey) {
      peerWarmKey = warmKey;
      warmPeerLists();
    }
  }
  if (query.trigger === "/") warmSlashCatalog(query);
  const key = completionKey(query);
  if (!completion.value || completionKey(completion.value.query) !== key) {
    completionDismissed.value = false;
    activeCompletion.value = 0;
  }
  if (completionDismissed.value) return;
  const epoch = ++completionEpoch;
  const previous = completion.value;
  const stillSameBefore = previous && completionKey(previous.query) === key;
  completionPending.value = true;
  completion.value = stillSameBefore
    ? { query, items: previous.items }
    : { query, items: [] };
  try {
    const items = await completionRegistry.complete(
      query.trigger,
      query.query,
      completionContext.value,
      query.start,
      query.end,
    );
    if (epoch !== completionEpoch) return;
    completionPending.value = false;
    const catalogLoading = query.trigger === "/" && slashCatalogLoading.value;
    if (!items.length && query.query.trim().length === 0 && !catalogLoading) {
      completion.value = null;
      return;
    }
    const stillSame = completion.value && completionKey(completion.value.query) === key;
    // Hot catalog update under an unchanged query: items may have been
    // inserted/deleted ahead of the highlighted row, so the numeric
    // highlight would land on a different command. Relocate it by the
    // row's identity (ownerId/providerId + id, since a bare id is only
    // unique within one provider) read from the menu still open at this
    // moment — after the await, so a row the reader picked while waiting
    // is the one followed. A row that truly vanished keeps the existing
    // clamp below.
    const highlighted = stillSame ? completion.value!.items[activeCompletion.value] : undefined;
    completion.value = { query, items };
    if (highlighted) {
      const relocated = items.findIndex((item) =>
        item.data?.ownerId === highlighted.data?.ownerId
        && item.data?.providerId === highlighted.data?.providerId
        && item.id === highlighted.id);
      if (relocated >= 0) activeCompletion.value = relocated;
    }
    if (!stillSame) activeCompletion.value = 0;
    if (activeCompletion.value >= items.length) activeCompletion.value = Math.max(0, items.length - 1);
  } catch {
    if (epoch === completionEpoch) {
      completionPending.value = false;
      completion.value = null;
    }
  }
}

function scheduleCompletion(): void {
  void nextTick(() => { void syncCompletion(); });
}

function chooseCompletion(index: number): void {
  const open = completion.value;
  const item = open?.items[index];
  if (!open || !item || composing.value) return;
  const next = applyCompletion(text.value, open.query, item);
  text.value = normalizeComposerNewlines(next.text);
  dismissCompletion(true);
  void nextTick(() => {
    textarea.value?.focus();
    textarea.value?.setSelectionRange(next.caret, next.caret);
  });
}

function onCompositionStart(): void {
  composing.value = true;
  completionEpoch += 1;
  completionPending.value = false;
  completion.value = null;
}

function onCompositionEnd(): void {
  composing.value = false;
  scheduleCompletion();
}

watch(() => completionRegistry.revision.value, () => {
  if (completion.value || activeCompletionQuery.value) scheduleCompletion();
});
watch([allCommands, completionMembers, completionPeers, () => props.teamMembers, slashCatalogLoading], () => {
  if (completion.value || activeCompletionQuery.value) scheduleCompletion();
});

// Commands can arrive after the first `/`; ask once, then use the Agent's
// advertised skills as soon as the runtime probes succeed.
watch(
  () => [
    props.scope?.instanceId,
    props.scope?.threadId,
    (props.thread as { switchTarget?: { agent?: string } } | undefined)?.switchTarget?.agent,
    (props.thread as { workspaceId?: string } | undefined)?.workspaceId,
    (props.thread as { executionDriver?: string } | undefined)?.executionDriver,
    (props.thread as { executionInstanceId?: string } | undefined)?.executionInstanceId,
  ],
  () => {
    emit("commandsNeeded");
    if (!props.store || !props.scope) return;
    void props.store.loadCapabilities(props.scope).catch(() => {});
  },
  { immediate: true },
);

const history = ref<string[]>([]);
const historyIndex = ref<number | null>(null);
const historyDraft = ref("");
let applyingHistory = false;
const namespace = computed(() => props.store ? props.store.recentNamespace() : "local");

function resetHistoryTraversal(): void {
  historyIndex.value = null;
  historyDraft.value = "";
}

function reloadHistory(): void {
  history.value = readComposerHistory(namespace.value, props.draftKey);
  resetHistoryTraversal();
}

interface EditingQueueState {
  queueItemId: string;
  turnId: string;
  originalText: string;
  requestId: string;
  lastAttemptText?: string;
  hasAttachments: boolean;
}

const editingQueueItem = ref<EditingQueueState | null>(null);
const editingSaving = ref(false);
const queueClearing = ref(false);
let queueClearToken: symbol | null = null;
const stashedDraftBeforeEdit = ref<{ text: string; pasted: PastedTextSnippet[] } | null>(null);

watch([namespace, () => props.draftKey], () => {
  editingQueueItem.value = null;
  editingSaving.value = false;
  queueClearToken = null;
  queueClearing.value = false;
  stashedDraftBeforeEdit.value = null;
  reloadHistory();
  applyingHistory = true;
  text.value = readDraft();
  pastedSnippets.value = readPastedDraft();
  void nextTick(() => { applyingHistory = false; });
}, { immediate: true });

function setHistoryValue(value: string): void {
  applyingHistory = true;
  completion.value = null;
  completionDismissed.value = true;
  text.value = normalizeComposerNewlines(value);
  void nextTick(() => {
    applyHeight();
    const end = text.value.length;
    textarea.value?.setSelectionRange(end, end);
    applyingHistory = false;
  });
}

function historyUp(): void {
  if (!history.value.length) return;
  if (historyIndex.value === null) {
    historyDraft.value = text.value;
    historyIndex.value = 0;
  } else if (historyIndex.value < history.value.length - 1) {
    historyIndex.value += 1;
  } else {
    return;
  }
  setHistoryValue(history.value[historyIndex.value] ?? "");
}

function historyDown(): void {
  if (historyIndex.value === null) return;
  if (historyIndex.value > 0) {
    historyIndex.value -= 1;
    setHistoryValue(history.value[historyIndex.value] ?? "");
    return;
  }
  historyIndex.value = null;
  setHistoryValue(historyDraft.value);
  historyDraft.value = "";
}

const isMobile = useIsMobile();
const focused = ref(false);
const engaged = ref(false);
const surface = ref<HTMLElement | null>(null);
const autoHeight = ref(0);
const textareaAtCap = ref(false);
const animateHeight = ref(false);

function autogrowCap(): number {
  return composerAutogrowCap(isMobile.value, typeof window === "undefined" ? undefined : window.innerHeight);
}

function applyHeight(): void {
  const element = textarea.value;
  if (!element) return;
  const style = getComputedStyle(element);
  // jsdom reports no line-height and a 0 scrollHeight, so every term has a fallback.
  const line = Number.parseFloat(style.lineHeight) || Number.parseFloat(style.fontSize) * 1.4 || 22;
  const box = (Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.paddingBottom) || 0);
  const previous = element.style.height;
  element.style.height = "auto";
  const content = element.scrollHeight || 0;
  element.style.height = previous;
  const floor = line + box;
  const cap = autogrowCap();
  const next = Math.min(cap, Math.max(content, floor));
  autoHeight.value = next;
  textareaAtCap.value = content > cap;
  element.style.height = `${next}px`;
  element.style.overflowY = textareaAtCap.value ? "auto" : "hidden";
}

function onViewportResize(): void {
  applyHeight();
}

function onFocus(): void {
  focused.value = true;
}

const COMPOSER_LAYER_SELECTOR = '[data-test="thread-switch-sheet"], [data-test="composer-permission-menu"], [data-test="composer-permission-sheet"], .thread-composer-footer, .mobile-sheet-panel, .mobile-sheet-backdrop, [data-dd-panel]';

function elementOf(target: EventTarget | null): Element | null {
  if (target instanceof Element) return target;
  return target instanceof Node ? target.parentElement : null;
}

function inComposerLayer(target: EventTarget | null): boolean {
  return Boolean(elementOf(target)?.closest(COMPOSER_LAYER_SELECTOR));
}

function keepsFocus(target: EventTarget | null): boolean {
  if (!(target instanceof Node)) return false;
  return Boolean(surface.value?.contains(target)) || inComposerLayer(target);
}

function onBlur(event: FocusEvent): void {
  if (keepsFocus(event.relatedTarget)) return;
  focused.value = false;
}

function onSurfaceFocusOut(event: FocusEvent): void {
  if (keepsFocus(event.relatedTarget)) return;
  focused.value = false;
  engaged.value = false;
}

function onAttachPointerDown(event: PointerEvent): void {
  // A resting attach tap must reach the file chooser without the button taking
  // focus and reflowing the pill before click.
  if (mobileResting.value) event.preventDefault();
}

function onDocumentPointerDown(event: PointerEvent): void {
  const target = event.target as Node | null;
  if (!!surface.value && !!target && surface.value.contains(target)) return;
  if (inComposerLayer(target)) return;
  focused.value = false;
  engaged.value = false;
}

function onSurfacePointerDown(event: PointerEvent): void {
  const element = event.target instanceof Element ? event.target : null;
  // The resting pill's two end controls must not reflow under the pointer. Any
  // other control (switch, usage, plugin tools) keeps the card open across the
  // textarea blur that the tap causes.
  const restingControl = mobileResting.value && element?.closest(
    '[data-test="thread-composer-attach"], [data-test="thread-composer-send"]',
  );
  // The text field expands on focus and must fold again on blur, so its own
  // pointerdown cannot pin the card. Toolbar controls do pin it across the blur.
  const textField = element?.closest("textarea, input");
  engaged.value = !restingControl && !textField;
}

const attachments = ref<StagedAttachment[]>([]);
const attachmentError = ref<string | null>(null);
const attachmentUnavailableTargets = ref<string[]>([]);
const dragOver = ref(false);
const viewerOpen = ref(false);
const queueError = ref<string | null>(null);
const scopeKey = computed(() => props.scope ? `${props.scope.instanceId}:${props.scope.threadId}` : "");
const attachmentIdentity = computed(() => `${namespace.value ?? "signed-out"}\u0000${scopeKey.value}\u0000${props.draftKey ?? ""}`);
const attachmentTargetKey = computed(() => `${namespace.value ?? "signed-out"}\u0000${props.scope?.instanceId ?? ""}`);
const attachmentsUnavailable = computed(() => attachmentUnavailableTargets.value.includes(attachmentTargetKey.value));
let attachmentEpoch = 0;

function markAttachmentsUnavailable(): void {
  if (!attachmentUnavailableTargets.value.includes(attachmentTargetKey.value)) {
    attachmentUnavailableTargets.value = [...attachmentUnavailableTargets.value, attachmentTargetKey.value];
  }
}

const attachmentsPluginEnabled = computed(() => {
  // On a confirmed relay host, the sourceless pluginStates event must
  // not decide this pane: it carries no instanceId, so one instance's
  // broadcast could disable another pane's attachments. Relay panes
  // read only their confirmed directory cell. Direct-local keeps the
  // live event-first behaviour. Missing entry keeps default-on (the
  // direct RPC still fails closed when unavailable).
  // Single routing rule: confirmed relay reads only its own cell
  // (cold/empty included, sourceless events never decide); direct-
  // local keeps the live event-first behaviour below.
  // DEV-022 B: attachments belong to the plugin-files domain. Relay panes
  // keep the cell-only read above; direct-local keeps the live
  // pluginStates fast path but now keyed by the DOMAIN id (the
  // plugin-attachments fragment no longer registers, and plugin.changed
  // frames carry the domain id).
  if (props.scope && props.store?.isConfirmedRelay()) {
    return props.store.pluginCapabilityEnabled(PLUGIN_ID.files, props.scope.instanceId);
  }
  const state = props.store?.data.pluginStates[PLUGIN_ID.files];
  if (state) return state.enabled;
  return props.store?.pluginCapabilityEnabled(PLUGIN_ID.files, null) ?? true;
});
const attachmentsAvailable = computed(() =>
  props.adapter.composer.showAttachments
  && !attachmentsUnavailable.value
  && attachmentsPluginEnabled.value,
);
const canAttach = computed(() =>
  attachmentsAvailable.value && Boolean(props.store && props.scope) && namespace.value !== null,
);
const uploading = computed(() => attachments.value.some((entry) => entry.status === "uploading"));
const readyAttachments = computed(() =>
  attachments.value.flatMap((entry) => entry.status === "ready" && entry.attachment ? [entry.attachment] : []),
);
const sentAttachments = computed(() =>
  attachmentsFromEvents(props.events ?? []).filter((entry) => entry.kind === "image" || entry.kind === "audio"),
);
// PRED-008 next-message ghost suggestions (PRED-001 §4.3 host key ruling,
// PRED-002 X1-X15): the composer host owns election/sequencing/DOM; plugins
// only supply text or a retryable miss through the zero-privilege registry.
const ghostRegistry = pluginHost?.composerGhostRegistry ?? new ComposerGhostRegistry();
const ghostParked = new Map<string, string>();
let ghostResurfaceSeq = 0;

function ghostContext(): GhostSuggestionContext | null {
  if (!props.store || !props.scope) return null;
  const pane = props.store.pane(props.scope);
  if (!pane) return null;
  const thread = pane.thread as {
    kind?: string; workspaceId?: string; executionInstanceId?: string; revision?: number;
    switchTarget?: { agent?: string }; executionDriver?: string;
  } | null;
  const agent = props.store.agentForThread(props.scope) ?? thread?.switchTarget?.agent ?? thread?.executionDriver;
  if (!agent) return null;
  return {
    instanceId: props.scope.instanceId,
    threadId: props.scope.threadId,
    kind: thread?.kind,
    agent,
    workspaceId: thread?.workspaceId,
    executionInstanceId: thread?.executionInstanceId ?? props.scope.instanceId,
    revision: Math.max(1, pane.revision || thread?.revision || 1),
    clearEpoch: pane.clearEpoch || 0,
    resurfaceSeq: ghostResurfaceSeq,
  };
}

function ghostFetchEligible(): boolean {
  if (props.disabled || editingQueueItem.value || props.streaming) return false;
  if (props.scope && props.store && props.store.activeTurn(props.scope)) return false;
  if (text.value.trim() !== "" || pastedSnippets.value.length > 0 || attachments.value.length > 0 || uploading.value) return false;
  if (completionOpen.value) return false;
  return ghostContext() !== null;
}

const ghost = new ComposerGhostController(ghostRegistry, ghostContext, ghostFetchEligible);

const ghostVisibleText = computed<string | null>(() => {
  const candidate = ghost.candidate.value;
  if (!candidate || !candidate.trim()) return null;
  if (props.disabled || editingQueueItem.value || props.streaming) return null;
  if (props.scope && props.store && props.store.activeTurn(props.scope)) return null;
  if (text.value.trim() !== "" || pastedSnippets.value.length > 0 || attachments.value.length > 0 || uploading.value) return null;
  if (completionOpen.value) return null;
  return candidate;
});
const ghostDesktopVisible = computed(() => !isMobile.value && ghostVisibleText.value !== null);
const ghostMobileVisible = computed(() => isMobile.value && ghostVisibleText.value !== null);
const ghostSendReady = computed(() => ghostDesktopVisible.value);
const ghostTabLabel = computed(() =>
  ghostVisibleText.value ? `${t("ghostAcceptLabel")}: ${ghostVisibleText.value}` : t("ghostAcceptLabel"));

function acceptGhostIntoDraft(): void {
  const accepted = ghost.consume();
  if (!accepted) return;
  const element = textarea.value;
  const start = element?.selectionStart ?? text.value.length;
  const end = element?.selectionEnd ?? start;
  text.value = text.value.slice(0, start) + accepted + text.value.slice(end);
  void nextTick(() => {
    textarea.value?.focus();
    textarea.value?.setSelectionRange(start + accepted.length, start + accepted.length);
    applyHeight();
  });
}

function acceptGhostAndSend(): void {
  const accepted = ghost.consume();
  if (!accepted) return;
  text.value = accepted;
  submit();
}

function dismissGhost(): void {
  ghost.dismiss();
}

function onStopClick(): void {
  ghost.cancel();
  emit("stop");
}

function onStopAllClick(): void {
  ghost.cancel();
  emit("stopAll");
}

let ghostTouchStartX: number | null = null;
function onGhostBarTouchStart(event: TouchEvent): void {
  ghostTouchStartX = event.touches[0]?.clientX ?? null;
}
function onGhostBarTouchEnd(event: TouchEvent): void {
  const start = ghostTouchStartX;
  ghostTouchStartX = null;
  if (start === null) return;
  const end = event.changedTouches[0]?.clientX;
  if (end !== undefined && end - start < -48) dismissGhost();
}

// (candidate watcher removed: resurfaceSeq advances per completed turn, below)

// Registry revision (hot-disable / re-enable): drop the visible suggestion
// and any in-flight answer in the same tick, then re-check the cache once.
watch(() => ghostRegistry.revision.value, (next, previous) => {
  if (previous === undefined || next === previous) return;
  ghost.invalidate();
  if (ghostFetchEligible()) void ghost.fetch({ cacheOnly: true });
});
// Direct-local hot-disable fast path: a plugin.changed frame reaching the
// store also unregisters through the gate, but the ghost must drop in the
// same tick even if that resync is still in flight. Relay panes already
// gate on their confirmed cell through the registry revision above.
watch(
  () => {
    if (!props.scope || !props.store || props.store.isConfirmedRelay()) return true;
    return props.store.pluginCapabilityEnabled(PLUGIN_ID.promptPrediction, props.scope.instanceId);
  },
  (enabled, previous) => {
    if (previous === undefined || enabled === true) return;
    ghost.invalidate();
  },
);

// Real completion detection via the store event stream: every
// thread.event for this scope is inspected as it arrives, so a
// started+settled pair in one tick cannot collapse into a miss (the
// failure mode of keying off activeTurns). A terminal lifecycle event
// advances the generation and schedules the 500ms settle; a running
// start supersedes any suggestion.
let ghostUnsubscribe: (() => void) | null = null;
function onGhostStoreEvent(event: { type?: unknown; instanceId?: unknown; threadId?: unknown; event?: { kind?: unknown; seq?: unknown; turnId?: unknown; payload?: unknown } }): void {
  if (event?.type !== "thread.event") return;
  if (!props.scope) return;
  if (event.instanceId !== props.scope.instanceId || event.threadId !== props.scope.threadId) return;
  const inner = event.event;
  if (!inner || inner.kind !== "lifecycle") return;
  const payload = (inner.payload ?? {}) as Record<string, unknown>;
  const action = typeof payload.action === "string" ? payload.action : "";
  const status = typeof payload.turnStatus === "string" ? payload.turnStatus : "";
  if (action === "turn.started") { ghost.invalidate(); return; }
  const terminal = action === "turn.settled" || action === "turn.failed" || action === "turn.cancelled"
    || status === "completed" || status === "failed" || status === "cancelled" || status === "settled";
  if (!terminal) return;
  const cancelledOrFailed = action === "turn.failed" || action === "turn.cancelled" || status === "failed" || status === "cancelled";
  ghostResurfaceSeq += 1;
  if (cancelledOrFailed) ghost.suppressCurrent();
  else ghost.scheduleSettledFetch();
}
function bindGhostStoreSubscription(): void {
  ghostUnsubscribe?.();
  ghostUnsubscribe = null;
  if (!props.store) return;
  ghostUnsubscribe = props.store.subscribe(onGhostStoreEvent as never);
}

// Thread switch: park this thread's candidate, restore the new thread's.
watch(scopeKey, (_next, previous) => {
  // First observation is mount, not a switch: nothing to park, and the
  // mount cache-fetch below owns recovery. Invalidating here would race it.
  if (previous === undefined) return;
  const parked = ghost.snapshot();
  if (parked) ghostParked.set(parked.key, parked.text);
  ghost.invalidate();
  const ctx = ghostContext();
  if (!ctx) return;
  const key = `${ctx.instanceId ?? ""}\u0000${ctx.threadId ?? ""}\u0000${ctx.revision}\u0000${ctx.clearEpoch}\u0000${ctx.resurfaceSeq}`;
  const restored = ghostParked.get(key);
  if (restored) ghost.restore(key, restored);
  else if (ghostFetchEligible()) ghost.mountCacheFetch();
});

onMounted(() => {
  bindGhostStoreSubscription();
  if (ghostFetchEligible()) ghost.mountCacheFetch();
});
watch(() => props.store, () => bindGhostStoreSubscription());
// The pane snapshot can land after mount (thread fetch): once it is loaded,
// retry the cache-only recovery for this revision. Reading the reactive
// pane fields inside the watcher getter is what makes this fire at all.
watch(
  () => {
    const pane = props.scope && props.store ? props.store.pane(props.scope) : undefined;
    return pane?.timelineLoaded === true && pane?.thread !== null && pane?.thread !== undefined;
  },
  (ready) => { if (ready && ghostFetchEligible()) ghost.mountCacheFetch(); },
);
onBeforeUnmount(() => { ghostUnsubscribe?.(); ghostUnsubscribe = null; ghost.dispose(); });

const canSend = computed(() => {
  if (props.disabled || props.takeoverPaused) return false;
  if (editingQueueItem.value) {
    return !editingSaving.value
      && composeTextWithPastedSnippets(text.value, pastedSnippets.value).trim().length > 0;
  }
  return !uploading.value
    && (text.value.trim().length > 0 || pastedSnippets.value.length > 0 || readyAttachments.value.length > 0 || ghostSendReady.value);
});

const surfaceExpanded = computed(() =>
  !isMobile.value
  || focused.value
  || engaged.value
  || dragOver.value
  || editingQueueItem.value !== null
  || text.value.length > 0
  || pastedSnippets.value.length > 0
  || attachments.value.length > 0
  || props.streaming === true
  || completionOpen.value,
);
const mobileResting = computed(() => isMobile.value && !surfaceExpanded.value);
watch([surfaceExpanded, isMobile, text], () => applyHeight(), { flush: "post" });
watch(isMobile, () => applyHeight(), { flush: "post" });

function rejectionMessage(reason: string): string {
  if (reason === "too-large") return t("attachmentTooLarge");
  if (reason === "unsupported") return t("attachmentUnsupported");
  return t("attachmentEmpty");
}

function revokePreview(entry: StagedAttachment): void {
  if (entry.previewUrl) URL.revokeObjectURL(entry.previewUrl);
}

function removeAttachment(localId: string): void {
  const entry = attachments.value.find((item) => item.localId === localId);
  if (entry) revokePreview(entry);
  attachments.value = attachments.value.filter((item) => item.localId !== localId);
}

function clearAttachments(): void {
  for (const entry of attachments.value) revokePreview(entry);
  attachments.value = [];
}

async function upload(file: File, entry: StagedAttachment): Promise<void> {
  const store = props.store;
  const scope = props.scope;
  if (!store || !scope) return;
  const identity = attachmentIdentity.value;
  const epoch = attachmentEpoch;
  try {
    const contentBase64 = await fileToBase64(file);
    if (epoch !== attachmentEpoch || identity !== attachmentIdentity.value) return;
    const result = await store.rpc<ManagedAttachment>("plugin.attachments.upload", {
      instanceId: scope.instanceId,
      threadId: scope.threadId,
      filename: entry.filename,
      mimeType: entry.mimeType,
      contentBase64,
    }, { instanceId: scope.instanceId });
    if (epoch !== attachmentEpoch || identity !== attachmentIdentity.value) return;
    if (!attachments.value.some((item) => item.localId === entry.localId)) return;
    attachments.value = attachments.value.map((item) => item.localId === entry.localId
      ? { ...item, status: "ready", attachment: result }
      : item);
  } catch (error) {
    if (epoch !== attachmentEpoch || identity !== attachmentIdentity.value) return;
    if (rpcUnavailable(error)) {
      markAttachmentsUnavailable();
      attachments.value = attachments.value.filter((item) => item.localId !== entry.localId);
      revokePreview(entry);
      return;
    }
    if (!attachments.value.some((item) => item.localId === entry.localId)) return;
    attachments.value = attachments.value.map((item) => item.localId === entry.localId
      ? { ...item, status: "error", error: error instanceof Error ? error.message : String(error) }
      : item);
  }
}

function addFiles(files: readonly File[]): void {
  if (!files.length || !canAttach.value) return;
  attachmentError.value = null;
  for (const file of files) {
    const validation = validateAttachmentFile(file);
    if (!validation.ok) {
      attachmentError.value = rejectionMessage(validation.reason ?? "empty");
      continue;
    }
    const entry: StagedAttachment = {
      localId: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      filename: file.name || (validation.kind === "image" ? "image" : "audio"),
      mimeType: validation.mimeType,
      size: file.size,
      kind: validation.kind!,
      status: "uploading",
      ...(validation.kind === "image" ? { previewUrl: URL.createObjectURL(file) } : {}),
    };
    attachments.value = [...attachments.value, entry];
    void upload(file, entry);
  }
}

function chooseFiles(event: Event): void {
  const input = event.target as HTMLInputElement;
  addFiles([...(input.files ?? [])]);
  input.value = "";
}

function onPaste(event: ClipboardEvent): void {
  const files = [...(event.clipboardData?.files ?? [])];
  if (files.length) {
    if (!canAttach.value) return;
    event.preventDefault();
    addFiles(files);
    return;
  }
  if (props.disabled) return;
  const plain = event.clipboardData?.getData("text/plain") ?? "";
  const el = textarea.value;
  if (el && plain) {
    const linkEdit = computePasteUrlLinkEdit(text.value, el.selectionStart ?? 0, el.selectionEnd ?? 0, plain);
    if (linkEdit && applyListEdit(linkEdit)) {
      event.preventDefault();
      return;
    }
  }
  if (!plain || !isLongPasteText(plain)) return;
  if (text.value.trimStart().startsWith("/") && !plain.includes("\n") && !plain.includes("\r")) return;
  event.preventDefault();
  pastedSnippets.value = [...pastedSnippets.value, createPastedTextSnippet(plain)];
  void nextTick(() => {
    applyHeight();
    textarea.value?.focus();
  });
}

function removePastedSnippet(id: string): void {
  pastedSnippets.value = pastedSnippets.value.filter((entry) => entry.id !== id);
  void nextTick(() => {
    applyHeight();
    textarea.value?.focus();
  });
}

function inlinePastedSnippet(id: string): void {
  const entry = pastedSnippets.value.find((item) => item.id === id);
  if (!entry) return;
  pastedSnippets.value = pastedSnippets.value.filter((item) => item.id !== id);
  insertAtCaret(entry.text);
}

function onDrop(event: DragEvent): void {
  dragOver.value = false;
  if (!canAttach.value) return;
  event.preventDefault();
  addFiles([...(event.dataTransfer?.files ?? [])]);
}

function onDragOver(event: DragEvent): void {
  if (!canAttach.value) return;
  event.preventDefault();
  dragOver.value = true;
}

function submit(): void {
  if (!canSend.value) return;
  if (editingQueueItem.value) {
    void saveEditQueued();
    return;
  }
  if (ghostSendReady.value && !text.value.trim() && pastedSnippets.value.length === 0 && readyAttachments.value.length === 0) {
    // PRED-008: consume synchronously before any await/draft clearing; a
    // beforeSend rejection below simply keeps the accepted text as draft.
    const accepted = ghost.consume();
    if (!accepted) return;
    text.value = accepted;
  }
  const value = composeTextWithPastedSnippets(text.value, pastedSnippets.value);
  const sending = readyAttachments.value;
  const payload: ThreadComposerPayload = {
    text: value,
    ...(mentionsFromText(value) ? { mentions: mentionsFromText(value) } : {}),
    ...(sending.length ? { attachments: sending } : {}),
  };
  if (props.beforeSend && !props.beforeSend(payload)) return;
  text.value = "";
  pastedSnippets.value = [];
  void nextTick(applyHeight);
  clearAttachments();
  attachmentError.value = null;
  const key = draftStorageKey();
  if (key) {
    try { localStorage.removeItem(key); } catch { /* storage may be blocked */ }
  }
  const pastedKey = pastedStorageKey();
  if (pastedKey) {
    try { localStorage.removeItem(pastedKey); } catch { /* storage may be blocked */ }
  }
  history.value = appendComposerHistory(history.value, value);
  writeComposerHistory(namespace.value, props.draftKey, history.value);
  resetHistoryTraversal();
  emit("send", payload);
}

/** Append `@handle ` at the end and keep the caret there. Used by the group
 *  member chips; the text parser turns it into a mention on submit. */
function insertMention(handle: string): void {
  const clean = handle.replace(/[^a-zA-Z0-9_.-]/g, "");
  if (!clean) return;
  text.value = text.value.length === 0 || text.value.endsWith(" ") || text.value.endsWith("\n")
    ? `${text.value}@${clean} `
    : `${text.value} @${clean} `;
  void nextTick(() => {
    textarea.value?.focus();
    const end = text.value.length;
    textarea.value?.setSelectionRange(end, end);
  });
}

/** Append a Markdown quote block to the current draft and keep the caret at
 *  the end. Selection quoting uses this; nothing else changes. */
function insertQuote(quote: string): void {
  if (!quote) return;
  const current = text.value;
  const separator = current.length === 0
    ? ""
    : current.endsWith("\n\n")
      ? ""
      : current.endsWith("\n")
        ? "\n"
        : "\n\n";
  text.value = `${current}${separator}${quote}`;
  void nextTick(() => {
    textarea.value?.focus();
    const end = text.value.length;
    textarea.value?.setSelectionRange(end, end);
  });
}

defineExpose({ insertMention, insertQuote });

function isSubmitKey(event: KeyboardEvent): boolean {
  return event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
}

function caretOnFirstLine(): boolean {
  const element = textarea.value;
  if (!element) return false;
  return !text.value.slice(0, element.selectionStart).includes("\n");
}

function caretOnLastLine(): boolean {
  const element = textarea.value;
  if (!element) return false;
  return !text.value.slice(element.selectionStart).includes("\n");
}

function onKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.keyCode === 229 || composing.value) return;
  if (completionOpen.value) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const count = completion.value?.items.length ?? 0;
      if (count) {
        event.preventDefault();
        const delta = event.key === "ArrowDown" ? 1 : -1;
        activeCompletion.value = (activeCompletion.value + delta + count) % count;
        return;
      }
      // An open loading/empty popup has no rows to move through: let the
      // arrows reach history/native caret behavior instead of swallowing them.
    }
    if (event.key === "Tab" || isSubmitKey(event)) {
      const count = completion.value?.items.length ?? 0;
      if (!count) {
        dismissCompletion(true);
        // Nothing matched yet (for example a raw `/etc/hosts`, an unknown
        // command, or a pending refresh): let Enter submit the text and Tab
        // move focus normally instead of trapping the key.
        if (event.key === "Tab") return;
      } else {
        event.preventDefault();
        if (isSubmitKey(event)) {
          const query = completion.value?.query;
          const exact = query
            ? completion.value?.items.find((item) =>
              (item.kind === "command" || item.kind === "skill")
              && item.insert.toLowerCase() === `/${query.query}`.toLowerCase())
            : undefined;
          if (exact && exact.hasInput === true) {
            // `/skill ` expects an argument. Enter commits the command and adds
            // the separating space instead of sending an incomplete prompt.
            chooseCompletion(completion.value!.items.indexOf(exact));
            return;
          }
          if (exact) {
            dismissCompletion(true);
            submit();
            return;
          }
        }
        chooseCompletion(activeCompletion.value);
        return;
      }
    }
    if (event.key === "Escape") {
      event.preventDefault();
      dismissCompletion(false);
      return;
    }
  }
  // PRED-008 ghost keys (after IME + completion, before list/history):
  // Tab fills for editing, plain Enter on an empty box sends the suggestion
  // atomically, Escape dismisses. Desktop only; mobile uses the bar above.
  if (!event.repeat && ghostDesktopVisible.value && !props.disabled && !editingQueueItem.value) {
    if (event.key === "Tab" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      acceptGhostIntoDraft();
      return;
    }
    if (isSubmitKey(event) && text.value.trim() === "") {
      event.preventDefault();
      acceptGhostAndSend();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      dismissGhost();
      textarea.value?.focus();
      return;
    }
  }
  if (event.key === "Escape" && completion.value) {
    event.preventDefault();
    dismissCompletion(true);
    return;
  }
  if (event.key === "Escape" && editingQueueItem.value && !editingSaving.value) {
    event.preventDefault();
    cancelEditQueued();
    return;
  }
  if (event.key === "ArrowUp" && !event.shiftKey && caretOnFirstLine()) {
    if (historyIndex.value !== null || history.value.length) {
      event.preventDefault();
      historyUp();
      return;
    }
  }
  if (event.key === "ArrowDown" && !event.shiftKey && caretOnLastLine() && historyIndex.value !== null) {
    event.preventDefault();
    historyDown();
    return;
  }
  // Surround a selection with a paired character (` ( [ { "), and the
  // Cmd/Ctrl+E inline-code toggle. Both keep the wrapped text selected
  // and ride the native undo stack through applyTextareaEdit.
  if (!props.disabled && !completionOpen.value && !event.ctrlKey && !event.metaKey && !event.altKey
    && (event.key === "`" || event.key === "(" || event.key === "[" || event.key === "{" || event.key === '"')) {
    const element = textarea.value;
    const sel = element ? computeSurroundSelectionEdit(text.value, element.selectionStart ?? 0, element.selectionEnd ?? 0, event.key) : null;
    if (sel && applyTextareaEdit(sel)) {
      event.preventDefault();
      return;
    }
  }
  if (!props.disabled && !completionOpen.value && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "e") {
    const element = textarea.value;
    const sel = element ? computeToggleInlineCodeEdit(text.value, element.selectionStart ?? 0, element.selectionEnd ?? 0) : null;
    if (sel && applyTextareaEdit(sel)) {
      event.preventDefault();
      return;
    }
  }
  // Smart list/quote continuation: Shift+Enter continues or exits the
  // current prefix; Backspace at an empty prefix clears it in one step.
  // Plain Enter (submit) and Tab are left exactly as they were.
  if (event.key === "Enter" && event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
    const element = textarea.value;
    const edit = element
      ? computeTextareaListContinuation(text.value, element.selectionStart, element.selectionEnd)
      : null;
    if (edit && applyListEdit(edit)) {
      event.preventDefault();
      return;
    }
  }
  if (event.key === "Backspace" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
    const element = textarea.value;
    const edit = element
      ? computeTextareaListBackspace(text.value, element.selectionStart, element.selectionEnd)
      : null;
    if (edit && applyListEdit(edit)) {
      event.preventDefault();
      return;
    }
  }
  if (isSubmitKey(event)) {
    event.preventDefault();
    submit();
  }
}

/**
 * Apply a list continuation edit, preferring the native editing path so
 * the browser keeps it in the Ctrl/Cmd+Z undo stack. Falls back to a
 * direct model write (v-model sync, autogrow and draft persistence all
 * react to `text`) when the native command is unavailable or diverges.
 */
function applyListEdit(edit: TextareaListEdit): boolean {
  return applyTextareaEdit(edit);
}

/**
 * Apply a textarea edit, preferring the native editing path so the
 * browser keeps it in the Ctrl/Cmd+Z undo stack. Falls back to a direct
 * model write (v-model sync, autogrow and draft persistence all react to
 * `text`) when the native command is unavailable or diverges. Surround
 * edits carry an explicit selection to restore; caret edits collapse to
 * their caret.
 */
function applyTextareaEdit(edit: TextareaListEdit | {
  value: string;
  rangeStart: number;
  rangeEnd: number;
  insertText: string;
  caret?: number;
  selectionStart?: number;
  selectionEnd?: number;
}): boolean {
  const element = textarea.value;
  if (!element) return false;
  const from = "selectionStart" in edit && typeof edit.selectionStart === "number" ? edit.selectionStart : (edit.caret ?? edit.rangeStart);
  const to = "selectionEnd" in edit && typeof edit.selectionEnd === "number" ? edit.selectionEnd : (edit.caret ?? edit.rangeStart);
  element.setSelectionRange(edit.rangeStart, edit.rangeEnd);
  try {
    const applied = document.execCommand?.("insertText", false, edit.insertText);
    if (applied && element.value === edit.value) {
      text.value = edit.value;
      element.setSelectionRange(from, to);
      return true;
    }
  } catch {
    // Fall through to the direct write below.
  }
  // Fallback: execCommand was unavailable or left the DOM diverged (a
  // partial write). Restore DOM, caret and model synchronously so all
  // three agree before Vue's v-model patch runs.
  element.value = edit.value;
  element.setSelectionRange(from, to);
  text.value = edit.value;
  void nextTick(() => {
    const el = textarea.value;
    // Only re-assert the caret when the user has not moved on: still
    // focused on this textarea and the value is exactly the edit's.
    if (el && document.activeElement === el && el.value === edit.value) {
      el.setSelectionRange(from, to);
    }
    applyHeight();
  });
  return true;
}

function onTextInput(): void {
  scheduleCompletion();
}

function onCaretMove(): void {
  if (composing.value) return;
  scheduleCompletion();
}

const DRAFT_PREFIX = "xacpx.thread.draft:";

function draftStorageKey(): string | undefined {
  if (!namespace.value || !props.draftKey) return undefined;
  return `${DRAFT_PREFIX}${encodeURIComponent(namespace.value)}.${props.draftKey}`;
}

function pastedStorageKey(): string | undefined {
  if (!namespace.value || !props.draftKey) return undefined;
  return `${PASTED_DRAFT_PREFIX}${encodeURIComponent(namespace.value)}.${props.draftKey}`;
}

function readDraft(): string {
  const key = draftStorageKey();
  if (!key) return "";
  try { return normalizeComposerNewlines(localStorage.getItem(key) ?? ""); } catch { return ""; }
}

function readPastedDraft(): PastedTextSnippet[] {
  const key = pastedStorageKey();
  if (!key) return [];
  try { return parsePastedDraft(localStorage.getItem(key)); } catch { return []; }
}

watch(text, (value) => {
  if (!applyingHistory) resetHistoryTraversal();
  scheduleCompletion();
  void nextTick(applyHeight);
  if (editingQueueItem.value) return;
  const key = draftStorageKey();
  if (!key) return;
  try {
    if (value.length > 0) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    // Private-mode/quota failures must never block typing or sending.
  }
});

watch(pastedSnippets, (list) => {
  if (editingQueueItem.value) return;
  const key = pastedStorageKey();
  if (!key) return;
  try {
    const serialized = serializePastedDraft(list);
    if (serialized) localStorage.setItem(key, serialized);
    else localStorage.removeItem(key);
  } catch {
    // Private-mode/quota failures must never block pasting or sending.
  }
});

watch(attachmentsAvailable, (available) => {
  if (!available) clearAttachments();
});

// DEV-022 F1 (UX-020 section 3.7 / UX-023 A10): when the files domain is
// disabled elsewhere, the attach button unmounts with focus on it and the
// browser drops focus to <body>. Capture that in this pre-flush watch (the
// button is still mounted), then after the DOM settles rescue focus to the
// text field, the nearest surviving control in this composer, only when
// focus truly fell to <body>. Focus held anywhere else is never stolen,
// and reopening the domain never moves focus either.
let attachButtonHeldFocus = false;
watch(canAttach, async (attachable) => {
  if (attachable) return;
  const active = document.activeElement;
  attachButtonHeldFocus = !!surface.value && !!active && active !== document.body
    && surface.value.contains(active)
    && (active as Element).getAttribute("data-test") === "thread-composer-attach";
  if (!attachButtonHeldFocus) return;
  await nextTick();
  attachButtonHeldFocus = false;
  const settled = document.activeElement;
  if (!settled || settled === document.body) textarea.value?.focus();
});

watch(attachmentsPluginEnabled, (enabled) => {
  if (enabled) attachmentUnavailableTargets.value = [];
});

watch(attachmentIdentity, () => {
  attachmentEpoch += 1;
  attachmentError.value = null;
  viewerOpen.value = false;
  clearAttachments();
}, { flush: "sync" });

/** `turns.send` accepts at most 32 mentions; a longer list would be refused by
 *  the protocol after the draft was already cleared. */
const MAX_MENTIONS = 32;

/** Handles this composer may mention without the adapter promoting mentions:
 *  the Thread's own members plus every offered peer. Any other `@` text in a
 *  pasted document (`@scope/pkg`, log tags) is ordinary text, not a mention. */
function knownMentionHandles(): Set<string> {
  const known = new Set<string>();
  const add = (value: unknown): void => {
    if (typeof value !== "string") return;
    const trimmed = value.trim().toLowerCase();
    if (trimmed) known.add(trimmed);
  };
  for (const member of props.members ?? []) {
    add(member.name);
    add(member.profileId);
    add(member.id);
  }
  for (const peer of completionPeers.value) {
    add(peer.title);
    add(peer.handle);
    add(peer.profileId);
    add(peer.id);
    add(completionPeerHandle(peer));
  }
  return known;
}

/** Mentions the router can read: any `@` run without a space, capped at the
 *  protocol limit. The server owns real membership validation. */
function mentionsFromText(value: string): ThreadMentionDraft[] | undefined {
  // Group and Topic mention whatever the reader types; every other kind mentions
  // only the members and peers it actually offers, so pasted text cannot turn
  // into a payload of meaningless handles.
  const known = props.adapter.composer.showMentions ? null : knownMentionHandles();
  if (known && known.size === 0) return undefined;
  const mentions: ThreadMentionDraft[] = [];
  for (const match of value.matchAll(/@([^\s@]+)/g)) {
    if (mentions.length >= MAX_MENTIONS) break;
    const start = match.index;
    if (start === undefined) continue;
    const handle = match[1]!;
    if (known && !known.has(handle.toLowerCase())) continue;
    mentions.push({ range: [start, start + match[0].length], handle });
  }
  return mentions.length ? mentions : undefined;
}

function startEditQueued(payload: { queueItemId: string; turnId: string; text: string; hasAttachments?: boolean }): void {
  if (props.disabled || editingSaving.value) return;
  if (editingQueueItem.value?.queueItemId === payload.queueItemId) {
    void nextTick(() => {
      textarea.value?.focus();
    });
    return;
  }
  if (!editingQueueItem.value) {
    stashedDraftBeforeEdit.value = {
      text: text.value,
      pasted: [...pastedSnippets.value],
    };
  }
  queueError.value = null;
  completion.value = null;
  completionDismissed.value = true;
  editingQueueItem.value = {
    queueItemId: payload.queueItemId,
    turnId: payload.turnId,
    originalText: payload.text,
    requestId: randomUuid(),
    hasAttachments: payload.hasAttachments === true,
  };
  applyingHistory = true;
  text.value = normalizeComposerNewlines(payload.text);
  pastedSnippets.value = [];
  void nextTick(() => {
    applyingHistory = false;
    applyHeight();
    textarea.value?.focus();
    const end = text.value.length;
    textarea.value?.setSelectionRange(end, end);
  });
}

function cancelEditQueued(options: { restoreDraft?: boolean } = {}): void {
  const restoreDraft = options.restoreDraft ?? true;
  editingQueueItem.value = null;
  queueError.value = null;
  const stashed = stashedDraftBeforeEdit.value;
  stashedDraftBeforeEdit.value = null;
  if (restoreDraft) {
    applyingHistory = true;
    text.value = normalizeComposerNewlines(stashed?.text ?? "");
    pastedSnippets.value = stashed?.pasted ?? [];
    void nextTick(() => {
      applyingHistory = false;
      applyHeight();
      textarea.value?.focus();
    });
  }
}

async function saveEditQueued(): Promise<void> {
  const active = editingQueueItem.value;
  const store = props.store;
  const scope = props.scope;
  if (!active || !store || !scope || editingSaving.value) return;
  const nextText = composeTextWithPastedSnippets(text.value, pastedSnippets.value);
  if (!nextText.trim()) return;
  if (nextText.trim() === "/compact" && !active.hasAttachments) {
    // Exact attachment-less `/compact` is the native compaction action, never
    // a queued user message. Keep the original queue item and draft in place.
    queueError.value = t("queueEditCompactNotQueueable");
    return;
  }
  if (nextText === active.originalText) {
    cancelEditQueued({ restoreDraft: true });
    return;
  }
  const requestId = active.lastAttemptText === nextText ? active.requestId : randomUuid();
  active.requestId = requestId;
  active.lastAttemptText = nextText;
  editingSaving.value = true;
  queueError.value = null;
  try {
    await store.editQueue(scope, active.queueItemId, nextText, requestId);
    editingSaving.value = false;
    cancelEditQueued({ restoreDraft: true });
  } catch (error) {
    editingSaving.value = false;
    // Fail closed: exit edit mode, keep the user's edited draft intact in the
    // composer, report the server error, and NEVER silently re-send as a new turn.
    editingQueueItem.value = null;
    stashedDraftBeforeEdit.value = null;
    queueError.value = error instanceof Error && error.message ? error.message : t("queueEditFailed");
    void nextTick(() => {
      applyHeight();
      textarea.value?.focus();
    });
  }
}

watch(() => props.queue, (items) => {
  const active = editingQueueItem.value;
  if (!active || editingSaving.value) return;
  const stillQueued = (items ?? []).some((item) => item.id === active.queueItemId && item.state === "queued");
  if (!stillQueued) {
    editingQueueItem.value = null;
    stashedDraftBeforeEdit.value = null;
    queueError.value = t("queueEditStarted");
  }
}, { deep: true });

function cancelQueued(queueItemId: string): void {
  const store = props.store;
  const scope = props.scope;
  if (!store || !scope) return;
  if (editingQueueItem.value?.queueItemId === queueItemId) {
    cancelEditQueued({ restoreDraft: true });
  }
  queueError.value = null;
  void store.cancelQueue(scope, queueItemId).catch((error) => {
    queueError.value = error instanceof Error ? error.message : t("queueCancelFailed");
  });
}

const movingQueueItem = ref("");
function moveQueued(payload: { queueItemId: string; targetIndex: number }): void {
  const store = props.store;
  const scope = props.scope;
  if (!store || !scope || movingQueueItem.value) return;
  movingQueueItem.value = payload.queueItemId;
  queueError.value = null;
  void store.moveQueuedMessage(scope, payload.queueItemId, payload.targetIndex)
    .catch((error) => {
      queueError.value = error instanceof Error ? error.message : t("queueMoveFailed");
    })
    .finally(() => {
      if (movingQueueItem.value === payload.queueItemId) movingQueueItem.value = "";
    });
}

const mergingQueueItems = ref<string[]>([]);
function mergeQueued(queueItemIds: string[]): void {
  const store = props.store;
  const scope = props.scope;
  if (!store || !scope || mergingQueueItems.value.length > 0) return;
  mergingQueueItems.value = [...queueItemIds];
  queueError.value = null;
  void store.mergeQueuedMessages(scope, queueItemIds)
    .catch((error) => {
      queueError.value = error instanceof Error ? error.message : t("queueMergeFailed");
    })
    .finally(() => {
      mergingQueueItems.value = [];
    });
}

const queueClearRaces = new Set(["not-found", "conflict"]);
async function clearQueuedItems(queueItemIds: string[]): Promise<void> {
  const store = props.store;
  const scopeAtClear = props.scope ? { ...props.scope } : null;
  if (!store || !scopeAtClear || queueClearToken || queueItemIds.length === 0) return;
  const token = Symbol("queue-clear");
  queueClearToken = token;
  queueClearing.value = true;
  queueError.value = null;
  let firstError: unknown = null;
  try {
    for (const queueItemId of queueItemIds) {
      try {
        await store.cancelQueue(scopeAtClear, queueItemId);
      } catch (error) {
        // The item may have been claimed or cancelled elsewhere between
        // render and click; keep clearing the rest regardless.
        if (error instanceof ThreadRpcError && queueClearRaces.has(error.code)) continue;
        if (firstError === null) firstError = error;
      }
    }
  } finally {
    if (queueClearToken === token) {
      queueClearToken = null;
      queueClearing.value = false;
    }
  }
  const stillCurrent = props.scope?.instanceId === scopeAtClear.instanceId
    && props.scope?.threadId === scopeAtClear.threadId;
  if (firstError !== null && stillCurrent) {
    queueError.value = firstError instanceof Error ? firstError.message : t("queueCancelFailed");
  }
  void store.loadQueue(scopeAtClear).catch(() => undefined);
}

const pausingQueue = ref(false);
function toggleQueuePause(paused: boolean): void {
  const store = props.store;
  const scope = props.scope;
  if (!store || !scope || pausingQueue.value) return;
  pausingQueue.value = true;
  queueError.value = null;
  void store.setQueuePaused(scope, paused)
    .catch((error) => {
      queueError.value = error instanceof Error ? error.message : t("queuePauseFailed");
    })
    .finally(() => {
      pausingQueue.value = false;
    });
}

function insertAtCaret(value: string): void {
  const element = textarea.value;
  const start = element?.selectionStart ?? text.value.length;
  const end = element?.selectionEnd ?? start;
  // The textarea has already normalized the clipboard to `\n`; the model must
  // agree or every later caret offset lands one character per line too far.
  const insertion = normalizeComposerNewlines(value);
  text.value = normalizeComposerNewlines(text.value.slice(0, start) + insertion + text.value.slice(end));
  void nextTick(() => {
    applyHeight();
    const caret = start + insertion.length;
    textarea.value?.focus();
    textarea.value?.setSelectionRange(caret, caret);
  });
}

const composerActions = {
  setText: (value: string) => {
    text.value = normalizeComposerNewlines(value);
    void nextTick(() => { applyHeight(); textarea.value?.focus(); });
  },
  insertText: insertAtCaret,
  focus: () => textarea.value?.focus(),
  send: submit,
  toggleExpanded: () => { applyHeight(); },
  openAttachments: () => {
    if (sentAttachments.value.length) viewerOpen.value = true;
  },
  cancelQueued,
};

const composerContext = computed(() => ({
  scope: props.scope,
  thread: props.thread,
  draftKey: props.draftKey,
  disabled: props.disabled ?? false,
  streaming: props.streaming ?? false,
  takeoverPaused: props.takeoverPaused === true,
  actions: composerActions,
}));

const composerOverrideContext = computed(() => ({
  ...composerContext.value,
  text: text.value,
  canSend: canSend.value,
  attachments: readyAttachments.value,
  usage: props.usage ?? null,
  usageSource: props.usageSource ?? "none",
  switchTarget: props.switchTarget ?? null,
  actions: {
    ...composerActions,
    stop: () => emit("stop"),
    stopAll: () => emit("stopAll"),
    commandsNeeded: () => emit("commandsNeeded"),
    openUsage: () => emit("openUsage"),
    switch: (target: ThreadSwitchTarget) => emit("switch", target),
  },
}));
const composerOverrideContextKey = computed(() => JSON.stringify({
  scope: props.scope,
  threadRevision: (props.thread as { revision?: number } | undefined)?.revision,
  draftKey: props.draftKey,
  disabled: props.disabled ?? false,
  streaming: props.streaming ?? false,
  takeoverPaused: props.takeoverPaused === true,
  text: text.value,
  canSend: canSend.value,
  attachments: readyAttachments.value.map((attachment) => attachment.id),
  queue: props.queue?.length ?? 0,
  usage: props.usage ? [
    props.usage.contextTokens,
    props.usage.contextWindow,
    props.usage.percent,
    props.usage.inputTokens,
    props.usage.outputTokens,
    props.usage.cachedReadTokens,
    props.usage.cachedWriteTokens,
    props.usage.thoughtTokens,
    props.usage.totalTokens,
    props.usage.cost?.amount,
    props.usage.cost?.currency,
    props.usage.turnId,
    props.usage.eventSeq,
    props.usage.at,
  ] : null,
  usageSource: props.usageSource ?? "none",
  switchTarget: props.switchTarget ? [
    props.switchTarget.agent,
    props.switchTarget.model,
    props.switchTarget.effort,
    props.switchTarget.executionInstanceId,
  ] : null,
}));

onMounted(() => {
  // Attachment gating follows the confirmed host mode; trigger its
  // resolution now so the computed below settles on the right route.
  void props.store?.ensureHostMode();
  applyHeight();
  document.addEventListener("pointerdown", onDocumentPointerDown, true);
  requestAnimationFrame(() => { animateHeight.value = true; });
  window.addEventListener("resize", onViewportResize);
  scheduleCompletion();
});

onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onDocumentPointerDown, true);
  window.removeEventListener("resize", onViewportResize);
  clearAttachments();
});
</script>

<template>
  <PluginSlot name="composer" replace :context="composerOverrideContext" :context-key="composerOverrideContextKey">
  <form
    class="thread-composer"
    data-test="thread-composer"
    :class="{ 'is-dragging': dragOver }"
    @submit.prevent="submit"
    @dragover="onDragOver"
    @dragleave="dragOver = false"
    @drop="onDrop"
  >
    <div class="thread-composer-inner">
      <PluginSlot name="composer.above" :context="composerContext" />
      <QueueStrip
        v-if="queue?.length || queuePaused"
        :items="queue ?? []"
        :paused="queuePaused ?? false"
        :allow-pause="Boolean(store && scope)"
        :pause-pending="pausingQueue"
        :events="events ?? []"
        :members="members"
        :locale="locale === 'zh' ? 'zh' : 'en'"
        :editing-id="editingQueueItem?.queueItemId ?? null"
        :allow-edit="Boolean(store && scope)"
        :allow-move="Boolean(store && scope)"
        :allow-merge="Boolean(store && scope)"
        :clear-pending="queueClearing"
        @edit="startEditQueued"
        @cancel="cancelQueued"
        @move="moveQueued"
        @merge="mergeQueued"
        @clear-all="clearQueuedItems"
        @toggle-pause="toggleQueuePause"
      />
      <p v-if="queueError" class="thread-composer-error" role="alert" data-test="composer-queue-error">
        {{ queueError }}
      </p>
      <p v-if="attachmentError" class="thread-composer-error" role="alert" data-test="composer-attachment-error">
        {{ attachmentError }}
      </p>
      <p v-else-if="attachmentsUnavailable" class="thread-composer-note" data-test="composer-attachments-unavailable">
        {{ t('attachmentsUnavailable') }}
      </p>

      <div
        v-if="ghostMobileVisible"
        class="thread-composer-ghost-bar"
        data-test="composer-ghost-bar"
        @touchstart="onGhostBarTouchStart"
        @touchend="onGhostBarTouchEnd"
      >
        <button
          type="button"
          class="thread-composer-ghost-bar-main"
          data-test="composer-ghost-bar-accept"
          :aria-label="ghostTabLabel"
          @click="acceptGhostIntoDraft"
        >
          <span class="thread-composer-ghost-bar-text" aria-hidden="true">{{ ghostVisibleText }}</span>
        </button>
        <button
          type="button"
          class="thread-composer-ghost-bar-close"
          data-test="composer-ghost-bar-close"
          :aria-label="t('ghostDismiss')"
          @click="dismissGhost"
        >
          <X :size="18" aria-hidden="true" />
        </button>
      </div>
      <div
        ref="surface"
        data-test="composer-surface"
        class="thread-composer-surface border border-hairline bg-raised transition-[border-radius,box-shadow,border-color] duration-200 ease-[cubic-bezier(0.32,0.72,0,1)] focus-within:bg-raised dark:bg-raised dark:focus-within:bg-raised motion-reduce:transition-none"
        @pointerdown="onSurfacePointerDown"
        @focusin="onFocus"
        @focusout="onSurfaceFocusOut"
        :class="[
          surfaceExpanded ? 'rounded-2xl' : 'rounded-3xl',
          mobileResting ? 'is-mobile-resting' : '',
          canAttach ? 'has-attach' : '',
          disabled ? 'cursor-not-allowed opacity-60' : '',
          dragOver ? 'is-drop-target' : '',
          editingQueueItem ? 'is-editing-queue' : '',
        ]"
        :aria-disabled="disabled ? 'true' : undefined"
      >
        <div
          v-if="editingQueueItem"
          class="thread-composer-edit-banner"
          data-test="composer-queue-edit-banner"
        >
          <span class="thread-composer-edit-label">
            <Pencil :size="13" aria-hidden="true" />
            <span>{{ t('queueEditBanner') }}</span>
          </span>
          <button
            type="button"
            class="thread-composer-edit-cancel"
            data-test="composer-queue-edit-cancel"
            :disabled="editingSaving"
            @click="cancelEditQueued()"
          >
            {{ t('queueEditCancel') }}
          </button>
        </div>
        <CompletionMenu
          :open="completionOpen"
          :items="completion?.items ?? []"
          :active-index="activeCompletion"
          :loading="completionLoading"
          :title="t('commands')"
          option-id-prefix="thread-composer-completion"
          test-id="thread-completion-menu"
          @select="chooseCompletion"
          @hover="activeCompletion = $event"
        />
        <div v-if="attachments.length || pastedSnippets.length" class="thread-composer-attachment-shelf">
          <ComposerAttachments
            v-if="attachments.length"
            :attachments="attachments"
            :disabled="disabled"
            :labels="{ remove: t('removeAttachment'), uploading: t('attachmentUploading') }"
            @remove="removeAttachment"
          />
          <ComposerPastedSnippets
            v-if="pastedSnippets.length"
            :snippets="pastedSnippets"
            :disabled="disabled"
            :locale="typeof locale === 'string' ? locale : undefined"
            @inline="inlinePastedSnippet"
            @remove="removePastedSnippet"
          />
        </div>

        <div class="thread-composer-ghost-wrap" :class="{ 'has-ghost': ghostDesktopVisible }">
          <div
            v-if="ghostDesktopVisible"
            class="thread-composer-ghost"
            aria-hidden="true"
            data-test="composer-ghost"
          >
            <span class="thread-composer-ghost-text">{{ ghostVisibleText }}</span>
          </div>
        <textarea
          ref="textarea"
          v-model="text"
          rows="1"
          class="thread-composer-text"
          data-test="thread-composer-text"
          data-ring="container"
          :class="{ 'is-animating': animateHeight }"
          :placeholder="ghostDesktopVisible ? '' : placeholder"
          :disabled="disabled"
          :data-autogrow-cap="textareaAtCap ? 'true' : undefined"
          :aria-expanded="completionOpen"
          :aria-controls="completionOpen ? 'thread-completion-menu' : undefined"
          aria-haspopup="listbox"
          :aria-activedescendant="completionOpen ? `thread-composer-completion-${activeCompletion}` : undefined"
          role="combobox"
          aria-autocomplete="list"
          @input="onTextInput"
          @click="onCaretMove"
          @keyup="onCaretMove"
          @keydown="onKeydown"
          @compositionstart="onCompositionStart"
          @compositionend="onCompositionEnd"
          @paste="onPaste"
          @focus="onFocus"
          @blur="onBlur"
        />
          <button
            v-if="ghostDesktopVisible"
            type="button"
            class="thread-composer-ghost-tab"
            data-test="composer-ghost-tab"
            :aria-label="ghostTabLabel"
            @mousedown.prevent
            @click="acceptGhostIntoDraft"
          >Tab</button>
        </div>

        <div
          class="thread-composer-actions"
          :class="[surfaceExpanded ? 'is-expanded' : 'is-collapsed', controls ? 'has-controls' : '']"
        >
          <div class="thread-composer-leading-tools">
            <button
              v-if="canAttach"
              type="button"
              class="thread-composer-icon-button thread-composer-attach"
              data-test="thread-composer-attach"
              :aria-label="t('attachFiles')"
              :title="t('attachFiles')"
              :disabled="disabled || uploading"
              :class="{ 'is-uploading': uploading }"
              @pointerdown="onAttachPointerDown"
              @click="fileInput?.click()"
            >
              <LoaderCircle v-if="uploading" :size="16" class="thread-composer-attach-spinner" data-test="thread-composer-attach-spinner" aria-hidden="true" />
              <span class="thread-composer-attach-icon" :class="{ 'is-hidden': uploading }">
                <Plus :size="16" class="thread-composer-attach-desktop" />
                <Plus :size="18" class="thread-composer-attach-mobile" />
              </span>
            </button>
            <input
              ref="fileInput"
              type="file"
              accept="image/*,audio/*"
              multiple
              class="thread-composer-file-input"
              data-test="thread-composer-file-input"
              @change="chooseFiles"
            />
            <slot name="leading" />
            <button
              v-if="sentAttachments.length"
              type="button"
              class="thread-composer-icon-button"
              data-test="thread-composer-attachments"
              :aria-label="t('attachmentsInThread')"
              :title="t('attachmentsInThread')"
              @click="viewerOpen = true"
            >
              <Images :size="16" />
              <span class="thread-composer-count">{{ sentAttachments.length }}</span>
            </button>
          </div>
          <div class="thread-composer-middle">
            <div class="thread-composer-controls">
              <slot name="controls" />
            </div>
            <div class="thread-composer-plugin-tools">
              <PluginSlot name="composer.toolbar" :context="composerContext" />
            </div>
            <span class="thread-composer-spacer" />
            <div class="thread-composer-plugin-actions">
              <PluginSlot name="composer.actions" :context="composerContext" />
            </div>
          </div>
          <div class="thread-composer-trailing-tools">
            <LoaderCircle v-if="uploading" :size="15" class="thread-composer-spinner" aria-hidden="true" />
            <button
              v-if="streaming && adapter.capabilities.stopAll"
              type="button"
              class="thread-composer-stop-all"
              data-test="thread-composer-stop-all"
              :aria-label="t('stopAll')"
              :title="t('stopAll')"
              @click="onStopAllClick"
            >
              <SquareX :size="14" :stroke-width="2" aria-hidden="true" />
            </button>
            <button
              v-if="streaming"
              type="button"
              class="thread-composer-stop"
              data-test="thread-composer-stop"
              data-working-glow="true"
              :aria-label="t('stop')"
              :title="t('stop')"
              @click="onStopClick"
            >
              <span class="thread-composer-stop-beam" aria-hidden="true">
                <span class="thread-composer-stop-beam-glow">
                  <span class="thread-composer-stop-beam-counter" />
                </span>
                <span class="thread-composer-stop-beam-rim">
                  <span class="thread-composer-stop-beam-counter" />
                  <span class="thread-composer-stop-beam-highlight" />
                </span>
                <span class="thread-composer-stop-beam-bloom" />
              </span>
              <Square class="thread-composer-stop-icon" :size="10" fill="currentColor" />
            </button>
            <button
              type="submit"
              class="thread-composer-send"
              data-test="thread-composer-send"
              :class="{ 'can-send': canSend, 'is-editing': Boolean(editingQueueItem) }"
              :disabled="!canSend"
              :aria-label="editingQueueItem ? t('queueEditSave') : takeoverPaused ? t('claudeTakeoverSendBlocked') : t('send')"
              :title="editingQueueItem ? t('queueEditSave') : takeoverPaused ? t('claudeTakeoverSendBlocked') : t('send')"
            >
              <span class="thread-composer-send-icon">
                <LoaderCircle v-if="editingSaving" :size="14" class="animate-spin motion-reduce:animate-none" />
                <Check v-else-if="editingQueueItem" :size="14" :stroke-width="2.5" />
                <ArrowUp v-else :size="14" :stroke-width="2.5" />
              </span>
            </button>
          </div>
        </div>
      </div>
      <div
        v-if="$slots.footer"
        class="thread-composer-footer"
        :class="{ 'is-mobile-resting': mobileResting }"
        data-test="composer-footer"
      >
        <slot name="footer" />
      </div>
      <PluginSlot name="composer.below" :context="composerContext" />
    </div>
    <AttachmentViewer
      v-if="scope && store"
      :key="attachmentIdentity"
      :open="viewerOpen"
      :attachments="sentAttachments"
      :scope="scope"
      :store="store"
      :locale="locale === 'zh' ? 'zh' : 'en'"
      @close="viewerOpen = false"
    />
  </form>
  </PluginSlot>
</template>


<style scoped>
.thread-composer {
  position: relative;
  display: block;
  padding: 0.5rem 1rem calc(0.75rem + env(safe-area-inset-bottom, 0px));
}
.thread-composer-inner {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.5rem;
  width: 100%;
  max-width: 48rem;
  min-width: 0;
  margin: 0 auto;
}
.thread-composer.is-dragging .thread-composer-surface,
.thread-composer-surface.is-drop-target {
  border-color: var(--focus);
  box-shadow: inset 0 0 0 1px var(--hairline-strong);
  background: var(--raised);
}
/* Desktop ink focus (B2): border turns to --focus with a 2px ink ring;
   the mobile pill below keeps its 30px resting shape untouched. */
@media (min-width: 1024px) {
  .thread-composer-surface { box-shadow: none; }
  .thread-composer-surface:focus-within {
    border-color: var(--border-focus);
    box-shadow: none;
  }
  .dark .thread-composer-surface:focus-within {
    border-color: var(--border-focus);
  }
}
.thread-composer-error,
.thread-composer-note {
  margin: 0;
  font-size: 0.75rem;
}
.thread-composer-error {
  color: var(--danger);
}
.thread-composer-note {
  color: var(--fg-muted);
}
.thread-composer-surface {
  position: relative;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  width: 100%;
  min-width: 0;
  max-width: 100%;
}
.thread-composer-surface.is-editing-queue {
  border-color: color-mix(in srgb, var(--focus) 45%, var(--hairline));
}
.thread-composer-edit-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  min-width: 0;
  padding: 0.375rem 0.75rem;
  border-bottom: 1px solid var(--hairline);
  border-radius: inherit;
  border-bottom-left-radius: 0;
  border-bottom-right-radius: 0;
  background: color-mix(in srgb, var(--accent-soft) 55%, transparent);
  color: var(--fg);
  font-size: 0.75rem;
}
.thread-composer-edit-label {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  min-width: 0;
  font-weight: 600;
}
.thread-composer-edit-label > span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.thread-composer-edit-cancel {
  flex: 0 0 auto;
  min-height: 1.75rem;
  padding: 0.125rem 0.5rem;
  border: 1px solid var(--border);
  border-radius: 0.375rem;
  background: var(--surface);
  color: var(--fg);
  font-size: 0.75rem;
  font-weight: 500;
  cursor: pointer;
}
.thread-composer-edit-cancel:hover:not(:disabled) {
  background: var(--fill-hover);
}
.thread-composer-edit-cancel:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 1px;
}
.thread-composer-edit-cancel:disabled {
  cursor: default;
  opacity: 0.55;
}
@media (max-width: 640px) {
  .thread-composer-edit-cancel {
    min-height: 2.25rem;
    padding: 0.25rem 0.625rem;
  }
}
.thread-composer-footer {
  display: flex;
  min-height: 1.375rem;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0 0.25rem;
  font-size: 0.75rem;
  line-height: 1.2;
  color: var(--fg-muted);
}
@media (min-width: 1024px) {
  .thread-composer-surface {
    min-height: 5.375rem;
    border-radius: 12px;
    border-color: rgb(var(--c-border));
  }
  .thread-composer-text {
    padding: 0.6875rem 0.875rem 0.375rem;
  }
  .thread-composer-actions {
    gap: 0.375rem;
    padding: 0.125rem 0.625rem 0.4375rem;
  }
  .thread-composer-leading-tools > *,
  .thread-composer-leading-tools :deep(> *) {
    order: 0;
  }
  .thread-composer-plugin-tools :deep(> *) {
    order: 1;
  }
  .thread-composer-spacer {
    order: 2;
  }
  .thread-composer-controls {
    order: 3;
  }
  .thread-composer-plugin-actions :deep(> *) {
    order: 4;
  }
  .thread-composer-trailing-tools > * {
    order: 5;
  }
  .thread-composer-icon-button,
  .thread-composer-stop-all,
  .thread-composer-stop,
  .thread-composer-send {
    width: 1.875rem;
    height: 1.875rem;
  }
}
.thread-composer-leading-tools,
.thread-composer-trailing-tools,
.thread-composer-plugin-tools {
  display: contents;
}
.thread-composer-attach-mobile {
  display: none;
}
.thread-composer-attachment-shelf {
  padding: 0.5rem 0.625rem 0;
}
.thread-composer-text {
  display: block;
  width: 100%;
  resize: none;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--fg);
  cursor: text;
  caret-color: var(--fg);
  padding: 0.625rem 0.875rem 0.25rem;
  font: inherit;
  font-size: 0.875rem;
  line-height: 1.45;
  overflow-y: hidden;
  max-height: min(38vh, 260px);
}
.thread-composer-text:focus,
.thread-composer-text:focus-visible {
  outline: none;
  box-shadow: none;
}
.thread-composer-text.is-animating {
  transition: height var(--dur-base, 180ms) var(--ease-sheet, cubic-bezier(0.32, 0.72, 0, 1));
}
.thread-composer-text:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
.thread-composer-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.25rem;
  min-width: 0;
  max-width: 100%;
  max-height: 10rem;
  padding: 0.125rem 0.5rem 0.5rem;
  opacity: 1;
  visibility: visible;
  transition: max-height var(--dur-base, 180ms) var(--ease-sheet, cubic-bezier(0.32, 0.72, 0, 1)), opacity var(--dur-base, 180ms) var(--ease-sheet, cubic-bezier(0.32, 0.72, 0, 1)), padding var(--dur-base, 180ms) var(--ease-sheet, cubic-bezier(0.32, 0.72, 0, 1)), visibility var(--dur-base, 180ms) var(--ease-sheet, cubic-bezier(0.32, 0.72, 0, 1));
}
.thread-composer-actions.is-collapsed {
  max-height: 0;
  padding-top: 0;
  padding-bottom: 0;
  overflow: hidden;
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
}
.thread-composer-actions.is-collapsed.has-controls {
  max-height: 12rem;
  overflow: visible;
  opacity: 1;
  visibility: visible;
  pointer-events: auto;
}
.thread-composer-controls {
  display: flex;
  min-width: 0;
  flex: 0 1 auto;
  align-items: center;
  gap: 0.125rem;
}
.thread-composer-spacer {
  flex: 1 1 auto;
}
.thread-composer-plugin-actions {
  display: contents;
}
.thread-composer-middle {
  display: contents;
}
.thread-composer-icon-button {
  position: relative;
  display: inline-grid;
  place-items: center;
  width: 1.75rem;
  height: 1.75rem;
  flex: none;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
  transition: background-color var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), color var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), transform var(--dur-micro, 100ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.thread-composer-icon-button:hover {
  background: var(--fill-hover);
  color: var(--fg);
}
.thread-composer-icon-button:active:not(:disabled) {
  transform: scale(0.94);
}
.thread-composer-attach-icon {
  display: grid;
  place-items: center;
  transition: opacity var(--dur-micro, 100ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), transform var(--dur-micro, 100ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.thread-composer-attach-icon.is-hidden {
  opacity: 0;
  transform: scale(0.8);
}
.thread-composer-icon-button:disabled {
  opacity: 0.45;
  cursor: default;
}
.thread-composer-count {
  position: absolute;
  top: -0.0625rem;
  right: -0.0625rem;
  min-width: 0.875rem;
  height: 0.875rem;
  border-radius: 999px;
  background: var(--accent);
  color: var(--on-accent);
  padding: 0 0.1875rem;
  font-size: 0.5625rem;
  font-weight: 800;
  line-height: 0.875rem;
  text-align: center;
}
.thread-composer-file-input {
  display: none;
}
.thread-composer-spinner {
  flex: none;
  color: var(--fg-muted);
  animation: composer-spin 900ms linear infinite;
}
.thread-composer-attach-spinner {
  display: none;
  flex: none;
  animation: composer-spin 900ms linear infinite;
}
.thread-composer-stop-all {
  display: inline-grid;
  place-items: center;
  width: 1.75rem;
  height: 1.75rem;
  flex: none;
  border: 1px solid color-mix(in srgb, var(--danger) 24%, transparent);
  border-radius: 999px;
  background: color-mix(in srgb, var(--danger) 8%, transparent);
  color: var(--danger);
  padding: 0;
  cursor: pointer;
  transition: background-color var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), border-color var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), transform var(--dur-micro, 100ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.thread-composer-stop-all:active:not(:disabled) {
  transform: scale(0.97);
}
.thread-composer-stop-all:hover {
  border-color: color-mix(in srgb, var(--danger) 38%, transparent);
  background: color-mix(in srgb, var(--danger) 15%, transparent);
}
.thread-composer-stop,
.thread-composer-send {
  display: grid;
  place-items: center;
  width: 1.75rem;
  height: 1.75rem;
  flex: none;
  border: 0;
  border-radius: 999px;
  padding: 0;
  cursor: pointer;
  transition:
    background-color var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)),
    color var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)),
    opacity var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)),
    transform var(--dur-micro, 100ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.thread-composer-stop {
  position: relative;
  isolation: isolate;
  overflow: hidden;
  background: var(--fg);
  color: var(--surface);
}
.thread-composer-stop:hover {
  background: color-mix(in srgb, var(--fg) 88%, var(--surface));
}
.thread-composer-send-icon {
  display: grid;
  place-items: center;
  transition: opacity var(--dur-micro, 100ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), transform var(--dur-micro, 100ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.thread-composer-send:not(.can-send) .thread-composer-send-icon {
  opacity: 0.55;
  transform: translateY(1px);
}
.thread-composer-stop-icon {
  position: relative;
  z-index: 1;
}
/* Registered working glow (Cindy composer.md / SendButton v5). It only exists on
   the streaming Stop button; every layer is clipped to the 30px circular target. */
.thread-composer-stop-beam {
  --beam-green: #32c850;
  --beam-teal: #1eb9aa;
  --beam-orange: #ff7828;
  --beam-violet: #6446ff;
  --beam-pink: #f032b4;
  --beam-purple: #b428f0;
  --beam-blue: #288cff;
  --beam-red: #ff3264;
  --beam-light: #ffffff;
  --beam-stroke: 0.46;
  --beam-inner: 0.24;
  --beam-bloom: 0.38;
  --beam-saturate: 1.2;
  --beam-highlight: conic-gradient(
    from 0deg,
    transparent 0% 54%,
    color-mix(in srgb, var(--beam-light) 10%, transparent) 57%,
    color-mix(in srgb, var(--beam-light) 30%, transparent) 60%,
    color-mix(in srgb, var(--beam-light) 60%, transparent) 63%,
    color-mix(in srgb, var(--beam-light) 75%, transparent) 66%,
    color-mix(in srgb, var(--beam-light) 60%, transparent) 69%,
    color-mix(in srgb, var(--beam-light) 30%, transparent) 72%,
    color-mix(in srgb, var(--beam-light) 10%, transparent) 75%,
    transparent 78% 100%
  );
  --beam-bloom-fill: conic-gradient(
    from 0deg,
    transparent 0% 58%,
    color-mix(in srgb, var(--beam-light) 3%, transparent) 62%,
    color-mix(in srgb, var(--beam-light) 8%, transparent) 65%,
    color-mix(in srgb, var(--beam-light) 20%, transparent) 67%,
    color-mix(in srgb, var(--beam-light) 45%, transparent) 69%,
    color-mix(in srgb, var(--beam-light) 85%, transparent) 70% 70.5%,
    color-mix(in srgb, var(--beam-light) 45%, transparent) 71.5%,
    color-mix(in srgb, var(--beam-light) 20%, transparent) 73%,
    color-mix(in srgb, var(--beam-light) 8%, transparent) 75%,
    color-mix(in srgb, var(--beam-light) 3%, transparent) 78%,
    transparent 82%
  );
  position: absolute;
  inset: 0;
  border-radius: 999px;
  overflow: hidden;
  pointer-events: none;
  opacity: 1;
}
:global(html.dark .thread-composer-stop-beam) {
  --beam-light: #000000;
  --beam-stroke: 0.12;
  --beam-inner: 0.3;
  --beam-bloom: 0.16;
  --beam-saturate: 1.8;
}
.thread-composer-stop-beam-glow,
.thread-composer-stop-beam-rim,
.thread-composer-stop-beam-bloom,
.thread-composer-stop-beam-counter,
.thread-composer-stop-beam-highlight {
  position: absolute;
  inset: 0;
  border-radius: inherit;
}
.thread-composer-stop-beam-glow {
  opacity: var(--beam-inner);
  filter: brightness(1.3) saturate(var(--beam-saturate));
  mask-image: conic-gradient(
    from 0deg,
    transparent 0% 22%,
    color-mix(in srgb, black 12%, transparent) 28%,
    color-mix(in srgb, black 40%, transparent) 36%,
    black 46% 82%,
    color-mix(in srgb, black 40%, transparent) 88%,
    color-mix(in srgb, black 12%, transparent) 94%,
    transparent 97% 100%
  );
}
.thread-composer-stop-beam-glow > .thread-composer-stop-beam-counter {
  background:
    radial-gradient(ellipse 9px 18px at 2% 68%, color-mix(in srgb, var(--beam-green) 50%, transparent), transparent),
    radial-gradient(ellipse 4px 8px at 2% 68%, color-mix(in srgb, var(--beam-teal) 45%, transparent), transparent),
    radial-gradient(ellipse 59px 9px at 72% -3%, color-mix(in srgb, var(--beam-orange) 35%, transparent), transparent),
    radial-gradient(ellipse 42px 7px at 74% 100%, color-mix(in srgb, var(--beam-violet) 35%, transparent), transparent),
    radial-gradient(ellipse 10px 17px at 100% 27%, color-mix(in srgb, var(--beam-pink) 30%, transparent), transparent),
    radial-gradient(ellipse 10px 18px at 100% 27%, color-mix(in srgb, var(--beam-purple) 40%, transparent), transparent),
    radial-gradient(ellipse 5px 10px at 100% 27%, color-mix(in srgb, var(--beam-blue) 30%, transparent), transparent),
    radial-gradient(ellipse 11px 12px at 100% 27%, color-mix(in srgb, var(--beam-red) 30%, transparent), transparent);
}
.thread-composer-stop-beam-rim {
  padding: 1px;
  opacity: var(--beam-stroke);
  filter: brightness(1.3) saturate(var(--beam-saturate));
  mask:
    conic-gradient(
      from 0deg,
      transparent 0% 30%,
      color-mix(in srgb, black 10%, transparent) 36%,
      color-mix(in srgb, black 35%, transparent) 44%,
      black 52% 80%,
      color-mix(in srgb, black 35%, transparent) 86%,
      color-mix(in srgb, black 10%, transparent) 92%,
      transparent 95% 100%
    ),
    linear-gradient(black 0 0) content-box,
    linear-gradient(black 0 0);
  mask-composite: intersect, exclude;
}
.thread-composer-stop-beam-rim > .thread-composer-stop-beam-counter {
  background:
    radial-gradient(ellipse 9px 18px at 2% 68%, var(--beam-green), transparent),
    radial-gradient(ellipse 4px 8px at 2% 68%, var(--beam-teal), transparent),
    radial-gradient(ellipse 59px 9px at 72% -3%, var(--beam-orange), transparent),
    radial-gradient(ellipse 42px 7px at 74% 100%, var(--beam-violet), transparent),
    radial-gradient(ellipse 10px 17px at 100% 27%, var(--beam-pink), transparent),
    radial-gradient(ellipse 10px 18px at 100% 27%, var(--beam-purple), transparent),
    radial-gradient(ellipse 5px 10px at 100% 27%, var(--beam-blue), transparent),
    radial-gradient(ellipse 11px 12px at 100% 27%, var(--beam-red), transparent);
}
.thread-composer-stop-beam-highlight {
  background: var(--beam-highlight);
}
.thread-composer-stop-beam-bloom {
  padding: 1px;
  background: var(--beam-bloom-fill);
  mask:
    linear-gradient(black 0 0) content-box,
    linear-gradient(black 0 0);
  mask-composite: exclude;
  filter: blur(8px) brightness(1.3) saturate(var(--beam-saturate));
  opacity: var(--beam-bloom);
}
@media (prefers-reduced-motion: no-preference) {
  .thread-composer-stop-beam {
    animation: thread-composer-stop-beam-in 240ms var(--ease) both;
  }
  .thread-composer-stop-beam-glow,
  .thread-composer-stop-beam-rim,
  .thread-composer-stop-beam-bloom {
    animation: thread-composer-stop-beam-spin 5s linear infinite;
    will-change: transform;
  }
  .thread-composer-stop-beam-counter {
    animation: thread-composer-stop-beam-counter 5s linear infinite;
    will-change: transform;
  }
}
@keyframes thread-composer-stop-beam-in {
  from {
    opacity: 0;
  }
}
@keyframes thread-composer-stop-beam-spin {
  to {
    transform: rotate(360deg);
  }
}
@keyframes thread-composer-stop-beam-counter {
  to {
    transform: rotate(-360deg);
  }
}
.thread-composer-send {
  opacity: 0.4;
  background: var(--surface-2);
  color: var(--fg-muted);
}
.thread-composer-send.can-send {
  opacity: 1;
  background: var(--accent);
  color: var(--on-accent);
}
.thread-composer-send.can-send:hover {
  background: var(--accent-hover);
}
.thread-composer-send:active:not(:disabled),
.thread-composer-stop:active {
  transform: scale(0.94);
}
.thread-composer-send:disabled {
  cursor: not-allowed;
}
.thread-composer-stop:focus-visible,
.thread-composer-send:focus-visible,
.thread-composer-stop-all:focus-visible,
.thread-composer-icon-button:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}
/* PRED-008 ghost suggestion layers. The desktop overlay mirrors the
   textarea's own font stack exactly (14px / 1.45 / same paddings) and
   rides the single --ghost-text token; the mobile bar is a flat 44px
   hairline strip above the cabin. Neither touches the mobile resting
   pill (30px / 54px / 16px guard) or the streaming stop beam. */
.thread-composer-ghost-wrap { position: relative; }
.thread-composer-ghost {
  position: absolute;
  inset: 0;
  padding: 0.625rem 0.875rem 0.25rem;
  font-size: 0.875rem;
  line-height: 1.45;
  color: var(--ghost-text);
  pointer-events: none;
  overflow: hidden;
}
.thread-composer-ghost-text {
  display: block;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.thread-composer-ghost-wrap.has-ghost .thread-composer-text { color: transparent; }
.thread-composer-ghost-wrap.has-ghost .thread-composer-text::placeholder { color: transparent; opacity: 0; }
.thread-composer-ghost-tab {
  position: absolute;
  top: 0.625rem;
  right: 0.875rem;
  height: 16px;
  min-width: 26px;
  padding: 0 4px;
  border-radius: 4px;
  border: 1px solid currentColor;
  background: transparent;
  color: var(--ghost-text);
  font-size: 10px;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
.thread-composer-ghost-tab:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
@media (min-width: 1024px) {
  .thread-composer-ghost { padding: 0.6875rem 0.875rem 0.375rem; }
  .thread-composer-ghost-tab { top: 0.6875rem; }
}
.thread-composer-ghost-bar {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-height: 44px;
  border: 1px solid var(--hairline);
  border-radius: 12px;
  background: var(--raised);
  padding: 0 0.25rem 0 0.875rem;
  box-shadow: none;
  touch-action: pan-y;
}
.thread-composer-ghost-bar-main {
  flex: 1;
  min-width: 0;
  min-height: 44px;
  display: flex;
  align-items: center;
  background: none;
  border: 0;
  padding: 0;
  cursor: pointer;
  text-align: left;
  font: inherit;
}
.thread-composer-ghost-bar-text {
  display: block;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 0.875rem;
  color: var(--ghost-text);
}
.thread-composer-ghost-bar-close {
  flex: none;
  width: 44px;
  height: 44px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: none;
  border: 0;
  color: var(--fg-muted);
  cursor: pointer;
}
.thread-composer-ghost-bar-main:focus-visible,
.thread-composer-ghost-bar-close:focus-visible { outline: 2px solid var(--focus); outline-offset: -2px; }
@media (pointer: coarse) {
  .thread-composer-ghost,
  .thread-composer-ghost-tab { display: none; }
}
@media (max-width: 1023px) {
  .thread-composer {
    padding: 0.375rem 0.75rem calc(0.5rem + env(safe-area-inset-bottom, 0px));
  }
  .thread-composer-inner {
    gap: 0.375rem;
  }
  .thread-composer-surface {
    border-radius: 30px;
  }
  .thread-composer-surface.rounded-2xl {
    border-radius: 1.25rem;
  }
  .thread-composer-surface.is-mobile-resting {
    min-height: 3.375rem;
    overflow: hidden;
  }
  .thread-composer-surface.is-mobile-resting .thread-composer-text {
    height: 3.25rem !important;
    min-height: 3.25rem;
    max-height: 3.25rem;
    padding: 0.875rem 3.25rem 0.875rem 1.25rem;
    font-size: 1rem;
    line-height: 1.5rem;
    white-space: nowrap;
    overflow: hidden;
  }
  .thread-composer-surface.is-mobile-resting.has-attach .thread-composer-text {
    padding-left: 3.25rem;
  }
  .thread-composer-surface.is-mobile-resting .thread-composer-actions,
  .thread-composer-surface.is-mobile-resting .thread-composer-actions.is-collapsed,
  .thread-composer-surface.is-mobile-resting .thread-composer-actions.is-collapsed.has-controls {
    position: absolute;
    inset: 0;
    display: flex;
    max-height: none;
    align-items: center;
    justify-content: space-between;
    overflow: visible;
    padding: 0 0.5rem;
    margin: 0;
    border: 0;
    opacity: 1;
    visibility: visible;
    pointer-events: none;
  }
  .thread-composer-surface.is-mobile-resting .thread-composer-attach,
  .thread-composer-surface.is-mobile-resting .thread-composer-send {
    width: 2.25rem;
    height: 2.25rem;
    pointer-events: auto;
  }
  .thread-composer-surface.is-mobile-resting .thread-composer-leading-tools,
  .thread-composer-surface.is-mobile-resting .thread-composer-trailing-tools {
    display: flex;
    align-items: center;
    gap: 0.125rem;
  }
  .thread-composer-surface.is-mobile-resting .thread-composer-leading-tools > :not([data-test="thread-composer-attach"]),
  .thread-composer-surface.is-mobile-resting .thread-composer-trailing-tools > :not([data-test="thread-composer-send"]) {
    display: none;
  }
  .thread-composer-surface.is-mobile-resting .thread-composer-middle,
  .thread-composer-surface.is-mobile-resting .thread-composer-controls,
  .thread-composer-surface.is-mobile-resting .thread-composer-spacer,
  .thread-composer-surface.is-mobile-resting .thread-composer-plugin-tools,
  .thread-composer-surface.is-mobile-resting .thread-composer-plugin-actions {
    display: none;
  }
  .thread-composer-surface.is-mobile-resting .thread-composer-attach-mobile {
    display: block;
  }
  .thread-composer-surface.is-mobile-resting .thread-composer-attach-desktop {
    display: none;
  }
  .thread-composer-attach-mobile {
    display: block;
  }
  .thread-composer-attach-spinner {
    display: block;
  }
  .thread-composer-spinner {
    display: none;
  }
  .thread-composer-attach.is-uploading .thread-composer-attach-mobile {
    display: none;
  }
  .thread-composer-attach-desktop {
    display: none;
  }
  .thread-composer-surface:not(.is-mobile-resting) .thread-composer-actions {
    flex-wrap: nowrap;
    gap: 0.125rem;
    max-height: 12rem;
    padding: 0.125rem 0.5rem 0.375rem;
  }
  .thread-composer-surface:not(.is-mobile-resting) .thread-composer-actions.is-expanded {
    border-top: 1px solid var(--hairline);
    margin-top: 0.25rem;
    padding-top: 0.5rem;
  }
  .thread-composer-surface:not(.is-mobile-resting) .thread-composer-actions.is-collapsed.has-controls {
    padding: 0.125rem 0.5rem 0.375rem;
  }
  .thread-composer-leading-tools,
  .thread-composer-trailing-tools {
    display: flex;
    flex: none;
    align-items: center;
    gap: 0.125rem;
    min-width: 0;
    max-width: 100%;
  }
  .thread-composer-trailing-tools {
    margin-left: 0;
  }
  .thread-composer-spacer {
    display: none;
  }
  .thread-composer-middle {
    display: flex;
    flex: 1 1 0;
    align-items: center;
    gap: 0.125rem;
    min-width: 0;
    overflow-x: auto;
    overflow-y: hidden;
    scrollbar-width: none;
    overscroll-behavior-x: contain;
  }
  .thread-composer-middle::-webkit-scrollbar {
    display: none;
  }
  .thread-composer-middle > * {
    flex: 0 0 auto;
  }
  .thread-composer-controls,
  .thread-composer-plugin-tools,
  .thread-composer-plugin-actions {
    display: flex;
    flex: 0 0 auto;
    align-items: center;
    gap: 0.125rem;
    min-width: 0;
    max-width: none;
    overflow: visible;
  }
  :deep(.thread-composer-plugin-tools .xacpx-plugin-mount),
  :deep(.thread-composer-plugin-actions .xacpx-plugin-mount) {
    display: flex;
    flex: none;
    min-width: 0;
    align-items: center;
  }
  :deep(.thread-composer-plugin-tools .xacpx-plugin-mount > *),
  :deep(.thread-composer-plugin-actions .xacpx-plugin-mount > *) {
    flex: none;
    max-width: 100%;
  }
  :deep(.thread-composer-plugin-tools button),
  :deep(.thread-composer-plugin-actions button) {
    flex: none;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .thread-composer-text {
    padding: 0.625rem 0.875rem 0.5rem;
    font-size: 1rem;
    max-height: min(34vh, 180px);
  }
  .thread-composer-icon-button,
  .thread-composer-stop,
  .thread-composer-send {
    width: 2rem;
    height: 2rem;
  }
  .thread-composer-stop-all {
    width: 2rem;
    height: 2rem;
  }
  :deep(.thread-composer-controls > *) {
    flex: none;
  }
  .thread-composer-footer.is-mobile-resting {
    display: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .thread-composer-surface,
  .thread-composer-actions,
  .thread-composer-text,
  .thread-composer-text.is-animating,
  .thread-composer-icon-button,
  .thread-composer-stop-all,
  .thread-composer-stop,
  .thread-composer-send {
    transition: none;
  }
  .thread-composer-stop-beam,
  .thread-composer-stop-beam-glow,
  .thread-composer-stop-beam-rim,
  .thread-composer-stop-beam-bloom,
  .thread-composer-stop-beam-counter {
    animation: none;
    will-change: auto;
  }
  .thread-composer-spinner { animation: none; }
  .thread-composer-attach-spinner { animation: none; }
  .thread-composer-icon-button:active:not(:disabled),
  .thread-composer-stop-all:active:not(:disabled) {
    transform: none;
  }
  .thread-composer-attach-icon,
  .thread-composer-send-icon {
    transition: none;
  }
}
@keyframes composer-spin {
  to { transform: rotate(360deg); }
}
</style>
