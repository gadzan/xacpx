// Relay identity handshake: business RPCs must not be answered under
// the kernel's pre-pairing identity ("local") once the hub has
// assigned a real instance id. The channel waits for the identity
// alignment callback (run-console -> kernel.setInstanceId) to settle
// before dispatching kernel-bound requests, on first pairing as well
// as on reconnect retries.
import { expect, test } from "bun:test";

import { RelayChannel } from "../../../../packages/channel-relay/src/channel";
import type { RelayCredential } from "../../../../packages/channel-relay/src/credential-store";
import { RELAY_RPC_REQUEST_TYPE } from "../../../../packages/channel-relay/src/rpc-transport";

const UUID = "11111111-2222-3333-4444-555555555555";

class MemoryCredentialStore {
  constructor(private value: RelayCredential | null = null) {}
  load(): RelayCredential | null {
    return this.value;
  }
  save(credential: RelayCredential): void {
    this.value = credential;
  }
  clear(): void {
    this.value = null;
  }
}

async function waitUntil(predicate: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}`);
    await Bun.sleep(5);
  }
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface Harness {
  channel: RelayChannel;
  controller: AbortController;
  started: Promise<void>;
  fireReady: (instanceId: string) => void;
  request: (payload: unknown) => Promise<unknown>;
  gatewayCalls: unknown[];
  alignmentCalls: Array<string | undefined>;
  readyCalls: Array<{ instanceId?: string; keys: string[] }>;
  warnings: Array<{ event: string; message: string; context?: unknown }>;
}

async function makeHarness(input: {
  initialCredential: RelayCredential | null;
  align: (instanceId: string | undefined) => Promise<void>;
}): Promise<Harness> {
  const store = new MemoryCredentialStore(input.initialCredential);
  const gatewayCalls: unknown[] = [];
  const alignmentCalls: Array<string | undefined> = [];
  const readyCalls: Array<{ instanceId?: string; keys: string[] }> = [];
  const warnings: Array<{ event: string; message: string; context?: unknown }> = [];
  let clientOptions: {
    onRequest: (envelope: { type: string; payload: unknown }, respond: (payload: unknown) => void) => void;
    onReady?: () => void;
    credentialStore: MemoryCredentialStore;
  } | undefined;
  const channel = new RelayChannel({ url: "ws://h:1", pairingToken: "t" }, {
    credentialStore: store,
    rpcGateway: {
      handle: async (payload: unknown) => {
        gatewayCalls.push(payload);
        return { ok: true, data: { echoed: payload } };
      },
      subscribe: () => () => {},
    } as never,
    createClient: (options) => {
      clientOptions = options as never;
      return {
        start: () => undefined,
        stop: () => undefined,
        sendEvent: () => undefined,
        isReady: () => true,
      };
    },
  });
  const controller = new AbortController();
  const started = channel.start({
    agent: { chat: async () => ({ text: "" }) },
    abortSignal: controller.signal,
    quota: {} as never,
    logger: {
      info: async () => {},
      warn: async (event: string, message: string, context?: unknown) => { warnings.push({ event, message, context }); },
      error: async () => {},
      debug: async () => {},
    },
    control: {
      events: { subscribe: () => () => undefined },
      listSessions: () => [],
    } as never,
    coreVersion: "0.11.0",
    remoteAgentTransportReady: async (arg: { instanceId?: string }) => {
      readyCalls.push({ instanceId: arg.instanceId, keys: Object.keys(arg) });
      alignmentCalls.push(arg.instanceId);
      await input.align(arg.instanceId);
    },
  } as never);
  await waitUntil(() => clientOptions !== undefined, "client options");
  const captured = clientOptions!;
  return {
    channel,
    controller,
    started,
    gatewayCalls,
    alignmentCalls,
    readyCalls,
    warnings,
    fireReady: (instanceId) => {
      captured.credentialStore.save({ instanceId, credential: "c", relayUrl: "ws://h:1" });
      captured.onReady?.();
    },
    request: (payload) => new Promise<unknown>((resolve) => {
      captured.onRequest({ type: RELAY_RPC_REQUEST_TYPE, payload }, resolve);
    }),
  };
}

async function flush(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i += 1) await Bun.sleep(0);
}

test("pre-start announce is transport-only: its rejection is warned once and handled, real onReady still gates", async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
  process.on("unhandledRejection", onUnhandled);
  try {
    const harness = await makeHarness({
      initialCredential: { instanceId: UUID, credential: "c", relayUrl: "ws://h:1" },
      // Only the transport-only pre-start announce rejects; the
      // authenticated onReady alignment (same callback, real id) succeeds.
      align: async (instanceId) => {
        if (!instanceId) throw new Error("transport registry unavailable");
      },
    });
    try {
      await flush();
      // The pre-start notification passes the transport and nothing else.
      expect(harness.readyCalls).toHaveLength(1);
      expect(harness.readyCalls[0]?.keys).toEqual(["transport"]);
      expect(harness.readyCalls[0]?.instanceId).toBeUndefined();
      // Its rejection is owned by the channel path: one structured
      // warning, no unhandled rejection.
      expect(harness.warnings).toHaveLength(1);
      expect(harness.warnings[0]?.event).toBe("relay.transport_announce_failed");
      expect(unhandled).toEqual([]);
      // The real handshake still gates: after the authenticated
      // socket reports ready, alignment runs and the request proceeds.
      harness.fireReady(UUID);
      const response = await harness.request({ name: "plugin.desktop_stream.status", input: { instanceId: UUID } }) as { ok?: boolean };
      expect(response.ok).toBe(true);
      expect(harness.gatewayCalls).toHaveLength(1);
      expect(harness.warnings).toHaveLength(1);
      expect(unhandled).toEqual([]);
    } finally {
      harness.controller.abort();
      await harness.started.catch(() => {});
    }
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("first pairing (empty credentials): first UUID-carrying RPC waits for identity alignment", async () => {
  const gate = deferred();
  const harness = await makeHarness({
    initialCredential: null,
    align: async (instanceId) => {
      if (instanceId) await gate.promise;
    },
  });
  try {
    harness.fireReady(UUID);
    const answered = harness.request({ name: "plugin.desktop_stream.status", input: { instanceId: UUID } });
    await flush();
    // Not dispatched under the pre-pairing identity while alignment is pending.
    expect(harness.gatewayCalls).toEqual([]);
    gate.resolve();
    const response = await answered as { ok?: boolean };
    expect(response.ok).toBe(true);
    expect(harness.gatewayCalls).toHaveLength(1);
    expect(harness.alignmentCalls).toContain(UUID);
  } finally {
    harness.controller.abort();
    await harness.started.catch(() => {});
  }
});

test("existing credential at startup: slow alignment holds requests, never answers as local", async () => {
  const gate = deferred();
  const harness = await makeHarness({
    initialCredential: { instanceId: UUID, credential: "c", relayUrl: "ws://h:1" },
    align: async (instanceId) => {
      if (instanceId) await gate.promise;
    },
  });
  try {
    harness.fireReady(UUID);
    const answered = harness.request({ name: "plugin.remote_ctrl.capabilities", input: { instanceId: UUID } });
    await flush();
    expect(harness.gatewayCalls).toEqual([]);
    gate.resolve();
    const response = await answered as { ok?: boolean };
    expect(response.ok).toBe(true);
    expect(harness.gatewayCalls).toHaveLength(1);
  } finally {
    harness.controller.abort();
    await harness.started.catch(() => {});
  }
});

test("alignment failure: request is refused (not answered as local), reconnect retry aligns and proceeds", async () => {
  let failing = true;
  const harness = await makeHarness({
    initialCredential: null,
    align: async (instanceId) => {
      if (instanceId && failing) throw new Error("kernel identity store unavailable");
    },
  });
  try {
    harness.fireReady(UUID);
    const refused = await harness.request({ name: "plugin.desktop_stream.status", input: { instanceId: UUID } }) as { ok?: boolean; code?: string };
    expect(harness.gatewayCalls).toEqual([]);
    expect(refused.ok).toBe(false);
    expect(refused.code).toBe("instance-not-ready");
    // Reconnect: onReady fires again; alignment now succeeds.
    failing = false;
    harness.fireReady(UUID);
    const answered = await harness.request({ name: "plugin.desktop_stream.status", input: { instanceId: UUID } }) as { ok?: boolean };
    expect(answered.ok).toBe(true);
    expect(harness.gatewayCalls).toHaveLength(1);
  } finally {
    harness.controller.abort();
    await harness.started.catch(() => {});
  }
});
