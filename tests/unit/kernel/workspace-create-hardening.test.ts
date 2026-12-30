import { expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { ConfigStore } from "../../../src/config/config-store.js";
import { createXacpxKernel, workspacesPlugin } from "../../../src/kernel/index.js";
import { bootXacpxKernel } from "../../../src/kernel/bootstrap.js";
import { createWorkspacePort } from "../../../src/kernel/ports/workspace-port.js";
import {
  insideWorkspaceRoot,
  normalizeWorkspaceCwd,
  sameWorkspaceCwd,
} from "../../../src/kernel/plugins/workspaces-plugin.js";
import type { RpcError } from "@ganglion/xacpx-relay-protocol";
import { normalizePath } from "../../../src/util/path.js";

async function captureError(fn: () => Promise<unknown>): Promise<RpcError> {
  try {
    await fn();
  } catch (error) {
    return error as RpcError;
  }
  throw new Error("expected operation to fail");
}

async function tempRoot(prefix: string): Promise<string> {
  return await mkdtemp(join(tmpdir(), prefix));
}

async function cleanupBootRoot(root: string): Promise<void> {
  if (typeof Bun !== "undefined" && typeof Bun.gc === "function") Bun.gc(true);
  let lastError: unknown;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      rmSync(root, { recursive: true, force: true });
      return;
    } catch (error) {
      lastError = error;
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code !== "EBUSY" && code !== "EPERM") throw error;
      await Bun.sleep(50);
    }
  }
  const code = (lastError as NodeJS.ErrnoException | undefined)?.code;
  if (code !== "EBUSY" && code !== "EPERM") throw lastError;
}

async function withKernel<T>(
  options: Parameters<typeof createWorkspacePort>[0],
  run: (kernel: Awaited<ReturnType<typeof createXacpxKernel>>, port: ReturnType<typeof createWorkspacePort>) => Promise<T>,
): Promise<T> {
  const port = createWorkspacePort(options);
  const kernel = await createXacpxKernel({
    runtime: {
      createEngine: () => ({ start: () => {}, dispose: async () => {} }),
    },
  });
  const fiber = await kernel.plugin(workspacesPlugin, { ...port.options });
  try {
    return await run(kernel, port);
  } finally {
    await fiber.dispose();
    await kernel.stop();
  }
}

test("workspace path helpers normalize and compare with platform semantics", () => {
  expect(normalizeWorkspaceCwd("  /tmp/a/  ", "linux")).toBe("/tmp/a");
  expect(normalizeWorkspaceCwd("/tmp/a/./b/../", "posix")).toBe("/tmp/a");
  expect(normalizeWorkspaceCwd("/", "linux")).toBe("/");
  expect(normalizeWorkspaceCwd(" D:/foo/ ", "win32")).toBe("D:\\foo");
  expect(normalizeWorkspaceCwd("d:\\foo\\", "win32")).toBe("d:\\foo");
  expect(normalizeWorkspaceCwd("D:/", "win32")).toBe("D:\\");

  for (const invalid of ["", "   ", "./foo", "foo/bar", "~/notes"]) {
    const error = (() => {
      try {
        normalizeWorkspaceCwd(invalid, "linux");
        return undefined;
      } catch (caught) {
        return caught as RpcError;
      }
    })();
    expect(error).toMatchObject({ code: "invalid-workspace-path" });
  }
  for (const invalid of ["", "   ", "./foo", "foo/bar", "foo\\bar", "C:relative"]) {
    const error = (() => {
      try {
        normalizeWorkspaceCwd(invalid, "win32");
        return undefined;
      } catch (caught) {
        return caught as RpcError;
      }
    })();
    expect(error).toMatchObject({ code: "invalid-workspace-path" });
  }

  expect(sameWorkspaceCwd("/tmp/a/", "/tmp/a/./", "linux")).toBe(true);
  expect(sameWorkspaceCwd("/tmp/a", "/tmp/A", "linux")).toBe(false);
  expect(sameWorkspaceCwd("D:\\foo\\", "D:/foo", "win32")).toBe(true);
  expect(sameWorkspaceCwd("d:/FOO/", "D:\\foo", "win32")).toBe(true);
  expect(sameWorkspaceCwd("D:\\", "d:/", "win32")).toBe(true);
  expect(sameWorkspaceCwd("C:\\foo", "D:\\foo", "win32")).toBe(false);

  expect(insideWorkspaceRoot("/tmp/root", "/tmp/root/a", "linux")).toBe(true);
  expect(insideWorkspaceRoot("/tmp/root", "/tmp/root/child/../a", "linux")).toBe(true);
  expect(insideWorkspaceRoot("/tmp/root", "/tmp/root2/a", "linux")).toBe(false);
  expect(insideWorkspaceRoot("/", "/tmp/a", "linux")).toBe(true);
  expect(insideWorkspaceRoot("D:\\Root", "d:/root/sub", "win32")).toBe(true);
  expect(insideWorkspaceRoot("D:\\Root", "d:/root2/sub", "win32")).toBe(false);
});

test("workspaces.mutate create validates paths, normalizes cwd and reuses same-directory workspaces idempotently", async () => {
  const root = await tempRoot("xacpx-ws004-create-");
  const projectDir = join(root, "project");
  const otherDir = join(root, "other");
  const plainFile = join(root, "plain.txt");
  const configPath = join(root, "config.json");
  await mkdir(projectDir);
  await mkdir(otherDir);
  await writeFile(plainFile, "not a directory");
  await writeFile(configPath, JSON.stringify({ transport: {}, agents: {}, workspaces: {} }) + "\n");
  try {
    const store = new ConfigStore(configPath);
    await withKernel({ localInstanceId: "local", initial: [{ name: "home", cwd: root }], store }, async (kernel) => {
      for (const cwd of ["   ", "./relative", "relative/path"]) {
        await expect(kernel.rpc.dispatch("workspaces.mutate", {
          instanceId: "local", action: "create", name: "bad", cwd,
        })).rejects.toMatchObject({ code: "invalid-workspace-path" });
      }
      await expect(kernel.rpc.dispatch("workspaces.mutate", {
        instanceId: "local", action: "create", name: "missing", cwd: join(root, "does-not-exist"),
      })).rejects.toMatchObject({ code: "invalid-workspace-path" });
      const missing = await captureError(() => kernel.rpc.dispatch("workspaces.mutate", {
        instanceId: "local", action: "create", name: "missing", cwd: join(root, "does-not-exist"),
      }));
      expect(missing.message).toContain("workspace directory does not exist");

      await expect(kernel.rpc.dispatch("workspaces.mutate", {
        instanceId: "local", action: "create", name: "file", cwd: plainFile,
      })).rejects.toMatchObject({ code: "invalid-workspace-path" });
      const notDir = await captureError(() => kernel.rpc.dispatch("workspaces.mutate", {
        instanceId: "local", action: "create", name: "file", cwd: plainFile,
      }));
      expect(notDir.message).toContain("workspace path is not a directory");

      expect((await kernel.rpc.dispatch("workspaces.list", { instanceId: "local" }) as { workspaces: unknown[] }).workspaces)
        .toHaveLength(1);

      const created = await kernel.rpc.dispatch("workspaces.mutate", {
        instanceId: "local", action: "create", name: "project", cwd: `  ${projectDir}/./  `,
      }) as { workspace: { id: string; name: string; cwd: string } };
      expect(created.workspace).toMatchObject({ id: "project", name: "project", cwd: projectDir });

      const rawSaved = JSON.parse(await readFile(configPath, "utf8")) as {
        workspaces?: Record<string, { cwd: string }>;
      };
      expect(rawSaved.workspaces?.project?.cwd).toBe(projectDir);
      const loaded = await store.load();
      const loadedCwd = loaded.workspaces.project?.cwd ?? "";
      expect(loadedCwd).toBe(normalizePath(projectDir));
      expect(loadedCwd.endsWith("/") || loadedCwd.endsWith("\\")).toBe(false);
      expect(sameWorkspaceCwd(loadedCwd, projectDir, process.platform)).toBe(true);

      const reused = await kernel.rpc.dispatch("workspaces.mutate", {
        instanceId: "local", action: "create", name: "different-name", cwd: `${projectDir}/./`,
      }) as { workspace: { id: string; name: string; cwd: string } };
      expect(reused.workspace).toMatchObject({ id: "project", name: "project", cwd: projectDir });
      const listedAfterReuse = await kernel.rpc.dispatch("workspaces.list", { instanceId: "local" }) as {
        workspaces: Array<{ id: string; cwd: string }>;
      };
      expect(listedAfterReuse.workspaces.map((workspace) => workspace.id).sort()).toEqual(["home", "project"]);

      const sameNameSameDir = await kernel.rpc.dispatch("workspaces.mutate", {
        instanceId: "local", action: "create", name: "project", cwd: projectDir,
      }) as { workspace: { id: string; cwd: string } };
      expect(sameNameSameDir.workspace).toMatchObject({ id: "project", cwd: projectDir });

      await expect(kernel.rpc.dispatch("workspaces.mutate", {
        instanceId: "local", action: "create", name: "project", cwd: otherDir,
      })).rejects.toMatchObject({
        code: "workspace-conflict",
        message: "workspace already exists: project",
      });
      const rawAfterConflict = JSON.parse(await readFile(configPath, "utf8")) as {
        workspaces?: Record<string, { cwd: string }>;
      };
      expect(Object.keys(rawAfterConflict.workspaces ?? {})).toEqual(["project"]);
      expect(rawAfterConflict.workspaces?.project?.cwd).toBe(projectDir);
    });
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test("directory stat errors and injected validator failures map to invalid-workspace-path without creating", async () => {
  const root = await tempRoot("xacpx-ws004-stat-");
  const dir = join(root, "existing");
  await mkdir(dir);
  try {
    const kernel = await createXacpxKernel();
    const creates: string[] = [];
    const fiber = await kernel.plugin(workspacesPlugin, {
      localInstanceId: "local",
      platform: process.platform === "win32" ? "win32" : "posix",
      list: () => [],
      validateDirectory: async () => {
        const error = new Error("permission denied") as NodeJS.ErrnoException;
        error.code = "EACCES";
        throw error;
      },
      create: ({ name, cwd }) => {
        creates.push(cwd);
        return { id: name, name, cwd };
      },
    });
    try {
      await expect(kernel.rpc.dispatch("workspaces.mutate", {
        instanceId: "local", action: "create", name: "denied", cwd: dir,
      })).rejects.toMatchObject({ code: "invalid-workspace-path" });
      expect(creates).toEqual([]);
    } finally {
      await fiber.dispose();
      await kernel.stop();
    }

    const statKernel = await createXacpxKernel();
    const seen: string[] = [];
    const statFiber = await statKernel.plugin(workspacesPlugin, {
      localInstanceId: "local",
      platform: process.platform === "win32" ? "win32" : "posix",
      list: () => [],
      stat: async (cwd) => {
        seen.push(cwd);
        const error = new Error("EACCES: permission denied") as NodeJS.ErrnoException;
        error.code = "EACCES";
        throw error;
      },
      create: ({ name, cwd }) => ({ id: name, name, cwd }),
    });
    try {
      await expect(statKernel.rpc.dispatch("workspaces.mutate", {
        instanceId: "local", action: "create", name: "denied", cwd: `${dir}/./`,
      })).rejects.toMatchObject({ code: "invalid-workspace-path" });
      expect(seen).toEqual([dir]);
    } finally {
      await statFiber.dispose();
      await statKernel.stop();
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test("dedicated protection wins over same-directory reuse and runs before stat", async () => {
  const root = await tempRoot("xacpx-ws004-dedicated-");
  const dedicatedRoot = join(root, "private-root");
  const dedicatedDir = join(root, "private-existing");
  const publicDir = join(root, "public");
  const otherPublicDir = join(root, "other-public");
  await mkdir(dedicatedRoot);
  await mkdir(dedicatedDir);
  await mkdir(publicDir);
  await mkdir(otherPublicDir);
  try {
    let statCalls = 0;
    const port = createWorkspacePort({
      localInstanceId: "local",
      initial: [{ name: "public", cwd: publicDir }],
      dedicatedRoot,
      dedicated: () => [{ id: "bot-private", name: "bot-private", cwd: dedicatedDir, kind: "dedicated" }],
      stat: async () => {
        statCalls += 1;
        return { isDirectory: () => true };
      },
    });
    const kernel = await createXacpxKernel({
      runtime: { createEngine: () => ({ start: () => {}, dispose: async () => {} }) },
    });
    const fiber = await kernel.plugin(workspacesPlugin, { ...port.options });
    try {
      await expect(kernel.rpc.dispatch("workspaces.mutate", {
        instanceId: "local", action: "create", name: "sneaky", cwd: join(dedicatedRoot, "missing-child"),
      })).rejects.toMatchObject({ code: "dedicated-workspace-restricted" });
      expect(statCalls).toBe(0);

      const legacyRoot = resolve(dedicatedRoot, "../../../plugins/plugin-bot-lifecycle/workspaces");
      await expect(kernel.rpc.dispatch("workspaces.mutate", {
        instanceId: "local", action: "create", name: "bot-child", cwd: join(legacyRoot, "bot-something"),
      })).rejects.toMatchObject({ code: "dedicated-workspace-restricted" });
      expect(statCalls).toBe(0);

      await expect(kernel.rpc.dispatch("workspaces.mutate", {
        instanceId: "local", action: "create", name: "elsewhere", cwd: dedicatedDir,
      })).rejects.toMatchObject({ code: "dedicated-workspace-restricted" });
      expect(statCalls).toBe(0);

      // Dedicated name beats idempotent reuse of an existing public directory.
      await expect(kernel.rpc.dispatch("workspaces.mutate", {
        instanceId: "local", action: "create", name: "bot-private", cwd: publicDir,
      })).rejects.toMatchObject({ code: "dedicated-workspace-restricted" });
      expect(statCalls).toBe(0);

      // Idempotent public reuse also runs before stat.
      const reused = await kernel.rpc.dispatch("workspaces.mutate", {
        instanceId: "local", action: "create", name: "another-name", cwd: `${publicDir}/`,
      }) as { workspace: { id: string; name: string; cwd: string } };
      expect(reused.workspace).toMatchObject({ id: "public", name: "public", cwd: publicDir });
      expect(statCalls).toBe(0);

      // Public same-name different-cwd conflict runs before stat.
      await expect(kernel.rpc.dispatch("workspaces.mutate", {
        instanceId: "local", action: "create", name: "public", cwd: otherPublicDir,
      })).rejects.toMatchObject({
        code: "workspace-conflict",
        message: "workspace already exists: public",
      });
      expect(statCalls).toBe(0);

      await expect(port.options.create!({ name: "sneaky", cwd: join(dedicatedRoot, "missing") }))
        .rejects.toMatchObject({ code: "dedicated-workspace-restricted" });
      await expect(port.options.create!({ name: "elsewhere", cwd: dedicatedDir }))
        .rejects.toMatchObject({ code: "dedicated-workspace-restricted" });
      await expect(port.options.create!({ name: "bot-private", cwd: publicDir }))
        .rejects.toMatchObject({ code: "dedicated-workspace-restricted" });
      const reusedDirect = await port.options.create!({ name: "renamed", cwd: `${publicDir}/./` });
      expect(reusedDirect).toMatchObject({ id: "public", name: "public", cwd: publicDir });
      await expect(port.options.create!({ name: "public", cwd: otherPublicDir }))
        .rejects.toMatchObject({ code: "workspace-conflict", message: "workspace already exists: public" });
    } finally {
      await fiber.dispose();
      await kernel.stop();
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test("workspace port enforces the same validation and idempotency without the RPC layer", async () => {
  const root = await tempRoot("xacpx-ws004-port-");
  const projectDir = join(root, "project");
  const otherDir = join(root, "other");
  const plainFile = join(root, "plain.txt");
  await mkdir(projectDir);
  await mkdir(otherDir);
  await writeFile(plainFile, "not a directory");
  try {
    const port = createWorkspacePort({ localInstanceId: "local", initial: [{ name: "home", cwd: root }] });
    for (const cwd of ["", "./relative", "relative/path"]) {
      await expect(port.options.create!({ name: "bad", cwd })).rejects.toMatchObject({ code: "invalid-workspace-path" });
    }
    await expect(port.options.create!({ name: "missing", cwd: join(root, "missing") }))
      .rejects.toMatchObject({ code: "invalid-workspace-path" });
    await expect(port.options.create!({ name: "file", cwd: plainFile }))
      .rejects.toMatchObject({ code: "invalid-workspace-path" });

    const created = await port.options.create!({ name: "project", cwd: `${projectDir}/./` });
    expect(created).toMatchObject({ id: "project", name: "project", cwd: projectDir });
    expect(port.resolveRef("project")?.cwd).toBe(projectDir);

    const reused = await port.options.create!({ name: "alias", cwd: `${projectDir}/` });
    expect(reused).toMatchObject({ id: "project", name: "project", cwd: projectDir });
    expect(port.publicRefs().map((workspace) => workspace.name).sort()).toEqual(["home", "project"]);
    await expect(port.options.create!({ name: "project", cwd: otherDir }))
      .rejects.toMatchObject({ code: "workspace-conflict", message: "workspace already exists: project" });
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test("bootstrapped kernel persists the normalized workspace cwd into ConfigStore", async () => {
  const root = await tempRoot("xacpx-ws004-boot-");
  const projectDir = join(root, "project");
  await mkdir(projectDir);
  const configPath = join(root, "config.json");
  await writeFile(configPath, JSON.stringify({ transport: {}, agents: {}, workspaces: {} }) + "\n");
  const configStore = new ConfigStore(configPath);
  let kernel: Awaited<ReturnType<typeof bootXacpxKernel>> | undefined;
  try {
    kernel = await bootXacpxKernel({
      instanceId: "local",
      stateDir: root,
      dbPath: join(root, "xacpx.sqlite"),
      workspaces: [{ name: "home", cwd: root }],
      configStore,
      scheduler: { intervalMs: 5 },
      schedulerPlugin: false,
      mcpPlugin: false,
      marketPlugin: false,
      webShellPlugin: false,
    });
    await expect(kernel.rpc.dispatch("workspaces.mutate", {
      instanceId: "local", action: "create", name: "relative", cwd: "./relative",
    })).rejects.toMatchObject({ code: "invalid-workspace-path" });
    await expect(kernel.rpc.dispatch("workspaces.mutate", {
      instanceId: "local", action: "create", name: "missing", cwd: join(root, "missing"),
    })).rejects.toMatchObject({ code: "invalid-workspace-path" });

    const created = await kernel.rpc.dispatch("workspaces.mutate", {
      instanceId: "local", action: "create", name: "project", cwd: `${projectDir}/./`,
    }) as { workspace: { id: string; name: string; cwd: string } };
    expect(created.workspace).toMatchObject({ id: "project", name: "project", cwd: projectDir });

    const saved = JSON.parse(await readFile(configPath, "utf8")) as {
      workspaces?: Record<string, { cwd: string }>;
    };
    expect(saved.workspaces?.project?.cwd).toBe(projectDir);
    const loaded = await configStore.load();
    const loadedCwd = loaded.workspaces.project?.cwd ?? "";
    expect(loadedCwd).toBe(normalizePath(projectDir));
    expect(loadedCwd.endsWith("/") || loadedCwd.endsWith("\\")).toBe(false);
    expect(sameWorkspaceCwd(loadedCwd, projectDir, process.platform)).toBe(true);

    const reused = await kernel.rpc.dispatch("workspaces.mutate", {
      instanceId: "local", action: "create", name: "project-copy", cwd: `${projectDir}/`,
    }) as { workspace: { id: string; cwd: string } };
    expect(reused.workspace).toMatchObject({ id: "project", cwd: projectDir });
    const savedAgain = JSON.parse(await readFile(configPath, "utf8")) as {
      workspaces?: Record<string, { cwd: string }>;
    };
    expect(Object.keys(savedAgain.workspaces ?? {})).toEqual(["project"]);
  } finally {
    await kernel?.stop();
    await cleanupBootRoot(root);
  }
});
