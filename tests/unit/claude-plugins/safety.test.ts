import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  MAX_PLUGIN_BYTES,
  MAX_PLUGIN_FILES,
  assertSafeRelativePath,
  assertWithinRoot,
  buildSafeGitCloneArgs,
  computeDirectoryContentSha256,
  hashDirectory,
  runSafeExecFile,
} from "../../../src/claude-plugins/safety.js";

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function expectCode(fn: () => unknown, code: string): void {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toMatchObject({ code });
}

test("assertSafeRelativePath rejects escapes and normalizes safe relative paths", () => {
  expect(assertSafeRelativePath("./plugins/a")).toBe("plugins/a");
  expect(assertSafeRelativePath("a//b/./c")).toBe("a/b/c");
  for (const bad of ["", "   ", "/abs", "\\abs", "C:\\abs", "C:/abs", "../up", "a/../../b", "a\\b", "a\u0000b", ".", "./"]) {
    expectCode(() => assertSafeRelativePath(bad), "invalid-relative-path");
  }
});

test("assertWithinRoot uses realpaths, supports missing children and rejects symlink escapes", async () => {
  const root = tempDir("xacpx-cp-safety-");
  const outside = tempDir("xacpx-cp-outside-");
  try {
    const insideDir = join(root, "inside");
    mkdirSync(insideDir);
    writeFileSync(join(insideDir, "file.txt"), "ok");
    writeFileSync(join(outside, "secret.txt"), "secret");

    await expect(assertWithinRoot(root, join(insideDir, "file.txt"))).resolves.toContain("file.txt");
    await expect(assertWithinRoot(root, join(root, "future", "nested.txt"))).resolves.toContain("nested.txt");
    await expect(assertWithinRoot(root, outside)).rejects.toMatchObject({ code: "path-outside-root" });
    await expect(assertWithinRoot(root, join(root, "..", "other"))).rejects.toMatchObject({ code: "path-outside-root" });

    const link = join(insideDir, "escape");
    try {
      symlinkSync(outside, link, process.platform === "win32" ? "junction" : undefined);
      await expect(assertWithinRoot(root, link)).rejects.toMatchObject({ code: "path-outside-root" });
    } catch (error) {
      if (process.platform !== "win32") throw error;
    }
    const fileLink = join(insideDir, "secret-link.txt");
    try {
      symlinkSync(join(outside, "secret.txt"), fileLink);
      await expect(assertWithinRoot(root, fileLink)).rejects.toMatchObject({ code: "path-outside-root" });
    } catch (error) {
      if (process.platform !== "win32") throw error;
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("computeDirectoryContentSha256 is deterministic and enforces limits and symlink safety", async () => {
  const root = tempDir("xacpx-cp-hash-");
  const other = tempDir("xacpx-cp-hash-other-");
  try {
    const a = join(root, "a");
    const b = join(root, "b");
    mkdirSync(join(a, "nested"), { recursive: true });
    writeFileSync(join(a, "one.txt"), "one");
    writeFileSync(join(a, "nested", "two.txt"), "two");
    mkdirSync(join(b, "nested"), { recursive: true });
    writeFileSync(join(b, "nested", "two.txt"), "two");
    writeFileSync(join(b, "one.txt"), "one");
    const hashA = await computeDirectoryContentSha256(a);
    const hashB = await computeDirectoryContentSha256(b);
    expect(hashA).toBe(hashB);
    expect(hashA).toMatch(/^[a-f0-9]{64}$/);

    writeFileSync(join(b, "one.txt"), "changed");
    expect(await computeDirectoryContentSha256(b)).not.toBe(hashA);

    mkdirSync(join(other, "dir"));
    const outsideFile = join(other, "secret.txt");
    writeFileSync(outsideFile, "secret");
    const outsideLink = join(a, "outside-link");
    try {
      symlinkSync(outsideFile, outsideLink);
      await expect(computeDirectoryContentSha256(a)).rejects.toMatchObject({ code: "symlink-outside-root" });
    } catch (error) {
      if (process.platform !== "win32") throw error;
    }

    const cycleRoot = join(root, "cycle");
    mkdirSync(cycleRoot);
    writeFileSync(join(cycleRoot, "z.txt"), "z");
    try {
      symlinkSync(cycleRoot, join(cycleRoot, "loop"));
      await expect(computeDirectoryContentSha256(cycleRoot)).rejects.toMatchObject({ code: "symlink-cycle" });
    } catch (error) {
      if (process.platform !== "win32") throw error;
    }

    const limitsRoot = join(root, "limits");
    mkdirSync(limitsRoot);
    writeFileSync(join(limitsRoot, "one.txt"), "12345");
    writeFileSync(join(limitsRoot, "two.txt"), "12345");
    const exact = await hashDirectory(limitsRoot, { maxFiles: 2, maxBytes: 10 });
    expect(exact).toMatchObject({ fileCount: 2, byteCount: 10 });
    await expect(hashDirectory(limitsRoot, { maxFiles: 1, maxBytes: 100 })).rejects.toMatchObject({ code: "too-many-files" });
    await expect(hashDirectory(limitsRoot, { maxFiles: 10, maxBytes: 9 })).rejects.toMatchObject({ code: "plugin-too-large" });
    expect(MAX_PLUGIN_FILES).toBe(5_000);
    expect(MAX_PLUGIN_BYTES).toBe(64 * 1024 * 1024);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(other, { recursive: true, force: true });
  }
});

test("buildSafeGitCloneArgs forces depth, no submodules, disabled hooks and file protocol", () => {
  const args = buildSafeGitCloneArgs({
    url: "https://example.test/repo.git",
    destination: "/tmp/dest",
    ref: "main",
  });
  expect(args).toEqual([
    "clone",
    "--depth", "1",
    "--no-recurse-submodules",
    "-c", "core.hooksPath=/dev/null",
    "-c", "protocol.file.allow=never",
    "--branch", "main",
    "--", "https://example.test/repo.git", "/tmp/dest",
  ]);
  expect(() => buildSafeGitCloneArgs({ url: "https://example.test/r", destination: "/tmp/d", ref: "a\u0000b" }))
    .toThrow(/NUL/);
  expect(() => buildSafeGitCloneArgs({ url: "", destination: "/tmp/d" })).toThrow(/required/);
});

test("runSafeExecFile passes arguments literally without shell interpolation", async () => {
  const cwd = tempDir("xacpx-cp-exec-");
  try {
    const marker = join(cwd, "pwned");
    const payload = `$(touch ${marker}); touch ${marker}`;
    const result = await runSafeExecFile(process.execPath, ["-e", "process.stdout.write(process.argv[1] ?? '')", payload], { cwd });
    expect(result.stdout).toBe(payload);
    await expect(runSafeExecFile("definitely-not-a-real-command-xacpx", [], { cwd }))
      .rejects.toMatchObject({ code: "command-failed" });
    await expect(runSafeExecFile("echo", ["a\u0000b"], { cwd })).rejects.toMatchObject({ code: "invalid-command-args" });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
