/** Core types for Claude Code plugin management. */

export class ClaudePluginError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ClaudePluginError";
    this.code = code;
  }
}

/** `<name>@<marketplaceId>`; locally installed plugins use `<name>@local`. */
export type PluginKey = string;

export type MarketplaceSourceKind = "github" | "git" | "local";

export type MarketplaceSource =
  | { source: "github"; repo: string; ref?: string; sha?: string }
  | { source: "git"; url: string; ref?: string; sha?: string }
  | { source: "local"; path: string };

export interface MarketplaceOwner {
  name: string;
  email?: string;
  url?: string;
}

export interface MarketplaceMetadata {
  description?: string;
  version?: string;
  pluginRoot?: string;
}

export type PluginSourceKind =
  | "relative-path"
  | "github"
  | "url"
  | "git"
  | "git-subdir"
  | "npm"
  | "local";

export type PluginSourceSpec =
  | { source: "relative-path"; path: string }
  | { source: "github"; repo: string; ref?: string; sha?: string; path?: string }
  | { source: "url"; url: string; ref?: string; sha?: string }
  | { source: "git"; url: string; ref?: string; sha?: string }
  | { source: "git-subdir"; url: string; path: string; ref?: string; sha?: string }
  | { source: "npm"; package: string; version?: string; registry?: string }
  | { source: "local"; path: string };

export interface MarketplacePluginEntry {
  name: string;
  source: PluginSourceSpec;
  description?: string;
  version?: string;
  author?: MarketplaceOwner | string;
  homepage?: string;
  tags?: string[];
}

export interface MarketplaceRecord {
  id: string;
  name: string;
  source: MarketplaceSource;
  owner?: MarketplaceOwner;
  metadata?: MarketplaceMetadata;
  plugins: MarketplacePluginEntry[];
  /** Local directory or cloned checkout root used to resolve relative sources. */
  rootPath?: string;
  /** Resolved git commit when known. */
  commit?: string;
  official?: boolean;
  addedAt?: string;
  lastSyncedAt?: string;
}

export interface MarketplaceRegistry {
  schemaVersion: 1;
  marketplaces: Record<string, MarketplaceRecord>;
}

export interface PluginManifest {
  name: string;
  version: string;
  description?: string;
  author?: MarketplaceOwner | string;
  homepage?: string;
  repository?: string;
  license?: string;
  keywords?: string[];
  skills?: string | string[];
  commands?: string | string[];
  agents?: string | string[];
  hooks?: string | Record<string, unknown>;
  mcpServers?: string | Record<string, unknown>;
  lspServers?: string | Record<string, unknown>;
  mod?: string | string[] | boolean | Record<string, unknown>;
  outputStyles?: string | string[];
}

export interface ParsedPluginManifest {
  manifest: PluginManifest;
  /** True when plugin.json was absent and defaults were derived from standard dirs. */
  defaulted: boolean;
  hasPluginJson: boolean;
  root: string;
}

export interface ParsedMarketplaceManifest {
  name: string;
  owner?: MarketplaceOwner;
  metadata?: MarketplaceMetadata;
  plugins: MarketplacePluginEntry[];
}

export interface PluginSkillAudit {
  name: string;
  description?: string;
  path: string;
  frontmatter: Record<string, unknown>;
}

export interface PluginDocumentAudit {
  name: string;
  description?: string;
  path: string;
}

export interface PluginHookAudit {
  event: string;
  matcher?: string;
  command?: string;
  file: string;
}

export interface ModCapabilityAudit {
  present: boolean;
  modules: string[];
  hasUiRender: boolean;
  hasPane: boolean;
  renderSites: string[];
  specialElements: string[];
}

export interface McpServerAudit {
  name: string;
  transport: string;
  commandOrUrl: string;
  envKeys: string[];
}

export interface LspServerAudit {
  name: string;
  command?: string;
  args?: string[];
  envKeys: string[];
}

export type RiskLevel = "low" | "medium" | "high";

export interface PluginCompatibility {
  claude: "native" | "native-no-pane-ui";
  others: "none" | "partial" | "full";
}

export interface PluginCapabilityAudit {
  skills: PluginSkillAudit[];
  commands: PluginDocumentAudit[];
  agents: PluginDocumentAudit[];
  hooks: PluginHookAudit[];
  mod: ModCapabilityAudit;
  mcpServers: McpServerAudit[];
  lspServers: LspServerAudit[];
  riskLevel: RiskLevel;
  compatibility: PluginCompatibility;
}

export interface PluginBindings {
  instanceEnabled: boolean;
  workspaces: Record<string, boolean>;
  bots: Record<string, boolean>;
  engines?: Record<string, boolean>;
}

export interface InstalledClaudePlugin {
  key: PluginKey;
  name: string;
  marketplaceId: string;
  version: string;
  resolvedCommit?: string;
  sourceKind: PluginSourceKind;
  installPath: string;
  contentSha256: string;
  audit: PluginCapabilityAudit;
  riskAcknowledgedAt?: string;
  bindings: PluginBindings;
}

export interface InstalledPluginsRegistry {
  schemaVersion: 1;
  plugins: Record<PluginKey, InstalledClaudePlugin>;
}

export interface InspectPluginResult {
  dir: string;
  manifest: ParsedPluginManifest;
  audit: PluginCapabilityAudit;
  contentSha256: string;
  riskLevel: RiskLevel;
}

export interface CatalogComponents {
  skills: string[];
  commands: string[];
  agents: string[];
  hooks: boolean;
  mod: boolean;
  mcpServers: string[];
  lspServers: string[];
}

export interface CatalogEntry {
  key: PluginKey;
  name: string;
  marketplaceId: string;
  description?: string;
  version?: string;
  source: PluginSourceSpec;
  tags: string[];
  installed: boolean;
  enabled?: boolean;
  riskLevel?: RiskLevel;
  components?: CatalogComponents;
}

export interface CatalogQuery {
  search?: string;
  marketplaceId?: string;
  marketplace?: string;
  component?: string;
  components?: string | string[];
  installed?: boolean;
}

export interface InstallPluginOptions {
  acknowledgeRisk?: boolean;
  instanceEnabled?: boolean;
  enable?: boolean;
  name?: string;
  marketplaceId?: string;
}

export interface InstallFromMarketplaceOptions extends InstallPluginOptions {
  marketplaceId?: string;
  marketplace?: string;
  pluginName?: string;
  name?: string;
}



export interface AddMarketplaceInput {
  source?: MarketplaceSource | Record<string, unknown> | string;
  name?: string;
  id?: string;
  owner?: MarketplaceOwner | string;
  metadata?: MarketplaceMetadata;
  manifest?: ParsedMarketplaceManifest | Record<string, unknown>;
  preset?: "official";
  official?: boolean;
  sync?: boolean;
}

export interface UpdatePluginOptions {
  dir?: string;
  path?: string;
  fromDir?: string;
  sourceDir?: string;
  acknowledgeRisk?: boolean;
  name?: string;
  marketplaceId?: string;
}

export interface UninstallPluginOptions {
  purgeData?: boolean;
}

export interface SetBindingInput {
  scope: "instance" | "workspace" | "bot";
  enabled: boolean;
  acknowledgeRisk?: boolean;
  id?: string;
  targetId?: string;
  workspaceId?: string;
  botId?: string;
}

export type BindingScope = SetBindingInput["scope"];

export interface ResolvedClaudePlugin {
  key: PluginKey;
  name: string;
  installPath: string;
  contentSha256: string;
  hasMod: boolean;
  hasPane: boolean;
}

export interface EffectiveClaudePluginsResult {
  plugins: ResolvedClaudePlugin[];
  fingerprint: string;
  skippedReasons: string[];
}

export interface LocalClaudePluginImportItem {
  key: PluginKey;
  name: string;
  marketplaceId: string;
  version?: string;
  installPath?: string;
  gitCommitSha?: string;
  installedAt?: string;
  lastUpdated?: string;
  enabled: boolean;
}

export interface LocalClaudeMarketplaceImport {
  id: string;
  source?: unknown;
  autoUpdate?: boolean;
}

export interface LocalClaudeImportResult {
  claudeConfigDir: string;
  plugins: LocalClaudePluginImportItem[];
  enabledPlugins: Record<string, boolean>;
  extraKnownMarketplaces: Record<string, unknown>;
  marketplaces: LocalClaudeMarketplaceImport[];
  warnings: string[];
}
