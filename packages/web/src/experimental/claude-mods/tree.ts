import DOMPurify from "dompurify";
import { CLAUDE_MOD_NODE_TYPES, type ClaudeModElement, type ClaudeModNode, type ClaudeModPaneInfo, type ClaudeModPaneSnapshot, type ClaudeModPressRef } from "./types";

const NODE_TYPES = new Set<string>(CLAUDE_MOD_NODE_TYPES);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizePressRef(value: unknown): ClaudeModPressRef | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.plugin !== "string" || typeof value.handle !== "number" || !Number.isInteger(value.handle)) return undefined;
  return { plugin: value.plugin, handle: value.handle };
}

function normalizeNode(value: unknown): ClaudeModNode | null {
  if (typeof value === "string") return value;
  if (!isRecord(value)) return null;
  const type = typeof value.type === "string" && NODE_TYPES.has(value.type) ? value.type : null;
  if (!type) return null;
  const element: ClaudeModElement = {
    type: type as ClaudeModElement["type"],
    props: isRecord(value.props) ? { ...value.props } : {},
  };
  const press = normalizePressRef(value.press);
  if (press) element.press = press;
  if (isRecord(value.part) && typeof value.part.plugin === "string") element.part = { plugin: value.part.plugin };
  if (isRecord(value.image) && typeof value.image.plugin === "string") element.image = { plugin: value.image.plugin };
  const rawChildren = Array.isArray(value.children)
    ? value.children
    : Array.isArray(element.props.children)
      ? element.props.children
      : null;
  if (rawChildren) {
    const children: ClaudeModNode[] = [];
    for (const child of rawChildren) {
      const normalized = normalizeNode(child);
      if (normalized !== null) children.push(normalized);
    }
    if (children.length > 0) element.children = children;
  }
  return element;
}

export function normalizeClaudeModTree(value: unknown): ClaudeModNode | ClaudeModNode[] | null {
  if (Array.isArray(value)) {
    const nodes: ClaudeModNode[] = [];
    for (const item of value) {
      const normalized = normalizeNode(item);
      if (normalized !== null) nodes.push(normalized);
    }
    return nodes.length > 0 ? nodes : null;
  }
  return normalizeNode(value);
}

export function normalizeClaudeModNode(value: unknown): ClaudeModNode | null {
  return normalizeNode(value);
}

const THEME_COLOR_VARS: Record<string, string> = {
  text: "var(--fg)",
  foreground: "var(--fg)",
  muted: "var(--fg-muted)",
  subtle: "var(--fg-subtle)",
  faint: "var(--fg-faint)",
  accent: "var(--accent)",
  suggestion: "var(--accent)",
  promptBorder: "var(--border)",
  border: "var(--border)",
  danger: "var(--danger)",
  error: "var(--danger)",
  success: "var(--success)",
  warning: "var(--warning)",
  surface: "var(--surface)",
  raised: "var(--raised)",
  background: "var(--bg)",
  transparent: "transparent",
};

export function themeColor(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return THEME_COLOR_VARS[value];
}

export function textStyle(props: Record<string, unknown>): Record<string, string> {
  const style: Record<string, string> = {};
  const color = themeColor(props.color);
  if (color) style.color = color;
  const background = themeColor(props.backgroundColor);
  if (background) style.backgroundColor = background;
  if (props.weight === "bold" || props.weight === "semibold" || props.bold === true) style.fontWeight = "600";
  else if (props.weight === "medium") style.fontWeight = "500";
  if (props.italic === true) style.fontStyle = "italic";
  if (props.underline === true) style.textDecoration = "underline";
  if (props.strikethrough === true) style.textDecoration = "line-through";
  if (props.inverse === true) {
    style.background = "var(--fg)";
    style.color = "var(--surface)";
  }
  if (props.mono === true) style.fontFamily = "var(--font-mono)";
  if (props.tabular === true) style.fontVariantNumeric = "tabular-nums";
  if (typeof props.size === "string") {
    const sizes: Record<string, string> = {
      caption: "0.6875rem",
      footnote: "0.75rem",
      body: "0.8125rem",
      heading: "0.9375rem",
      title: "1.0625rem",
    };
    if (sizes[props.size]) style.fontSize = sizes[props.size]!;
  }
  if (props.wrap === "truncate-end" || props.wrap === "end" || props.wrap === "truncate" || props.wrap === "clip") {
    style.overflow = "hidden";
    style.textOverflow = props.wrap === "clip" ? "clip" : "ellipsis";
    style.whiteSpace = "nowrap";
  }
  return style;
}

function spacing(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return `${Math.min(value, 32) * 0.5}rem`;
  if (typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value)) return `${Math.min(Number(value), 32) * 0.5}rem`;
  return undefined;
}

export function boxStyle(props: Record<string, unknown>): Record<string, string> {
  const style: Record<string, string> = {};
  if (typeof props.flexDirection === "string") style.flexDirection = props.flexDirection;
  if (typeof props.flexWrap === "string") style.flexWrap = props.flexWrap;
  if (typeof props.alignItems === "string") style.alignItems = props.alignItems;
  if (typeof props.justifyContent === "string") style.justifyContent = props.justifyContent;
  if (typeof props.flexGrow === "number" && Number.isFinite(props.flexGrow)) style.flexGrow = String(props.flexGrow);
  if (typeof props.flexShrink === "number" && Number.isFinite(props.flexShrink)) style.flexShrink = String(props.flexShrink);
  const gap = spacing(props.gap) ?? spacing(props.columnGap) ?? spacing(props.rowGap);
  if (gap) style.gap = gap;
  const padding = spacing(props.padding);
  if (padding) style.padding = padding;
  const paddingY = spacing(props.paddingY);
  if (paddingY) style.paddingTop = paddingY, style.paddingBottom = paddingY;
  const paddingX = spacing(props.paddingX);
  if (paddingX) style.paddingLeft = paddingX, style.paddingRight = paddingX;
  for (const [prop, css] of [["paddingTop", "paddingTop"], ["paddingBottom", "paddingBottom"], ["paddingLeft", "paddingLeft"], ["paddingRight", "paddingRight"], ["marginTop", "marginTop"], ["marginBottom", "marginBottom"], ["marginLeft", "marginLeft"], ["marginRight", "marginRight"], ["margin", "margin"]] as const) {
    const value = spacing(props[prop]);
    if (value) style[css] = value;
  }
  if (props.display === "none") style.display = "none";
  if (props.overflow === "hidden") style.overflow = "hidden";
  if (props.overflowX === "scroll") style.overflowX = "auto";
  if (props.overflowY === "scroll") style.overflowY = "auto";
  const width = props.width;
  if (typeof width === "number" && Number.isFinite(width) && width > 0) style.width = `${width}ch`;
  else if (typeof width === "string" && /^\d+(?:\.\d+)?%$/.test(width)) style.width = width;
  const height = props.height;
  if (typeof height === "number" && Number.isFinite(height) && height > 0) style.height = `${height}ch`;
  else if (typeof height === "string" && /^\d+(?:\.\d+)?%$/.test(height)) style.height = height;
  const border = themeColor(props.borderColor);
  if (typeof props.borderStyle === "string" && props.borderStyle !== "none" && props.borderStyle.length > 0) {
    style.borderStyle = ["solid", "dashed", "dotted", "double", "groove", "ridge", "inset", "outset"].includes(props.borderStyle) ? props.borderStyle : "solid";
    style.borderWidth = "1px";
    style.borderColor = border ?? "var(--border)";
  }
  const background = themeColor(props.backgroundColor);
  if (background) style.backgroundColor = background;
  return style;
}

export function stringProp(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : fallback;
}

export function safeHref(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol === "https:" || url.protocol === "http:" || url.protocol === "mailto:") return url.toString();
    return null;
  } catch {
    return null;
  }
}

export function selectOptions(value: unknown): Array<{ value: string; label: string }> {
  if (!Array.isArray(value)) return [];
  const options: Array<{ value: string; label: string }> = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!isRecord(item) || typeof item.value !== "string" || seen.has(item.value)) continue;
    seen.add(item.value);
    options.push({ value: item.value, label: typeof item.label === "string" ? item.label : item.value });
  }
  return options;
}

export function progressModel(props: Record<string, unknown>): { label: string; detail: string; percent: number | null } {
  const label = stringProp(props.label);
  const rawMax = typeof props.max === "number" && Number.isFinite(props.max) && props.max > 0 ? props.max : 1;
  const rawValue = typeof props.value === "number" && Number.isFinite(props.value) ? props.value : null;
  const percent = rawValue === null ? null : Math.max(0, Math.min(100, Math.round((rawValue / rawMax) * 100)));
  const valueText = typeof props.valueText === "string" && props.valueText.length > 0
    ? props.valueText
    : percent === null ? "Running" : `${percent}%`;
  return { label, detail: valueText, percent };
}

export function svgDataUrl(source: unknown): string | null {
  if (typeof source !== "string" || !source.trim().toLowerCase().startsWith("<svg")) return null;
  if (typeof DOMPurify?.sanitize !== "function") return null;
  const sanitized = DOMPurify.sanitize(source, {
    USE_PROFILES: { svg: true, svgFilters: true },
    FORBID_TAGS: ["script", "foreignObject"],
  });
  if (!sanitized || !sanitized.toLowerCase().includes("<svg")) return null;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sanitized)}`;
}

export function imageDataUrl(source: unknown): string | null {
  if (!isRecord(source)) return null;
  if (typeof source.png === "string" && /^[A-Za-z0-9+/=\s]+$/.test(source.png)) {
    const cleaned = source.png.replace(/\s+/g, "");
    if (cleaned.length > 0) return `data:image/png;base64,${cleaned}`;
  }
  return null;
}

export function normalizePaneSnapshot(value: unknown): ClaudeModPaneSnapshot | null {
  if (!isRecord(value) || value.experiment !== "claude-pane-mods") return null;
  const panes: ClaudeModPaneInfo[] = Array.isArray(value.panes)
    ? value.panes.filter((pane): pane is ClaudeModPaneInfo => isRecord(pane) && typeof pane.id === "string")
    : [];
  const viewport = isRecord(value.viewport)
    ? {
        columns: typeof value.viewport.columns === "number" ? value.viewport.columns : 0,
        rows: typeof value.viewport.rows === "number" ? value.viewport.rows : 0,
        ...(typeof value.viewport.isFullscreen === "boolean" ? { isFullscreen: value.viewport.isFullscreen } : {}),
      }
    : { columns: 0, rows: 0 };
  return {
    experiment: "claude-pane-mods",
    connected: value.connected === true,
    surface: typeof value.surface === "string" ? value.surface : "desktop",
    clientId: typeof value.clientId === "string" ? value.clientId : "",
    viewport,
    panes,
    shownPaneId: typeof value.shownPaneId === "string" ? value.shownPaneId : null,
    abovePrompt: value.abovePrompt ?? null,
    pane: value.pane ?? null,
    lastActionResult: value.lastActionResult,
    logs: Array.isArray(value.logs) ? value.logs.filter((line): line is string => typeof line === "string") : [],
    stderr: Array.isArray(value.stderr) ? value.stderr.filter((line): line is string => typeof line === "string") : [],
    error: typeof value.error === "string" ? value.error : null,
  };
}
