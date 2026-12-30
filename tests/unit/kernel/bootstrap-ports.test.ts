import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createWorkspacePort } from "../../../src/kernel/ports/workspace-port.js";

test("workspace port serializes mutations and keeps ids stable across rename", async () => {
  const root = await mkdtemp(join(tmpdir(), "xacpx-workspace-port-"));
  const firstDir = join(root, "c");
  const secondDir = join(root, "c2");
  await mkdir(firstDir);
  await mkdir(secondDir);
  try {
    const seeds = [
      { name: "a", cwd: join(root, "a") },
      { name: "b", cwd: join(root, "b") },
    ];
    const port = createWorkspacePort({ localInstanceId: "i1", initial: seeds });

    const [first, second] = await Promise.allSettled([
      port.options.create!({ name: "c", cwd: firstDir }),
      port.options.create!({ name: "c", cwd: secondDir }),
    ]);
    expect([first.status, second.status].sort()).toEqual(["fulfilled", "rejected"]);
    expect(port.refs().filter((workspace) => workspace.name === "c")).toHaveLength(1);

    await expect(port.options.rename!("a", "b")).rejects.toThrow("workspace already exists");
    expect(port.refs().map((workspace) => workspace.name).sort()).toEqual(["a", "b", "c"]);

    const renamed = await port.options.rename!("a", "renamed");
    expect(renamed.id).toBe("a");
    expect(renamed.name).toBe("renamed");
    await port.options.remove!("renamed");
    expect(port.refs().map((workspace) => workspace.name).sort()).toEqual(["b", "c"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
