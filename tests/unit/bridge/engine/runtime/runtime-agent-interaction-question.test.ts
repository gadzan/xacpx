import { expect, test } from "bun:test";
import { chmod, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { RuntimeEngine } from "../../../../../src/bridge/engine/runtime-engine";
import { antigravityAcpShimArgv } from "../../../../../src/adapters/antigravity-shim";

/**
 * End-to-end proof that an Antigravity interaction QUESTION is answered through
 * the form-Elicitation pipeline instead of the permission resolver.
 *
 * The mock agent reports `agentInfo.name = "antigravity-acp"` — the name acpx's
 * refusal is keyed on — and asks a fixed-choice question as
 * `session/request_permission` with an `interaction_` tool-call id. It is
 * launched through xacpx's own ACP shim, which is what makes the request reach
 * the host at all. Under `approve-all` a permission resolver would answer that
 * question with an approval, so the assertion is the opposite: the question must
 * arrive as an ELICITATION whose answer maps back onto the exact optionId.
 *
 * The worker is spawned as a plain Node child and resolves `acpx/runtime` from
 * its own location, so the project's node_modules is linked into the temp dir
 * to make it exercise the acpx this repository depends on.
 */
async function linkProjectModules(dir: string): Promise<void> {
  await symlink(resolve(process.cwd(), "node_modules"), join(dir, "node_modules"));
}

const ANTIGRAVITY_AGENT_SOURCE = `#!/usr/bin/env node
import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
function respond(id, result) { process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n"); }
function update(sessionId, upd) { process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: upd } }) + "\\n"); }
function askQuestion(id, sid) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, method: "session/request_permission", params: {
    sessionId: sid,
    toolCall: { toolCallId: "interaction_deploy_target", title: "Which deployment target should I use?", kind: "other" },
    options: [
      { optionId: "target_production", name: "Production", kind: "allow_once" },
      { optionId: "target_staging", name: "Staging", kind: "allow_once" }
    ]
  } }) + "\\n");
}
let turnId = null;
let sid = "mock-sess";
rl.on("line", (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === "initialize") respond(msg.id, {
    protocolVersion: 1, authMethods: [],
    // The self-reported name acpx refuses to answer questions for.
    agentInfo: { name: "antigravity-acp", version: "1.0.0" },
    agentCapabilities: { loadSession: true, promptCapabilities: {}, sessionCapabilities: { new:{}, load:{}, resume:{}, close:{}, cancel:{} } }
  });
  else if (msg.method === "session/new") respond(msg.id, { sessionId: "mock-sess" });
  else if (msg.method === "session/load" || msg.method === "session/resume") respond(msg.id, { sessionId: msg.params?.sessionId ?? "mock-sess" });
  else if (msg.method === "session/prompt") { turnId = msg.id; sid = msg.params?.sessionId ?? "mock-sess"; askQuestion(500, sid); }
  else if (msg.id === 500) {
    const optionId = msg.result?.outcome?.optionId ?? "cancelled";
    update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "answer=" + optionId } });
    respond(turnId, { sessionId: sid });
  }
  else if (msg.method === "session/cancel") respond(msg.id, {});
  else respond(msg.id, {});
});
`;

test("E2E: an Antigravity interaction question is answered as a form elicitation", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rt-interaction-question-"));
  const stateDir = join(dir, "state", "sessions");
  const queueDir = join(dir, "queue");
  const fenceDir = join(dir, "fences");
  const workerOutDir = join(dir, "dist", "bridge", "engine", "runtime");
  const built = await Bun.build({
    entrypoints: [resolve(process.cwd(), "./src/bridge/engine/runtime/runtime-worker-main.ts")],
    outdir: workerOutDir,
    target: "node",
    external: ["acpx", "node-pty", "fs-ext", "write-file-atomic"],
  });
  if (!built.success) throw new Error(`Bun.build failed: ${built.logs.join("\n")}`);
  const workerFile = join(workerOutDir, "runtime-worker-main.js");
  await linkProjectModules(dir);

  const agentFile = join(dir, "mock-antigravity-agent.mjs");
  await writeFile(agentFile, ANTIGRAVITY_AGENT_SOURCE);
  await chmod(agentFile, 0o755);

  const base = {
    agent: "mock",
    // The shim is what gets the question past acpx's antigravity refusal.
    agentArgv: [...antigravityAcpShimArgv(), agentFile],
    cwd: "/tmp",
    name: "interaction-question",
    logicalSessionId: "interaction-question-1",
  };

  let permissionSeen: Record<string, unknown> | null = null;
  const elicitationSeen: Array<Record<string, unknown>> = [];
  const engine = new RuntimeEngine({
    workerEntryPath: workerFile,
    stateDir,
    queueDir,
    fenceDir,
    // approve-all is the whole point: a permission resolver would answer the
    // question with an approval here.
    permissionMode: "approve-all",
    permissionInteractionCapable: true,
    onPermissionRequest: async (payload) => {
      permissionSeen = payload as unknown as Record<string, unknown>;
      return { outcome: "allow_once" };
    },
    onElicitationRequest: async (payload) => {
      elicitationSeen.push(payload as unknown as Record<string, unknown>);
      return { action: "accept", content: { answer: "target_staging" } };
    },
  } as unknown as ConstructorParameters<typeof RuntimeEngine>[0]);

  try {
    const res = await engine.prompt(
      { ...base, text: "ask me", interactionId: "interaction-question-turn" },
      async () => {},
    );
    // The question must NOT reach the permission resolver at all.
    expect(permissionSeen).toBeNull();
    // It arrives as a form elicitation carrying the agent's own question text.
    expect(elicitationSeen).toHaveLength(1);
    const request = elicitationSeen[0]!.request as {
      mode: string;
      message: string;
      requestedSchema: { properties: Record<string, { oneOf: Array<{ const: string; title: string }> }> };
    };
    expect(request.mode).toBe("form");
    expect(request.message).toBe("Which deployment target should I use?");
    expect(request.requestedSchema.properties.answer.oneOf).toEqual([
      { const: "target_production", title: "Production" },
      { const: "target_staging", title: "Staging" },
    ]);
    // The chosen answer reaches the agent as its own optionId.
    expect(res.text).toContain("answer=target_staging");
  } finally {
    await engine.shutdown().catch(() => {});
    await rm(dir, { recursive: true, force: true });
  }
}, 120_000);

/**
 * The native ACP base has no agent-name gate: an interaction question from an
 * agent launched WITHOUT the shim reaches the host exactly the same way. The
 * shim only existed to defeat acpx's antigravity refusal, so it must stay a
 * no-op for capability purposes — and no future rewrite may reintroduce a
 * name-based gate.
 */
test("E2E: the same question WITHOUT the shim is still a form elicitation", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rt-interaction-noshim-"));
  const stateDir = join(dir, "state", "sessions");
  const queueDir = join(dir, "queue");
  const fenceDir = join(dir, "fences");
  const workerOutDir = join(dir, "dist", "bridge", "engine", "runtime");
  const built = await Bun.build({
    entrypoints: [resolve(process.cwd(), "./src/bridge/engine/runtime/runtime-worker-main.ts")],
    outdir: workerOutDir,
    target: "node",
    external: ["acpx", "node-pty", "fs-ext", "write-file-atomic"],
  });
  if (!built.success) throw new Error(`Bun.build failed: ${built.logs.join("\n")}`);
  const workerFile = join(workerOutDir, "runtime-worker-main.js");
  await linkProjectModules(dir);

  const agentFile = join(dir, "mock-antigravity-agent.mjs");
  await writeFile(agentFile, ANTIGRAVITY_AGENT_SOURCE);
  await chmod(agentFile, 0o755);

  const base = {
    agent: "mock",
    agentArgv: [process.execPath, agentFile],
    cwd: "/tmp",
    name: "interaction-noshim",
    logicalSessionId: "interaction-noshim-1",
  };

  const elicitationSeen: Array<Record<string, unknown>> = [];
  const engine = new RuntimeEngine({
    workerEntryPath: workerFile,
    stateDir,
    queueDir,
    fenceDir,
    permissionMode: "approve-all",
    permissionInteractionCapable: true,
    onElicitationRequest: async (payload) => {
      elicitationSeen.push(payload as unknown as Record<string, unknown>);
      return { action: "accept", content: { answer: "target_production" } };
    },
  } as unknown as ConstructorParameters<typeof RuntimeEngine>[0]);

  try {
    const res = await engine.prompt(
      { ...base, text: "ask me", interactionId: "interaction-noshim-turn" },
      async () => {},
    );
    // Forwarded as a form elicitation, never as a permission approval.
    expect(elicitationSeen).toHaveLength(1);
    expect((elicitationSeen[0]!.request as { mode: string }).mode).toBe("form");
    expect(res.text).toContain("answer=target_production");
  } finally {
    await engine.shutdown().catch(() => {});
    await rm(dir, { recursive: true, force: true });
  }
}, 120_000);

/**
 * The fail-closed half: a question on a route-less turn must not mint a route.
 * The worker forwards it with no route identity at all, and the daemon's broker
 * refuses a route-less elicitation before any renderer is consulted — the same
 * seam `elicitation/create` uses.
 */
test("E2E: a route-less turn's question carries no route identity", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rt-interaction-noroute-"));
  const stateDir = join(dir, "state", "sessions");
  const queueDir = join(dir, "queue");
  const fenceDir = join(dir, "fences");
  const workerOutDir = join(dir, "dist", "bridge", "engine", "runtime");
  const built = await Bun.build({
    entrypoints: [resolve(process.cwd(), "./src/bridge/engine/runtime/runtime-worker-main.ts")],
    outdir: workerOutDir,
    target: "node",
    external: ["acpx", "node-pty", "fs-ext", "write-file-atomic"],
  });
  if (!built.success) throw new Error(`Bun.build failed: ${built.logs.join("\n")}`);
  const workerFile = join(workerOutDir, "runtime-worker-main.js");
  await linkProjectModules(dir);

  const agentFile = join(dir, "mock-antigravity-agent.mjs");
  await writeFile(agentFile, ANTIGRAVITY_AGENT_SOURCE);
  await chmod(agentFile, 0o755);

  const base = {
    agent: "mock",
    agentArgv: [...antigravityAcpShimArgv(), agentFile],
    cwd: "/tmp",
    name: "interaction-noroute",
    logicalSessionId: "interaction-noroute-1",
  };

  const elicitationSeen: Array<Record<string, unknown>> = [];
  const engine = new RuntimeEngine({
    workerEntryPath: workerFile,
    stateDir,
    queueDir,
    fenceDir,
    permissionMode: "approve-all",
    permissionInteractionCapable: true,
    onElicitationRequest: async (payload) => {
      elicitationSeen.push(payload as unknown as Record<string, unknown>);
      return { action: "accept", content: { answer: "target_production" } };
    },
  } as unknown as ConstructorParameters<typeof RuntimeEngine>[0]);

  try {
    // Scope deliberately limited to what this harness proves: the WORKER
    // forwards the question with no route identity. The engine-level stub below
    // bypasses the daemon broker, so it cannot prove the end-to-end outcome —
    // the real broker refuses a route-less elicitation before any renderer runs
    // (see the broker-level test below).
    await engine.prompt({ ...base, text: "ask me" }, async () => {});
    expect(elicitationSeen).toHaveLength(1);
    expect(elicitationSeen[0]).not.toHaveProperty("interactionId");
  } finally {
    await engine.shutdown().catch(() => {});
    await rm(dir, { recursive: true, force: true });
  }
}, 120_000);

/**
 * The permission path stays exactly as it was for ordinary approvals: an agent
 * that does not report the gated name gets its tool approvals resolved by the
 * resolver, never turned into a form.
 */
test("E2E: an ordinary tool approval still reaches the permission resolver", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rt-interaction-ordinary-"));
  const stateDir = join(dir, "state", "sessions");
  const queueDir = join(dir, "queue");
  const fenceDir = join(dir, "fences");
  const workerOutDir = join(dir, "dist", "bridge", "engine", "runtime");
  const built = await Bun.build({
    entrypoints: [resolve(process.cwd(), "./src/bridge/engine/runtime/runtime-worker-main.ts")],
    outdir: workerOutDir,
    target: "node",
    external: ["acpx", "node-pty", "fs-ext", "write-file-atomic"],
  });
  if (!built.success) throw new Error(`Bun.build failed: ${built.logs.join("\n")}`);
  const workerFile = join(workerOutDir, "runtime-worker-main.js");
  await linkProjectModules(dir);

  const agentFile = join(dir, "mock-ordinary-agent.mjs");
  await writeFile(
    agentFile,
    ANTIGRAVITY_AGENT_SOURCE
      // NOT the gated identity, and an ordinary tool-call id.
      .replace('agentInfo: { name: "antigravity-acp", version: "1.0.0" }', 'agentInfo: { name: "some-other-agent", version: "1.0.0" }')
      .replace('toolCallId: "interaction_deploy_target", title: "Which deployment target should I use?"', 'toolCallId: "t1", title: "edit file: npm run test"')
      .replace(
        `options: [
      { optionId: "target_production", name: "Production", kind: "allow_once" },
      { optionId: "target_staging", name: "Staging", kind: "allow_once" }
    ]`,
        `options: [
      { optionId: "allow_once", name: "allow_once", kind: "allow_once" },
      { optionId: "reject_once", name: "reject_once", kind: "reject_once" }
    ]`,
      )
      .replace('text: "answer=" + optionId', 'text: "outcome=" + optionId'),
  );
  await chmod(agentFile, 0o755);

  const base = {
    agent: "mock",
    // The shim is inert here: it only rewrites the gated name, which this agent
    // never reports, so the ordinary path must be unaffected by its presence.
    agentArgv: [...antigravityAcpShimArgv(), agentFile],
    cwd: "/tmp",
    name: "interaction-ordinary",
    logicalSessionId: "interaction-ordinary-1",
  };

  let permissionSeen: Record<string, unknown> | null = null;
  const elicitationSeen: Array<Record<string, unknown>> = [];
  const engine = new RuntimeEngine({
    workerEntryPath: workerFile,
    stateDir,
    queueDir,
    fenceDir,
    permissionMode: "approve-all",
    // Escalate the edit so the resolver asks the host instead of auto-allowing:
    // under a bare approve-all the worker answers locally and never emits a
    // permission.request, which would make this test vacuous.
    permissionPolicy: JSON.stringify({ escalate: ["edit"], defaultAction: "deny" }),
    permissionInteractionCapable: true,
    onPermissionRequest: async (payload) => {
      permissionSeen = payload as unknown as Record<string, unknown>;
      return { outcome: "allow_once" };
    },
    onElicitationRequest: async (payload) => {
      elicitationSeen.push(payload as unknown as Record<string, unknown>);
      return { action: "cancel" };
    },
  } as unknown as ConstructorParameters<typeof RuntimeEngine>[0]);

  try {
    const res = await engine.prompt(
      { ...base, text: "approve me", interactionId: "interaction-ordinary-turn" },
      async () => {},
    );
    expect(elicitationSeen).toEqual([]);
    expect(permissionSeen?.toolCallId).toBe("t1");
    expect(res.text).toContain("outcome=allow_once");
  } finally {
    await engine.shutdown().catch(() => {});
    await rm(dir, { recursive: true, force: true });
  }
}, 120_000);

/**
 * Broker-level proof of the route-less outcome the engine-level E2E above can
 * only assert the shape of.
 *
 * The daemon broker refuses any elicitation with no trusted route before a
 * renderer is consulted, so a question arriving from a scheduled/peer/
 * orchestration turn ends cancelled — the agent sees a protocol cancel, not a
 * guessed answer. The request here is exactly the shape the worker synthesizes
 * (see `buildInteractionElicitationRequest`), so this covers the shipped chain
 * rather than a hand-built equivalent.
 */
test("the broker cancels a synthesized question that carries no route", async () => {
  const { ElicitationInteractionBroker } = await import("../../../../../src/interactions/elicitation-interaction-broker.js");
  const { createTurnInteractionRegistry } = await import("../../../../../src/interactions/turn-interaction-registry.js");
  const { buildInteractionElicitationRequest } = await import(
    "../../../../../src/bridge/engine/runtime/agent-interaction-question.js"
  );

  const synthesized = buildInteractionElicitationRequest({
    sessionId: "session-1",
    toolCall: { toolCallId: "interaction_deploy_target", title: "Which deployment target?", kind: "other" },
    options: [{ optionId: "target_production", name: "Production", kind: "allow_once" }],
  });
  if (!synthesized.ok) throw new Error("expected synthesis to succeed");

  let rendered = 0;
  const broker = new ElicitationInteractionBroker({
    getChannelByChatKey: () =>
      ({
        elicitationModes: ["form"],
        requestElicitation: async () => {
          rendered += 1;
          throw new Error("a route-less question must never reach a renderer");
        },
      }) as never,
    registry: createTurnInteractionRegistry(),
  });

  // No interactionId: precisely the shape the worker forwards for a turn that
  // carried none.
  const result = await broker.resolveElicitation({
    promptRequestId: "prompt-1",
    elicitationRequestId: "elicit-1",
    agentName: "antigravity",
    request: synthesized.request,
  });

  expect(result).toEqual({ action: "cancel" });
  expect(rendered).toBe(0);
});
