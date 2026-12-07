import { RpcError, defineRpc, s } from "@ganglion/xacpx-relay-protocol";

import type { KernelPlugin } from "../shared.js";
import { assertLocalInstance } from "../shared.js";
import {
  assertGitPaths,
  assertGitWorkspace,
  assertSafeRef,
  boundedUtf8,
  gitRoot,
  instanceOf,
  runGit,
  runGitAllowFailure,
  workspaceRef,
  type Wave4PluginOptions,
} from "./shared.js";

export interface GitPluginOptions extends Wave4PluginOptions {}

const MAX_DIFF_BYTES = 512 * 1024;
const MAX_STATUS_FILES = 2000;

const statusRpc = defineRpc(
  "plugin.git.status",
  "git",
  s.object({
    instanceId: s.string().min(1).max(200),
    workspaceId: s.string().min(1).max(200),
  }),
  s.object({
    workspaceId: s.string().min(1).max(200),
    branch: s.string().max(200).optional(),
    detached: s.boolean(),
    upstream: s.string().max(500).optional(),
    ahead: s.number().int().min(0),
    behind: s.number().int().min(0),
    staged: s.array(s.string().max(4096)).max(MAX_STATUS_FILES),
    unstaged: s.array(s.string().max(4096)).max(MAX_STATUS_FILES),
    untracked: s.array(s.string().max(4096)).max(MAX_STATUS_FILES),
    conflicted: s.array(s.string().max(4096)).max(MAX_STATUS_FILES),
    files: s.array(s.object({
      path: s.string().max(4096),
      index: s.string().max(2),
      worktree: s.string().max(2),
      conflicted: s.boolean(),
    })).max(MAX_STATUS_FILES),
    truncated: s.boolean(),
  }),
);

const diffRpc = defineRpc(
  "plugin.git.diff",
  "git",
  s.object({
    instanceId: s.string().min(1).max(200),
    workspaceId: s.string().min(1).max(200),
    path: s.string().max(4096).optional(),
    staged: s.boolean().optional(),
  }),
  s.object({
    diff: s.string(),
    path: s.string().max(4096).optional(),
    staged: s.boolean(),
    truncated: s.boolean(),
  }),
);

const pathsRpc = <TName extends "plugin.git.stage" | "plugin.git.unstage" | "plugin.git.discard" | "plugin.git.untrack">(name: TName) => defineRpc(
  name,
  "git",
  s.object({
    instanceId: s.string().min(1).max(200),
    workspaceId: s.string().min(1).max(200),
    path: s.string().min(1).max(4096).optional(),
    paths: s.array(s.string().min(1).max(4096)).min(1).max(200).optional(),
  }),
  s.object({ paths: s.array(s.string().max(4096)).max(200) }),
);

const branchesRpc = defineRpc(
  "plugin.git.branches",
  "git",
  s.object({
    instanceId: s.string().min(1).max(200),
    workspaceId: s.string().min(1).max(200),
  }),
  s.object({
    current: s.string().max(200).optional(),
    branches: s.array(s.string().max(200)).max(1000),
  }),
);

const createBranchRpc = defineRpc(
  "plugin.git.createBranch",
  "git",
  s.object({
    instanceId: s.string().min(1).max(200),
    workspaceId: s.string().min(1).max(200),
    name: s.string().min(1).max(200),
    base: s.string().min(1).max(200).optional(),
    startPoint: s.string().min(1).max(200).optional(),
    from: s.string().min(1).max(200).optional(),
  }),
  s.object({ name: s.string().max(200), base: s.string().max(200).optional() }),
);

const checkoutRpc = defineRpc(
  "plugin.git.checkout",
  "git",
  s.object({
    instanceId: s.string().min(1).max(200),
    workspaceId: s.string().min(1).max(200),
    branch: s.string().min(1).max(200),
  }),
  s.object({ branch: s.string().max(200) }),
);

interface ParsedStatus {
  staged: string[];
  unstaged: string[];
  untracked: string[];
  conflicted: string[];
  files: Array<{ path: string; index: string; worktree: string; conflicted: boolean }>;
  truncated: boolean;
}

function isConflict(index: string, worktree: string): boolean {
  return index === "U" || worktree === "U"
    || (index === "A" && worktree === "A")
    || (index === "D" && worktree === "D");
}

function parseStatus(stdout: string): ParsedStatus {
  const staged: string[] = [];
  const unstaged: string[] = [];
  const untracked: string[] = [];
  const conflicted: string[] = [];
  const files: ParsedStatus["files"] = [];
  const records = stdout.split("\0");
  let truncated = false;
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index]!;
    if (record.length < 4) continue;
    const indexStatus = record[0]!;
    const worktreeStatus = record[1]!;
    let path = record.slice(3);
    if (indexStatus === "R" || indexStatus === "C" || worktreeStatus === "R" || worktreeStatus === "C") {
      index += 1;
    }
    if (files.length >= MAX_STATUS_FILES) {
      truncated = true;
      break;
    }
    const conflict = isConflict(indexStatus, worktreeStatus);
    const file = { path, index: indexStatus, worktree: worktreeStatus, conflicted: conflict };
    files.push(file);
    if (indexStatus === "?" && worktreeStatus === "?") {
      untracked.push(path);
    } else if (conflict) {
      conflicted.push(path);
    } else {
      if (indexStatus !== " ") staged.push(path);
      if (worktreeStatus !== " ") unstaged.push(path);
    }
  }
  return { staged, unstaged, untracked, conflicted, files, truncated };
}

async function guard(
  ctx: Parameters<KernelPlugin<GitPluginOptions>>[0],
  input: {
    instanceId: string;
    workspaceId: string;
    operation: "status" | "diff" | "stage" | "unstage" | "discard" | "untrack" | "branches" | "create-branch" | "checkout";
    paths?: readonly string[];
    branch?: string;
  },
): Promise<void> {
  await ctx.kernelExtensions.validateGit({
    instanceId: input.instanceId,
    workspace: input.workspaceId,
    operation: input.operation,
    ...(input.paths ? { paths: input.paths } : {}),
    ...(input.branch ? { branch: input.branch } : {}),
  });
}

function gitFailure(result: { stderr: string; stdout: string }): never {
  throw new RpcError("git-failed", (result.stderr || result.stdout).trim().slice(0, 4000) || "git command failed");
}

export const gitPlugin: KernelPlugin<GitPluginOptions> = (ctx, options) => {
  const local = () => instanceOf(options);
  const rootFor = async (instanceId: string, workspaceId: string): Promise<string> => {
    assertLocalInstance(instanceId, local());
    return await gitRoot(workspaceRef(options, workspaceId));
  };

  ctx.rpc.register(statusRpc, async (input) => {
    const root = await rootFor(input.instanceId, input.workspaceId);
    await guard(ctx, { instanceId: input.instanceId, workspaceId: input.workspaceId, operation: "status" });
    await assertGitWorkspace(root);
    const branchResult = await runGitAllowFailure(root, ["symbolic-ref", "--short", "-q", "HEAD"]);
    const branch = branchResult.ok ? branchResult.stdout.trim() : undefined;
    const upstreamResult = await runGitAllowFailure(root, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]);
    const upstream = upstreamResult.ok ? upstreamResult.stdout.trim() : undefined;
    let ahead = 0;
    let behind = 0;
    if (upstream) {
      const count = await runGitAllowFailure(root, ["rev-list", "--left-right", "--count", `${upstream}...HEAD`]);
      if (count.ok) {
        const [behindValue, aheadValue] = count.stdout.trim().split(/\s+/).map(Number);
        behind = Number.isFinite(behindValue) ? behindValue! : 0;
        ahead = Number.isFinite(aheadValue) ? aheadValue! : 0;
      }
    }
    const statusResult = await runGitAllowFailure(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
    if (!statusResult.ok) gitFailure(statusResult);
    const parsed = parseStatus(statusResult.stdout);
    return {
      workspaceId: input.workspaceId,
      ...(branch ? { branch } : {}),
      detached: !branch,
      ...(upstream ? { upstream } : {}),
      ahead,
      behind,
      ...parsed,
    };
  });

  ctx.rpc.register(diffRpc, async (input) => {
    const root = await rootFor(input.instanceId, input.workspaceId);
    const paths = input.path ? assertGitPaths([input.path]) : undefined;
    await guard(ctx, {
      instanceId: input.instanceId,
      workspaceId: input.workspaceId,
      operation: "diff",
      ...(paths ? { paths } : {}),
    });
    await assertGitWorkspace(root);
    const args = ["diff", ...(input.staged ? ["--cached"] : [])];
    if (paths) args.push("--", ...paths);
    const result = await runGitAllowFailure(root, args);
    if (!result.ok) gitFailure(result);
    const bounded = boundedUtf8(result.stdout, MAX_DIFF_BYTES);
    return {
      diff: bounded.text,
      ...(input.path ? { path: input.path } : {}),
      staged: input.staged === true,
      truncated: bounded.truncated,
    };
  });

  const pathActions = [
    { rpc: pathsRpc("plugin.git.stage"), operation: "stage" as const, args: (paths: string[]) => ["add", "-A", "--", ...paths] },
    { rpc: pathsRpc("plugin.git.unstage"), operation: "unstage" as const, args: (paths: string[]) => ["restore", "--staged", "--", ...paths] },
    { rpc: pathsRpc("plugin.git.discard"), operation: "discard" as const, args: (paths: string[]) => ["checkout", "--", ...paths] },
    { rpc: pathsRpc("plugin.git.untrack"), operation: "untrack" as const, args: (paths: string[]) => ["rm", "--cached", "--", ...paths] },
  ];
  for (const action of pathActions) {
    ctx.rpc.register(action.rpc, async (input) => {
      const root = await rootFor(input.instanceId, input.workspaceId);
      const paths = assertGitPaths(input.paths ?? (input.path ? [input.path] : []));
      await guard(ctx, {
        instanceId: input.instanceId,
        workspaceId: input.workspaceId,
        operation: action.operation,
        paths,
      });
      await assertGitWorkspace(root);
      try {
        await runGit(root, action.args(paths));
      } catch (error) {
        const value = error as { stderr?: string; stdout?: string; message?: string };
        gitFailure({ stderr: value.stderr ?? "", stdout: value.stdout ?? value.message ?? "" });
      }
      return { paths };
    });
  }

  ctx.rpc.register(branchesRpc, async (input) => {
    const root = await rootFor(input.instanceId, input.workspaceId);
    await guard(ctx, { instanceId: input.instanceId, workspaceId: input.workspaceId, operation: "branches" });
    await assertGitWorkspace(root);
    const currentResult = await runGitAllowFailure(root, ["symbolic-ref", "--short", "-q", "HEAD"]);
    const listResult = await runGitAllowFailure(root, ["for-each-ref", "--format=%(refname:short)", "refs/heads"]);
    if (!listResult.ok) gitFailure(listResult);
    const branches = listResult.stdout.split("\n").map((value) => value.trim()).filter(Boolean).slice(0, 1000);
    const current = currentResult.ok ? currentResult.stdout.trim() : undefined;
    return { ...(current ? { current } : {}), branches };
  });

  ctx.rpc.register(createBranchRpc, async (input) => {
    const root = await rootFor(input.instanceId, input.workspaceId);
    const name = assertSafeRef(input.name, "name");
    const baseInput = input.base ?? input.startPoint ?? input.from;
    const base = baseInput ? assertSafeRef(baseInput, "base") : undefined;
    await guard(ctx, {
      instanceId: input.instanceId,
      workspaceId: input.workspaceId,
      operation: "create-branch",
      branch: name,
    });
    await assertGitWorkspace(root);
    const result = await runGitAllowFailure(root, ["branch", name, ...(base ? [base] : [])]);
    if (!result.ok) gitFailure(result);
    return { name, ...(base ? { base } : {}) };
  });

  ctx.rpc.register(checkoutRpc, async (input) => {
    const root = await rootFor(input.instanceId, input.workspaceId);
    const branch = assertSafeRef(input.branch, "branch");
    await guard(ctx, {
      instanceId: input.instanceId,
      workspaceId: input.workspaceId,
      operation: "checkout",
      branch,
    });
    await assertGitWorkspace(root);
    const exists = await runGitAllowFailure(root, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]);
    if (!exists.ok) throw new RpcError("unknown-branch", `local branch not found: ${branch}`);
    const result = await runGitAllowFailure(root, ["checkout", "--no-guess", branch, "--"]);
    if (!result.ok) gitFailure(result);
    return { branch };
  });
};

gitPlugin.inject = ["rpc", "kernelExtensions"];
