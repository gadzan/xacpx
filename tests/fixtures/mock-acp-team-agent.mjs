#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

// Locally controllable ACP agent for the Lead structured plan tool vertical
// proof. It speaks real ACP JSON-RPC over stdio and consumes the standard MCP
// HTTP server through the official MCP SDK client; it does not spawn any MCP
// child process or read a config file.
const argv = process.argv.slice(2);
const tracePath = argv.find((arg) => !arg.startsWith("--"));
const mcpHttp = !argv.includes("--no-http-mcp");
const loadOnly = argv.includes("--load-only");
const persistSessions = argv.includes("--persist-sessions");
const failAttachAtArg = argv.find((arg) => arg.startsWith("--fail-attach-at="));
const failAttachAt = failAttachAtArg ? Number(failAttachAtArg.slice("--fail-attach-at=".length)) : undefined;
let attachCalls = 0;
if (failAttachAtArg && tracePath && existsSync(tracePath)) {
  try {
    attachCalls = readFileSync(tracePath, "utf8").split("\n").filter(Boolean)
      .map((line) => JSON.parse(line))
      .filter((event) => event?.event === "session/resume" || event?.event === "session/load").length;
  } catch {}
}
const sessionsFile = tracePath ? `${tracePath}.sessions.json` : undefined;
const pendingPrompts = new Map();
const sessions = new Map();
if (persistSessions && sessionsFile && existsSync(sessionsFile)) {
  try {
    const stored = JSON.parse(readFileSync(sessionsFile, "utf8"));
    for (const [sessionId, session] of Object.entries(stored)) {
      if (!session || typeof session !== "object") continue;
      sessions.set(sessionId, {
        messages: Array.isArray(session.messages) ? session.messages : [],
        mcpServers: [],
      });
    }
  } catch {}
}
function saveSessions() {
  if (!persistSessions || !sessionsFile) return;
  try {
    writeFileSync(sessionsFile, JSON.stringify(Object.fromEntries(sessions)));
  } catch {}
}

function trace(event) {
  if (!tracePath) return;
  try {
    appendFileSync(tracePath, `${JSON.stringify({ pid: process.pid, ...event })}\n`);
  } catch {}
}

function writeFrame(frame) {
  process.stdout.write(`${JSON.stringify(frame)}\n`);
}
function respond(id, result) {
  writeFrame({ jsonrpc: "2.0", id, result });
}
function respondError(id, error) {
  writeFrame({ jsonrpc: "2.0", id, error });
}
function sessionUpdate(sessionId, update) {
  writeFrame({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update } });
}
function sessionOf(sessionId) {
  let session = sessions.get(sessionId);
  if (!session) {
    session = { messages: [], mcpServers: [] };
    sessions.set(sessionId, session);
  }
  return session;
}
function teamMcpServer(session) {
  const servers = Array.isArray(session.mcpServers) ? session.mcpServers : [];
  return servers.find((server) => server && server.name === "team")
    ?? servers.find((server) => server && server.type === "http");
}
function redactServers(servers) {
  if (!Array.isArray(servers)) return [];
  return servers.map((server) => ({
    type: server?.type,
    name: server?.name,
    url: server?.url,
    headerNames: Array.isArray(server?.headers) ? server.headers.map((header) => header?.name) : [],
  }));
}
function headersToObject(headers) {
  if (Array.isArray(headers)) {
    return Object.fromEntries(headers.filter((header) => header && typeof header.name === "string").map((header) => [header.name, String(header.value ?? "")]));
  }
  return headers && typeof headers === "object" ? { ...headers } : {};
}
function errorInfo(error) {
  return {
    code: typeof error?.code === "number" ? error.code : null,
    message: error instanceof Error ? error.message : String(error),
  };
}

async function runTeamPlanFlow(sessionId, args, markerOverride) {
  const session = sessionOf(sessionId);
  const server = teamMcpServer(session);
  if (!server || typeof server.url !== "string") {
    return { ok: false, error: "NO_TEAM_SERVER", mcpServers: redactServers(session.mcpServers) };
  }
  const marker = markerOverride !== undefined
    ? markerOverride
    : (args && Object.hasOwn(args, "turnMarker") ? args.turnMarker : session.turnMarker);
  const callArgs = marker === null || marker === undefined ? args : { ...args, turnMarker: marker };
  const client = new Client({ name: "mock-acp-team-agent", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(server.url), {
    requestInit: { headers: headersToObject(server.headers) },
  });
  let list;
  let call;
  try {
    await client.connect(transport);
  } catch (error) {
    const failed = { ok: false, url: server.url, stage: "initialize", error: errorInfo(error) };
    trace({ event: "team-plan-flow", sessionId, url: server.url, ...failed });
    return failed;
  }
  try {
    try {
      list = await client.listTools();
    } catch (error) {
      list = { error: errorInfo(error) };
    }
    try {
      call = await client.callTool({ name: "team.submit_plan", arguments: callArgs });
    } catch (error) {
      call = { error: errorInfo(error) };
    }
  } finally {
    await client.close().catch(() => {});
  }
  trace({ event: "team-plan-flow", sessionId, url: server.url, list, call });
  return { ok: true, url: server.url, list, call };
}

async function runDirectHttp(sessionId, payload) {
  const session = sessionOf(sessionId);
  const server = teamMcpServer(session);
  const url = typeof payload.url === "string" ? payload.url : server?.url;
  if (typeof url !== "string") return { ok: false, error: "NO_TEAM_SERVER" };
  const headers = payload.omitAuth
    ? {}
    : payload.headers !== undefined
      ? headersToObject(payload.headers)
      : headersToObject(server?.headers);
  const method = typeof payload.method === "string" ? payload.method : "tools/call";
  const params = method === "tools/list"
    ? {}
    : { name: payload.toolName ?? "team.submit_plan", arguments: payload.arguments ?? payload.toolArgs ?? {} };
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const text = await response.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  trace({ event: "team-plan-direct", sessionId, method, status: response.status, body });
  return { ok: true, status: response.status, body };
}

function currentPromptContent(prompt) {
  if (typeof prompt !== "string") return "";
  let content = prompt;
  const memoryEnd = "[End conversation memory]\n\n";
  const memoryIndex = content.lastIndexOf(memoryEnd);
  if (memoryIndex !== -1) content = content.slice(memoryIndex + memoryEnd.length);
  const personaEnd = "[END BOT PERSONA]\n\n";
  const personaIndex = content.lastIndexOf(personaEnd);
  if (personaIndex !== -1) content = content.slice(personaIndex + personaEnd.length);
  return content;
}

function latestMarker(prompt) {
  if (typeof prompt !== "string") return { kind: null, payload: undefined };
  const markers = [
    ["direct", "team-plan-direct:"],
    ["change", "team-plan-change:"],
    ["twice", "team-plan-twice:"],
    ["after", "team-plan-after:"],
    ["hold", "team-plan-hold:"],
    ["history", "history-check:"],
    ["plan", "team-plan:"],
  ];
  let best;
  for (const [kind, marker] of markers) {
    const index = prompt.lastIndexOf(marker);
    if (index !== -1 && (!best || index > best.index)) best = { kind, index, length: marker.length };
  }
  return best ? { kind: best.kind, payload: prompt.slice(best.index + best.length) } : { kind: null, payload: undefined };
}

function parseTurnMarker(context) {
  if (typeof context !== "string") return null;
  const match = /^Turn marker:\s*([A-Za-z0-9_-]{8,64})$/m.exec(context);
  return match ? match[1] : null;
}

async function handlePrompt(id, params) {
  const sessionId = params?.sessionId;
  const blocks = Array.isArray(params?.prompt) ? params.prompt : [];
  const userBlock = blocks.find((block) => block && block.type === "text"
    && !(Array.isArray(block.annotations?.audience) && block.annotations.audience.includes("assistant"))) ?? blocks[0];
  const prompt = userBlock?.text ?? params?.text ?? "";
  const contextBlock = blocks.find((block) => block && block.type === "text" && block !== userBlock
    && Array.isArray(block.annotations?.audience) && block.annotations.audience.includes("assistant"));
  const session = sessionOf(sessionId);
  const contextText = typeof contextBlock?.text === "string" ? contextBlock.text : "";
  session.turnMarker = parseTurnMarker(contextText);
  const markerAtPrompt = session.turnMarker;
  const rosterMatch = /\[Current team roster\]\n([\s\S]*?)\n\[End current team roster\]/.exec(contextText);
  const rosterTable = rosterMatch
    ? rosterMatch[1].split("\n").filter((line) => line.startsWith("|")).join("\n")
    : null;
  trace({
    event: "prompt",
    sessionId,
    text: typeof prompt === "string" ? prompt : "<non-text>",
    mcpServers: redactServers(session.mcpServers),
    hasTurnMarker: markerAtPrompt !== null,
    contextGenerated: contextText.includes("[Team plan delivery context]"),
    contextHasTeamRoster: rosterTable !== null,
    contextRosterHash: rosterTable ? createHash("sha256").update(rosterTable).digest("hex") : null,
    contextRosterLines: rosterTable ? rosterTable.split("\n").length : 0,
  });
  const currentContent = currentPromptContent(prompt);
  const current = latestMarker(currentContent);
  const taskMatch = current.kind === null
    ? /^\[Team task\]\s+([A-Za-z0-9][A-Za-z0-9._-]{0,63}):\s*([^\n]+)/m.exec(currentContent)
    : null;
  let text;
  if (taskMatch) {
    const taskTitle = taskMatch[2].trim();
    if (/\[hold(?:-once)?\]/i.test(taskTitle)) {
      const holdMarker = tracePath ? `${tracePath}.hold-${taskMatch[1].replace(/[^A-Za-z0-9._-]/g, "_")}` : undefined;
      const once = /\[hold-once\]/i.test(taskTitle);
      if (!once || !holdMarker || !existsSync(holdMarker)) {
        if (holdMarker) {
          try { writeFileSync(holdMarker, "held"); } catch {}
        }
        pendingPrompts.set(id, { sessionId });
        trace({ event: "team-task-hold", sessionId, taskId: taskMatch[1], once });
        return;
      }
    }
    text = `task-result:${taskMatch[1]}:${taskTitle}`;
    if (taskTitle.includes("[emit-credential]")) {
      text = `${text} api_key=test-credential-abc123 sk-testsecret123456 ${"x".repeat(600)}`;
    }
  } else if (current.kind === null && /^\[Team result\]/m.test(currentContent)) {
    text = "lead-report-ack";
  } else if (current.kind === "direct") {
    let payload;
    try {
      payload = JSON.parse(current.payload);
    } catch (error) {
      text = JSON.stringify({ ok: false, error: `bad payload: ${error instanceof Error ? error.message : String(error)}` });
      sessionUpdate(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
      respond(id, { stopReason: "end_turn" });
      return;
    }
    const result = await runDirectHttp(sessionId, payload);
    text = JSON.stringify(result);
  } else if (current.kind === "change") {
    let payload;
    try {
      payload = JSON.parse(current.payload);
    } catch (error) {
      text = JSON.stringify({ ok: false, error: `bad payload: ${error instanceof Error ? error.message : String(error)}` });
      sessionUpdate(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
      respond(id, { stopReason: "end_turn" });
      return;
    }
    const first = await runTeamPlanFlow(sessionId, payload?.first ?? {});
    const second = await runTeamPlanFlow(sessionId, payload?.second ?? {});
    text = JSON.stringify({ ok: true, first, second });
  } else if (current.kind === "twice") {
    let args;
    try {
      args = JSON.parse(current.payload);
    } catch (error) {
      text = JSON.stringify({ ok: false, error: `bad payload: ${error instanceof Error ? error.message : String(error)}` });
      sessionUpdate(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
      respond(id, { stopReason: "end_turn" });
      return;
    }
    const first = await runTeamPlanFlow(sessionId, args);
    const second = await runTeamPlanFlow(sessionId, args);
    text = JSON.stringify({ ok: true, first, second });
  } else if (current.kind === "after") {
    let payload;
    try {
      payload = JSON.parse(current.payload);
    } catch (error) {
      text = JSON.stringify({ ok: false, error: `bad payload: ${error instanceof Error ? error.message : String(error)}` });
      sessionUpdate(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
      respond(id, { stopReason: "end_turn" });
      return;
    }
    const delayMs = Number.isSafeInteger(payload?.delayMs) && payload.delayMs >= 0 ? payload.delayMs : 80;
    sessionUpdate(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "late-flow-scheduled" } });
    respond(id, { stopReason: "end_turn" });
    trace({ event: "team-plan-after-scheduled", sessionId, delayMs });
    setTimeout(() => {
      const run = async () => {
        if (typeof payload?.barrierFile === "string") {
          while (!existsSync(payload.barrierFile)) await new Promise((resolve) => setTimeout(resolve, 5));
        }
        return await runTeamPlanFlow(sessionId, payload?.arguments ?? {}, markerAtPrompt);
      };
      void run().then((result) => {
        trace({ event: "team-plan-late", sessionId, result });
      }, (error) => {
        trace({ event: "team-plan-late", sessionId, error: errorInfo(error) });
      });
    }, delayMs);
    return;
  } else if (current.kind === "hold") {
    let payload;
    try {
      payload = JSON.parse(current.payload);
    } catch (error) {
      text = JSON.stringify({ ok: false, error: `bad payload: ${error instanceof Error ? error.message : String(error)}` });
      sessionUpdate(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
      respond(id, { stopReason: "end_turn" });
      return;
    }
    const delayMs = Number.isSafeInteger(payload?.delayMs) && payload.delayMs >= 0 ? payload.delayMs : 120;
    trace({ event: "team-plan-hold-scheduled", sessionId, delayMs });
    setTimeout(() => {
      const finish = (value) => {
        const output = JSON.stringify(value);
        sessionUpdate(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: output } });
        respond(id, { stopReason: "end_turn" });
      };
      void runTeamPlanFlow(sessionId, payload?.arguments ?? {}, markerAtPrompt).then((result) => {
        trace({ event: "team-plan-hold-result", sessionId, result });
        finish(result);
      }, (error) => {
        trace({ event: "team-plan-hold-result", sessionId, error: errorInfo(error) });
        finish({ ok: false, error: errorInfo(error) });
      });
    }, delayMs);
    return;
  } else if (current.kind === "history") {
    const history = sessionOf(sessionId).messages ?? [];
    trace({ event: "history-check", sessionId, history });
    text = JSON.stringify({ history });
  } else if (current.kind === "plan") {
    let args;
    try {
      args = JSON.parse(current.payload);
    } catch (error) {
      text = JSON.stringify({ ok: false, error: `bad payload: ${error instanceof Error ? error.message : String(error)}` });
      sessionUpdate(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
      respond(id, { stopReason: "end_turn" });
      return;
    }
    text = JSON.stringify(await runTeamPlanFlow(sessionId, args));
  } else {
    text = `reply=${prompt}`;
  }
  if (persistSessions) {
    const session = sessionOf(sessionId);
    session.messages.push({ role: "user", text: typeof prompt === "string" ? prompt : "<non-text>" });
    session.messages.push({ role: "agent", text });
    saveSessions();
  }
  sessionUpdate(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
  respond(id, { stopReason: "end_turn" });
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", async (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (!msg || typeof msg !== "object") return;
  if (typeof msg.method !== "string") return;
  const { id, method, params } = msg;
  try {
    switch (method) {
      case "initialize":
        trace({ event: "initialize", mcpHttp, loadOnly });
        respond(id, {
          protocolVersion: 1,
          authMethods: [],
          agentCapabilities: {
            loadSession: true,
            promptCapabilities: { embeddedContext: true },
            mcpCapabilities: mcpHttp ? { http: true } : { acp: false, http: false, sse: false },
            sessionCapabilities: {
              new: {},
              load: {},
              ...(loadOnly ? {} : { resume: {} }),
              close: {},
              list: {},
              cancel: {},
              setMode: {},
              setModel: {},
            },
          },
        });
        break;
      case "session/new": {
        const sessionId = `mock-team-${randomUUID()}`;
        if (!sessions.has(sessionId)) sessions.set(sessionId, { messages: [], mcpServers: params?.mcpServers ?? [] });
        saveSessions();
        trace({ event: "session/new", sessionId, mcpServers: redactServers(params?.mcpServers) });
        respond(id, { sessionId });
        break;
      }
      case "session/load": {
        const sessionId = typeof params?.sessionId === "string" ? params.sessionId : `mock-load-${randomUUID()}`;
        attachCalls += 1;
        if (failAttachAt !== undefined && attachCalls === failAttachAt) {
          trace({ event: "session/load", sessionId, failed: true });
          respondError(id, { code: -32000, message: "load failed once" });
          break;
        }
        const session = sessionOf(sessionId);
        if (params?.mcpServers !== undefined) session.mcpServers = params.mcpServers;
        saveSessions();
        trace({ event: "session/load", sessionId, mcpServers: redactServers(params?.mcpServers) });
        respond(id, { sessionId, messages: session.messages });
        break;
      }
      case "session/resume": {
        const sessionId = typeof params?.sessionId === "string" ? params.sessionId : `mock-resume-${randomUUID()}`;
        attachCalls += 1;
        if (failAttachAt !== undefined && attachCalls === failAttachAt) {
          trace({ event: "session/resume", sessionId, failed: true });
          respondError(id, { code: -32000, message: "resume failed once" });
          break;
        }
        const session = sessionOf(sessionId);
        if (params?.mcpServers !== undefined) session.mcpServers = params.mcpServers;
        saveSessions();
        trace({ event: "session/resume", sessionId, mcpServers: redactServers(params?.mcpServers) });
        respond(id, { sessionId });
        break;
      }
      case "session/prompt":
        await handlePrompt(id, params);
        break;
      case "session/cancel": {
        for (const [pendingId, pending] of [...pendingPrompts]) {
          if (typeof params?.sessionId === "string" && pending.sessionId !== params.sessionId) continue;
          pendingPrompts.delete(pendingId);
          trace({ event: "team-task-cancelled", sessionId: pending.sessionId });
          respond(pendingId, { sessionId: pending.sessionId, stopReason: "cancelled" });
        }
        if (id !== undefined) respond(id, { cancelled: true });
        break;
      }
      default:
        if (id !== undefined) respond(id, {});
        else if (method) respondError(id, { code: -32601, message: `unknown method ${method}` });
        break;
    }
  } catch (error) {
    if (id !== undefined) respondError(id, { code: -32603, message: error instanceof Error ? error.message : String(error) });
  }
});
process.stdin.on("end", () => process.exit(0));
