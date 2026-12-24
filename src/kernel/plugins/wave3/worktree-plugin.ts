import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, mkdir, realpath, rm } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { promisify } from "node:util";

import { RpcError, defineRpc, s } from "@ganglion/xacpx-relay-protocol";

import type { DbService } from "../../../threads/db.js";
import { appendEvent, recordValue, workspace } from "../../../threads/plugin/store.js";
import type { Thread } from "../../../threads/types.js";
import type { Context } from "../../context.js";
import type { KernelExtensionRegistry } from "../../../kernel/extensions.js";
import { assertLocalInstance, type KernelPlugin } from "../shared.js";
import { dbOf, instanceOf, pluginStorageDir, requireKind, requireThread, settingsOf, type Wave3PluginOptions } from "./shared.js";

export interface WorktreePluginOptions extends Wave3PluginOptions {}

const run = promisify(execFile);
const MAX_GIT_OUTPUT = 10 * 1024 * 1024;

interface WorktreeBinding {
  path: string;
  branch: string;
  baseBranch: string;
  sourceRoot: string;
}

const statusRpc = defineRpc(
  "plugin.worktree.status",
  "worktree",
  s.object({ instanceId: s.string().min(1).max(200), threadId: s.string().min(1).max(200) }),
  s.object({
    isGit: s.boolean(),
    bound: s.boolean(),
    path: s.string().max(4_096).optional(),
    branch: s.string().max(300).optional(),
    baseBranch: s.string().max(300).optional(),
    dirtyFiles: s.array(s.string().max(4_096)).max(500),
    conflicts: s.array(s.string().max(4_096)).max(500),
    ahead: s.number().int().min(0),
    behind: s.number().int().min(0),
    merging: s.boolean(),
  }),
);

const createRpc = defineRpc(
  "plugin.worktree.create",
  "worktree",
  s.object({
    instanceId: s.string().min(1).max(200),
    threadId: s.string().min(1).max(200),
    branchName: s.string().min(1).max(200).optional(),
    baseBranch: s.string().min(1).max(200).optional(),
  }),
  s.object({
    worktree: s.object({
      path: s.string().min(1).max(4_096),
      branch: s.string().min(1).max(300),
      baseBranch: s.string().min(1).max(300),
      sourceRoot: s.string().min(1).max(4_096),
    }),
  }),
);

const previewRpc = defineRpc(
  "plugin.worktree.mergePreview",
  "worktree",
  s.object({
    instanceId: s.string().min(1).max(200),
    threadId: s.string().min(1).max(200),
    targetBranch: s.string().min(1).max(200).optional(),
  }),
  s.object({
    clean: s.boolean(),
    targetBranch: s.string().min(1).max(300),
    changedFiles: s.array(s.string().max(4_096)).max(500),
    conflicts: s.array(s.string().max(4_096)).max(500),
  }),
);

const mergeRpc = defineRpc(
  "plugin.worktree.merge",
  "worktree",
  s.object({
    instanceId: s.string().min(1).max(200),
    threadId: s.string().min(1).max(200),
    targetBranch: s.string().min(1).max(200).optional(),
  }),
  s.object({
    merged: s.boolean(),
    conflicts: s.array(s.string().max(4_096)).max(500),
    commit: s.string().max(100).optional(),
  }),
);

const continueRpc = defineRpc(
  "plugin.worktree.continueMerge",
  "worktree",
  s.object({ instanceId: s.string().min(1).max(200), threadId: s.string().min(1).max(200) }),
  s.object({ merged: s.boolean(), commit: s.string().max(100).optional() }),
);

const abortRpc = defineRpc(
  "plugin.worktree.abortMerge",
  "worktree",
  s.object({ instanceId: s.string().min(1).max(200), threadId: s.string().min(1).max(200) }),
  s.object({ aborted: s.boolean() }),
);

const cleanupRpc = defineRpc(
  "plugin.worktree.cleanup",
  "worktree",
  s.object({
    instanceId: s.string().min(1).max(200),
    threadId: s.string().min(1).max(200),
    deleteBranch: s.boolean().optional(),
  }),
  s.object({ cleaned: s.boolean(), branchDeleted: s.boolean() }),
);

function git(cwd: string, args: string[]): Promise<string> {
  return run("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: MAX_GIT_OUTPUT,
    windowsHide: true,
    env: {
      ...process.env,
      GIT_DIR: undefined,
      GIT_WORK_TREE: undefined,
      GIT_COMMON_DIR: undefined,
      GIT_INDEX_FILE: undefined,
      GIT_OBJECT_DIRECTORY: undefined,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined,
      GIT_CONFIG_PARAMETERS: undefined,
      GIT_CONFIG_COUNT: undefined,
      GIT_EDITOR: "true",
    },
  }).then((result) => result.stdout);
}

async function gitAllowFailure(cwd: string, args: string[]): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  try {
    return { ok: true, stdout: await git(cwd, args), stderr: "" };
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; message?: string };
    return { ok: false, stdout: failure.stdout ?? "", stderr: failure.stderr ?? failure.message ?? "" };
  }
}

function assertSafeRef(value: string, label: string): string {
  if (value.length === 0 || value.length > 200
    || value.startsWith("-") || value.startsWith("/") || value.endsWith("/") || value.endsWith(".")
    || value.includes("..") || value.includes("//") || value.includes("@{") || value.includes("\\")
    || /[\u0000-\u0020\u007f~^:?*\[\]\\]/.test(value)
    || value.split("/").some((segment) => segment.length === 0 || segment === "." || segment.endsWith(".lock"))) {
    throw new RpcError("invalid-ref", `${label} is not a safe Git branch name`);
  }
  return value;
}

function bindingOf(thread: Thread): WorktreeBinding | undefined {
  const value = recordValue(thread.policy.worktree);
  return typeof value.path === "string" && typeof value.branch === "string"
    && typeof value.baseBranch === "string" && typeof value.sourceRoot === "string"
    ? { path: value.path, branch: value.branch, baseBranch: value.baseBranch, sourceRoot: value.sourceRoot }
    : undefined;
}

function inside(root: string, path: string): boolean {
  const rel = relative(resolve(root), resolve(path));
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

function samePath(left: string, right: string): boolean {
  const a = resolve(left);
  const b = resolve(right);
  return process.platform === "win32" || process.platform === "darwin" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function managedRoot(options: WorktreePluginOptions): string {
  return join(pluginStorageDir(options, "plugin-workspaces"), "worktrees");
}

function workspaceOf(db: DbService, workspaceId: string) {
  return db.transaction((session) => workspace(session, workspaceId), "deferred");
}

function safeThreadSegment(threadId: string): string {
  const value = threadId.replace(/[^A-Za-z0-9_-]/g, "-").replace(/^-+/, "").slice(0, 150);
  return value || randomUUID();
}

function splitNull(value: string): string[] {
  return value.split("\0").filter(Boolean);
}

async function dirtyFiles(cwd: string): Promise<string[]> {
  const output = await git(cwd, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
  return splitNull(output).map((entry) => entry.length > 3 ? entry.slice(3) : entry).filter(Boolean).slice(0, 500);
}

async function conflicts(cwd: string): Promise<string[]> {
  return splitNull(await gitAllowFailure(cwd, ["diff", "--name-only", "--diff-filter=U", "-z"]).then((result) => result.stdout)).slice(0, 500);
}

async function currentBranch(cwd: string): Promise<string | undefined> {
  const result = await gitAllowFailure(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  return result.ok ? result.stdout.trim() || undefined : undefined;
}

async function isGitWorktree(cwd: string): Promise<boolean> {
  if (!existsSync(cwd)) return false;
  const result = await gitAllowFailure(cwd, ["rev-parse", "--is-inside-work-tree"]);
  return result.ok && result.stdout.trim() === "true";
}

async function requireRepository(thread: Thread, db: DbService): Promise<string> {
  const ws = workspaceOf(db, thread.workspaceId);
  if (!ws) throw new RpcError("not-found", "thread workspace not found");
  const rootResult = await gitAllowFailure(ws.path, ["rev-parse", "--show-toplevel"]);
  if (!rootResult.ok) throw new RpcError("worktree-not-git", "thread workspace is not a Git repository");
  const root = await realpath(rootResult.stdout.trim());
  const canonicalWorkspace = await realpath(ws.path);
  if (!samePath(root, canonicalWorkspace)) {
    throw new RpcError("worktree-not-root", "register the Git repository root as the thread workspace");
  }
  return root;
}

function requireBinding(thread: Thread): WorktreeBinding {
  const binding = bindingOf(thread);
  if (!binding) throw new RpcError("worktree-unbound", "thread has no worktree binding");
  return binding;
}

async function requireManagedBinding(thread: Thread, options: WorktreePluginOptions): Promise<WorktreeBinding> {
  const binding = requireBinding(thread);
  const root = await realpath(managedRoot(options)).catch(() => undefined);
  if (!root || !inside(root, binding.path)) throw new RpcError("worktree-unsafe", "worktree binding is outside the managed root");
  if (!isAbsolute(binding.path)) throw new RpcError("worktree-unsafe", "worktree path is not absolute");
  if (existsSync(binding.path)) {
    const canonical = await realpath(binding.path).catch(() => undefined);
    if (!canonical || !inside(root, canonical)) throw new RpcError("worktree-unsafe", "worktree binding resolves outside the managed root");
  }
  return binding;
}

function updateBinding(db: DbService, thread: Thread, next: WorktreeBinding | undefined): Thread {
  const policy = { ...thread.policy };
  if (next) policy.worktree = next;
  else delete policy.worktree;
  const timestamp = new Date().toISOString();
  return db.transaction((session) => {
    const changed = session.run(
      "UPDATE threads SET policy_json = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND revision = ?",
      [JSON.stringify(policy), timestamp, thread.id, thread.revision],
    );
    if (Number(changed.changes) !== 1) throw new RpcError("revision-conflict", "thread revision changed");
    return { ...thread, policy, revision: thread.revision + 1, updatedAt: timestamp };
  }, "immediate");
}

export const worktreePlugin: KernelPlugin<WorktreePluginOptions> = (ctx, options) => {
  const db = dbOf(ctx);
  const local = () => instanceOf(ctx, options);
  const requireThreadFor = (instanceId: string, threadId: string): Thread => {
    assertLocalInstance(instanceId, local());
    const thread = requireThread(db, instanceId, threadId, local());
    if (thread.kind !== "direct" && thread.kind !== "group" && thread.kind !== "topic") requireKind(thread, "direct");
    return thread;
  };
  const extensions = ctx.get("kernelExtensions", false) as KernelExtensionRegistry | undefined;
  if (extensions) {
    ctx.effect(() => extensions.registerWorktreePolicy({
      id: "core:worktree",
      priority: -1000,
      decide() { return { allowed: true, branchPrefix: "xacpx" }; },
    }), "worktree-policy");
  }

  ctx.rpc.register(statusRpc, async (input) => {
    const thread = requireThreadFor(input.instanceId, input.threadId);
    const binding = bindingOf(thread);
    const ws = workspaceOf(db, thread.workspaceId);
    const path = binding?.path ?? ws?.path;
    const bound = binding !== undefined;
    if (!path || !(await isGitWorktree(path))) {
      return {
        isGit: false, bound, ...(path ? { path } : {}), dirtyFiles: [], conflicts: [], ahead: 0, behind: 0, merging: false,
      };
    }
    const branch = await currentBranch(path);
    const dirty = await dirtyFiles(path);
    const conflicted = await conflicts(path);
    const mergeHead = await gitAllowFailure(path, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]);
    let ahead = 0;
    let behind = 0;
    const upstream = await gitAllowFailure(path, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
    if (upstream.ok && upstream.stdout.trim()) {
      const counts = await gitAllowFailure(path, ["rev-list", "--left-right", "--count", "@{u}...HEAD"]);
      if (counts.ok) {
        const [behindText, aheadText] = counts.stdout.trim().split(/\s+/);
        behind = Number(behindText) || 0;
        ahead = Number(aheadText) || 0;
      }
    }
    return {
      isGit: true, bound, path, ...(branch ? { branch } : {}),
      ...(binding ? { baseBranch: binding.baseBranch } : {}),
      dirtyFiles: dirty, conflicts: conflicted, ahead, behind, merging: mergeHead.ok,
    };
  });

  ctx.rpc.register(createRpc, async (input) => {
    let thread = requireThreadFor(input.instanceId, input.threadId);
    if (bindingOf(thread)) throw new RpcError("worktree-bound", "thread already has a worktree binding");
    const sourceRoot = await requireRepository(thread, db);
    const ws = workspaceOf(db, thread.workspaceId);
    const policy = await extensions?.decideWorktree({
      instanceId: input.instanceId, threadId: thread.id, workspaceCwd: ws?.path ?? sourceRoot,
      ...(input.branchName ? { branchName: input.branchName } : {}),
      ...(input.baseBranch ? { baseBranch: input.baseBranch } : {}),
    });
    if (policy?.allowed === false) throw new RpcError("worktree-denied", "worktree policy denied creation");
    const segment = safeThreadSegment(thread.id);
    const prefix = assertSafeRef(policy?.branchPrefix ?? "xacpx", "branch prefix");
    const branch = assertSafeRef(input.branchName ?? `${prefix}/${segment}-${Date.now().toString(36)}`, "branchName");
    const baseBranch = assertSafeRef(policy?.baseBranch ?? input.baseBranch ?? await currentBranch(sourceRoot) ?? "HEAD", "baseBranch");
    const root = managedRoot(options);
    await mkdir(root, { recursive: true, mode: 0o700 });
    const canonicalRoot = await realpath(root);
    const path = join(canonicalRoot, segment);
    if (existsSync(path)) throw new RpcError("worktree-exists", "managed worktree path already exists");
    const result = await gitAllowFailure(sourceRoot, ["worktree", "add", "-b", branch, path, baseBranch]);
    if (!result.ok) throw new RpcError("worktree-git-failed", result.stderr.trim().slice(0, 2_000) || "git worktree add failed");
    const canonicalPath = await realpath(path);
    if (!inside(canonicalRoot, canonicalPath)) throw new RpcError("worktree-unsafe", "created worktree escaped the managed root");
    try {
      thread = updateBinding(db, thread, { path: canonicalPath, branch, baseBranch, sourceRoot });
    } catch (error) {
      await gitAllowFailure(sourceRoot, ["worktree", "remove", "--force", path]);
      await rm(path, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
    appendEvent(db.transaction((session) => session, "deferred"), thread.id, {
      kind: "worktree.created", actor: "human", payload: { action: "worktree.created", path: canonicalPath, branch, baseBranch },
    });
    return { worktree: { path: canonicalPath, branch, baseBranch, sourceRoot } };
  });

  ctx.rpc.register(previewRpc, async (input) => {
    const thread = requireThreadFor(input.instanceId, input.threadId);
    const binding = bindingOf(thread);
    const sourceRoot = binding?.sourceRoot ?? await requireRepository(thread, db);
    const targetBranch = assertSafeRef(input.targetBranch ?? binding?.baseBranch ?? await currentBranch(sourceRoot) ?? "", "targetBranch");
    const workPath = binding?.path ?? sourceRoot;
    if (!(await isGitWorktree(workPath))) throw new RpcError("worktree-not-git", "worktree is not available");
    if ((await conflicts(workPath)).length > 0) throw new RpcError("worktree-merging", "resolve the active merge first");
    const root = managedRoot(options);
    await mkdir(root, { recursive: true, mode: 0o700 });
    const temp = join(await realpath(root), `.preview-${randomUUID()}`);
    try {
      const head = (await gitAllowFailure(workPath, ["rev-parse", "HEAD"])).stdout.trim();
      if (!head) throw new RpcError("worktree-git-failed", "could not read the worktree HEAD");
      const added = await gitAllowFailure(sourceRoot, ["worktree", "add", "--detach", temp, targetBranch]);
      if (!added.ok) throw new RpcError("worktree-git-failed", added.stderr.trim().slice(0, 2_000));
      const previewRoot = await realpath(temp);
      if (!inside(await realpath(root), previewRoot)) throw new RpcError("worktree-unsafe", "preview escaped the managed root");
      const merge = await gitAllowFailure(previewRoot, ["merge", "--no-commit", "--no-ff", head]);
      const conflictList = await conflicts(previewRoot);
      const staged = splitNull(await gitAllowFailure(previewRoot, ["diff", "--cached", "--name-only", "-z", "HEAD"]).then((result) => result.stdout));
      const unstaged = splitNull(await gitAllowFailure(previewRoot, ["diff", "--name-only", "-z", "HEAD"]).then((result) => result.stdout));
      const changed = [...new Set([...staged, ...unstaged])].slice(0, 500);
      return {
        clean: merge.ok && conflictList.length === 0,
        targetBranch,
        changedFiles: changed,
        conflicts: conflictList,
      };
    } finally {
      await gitAllowFailure(temp, ["merge", "--abort"]);
      await gitAllowFailure(sourceRoot, ["worktree", "remove", "--force", temp]);
      await rm(temp, { recursive: true, force: true }).catch(() => {});
    }
  });

  ctx.rpc.register(mergeRpc, async (input) => {
    const thread = requireThreadFor(input.instanceId, input.threadId);
    const binding = await requireManagedBinding(thread, options);
    if (!(await isGitWorktree(binding.path))) throw new RpcError("worktree-missing", "bound worktree is unavailable");
    if ((await conflicts(binding.path)).length > 0) throw new RpcError("worktree-merging", "resolve the active merge first");
    if ((await dirtyFiles(binding.path)).length > 0) throw new RpcError("worktree-dirty", "commit or stash changes before merging");
    const targetBranch = assertSafeRef(input.targetBranch ?? binding.baseBranch, "targetBranch");
    if (targetBranch === binding.branch) throw new RpcError("invalid-ref", "target branch must differ from the worktree branch");
    if ((await currentBranch(binding.sourceRoot)) !== targetBranch) {
      throw new RpcError("worktree-target-not-checked-out", "target branch must be checked out in the source repository");
    }
    if ((await dirtyFiles(binding.sourceRoot)).length > 0) throw new RpcError("worktree-dirty", "source repository has uncommitted changes");
    const existingMerge = await gitAllowFailure(binding.sourceRoot, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]);
    if (existingMerge.ok) throw new RpcError("worktree-merging", "source repository already has a merge in progress");
    const merge = await gitAllowFailure(binding.sourceRoot, ["merge", "--no-ff", "-m", `xacpx: merge ${binding.branch}`, binding.branch]);
    if (!merge.ok) {
      const conflicted = await conflicts(binding.sourceRoot);
      if (conflicted.length === 0) throw new RpcError("worktree-merge-failed", merge.stderr.trim().slice(0, 2_000) || merge.stdout.trim().slice(0, 2_000));
      appendEvent(db.transaction((session) => session, "deferred"), thread.id, {
        kind: "worktree.merge-conflict", actor: "system", payload: { action: "worktree.merge-conflict", targetBranch, conflicts: conflicted },
      });
      return { merged: false, conflicts: conflicted };
    }
    const commit = (await gitAllowFailure(binding.sourceRoot, ["rev-parse", "HEAD"])).stdout.trim();
    appendEvent(db.transaction((session) => session, "deferred"), thread.id, {
      kind: "worktree.merged", actor: "system", payload: { action: "worktree.merged", targetBranch, commit },
    });
    return { merged: true, conflicts: [], ...(commit ? { commit } : {}) };
  });

  ctx.rpc.register(continueRpc, async (input) => {
    const thread = requireThreadFor(input.instanceId, input.threadId);
    const binding = await requireManagedBinding(thread, options);
    const mergeHead = await gitAllowFailure(binding.sourceRoot, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]);
    if (!mergeHead.ok) throw new RpcError("worktree-no-merge", "no merge is in progress");
    const conflicted = await conflicts(binding.sourceRoot);
    if (conflicted.length > 0) throw new RpcError("worktree-conflicts", "unresolved conflicts remain");
    const commitResult = await gitAllowFailure(binding.sourceRoot, ["commit", "--no-edit"]);
    if (!commitResult.ok) throw new RpcError("worktree-git-failed", commitResult.stderr.trim().slice(0, 2_000));
    const commit = (await gitAllowFailure(binding.sourceRoot, ["rev-parse", "HEAD"])).stdout.trim();
    appendEvent(db.transaction((session) => session, "deferred"), thread.id, {
      kind: "worktree.merged", actor: "human", payload: { action: "worktree.merged", commit },
    });
    return { merged: true, ...(commit ? { commit } : {}) };
  });

  ctx.rpc.register(abortRpc, async (input) => {
    const thread = requireThreadFor(input.instanceId, input.threadId);
    const binding = await requireManagedBinding(thread, options);
    const mergeHead = await gitAllowFailure(binding.sourceRoot, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]);
    if (!mergeHead.ok) return { aborted: false };
    const abort = await gitAllowFailure(binding.sourceRoot, ["merge", "--abort"]);
    if (!abort.ok) throw new RpcError("worktree-git-failed", abort.stderr.trim().slice(0, 2_000));
    appendEvent(db.transaction((session) => session, "deferred"), thread.id, {
      kind: "worktree.merge-aborted", actor: "human", payload: { action: "worktree.merge-aborted" },
    });
    return { aborted: true };
  });

  ctx.rpc.register(cleanupRpc, async (input) => {
    let thread = requireThreadFor(input.instanceId, input.threadId);
    const binding = await requireManagedBinding(thread, options);
    if (await isGitWorktree(binding.path)) {
      const mergeHead = await gitAllowFailure(binding.path, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]);
      if (mergeHead.ok) throw new RpcError("worktree-merging", "abort or continue the merge before cleanup");
      const removed = await gitAllowFailure(binding.sourceRoot, ["worktree", "remove", binding.path]);
      if (!removed.ok) throw new RpcError("worktree-cleanup-failed", removed.stderr.trim().slice(0, 2_000));
    } else {
      await gitAllowFailure(binding.sourceRoot, ["worktree", "prune"]);
    }
    let branchDeleted = false;
    if (input.deleteBranch) {
      const branch = assertSafeRef(binding.branch, "branch");
      const sourceBranch = await currentBranch(binding.sourceRoot);
      if (sourceBranch === branch) throw new RpcError("worktree-branch-in-use", "cannot delete the checked-out source branch");
      const deleted = await gitAllowFailure(binding.sourceRoot, ["branch", "-D", branch]);
      branchDeleted = deleted.ok;
    }
    thread = updateBinding(db, thread, undefined);
    appendEvent(db.transaction((session) => session, "deferred"), thread.id, {
      kind: "worktree.cleaned", actor: "human", payload: { action: "worktree.cleaned", branchDeleted },
    });
    return { cleaned: true, branchDeleted };
  });
};

worktreePlugin.inject = ["rpc", "db"];
