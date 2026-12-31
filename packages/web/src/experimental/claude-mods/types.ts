export type ClaudeModNodeType =
  | "Box"
  | "Text"
  | "Button"
  | "Input"
  | "Select"
  | "Link"
  | "Code"
  | "Markdown"
  | "Progress"
  | "Svg"
  | "Image";

export const CLAUDE_MOD_NODE_TYPES: readonly ClaudeModNodeType[] = [
  "Box",
  "Text",
  "Button",
  "Input",
  "Select",
  "Link",
  "Code",
  "Markdown",
  "Progress",
  "Svg",
  "Image",
];

export interface ClaudeModPressRef {
  plugin: string;
  handle: number;
}

export interface ClaudeModElement {
  type: ClaudeModNodeType;
  props: Record<string, unknown>;
  children?: ClaudeModNode[];
  press?: ClaudeModPressRef;
  part?: { plugin: string };
  image?: { plugin: string };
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

export interface ClaudeModPaneSnapshot {
  experiment: "claude-pane-mods";
  connected: boolean;
  surface: string;
  clientId: string;
  viewport: { columns: number; rows: number; isFullscreen?: boolean };
  panes: ClaudeModPaneInfo[];
  shownPaneId: string | null;
  abovePrompt: unknown;
  pane: unknown;
  lastActionResult?: unknown;
  logs?: string[];
  stderr?: string[];
  error?: string | null;
}

export interface ClaudeModRendererPressPayload {
  plugin: string;
  handle: number;
  key: string;
}

export interface ClaudeModRendererInputPayload {
  plugin: string;
  handle: number;
  key: string;
  kind: "change" | "submit";
  value: string;
}

export interface ClaudeModRendererSelectPayload {
  plugin: string;
  handle: number;
  key: string;
  value: string;
}
