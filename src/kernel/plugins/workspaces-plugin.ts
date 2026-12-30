import { CORE_RPCS, RpcError, type Workspace } from "@ganglion/xacpx-relay-protocol";

import type { KernelPlugin } from "./shared.js";
import { assertLocalInstance, resolveLocalInstance } from "./shared.js";
import {
  isDedicatedWorkspaceTarget,
  normalizeWorkspaceCwd,
  sameWorkspaceCwd,
  validateWorkspaceDirectory,
  type WorkspaceDirectoryStatFn,
  type WorkspaceDirectoryValidator,
  type WorkspacePathPlatform,
} from "../workspace-paths.js";

export {
  insideWorkspaceRoot,
  normalizeWorkspaceCwd,
  sameWorkspaceCwd,
} from "../workspace-paths.js";

export interface WorkspaceRecord {
  id?: string;
  instanceId?: string;
  name: string;
  cwd: string;
  description?: string;
  kind?: Workspace["kind"];
  status?: Workspace["status"];
  parentWorkspaceId?: string;
  revision?: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface WorkspacesPluginOptions {
  localInstanceId?: string;
  /** Resolve the current identity after relay pairing without a Fiber reinstall. */
  getInstanceId?: () => string | undefined;
  /** Public creation may never place a workspace inside this Bot-private root. */
  dedicatedRoot?: string;
  /** Path platform override (tests); defaults to the current machine. */
  platform?: WorkspacePathPlatform;
  /** Test seam for directory existence checks; production defaults to fs.stat. */
  stat?: WorkspaceDirectoryStatFn;
  /** Test seam replacing directory validation entirely; production defaults to fs.stat. */
  validateDirectory?: WorkspaceDirectoryValidator;
  list: (input: { executionInstanceId?: string }) => WorkspaceRecord[] | Promise<WorkspaceRecord[]>;
  /** Includes Bot-private records so public mutations can reject them explicitly. */
  listAll?: (input: { executionInstanceId?: string }) => WorkspaceRecord[] | Promise<WorkspaceRecord[]>;
  create?: (input: { name: string; cwd: string }) => Promise<WorkspaceRecord> | WorkspaceRecord;
  remove?: (workspaceId: string) => Promise<void>;
  rename?: (workspaceId: string, name: string) => Promise<WorkspaceRecord> | WorkspaceRecord;
}

const EPOCH = new Date(0).toISOString();

function project(record: WorkspaceRecord, localInstanceId?: string): Workspace {
  return {
    id: record.id ?? record.name,
    ...((record.instanceId ?? localInstanceId) !== undefined
      ? { instanceId: record.instanceId ?? localInstanceId }
      : {}),
    name: record.name,
    cwd: record.cwd,
    ...(record.parentWorkspaceId ? { parentWorkspaceId: record.parentWorkspaceId } : {}),
    kind: record.kind ?? "registered",
    status: record.status ?? "active",
    revision: record.revision ?? 0,
    createdAt: record.createdAt ?? EPOCH,
    updatedAt: record.updatedAt ?? EPOCH,
  };
}

async function find(records: WorkspaceRecord[], workspaceId: string): Promise<WorkspaceRecord> {
  const record = records.find((entry) => (entry.id ?? entry.name) === workspaceId || entry.name === workspaceId);
  if (!record) throw new RpcError("unknown-workspace", `workspace not found: ${workspaceId}`);
  return record;
}

export const workspacesPlugin: KernelPlugin<WorkspacesPluginOptions> = (ctx, options) => {
  const list = async (executionInstanceId?: string, includeDedicated = false): Promise<WorkspaceRecord[]> => {
    if (executionInstanceId !== undefined && executionInstanceId !== resolveLocalInstance(options)) {
      throw new RpcError("remote-unavailable", "workspace mutations require the execution machine");
    }
    const source = includeDedicated && options.listAll ? options.listAll : options.list;
    return await source({ ...(executionInstanceId ? { executionInstanceId } : {}) });
  };
  const publicRecords = (records: WorkspaceRecord[]): WorkspaceRecord[] =>
    records.filter((record) => record.kind !== "dedicated");
  const assertPublic = (record: WorkspaceRecord): void => {
    if (record.kind === "dedicated") {
      throw new RpcError("dedicated-workspace-restricted", `workspace is private to its owning Bot: ${record.id ?? record.name}`);
    }
  };

  ctx.rpc.register(CORE_RPCS["workspaces.list"], async (input) => {
    assertLocalInstance(input.instanceId, resolveLocalInstance(options));
    const records = publicRecords(await list(input.executionInstanceId));
    return { workspaces: records.map((record) => project(record, resolveLocalInstance(options))) };
  });

  ctx.rpc.register(CORE_RPCS["workspaces.mutate"], async (input) => {
    assertLocalInstance(input.instanceId, resolveLocalInstance(options));
    if (input.executionInstanceId !== undefined && input.executionInstanceId !== resolveLocalInstance(options)) {
      throw new RpcError("remote-unavailable", "workspace mutations require the execution machine");
    }

    if (input.action === "create") {
      if (!options.create) throw new RpcError("unsupported", "workspace creation is unavailable");
      const platform = options.platform ?? process.platform;
      const normalizedCwd = normalizeWorkspaceCwd(input.cwd, platform);
      if (options.dedicatedRoot && isDedicatedWorkspaceTarget(options.dedicatedRoot, normalizedCwd, input.name, platform)) {
        throw new RpcError("dedicated-workspace-restricted", "Bot-private workspaces are allocated by Bot lifecycle only");
      }
      const records = await list(input.executionInstanceId, true);
      const dedicatedHit = records.find((record) => record.kind === "dedicated"
        && (record.name === input.name || sameWorkspaceCwd(record.cwd, normalizedCwd, platform)));
      if (dedicatedHit) {
        if (dedicatedHit.name === input.name) {
          throw new RpcError("dedicated-workspace-restricted", `workspace name is reserved by its owning Bot: ${input.name}`);
        }
        throw new RpcError("dedicated-workspace-restricted", `workspace is private to its owning Bot: ${dedicatedHit.id ?? dedicatedHit.name}`);
      }
      const sameDirectory = records.find((record) => record.kind !== "dedicated"
        && sameWorkspaceCwd(record.cwd, normalizedCwd, platform));
      if (sameDirectory) {
        return { workspace: project(sameDirectory, resolveLocalInstance(options)) };
      }
      const collision = records.find((record) => record.name === input.name);
      if (collision) {
        throw new RpcError("workspace-conflict", `workspace already exists: ${input.name}`);
      }
      await validateWorkspaceDirectory(normalizedCwd, {
        ...(options.stat ? { stat: options.stat } : {}),
        ...(options.validateDirectory ? { validateDirectory: options.validateDirectory } : {}),
      });
      return { workspace: project(await options.create({ name: input.name, cwd: normalizedCwd }), resolveLocalInstance(options)) };
    }

    const records = await list(input.executionInstanceId, true);
    const existing = await find(records, input.workspaceId);
    assertPublic(existing);
    if (input.action === "remove") {
      if (!options.remove) throw new RpcError("unsupported", "workspace removal is unavailable");
      await options.remove(input.workspaceId);
      return { workspace: project(existing, resolveLocalInstance(options)) };
    }

    if (!options.rename) throw new RpcError("unsupported", "workspace rename is unavailable");
    return { workspace: project(await options.rename(input.workspaceId, input.name), resolveLocalInstance(options)) };
  });
};
workspacesPlugin.inject = ["rpc"];
