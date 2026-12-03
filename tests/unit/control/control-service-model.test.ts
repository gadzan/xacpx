import { expect, test } from "bun:test";
import { ControlService } from "../../../src/control/control-service";
import { CommandTimeoutError } from "../../../src/transport/command-timeouts";

const session = {
  alias: "internal-backend",
  agent: "codex",
  workspace: "w",
  transportSession: "t",
  cwd: "/c",
  model: "gpt-5.2[high]",
};

function makeDeps() {
  const calls: string[] = [];
  const logs: Array<{
    event: string;
    message: string;
    context?: Record<string, unknown>;
  }> = [];
  const events: Array<{ type: string }> = [];
  const resolvedSession: typeof session & { effort?: string } = { ...session };
  const deps = {
    sessions: {
      resolveAliasForChat: async (_chatKey: string, alias: string) =>
        `internal-${alias}`,
      getSession: async (internalAlias: string) =>
        internalAlias === "internal-backend" ? resolvedSession : null,
      setSessionModel: async (alias: string, id: string) => {
        calls.push(`persist:${alias}:${id}`);
      },
      setSessionEffort: async (alias: string, effort: string | undefined) => {
        calls.push(`persist-effort:${alias}:${effort ?? ""}`);
        resolvedSession.effort = effort;
      },
    },
    transport: {
      getSessionModel: async (s: typeof session) => ({
        current: s.model,
        available: ["gpt-5.2[high]", "gpt-5.2[low]"],
      }),
      setModel: async (s: typeof session, id: string) => {
        calls.push(`transport:${s.alias}:${id}`);
      },
      getSessionEffort: async () => ({
        current: "medium",
        available: ["low", "medium", "high"],
      }),
      setSessionEffort: async (s: typeof session, effort: string) => {
        calls.push(`effort:${s.alias}:${effort}`);
      },
    },
    logger: {
      error: async (
        event: string,
        message: string,
        context?: Record<string, unknown>,
      ) => {
        logs.push({ event, message, context });
      },
      debug: async (
        event: string,
        message: string,
        context?: Record<string, unknown>,
      ) => {
        logs.push({ event, message, context });
      },
    },
    events: { emit: (event: { type: string }) => events.push(event) },
  };
  return { deps, calls, logs, events };
}

test("getSessionModel returns current + available for a resolved session", async () => {
  const { deps } = makeDeps();
  const control = new ControlService(deps as never);
  const r = await control.getSessionModel("relay:acc", "backend");
  expect(r).toEqual({
    current: "gpt-5.2[high]",
    available: ["gpt-5.2[high]", "gpt-5.2[low]"],
  });
});

test("getSessionModel returns an empty list when the session is not found", async () => {
  const { deps } = makeDeps();
  const control = new ControlService(deps as never);
  const r = await control.getSessionModel("relay:acc", "missing");
  expect(r).toEqual({ available: [] });
});










test("getSessionModel falls back to the resolved model when the transport can't query", async () => {
  const { deps } = makeDeps();
  (deps.transport as { getSessionModel?: unknown }).getSessionModel = undefined;
  const control = new ControlService(deps as never);
  const r = await control.getSessionModel("relay:acc", "backend");
  expect(r).toEqual({ current: "gpt-5.2[high]", available: [] });
});

test("getSessionEffort returns the adapter-advertised values", async () => {
  const { deps } = makeDeps();
  const control = new ControlService(deps as never);
  await expect(
    control.getSessionEffort("relay:acc", "backend"),
  ).resolves.toEqual({
    current: "medium",
    available: ["low", "medium", "high"],
  });
});

test("getSessionEffort omits an unpersisted adapter current outside the advertised efforts", async () => {
  const { deps } = makeDeps();
  deps.transport.getSessionEffort = async () => ({
    current: "xhigh",
    available: ["low", "high"],
  });
  const control = new ControlService(deps as never);

  await expect(
    control.getSessionEffort("relay:acc", "backend"),
  ).resolves.toEqual({
    current: undefined,
    available: ["low", "high"],
  });
});

test("getSessionEffort normalizes a blank current when efforts are advertised", async () => {
  const { deps } = makeDeps();
  deps.transport.getSessionEffort = async () => ({
    current: "",
    available: ["low", "high"],
  });
  const control = new ControlService(deps as never);

  await expect(
    control.getSessionEffort("relay:acc", "backend"),
  ).resolves.toEqual({
    current: undefined,
    available: ["low", "high"],
  });
});












// A refresh re-probes the session's exact launch instead of reading the
// (possibly broken) native session; failures throw rather than reporting a
// stale or unrelated list as verified-fresh.
const launchSession = {
  ...session,
  driver: "codex-acp",
  settingsPolicy: "isolated" as const,
  agentCommand: "/usr/local/bin/acpx codex",
  acpxAgent: "overlay-alias",
  rawCommand: "codex",
  agentArgv: ["--resume", "abc"],
};

function makeRefreshDeps(
  probe: (input: unknown) => Promise<unknown> | unknown,
  options: { withProbe?: boolean } = {},
) {
  const { deps, calls } = makeDeps();
  const probeRequests: unknown[] = [];
  const transport = deps.transport as typeof deps.transport & {
    probeAgentCapabilities?: (input: unknown) => Promise<unknown>;
  };
  transport.getSessionModel = async () => {
    calls.push("native-read");
    return { current: "stale-native-model", available: ["stale-native-model"] };
  };
  if (options.withProbe !== false) {
    transport.probeAgentCapabilities = async (input) => {
      probeRequests.push(input);
      return await probe(input);
    };
  }
  deps.sessions.getSession = async () => launchSession;
  return { deps, calls, probeRequests };
}

test("getSessionModel refresh probes the exact launch and never reads the native session", async () => {
  const { deps, calls, probeRequests } = makeRefreshDeps(() => ({
    ok: true,
    models: [
      { modelId: "fresh-a", name: "Fresh A" },
      { modelId: "fresh-b", name: "Fresh B" },
    ],
    efforts: [],
  }));
  const control = new ControlService(deps as never);

  const r = await control.getSessionModel("relay:acc", "backend", { refresh: true });
  expect(r).toEqual({
    current: "gpt-5.2[high]",
    available: ["fresh-a", "fresh-b"],
  });
  expect(probeRequests).toEqual([{
    agent: "codex",
    cwd: "/c",
    driver: "codex-acp",
    settingsPolicy: "isolated",
    agentCommand: "/usr/local/bin/acpx codex",
    acpxAgent: "overlay-alias",
    rawCommand: "codex",
    agentArgv: ["--resume", "abc"],
  }]);
  expect(calls).toEqual([]);
});

test("getSessionModel refresh does not leak the session's target model or alias into the probe", async () => {
  const { deps, probeRequests } = makeRefreshDeps(() => ({
    ok: true,
    models: [{ modelId: "fresh-a", name: "Fresh A" }],
    efforts: [],
  }));
  const control = new ControlService(deps as never);

  await control.getSessionModel("relay:acc", "backend", { refresh: true });
  const serialized = JSON.stringify(probeRequests[0]);
  expect(serialized).not.toContain("gpt-5.2[high]");
  expect(serialized).not.toContain("internal-backend");
});

test("a failed refresh probe throws its diagnostic instead of reporting stale success", async () => {
  const { deps, calls } = makeRefreshDeps(() => {
    throw new Error("adapter auth expired");
  });
  const control = new ControlService(deps as never);

  await expect(
    control.getSessionModel("relay:acc", "backend", { refresh: true }),
  ).rejects.toThrow(
    'model catalog refresh failed for agent "codex" session "internal-backend": adapter auth expired',
  );
  expect(calls).toEqual([]);
});

test("an unsuccessful refresh probe reports its failure kind instead of a cached list", async () => {
  const { deps, calls } = makeRefreshDeps(() => ({
    ok: false,
    failure: "unauthenticated",
    message: "run codex login",
  }));
  const control = new ControlService(deps as never);

  await expect(
    control.getSessionModel("relay:acc", "backend", { refresh: true }),
  ).rejects.toThrow(
    'model catalog refresh failed for agent "codex" session "internal-backend": unauthenticated: run codex login',
  );
  expect(calls).toEqual([]);
});

test("a refresh on a transport without a probe fails loudly, not silently stale", async () => {
  const { deps, calls } = makeRefreshDeps(
    () => ({ ok: true, models: [], efforts: [] }),
    { withProbe: false },
  );
  const control = new ControlService(deps as never);

  await expect(
    control.getSessionModel("relay:acc", "backend", { refresh: true }),
  ).rejects.toThrow("model catalog refresh requires a transport that can probe agent capabilities");
  expect(calls).toEqual([]);
});

test("a native-session restore failure falls back to the exact-launch probe", async () => {
  const { deps, calls, probeRequests } = makeRefreshDeps(() => ({
    ok: true,
    models: [{ modelId: "fresh-a", name: "Fresh A" }],
    efforts: [],
  }));
  deps.transport.getSessionModel = async () => {
    calls.push("native-read");
    throw new Error("Could not restore model provider/openai/gpt-5.2 for session internal-backend");
  };
  const control = new ControlService(deps as never);

  const r = await control.getSessionModel("relay:acc", "backend");
  expect(r).toEqual({ current: "gpt-5.2[high]", available: ["fresh-a"] });
  expect(calls).toEqual(["native-read"]);
  expect(probeRequests).toEqual([{
    agent: "codex",
    cwd: "/c",
    driver: "codex-acp",
    settingsPolicy: "isolated",
    agentCommand: "/usr/local/bin/acpx codex",
    acpxAgent: "overlay-alias",
    rawCommand: "codex",
    agentArgv: ["--resume", "abc"],
  }]);
});

test("an unrelated native-session read error is rethrown unchanged", async () => {
  const { deps, calls, probeRequests } = makeRefreshDeps(() => ({
    ok: true,
    models: [],
    efforts: [],
  }));
  deps.transport.getSessionModel = async () => {
    calls.push("native-read");
    throw new Error("acpx binary crashed");
  };
  const control = new ControlService(deps as never);

  await expect(
    control.getSessionModel("relay:acc", "backend"),
  ).rejects.toThrow("acpx binary crashed");
  expect(probeRequests).toEqual([]);
});

test("a restore-failure fallback reports the original error when the probe also fails", async () => {
  const { deps } = makeRefreshDeps(() => {
    throw new Error("probe boom");
  });
  deps.transport.getSessionModel = async () => {
    throw new Error("Could not restore model provider/openai/gpt-5.2");
  };
  const control = new ControlService(deps as never);

  await expect(
    control.getSessionModel("relay:acc", "backend"),
  ).rejects.toThrow("Could not restore model provider/openai/gpt-5.2");
});

// Issue #524: a pending (cold, rotated or turn-end-stale) read refreshes off the
// request path, so the service announces the session once the catalog is real.
test("a cold pending model read announces the session when the catalog lands", async () => {
  const { deps, events } = makeDeps();
  let pendingReads = 2;
  deps.transport.getSessionModel = async () => {
    if (pendingReads > 0) {
      pendingReads -= 1;
      return { available: [], pending: true };
    }
    return {
      current: "gpt-5.2[high]",
      available: ["gpt-5.2[high]", "gpt-5.2[low]"],
    };
  };
  const control = new ControlService(deps as never);

  // The pending marker stays internal: the control RPC shape is unchanged.
  await expect(
    control.getSessionModel("relay:acc", "backend"),
  ).resolves.toEqual({ available: [] });
  // A second cold read joins the same wait instead of stacking another one.
  await expect(
    control.getSessionModel("relay:acc", "backend"),
  ).resolves.toEqual({ available: [] });
  await control.whenBackgroundIdle();

  expect(events).toEqual([
    {
      type: "sessions-changed",
      readySessionAlias: "internal-backend",
      readyTransportSession: "t",
    },
  ]);
});

test("a stale catalog read at turn end is announced so clients re-read it", async () => {
  const { deps, events } = makeDeps();
  let pendingReads = 1;
  deps.transport.getSessionModel = async () => {
    if (pendingReads > 0) {
      pendingReads -= 1;
      // What `decActiveTurn` leaves behind: the last known catalog, now stale.
      return { current: "before-turn", available: ["before-turn"], pending: true };
    }
    return { current: "after-turn", available: ["after-turn"] };
  };
  const control = new ControlService(deps as never);

  await expect(
    control.getSessionModel("relay:acc", "backend"),
  ).resolves.toEqual({ current: "before-turn", available: ["before-turn"] });
  await control.whenBackgroundIdle();

  expect(events).toEqual([
    {
      type: "sessions-changed",
      readySessionAlias: "internal-backend",
      readyTransportSession: "t",
    },
  ]);
});

test("a pending effort read is announced by the same mechanism", async () => {
  const { deps, events } = makeDeps();
  let pendingReads = 1;
  deps.transport.getSessionEffort = async () => {
    if (pendingReads > 0) {
      pendingReads -= 1;
      return { available: [], pending: true };
    }
    return { current: "medium", available: ["low", "medium", "high"] };
  };
  const control = new ControlService(deps as never);

  await expect(
    control.getSessionEffort("relay:acc", "backend"),
  ).resolves.toEqual({ available: [] });
  await control.whenBackgroundIdle();

  expect(events).toEqual([
    {
      type: "sessions-changed",
      readySessionAlias: "internal-backend",
      readyTransportSession: "t",
    },
  ]);
});

test("a fresh catalog read never announces the session", async () => {
  const { deps, events } = makeDeps();
  const control = new ControlService(deps as never);

  await control.getSessionModel("relay:acc", "backend");
  await control.getSessionEffort("relay:acc", "backend");
  await control.whenBackgroundIdle();

  expect(events).toEqual([]);
});

/** Deterministic clock: each sleep advances virtual time by its own delay, so a
 *  worker that needs longer than the real worker timeouts can be exercised
 *  without waiting on wall-clock time. */
async function withVirtualClock(run: (now: () => number) => Promise<void>): Promise<void> {
  const realNow = Date.now;
  const realSetTimeout = globalThis.setTimeout;
  let virtualNow = 0;
  Date.now = () => virtualNow;
  globalThis.setTimeout = ((fn: () => void, ms: number) => {
    virtualNow += ms;
    queueMicrotask(fn);
    return 0;
  }) as unknown as typeof setTimeout;
  try {
    await run(() => virtualNow);
  } finally {
    Date.now = realNow;
    globalThis.setTimeout = realSetTimeout;
  }
}

const readyBackendEvent = {
  type: "sessions-changed",
  readySessionAlias: "internal-backend",
  readyTransportSession: "t",
};

test("a worker fresh after the old 30s budget is still announced", async () => {
  await withVirtualClock(async (now) => {
    const { deps, events, logs } = makeDeps();
    deps.transport.getSessionModel = async () =>
      now() < 35_000
        ? { available: [], pending: true }
        : { current: "mock-alpha", available: ["mock-alpha", "mock-beta"] };
    const control = new ControlService(deps as never);

    await expect(control.getSessionModel("relay:acc", "backend")).resolves.toEqual({ available: [] });
    await control.whenBackgroundIdle();

    expect(now()).toBeGreaterThanOrEqual(35_000);
    expect(logs.map((entry) => entry.event)).toEqual([]);
    expect(events).toEqual([readyBackendEvent]);
  });
});

test("a fresh model catalog is announced even when the effort read fails", async () => {
  await withVirtualClock(async () => {
    const { deps, events } = makeDeps();
    let modelReads = 0;
    deps.transport.getSessionModel = async () => {
      modelReads += 1;
      return modelReads === 1
        ? { available: [], pending: true }
        : { current: "mock-alpha", available: ["mock-alpha", "mock-beta"] };
    };
    deps.transport.getSessionEffort = async () => {
      throw new Error("effort status timed out");
    };
    const control = new ControlService(deps as never);

    await expect(control.getSessionModel("relay:acc", "backend")).resolves.toEqual({ available: [] });
    await control.whenBackgroundIdle();

    expect(events).toEqual([readyBackendEvent]);
  });
});

test("daemon shutdown cancels the pending-catalog sleep", async () => {
  const { deps, events } = makeDeps();
  deps.transport.getSessionModel = async () => ({ available: [], pending: true });
  const control = new ControlService(deps as never);

  await expect(control.getSessionModel("relay:acc", "backend")).resolves.toEqual({ available: [] });
  control.cancelPendingCatalogWaits();
  await control.whenBackgroundIdle();

  expect(events).toEqual([]);
});
