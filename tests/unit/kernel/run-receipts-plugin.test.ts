import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { Database } from "bun:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, test } from "bun:test";

import { bootXacpxKernel } from "../../../src/kernel/bootstrap.js";
import { RUN_RECEIPTS_PLUGIN_ID } from "../../../src/kernel/plugins/run-receipts/ids.js";
import { OFFICIAL_PLUGIN_IDS } from "../../../src/kernel/plugins/official-ids.js";
import type { RuntimeEngineLike } from "../../../src/kernel/runtime-service.js";
import type {
  RunReceipt,
  RunReceiptTestProvider,
  RunReceiptTestProviderInput,
  RunReport,
  RunReceiptTaskVerifier,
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
let kernel: Booted | undefined;

function outputText(value: string | Uint8Array | undefined): string {
  if (value === undefined) return "";
  return typeof value === "string" ? value : new TextDecoder().decode(value);
}

function git(cwd: string, args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${outputText(result.stderr)}`);
  return outputText(result.stdout).trim();
}

function commitAll(cwd: string, message: string): string {
  git(cwd, ["add", "-A"]);
  git(cwd, ["commit", "-m", message]);
  return git(cwd, ["rev-parse", "HEAD"]);
}

function initRepo(dir: string, testBody = 'import { expect, test } from "bun:test";\ntest("passes", () => expect(1).toBe(1));\n'): void {
  mkdirSync(dir, { recursive: true });
  git(dir, ["init", "-q"]);
  git(dir, ["config", "user.email", "receipts@example.com"]);
  git(dir, ["config", "user.name", "Receipts"]);
  writeFileSync(join(dir, "sample.test.ts"), testBody);
  commitAll(dir, "initial");
}

function snapshot(cwd: string): { head: string; dirty: boolean } {
  return { head: git(cwd, ["rev-parse", "HEAD"]), dirty: git(cwd, ["status", "--porcelain"]).length > 0 };
}

function makeProvider(factory?: (input: RunReceiptTestProviderInput, callIndex: number) => { exitCode: number; output: string; before: { head: string; dirty: boolean }; after: { head: string; dirty: boolean } }): RunReceiptTestProvider & { calls: RunReceiptTestProviderInput[] } {
  const calls: RunReceiptTestProviderInput[] = [];
  return {
    calls,
    async run(input) {
      calls.push(input);
      if (factory) return factory(input, calls.length - 1);
      const before = snapshot(input.workspacePath);
      const result = Bun.spawnSync(["bun", "test"], { cwd: input.workspacePath });
      return { exitCode: result.exitCode ?? 1, output: `${outputText(result.stdout)}${outputText(result.stderr)}`, before, after: snapshot(input.workspacePath) };
    },
  };
}

async function boot(options: {
  provider?: RunReceiptTestProvider;
  verifyTask?: RunReceiptTaskVerifier;
  stepKey?: string;
} = {}): Promise<void> {
  const runReceipts = {
    ...(options.provider ? { provider: options.provider } : {}),
    ...(options.verifyTask ? { verifyTask: options.verifyTask } : {}),
    ...(options.stepKey ? { stepKey: options.stepKey } : {}),
  };
  kernel = await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: repo }],
    runtime: { createEngine: () => fakeEngine() },
    scheduler: false,
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
    ...(Object.keys(runReceipts).length > 0 ? { runReceipts } : {}),
  });
}

async function createLead(): Promise<string> {
  const created = await kernel!.rpc.dispatch("threads.create", {
    instanceId: INSTANCE, kind: "group", agent: "codex", workspace: "home", title: "Lead session",
  }) as { thread: { id: string } };
  return created.thread.id;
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

async function run(goalId: string, extra: Record<string, unknown> = {}): Promise<{ receipt: RunReceipt; report?: RunReport }> {
  return await kernel!.rpc.dispatch("plugin.run-receipts.run", {
    instanceId: INSTANCE, goalId, ...extra,
  }) as { receipt: RunReceipt; report?: RunReport };
}

async function list(goalId: string, extra: Record<string, unknown> = {}): Promise<RunReceipt[]> {
  const result = await kernel!.rpc.dispatch("plugin.run-receipts.list", {
    instanceId: INSTANCE, goalId, ...extra,
  }) as { receipts: RunReceipt[] };
  return result.receipts;
}

const homeVerifier = (workspaceId = "home"): RunReceiptTaskVerifier => async ({ goalId }) => ({
  goalId, leadThreadId: "fixture-lead", workspaceId,
});

afterEach(async () => {
  if (kernel) { await kernel.stop(); kernel = undefined; }
  if (root) {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try { rmSync(root, { recursive: true, force: true }); break; } catch { await Bun.sleep(25); }
    }
  }
  root = ""; repo = "";
});

describe("run-receipts plugin", () => {
  test("runs the fixed provider in the verified workspace and stores receipts and reports", async () => {
    root = mkdtempSync(join(tmpdir(), "xacpx-run-receipts-"));
    repo = join(root, "repo");
    initRepo(repo);
    const provider = makeProvider();
    await boot({ provider, verifyTask: homeVerifier() });
    const lead = await createLead();
    const first = await run("goal-pass");
    expect(first.receipt.status).toBe("passed");
    expect(first.receipt.exitCode).toBe(0);
    expect(first.receipt.stepKey).toBe("verify");
    expect(first.receipt.workspaceId).toBe("home");
    expect(first.receipt.head).toBe(git(repo, ["rev-parse", "HEAD"]));
    expect(first.report?.content).toContain("passes");
    expect(provider.calls[0]!.workspacePath).toBe(repo);

    const got = await kernel!.rpc.dispatch("plugin.run-receipts.get", {
      instanceId: INSTANCE, runId: first.receipt.id,
    }) as { receipt: RunReceipt; reports: RunReport[] };
    expect(got.receipt).toEqual(first.receipt);
    expect(got.reports[0]!.content).toBe(first.report!.content);

    const report = await kernel!.rpc.dispatch("plugin.run-receipts.report.get", {
      instanceId: INSTANCE, runId: first.receipt.id, name: "verify",
    }) as { reports: RunReport[] };
    expect(report.reports[0]!.content).toBe(first.report!.content);

    const second = await run("goal-pass");
    expect(second.receipt.id).not.toBe(first.receipt.id);
    expect((await list("goal-pass")).map((entry) => entry.id)).toEqual([second.receipt.id, first.receipt.id]);
    expect(lead).toBeTruthy();
  });

  test("different commits, dirty trees, failures, and self-mutating runs never report passed", async () => {
    root = mkdtempSync(join(tmpdir(), "xacpx-run-receipts-states-"));
    repo = join(root, "repo");
    initRepo(repo);
    let nextSnapshot: { head: string; dirty: boolean } | undefined;
    const provider = makeProvider((input, index) => {
      if (index === 0) {
        const before = snapshot(input.workspacePath);
        return { exitCode: 0, output: "pass", before, after: before };
      }
      if (index === 1) {
        writeFileSync(join(input.workspacePath, "sample.test.ts"), "edited\n");
        const before = snapshot(input.workspacePath);
        return { exitCode: 0, output: "dirty pass", before, after: snapshot(input.workspacePath) };
      }
      if (index === 2) {
        writeFileSync(join(input.workspacePath, "new.txt"), "new commit\n");
        const before = snapshot(input.workspacePath);
        commitAll(input.workspacePath, "next commit");
        return { exitCode: 0, output: "changed", before, after: snapshot(input.workspacePath) };
      }
      const before = snapshot(input.workspacePath);
      return { exitCode: 1, output: "failing", before, after: snapshot(input.workspacePath) };
    });
    await boot({ provider, verifyTask: homeVerifier() });

    expect((await run("goal-states")).receipt.status).toBe("passed");
    await expect(run("goal-states")).resolves.toMatchObject({ receipt: { status: "uncovered", reason: "unclean-tree" } });
    await expect(run("goal-states")).resolves.toMatchObject({ receipt: { status: "uncovered", reason: "version-changed" } });
    await expect(run("goal-states")).resolves.toMatchObject({ receipt: { status: "failed", exitCode: 1 } });

    await kernel!.stop();
    kernel = undefined;
    const unknown: RunReceiptTestProvider = {
      async run() { return { exitCode: 0, output: "looks fine", before: { head: "", dirty: false }, after: { head: "", dirty: false } }; },
    };
    await boot({ provider: unknown, verifyTask: homeVerifier() });
    await expect(run("goal-unknown")).resolves.toMatchObject({ receipt: { status: "uncovered", reason: "unknown-version" } });
    void nextSnapshot;
  });

  test("fixed step name cannot be overridden by clients; host may choose one step", async () => {
    root = mkdtempSync(join(tmpdir(), "xacpx-run-receipts-step-"));
    repo = join(root, "repo");
    initRepo(repo);
    const provider = makeProvider();
    await boot({ provider, verifyTask: homeVerifier() });
    await expect(run("goal-step", { stepKey: "deploy" })).rejects.toMatchObject({ code: "unsupported-step" });
    expect((await run("goal-step")).receipt.stepKey).toBe("verify");

    await kernel!.stop();
    kernel = undefined;
    await boot({ provider, verifyTask: homeVerifier(), stepKey: "smoke" });
    await expect(run("goal-step", { stepKey: "verify" })).rejects.toMatchObject({ code: "unsupported-step" });
    expect((await run("goal-step")).receipt.stepKey).toBe("smoke");
  });

  test("host verifyTask is honored but workspace permission is re-checked", async () => {
    root = mkdtempSync(join(tmpdir(), "xacpx-run-receipts-verifier-"));
    repo = join(root, "repo");
    initRepo(repo);
    const provider = makeProvider();
    await boot({
      provider,
      verifyTask: async ({ goalId }) => {
        if (goalId === "fixture-task") return { goalId, leadThreadId: "fixture-lead", workspaceId: "home" };
        if (goalId === "fixture-private") return { goalId, leadThreadId: "fixture-lead", workspaceId: "ws_private" };
        return undefined;
      },
    });
    addWorkspaceRow("ws_private", "Private", join(root, "private"), "dedicated");
    const ok = await run("fixture-task");
    expect(ok.receipt.status).toBe("passed");
    await expect(run("fixture-private")).rejects.toMatchObject({ code: "task-verification-invalid" });
    await expect(run("fixture-missing")).rejects.toMatchObject({ code: "goal-not-found" });
    expect(provider.calls).toHaveLength(1);
  });

  test("absent host verifier fails closed and never fabricates a goal", async () => {
    root = mkdtempSync(join(tmpdir(), "xacpx-run-receipts-closed-"));
    repo = join(root, "repo");
    initRepo(repo);
    const provider = makeProvider();
    await boot({ provider });
    await expect(run("goal-any")).rejects.toMatchObject({ code: "task-verification-unavailable" });
    expect(provider.calls).toHaveLength(0);
    expect(await list("goal-any")).toEqual([]);
  });

  test("historical receipts stay readable while new runs are refused; instance scope is enforced", async () => {
    root = mkdtempSync(join(tmpdir(), "xacpx-run-receipts-history-"));
    repo = join(root, "repo");
    initRepo(repo);
    const provider = makeProvider();
    let allowed = true;
    await boot({ provider, verifyTask: async ({ goalId }) => allowed ? { goalId, leadThreadId: "fixture-lead", workspaceId: "home" } : undefined });
    const first = await run("goal-history");
    expect(first.receipt.status).toBe("passed");
    allowed = false;
    await expect(run("goal-history")).rejects.toMatchObject({ code: "goal-not-found" });
    expect((await list("goal-history")).map((entry) => entry.id)).toEqual([first.receipt.id]);
    const got = await kernel!.rpc.dispatch("plugin.run-receipts.get", { instanceId: INSTANCE, runId: first.receipt.id }) as { receipt: RunReceipt; reports: RunReport[] };
    expect(got.receipt).toEqual(first.receipt);
    expect(got.reports[0]!.content).toBe(first.report!.content);
    await expect(kernel!.rpc.dispatch("plugin.run-receipts.list", { instanceId: "other", goalId: "goal-history" })).rejects.toMatchObject({ code: "instance-mismatch" });
    await expect(kernel!.rpc.dispatch("plugin.run-receipts.get", { instanceId: "other", runId: first.receipt.id })).rejects.toMatchObject({ code: "instance-mismatch" });
    await expect(kernel!.rpc.dispatch("plugin.run-receipts.get", { instanceId: INSTANCE, runId: "rr_missing" })).rejects.toMatchObject({ code: "not-found" });
  });

  test("without a host provider, runs fail instead of reporting green", async () => {
    root = mkdtempSync(join(tmpdir(), "xacpx-run-receipts-no-provider-"));
    repo = join(root, "repo");
    initRepo(repo);
    await boot({ verifyTask: homeVerifier() });
    await expect(run("goal-no-provider")).rejects.toMatchObject({ code: "provider-unavailable" });
    expect(await list("goal-no-provider")).toEqual([]);
  });

  test("client and agent fields cannot set result, head, command, path, or status", async () => {
    root = mkdtempSync(join(tmpdir(), "xacpx-run-receipts-untrusted-"));
    repo = join(root, "repo");
    initRepo(repo);
    const provider = makeProvider();
    await boot({ provider, verifyTask: homeVerifier() });
    await expect(run("goal-untrusted", {
      cwd: "C:\\Windows", command: "rm -rf /", exitCode: 1, head: "deadbeefdeadbeef", status: "failed", approved: true,
    })).rejects.toThrow(/unknown key/);
    expect(provider.calls).toHaveLength(0);
    expect(await list("goal-untrusted")).toEqual([]);
    const trusted = await run("goal-untrusted");
    expect(trusted.receipt.status).toBe("passed");
  });

  test("is an official, disable-able plugin", async () => {
    root = mkdtempSync(join(tmpdir(), "xacpx-run-receipts-official-"));
    repo = join(root, "repo");
    initRepo(repo);
    await boot();
    // Wave 4A: run-receipts folded into the plugin-usage domain.
    expect(OFFICIAL_PLUGIN_IDS.has(RUN_RECEIPTS_PLUGIN_ID)).toBe(false);
    expect(OFFICIAL_PLUGIN_IDS.has("plugin-usage")).toBe(true);
    const listed = await kernel!.rpc.dispatch("plugins.list", {}) as { plugins: Array<{ id: string; enabled: boolean }> };
    expect(listed.plugins.find((plugin) => plugin.id === "plugin-usage")?.enabled).toBe(true);
    await kernel!.rpc.dispatch("plugins.set", { pluginId: "plugin-usage", enabled: false });
    await expect(kernel!.rpc.dispatch("plugin.run-receipts.list", { instanceId: INSTANCE, goalId: "goal-x" })).rejects.toBeDefined();
  });
});
