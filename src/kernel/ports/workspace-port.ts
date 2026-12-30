import { RpcError } from "@ganglion/xacpx-relay-protocol";

import type { ConfigStore } from "../../config/config-store";
import {
  isDedicatedWorkspaceTarget,
  normalizeWorkspaceCwd,
  sameWorkspaceCwd,
  validateWorkspaceDirectory,
  type WorkspaceDirectoryStatFn,
  type WorkspaceDirectoryValidator,
  type WorkspacePathPlatform,
} from "../workspace-paths";
import type { WorkspaceRef } from "./workspace-fs";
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
  /** Records under this root are Bot-private even if a caller tries to publish them. */
  dedicatedRoot?: string;
  /** Persist workspace mutations through the daemon config instead of memory only. */
  store?: ConfigStore;
  /** Mirror mutations into the durable thread workspace table. */
  sync?: WorkspacePortSync;
  /** Live private records. They stay resolvable by id but never enter the public catalog. */
  dedicated?: () => readonly WorkspaceRecord[];
  /** Path platform override (tests); defaults to the current machine. */
  platform?: WorkspacePathPlatform;
  /** Test seam for directory existence checks; production defaults to fs.stat. */
  stat?: WorkspaceDirectoryStatFn;
  /** Test seam replacing directory validation entirely; production defaults to fs.stat. */
  validateDirectory?: WorkspaceDirectoryValidator;
}

export interface WorkspacePort {
  options: WorkspacesPluginOptions;
  /** Every workspace the execution machine can resolve, including Bot-private ones. */
  refs(): WorkspaceRef[];
  /** Only workspaces another Session, Group or Bot may select. */
  publicRefs(): WorkspaceRef[];
  resolveRef(workspaceId: string): WorkspaceRef | undefined;
  defaultWorkspace(): WorkspaceSeed;
}

function sameWorkspace(
  left: WorkspaceRecord,
  right: WorkspaceRecord,
  platform: WorkspacePathPlatform,
): boolean {
  return left.id === right.id
    || left.name === right.name
    || sameWorkspaceCwd(left.cwd, right.cwd, platform);
}

/** Real workspace catalog shared by the workspace, files, and channel ports. */
export function createWorkspacePort(input: WorkspacePortOptions): WorkspacePort {
  const platform = input.platform ?? process.platform;
  const registered: WorkspaceRecord[] = (input.initial ?? []).map((workspace) => ({
    id: workspace.name,
    name: workspace.name,
    cwd: workspace.cwd,
    ...(workspace.description ? { description: workspace.description } : {}),
    kind: "registered",
  }));
  const dedicated = (): WorkspaceRecord[] => (input.dedicated?.() ?? []).map((record) => ({
    ...record,
    kind: "dedicated",
  }));
  const isDedicated = (record: WorkspaceRecord): boolean => dedicated().some((entry) => sameWorkspace(record, entry, platform));
  const publicRecords = (): WorkspaceRecord[] => registered.filter((record) => !isDedicated(record));
  const allRecords = (): WorkspaceRecord[] => [...publicRecords(), ...dedicated()];
  const find = (workspaceId: string): WorkspaceRecord | undefined =>
    allRecords().find((record) => record.id === workspaceId || record.name === workspaceId);
  const requirePublic = (workspaceId: string): WorkspaceRecord => {
    const record = find(workspaceId);
    if (!record) throw new Error(`workspace not found: ${workspaceId}`);
    if (record.kind === "dedicated") throw new Error("dedicated-workspace-restricted");
    return record;
  };

  let tail: Promise<unknown> = Promise.resolve();
  const serialize = <T>(task: () => Promise<T>): Promise<T> => {
    const next = tail.then(task, task);
    tail = next.then(() => undefined, () => undefined);
    return next;
  };

  const options: WorkspacesPluginOptions = {
    localInstanceId: input.localInstanceId,
    ...(input.dedicatedRoot ? { dedicatedRoot: input.dedicatedRoot } : {}),
    ...(input.platform ? { platform: input.platform } : {}),
    ...(input.stat ? { stat: input.stat } : {}),
    ...(input.validateDirectory ? { validateDirectory: input.validateDirectory } : {}),
    list: () => publicRecords().map((record) => ({ ...record })),
    listAll: () => allRecords().map((record) => ({ ...record })),
    create: (value) => serialize(async () => {
      const cwd = normalizeWorkspaceCwd(value.cwd, platform);
      if (input.dedicatedRoot && isDedicatedWorkspaceTarget(input.dedicatedRoot, cwd, value.name, platform)) {
        throw new RpcError("dedicated-workspace-restricted", "Bot-private workspaces are allocated by Bot lifecycle only");
      }
      const dedicatedRecords = dedicated();
      const dedicatedHit = dedicatedRecords.find((record) =>
        record.name === value.name || sameWorkspaceCwd(record.cwd, cwd, platform));
      if (dedicatedHit) {
        if (dedicatedHit.name === value.name) {
          throw new RpcError("dedicated-workspace-restricted", `workspace name is reserved by its owning Bot: ${value.name}`);
        }
        throw new RpcError("dedicated-workspace-restricted", `workspace is private to its owning Bot: ${dedicatedHit.id ?? dedicatedHit.name}`);
      }
      const sameDirectory = publicRecords().find((record) => sameWorkspaceCwd(record.cwd, cwd, platform));
      if (sameDirectory) return { ...sameDirectory };
      if (allRecords().some((record) => record.name === value.name)) {
        throw new RpcError("workspace-conflict", `workspace already exists: ${value.name}`);
      }
      await validateWorkspaceDirectory(cwd, {
        ...(input.stat ? { stat: input.stat } : {}),
        ...(input.validateDirectory ? { validateDirectory: input.validateDirectory } : {}),
      });
      await input.store?.upsertWorkspace(value.name, cwd);
      const record: WorkspaceRecord = { id: value.name, name: value.name, cwd, kind: "registered" };
      registered.push(record);
      input.sync?.create({ name: value.name, cwd });
      return { ...record };
    }),
    remove: (workspaceId) => serialize(async () => {
      const record = requirePublic(workspaceId);
      const index = registered.indexOf(record);
      await input.store?.removeWorkspace(record.name, record.cwd);
      if (index >= 0) registered.splice(index, 1);
    }),
    rename: (workspaceId, name) => serialize(async () => {
      const record = requirePublic(workspaceId);
      if (name !== record.name && allRecords().some((entry) => entry !== record && entry.name === name)) {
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
    const first = publicRecords()[0];
    if (!first) return { name: "default", cwd: process.cwd() };
    return { name: first.name, cwd: first.cwd, ...(first.description ? { description: first.description } : {}) };
  };

  return {
    options,
    refs: () => allRecords().map((record) => ({ name: record.name, cwd: record.cwd })),
    publicRefs: () => publicRecords().map((record) => ({ name: record.name, cwd: record.cwd })),
    resolveRef: (workspaceId) => {
      const record = find(workspaceId);
      return record ? { name: record.name, cwd: record.cwd } : undefined;
    },
    defaultWorkspace,
  };
}
