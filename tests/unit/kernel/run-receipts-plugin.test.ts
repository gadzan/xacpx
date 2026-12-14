import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { Database } from "bun:sqlite";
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
let gitEnv: Record<string, string> | undefined;

function spawnEnv(): NodeJS.ProcessEnv {
  return gitEnv ? { ...process.env, ...gitEnv } : process.env;
}

function outputText(value: string | Uint8Array | undefined): string {
  if (value === undefined) return "";
  return typeof value === "string" ? value : new TextDecoder().decode(value);
}

function git(cwd: string, args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd, env: spawnEnv() });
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

function snapshot(cwd: string): { head: string; dirty: boolean } {
  const head = git(cwd, ["rev-parse", "HEAD"]);
  const dirty = git(cwd, ["status", "--porcelain"]).length > 0;
  return { head, dirty };
}

function realProvider(forcedExitCodes?: number[]): RunReceiptTestProvider & {
  calls: RunReceiptTestProviderInput[];
} {
  const calls: RunReceiptTestProviderInput[] = [];
  return {
    calls,
    async run(input) {
      calls.push(input);
      const before = snapshot(input.workspacePath);
      const forced = forcedExitCodes?.[calls.length - 1];
      if (forced !== undefined) {
        return { exitCode: forced, output: `forced run ${calls.length}`, before, after: snapshot(input.workspacePath) };
      }
      const result = Bun.spawnSync(["bun", "test"], { cwd: input.workspacePath, env: spawnEnv() });
      return {
        exitCode: result.exitCode ?? 1,
        output: `${outputText(result.stdout)}${outputText(result.stderr)}`,
        before,
        after: snapshot(input.workspacePath),
      };
    },
  };
}

async function boot(providerOverride?: RunReceiptTestProvider, extraRunReceipts: Record<string, unknown> = {}): Promise<void> {
  const runReceipts = {
    ...(providerOverride ? { provider: providerOverride } : {}),
    ...extraRunReceipts,
  };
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
    ...(Object.keys(runReceipts).length > 0 ? { runReceipts } : {}),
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

async function createGoal(
  leadThreadId: string,
  goalKey = "goal-run",
  extra: Record<string, unknown> = {},
): Promise<string> {
  const result = await kernel.rpc.dispatch("plugin.team.goal.ensure", {
    instanceId: INSTANCE,
    leadThreadId,
    goalKey,
    title: "Verify the change",
    roles: [{ key: "verify", title: "Verify" }],
    ...extra,
  }) as { goal: { id: string } };
  return result.goal.id;
}

function initGitProject(dir: string, testBody: string): void {
  mkdirSync(dir, { recursive: true });
  git(dir, ["init", "-q"]);
  git(dir, ["config", "user.email", "receipts@example.com"]);
  git(dir, ["config", "user.name", "Receipts"]);
  writeFileSync(join(dir, "sample.test.ts"), testBody);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-m", "project"]);
}

function addWorkspaceRow(id: string, name: string, path: string, kind = "registered"): void {
  mkdirSync(path, { recursive: true });
  const db = new Database(join(root, "xacpx.sqlite"));
  const timestamp = new Date().toISOString();
  db.run(
    "INSERT INTO workspaces(id, name, path, kind, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    [id, name, path, kind, timestamp, timestamp],
  );
  db.close();
}

function makeDedicatedLead(leadThreadId: string, workspaceId: string, path: string): void {
  addWorkspaceRow(workspaceId, "Private bot", path, "dedicated");
  const db = new Database(join(root, "xacpx.sqlite"));
  const row = db.query("SELECT policy_json FROM threads WHERE id = ?").get(leadThreadId) as { policy_json: string };
  const policy = JSON.parse(row.policy_json) as Record<string, unknown>;
  const settings = policy.settings && typeof policy.settings === "object" && !Array.isArray(policy.settings)
    ? policy.settings as Record<string, unknown>
    : {};
  policy.settings = { ...settings, botWorkspace: { managed: true, workspaceId, path } };
  db.run(
    "UPDATE threads SET kind = 'direct', workspace_id = ?, policy_json = ? WHERE id = ?",
    [workspaceId, JSON.stringify(policy), leadThreadId],
  );
  db.close();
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
  if (!root || !root.startsWith(tmpdir())) return;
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

  test("a test that mutates a tracked file and exits zero is uncovered", async () => {
    root = mkdtempSync(join(tmpdir(), "xacpx-run-receipts-mutate-"));
    makeRepo();
    writeRepoFile("tracked.txt", "clean\n");
    writeRepoFile("sample.test.ts", [
      'import { writeFileSync } from "node:fs";',
      'import { expect, test } from "bun:test";',
      'test("mutates a tracked file", () => { writeFileSync("tracked.txt", "changed"); expect(1).toBe(1); });',
      "",
    ].join("\n"));
    commit("test mutates tracked file");
    provider = realProvider();
    await boot(provider);
    const lead = await createLead();
    const goalId = await createGoal(lead);

    const result = await run(goalId);
    expect(result.receipt.status).toBe("uncovered");
    expect(result.receipt.reason).toBe("unclean-tree");
    expect(result.receipt.exitCode).toBe(0);
    expect(provider.calls).toHaveLength(1);
    expect(git(repo, ["status", "--porcelain"])).toContain("tracked.txt");
  });

  test("a test that switches to another clean commit and exits zero is uncovered under both default branch names", async () => {
    for (const defaultBranch of ["master", "main"]) {
      root = mkdtempSync(join(tmpdir(), `xacpx-run-receipts-switch-${defaultBranch}-`));
      const configPath = join(root, "gitconfig");
      writeFileSync(configPath, `[init]\n\tdefaultBranch = ${defaultBranch}\n`);
      // Isolate the Git config to this test process; never touch the user's settings.
      gitEnv = { GIT_CONFIG_GLOBAL: configPath, GIT_CONFIG_NOSYSTEM: "1" };
      try {
        makeRepo();
        expect(git(repo, ["symbolic-ref", "--short", "HEAD"])).toBe(defaultBranch);
        writeRepoFile("sample.test.ts", [
          'import { spawnSync } from "node:child_process";',
          'import { expect, test } from "bun:test";',
          'test("switches commit", () => {',
          '  const result = spawnSync("git", ["checkout", "-q", "other"], { cwd: process.cwd() });',
          '  expect(result.status).toBe(0);',
          '});',
          "",
        ].join("\n"));
        writeRepoFile("other.txt", "A\n");
        commit("A with switcher");
        const headA = git(repo, ["rev-parse", "HEAD"]);
        git(repo, ["checkout", "-q", "-b", "other"]);
        writeRepoFile("other.txt", "B\n");
        commit("B");
        // Return to the saved commit instead of assuming a default branch name.
        git(repo, ["checkout", "-q", headA]);
        expect(git(repo, ["rev-parse", "HEAD"])).toBe(headA);
        expect(git(repo, ["status", "--porcelain"])).toBe("");

        provider = realProvider();
        await boot(provider);
        const lead = await createLead();
        const goalId = await createGoal(lead);

        const result = await run(goalId);
        expect(result.receipt.status).toBe("uncovered");
        expect(result.receipt.reason).toBe("version-changed");
        expect(result.receipt.exitCode).toBe(0);
        expect(git(repo, ["rev-parse", "HEAD"])).not.toBe(headA);
        expect(git(repo, ["status", "--porcelain"])).toBe("");
        expect(provider.calls).toHaveLength(1);
      } finally {
        gitEnv = undefined;
        if (kernel) {
          await kernel.stop();
          kernel = undefined as unknown as Booted;
        }
        await cleanup();
        root = "";
        repo = "";
        provider = undefined;
      }
    }
  });

  test("only the fixed host verify step is accepted; deploy cannot be marked green", async () => {
    root = mkdtempSync(join(tmpdir(), "xacpx-run-receipts-step-"));
    makeRepo();
    provider = realProvider();
    await boot(provider);
    const lead = await createLead();
    const goalId = await createGoal(lead);

    await expect(run(goalId, { stepKey: "deploy" })).rejects.toMatchObject({ code: "unsupported-step" });
    expect(provider.calls).toHaveLength(0);
    expect(await list(goalId)).toEqual([]);

    const ok = await run(goalId);
    expect(ok.receipt.status).toBe("passed");
    expect(ok.receipt.stepKey).toBe("verify");
  });

  test("a host may fix a different single step name and clients cannot override it", async () => {
    root = mkdtempSync(join(tmpdir(), "xacpx-run-receipts-host-step-"));
    makeRepo();
    provider = realProvider();
    await boot(provider, { stepKey: "project-verify" });
    const lead = await createLead();
    const goalId = await createGoal(lead);

    await expect(kernel.rpc.dispatch("plugin.run-receipts.run", {
      instanceId: INSTANCE,
      goalId,
      stepKey: "verify",
    })).rejects.toMatchObject({ code: "unsupported-step" });
    expect(provider.calls).toHaveLength(0);

    const result = await kernel.rpc.dispatch("plugin.run-receipts.run", {
      instanceId: INSTANCE,
      goalId,
      stepKey: "project-verify",
    }) as { receipt: RunReceipt };
    expect(result.receipt.status).toBe("passed");
    expect(result.receipt.stepKey).toBe("project-verify");
  });

  test("a private Bot Lead runs only in its verified public project; unbindable or lost access calls zero providers", async () => {
    root = mkdtempSync(join(tmpdir(), "xacpx-run-receipts-project-"));
    repo = join(root, "repo");
    makeRepo();
    const publicPath = join(root, "public-project");
    initGitProject(publicPath, [
      'import { expect, test } from "bun:test";',
      'test("public project passes", () => { expect(1).toBe(1); });',
      "",
    ].join("\n"));
    const privatePath = join(root, "private-bot");
    mkdirSync(privatePath, { recursive: true });
    writeFileSync(join(privatePath, "private-fail.test.ts"), [
      'import { expect, test } from "bun:test";',
      'test("private tree must not run", () => { expect(1).toBe(2); });',
      "",
    ].join("\n"));

    provider = realProvider();
    await boot(provider);
    const lead = await createLead();
    makeDedicatedLead(lead, "ws_private", privatePath);
    addWorkspaceRow("ws_public_test", "Public project", publicPath);

    const goalId = await createGoal(lead, "dedicated-public-run", { workspaceId: "ws_public_test" });
    const passed = await run(goalId);
    expect(passed.receipt.status).toBe("passed");
    expect(passed.receipt.workspaceId).toBe("ws_public_test");
    expect(provider.calls).toHaveLength(1);
    expect(provider.calls[0]!.workspacePath).toBe(publicPath);

    // A goal that never chose a public project inherits the private Bot workspace and is refused before the provider.
    const member = (await kernel.rpc.dispatch("participants.mutate", {
      instanceId: INSTANCE,
      threadId: lead,
      action: "add",
      botId: "bot-manual",
      role: "member",
    }) as { member: { id: string } }).member.id;
    const privateGoal = await createGoal(lead, "dedicated-private-goal", {
      roles: [{ key: "verify", title: "Verify", memberId: member }],
    });
    await expect(run(privateGoal)).rejects.toMatchObject({ code: "task-verification-invalid" });
    expect(provider.calls).toHaveLength(1);

    await expect(run("tgoal_missing")).rejects.toMatchObject({ code: "goal-not-found" });
    expect(provider.calls).toHaveLength(1);

    // The chosen project loses its authorization after the first run: it is re-checked and refused, with no new call.
    const db = new Database(join(root, "xacpx.sqlite"));
    db.run("UPDATE workspaces SET kind = 'dedicated' WHERE id = ?", ["ws_public_test"]);
    db.close();
    await expect(run(goalId)).rejects.toMatchObject({ code: "task-verification-invalid" });
    expect(provider.calls).toHaveLength(1);
  });

  test("a host verifyTask is honored but still re-checks the workspace and permission", async () => {
    root = mkdtempSync(join(tmpdir(), "xacpx-run-receipts-verifier-"));
    makeRepo();
    provider = realProvider();
    await boot(provider, {
      verifyTask: async ({ goalId }: { goalId: string }) => {
        if (goalId === "fixture-task") return { goalId, leadThreadId: "fixture-lead", workspaceId: "home" };
        if (goalId === "fixture-private") return { goalId, leadThreadId: "fixture-lead", workspaceId: "ws_private" };
        return undefined;
      },
    });
    addWorkspaceRow("ws_private", "Private", join(root, "private"), "dedicated");

    const ok = await run("fixture-task");
    expect(ok.receipt.status).toBe("passed");
    expect(ok.receipt.goalId).toBe("fixture-task");
    expect(provider.calls[0]!.workspacePath).toBe(repo);

    await expect(run("fixture-private")).rejects.toMatchObject({ code: "task-verification-invalid" });
    await expect(run("fixture-missing")).rejects.toMatchObject({ code: "goal-not-found" });
    expect(provider.calls).toHaveLength(1);
  });

  test("historical receipts stay readable while the Lead is archived or team is offline; new runs stay refused", async () => {
    root = mkdtempSync(join(tmpdir(), "xacpx-run-receipts-history-"));
    makeRepo();
    provider = realProvider();
    await boot(provider);
    const lead = await createLead();
    const goalId = await createGoal(lead);
    const first = await run(goalId);
    expect(first.receipt.status).toBe("passed");
    expect(provider.calls).toHaveLength(1);

    const expectHistoryReadable = async (): Promise<void> => {
      const listed = await list(goalId);
      expect(listed.map((entry) => entry.id)).toEqual([first.receipt.id]);
      const got = (await kernel.rpc.dispatch("plugin.run-receipts.get", {
        instanceId: INSTANCE,
        runId: first.receipt.id,
      })) as { receipt: RunReceipt; reports: RunReport[] };
      expect(got.receipt).toEqual(first.receipt);
      expect(got.reports[0]!.content).toBe(first.report!.content);
      const report = (await kernel.rpc.dispatch("plugin.run-receipts.report.get", {
        instanceId: INSTANCE,
        runId: first.receipt.id,
        name: "verify",
      })) as { reports: RunReport[] };
      expect(report.reports[0]!.content).toBe(first.report!.content);
    };

    await kernel.rpc.dispatch("threads.archive", { instanceId: INSTANCE, threadId: lead, archived: true });
    await expectHistoryReadable();
    await expect(run(goalId)).rejects.toMatchObject({ code: "task-verification-invalid" });
    expect(provider.calls).toHaveLength(1);

    await kernel.rpc.dispatch("plugins.set", { pluginId: TEAM_PLUGIN_ID, enabled: false });
    await expectHistoryReadable();
    await expect(run(goalId)).rejects.toMatchObject({ code: "task-verification-unavailable" });
    expect(provider.calls).toHaveLength(1);

    await expect(kernel.rpc.dispatch("plugin.run-receipts.list", {
      instanceId: "other-instance",
      goalId,
    })).rejects.toMatchObject({ code: "instance-mismatch" });
    await expect(kernel.rpc.dispatch("plugin.run-receipts.get", {
      instanceId: "other-instance",
      runId: first.receipt.id,
    })).rejects.toMatchObject({ code: "instance-mismatch" });
    await expect(kernel.rpc.dispatch("plugin.run-receipts.report.get", {
      instanceId: "other-instance",
      runId: first.receipt.id,
    })).rejects.toMatchObject({ code: "instance-mismatch" });
    await expect(kernel.rpc.dispatch("plugin.run-receipts.get", {
      instanceId: INSTANCE,
      runId: "rr_missing",
    })).rejects.toMatchObject({ code: "not-found" });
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
        return { exitCode: 0, output: "looks fine", before: { head: "", dirty: false }, after: { head: "", dirty: false } };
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
        const head = git(repo, ["rev-parse", "HEAD"]);
        return {
          exitCode: 0,
          output: "passes with local edits",
          before: { head, dirty: true },
          after: { head, dirty: true },
        };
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
