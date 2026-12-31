export const CLAUDE_MOD_PANE_EXPERIMENT_ENV = "XACPX_EXPERIMENT_CLAUDE_MOD_PANE";

export type ClaudeModSurface = "desktop" | "mobile" | "vscode";

export interface ClaudeModViewport {
  columns: number;
  rows: number;
  isFullscreen?: boolean;
}

export interface ClaudeModPressRef {
  plugin: string;
  handle: number;
}

export interface ClaudeModElement {
  type: string;
  props?: Record<string, unknown>;
  children?: ClaudeModNode[];
  press?: ClaudeModPressRef;
  part?: { plugin: string };
  image?: { plugin: string };
  client?: { plugin: string };
  shader?: { plugin: string };
  raster?: { plugin: string };
}

export type ClaudeModNode = ClaudeModElement | string;

export interface ClaudeModPaneInfo {
  id: string;
  title?: string;
  plugin?: string;
  rows?: number;
  columns?: number;
  [key: string]: unknown;
}

export type ClaudeModAction =
  | {
      type: "press";
      plugin: string;
      handle: number;
      key?: string;
    }
  | {
      type: "input";
      plugin: string;
      handle: number;
      kind: "change" | "submit";
      value: string;
      key?: string;
      component?: string;
      instanceId?: string;
    }
  | {
      type: "select";
      plugin: string;
      handle: number;
      value: string;
      key?: string;
      component?: string;
      instanceId?: string;
    };

export interface ClaudeModPaneSnapshot {
  experiment: "claude-pane-mods";
  connected: boolean;
  surface: ClaudeModSurface;
  clientId: string;
  viewport: ClaudeModViewport;
  panes: ClaudeModPaneInfo[];
  shownPaneId: string | null;
  abovePrompt: ClaudeModNode | null;
  pane: ClaudeModNode | null;
  lastActionResult: unknown;
  logs: string[];
  stderr: string[];
  error: string | null;
}

export class ClaudeModExperimentDisabledError extends Error {
  constructor() {
    super(`Claude Mod Pane experiment is disabled; enable it with ${CLAUDE_MOD_PANE_EXPERIMENT_ENV}=1 or the explicit enabled option.`);
    this.name = "ClaudeModExperimentDisabledError";
  }
}

export function isClaudeModPaneExperimentEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env[CLAUDE_MOD_PANE_EXPERIMENT_ENV] === "1";
}
