import type {
  Interaction,
  Member,
  Policy,
  RealtimeEvent,
  RuntimeStatus,
  Thread,
  ThreadEvent,
  Turn,
  Workspace,
} from "@ganglion/xacpx-relay-protocol";
import { createThreadClient, type ThreadClient, type ThreadTransport } from "../../thread/client";
import type { ConnectionLifecycleState, RpcRouting } from "../../thread/transport";

export function makeThread(overrides: Partial<Thread> & { id: string }): Thread {
  const now = "2026-12-04T00:00:00.000Z";
  return {
    kind: "session",
    status: "active",
    clearEpoch: 0,
    nextSeq: 0,
    revision: 1,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

export function makeEvent(
  threadId: string,
  seq: number,
  overrides: Partial<ThreadEvent> = {},
): ThreadEvent {
  return {
    id: `event-${threadId}-${seq}`,
    threadId,
    seq,
    kind: "message",
    payload: { text: `message ${seq}`, role: "user" },
    createdAt: "2026-12-04T00:00:00.000Z",
    ...overrides,
  };
}

export function makeTurn(threadId: string, overrides: Partial<Turn> = {}): Turn {
  return {
    id: `turn-${threadId}`,
    threadId,
    state: "running",
    source: "prompt",
    requestId: `request-${threadId}`,
    routingGeneration: 0,
    createdAt: "2026-12-04T00:00:00.000Z",
    updatedAt: "2026-12-04T00:00:00.000Z",
    ...overrides,
  };
}

export function makeInteraction(
  threadId: string,
  overrides: Partial<Interaction> = {},
): Interaction {
  return {
    id: `interaction-${threadId}`,
    instanceId: "i1",
    threadId,
    kind: "question",
    status: "open",
    prompt: "Continue?",
    createdAt: "2026-12-04T00:00:00.000Z",
    ...overrides,
  };
}

export function makeMember(threadId: string, overrides: Partial<Member> = {}): Member {
  return {
    id: `member-${threadId}`,
    threadId,
    profileId: "profile-1",
    role: "member",
    enabled: true,
    revision: 1,
    ...overrides,
  };
}

export function makePolicy(overrides: Partial<Policy> = {}): Policy {
  return {
    routing: "lead",
    collaboration: "roundtable",
    memory: "on",
    isolation: "shared",
    ...overrides,
  };
}

export function makeWorkspace(id = "w1", overrides: Partial<Workspace> = {}): Workspace {
  return {
    id,
    name: "repo",
    cwd: "/repo",
    kind: "registered",
    status: "active",
    revision: 1,
    createdAt: "2026-12-04T00:00:00.000Z",
    updatedAt: "2026-12-04T00:00:00.000Z",
    ...overrides,
  };
}

/**
 * The official plugin catalogue a normal daemon reports.
 *
 * `plugins.list: () => []` used to mean "no marketplace plugins"; with the
 * Wave 3 gate it means the E0 empty shell, where every plugin-bound surface is
 * unmounted on purpose. Any test that wants today's full workbench must hand
 * the shell this list (or a subset), not an empty one.
 */
export const OFFICIAL_PLUGIN_IDS_FOR_TESTS = [
  "plugin-files",
  "plugin-terminal",
  "plugin-desktop",
  "plugin-workspaces",
  "plugin-remote",
  "plugin-team",
  "plugin-team-remote",
  "plugin-scheduler",
  "plugin-attachments",
  "plugin-native-sessions",
  "plugin-usage",
  "plugin-agent-net",
  "plugin-remote-control",
] as const;

/** Official manifests for `plugins.list`, with optional per-id overrides. */
export function officialPluginManifests(
  overrides: Record<string, boolean> = {},
): Array<{ id: string; name: string; version: string; enabled: boolean; revision: number; rpcs: never[] }> {
  return OFFICIAL_PLUGIN_IDS_FOR_TESTS
    .map((id) => ({
      id,
      name: id,
      version: "1.0.0",
      enabled: overrides[id] !== false,
      revision: 1,
      rpcs: [],
    }));
}

export function makeRuntimeStatus(instanceId: string, overrides: Partial<RuntimeStatus> & { name?: string } = {}): RuntimeStatus {
  return {
    instanceId,
    online: true,
    capabilities: [],
    ...overrides,
  };
}

export interface RpcCall {
  name: string;
  input: unknown;
  routing?: RpcRouting;
}

export interface FakeThreadClient {
  client: ThreadClient;
  calls: RpcCall[];
  emit(event: RealtimeEvent): void;
  subscribed(): boolean;
  reconnect(): void;
  connection(state: ConnectionLifecycleState): void;
  unauthorized(): void;
  tokens: Array<string | undefined>;
}

export interface FakeThreadHost {
  config?: NonNullable<ThreadTransport["config"]>;
  instances?: NonNullable<ThreadTransport["instances"]>;
}

export function fakeClient(
  handlers: Record<string, (input: unknown, routing?: RpcRouting) => unknown>,
  host: FakeThreadHost = {},
): FakeThreadClient {
  const calls: RpcCall[] = [];
  let listener: ((event: RealtimeEvent) => void) | null = null;
  const reconnectHandlers = new Set<() => void>();
  const unauthorizedHandlers = new Set<() => void>();
  const connectionHandlers = new Set<(state: ConnectionLifecycleState) => void>();
  let connectionState: ConnectionLifecycleState = "open";
  const tokens: Array<string | undefined> = [];
  const transport: ThreadTransport = {
    ...(host.config ? { config: host.config } : {}),
    ...(host.instances ? { instances: host.instances } : {}),
    async rpc(name, input, routing) {
      calls.push({ name, input, ...(routing ? { routing } : {}) });
      const handler = handlers[name];
      if (!handler) throw new Error(`unhandled RPC ${name}`);
      return handler(input, routing);
    },
    subscribe(next) {
      listener = next;
      return () => { listener = null; };
    },
    onReconnect(handler) {
      reconnectHandlers.add(handler);
      return () => { reconnectHandlers.delete(handler); };
    },
    onConnectionState(handler) {
      connectionHandlers.add(handler);
      handler(connectionState);
      return () => { connectionHandlers.delete(handler); };
    },
    onUnauthorized(handler) {
      unauthorizedHandlers.add(handler);
      return () => { unauthorizedHandlers.delete(handler); };
    },
    setAuthToken(token) { tokens.push(token); },
  };
  return {
    client: createThreadClient(transport),
    calls,
    tokens,
    emit(event) { listener?.(event); },
    subscribed: () => listener !== null,
    reconnect() { for (const handler of [...reconnectHandlers]) handler(); },
    connection(state) {
      connectionState = state;
      for (const handler of [...connectionHandlers]) handler(state);
    },
    unauthorized() { for (const handler of [...unauthorizedHandlers]) handler(); },
  };
}

export function deferred<T>(): {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
} {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
