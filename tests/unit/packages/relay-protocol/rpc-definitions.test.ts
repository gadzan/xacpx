import { describe, expect, test } from "bun:test";
import {
  CORE_RPC_NAMES,
  CORE_RPCS,
  type CoreRpcName,
} from "../../../../packages/relay-protocol/src/rpc/definitions";
import { SchemaError } from "../../../../packages/relay-protocol/src/rpc/schema";
import { runtimeStatusSchema } from "../../../../packages/relay-protocol/src/rpc/entities";

const validInputs: Record<CoreRpcName, unknown> = {
  "threads.list": { instanceId: "i1", kind: "session", limit: 10 },
  "threads.get": { instanceId: "i1", threadId: "t1" },
  "threads.create": { instanceId: "i1", kind: "session", agent: "codex", workspace: "w1" },
  "threads.update": { instanceId: "i1", threadId: "t1", title: " renamed " },
  "threads.archive": { instanceId: "i1", threadId: "t1", archived: true },
  "threads.delete": { instanceId: "i1", threadId: "t1", mode: "detach" },
  "threads.fork": { instanceId: "i1", threadId: "t1", atRunId: "r1", title: "Side chat · Main", targetKind: "session", detachParent: true, handoffMode: "full" },
  "threads.switch.set": { instanceId: "i1", threadId: "t1", target: { agent: "codex" } },
  "threads.switch.cancel": { instanceId: "i1", threadId: "t1", revision: 1 },
  "threads.timeline.get": { instanceId: "i1", threadId: "t1", afterSeq: 0, limit: 10 },
  "turns.send": { instanceId: "i1", threadId: "t1", text: "hello", requestId: "req-1" },
  "turns.cancel": { instanceId: "i1", threadId: "t1", runId: "r1" },
  "turns.compact": { instanceId: "i1", threadId: "t1" },
  "turns.compact.status": { instanceId: "i1", threadId: "t1" },
  "turns.queue.list": { instanceId: "i1", threadId: "t1" },
  "turns.queue.cancel": { instanceId: "i1", threadId: "t1", queueItemId: "q1" },
  "turns.queue.edit": { instanceId: "i1", threadId: "t1", queueItemId: "q1", text: "revised prompt", requestId: "req-edit-1" },
  "turns.queue.move": { instanceId: "i1", threadId: "t1", queueItemId: "q1", targetIndex: 0 },
  "turns.queue.pause": { instanceId: "i1", threadId: "t1", paused: true },
  "turns.queue.merge": { instanceId: "i1", threadId: "t1", queueItemIds: ["q1", "q2"] },
  "turns.runs.list": { instanceId: "i1", threadId: "t1", limit: 10 },
  "turns.runs.get": { instanceId: "i1", threadId: "t1", runId: "r1" },
  "turns.trace.get": { instanceId: "i1", threadId: "t1", runId: "r1", cursor: 0, limit: 10 },
  "interactions.list": { instanceId: "i1", limit: 10 },
  "interactions.respond": { instanceId: "i1", interactionId: "int1", answer: "yes" },
  "runtime.models.get": { instanceId: "i1", agent: "codex", workspace: "w1", refresh: true },
  "runtime.capabilities.get": { instanceId: "i1", agent: "codex", workspace: "w1", refresh: true },
  "runtime.health.get": { instanceId: "i1" },
  "remote.instances.list": { includeOffline: true },
  "remote.agents.list": { executionInstanceId: "i2" },
  "workspaces.list": { instanceId: "i1" },
  "workspaces.mutate": { instanceId: "i1", action: "create", name: "repo", cwd: "/repo" },
  "participants.list": { instanceId: "i1", threadId: "t1" },
  "participants.mutate": { instanceId: "i1", threadId: "t1", action: "add", botId: "b1" },
  "participants.remove": { instanceId: "i1", threadId: "t1", participantId: "m1" },
  "policies.get": { instanceId: "i1", threadId: "t1" },
  "policies.update": { instanceId: "i1", threadId: "t1", memory: "on" },
  "files.read": { instanceId: "i1", path: "/repo/a.ts" },
  "files.write": { instanceId: "i1", path: "/repo/a.ts", content: "x" },
  "files.diff": { instanceId: "i1", workspace: "w1" },
  "terminal.open": { instanceId: "i1", cols: 80, rows: 24 },
  "terminal.input": { instanceId: "i1", terminalId: "term1", dataBase64: "aGk=" },
  "terminal.resize": { instanceId: "i1", terminalId: "term1", cols: 80, rows: 24 },
  "terminal.close": { instanceId: "i1", terminalId: "term1" },
  "desktop.open": { instanceId: "i1" },
  "desktop.close": { instanceId: "i1", streamId: "s1" },
  "team.members.list": { instanceId: "i1", leadThreadId: "t1" },
  "team.members.create": { instanceId: "i1", leadThreadId: "t1", label: "Worker", agent: "codex" },
  "team.members.attach": { instanceId: "i1", leadThreadId: "t1", memberThreadId: "t2" },
  "team.members.detach": { instanceId: "i1", leadThreadId: "t1", memberThreadId: "t2", stopActiveTurn: true },
  "team.members.dispatch": { instanceId: "i1", leadThreadId: "t1", memberThreadIds: ["t2"], text: "do it", requestId: "req-1" },
  "team.dispatches.list": { instanceId: "i1", leadThreadId: "t1", limit: 10 },
  "team.templates.list": { instanceId: "i1" },
  "team.templates.mutate": { instanceId: "i1", kind: "role", name: "Security reviewer", prompt: "Inspect security.", readOnly: true },
  "team.templates.remove": { instanceId: "i1", kind: "role", id: "reviewer" },
  "plugins.list": {},
  "plugins.set": { pluginId: "acme", enabled: true, config: { nested: [1, true] } },
  "settings.get": { scope: "user", key: "theme" },
  "settings.update": { scope: "user", key: "theme", value: "dark" },
};

const invalidInputs: Array<[CoreRpcName, unknown]> = [
  ["threads.list", { instanceId: "i1", limit: 201 }],
  ["threads.create", { instanceId: "i1", kind: "unknown" }],
  ["threads.update", { instanceId: "i1", threadId: "t1", expectedRevision: 1 }],
  ["threads.fork", { instanceId: "i1", threadId: "t1", atMessageId: "m1", atRunId: "r1" }],
  ["threads.fork", { instanceId: "i1", threadId: "t1", title: "" }],
  ["threads.fork", { instanceId: "i1", threadId: "t1", title: "   " }],
  ["threads.fork", { instanceId: "i1", threadId: "t1", title: "x".repeat(501) }],
  ["threads.fork", { instanceId: "i1", threadId: "t1", targetKind: "group" }],
  ["threads.timeline.get", { instanceId: "i1", threadId: "t1", beforeSeq: 2, afterSeq: 1 }],
  ["turns.send", { instanceId: "i1", threadId: "t1", text: "x" }],
  ["turns.cancel", { instanceId: "i1", threadId: "t1" }],
  ["turns.compact", { instanceId: "i1" }],
  ["turns.compact.status", { instanceId: "i1" }],
  ["turns.queue.edit", { instanceId: "i1", threadId: "t1", queueItemId: "q1", text: "   " }],
  ["turns.queue.move", { instanceId: "i1", threadId: "t1", queueItemId: "q1", targetIndex: -1 }],
  ["turns.queue.pause", { instanceId: "i1", threadId: "t1" }],
  ["turns.queue.merge", { instanceId: "i1", threadId: "t1", queueItemIds: ["q1"] }],
  ["turns.trace.get", { instanceId: "i1", threadId: "t1", runId: "r1", attempt: 1.5 }],
  ["interactions.respond", { instanceId: "i1", interactionId: "int1", answer: "x".repeat(4_001) }],
  ["remote.agents.list", {}],
  ["workspaces.mutate", { instanceId: "i1", action: "create", name: "repo" }],
  ["participants.mutate", { instanceId: "i1", threadId: "t1", action: "update", participantId: "m1" }],
  ["policies.update", { instanceId: "i1", threadId: "t1", expectedRevision: 1 }],
  ["files.write", { instanceId: "i1", path: "/repo/a.ts", content: "x".repeat(1_000_001) }],
  ["terminal.input", { instanceId: "i1", terminalId: "term1", dataBase64: "***" }],
  ["terminal.resize", { instanceId: "i1", terminalId: "term1", cols: 501, rows: 24 }],
  ["team.members.dispatch", { instanceId: "i1", leadThreadId: "t1", memberThreadIds: ["t2"], text: "   ", requestId: "req-1" }],
  ["team.members.dispatch", { instanceId: "i1", leadThreadId: "t1", memberThreadIds: ["t2", "t2"], text: "go", requestId: "req-1" }],
  ["team.members.dispatch", { instanceId: "i1", leadThreadId: "t1", memberThreadIds: [], text: "go", requestId: "req-1" }],
  ["team.dispatches.list", { instanceId: "i1", leadThreadId: "t1", limit: 201 }],
  ["team.members.create", { instanceId: "i1", leadThreadId: "t1", label: "x".repeat(501) }],
  ["team.templates.mutate", { instanceId: "i1", kind: "role", name: "Missing prompt", readOnly: false }],
  ["team.templates.mutate", { instanceId: "i1", kind: "preset", name: "Empty", slots: [] }],
  ["team.templates.remove", { instanceId: "i1", kind: "other", id: "reviewer" }],
  ["plugins.set", { pluginId: "Bad_Id", enabled: true }],
  ["settings.get", { scope: "instance" }],
  ["settings.update", { scope: "instance", key: "theme", value: "dark" }],
];

describe("core RPC definitions", () => {
  test("runtime status accepts an optional friendly instance name", () => {
    expect(runtimeStatusSchema.parse({ instanceId: "i1", name: "Gadzan-LEGION", online: true, capabilities: [] }))
      .toEqual({ instanceId: "i1", name: "Gadzan-LEGION", online: true, capabilities: [] });
  });

  test("thread output exposes persisted settings", () => {
    const timestamp = "2026-01-01T00:00:00.000Z";
    const thread = {
      id: "t1", kind: "direct", status: "active", clearEpoch: 0, nextSeq: 0, revision: 1,
      createdAt: timestamp, updatedAt: timestamp,
      settings: { avatar: "new-avatar", instructions: "New rule", persona: "Reviewer" },
    };
    expect(CORE_RPCS["threads.get"].output.parse({ thread })).toEqual({ thread });
  });

  test("remote agent output accepts discovery metadata", () => {
    expect(CORE_RPCS["remote.agents.list"].output.parse({ agents: [{
      name: "codex",
      driver: "codex",
      configured: false,
      installed: "builtin",
      modelCandidates: ["gpt-5"],
    }] })).toEqual({ agents: [{
      name: "codex",
      driver: "codex",
      configured: false,
      installed: "builtin",
      modelCandidates: ["gpt-5"],
    }] });
  });

  test("declares exactly 59 RPCs across 14 domains", () => {
    expect(CORE_RPC_NAMES).toHaveLength(59);
    const counts: Record<string, number> = {};
    for (const name of CORE_RPC_NAMES) {
      const domain = CORE_RPCS[name].domain;
      counts[domain] = (counts[domain] ?? 0) + 1;
    }
    expect(counts).toEqual({
      threads: 10,
      turns: 13,
      interactions: 2,
      runtime: 3,
      remote: 2,
      workspaces: 2,
      participants: 3,
      policies: 2,
      files: 3,
      terminal: 4,
      desktop: 2,
      team: 9,
      plugins: 2,
      settings: 2,
    });
  });

  for (const name of CORE_RPC_NAMES) {
    test(`${name} accepts its valid payload`, () => {
      expect(() => CORE_RPCS[name].input.parse(validInputs[name])).not.toThrow();
    });

    test(`${name} rejects unknown keys`, () => {
      expect(() => CORE_RPCS[name].input.parse({ ...(validInputs[name] as object), __unknown: true })).toThrow(SchemaError);
    });

    test(`${name} exports JSON Schema`, () => {
      const input = CORE_RPCS[name].input.toJsonSchema();
      const output = CORE_RPCS[name].output.toJsonSchema();
      expect(input).toBeObject();
      expect(output).toBeObject();
      expect(() => JSON.stringify({ input, output })).not.toThrow();
    });
  }

  for (const [name, input] of invalidInputs) {
    test(`${name} rejects invalid boundary/refinement payload`, () => {
      expect(() => CORE_RPCS[name].input.parse(input)).toThrow(SchemaError);
    });
  }
});
