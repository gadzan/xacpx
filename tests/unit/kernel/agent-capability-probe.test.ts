import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "bun:test";

import { createAgentRegistry } from "../../../src/acp/agent-registry.js";
import type { AppConfig } from "../../../src/config/types.js";
import { createAgentCapabilityProbe } from "../../../src/kernel/agent-capability-probe.js";
import type { AgentCapabilityProbeResult } from "../../../src/transport/types.js";

function config(agents: AppConfig["agents"]): AppConfig {
  return { agents, transport: {} } as AppConfig;
}

const registry = createAgentRegistry();
const tempRoots: string[] = [];

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "xacpx-capability-probe-"));
  tempRoots.push(root);
  return root;
}

async function diskEntries(root: string): Promise<Record<string, Record<string, unknown>>> {
  return JSON.parse(await readFile(join(root, "capability-cache.json"), "utf8")) as Record<string, Record<string, unknown>>;
}

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("configured model candidates survive a failed cold probe", async () => {
  const runtimeRoot = await tempRoot();
  let calls = 0;
  const probe = createAgentCapabilityProbe({
    instanceId: "local-a",
    config: config({ codex: { driver: "codex", modelCandidates: ["gpt-a", "gpt-b"], model: "gpt-current" } }),
    runtimeRoot,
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
  expect(existsSync(join(runtimeRoot, "capability-cache.json"))).toBe(false);
});

test("probe models merge with configured candidates and preserve efforts", async () => {
  const probe = createAgentCapabilityProbe({
    instanceId: "local-a",
    config: config({ codex: { driver: "codex", modelCandidates: ["gpt-config"] } }),
    runtimeRoot: await tempRoot(),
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

test("effort-only adapters keep efforts when configured models supply the model list", async () => {
  const probe = createAgentCapabilityProbe({
    instanceId: "local-a",
    config: config({ codex: { driver: "codex", modelCandidates: ["gpt-config"] } }),
    runtimeRoot: await tempRoot(),
    loadAgentRegistry: () => registry,
    inspect: async () => ({
      ok: true,
      models: [],
      efforts: ["low", "high"],
      currentEffort: "high",
      effortKnown: true,
    }),
  });

  await expect(probe({ agent: "codex", cwd: "/tmp/workspace" })).resolves.toMatchObject({
    ok: true,
    models: [{ modelId: "gpt-config", source: "config" }],
    efforts: ["low", "high"],
    currentEffort: "high",
    effortKnown: true,
  });
});

test("non-empty probes stay cached across cwd and an injected ttl", async () => {
  let now = 0;
  let calls = 0;
  const probe = createAgentCapabilityProbe({
    instanceId: "local-a",
    config: config({ codex: { driver: "codex" } }),
    runtimeRoot: await tempRoot(),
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
  expect(calls).toBe(1);
  await probe({ agent: "codex", cwd: "/tmp/other-workspace" });
  expect(calls).toBe(1);
});

test("a successful probe writes disk and a recreated probe reuses it without inspecting", async () => {
  const runtimeRoot = await tempRoot();
  let firstCalls = 0;
  const first = createAgentCapabilityProbe({
    instanceId: "local-a",
    config: config({ codex: { driver: "codex" } }),
    runtimeRoot,
    loadAgentRegistry: () => registry,
    now: () => 1_234,
    inspect: async () => {
      firstCalls += 1;
      return {
        ok: true,
        models: [{ modelId: "gpt-probe", name: "Probe" }],
        efforts: ["low", "high"],
        currentEffort: "high",
        effortKnown: true,
      };
    },
  });

  await expect(first({ agent: "codex", cwd: "/tmp/first-workspace" })).resolves.toMatchObject({
    ok: true,
    models: [{ modelId: "gpt-probe", source: "probe" }],
  });
  expect(firstCalls).toBe(1);
  const entries = await diskEntries(runtimeRoot);
  expect(Object.values(entries)).toEqual([{
    models: [{ modelId: "gpt-probe", name: "Probe", source: "probe" }],
    efforts: ["low", "high"],
    currentEffort: "high",
    effortKnown: true,
    fetchedAt: 1_234,
  }]);

  let secondCalls = 0;
  const second = createAgentCapabilityProbe({
    instanceId: "local-a",
    config: config({ codex: { driver: "codex" } }),
    runtimeRoot,
    loadAgentRegistry: () => registry,
    now: () => 99_999_999,
    inspect: async () => {
      secondCalls += 1;
      throw new Error("disk cache should have been used");
    },
  });
  await expect(second({ agent: "codex", cwd: "/tmp/second-workspace" })).resolves.toEqual({
    ok: true,
    models: [{ modelId: "gpt-probe", name: "Probe", source: "probe" }],
    efforts: ["low", "high"],
    currentEffort: "high",
    effortKnown: true,
  });
  expect(secondCalls).toBe(0);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(secondCalls).toBe(0);
});

test("an empty cached model list is re-probed automatically", async () => {
  const runtimeRoot = await tempRoot();
  const first = createAgentCapabilityProbe({
    instanceId: "local-a",
    config: config({ codex: { driver: "codex" } }),
    runtimeRoot,
    loadAgentRegistry: () => registry,
    inspect: async () => ({ ok: true, models: [], efforts: [] }),
  });
  await first({ agent: "codex", cwd: "/tmp/workspace" });
  expect(Object.values(await diskEntries(runtimeRoot))[0]).toMatchObject({ models: [] });

  let calls = 0;
  const second = createAgentCapabilityProbe({
    instanceId: "local-a",
    config: config({ codex: { driver: "codex" } }),
    runtimeRoot,
    loadAgentRegistry: () => registry,
    inspect: async () => {
      calls += 1;
      return { ok: true, models: [{ modelId: "gpt-live", name: "Live" }], efforts: [] };
    },
  });
  await expect(second({ agent: "codex", cwd: "/tmp/workspace" })).resolves.toMatchObject({
    ok: true,
    models: [{ modelId: "gpt-live", source: "probe" }],
  });
  expect(calls).toBe(1);
});

test("refresh bypasses cache, coalesces concurrent calls and replaces disk", async () => {
  const runtimeRoot = await tempRoot();
  let calls = 0;
  const probe = createAgentCapabilityProbe({
    instanceId: "local-a",
    config: config({ codex: { driver: "codex" } }),
    runtimeRoot,
    loadAgentRegistry: () => registry,
    inspect: async () => {
      calls += 1;
      const call = calls;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return { ok: true, models: [{ modelId: `gpt-${call}`, name: `Probe ${call}` }], efforts: [`effort-${call}`] };
    },
  });

  await probe({ agent: "codex", cwd: "/tmp/workspace" });
  await probe({ agent: "codex", cwd: "/tmp/workspace" });
  expect(calls).toBe(1);

  const [first, second] = await Promise.all([
    probe({ agent: "codex", cwd: "/tmp/workspace", refresh: true }),
    probe({ agent: "codex", cwd: "/tmp/workspace", refresh: true }),
  ]);
  expect(calls).toBe(2);
  expect(first).toEqual(second);
  expect(first).toMatchObject({
    ok: true,
    models: [{ modelId: "gpt-2", source: "probe" }],
    efforts: ["effort-2"],
  });
  expect(Object.values(await diskEntries(runtimeRoot))[0]).toMatchObject({
    models: [{ modelId: "gpt-2" }],
    efforts: ["effort-2"],
  });

  let reads = 0;
  const reloaded = createAgentCapabilityProbe({
    instanceId: "local-a",
    config: config({ codex: { driver: "codex" } }),
    runtimeRoot,
    loadAgentRegistry: () => registry,
    inspect: async () => {
      reads += 1;
      throw new Error("disk cache should have been replaced");
    },
  });
  await expect(reloaded({ agent: "codex", cwd: "/tmp/elsewhere" })).resolves.toMatchObject({
    ok: true,
    models: [{ modelId: "gpt-2", source: "probe" }],
  });
  expect(reads).toBe(0);
});

test("a failed refresh keeps the previous non-empty disk cache", async () => {
  const runtimeRoot = await tempRoot();
  let calls = 0;
  let fail = false;
  const probe = createAgentCapabilityProbe({
    instanceId: "local-a",
    config: config({ codex: { driver: "codex" } }),
    runtimeRoot,
    loadAgentRegistry: () => registry,
    inspect: async () => {
      calls += 1;
      if (fail) return { ok: false, failure: "timeout", message: "refresh timed out" };
      return { ok: true, models: [{ modelId: "gpt-cached", name: "Cached" }], efforts: [] };
    },
  });

  await probe({ agent: "codex", cwd: "/tmp/workspace" });
  expect(calls).toBe(1);
  const before = await readFile(join(runtimeRoot, "capability-cache.json"), "utf8");

  fail = true;
  await expect(probe({ agent: "codex", cwd: "/tmp/workspace", refresh: true })).resolves.toMatchObject({
    ok: false,
    failure: "timeout",
  });
  expect(calls).toBe(2);
  expect(await readFile(join(runtimeRoot, "capability-cache.json"), "utf8")).toBe(before);

  await expect(probe({ agent: "codex", cwd: "/tmp/workspace" })).resolves.toMatchObject({
    ok: true,
    models: [{ modelId: "gpt-cached", source: "probe" }],
  });
  expect(calls).toBe(2);
});

test("a corrupt cache file falls back to a live probe and is replaced", async () => {
  const runtimeRoot = await tempRoot();
  await writeFile(join(runtimeRoot, "capability-cache.json"), "{not-json", "utf8");
  let calls = 0;
  const probe = createAgentCapabilityProbe({
    instanceId: "local-a",
    config: config({ codex: { driver: "codex" } }),
    runtimeRoot,
    loadAgentRegistry: () => registry,
    inspect: async () => {
      calls += 1;
      return { ok: true, models: [{ modelId: "gpt-recovered", name: "Recovered" }], efforts: [] };
    },
  });

  await expect(probe({ agent: "codex", cwd: "/tmp/workspace" })).resolves.toMatchObject({
    ok: true,
    models: [{ modelId: "gpt-recovered", source: "probe" }],
  });
  expect(calls).toBe(1);
  expect(Object.values(await diskEntries(runtimeRoot))[0]).toMatchObject({
    models: [{ modelId: "gpt-recovered" }],
  });
});

test("cache keys follow launch config and driver but not manually configured models", async () => {
  const runtimeRoot = await tempRoot();
  let calls = 0;
  const inspect = async (): Promise<AgentCapabilityProbeResult> => {
    calls += 1;
    return { ok: true, models: [{ modelId: `gpt-${calls}`, name: `Probe ${calls}` }], efforts: [] };
  };
  const make = (agent: AppConfig["agents"][string]) => createAgentCapabilityProbe({
    instanceId: "local-a",
    config: config({ codex: agent }),
    runtimeRoot,
    loadAgentRegistry: () => registry,
    inspect,
  });

  await expect(make({ driver: "codex" })({ agent: "codex", cwd: "/tmp/a" })).resolves.toMatchObject({
    models: [{ modelId: "gpt-1" }],
  });
  await expect(make({ driver: "claude" })({ agent: "codex", cwd: "/tmp/a" })).resolves.toMatchObject({
    models: [{ modelId: "gpt-2" }],
  });
  await expect(make({ driver: "codex", argv: ["custom-codex", "--acp"] })({ agent: "codex", cwd: "/tmp/a" }))
    .resolves.toMatchObject({ models: [{ modelId: "gpt-3" }] });
  expect(calls).toBe(3);

  await expect(make({ driver: "codex", modelCandidates: ["manual-model"] })({ agent: "codex", cwd: "/tmp/b" }))
    .resolves.toMatchObject({
      models: [
        { modelId: "manual-model", source: "config" },
        { modelId: "gpt-1", source: "probe" },
      ],
    });
  expect(calls).toBe(3);
});

test("an unconfigured catalog driver resolves its structured ACP command", async () => {
  const seen: string[][] = [];
  const probe = createAgentCapabilityProbe({
    instanceId: "local-a",
    config: config({}),
    runtimeRoot: await tempRoot(),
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

test("remote execution targets fail closed before local config, cache, or inspector use", async () => {
  let calls = 0;
  const probe = createAgentCapabilityProbe({
    instanceId: "local-a",
    config: config({ codex: { driver: "codex", modelCandidates: ["gpt-config"] } }),
    runtimeRoot: await tempRoot(),
    loadAgentRegistry: () => registry,
    inspect: async () => {
      calls += 1;
      return { ok: true, models: [{ modelId: "gpt-probe", name: "Probe" }], efforts: [] };
    },
  });

  await expect(probe({ agent: "codex", cwd: "/tmp/workspace", executionInstanceId: "remote-b" }))
    .rejects.toMatchObject({ code: "remote-unavailable" });
  expect(calls).toBe(0);
});

test("temporary probe failures use a short TTL even when config models provide a fallback", async () => {
  let now = 0;
  let calls = 0;
  const probe = createAgentCapabilityProbe({
    instanceId: "local-a",
    config: config({ codex: { driver: "codex", modelCandidates: ["gpt-config"] } }),
    runtimeRoot: await tempRoot(),
    loadAgentRegistry: () => registry,
    now: () => now,
    failureTtlMs: 15_000,
    inspect: async () => {
      calls += 1;
      return { ok: false, failure: "timeout", message: "timed out" };
    },
  });

  await expect(probe({ agent: "codex", cwd: "/tmp/workspace" })).resolves.toMatchObject({
    ok: true,
    models: [{ modelId: "gpt-config", source: "config" }],
  });
  await expect(probe({ agent: "codex", cwd: "/tmp/workspace" })).resolves.toMatchObject({
    ok: true,
    models: [{ modelId: "gpt-config", source: "config" }],
  });
  expect(calls).toBe(1);
  now = 15_001;
  await probe({ agent: "codex", cwd: "/tmp/workspace" });
  expect(calls).toBe(2);
});

test("cold inspector concurrency is capped while distinct launches still probe independently", async () => {
  let active = 0;
  let maxActive = 0;
  let calls = 0;
  const probe = createAgentCapabilityProbe({
    instanceId: "local-a",
    config: config({ codex: { driver: "codex" } }),
    runtimeRoot: await tempRoot(),
    loadAgentRegistry: () => registry,
    maxConcurrent: 2,
    inspect: async () => {
      calls += 1;
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
      return { ok: true, models: [{ modelId: "gpt-probe", name: "Probe" }], efforts: [] };
    },
  });

  await Promise.all(Array.from({ length: 5 }, (_, index) => probe({
    agent: "codex",
    cwd: "/tmp/workspace",
    agentArgv: [`custom-agent-${index}`],
  })));
  expect(calls).toBe(5);
  expect(maxActive).toBe(2);
});

test("cache size is bounded and evicts the oldest entry", async () => {
  let calls = 0;
  const probe = createAgentCapabilityProbe({
    instanceId: "local-a",
    config: config({ codex: { driver: "codex" } }),
    runtimeRoot: await tempRoot(),
    loadAgentRegistry: () => registry,
    maxEntries: 2,
    inspect: async () => {
      calls += 1;
      return { ok: true, models: [{ modelId: "gpt-probe", name: "Probe" }], efforts: [] };
    },
  });

  const at = (name: string) => probe({ agent: "codex", cwd: "/tmp/workspace", agentArgv: [name] });
  await at("one");
  await at("two");
  await at("three");
  await at("one");
  expect(calls).toBe(4);
});

test("an unresolvable launch without configured models fails clearly", async () => {
  const probe = createAgentCapabilityProbe({
    instanceId: "local-a",
    config: config({ custom: { driver: "custom" } }),
    runtimeRoot: await tempRoot(),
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
