import { CORE_RPCS, RpcError, type Workspace } from "@ganglion/xacpx-relay-protocol";

import type { KernelPlugin } from "./shared.js";
import { assertLocalInstance } from "./shared.js";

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
  list: (input: { executionInstanceId?: string }) => WorkspaceRecord[] | Promise<WorkspaceRecord[]>;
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
  const list = async (executionInstanceId?: string): Promise<WorkspaceRecord[]> => {
    if (executionInstanceId !== undefined && executionInstanceId !== options.localInstanceId) {
      throw new RpcError("remote-unavailable", "workspace mutations require the execution machine");
    }
    return await options.list({ ...(executionInstanceId ? { executionInstanceId } : {}) });
  };

  ctx.rpc.register(CORE_RPCS["workspaces.list"], async (input) => {
    assertLocalInstance(input.instanceId, options.localInstanceId);
    const records = await list(input.executionInstanceId);
    return { workspaces: records.map((record) => project(record, options.localInstanceId)) };
  });

  ctx.rpc.register(CORE_RPCS["workspaces.mutate"], async (input) => {
    assertLocalInstance(input.instanceId, options.localInstanceId);
    if (input.executionInstanceId !== undefined && input.executionInstanceId !== options.localInstanceId) {
      throw new RpcError("remote-unavailable", "workspace mutations require the execution machine");
    }

    if (input.action === "create") {
      if (!options.create) throw new RpcError("unsupported", "workspace creation is unavailable");
      return { workspace: project(await options.create({ name: input.name, cwd: input.cwd }), options.localInstanceId) };
    }

    const records = await list(input.executionInstanceId);
    const existing = await find(records, input.workspaceId);
    if (input.action === "remove") {
      if (!options.remove) throw new RpcError("unsupported", "workspace removal is unavailable");
      await options.remove(input.workspaceId);
      return { workspace: project(existing, options.localInstanceId) };
    }

    if (!options.rename) throw new RpcError("unsupported", "workspace rename is unavailable");
    return { workspace: project(await options.rename(input.workspaceId, input.name), options.localInstanceId) };
  });
};
workspacesPlugin.inject = ["rpc"];
