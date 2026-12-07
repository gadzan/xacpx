import { lstat, mkdir, open, readdir, rename as fsRename, rm, rmdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";

import { RpcError, defineRpc, s } from "@ganglion/xacpx-relay-protocol";

import { WorkspaceFs } from "../../ports/workspace-fs.js";
import { assertLocalInstance, type KernelPlugin } from "../shared.js";
import {
  assertExistingTarget,
  assertRelativePath,
  fileError,
  instanceOf,
  isBinaryFile,
  mimeTypeFor,
  readFileCapped,
  resolveEntry,
  resolveExisting,
  resolveTarget,
  toPosix,
  workspaceRef,
  type Wave4PluginOptions,
} from "./shared.js";

export interface FilesExplorerPluginOptions extends Wave4PluginOptions {
  writeEnabled?: boolean;
}

const SKIP_DIRS = new Set([".git", "node_modules"]);
const MAX_TREE_ENTRIES = 2000;
const MAX_TREE_DEPTH = 8;
const MAX_DOWNLOAD_BYTES = 16 * 1024 * 1024;
const MAX_SEARCH_RESULTS = 1000;
const MAX_REGEX_LENGTH = 200;

function assertSafeRegex(pattern: string): void {
  if (pattern.length > MAX_REGEX_LENGTH) {
    throw new RpcError("invalid-regex", `regular expression exceeds ${MAX_REGEX_LENGTH} characters`);
  }
  const groups: Array<{ quantified: boolean }> = [];
  let escaped = false;
  let inClass = false;
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === "\\") {
      escaped = true;
      continue;
    }
    if (inClass) {
      if (char === "]") inClass = false;
      continue;
    }
    if (char === "[") {
      inClass = true;
      continue;
    }
    if (char === "(") {
      groups.push({ quantified: false });
      continue;
    }
    if (char === ")") {
      const group = groups.pop();
      if (group?.quantified) {
        const next = pattern[index + 1];
        if (next === "+" || next === "*"
          || (next === "{" && /^\{\d+,\d*\}/.test(pattern.slice(index + 1)))) {
          throw new RpcError("invalid-regex", "nested quantifiers can cause catastrophic backtracking");
        }
      }
      if (group?.quantified && groups.length > 0) groups[groups.length - 1]!.quantified = true;
      continue;
    }
    if (char === "+" || char === "*" || (char === "{" && /^\{\d+,\d*\}/.test(pattern.slice(index)))) {
      if (groups.length > 0) groups[groups.length - 1]!.quantified = true;
    }
  }
}

const treeEntry = s.object({
  name: s.string().min(1).max(500),
  relativePath: s.string().max(4096),
  isDir: s.boolean(),
  size: s.number().int().min(0),
  mtime: s.string().max(64),
  mtimeMs: s.number().min(0).optional(),
  isBinary: s.boolean().optional(),
});

const treeRpc = defineRpc(
  "plugin.files.tree",
  "files",
  s.object({
    instanceId: s.string().min(1).max(200),
    workspaceId: s.string().min(1).max(200),
    path: s.string().max(4096).optional(),
    depth: s.number().int().min(1).max(MAX_TREE_DEPTH).optional(),
    includeHidden: s.boolean().optional(),
  }),
  s.object({
    workspaceId: s.string().min(1).max(200),
    root: s.string().min(1).max(4096),
    path: s.string().max(4096),
    depth: s.number().int().min(1).max(MAX_TREE_DEPTH),
    entries: s.array(treeEntry).max(MAX_TREE_ENTRIES),
    skipped: s.array(s.string().max(4096)).max(MAX_TREE_ENTRIES),
    truncated: s.boolean(),
  }),
);

const searchHit = s.object({
  path: s.string().max(4096),
  line: s.number().int().min(0),
  text: s.string().max(4000),
});

const searchRpc = defineRpc(
  "plugin.files.search",
  "files",
  s.object({
    instanceId: s.string().min(1).max(200),
    workspaceId: s.string().min(1).max(200),
    path: s.string().max(4096).optional(),
    query: s.string().min(1).max(2000),
    mode: s.enum("filename", "content").optional(),
    regex: s.boolean().optional(),
    caseSensitive: s.boolean().optional(),
    maxResults: s.number().int().min(1).max(MAX_SEARCH_RESULTS).optional(),
    maxFileBytes: s.number().int().min(1).max(16 * 1024 * 1024).optional(),
    maxScan: s.number().int().min(1).max(100_000).optional(),
  }),
  s.object({
    workspaceId: s.string().min(1).max(200),
    query: s.string().max(2000),
    mode: s.enum("filename", "content"),
    matches: s.array(s.string().max(4096)).max(MAX_SEARCH_RESULTS),
    hits: s.array(searchHit).max(MAX_SEARCH_RESULTS),
    truncated: s.boolean(),
  }),
);

const mkdirRpc = defineRpc(
  "plugin.files.mkdir",
  "files",
  s.object({
    instanceId: s.string().min(1).max(200),
    workspaceId: s.string().min(1).max(200),
    path: s.string().min(1).max(4096),
  }),
  s.object({ path: s.string().max(4096), created: s.boolean(), ok: s.boolean() }),
);

const createRpc = defineRpc(
  "plugin.files.create",
  "files",
  s.object({
    instanceId: s.string().min(1).max(200),
    workspaceId: s.string().min(1).max(200),
    path: s.string().min(1).max(4096),
    content: s.string().max(1_000_000).optional(),
  }),
  s.object({ path: s.string().max(4096), created: s.literal(true) }),
);

const renameRpc = defineRpc(
  "plugin.files.rename",
  "files",
  s.object({
    instanceId: s.string().min(1).max(200),
    workspaceId: s.string().min(1).max(200),
    path: s.string().min(1).max(4096),
    newName: s.string().min(1).max(500).optional(),
    newPath: s.string().min(1).max(4096).optional(),
    targetPath: s.string().min(1).max(4096).optional(),
  }),
  s.object({ path: s.string().max(4096) }),
);

const copyRpc = defineRpc(
  "plugin.files.copy",
  "files",
  s.object({
    instanceId: s.string().min(1).max(200),
    workspaceId: s.string().min(1).max(200),
    path: s.string().min(1).max(4096),
    targetPath: s.string().min(1).max(4096).optional(),
    newPath: s.string().min(1).max(4096).optional(),
    destination: s.string().min(1).max(4096).optional(),
    newName: s.string().min(1).max(500).optional(),
  }),
  s.object({ path: s.string().max(4096) }),
);

const deleteRpc = defineRpc(
  "plugin.files.delete",
  "files",
  s.object({
    instanceId: s.string().min(1).max(200),
    workspaceId: s.string().min(1).max(200),
    path: s.string().max(4096),
    recursive: s.boolean().optional(),
  }),
  s.object({ path: s.string().max(4096), deleted: s.boolean(), ok: s.boolean() }),
);

const downloadRpc = defineRpc(
  "plugin.files.download",
  "files",
  s.object({
    instanceId: s.string().min(1).max(200),
    workspaceId: s.string().min(1).max(200),
    path: s.string().min(1).max(4096),
  }),
  s.object({
    path: s.string().max(4096),
    base64: s.string(),
    size: s.number().int().min(0),
    mimeType: s.string().max(200),
  }),
);

function validateNewName(value: string): string {
  if (value === "." || value === ".." || value.includes("/") || value.includes("\\") || value.includes("\0")) {
    throw new RpcError("invalid-path", "newName must be a single file name");
  }
  return value;
}

export const filesExplorerPlugin: KernelPlugin<FilesExplorerPluginOptions> = (ctx, options) => {
  const local = () => instanceOf(options);
  const fs = new WorkspaceFs(() => [...options.workspaces()]);

  const assertWrite = (instanceId: string): void => {
    assertLocalInstance(instanceId, local());
    if (options.writeEnabled === false) {
      throw new RpcError("files-write-disabled", "file writes are disabled by configuration");
    }
  };

  ctx.rpc.register(treeRpc, async (input) => {
    assertLocalInstance(input.instanceId, local());
    const ref = workspaceRef(options, input.workspaceId);
    const depth = input.depth ?? 1;
    const includeHidden = input.includeHidden ?? false;
    const start = await resolveExisting(ref, input.path, { allowRoot: true });
    if (!(await stat(start.abs)).isDirectory()) {
      throw new RpcError("not-a-directory", "tree path is not a directory");
    }
    const entries: Array<{
      name: string; relativePath: string; isDir: boolean; size: number; mtime: string; mtimeMs?: number; isBinary?: boolean;
    }> = [];
    const skipped: string[] = [];
    const seenDirs = new Set<string>([start.abs]);
    const queue: Array<{ abs: string; rel: string; level: number }> = [{ abs: start.abs, rel: start.rel, level: 0 }];
    let truncated = false;

    while (queue.length > 0 && !truncated) {
      const current = queue.shift()!;
      if (current.level >= depth) continue;
      let dirents;
      try {
        dirents = await readdir(current.abs, { withFileTypes: true });
      } catch {
        continue;
      }
      dirents.sort((left, right) => (Number(right.isDirectory()) - Number(left.isDirectory())) || left.name.localeCompare(right.name));
      for (const dirent of dirents) {
        const abs = join(current.abs, dirent.name);
        const rel = toPosix(current.rel ? `${current.rel}/${dirent.name}` : dirent.name);
        if (dirent.isDirectory() && SKIP_DIRS.has(dirent.name)) {
          skipped.push(rel);
          continue;
        }
        if (!includeHidden && dirent.name.startsWith(".")) continue;
        let info;
        try {
          info = await lstat(abs);
        } catch {
          continue;
        }
        if (dirent.isSymbolicLink()) {
          let target: string;
          try {
            target = await resolveExisting(ref, rel, { allowRoot: false }).then((resolved) => resolved.abs);
          } catch {
            continue;
          }
          let targetInfo;
          try {
            targetInfo = await stat(target);
          } catch {
            continue;
          }
          if (entries.length >= MAX_TREE_ENTRIES) {
            truncated = true;
            break;
          }
          entries.push({
            name: dirent.name,
            relativePath: rel,
            isDir: targetInfo.isDirectory(),
            size: targetInfo.isFile() ? targetInfo.size : 0,
            mtime: targetInfo.mtime.toISOString(),
            mtimeMs: targetInfo.mtimeMs,
            ...(targetInfo.isFile() ? { isBinary: await isBinaryFile(target) } : {}),
          });
          continue;
        }
        if (dirent.isDirectory() && SKIP_DIRS.has(dirent.name)) {
          skipped.push(rel);
          continue;
        }
        if (entries.length >= MAX_TREE_ENTRIES) {
          truncated = true;
          break;
        }
        const isDir = dirent.isDirectory();
        entries.push({
          name: dirent.name,
          relativePath: rel,
          isDir,
          size: isDir ? 0 : info.size,
          mtime: info.mtime.toISOString(),
          mtimeMs: info.mtimeMs,
          ...(isDir ? {} : { isBinary: await isBinaryFile(abs) }),
        });
        if (isDir && !seenDirs.has(abs)) {
          seenDirs.add(abs);
          queue.push({ abs, rel, level: current.level + 1 });
        }
      }
    }

    return {
      workspaceId: input.workspaceId,
      root: start.root,
      path: start.rel,
      depth,
      entries,
      skipped: skipped.slice(0, MAX_TREE_ENTRIES),
      truncated,
    };
  });

  ctx.rpc.register(searchRpc, async (input) => {
    assertLocalInstance(input.instanceId, local());
    const ref = workspaceRef(options, input.workspaceId);
    const mode = input.mode ?? "filename";
    const maxResults = input.maxResults ?? 200;
    const query = input.query.trim();
    if (!query) throw new RpcError("invalid-query", "search query must not be empty");
    if (input.regex) {
      assertSafeRegex(query);
      try {
        new RegExp(query, input.caseSensitive ? "" : "i");
      } catch (error) {
        throw new RpcError("invalid-regex", error instanceof Error ? error.message : "invalid regular expression");
      }
    }
    const provider = await ctx.kernelExtensions.searchFiles({
      instanceId: input.instanceId,
      workspace: input.workspaceId,
      query,
      mode,
      ...(input.path ? { path: input.path } : {}),
      ...(input.regex !== undefined ? { regex: input.regex } : {}),
      ...(input.caseSensitive !== undefined ? { caseSensitive: input.caseSensitive } : {}),
      maxResults,
      ...(input.maxFileBytes !== undefined ? { maxFileBytes: input.maxFileBytes } : {}),
      ...(input.maxScan !== undefined ? { maxScan: input.maxScan } : {}),
    });
    if (provider) {
      const matches = (provider.matches ?? []).slice(0, maxResults);
      const hits = (provider.hits ?? []).slice(0, maxResults);
      return {
        workspaceId: input.workspaceId,
        query,
        mode,
        matches,
        hits,
        truncated: provider.truncated === true
          || (provider.matches?.length ?? 0) > matches.length
          || (provider.hits?.length ?? 0) > hits.length,
      };
    }
    try {
      const result = await fs.search(ref.name, {
        query,
        mode: mode === "filename" ? "name" : "content",
        matchCase: input.caseSensitive === true,
        regex: input.regex === true,
        maxResults,
        ...(input.maxFileBytes !== undefined ? { maxFileBytes: input.maxFileBytes } : {}),
        ...(input.maxScan !== undefined ? { maxScan: input.maxScan } : {}),
        ...(input.path ? { path: input.path } : {}),
      });
      const matches = result.matches.slice(0, maxResults);
      const hits = result.hits.slice(0, maxResults);
      return {
        workspaceId: input.workspaceId,
        query,
        mode,
        matches,
        hits,
        truncated: result.truncated || result.matches.length > matches.length || result.hits.length > hits.length,
      };
    } catch (error) {
      throw fileError(error);
    }
  });

  ctx.rpc.register(mkdirRpc, async (input) => {
    assertWrite(input.instanceId);
    const ref = workspaceRef(options, input.workspaceId);
    const target = await resolveTarget(ref, input.path);
    try {
      await mkdir(target.abs);
      return { path: target.rel, created: true, ok: true };
    } catch (error) {
      throw fileError(error);
    }
  });

  ctx.rpc.register(createRpc, async (input) => {
    assertWrite(input.instanceId);
    const ref = workspaceRef(options, input.workspaceId);
    const target = await assertExistingTarget(ref, input.path);
    try {
      const handle = await open(target.abs, "wx");
      try {
        await handle.writeFile(input.content ?? "");
      } finally {
        await handle.close();
      }
      return { path: target.rel, created: true as const };
    } catch (error) {
      throw fileError(error);
    }
  });

  ctx.rpc.register(renameRpc, async (input) => {
    assertWrite(input.instanceId);
    const ref = workspaceRef(options, input.workspaceId);
    const source = await resolveEntry(ref, input.path);
    let targetRel: string;
    if (input.newPath !== undefined || input.targetPath !== undefined) {
      targetRel = assertRelativePath(input.newPath ?? input.targetPath!);
    } else if (input.newName !== undefined) {
      targetRel = toPosix(join(dirname(source.rel), validateNewName(input.newName)));
    } else {
      throw new RpcError("invalid-path", "newName or newPath is required");
    }
    const target = await assertExistingTarget(ref, targetRel);
    try {
      await fsRename(source.abs, target.abs);
      return { path: target.rel };
    } catch (error) {
      throw fileError(error);
    }
  });

  ctx.rpc.register(copyRpc, async (input) => {
    assertWrite(input.instanceId);
    const ref = workspaceRef(options, input.workspaceId);
    const source = await resolveEntry(ref, input.path);
    const requested = input.targetPath ?? input.newPath ?? input.destination
      ?? (input.newName ? toPosix(join(dirname(source.rel), validateNewName(input.newName))) : undefined);
    if (!requested) throw new RpcError("invalid-path", "targetPath is required");
    const target = await assertExistingTarget(ref, requested);
    try {
      const { cp } = await import("node:fs/promises");
      await cp(source.abs, target.abs, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
      return { path: target.rel };
    } catch (error) {
      throw fileError(error);
    }
  });

  ctx.rpc.register(deleteRpc, async (input) => {
    assertWrite(input.instanceId);
    const ref = workspaceRef(options, input.workspaceId);
    if (assertRelativePath(input.path) === "") {
      throw new RpcError("refuse-delete-root", "the workspace root cannot be deleted");
    }
    const target = await resolveEntry(ref, input.path);
    const info = target.info;
    try {
      if (info.isDirectory() && input.recursive === false) {
        await rmdir(target.abs);
      } else {
        await rm(target.abs, { recursive: info.isDirectory(), force: false });
      }
      return { path: target.rel, deleted: true, ok: true };
    } catch (error) {
      throw fileError(error);
    }
  });

  ctx.rpc.register(downloadRpc, async (input) => {
    assertLocalInstance(input.instanceId, local());
    const ref = workspaceRef(options, input.workspaceId);
    const target = await resolveExisting(ref, input.path, { allowRoot: false });
    const info = await stat(target.abs);
    if (!info.isFile()) throw new RpcError("not-a-file", "path is not a regular file");
    try {
      const content = await readFileCapped(target.abs, MAX_DOWNLOAD_BYTES);
      return {
        path: target.rel,
        base64: content.toString("base64"),
        size: content.byteLength,
        mimeType: mimeTypeFor(target.rel),
      };
    } catch (error) {
      throw fileError(error);
    }
  });
};

filesExplorerPlugin.inject = ["rpc", "kernelExtensions"];
