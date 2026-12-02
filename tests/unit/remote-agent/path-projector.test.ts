import { describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { WorkspacePathProjector } from "../../../src/remote-agent/path-projector";

async function makeRoots(): Promise<{ workspace: string; mirror: string; projector: WorkspacePathProjector }> {
  const base = await mkdtemp(path.join(tmpdir(), "xacpx-projector-"));
  const workspace = path.join(base, "workspaceA");
  const mirror = path.join(base, "mirrorB");
  await mkdir(path.join(workspace, "sub"), { recursive: true });
  await mkdir(path.join(mirror, "fs"), { recursive: true });
  await writeFile(path.join(workspace, "hello.txt"), "hi", "utf8");
  const projector = new WorkspacePathProjector(workspace, mirror);
  return { workspace, mirror, projector };
}

export async function expectRejects(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
  expect.unreachable("expected promise to reject");
}

describe("WorkspacePathProjector", () => {
  test("resolves workspace-relative paths inside the root", async () => {
    const { workspace, projector } = await makeRoots();
    try {
      const resolved = await projector.resolveAgentPath("sub/../hello.txt");
      expect(resolved).toBe(path.join(workspace, "hello.txt"));
    } finally {
      await rm(path.dirname(workspace), { recursive: true, force: true });
    }
  });

  test("maps mirror-absolute paths back to the workspace", async () => {
    const { workspace, projector } = await makeRoots();
    try {
      const resolved = await projector.resolveAgentPath(path.join(projector.fsRoot, "hello.txt"));
      expect(resolved).toBe(path.join(workspace, "hello.txt"));
    } finally {
      await rm(path.dirname(workspace), { recursive: true, force: true });
    }
  });

  test("rejects parent traversal, absolute A paths, and foreign absolutes", async () => {
    const { workspace, projector } = await makeRoots();
    try {
      const evil1 = await expectRejects(projector.resolveAgentPath("../outside.txt"));
      expect(evil1.message).toMatch(/escapes remote workspace/);
      const evil2 = await expectRejects(projector.resolveAgentPath(workspace));
      expect(evil2.message).toMatch(/escapes remote workspace/);
      const foreign = process.platform === "win32" ? "C:\\Windows\\System32\\x.txt" : "/etc/passwd";
      const evil3 = await expectRejects(projector.resolveAgentPath(foreign));
      expect(evil3.message).toMatch(/escapes remote workspace/);
    } finally {
      await rm(path.dirname(workspace), { recursive: true, force: true });
    }
  });

  test("rejects symlink escapes after realpath resolution", async () => {
    const base = await mkdtemp(path.join(tmpdir(), "xacpx-projector-link-"));
    const workspace = path.join(base, "workspaceA");
    const outside = path.join(base, "outside");
    await mkdir(workspace, { recursive: true });
    await mkdir(outside, { recursive: true });
    await writeFile(path.join(outside, "secret.txt"), "top-secret", "utf8");
    const projector = new WorkspacePathProjector(workspace, path.join(base, "mirrorB"));
    try {
      await symlink(outside, path.join(workspace, "link"), process.platform === "win32" ? "junction" : "dir");
      const error = await expectRejects(projector.resolveAgentPath(path.join("link", "secret.txt")));
      expect(error.message).toMatch(/escapes remote workspace/);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  test("anonymizeText maps A absolute paths back to mirror semantics", async () => {
    const { projector } = await makeRoots();
    try {
      const leaked = `failed at ${path.join(projector.workspaceCwd, "sub", "job.log")}: boom`;
      const masked = await projector.anonymizeText(leaked);
      expect(masked).not.toContain(projector.workspaceCwd);
      expect(masked).toContain("job.log");
      expect(masked).toContain("fs");
    } finally {
      await rm(path.dirname(projector.workspaceCwd), { recursive: true, force: true });
    }
  });

  test("isMirrorPath accepts relative and mirror paths only", async () => {
    const { workspace, projector } = await makeRoots();
    try {
      expect(projector.isMirrorPath("sub/file.txt")).toBe(true);
      expect(projector.isMirrorPath(path.join(projector.fsRoot, "a.txt"))).toBe(true);
      expect(projector.isMirrorPath(workspace)).toBe(false);
      expect(projector.isMirrorPath("")).toBe(false);
    } finally {
      await rm(path.dirname(workspace), { recursive: true, force: true });
    }
  });
});
