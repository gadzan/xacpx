import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, test } from "bun:test";

import { bootXacpxKernel } from "../../../src/kernel/bootstrap.js";
import { TEAM_PLUGIN_ID } from "../../../src/kernel/plugins/team/ids.js";
import { RUN_RECEIPTS_PLUGIN_ID } from "../../../src/kernel/plugins/run-receipts/ids.js";
import { OFFICIAL_PLUGIN_IDS } from "../../../src/kernel/plugins/official-ids.js";
import type { RuntimeEngineLike } from "../../../src/kernel/runtime-service.js";
import type {
  RunReceipt,
  RunReceiptTestProvider,
  RunReceiptTestProviderInput,
  RunReport,
} from "../../../src/kernel/plugins/run-receipts/ids.js";

const INSTANCE = "local-receipts";

function fakeEngine(): RuntimeEngineLike {
  return {
    start() {},
    async dispose() {},
    async prompt() { return { text: "ok" }; },
    async cancel() { return { cancelled: true, message: "cancelled" }; },
  } as unknown as RuntimeEngineLike;
}

type Booted = Awaited<ReturnType<typeof bootXacpxKernel>>;

let root = "";
let repo = "";
let kernel: Booted;
let provider: ReturnType<typeof realProvider> | undefined;

function outputText(value: string | Uint8Array | undefined): string {
  if (value === undefined) return "";
  return typeof value === "string" ? value : new TextDecoder().decode(value);
}

function git(cwd: string, args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${outputText(result.stderr)}`);
  }
  return outputText(result.stdout).trim();
}

function writeRepoFile(path: string, body: string): void {
  writeFileSync(join(repo, path), body);
}

function commit(message: string): string {
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-m", message]);
  return git(repo, ["rev-parse", "HEAD"]);
}

function makeRepo(): void {
  repo = join(root, "repo");
  mkdirSync(repo, { recursive: true });
  git(repo, ["init", "-q"]);
  git(repo, ["config", "user.email", "receipts@example.com"]);
  git(repo, ["config", "user.name", "Receipts"]);
  writeRepoFile("sample.test.ts", [
    'import { expect, test } from "bun:test";',
    'test("the sample passes", () => { expect(1).toBe(1); });',
    "",
  ].join("\n"));
  commit("A passes");
}

function realProvider(forcedExitCodes?: number[]): RunReceiptTestProvider & {
  calls: RunReceiptTestProviderInput[];
} {
  const calls: RunReceiptTestProviderInput[] = [];
  return {
    calls,
    async run(input) {
      calls.push(input);
      const head = git(input.workspacePath, ["rev-parse", "HEAD"]);
      const dirty = git(input.workspacePath, ["status", "--porcelain"]).length > 0;
      const forced = forcedExitCodes?.[calls.length - 1];
      if (forced !== undefined) {
        return { exitCode: forced, output: `forced run ${calls.length}`, head, dirty };
      }
      const result = Bun.spawnSync(["bun", "test"], { cwd: input.workspacePath });
      return {
        exitCode: result.exitCode ?? 1,
        output: `${outputText(result.stdout)}${outputText(result.stderr)}`,
        head,
        dirty,
      };
    },
  };
}

async function boot(providerOverride?: RunReceiptTestProvider): Promise<void> {
  kernel = await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: repo }],
    runtime: { createEngine: () => fakeEngine() },
    scheduler: { intervalMs: 5 },
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
    ...(providerOverride ? { runReceipts: { provider: providerOverride } } : {}),
  });
}

async function createLead(): Promise<string> {
  const created = await kernel.rpc.dispatch("threads.create", {
    instanceId: INSTANCE,
    kind: "group",
    agent: "codex",
    workspace: "home",
    title: "Lead session",
  }) as { thread: { id: string } };
  return created.thread.id;
}

async function createGoal(leadThreadId: string, goalKey = "goal-run"): Promise<string> {
  const result = await kernel.rpc.dispatch("plugin.team.goal.ensure", {
    instanceId: INSTANCE,
    leadThreadId,
    goalKey,
    title: "Verify the change",
    roles: [{ key: "verify", title: "Verify" }],
  }) as { goal: { id: string } };
  return result.goal.id;
}

async function run(goalId: string, extra: Record<string, unknown> = {}): Promise<{
  receipt: RunReceipt; report?: RunReport;
}> {
  return await kernel.rpc.dispatch("plugin.run-receipts.run", {
    instanceId: INSTANCE,
    goalId,
    stepKey: "verify",
    ...extra,
  }) as { receipt: RunReceipt; report?: RunReport };
}

async function list(goalId: string): Promise<RunReceipt[]> {
  return ((await kernel.rpc.dispatch("plugin.run-receipts.list", {
    instanceId: INSTANCE,
    goalId,
  })) as { receipts: RunReceipt[] }).receipts;
}

async function cleanup(): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try { rmSync(root, { recursive: true, force: true }); return; } catch { await Bun.sleep(25); }
  }
}

describe("run receipts plugin", () => {
  afterEach(async () => {
    if (kernel) {
      await kernel.stop();
      kernel = undefined as unknown as Booted;
    }
    if (root) {
      await cleanup();
      root = "";
    }
    repo = "";
    provider = undefined;
  });

  test("runs the fixed provider in the task workspace and keeps per-run reports", async () => {
    root = mkdtempSync(join(tmpdir(), "xacpx-run-receipts-"));
    makeRepo();
    provider = realProvider();
    await boot(provider);
    const lead = await createLead();
    const goalId = await createGoal(lead);

    const a = await run(goalId);
    expect(a.receipt.status).toBe("passed");
    expect(a.receipt.exitCode).toBe(0);
    expect(a.receipt.workspaceId).toBe("home");
    expect(a.receipt.head).toBe(git(repo, ["rev-parse", "HEAD"]));
    expect(a.receipt.reportId).toBeDefined();
    expect(a.report?.name).toBe("verify");
    expect(a.report?.content).toContain("1 pass");
    expect(provider.calls[0]!.workspacePath).toBe(repo);
    expect(provider.calls[0]!.goalId).toBe(goalId);

    // Restart the kernel: the verified run and its report stay queryable.
    await kernel.stop();
    await boot(provider);
    const persisted = (await kernel.rpc.dispatch("plugin.run-receipts.get", {
      instanceId: INSTANCE,
      runId: a.receipt.id,
    })) as { receipt: RunReceipt; reports: RunReport[] };
    expect(persisted.receipt).toEqual(a.receipt);
    expect(persisted.reports[0]!.content).toBe(a.report!.content);
    expect(provider.calls).toHaveLength(1);

    // B: a real commit with a failing test. No receipt or report may reuse A.
    writeRepoFile("sample.test.ts", [
      'import { expect, test } from "bun:test";',
      'test("the sample fails", () => { expect(1).toBe(2); });',
      "",
    ].join("\n"));
    const bHead = commit("B fails");
    const b = await run(goalId);
    expect(b.receipt.status).toBe("failed");
    expect(b.receipt.exitCode).not.toBe(0);
    expect(b.receipt.head).toBe(bHead);
    expect(b.receipt.head).not.toBe(a.receipt.head);
    expect(b.receipt.id).not.toBe(a.receipt.id);
    expect(b.report?.name).toBe("verify");
    expect(b.report?.id).not.toBe(a.report!.id);

    // Same report name, old content still readable by the old run id.
    const oldReport = (await kernel.rpc.dispatch("plugin.run-receipts.report.get", {
      instanceId: INSTANCE,
      runId: a.receipt.id,
      name: "verify",
    })) as { reports: RunReport[] };
    expect(oldReport.reports).toHaveLength(1);
    expect(oldReport.reports[0]!.content).toBe(a.report!.content);
    expect(oldReport.reports[0]!.content).not.toBe(b.report!.content);

    const history = await list(goalId);
    expect(history.map((entry) => entry.id).sort()).toEqual([a.receipt.id, b.receipt.id].sort());
    expect(new Set(history.map((entry) => entry.head))).toEqual(new Set([a.receipt.head!, bHead]));
    expect(provider.calls).toHaveLength(2);
  });

  test("different commits never reuse a previous pass, even when the Git diff is empty", async () => {
    root = mkdtempSync(join(tmpdir(), "xacpx-run-receipts-empty-diff-"));
    makeRepo();
    provider = realProvider([0, 1]);
    await boot(provider);
    const lead = await createLead();
    const goalId = await createGoal(lead);

    const a = await run(goalId);
    expect(a.receipt.status).toBe("passed");
    const aHead = a.receipt.head!;

    git(repo, ["commit", "--allow-empty", "-m", "B"]);
    const bHead = git(repo, ["rev-parse", "HEAD"]);
    expect(git(repo, ["diff", "--stat", aHead, bHead])).toBe("");
    const b = await run(goalId);
    expect(b.receipt.status).toBe("failed");
    expect(b.receipt.head).toBe(bHead);
    expect(b.receipt.exitCode).toBe(1);
    expect(provider.calls).toHaveLength(2);
    expect(await list(goalId)).toHaveLength(2);
  });

  test("a dirty working tree is uncovered and a later clean failing commit is failed", async () => {
    root = mkdtempSync(join(tmpdir(), "xacpx-run-receipts-dirty-"));
    makeRepo();
    provider = realProvider();
    await boot(provider);
    const lead = await createLead();
    const goalId = await createGoal(lead);

    const a = await run(goalId);
    expect(a.receipt.status).toBe("passed");

    writeRepoFile("sample.test.ts", [
      'import { expect, test } from "bun:test";',
      'test("the sample fails", () => { expect(1).toBe(2); });',
      "",
    ].join("\n"));
    const dirty = await run(goalId);
    expect(dirty.receipt.status).toBe("uncovered");
    expect(dirty.receipt.reason).toBe("unclean-tree");
    expect(dirty.receipt.head).toBe(a.receipt.head);
    expect(dirty.receipt.exitCode).not.toBe(0);

    const bHead = commit("B fails");
    const b = await run(goalId);
    expect(b.receipt.status).toBe("failed");
    expect(b.receipt.head).toBe(bHead);
    expect(b.receipt.dirty).toBe(false);
    expect(provider.calls).toHaveLength(3);
  });

  test("is an official, disable-able plugin", async () => {
    root = mkdtempSync(join(tmpdir(), "xacpx-run-receipts-official-"));
    makeRepo();
    await boot();
    expect(OFFICIAL_PLUGIN_IDS.has(RUN_RECEIPTS_PLUGIN_ID)).toBe(true);
    const listed = await kernel.rpc.dispatch("plugins.list", {}) as {
      plugins: Array<{ id: string; enabled: boolean }>;
    };
    expect(listed.plugins.find((plugin) => plugin.id === RUN_RECEIPTS_PLUGIN_ID)?.enabled).toBe(true);
    await kernel.rpc.dispatch("plugins.set", { pluginId: RUN_RECEIPTS_PLUGIN_ID, enabled: false });
    await expect(kernel.rpc.dispatch("plugin.run-receipts.list", {
      instanceId: INSTANCE,
      goalId: "tgoal_x",
    })).rejects.toBeDefined();
  });

  test("without a host provider, runs fail instead of reporting green", async () => {
    root = mkdtempSync(join(tmpdir(), "xacpx-run-receipts-no-provider-"));
    makeRepo();
    await boot();
    const lead = await createLead();
    const goalId = await createGoal(lead);

    await expect(run(goalId)).rejects.toMatchObject({ code: "provider-unavailable" });
    expect(await list(goalId)).toEqual([]);
  });

  test("an uncertain version or dirty tree is uncovered, never passed", async () => {
    root = mkdtempSync(join(tmpdir(), "xacpx-run-receipts-uncovered-"));
    makeRepo();
    const uncertain: RunReceiptTestProvider = {
      async run() {
        return { exitCode: 0, output: "looks fine", head: "", dirty: false };
      },
    };
    await boot(uncertain);
    const lead = await createLead();
    const goalId = await createGoal(lead);

    const unknown = await run(goalId);
    expect(unknown.receipt.status).toBe("uncovered");
    expect(unknown.receipt.reason).toBe("unknown-version");
    expect(unknown.receipt.dirty).toBe(false);

    await kernel.stop();
    const dirtyProvider: RunReceiptTestProvider = {
      async run() {
        return { exitCode: 0, output: "passes with local edits", head: git(repo, ["rev-parse", "HEAD"]), dirty: true };
      },
    };
    kernel = undefined as unknown as Booted;
    await boot(dirtyProvider);
    const dirtyGoal = await createGoal(await createLead(), "dirty-goal");
    const dirty = await run(dirtyGoal);
    expect(dirty.receipt.status).toBe("uncovered");
    expect(dirty.receipt.reason).toBe("unclean-tree");
    expect(dirty.receipt.exitCode).toBe(0);
  });

  test("client and agent fields cannot set the result, head, command or path", async () => {
    root = mkdtempSync(join(tmpdir(), "xacpx-run-receipts-untrusted-"));
    makeRepo();
    provider = realProvider();
    await boot(provider);
    const lead = await createLead();
    const goalId = await createGoal(lead);

    await expect(run(goalId, {
      cwd: "C:\\Windows",
      command: "rm -rf /",
      exitCode: 1,
      head: "deadbeefdeadbeef",
      status: "failed",
      approved: true,
    })).rejects.toThrow(/unknown key/);
    expect(provider.calls).toHaveLength(0);
    expect(await list(goalId)).toEqual([]);

    const trusted = await run(goalId);
    expect(trusted.receipt.status).toBe("passed");
    expect(trusted.receipt.exitCode).toBe(0);
    expect(trusted.receipt.head).toBe(git(repo, ["rev-parse", "HEAD"]));
    expect(provider.calls[0]!.workspacePath).toBe(repo);
  });

  test("a run is refused without a verified team task, and unknown goals are not fabricated", async () => {
    root = mkdtempSync(join(tmpdir(), "xacpx-run-receipts-task-"));
    makeRepo();
    provider = realProvider();
    await boot(provider);
    const lead = await createLead();
    const goalId = await createGoal(lead);
    expect(await list(goalId)).toEqual([]);

    await expect(run("tgoal_does_not_exist")).rejects.toMatchObject({ code: "goal-not-found" });

    await kernel.rpc.dispatch("plugins.set", { pluginId: TEAM_PLUGIN_ID, enabled: false });
    await expect(run(goalId)).rejects.toMatchObject({ code: "task-verification-unavailable" });
    expect(provider.calls).toHaveLength(0);
  });
});
