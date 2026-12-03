import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { MSG } from "@ganglion/xacpx-relay-protocol";
import { RemoteHostService } from "../../../src/remote-agent/remote-host-service";
import type { ResolvedSession } from "../../../src/transport/types";

const NOW = "2026-12-01T00:00:00.000Z";
const AGENT = String.raw`
import { createInterface } from "node:readline";
function send(m) { process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n"); }
function options() { return [{ type: "select", id: "model", name: "Model", category: "model", currentValue: "a", options: [{ value: "a", name: "A" }, { value: "b", name: "B" }] }, { type: "select", id: "effort", name: "Effort", category: "thought_level", currentValue: "low", options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }] }]; }
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  else if (m.method === "session/new") send({ id: m.id, result: { sessionId: "mock-session", configOptions: options() } });
  else if (m.method === "session/set_model" || m.method === "session/set_config_option") send({ id: m.id, result: { configOptions: options() } });
  else if (m.method === "session/close") send({ id: m.id, result: {} });
  else send({ id: m.id, error: { code: -32601, message: "unknown" } });
});
`;

async function makeService(allowedAgents: string[] = ["mock"]) {
  const base = await mkdtemp(path.join(tmpdir(), "xacpx-host-service-"));
  const agentPath = path.join(base, "agent.mjs");
  await writeFile(agentPath, AGENT, "utf8");
  const sent: Array<{ type: string; payload: any }> = [];
  const service = new RemoteHostService({
    stateDir: path.join(base, "state"),
    allowedAgents,
    agentOverrides: { mock: [process.execPath, agentPath] },
  });
  service.setSender({
    sendCall: async (payload) => { sent.push({ type: MSG.remoteExecCall, payload }); return {}; },
    sendEvent: (payload) => { sent.push({ type: MSG.remoteSessionEvent, payload }); },
  });
  return { base, service, sent };
}

const open = (leaseId = "lease-1") => ({
  leaseId,
  targetInstanceId: "b",
  sourceInstanceId: "a",
  agent: "mock",
  handoff: JSON.stringify({ files: [{ path: "AGENTS.md", content: "guide", size: 5 }], taskToken: "task-token" }),
});

describe("RemoteHostService", () => {
  test("default policy denies remote agents with REMOTE_AGENT_NOT_ALLOWED", async () => {
    const { service, base } = await makeService([]);
    try {
      let error: any;
      try { await service.handleRequest({ type: MSG.remoteSessionOpen, payload: open(), sourceInstanceId: "a" }); }
      catch (caught) { error = caught; }
      expect(error?.code).toBe("REMOTE_AGENT_NOT_ALLOWED");
      expect(service.activeLeases()).toBe(0);
    } finally { await service.dispose(); await rm(base, { recursive: true, force: true }); }
  });

  test("dispatches open/model/effort/catalog/history/close and reclaims on disconnect", async () => {
    const { service, base, sent } = await makeService();
    try {
      const opened = await service.handleRequest({ type: MSG.remoteSessionOpen, payload: open(), sourceInstanceId: "a" }) as any;
      expect(opened.sessionId).toBe("mock-session");
      expect(service.activeLeases()).toBe(1);
      const common = { leaseId: "lease-1", targetInstanceId: "b", sessionId: opened.sessionId };
      expect(await service.handleRequest({ type: MSG.remoteSessionSetModel, payload: { ...common, model: "b" }, sourceInstanceId: "a" })).toEqual({ ok: true });
      expect(await service.handleRequest({ type: MSG.remoteSessionSetEffort, payload: { ...common, effort: "high" }, sourceInstanceId: "a" })).toEqual({ ok: true });
      expect(await service.handleRequest({ type: MSG.remoteModelCatalogRead, payload: { leaseId: "lease-1", targetInstanceId: "b", agent: "mock" }, sourceInstanceId: "a" })).toEqual({ models: [{ id: "a", name: "A" }, { id: "b", name: "B" }] });
      expect(await service.handleRequest({ type: MSG.remoteSessionNativeHistory, payload: common, sourceInstanceId: "a" })).toEqual({ messages: [] });
      expect(await service.handleRequest({ type: MSG.remoteSessionClose, payload: common, sourceInstanceId: "a" })).toEqual({ ok: true });
      expect(service.activeLeases()).toBe(0);
      expect(sent).toEqual([]);

      await service.handleRequest({ type: MSG.remoteSessionOpen, payload: open("lease-2"), sourceInstanceId: "a" });
      await service.onDisconnected();
      expect(service.activeLeases()).toBe(0);
    } finally { await service.dispose(); await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
  });

  test("rejects requests without a Hub-stamped source identity", async () => {
    const { service, base } = await makeService();
    try {
      let error: any;
      try { await service.handleRequest({ type: MSG.remoteSessionOpen, payload: open(), sourceInstanceId: "" }); }
      catch (caught) { error = caught; }
      expect(error?.code).toBe("DELIVERY_DENIED");
    } finally { await service.dispose(); await rm(base, { recursive: true, force: true }); }
  });
});
