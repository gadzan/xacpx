import { Service } from "cordis";

import { RuntimeEngine, type RuntimeEngineOptions } from "../bridge/engine/runtime-engine.js";
import type { TeamPlanHost } from "../bridge/engine/runtime/team-plan.js";
import type { Context } from "./context.js";

export interface RuntimeEngineLike {
  start(): unknown;
  dispose(): Promise<void>;
  /** Public read-only activity snapshot; optional so test fakes stay minimal. */
  activitySnapshot?: () => { busy: boolean };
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
    const defaultHost: TeamPlanHost = {
      resolveSessionBinding: (input) => {
        const coordinator = ctx.get("teamPlanCoordinator", false) as {
          resolveSessionBinding?: TeamPlanHost["resolveSessionBinding"];
        } | undefined;
        return coordinator?.resolveSessionBinding?.(input);
      },
      sessionBindingRetained: (input) => {
        const coordinator = ctx.get("teamPlanCoordinator", false) as {
          sessionBindingRetained?: TeamPlanHost["sessionBindingRetained"];
        } | undefined;
        return coordinator?.sessionBindingRetained?.(input) ?? false;
      },
    };
    const teamPlanHost = engineOptions.teamPlanHost ?? defaultHost;
    this.engine = createEngine({
      ...engineOptions,
      teamPlanHost,
      permissionMode: engineOptions.permissionMode ?? "approve-all",
    });
    const hostAwareEngine = this.engine as { setTeamPlanHost?: (host: TeamPlanHost) => void };
    hostAwareEngine.setTeamPlanHost?.(teamPlanHost);
    this.engine.start();
    ctx.effect(() => () => this.dispose(), "runtime-service");
  }

  dispose(): Promise<void> {
    this.disposal ??= this.engine.dispose();
    return this.disposal;
  }
}
