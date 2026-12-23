import { isAbsolute, relative, resolve } from "node:path";

import { CORE_RPCS, RpcError, type JsonValue } from "@ganglion/xacpx-relay-protocol";

import { WorkspaceFs, type WorkspaceRef } from "../ports/workspace-fs.js";
import type { KernelPlugin } from "./shared.js";
import { assertLocalInstance, resolveLocalInstance } from "./shared.js";

export interface FilesPluginOptions {
  localInstanceId?: string;
  /** Resolve the current identity after relay pairing without a Fiber reinstall. */
  getInstanceId?: () => string | undefined;
  /** The live workspace registry; the same list WorkspaceFs uses for scoping. */
  workspaces: () => readonly WorkspaceRef[];
  /** Defaults to enabled when the host does not provide a files policy. */
  writeEnabled?: boolean;
  /** Defaults to the core WorkspaceFs realpath/containment implementation. */
  fs?: WorkspaceFs;
}

function inside(root: string, target: string): string | undefined {
  const rel = relative(resolve(root), resolve(target));
  if (rel === "") return "";
  if (rel.startsWith("..") || isAbsolute(rel)) return undefined;
  return rel.split("\\").join("/");
}

function locate(options: FilesPluginOptions, path: string): { ref: WorkspaceRef; rel: string } {
  if (!isAbsolute(path)) throw new RpcError("invalid-path", "files RPC requires an absolute path");
  for (const ref of options.workspaces()) {
    const rel = inside(ref.cwd, path);
    if (rel !== undefined) return { ref, rel };
  }
  throw new RpcError("path-outside-workspace", "path is not inside any configured workspace");
}

function asRpcError(error: unknown): never {
  if (error instanceof RpcError) throw error;
  const message = error instanceof Error ? error.message : String(error);
  if (message === "stale-write") throw new RpcError("stale-write", "file changed since it was read");
  if (message === "path-escapes-workspace") throw new RpcError("path-outside-workspace", message);
  if (message === "unknown-workspace") throw new RpcError("unknown-workspace", message);
  if (message === "not-found") throw new RpcError("not-found", message);
  if (message === "already-exists") throw new RpcError("already-exists", message);
  throw new RpcError("files-failed", message);
}

/**
 * Files stay behind the existing WorkspaceFs boundary: workspace whitelist,
 * realpath containment, bounded reads, and the mtime+size stale-write token.
 */
export const filesPlugin: KernelPlugin<FilesPluginOptions> = (ctx, options) => {
  const fs = options.fs ?? new WorkspaceFs(() => [...options.workspaces()]);

  ctx.rpc.register(CORE_RPCS["files.read"], async (input) => {
    assertLocalInstance(input.instanceId, resolveLocalInstance(options));
    const { ref, rel } = locate(options, input.path);
    try {
      const file = await fs.readFile(ref.name, rel);
      return { path: input.path, content: file.content, revision: Math.floor(file.mtimeMs) };
    } catch (error) {
      return asRpcError(error);
    }
  });

  ctx.rpc.register(CORE_RPCS["files.write"], async (input) => {
    assertLocalInstance(input.instanceId, resolveLocalInstance(options));
    if (options.writeEnabled === false) {
      throw new RpcError("files-write-disabled", "file writes are disabled by configuration");
    }
    if (input.executionInstanceId !== undefined && input.executionInstanceId !== resolveLocalInstance(options)) {
      throw new RpcError("remote-unavailable", "file writes require the execution machine");
    }
    const { ref, rel } = locate(options, input.path);
    try {
      let file;
      try {
        file = await fs.readFile(ref.name, rel);
      } catch (error) {
        if ((error as Error).message !== "not-found") throw error;
        if (input.expectedRevision !== undefined) throw new RpcError("stale-write", "file no longer exists");
        await fs.createFile(ref.name, rel);
        file = await fs.readFile(ref.name, rel);
      }
      if (input.expectedRevision !== undefined && Math.floor(file.mtimeMs) !== input.expectedRevision) {
        throw new RpcError("stale-write", "file changed since it was read");
      }
      const written = await fs.writeFile(ref.name, rel, input.content, {
        mtimeMs: file.mtimeMs,
        size: file.size,
      });
      return { path: input.path, revision: Math.floor(written.mtimeMs) };
    } catch (error) {
      return asRpcError(error);
    }
  });

  ctx.rpc.register(CORE_RPCS["files.diff"], async (input) => {
    assertLocalInstance(input.instanceId, resolveLocalInstance(options));
    if (input.executionInstanceId !== undefined && input.executionInstanceId !== resolveLocalInstance(options)) {
      throw new RpcError("remote-unavailable", "file diffs require the execution machine");
    }
    const ref = options.workspaces().find((entry) => entry.name === input.workspace);
    if (!ref) throw new RpcError("unknown-workspace", `workspace not found: ${input.workspace}`);
    try {
      return { diff: await fs.gitDiff(ref.name) as unknown as JsonValue };
    } catch (error) {
      return asRpcError(error);
    }
  });
};
filesPlugin.inject = ["rpc"];
