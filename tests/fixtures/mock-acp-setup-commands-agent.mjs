#!/usr/bin/env node
// ACP agent that advertises slash commands only in the session setup responses
// (`session/new`, `session/load`, `session/resume`). It never emits an
// `available_commands_update` notification, matching newer ACP agents that
// include the initial command list in the setup response object.

import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";

const COMMANDS = [
  { name: "deploy", description: "Deploy the current branch", input: { hint: "environment" }, _meta: { kind: "skill" } },
  { name: "status-check", description: "Check the service status", _meta: { kind: "command" } },
];

function writeFrame(frame) {
  process.stdout.write(`${JSON.stringify(frame)}\n`);
}
function respond(id, result) {
  writeFrame({ jsonrpc: "2.0", id, result });
}

let idleTimer = setTimeout(() => process.exit(0), 60_000);
function refreshIdle() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => process.exit(0), 60_000);
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  refreshIdle();
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (!message || typeof message !== "object" || typeof message.method !== "string") return;
  const { id, method, params } = message;
  switch (method) {
    case "initialize":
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
    case "session/new":
      respond(id, { sessionId: `setup-${randomUUID()}`, availableCommands: COMMANDS });
      break;
    case "session/load":
    case "session/resume":
      respond(id, {
        sessionId: typeof params?.sessionId === "string" ? params.sessionId : `setup-${randomUUID()}`,
        messages: [],
        availableCommands: COMMANDS,
      });
      break;
    case "session/prompt": {
      const sessionId = typeof params?.sessionId === "string" ? params.sessionId : "setup-prompt";
      writeFrame({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId,
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } },
        },
      });
      respond(id, { sessionId, stopReason: "end_turn" });
      break;
    }
    case "session/cancel":
      respond(id, { cancelled: true });
      break;
    case "session/close":
      respond(id, {});
      break;
    case "session/list":
      respond(id, { sessions: [], nextCursor: null });
      break;
    case "session/set_mode":
    case "session/set_model":
      respond(id, {});
      break;
    case "session/set_config_option":
      respond(id, { configOptions: [] });
      break;
    default:
      respond(id, {});
      break;
  }
});

process.stdin.on("end", () => process.exit(0));
