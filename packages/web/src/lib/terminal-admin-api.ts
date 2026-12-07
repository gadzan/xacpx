import { isPluginUnavailable, type PluginApiResult, type PluginRpcCaller } from "./bot-group-api";

/**
 * Wave 4B plugin surface: persisted terminal viewers and instance administration.
 *
 * Both plugins are optional. Every call reports "unavailable" separately from a
 * real failure so the workbench can fall back to the core terminal RPCs or hide
 * an admin affordance instead of pretending a failed write succeeded.
 */
export const TERMINAL_SESSION_PLUGIN_ID = "plugin-terminal-session";
export const INSTANCE_ADMIN_PLUGIN_ID = "plugin-instance-admin";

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
      lastSeq: Math.max(0, number(item?.lastSeq) ?? 0),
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
      lastSeq: Math.max(0, number(item?.lastSeq) ?? 0),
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
