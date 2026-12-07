import { describe, expect, test } from "bun:test";

import type { SessionConfigOption } from "@agentclientprotocol/sdk";

import {
  ACP_MODEL_INSPECT_NPX_TIMEOUT_MS,
  ACP_MODEL_INSPECT_TIMEOUT_MS,
  inspectNativeAcpModels,
  isNpxBasedAgentCommand,
  resolveNativeAcpModelInspectTimeoutMs,
} from "../../../src/acp/acp-model-inspector";
import type { AcpClientFactory, NativeAcpClient } from "../../../src/acp/native-acp-runtime";

const INPUT = { agentCommand: ["mock-agent", "--acp"], cwd: "/workspace" };

function modelOption(): SessionConfigOption {
  return {
    type: "select",
    id: "model",
    name: "Model",
    category: "model",
    currentValue: "model-a",
    options: [
      { value: "model-a", name: "Model A" },
      { value: " model-b ", name: " " },
    ],
  };
}

function effortOption(): SessionConfigOption {
  return {
    type: "select",
    id: "effort",
    name: "Effort",
    category: "thought_level",
    currentValue: "medium",
    options: [
      { value: "low", name: "Low" },
      { value: "high", name: "High" },
    ],
  };
}

function makeFactory(options: {
  configOptions?: SessionConfigOption[] | null;
  initialize?: () => Promise<unknown>;
  newSession?: () => Promise<unknown>;
} = {}) {
  const calls = { initialize: 0, newSession: 0, close: 0, factory: 0 };
  const raw = {
    initialize: async () => { calls.initialize++; return await (options.initialize?.() ?? Promise.resolve({ protocolVersion: 1 })); },
    newSession: async () => {
      calls.newSession++;
      return await (options.newSession?.() ?? Promise.resolve({
        sessionId: "inspect-session",
        configOptions: options.configOptions === undefined ? [modelOption(), effortOption()] : options.configOptions,
      }));
    },
    close: async () => { calls.close++; },
  };
  const clientFactory: AcpClientFactory = () => {
    calls.factory++;
    return raw as unknown as NativeAcpClient;
  };
  return { clientFactory, calls };
}

describe("inspectNativeAcpModels", () => {
  test("maps native model and effort config options onto the capability result", async () => {
    const { clientFactory, calls } = makeFactory();
    const result = await inspectNativeAcpModels(INPUT, { clientFactory });

    expect(result).toEqual({
      ok: true,
      models: [
        { modelId: "model-a", name: "Model A" },
        { modelId: "model-b", name: "model-b" },
      ],
      currentModelId: "model-a",
      efforts: ["low", "high"],
      currentEffort: "medium",
      effortKnown: true,
    });
    expect(calls).toMatchObject({ factory: 1, initialize: 1, newSession: 1, close: 1 });
  });

  test("forwards environment allow and block lists to the probe client", async () => {
    let seen: any;
    const result = await inspectNativeAcpModels({
      ...INPUT, agentProcessEnvAllow: ["PATH"], agentProcessEnvBlock: ["SECRET"],
    }, { clientFactory: ((options: unknown) => { seen = options; return makeFactory().clientFactory(options as never); }) as never });
    expect(result.ok).toBe(true);
    expect(seen).toMatchObject({ agentProcessEnvAllow: ["PATH"], agentProcessEnvBlock: ["SECRET"] });
  });

  test("keeps unsupported, empty, malformed, and effort-only advertisements distinct", async () => {
    const unsupported = await inspectNativeAcpModels(INPUT, {
      clientFactory: makeFactory({ configOptions: [effortOption()] }).clientFactory,
    });
    expect(unsupported).toEqual({
      ok: true,
      models: [],
      efforts: ["low", "high"],
      currentEffort: "medium",
      effortKnown: true,
    });

    const emptyOption: SessionConfigOption = { ...modelOption(), options: [], currentValue: undefined };
    const empty = await inspectNativeAcpModels(INPUT, {
      clientFactory: makeFactory({ configOptions: [emptyOption, effortOption()] }).clientFactory,
    });
    expect(empty).toMatchObject({ ok: true, models: [], efforts: ["low", "high"], effortKnown: true });

    const malformedOption: SessionConfigOption = {
      ...modelOption(),
      options: [{ value: " ", name: "" }],
    };
    const malformed = await inspectNativeAcpModels(INPUT, {
      clientFactory: makeFactory({ configOptions: [malformedOption] }).clientFactory,
    });
    expect(malformed).toEqual({
      ok: false,
      failure: "transport",
      message: "the adapter advertised models the probe could not parse",
    });
  });

  test("classifies authentication, unsupported, and transport errors like the existing inspector", async () => {
    const auth = await inspectNativeAcpModels(INPUT, {
      clientFactory: makeFactory({ initialize: async () => { throw new Error("AUTH_REQUIRED: login required"); } }).clientFactory,
    });
    expect(auth).toEqual({
      ok: false,
      failure: "unauthenticated",
      message: "the adapter requires authentication before it can list models",
    });

    const unsupported = await inspectNativeAcpModels(INPUT, {
      clientFactory: makeFactory({ newSession: async () => { throw new Error("cannot enumerate models"); } }).clientFactory,
    });
    expect(unsupported).toEqual({
      ok: false,
      failure: "unsupported",
      message: "the adapter cannot enumerate models",
    });

    const transport = await inspectNativeAcpModels(INPUT, {
      clientFactory: makeFactory({ initialize: async () => { throw new Error("spawn mock-agent ENOENT"); } }).clientFactory,
    });
    expect(transport).toEqual({ ok: false, failure: "transport", message: "spawn mock-agent ENOENT" });
  });

  test("times out a stalled initialize, closes the client, and adds the npx hint", async () => {
    const { clientFactory, calls } = makeFactory({ initialize: () => new Promise(() => {}) });
    const result = await inspectNativeAcpModels(
      { agentCommand: ["npx", "-y", "mock-agent"], cwd: "/workspace", timeoutMs: 5 },
      { clientFactory },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.failure).toBe("timeout");
      expect(result.message).toContain("npx cold start");
    }
    expect(calls.close).toBe(1);
  });

  test("maps caller abort to a typed transport failure and closes the client", async () => {
    const controller = new AbortController();
    const { clientFactory, calls } = makeFactory({ initialize: () => new Promise(() => {}) });
    const pending = inspectNativeAcpModels({ ...INPUT, signal: controller.signal }, { clientFactory });
    controller.abort();
    const result = await pending;

    expect(result).toEqual({
      ok: false,
      failure: "transport",
      message: "the model inspection was aborted before the adapter advertised models",
    });
    expect(calls.close).toBe(1);
  });

  test("uses the longer npx budget and keeps explicit timeout overrides", () => {
    expect(ACP_MODEL_INSPECT_TIMEOUT_MS).toBe(75_000);
    expect(ACP_MODEL_INSPECT_NPX_TIMEOUT_MS).toBe(120_000);
    expect(isNpxBasedAgentCommand(["/tools/npx.cmd", "-y", "agent"])).toBe(true);
    expect(isNpxBasedAgentCommand(["node", "/runtime/agent.js"])).toBe(false);
    expect(resolveNativeAcpModelInspectTimeoutMs(["npx", "agent"])).toBe(120_000);
    expect(resolveNativeAcpModelInspectTimeoutMs(["node", "agent.js"])).toBe(75_000);
    expect(resolveNativeAcpModelInspectTimeoutMs(["npx", "agent"], 1_000)).toBe(1_000);
  });

  test("logs only the launch digest and status", async () => {
    const lines: string[] = [];
    const { clientFactory } = makeFactory({ configOptions: [] });
    await inspectNativeAcpModels(
      { agentCommand: ["secret-agent", "--token", "hunter2"], cwd: "/workspace" },
      { clientFactory, log: (line) => lines.push(line) },
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^native-acp-model-inspector [0-9a-f]{8} unsupported$/);
    expect(lines[0]).not.toContain("secret-agent");
    expect(lines[0]).not.toContain("hunter2");
  });
});
