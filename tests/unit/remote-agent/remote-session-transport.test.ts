import { describe, expect, test } from "bun:test";

import { RemoteSessionTransportAdapter } from "../../../src/remote-agent/remote-session-transport";
import type { RemoteSessionClient } from "../../../src/remote-agent/remote-session-client";
import type { XacpxRuntimeEvent, XacpxTurnResult } from "../../../src/bridge/engine/runtime/runtime-contract";
import type { ResolvedSession } from "../../../src/transport/types";

const session: ResolvedSession = {
  alias: "remote", agent: "codex", workspace: "backend", transportSession: "transport-1", cwd: "/tmp/workspace",
};

function turn(events: XacpxRuntimeEvent[], result: XacpxTurnResult = { status: "completed", stopReason: "end_turn" }) {
  let release: (() => void) | undefined;
  return {
    runId: "run-1",
    events: (async function* () { for (const event of events) yield event; })(),
    result: Promise.resolve(result),
    cancel: async () => { release?.(); },
    set release(value: () => void) { release = value; },
  };
}

function fakeClient(overrides: Record<string, unknown> = {}) {
  const calls: Array<[string, unknown[]]> = [];
  const client = {
    openSession: async (...args: unknown[]) => { calls.push(["open", args]); return { leaseId: "lease-1", sessionId: "sess-b", mirrorRoot: "/mirror/fs" }; },
    prompt: async (...args: unknown[]) => { calls.push(["prompt", args]); return turn([
      { type: "text_delta", text: "hello " },
      { type: "text_delta", text: "world", stream: "output" },
      { type: "text_delta", text: "thinking", stream: "thought" },
      { type: "tool_call", text: "Read", title: "Read file", toolCallId: "tool-1", status: "completed", kind: "read", machineToolName: "Read", rawInput: { path: "a.txt" }, rawOutput: { content: "x" }, content: [{ type: "text", text: "x" }] } as XacpxRuntimeEvent,
      { type: "status", text: "plan", tag: "plan", entries: [{ content: "step", status: "completed" }] },
      { type: "status", text: "usage", tag: "usage", used: 10, size: 100, cost: { amount: 0.1, currency: "USD" } },
      { type: "status", text: "commands", tag: "commands", availableCommands: [{ name: "review" }] },
    ]); },
    setModel: async (...args: unknown[]) => { calls.push(["setModel", args]); return { ok: true }; },
    setEffort: async (...args: unknown[]) => { calls.push(["setEffort", args]); return { ok: true }; },
    readModelCatalog: async (...args: unknown[]) => { calls.push(["catalog", args]); return { models: [{ id: "a", name: "A" }], efforts: ["low", "high"], currentEffort: "low" }; },
    readNativeHistory: async (...args: unknown[]) => { calls.push(["history", args]); return { messages: [{ role: "user", text: "old" }] }; },
    cancel: async (...args: unknown[]) => { calls.push(["cancel", args]); return { ok: true }; },
    closeSession: async (...args: unknown[]) => { calls.push(["close", args]); },
    hasLease: () => true,
    dispose: () => { calls.push(["dispose", []]); },
    ...overrides,
  };
  return { client: client as unknown as RemoteSessionClient, calls };
}

describe("RemoteSessionTransportAdapter", () => {
  test("forwards stream, thought, structured tool fields, plan, usage, and commands", async () => {
    const { client } = fakeClient();
    const transport = new RemoteSessionTransportAdapter({ client, targetInstanceId: "b" });
    const segments: string[] = [];
    const thoughts: string[] = [];
    const tools: any[] = [];
    const plans: any[] = [];
    const usages: any[] = [];
    const commands: any[] = [];
    await transport.ensureSession(session);
    expect(await transport.hasSession(session)).toBe(true);
    const result = await transport.prompt(session, "go", undefined, undefined, {
      onSegment: (text) => { segments.push(text); },
      onThought: (text) => { thoughts.push(text); },
      onToolEvent: (tool) => { tools.push(tool); },
      onPlan: (plan) => { plans.push(plan); },
      onUsage: (usage) => { usages.push(usage); },
      onCommands: (list) => { commands.push(list); },
    });
    expect(result.text).toBe("hello world");
    expect(segments).toEqual(["hello ", "world"]);
    expect(thoughts).toEqual(["thinking"]);
    expect(tools[0]).toMatchObject({ machineToolName: "Read", rawInput: { path: "a.txt" }, rawOutput: { content: "x" }, content: [{ type: "text", text: "x" }] });
    expect(plans[0]).toEqual([{ content: "step", status: "completed" }]);
    expect(usages[0]).toMatchObject({ used: 10, size: 100, cost: { amount: 0.1, currency: "USD" } });
    expect(commands[0]).toEqual([{ name: "review" }]);
    await transport.setModel(session, "b");
    await transport.setSessionEffort(session, "high");
    expect(await transport.getSessionModel(session)).toEqual({ current: "b", available: ["a"] });
    expect(await transport.getSessionEffort(session)).toEqual({ current: "high", available: ["low", "high"] });
    expect((await transport.readNativeHistory(session)).messages[0]?.text).toBe("old");
    await transport.close(session);
    expect(await transport.hasSession(session)).toBe(false);
  });

  test("a closed lease is reopened on the next ensure instead of staying warm", async () => {
    let active = true;
    const { client, calls } = fakeClient({ hasLease: () => active });
    const transport = new RemoteSessionTransportAdapter({ client, targetInstanceId: "b" });
    await transport.ensureSession(session);
    active = false;
    expect(await transport.hasSession(session)).toBe(false);
    await transport.ensureSession(session);
    expect(calls.filter(([name]) => name === "open")).toHaveLength(2);
    expect(await transport.hasSession(session)).toBe(false);
  });

  test("cancel targets the active remote run", async () => {
    let wake: (() => void) | undefined;
    const stalled = {
      runId: "run-cancel",
      events: (async function* () { await new Promise<void>((resolve) => { wake = resolve; }); })(),
      result: Promise.resolve({ status: "cancelled" as const }),
      cancel: async () => { wake?.(); },
    };
    const { client, calls } = fakeClient({ prompt: async () => stalled, cancel: async (...args: unknown[]) => { calls.push(["cancel", args]); wake?.(); return { ok: true }; } });
    const transport = new RemoteSessionTransportAdapter({ client, targetInstanceId: "b" });
    await transport.ensureSession(session);
    const prompting = transport.prompt(session, "go");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await transport.cancel(session)).toMatchObject({ cancelled: true });
    expect(calls.find(([name]) => name === "cancel")?.[1]).toEqual(["lease-1", "run-cancel"]);
    await prompting;
  });

  test("timeout cancels the remote run and rejects", async () => {
    let wake: (() => void) | undefined;
    const stalled = {
      runId: "run-timeout",
      events: (async function* () { await new Promise<void>((resolve) => { wake = resolve; }); })(),
      result: Promise.resolve({ status: "cancelled" as const }),
      cancel: async () => { wake?.(); },
    };
    const { client } = fakeClient({ prompt: async () => stalled, cancel: stalled.cancel });
    const transport = new RemoteSessionTransportAdapter({ client, targetInstanceId: "b", promptTimeoutMs: 10 });
    await transport.ensureSession(session);
    let error: Error | undefined;
    try { await transport.prompt(session, "wait"); } catch (caught) { error = caught as Error; }
    expect(error?.message).toContain("timed out");
  });

  test("failed remote results reject with the host error", async () => {
    const { client } = fakeClient({ prompt: async () => turn([], { status: "failed", error: { message: "agent failed" } }) });
    const transport = new RemoteSessionTransportAdapter({ client, targetInstanceId: "b" });
    await transport.ensureSession(session);
    let error: Error | undefined;
    try { await transport.prompt(session, "go"); } catch (caught) { error = caught as Error; }
    expect(error?.message).toBe("agent failed");
  });

  test("failed run-scoped cancel closes its owned lease and rejects the prompt with a verifiable failure", async () => {
    let wake: (() => void) | undefined;
    const stalled = {
      runId: "run-cancel-fail",
      events: (async function* () { await new Promise<void>((resolve) => { wake = resolve; }); })(),
      result: Promise.resolve({ status: "cancelled" as const }),
      cancel: async () => { wake?.(); },
    };
    const { client, calls } = fakeClient({
      prompt: async () => stalled,
      cancel: async (...args: unknown[]) => { calls.push(["cancel", args]); throw new Error("cancel rejected by relay"); },
      closeSession: async (...args: unknown[]) => { calls.push(["close", args]); wake?.(); },
    });
    const transport = new RemoteSessionTransportAdapter({ client, targetInstanceId: "b" });
    await transport.ensureSession(session);
    const prompting = transport.prompt(session, "go");
    await new Promise((resolve) => setTimeout(resolve, 0));
    let cancelError: Error | undefined;
    try { await transport.cancel(session); } catch (caught) { cancelError = caught as Error; }
    expect(cancelError?.message).toContain("REMOTE_CANCEL_FAILED");
    expect(cancelError?.message).toContain("lease closed");
    expect(calls.filter(([name]) => name === "close")).toEqual([["close", ["lease-1"]]]);
    expect(await transport.hasSession(session)).toBe(false);
    let promptError: Error | undefined;
    try { await prompting; } catch (caught) { promptError = caught as Error; }
    expect(promptError?.message).toContain("REMOTE_CANCEL_FAILED");
  });

  test("a failed cancel for an older run leaves a reopened run's lease untouched", async () => {
    let wakeSecond: (() => void) | undefined;
    const first = {
      runId: "run-old",
      events: (async function* () { await new Promise<void>(() => {}); })(),
      result: Promise.resolve({ status: "cancelled" as const }),
      cancel: async () => {},
    };
    const second = {
      runId: "run-new",
      events: (async function* () { await new Promise<void>((resolve) => { wakeSecond = resolve; }); })(),
      result: Promise.resolve({ status: "cancelled" as const }),
      cancel: async () => { wakeSecond?.(); },
    };
    let promptCount = 0;
    const { client, calls } = fakeClient({
      prompt: async () => (promptCount++ === 0 ? first : second),
      cancel: async (...args: unknown[]) => {
        calls.push(["cancel", args]);
        if (args[1] === "run-old") throw new Error("old run cancel failed");
        wakeSecond?.();
        return { ok: true };
      },
      closeSession: async (...args: unknown[]) => { calls.push(["close", args]); },
    });
    const transport = new RemoteSessionTransportAdapter({ client, targetInstanceId: "b" });
    await transport.ensureSession(session);
    const abortOld = new AbortController();
    const oldPrompt = transport.prompt(session, "old", undefined, undefined, { signal: abortOld.signal });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const newPrompt = transport.prompt(session, "new");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const oldFailure = oldPrompt.then(() => undefined, (caught: unknown) => caught as Error);
    abortOld.abort();
    const error = await oldFailure;
    expect(error?.message).toContain("REMOTE_CANCEL_FAILED");
    expect(error?.message).toContain("newer run");
    expect(calls.some(([name]) => name === "close")).toBe(false);
    expect(await transport.hasSession(session)).toBe(true);
    expect(await transport.cancel(session)).toMatchObject({ cancelled: true });
    await newPrompt;
  });
});
