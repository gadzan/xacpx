import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "bun:test";

import { bootXacpxKernel } from "../../../src/kernel/bootstrap.js";
import { cleanupRoot, engine, INSTANCE, tempRoot, waitForTerminal } from "./wave3-helpers.js";

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();
}

async function repoBoot(root: string, cwds: string[] = []) {
  const repo = join(root, "repo");
  mkdirSync(repo, { recursive: true });
  git(repo, ["init", "-b", "main"]);
  git(repo, ["config", "user.email", "wave3@example.test"]);
  git(repo, ["config", "user.name", "Wave 3"]);
  writeFileSync(join(repo, "conflict.txt"), "base\n");
  writeFileSync(join(repo, "README.md"), "base\n");
  git(repo, ["add", "."]);
  git(repo, ["commit", "-m", "base"]);
  const instance = await bootXacpxKernel({
    instanceId: INSTANCE, stateDir: root, dbPath: join(root, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: root }, { name: "repo", cwd: repo }],
    runtime: { createEngine: () => engine(async (input) => {
      cwds.push(input.cwd);
      return { text: "ok" };
    }) },
    scheduler: { intervalMs: 5 },
    schedulerPlugin: false, mcpPlugin: false, marketPlugin: false, webShellPlugin: false,
  });
  return { instance, repo };
}

async function createRepoThread(instance: Awaited<ReturnType<typeof repoBoot>>["instance"]): Promise<string> {
  const created = await instance.rpc.dispatch("threads.create", {
    instanceId: INSTANCE, kind: "direct", agent: "codex", botId: "worktree-bot", workspace: "repo", title: "Worktree",
  }) as { thread: { id: string } };
  return created.thread.id;
}

test("worktree creates, previews conflicts, merges, aborts and cleans up through real Git", async () => {
  const root = tempRoot("xacpx-wave3-worktree-");
  const cwds: string[] = [];
  const { instance, repo } = await repoBoot(root, cwds);
  try {
    const threadId = await createRepoThread(instance);
    await expect(instance.rpc.dispatch("plugin.worktree.create", {
      instanceId: INSTANCE, threadId, branchName: "--upload-pack=evil",
    })).rejects.toMatchObject({ code: "invalid-ref" });

    const created = await instance.rpc.dispatch("plugin.worktree.create", {
      instanceId: INSTANCE, threadId, branchName: "feature/conflict", baseBranch: "main",
    }) as { worktree: { path: string; branch: string; baseBranch: string } };
    expect(created.worktree.branch).toBe("feature/conflict");
    expect(existsSync(created.worktree.path)).toBe(true);
    expect(created.worktree.path.startsWith(join(root, "plugin-data", "plugin-workspaces", "worktrees"))).toBe(true);
    const isolated = await instance.rpc.dispatch("turns.send", {
      instanceId: INSTANCE, threadId, text: "run isolated", requestId: "worktree-isolated-turn",
    }) as { turn: { id: string } };
    await waitForTerminal(instance, threadId, isolated.turn.id);
    expect(cwds.at(-1)).toBe(created.worktree.path);

    writeFileSync(join(created.worktree.path, "conflict.txt"), "feature\n");
    git(created.worktree.path, ["add", "."]);
    git(created.worktree.path, ["commit", "-m", "feature"]);
    writeFileSync(join(repo, "conflict.txt"), "main\n");
    git(repo, ["add", "."]);
    git(repo, ["commit", "-m", "main"]);

    const status = await instance.rpc.dispatch("plugin.worktree.status", {
      instanceId: INSTANCE, threadId,
    }) as { isGit: boolean; bound: boolean; branch: string; dirtyFiles: string[] };
    expect(status).toMatchObject({ isGit: true, bound: true, branch: "feature/conflict" });
    expect(status.dirtyFiles).toEqual([]);
    await expect(instance.rpc.dispatch("plugin.worktree.status", {
      instanceId: "another-instance", threadId,
    })).rejects.toMatchObject({ code: "instance-mismatch" });

    const preview = await instance.rpc.dispatch("plugin.worktree.mergePreview", {
      instanceId: INSTANCE, threadId, targetBranch: "main",
    }) as { clean: boolean; conflicts: string[] };
    expect(preview.clean).toBe(false);
    expect(preview.conflicts).toContain("conflict.txt");

    const merge = await instance.rpc.dispatch("plugin.worktree.merge", {
      instanceId: INSTANCE, threadId, targetBranch: "main",
    }) as { merged: boolean; conflicts: string[] };
    expect(merge.merged).toBe(false);
    expect(merge.conflicts).toContain("conflict.txt");
    await expect(instance.rpc.dispatch("plugin.worktree.abortMerge", {
      instanceId: INSTANCE, threadId,
    })).resolves.toEqual({ aborted: true });

    const cleaned = await instance.rpc.dispatch("plugin.worktree.cleanup", {
      instanceId: INSTANCE, threadId, deleteBranch: true,
    }) as { cleaned: boolean; branchDeleted: boolean };
    expect(cleaned).toEqual({ cleaned: true, branchDeleted: true });
    expect(existsSync(created.worktree.path)).toBe(false);

    const second = await createRepoThread(instance);
    const cleanTree = await instance.rpc.dispatch("plugin.worktree.create", {
      instanceId: INSTANCE, threadId: second, branchName: "feature/clean", baseBranch: "main",
    }) as { worktree: { path: string } };
    writeFileSync(join(cleanTree.worktree.path, "feature.txt"), "feature\n");
    git(cleanTree.worktree.path, ["add", "."]);
    git(cleanTree.worktree.path, ["commit", "-m", "feature clean"]);
    const cleanPreview = await instance.rpc.dispatch("plugin.worktree.mergePreview", {
      instanceId: INSTANCE, threadId: second, targetBranch: "main",
    }) as { clean: boolean; conflicts: string[]; changedFiles: string[] };
    expect(cleanPreview.clean).toBe(true);
    expect(cleanPreview.conflicts).toEqual([]);
    expect(cleanPreview.changedFiles).toContain("feature.txt");
    const cleanMerge = await instance.rpc.dispatch("plugin.worktree.merge", {
      instanceId: INSTANCE, threadId: second, targetBranch: "main",
    }) as { merged: boolean; commit?: string };
    expect(cleanMerge.merged).toBe(true);
    expect(cleanMerge.commit).toMatch(/^[a-f0-9]{40}$/);
    await instance.rpc.dispatch("plugin.worktree.cleanup", {
      instanceId: INSTANCE, threadId: second, deleteBranch: true,
    });

    const third = await createRepoThread(instance);
    const continueTree = await instance.rpc.dispatch("plugin.worktree.create", {
      instanceId: INSTANCE, threadId: third, branchName: "feature/continue", baseBranch: "main",
    }) as { worktree: { path: string } };
    writeFileSync(join(continueTree.worktree.path, "conflict.txt"), "continue feature\n");
    git(continueTree.worktree.path, ["add", "."]);
    git(continueTree.worktree.path, ["commit", "-m", "continue feature"]);
    writeFileSync(join(repo, "conflict.txt"), "continue main\n");
    git(repo, ["add", "."]);
    git(repo, ["commit", "-m", "continue main"]);
    const continueConflict = await instance.rpc.dispatch("plugin.worktree.merge", {
      instanceId: INSTANCE, threadId: third, targetBranch: "main",
    }) as { merged: boolean; conflicts: string[] };
    expect(continueConflict.merged).toBe(false);
    expect(continueConflict.conflicts).toContain("conflict.txt");
    writeFileSync(join(repo, "conflict.txt"), "resolved\n");
    git(repo, ["add", "conflict.txt"]);
    const continued = await instance.rpc.dispatch("plugin.worktree.continueMerge", {
      instanceId: INSTANCE, threadId: third,
    }) as { merged: boolean; commit?: string };
    expect(continued.merged).toBe(true);
    expect(continued.commit).toMatch(/^[a-f0-9]{40}$/);
    await instance.rpc.dispatch("plugin.worktree.cleanup", {
      instanceId: INSTANCE, threadId: third, deleteBranch: true,
    });
  } finally {
    await instance.stop();
    await cleanupRoot(root);
  }
}, 30_000);

test("worktree cleanup refuses a forged binding outside its managed root", async () => {
  const root = tempRoot("xacpx-wave3-worktree-scope-");
  const { instance } = await repoBoot(root);
  try {
    const threadId = await createRepoThread(instance);
    const created = await instance.rpc.dispatch("plugin.worktree.create", {
      instanceId: INSTANCE, threadId, branchName: "feature/scope", baseBranch: "main",
    }) as { worktree: { path: string; branch: string; baseBranch: string } };
    instance.threads.db.transaction((session) => {
      const row = session.get<{ policy_json: string; revision: number }>("SELECT policy_json, revision FROM threads WHERE id = ?", [threadId])!;
      const policy = JSON.parse(row.policy_json) as Record<string, unknown>;
      policy.worktree = { ...created.worktree, sourceRoot: join(root, "repo"), path: join(root, "outside") };
      session.run("UPDATE threads SET policy_json = ?, revision = revision + 1 WHERE id = ?", [JSON.stringify(policy), threadId]);
    }, "immediate");
    await expect(instance.rpc.dispatch("plugin.worktree.cleanup", {
      instanceId: INSTANCE, threadId,
    })).rejects.toMatchObject({ code: "worktree-unsafe" });
    expect(existsSync(created.worktree.path)).toBe(true);
    instance.threads.db.transaction((session) => {
      const row = session.get<{ policy_json: string }>("SELECT policy_json FROM threads WHERE id = ?", [threadId])!;
      const policy = JSON.parse(row.policy_json) as Record<string, unknown>;
      policy.worktree = { ...created.worktree, sourceRoot: join(root, "repo"), path: join(root, "plugin-data", "plugin-workspaces", "worktrees") };
      session.run("UPDATE threads SET policy_json = ?, revision = revision + 1 WHERE id = ?", [JSON.stringify(policy), threadId]);
    }, "immediate");
    await expect(instance.rpc.dispatch("plugin.worktree.cleanup", {
      instanceId: INSTANCE, threadId,
    })).rejects.toMatchObject({ code: "worktree-unsafe" });
    await expect(instance.rpc.dispatch("plugin.worktree.merge", {
      instanceId: INSTANCE, threadId, targetBranch: "main",
    })).rejects.toMatchObject({ code: "worktree-unsafe" });
    expect(existsSync(created.worktree.path)).toBe(true);
    await expect(instance.rpc.dispatch("plugin.worktree.status", {
      instanceId: INSTANCE, threadId,
    })).resolves.toMatchObject({
      isGit: false, bound: true, path: join(root, "plugin-data", "plugin-workspaces", "worktrees"),
    });
  } finally {
    await instance.stop();
    await cleanupRoot(root);
  }
}, 30_000);
