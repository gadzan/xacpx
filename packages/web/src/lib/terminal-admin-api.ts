import { isPluginUnavailable, type PluginApiResult, type PluginRpcCaller } from "./bot-group-api";

/**
 * Wave 4B plugin surface: persisted terminal viewers and instance administration.
 *
 * Both plugins are optional. Every call reports "unavailable" separately from a
 * real failure so the workbench can fall back to the core terminal RPCs or hide
 * an admin affordance instead of pretending a failed write succeeded.
 */
// DEV-022 B: both historical fragments now register inside their domains
// (terminal-session inside plugin-terminal, instance-admin inside
// plugin-workspaces); aliases keep the exported names meaningful.
export const TERMINAL_SESSION_PLUGIN_ID = "plugin-terminal";
export const INSTANCE_ADMIN_PLUGIN_ID = "plugin-workspaces";

export interface TerminalSessionInfo {
  id: string;
  sessionId: string;
  terminalId: string;
  cwd: string;
  alive: boolean;
  viewerCount: number;
  controllerId?: string;
  bufferBytes: number;
  threadId?: string;
  createdAt?: string;
}

export interface TerminalAttachResult {
  sessionId: string;
  terminalId: string;
  buffer: string;
  replay: string;
  lastSeq: number;
  truncated: boolean;
  viewerId: string;
  viewers: string[];
  viewerCount: number;
  controllerId?: string;
  canWrite: boolean;
}

export interface TerminalReplayResult {
  sessionId: string;
  buffer: string;
  truncated: boolean;
  bufferBytes: number;
  lastSeq: number;
}

export interface TerminalTakeoverResult {
  sessionId: string;
  controllerId: string;
  previousControllerId?: string;
  viewers: string[];
  viewerCount: number;
  canWrite: boolean;
}

export interface TerminalDetachResult {
  sessionId: string;
  viewerId: string;
  detached: boolean;
  viewers: string[];
  viewerCount: number;
  controllerId?: string;
}

export type TerminalCloseOutcome = "closed" | "still-watched" | "absent" | "close-failed";

export interface TerminalCloseIfUnwatchedResult {
  sessionId: string;
  viewerId?: string;
  detached: boolean;
  viewers: string[];
  viewerCount: number;
  controllerId?: string;
  closed: boolean;
  outcome: TerminalCloseOutcome;
  error?: string;
}

/** Enough information to retry releasing a terminal after a failed close. */
export interface TerminalCloseHandle {
  kind: "plugin" | "core";
  instanceId: string;
  terminalId: string;
  viewerId?: string;
}

export type TerminalReleaseResult =
  | {
      ok: true;
      outcome: "closed" | "still-watched" | "absent" | "nothing";
      closed: boolean;
      viewerCount?: number;
      viewers?: string[];
      controllerId?: string;
    }
  | {
      ok: false;
      outcome: "close-failed" | "unavailable" | "failed";
      error: string;
      retryable: true;
      handle: TerminalCloseHandle;
    };

export interface TerminalCleanupFailure {
  handle: TerminalCloseHandle;
  outcome: "close-failed" | "unavailable" | "failed";
  error: string;
}

export interface TerminalCleanupResult {
  closed: number;
  stillWatched: number;
  absent: number;
  failures: TerminalCleanupFailure[];
  lookupError?: string;
  lookupUnavailable?: boolean;
}

export interface DirectoryEntry {
  name: string;
  path: string;
  isDir: boolean;
  readable: boolean;
}

export interface DirectoryBrowseResult {
  currentPath: string;
  parentPath?: string;
  home: string;
  roots: string[];
  entries: DirectoryEntry[];
  truncated: boolean;
}

export interface AdminAgent {
  name: string;
  driver: string;
  command?: string;
  argv?: string[];
  env?: Record<string, string>;
  model?: string;
  settingsPolicy?: "provider-only" | "isolated" | "full-user";
}

export interface AdminAgentTemplate {
  name: string;
  driver: string;
}

export interface AdminAgentsResult {
  agents: AdminAgent[];
  templates: AdminAgentTemplate[];
  catalog: AdminAgentTemplate[];
}

export interface AdminAgentUpsertInput {
  instanceId: string;
  name: string;
  template?: string;
  driver?: string;
  command?: string;
  args?: string[];
  argv?: string[];
  env?: Record<string, string>;
  model?: string;
  settingsPolicy?: "provider-only" | "isolated" | "full-user";
}

export interface FeatureSnapshot {
  permissionMode: "approve-all" | "approve-reads" | "deny-all";
  remote: { enabled: boolean; allowedAgents: string[] };
  desktop: { enabled: boolean; available: boolean };
  terminal: { enabled: boolean; idleTimeoutSeconds: number; shell?: string };
  files: { writeEnabled: boolean };
}

export interface FeatureDiagnostic {
  available: boolean;
  configured: boolean;
  config: string;
  probe: string;
  status: string;
  detail: string;
}

export interface AdminFeaturesResult {
  features: FeatureSnapshot;
  diagnostics: { autoCollab: FeatureDiagnostic; jev: FeatureDiagnostic };
  restartRequired?: boolean;
}

export interface AdminFeaturesUpdateResult extends AdminFeaturesResult {
  updated?: boolean;
}

export type AutoUpdateRuntimeKind = "dev" | "unsupported" | "supported";
export type AutoUpdateBlockReason =
  | "disabled" | "dev" | "unsupported" | "not-available" | "applying"
  | "outside-update-window" | "busy" | "recent-busy" | "backoff";

export interface AutoUpdateWindow {
  startHour: number;
  durationHours: number;
}

export interface AutoUpdateSnapshot {
  enabled: boolean;
  window: AutoUpdateWindow | null;
  quietPeriodSeconds: number;
  runtime: AutoUpdateRuntimeKind;
  blockReason: AutoUpdateBlockReason | null;
  currentVersion: string;
  latestVersion: string | null;
}

export interface AutoUpdateUpdateInput {
  instanceId: string;
  autoUpdate: {
    enabled?: boolean;
    window?: AutoUpdateWindow | null;
    quietPeriodSeconds?: number;
  };
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function number(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

async function callPlugin<T>(
  caller: PluginRpcCaller,
  instanceId: string,
  name: string,
  input: Record<string, unknown>,
): Promise<PluginApiResult<T>> {
  try {
    return { ok: true, data: await caller.rpc<T>(name, input, { instanceId }) };
  } catch (error) {
    return { ok: false, unavailable: isPluginUnavailable(error), message: error instanceof Error ? error.message : String(error) };
  }
}

function normalizeSession(value: unknown): TerminalSessionInfo | null {
  const item = record(value);
  const terminalId = text(item?.terminalId) ?? text(item?.sessionId) ?? text(item?.id);
  if (!terminalId) return null;
  return {
    id: text(item?.id) ?? terminalId,
    sessionId: text(item?.sessionId) ?? terminalId,
    terminalId,
    cwd: text(item?.cwd) ?? "",
    alive: item?.alive !== false,
    viewerCount: Math.max(0, number(item?.viewerCount) ?? 0),
    ...(text(item?.controllerId) ? { controllerId: text(item?.controllerId)! } : {}),
    bufferBytes: Math.max(0, number(item?.bufferBytes) ?? 0),
    ...(text(item?.threadId) ? { threadId: text(item?.threadId)! } : {}),
    ...(text(item?.createdAt) ? { createdAt: text(item?.createdAt)! } : {}),
  };
}

export async function terminalSessions(
  caller: PluginRpcCaller,
  input: { instanceId: string; threadId?: string },
): Promise<PluginApiResult<{ sessions: TerminalSessionInfo[] }>> {
  const result = await callPlugin<{ sessions?: unknown }>(caller, input.instanceId, "plugin.terminal.sessions", { ...input });
  if (!result.ok) return result;
  return {
    ok: true,
    data: {
      sessions: Array.isArray(result.data?.sessions)
        ? result.data.sessions.map(normalizeSession).filter((entry): entry is TerminalSessionInfo => entry !== null)
        : [],
    },
  };
}

export async function terminalAttach(
  caller: PluginRpcCaller,
  input: { instanceId: string; sessionId?: string; terminalId?: string; viewerId: string; takeover?: boolean; maxBytes?: number },
): Promise<PluginApiResult<TerminalAttachResult>> {
  const result = await callPlugin<Record<string, unknown>>(caller, input.instanceId, "plugin.terminal.attach", { ...input });
  if (!result.ok) return result;
  const item = record(result.data);
  const sessionId = text(item?.sessionId) ?? input.sessionId ?? input.terminalId ?? "";
  const terminalId = text(item?.terminalId) ?? sessionId;
  if (!sessionId) return { ok: false, unavailable: false, message: "terminal attach returned no session" };
  const buffer = text(item?.buffer) ?? text(item?.replay) ?? "";
  return {
    ok: true,
    data: {
      sessionId,
      terminalId,
      buffer,
      replay: text(item?.replay) ?? buffer,
      // `lastSeq` is -1 while the PTY has produced no output yet (sequence 0
      // is the first real event). Never clamp it up to 0 here: the client
      // dedupes live output with `seq > lastSeq`, so 0 must stay reserved
      // for that first event or it renders zero times instead of once.
      lastSeq: number(item?.lastSeq) ?? -1,
      truncated: item?.truncated === true,
      viewerId: text(item?.viewerId) ?? input.viewerId,
      viewers: strings(item?.viewers),
      viewerCount: Math.max(0, number(item?.viewerCount) ?? strings(item?.viewers).length),
      ...(text(item?.controllerId) ? { controllerId: text(item?.controllerId)! } : {}),
      canWrite: item?.canWrite === true,
    },
  };
}

export async function terminalReplay(
  caller: PluginRpcCaller,
  input: { instanceId: string; sessionId?: string; terminalId?: string; maxBytes?: number },
): Promise<PluginApiResult<TerminalReplayResult>> {
  const result = await callPlugin<Record<string, unknown>>(caller, input.instanceId, "plugin.terminal.replay", { ...input });
  if (!result.ok) return result;
  const item = record(result.data);
  const sessionId = text(item?.sessionId) ?? input.sessionId ?? input.terminalId ?? "";
  if (!sessionId) return { ok: false, unavailable: false, message: "terminal replay returned no session" };
  return {
    ok: true,
    data: {
      sessionId,
      buffer: text(item?.buffer) ?? "",
      truncated: item?.truncated === true,
      bufferBytes: Math.max(0, number(item?.bufferBytes) ?? 0),
      // Same empty-buffer contract as attach: -1 means "nothing emitted yet".
      lastSeq: number(item?.lastSeq) ?? -1,
    },
  };
}

export async function terminalTakeover(
  caller: PluginRpcCaller,
  input: { instanceId: string; sessionId?: string; terminalId?: string; viewerId: string },
): Promise<PluginApiResult<TerminalTakeoverResult>> {
  const result = await callPlugin<Record<string, unknown>>(caller, input.instanceId, "plugin.terminal.takeover", { ...input });
  if (!result.ok) return result;
  const item = record(result.data);
  const sessionId = text(item?.sessionId) ?? input.sessionId ?? input.terminalId ?? "";
  const controllerId = text(item?.controllerId) ?? input.viewerId;
  if (!sessionId) return { ok: false, unavailable: false, message: "terminal takeover returned no session" };
  return {
    ok: true,
    data: {
      sessionId,
      controllerId,
      ...(text(item?.previousControllerId) ? { previousControllerId: text(item?.previousControllerId)! } : {}),
      viewers: strings(item?.viewers),
      viewerCount: Math.max(0, number(item?.viewerCount) ?? strings(item?.viewers).length),
      canWrite: item?.canWrite !== false,
    },
  };
}

export async function terminalDetach(
  caller: PluginRpcCaller,
  input: { instanceId: string; sessionId?: string; terminalId?: string; viewerId: string },
): Promise<PluginApiResult<Partial<TerminalDetachResult>>> {
  return callPlugin(caller, input.instanceId, "plugin.terminal.detach", { ...input });
}

export async function terminalCloseIfUnwatched(
  caller: PluginRpcCaller,
  input: { instanceId: string; sessionId?: string; terminalId?: string; viewerId?: string },
): Promise<PluginApiResult<TerminalCloseIfUnwatchedResult>> {
  const result = await callPlugin<Record<string, unknown>>(
    caller,
    input.instanceId,
    "plugin.terminal.closeIfUnwatched",
    { ...input },
  );
  if (!result.ok) return result;
  const item = record(result.data);
  const rawOutcome = text(item?.outcome);
  if (rawOutcome !== "closed" && rawOutcome !== "still-watched" && rawOutcome !== "absent" && rawOutcome !== "close-failed") {
    return { ok: false, unavailable: false, message: "terminal conditional close returned an invalid outcome" };
  }
  const viewers = strings(item?.viewers);
  const sessionId = text(item?.sessionId) ?? input.sessionId ?? input.terminalId ?? "";
  if (!sessionId) {
    return { ok: false, unavailable: false, message: "terminal conditional close returned no session" };
  }
  return {
    ok: true,
    data: {
      sessionId,
      ...(text(item?.viewerId) ?? input.viewerId ? { viewerId: text(item?.viewerId) ?? input.viewerId } : {}),
      detached: item?.detached === true,
      viewers,
      viewerCount: Math.max(0, number(item?.viewerCount) ?? viewers.length),
      ...(text(item?.controllerId) ? { controllerId: text(item?.controllerId)! } : {}),
      closed: item?.closed === true,
      outcome: rawOutcome,
      ...(text(item?.error) ? { error: text(item?.error)! } : {}),
    },
  };
}

/**
 * Release one terminal through its owning path. Shared/plugin terminals use
 * the plugin's synchronous conditional close; only a private core fallback is
 * closed through terminal.close. Failure returns the handle needed to retry.
 */
export async function releaseTerminalHandle(
  caller: PluginRpcCaller,
  handle: TerminalCloseHandle,
): Promise<TerminalReleaseResult> {
  if (handle.kind === "core") {
    try {
      const response = await caller.rpc<{ ok?: boolean; error?: string }>(
        "terminal.close",
        { instanceId: handle.instanceId, terminalId: handle.terminalId },
        { instanceId: handle.instanceId },
      );
      if (response?.ok === false) {
        return {
          ok: false,
          outcome: "failed",
          error: response.error || "Failed to close terminal",
          retryable: true,
          handle,
        };
      }
      return { ok: true, outcome: "closed", closed: true };
    } catch (error) {
      return {
        ok: false,
        outcome: "failed",
        error: error instanceof Error ? error.message : String(error),
        retryable: true,
        handle,
      };
    }
  }
  const result = await terminalCloseIfUnwatched(caller, {
    instanceId: handle.instanceId,
    sessionId: handle.terminalId,
    ...(handle.viewerId !== undefined ? { viewerId: handle.viewerId } : {}),
  });
  if (!result.ok) {
    return {
      ok: false,
      outcome: result.unavailable ? "unavailable" : "failed",
      error: result.message,
      retryable: true,
      handle,
    };
  }
  const data = result.data;
  if (data.outcome === "close-failed") {
    return {
      ok: false,
      outcome: "close-failed",
      error: data.error ?? "Failed to close terminal",
      retryable: true,
      handle,
    };
  }
  return {
    ok: true,
    outcome: data.outcome,
    closed: data.closed,
    viewerCount: data.viewerCount,
    viewers: data.viewers,
    ...(data.controllerId ? { controllerId: data.controllerId } : {}),
  };
}

export async function closeUnwatchedThreadTerminals(
  caller: PluginRpcCaller,
  input: { instanceId: string; threadId: string },
): Promise<TerminalCleanupResult> {
  const summary: TerminalCleanupResult = { closed: 0, stillWatched: 0, absent: 0, failures: [] };
  const result = await terminalSessions(caller, { instanceId: input.instanceId, threadId: input.threadId });
  if (!result.ok) {
    return {
      ...summary,
      ...(result.message ? { lookupError: result.message } : {}),
      lookupUnavailable: result.unavailable,
    };
  }
  for (const session of result.data.sessions) {
    if (session.threadId !== input.threadId || !session.alive) continue;
    const handle: TerminalCloseHandle = { kind: "plugin", instanceId: input.instanceId, terminalId: session.terminalId };
    const close = await terminalCloseIfUnwatched(caller, { instanceId: input.instanceId, sessionId: session.terminalId });
    if (!close.ok) {
      summary.failures.push({
        handle,
        outcome: close.unavailable ? "unavailable" : "failed",
        error: close.message,
      });
      continue;
    }
    if (close.data.outcome === "closed") summary.closed += 1;
    else if (close.data.outcome === "still-watched") summary.stillWatched += 1;
    else if (close.data.outcome === "absent") summary.absent += 1;
    else {
      summary.failures.push({
        handle,
        outcome: "close-failed",
        error: close.data.error ?? "Failed to close terminal",
      });
    }
  }
  return summary;
}

export async function terminalWrite(
  caller: PluginRpcCaller,
  input: { instanceId: string; sessionId?: string; terminalId?: string; viewerId: string; dataBase64: string },
): Promise<PluginApiResult<{ ok: boolean; sessionId?: string; viewerId?: string }>> {
  return callPlugin(caller, input.instanceId, "plugin.terminal.write", { ...input });
}

export async function terminalResize(
  caller: PluginRpcCaller,
  input: { instanceId: string; sessionId?: string; terminalId?: string; viewerId: string; cols: number; rows: number },
): Promise<PluginApiResult<{ ok: boolean; sessionId?: string; viewerId?: string }>> {
  return callPlugin(caller, input.instanceId, "plugin.terminal.resize", { ...input });
}

export async function browseDirectory(
  caller: PluginRpcCaller,
  input: { instanceId: string; path?: string },
): Promise<PluginApiResult<DirectoryBrowseResult>> {
  const result = await callPlugin<Record<string, unknown>>(caller, input.instanceId, "plugin.admin.browseDir", { ...input });
  if (!result.ok) return result;
  const item = record(result.data);
  const currentPath = text(item?.currentPath) ?? "";
  if (!currentPath) return { ok: false, unavailable: false, message: "directory browse returned no path" };
  const entries = Array.isArray(item?.entries)
    ? item.entries.flatMap((entry): DirectoryEntry[] => {
      const value = record(entry);
      const name = text(value?.name);
      const path = text(value?.path);
      if (!name || !path) return [];
      return [{ name, path, isDir: value?.isDir === true, readable: value?.readable !== false }];
    })
    : [];
  return {
    ok: true,
    data: {
      currentPath,
      ...(text(item?.parentPath) ? { parentPath: text(item?.parentPath)! } : {}),
      home: text(item?.home) ?? "",
      roots: strings(item?.roots),
      entries,
      truncated: item?.truncated === true,
    },
  };
}

function normalizeAgent(value: unknown): AdminAgent | null {
  const item = record(value);
  const name = text(item?.name);
  const driver = text(item?.driver);
  if (!name || !driver) return null;
  const env = record(item?.env);
  return {
    name,
    driver,
    ...(text(item?.command) ? { command: text(item?.command)! } : {}),
    ...(Array.isArray(item?.argv) ? { argv: strings(item.argv) } : {}),
    ...(env ? { env: Object.fromEntries(Object.entries(env).filter(([, entry]) => typeof entry === "string")) as Record<string, string> } : {}),
    ...(text(item?.model) ? { model: text(item?.model)! } : {}),
    ...(item?.settingsPolicy === "provider-only" || item?.settingsPolicy === "isolated" || item?.settingsPolicy === "full-user"
      ? { settingsPolicy: item.settingsPolicy }
      : {}),
  };
}

function normalizeTemplate(value: unknown): AdminAgentTemplate | null {
  const item = record(value);
  const name = text(item?.name);
  const driver = text(item?.driver) ?? name;
  return name && driver ? { name, driver } : null;
}

export async function adminAgents(
  caller: PluginRpcCaller,
  input: { instanceId: string },
): Promise<PluginApiResult<AdminAgentsResult>> {
  const result = await callPlugin<Record<string, unknown>>(caller, input.instanceId, "plugin.admin.agents.list", { ...input });
  if (!result.ok) return result;
  const agents = Array.isArray(result.data?.agents)
    ? result.data.agents.map(normalizeAgent).filter((entry): entry is AdminAgent => entry !== null)
    : [];
  const templates = Array.isArray(result.data?.templates)
    ? result.data.templates.map(normalizeTemplate).filter((entry): entry is AdminAgentTemplate => entry !== null)
    : [];
  const catalog = Array.isArray(result.data?.catalog)
    ? result.data.catalog.map(normalizeTemplate).filter((entry): entry is AdminAgentTemplate => entry !== null)
    : [];
  return { ok: true, data: { agents, templates, catalog } };
}

export async function upsertAdminAgent(
  caller: PluginRpcCaller,
  input: AdminAgentUpsertInput,
): Promise<PluginApiResult<{ agent: AdminAgent }>> {
  const result = await callPlugin<Record<string, unknown>>(caller, input.instanceId, "plugin.admin.agents.upsert", { ...input });
  if (!result.ok) return result;
  const agent = normalizeAgent(result.data?.agent);
  return agent ? { ok: true, data: { agent } } : { ok: false, unavailable: false, message: "agent update returned no agent" };
}

export async function removeAdminAgent(
  caller: PluginRpcCaller,
  input: { instanceId: string; name: string },
): Promise<PluginApiResult<{ name: string; removed: boolean; ok: boolean }>> {
  return callPlugin(caller, input.instanceId, "plugin.admin.agents.remove", { ...input });
}

function normalizeDiagnostic(value: unknown): FeatureDiagnostic {
  const item = record(value);
  return {
    available: item?.available === true,
    configured: item?.configured === true,
    config: text(item?.config) ?? "unavailable",
    probe: text(item?.probe) ?? "unavailable",
    status: text(item?.status) ?? "unavailable",
    detail: text(item?.detail) ?? "",
  };
}

function normalizeFeatures(value: unknown): FeatureSnapshot {
  const item = record(value);
  const remote = record(item?.remote);
  const desktop = record(item?.desktop);
  const terminal = record(item?.terminal);
  const files = record(item?.files);
  const permissionMode = item?.permissionMode;
  return {
    permissionMode: permissionMode === "approve-reads" || permissionMode === "deny-all" ? permissionMode : "approve-all",
    remote: { enabled: remote?.enabled === true, allowedAgents: strings(remote?.allowedAgents) },
    desktop: { enabled: desktop?.enabled === true, available: desktop?.available === true },
    terminal: {
      enabled: terminal?.enabled === true,
      idleTimeoutSeconds: Math.max(0, number(terminal?.idleTimeoutSeconds) ?? 900),
      ...(text(terminal?.shell) ? { shell: text(terminal?.shell)! } : {}),
    },
    files: { writeEnabled: files?.writeEnabled === true },
  };
}

function normalizeFeaturesResult(value: Record<string, unknown>): AdminFeaturesResult {
  const diagnostics = record(value.diagnostics);
  return {
    features: normalizeFeatures(value.features),
    diagnostics: {
      autoCollab: normalizeDiagnostic(diagnostics?.autoCollab),
      jev: normalizeDiagnostic(diagnostics?.jev),
    },
    ...(value.restartRequired === true ? { restartRequired: true } : {}),
  };
}

export async function adminFeatures(
  caller: PluginRpcCaller,
  input: { instanceId: string },
): Promise<PluginApiResult<AdminFeaturesResult>> {
  const result = await callPlugin<Record<string, unknown>>(caller, input.instanceId, "plugin.admin.features.get", { ...input });
  if (!result.ok) return result;
  return { ok: true, data: normalizeFeaturesResult(record(result.data) ?? {}) };
}

export async function updateAdminFeatures(
  caller: PluginRpcCaller,
  input: { instanceId: string; features: Record<string, unknown> },
): Promise<PluginApiResult<AdminFeaturesUpdateResult>> {
  const result = await callPlugin<Record<string, unknown>>(caller, input.instanceId, "plugin.admin.features.update", { ...input });
  if (!result.ok) return result;
  const data = normalizeFeaturesResult(record(result.data) ?? {});
  return { ok: true, data: { ...data, updated: result.data?.updated === true } };
}

const AUTO_UPDATE_RUNTIMES: readonly AutoUpdateRuntimeKind[] = ["dev", "unsupported", "supported"];
const AUTO_UPDATE_BLOCK_REASONS: readonly AutoUpdateBlockReason[] = [
  "disabled", "dev", "unsupported", "not-available", "applying",
  "outside-update-window", "busy", "recent-busy", "backoff",
];

function normalizeAutoUpdate(value: unknown): AutoUpdateSnapshot | null {
  const item = record(value);
  if (!item) return null;
  const windowRaw = record(item.window);
  const runtime = AUTO_UPDATE_RUNTIMES.find((entry) => entry === item.runtime);
  if (!runtime) return null;
  const blockReason = item.blockReason === null
    ? null
    : AUTO_UPDATE_BLOCK_REASONS.find((entry) => entry === item.blockReason) ?? null;
  return {
    enabled: item.enabled === true,
    window: windowRaw && typeof windowRaw.startHour === "number" && typeof windowRaw.durationHours === "number"
      ? { startHour: windowRaw.startHour, durationHours: windowRaw.durationHours }
      : null,
    quietPeriodSeconds: Math.max(0, Math.round(number(item.quietPeriodSeconds) ?? 300)),
    runtime,
    blockReason,
    currentVersion: text(item.currentVersion) ?? "",
    latestVersion: text(item.latestVersion) ?? null,
  };
}

export async function adminAutoUpdate(
  caller: PluginRpcCaller,
  input: { instanceId: string },
): Promise<PluginApiResult<AutoUpdateSnapshot>> {
  const result = await callPlugin<Record<string, unknown>>(caller, input.instanceId, "plugin.admin.autoUpdate.get", { ...input });
  if (!result.ok) return result;
  const autoUpdate = normalizeAutoUpdate(record(result.data)?.autoUpdate);
  return autoUpdate
    ? { ok: true, data: autoUpdate }
    : { ok: false, unavailable: false, message: "auto-update state returned no snapshot" };
}

export async function updateAdminAutoUpdate(
  caller: PluginRpcCaller,
  input: AutoUpdateUpdateInput,
): Promise<PluginApiResult<{ autoUpdate: AutoUpdateSnapshot; updated: boolean }>> {
  const result = await callPlugin<Record<string, unknown>>(caller, input.instanceId, "plugin.admin.autoUpdate.update", { ...input });
  if (!result.ok) return result;
  const autoUpdate = normalizeAutoUpdate(record(result.data)?.autoUpdate);
  return autoUpdate
    ? { ok: true, data: { autoUpdate, updated: record(result.data)?.updated === true } }
    : { ok: false, unavailable: false, message: "auto-update update returned no snapshot" };
}
