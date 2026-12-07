import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";

import { RpcError } from "@ganglion/xacpx-relay-protocol";

import { cleanupRoot, bootWave4, INSTANCE, tempRoot } from "./wave4-helpers.js";

const roots: string[] = [];

afterEach(async () => {
  while (roots.length > 0) await cleanupRoot(roots.pop()!);
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
}

async function bootGit() {
  const root = tempRoot("xacpx-wave4-git-");
  roots.push(root);
  const workspace = join(root, "ws");
  mkdirSync(workspace, { recursive: true });
  git(workspace, "init", "-q");
  git(workspace, "config", "user.email", "wave4@example.test");
  git(workspace, "config", "user.name", "Wave Four");
  writeFileSync(join(workspace, "a.txt"), "one\n");
  git(workspace, "add", "a.txt");
  git(workspace, "commit", "-q", "-m", "init");
  const instance = await bootWave4(root, { workspace });
  return { root, workspace, instance };
}

describe("Wave 4 Git plugin", () => {
  test("reports status and stages, unstages, discards and untracks with argv-only Git", async () => {
    const { workspace, instance } = await bootGit();
    try {
      const clean = await instance.rpc.dispatch("plugin.git.status", {
        instanceId: INSTANCE, workspaceId: "home",
      }) as { branch?: string; detached: boolean; staged: string[]; unstaged: string[]; untracked: string[]; conflicted: string[] };
      expect(clean.detached).toBe(false);
      expect(clean.branch).toBeTruthy();
      expect(clean.staged).toEqual([]);
      expect(clean.unstaged).toEqual([]);

      writeFileSync(join(workspace, "a.txt"), "two\n");
      const modified = await instance.rpc.dispatch("plugin.git.status", {
        instanceId: INSTANCE, workspaceId: "home",
      }) as { staged: string[]; unstaged: string[] };
      expect(modified.unstaged).toContain("a.txt");

      await expect(instance.rpc.dispatch("plugin.git.stage", {
        instanceId: INSTANCE, workspaceId: "home", paths: ["*.txt"],
      })).rejects.toMatchObject({ code: "git-failed" });
      const stillUnstaged = await instance.rpc.dispatch("plugin.git.status", {
        instanceId: INSTANCE, workspaceId: "home",
      }) as { staged: string[]; unstaged: string[] };
      expect(stillUnstaged.staged).toEqual([]);
      expect(stillUnstaged.unstaged).toContain("a.txt");

      await instance.rpc.dispatch("plugin.git.stage", {
        instanceId: INSTANCE, workspaceId: "home", paths: ["a.txt"],
      });
      const staged = await instance.rpc.dispatch("plugin.git.status", {
        instanceId: INSTANCE, workspaceId: "home",
      }) as { staged: string[]; unstaged: string[] };
      expect(staged.staged).toContain("a.txt");
      expect(staged.unstaged).toEqual([]);
      const diff = await instance.rpc.dispatch("plugin.git.diff", {
        instanceId: INSTANCE, workspaceId: "home", staged: true,
      }) as { diff: string; truncated: boolean };
      expect(diff.diff).toContain("+two");
      expect(diff.truncated).toBe(false);

      await instance.rpc.dispatch("plugin.git.unstage", {
        instanceId: INSTANCE, workspaceId: "home", paths: ["a.txt"],
      });
      await instance.rpc.dispatch("plugin.git.discard", {
        instanceId: INSTANCE, workspaceId: "home", paths: ["a.txt"],
      });
      const restored = await instance.rpc.dispatch("plugin.git.status", {
        instanceId: INSTANCE, workspaceId: "home",
      }) as { staged: string[]; unstaged: string[] };
      expect(restored.staged).toEqual([]);
      expect(restored.unstaged).toEqual([]);

      writeFileSync(join(workspace, "new.txt"), "new\n");
      const untracked = await instance.rpc.dispatch("plugin.git.status", {
        instanceId: INSTANCE, workspaceId: "home",
      }) as { untracked: string[] };
      expect(untracked.untracked).toContain("new.txt");
      await instance.rpc.dispatch("plugin.git.stage", {
        instanceId: INSTANCE, workspaceId: "home", paths: ["new.txt"],
      });
      await instance.rpc.dispatch("plugin.git.untrack", {
        instanceId: INSTANCE, workspaceId: "home", paths: ["new.txt"],
      });
      const afterUntrack = await instance.rpc.dispatch("plugin.git.status", {
        instanceId: INSTANCE, workspaceId: "home",
      }) as { untracked: string[] };
      expect(afterUntrack.untracked).toContain("new.txt");
    } finally {
      await instance.stop();
    }
  }, 15_000);

  test("creates and checks out safe branches and rejects flag/path injection", async () => {
    const { workspace, instance } = await bootGit();
    try {
      writeFileSync(join(workspace, "ghost"), "tracked file\n");
      git(workspace, "add", "ghost");
      git(workspace, "commit", "-q", "-m", "tracked ghost");
      await expect(instance.rpc.dispatch("plugin.git.checkout", {
        instanceId: INSTANCE, workspaceId: "home", branch: "ghost",
      })).rejects.toMatchObject({ code: "unknown-branch" });
      expect(readFileSync(join(workspace, "ghost"), "utf8")).toBe("tracked file\n");

      await instance.rpc.dispatch("plugin.git.createBranch", {
        instanceId: INSTANCE, workspaceId: "home", name: "feature/x",
      });
      const branches = await instance.rpc.dispatch("plugin.git.branches", {
        instanceId: INSTANCE, workspaceId: "home",
      }) as { current?: string; branches: string[] };
      expect(branches.branches).toContain("feature/x");
      await instance.rpc.dispatch("plugin.git.checkout", {
        instanceId: INSTANCE, workspaceId: "home", branch: "feature/x",
      });
      const status = await instance.rpc.dispatch("plugin.git.status", {
        instanceId: INSTANCE, workspaceId: "home",
      }) as { branch?: string };
      expect(status.branch).toBe("feature/x");

      await expect(instance.rpc.dispatch("plugin.git.createBranch", {
        instanceId: INSTANCE, workspaceId: "home", name: "--force",
      })).rejects.toMatchObject({ code: "invalid-ref" });
      await expect(instance.rpc.dispatch("plugin.git.checkout", {
        instanceId: INSTANCE, workspaceId: "home", branch: "bad..branch",
      })).rejects.toMatchObject({ code: "invalid-ref" });
      await expect(instance.rpc.dispatch("plugin.git.stage", {
        instanceId: INSTANCE, workspaceId: "home", paths: ["../outside"],
      })).rejects.toMatchObject({ code: "invalid-git-path" });
      await expect(instance.rpc.dispatch("plugin.git.status", {
        instanceId: "elsewhere", workspaceId: "home",
      })).rejects.toMatchObject({ code: "instance-mismatch" });
    } finally {
      await instance.stop();
    }
  });

  test("refuses a workspace below the Git repository root", async () => {
    const root = tempRoot("xacpx-wave4-git-subdir-");
    roots.push(root);
    const workspace = join(root, "ws");
    const subdir = join(workspace, "sub");
    mkdirSync(subdir, { recursive: true });
    git(workspace, "init", "-q");
    git(workspace, "config", "user.email", "wave4@example.test");
    git(workspace, "config", "user.name", "Wave Four");
    writeFileSync(join(workspace, "a.txt"), "one\n");
    git(workspace, "add", "a.txt");
    git(workspace, "commit", "-q", "-m", "init");
    const instance = await bootWave4(root, { workspace: subdir });
    try {
      await expect(instance.rpc.dispatch("plugin.git.status", {
        instanceId: INSTANCE, workspaceId: "home",
      })).rejects.toMatchObject({ code: "workspace-not-repo-root" });
    } finally {
      await instance.stop();
    }
  });

  test("lets a GitGuard veto every operation and unloads by object identity", async () => {
    const { instance } = await bootGit();
    const guard = {
      id: "test-guard",
      validate() { throw new RpcError("git-blocked", "guard says no"); },
    };
    try {
      const remove = instance.kernelExtensions.registerGitGuard(guard);
      await expect(instance.rpc.dispatch("plugin.git.status", {
        instanceId: INSTANCE, workspaceId: "home",
      })).rejects.toMatchObject({ code: "git-blocked" });
      remove();
      const status = await instance.rpc.dispatch("plugin.git.status", {
        instanceId: INSTANCE, workspaceId: "home",
      }) as { detached: boolean };
      expect(status.detached).toBe(false);
    } finally {
      await instance.stop();
    }
  });
});
