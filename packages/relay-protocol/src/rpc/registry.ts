import { s, type Infer, type Schema } from "./schema.js";
import { CORE_RPC_NAMES, CORE_RPCS, type CoreRpcMap, type RpcDefinition } from "./definitions.js";
import {
  idSchema,
  interactionSchema,
  revisionSchema,
  runtimeStatusSchema,
  seqSchema,
  threadEventSchema,
} from "./entities.js";

export type RpcHandler<I, O> = (input: I) => O | Promise<O>;
export type RpcTransport = (name: string, input: unknown) => Promise<unknown>;

export interface RpcManifest {
  name: string;
  domain: string;
  input: Record<string, unknown>;
  output: Record<string, unknown>;
}

export class RpcError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = "RpcError";
  }
}

const pluginName = /^plugin\.[a-z][a-z0-9_-]*(?:\.[A-Za-z][A-Za-z0-9_-]*)+$/;
const coreNames = new Set<string>(CORE_RPC_NAMES);
const assertName = (name: string): void => {
  if (!coreNames.has(name) && !pluginName.test(name)) {
    throw new RpcError("invalid-rpc-name", `unsupported RPC name: ${name}`);
  }
};

interface Entry {
  def: RpcDefinition;
  handler: (input: unknown) => unknown;
}

export class RpcRegistry {
  private readonly entries = new Map<string, Entry>();

  register<I extends Schema<any>, O extends Schema<any>>(def: RpcDefinition<I, O>, handler: RpcHandler<I, O>): () => void {
    assertName(def.name);
    if (this.entries.has(def.name)) throw new RpcError("duplicate-rpc", `RPC already registered: ${def.name}`);
    const entry: Entry = { def, handler: handler as (input: unknown) => unknown };
    this.entries.set(def.name, entry);
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      if (this.entries.get(def.name) === entry) this.entries.delete(def.name);
    };
  }

  async dispatch(name: string, payload: unknown): Promise<unknown> {
    const entry = this.entries.get(name);
    if (!entry) throw new RpcError("unknown-rpc", `RPC not registered: ${name}`);
    const input = entry.def.input.parse(payload);
    return entry.def.output.parse(await entry.handler(input));
  }

  has(name: string): boolean {
    return this.entries.has(name);
  }

  listManifest(): RpcManifest[] {
    return [...this.entries.values()]
      .map(({ def }) => ({ name: def.name, domain: def.domain, input: def.input.toJsonSchema(), output: def.output.toJsonSchema() }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }
}

export type RpcClient<M extends Record<string, RpcDefinition> = CoreRpcMap> = {
  [K in keyof M]: (input: Infer<M[K]["input"]>) => Promise<Infer<M[K]["output"]>>;
};

export function createRpcClient<M extends Record<string, RpcDefinition> = CoreRpcMap>(
  transport: RpcTransport,
): RpcClient<M> {
  return new Proxy({} as RpcClient<M>, {
    get(_target, property) {
      if (typeof property !== "string" || property === "then") return undefined;
      return (input: unknown) => transport(property, input);
    },
  });
}

export const realtimeEventSchema = s.union(
  s.object({
    type: s.literal("thread.event"),
    instanceId: idSchema,
    threadId: idSchema,
    seq: seqSchema,
    event: threadEventSchema,
  }),
  s.object({
    type: s.literal("interaction.updated"),
    interaction: interactionSchema,
  }),
  s.object({
    type: s.literal("runtime.status"),
    status: runtimeStatusSchema,
  }),
  s.object({
    type: s.literal("terminal.output"),
    instanceId: idSchema,
    terminalId: idSchema,
    generation: idSchema,
    epoch: revisionSchema,
    sequence: seqSchema,
    dataBase64: s.string().max(350_000),
  }),
  s.object({
    type: s.literal("plugin.changed"),
    pluginId: s.string().min(1).max(100),
    enabled: s.boolean(),
    revision: revisionSchema,
  }),
);

export type RealtimeEvent = Infer<typeof realtimeEventSchema>;
export const parseRealtimeEvent = (value: unknown): RealtimeEvent => realtimeEventSchema.parse(value);

export const coreRpcDefinitions = Object.values(CORE_RPCS);
