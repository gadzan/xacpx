import { defineStore } from "pinia";
import { ref } from "vue";
import {
  RELAY_CAPABILITIES,
  errorCapability,
  isErrorPayload,
  parseAgentCapabilityState,
  parseConversationRouterState,
  parseJevSettings,
  parseJevTestResult,
  parseRouterAvailability,
  ROUTER_CONFIG_PATH,
  type RouterAvailability,
  unsupportedCapability,
  type AgentCapabilityState,
  type AgentCatalogEntryDto,
  type AgentDto,
  type ConversationRouterConfigState,
  type ConversationRouterState,
  type ConversationRouterUpdatePayload,
  type FilesSettingsDto,
  type JevSettingsDto,
  type JevTestResult,
  type JevUpdatePayload,
  type TerminalSettingsDto,
  type NativeSessionDto,
  type PublishedAgentEndpointDto,
  type SessionDto,
  type SwitchIntentDto,
  type SwitchTargetDto,
  type WebAgentDirectoryEndpointDto,
  type WebServerEvent,
  type WorkspaceDto,
} from "@ganglion/xacpx-relay-protocol";
import { api, ApiError } from "../api/client";
import { useChatStore } from "./chat";
import { useAuthStore } from "./auth";
import { useRuntimeStore } from "./runtime";
import { dropSession as dropSessionViewSnapshots } from "../lib/view-snapshot-cache";
import { loadGroupMode, saveGroupMode, type SidebarGroupMode } from "../lib/sidebar-group-mode";
import { randomUuid } from "../lib/random-id";
import { mergeEffectiveTarget, normalizeExecutionInstanceId } from "../lib/execution-target";

// An instance-side RPC error comes back as a 200 with an `{error:{code,message}}`
// payload (the gateway resolves, it does not reject), so api.rpc won't throw.
// Surface it as a real rejection so callers (the create-session dialog) can show it.
function unwrap<T>(result: T | { error: { code: string; message: string } }): T {
  if (isErrorPayload(result)) {
    // `unknown-type` means the connector's relay channel doesn't implement this RPC —
    // i.e. it runs an older xacpx core than the features this dashboard expects. Turn
    // the raw "unsupported rpc type: …" into an actionable upgrade hint.
    if (result.error.code === "unknown-type") {
      throw Object.assign(
        new Error("This feature needs a newer connector — rebuild and reconnect the relay channel on that instance."),
        { rpcCode: result.error.code },
      );
    }
    throw Object.assign(new Error(result.error.message || result.error.code), { rpcCode: result.error.code });
  }
  return result;
}

/**
 * Read the wire error code for a rejected RPC without matching on copy.
 * Instance-side RPC failures surface two ways: an `ApiError` from the hub
 * transport (machine `code`), or the Error from `unwrap` above, which now
 * carries the wire code on `rpcCode`. Only structured codes count as version
 * skew — never a substring of human-readable copy.
 */
function readRpcErrorCode(error: unknown): string | null {
  if (error instanceof ApiError) return error.code;
  if (typeof error === "object" && error !== null && "rpcCode" in error) {
    const code = (error as { rpcCode?: unknown }).rpcCode;
    if (typeof code === "string" && code.length > 0) return code;
  }
  return null;
}


// A session as the dashboard tracks it: the wire DTO plus web-only fields for an
// OPTIMISTIC row — one inserted the instant the user hits Create, before the
// (slow, cold-agent-start) create RPC resolves. The real row from `loadSessions`
// replaces it on success; these extras are absent on every server-sourced row.
export type SessionRow = SessionDto & {
  /** The create RPC for this row is still in flight (cold agent start). */
  creating?: boolean;
  /** Epoch ms when creation began — drives the "starting… Ns" elapsed display. */
  creatingSince?: number;
  /** Background creation failed; message surfaced in the booting pane. */
  createError?: string;
  /** Materialised from the create RPC response but not yet seen in a list
   *  snapshot. Survives page-1 replaces while `sessionsHasMore` may hide it
   *  (the server appends new sessions last); cleared once a snapshot contains
   *  the alias, or dropped when a complete list (hasMore false) omits it. */
  justCreated?: boolean;
};

export interface InstanceView {
  id: string;
  name: string;
  online: boolean;
  lastSeenAt: string | null;
  // The xacpx core version the connector reported at registration (null for legacy
  // connectors that predate version reporting). Surfaced so operators can spot a
  // version-skewed connector before its missing features fail with `unknown-type`.
  coreVersion?: string | null;
  /** Last known connector capabilities; missing API field normalizes to [] on load. */
  capabilities?: string[];
  sessions: SessionRow[];
  // Distinguishes "sessions never fetched" from "fetched and genuinely empty" so the
  // sidebar only shows the "no sessions yet" empty row once a list has actually loaded.
  sessionsLoaded: boolean;
  sessionsHasMore?: boolean;
  sessionsNextOffset?: number;
  sessionsLoading?: boolean;
  archivedSessionsLoaded?: boolean;
  archivedSessionsLoading?: boolean;
  // Grouped sidebar modes page sleeping sessions PER GROUP from the server instead of
  // merging them into `sessions` (flat mode's one-shot snapshot). Keyed `${mode}:${groupKey}`.
  groupArchived?: Record<string, GroupArchivedState>;
  agents: AgentDto[];
  workspaces: WorkspaceDto[];
  agentCatalog: AgentCatalogEntryDto[];
}

/** True when the instance is online and advertises both RMUX terminal capabilities. */
export function supportsRmuxTerminal(instance: {
  online: boolean;
  capabilities?: string[] | null;
}): boolean {
  if (!instance.online) return false;
  const caps = instance.capabilities ?? [];
  return caps.includes(RELAY_CAPABILITIES.terminalRmuxRecoveryV1)
    && caps.includes(RELAY_CAPABILITIES.terminalMultiViewV1);
}

/**
 * True when the instance's core creates a dedicated workspace for a Bot created
 * without one. Older cores require `workspace` on `control.bots.create`.
 * Not gated on `online`: it describes the last known core, and an offline
 * instance fails the RPC either way.
 */
export function supportsBotDedicatedWorkspace(instance: { capabilities?: string[] | null } | null | undefined): boolean {
  return (instance?.capabilities ?? []).includes(RELAY_CAPABILITIES.botsDedicatedWorkspaceV1);
}

/**
 * True when the instance's core accepts a creation-time Group workspace mode
 * (`per-member` Groups). An older core drops the field and builds a `shared`
 * Group, so the web must not offer the choice there.
 */
export function supportsGroupWorkspaceMode(instance: { capabilities?: string[] | null } | null | undefined): boolean {
  return (instance?.capabilities ?? []).includes(RELAY_CAPABILITIES.groupWorkspaceModeV1);
}

/**
 * True when the instance's core accepts a Group handoff-memory opt-in
 * (`summary` projects one truncated handoff task summary into public memory;
 * default `off` projects nothing). An older core ignores the field, so the
 * web must not offer the choice there.
 */
export function supportsHandoffMemorySummary(instance: { capabilities?: string[] | null } | null | undefined): boolean {
  return (instance?.capabilities ?? []).includes(RELAY_CAPABILITIES.handoffMemorySummaryV1);
}

/**
 * True when the instance's core stores and resolves a Group's public-memory
 * projection (`on` | `off`). An older core drops the field, so the Group
 * settings dialog must not offer the switch there.
 */
export function supportsGroupPublicMemorySwitch(instance: { capabilities?: string[] | null } | null | undefined): boolean {
  return (instance?.capabilities ?? []).includes(RELAY_CAPABILITIES.groupPublicMemorySwitchV1);
}

/**
 * True when the instance's core stores and resolves a Group's default send
 * behavior (`lead` | `automatic`). An older core drops the field, so the
 * Group settings dialog must not offer the choice there.
 */
export function supportsGroupDefaultRouting(instance: { capabilities?: string[] | null } | null | undefined): boolean {
  return (instance?.capabilities ?? []).includes(RELAY_CAPABILITIES.groupDefaultRoutingV1);
}

/**
 * True when the instance's core deletes a Bot's dedicated workspace
 * directory when the user asks for it on removal. An older core ignores the
 * flag, so the web must not offer the option there.
 */
export function supportsBotDedicatedWorkspaceCleanup(instance: { capabilities?: string[] | null } | null | undefined): boolean {
  return (instance?.capabilities ?? []).includes(RELAY_CAPABILITIES.botsDedicatedWorkspaceCleanupV1);
}

/**
 * True when the instance's core allocates a fresh dedicated workspace for an
 * existing Bot (`control.bots.update` with `dedicatedWorkspace: true`). An
 * older core rejects the payload, so the edit dialog must not offer it.
 */
export function supportsBotDedicatedWorkspaceUpdate(instance: { capabilities?: string[] | null } | null | undefined): boolean {
  return (instance?.capabilities ?? []).includes(RELAY_CAPABILITIES.botsDedicatedWorkspaceUpdateV1);
}

/**
 * True when the instance's core can cancel ONE member turn of a Run
 * (`control.runs.cancelMember`). An older core has no scoped cancellation,
 * so the web must not offer a per-member or per-leader stop there: it offers
 * the confirmed run-level stop instead.
 */
export function supportsRunsCancelMember(instance: { capabilities?: string[] | null } | null | undefined): boolean {
  return (instance?.capabilities ?? []).includes(RELAY_CAPABILITIES.runsCancelMemberV1);
}

/**
 * True when the instance's core can pause/resume a Run
 * (`control.runs.pause` / `control.runs.resume`). An older core answers
 * `unsupported-rpc`, which is not something the user can act on, so the web
 * must not offer the control there — a paused Run still renders its state.
 */
export function supportsRunsPause(instance: { capabilities?: string[] | null } | null | undefined): boolean {
  return (instance?.capabilities ?? []).includes(RELAY_CAPABILITIES.runsPauseV1);
}

/**
 * True when the instance's core can rewrite a Group Topic's isolation
 * (`control.group.topics.set-isolation`). An older core answers `unknown-type`,
 * which the user cannot act on, so the web must not offer the switch there.
 */
export function supportsGroupTopicIsolation(instance: { capabilities?: string[] | null } | null | undefined): boolean {
  return (instance?.capabilities ?? []).includes(RELAY_CAPABILITIES.groupTopicIsolationV1);
}
/**
 * True when the instance can fork a Group Topic (`control.group.topics.fork`).
 * An older core answers `unsupported-rpc`; the web hides every fork entry
 * rather than offering an action the instance cannot perform.
 */
export function supportsGroupTopicFork(instance: { capabilities?: string[] | null } | null | undefined): boolean {
  return (instance?.capabilities ?? []).includes(RELAY_CAPABILITIES.groupTopicForkV1);
}

/**
 * True when the instance accepts a message boundary on a Group fork. Older
 * connectors reject the payload shape, so only the per-row entry hides while
 * the Topic-menu and run-level entries keep working.
 */
export function supportsGroupTopicForkMessage(instance: { capabilities?: string[] | null } | null | undefined): boolean {
  return (instance?.capabilities ?? []).includes(RELAY_CAPABILITIES.groupTopicForkMessageV1);
}

/**
 * True when the instance can fork a Direct Bot Topic
 * (`control.direct.topics.fork`). An older core answers `unsupported-rpc`, so
 * the Direct pane hides its fork entry rather than offering a dead action.
 */
export function supportsDirectTopicFork(instance: { capabilities?: string[] | null } | null | undefined): boolean {
  return (instance?.capabilities ?? []).includes(RELAY_CAPABILITIES.directTopicForkV1);
}

/**
 * True when the instance accepts a message boundary on a Direct fork. Same
 * skew rule as the Group message entry: only the per-row control hides.
 */
export function supportsDirectTopicForkMessage(instance: { capabilities?: string[] | null } | null | undefined): boolean {
  return (instance?.capabilities ?? []).includes(RELAY_CAPABILITIES.directTopicForkMessageV1);
}

/**
 * True when the instance can fork an ordinary session with a one-time
 * handoff (`control.sessions.fork`). An older core answers `unsupported-rpc`,
 * so the session menu hides the entry instead of offering a dead action.
 */
export function supportsSessionForkHandoff(instance: { capabilities?: string[] | null } | null | undefined): boolean {
  return (instance?.capabilities ?? []).includes(RELAY_CAPABILITIES.sessionForkHandoffV1);
}

/**
 * True when the instance accepts a node boundary on an ordinary-session fork.
 * Additive to the head capability: an older core/connector advertises only
 * `session.fork.handoff.v1`, so the message-row entry stays hidden while the
 * session-menu head fork keeps working.
 */
export function supportsSessionForkMessage(instance: { capabilities?: string[] | null } | null | undefined): boolean {
  return (instance?.capabilities ?? []).includes(RELAY_CAPABILITIES.sessionForkMessageV1);
}

/**
 * True when the instance accepts a `targetAgent` on an ordinary-session fork:
 * "continue with another configured agent". Additive to the head capability;
 * an older core/connector rejects the shape, so the session menu hides the
 * agent group while the head fork keeps working.
 */
export function supportsSessionForkAgent(instance: { capabilities?: string[] | null } | null | undefined): boolean {
  return (instance?.capabilities ?? []).includes(RELAY_CAPABILITIES.sessionForkAgentV1);
}

/** The next free `<base>[-N]` among the rows the sidebar has loaded. The
 *  daemon still rejects a collision with a sleeping row or another client. */
function nextFreeAlias(sessions: ReadonlyArray<{ alias: string }>, base: string): string {
  const taken = new Set(sessions.map((session) => session.alias));
  if (!taken.has(base)) return base;
  for (let index = 2; ; index += 1) {
    const candidate = `${base}-${index}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** The next free `<alias>-fork[-N]` among the rows the sidebar has loaded. The
 *  daemon still rejects a collision with a sleeping row or another client. */
export function nextSessionForkAlias(
  sessions: ReadonlyArray<{ alias: string }>,
  sourceAlias: string,
): string {
  return nextFreeAlias(sessions, `${sourceAlias}-fork`);
}

/**
 * The next free target alias for a switch to `targetAgent`: the agent name
 * makes the new branch readable in the sidebar. Non-alias characters collapse
 * to `-`; an agent name with no usable segment falls back to the plain fork
 * alias. The daemon still rejects a collision the sidebar cannot see.
 */
export function nextSessionForkAgentAlias(
  sessions: ReadonlyArray<{ alias: string }>,
  sourceAlias: string,
  targetAgent: string,
): string {
  const segment = targetAgent
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "");
  return nextFreeAlias(
    sessions,
    segment ? `${sourceAlias}-${segment}-fork` : `${sourceAlias}-fork`,
  );
}

/** Request id + target pinned per node while an attempt is unresolved. */
const nodeForkRequests = new Map<string, { requestId: string; targetAlias: string }>();
const nodeForkInFlight = new Set<string>();

/** Request id + target pinned per source + target agent while an agent-switch
 *  attempt is unresolved: a retry after an ambiguous failure replays the same
 *  fork instead of minting a second session. */
const agentForkRequests = new Map<string, { requestId: string; targetAlias: string }>();
const agentForkInFlight = new Set<string>();

/** True when the instance accepts the roundtable target and history fields.
 *  It gates both the future "discuss" entry and the history compat flag. */
export function supportsRoundtableV1(instance: { capabilities?: string[] | null } | null | undefined): boolean {
  return (instance?.capabilities ?? []).includes(RELAY_CAPABILITIES.roundtableV1);
}

/** True when the instance projects `control.conversation.timeline`.
 *
 *  The timeline shell is the only conversation surface: without this capability
 *  a pane shows one upgrade notice and disables its write controls. */
export function supportsConversationTimelineV1(instance: { capabilities?: string[] | null } | null | undefined): boolean {
  return (instance?.capabilities ?? []).includes(RELAY_CAPABILITIES.conversationTimelineV1);
}

/** True when the instance is online and advertises the Phase A desktop capability. */
export function supportsDesktop(instance: {
  online: boolean;
  capabilities?: string[] | null;
}): boolean {
  if (!instance.online) return false;
  const caps = instance.capabilities ?? [];
  return caps.includes(RELAY_CAPABILITIES.desktopRfbV1);
}

/** Sidebar grouping modes that support per-group sleeping-session pages. */
export type GroupArchivedMode = "workspace" | "agent";

export interface GroupArchivedState {
  sessions: SessionRow[];
  loaded: boolean;
  hasMore: boolean;
  nextOffset: number;
  loading?: boolean;
}

export function groupArchivedKey(mode: GroupArchivedMode, groupKey: string): string {
  return `${mode}:${groupKey}`;
}

/** Inverse of {@link groupArchivedKey}; null for keys not in `${mode}:${groupKey}` form. */
export function parseGroupArchivedKey(key: string): { mode: GroupArchivedMode; groupKey: string } | null {
  const sep = key.indexOf(":");
  if (sep < 0) return null;
  const mode = key.slice(0, sep);
  if (mode !== "workspace" && mode !== "agent") return null;
  return { mode, groupKey: key.slice(sep + 1) };
}

/** The write state of one router form, kept beside the config it writes. */
export type RouterSaveState =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "failed"; message: string };

/**
 * The instance dialog's automatic-collaboration panel: one discriminated model
 * per instance instead of scattered booleans. `loading` has no config to show,
 * `read-only` has an availability but no writable form (an older daemon, or a
 * read that failed), and `editable` pairs the availability with the persisted
 * section the form edits. The switch reads `config.enabled`, the persisted
 * intent, and never derives itself from `availability.status`.
 */
export type RouterPanelModel =
  | { phase: "loading" }
  | { phase: "read-only"; availability: RouterAvailability; notice: string }
  | {
      phase: "editable";
      availability: RouterAvailability;
      config: ConversationRouterConfigState;
      save: RouterSaveState;
    };

/** The read-only notice shown for an older daemon. The store carries the i18n
 *  key, not translated copy, so the view renders it in the active locale. */
const ROUTER_UPGRADE_NOTICE = "instance.autoCollabUpgradeNotice";

/** The write state of one Jev settings form, kept beside the settings it writes. */
export type JevSaveState =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "failed"; message: string };

/** The outcome of the last connection test for one instance's Jev settings. */
export type JevTestState =
  | { kind: "idle" }
  | { kind: "testing" }
  | { kind: "ok"; latencyMs: number }
  | { kind: "failed"; code: string; message: string };

/**
 * The instance dialog's Jev settings panel: one discriminated model per
 * instance. `loading` has nothing read yet; `read-only` is an older daemon
 * (unknown-type) or a failed read, so no form is rendered; `editable` pairs the
 * daemon's masked settings view with the form's write and test state. The key
 * itself never reaches the web: the form seeds from `keyMasked`.
 */
export type JevPanelModel =
  | { phase: "loading" }
  | { phase: "read-only"; notice: string }
  | { phase: "editable"; settings: JevSettingsDto; save: JevSaveState; test: JevTestState };

/** The i18n key the dialog renders when the daemon does not advertise the Jev RPCs. */
const JEV_UPGRADE_NOTICE = "instance.jevUpgradeNotice";
export type ToggleSettingsSaveState =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "failed"; message: string };

/** One instance-scoped on/off switch that reads and writes through a control RPC. */
export type ToggleSettingsModel<T> =
  | { phase: "loading" }
  | { phase: "read-only"; notice: string }
  | { phase: "editable"; settings: T; save: ToggleSettingsSaveState };

export type TerminalSettingsSaveState = ToggleSettingsSaveState;
export type TerminalSettingsModel = ToggleSettingsModel<TerminalSettingsDto>;
export type FilesSettingsModel = ToggleSettingsModel<FilesSettingsDto>;

const TERMINAL_SETTINGS_UPGRADE_NOTICE = "instance.terminalSettingsUpgradeNotice";
const FILES_SETTINGS_UPGRADE_NOTICE = "instance.filesSettingsUpgradeNotice";

interface ToggleSettingsPanelOptions {
  readRpc: string;
  writeRpc: string;
  /** Copy for a connector/daemon that does not implement this switch. */
  upgradeNotice: string;
  /** Copy for a read that failed for an ordinary reason. */
  readFailedNotice: string;
}

/**
 * Per-instance toggle panel shared by every settings switch in the instance
 * dialog (relay terminal, file writes). The shape is identical for all of them,
 * so the load/write/staleness rules live here once:
 *
 * A monotonic revision per instance lets a landed response tell whether it is
 * stale. Writes always win; a read lands only when nothing newer was in flight.
 */
function toggleSettingsPanel<const T extends { enabled: boolean }>(
  options: ToggleSettingsPanelOptions,
) {
  const byId = ref<Record<string, ToggleSettingsModel<T>>>({});
  const revById: Record<string, number> = {};

  function forInstance(instanceId: string): ToggleSettingsModel<T> {
    return byId.value[instanceId] ?? { phase: "loading" };
  }

  async function load(instanceId: string, loadOptions?: { force?: boolean }): Promise<void> {
    const current = byId.value[instanceId];
    const saving = current?.phase === "editable" && current.save.kind === "saving";
    // Background refreshes never interrupt a write: the GET's stale answer would
    // land as `idle` and re-arm the switch before the UPDATE resolves. An
    // explicit force (dialog open) still issues the read, but keeps the
    // `saving` phase so the switch stays disabled; the revision check below
    // discards its answer if the write lands first.
    if (saving && !loadOptions?.force) return;
    const issuedRev = revById[instanceId] ?? 0;
    if (!saving) {
      byId.value[instanceId] = { phase: "loading" };
    }
    try {
      const settings = unwrap(await api.rpc<T>(instanceId, options.readRpc, {}));
      // A write or a newer read landed while this GET was in flight: discard
      // the stale answer instead of regressing the switch.
      if ((revById[instanceId] ?? 0) !== issuedRev) return;
      revById[instanceId] = issuedRev + 1;
      byId.value[instanceId] = { phase: "editable", settings, save: { kind: "idle" } };
    } catch (error) {
      if ((revById[instanceId] ?? 0) !== issuedRev) return;
      revById[instanceId] = issuedRev + 1;
      // Structured wire codes only: an old connector answers `unknown-type`,
      // a new connector paired with an old daemon passes through its typed
      // `unsupported`. Either means this instance cannot manage the switch, so
      // the upgrade notice renders. Ordinary failures keep their own copy.
      const code = readRpcErrorCode(error);
      byId.value[instanceId] = {
        phase: "read-only",
        notice: code === "unknown-type" || code === "unsupported"
          ? options.upgradeNotice
          : options.readFailedNotice,
      };
    }
  }

  async function update(instanceId: string, enabled: boolean): Promise<T> {
    const current = byId.value[instanceId];
    if (current?.phase !== "editable") throw new Error("Settings are not available.");
    byId.value[instanceId] = { ...current, save: { kind: "saving" } };
    try {
      const settings = unwrap(await api.rpc<T>(instanceId, options.writeRpc, { enabled }));
      revById[instanceId] = (revById[instanceId] ?? 0) + 1;
      byId.value[instanceId] = { phase: "editable", settings, save: { kind: "idle" } };
      return settings;
    } catch (error) {
      revById[instanceId] = (revById[instanceId] ?? 0) + 1;
      byId.value[instanceId] = {
        ...current,
        save: { kind: "failed", message: error instanceof Error ? error.message : String(error) },
      };
      throw error;
    }
  }

  return { byId, forInstance, load, update };
}


/** A future `agent-capabilities-changed` control event (design 11.2). The relay
 *  protocol does not carry it yet, so this narrows by discriminant instead of
 *  the generated union: unknown shapes never match. */
function isCapabilitiesChangedEvent(value: unknown): value is { type: "agent-capabilities-changed"; agent?: unknown; workspace?: unknown; botId?: unknown } {
  return !!value && typeof value === "object" && "type" in value && value.type === "agent-capabilities-changed";
}

export const useInstancesStore = defineStore("instances", () => {
  const agentDirectory = ref<WebAgentDirectoryEndpointDto[]>([]);
  const terminalPanel = toggleSettingsPanel<TerminalSettingsDto>({
    readRpc: "control.terminal.settings.get",
    writeRpc: "control.terminal.settings.update",
    upgradeNotice: TERMINAL_SETTINGS_UPGRADE_NOTICE,
    readFailedNotice: "instance.terminalSettingsReadFailed",
  });
  const filesPanel = toggleSettingsPanel<FilesSettingsDto>({
    readRpc: "control.files.settings.get",
    writeRpc: "control.files.settings.update",
    upgradeNotice: FILES_SETTINGS_UPGRADE_NOTICE,
    readFailedNotice: "instance.filesSettingsReadFailed",
  });
  const terminalSettingsById = terminalPanel.byId;
  const filesSettingsById = filesPanel.byId;
  const terminalSettingsFor = terminalPanel.forInstance;
  const loadTerminalSettings = terminalPanel.load;
  const updateTerminalSettings = terminalPanel.update;
  const filesSettingsFor = filesPanel.forInstance;
  const loadFilesSettings = filesPanel.load;
  const updateFilesSettings = filesPanel.update;


  async function loadAgentDirectory(): Promise<void> {
    const config = await useRuntimeStore().ensure();
    if (!config.capabilities.agentDirectory) {
      agentDirectory.value = [];
      return;
    }
    try {
      const res = await api.get<{ endpoints: WebAgentDirectoryEndpointDto[] }>("/api/agent-directory");
      agentDirectory.value = res.endpoints ?? [];
    } catch {
      /* best effort */
    }
  }

  const instances = ref<InstanceView[]>([]);
  const pendingSessionRenames = new Map<string, {
    latestRevision: number;
    confirmedRevision: number;
    desiredDisplayName?: string;
    confirmedDisplayName?: string;
  }>();
  const sessionRenameTails = new Map<string, Promise<void>>();
  let sessionRenameRevision = 0;

  function sessionRenameKey(instanceId: string, alias: string): string {
    return JSON.stringify([instanceId, alias]);
  }

  // Snapshot pending-rename confirmation revisions at request time so a stale list
  // response cannot downgrade a rename confirmed while the request was in flight.
  function renameRevisionsAtRequest(): Map<string, number> {
    return new Map([...pendingSessionRenames].map(([key, pending]) => [key, pending.confirmedRevision]));
  }

  function emptyGroupArchivedState(): GroupArchivedState {
    return { sessions: [], loaded: false, hasMore: false, nextOffset: 0 };
  }

  function groupArchivedFilter(mode: GroupArchivedMode, groupKey: string): { workspace: string } | { agent: string } {
    return mode === "workspace" ? { workspace: groupKey } : { agent: groupKey };
  }

  // Optimistic active↔sleeping hand-off for the per-group pages. The grouped sidebar
  // renders a group's active rows from inst.sessions and its sleeping rows from
  // groupArchived pages; flipping the archived flag alone therefore makes a row fall
  // out of the active list while it is still missing from the (stale) page — it
  // vanishes and only reappears when the post-RPC refetch publishes. Mirroring the
  // flip INTO the loaded pages at the same moment lets the row move sections in one
  // render; the authoritative refresh converges to the same content.
  function groupModesForRow(row: Pick<SessionRow, "workspace" | "agent">): Array<{ mode: GroupArchivedMode; groupKey: string }> {
    return [
      { mode: "workspace", groupKey: row.workspace },
      { mode: "agent", groupKey: row.agent },
    ];
  }
  /** Mirror `archived` for `row` into every LOADED group page covering it.
   *  Unloaded pages are skipped — they must not materialise half-truths. */
  function handOffRowToGroups(instanceId: string, row: SessionRow, archived: boolean): void {
    const inst = byId(instanceId);
    if (!inst?.groupArchived) return;
    for (const { mode, groupKey } of groupModesForRow(row)) {
      const key = groupArchivedKey(mode, groupKey);
      const state = inst.groupArchived[key];
      if (!state?.loaded) continue;
      // An optimistic hand-off invalidates any snapshot already in flight for this
      // group (it predates the flip). Marking the pending key makes the in-flight
      // drain DISCARD the stale response and refetch — same idiom as sessions-changed
      // — instead of publishing a page that resurrects/erases the moved row.
      if (state.loading) pendingGroupArchivedRefreshes.add(groupArchivedPendingKey(instanceId, mode, groupKey));
      if (archived) {
        if (state.sessions.some((s) => s.alias === row.alias)) continue;
        inst.groupArchived[key] = { ...state, sessions: [...state.sessions, { ...row }] };
      } else if (state.sessions.some((s) => s.alias === row.alias)) {
        inst.groupArchived[key] = { ...state, sessions: state.sessions.filter((s) => s.alias !== row.alias) };
      }
    }
  }
  /** Pop a sleeping row out of the loaded group pages on wake, returning a copy for
   *  re-insertion into inst.sessions (undefined when no page held it). */
  function takeRowFromGroups(instanceId: string, alias: string): SessionRow | undefined {
    const inst = byId(instanceId);
    let woken: SessionRow | undefined;
    if (!inst?.groupArchived) return woken;
    for (const [key, state] of Object.entries(inst.groupArchived)) {
      if (!state.loaded) continue;
      if (!state.sessions.some((s) => s.alias === alias)) continue;
      // Same in-flight invalidation as handOffRowToGroups (see above).
      const parsed = parseGroupArchivedKey(key);
      if (parsed && state.loading) {
        pendingGroupArchivedRefreshes.add(groupArchivedPendingKey(instanceId, parsed.mode, parsed.groupKey));
      }
      woken ??= { ...state.sessions.find((s) => s.alias === alias)! };
      inst.groupArchived[key] = { ...state, sessions: state.sessions.filter((s) => s.alias !== alias) };
    }
    return woken;
  }


  // Discard-and-refetch idiom shared by every session-list loader: an event that
  // lands while a fetch is in flight leaves a pending mark; once the fetch settles,
  // re-run the work until no new mark survives a full pass.
  async function drainPendingRefresh(pending: Set<string>, key: string, work: () => Promise<void>): Promise<void> {
    do {
      pending.delete(key);
      await work();
    } while (pending.has(key));
  }

  function overlaySessionRename(instanceId: string, session: SessionDto, confirmedRevisionsAtRequest: Map<string, number>): SessionRow {
    const key = sessionRenameKey(instanceId, session.alias);
    const pending = pendingSessionRenames.get(key);
    if (!pending) return session;
    if (
      confirmedRevisionsAtRequest.get(key) === pending.confirmedRevision
      && pending.latestRevision === pending.confirmedRevision
      && session.displayName === pending.confirmedDisplayName
    ) {
      pendingSessionRenames.delete(key);
      return session;
    }
    return { ...session, displayName: pending.desiredDisplayName };
  }

  // Per-instance sidebar grouping mode (flat / by-workspace / by-agent). Reactive
  // mirror of the localStorage preference so the sidebar re-renders the moment the
  // manage dialog changes it. Reads are pure (no render-phase writes): until the
  // first setGroupMode we fall through to localStorage directly.
  const groupModes = ref<Record<string, SidebarGroupMode>>({});

  function groupModeFor(instanceId: string): SidebarGroupMode {
    return groupModes.value[instanceId] ?? loadGroupMode(instanceId);
  }

  function setGroupMode(instanceId: string, mode: SidebarGroupMode): void {
    groupModes.value[instanceId] = mode;
    saveGroupMode(instanceId, mode);
  }

  async function loadInstances(): Promise<void> {
    invalidateAgentCapabilities();
    const { instances: rows } = await api.get<{ instances: Array<Omit<InstanceView, "sessions" | "sessionsLoaded" | "agents" | "workspaces" | "agentCatalog" | "capabilities"> & { capabilities?: string[] }> }>("/api/instances");
    instances.value = rows.map((r) => {
      const prev = byId(r.id);
      return {
        ...r,
        capabilities: Array.isArray(r.capabilities) ? r.capabilities : [],
        sessions: prev?.sessions ?? [],
        sessionsLoaded: prev?.sessionsLoaded ?? false,
        sessionsHasMore: prev?.sessionsHasMore ?? false,
        sessionsNextOffset: prev?.sessionsNextOffset ?? 0,
        sessionsLoading: false,
        archivedSessionsLoaded: prev?.archivedSessionsLoaded ?? false,
        archivedSessionsLoading: false,
        groupArchived: prev?.groupArchived,
        agents: prev?.agents ?? [],
        workspaces: prev?.workspaces ?? [],
        agentCatalog: prev?.agentCatalog ?? [],
      };
    });
    void loadAgentDirectory();
  }

  const pendingSessionRefreshes = new Set<string>();
  const pendingArchivedRefreshes = new Set<string>();
  // Switch intents have their own monotonic server revision. A late RPC/list
  // response must never rewrite a newer local selection (or its cancellation).
  const sessionSwitchRevisions = new Map<string, number>();
  // A cancellation/consumption at revision N is a tombstone: a slower Set or
  // list snapshot carrying the same N must not resurrect it.
  const sessionSwitchTombstones = new Map<string, number>();
  // Pending intent revisions and committed engine revisions advance independently:
  // registering pending r4 must not make an already-running engine r2 look stale.
  const sessionEffectiveEngineRevisions = new Map<string, number>();
  const sessionSwitchEpochs = new Map<string, number>();
  const sessionsListEpochs = new Map<string, number>();
  const sessionsListRequestEpochs = new Map<string, number>();
  const remoteExecutionAgents = new Map<string, AgentDto[]>();
  const sessionSwitchKey = (instanceId: string, alias: string): string => `${instanceId}\u0000${alias}`;
  const sessionsListScopeKey = (instanceId: string, scope: string): string => `${instanceId}\u0000${scope}`;
  interface SessionsListEpoch {
    mutation: number;
    request: number;
    scope: string;
  }

  function bumpSessionsListEpoch(instanceId: string): void {
    sessionsListEpochs.set(instanceId, (sessionsListEpochs.get(instanceId) ?? 0) + 1);
  }

  function executionAgentDriver(instanceId: string, executionInstanceId: string, agent: string): string | undefined {
    const directory = executionInstanceId === instanceId
      ? byId(instanceId)?.agents
      : remoteExecutionAgents.get(executionInstanceId) ?? byId(executionInstanceId)?.agents;
    return directory?.find((entry) => entry.name === agent)?.driver;
  }

  /** Resolve a driver for display without ever crossing from a remote target
   *  back to the owner's same-name Agent. Remote rows never outrank the target
   *  machine's open-Agent directory: a DTO driver is unconfirmed until that
   *  directory proves it. Local rows may use their carried driver first. */
  function executionDriver(
    instanceId: string,
    executionInstanceId: string | undefined,
    agent: string | undefined,
    driver?: string,
  ): string | undefined {
    if (!agent) return undefined;
    const targetInstanceId = normalizeExecutionInstanceId(executionInstanceId, instanceId);
    if (targetInstanceId !== instanceId) return executionAgentDriver(instanceId, targetInstanceId, agent);
    return driver || executionAgentDriver(instanceId, targetInstanceId, agent);
  }

  function sessionDriver(
    instanceId: string,
    row: Pick<SessionDto, "agent" | "driver" | "effectiveTarget" | "executionInstanceId"> | undefined,
  ): string | undefined {
    if (!row) return undefined;
    // An explicit effective target with no instanceId is authoritatively local;
    // do not let a stale row.executionInstanceId pull it back to the owner map.
    const executionInstanceId = row.effectiveTarget ? row.effectiveTarget.instanceId : row.executionInstanceId;
    return executionDriver(instanceId, executionInstanceId, row.agent, row.driver);
  }

  function resolveSessionDriver(
    instanceId: string,
    target: { instanceId?: string; agent: string },
    previous?: SessionRow,
  ): string | undefined {
    const executionInstanceId = normalizeExecutionInstanceId(target.instanceId, instanceId);
    const trusted = executionAgentDriver(instanceId, executionInstanceId, target.agent);
    if (trusted) return trusted;
    // A remote driver is trustworthy only when that execution machine's open
    // Agent directory confirmed it. Never fall back to the owner's same-name
    // adapter (or a previous machine's driver) across a machine boundary.
    if (executionInstanceId !== instanceId || !previous || previous.agent !== target.agent) return undefined;
    const previousExecutionInstanceId = normalizeExecutionInstanceId(
      previous.effectiveTarget?.instanceId ?? previous.executionInstanceId,
      instanceId,
    );
    return previousExecutionInstanceId === executionInstanceId ? previous.driver : undefined;
  }

  function normalizeSessionRowDriver(instanceId: string, row: SessionDto): SessionDto {
    const executionInstanceId = row.effectiveTarget ? row.effectiveTarget.instanceId : row.executionInstanceId;
    const targetInstanceId = normalizeExecutionInstanceId(executionInstanceId, instanceId);
    if (targetInstanceId === instanceId) return row;
    const driver = resolveSessionDriver(instanceId, { instanceId: executionInstanceId, agent: row.agent });
    if (driver) row.driver = driver;
    else delete row.driver;
    return row;
  }

  function beginSessionsListRequest(instanceId: string, scope: string): SessionsListEpoch {
    const scopeKey = sessionsListScopeKey(instanceId, scope);
    const request = (sessionsListRequestEpochs.get(scopeKey) ?? 0) + 1;
    sessionsListRequestEpochs.set(scopeKey, request);
    return { mutation: sessionsListEpochs.get(instanceId) ?? 0, request, scope };
  }

  function sessionsListEpochCurrent(instanceId: string, epoch: SessionsListEpoch): boolean {
    return (sessionsListEpochs.get(instanceId) ?? 0) === epoch.mutation
      && (sessionsListRequestEpochs.get(sessionsListScopeKey(instanceId, epoch.scope)) ?? 0) === epoch.request;
  }

  function writeSessionPendingSwitch(
    instanceId: string,
    alias: string,
    pending: SwitchIntentDto | undefined,
    revision?: number,
  ): boolean {
    const key = sessionSwitchKey(instanceId, alias);
    const highWater = sessionSwitchRevisions.get(key) ?? 0;
    const tombstone = sessionSwitchTombstones.get(key) ?? 0;
    if (pending && pending.revision <= tombstone) return false;
    if (pending && pending.revision < highWater) return false;
    if (!pending && revision !== undefined && revision <= tombstone) return false;
    if (!pending && revision !== undefined && revision < highWater) return false;
    const nextRevision = Math.max(highWater, pending?.revision ?? revision ?? 0);
    if (!pending && revision !== undefined) sessionSwitchTombstones.set(key, Math.max(tombstone, revision));
    sessionSwitchRevisions.set(key, nextRevision);
    sessionSwitchEpochs.set(instanceId, (sessionSwitchEpochs.get(instanceId) ?? 0) + 1);
    bumpSessionsListEpoch(instanceId);
    const row = byId(instanceId)?.sessions.find((session) => session.alias === alias);
    if (row) {
      if (pending) row.pendingSwitch = pending;
      else delete row.pendingSwitch;
    }
    return true;
  }

  function resetSessionSwitches(): void {
    sessionSwitchRevisions.clear();
    sessionSwitchTombstones.clear();
    sessionEffectiveEngineRevisions.clear();
    sessionSwitchEpochs.clear();
    sessionsListEpochs.clear();
    sessionsListRequestEpochs.clear();
    remoteExecutionAgents.clear();
  }

  /** Apply one authoritative switch snapshot from `sessions-changed`, a finish
   *  event, or a boundary. Field presence is authoritative; an absent
   *  `pendingSwitch` only clears revisions retired by `consumedRevision`.
   */
  function applySessionSwitchSnapshot(
    instanceId: string,
    alias: string,
    snapshot: { consumedRevision?: number; pendingSwitch?: SwitchIntentDto; effectiveTarget?: SwitchTargetDto },
  ): void {
    const key = sessionSwitchKey(instanceId, alias);
    const row = byId(instanceId)?.sessions.find((session) => session.alias === alias);
    const effectiveGuard = sessionEffectiveEngineRevisions.get(key) ?? 0;
    let changed = false;
    if (snapshot.consumedRevision !== undefined) {
      sessionSwitchRevisions.set(key, Math.max(sessionSwitchRevisions.get(key) ?? 0, snapshot.consumedRevision));
      sessionSwitchTombstones.set(key, Math.max(sessionSwitchTombstones.get(key) ?? 0, snapshot.consumedRevision));
      const tombstone = sessionSwitchTombstones.get(key) ?? 0;
      if (row?.pendingSwitch && row.pendingSwitch.revision <= tombstone) {
        delete row.pendingSwitch;
      }
      changed = true;
    }
    if (snapshot.pendingSwitch) {
      const monotonicGuard = Math.max(sessionSwitchRevisions.get(key) ?? 0, sessionSwitchTombstones.get(key) ?? 0);
      if (snapshot.pendingSwitch.revision > monotonicGuard) {
        sessionSwitchRevisions.set(key, Math.max(sessionSwitchRevisions.get(key) ?? 0, snapshot.pendingSwitch.revision));
        if (row) row.pendingSwitch = snapshot.pendingSwitch;
        changed = true;
      }
    }
    if (snapshot.effectiveTarget && row) {
      if (snapshot.consumedRevision === undefined || snapshot.consumedRevision >= effectiveGuard) {
        if (snapshot.consumedRevision !== undefined) {
          sessionEffectiveEngineRevisions.set(key, Math.max(effectiveGuard, snapshot.consumedRevision));
        }
        const merged = mergeEffectiveTarget(row.effectiveTarget, snapshot.effectiveTarget);
        const driver = resolveSessionDriver(instanceId, merged, row);
        row.effectiveTarget = merged;
        row.agent = merged.agent;
        if (driver) row.driver = driver;
        else delete row.driver;
        if (merged.instanceId !== undefined) row.executionInstanceId = merged.instanceId;
        else delete row.executionInstanceId;
        changed = true;
      }
    }
    if (changed) {
      sessionSwitchEpochs.set(instanceId, (sessionSwitchEpochs.get(instanceId) ?? 0) + 1);
      bumpSessionsListEpoch(instanceId);
    }
  }

  function mergeSessionPendingSwitch(
    instanceId: string,
    session: SessionDto,
    epochAtRequest: number,
    allowEffectiveTarget = true,
    previousRow?: SessionRow,
  ): SessionDto {
    const alias = session.alias;
    const key = sessionSwitchKey(instanceId, alias);
    const highWater = sessionSwitchRevisions.get(key) ?? 0;
    const tombstone = sessionSwitchTombstones.get(key) ?? 0;
    const engineHighWater = sessionEffectiveEngineRevisions.get(key) ?? 0;
    const previous = previousRow ?? byId(instanceId)?.sessions.find((row) => row.alias === alias);
    const localChanged = (sessionSwitchEpochs.get(instanceId) ?? 0) !== epochAtRequest;
    let pending = session.pendingSwitch;
    if (session.consumedRevision !== undefined) {
      sessionSwitchRevisions.set(key, Math.max(highWater, session.consumedRevision));
      sessionSwitchTombstones.set(key, Math.max(tombstone, session.consumedRevision));
    }
    const retired = sessionSwitchTombstones.get(key) ?? 0;
    if (pending && pending.revision <= retired) pending = undefined;
    if (pending && pending.revision < highWater && previous?.pendingSwitch) pending = previous.pendingSwitch;
    if (localChanged && !previous?.pendingSwitch && pending && pending.revision <= highWater) pending = undefined;
    if (!pending && localChanged && previous?.pendingSwitch && previous.pendingSwitch.revision > retired) pending = previous.pendingSwitch;
    if (pending) sessionSwitchRevisions.set(key, Math.max(sessionSwitchRevisions.get(key) ?? 0, pending.revision));
    const next: SessionDto = { ...session };
    if (pending) next.pendingSwitch = pending;
    else delete next.pendingSwitch;
    if (allowEffectiveTarget && session.effectiveTarget && (session.consumedRevision === undefined || session.consumedRevision >= engineHighWater)) {
      if (session.consumedRevision !== undefined) {
        sessionEffectiveEngineRevisions.set(key, Math.max(engineHighWater, session.consumedRevision));
      }
      next.effectiveTarget = mergeEffectiveTarget(previous?.effectiveTarget, session.effectiveTarget);
    } else {
      delete next.effectiveTarget;
      if (previous?.effectiveTarget) next.effectiveTarget = previous.effectiveTarget;
    }
    if (next.effectiveTarget) {
      const driver = resolveSessionDriver(instanceId, next.effectiveTarget, previous);
      next.agent = next.effectiveTarget.agent;
      if (next.effectiveTarget.instanceId !== undefined) next.executionInstanceId = next.effectiveTarget.instanceId;
      else delete next.executionInstanceId;
      if (driver) next.driver = driver;
      else if (previous) delete next.driver;
    } else if (previous && (!allowEffectiveTarget || localChanged)) {
      // An older row was rejected: keep the Agent-derived presentation fields
      // atomically with the effective target instead of flashing the old Agent.
      const driver = resolveSessionDriver(instanceId, {
        instanceId: previous.effectiveTarget?.instanceId ?? previous.executionInstanceId,
        agent: previous.agent,
      }, previous);
      next.agent = previous.agent;
      if (driver) next.driver = driver;
      else delete next.driver;
      if (localChanged && previous.executionInstanceId !== undefined) next.executionInstanceId = previous.executionInstanceId;
    } else if (localChanged && previous?.executionInstanceId !== undefined) {
      next.executionInstanceId = previous.executionInstanceId;
    }
    return normalizeSessionRowDriver(instanceId, next);
  }

  async function loadSessions(instanceId: string): Promise<void> {
    beginSessionsListRequest(instanceId, "active");
    const inst = byId(instanceId);
    if (inst?.sessionsLoading) {
      pendingSessionRefreshes.add(instanceId);
      return;
    }
    await drainPendingRefresh(pendingSessionRefreshes, instanceId, () => fetchSessionsPage(instanceId, 0, true));
  }

  async function loadMoreSessions(instanceId: string): Promise<void> {
    const inst = byId(instanceId);
    if (!inst || !inst.sessionsHasMore || inst.sessionsLoading) return;
    await fetchSessionsPage(instanceId, inst.sessionsNextOffset ?? inst.sessions.length, false);
    if (pendingSessionRefreshes.has(instanceId)) await loadSessions(instanceId);
  }

  // Auto-load entry point: fire session fetches for every online instance not yet
  // loaded (the dashboard calls this on mount and on reconnect). loadSessions
  // coalesces, so re-firing for an in-flight instance is harmless.
  function loadSessionsForOnlineInstances(): void {
    for (const inst of instances.value) {
      if (inst.online && !inst.sessionsLoaded && !inst.sessionsLoading) {
        void loadSessions(inst.id).catch(() => {});
      }
    }
  }

  /** Load the full session set only when the user asks to recover sleeping sessions. */
  async function loadArchivedSessions(instanceId: string): Promise<void> {
    beginSessionsListRequest(instanceId, "archived");
    const inst = byId(instanceId);
    if (inst?.archivedSessionsLoading) {
      pendingArchivedRefreshes.add(instanceId);
      return;
    }
    if (inst) inst.archivedSessionsLoading = true;
    try {
      await drainPendingRefresh(pendingArchivedRefreshes, instanceId, async () => {
        const confirmedRevisionsAtRequest = renameRevisionsAtRequest();
        let offset = 0;
        const all: SessionDto[] = [];
        const switchEpochAtRequest = sessionSwitchEpochs.get(instanceId) ?? 0;
        const sessionsListEpochAtRequest = beginSessionsListRequest(instanceId, "archived");
        let hasMore = true;
        while (hasMore) {
          const page = await api.rpc<{ sessions: SessionDto[]; hasMore?: boolean; nextOffset?: number }>(instanceId, "control.sessions.list", { offset, limit: 20, includeArchived: true });
          all.push(...page.sessions.map((session) => {
            const row = overlaySessionRename(instanceId, session, confirmedRevisionsAtRequest);
            return mergeSessionPendingSwitch(instanceId, row, switchEpochAtRequest);
          }));
          hasMore = page.hasMore === true;
          const nextOffset = page.nextOffset ?? offset + page.sessions.length;
          if (hasMore && nextOffset <= offset) break;
          offset = nextOffset;
        }
        // If an event arrived while this snapshot was in flight, discard it and
        // immediately fetch a fresh authoritative snapshot before publishing.
        if (pendingArchivedRefreshes.has(instanceId)) return;
        if (!sessionsListEpochCurrent(instanceId, sessionsListEpochAtRequest)) {
          pendingArchivedRefreshes.add(instanceId);
          return;
        }
        const current = byId(instanceId);
        if (current) {
          // The full response is authoritative. Keep only local transient rows that
          // have not materialised server-side yet; never retain deleted sleeping rows.
          const transient = current.sessions.filter((session) => session.creating || session.createError);
          const byAlias = new Map(all.map((session) => [session.alias, session]));
          for (const session of transient) {
            if (!byAlias.has(session.alias)) byAlias.set(session.alias, session);
          }
          current.sessions = [...byAlias.values()];
          current.archivedSessionsLoaded = true;
        }
        useChatStore().reconcileTailCache(instanceId, all.map((s) => ({ alias: s.alias, incarnation: s.transportSession })));
      });
    } finally {
      const current = byId(instanceId);
      if (current) current.archivedSessionsLoading = false;
    }
  }

  // Per-group sleeping-session paging for the grouped sidebar modes. Unlike flat
  // mode's one-shot `loadArchivedSessions`, these pages stay OUTSIDE `inst.sessions`
  // and never call reconcileTailCache (a partial page would purge valid tails).
  const GROUP_ARCHIVED_PAGE = 5;
  const pendingGroupArchivedRefreshes = new Set<string>();

  function groupArchivedPendingKey(instanceId: string, mode: GroupArchivedMode, groupKey: string): string {
    return `${instanceId}|${groupArchivedKey(mode, groupKey)}`;
  }

  function groupArchivedStateFor(instanceId: string, mode: GroupArchivedMode, groupKey: string): GroupArchivedState | undefined {
    return byId(instanceId)?.groupArchived?.[groupArchivedKey(mode, groupKey)];
  }

  /** Merge a patch into a group's archived state, creating the record if needed. */
  function patchGroupArchivedState(instanceId: string, mode: GroupArchivedMode, groupKey: string, patch: Partial<GroupArchivedState>): void {
    const inst = byId(instanceId);
    if (!inst) return;
    inst.groupArchived ??= {};
    const key = groupArchivedKey(mode, groupKey);
    const prev = inst.groupArchived[key] ?? emptyGroupArchivedState();
    inst.groupArchived[key] = { ...prev, ...patch };
  }

  async function loadGroupArchivedSessions(instanceId: string, mode: GroupArchivedMode, groupKey: string, append = false): Promise<void> {
    const pk = groupArchivedPendingKey(instanceId, mode, groupKey);
    beginSessionsListRequest(instanceId, `group-archived:${mode}:${groupKey}`);
    const state = groupArchivedStateFor(instanceId, mode, groupKey);
    if (state?.loading) {
      if (!append) pendingGroupArchivedRefreshes.add(pk);
      return;
    }
    let appendPage = append;
    let rerun = false;
    await drainPendingRefresh(pendingGroupArchivedRefreshes, pk, async () => {
      const current = groupArchivedStateFor(instanceId, mode, groupKey);
      const offset = appendPage && current ? current.nextOffset : 0;
      // A pending refresh re-enters through loadGroupArchivedSessions (offset 0, replace):
      // fetchGroupArchivedPage's loading guard would otherwise bail and drop the refresh.
      if (appendPage) await fetchGroupArchivedPage(instanceId, mode, groupKey, offset, GROUP_ARCHIVED_PAGE, true);
      else if (rerun) await loadGroupArchivedSessions(instanceId, mode, groupKey, false);
      else await fetchGroupArchivedPage(instanceId, mode, groupKey, 0, GROUP_ARCHIVED_PAGE, false);
      appendPage = false;
      rerun = true;
    });
  }

  async function fetchGroupArchivedPage(instanceId: string, mode: GroupArchivedMode, groupKey: string, offset: number, limit: number, append: boolean): Promise<void> {
    if (groupArchivedStateFor(instanceId, mode, groupKey)?.loading) return;
    const scope = `group-archived:${mode}:${groupKey}`;
    const sessionsListEpochAtRequest = beginSessionsListRequest(instanceId, scope);
    patchGroupArchivedState(instanceId, mode, groupKey, { loading: true });
    const confirmedRevisionsAtRequest = renameRevisionsAtRequest();
    try {
      const page = await api.rpc<{ sessions: SessionDto[]; hasMore?: boolean; nextOffset?: number }>(instanceId, "control.sessions.list", {
        offset, limit, archivedOnly: true,
        ...groupArchivedFilter(mode, groupKey),
      });
      // A hand-off (or event) that landed while this page was in flight marked the
      // pending key — discard the stale response; the drain re-runs and refetches.
      const pk = groupArchivedPendingKey(instanceId, mode, groupKey);
      if (!pendingGroupArchivedRefreshes.has(pk) && !sessionsListEpochCurrent(instanceId, sessionsListEpochAtRequest)) {
        pendingGroupArchivedRefreshes.add(pk);
        return;
      }
      if (!pendingGroupArchivedRefreshes.has(pk)) {
        const inst = byId(instanceId);
        if (inst) {
          const key = groupArchivedKey(mode, groupKey);
          const rows = page.sessions.filter((session) => session.archived).map((session) =>
            normalizeSessionRowDriver(instanceId, overlaySessionRename(instanceId, session, confirmedRevisionsAtRequest)),
          );
          const base = append ? (inst.groupArchived?.[key]?.sessions ?? []) : [];
          patchGroupArchivedState(instanceId, mode, groupKey, {
            sessions: [...base, ...rows.filter((row) => !base.some((old) => old.alias === row.alias))],
            loaded: true,
            hasMore: page.hasMore === true,
            nextOffset: page.nextOffset ?? offset + page.sessions.length,
          });
        }
      }
    } finally {
      patchGroupArchivedState(instanceId, mode, groupKey, { loading: false });
    }
  }

  /** Re-fetch every already-loaded group page (e.g. after sessions-changed). Never loads unloaded groups. */
  function refreshLoadedGroupArchivedSessions(instanceId: string): void {
    const inst = byId(instanceId);
    if (!inst?.groupArchived) return;
    for (const [key, state] of Object.entries(inst.groupArchived)) {
      if (!state.loaded) continue;
      const parsed = parseGroupArchivedKey(key);
      if (!parsed) continue;
      // Loading groups are NOT skipped: refetchGroupArchived waits for the in-flight
      // page and lets its pending-drain perform the discard-and-refetch.
      void refetchGroupArchived(instanceId, parsed.mode, parsed.groupKey, state.sessions.length).catch(() => {});
    }
  }

  // Refetch a loaded group's rows atomically (collect all pages first, publish once)
  // so a refresh never flickers rows away. An empty group still probes one page so a
  // newly archived session surfaces without hide/show.
  async function refetchGroupArchived(instanceId: string, mode: GroupArchivedMode, groupKey: string, loadedCount: number): Promise<void> {
    const pk = groupArchivedPendingKey(instanceId, mode, groupKey);
    // A page load may already be in flight for this group. Its own pending-drain loop
    // performs the discard-and-refetch, so mark pending and wait for it to settle
    // instead of racing a second fetch (a bare return would leave the mark un-consumed).
    while (groupArchivedStateFor(instanceId, mode, groupKey)?.loading) {
      pendingGroupArchivedRefreshes.add(pk);
      await new Promise((resolve) => setTimeout(resolve, 25));
      if (!pendingGroupArchivedRefreshes.has(pk)) return;
    }
    const scope = `group-archived:${mode}:${groupKey}`;
    patchGroupArchivedState(instanceId, mode, groupKey, { loading: true });
    try {
      await drainPendingRefresh(pendingGroupArchivedRefreshes, pk, async () => {
        const confirmedRevisionsAtRequest = renameRevisionsAtRequest();
        const sessionsListEpochAtRequest = beginSessionsListRequest(instanceId, scope);
        const target = Math.max(GROUP_ARCHIVED_PAGE, loadedCount);
        let offset = 0;
        const all: SessionRow[] = [];
        let hasMore = false;
        let nextOffset = 0;
        while (all.length < target) {
          const page = await api.rpc<{ sessions: SessionDto[]; hasMore?: boolean; nextOffset?: number }>(instanceId, "control.sessions.list", {
            offset, limit: Math.min(100, target - all.length), archivedOnly: true,
            ...groupArchivedFilter(mode, groupKey),
          });
          all.push(...page.sessions.filter((session) => session.archived).map((session) =>
            normalizeSessionRowDriver(instanceId, overlaySessionRename(instanceId, session, confirmedRevisionsAtRequest)),
          ));
          hasMore = page.hasMore === true;
          nextOffset = page.nextOffset ?? offset + page.sessions.length;
          if (!hasMore || nextOffset <= offset) break;
          offset = nextOffset;
        }
        if (pendingGroupArchivedRefreshes.has(pk)) return;
        if (!sessionsListEpochCurrent(instanceId, sessionsListEpochAtRequest)) {
          pendingGroupArchivedRefreshes.add(pk);
          return;
        }
        patchGroupArchivedState(instanceId, mode, groupKey, { sessions: all, loaded: true, hasMore, nextOffset });
      });
    } finally {
      patchGroupArchivedState(instanceId, mode, groupKey, { loading: false });
    }
  }

  async function fetchSessionsPage(instanceId: string, offset: number, replace: boolean): Promise<void> {
    const instBefore = byId(instanceId);
    if (instBefore?.sessionsLoading) return;
    if (instBefore) instBefore.sessionsLoading = true;
    const confirmedRevisionsAtRequest = renameRevisionsAtRequest();
    const switchEpochAtRequest = sessionSwitchEpochs.get(instanceId) ?? 0;
    const sessionsListEpochAtRequest = beginSessionsListRequest(instanceId, "active");
    // Pull the configured agents alongside the session list (once) so the sidebar and chat
    // can map each session's agent NAME → driver for the brand icon. Agents otherwise only
    // load when a create/manage dialog opens (loadFormOptions), so in the normal
    // login→browse→chat flow inst.agents would stay empty and every icon would fall back to
    // the generic glyph. Tolerant + fire-alongside: an agents failure must never block the
    // session list, and it self-heals on the next loadSessions since `agents` stays empty.
    const needAgents = (byId(instanceId)?.agents.length ?? 0) === 0;
    try {
      const [{ sessions, hasMore = false, nextOffset }, agentsRes] = await Promise.all([
        api.rpc<{ sessions: SessionDto[]; hasMore?: boolean; nextOffset?: number }>(instanceId, "control.sessions.list", { offset, limit: 20 }),
        needAgents
          ? api.rpc<{ agents: AgentDto[] }>(instanceId, "control.agents.list").catch(() => null)
          : Promise.resolve(null),
      ]);
      const inst = byId(instanceId);
      const sessionsListCurrent = sessionsListEpochCurrent(instanceId, sessionsListEpochAtRequest);
      if (inst) {
        const rows = sessions.map((session) => {
          const row = overlaySessionRename(instanceId, session, confirmedRevisionsAtRequest);
          return mergeSessionPendingSwitch(instanceId, row, switchEpochAtRequest, sessionsListCurrent);
        });
        const archived = replace && inst.archivedSessionsLoaded ? inst.sessions.filter((session) => session.archived) : [];
        if (replace) {
          // A replace snapshot is authoritative for the rows it contains, but these
          // kinds of local row must survive it:
          //  - an optimistic create still booting (RPC in flight, or a 504 whose
          //    session arrives later via sessions-changed) — dropping it would
          //    blank the selected session's pane mid-boot;
          //  - a row materialised from the create RPC response that this page-1
          //    snapshot cannot contain: the server appends new sessions last, so
          //    with more actives than one page the new one sits past the boundary.
          //    Kept only while hasMore — a COMPLETE list omitting the alias is the
          //    server saying the session is gone.
          //  - the SELECTED session if it just went archived: archive → sessions-changed
          //    → this replace runs before any full archived snapshot loads, and the
          //    active-only page no longer contains the row. Dropping it would blank the
          //    open chat's header/driver. Kept until a full snapshot (loadArchivedSessions)
          //    re-homes it authoritatively.
          // Mirrors loadArchivedSessions' transient handling.
          const chat = useChatStore();
          const keep = inst.sessions.filter((row) =>
            row.creating
            || row.createError
            || (row.justCreated === true && hasMore && !rows.some((r) => r.alias === row.alias))
            || (row.archived === true && instanceId === chat.instanceId && row.alias === chat.sessionAlias),
          );
          for (const row of keep) {
            if (!rows.some((r) => r.alias === row.alias)) {
              rows.push(row);
            }
          }
        }
        inst.sessions = replace
          ? [...rows, ...archived.filter((old) => !rows.some((row) => row.alias === old.alias))]
          : [...inst.sessions, ...rows.filter((row) => !inst.sessions.some((old) => old.alias === row.alias))];
        inst.sessionsLoaded = true;
        inst.sessionsHasMore = hasMore;
        inst.sessionsNextOffset = nextOffset ?? offset + sessions.length;
        if (agentsRes && !isErrorPayload(agentsRes) && Array.isArray(agentsRes.agents)) inst.agents = agentsRes.agents;
      }
    } finally {
      const inst = byId(instanceId);
      if (inst) inst.sessionsLoading = false;
    }
  }

  /** What a capability answer actually depends on and the Web can see: each
   *  agent's name + driver, each workspace's name + cwd. Descriptions and list
   *  order never change an answer. The daemon's own fingerprint additionally
   *  covers command/argv/auth, which is why an unchanged reload must NOT
   *  invalidate — those unseen changes are handled by the TTL and explicit probe. */
  function capabilityConfigSignature(agents: AgentDto[], workspaces: WorkspaceDto[]): string {
    const entries = [
      ...agents.map((agent) => `a:${agent.name}:${agent.driver}`),
      ...workspaces.map((workspace) => `w:${workspace.name}:${workspace.cwd}`),
    ].sort();
    return JSON.stringify(entries);
  }

  // Just the workspaces (for the file browser) — lighter than loadFormOptions, which
  // also pulls agents + the driver catalog.
  async function loadWorkspaces(instanceId: string): Promise<void> {
    const before = byId(instanceId);
    const previous = before && capabilityConfigSignature(before.agents, before.workspaces);
    const { workspaces } = await api.rpc<{ workspaces: WorkspaceDto[] }>(instanceId, "control.workspaces.list");
    const inst = byId(instanceId);
    if (!inst) {
      invalidateAgentCapabilities(instanceId);
      return;
    }
    inst.workspaces = workspaces;
    // A reload that returns the same identity must keep the cached catalog: the
    // dialogs reload options on every open, and invalidating unconditionally
    // would make every open pay the capability RPC this cache exists to avoid.
    if (previous === undefined || previous !== capabilityConfigSignature(inst.agents, workspaces)) {
      invalidateAgentCapabilities(instanceId);
    }
  }

  // Pull the instance's configured agents + workspaces to drive the create-session
  // form's dropdowns. Called when the dialog opens.
  async function loadFormOptions(instanceId: string): Promise<void> {
    const before = byId(instanceId);
    const previous = before && capabilityConfigSignature(before.agents, before.workspaces);
    const [{ agents }, { workspaces }, { agents: catalog }] = await Promise.all([
      api.rpc<{ agents: AgentDto[] }>(instanceId, "control.agents.list"),
      api.rpc<{ workspaces: WorkspaceDto[] }>(instanceId, "control.workspaces.list"),
      api.rpc<{ agents: AgentCatalogEntryDto[] }>(instanceId, "control.agents.catalog"),
    ]);
    const inst = byId(instanceId);
    if (!inst) {
      invalidateAgentCapabilities(instanceId);
      return;
    }
    inst.agents = agents;
    inst.workspaces = workspaces;
    inst.agentCatalog = catalog;
    if (previous === undefined || previous !== capabilityConfigSignature(agents, workspaces)) {
      invalidateAgentCapabilities(instanceId);
    }
  }

  // Pull the full driver catalog (every acpx driver + configured/install hints) so
  // the create-session picker can show un-configured, installable drivers too.
  async function loadAgentCatalog(instanceId: string): Promise<void> {
    const { agents } = await api.rpc<{ agents: AgentCatalogEntryDto[] }>(instanceId, "control.agents.catalog");
    const inst = byId(instanceId);
    if (inst) inst.agentCatalog = agents;
  }

  /** Configured agents as seen by an execution machine. The owner routes the
   *  read; a remote target only exposes its published allowlist. */
  async function loadExecutionAgents(instanceId: string, executionInstanceId?: string): Promise<AgentDto[]> {
    if (!executionInstanceId || executionInstanceId === instanceId) return byId(instanceId)?.agents ?? [];
    remoteExecutionAgents.delete(executionInstanceId);
    const result = unwrap(await api.rpc<{ agents: AgentDto[] }>(instanceId, "control.agents.list", { instanceId: executionInstanceId }));
    const agents = Array.isArray(result.agents) ? result.agents : [];
    remoteExecutionAgents.set(executionInstanceId, agents);
    return agents;
  }

  // loadFormOptions already refreshes agents + workspaces + catalog in one shot,
  // so we don't also call loadAgentCatalog here (it would race a duplicate write).
  async function createAgent(instanceId: string, name: string, driver: string): Promise<void> {
    unwrap(await api.rpc(instanceId, "control.agents.create", { name, driver }));
    await loadFormOptions(instanceId);
  }

  async function removeAgent(instanceId: string, name: string): Promise<void> {
    unwrap(await api.rpc(instanceId, "control.agents.remove", { name }));
    await loadFormOptions(instanceId);
  }

  async function removeWorkspace(instanceId: string, name: string): Promise<void> {
    unwrap(await api.rpc(instanceId, "control.workspaces.remove", { name }));
    await loadFormOptions(instanceId);
  }

  async function createWorkspace(instanceId: string, name: string, cwd: string, description?: string): Promise<WorkspaceDto> {
    const { workspace } = unwrap(await api.rpc<{ workspace: WorkspaceDto }>(instanceId, "control.workspaces.create", { name, cwd, description }));
    const inst = byId(instanceId);
    if (inst && !inst.workspaces.some((w) => w.name === workspace.name)) inst.workspaces = [...inst.workspaces, workspace];
    return workspace;
  }

  // A dashboard-created session now runs the full acpx transport lifecycle, so a cold
  // agent start can block the create RPC past the gateway's 120s timeout (504). The
  // session is usually still created server-side and arrives via `sessions-changed`,
  // so a timeout is reported as `{pending:true}` (not a hard error). Every other
  // failure — including the instance-side `{error}` payload surfaced by `unwrap` —
  // is a real failure and rethrows.
  //
  // The RPC returns the ACTUAL alias chosen by the backend, which may differ from
  // the request alias when the desired name collides with an existing archived
  // session (the backend derives `<alias>-2`, `<alias>-3`, …). On success the
  // optimistic row is materialised from the response (final alias, real transport
  // session, boot state cleared) BEFORE the list reload, and when the alias changed
  // the chat selection follows it — so `loadSessions` matches the real row against
  // the corrected one and the user never lands on a stale name.
  async function createSession(instanceId: string, alias: string, agent: string, workspace: string, agentSessionId?: string, model?: string, executionInstanceId?: string): Promise<{ pending: boolean }> {
    let result: SessionDto | undefined;
    try {
      // agentSessionId, when set, resumes an existing agent-native session instead of
      // creating a fresh transport session (the web "attach native session" option).
      // model, when set, overrides the agent's default model for the new session
      // (empty/"default" is omitted so the agent default is used).
      result = unwrap(await api.rpc<SessionDto>(instanceId, "control.sessions.create", { alias, agent, workspace, ...(agentSessionId ? { agentSessionId } : {}), ...(model ? { model } : {}), ...(executionInstanceId && executionInstanceId !== instanceId ? { executionInstanceId } : {}) }));
    } catch (e) {
      if (e instanceof ApiError && (e.status === 504 || e.code === "timeout")) return { pending: true };
      throw e;
    }
    if (result) {
      const inst = byId(instanceId);
      const idx = inst?.sessions.findIndex((s) => s.alias === alias && !!s.creating) ?? -1;
      if (idx >= 0 && inst) {
        // Materialise the row from the server response: adopt the final alias (the
        // backend derives `<alias>-2`, … on a collision), real transportSession and
        // flags, and clear the optimistic boot state. `justCreated` lets the row
        // survive the page-1 reload below when the instance has more actives than
        // one page — the server appends new sessions last, so the snapshot cannot
        // contain it yet and a dropped row would blank the session the user is on.
        inst.sessions.splice(idx, 1, { ...inst.sessions[idx]!, ...result, creating: undefined, creatingSince: undefined, createError: undefined, justCreated: true });
      }
      if (typeof result.alias === "string" && result.alias !== alias) {
        // The backend derived a different alias — the view (and persisted selection)
        // must follow the session the user just created, not stay pointed at a name
        // that never materialised.
        const chat = useChatStore();
        if (chat.instanceId === instanceId && chat.sessionAlias === alias) {
          chat.select(instanceId, result.alias);
        }
      }
    }
    await loadSessions(instanceId);
    return { pending: false };
  }

  /**
   * Fork a stable ordinary session; the new row's first prompt carries history.
   * `targetAgent` continues the session as a branch under another configured
   * agent in the same workspace (only sent when the instance advertises the
   * capability, so an old connector never receives the shape).
   */
  async function forkSession(
    instanceId: string,
    sourceAlias: string,
    targetAlias: string,
    requestId: string,
    targetAgent?: string,
  ): Promise<SessionDto> {
    const result = unwrap(await api.rpc<SessionDto>(instanceId, "control.sessions.fork", {
      sourceAlias,
      targetAlias,
      requestId,
      ...(targetAgent ? { targetAgent } : {}),
    }));
    await loadSessions(instanceId);
    return result;
  }

  /**
   * Continue a stable ordinary session as a branch under another configured
   * agent. The request id and target alias are pinned per (instance, source,
   * target agent) while an attempt is unresolved: a retry after an ambiguous
   * failure replays the same fork instead of minting a second session. A taken
   * target is the one failure that resets both — the stored request names that
   * target, so replaying it could never succeed.
   */
  async function forkSessionAtAgent(
    instanceId: string,
    sourceAlias: string,
    targetAgent: string,
  ): Promise<SessionDto> {
    const key = `${instanceId}\0${sourceAlias}\0${targetAgent}`;
    if (agentForkInFlight.has(key)) throw new Error("session-fork-in-flight");
    agentForkInFlight.add(key);
    try {
      const inst = byId(instanceId);
      const pinned = agentForkRequests.get(key);
      const targetAlias = pinned?.targetAlias
        ?? nextSessionForkAgentAlias(inst?.sessions ?? [], sourceAlias, targetAgent);
      const requestId = pinned?.requestId ?? `session-fork-${randomUuid()}`;
      agentForkRequests.set(key, { targetAlias, requestId });
      try {
        const result = unwrap(await api.rpc<SessionDto>(instanceId, "control.sessions.fork", {
          sourceAlias,
          targetAlias,
          requestId,
          targetAgent,
        }));
        agentForkRequests.delete(key);
        await loadSessions(instanceId);
        return result;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message.includes("session-fork-target-exists") || message.includes("already exists")) {
          agentForkRequests.delete(key);
          await loadSessions(instanceId).catch(() => undefined);
        }
        throw error;
      }
    } finally {
      agentForkInFlight.delete(key);
    }
  }

  /**
   * Fork an ordinary session at one recorded prompt turn. The request id and the
   * target alias are pinned per (instance, source, node) while an attempt is
   * unresolved: a retry after an ambiguous failure replays the same fork instead
   * of minting a second session. A taken target is the one failure that resets
   * both — the stored request names that target, so replaying it could never
   * succeed.
   */
  async function forkSessionAtNode(
    instanceId: string,
    sourceAlias: string,
    nodeId: string,
  ): Promise<SessionDto> {
    const key = `${instanceId}\0${sourceAlias}\0${nodeId}`;
    if (nodeForkInFlight.has(key)) throw new Error("session-fork-in-flight");
    nodeForkInFlight.add(key);
    try {
      const inst = byId(instanceId);
      const pinned = nodeForkRequests.get(key);
      const targetAlias = pinned?.targetAlias ?? nextSessionForkAlias(inst?.sessions ?? [], sourceAlias);
      const requestId = pinned?.requestId ?? `session-fork-${randomUuid()}`;
      nodeForkRequests.set(key, { targetAlias, requestId });
      try {
        const result = unwrap(await api.rpc<SessionDto>(instanceId, "control.sessions.fork", {
          sourceAlias,
          targetAlias,
          requestId,
          sourcePoint: { type: "node", nodeId },
        }));
        nodeForkRequests.delete(key);
        await loadSessions(instanceId);
        return result;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message.includes("session-fork-target-exists") || message.includes("already exists")) {
          nodeForkRequests.delete(key);
          await loadSessions(instanceId).catch(() => undefined);
        }
        throw error;
      }
    } finally {
      nodeForkInFlight.delete(key);
    }
  }

  // Optimistic create: insert a "creating" row and switch to it IMMEDIATELY, then run
  // the (slow) create RPC in the background. A cold agent start blocks `createSession`
  // for 10–40s; awaiting it before closing the dialog traps the user in a frozen modal.
  // Instead the booting row lets them watch progress (or navigate away) while it spins
  // up. On success `createSession` materialises the row from the RPC response and
  // `loadSessions` swaps in the list row; on a 504 the optimistic row simply persists
  // until `sessions-changed` lands; a hard failure flips the row to an error the
  // booting pane shows.
  //
  // The row is appended at the END of the active rows, not prepended: the server list
  // appends new sessions last (creation order), so the optimistic row sits exactly
  // where the real row will land — the sidebar order never jumps when creation
  // completes.
  // Returns false WITHOUT starting creation when the alias is already taken (or the
  // instance is gone): firing the create RPC anyway would only get rejected as a
  // duplicate, and that rejection would land on the pre-existing row (creating=false)
  // and be swallowed — leaving the user no failure signal. The caller surfaces the
  // false return as a duplicate-alias error instead.
  function beginSessionCreation(instanceId: string, alias: string, agent: string, workspace: string, agentSessionId?: string, model?: string, executionInstanceId?: string): boolean {
    const inst = byId(instanceId);
    if (!inst || inst.sessions.some((s) => s.alias === alias && !s.archived)) return false;
    const active = inst.sessions.filter((s) => !s.archived);
    const archived = inst.sessions.filter((s) => s.archived);
    const optimisticRow: SessionRow = {
      alias,
      agent,
      workspace,
      transportSession: "",
      running: false,
      archived: false,
      creating: true,
      creatingSince: Date.now(),
      ...(agentSessionId ? { native: true } : {}),
      ...(executionInstanceId && executionInstanceId !== instanceId ? { executionInstanceId } : {}),
    };
    inst.sessions = [...active, optimisticRow, ...archived];
    void createSession(instanceId, alias, agent, workspace, agentSessionId, model, executionInstanceId).catch((e) => {
      const row = byId(instanceId)?.sessions.find((s) => s.alias === alias);
      if (row?.creating) {
        row.creating = false;
        row.createError = e instanceof Error ? e.message : "create failed";
      }
    });
    return true;
  }

  // Drop an optimistic row the user dismissed (still creating, or failed). Guarded so a
  // real session that has since materialised (creating/createError cleared) is never
  // removed — if the RPC actually succeeded, the genuine row stays in the list.
  function cancelSessionCreation(instanceId: string, alias: string): void {
    const inst = byId(instanceId);
    if (inst) inst.sessions = inst.sessions.filter((s) => !(s.alias === alias && (s.creating || s.createError)));
  }

  // The agent-native (acpx-owned) sessions available to attach for a given agent +
  // workspace — the source list for the add-session dialog's "native" picker.
  async function listNativeSessions(instanceId: string, agent: string, workspace: string): Promise<NativeSessionDto[]> {
    const { sessions } = unwrap(await api.rpc<{ sessions: NativeSessionDto[] }>(instanceId, "control.sessions.native.list", { agent, workspace }));
    return sessions;
  }

  const routerAvailabilityById = ref<Record<string, RouterAvailability | { status: "loading" }>>({});

  function routerAvailabilityFor(instanceId: string): RouterAvailability | { status: "loading" } {
    return routerAvailabilityById.value[instanceId] ?? { status: "loading" };
  }

  /** The one degradation mapping every router read path lands on, so a failed read
   *  never becomes a fake `ready` (or a boolean). */
  function routerReadFailure(error: unknown): RouterAvailability {
    const message = error instanceof Error ? error.message : "";
    if (message.includes("newer connector")) {
      return {
        status: "unsupported",
        configPath: ROUTER_CONFIG_PATH,
        reason: { code: "not-advertised", message: "This instance does not advertise automatic collaboration." },
      };
    }
    if (message.includes("router availability")) {
      return {
        status: "failed",
        configPath: ROUTER_CONFIG_PATH,
        reason: { code: "malformed-capabilities", message: "The router availability read was not a recognized state." },
      };
    }
    return {
      status: "failed",
      configPath: ROUTER_CONFIG_PATH,
      reason: { code: "read-failed", message: "The router availability read failed." },
    };
  }

  /** Mirror a resolved availability into the composer-facing map so the Group
   *  composer's automatic option converges without waiting for its event. */
  function publishRouterAvailability(instanceId: string, availability: RouterAvailability): void {
    routerAvailabilityById.value = {
      ...routerAvailabilityById.value,
      [instanceId]: availability,
    };
  }

  async function loadRouterAvailability(instanceId: string): Promise<void> {
    try {
      const raw = unwrap(await api.rpc(instanceId, "control.conversations.router.get", {}));
      publishRouterAvailability(instanceId, parseRouterAvailability(raw));
    } catch (error) {
      publishRouterAvailability(instanceId, routerReadFailure(error));
    }
  }

  /** One panel per instance, keyed by id; the dialog reads it through
   *  {@link routerPanelFor}. */
  const routerPanelById = ref<Record<string, RouterPanelModel>>({});

  function routerPanelFor(instanceId: string): RouterPanelModel {
    return routerPanelById.value[instanceId] ?? { phase: "loading" };
  }

  function storeRouterPanel(instanceId: string, panel: RouterPanelModel): void {
    routerPanelById.value = { ...routerPanelById.value, [instanceId]: panel };
  }

  /** Land a parsed state as an editable panel and mirror its availability. */
  function applyRouterState(instanceId: string, state: ConversationRouterState): void {
    storeRouterPanel(instanceId, {
      phase: "editable",
      availability: state.availability,
      config: state.config,
      save: { kind: "idle" },
    });
    publishRouterAvailability(instanceId, state.availability);
  }

  /**
   * Read the router section for the instance dialog. `.update` with an empty
   * payload is a pure read that answers with the persisted config, so the form
   * can show what is already configured. An older daemon answers `unknown-type`
   * for it; `.get` still carries the real availability, so fall back to that and
   * render the section read-only with an upgrade notice. Any other failure
   * degrades exactly like every other router read.
   */
  async function loadRouterPanel(instanceId: string): Promise<void> {
    // A re-read never clears an open form. The loading phase is only stored while
    // nothing has been read for this instance yet.
    if (!routerPanelById.value[instanceId]) storeRouterPanel(instanceId, { phase: "loading" });
    let notice = "";
    let availability: RouterAvailability;
    try {
      const raw = unwrap(await api.rpc(instanceId, "control.conversations.router.update", {}));
      applyRouterState(instanceId, parseConversationRouterState(raw));
      return;
    } catch (error) {
      availability = routerReadFailure(error);
      // An older daemon answers `unknown-type` for `.update`, which `unwrap` turns
      // into the upgrade hint; `.get` still carries the real availability.
      if (error instanceof Error && error.message.includes("newer connector")) {
        notice = ROUTER_UPGRADE_NOTICE;
        try {
          availability = parseRouterAvailability(
            unwrap(await api.rpc(instanceId, "control.conversations.router.get", {})),
          );
        } catch (fallbackError) {
          availability = routerReadFailure(fallbackError);
          notice = "";
        }
      }
    }
    storeRouterPanel(instanceId, { phase: "read-only", availability, notice });
    publishRouterAvailability(instanceId, availability);
  }

  /**
   * Write a patch to the router section and store the state the daemon answers
   * with. A rejected RPC leaves the previous panel in place. The caller marks the
   * failure so the form keeps the user's draft and the daemon's reason stays
   * visible.
   */
  async function saveRouterPanel(
    instanceId: string,
    patch: ConversationRouterUpdatePayload,
  ): Promise<ConversationRouterState> {
    const raw = unwrap(await api.rpc(instanceId, "control.conversations.router.update", patch));
    const state = parseConversationRouterState(raw);
    applyRouterState(instanceId, state);
    return state;
  }

  /** Mark a write in flight or failed without touching the stored config, so a
   *  failed save keeps the last known state and the user's draft. */
  function setRouterSaveState(instanceId: string, save: RouterSaveState): void {
    const current = routerPanelById.value[instanceId];
    if (current?.phase !== "editable") return;
    storeRouterPanel(instanceId, { ...current, save });
  }

  /**
   * Flip the automatic-collaboration switch. The write goes through the same
   * `.update` RPC the form uses, so the panel and the Group composer converge on
   * the state the daemon resolved instead of the state the user asked for. A
   * rejected RPC propagates and leaves the previous state in place.
   */
  async function setRouterEnabled(instanceId: string, enabled: boolean): Promise<RouterAvailability> {
    const state = await saveRouterPanel(instanceId, { enabled });
    return state.availability;
  }

  // --- Jev routing settings (one panel per instance, same shape as the router panel) ---

  const jevPanelById = ref<Record<string, JevPanelModel>>({});

  function jevPanelFor(instanceId: string): JevPanelModel {
    return jevPanelById.value[instanceId] ?? { phase: "loading" };
  }

  function storeJevPanel(instanceId: string, panel: JevPanelModel): void {
    jevPanelById.value = { ...jevPanelById.value, [instanceId]: panel };
  }

  /** Land a parsed settings view as an editable panel. */
  function applyJevSettings(instanceId: string, settings: JevSettingsDto): void {
    const current = jevPanelById.value[instanceId];
    // A re-read never clears an in-flight test result or a failed save the user
    // still needs to see; only the settings themselves are replaced.
    storeJevPanel(instanceId, current?.phase === "editable"
      ? { ...current, settings }
      : { phase: "editable", settings, save: { kind: "idle" }, test: { kind: "idle" } });
  }

  /**
   * Read the instance's Jev settings. An older daemon answers `unknown-type`;
   * the section then renders read-only with the upgrade notice instead of a
   * form that cannot save. Any other failure degrades the same way, so a failed
   * read never pretends a key is configured.
   */
  async function loadJevSettings(instanceId: string): Promise<void> {
    if (!jevPanelById.value[instanceId]) storeJevPanel(instanceId, { phase: "loading" });
    try {
      const raw = unwrap(await api.rpc(instanceId, "control.jev.get", {}));
      applyJevSettings(instanceId, parseJevSettings(raw));
    } catch (error) {
      const notice = error instanceof Error && error.message.includes("newer connector")
        ? JEV_UPGRADE_NOTICE
        : "";
      storeJevPanel(instanceId, { phase: "read-only", notice });
    }
  }

  /** Write a patch and store the masked view the daemon answers with. A rejected
   *  RPC propagates; the caller marks the failure so the draft survives. */
  async function saveJevSettings(instanceId: string, patch: JevUpdatePayload): Promise<JevSettingsDto> {
    const raw = unwrap(await api.rpc(instanceId, "control.jev.update", patch));
    const settings = parseJevSettings(raw);
    applyJevSettings(instanceId, settings);
    return settings;
  }

  /** Mark a write in flight or failed without touching the stored settings. */
  function setJevSaveState(instanceId: string, save: JevSaveState): void {
    const current = jevPanelById.value[instanceId];
    if (current?.phase !== "editable") return;
    storeJevPanel(instanceId, { ...current, save });
  }

  /** Mark the connection test in flight or settled. */
  function setJevTestState(instanceId: string, test: JevTestState): void {
    const current = jevPanelById.value[instanceId];
    if (current?.phase !== "editable") return;
    storeJevPanel(instanceId, { ...current, test });
  }

  /**
   * Live connection test. `apiKey` tests a key the user typed but has not saved
   * yet; omitted uses the stored key. The answer is the daemon's classified
   * result — the web maps codes to copy, never to a guessed cause.
   */
  async function testJevConnection(instanceId: string, apiKey?: string): Promise<JevTestResult> {
    setJevTestState(instanceId, { kind: "testing" });
    try {
      const raw = unwrap(await api.rpc(instanceId, "control.jev.test", { ...(apiKey ? { apiKey } : {}) }));
      const result = parseJevTestResult(raw);
      setJevTestState(instanceId, result.ok
        ? { kind: "ok", latencyMs: result.latencyMs }
        : { kind: "failed", code: result.code, message: result.message });
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setJevTestState(instanceId, { kind: "failed", code: "network", message });
      throw error;
    }
  }

  const agentCapabilityCache = new Map<string, {
    instanceId: string;
    state: AgentCapabilityState;
    expiresAt: number;
  }>();
  const agentCapabilityInflight = new Map<string, {
    instanceId: string;
    request: Promise<AgentCapabilityState>;
  }>();
  // Per-scope re-read generations. Dialogs watch their own scope's epoch so an
  // invalidation re-reads exactly the dialogs it touches.
  const capabilityEpochs = ref<Record<string, number>>({});

  /** Narrow an invalidation to one capability scope. botId narrows exact-only
   *  when present; an event without one covers every botId of the scope.
   *  Waking rides along: a dialog showing an error or an uncached
   *  failed-refresh list has nothing to drop, but it still needs the re-read
   *  an invalidation promises to open dialogs. */
  function invalidateAgentCapabilities(instanceId?: string, scope?: { agent?: string; workspace?: string; botId?: string }): void {
    for (const entries of [agentCapabilityCache, agentCapabilityInflight]) {
      for (const [key, entry] of entries) {
        if (instanceId === undefined || capabilityScopeMatches(key, entry.instanceId, instanceId, scope)) {
          entries.delete(key);
        }
      }
    }
    wakeCapabilityScope(instanceId, scope);
  }

  function capabilityScopeMatches(key: string, entryInstanceId: string, instanceId: string, scope?: { agent?: string; workspace?: string; botId?: string }): boolean {
    if (entryInstanceId !== instanceId) return false;
    if (!scope) return true;
    try {
      const parsed = JSON.parse(key) as [string, string, string, string | null];
      if (parsed[1] !== scope.agent || parsed[2] !== scope.workspace) return false;
      return scope.botId === undefined || (parsed[3] ?? undefined) === scope.botId;
    } catch {
      return false;
    }
  }

  /** Re-read generation for one capability scope. Dialogs watch this and
   *  re-read when an invalidation touches exactly their scope. */
  function capabilityEpochFor(instanceId: string, agent: string, workspace: string, botId?: string, executionInstanceId?: string): number {
    return capabilityEpochs.value[capabilityKey(instanceId, { agent, workspace, botId, ...(executionInstanceId ? { instanceId: executionInstanceId } : {}) })] ?? 0;
  }

  /**
   * Move the epochs of every watched scope, so open dialogs re-read. Waking
   * covers scopes with no live cache entry too: a dialog showing an error or
   * an uncached failed-refresh list has nothing to drop, but it still needs
   * the re-read a settled background refresh promises.
   */
  function wakeCapabilityScope(instanceId?: string, scope?: { agent?: string; workspace?: string; botId?: string }): void {
    // Only scopes a read has registered can have a watching dialog; unknown
    // keys stay untouched.
    for (const key of Object.keys(capabilityEpochs.value)) {
      try {
        const parsed = JSON.parse(key) as [string, string, string, string | null];
        if (instanceId !== undefined && parsed[0] !== instanceId) continue;
        if (scope?.agent !== undefined && scope?.workspace !== undefined) {
          if (parsed[1] !== scope.agent || parsed[2] !== scope.workspace) continue;
          if (scope.botId !== undefined && (parsed[3] ?? undefined) !== scope.botId) continue;
        }
        capabilityEpochs.value[key] = (capabilityEpochs.value[key] ?? 0) + 1;
      } catch {
        // A key this store did not write never matches; leave it alone.
      }
    }
  }

  // The daemon alone knows the adapter/auth fingerprint. This key only coalesces
  // UI reads; form reloads/events invalidate it and unobserved changes expire it.
  const capabilityKey = (instanceId: string, input: {
    agent: string;
    workspace: string;
    botId?: string;
    instanceId?: string;
  }): string => JSON.stringify([instanceId, input.agent, input.workspace, input.botId ?? null, input.instanceId ?? null]);

  async function getAgentCapabilities(
    instanceId: string,
    input: { agent: string; workspace: string; botId?: string; probe?: boolean; instanceId?: string },
  ): Promise<AgentCapabilityState> {
    const key = capabilityKey(instanceId, input);
    // Every read scope owns a generation from birth, so a later invalidation
    // wakes exactly the dialogs watching it — even when the answer was never
    // cached and there was nothing to drop.
    if (!(key in capabilityEpochs.value)) capabilityEpochs.value[key] = 0;
    if (!input.probe) {
      const pending = agentCapabilityInflight.get(key);
      if (pending) return pending.request;
      const cached = agentCapabilityCache.get(key);
      if (cached && cached.expiresAt > Date.now()) return cached.state;
    }
    const request = fetchAgentCapabilities(instanceId, input);
    const entry = { instanceId, request };
    agentCapabilityInflight.set(key, entry);
    try {
      const state = await request;
      if (agentCapabilityInflight.get(key) === entry) {
        if (state.status === "ready" && !state.reason) {
          agentCapabilityCache.set(key, { instanceId, state, expiresAt: Date.now() + 60_000 });
        } else if (state.status === "ready") {
          // A probe that failed over a saved list is a transient warning, not a
          // verified snapshot; the next read must reach the daemon again.
          agentCapabilityCache.delete(key);
        }
      }
      return state;
    } finally {
      if (agentCapabilityInflight.get(key) === entry) agentCapabilityInflight.delete(key);
    }
  }

  async function fetchAgentCapabilities(
    instanceId: string,
    input: { agent: string; workspace: string; botId?: string; probe?: boolean; instanceId?: string },
  ): Promise<AgentCapabilityState> {
    const fetchedAt = new Date().toISOString();
    try {
      const raw = unwrap(await api.rpc(instanceId, "control.agents.capabilities.get", {
        agent: input.agent,
        workspace: input.workspace,
        ...(input.botId ? { botId: input.botId } : {}),
        ...(input.probe ? { probe: true } : {}),
        ...(input.instanceId && input.instanceId !== instanceId ? { instanceId: input.instanceId } : {}),
      }));
      return parseAgentCapabilityState(raw);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("newer connector")) {
        return unsupportedCapability(
          { code: "probe-unavailable", message },
          "Rebuild and reconnect the relay channel on that instance.",
          { fetchedAt },
        );
      }
      return errorCapability(
        { code: "transport", message },
        "Retry. An old or failed response is not an empty model list.",
        { fetchedAt },
      );
    }
  }

  async function removeSession(instanceId: string, alias: string): Promise<void> {
    // unwrap: a connector-side business error arrives as HTTP 200 {error:…} —
    // without this the purge below would run on a failed removal.
    unwrap(await api.rpc(instanceId, "control.sessions.remove", { alias }));
    // Event-driven tail-cache purge (spec #205): a removed session must never
    // resurface as a ghost transcript from the cache. Routed through the chat
    // store so a pending debounced write-back targeting it is cancelled too.
    useChatStore().purgeTailCache(instanceId, alias);
    const user = useAuthStore().account?.username;
    if (user) await dropSessionViewSnapshots(user, instanceId, alias);
    await loadSessions(instanceId);
  }

  async function archiveSession(instanceId: string, alias: string): Promise<void> {
    // Optimistic archived flag: the connector's archive RPC returns {} without the
    // updated row, and core's `sessions-changed` only triggers a refetch — nothing
    // else flips the local row. Marking it here (rolling back on failure, mirroring
    // chat.send's warm/archived optimistic clear) lets the post-archive
    // loadSessions replace recognize the selected row as archived and retain it,
    // instead of dropping it from the active list mid-transition.
    const sessionRow = byId(instanceId)?.sessions.find((s) => s.alias === alias);
    const prevArchived = sessionRow?.archived === true;
    const prevArchivedAt = sessionRow?.archivedAt;
    if (sessionRow) {
      sessionRow.archived = true;
      // Provisional archivedAt keeps the newly-slept row FIRST under the
      // sidebar's archivedLast() sort instead of sinking to the bottom until
      // the authoritative refresh delivers the server timestamp.
      if (!sessionRow.archivedAt) sessionRow.archivedAt = new Date().toISOString();
      // Move the row into any LOADED per-group sleeping page in the same tick so the
      // grouped sidebar shows it as sleeping immediately (no remove-then-reappear).
      // On failure the rollback below undoes both flips.
      handOffRowToGroups(instanceId, sessionRow, true);
    }
    try {
      // unwrap: a connector business error (e.g. session-missing, still draining)
      // arrives as HTTP 200 {error:…} and must also trigger the rollback below.
      unwrap(await api.rpc(instanceId, "control.sessions.archive", { alias }));
    } catch (error) {
      if (sessionRow && !prevArchived) {
        sessionRow.archived = false;
        sessionRow.archivedAt = prevArchivedAt;
        // Mirror the rollback: pull the row back out of any loaded group page so
        // the sidebar returns to its pre-archive state.
        takeRowFromGroups(instanceId, alias);
      }
      throw error;
    }
    // No cache purge: a sleeping session stays resumable, and its cached tail
    // lets waking it paint instantly.
    await loadSessions(instanceId);
    if (byId(instanceId)?.archivedSessionsLoaded) await loadArchivedSessions(instanceId);
    refreshLoadedGroupArchivedSessions(instanceId);
  }

  async function unarchiveSession(instanceId: string, alias: string): Promise<void> {
    // Wake is also optimistic-first: pull the row out of any LOADED per-group page
    // and re-insert it into the active list in the same tick, so the grouped sidebar
    // moves it between sections in one render instead of remove-then-reappear.
    const inst = byId(instanceId);
    const woken = takeRowFromGroups(instanceId, alias);
    if (inst && woken) {
      woken.archived = false;
      if (!inst.sessions.some((s) => s.alias === alias)) inst.sessions = [woken, ...inst.sessions];
    }
    try {
      unwrap(await api.rpc(instanceId, "control.sessions.unarchive", { alias }));
      if (inst && woken) woken.archived = false; // confirm the optimistic flip
    } catch (error) {
      // Roll back both halves: out of the active list, back into the group pages
      // with its sleeping state intact.
      if (inst && woken) {
        if (!woken.archived) woken.archived = true;
        handOffRowToGroups(instanceId, woken, true);
        inst.sessions = inst.sessions.filter((s) => s.alias !== alias);
      }
      throw error;
    }
    if (inst?.archivedSessionsLoaded) await loadArchivedSessions(instanceId);
    else await loadSessions(instanceId);
    refreshLoadedGroupArchivedSessions(instanceId);
  }

  // The display label lives in core session state. Update the local row before the
  // RPC settles so Enter has immediate visual feedback; a failed request restores
  // the previous value only when this optimistic value is still current.
  async function renameSession(instanceId: string, alias: string, displayName: string): Promise<void> {
    const trimmed = displayName.trim();
    const row = byId(instanceId)?.sessions.find((s) => s.alias === alias);
    const previousDisplayName = row?.displayName;
    const nextDisplayName = trimmed || undefined;
    const key = sessionRenameKey(instanceId, alias);
    const revision = ++sessionRenameRevision;
    const existingPending = pendingSessionRenames.get(key);
    if (existingPending) {
      existingPending.latestRevision = revision;
      existingPending.desiredDisplayName = nextDisplayName;
    } else {
      pendingSessionRenames.set(key, {
        latestRevision: revision,
        confirmedRevision: 0,
        desiredDisplayName: nextDisplayName,
        confirmedDisplayName: previousDisplayName,
      });
    }
    if (row) row.displayName = nextDisplayName;

    const execute = async (): Promise<void> => {
      try {
        unwrap(await api.rpc(instanceId, "control.sessions.rename", { alias, displayName: trimmed }));
        const pending = pendingSessionRenames.get(key);
        if (!pending) return;
        pending.confirmedDisplayName = nextDisplayName;
        pending.confirmedRevision = revision;
        if (pending.latestRevision === revision) {
          // Keep the optimistic overlay until a list request started after this
          // successful write confirms the same value. This prevents a list that
          // was already in flight from repainting the old display name.
          await loadSessions(instanceId).catch(() => {});
        }
      } catch (error) {
        const pending = pendingSessionRenames.get(key);
        if (pending?.latestRevision === revision) {
          pendingSessionRenames.delete(key);
          const current = byId(instanceId)?.sessions.find((s) => s.alias === alias);
          if (current && current.displayName === nextDisplayName) current.displayName = pending.confirmedDisplayName;
        }
        throw error;
      }
    };

    // Preserve request order for repeated renames of one session, while keeping
    // different sessions independent. The first request starts synchronously so
    // existing callers still observe the RPC in the same turn.
    const previousTail = sessionRenameTails.get(key);
    const operation = previousTail
      ? previousTail.catch(() => {}).then(execute)
      : execute();
    sessionRenameTails.set(key, operation);
    const cleanup = () => {
      if (sessionRenameTails.get(key) === operation) sessionRenameTails.delete(key);
    };
    void operation.then(cleanup, cleanup);
    await operation;
  }

  // The instance name lives solely in the relay DB (not on the connector), so this
  // is a plain relay HTTP PATCH — no control RPC. On success we mutate the local
  // view so the sidebar/dialog reflect the new name without a full reload.
  async function renameInstance(id: string, name: string): Promise<void> {
    await api.patch(`/api/instances/${id}`, { name });
    const inst = byId(id);
    if (inst) inst.name = name;
  }

  function applyEvent(event: WebServerEvent): void {
    // The future agent-capabilities-changed discriminant is not in the
    // generated union yet; read it through unknown so the guard below narrows
    // without collapsing to never.
    const innerEvent: unknown = event.kind === "control-event" ? event.event : undefined;
    if (event.kind === "instance-status") {
      invalidateAgentCapabilities(event.instanceId);
      const inst = byId(event.instanceId);
      // A freshly paired instance connects before this tab has ever listed it.
      // instance-status is account-wide, so this is the first proof it exists:
      // re-list instead of dropping the event on an unknown id. The add-instance
      // dialog waits on exactly this arrival.
      if (!inst) {
        if (event.online) void loadInstances().catch(() => {});
      }
      if (inst) {
        inst.online = event.online;
        // An instance that just came online needs its sessions fetched regardless of
        // prior state (auto-load covers instances that were offline at mount too).
        if (event.online) {
          void loadSessions(event.instanceId).catch(() => {});
          refreshLoadedGroupArchivedSessions(event.instanceId);
          if (terminalSettingsById.value[event.instanceId]) void loadTerminalSettings(event.instanceId, { force: true }).catch(() => {});
          if (filesSettingsById.value[event.instanceId]) void loadFilesSettings(event.instanceId, { force: true }).catch(() => {});
        }
      }
    } else if (event.kind === "control-event" && (event.event.type === "sessions-changed" || event.event.type === "turn-finished" || event.event.type === "session-agent-switch")) {
      const e = event.event;
      if ("sessionAlias" in e && typeof e.sessionAlias === "string") {
        applySessionSwitchSnapshot(event.instanceId, e.sessionAlias, {
          ...(e.consumedRevision !== undefined ? { consumedRevision: e.consumedRevision } : {}),
          ...("pendingSwitch" in e && e.pendingSwitch ? { pendingSwitch: e.pendingSwitch } : {}),
          ...("effectiveTarget" in e && e.effectiveTarget ? { effectiveTarget: e.effectiveTarget } : {}),
          ...(e.type === "session-agent-switch" ? { effectiveTarget: e.agentSwitch.toTarget } : {}),
        });
      }
      if (e.type === "sessions-changed") {
        const inst = byId(event.instanceId);
        if (inst?.sessionsLoaded) void loadSessions(event.instanceId).catch(() => {});
        if (inst?.archivedSessionsLoaded) void loadArchivedSessions(event.instanceId).catch(() => {});
        if (inst) refreshLoadedGroupArchivedSessions(event.instanceId);
      }
    } else if (event.kind === "control-event" && event.event.type === "workspaces-changed") {
      invalidateAgentCapabilities(event.instanceId);
      // A workspace was added/removed/edited on the instance (e.g. `xacpx workspace add`
      // from the terminal) — re-fetch so the file browser + create-session form reflect it.
      void loadWorkspaces(event.instanceId).catch(() => {});
    } else if (event.kind === "control-event" && event.event.type === "bots-changed") {
      invalidateAgentCapabilities(event.instanceId);
    } else if (event.kind === "control-event" && isCapabilitiesChangedEvent(innerEvent)) {
      // Design 11.2: a background refresh settled for one agent + workspace.
      // The daemon does not emit this yet, so this arm is forward defense: it
      // drops exactly the named scope and wakes exactly its dialogs. A payload
      // without a usable agent + workspace is ignored, never widened.
      const { agent, workspace, botId } = innerEvent;
      if (typeof agent === "string" && agent.trim() && typeof workspace === "string" && workspace.trim()) {
        invalidateAgentCapabilities(event.instanceId, {
          agent,
          workspace,
          ...(typeof botId === "string" && botId.trim() ? { botId } : {}),
        });
      }
    } else if (event.kind === "control-event" && event.event.type === "conversation-router-changed") {
      // Automatic collaboration was switched on another client/surface — re-read so the
      // composer's automatic target and the instance dialog's panel converge. The panel
      // is only re-read once a dialog has asked for it, so a client with no dialog
      // open still pays the single `.get`. A Jev settings write re-resolves the
      // router and emits this same event, so the Jev panel re-reads here too.
      void loadRouterAvailability(event.instanceId).catch(() => {});
      if (routerPanelById.value[event.instanceId]) void loadRouterPanel(event.instanceId).catch(() => {});
      if (jevPanelById.value[event.instanceId]) void loadJevSettings(event.instanceId).catch(() => {});
      if (terminalSettingsById.value[event.instanceId]) void loadTerminalSettings(event.instanceId, { force: true }).catch(() => {});
      if (filesSettingsById.value[event.instanceId]) void loadFilesSettings(event.instanceId, { force: true }).catch(() => {});
    } else if (event.kind === "agent-directory") {
      agentDirectory.value = event.endpoints;
    }
  }

  function byId(id: string): InstanceView | undefined {
    return instances.value.find((i) => i.id === id);
  }
  /** Resolve a session row by alias across EVERY list the dashboard keeps it in:
   *  the active list AND per-group sleeping pages. Sleeping rows deliberately live
   *  outside `sessions` (grouped sidebar), and flat-mode archive can drop the
   *  selected row entirely until a full snapshot loads — consumers that must keep
   *  working while a sleeping session is selected (chat header/avatar, driver)
   *  resolve through here instead of `inst.sessions.find`. */
  function findSessionRow(instanceId: string, alias: string): SessionRow | undefined {
    const inst = byId(instanceId);
    if (!inst) return undefined;
    const active = inst.sessions.find((s) => s.alias === alias);
    if (active) return active;
    for (const state of Object.values(inst.groupArchived ?? {})) {
      const row = state.sessions.find((s) => s.alias === alias);
      if (row) return row;
    }
    return undefined;
  }

  return { agentDirectory, loadAgentDirectory, instances, groupModes, groupModeFor, setGroupMode, loadInstances, loadSessions, loadMoreSessions, loadSessionsForOnlineInstances, loadArchivedSessions, loadGroupArchivedSessions, refreshLoadedGroupArchivedSessions, loadWorkspaces, loadFormOptions, loadAgentCatalog, loadExecutionAgents, executionDriver, sessionDriver, createWorkspace, createAgent, removeAgent, removeWorkspace, createSession, beginSessionCreation, cancelSessionCreation, listNativeSessions, getAgentCapabilities, capabilityEpochFor, routerAvailabilityById, routerAvailabilityFor, loadRouterAvailability, routerPanelFor, loadRouterPanel, saveRouterPanel, setRouterSaveState, setRouterEnabled, jevPanelById, jevPanelFor, loadJevSettings, saveJevSettings, setJevSaveState, setJevTestState, testJevConnection, terminalSettingsFor, loadTerminalSettings, updateTerminalSettings, filesSettingsFor, loadFilesSettings, updateFilesSettings, removeSession, archiveSession, unarchiveSession, renameSession, forkSession, forkSessionAtNode, forkSessionAtAgent, renameInstance, applyEvent, byId, findSessionRow, writeSessionPendingSwitch, resetSessionSwitches, applySessionSwitchSnapshot };
});

/** The instances store's public shape, named for consumers (tests, helpers). */
export type InstanceStore = ReturnType<typeof useInstancesStore>;
