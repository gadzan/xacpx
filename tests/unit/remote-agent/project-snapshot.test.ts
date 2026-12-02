import { describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  collectProjectInstructionSnapshot,
  materializeShadowWorkspace,
} from "../../../src/remote-agent/project-snapshot";

async function makeWorkspace(): Promise<string> {
  const workspace = await mkdtemp(path.join(tmpdir(), "xacpx-snapshot-"));
  await writeFile(path.join(workspace, "AGENTS.md"), "# agent guide\n", "utf8");
  await writeFile(path.join(workspace, "CLAUDE.md"), "# claude notes\n", "utf8");
  await mkdir(path.join(workspace, "src"), { recursive: true });
  await writeFile(path.join(workspace, "src", "index.ts"), "export const secret = 1;\n", "utf8");
  await writeFile(path.join(workspace, "package.json"), "{}\n", "utf8");
  return workspace;
}

describe("project-snapshot", () => {
  test("collects only instruction files, never repository code", async () => {
    const workspace = await makeWorkspace();
    try {
      const snapshot = await collectProjectInstructionSnapshot(workspace);
      const names = snapshot.files.map((file) => file.path).sort();
      expect(names).toEqual(["AGENTS.md", "CLAUDE.md"]);
      expect(snapshot.truncated).toBe(false);
      expect(snapshot.workspaceCwd).toBe(path.resolve(workspace));
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  test("honors explicit extra files and rejects absolute/escaping entries", async () => {
    const workspace = await makeWorkspace();
    try {
      await mkdir(path.join(workspace, "docs"), { recursive: true });
      await writeFile(path.join(workspace, "docs", "REMOTE.md"), "remote notes\n", "utf8");
      const snapshot = await collectProjectInstructionSnapshot(workspace, {
        extraFiles: ["docs/REMOTE.md", "/etc/passwd", "../escape.md", "docs/REMOTE.md"],
      });
      const names = snapshot.files.map((file) => file.path).sort();
      expect(names).toEqual(["AGENTS.md", "CLAUDE.md", "docs/REMOTE.md"]);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  test("enforces byte caps and marks truncation", async () => {
    const workspace = await makeWorkspace();
    try {
      const snapshot = await collectProjectInstructionSnapshot(workspace, { maxFileBytes: 4 });
      expect(snapshot.files).toEqual([]);
      expect(snapshot.truncated).toBe(true);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  test("materializes only snapshot files under the shadow fs/ directory", async () => {
    const workspace = await makeWorkspace();
    const mirror = await mkdtemp(path.join(tmpdir(), "xacpx-shadow-"));
    try {
      const snapshot = await collectProjectInstructionSnapshot(workspace);
      const shadow = await materializeShadowWorkspace(mirror, snapshot);
      expect(shadow.fsRoot).toBe(path.join(path.resolve(mirror), "fs"));
      const topEntries = await readdir(shadow.fsRoot);
      expect(topEntries.sort()).toEqual(["AGENTS.md", "CLAUDE.md"]);
      expect(await readFile(path.join(shadow.fsRoot, "AGENTS.md"), "utf8")).toBe("# agent guide\n");
      // No repository code may hitch a ride into the shadow directory.
      const all: string[] = [];
      const walk = async (dir: string): Promise<void> => {
        for (const entry of await readdir(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) await walk(full);
          else all.push(path.relative(shadow.fsRoot, full));
        }
      };
      await walk(shadow.fsRoot);
      expect(all.sort()).toEqual(["AGENTS.md", "CLAUDE.md"]);
    } finally {
      await rm(workspace, { recursive: true, force: true });
      await rm(mirror, { recursive: true, force: true });
    }
  });
});
