#!/usr/bin/env node
// Mock ACP agent for native context compaction tests.
// argv: <recordFile> [mode=compact|no-compact|fail-compact|hold-compact] [agentTag=mock]
// Records every received ACP method and prompt payload without any real model.
import { appendFileSync, existsSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";

const recordFile = process.argv[2];
const mode = process.argv[3] ?? "compact";
const agentTag = process.argv[4] ?? "mock";
const holdReleaseFile = `${recordFile}.release`;
const writeFrame = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`);
const respond = (id, result) => writeFrame({ jsonrpc: "2.0", id, result });
const respondError = (id, code, message) => writeFrame({ jsonrpc: "2.0", id, error: { code, message } });
const record = (entry) => appendFileSync(recordFile, `${JSON.stringify({ ...entry, agent: agentTag })}\n`);
let selectedModel = "mock-model";
let selectedEffort = "low";
const configOptions = () => [
  {
    id: "model", name: "Model", type: "select", category: "model", currentValue: selectedModel,
    options: [{ value: "mock-model", name: "Mock" }],
  },
  {
    id: "effort", name: "Reasoning effort", type: "select", category: "thought_level", currentValue: selectedEffort,
    options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }],
  },
];

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (!message || typeof message.method !== "string") return;
  const { id, method, params } = message;
  const recordMethod = () => record({ method, ...(method === "session/prompt" ? { prompt: params?.prompt } : {}) });
  switch (method) {
    case "initialize":
      recordMethod();
      respond(id, {
        protocolVersion: 1,
        authMethods: [],
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: {},
          sessionCapabilities: { new: {}, load: {}, resume: {}, close: {}, list: {}, cancel: {}, setMode: {}, setModel: {} },
        },
      });
      break;
    case "session/new": {
      recordMethod();
      const availableCommands = [
        ...(mode === "no-compact" ? [] : [{ name: "compact", description: "Compact the conversation context", _meta: { kind: "command" } }]),
        { name: "review", description: "Review changes", input: { hint: "scope" } },
      ];
      respond(id, { sessionId: `compact-${randomUUID()}`, availableCommands, configOptions: configOptions() });
      break;
    }
    case "session/prompt": {
      recordMethod();
      const text = Array.isArray(params?.prompt)
        ? params.prompt.map((block) => typeof block?.text === "string" ? block.text : "").join("")
        : "";
      const emitText = (value) => writeFrame({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: params?.sessionId,
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: value } },
        },
      });
      const emitUsage = (used, size) => writeFrame({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: params?.sessionId,
          update: { sessionUpdate: "usage_update", used, size },
        },
      });
      const waitForRelease = (reply) => {
        const poll = setInterval(() => {
          if (!existsSync(holdReleaseFile)) return;
          clearInterval(poll);
          try { unlinkSync(holdReleaseFile); } catch {}
          reply();
        }, 10);
      };
      if (text === "/compact") {
        if (mode === "fail-compact") {
          respondError(id, -32000, "mock compaction failed");
          break;
        }
        const reply = () => {
          emitUsage(300, 1000);
          emitText("compaction complete");
          respond(id, { stopReason: "end_turn" });
        };
        if (mode === "hold-compact") waitForRelease(reply);
        else reply();
        break;
      }
      if (text === "hold" || text.endsWith("\n\nhold")) {
        const reply = () => {
          emitText("ack:hold");
          respond(id, { stopReason: "end_turn" });
        };
        waitForRelease(reply);
        break;
      }
      if (text === "/compact" || text.startsWith("/")) {
        // Ordinary prompt path (including a memory-prefixed /compact) is an ordinary message.
        emitText(`ordinary:${text}`);
        respond(id, { stopReason: "end_turn" });
        break;
      }
      emitUsage(100, 1000);
      emitText(`ack:${text}`);
      respond(id, { stopReason: "end_turn" });
      break;
    }
    case "session/cancel":
      recordMethod();
      if (id !== undefined) respond(id, { cancelled: true });
      break;
    case "session/set_model":
      recordMethod();
      if (typeof params?.modelId === "string") selectedModel = params.modelId;
      respond(id, { configOptions: configOptions() });
      break;
    case "session/set_config_option":
      recordMethod();
      if (params?.configId === "effort" && typeof params?.value === "string") selectedEffort = params.value;
      respond(id, { configOptions: configOptions() });
      break;
    case "session/close":
    case "session/set_mode":
      recordMethod();
      respond(id, {});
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
