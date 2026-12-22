import type { Locale } from "../i18n/resolve-locale";
import type { AdapterVersionOverrides } from "../adapters/adapter-catalog";
import type { ClaudeSettingsPolicy } from "../adapters/claude-settings-policy";
export type PermissionMode = "approve-all" | "approve-reads" | "deny-all";
export type NonInteractivePermissions = "deny" | "fail";
export type ReplyMode = "stream" | "final" | "verbose";
export interface ChannelConfig {
  type: string;
  replyMode: ReplyMode;
  ownerIds?: string[];
  options?: Record<string, unknown>;
}
export interface WechatConfig {
  replyMode: ReplyMode;
}
export interface TransportConfig {
  type: "acpx-bridge";
  sessionInitTimeoutMs?: number;
  permissionMode: PermissionMode;
  nonInteractivePermissions: NonInteractivePermissions;
  permissionPolicy?: string;
  preferLocalAgents?: boolean;
  adapterVersions?: AdapterVersionOverrides;
  adapterRegistry?: string;
  turnIdleTimeoutSeconds?: number;
  acpxMaxIncomingMessageBytes?: number | null;
  acpxTerminalMaxOutputBytes?: number | null;
  agentEnvAllow?: string[];
  agentEnvBlock?: string[];
}
export interface TerminalConfig {
  enabled: boolean;
  idleTimeoutSeconds?: number;
  shell?: string;
}
export interface FilesConfig {
  writeEnabled: boolean;
}
export interface DesktopConfig {
  enabled: boolean;
}
export type LoggingLevel = "error" | "info" | "debug";
export interface PerfLogConfig {
  enabled: boolean;
  maxSizeBytes: number;
  maxFiles: number;
  retentionDays: number;
}
export interface LoggingConfig {
  level: LoggingLevel;
  maxSizeBytes: number;
  maxFiles: number;
  retentionDays: number;
  perf: PerfLogConfig;
}
export interface AgentConfig {
  driver: string;
  command?: string;
  argv?: string[];
  /** Extra environment variables for this agent process only. */
  env?: Record<string, string>;
  model?: string;
  modelCandidates?: string[];
  settingsPolicy?: ClaudeSettingsPolicy;
}
export interface WorkspaceConfig {
  cwd: string;
  description?: string;
  dedicated?: boolean;
}
export interface OrchestrationConfig {
  maxPendingAgentRequestsPerCoordinator: number;
  allowWorkerChainedRequests: boolean;
  allowedAgentRequestTargets: string[];
  allowedAgentRequestRoles: string[];
  progressHeartbeatSeconds: number;
  maxParallelTasksPerAgent: number;
}
export type LaterDefaultMode = "temp" | "bind";
export interface LaterConfig {
  defaultMode: LaterDefaultMode;
}
export interface ConversationRouterConfig {
  enabled: boolean;
  command?: string;
  authEnv?: string;
}
export interface ConversationRouterConfigPatch {
  enabled?: boolean;
  command?: string | null;
  authEnv?: string | null;
}
export interface ConversationsConfig {
  router?: ConversationRouterConfig;
  followupRedispatch?: boolean;
}
export interface ChannelRuntimeConfig {
  id: string;
  type: string;
  enabled: boolean;
  replyMode?: ReplyMode;
  ownerIds?: string[];
  options?: Record<string, unknown>;
}
export interface PluginConfig {
  name: string;
  version?: string;
  enabled: boolean;
}
export interface RemoteExecutionConfig {
  enabled: boolean;
  allowedAgents: string[];
}
export interface TeamRemoteConfig {
  /** Secure default: false. When false this instance neither advertises nor accepts remote team calls. */
  enabled: boolean;
  /** Idle remote-team link retention before the member side sweeps it. Defaults to 7 days. */
  linkTtlDays?: number;
}
export interface AutoUpdateConfig {
  enabled?: boolean;
  window?: { startHour: number; durationHours: number } | null;
  quietPeriodSeconds?: number;
}
export interface AppConfig {
  transport: TransportConfig;
  logging: LoggingConfig;
  channel: ChannelConfig;
  channels: ChannelRuntimeConfig[];
  plugins: PluginConfig[];
  agents: Record<string, AgentConfig>;
  workspaces: Record<string, WorkspaceConfig>;
  orchestration: OrchestrationConfig;
  later?: LaterConfig;
  conversations?: ConversationsConfig;
  language?: Locale;
  terminal?: TerminalConfig;
  desktop?: DesktopConfig;
  files?: FilesConfig;
  remoteExecution?: RemoteExecutionConfig;
  teamRemote?: TeamRemoteConfig;
  autoUpdate?: AutoUpdateConfig;
}
export function terminalEnabled(config: AppConfig): boolean {
  return config.terminal?.enabled === true;
}
export function terminalIdleTimeoutSeconds(config: AppConfig): number {
  const v = config.terminal?.idleTimeoutSeconds;
  return typeof v === "number" && v > 0 ? v : 900;
}
export function turnIdleTimeoutSeconds(config: AppConfig): number {
  const v = config.transport?.turnIdleTimeoutSeconds;
  return typeof v === "number" && v >= 0 ? v : 600;
}
export function terminalShell(config: AppConfig): string | undefined {
  const v = config.terminal?.shell;
  return typeof v === "string" && v.trim() ? v : undefined;
}
export function filesWriteEnabled(config: AppConfig): boolean {
  return config.files?.writeEnabled === true;
}
export function autoUpdateEnabled(config: AppConfig): boolean {
  return config.autoUpdate?.enabled === true;
}
export function autoUpdateQuietPeriodSeconds(config: AppConfig): number {
  const v = config.autoUpdate?.quietPeriodSeconds;
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 300;
}
