import { spawn as nodeSpawn } from "node:child_process";
import { createInterface, type Interface as ReadlineInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import {
  ClaudeModExperimentDisabledError,
  type ClaudeModAction,
  type ClaudeModNode,
  type ClaudeModPaneInfo,
  type ClaudeModPaneSnapshot,
  type ClaudeModSurface,
  type ClaudeModViewport,
} from "./protocol";

export interface ClaudeModChildProcess {
  stdin: Writable;
  stdout: Readable;
  stderr: Readable;
  readonly killed: boolean;
  readonly exitCode: number | null;
  readonly signalCode?: NodeJS.Signals | null;
  kill(signal?: NodeJS.Signals | number): boolean;
  on(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  once(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  once(event: "error", listener: (error: Error) => void): unknown;
  off(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  off(event: "error", listener: (error: Error) => void): unknown;
}

export interface ClaudeModSpawnOptions {
  cwd?: string;
  env: NodeJS.ProcessEnv;
  stdio: "pipe";
}

export type ClaudeModSpawn = (
  command: string,
  args: string[],
  options: ClaudeModSpawnOptions,
) => ClaudeModChildProcess;

export interface ClaudeModPaneBridgeOptions {
  /** Explicit experiment switch. The bridge refuses to spawn unless this is true. */
  enabled: boolean;
  claudeBinary: string;
  pluginDir?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  surface?: ClaudeModSurface;
  clientId?: string;
  viewport?: ClaudeModViewport;
  draws?: readonly string[];
  paneId?: string;
  permissionMode?: string;
  requestTimeoutMs?: number;
  paneWaitMs?: number;
  spawn?: ClaudeModSpawn;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface PaneWaiter {
  paneId: string;
  resolve: (found: boolean) => void;
  timer: ReturnType<typeof setTimeout>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function defaultFixtureDir(): string {
  return fileURLToPath(new URL("./fixture/", import.meta.url));
}

const defaultSpawn: ClaudeModSpawn = (command, args, options) => {
  const child = nodeSpawn(command, args, {
    cwd: options.cwd,
    env: options.env,
    stdio: options.stdio,
  });
  return child as unknown as ClaudeModChildProcess;
};

export class ClaudeModPaneBridge {
  private readonly options: Required<Omit<ClaudeModPaneBridgeOptions, "cwd" | "env" | "spawn" | "pluginDir">> & {
    cwd?: string;
    env: NodeJS.ProcessEnv;
    pluginDir: string;
    spawn: ClaudeModSpawn;
  };
  private child: ClaudeModChildProcess | null = null;
  private stdoutReader: ReadlineInterface | null = null;
  private stderrReader: ReadlineInterface | null = null;
  private pending = new Map<string, PendingRequest>();
  private paneWaiters: PaneWaiter[] = [];
  private requestCounter = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private attached = false;
  private connected = false;
  private closing = false;
  private panes: ClaudeModPaneInfo[] = [];
  private shownPaneId: string | null = null;
  private abovePrompt: ClaudeModNode | null = null;
  private pane: ClaudeModNode | null = null;
  private lastActionResult: unknown = null;
  private logs: string[] = [];
  private stderrLines: string[] = [];
  private lastError: string | null = null;

  constructor(options: ClaudeModPaneBridgeOptions) {
    if (options.enabled !== true) {
      throw new ClaudeModExperimentDisabledError();
    }
    if (!options.claudeBinary) {
      throw new Error("Claude Mod Pane bridge requires an explicit claudeBinary path");
    }
    this.options = {
      enabled: true,
      claudeBinary: options.claudeBinary,
      pluginDir: options.pluginDir ?? defaultFixtureDir(),
      cwd: options.cwd,
      env: options.env ?? process.env,
      surface: options.surface ?? "desktop",
      clientId: options.clientId ?? "xacpx-exp",
      viewport: options.viewport ?? { columns: 100, rows: 40, isFullscreen: false },
      draws: [...(options.draws ?? ["Input", "Select", "Progress"])],
      paneId: options.paneId ?? "pane-probe",
      permissionMode: options.permissionMode ?? "plan",
      requestTimeoutMs: options.requestTimeoutMs ?? 10_000,
      paneWaitMs: options.paneWaitMs ?? 6_000,
      spawn: options.spawn ?? defaultSpawn,
    };
  }

  private serialize<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  start(): Promise<ClaudeModPaneSnapshot> {
    return this.serialize(() => this.startInternal());
  }

  refresh(): Promise<ClaudeModPaneSnapshot> {
    return this.serialize(() => this.refreshInternal());
  }

  applyAction(action: ClaudeModAction): Promise<ClaudeModPaneSnapshot> {
    return this.serialize(() => this.applyActionInternal(action));
  }

  press(action: Extract<ClaudeModAction, { type: "press" }>): Promise<ClaudeModPaneSnapshot> {
    return this.applyAction(action);
  }

  input(action: Extract<ClaudeModAction, { type: "input" }>): Promise<ClaudeModPaneSnapshot> {
    return this.applyAction(action);
  }

  select(action: Extract<ClaudeModAction, { type: "select" }>): Promise<ClaudeModPaneSnapshot> {
    return this.applyAction(action);
  }

  snapshot(): ClaudeModPaneSnapshot {
    return {
      experiment: "claude-pane-mods",
      connected: this.connected,
      surface: this.options.surface,
      clientId: this.options.clientId,
      viewport: { ...this.options.viewport },
      panes: this.panes.map((pane) => ({ ...pane })),
      shownPaneId: this.shownPaneId,
      abovePrompt: this.abovePrompt,
      pane: this.pane,
      lastActionResult: this.lastActionResult,
      logs: [...this.logs],
      stderr: [...this.stderrLines],
      error: this.lastError,
    };
  }

  close(): Promise<void> {
    return this.serialize(() => this.closeInternal());
  }

  private requireAttached(): void {
    if (!this.child || !this.connected || !this.attached) {
      throw new Error(this.lastError ?? "Claude Mod Pane bridge is not attached");
    }
  }

  private spawnArgs(): string[] {
    return [
      "--print",
      "--input-format", "stream-json",
      "--output-format", "stream-json",
      "--verbose",
      "--permission-mode", this.options.permissionMode,
      "--plugin-dir", this.options.pluginDir,
    ];
  }

  private async startInternal(): Promise<ClaudeModPaneSnapshot> {
    if (this.child) return this.refreshInternal();
    this.closing = false;
    this.lastError = null;
    const child = this.options.spawn(this.options.claudeBinary, this.spawnArgs(), {
      cwd: this.options.cwd,
      env: this.options.env,
      stdio: "pipe",
    });
    this.child = child;
    this.connected = true;
    this.attached = false;
    this.panes = [];
    this.shownPaneId = null;
    this.abovePrompt = null;
    this.pane = null;
    this.lastActionResult = null;
    this.logs = [];
    this.stderrLines = [];
    this.bindChild(child);
    try {
      await this.requestControl("initialize", {}, this.options.requestTimeoutMs);
      const attachResponse = await this.requestControl("ui_attach", this.attachPayload(), this.options.requestTimeoutMs);
      this.attached = true;
      if (isRecord(attachResponse) && Array.isArray(attachResponse.surfaces)) {
        this.attachedSurfaces = attachResponse.surfaces.filter((surface): surface is string => typeof surface === "string");
      }
      await this.waitForPane(this.options.paneId, this.options.paneWaitMs);
      return await this.refreshInternal();
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      await this.closeInternal();
      throw error;
    }
  }

  private attachedSurfaces: string[] = [];

  private attachPayload(): Record<string, unknown> {
    const payload: Record<string, unknown> = {
      surface: this.options.surface,
      client_id: this.options.clientId,
      viewport: this.options.viewport,
    };
    if (this.options.draws.length > 0) payload.draws = [...this.options.draws];
    return payload;
  }

  private bindChild(child: ClaudeModChildProcess): void {
    this.stdoutReader = createInterface({ input: child.stdout, crlfDelay: Infinity });
    this.stdoutReader.on("line", (line) => this.handleStdoutLine(line));
    this.stderrReader = createInterface({ input: child.stderr, crlfDelay: Infinity });
    this.stderrReader.on("line", (line) => {
      if (!line) return;
      this.stderrLines.push(line);
      if (this.stderrLines.length > 80) this.stderrLines.splice(0, this.stderrLines.length - 80);
    });
    child.on("error", (error) => {
      this.lastError = error.message;
      this.rejectAllPending(error);
      this.connected = false;
    });
    child.on("exit", (code, signal) => {
      if (this.child !== child) return;
      this.connected = false;
      this.attached = false;
      if (!this.closing && this.lastError === null) {
        this.lastError = `claude exited (${code ?? "null"}, ${signal ?? "null"})`;
      }
      this.rejectAllPending(new Error(this.lastError ?? "claude exited"));
      this.resolvePaneWaitersWith(false);
      this.stdoutReader?.close();
      this.stderrReader?.close();
    });
  }

  private handleStdoutLine(raw: string): void {
    const line = raw.trim();
    if (!line) return;
    let frame: unknown;
    try {
      frame = JSON.parse(line);
    } catch {
      return;
    }
    if (!isRecord(frame)) return;
    if (frame.type === "control_response") {
      this.handleControlResponse(frame);
      return;
    }
    if (frame.type === "system") {
      this.handleSystemFrame(frame);
    }
  }

  private handleControlResponse(frame: Record<string, unknown>): void {
    const response = frame.response;
    if (!isRecord(response)) return;
    const requestId = response.request_id;
    if (typeof requestId !== "string") return;
    const pending = this.pending.get(requestId);
    if (!pending) return;
    this.pending.delete(requestId);
    clearTimeout(pending.timer);
    if (response.subtype === "success") {
      pending.resolve(response.response);
      return;
    }
    const error = typeof response.error === "string" ? response.error : "Claude control request failed";
    const code = typeof response.error_code === "string" ? ` (${response.error_code})` : "";
    pending.reject(new Error(`${error}${code}`));
  }

  private handleSystemFrame(frame: Record<string, unknown>): void {
    switch (frame.subtype) {
      case "ui_panes": {
        this.panes = Array.isArray(frame.panes)
          ? frame.panes
              .filter((pane): pane is Record<string, unknown> => isRecord(pane) && typeof pane.id === "string")
              .map((pane) => ({ ...pane, id: String(pane.id) } as ClaudeModPaneInfo))
          : [];
        this.shownPaneId = typeof frame.shown_id === "string" ? frame.shown_id : null;
        this.resolvePaneWaiters();
        break;
      }
      case "ui_log": {
        if (typeof frame.text === "string" && frame.text.length > 0) {
          this.logs.push(frame.text);
          if (this.logs.length > 80) this.logs.splice(0, this.logs.length - 80);
        }
        break;
      }
      case "ui_invalidate":
      default:
        break;
    }
  }

  private writeFrame(frame: unknown): void {
    const child = this.child;
    if (!child || child.stdin.destroyed || !this.connected) {
      throw new Error("Claude Mod Pane child stdin is not writable");
    }
    child.stdin.write(`${JSON.stringify(frame)}\n`);
  }

  private requestControl(
    subtype: string,
    payload: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<unknown> {
    const requestId = `xacpx-exp-${++this.requestCounter}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error(`Claude control timeout: ${subtype}`));
      }, timeoutMs);
      this.pending.set(requestId, { resolve, reject, timer });
      try {
        this.writeFrame({
          type: "control_request",
          request_id: requestId,
          request: { subtype, ...payload },
        });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(requestId);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private waitForPane(paneId: string, timeoutMs: number): Promise<boolean> {
    if (this.panes.some((pane) => pane.id === paneId)) return Promise.resolve(true);
    return new Promise((resolve) => {
      const waiter: PaneWaiter = {
        paneId,
        resolve,
        timer: setTimeout(() => {
          this.paneWaiters = this.paneWaiters.filter((entry) => entry !== waiter);
          resolve(false);
        }, timeoutMs),
      };
      this.paneWaiters.push(waiter);
    });
  }

  private resolvePaneWaiters(): void {
    const remaining: PaneWaiter[] = [];
    for (const waiter of this.paneWaiters) {
      if (this.panes.some((pane) => pane.id === waiter.paneId)) {
        clearTimeout(waiter.timer);
        waiter.resolve(true);
      } else {
        remaining.push(waiter);
      }
    }
    this.paneWaiters = remaining;
  }

  private resolvePaneWaitersWith(value: boolean): void {
    const waiters = this.paneWaiters;
    this.paneWaiters = [];
    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      waiter.resolve(value);
    }
  }

  private async renderInternal(component: "AbovePrompt" | "Pane", instanceId: string): Promise<ClaudeModNode | null> {
    const response = await this.requestControl(
      "ui_render",
      {
        surface: this.options.surface,
        component,
        instance_id: instanceId,
        props: {},
        client_id: this.options.clientId,
        viewport: this.options.viewport,
      },
      this.options.requestTimeoutMs,
    );
    if (!isRecord(response)) return null;
    const tree = response.tree;
    if (typeof tree === "string") return tree;
    if (isRecord(tree) && typeof tree.type === "string") return tree as unknown as ClaudeModNode;
    return null;
  }

  private async refreshInternal(): Promise<ClaudeModPaneSnapshot> {
    this.requireAttached();
    this.abovePrompt = await this.renderInternal("AbovePrompt", "above-prompt");
    if (this.panes.some((pane) => pane.id === this.options.paneId)) {
      this.pane = await this.renderInternal("Pane", this.options.paneId);
    } else {
      this.pane = null;
    }
    this.lastError = null;
    return this.snapshot();
  }

  private async applyActionInternal(action: ClaudeModAction): Promise<ClaudeModPaneSnapshot> {
    this.requireAttached();
    if (action.type === "press") {
      const payload: Record<string, unknown> = {
        surface: this.options.surface,
        client_id: this.options.clientId,
        plugin: action.plugin,
        handle: action.handle,
      };
      if (action.key !== undefined) payload.key = action.key;
      this.lastActionResult = await this.requestControl("ui_press", payload, this.options.requestTimeoutMs);
    } else if (action.type === "input") {
      const payload: Record<string, unknown> = {
        surface: this.options.surface,
        client_id: this.options.clientId,
        plugin: action.plugin,
        handle: action.handle,
        kind: action.kind,
        value: action.value,
      };
      if (action.key !== undefined) payload.key = action.key;
      if (action.component !== undefined) payload.component = action.component;
      if (action.instanceId !== undefined) payload.instance_id = action.instanceId;
      this.lastActionResult = await this.requestControl("ui_input", payload, this.options.requestTimeoutMs);
    } else {
      const payload: Record<string, unknown> = {
        surface: this.options.surface,
        client_id: this.options.clientId,
        plugin: action.plugin,
        handle: action.handle,
        value: action.value,
      };
      if (action.key !== undefined) payload.key = action.key;
      if (action.component !== undefined) payload.component = action.component;
      if (action.instanceId !== undefined) payload.instance_id = action.instanceId;
      this.lastActionResult = await this.requestControl("ui_select", payload, this.options.requestTimeoutMs);
    }
    return this.refreshInternal();
  }

  private rejectAllPending(error: Error): void {
    for (const [requestId, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.pending.delete(requestId);
    }
  }

  private async closeInternal(): Promise<void> {
    const child = this.child;
    if (!child) return;
    this.closing = true;
    if (this.attached && this.connected) {
      await this.requestControl("ui_detach", { client_id: this.options.clientId }, 400).catch(() => undefined);
    }
    this.attached = false;
    this.connected = false;
    this.child = null;
    this.rejectAllPending(new Error("Claude Mod Pane bridge closed"));
    this.resolvePaneWaitersWith(false);
    this.stdoutReader?.close();
    this.stderrReader?.close();
    this.stdoutReader = null;
    this.stderrReader = null;
    try {
      child.stdin.end();
    } catch {
      // ignore teardown stream errors
    }
    try {
      child.kill("SIGTERM");
    } catch {
      // ignore teardown kill errors
    }
    this.closing = false;
  }
}
