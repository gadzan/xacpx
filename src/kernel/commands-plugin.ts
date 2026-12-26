import {
  RpcError,
  defineRpc,
  s,
  type CoreRpcInput,
  type CoreRpcName,
  type CoreRpcOutput,
  type Thread as RpcThread,
} from "@ganglion/xacpx-relay-protocol";
import { Service, symbols } from "cordis";

import type { Context } from "./context";
import type { DbService } from "../threads/db";
import { pluginIdOfContext } from "./plugin-owner";
import { appendEvent } from "../threads/plugin/store";
import { toRpcEvent } from "../threads/plugin/protocol";
import { emitThreadEvent } from "../threads/plugin/realtime";

export interface CommandArgument {
  name: string;
  required?: boolean;
  variadic?: boolean;
}

export interface CommandSpec {
  name: string;
  description: string;
  usage?: string;
  aliases?: readonly string[];
  args?: readonly CommandArgument[];
  /** Restrict the whole command, or only the named first argument, to owners. */
  ownerOnly?: boolean | readonly string[];
  /**
   * The provider declares this default replaceable by exactly one plugin
   * entry that names it via `replaces`. Among built-ins `/status` and
   * `/help` (both read-only) opt in today; a block may also opt in for a
   * default it registers itself. Without this, duplicates are rejected.
   */
  replaceable?: boolean;
  /**
   * This entry replaces the named replaceable default while it is alive.
   * Must name the entry's own primary name; alias claims and replacing
   * non-replaceable commands are refused as duplicates.
   */
  replaces?: string;
}

export interface CommandContext {
  instanceId: string;
  threadId?: string;
  workspace?: string;
  channelId?: string;
  accountId?: string;
  chatKey?: string;
  senderId?: string;
  /** Trusted in-process callers such as the Web command RPC. */
  privileged?: boolean;
  agent?: string;
  bindThread?(threadId: string): void;
}

export interface CommandExecutionContext extends CommandContext {
  args: string[];
  flags: Record<string, string | true>;
  raw: string;
}

export type CommandHandler = (ctx: CommandExecutionContext) =>
  string | { text?: string; threadId?: string; silent?: boolean } | Promise<string | { text?: string; threadId?: string; silent?: boolean }>;

export interface CommandResult {
  text: string;
  threadId?: string;
  silent?: boolean;
}

export interface CommandsPluginOptions {
  instanceId?: string;
  /** Empty or omitted keeps the historical allow-all behavior. */
  ownerIds?: readonly string[];
}

interface Entry {
  spec: CommandSpec;
  names: string[];
  handler: CommandHandler;
  /** The replaceable default this entry currently shadows, if any. */
  shadows?: Entry;
  /**
   * The plugin that registered this entry, resolved from the host's own
   * fiber identity at registration time. Absent for the kernel's built-ins.
   */
  sourcePluginId?: string;
}

interface ParsedCommand {
  name: string;
  args: string[];
  flags: Record<string, string | true>;
  raw: string;
}

function normalizeName(value: string): string {
  const name = value.trim().toLowerCase();
  if (!name.startsWith("/") || name.length < 2 || /\s/.test(name)) {
    throw new RpcError("invalid-command", `invalid command name: ${value}`);
  }
  return name;
}

/**
 * The one per-thread command preference the kernel consumes today: this
 * thread's composer pins /status to the official default handler. The
 * setting arrives as validated JSON through threads.update and is read
 * back here, but it is still narrowed defensively — only the exact
 * path and the exact value "default" count; anything else (unset,
 * unknown, a different command) leaves the instance's effective
 * handler in charge.
 */
function prefersOfficialStatus(settings: unknown): boolean {
  if (typeof settings !== "object" || settings === null || Array.isArray(settings)) return false;
  const composer = (settings as Record<string, unknown>).composer;
  if (typeof composer !== "object" || composer === null || Array.isArray(composer)) return false;
  const defaults = (composer as Record<string, unknown>).commandDefaults;
  if (typeof defaults !== "object" || defaults === null || Array.isArray(defaults)) return false;
  return (defaults as Record<string, unknown>)["/status"] === "default";
}

/**
 * `plugin.commands.list` marks the one command whose handler a thread may
 * pin: `/status`. "instance" means a replacement is effective today,
 * "official" means the replaceable default itself is. The flag stays
 * absent for every other command, and for a `/status` whose official
 * default is no longer alive (nothing could be pinned), so its presence
 * alone is the Web's signal that the preference is supported.
 */
function executorFlag(name: string, entry: Entry | undefined, officialAlive: boolean): "official" | "instance" | undefined {
  if (name !== "/status" || !entry) return undefined;
  if (!entry.shadows) return "official";
  return officialAlive ? "instance" : undefined;
}

/**
 * The canonical lookup key for a listed row. `register` normalizes every
 * name, so `/STATUS` and ` /status ` are the same command and live under
 * the canonical key; the list deliberately keeps the provider's own
 * spelling for display. Table lookups and flag decisions therefore go
 * through this one normalization, never through the displayed string.
 */
function canonicalName(spec: CommandSpec): string {
  return normalizeName(spec.name);
}

function parseCommand(text: string): ParsedCommand | undefined {
  const raw = text.trim();
  if (!raw.startsWith("/")) return undefined;
  const tokens = [...raw.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)]
    .map((match) => match[1] ?? match[2] ?? match[3] ?? "");
  const name = tokens.shift()?.toLowerCase();
  if (!name) return undefined;
  const args: string[] = [];
  const flags: Record<string, string | true> = {};
  for (const token of tokens) {
    if (!token.startsWith("--")) {
      args.push(token);
      continue;
    }
    const separator = token.indexOf("=");
    const key = token.slice(2, separator < 0 ? undefined : separator).toLowerCase();
    if (key) flags[key] = separator < 0 ? true : token.slice(separator + 1);
  }
  return { name, args, flags, raw };
}

/** Declarative slash commands backed only by the kernel RPC/thread services. */
export class CommandsPlugin extends Service {
  static inject = ["rpc", "threads", "db"] as const;

  private readonly entries = new Map<string, Entry>();
  private readonly commandSet = new Set<Entry>();

  constructor(ctx: Context, private readonly options: CommandsPluginOptions = {}) {
    super(ctx, "commands");
    this.registerBuiltins();
    this.registerCommandRpcs();
  }

  private registerCommandRpcs(): void {
    this.ctx.rpc.register(defineRpc(
      "plugin.commands.list",
      "commands",
      s.object({ instanceId: s.string().max(200).optional() }),
      s.object({
        commands: s.array(s.object({
          name: s.string(),
          aliases: s.array(s.string()),
          description: s.string(),
          usage: s.string().optional(),
          /**
           * Present only on `/status`: which handler the instance runs
           * right now, so the Web knows a per-thread preference exists
           * and what it would move away from. Omitted for every other
           * command and whenever the official default is gone.
           */
          executor: s.enum("official", "instance").optional(),
          /**
           * The plugin that registered the effective handler, taken from
           * the host's own fiber identity. Omitted for the kernel's
           * built-in commands, so an older daemon response simply lacks it.
           */
          sourcePluginId: s.string().optional(),
        })),
      }),
    ), () => ({
      commands: this.list().map((command) => {
        const canonical = canonicalName(command);
        const entry = this.entries.get(canonical);
        const officialAlive = entry?.shadows ? this.commandSet.has(entry.shadows) : false;
        const executor = executorFlag(canonical, entry, officialAlive);
        return {
          name: command.name,
          aliases: [...(command.aliases ?? [])],
          description: command.description,
          ...(command.usage !== undefined ? { usage: command.usage } : {}),
          ...(executor !== undefined ? { executor } : {}),
          ...(entry?.sourcePluginId !== undefined ? { sourcePluginId: entry.sourcePluginId } : {}),
        };
      }),
    }));
    this.ctx.rpc.register(defineRpc(
      "plugin.commands.exec",
      "commands",
      s.object({
        instanceId: s.string().min(1).max(200),
        threadId: s.string().min(1).max(200),
        text: s.string().min(1).max(16_000),
      }),
      s.object({
        handled: s.boolean(),
        reply: s.string().optional(),
      }),
    ), async (input) => {
      // threads.get is the authorization read for this request (instance
      // and thread must match); the same already-read thread also
      // carries the caller's /status preference, so no second read and
      // no way to pin a handler for a thread the caller cannot access.
      const { thread } = await this.rpc("threads.get", { instanceId: input.instanceId, threadId: input.threadId });
      const result = await this.executeResolved(input.text, {
        instanceId: input.instanceId,
        threadId: input.threadId,
        privileged: true,
      }, prefersOfficialStatus(thread.settings));
      if (!result) return { handled: false };
      const db = this.ctx.db as unknown as DbService;
      const event = db.transaction((session) => appendEvent(session, input.threadId, {
        kind: "lifecycle",
        actor: "human",
        payload: {
          action: "command.exec",
          command: input.text.slice(0, 200),
          ...(result.silent ? {} : { reply: result.text.slice(0, 500) }),
        },
      }), "deferred");
      emitThreadEvent(this.ctx, input.instanceId, toRpcEvent(event));
      return {
        handled: true,
        ...(result.silent ? {} : { reply: result.text }),
      };
    });
  }

  register(spec: CommandSpec, handler: CommandHandler): () => void {
    const names = [normalizeName(spec.name), ...(spec.aliases ?? []).map(normalizeName)];
    // A replacement is valid only when both sides opt in: the existing
    // entry declared itself replaceable, and the new entry declares
    // `replaces` naming its own primary name with no alias claims. At
    // most one replacement is effective per default — once covered, the
    // effective entry is the replacer itself (never replaceable), so a
    // second replacer conflicts like any other duplicate. An explicit
    // `replaces` that does not resolve to a live replaceable default
    // fails here, before anything is registered — it never degrades to
    // an ordinary command. Everything else keeps the historical
    // duplicate-command rejection.
    let shadows: Entry | undefined;
    const primary = names[0]!;
    if (spec.replaces !== undefined) {
      // Keep the duplicate-command code (existing consumers key on it);
      // the message distinguishes a real duplicate from a replacement
      // whose target is missing, mismatched, or not replaceable.
      const fail = (reason: string): never => {
        throw new RpcError("duplicate-command", reason);
      };
      let target = "";
      try {
        target = normalizeName(spec.replaces);
      } catch {
        fail(`replaces target is not a valid command: ${spec.replaces}; ${primary} was not registered`);
      }
      const claimed = names.length === 1 ? this.entries.get(primary) : undefined;
      if (target !== primary) {
        fail(`replaces target ${target} does not match ${primary}; ${primary} was not registered`);
      }
      if (spec.replaceable === true) {
        fail(`${primary} cannot declare both replaceable and replaces; ${primary} was not registered`);
      }
      if (!claimed) {
        throw new RpcError("duplicate-command", `replaces target ${target} is not registered; ${primary} was not registered`);
      }
      if (claimed.spec.replaceable !== true || claimed.spec.replaces !== undefined
        || claimed.names.length !== 1 || claimed.names[0] !== primary) {
        fail(`${target} is not replaceable; ${primary} was not registered`);
      }
      shadows = claimed;
    }
    for (const name of names) {
      if (name === primary && shadows) continue;
      if (this.entries.has(name)) throw new RpcError("duplicate-command", `command already registered: ${name}`);
    }
    const entry: Entry = { spec, names, handler, ...(shadows ? { shadows } : {}) };

    const caller = ((this as unknown as Record<symbol, Context>)[symbols.caller] ?? this.ctx) as Context;
    // The host's own registration identity decides the source; the spec text
    // and any context property the plugin controls play no part.
    const sourcePluginId = pluginIdOfContext(this.ctx);
    if (sourcePluginId) entry.sourcePluginId = sourcePluginId;
    let disposed = false;
    const disposeEntry = (): void => {
      if (disposed) return;
      disposed = true;
      for (const name of names) {
        if (this.entries.get(name) === entry) {
          // Unshadowing: restore the replaced default only if it is still
          // alive. A default that stopped first stays stopped — restoring
          // it would resurrect a dead handler into execute while list/help
          // (driven by commandSet) rightly exclude it.
          if (entry.shadows && this.commandSet.has(entry.shadows)) {
            this.entries.set(name, entry.shadows);
          } else this.entries.delete(name);
        }
      }
      this.commandSet.delete(entry);
    };
    const effect = caller.effect(() => disposeEntry, `command:${names[0]}`);
    for (const name of names) this.entries.set(name, entry);
    this.commandSet.add(entry);
    return () => {
      disposeEntry();
      void effect();
    };
  }

  list(): CommandSpec[] {
    // Shadowed defaults are not effective: exactly one /status is listed.
    // An entry is shadowed iff some replacement currently covers it, i.e.
    // the effective entries map no longer points at it.
    return [...this.commandSet].filter((entry) => entry.names.every((name) => this.entries.get(name) === entry))
      .map((entry) => entry.spec).sort((a, b) => a.name.localeCompare(b.name));
  }

  isKnownCommand(text: string): boolean {
    const parsed = parseCommand(text);
    return parsed !== undefined && this.entries.has(parsed.name);
  }

  async execute(text: string, context: CommandContext): Promise<CommandResult | undefined> {
    return this.executeResolved(text, context, false);
  }

  private async executeResolved(
    text: string,
    context: CommandContext,
    preferOfficialStatus: boolean,
  ): Promise<CommandResult | undefined> {
    const parsed = parseCommand(text);
    if (!parsed) return undefined;
    const entry = this.entries.get(parsed.name);
    if (!entry) return undefined;
    // A thread preference may resolve /status back to the official
    // default this entry shadows — only while that default is still
    // alive (the same liveness rule disposeEntry uses), and only for
    // the exact /status command. Otherwise the instance's currently
    // effective entry runs unchanged.
    const official = preferOfficialStatus && parsed.name === "/status" && entry.shadows
      && this.commandSet.has(entry.shadows)
      ? entry.shadows
      : undefined;
    try {
      // Both the replaced default's policy and any policy the replacer
      // added must pass before execution; neither can weaken the other.
      // Authorization follows the bound default for the replacer's whole
      // lifetime — even if the default stops first, its rule still gates
      // the replacer; only handler resurrection uses the liveness check
      // in disposeEntry. Preferring the official handler changes which
      // handler runs, never which policies gate it.
      this.assertOwner(entry.spec, parsed.args, context);
      if (entry.shadows) this.assertOwner(entry.shadows.spec, parsed.args, context);
      this.validate((official ?? entry).spec, parsed.args);
      const result = await (official ?? entry).handler({ ...context, args: parsed.args, flags: parsed.flags, raw: parsed.raw });
      if (typeof result === "string") return { text: result };
      return { text: result.text ?? "", ...(result.threadId ? { threadId: result.threadId } : {}), ...(result.silent ? { silent: true } : {}) };
    } catch (error) {
      if (error instanceof RpcError) return { text: `Error: ${error.message}` };
      throw error;
    }
  }

  helpText(): string {
    return this.list()
      .map((spec) => {
        const aliases = spec.aliases?.length ? ` (${spec.aliases.join(", ")})` : "";
        return `${(spec.usage ?? spec.name).padEnd(34)} ${spec.description}${aliases}`;
      })
      .join("\n");
  }

  private assertOwner(spec: CommandSpec, args: string[], context: CommandContext): void {
    if (context.privileged || !this.options.ownerIds?.length) return;
    const action = args[0]?.toLowerCase();
    const ownerOnly = spec.ownerOnly === true
      || (Array.isArray(spec.ownerOnly) && action !== undefined && spec.ownerOnly.includes(action));
    if (ownerOnly && !this.options.ownerIds.includes(context.senderId ?? "")) {
      throw new RpcError("forbidden", "Only configured owners may run this command.");
    }
  }

  private validate(spec: CommandSpec, args: string[]): void {
    for (let index = 0; index < (spec.args?.length ?? 0); index += 1) {
      const argument = spec.args![index]!;
      if (argument.required && (args.length <= index || (argument.variadic && args.length === index))) {
        throw new RpcError("command-usage", `Usage: ${spec.usage ?? spec.name}`);
      }
    }
  }

  private rpc<K extends CoreRpcName>(name: K, input: CoreRpcInput<K>): Promise<CoreRpcOutput<K>> {
    return this.ctx.rpc.dispatch(name, input) as Promise<CoreRpcOutput<K>>;
  }

  private instanceId(ctx: CommandExecutionContext): string {
    return ctx.instanceId || this.options.instanceId || "local";
  }

  private async currentThread(ctx: CommandExecutionContext): Promise<RpcThread> {
    if (!ctx.threadId) throw new RpcError("no-active-thread", "No active thread. Use /thread new first.");
    const { thread } = await this.rpc("threads.get", { instanceId: this.instanceId(ctx), threadId: ctx.threadId });
    return thread;
  }

  private threadLine(thread: RpcThread): string {
    return `${thread.id}  ${thread.kind}  ${thread.title}`;
  }

  private agentOf(thread: RpcThread, fallback?: string): string {
    return thread.switchTarget?.agent ?? thread.executionDriver
      ?? (thread.profileId && !thread.profileId.startsWith("channel:") ? thread.profileId : fallback ?? "codex");
  }

  private executionInstanceOf(thread: RpcThread): { executionInstanceId?: string } {
    const executionInstanceId = thread.switchTarget?.executionInstanceId ?? thread.executionInstanceId;
    return executionInstanceId ? { executionInstanceId } : {};
  }

  private registerBuiltins(): void {
    this.register({ name: "/help", description: "Show all registered commands", replaceable: true }, () => this.helpText());
    this.register({ name: "/status", description: "Show the bound thread, queue, and runtime health", replaceable: true }, (ctx) => this.status(ctx));
    this.register(
      { name: "/thread", aliases: ["/session"], description: "Create, select, and manage threads", usage: "/thread <new|list|use|rename|fork|clear|archive|delete>", ownerOnly: ["delete"] },
      (ctx) => this.threadCommand(ctx),
    );
    this.register({ name: "/model", description: "Show or set the current model", usage: "/model [model]" }, (ctx) => this.modelCommand(ctx));
    this.register({ name: "/effort", description: "Show or set reasoning effort", usage: "/effort [effort]" }, (ctx) => this.effortCommand(ctx));
    this.register({ name: "/switch", description: "Switch agent/model/effort without restarting", usage: "/switch <agent> [model] [effort] | cancel" }, (ctx) => this.switchCommand(ctx));
    this.register({ name: "/cancel", aliases: ["/stop"], description: "Cancel the active run", usage: "/cancel [runId]" }, (ctx) => this.cancelCommand(ctx));
    this.register(
      { name: "/ws", aliases: ["/workspace"], description: "List, create, rename, or remove workspaces", usage: "/ws <list|create|rename|remove>", ownerOnly: true },
      (ctx) => this.workspaceCommand(ctx),
    );
    this.register({ name: "/agents", description: "List remote agents and runtime models" }, (ctx) => this.agentsCommand(ctx));
    this.register({ name: "/plugins", description: "List, enable, or disable plugins", usage: "/plugins [list|enable|disable] [id]", ownerOnly: true }, (ctx) => this.pluginsCommand(ctx));
  }

  private async status(ctx: CommandExecutionContext): Promise<string> {
    const instanceId = this.instanceId(ctx);
    const thread = ctx.threadId ? await this.currentThread(ctx) : undefined;
    const health = await this.rpc("runtime.health.get", { instanceId });
    const lines = [
      `Instance: ${instanceId}`,
      thread ? `Thread: ${this.threadLine(thread)}` : "Thread: none",
      thread ? `Workspace: ${thread.workspaceId}` : `Workspace: ${ctx.workspace ?? "default"}`,
      thread ? `Agent: ${this.agentOf(thread, ctx.agent)}` : "Agent: -",
      thread ? `Model: ${thread.switchTarget?.model ?? "default"}` : "Model: -",
      `Runtime: ${health.status.online ? "online" : "offline"}`,
    ];
    if (thread) {
      const queue = await this.rpc("turns.queue.list", { instanceId, threadId: thread.id });
      lines.push(`Queue: ${queue.items.length}`, `Revision: ${thread.revision} (clear epoch ${thread.clearEpoch})`);
    }
    return lines.join("\n");
  }

  private async threadCommand(ctx: CommandExecutionContext): Promise<string | { text: string; threadId?: string }> {
    const action = ctx.args[0]?.toLowerCase();
    const instanceId = this.instanceId(ctx);
    if (action === "new") {
      const kind = ctx.args[1]?.toLowerCase() ?? "direct";
      if (!["direct", "group", "session"].includes(kind)) throw new RpcError("command-usage", "Usage: /thread new [direct|group|session] [title]");
      const current = ctx.threadId ? await this.currentThread(ctx) : undefined;
      const created = await this.rpc("threads.create", {
        instanceId,
        kind: kind as "direct" | "group" | "session",
        ...(current?.workspaceId ? { workspace: current.workspaceId } : ctx.workspace ? { workspace: ctx.workspace } : {}),
        ...(current ? { agent: this.agentOf(current, ctx.agent) } : { agent: ctx.agent ?? "codex" }),
        title: ctx.args.slice(2).join(" ") || `${kind} thread`,
      });
      return { text: `Created ${created.thread.kind} thread ${created.thread.id}: ${created.thread.title}`, threadId: created.thread.id };
    }
    if (action === "list") {
      if (ctx.channelId) {
        if (!ctx.threadId) return "No threads.";
        const bound = await this.currentThread(ctx);
        return this.threadLine(bound);
      }
      const page = await this.rpc("threads.list", { instanceId, limit: 50 });
      return page.items.length > 0 ? page.items.map((thread) => this.threadLine(thread)).join("\n") : "No threads.";
    }
    if (action === "use") {
      const id = ctx.args[1];
      if (!id) throw new RpcError("command-usage", "Usage: /thread use <threadId>");
      if (ctx.channelId && id !== ctx.threadId) throw new RpcError("forbidden", "Thread is not bound to this chat.");
      const selected = await this.rpc("threads.get", { instanceId, threadId: id });
      return { text: `Using thread ${selected.thread.id}: ${selected.thread.title}`, threadId: selected.thread.id };
    }
    const thread = await this.currentThread(ctx);
    if (action === "rename") {
      const title = ctx.args.slice(1).join(" ");
      if (!title) throw new RpcError("command-usage", "Usage: /thread rename <title>");
      const updated = await this.rpc("threads.update", { instanceId, threadId: thread.id, title });
      return `Renamed thread: ${updated.thread.title}`;
    }
    if (action === "fork") {
      const forked = await this.rpc("threads.fork", {
        instanceId, threadId: thread.id, ...(ctx.args[1] ? { atRunId: ctx.args[1] } : {}),
      });
      return { text: `Forked thread ${forked.thread.id}: ${forked.thread.title}`, threadId: forked.thread.id };
    }
    if (action === "clear") {
      const cleared = await this.rpc("threads.update", { instanceId, threadId: thread.id, settings: { clear: true }, expectedRevision: thread.revision });
      return `Cleared thread history (epoch ${cleared.thread.clearEpoch}).`;
    }
    if (action === "archive") {
      const archived = await this.rpc("threads.archive", { instanceId, threadId: thread.id, archived: true });
      return `Archived thread ${archived.thread.id}.`;
    }
    if (action === "delete") {
      if (ctx.args[1] !== "confirm") return "Pass /thread delete confirm to permanently delete this thread.";
      await this.rpc("threads.delete", { instanceId, threadId: thread.id, mode: "delete" });
      return `Deleted thread ${thread.id}.`;
    }
    return "Usage: /thread new|list|use <id>|rename <title>|fork [runId]|clear|archive|delete confirm";
  }

  private async modelCommand(ctx: CommandExecutionContext): Promise<string> {
    const thread = await this.currentThread(ctx);
    if (!ctx.args[0]) return `Model: ${thread.switchTarget?.model ?? "default"}`;
    const target = {
      agent: this.agentOf(thread, ctx.agent),
      model: ctx.args[0],
      ...(thread.switchTarget?.effort ? { effort: thread.switchTarget.effort } : {}),
      ...this.executionInstanceOf(thread),
    };
    const updated = await this.rpc("threads.switch.set", { instanceId: this.instanceId(ctx), threadId: thread.id, target, expectedRevision: thread.revision });
    return `Model set to ${updated.thread.switchTarget?.model}.`;
  }

  private async effortCommand(ctx: CommandExecutionContext): Promise<string> {
    const thread = await this.currentThread(ctx);
    if (!ctx.args[0]) return `Effort: ${thread.switchTarget?.effort ?? "default"}`;
    const target = {
      agent: this.agentOf(thread, ctx.agent),
      effort: ctx.args[0],
      ...(thread.switchTarget?.model ? { model: thread.switchTarget.model } : {}),
      ...this.executionInstanceOf(thread),
    };
    const updated = await this.rpc("threads.switch.set", { instanceId: this.instanceId(ctx), threadId: thread.id, target, expectedRevision: thread.revision });
    return `Effort set to ${updated.thread.switchTarget?.effort}.`;
  }

  private async switchCommand(ctx: CommandExecutionContext): Promise<string> {
    const instanceId = this.instanceId(ctx);
    if (ctx.args[0]?.toLowerCase() === "cancel") {
      const thread = await this.currentThread(ctx);
      const updated = await this.rpc("threads.switch.cancel", { instanceId, threadId: thread.id, revision: thread.revision });
      return `Switch target cleared for ${updated.thread.id}.`;
    }
    const thread = await this.currentThread(ctx);
    if (!ctx.args[0]) return `Switch: ${this.agentOf(thread, ctx.agent)} ${thread.switchTarget?.model ?? ""}`.trim();
    const target = {
      agent: ctx.args[0],
      ...(ctx.args[1] ? { model: ctx.args[1] } : {}),
      ...(ctx.args[2] ? { effort: ctx.args[2] } : {}),
      ...this.executionInstanceOf(thread),
    };
    const updated = await this.rpc("threads.switch.set", { instanceId, threadId: thread.id, target, expectedRevision: thread.revision });
    return `Switched to ${updated.thread.switchTarget?.agent} ${updated.thread.switchTarget?.model ?? ""}`.trim();
  }

  private async cancelCommand(ctx: CommandExecutionContext): Promise<string> {
    const thread = await this.currentThread(ctx);
    const runId = ctx.args[0] ?? (await this.rpc("turns.runs.list", {
      instanceId: this.instanceId(ctx), threadId: thread.id, limit: 50,
    })).items.find((run) => run.state !== "terminal")?.id;
    if (!runId) return "No active run.";
    const cancelled = await this.rpc("turns.cancel", { instanceId: this.instanceId(ctx), threadId: thread.id, runId });
    return `Cancelled run ${cancelled.turn.id}.`;
  }

  private async workspaceCommand(ctx: CommandExecutionContext): Promise<string> {
    const instanceId = this.instanceId(ctx);
    const action = ctx.args[0]?.toLowerCase() ?? "list";
    if (action === "list") {
      const page = await this.rpc("workspaces.list", { instanceId });
      return page.workspaces.length > 0 ? page.workspaces.map((workspace) => `${workspace.id}  ${workspace.cwd}`).join("\n") : "No workspaces.";
    }
    if (action === "create") {
      if (!ctx.args[1] || !ctx.args[2]) throw new RpcError("command-usage", "Usage: /ws create <name> <cwd>");
      const created = await this.rpc("workspaces.mutate", { instanceId, action: "create", name: ctx.args[1], cwd: ctx.args[2] });
      return `Created workspace ${created.workspace.id}.`;
    }
    if (action === "remove") {
      if (!ctx.args[1]) throw new RpcError("command-usage", "Usage: /ws remove <workspaceId>");
      await this.rpc("workspaces.mutate", { instanceId, action: "remove", workspaceId: ctx.args[1] });
      return `Removed workspace ${ctx.args[1]}.`;
    }
    if (action === "rename") {
      if (!ctx.args[1] || !ctx.args[2]) throw new RpcError("command-usage", "Usage: /ws rename <workspaceId> <name>");
      await this.rpc("workspaces.mutate", { instanceId, action: "rename", workspaceId: ctx.args[1], name: ctx.args[2] });
      return `Renamed workspace ${ctx.args[1]} to ${ctx.args[2]}.`;
    }
    return "Usage: /ws list|create <name> <cwd>|rename <workspaceId> <name>|remove <workspaceId>";
  }

  private async agentsCommand(ctx: CommandExecutionContext): Promise<string> {
    const instanceId = this.instanceId(ctx);
    const lines: string[] = [];
    try {
      const instances = await this.rpc("remote.instances.list", { includeOffline: false });
      const remote = instances.instances[0];
      if (remote) {
        const agents = await this.rpc("remote.agents.list", { executionInstanceId: remote.instanceId });
        lines.push(`Remote ${remote.instanceId}: ${agents.agents.map((agent) => `${agent.name} (${agent.driver})`).join(", ") || "none"}`);
      }
    } catch (error) {
      if (!(error instanceof RpcError)) throw error;
    }
    try {
      const models = await this.rpc("runtime.models.get", {
        instanceId, agent: ctx.args[0] ?? ctx.agent ?? "codex", workspace: ctx.workspace ?? "default",
      });
      lines.push(`Models: ${models.models.map((model) => model.modelId).join(", ") || "none"}`);
    } catch (error) {
      if (!(error instanceof RpcError)) throw error;
      lines.push("Runtime models unavailable.");
    }
    return lines.length > 0 ? lines.join("\n") : "No remote agents.";
  }

  private async pluginsCommand(ctx: CommandExecutionContext): Promise<string> {
    const action = ctx.args[0]?.toLowerCase() ?? "list";
    if (action === "list") {
      const listed = await this.rpc("plugins.list", {});
      return listed.plugins.length > 0
        ? listed.plugins.map((plugin) => `${plugin.id}  ${plugin.enabled ? "enabled" : "disabled"}  r${plugin.revision}`).join("\n")
        : "No plugins.";
    }
    if (action === "enable" || action === "disable") {
      if (!ctx.args[1]) throw new RpcError("command-usage", `Usage: /plugins ${action} <id>`);
      const updated = await this.rpc("plugins.set", { pluginId: ctx.args[1], enabled: action === "enable" });
      return `${updated.plugin.id} ${updated.plugin.enabled ? "enabled" : "disabled"}.`;
    }
    return "Usage: /plugins list|enable <id>|disable <id>";
  }
}
