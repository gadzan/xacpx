import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "bun:test";

import { bootXacpxKernel } from "../../../src/kernel/bootstrap.js";
import { McpPlugin } from "../../../src/kernel/plugins/mcp-plugin.js";
import { schedulerPlugin } from "../../../src/kernel/plugins/scheduler-plugin.js";
import type { RuntimeEngineLike } from "../../../src/kernel/runtime-service.js";

function mockEngine() {
  const prompts: Array<{ text: string }> = [];
  return {
    prompts,
    start() {},
    async dispose() {},
    async prompt(input: { text: string }) {
      prompts.push(input);
      return { text: `echo:${input.text}` };
    },
    async cancel() {
      return { cancelled: true, message: "cancelled" };
    },
  } satisfies RuntimeEngineLike & { prompt(input: { text: string }): Promise<{ text: string }> };
}

async function waitFor<T>(read: () => T | undefined | Promise<T | undefined>, label: string): Promise<T> {
  for (let index = 0; index < 300; index += 1) {
    const value = await read();
    if (value !== undefined) return value;
    await Bun.sleep(10);
  }
  throw new Error(`timed out waiting for ${label}`);
}

test("scheduler and MCP blocks mount, execute, and unload without residual timers or tools", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-scheduler-mcp-"));
  const engine = mockEngine();
  const boot = await bootXacpxKernel({
    dbPath: join(root, "xacpx.sqlite"),
    stateDir: root,
    instanceId: "i1",
    workspaces: [{ name: "ws", cwd: root }],
    runtime: { createEngine: () => engine },
    remote: { agents: () => [{ name: "alpha", driver: "codex" }] },
    schedulerPlugin: false,
    mcpPlugin: false,
  });

  try {
    const created = await boot.rpc.dispatch("threads.create", {
      instanceId: "i1",
      kind: "direct",
      agent: "codex",
      workspace: "ws",
      title: "scheduled",
    }) as { thread: { id: string } };
    const threadId = created.thread.id;
    const runs = () => boot.rpc.dispatch("turns.runs.list", {
      instanceId: "i1",
      threadId,
      limit: 50,
    }) as Promise<{ items: Array<{ id: string; state: string; requestId: string }> }>;
    const waitTurn = (requestId: string) => waitFor(async () => {
      const page = await runs();
      const run = page.items.find((item) => item.requestId === requestId);
      return run?.state === "terminal" ? run : undefined;
    }, requestId);
    /** `turns.send` only hands the turn to the thread engine: a turn the
     *  scheduler dispatched just before it unloads is claimed and prompted
     *  afterwards. Wait for every scheduled turn to reach `terminal` before
     *  treating the prompt list as the post-unload baseline. */
    const waitQuiet = () => waitFor(async () => {
      const page = await runs();
      return page.items.every((item) => item.state === "terminal") ? true : undefined;
    }, "every scheduled turn to settle");
    const scheduledRuns = async () => (await runs()).items
      .filter((item) => item.requestId.startsWith("schedule:")).length;
    const scheduleRequest = (job: { id: string; nextRunAt: number }) => `schedule:${job.id}:${job.nextRunAt}`;

    const schedulerFiber = await boot.plugin(schedulerPlugin, { instanceId: "i1", tickMs: 5 });
    try {
      const interval = await boot.rpc.dispatch("plugin.scheduler.create", {
        threadId,
        text: "interval job",
        trigger: { type: "interval", ms: 20 },
        name: "interval",
      }) as { job: { id: string; nextRunAt: number } };
      expect(interval.job.nextRunAt).toBeGreaterThan(Date.now());
      await waitTurn(scheduleRequest(interval.job));
      await boot.rpc.dispatch("plugin.scheduler.toggle", { id: interval.job.id, enabled: false });

      const once = await boot.rpc.dispatch("plugin.scheduler.create", {
        threadId,
        text: "once job",
        trigger: { type: "once", at: new Date(Date.now() + 30).toISOString() },
      }) as { job: { id: string; nextRunAt: number } };
      await waitTurn(scheduleRequest(once.job));

      const cron = await boot.rpc.dispatch("plugin.scheduler.create", {
        threadId,
        text: "cron job",
        trigger: { type: "cron", expression: "* * * * *" },
      }) as { job: { id: string; nextRunAt: number } };
      expect(cron.job.nextRunAt).toBeGreaterThan(Date.now());
      expect(cron.job.nextRunAt).toBeLessThanOrEqual(Date.now() + 60_000);

      const disabled = await boot.rpc.dispatch("plugin.scheduler.create", {
        threadId,
        text: "disabled job",
        trigger: { type: "interval", ms: 10 },
        enabled: false,
      }) as { job: { id: string } };
      await Bun.sleep(40);
      expect(engine.prompts.some((prompt) => prompt.text === "disabled job")).toBe(false);
      const enabled = await boot.rpc.dispatch("plugin.scheduler.toggle", { id: disabled.job.id, enabled: true }) as { job: { id: string; nextRunAt: number } };
      await waitTurn(scheduleRequest(enabled.job));
      await boot.rpc.dispatch("plugin.scheduler.delete", { id: disabled.job.id });

      const commandCreate = await boot.commands.execute(`/schedule every ${threadId} 20 "command job"`, { instanceId: "i1" });
      expect(commandCreate?.text).toContain("Scheduled");
      const commandJob = (await boot.rpc.dispatch("plugin.scheduler.list", {}) as { jobs: Array<{ id: string; nextRunAt: number; name: string }> }).jobs
        .find((job) => job.name === commandCreate?.text.match(/Scheduled (\S+)/)?.[1]);
      expect(commandJob).toBeDefined();
      await waitTurn(scheduleRequest(commandJob!));
      await boot.rpc.dispatch("plugin.scheduler.delete", { id: commandJob!.id });

      const listed = await boot.rpc.dispatch("plugin.scheduler.list", {}) as { jobs: Array<{ id: string }> };
      expect(listed.jobs.some((job) => job.id === interval.job.id)).toBe(true);
      expect(listed.jobs.some((job) => job.id === once.job.id)).toBe(true);
      expect(listed.jobs.some((job) => job.id === disabled.job.id)).toBe(false);
      const command = await boot.commands.execute("/schedule list", { instanceId: "i1" });
      expect(command?.text).toContain(interval.job.id);
      await boot.rpc.dispatch("plugin.scheduler.create", {
        threadId,
        text: "post-unload job",
        trigger: { type: "interval", ms: 50 },
      });
    } finally {
      await schedulerFiber.dispose();
    }

    expect(boot.rpc.has("plugin.scheduler.list")).toBe(false);
    expect(boot.commands.isKnownCommand("/schedule")).toBe(false);
    // The timer is gone, but a turn dispatched before `dispose()` — an interval
    // job can fire again between `waitTurn` and its delete — is still being
    // claimed by the thread engine. Drain those first so the baseline below
    // only depends on the unloaded scheduler. A leaked tick would keep adding
    // turns and prompts across the whole 100ms observation window.
    await waitQuiet();
    const promptCount = engine.prompts.length;
    const scheduledRunCount = await scheduledRuns();
    await Bun.sleep(100);
    expect(engine.prompts).toHaveLength(promptCount);
    expect(await scheduledRuns()).toBe(scheduledRunCount);

    let clock = Date.now();
    const cronFiber = await boot.plugin(schedulerPlugin, { instanceId: "i1", tickMs: 5, now: () => clock, commands: false });
    try {
      clock = new Date(2026, 0, 5, 12, 0, 0).getTime();
      const monday = await boot.rpc.dispatch("plugin.scheduler.create", {
        threadId,
        text: "monday",
        trigger: { type: "cron", expression: "0 0 * * 1" },
      }) as { job: { nextRunAt: number } };
      expect(monday.job.nextRunAt).toBe(new Date(2026, 0, 12, 0, 0, 0).getTime());
      const sunday = await boot.rpc.dispatch("plugin.scheduler.create", {
        threadId,
        text: "sunday",
        trigger: { type: "cron", expression: "0 0 * * 7" },
      }) as { job: { nextRunAt: number } };
      expect(sunday.job.nextRunAt).toBe(new Date(2026, 0, 11, 0, 0, 0).getTime());
      const leap = await boot.rpc.dispatch("plugin.scheduler.create", {
        threadId,
        text: "leap",
        trigger: { type: "cron", expression: "0 0 29 2 *" },
      }) as { job: { nextRunAt: number } };
      expect(leap.job.nextRunAt).toBe(new Date(2028, 1, 29, 0, 0, 0).getTime());

      const cron = await boot.rpc.dispatch("plugin.scheduler.create", {
        threadId,
        text: "cron dispatch",
        trigger: { type: "cron", expression: "* * * * *" },
      }) as { job: { id: string; nextRunAt: number } };
      clock = cron.job.nextRunAt;
      await waitTurn(scheduleRequest(cron.job));
    } finally {
      await cronFiber.dispose();
    }
    expect(boot.rpc.has("plugin.scheduler.list")).toBe(false);

    const mcpFiber = await boot.plugin(McpPlugin, { instanceId: "i1" });
    try {
      expect(boot.mcp.listTools().map((tool) => tool.name)).toEqual(expect.arrayContaining([
        "threads.list",
        "threads.members",
        "threads.send",
        "workspaces.list",
        "remote.agents.list",
        "files.read",
        "files.write",
      ]));
      const call = async (name: string, input: unknown, threadId?: string) => {
        const result = await boot.mcp.callTool(name, input, { instanceId: "i1", ...(threadId ? { threadId } : {}) });
        expect(result.isError).not.toBe(true);
        return JSON.parse(result.content[0]!.text);
      };
      expect((await call("threads.list", {})).items).toHaveLength(1);
      expect((await call("threads.list", { instanceId: "i2" })).items).toHaveLength(1);
      expect((await call("threads.members", {}, threadId)).members).toHaveLength(1);
      expect((await call("workspaces.list", {})).workspaces).toHaveLength(1);
      expect((await call("remote.agents.list", { executionInstanceId: "remote-1" })).agents[0].name).toBe("alpha");

      const path = join(root, "mcp.txt");
      await call("files.write", { path, content: "mcp file" });
      expect((await call("files.read", { path })).content).toBe("mcp file");
      await call("threads.send", { text: "mcp prompt", requestId: "mcp-1" }, threadId);
      await waitTurn("mcp-1");
      const invalid = await boot.mcp.callTool("threads.send", { requestId: "missing-text" }, { instanceId: "i1", threadId });
      expect(invalid.isError).toBe(true);

      const acme = (ctx: import("cordis").Context) => {
        ctx.mcp.registerTool(
          { name: "acme.echo", description: "Echo a value", inputSchema: { type: "object", properties: { value: { type: "string" } } } },
          (input) => ({ value: (input as { value: string }).value }),
        );
      };
      acme.inject = ["mcp"];
      boot.plugins.register({ id: "acme", component: acme });
      await boot.rpc.dispatch("plugins.set", { pluginId: "acme", enabled: true });
      expect(boot.mcp.listTools().some((tool) => tool.name === "acme.echo")).toBe(true);
      expect(await call("acme.echo", { value: "hello" })).toEqual({ value: "hello" });

      const rpcTools = await boot.rpc.dispatch("plugin.mcp.list", {}) as { tools: Array<{ name: string }> };
      expect(rpcTools.tools.some((tool) => tool.name === "acme.echo")).toBe(true);
      const rpcCall = await boot.rpc.dispatch("plugin.mcp.call", {
        name: "acme.echo",
        input: { value: "rpc" },
        instanceId: "i1",
      }) as { result: { content: Array<{ text: string }> } };
      expect(JSON.parse(rpcCall.result.content[0]!.text)).toEqual({ value: "rpc" });

      await boot.rpc.dispatch("plugins.set", { pluginId: "acme", enabled: false });
      expect(boot.mcp.listTools().some((tool) => tool.name === "acme.echo")).toBe(false);
      expect((await boot.mcp.callTool("acme.echo", {}, { instanceId: "i1" })).isError).toBe(true);
    } finally {
      await mcpFiber.dispose();
    }

    expect(boot.rpc.has("plugin.mcp.list")).toBe(false);
    expect(boot.rpc.has("plugin.mcp.call")).toBe(false);
  } finally {
    await boot.stop();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        rmSync(root, { recursive: true, force: true });
        break;
      } catch {
        await Bun.sleep(25);
      }
    }
  }
}, 15_000);
