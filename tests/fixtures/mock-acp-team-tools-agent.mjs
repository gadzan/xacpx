#!/usr/bin/env node
// ACP mock agent for transparent-team tests: advertises standard HTTP MCP,
// calls the Lead team tools through the official MCP SDK client, and answers
// prompts deterministically so member dispatch/reverse-delivery can be traced.
import { appendFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const argv = process.argv.slice(2);
const tracePath = argv.find((arg) => !arg.startsWith("--"));
const sessions = new Map();
const pending = new Map();
const clientPending = new Map();
let clientRequestSeq = 1000;

function trace(event) {
  if (!tracePath) return;
  try { appendFileSync(tracePath, `${JSON.stringify({ pid: process.pid, ...event })}\n`); } catch {}
}
function writeFrame(frame) { process.stdout.write(`${JSON.stringify(frame)}\n`); }
function respond(id, result) { writeFrame({ jsonrpc: "2.0", id, result }); }
function sessionOf(sessionId) {
  let session = sessions.get(sessionId);
  if (!session) { session = { mcpServers: [], prompts: [] }; sessions.set(sessionId, session); }
  return session;
}
function teamServer(session) {
  const list = Array.isArray(session.mcpServers) ? session.mcpServers : [];
  return list.find((server) => server && server.name === "team") ?? list.find((server) => server && server.type === "http");
}
function headersToObject(headers) {
  if (Array.isArray(headers)) {
    return Object.fromEntries(headers.filter((h) => h && typeof h.name === "string").map((h) => [h.name, String(h.value ?? "")]));
  }
  return headers && typeof headers === "object" ? { ...headers } : {};
}
function redactServers(servers) {
  return Array.isArray(servers) ? servers.map((server) => ({
    type: server?.type, name: server?.name, url: server?.url,
    headerNames: Array.isArray(server?.headers) ? server.headers.map((h) => h?.name) : [],
  })) : [];
}
function textOfToolResult(result) {
  const text = Array.isArray(result?.content) ? result.content.map((item) => item?.text ?? "").join("") : "";
  if (result?.isError) return { isError: true, text };
  try { return { text, json: JSON.parse(text) }; } catch { return { text }; }
}
async function callTeamTool(sessionId, name, args, traceLabel) {
  const session = sessionOf(sessionId);
  const server = teamServer(session);
  if (!server || typeof server.url !== "string") {
    trace({ event: "team-tool", label: traceLabel, tool: name, ok: false, error: "NO_TEAM_SERVER" });
    return { error: "NO_TEAM_SERVER" };
  }
  const client = new Client({ name: "mock-acp-team-tools-agent", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(server.url), {
    requestInit: { headers: headersToObject(server.headers) },
  });
  try {
    await client.connect(transport);
    if (traceLabel === "first") {
      const listed = await client.listTools();
      trace({ event: "team-tools-list", sessionId, tools: listed.tools.map((tool) => tool.name) });
    }
    const raw = await client.callTool({ name, arguments: args });
    const parsed = textOfToolResult(raw);
    trace({ event: "team-tool", sessionId, label: traceLabel, tool: name, args, ok: !parsed.isError, result: parsed });
    return parsed;
  } catch (error) {
    const info = { message: error instanceof Error ? error.message : String(error), code: error?.code ?? null };
    trace({ event: "team-tool", sessionId, label: traceLabel, tool: name, args, ok: false, error: info });
    return { error: info };
  } finally {
    await client.close().catch(() => {});
  }
}
function requestPermission(sessionId) {
  const requestId = ++clientRequestSeq;
  return new Promise((resolve) => {
    clientPending.set(requestId, resolve);
    writeFrame({
      jsonrpc: "2.0", id: requestId, method: "session/request_permission",
      params: {
        sessionId,
        toolCall: { toolCallId: "perm-call-1", title: "Run the requested command", kind: "execute", status: "pending" },
        options: [
          { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
          { optionId: "allow_always", name: "Allow always", kind: "allow_always" },
          { optionId: "reject_once", name: "Reject once", kind: "reject_once" },
          { optionId: "reject_always", name: "Reject always", kind: "reject_always" },
        ],
      },
    });
  });
}
function emitText(sessionId, text) {
  writeFrame({
    jsonrpc: "2.0", method: "session/update",
    params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } },
  });
}
function promptText(params) {
  return (Array.isArray(params?.prompt) ? params.prompt : [])
    .filter((block) => block && block.type === "text")
    .map((block) => block.text ?? "")
    .join("\n");
}
async function handlePrompt(id, params) {
  const sessionId = typeof params?.sessionId === "string" ? params.sessionId : "mock-session";
  const session = sessionOf(sessionId);
  const text = promptText(params);
  session.prompts.push(text);
  trace({ event: "prompt", sessionId, text, mcpServers: redactServers(session.mcpServers) });
  try {
    if (/FAIL_TURN/.test(text)) {
      trace({ event: "prompt-fail", sessionId, text });
      pending.delete(id);
      writeFrame({ jsonrpc: "2.0", id, error: { code: -32000, message: "mock worker failure" } });
      return;
    }
    if (/REQUEST_PERMISSION/.test(text)) {
      trace({ event: "worker-permission-requested", sessionId });
      const permission = await requestPermission(sessionId);
      trace({ event: "worker-permission-result", sessionId, permission });
      emitText(sessionId, `member-done:permission:${permission?.outcome?.outcome ?? "unknown"}`);
      respond(id, { sessionId, stopReason: "end_turn" });
      return;
    }
    if (/HOLD_WORKER/.test(text)) {
      trace({ event: "worker-hold", sessionId, text });
      return;
    }
    const flow = /RUN_TEAM_FLOW(?::([^\n]+))?/.exec(text);
    if (flow) {
      const label = (flow[1] || "Worker One").trim();
      const listed = await callTeamTool(sessionId, "list_members", {}, "first");
      const created = await callTeamTool(sessionId, "create_worker", { label }, "create");
      const memberThreadId = created?.json?.thread?.id ?? created?.json?.member?.memberThreadId;
      let dispatched;
      if (memberThreadId) {
        dispatched = await callTeamTool(sessionId, "send_to_member", {
          memberThreadId,
          text: `worker-task: ${label} build the thing`,
        }, "dispatch");
        await callTeamTool(sessionId, "read_member", { memberThreadId }, "read");
      }
      emitText(sessionId, `lead-dispatched:${memberThreadId ?? "none"}:${dispatched?.json?.dispatches?.[0]?.id ?? "none"}`);
      respond(id, { sessionId, stopReason: "end_turn" });
      return;
    }
    const failFlow = /RUN_TEAM_FAIL_FLOW(?::([^\n]+))?/.exec(text);
    if (failFlow) {
      const label = (failFlow[1] || "Fail Worker").trim();
      const created = await callTeamTool(sessionId, "create_worker", { label }, "create");
      const memberThreadId = created?.json?.thread?.id ?? created?.json?.member?.memberThreadId;
      const dispatched = memberThreadId ? await callTeamTool(sessionId, "send_to_member", {
        memberThreadId, text: "worker-task: FAIL_TURN",
      }, "dispatch") : undefined;
      emitText(sessionId, `lead-dispatched-fail:${memberThreadId ?? "none"}:${dispatched?.json?.dispatches?.[0]?.id ?? "none"}`);
      respond(id, { sessionId, stopReason: "end_turn" });
      return;
    }
    const attach = /ATTACH_TEAM_PARTNER:([^\s]+)/.exec(text);
    if (attach) {
      const attached = await callTeamTool(sessionId, "attach_partner", {
        memberThreadId: attach[1], label: "Partner One",
      }, "attach");
      const dispatched = attached?.json?.member ? await callTeamTool(sessionId, "send_to_member", {
        memberThreadId: attach[1], text: "partner-task: say hello",
      }, "dispatch") : { error: "ATTACH_FAILED" };
      emitText(sessionId, `lead-attached:${attached?.json?.alreadyMember}:${dispatched?.json?.dispatches?.[0]?.id ?? "none"}`);
      respond(id, { sessionId, stopReason: "end_turn" });
      return;
    }
    if (/member-done:|partner-done:/.test(text)) {
      emitText(sessionId, `lead-received:${text.replace(/\s+/g, " ").trim()}`);
    } else if (/partner-task:/.test(text)) {
      emitText(sessionId, `partner-done:${text.trim()}`);
    } else if (/worker-task:|Task failed:|Task stopped:/.test(text)) {
      emitText(sessionId, `member-done:${text.trim()}`);
    } else {
      emitText(sessionId, `lead-ack:${text.trim()}`);
    }
    respond(id, { sessionId, stopReason: "end_turn" });
  } catch (error) {
    trace({ event: "prompt-error", sessionId, error: error instanceof Error ? error.message : String(error) });
    emitText(sessionId, `mock-error:${error instanceof Error ? error.message : String(error)}`);
    respond(id, { sessionId, stopReason: "end_turn" });
  }
}

let idleTimer = setTimeout(() => process.exit(0), 60_000);
function refreshIdle() { clearTimeout(idleTimer); idleTimer = setTimeout(() => process.exit(0), 60_000); }
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  refreshIdle();
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (!message || typeof message !== "object") return;
  if (typeof message.method !== "string") {
    const waiting = message.id !== undefined ? clientPending.get(message.id) : undefined;
    if (waiting) {
      clientPending.delete(message.id);
      waiting(message.result ?? { error: message.error });
    }
    return;
  }
  const { id, method, params } = message;
  switch (method) {
    case "initialize":
      respond(id, {
        protocolVersion: 1,
        authMethods: [],
        agentCapabilities: {
          loadSession: true,
          mcpCapabilities: { http: true },
          promptCapabilities: {},
          sessionCapabilities: { new: {}, load: {}, resume: {}, close: {}, list: {}, cancel: {}, setMode: {}, setModel: {} },
        },
      });
      break;
    case "session/new":
    case "session/load":
    case "session/resume": {
      const sessionId = typeof params?.sessionId === "string" ? params.sessionId : `mock-${randomUUID()}`;
      const session = sessionOf(sessionId);
      if (Array.isArray(params?.mcpServers)) session.mcpServers = params.mcpServers;
      trace({ event: method, sessionId, mcpServers: redactServers(session.mcpServers) });
      respond(id, { sessionId, configOptions: [] });
      break;
    }
    case "session/prompt": {
      const sessionId = params?.sessionId;
      pending.set(id, sessionId);
      void handlePrompt(id, params);
      break;
    }
    case "session/cancel": {
      const sessionId = params?.sessionId;
      for (const [pendingId, pendingSession] of pending) {
        if (pendingSession === sessionId) {
          pending.delete(pendingId);
          respond(pendingId, { sessionId, stopReason: "cancelled" });
        }
      }
      break;
    }
    case "session/set_mode":
    case "session/set_model":
      respond(id, {});
      break;
    case "session/set_config_option":
      respond(id, { configOptions: [] });
      break;
    case "session/list":
      respond(id, { sessions: [], nextCursor: null });
      break;
    default:
      respond(id, {});
      break;
  }
});
process.stdin.on("end", () => process.exit(0));
