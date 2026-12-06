import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "bun:test";

import type { EnginePromptInput } from "../../../src/bridge/engine/runtime-engine-contract";
import { bootXacpxKernel, type BootedXacpxKernel } from "../../../src/kernel/bootstrap";
import type { DbService } from "../../../src/threads/db";

const resources: Array<{ boot: BootedXacpxKernel; dir: string }> = [];

async function cleanup(): Promise<void> {
  while (resources.length > 0) {
    const entry = resources.pop()!;
    await entry.boot.stop();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        rmSync(entry.dir, { recursive: true, force: true });
        break;
      } catch {
        await Bun.sleep(25);
      }
    }
  }
}

async function waitFor<T>(read: () => T | undefined, label: string): Promise<T> {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const value = read();
    if (value !== undefined) return value;
    await Bun.sleep(10);
  }
  throw new Error(`timed out waiting for ${label}`);
}

function engineFactory(prompts: EnginePromptInput[]) {
  return {
    createEngine: () => ({
      start() {},
      async dispose() {},
      async prompt(input: EnginePromptInput) {
        prompts.push(input);
        return { text: "ok" };
      },
      async cancel() {
        return { cancelled: true, message: "cancelled" };
      },
    }),
  };
}

async function boot(root: string, instanceId: string, prompts: EnginePromptInput[]): Promise<BootedXacpxKernel> {
  return bootXacpxKernel({
    instanceId,
    stateDir: root,
    dbPath: join(root, "kernel.sqlite"),
    workspaces: [{ name: "ws", cwd: root }],
    runtime: engineFactory(prompts),
    marketPlugin: false,
    schedulerPlugin: false,
    mcpPlugin: false,
    webShellPlugin: false,
  });
}

async function createLegacyThread(kernel: BootedXacpxKernel): Promise<string> {
  const result = await kernel.rpc.dispatch("threads.create", {
    instanceId: kernel.getInstanceId(),
    kind: "direct",
    workspace: "ws",
    agent: "alpha",
    executionInstanceId: "local",
    title: "Legacy local thread",
  }) as { thread: { id: string } };
  return result.thread.id;
}

function threadRow(kernel: BootedXacpxKernel, threadId: string): {
  policy_json: string;
  execution_instance_id: string | null;
} | undefined {
  return (kernel.db as unknown as DbService).transaction((session) => session.get(
    "SELECT policy_json, execution_instance_id FROM threads WHERE id = ?",
    [threadId],
  ), "deferred");
}

test("a legacy local thread stays visible and runnable after booting as paired", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-legacy-boot-"));
  try {
    const first = await boot(root, "local", []);
    const threadId = await createLegacyThread(first);
    await first.stop();

    const prompts: EnginePromptInput[] = [];
    const kernel = await boot(root, "paired-uuid", prompts);
    resources.push({ boot: kernel, dir: root });

    const listed = await kernel.rpc.dispatch("threads.list", {
      instanceId: "paired-uuid",
      limit: 10,
    }) as { items: Array<{ id: string }> };
    expect(listed.items.map((thread) => thread.id)).toContain(threadId);
    const localAlias = await kernel.rpc.dispatch("threads.list", {
      instanceId: "local",
      limit: 10,
    }) as { items: Array<{ id: string }> };
    expect(localAlias.items.map((thread) => thread.id)).toContain(threadId);
    await expect(kernel.rpc.dispatch("threads.get", {
      instanceId: "local",
      threadId,
    })).resolves.toMatchObject({ thread: { id: threadId } });
    await expect(kernel.rpc.dispatch("threads.get", {
      instanceId: "paired-uuid",
      threadId,
    })).resolves.toMatchObject({ thread: { id: threadId } });

    const row = threadRow(kernel, threadId);
    expect(JSON.parse(row!.policy_json)).toMatchObject({ instanceId: "paired-uuid" });
    expect(row!.execution_instance_id).toBe("paired-uuid");

    await expect(kernel.rpc.dispatch("turns.send", {
      instanceId: "paired-uuid",
      threadId,
      text: "continue",
      requestId: "legacy-boot-turn",
      target: { agent: "alpha", executionInstanceId: "local" },
    })).resolves.toMatchObject({ turn: { threadId } });

    const prompt = await waitFor(() => prompts[0], "legacy thread prompt");
    expect(prompt.driver).toBe("codex");
  } finally {
    await cleanup();
  }
});

test("setInstanceId migrates local threads and the live scheduler follows the paired id", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-legacy-pair-"));
  try {
    const prompts: EnginePromptInput[] = [];
    const kernel = await boot(root, "local", prompts);
    resources.push({ boot: kernel, dir: root });
    const threadId = await createLegacyThread(kernel);

    await kernel.setInstanceId("paired-after-relay");
    expect((kernel.threads as unknown as { instanceId: string }).instanceId).toBe("paired-after-relay");
    const row = threadRow(kernel, threadId);
    expect(JSON.parse(row!.policy_json)).toMatchObject({ instanceId: "paired-after-relay" });
    expect(row!.execution_instance_id).toBe("paired-after-relay");

    await expect(kernel.rpc.dispatch("threads.get", {
      instanceId: "paired-after-relay",
      threadId,
    })).resolves.toMatchObject({ thread: { id: threadId } });

    await expect(kernel.rpc.dispatch("turns.send", {
      instanceId: "paired-after-relay",
      threadId,
      text: "continue after pairing",
      requestId: "legacy-pair-turn",
      target: { agent: "alpha", executionInstanceId: "paired-after-relay" },
    })).resolves.toMatchObject({ turn: { threadId } });

    const prompt = await waitFor(() => prompts[0], "paired scheduler prompt");
    expect(prompt.driver).toBe("codex");
  } finally {
    await cleanup();
  }
});
