import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { MSG } from "@ganglion/xacpx-relay-protocol";
import { RemoteHostService } from "../../../src/remote-agent/remote-host-service";
import type { ResolvedSession } from "../../../src/transport/types";
import { buildAgentHandoff, wrapAgentHandoff } from "../../../src/handoff/agent-handoff";

const NOW = "2026-12-01T00:00:00.000Z";
const AGENT = String.raw`
import { createInterface } from "node:readline";
function send(m) { process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n"); }
function options() { return [{ type: "select", id: "model", name: "Model", category: "model", currentValue: "a", options: [{ value: "a", name: "A" }, { value: "b", name: "B" }] }, { type: "select", id: "effort", name: "Effort", category: "thought_level", currentValue: "low", options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }] }]; }
const pending = new Map();
let nextId = 1000;
function request(method, params) {
  const id = nextId++;
  return new Promise((resolve) => { pending.set(id, resolve); send({ id, method, params }); });
}
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const m = JSON.parse(line);
  if (!m.method) { const resolve = pending.get(m.id); if (resolve) { pending.delete(m.id); resolve(m); } return; }
  if (m.method === "initialize") send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { fs: true } } });
  else if (m.method === "session/new") send({ id: m.id, result: { sessionId: "mock-session", configOptions: options() } });
  else if (m.method === "session/set_model" || m.method === "session/set_config_option") send({ id: m.id, result: { configOptions: options() } });
  else if (m.method === "session/close") send({ id: m.id, result: {} });
  else if (m.method === "fs/read_text_file") send({ id: m.id, result: { content: "from-A" } });
  else if (m.method === "session/prompt") {
    void (async () => {
      const read = await request("fs/read_text_file", { sessionId: m.params.sessionId, path: "hello.txt" });
      send({ method: "session/update", params: { sessionId: m.params.sessionId, update: { sessionUpdate: "tool_call", toolCallId: "read-1", title: "Read", kind: "read", status: "completed", rawInput: { _toolName: "Read", path: "hello.txt" }, rawOutput: { content: read.result.content } } } });
      send({ method: "session/update", params: { sessionId: m.params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: read.result.content } } } });
      send({ id: m.id, result: { stopReason: "end_turn" } });
    })();
  } else send({ id: m.id, error: { code: -32601, message: "unknown" } });
});
`;

async function makeService(allowedAgents: string[] = ["mock"], agentDrivers?: Record<string, string | undefined>) {
  const base = await mkdtemp(path.join(tmpdir(), "xacpx-host-service-"));
  const agentPath = path.join(base, "agent.mjs");
  await writeFile(agentPath, AGENT, "utf8");
  const sent: Array<{ type: string; payload: any }> = [];
  const service = new RemoteHostService({
    stateDir: path.join(base, "state"),
    allowedAgents,
    ...(agentDrivers ? { agentDrivers } : {}),
    agentOverrides: { mock: [process.execPath, agentPath] },
  });
  service.setSender({
    sendRequest: async (type, payload) => {
      sent.push({ type, payload });
      return type === MSG.remoteExecCall ? { content: "from-A" } : {};
    },
    sendEvent: (type, payload) => { sent.push({ type, payload }); },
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
  test("lists only explicitly allowed remote agents", async () => {
    const { service, base } = await makeService(["mock"]);
    try {
      expect(await service.handleRequest({ type: MSG.remoteAgentsList, payload: { targetInstanceId: "b" }, sourceInstanceId: "a" }))
        .toEqual({ agents: [{ name: "mock", driver: undefined }] });
    } finally { await service.dispose(); await rm(base, { recursive: true, force: true }); }
  });

  test("publishes each allowed agent's real B driver and leaves unknown drivers undefined", async () => {
    const { service, base } = await makeService(["alpha", "beta"], { alpha: "omp", beta: undefined });
    try {
      const result = await service.handleRequest({
        type: MSG.remoteAgentsList,
        payload: { targetInstanceId: "b" },
        sourceInstanceId: "a",
      }) as { agents: Array<{ name: string; driver?: string }> };
      expect(result.agents).toStrictEqual([
        { name: "alpha", driver: "omp" },
        { name: "beta", driver: undefined },
      ]);
    } finally { await service.dispose(); await rm(base, { recursive: true, force: true }); }
  });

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

  test("native history strips the internal provider handoff", async () => {
    const { service, base, sent } = await makeService();
    try {
      const opened = await service.handleRequest({ type: MSG.remoteSessionOpen, payload: open(), sourceInstanceId: "a" }) as any;
      const common = { leaseId: "lease-1", targetInstanceId: "b", sessionId: opened.sessionId };
      const handoff = wrapAgentHandoff(buildAgentHandoff({ sourceTitle: "s", surface: "session", history: [{ role: "user", text: "private handoff history" }] }).text);
      await service.handleRequest({ type: MSG.remoteSessionPrompt, payload: { ...common, text: `${handoff}\n\nvisible prompt` }, sourceInstanceId: "a" });
      const deadline = Date.now() + 2000;
      while (!sent.some((entry) => entry.type === MSG.remoteSessionEvent && entry.payload.event?.type === "done") && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      const history = await service.handleRequest({ type: MSG.remoteSessionNativeHistory, payload: common, sourceInstanceId: "a" }) as any;
      expect(history.messages[0].text).toBe("visible prompt");
      expect(JSON.stringify(history)).not.toContain("private handoff history");
      expect(JSON.stringify(history)).not.toContain("<<<HISTORY");
    } finally { await service.dispose(); await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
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
      expect(await service.handleRequest({ type: MSG.remoteModelCatalogRead, payload: { leaseId: "lease-1", targetInstanceId: "b", agent: "mock" }, sourceInstanceId: "a" })).toEqual({ models: [{ id: "a", name: "A" }, { id: "b", name: "B" }], efforts: ["low", "high"], currentEffort: "low" });
      expect(await service.handleRequest({ type: MSG.remoteSessionNativeHistory, payload: common, sourceInstanceId: "a" })).toEqual({ messages: [] });
      await service.handleRequest({ type: MSG.remoteSessionPrompt, payload: { ...common, text: "hello" }, sourceInstanceId: "a" });
      const deadline = Date.now() + 2000;
      while (!sent.some((entry) => entry.type === MSG.remoteSessionEvent) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      expect(sent.some((entry) => entry.type === MSG.remoteExecCall)).toBe(true);
      expect(sent.some((entry) => entry.type === MSG.remoteSessionEvent)).toBe(true);
      expect(await service.handleRequest({ type: MSG.remoteSessionClose, payload: common, sourceInstanceId: "a" })).toEqual({ ok: true });
      expect(service.activeLeases()).toBe(0);

      await service.handleRequest({ type: MSG.remoteSessionOpen, payload: open("lease-2"), sourceInstanceId: "a" });
      await service.handleRequest({ type: MSG.remoteSessionClose, payload: { leaseId: "lease-2", targetInstanceId: "b", sessionId: "mock-session", release: true }, sourceInstanceId: "a" });
      expect(service.activeLeases()).toBe(0);
      await service.handleRequest({ type: MSG.remoteSessionOpen, payload: open("lease-3"), sourceInstanceId: "a" });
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
