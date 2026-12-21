import { Service } from "cordis";

import { RuntimeEngine, type RuntimeEngineOptions } from "../bridge/engine/runtime-engine.js";
import type { TeamToolsHost } from "../bridge/engine/runtime/team-tools.js";
import type { Context } from "./context.js";

export interface RuntimeEngineLike {
  start(): unknown;
  dispose(): Promise<void>;
  /** Public read-only activity snapshot; optional so test fakes stay minimal. */
  activitySnapshot?: () => { busy: boolean };
  /** Attach the kernel's command sink to an engine built before the kernel. */
  setOnAgentCommands?: (handler: RuntimeEngineOptions["onAgentCommands"]) => void;
}

export type RuntimeServiceOptions = Omit<RuntimeEngineOptions, "permissionMode"> & {
  permissionMode?: RuntimeEngineOptions["permissionMode"];
  /** Test/Cordis seam; production constructs the real in-process engine. */
  createEngine?: (options: RuntimeEngineOptions) => RuntimeEngineLike;
};

/**
 * `ctx.runtimeEngine` owns one in-process RuntimeEngine. The engine is started
 * during plugin load and disposed by the same Cordis effect, so daemon shutdown
 * and plugin unload share one idempotent cleanup path.
 */
export class RuntimeService extends Service {
  readonly engine: RuntimeEngineLike;
  private disposal?: Promise<void>;

  constructor(ctx: Context, options: RuntimeServiceOptions = {}) {
    super(ctx, "runtimeEngine");
    const { createEngine = (engineOptions) => new RuntimeEngine(engineOptions), ...engineOptions } = options;
    const defaultHost: TeamToolsHost = {
      resolveSessionBinding: (input) => {
        const team = ctx.get("team", false) as Partial<TeamToolsHost> | undefined;
        return team?.resolveSessionBinding?.(input);
      },
      sessionBindingRetained: (input) => {
        const team = ctx.get("team", false) as Partial<TeamToolsHost> | undefined;
        return team?.sessionBindingRetained?.(input) ?? false;
      },
    };
    const teamToolsHost = engineOptions.teamToolsHost ?? defaultHost;
    this.engine = createEngine({
      ...engineOptions,
      teamToolsHost,
      permissionMode: engineOptions.permissionMode ?? "approve-all",
    });
    const hostAwareEngine = this.engine as {
      setTeamToolsHost?: (host: TeamToolsHost) => void;
      setOnAgentCommands?: (handler: RuntimeEngineOptions["onAgentCommands"]) => void;
    };
    hostAwareEngine.setTeamToolsHost?.(teamToolsHost);
    // A host that builds the engine itself (`createEngine: () => engine`) never
    // sees the options passed to the factory, so the kernel's default command
    // sink has to be attached explicitly or `agent-commands.json` stays empty.
    hostAwareEngine.setOnAgentCommands?.(engineOptions.onAgentCommands);
    this.engine.start();
    ctx.effect(() => () => this.dispose(), "runtime-service");
  }

  dispose(): Promise<void> {
    this.disposal ??= this.engine.dispose();
    return this.disposal;
  }
}
