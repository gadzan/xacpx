import type { ConfigStore } from "../../config/config-store";
import type { WorkspaceRef } from "../../control/workspace-fs";
import type { WorkspaceRecord, WorkspacesPluginOptions } from "../plugins/workspaces-plugin";

export interface WorkspaceSeed {
  name: string;
  cwd: string;
  description?: string;
}

export interface WorkspacePortSync {
  create(seed: WorkspaceSeed): void;
  rename?(id: string, name: string, cwd: string): void;
}

export interface WorkspacePortOptions {
  localInstanceId: string;
  initial?: readonly WorkspaceSeed[];
  /** Persist workspace mutations through the daemon config instead of memory only. */
  store?: ConfigStore;
  /** Mirror mutations into the durable thread workspace table. */
  sync?: WorkspacePortSync;
}

export interface WorkspacePort {
  options: WorkspacesPluginOptions;
  refs(): WorkspaceRef[];
  defaultWorkspace(): WorkspaceSeed;
}

/** Real workspace catalog shared by the workspace, files, and channel ports. */
export function createWorkspacePort(input: WorkspacePortOptions): WorkspacePort {
  const records: WorkspaceRecord[] = (input.initial ?? []).map((workspace) => ({
    id: workspace.name,
    name: workspace.name,
    cwd: workspace.cwd,
    ...(workspace.description ? { description: workspace.description } : {}),
    kind: "registered",
  }));

  let tail: Promise<unknown> = Promise.resolve();
  const serialize = <T>(task: () => Promise<T>): Promise<T> => {
    const next = tail.then(task, task);
    tail = next.then(() => undefined, () => undefined);
    return next;
  };
  const find = (workspaceId: string): WorkspaceRecord | undefined =>
    records.find((record) => record.id === workspaceId || record.name === workspaceId);

  const options: WorkspacesPluginOptions = {
    localInstanceId: input.localInstanceId,
    list: () => records.map((record) => ({ ...record })),
    create: (value) => serialize(async () => {
      if (records.some((record) => record.name === value.name)) {
        throw new Error(`workspace already exists: ${value.name}`);
      }
      await input.store?.upsertWorkspace(value.name, value.cwd);
      const record: WorkspaceRecord = { id: value.name, name: value.name, cwd: value.cwd, kind: "registered" };
      records.push(record);
      input.sync?.create({ name: value.name, cwd: value.cwd });
      return { ...record };
    }),
    remove: (workspaceId) => serialize(async () => {
      const index = records.findIndex((record) => record.id === workspaceId || record.name === workspaceId);
      const record = records[index];
      if (!record) return;
      await input.store?.removeWorkspace(record.name, record.cwd);
      records.splice(index, 1);
    }),
    rename: (workspaceId, name) => serialize(async () => {
      const record = find(workspaceId);
      if (!record) throw new Error(`workspace not found: ${workspaceId}`);
      if (name !== record.name && records.some((entry) => entry !== record && entry.name === name)) {
        throw new Error(`workspace already exists: ${name}`);
      }
      const previous = record.name;
      await input.store?.upsertWorkspace(name, record.cwd, record.description);
      if (previous !== name) await input.store?.removeWorkspace(previous, record.cwd);
      record.name = name;
      record.id ??= previous;
      input.sync?.rename?.(record.id, name, record.cwd);
      return { ...record };
    }),
  };

  const defaultWorkspace = (): WorkspaceSeed => {
    const first = records[0];
    if (!first) return { name: "default", cwd: process.cwd() };
    return { name: first.name, cwd: first.cwd, ...(first.description ? { description: first.description } : {}) };
  };

  return {
    options,
    refs: () => records.map((record) => ({ name: record.name, cwd: record.cwd })),
    defaultWorkspace,
  };
}
