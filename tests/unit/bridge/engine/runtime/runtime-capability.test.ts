import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { probeEngineCapabilities } from "../../../../../src/bridge/engine/runtime-capability";
import { BridgeServer } from "../../../../../src/bridge/bridge-server";
import type { BridgeEngine } from "../../../../../src/bridge/engine";
import { BridgeTransport } from "../../../../../src/transport/bridge/bridge-transport";

const nativeRuntime = () => ({
  createNativeAcpRuntime: () => {},
  AcpSessionStore: class {},
  createAgentRegistry: () => {},
  inspectNativeAcpModels: () => {},
});

test("probeEngineCapabilities: returns failure when runtime import throws", async () => {
  const result = await probeEngineCapabilities({
    loadRuntime: () => {
      throw new Error("Module not found: native ACP base");
    },
  });

  expect(result.runtimeAvailable).toBe(false);
  expect(result.runtimeImportOk).toBe(false);
  expect(result.contractProbeOk).toBe(false);
  expect(result.reason).toContain("native ACP base import failed: Module not found");
});

test("probeEngineCapabilities: returns failure when required exports are missing", async () => {
  const result = await probeEngineCapabilities({
    loadRuntime: () => ({
      createNativeAcpRuntime: () => {},
      AcpSessionStore: class {},
      createAgentRegistry: () => {},
      // inspectNativeAcpModels missing
    }),
  });

  expect(result.runtimeAvailable).toBe(false);
  expect(result.runtimeImportOk).toBe(true);
  expect(result.contractProbeOk).toBe(false);
  expect(result.reason).toContain("missing required exports [inspectNativeAcpModels]");
});

test("probeEngineCapabilities: returns failure when a required export has the wrong shape", async () => {
  const result = await probeEngineCapabilities({
    loadRuntime: () => ({
      ...nativeRuntime(),
      AcpSessionStore: {},
    }),
  });

  expect(result.runtimeAvailable).toBe(false);
  expect(result.runtimeImportOk).toBe(true);
  expect(result.contractProbeOk).toBe(false);
  expect(result.reason).toContain("missing required exports [AcpSessionStore]");
});

test("probeEngineCapabilities: returns failure when worker entry is missing", async () => {
  const result = await probeEngineCapabilities({
    loadRuntime: nativeRuntime,
    workerEntryPath: "/nonexistent/path/worker.js",
  });

  expect(result.runtimeAvailable).toBe(false);
  expect(result.runtimeImportOk).toBe(true);
  expect(result.contractProbeOk).toBe(true);
  expect(result.reason).toContain("runtime worker entry not found");
});

test("probeEngineCapabilities: returns failure when RuntimeEngine construction throws", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rt-cap-entry-"));
  try {
    const workerEntry = join(dir, "worker.mjs");
    await writeFile(workerEntry, "export {};\n");
    const result = await probeEngineCapabilities({
      workerEntryPath: workerEntry,
      loadRuntime: nativeRuntime,
      createRuntimeEngine: () => {
        throw new Error("Construction failed: invalid state dir");
      },
    });

    expect(result.runtimeAvailable).toBe(false);
    expect(result.runtimeImportOk).toBe(true);
    expect(result.contractProbeOk).toBe(false);
    expect(result.reason).toContain("RuntimeEngine construction failed: Construction failed");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("probeEngineCapabilities: returns success when all checks pass", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rt-cap-entry-"));
  try {
    const workerEntry = join(dir, "worker.mjs");
    await writeFile(workerEntry, "export {};\n");
    const result = await probeEngineCapabilities({
      workerEntryPath: workerEntry,
      loadRuntime: nativeRuntime,
      createRuntimeEngine: () => ({}),
    });

    expect(result.runtimeAvailable).toBe(true);
    expect(result.runtimeImportOk).toBe(true);
    expect(result.contractProbeOk).toBe(true);
    expect(result.reason).toBeUndefined();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("BridgeServer handles getEngineCapabilities dispatch", async () => {
  const mockCapabilities: BridgeEngineCapabilities = {
    runtimeAvailable: true,
    runtimeImportOk: true,
    contractProbeOk: true,
  };

  const runtime = {} as BridgeEngine;
  const server = new BridgeServer(runtime, 10_000, async () => mockCapabilities);

  const responseLine = await server.handleLine(
    JSON.stringify({
      id: "probe-req-1",
      method: "getEngineCapabilities",
      params: {},
    }),
  );

  expect(responseLine).not.toBeNull();
  const parsed = JSON.parse(responseLine!);
  expect(parsed).toEqual({
    id: "probe-req-1",
    ok: true,
    result: mockCapabilities,
  });
});

test("BridgeTransport.getEngineCapabilities calls bridge method", async () => {
  const mockCapabilities: BridgeEngineCapabilities = {
    runtimeAvailable: false,
    runtimeImportOk: false,
    contractProbeOk: false,
    reason: "worker missing",
  };

  const requests: Array<{ method: string; params: Record<string, unknown> }> = [];
  const client = {
    async request<T>(method: string, params: Record<string, unknown>): Promise<T> {
      requests.push({ method, params });
      return mockCapabilities as unknown as T;
    },
  };

  const transport = new BridgeTransport(client as never);
  const result = await transport.getEngineCapabilities();

  expect(requests).toEqual([{ method: "getEngineCapabilities", params: {} }]);
  expect(result).toEqual(mockCapabilities);
});
