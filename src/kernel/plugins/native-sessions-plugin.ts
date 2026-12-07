import { resolve as resolvePath } from "node:path";
import { RpcError, defineRpc, s, type JsonValue } from "@ganglion/xacpx-relay-protocol";

import { getAgentTemplate } from "../../config/agent-templates.js";
import { resolveConfiguredAgentLaunch } from "../../config/resolve-agent-command.js";
import type { AppConfig } from "../../config/types.js";
import type { EngineListInput, EngineSessionInput } from "../../bridge/engine/runtime-engine-contract.js";
import type { Context } from "../context.js";
import type { KernelExtensionRegistry, NativeSessionScanInput } from "../extensions.js";
import type { RuntimeEngineLike } from "../runtime-service.js";
import type { AgentSessionListResult } from "../../transport/types.js";
import type { DbService } from "../../threads/db.js";
import type { Thread } from "../../threads/types.js";
import { assertLocalInstance, type KernelPlugin } from "./shared.js";

export interface NativeSessionsPluginOptions {
  instanceId?: string;
  getInstanceId?: () => string;
  config?: AppConfig;
  runtimeRoot: string;
}

interface NativeEngine extends RuntimeEngineLike {
  listAgentSessions?(input: EngineListInput): Promise<AgentSessionListResult | undefined>;
  resumeAgentSession?(input: EngineSessionInput & { agentSessionId: string }): Promise<unknown>;
  getAgentSessionId?(input: EngineSessionInput): Promise<{ agentSessionId?: string }>;
  deleteSession?(input: EngineSessionInput): Promise<unknown>;
}

interface NativeSessionPolicy {
  sessionId: string;
  requestedSessionId?: string;
  agent: string;
  driver?: string;
  cwd: string;
  attachedAt: string;
}

const sessionSchema = s.object({
  sessionId: s.string().min(1).max(500),
  title: s.string().max(500).optional(),
  summary: s.string().max(500).optional(),
  updatedAt: s.string().max(64).optional(),
  cwd: s.string().max(4_096).optional(),
  attachedThreadId: s.string().min(1).max(200).optional(),
});

const listRpc = defineRpc(
  "plugin.native_sessions.list",
  "native_sessions",
  s.object({
    instanceId: s.string().min(1).max(200),
    agent: s.string().min(1).max(100),
    workspace: s.string().min(1).max(200),
    cursor: s.string().max(2_000).optional(),
  }),
  s.object({
    supported: s.boolean(),
    source: s.enum("agent"),
    cwd: s.string().min(1).max(4_096),
    sessions: s.array(sessionSchema).max(500),
    nextCursor: s.string().max(2_000).optional(),
  }),
);

const attachRpc = defineRpc(
  "plugin.native_sessions.attach",
  "native_sessions",
  s.object({
    instanceId: s.string().min(1).max(200),
    agent: s.string().min(1).max(100),
    workspace: s.string().min(1).max(200),
    agentSessionId: s.string().min(1).max(500),
    title: s.string().min(1).max(500).optional(),
    model: s.string().min(1).max(200).optional(),
    effort: s.string().min(1).max(100).optional(),
  }),
  s.object({
    thread: s.json(),
    created: s.boolean(),
    agentSessionId: s.string().min(1).max(500),
  }),
);

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function nativeSessionOf(thread: Thread): NativeSessionPolicy | undefined {
  const raw = record(thread.policy.nativeSession);
  if (typeof raw.sessionId !== "string" || raw.sessionId.length === 0) return undefined;
  if (typeof raw.agent !== "string" || typeof raw.cwd !== "string") return undefined;
  return {
    sessionId: raw.sessionId,
    ...(typeof raw.requestedSessionId === "string" ? { requestedSessionId: raw.requestedSessionId } : {}),
    agent: raw.agent,
    ...(typeof raw.driver === "string" ? { driver: raw.driver } : {}),
    cwd: raw.cwd,
    attachedAt: typeof raw.attachedAt === "string" ? raw.attachedAt : new Date(0).toISOString(),
  };
}

export const nativeSessionsPlugin: KernelPlugin<NativeSessionsPluginOptions> = (ctx, options) => {
  const db = ctx.db as unknown as DbService;
  const engine = ctx.runtimeEngine.engine as NativeEngine;
  const localInstance = () => options.getInstanceId?.() ?? options.instanceId;
  const extensions = ctx.get("kernelExtensions", false) as KernelExtensionRegistry | undefined;

  const workspaceCwd = (workspace: string): string => {
    const row = db.transaction((session) => session.get<{ path: string }>(
      "SELECT path FROM workspaces WHERE id = ?",
      [workspace],
    ), "deferred");
    if (!row) throw new RpcError("not-found", `workspace not found: ${workspace}`);
    return row.path;
  };

  const launchFor = (agentName: string, cwd: string) => {
    const agentConfig = options.config?.agents?.[agentName];
    const template = agentConfig ?? getAgentTemplate(agentName);
    const driver = agentConfig?.driver ?? template?.driver ?? agentName;
    const launch = resolveConfiguredAgentLaunch(template ?? { driver }, options.config?.transport, {
      runtimeRoot: options.runtimeRoot,
    });
    return {
      agent: agentName,
      driver,
      ...(template?.settingsPolicy ? { settingsPolicy: template.settingsPolicy } : {}),
      ...(launch.agentCommand ? { agentCommand: launch.agentCommand } : {}),
      ...(launch.acpxAgent ? { acpxAgent: launch.acpxAgent } : {}),
      ...(launch.rawCommand ? { rawCommand: launch.rawCommand } : {}),
      ...(launch.agentArgv ? { agentArgv: [...launch.agentArgv] } : {}),
      cwd,
    } satisfies Omit<EngineSessionInput, "name">;
  };

  const attachedBySession = (agent: string, cwd: string): Map<string, string> => {
    const rows = db.transaction((session) => session.all<{ id: string; policy_json: string }>(
      "SELECT id, policy_json FROM threads WHERE kind = 'direct'",
    ), "deferred");
    const result = new Map<string, string>();
    for (const row of rows) {
      try {
        const policy = record(JSON.parse(row.policy_json));
        const native = record(policy.nativeSession);
        if (native.agent !== agent || typeof native.cwd !== "string" || resolvePath(native.cwd) !== resolvePath(cwd)) continue;
        for (const id of [native.sessionId, native.requestedSessionId]) {
          if (typeof id === "string" && !result.has(id)) result.set(id, row.id);
        }
      } catch {
        // A malformed policy row must not hide every attachable session.
      }
    }
    return result;
  };

  ctx.rpc.register(listRpc, async (input) => {
    assertLocalInstance(input.instanceId, localInstance());
    const cwd = workspaceCwd(input.workspace);
    const scanInput: NativeSessionScanInput = {
      instanceId: input.instanceId,
      agent: input.agent,
      workspace: input.workspace,
      cwd,
      ...(input.cursor ? { cursor: input.cursor } : {}),
    };
    let result: AgentSessionListResult | undefined;
    for (const scanner of extensions?.nativeSessionScannerList() ?? []) {
      result = await scanner.scan(scanInput);
      if (result) break;
    }
    if (!result && !extensions && engine.listAgentSessions) {
      result = await engine.listAgentSessions({
        ...launchFor(input.agent, cwd),
        ...(input.cursor ? { cursor: input.cursor } : {}),
        filterCwd: cwd,
      });
    }
    if (!result) {
      return { supported: false, source: "agent" as const, cwd, sessions: [] };
    }
    const attached = attachedBySession(input.agent, cwd);
    const sessions = result.sessions
      .filter((session) => typeof session.cwd !== "string" || resolvePath(session.cwd) === resolvePath(cwd))
      .slice(0, 500)
      .map((session) => ({
        sessionId: session.sessionId,
        ...(typeof session.title === "string" && session.title.trim()
          ? { title: session.title.slice(0, 500), summary: session.title.slice(0, 500) }
          : {}),
        ...(typeof session.updatedAt === "string" ? { updatedAt: session.updatedAt.slice(0, 64) } : {}),
        ...(typeof session.cwd === "string" ? { cwd: session.cwd.slice(0, 4_096) } : {}),
        ...(attached.get(session.sessionId) ? { attachedThreadId: attached.get(session.sessionId)! } : {}),
      }));
    return {
      supported: true,
      source: "agent" as const,
      cwd,
      sessions,
      ...(result.nextCursor ? { nextCursor: result.nextCursor } : {}),
    };
  });

  ctx.rpc.register(attachRpc, async (input) => {
    assertLocalInstance(input.instanceId, localInstance());
    if (!engine.resumeAgentSession) {
      throw new RpcError("native-sessions-unavailable", "this runtime cannot attach agent-native sessions");
    }
    const cwd = workspaceCwd(input.workspace);
    const launch = launchFor(input.agent, cwd);
    const existing = db.transaction((session) => session.all<{ id: string; policy_json: string }>(
      "SELECT id, policy_json FROM threads WHERE kind = 'direct'",
    ), "deferred").find((row) => {
      try {
        const policy = record(JSON.parse(row.policy_json));
        const native = record(policy.nativeSession);
        return (native.sessionId === input.agentSessionId || native.requestedSessionId === input.agentSessionId)
          && native.agent === input.agent
          && typeof native.cwd === "string"
          && resolvePath(native.cwd) === resolvePath(cwd);
      } catch {
        return false;
      }
    });
    if (existing) {
      const native = record(record(JSON.parse(existing.policy_json)).nativeSession);
      const selected = await ctx.rpc.dispatch("threads.get", { instanceId: input.instanceId, threadId: existing.id }) as { thread: JsonValue };
      return {
        thread: selected.thread,
        created: false,
        agentSessionId: typeof native.sessionId === "string" ? native.sessionId : input.agentSessionId,
      };
    }

    const created = await ctx.rpc.dispatch("threads.create", {
      instanceId: input.instanceId,
      kind: "direct",
      agent: input.agent,
      workspace: input.workspace,
      title: input.title ?? `${input.agent} native session`,
    }) as { thread: { id: string } };
    const threadId = created.thread.id;
    let resumeInput: (EngineSessionInput & { agentSessionId: string }) | undefined;
    try {
      const row = db.transaction((session) => session.get<{ id: string; policy_json: string }>(
        "SELECT id, policy_json FROM threads WHERE id = ?",
        [threadId],
      ), "deferred");
      const member = db.transaction((session) => session.get<{ id: string }>(
        "SELECT id FROM members WHERE thread_id = ? ORDER BY CASE role WHEN 'lead' THEN 0 ELSE 1 END, id LIMIT 1",
        [threadId],
      ), "deferred");
      if (!row || !member) throw new RpcError("invalid-thread", "new native-session thread has no lead member");
      const sessionKey = `${threadId}:${member.id}`;
      resumeInput = {
        ...launch,
        ...(input.model ? { model: input.model } : {}),
        ...(input.effort ? { effort: input.effort } : {}),
        name: sessionKey,
        logicalSessionId: sessionKey,
        agentSessionId: input.agentSessionId,
      };
      await engine.resumeAgentSession(resumeInput);
      const verified = await engine.getAgentSessionId?.(resumeInput);
      const actualId = verified?.agentSessionId;
      if (!actualId) throw new RpcError("native-session-not-attached", "the agent did not report a resumable session id");
      const nativeSession: NativeSessionPolicy = {
        sessionId: actualId,
        requestedSessionId: input.agentSessionId,
        agent: input.agent,
        ...(launch.driver ? { driver: launch.driver } : {}),
        cwd,
        attachedAt: new Date().toISOString(),
      };
      const policy = { ...record(JSON.parse(row.policy_json)), nativeSession };
      db.transaction((session) => session.run(
        "UPDATE threads SET policy_json = ?, updated_at = ? WHERE id = ?",
        [JSON.stringify(policy), new Date().toISOString(), threadId],
      ), "immediate");
      if (input.model || input.effort) {
        await ctx.rpc.dispatch("threads.switch.set", {
          instanceId: input.instanceId,
          threadId,
          target: {
            agent: input.agent,
            ...(input.model ? { model: input.model } : {}),
            ...(input.effort ? { effort: input.effort } : {}),
          },
        });
      }
      const selected = await ctx.rpc.dispatch("threads.get", { instanceId: input.instanceId, threadId }) as { thread: JsonValue };
      return { thread: selected.thread, created: true, agentSessionId: actualId };
    } catch (error) {
      if (resumeInput) await engine.deleteSession?.(resumeInput).catch(() => {});
      await ctx.rpc.dispatch("threads.delete", {
        instanceId: input.instanceId,
        threadId,
        mode: "delete",
      }).catch(() => {});
      throw error;
    }
  });
  if (extensions) {
    ctx.effect(() => extensions.registerNativeSessionScanner({
      id: "core:engine",
      priority: -1000,
      scan: async (input) => {
        if (!engine.listAgentSessions) return undefined;
        const launch = launchFor(input.agent, input.cwd);
        return engine.listAgentSessions({
          ...launch,
          ...(input.cursor ? { cursor: input.cursor } : {}),
          filterCwd: input.cwd,
        });
      },
    }), "native-sessions-engine-scanner");
  }
};

nativeSessionsPlugin.inject = ["rpc", "db", "runtimeEngine"];
