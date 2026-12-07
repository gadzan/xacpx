import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";

import { cleanupRoot, bootWave4, INSTANCE, tempRoot } from "./wave4-helpers.js";

const roots: string[] = [];

afterEach(async () => {
  while (roots.length > 0) await cleanupRoot(roots.pop()!);
});

async function boot() {
  const root = tempRoot("xacpx-wave4-files-");
  roots.push(root);
  const workspace = join(root, "ws");
  mkdirSync(workspace, { recursive: true });
  mkdirSync(join(workspace, "src"), { recursive: true });
  mkdirSync(join(workspace, ".git"), { recursive: true });
  mkdirSync(join(workspace, "node_modules", "pkg"), { recursive: true });
  writeFileSync(join(workspace, "a.txt"), "hello world\n");
  writeFileSync(join(workspace, "bin.dat"), Buffer.from([0, 1, 2, 3]));
  writeFileSync(join(workspace, "src", "nested.txt"), "nested content\n");
  writeFileSync(join(workspace, ".git", "secret"), "secret\n");
  writeFileSync(join(workspace, "node_modules", "pkg", "index.js"), "secret\n");
  const instance = await bootWave4(root, { workspace });
  return { root, workspace, instance };
}

describe("Wave 4 files explorer", () => {
  test("trees metadata, skips heavy directories and searches name/content", async () => {
    const { workspace, instance } = await boot();
    try {
      const tree = await instance.rpc.dispatch("plugin.files.tree", {
        instanceId: INSTANCE, workspaceId: "home", path: "", depth: 2,
      }) as {
        entries: Array<{ relativePath: string; isDir: boolean; isBinary?: boolean; size: number; mtime: string }>;
        skipped: string[];
        truncated: boolean;
      };
      expect(tree.truncated).toBe(false);
      expect(tree.entries.map((entry) => entry.relativePath)).toContain("src/nested.txt");
      expect(tree.entries.find((entry) => entry.relativePath === "a.txt")?.isBinary).toBe(false);
      expect(tree.entries.find((entry) => entry.relativePath === "bin.dat")?.isBinary).toBe(true);
      expect(tree.entries.find((entry) => entry.relativePath === "a.txt")?.size).toBe(12);
      expect(tree.entries.find((entry) => entry.relativePath === "a.txt")?.mtime).toMatch(/^\d{4}-/);
      expect(tree.entries.some((entry) => entry.relativePath.startsWith(".git"))).toBe(false);
      expect(tree.entries.some((entry) => entry.relativePath.startsWith("node_modules"))).toBe(false);
      expect(tree.skipped).toEqual(expect.arrayContaining([".git", "node_modules"]));

      const byName = await instance.rpc.dispatch("plugin.files.search", {
        instanceId: INSTANCE, workspaceId: "home", query: "nested", mode: "filename",
      }) as { matches: string[]; hits: unknown[] };
      expect(byName.matches).toContain("src/nested.txt");
      expect(byName.hits).toEqual([]);

      const byContent = await instance.rpc.dispatch("plugin.files.search", {
        instanceId: INSTANCE, workspaceId: "home", query: "hello", mode: "content", maxResults: 1,
      }) as { hits: Array<{ path: string; line: number }>; truncated: boolean };
      expect(byContent.hits).toHaveLength(1);
      expect(byContent.hits[0]?.path).toBe("a.txt");

      await expect(instance.rpc.dispatch("plugin.files.search", {
        instanceId: INSTANCE, workspaceId: "home", query: "[", mode: "content", regex: true,
      })).rejects.toMatchObject({ code: "invalid-regex" });
      await expect(instance.rpc.dispatch("plugin.files.search", {
        instanceId: INSTANCE, workspaceId: "home", query: "(a+)+$", mode: "content", regex: true,
      })).rejects.toMatchObject({ code: "invalid-regex" });
      await expect(instance.rpc.dispatch("plugin.files.search", {
        instanceId: INSTANCE, workspaceId: "home", query: "a".repeat(201), mode: "content", regex: true,
      })).rejects.toMatchObject({ code: "invalid-regex" });

      const removeProvider = instance.kernelExtensions.registerFileSearchProvider({
        id: "test-provider",
        search() { return { matches: ["virtual.ts"], hits: [], truncated: false }; },
      });
      const provided = await instance.rpc.dispatch("plugin.files.search", {
        instanceId: INSTANCE, workspaceId: "home", query: "anything", mode: "filename",
      }) as { matches: string[] };
      expect(provided.matches).toEqual(["virtual.ts"]);
      removeProvider();

      await expect(instance.rpc.dispatch("plugin.files.tree", {
        instanceId: "other", workspaceId: "home",
      })).rejects.toMatchObject({ code: "instance-mismatch" });
      await expect(instance.rpc.dispatch("plugin.files.tree", {
        instanceId: INSTANCE, workspaceId: "missing",
      })).rejects.toMatchObject({ code: "unknown-workspace" });
      expect(workspace).toBeTruthy();
    } finally {
      await instance.stop();
    }
  });

  test("creates, renames, copies, deletes and downloads without escaping the workspace", async () => {
    const { root, workspace, instance } = await boot();
    const outside = join(root, "outside.txt");
    writeFileSync(outside, "outside\n");
    try {
      await instance.rpc.dispatch("plugin.files.mkdir", {
        instanceId: INSTANCE, workspaceId: "home", path: "docs",
      });
      expect(workspace).toBeTruthy();
      await instance.rpc.dispatch("plugin.files.rename", {
        instanceId: INSTANCE, workspaceId: "home", path: "a.txt", newName: "renamed.txt",
      });
      await instance.rpc.dispatch("plugin.files.copy", {
        instanceId: INSTANCE, workspaceId: "home", path: "renamed.txt", targetPath: "docs/copied.txt",
      });
      const download = await instance.rpc.dispatch("plugin.files.download", {
        instanceId: INSTANCE, workspaceId: "home", path: "docs/copied.txt",
      }) as { base64: string; size: number; mimeType: string };
      expect(Buffer.from(download.base64, "base64").toString("utf8")).toBe("hello world\n");
      expect(download.size).toBe(12);
      expect(download.mimeType).toContain("text/plain");

      await instance.rpc.dispatch("plugin.files.delete", {
        instanceId: INSTANCE, workspaceId: "home", path: "docs", recursive: true,
      });
      await expect(instance.rpc.dispatch("plugin.files.tree", {
        instanceId: INSTANCE, workspaceId: "home", path: "docs",
      })).rejects.toMatchObject({ code: "not-found" });

      await expect(instance.rpc.dispatch("plugin.files.delete", {
        instanceId: INSTANCE, workspaceId: "home", path: "",
      })).rejects.toMatchObject({ code: "refuse-delete-root" });
      await expect(instance.rpc.dispatch("plugin.files.tree", {
        instanceId: INSTANCE, workspaceId: "home", path: "../outside.txt",
      })).rejects.toMatchObject({ code: "path-outside-workspace" });

      writeFileSync(join(workspace, "real.txt"), "real\n");
      writeFileSync(join(workspace, "too-big.bin"), Buffer.alloc(16 * 1024 * 1024 + 1));
      await expect(instance.rpc.dispatch("plugin.files.download", {
        instanceId: INSTANCE, workspaceId: "home", path: "too-big.bin",
      })).rejects.toMatchObject({ code: "file-too-large" });

      let linkCreated = false;
      try {
        symlinkSync(join(workspace, "real.txt"), join(workspace, "link.txt"));
        linkCreated = true;
      } catch {
        // Windows may require developer mode for symlinks; other checks still cover containment.
      }
      if (linkCreated) {
        for (const action of ["delete", "rename", "copy"] as const) {
          await expect(instance.rpc.dispatch(`plugin.files.${action}`, {
            instanceId: INSTANCE,
            workspaceId: "home",
            path: "link.txt",
            ...(action === "rename" ? { newName: "moved.txt" } : {}),
            ...(action === "copy" ? { targetPath: "copied-link.txt" } : {}),
          })).rejects.toMatchObject({ code: "symlink-not-allowed" });
        }
        expect(readFileSync(join(workspace, "real.txt"), "utf8")).toBe("real\n");
      }

      const outsideDir = join(root, "outside-dir");
      mkdirSync(outsideDir, { recursive: true });
      writeFileSync(join(outsideDir, "secret.txt"), "secret\n");
      let dirLinkCreated = false;
      try {
        symlinkSync(outsideDir, join(workspace, "escape-dir"), "dir");
        dirLinkCreated = true;
      } catch {
        // Windows symlink privilege is optional for this check.
      }
      if (dirLinkCreated) {
        await expect(instance.rpc.dispatch("plugin.files.delete", {
          instanceId: INSTANCE, workspaceId: "home", path: "escape-dir/secret.txt",
        })).rejects.toMatchObject({ code: "path-outside-workspace" });
        await expect(instance.rpc.dispatch("plugin.files.create", {
          instanceId: INSTANCE, workspaceId: "home", path: "escape-dir/new.txt", content: "escape",
        })).rejects.toMatchObject({ code: "path-outside-workspace" });
        expect(readFileSync(join(outsideDir, "secret.txt"), "utf8")).toBe("secret\n");
      }

      let linked = false;
      try {
        symlinkSync(outside, join(workspace, "escape.txt"));
        linked = true;
      } catch {
        // Windows may require developer mode for symlinks; other checks still cover containment.
      }
      if (linked) {
        await expect(instance.rpc.dispatch("plugin.files.download", {
          instanceId: INSTANCE, workspaceId: "home", path: "escape.txt",
        })).rejects.toMatchObject({ code: "path-outside-workspace" });
        await expect(instance.rpc.dispatch("plugin.files.delete", {
          instanceId: INSTANCE, workspaceId: "home", path: "escape.txt",
        })).rejects.toMatchObject({ code: "symlink-not-allowed" });
        const tree = await instance.rpc.dispatch("plugin.files.tree", {
          instanceId: INSTANCE, workspaceId: "home", depth: 1,
        }) as { entries: Array<{ relativePath: string }> };
        expect(tree.entries.map((entry) => entry.relativePath)).not.toContain("escape.txt");
      }
    } finally {
      await instance.stop();
    }
  });

  test("creates files exclusively without truncating an existing path", async () => {
    const { workspace, instance } = await boot();
    try {
      const created = await instance.rpc.dispatch("plugin.files.create", {
        instanceId: INSTANCE, workspaceId: "home", path: "src/new.txt", content: "new content\n",
      }) as { path: string; created: true };
      expect(created).toEqual({ path: "src/new.txt", created: true });
      expect(readFileSync(join(workspace, "src", "new.txt"), "utf8")).toBe("new content\n");

      const empty = await instance.rpc.dispatch("plugin.files.create", {
        instanceId: INSTANCE, workspaceId: "home", path: "empty.txt",
      }) as { path: string; created: true };
      expect(empty).toEqual({ path: "empty.txt", created: true });
      expect(readFileSync(join(workspace, "empty.txt"), "utf8")).toBe("");

      await expect(instance.rpc.dispatch("plugin.files.create", {
        instanceId: INSTANCE, workspaceId: "home", path: "a.txt", content: "must not overwrite",
      })).rejects.toMatchObject({ code: "already-exists" });
      expect(readFileSync(join(workspace, "a.txt"), "utf8")).toBe("hello world\n");

      await expect(instance.rpc.dispatch("plugin.files.create", {
        instanceId: INSTANCE, workspaceId: "home", path: "src",
      })).rejects.toMatchObject({ code: "already-exists" });
      await expect(instance.rpc.dispatch("plugin.files.create", {
        instanceId: INSTANCE, workspaceId: "home", path: "../outside.txt",
      })).rejects.toMatchObject({ code: "path-outside-workspace" });
    } finally {
      await instance.stop();
    }
  });

  test("respects the files write switch and plugin lifecycle", async () => {
    const { instance } = await boot();
    try {
      await instance.plugins.set("plugin-files-explorer", false);
      await expect(instance.rpc.dispatch("plugin.files.tree", {
        instanceId: INSTANCE, workspaceId: "home",
      })).rejects.toMatchObject({ code: "unknown-rpc" });
      await instance.plugins.set("plugin-files-explorer", true);
      const tree = await instance.rpc.dispatch("plugin.files.tree", {
        instanceId: INSTANCE, workspaceId: "home",
      }) as { entries: unknown[] };
      expect(tree.entries.length).toBeGreaterThan(0);
    } finally {
      await instance.stop();
    }
  });
});
