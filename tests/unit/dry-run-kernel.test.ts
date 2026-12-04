import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createDryRunKernelRuntime, executeDryRun } from "../../src/dry-run";

function withConfig(fn: (configPath: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "xacpx-dry-run-kernel-"));
  return fn(join(dir, "config.json")).finally(() => rmSync(dir, { recursive: true, force: true }));
}

test("dry-run executes slash commands through the kernel, not the old session service", async () => {
  await withConfig(async (configPath) => {
    const runtime = await createDryRunKernelRuntime({ configPath });
    const transcript = await executeDryRun(runtime, {
      turns: [
        { chatKey: "wx:kernel", input: "/thread new direct Kernel dry run" },
        { chatKey: "wx:kernel", input: "/help" },
      ],
    });

    expect(transcript[0]?.output).toContain("Created direct thread");
    expect(transcript[0]?.output).toContain("Kernel dry run");
    expect(transcript[1]?.output).toContain("/thread");
    expect(transcript[1]?.output).toContain("/status");
  });
});

test("dry-run answers plain text from the mock runtime without starting an ACP agent", async () => {
  await withConfig(async (configPath) => {
    const runtime = await createDryRunKernelRuntime({ configPath });
    const transcript = await executeDryRun(runtime, {
      turns: [{ chatKey: "wx:kernel", input: "hello kernel" }],
    });

    expect(transcript).toEqual([{ input: "hello kernel", output: "[dry-run] mock runtime: hello kernel" }]);
  });
});
