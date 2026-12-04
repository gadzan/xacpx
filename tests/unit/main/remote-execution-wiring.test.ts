import { expect, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildApp } from "../../../src/main";
import { createDirectConversationId, createDirectTopicId } from "../../../src/domain/ids";
import type { ResolvedSession, SessionTransport } from "../../../src/transport/types";
import { rmTemp } from "../../helpers/rm-temp";

function config(remoteExecution?: unknown) {
  return {
    transport: { type: "acpx-bridge", permissionMode: "approve-all", nonInteractivePermissions: "deny" },
    logging: { level: "error", maxSizeBytes: 1024, maxFiles: 1, retentionDays: 1 },
    agents: {
      codex: { driver: "codex" },
      claude: { driver: "claude" },
    },
    workspaces: { backend: { cwd: "/tmp/backend" } },
    ...(remoteExecution !== undefined ? { remoteExecution } : {}),
  };
}

async function paths() {
  const dir = await mkdtemp(join(tmpdir(), "xacpx-remote-wire-"));
  const configPath = join(dir, "config.json");
  const statePath = join(dir, "state.json");
  await writeFile(configPath, JSON.stringify(config({ enabled: true, allowedAgents: ["codex", "claude"] })));
  return { dir, configPath, statePath };
}

function fakeTransport() {
  const calls: string[] = [];
  let failResume = false;
  const transport: SessionTransport = {
    ensureSession: async (session) => { calls.push(`ensure:${session.transportSession}`); },
    tailSessionHistory: async () => ({ text: "" }),
    prompt: async () => ({ text: "ok" }),
    setMode: async () => {},
    cancel: async () => ({ cancelled: false, message: "none" }),
    hasSession: async () => true,
    setModel: async () => {},
    getSessionModel: async () => ({ current: "model-a", available: ["model-a", "model-b"] }),
    setSessionEffort: async () => {},
    getSessionEffort: async () => ({ current: "medium", available: ["medium", "high"] }),
    getAgentSessionId: async (session) => `native:${session.transportSession}`,
    resumeAgentSession: async (session: ResolvedSession, nativeId: string) => {
      calls.push(`resume:${session.transportSession}:${nativeId}`);
      if (failResume) throw new Error("resume failed");
    },
    releaseLogicalSession: async (session) => { calls.push(`release:${session.transportSession}`); },
  };
  return { transport, calls, failResume: (value: boolean) => { failResume = value; } };
}

test("buildApp exposes a remote host only when explicitly enabled", async () => {
  const p = await paths();
  try {
    const enabled = await buildApp(p, { createRuntimeTransport: async () => fakeTransport().transport });
    expect(enabled.remoteAgentHost).toBeDefined();
    await enabled.dispose();
  } finally {
    await rmTemp(p.dir);
  }
});

test("buildApp omits the remote host when remote execution is disabled", async () => {
  const p = await paths();
  await writeFile(p.configPath, JSON.stringify(config({ enabled: false, allowedAgents: ["codex"] })));
  try {
    const disabled = await buildApp(p, { createRuntimeTransport: async () => fakeTransport().transport });
    expect(disabled.remoteAgentHost).toBeUndefined();
    await disabled.dispose();
  } finally {
    await rmTemp(p.dir);
  }
});

test("production Direct turns persist the real native agent session identity", async () => {
  const p = await paths();
  const fake = fakeTransport();
  try {
    const runtime = await buildApp(p, {
      createRuntimeTransport: async () => fake.transport,
      remoteExecutionState: { instanceId: "instance-a" },
    });
    const bot = await runtime.conversations.bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
    const conversationId = createDirectConversationId(bot.id);
    const topicId = createDirectTopicId(bot.id);
    const accepted = await runtime.control.promptConversation({ conversationId, topicId, requestId: "native-id", text: "hello" });
    await runtime.conversations.kick();
    const deadline = Date.now() + 3000;
    while (runtime.control.getRun(accepted.run.id).state !== "completed" && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(runtime.control.getRun(accepted.run.id).state).toBe("completed");
    const binding = runtime.conversations.botRuntime.getDirectBinding({ botId: bot.id, conversationId, topicId });
    expect(binding).toBeDefined();
    const record = runtime.sessions.getLogicalSessionRecord(binding!.sessionAlias)!;
    expect(record.agent_session_id).toBe(`native:${record.transport_session}`);
    await runtime.dispose();
  } finally {
    await rmTemp(p.dir);
  }
});

test("buildApp wires production Direct eager resume and rolls back on failure", async () => {
  const p = await paths();
  const fake = fakeTransport();
  try {
    const runtime = await buildApp(p, {
      createRuntimeTransport: async () => fake.transport,
      remoteExecutionState: { instanceId: "instance-a" },
    });
    const bot = await runtime.conversations.bots.createBot({ name: "Reviewer", agent: "codex", workspace: "backend" });
    const conversationId = createDirectConversationId(bot.id);
    const topicId = createDirectTopicId(bot.id);
    const binding = await runtime.conversations.botRuntime.getOrCreateDirectSession({ botId: bot.id, conversationId, topicId });
    if (binding.scope !== "bot-direct") throw new Error("expected Direct binding");
    const before = runtime.sessions.getLogicalSessionRecord(binding.sessionAlias)!;
    const anchor = {
      instanceId: "instance-a",
      agent: "codex",
      agentLaunchKey: before.transport_agent_command ?? "codex",
      cwd: "/tmp/backend",
      agentSessionId: "native-old",
      transportSession: before.transport_session,
      anchorSeq: 1,
      parkedAt: new Date().toISOString(),
    };
    const input = {
      binding,
      anchor,
      target: { agent: "claude" },
      execution: { agent: "claude", workspace: "backend" },
    };
    const resumed = await runtime.conversations.botRuntime.resumeDirectBinding(input);
    expect(resumed).toMatchObject({ scope: "bot-direct", sessionAlias: binding.sessionAlias, logicalSessionId: binding.logicalSessionId });
    expect(fake.calls.some((call) => call.startsWith("resume:") && call.endsWith(":native-old"))).toBe(true);
    const after = runtime.sessions.getLogicalSessionRecord(binding.sessionAlias)!;
    expect(after.logical_session_id).toBe(before.logical_session_id);
    expect(after.transport_session).not.toBe(before.transport_session);
    expect(after.agent).toBe("claude");

    fake.failResume(true);
    const releasesBeforeFailure = fake.calls.filter((call) => call.startsWith("release:")).length;
    const failed = await runtime.conversations.botRuntime.resumeDirectBinding({
      ...input,
      binding: resumed!,
      target: { agent: "codex" },
      execution: { agent: "codex", workspace: "backend" },
    });
    expect(failed).toBe(false);
    expect(fake.calls.filter((call) => call.startsWith("release:")).length).toBe(releasesBeforeFailure + 1);
    expect(runtime.sessions.getLogicalSessionRecord(binding.sessionAlias)?.agent).toBe("claude");
    await runtime.dispose();
  } finally {
    await rmTemp(p.dir);
  }
});
