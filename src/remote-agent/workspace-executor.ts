import { randomUUID } from "node:crypto";
import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable } from "node:stream";
import { mkdir, open, realpath, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import { RequestError } from "@agentclientprotocol/sdk";

import {
  buildAgentProcessEnv,
  buildAgentSpawnCommand,
} from "../acp/acp-process";
import { WorkspacePathProjector } from "./path-projector";

/**
 * Control-side (A) real executor for reverse ACP calls.
 *
 * Every file/terminal operation is projected through the workspace boundary,
 * gated by policy, and bounded (byte caps, command timeout, output
 * truncation). Terminals are tracked and reaped on kill/release/dispose.
 */

export interface ExecutorGatePolicy {
  allowRead?: boolean;
  allowWrite?: boolean;
  allowCommand?: boolean;
  /** Basename allowlist for argv[0]; undefined means all commands allowed. */
  allowedCommands?: readonly string[];
  /** Basename denylist for argv[0]; checked before the allowlist. */
  deniedCommands?: readonly string[];
  maxReadBytes?: number;
  maxWriteBytes?: number;
  commandTimeoutMs?: number;
  maxOutputBytes?: number;
}

export interface ReadTextFileParams {
  path: string;
  line?: number;
  limit?: number;
}

export interface WriteTextFileParams {
  path: string;
  content: string;
  /** Optional surgical line-range replacement (1-based `line`, `limit` lines). */
  line?: number;
  limit?: number;
}

export interface CreateTerminalParams {
  command: string;
  args?: string[];
  /** B-side path; defaults to the workspace root when omitted. */
  cwd?: string;
  env?: Array<{ name: string; value: string }>;
  outputByteLimit?: number;
}

export interface TerminalRecord {
  child: ChildProcessByStdio<null, Readable, Readable>;
  output: Buffer;
  truncated: boolean;
  timedOut: boolean;
  exit?: { exitCode: number | null; signal: NodeJS.Signals | null };
  error?: unknown;
  exited: Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>;
  timeout?: NodeJS.Timeout;
}

const DEFAULT_MAX_READ_BYTES = 256 * 1024;
const DEFAULT_MAX_WRITE_BYTES = 256 * 1024;
const DEFAULT_COMMAND_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_OUTPUT_BYTES = 64 * 1024;
const KILL_GRACE_MS = 5_000;

function commandBaseName(command: string): string {
  const normalized = command.replace(/\\/gu, "/");
  const base = normalized.slice(normalized.lastIndexOf("/") + 1);
  return process.platform === "win32" ? base.toLowerCase() : base;
}

export class ExecutorGate {
  private readonly policy: Required<Pick<ExecutorGatePolicy, "allowRead" | "allowWrite" | "allowCommand">>
    & ExecutorGatePolicy;

  constructor(policy: ExecutorGatePolicy = {}) {
    this.policy = {
      allowRead: policy.allowRead ?? true,
      allowWrite: policy.allowWrite ?? true,
      allowCommand: policy.allowCommand ?? true,
      ...policy,
    };
  }

  static permissive(): ExecutorGate {
    return new ExecutorGate();
  }

  static readOnly(): ExecutorGate {
    return new ExecutorGate({ allowWrite: false, allowCommand: false });
  }

  maxReadBytes(): number {
    return positiveOr(this.policy.maxReadBytes, DEFAULT_MAX_READ_BYTES);
  }

  maxWriteBytes(): number {
    return positiveOr(this.policy.maxWriteBytes, DEFAULT_MAX_WRITE_BYTES);
  }

  commandTimeoutMs(): number {
    return positiveOr(this.policy.commandTimeoutMs, DEFAULT_COMMAND_TIMEOUT_MS);
  }

  maxOutputBytes(): number {
    return positiveOr(this.policy.maxOutputBytes, DEFAULT_MAX_OUTPUT_BYTES);
  }

  checkRead(): void {
    if (!this.policy.allowRead) {
      throw new RequestError(-32602, "Reading is disabled by the executor gate");
    }
  }

  checkWrite(byteLength: number): void {
    if (!this.policy.allowWrite) {
      throw new RequestError(-32602, "Writing is disabled by the executor gate");
    }
    if (byteLength > this.maxWriteBytes()) {
      throw new RequestError(-32602, `Write exceeds the ${this.maxWriteBytes()}-byte gate limit`);
    }
  }

  checkCommand(command: string): void {
    if (!this.policy.allowCommand) {
      throw new RequestError(-32602, "Terminals are disabled by the executor gate");
    }
    const base = commandBaseName(command);
    const denied = this.policy.deniedCommands?.map((name) =>
      (process.platform === "win32" ? name.toLowerCase() : name));
    if (denied?.includes(base)) {
      throw new RequestError(-32602, `Command is denied by the executor gate: ${base}`);
    }
    const allowed = this.policy.allowedCommands?.map((name) =>
      (process.platform === "win32" ? name.toLowerCase() : name));
    if (allowed && !allowed.includes(base)) {
      throw new RequestError(-32602, `Command is not allowlisted by the executor gate: ${base}`);
    }
  }
}

function positiveOr(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

export interface RemoteWorkspaceExecutorOptions {
  workspaceCwd: string;
  projector?: WorkspacePathProjector;
  gate?: ExecutorGate;
  /** Base environment overlay for spawned commands (filtered like ACP agents). */
  agentProcessEnv?: Record<string, string>;
  /** Default terminal subdir inside the workspace (`.` = root). */
  defaultSubdir?: string;
}

export class RemoteWorkspaceExecutor {
  readonly workspaceCwd: string;
  readonly projector: WorkspacePathProjector;
  readonly gate: ExecutorGate;
  private readonly agentProcessEnv: Record<string, string>;
  private readonly defaultSubdir: string;
  private readonly terminals = new Map<string, TerminalRecord>();

  constructor(options: RemoteWorkspaceExecutorOptions) {
    this.workspaceCwd = path.resolve(options.workspaceCwd);
    this.projector = options.projector ?? new WorkspacePathProjector(this.workspaceCwd, this.workspaceCwd);
    this.gate = options.gate ?? ExecutorGate.permissive();
    this.agentProcessEnv = { ...(options.agentProcessEnv ?? {}) };
    this.defaultSubdir = options.defaultSubdir ?? ".";
  }

  activeTerminals(): number {
    return this.terminals.size;
  }

  async readTextFile(params: ReadTextFileParams): Promise<{ content: string }> {
    this.gate.checkRead();
    const filePath = await this.projector.resolveAgentPath(params.path);
    const info = await stat(filePath).catch(() => {
      throw new RequestError(-32602, `File is not readable: ${params.path}`);
    });
    if (!info.isFile()) throw new RequestError(-32602, `Not a file: ${params.path}`);
    const cap = Math.min(info.size, this.gate.maxReadBytes());
    if (info.size > this.gate.maxReadBytes()) {
      throw new RequestError(-32602, `File exceeds the ${this.gate.maxReadBytes()}-byte read limit: ${params.path}`);
    }
    const handle = await open(filePath, "r");
    try {
      const buffer = Buffer.alloc(cap);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      const text = buffer.subarray(0, bytesRead).toString("utf8");
      if (text.includes("\0")) throw new RequestError(-32602, `Not a text file: ${params.path}`);
      const lines = text.split(/\r?\n/u);
      const start = Math.max(0, Math.floor(params.line ?? 1) - 1);
      const end = params.limit == null ? undefined : start + Math.max(0, Math.floor(params.limit));
      return { content: lines.slice(start, end).join("\n") };
    } finally {
      await handle.close();
    }
  }

  async writeTextFile(params: WriteTextFileParams): Promise<{}> {
    const byteLength = Buffer.byteLength(params.content, "utf8");
    this.gate.checkWrite(byteLength);
    const filePath = await this.projector.resolveAgentPath(params.path, { allowCreate: true });
    let content = params.content;
    if (params.line != null || params.limit != null) {
      const current = await this.readTextFile({ path: params.path });
      const lines = current.content.split("\n");
      const start = Math.max(0, Math.floor(params.line ?? 1) - 1);
      const count = params.limit == null ? lines.length - start : Math.max(0, Math.floor(params.limit));
      const replacement = params.content.split("\n");
      lines.splice(start, count, ...replacement);
      content = lines.join("\n");
      this.gate.checkWrite(Buffer.byteLength(content, "utf8"));
    }
    if (content.includes("\0")) throw new RequestError(-32602, `Refusing binary write: ${params.path}`);
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, content, "utf8");
    return {};
  }

  async createTerminal(params: CreateTerminalParams): Promise<{ terminalId: string }> {
    this.gate.checkCommand(params.command);
    if (!params.command) throw new RequestError(-32602, "Terminal command must not be empty");
    const cwd = await this.projector.resolveAgentPath(params.cwd ?? this.defaultSubdir);
    let root: string;
    try {
      root = await realpath(this.workspaceCwd);
    } catch {
      root = this.workspaceCwd;
    }
    const relative = path.relative(root, cwd);
    if ((relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) && relative !== "") {
      throw new RequestError(-32602, `Terminal cwd escapes remote workspace: ${params.cwd ?? this.defaultSubdir}`);
    }
    const overlay: Record<string, string> = { ...this.agentProcessEnv };
    for (const entry of params.env ?? []) {
      if (entry?.name) overlay[entry.name] = entry.value;
    }
    const env = buildAgentProcessEnv({ agentProcessEnv: overlay });
    const resolved = buildAgentSpawnCommand(params.command, params.args ?? [], { env, cwd });
    const outputCap = Math.min(
      Math.max(0, Math.floor(params.outputByteLimit ?? DEFAULT_MAX_OUTPUT_BYTES)),
      this.gate.maxOutputBytes(),
    );
    let child: ChildProcessByStdio<null, Readable, Readable>;
    try {
      child = spawn(resolved.command, [...resolved.args], {
        cwd,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        ...(resolved.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      });
    } catch (error) {
      throw new RequestError(-32603, `Failed to spawn terminal command: ${error instanceof Error ? error.message : String(error)}`);
    }

    const terminalId = randomUUID();
    const settled = Promise.withResolvers<{ exitCode: number | null; signal: NodeJS.Signals | null }>();
    const record: TerminalRecord = {
      child,
      output: Buffer.alloc(0),
      truncated: false,
      timedOut: false,
      exited: settled.promise,
    };
    this.terminals.set(terminalId, record);
    const collect = (chunk: Buffer | string): void => {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (outputCap === 0) {
        record.truncated ||= bytes.length > 0;
        return;
      }
      const combined = Buffer.concat([record.output, bytes]);
      record.truncated ||= combined.length > outputCap;
      record.output = combined.subarray(-outputCap);
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    const timeoutMs = this.gate.commandTimeoutMs();
    record.timeout = setTimeout(() => {
      if (record.exit || record.error) return;
      record.timedOut = true;
      record.truncated = true;
      try {
        child.kill("SIGTERM");
      } catch {
        // already gone
      }
      record.timeout = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // already gone
        }
      }, KILL_GRACE_MS);
      record.timeout.unref?.();
    }, timeoutMs);
    record.timeout.unref?.();
    child.once("error", (error) => {
      record.error = error;
      if (record.timeout) clearTimeout(record.timeout);
      settled.resolve({ exitCode: null, signal: null });
    });
    child.once("close", (exitCode, signal) => {
      record.exit = { exitCode, signal };
      if (record.timeout) clearTimeout(record.timeout);
      settled.resolve(record.exit);
    });
    // A spawn failure surfaces as `error` + `close`; surface it eagerly.
    const spawnFailed = await Promise.race([
      Promise.resolve(false),
      new Promise<boolean>((resolve) => {
        child.once("error", () => resolve(true));
        child.once("spawn", () => resolve(false));
      }),
    ]);
    if (spawnFailed) {
      this.terminals.delete(terminalId);
      throw new RequestError(-32603, `Failed to spawn terminal command: ${params.command}`);
    }
    return { terminalId };
  }

  private recordOf(terminalId: string): TerminalRecord {
    const record = this.terminals.get(terminalId);
    if (!record) throw new RequestError(-32602, `Unknown remote terminal: ${terminalId}`);
    return record;
  }

  terminalOutput(params: { terminalId: string }): {
    output: string;
    truncated: boolean;
    exitStatus?: { exitCode: number | null; signal: NodeJS.Signals | null };
  } {
    const record = this.recordOf(params.terminalId);
    let offset = 0;
    while (offset < record.output.length && (record.output[offset]! & 0xc0) === 0x80) offset += 1;
    return {
      output: record.output.subarray(offset).toString("utf8"),
      truncated: record.truncated,
      ...(record.exit ? { exitStatus: record.exit } : {}),
    };
  }

  async waitForTerminalExit(
    params: { terminalId: string },
    options: { signal?: AbortSignal } = {},
  ): Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }> {
    const record = this.recordOf(params.terminalId);
    if (options.signal?.aborted) this.killTerminal(params);
    const aborted = options.signal
      ? new Promise<"aborted">((resolve) => {
          options.signal!.addEventListener("abort", () => resolve("aborted"), { once: true });
        })
      : undefined;
    const outcome = aborted ? await Promise.race([record.exited, aborted]) : await record.exited;
    if (outcome === "aborted") {
      this.killTerminal(params);
      return await record.exited;
    }
    if (record.error) throw record.error;
    return outcome;
  }

  killTerminal(params: { terminalId: string }): {} {
    const record = this.recordOf(params.terminalId);
    try {
      record.child.kill("SIGTERM");
    } catch {
      // already gone; exit event still resolves waiters
    }
    return {};
  }

  releaseTerminal(params: { terminalId: string }): {} {
    const record = this.recordOf(params.terminalId);
    if (record.timeout) clearTimeout(record.timeout);
    try {
      record.child.kill("SIGTERM");
    } catch {
      // already gone
    }
    this.terminals.delete(params.terminalId);
    return {};
  }

  /** Kill every tracked terminal (fail-closed cleanup for task teardown). */
  dispose(): void {
    for (const [terminalId] of this.terminals) {
      try {
        this.releaseTerminal({ terminalId });
      } catch {
        // best effort
      }
    }
  }
}
