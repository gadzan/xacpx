import { expect, test } from "bun:test";

import type { AppRuntime } from "../../src/main";
import { createNoopAppLogger } from "../../src/logging/app-logger";
import { runConsole } from "../../src/run-console";

const noOpConsumerLock = { acquire: async () => {}, release: async () => {} };

function runtime(overrides: Partial<AppRuntime> = {}): AppRuntime {
  return {
    configStore: {} as never,
    logger: createNoopAppLogger(),
    perfTracer: { flush: async () => {} } as never,
    reapStaleQueueOwners: async () => {},
    dispose: async () => {},
    ...overrides,
  };
}

function run(
  deps: Parameters<typeof runConsole>[1],
): Promise<void> {
  return runConsole({ configPath: "/cfg", statePath: "/state" }, {
    consumerLock: noOpConsumerLock,
    ...deps,
  });
}

test("starts the daemon, reaps before channels, and releases the lock last", async () => {
  const events: string[] = [];
  await run({
    buildApp: async () => {
      events.push("build");
      return runtime({
        reapStaleQueueOwners: async () => { events.push("reap"); },
        dispose: async () => { events.push("dispose"); },
      });
    },
    channels: {
      startAll: async () => { events.push("channel:start"); },
      stopAll: async () => { events.push("channel:stop"); },
    },
    consumerLock: {
      acquire: async () => { events.push("lock:acquire"); },
      release: async () => { events.push("lock:release"); },
    },
    daemonRuntime: {
      start: async () => { events.push("daemon:start"); },
      heartbeat: async () => {},
      stop: async () => { events.push("daemon:stop"); },
    },
    addProcessListener: () => {},
    removeProcessListener: () => {},
  });

  expect(events).toEqual([
    "build",
    "lock:acquire",
    "reap",
    "daemon:start",
    "channel:start",
    "channel:stop",
    "dispose",
    "daemon:stop",
    "lock:release",
  ]);
});

test("runs afterBuild before beforeReady and channel startup", async () => {
  const events: string[] = [];
  await run({
    buildApp: async () => { events.push("build"); return runtime(); },
    afterBuild: async () => { events.push("afterBuild"); },
    beforeReady: async () => { events.push("beforeReady"); },
    channels: { startAll: async () => { events.push("startAll"); } },
    addProcessListener: () => {},
    removeProcessListener: () => {},
  });

  expect(events).toEqual(["build", "afterBuild", "beforeReady", "startAll"]);
});

test("passes kernel command hints and the RPC gateway to channel startup", async () => {
  const signalHandlers = new Map<string, () => void>();
  let startInput: { commandHints?: unknown; rpcGateway?: unknown } | undefined;
  const rpcGateway = { handle: async () => ({ ok: true, data: {} }), dispatch: async () => ({}), publish: () => undefined, subscribe: () => () => {} };

  const pending = run({
    buildApp: async () => runtime({
      kernel: {
        rpcGateway,
        commands: {
          list: () => [
            { name: "/help", description: "Show all registered commands" },
            { name: "/thread", description: "Create, select, and manage threads" },
          ],
        },
        channels: { agentFor: () => ({ chat: async () => ({ text: "" }) }) },
      } as never,
    }),
    channels: {
      startAll: async (input) => { startInput = input; },
    },
    addProcessListener: (signal, handler) => { signalHandlers.set(signal, handler); },
    removeProcessListener: (signal, handler) => {
      if (signalHandlers.get(signal) === handler) signalHandlers.delete(signal);
    },
  });

  await Bun.sleep(5);
  expect(startInput?.commandHints).toEqual([
    { name: "/help", description: "Show all registered commands" },
    { name: "/thread", description: "Create, select, and manage threads" },
  ]);
  expect(startInput?.rpcGateway).toBe(rpcGateway);
  signalHandlers.get("SIGTERM")?.();
  await pending;
});

test("best-effort channel startup keeps the daemon alive until shutdown", async () => {
  const events: string[] = [];
  const signalHandlers = new Map<string, () => void>();
  let settled = false;

  const pending = run({
    buildApp: async () => runtime({
      logger: {
        ...createNoopAppLogger(),
        error: async (event: string) => { events.push(`log:${event}`); },
      },
      dispose: async () => { events.push("dispose"); },
    }),
    channels: {
      startAll: async () => {
        events.push("channel:start");
        throw new Error("all channels failed to start");
      },
    },
    channelStartupPolicy: "best-effort",
    addProcessListener: (signal, handler) => { signalHandlers.set(signal, handler); },
    removeProcessListener: (signal, handler) => {
      if (signalHandlers.get(signal) === handler) signalHandlers.delete(signal);
    },
  }).finally(() => { settled = true; });

  await Bun.sleep(5);
  expect(settled).toBe(false);
  expect(events).toEqual(["channel:start", "log:daemon.channels.start_failed"]);
  signalHandlers.get("SIGTERM")?.();
  await pending;
  expect(events).toContain("dispose");
});

test("require-one channel startup rejects when every channel fails", async () => {
  await expect(run({
    buildApp: async () => runtime(),
    channels: { startAll: async () => { throw new Error("all channels failed to start"); } },
    channelStartupPolicy: "require-one",
  })).rejects.toThrow("all channels failed to start");
});

test("a declared form capability with no live form channel refuses startup", async () => {
  const errors: string[] = [];
  await expect(run({
    buildApp: async () => runtime({
      logger: {
        ...createNoopAppLogger(),
        error: async (event: string) => { errors.push(event); },
      },
    }),
    channels: {
      startAll: async () => {},
      declaredElicitationFormChannelIds: () => ["channel-feishu"],
      formElicitationChannelIds: () => [],
    },
    channelStartupPolicy: "best-effort",
  })).rejects.toThrow(/form elicitation is advertised but no form-capable channel started/);
  expect(errors).toContain("daemon.channels.elicit_form_lost");
});

test("still stops the daemon and releases the lock when dispose fails", async () => {
  const events: string[] = [];
  await expect(run({
    buildApp: async () => runtime({
      dispose: async () => {
        events.push("dispose");
        throw new Error("dispose failed");
      },
    }),
    channels: {
      startAll: async () => {},
      stopAll: async () => { events.push("channel:stop"); },
    },
    consumerLock: {
      acquire: async () => { events.push("lock:acquire"); },
      release: async () => { events.push("lock:release"); },
    },
    daemonRuntime: {
      start: async () => { events.push("daemon:start"); },
      heartbeat: async () => {},
      stop: async () => { events.push("daemon:stop"); },
    },
    addProcessListener: () => {},
    removeProcessListener: () => {},
  })).rejects.toThrow("dispose failed");

  expect(events).toEqual([
    "lock:acquire",
    "daemon:start",
    "channel:stop",
    "dispose",
    "daemon:stop",
    "lock:release",
  ]);
});
