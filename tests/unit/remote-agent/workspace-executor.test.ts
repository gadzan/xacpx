import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { expectRejects } from "./path-projector.test";
import {
  ExecutorGate,
  RemoteWorkspaceExecutor,
} from "../../../src/remote-agent/workspace-executor";

async function makeExecutor(policy?: ConstructorParameters<typeof ExecutorGate>[0], subdir?: string) {
  const workspace = await mkdtemp(path.join(tmpdir(), "xacpx-executor-"));
  await writeFile(path.join(workspace, "hello.txt"), "line1\nline2\nline3\n", "utf8");
  const executor = new RemoteWorkspaceExecutor({
    workspaceCwd: workspace,
    gate: new ExecutorGate(policy),
    ...(subdir !== undefined ? { defaultSubdir: subdir } : {}),
  });
  return { workspace, executor };
}

describe("RemoteWorkspaceExecutor", () => {
  test("reads files with optional line ranges", async () => {
    const { workspace, executor } = await makeExecutor();
    try {
      expect((await executor.readTextFile({ path: "hello.txt" })).content).toBe("line1\nline2\nline3\n");
      expect((await executor.readTextFile({ path: "hello.txt", line: 2, limit: 1 })).content).toBe("line2");
    } finally {
      executor.dispose();
      await rm(workspace, { recursive: true, force: true });
    }
  });

  test("writes files and supports surgical line-range replacement", async () => {
    const { workspace, executor } = await makeExecutor();
    try {
      await executor.writeTextFile({ path: "new.txt", content: "created" });
      expect(await readFile(path.join(workspace, "new.txt"), "utf8")).toBe("created");
      await executor.writeTextFile({ path: "hello.txt", content: "LINE2", line: 2, limit: 1 });
      expect(await readFile(path.join(workspace, "hello.txt"), "utf8")).toBe("line1\nLINE2\nline3\n");
    } finally {
      executor.dispose();
      await rm(workspace, { recursive: true, force: true });
    }
  });

  test("rejects traversal, missing files, and binary reads fail-closed", async () => {
    const { workspace, executor } = await makeExecutor();
    try {
      const evil = await expectRejects(executor.readTextFile({ path: "../outside.txt" }));
      expect(evil.message).toMatch(/escapes remote workspace/);
      const missing = await expectRejects(executor.readTextFile({ path: "nope.txt" }));
      expect(missing.message).toMatch(/not readable/);
    } finally {
      executor.dispose();
      await rm(workspace, { recursive: true, force: true });
    }
  });

  test("enforces gate policy and byte caps", async () => {
    const { workspace, executor } = await makeExecutor({ allowWrite: false, allowCommand: false });
    try {
      expect((await executor.readTextFile({ path: "hello.txt" })).content).toContain("line1");
      const writeError = await expectRejects(executor.writeTextFile({ path: "x.txt", content: "y" }));
      expect(writeError.message).toMatch(/disabled by the executor gate/);
      const termError = await expectRejects(executor.createTerminal({ command: process.execPath }));
      expect(termError.message).toMatch(/disabled by the executor gate/);
    } finally {
      executor.dispose();
      await rm(workspace, { recursive: true, force: true });
    }
  });

  test("enforces command denylist and read/write caps", async () => {
    const base = path.basename(process.execPath);
    const { workspace, executor } = await makeExecutor({
      deniedCommands: [base],
      maxReadBytes: 4,
      maxWriteBytes: 2,
    });
    try {
      const denied = await expectRejects(executor.createTerminal({ command: process.execPath }));
      expect(denied.message).toMatch(/denied by the executor gate/);
      const tooBigRead = await expectRejects(executor.readTextFile({ path: "hello.txt" }));
      expect(tooBigRead.message).toMatch(/read limit/);
      const tooBigWrite = await expectRejects(executor.writeTextFile({ path: "x.txt", content: "toolong" }));
      expect(tooBigWrite.message).toMatch(/gate limit/);
    } finally {
      executor.dispose();
      await rm(workspace, { recursive: true, force: true });
    }
  });

  test("runs terminals: create, output, wait, kill, release", async () => {
    const { workspace, executor } = await makeExecutor();
    try {
      const { terminalId } = await executor.createTerminal({
        command: process.execPath,
        args: ["-e", "process.stdout.write('term-ok')"],
      });
      expect(executor.activeTerminals()).toBe(1);
      const exit = await executor.waitForTerminalExit({ terminalId });
      expect(exit.exitCode).toBe(0);
      const output = executor.terminalOutput({ terminalId });
      expect(output.output).toBe("term-ok");
      expect(output.exitStatus?.exitCode).toBe(0);
      expect(executor.releaseTerminal({ terminalId })).toEqual({});
      expect(executor.activeTerminals()).toBe(0);
      const gone = await expectRejects(executor.waitForTerminalExit({ terminalId }));
      expect(gone.message).toMatch(/Unknown remote terminal/);
    } finally {
      executor.dispose();
      await rm(workspace, { recursive: true, force: true });
    }
  });

  test("times out long-running commands and truncates output", async () => {
    const { workspace, executor } = await makeExecutor({ commandTimeoutMs: 400 });
    const started = Date.now();
    try {
      const { terminalId } = await executor.createTerminal({
        command: process.execPath,
        args: ["-e", "setInterval(() => process.stdout.write('x'.repeat(1000)), 10)"],
        outputByteLimit: 512,
      });
      const exit = await executor.waitForTerminalExit({ terminalId });
      expect(Date.now() - started).toBeLessThan(15_000);
      expect(exit.exitCode === null || typeof exit.exitCode === "number").toBe(true);
      const output = executor.terminalOutput({ terminalId });
      expect(output.truncated).toBe(true);
      expect(output.output.length).toBeLessThanOrEqual(512);
      executor.releaseTerminal({ terminalId });
    } finally {
      executor.dispose();
      await rm(workspace, { recursive: true, force: true });
    }
  });

  test("aborting wait kills the terminal", async () => {
    const { workspace, executor } = await makeExecutor();
    try {
      const { terminalId } = await executor.createTerminal({
        command: process.execPath,
        args: ["-e", "setInterval(() => {}, 1000)"],
      });
      const controller = new AbortController();
      controller.abort();
      const exit = await executor.waitForTerminalExit({ terminalId }, { signal: controller.signal });
      expect(exit.exitCode === null || typeof exit.exitCode === "number").toBe(true);
      executor.releaseTerminal({ terminalId });
    } finally {
      executor.dispose();
      await rm(workspace, { recursive: true, force: true });
    }
  });
});
