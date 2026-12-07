import { expect, test } from "bun:test";

import { createAgentRegistry } from "../../../src/acp/agent-registry.js";
import type { AppConfig } from "../../../src/config/types.js";
import { createAgentCapabilityProbe } from "../../../src/kernel/agent-capability-probe.js";
import type { AgentCapabilityProbeResult } from "../../../src/transport/types.js";

function config(agents: AppConfig["agents"]): AppConfig {
  return { agents, transport: {} } as AppConfig;
}

const registry = createAgentRegistry();

test("configured model candidates survive a failed cold probe", async () => {
  let calls = 0;
  const probe = createAgentCapabilityProbe({
    config: config({ codex: { driver: "codex", modelCandidates: ["gpt-a", "gpt-b"], model: "gpt-current" } }),
    runtimeRoot: "/tmp/xacpx-probe",
    loadAgentRegistry: () => registry,
    inspect: async () => {
      calls += 1;
      return { ok: false, failure: "timeout", message: "cold start timed out" };
    },
  });

  const result = await probe({ agent: "codex", cwd: "/tmp/workspace" });
  expect(calls).toBe(1);
  expect(result).toMatchObject({
    ok: true,
    currentModelId: "gpt-current",
    efforts: [],
    models: [
      { modelId: "gpt-a", source: "config" },
      { modelId: "gpt-b", source: "config" },
      { modelId: "gpt-current", source: "config" },
    ],
  });
});

test("probe models merge with configured candidates and preserve efforts", async () => {
  const probe = createAgentCapabilityProbe({
    config: config({ codex: { driver: "codex", modelCandidates: ["gpt-config"] } }),
    runtimeRoot: "/tmp/xacpx-probe",
    loadAgentRegistry: () => registry,
    inspect: async () => ({
      ok: true,
      models: [
        { modelId: "gpt-probe", name: "Probe model" },
        { modelId: "gpt-config", name: "Duplicate" },
      ],
      currentModelId: "gpt-probe",
      efforts: ["low", "high"],
      currentEffort: "high",
      effortKnown: true,
    }),
  });

  const result = await probe({ agent: "codex", cwd: "/tmp/workspace" });
  expect(result).toEqual({
    ok: true,
    models: [
      { modelId: "gpt-config", name: "gpt-config", source: "config" },
      { modelId: "gpt-probe", name: "Probe model", source: "probe" },
    ],
    currentModelId: "gpt-probe",
    efforts: ["low", "high"],
    currentEffort: "high",
    effortKnown: true,
  });
});

test("cold probes are cached and concurrent calls share one inspector run", async () => {
  let now = 0;
  let calls = 0;
  const probe = createAgentCapabilityProbe({
    config: config({ codex: { driver: "codex" } }),
    runtimeRoot: "/tmp/xacpx-probe",
    loadAgentRegistry: () => registry,
    now: () => now,
    ttlMs: 1_000,
    inspect: async () => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return { ok: true, models: [{ modelId: "gpt-probe", name: "Probe" }], efforts: [] };
    },
  });

  const [first, second] = await Promise.all([
    probe({ agent: "codex", cwd: "/tmp/workspace" }),
    probe({ agent: "codex", cwd: "/tmp/workspace" }),
  ]);
  expect(first).toEqual(second);
  expect(calls).toBe(1);
  await probe({ agent: "codex", cwd: "/tmp/workspace" });
  expect(calls).toBe(1);

  now = 1_001;
  await probe({ agent: "codex", cwd: "/tmp/workspace" });
  expect(calls).toBe(2);
  await probe({ agent: "codex", cwd: "/tmp/other-workspace" });
  expect(calls).toBe(3);
});

test("an unconfigured catalog driver resolves its structured ACP command", async () => {
  const seen: string[][] = [];
  const probe = createAgentCapabilityProbe({
    config: config({}),
    runtimeRoot: "/tmp/xacpx-probe",
    loadAgentRegistry: () => registry,
    inspect: async (input) => {
      seen.push([...input.agentCommand]);
      return { ok: true, models: [{ modelId: "gemini-pro", name: "Gemini Pro" }], efforts: [] };
    },
  });

  const result = await probe({ agent: "gemini", cwd: "/tmp/workspace" });
  expect(seen).toEqual([["gemini", "--acp"]]);
  expect(result).toMatchObject({ ok: true, models: [{ modelId: "gemini-pro", source: "probe" }] });
});

test("an unresolvable launch without configured models fails clearly", async () => {
  const probe = createAgentCapabilityProbe({
    config: config({ custom: { driver: "custom" } }),
    runtimeRoot: "/tmp/xacpx-probe",
    loadAgentRegistry: () => null,
    inspect: async (): Promise<AgentCapabilityProbeResult> => {
      throw new Error("inspector should not run for a raw command override");
    },
  });

  await expect(probe({ agent: "custom", cwd: "/tmp/workspace" })).resolves.toMatchObject({
    ok: false,
    failure: "unsupported",
  });
});
