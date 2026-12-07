import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect } from "bun:test";

import type { EnginePromptInput } from "../../../src/bridge/engine/runtime-engine-contract.js";
import { bootXacpxKernel } from "../../../src/kernel/bootstrap.js";
import type { RuntimeEngineLike } from "../../../src/kernel/runtime-service.js";

export const INSTANCE = "local-uuid";

export function engine(handler?: (input: EnginePromptInput, emit: (event: unknown) => void) => Promise<{ text: string }>) {
  return {
    start() {},
    async dispose() {},
    async prompt(input: EnginePromptInput, onEvent?: (event: unknown) => void) {
      return handler ? await handler(input, (event) => onEvent?.(event)) : { text: "ok" };
    },
    async cancel() { return { cancelled: true, message: "cancelled" }; },
  } satisfies RuntimeEngineLike;
}

export async function boot(root: string, createEngine = () => engine()) {
  return await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: root }],
    runtime: { createEngine },
    scheduler: { intervalMs: 5 },
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
  });
}

export function tempRoot(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export async function cleanupRoot(root: string): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try { rmSync(root, { recursive: true, force: true }); return; } catch { await Bun.sleep(25); }
  }
}

export async function createThread(
  instance: Awaited<ReturnType<typeof boot>>,
  input: { kind: "direct" | "group" | "topic"; title: string; botId?: string; workspace?: string; parentThreadId?: string; withAgent?: boolean },
): Promise<string> {
  const created = await instance.rpc.dispatch("threads.create", {
    instanceId: INSTANCE,
    kind: input.kind,
    ...(input.withAgent === false ? {} : { agent: "codex" }),
    ...(input.botId ? { botId: input.botId } : {}),
    ...(input.workspace ? { workspace: input.workspace } : {}),
    ...(input.parentThreadId ? { parentThreadId: input.parentThreadId } : {}),
    title: input.title,
  }) as { thread: { id: string } };
  return created.thread.id;
}

export async function waitForTurnState(
  instance: Awaited<ReturnType<typeof boot>>,
  threadId: string,
  runId: string,
  states: readonly string[],
): Promise<{ turn: { state: string } }> {
  for (let index = 0; index < 400; index += 1) {
    const run = await instance.rpc.dispatch("turns.runs.get", {
      instanceId: INSTANCE, threadId, runId,
    }) as { turn: { state: string } };
    if (states.includes(run.turn.state)) return run;
    await Bun.sleep(10);
  }
  throw new Error(`turn did not reach ${states.join("/")}`);
}

export async function waitForTerminal(instance: Awaited<ReturnType<typeof boot>>, threadId: string, runId: string): Promise<void> {
  await waitForTurnState(instance, threadId, runId, ["terminal"]);
}

export function expectScheduled(instance: Awaited<ReturnType<typeof boot>>): void {
  expect(instance.threads.scheduler).toBeDefined();
}
