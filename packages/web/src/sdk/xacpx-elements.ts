import { createTerminalAdapter, type TerminalAdapter } from "../lib/terminal-adapter";
import xtermCss from "@xterm/xterm/css/xterm.css?inline";
import { connectDesktopRfb, type DesktopRfbConnection, type DesktopSecurity } from "../lib/desktop-client";
import { renderMarkdown } from "../lib/render-markdown";
import { hydrateMermaidBlocks, resetMermaidBlocks } from "../lib/render-mermaid";
import { createXacpxClient, type XacpxClient } from "./xacpx-client";

export { createXacpxClient, createWorkbench, XACPX_OFFICIAL_DOMAIN_IDS } from "./xacpx-client";
export type { XacpxClient, XacpxClientOptions, XacpxWorkbench, XacpxWorkbenchOptions } from "./xacpx-client";

const markdownStyles = `
  :host {
    display: block;
    min-width: 0;
    max-width: 100%;
    --xacpx-markdown-fg: #1d211c;
    --xacpx-markdown-muted: #646c60;
    --xacpx-markdown-bg: transparent;
    --xacpx-markdown-border: rgba(29, 33, 28, 0.14);
    --xacpx-markdown-code-bg: rgba(29, 33, 28, 0.06);
    --xacpx-markdown-code-block-bg: rgba(29, 33, 28, 0.06);
    --xacpx-markdown-code-hover-bg: rgba(29, 33, 28, 0.06);
    --xacpx-markdown-diff-add-bg: rgba(34, 155, 76, 0.12);
    --xacpx-markdown-diff-add-fg: #1b6e37;
    --xacpx-markdown-diff-del-bg: rgba(217, 56, 56, 0.12);
    --xacpx-markdown-diff-del-fg: #a62626;
    --xacpx-markdown-diff-hunk-bg: rgba(47, 107, 62, 0.1);
    --xacpx-markdown-accent: #2f6b3e;
    color: var(--xacpx-markdown-fg);
    background: var(--xacpx-markdown-bg);
    font-family: Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
    font-size: 14px;
    line-height: 1.65;
    overflow-wrap: anywhere;
  }
  :host([data-theme="dark"]) {
    --xacpx-markdown-fg: #edf1e9;
    --xacpx-markdown-muted: #a6afa2;
    --xacpx-markdown-border: rgba(237, 241, 233, 0.14);
    --xacpx-markdown-code-bg: rgba(237, 241, 233, 0.07);
    --xacpx-markdown-code-block-bg: rgba(237, 241, 233, 0.035);
    --xacpx-markdown-code-hover-bg: rgba(237, 241, 233, 0.08);
    --xacpx-markdown-diff-add-bg: rgba(126, 226, 168, 0.14);
    --xacpx-markdown-diff-add-fg: #7ee2a8;
    --xacpx-markdown-diff-del-bg: rgba(255, 156, 156, 0.14);
    --xacpx-markdown-diff-del-fg: #ff9c9c;
    --xacpx-markdown-diff-hunk-bg: rgba(184, 239, 116, 0.08);
    --xacpx-markdown-accent: #b8ef74;
  }
  * { box-sizing: border-box; }
  .markdown { min-width: 0; }
  .markdown > :first-child { margin-top: 0; }
  .markdown > :last-child { margin-bottom: 0; }
  p, ul, ol, blockquote, pre, table { margin: 0 0 0.9em; }
  h1, h2, h3, h4, h5, h6 { margin: 1.25em 0 0.45em; line-height: 1.2; letter-spacing: -0.025em; }
  h1 { font-size: 1.7em; } h2 { font-size: 1.4em; } h3 { font-size: 1.18em; }
  a { color: var(--xacpx-markdown-accent); text-underline-offset: 3px; }
  code { font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace; font-size: 0.9em; }
  :not(pre) > code { padding: 0.12em 0.35em; border-radius: 4px; background: var(--xacpx-markdown-code-bg); }
  pre { max-width: 100%; min-width: 0; padding: 14px; border: 1px solid var(--xacpx-markdown-border); border-radius: 10px; background: var(--xacpx-markdown-code-bg); overflow-x: auto; }
  pre code { display: block; white-space: pre; }
  .md-code-block { width: 100%; max-width: 100%; min-width: 0; margin: 0 0 0.9em; border: 1px solid var(--xacpx-markdown-border); border-radius: 10px; background: var(--xacpx-markdown-code-block-bg); overflow: hidden; contain: inline-size; }
  .md-code-block pre { margin: 0; padding: 0.65em 0.85em; border: 0; border-radius: 0; background: transparent; }
  .md-code-block pre::-webkit-scrollbar { height: 8px; }
  .md-code-block pre::-webkit-scrollbar-thumb { background: var(--xacpx-markdown-border); border-radius: 8px; }
  .md-code-block pre::-webkit-scrollbar-track { background: transparent; }
  .md-code-head { display: flex; align-items: center; gap: 0.5rem; min-height: 1.75rem; padding: 0.15rem 0.35rem 0.15rem 0.85em; border-bottom: 1px solid var(--xacpx-markdown-border); color: var(--xacpx-markdown-muted); font-size: 0.78em; user-select: none; }
  .md-code-head:not(:has(.md-code-lang)):not(:has(button:not([hidden]))) { display: none; }
  .md-code-lang { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--xacpx-markdown-muted); font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
  .md-code-copy[hidden] { display: none; }
  .md-code-copy { display: inline-flex; align-items: center; justify-content: center; flex: none; min-height: 1.5rem; margin-left: auto; padding: 0 0.5rem; border: 1px solid transparent; border-radius: 6px; background: transparent; color: var(--xacpx-markdown-muted); font: inherit; font-size: 12px; line-height: 1; cursor: pointer; user-select: none; transition: color 0.12s ease, background-color 0.12s ease; }
  .md-code-copy:hover, .md-code-copy:focus-visible { color: var(--xacpx-markdown-fg); background: var(--xacpx-markdown-code-hover-bg); }
  .md-code-copy:focus-visible { outline: 2px solid var(--xacpx-markdown-accent); outline-offset: 1px; }
  .md-code-copy[data-md-copied] { color: var(--xacpx-markdown-accent); }
  .md-code-block pre.md-diff { padding: 0.45em 0; }
  .md-diff-line { display: inline-block; min-width: 100%; padding: 0 0.85em; }
  .md-diff-add { background: var(--xacpx-markdown-diff-add-bg); color: var(--xacpx-markdown-diff-add-fg); }
  .md-diff-del { background: var(--xacpx-markdown-diff-del-bg); color: var(--xacpx-markdown-diff-del-fg); }
  .md-diff-hunk { background: var(--xacpx-markdown-diff-hunk-bg); color: var(--xacpx-markdown-muted); }
  .md-diff-file { color: var(--xacpx-markdown-muted); font-weight: 600; }
  @media (prefers-reduced-motion: reduce) { .md-code-copy { transition: none; } }
  @media (pointer: coarse) { .md-code-copy { min-height: 40px; min-width: 44px; padding: 0 0.65rem; } }
  blockquote { padding-left: 14px; border-left: 2px solid var(--xacpx-markdown-accent); color: var(--xacpx-markdown-muted); }
  .md-table-wrap { width: 100%; overflow-x: auto; margin-bottom: 0.9em; }
  table { width: 100%; border-collapse: collapse; font-size: 0.94em; }
  th, td { padding: 7px 9px; border: 1px solid var(--xacpx-markdown-border); text-align: left; }
  th { background: var(--xacpx-markdown-code-bg); }
  img { max-width: 100%; height: auto; border-radius: 8px; }
  hr { border: 0; border-top: 1px solid var(--xacpx-markdown-border); margin: 1.4em 0; }
  .mermaid-block { margin: 0 0 0.9em; }
  .mermaid-block svg { display: block; max-width: 100%; height: auto; margin: 0 auto; }
`;

function currentTheme(): "dark" | "light" {
  if (typeof document === "undefined") return "light";
  const style = getComputedStyle(document.documentElement);
  return document.documentElement.classList.contains("dark") || style.colorScheme === "dark" ? "dark" : "light";
}

export class XacpxMarkdownElement extends HTMLElement {
  static get observedAttributes(): string[] { return ["content", "streaming"]; }

  private root: ShadowRoot | null = null;
  private body: HTMLDivElement | null = null;
  private frame = 0;
  private generation = 0;
  private themeObserver: MutationObserver | null = null;

  get content(): string { return this.getAttribute("content") ?? ""; }
  set content(value: string) { this.setAttribute("content", value); }

  get streaming(): boolean { return this.hasAttribute("streaming"); }
  set streaming(value: boolean) { this.toggleAttribute("streaming", value); }

  connectedCallback(): void {
    if (!this.root) {
      this.root = this.attachShadow({ mode: "open" });
      const style = document.createElement("style");
      style.textContent = markdownStyles;
      const body = document.createElement("div");
      body.className = "markdown";
      this.root.append(style, body);
      this.body = body;
    }
    this.syncTheme();
    this.themeObserver ??= new MutationObserver(() => this.syncTheme());
    this.themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style", "data-theme"] });
    this.queueRender();
  }

  disconnectedCallback(): void {
    this.generation += 1;
    cancelAnimationFrame(this.frame);
    this.themeObserver?.disconnect();
    this.themeObserver = null;
  }

  attributeChangedCallback(): void {
    if (this.isConnected) this.queueRender();
  }

  private syncTheme(): void {
    this.dataset.theme = currentTheme();
    this.queueRender();
  }

  private queueRender(): void {
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => { void this.render(); });
  }

  private async render(): Promise<void> {
    if (!this.body || !this.isConnected) return;
    const generation = ++this.generation;
    const theme = this.dataset.theme === "dark" ? "dark" : "light";
    resetMermaidBlocks(this.body);
    this.body.innerHTML = renderMarkdown(this.content, { streaming: this.streaming });
    await hydrateMermaidBlocks(this.body, theme, () => generation !== this.generation || !this.isConnected);
  }
}

const terminalStyles = `
  :host { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 180px; overflow: hidden; background: #111410; color: #dce5d6; font: 12px/1.4 Inter, ui-sans-serif, system-ui, sans-serif; }
  :host([theme="light"]) { background: #f7f8f4; color: #283024; }
  .terminal-host { flex: 1; min-height: 0; padding: 8px; overflow: hidden; }
  .status { display: flex; align-items: center; gap: 8px; min-height: 32px; padding: 0 10px; border-top: 1px solid rgba(128, 140, 120, 0.24); color: inherit; opacity: 0.82; }
  .status span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  button { flex: none; padding: 3px 8px; border: 1px solid currentColor; border-radius: 5px; background: transparent; color: inherit; font: inherit; cursor: pointer; }
  .xterm { position: relative; user-select: none; }
  .xterm-viewport { position: absolute; inset: 0; overflow-y: scroll; }
  .xterm-screen { position: relative; }
  .xterm-rows { position: relative; }
  .xterm-row { white-space: pre; }
  .xterm-helper-textarea { position: absolute; opacity: 0; }
  .xterm-cursor { position: absolute; }
`;

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function encodeBase64(value: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < value.length; index += 1) binary += String.fromCharCode(value[index]);
  return btoa(binary);
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : null;
}

export class XacpxTerminalElement extends HTMLElement {
  static get observedAttributes(): string[] { return ["instance-id", "thread-id", "cols", "rows", "theme"]; }

  private root: ShadowRoot | null = null;
  private host: HTMLDivElement | null = null;
  private label: HTMLSpanElement | null = null;
  private retry: HTMLButtonElement | null = null;
  private client: XacpxClient | null = null;
  private adapter: TerminalAdapter | null = null;
  private unsubscribe: (() => void) | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private terminalId: string | null = null;
  private terminalGeneration = "";
  private lastSequence = -1;
  private attempt = 0;

  get instanceId(): string { return this.getAttribute("instance-id") ?? ""; }
  set instanceId(value: string) { this.setAttribute("instance-id", value); }
  get threadId(): string { return this.getAttribute("thread-id") ?? ""; }
  set threadId(value: string) { this.setAttribute("thread-id", value); }

  connectedCallback(): void {
    if (!this.root) this.createShadow();
    void this.connect();
  }

  disconnectedCallback(): void { void this.close(); }

  attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
    if (oldValue === newValue || !this.isConnected || !this.root) return;
    if (name === "theme") {
      this.adapter?.setTheme(this.palette());
      return;
    }
    if (name === "cols" || name === "rows") {
      this.adapter?.resize(this.cols(), this.rows());
      this.resizeRemote();
      return;
    }
    void this.connect();
  }

  private createShadow(): void {
    this.root = this.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = `${xtermCss}\n${terminalStyles}`;
    this.host = document.createElement("div");
    this.host.className = "terminal-host";
    const status = document.createElement("div");
    status.className = "status";
    this.label = document.createElement("span");
    this.retry = document.createElement("button");
    this.retry.type = "button";
    this.retry.textContent = "Reconnect";
    this.retry.hidden = true;
    this.retry.addEventListener("click", () => { void this.connect(); });
    status.append(this.label, this.retry);
    this.root.append(style, this.host, status);
  }

  private cols(): number { return Math.max(20, Number(this.getAttribute("cols")) || 80); }
  private rows(): number { return Math.max(5, Number(this.getAttribute("rows")) || 24); }

  private palette(): { foreground: string; background: string } {
    return this.getAttribute("theme") === "light"
      ? { foreground: "#283024", background: "#f7f8f4" }
      : { foreground: "#dce5d6", background: "#111410" };
  }

  private setStatus(text: string, retry = false): void {
    this.dataset.state = text.toLowerCase().replace(/\s+/g, "-");
    if (this.label) this.label.textContent = text;
    if (this.retry) this.retry.hidden = !retry;
  }

  private async connect(): Promise<void> {
    if (!this.host || !this.instanceId || !this.threadId) {
      this.setStatus("instance-id and thread-id are required", true);
      return;
    }
    await this.close(false);
    const attempt = ++this.attempt;
    this.setStatus("Connecting");
    const client = createXacpxClient({ instanceId: this.instanceId });
    this.client = client;
    this.unsubscribe = client.on("terminal.output", (event) => this.accept(event));
    const adapter = createTerminalAdapter(this.host, {
      cols: this.cols(),
      rows: this.rows(),
      theme: this.palette(),
      onData: (data) => this.sendInput(new TextEncoder().encode(data)),
      onBinary: (data) => this.sendInput(data),
    });
    this.adapter = adapter;
    try {
      await adapter.ready();
      if (attempt !== this.attempt) return;
      const opened = await client.rpc<{ terminalId: string; generation: string }>("terminal.open", {
        instanceId: this.instanceId,
        threadId: this.threadId,
        cols: this.cols(),
        rows: this.rows(),
      });
      if (attempt !== this.attempt) {
        void client.rpc("terminal.close", { instanceId: this.instanceId, terminalId: opened.terminalId }).catch(() => {});
        return;
      }
      this.terminalId = opened.terminalId;
      this.terminalGeneration = opened.generation;
      this.lastSequence = -1;
      this.setStatus("Connected");
      adapter.focus();
      this.observeResize();
    } catch (error) {
      if (attempt !== this.attempt) return;
      this.setStatus(error instanceof Error ? error.message : String(error), true);
      await this.close(false);
    }
  }

  private accept(value: unknown): void {
    const event = record(value);
    if (!event || event.type !== "terminal.output") return;
    if (typeof event.instanceId === "string" && event.instanceId !== this.instanceId) return;
    if (event.terminalId !== this.terminalId || typeof event.dataBase64 !== "string") return;
    const generation = typeof event.generation === "string" ? event.generation : this.terminalGeneration;
    const sequence = typeof event.sequence === "number" ? event.sequence : this.lastSequence + 1;
    const bytes = decodeBase64(event.dataBase64);
    if (generation !== this.terminalGeneration) {
      this.terminalGeneration = generation;
      this.lastSequence = sequence;
      void this.adapter?.resetAndReplay(bytes, this.cols(), this.rows());
      return;
    }
    if (sequence <= this.lastSequence) return;
    this.lastSequence = sequence;
    void this.adapter?.write(bytes);
  }

  private sendInput(bytes: Uint8Array): void {
    if (!this.terminalId || !this.client || bytes.length === 0) return;
    void this.client.rpc("terminal.input", {
      instanceId: this.instanceId,
      terminalId: this.terminalId,
      dataBase64: encodeBase64(bytes),
    }).catch(() => {});
  }

  private observeResize(): void {
    this.resizeObserver?.disconnect();
    if (!this.host || typeof ResizeObserver === "undefined") return;
    this.resizeObserver = new ResizeObserver(() => {
      const size = this.adapter?.fit();
      if (!size) return;
      this.adapter?.resize(size.cols, size.rows);
      this.resizeRemote(size.cols, size.rows);
    });
    this.resizeObserver.observe(this.host);
  }

  private resizeRemote(cols = this.cols(), rows = this.rows()): void {
    if (!this.terminalId || !this.client) return;
    void this.client.rpc("terminal.resize", { instanceId: this.instanceId, terminalId: this.terminalId, cols, rows }).catch(() => {});
  }

  private async close(notifyServer = true): Promise<void> {
    this.attempt += 1;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.adapter?.dispose();
    this.adapter = null;
    const client = this.client;
    const terminalId = this.terminalId;
    this.client = null;
    this.terminalId = null;
    this.lastSequence = -1;
    if (notifyServer && terminalId && client) {
      void client.rpc("terminal.close", { instanceId: this.instanceId, terminalId }).catch(() => {});
    }
    client?.dispose();
  }
}

const desktopStyles = `
  :host { position: relative; display: block; width: 100%; height: 100%; min-height: 220px; overflow: hidden; background: #111410; color: #dce5d6; font: 12px/1.4 Inter, ui-sans-serif, system-ui, sans-serif; }
  .desktop-host { position: absolute; inset: 0; }
  :host([view-only]) .desktop-host { pointer-events: none; }
  .overlay { position: absolute; inset: 0; z-index: 2; display: grid; place-content: center; justify-items: center; gap: 10px; padding: 24px; text-align: center; background: color-mix(in srgb, #111410 88%, transparent); }
  .overlay[hidden] { display: none; }
  .overlay span { max-width: 44ch; color: #a6afa2; }
  button, input { padding: 6px 10px; border: 1px solid rgba(220, 229, 214, 0.28); border-radius: 6px; background: #1a1e19; color: inherit; font: inherit; }
  button { cursor: pointer; }
  form { display: flex; gap: 6px; }
`;

function absoluteSocket(path: string): string {
  if (/^wss?:\/\//.test(path)) return path;
  if (typeof location === "undefined") return path;
  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${location.host}${path.startsWith("/") ? path : `/${path}`}`;
}

function desktopSecurity(value: unknown): DesktopSecurity {
  return value === "password" ? "vnc-auth" : "ard";
}

export class XacpxDesktopElement extends HTMLElement {
  static get observedAttributes(): string[] { return ["instance-id", "view-only"]; }

  private root: ShadowRoot | null = null;
  private host: HTMLDivElement | null = null;
  private overlay: HTMLDivElement | null = null;
  private label: HTMLSpanElement | null = null;
  private retry: HTMLButtonElement | null = null;
  private form: HTMLFormElement | null = null;
  private password: HTMLInputElement | null = null;
  private client: XacpxClient | null = null;
  private connection: DesktopRfbConnection | null = null;
  private streamId: string | null = null;
  private attempt = 0;

  get instanceId(): string { return this.getAttribute("instance-id") ?? ""; }
  set instanceId(value: string) { this.setAttribute("instance-id", value); }

  connectedCallback(): void {
    if (!this.root) this.createShadow();
    void this.connect();
  }

  disconnectedCallback(): void { void this.close(); }

  attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
    if (oldValue === newValue || !this.isConnected || !this.root) return;
    if (name === "instance-id") void this.connect();
  }

  private createShadow(): void {
    this.root = this.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = desktopStyles;
    this.host = document.createElement("div");
    this.host.className = "desktop-host";
    this.overlay = document.createElement("div");
    this.overlay.className = "overlay";
    this.label = document.createElement("span");
    this.retry = document.createElement("button");
    this.retry.type = "button";
    this.retry.textContent = "Reconnect";
    this.retry.hidden = true;
    this.retry.addEventListener("click", () => { void this.connect(); });
    this.form = document.createElement("form");
    this.password = document.createElement("input");
    this.password.type = "password";
    this.password.placeholder = "VNC password";
    this.password.autocomplete = "current-password";
    const submit = document.createElement("button");
    submit.type = "submit";
    submit.textContent = "Connect";
    this.form.append(this.password, submit);
    this.form.hidden = true;
    this.form.addEventListener("submit", (event) => {
      event.preventDefault();
      const value = this.password?.value;
      if (!value) return;
      this.connection?.sendCredentials(value);
      if (this.password) this.password.value = "";
      this.setStatus("Connecting");
    });
    this.overlay.append(this.label, this.form, this.retry);
    this.root.append(style, this.host, this.overlay);
  }

  private setStatus(text: string, retry = false, auth = false): void {
    this.dataset.state = text.toLowerCase().replace(/\s+/g, "-");
    if (this.label) this.label.textContent = text;
    if (this.retry) this.retry.hidden = !retry;
    if (this.form) this.form.hidden = !auth;
    if (this.overlay) this.overlay.hidden = text === "Connected";
  }

  private async connect(): Promise<void> {
    if (!this.host || !this.instanceId) {
      this.setStatus("instance-id is required", true);
      return;
    }
    await this.close(false);
    const attempt = ++this.attempt;
    this.setStatus("Opening desktop");
    const client = createXacpxClient({ instanceId: this.instanceId });
    this.client = client;
    try {
      const opened = await client.rpc<{ streamId: string; wsPath: string; security: unknown }>("desktop.open", { instanceId: this.instanceId });
      if (attempt !== this.attempt) {
        void client.rpc("desktop.close", { instanceId: this.instanceId, streamId: opened.streamId }).catch(() => {});
        return;
      }
      this.streamId = opened.streamId;
      this.setStatus("Connecting");
      this.connection = connectDesktopRfb({
        url: absoluteSocket(opened.wsPath),
        security: desktopSecurity(opened.security),
        target: this.host,
        fit: true,
        hooks: {
          onConnect: () => this.setStatus("Connected"),
          onDisconnect: (detail) => this.setStatus(detail.reason || "Desktop disconnected", true),
          onCredentialsRequired: () => this.setStatus("Password required", false, true),
          onSecurityFailure: (failure) => this.setStatus(failure.reason || "Desktop security failed", true),
        },
      });
    } catch (error) {
      if (attempt !== this.attempt) return;
      this.setStatus(error instanceof Error ? error.message : String(error), true);
      await this.close(false);
    }
  }

  private async close(notifyServer = true): Promise<void> {
    this.attempt += 1;
    this.connection?.dispose();
    this.connection = null;
    const client = this.client;
    const streamId = this.streamId;
    this.client = null;
    this.streamId = null;
    if (notifyServer && streamId && client) {
      void client.rpc("desktop.close", { instanceId: this.instanceId, streamId }).catch(() => {});
    }
    client?.dispose();
  }
}

export function registerXacpxElements(): void {
  if (typeof customElements === "undefined") return;
  if (!customElements.get("xacpx-markdown")) customElements.define("xacpx-markdown", XacpxMarkdownElement);
  if (!customElements.get("xacpx-terminal")) customElements.define("xacpx-terminal", XacpxTerminalElement);
  if (!customElements.get("xacpx-desktop")) customElements.define("xacpx-desktop", XacpxDesktopElement);
}

registerXacpxElements();
