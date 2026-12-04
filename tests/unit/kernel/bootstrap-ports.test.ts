import { expect, test } from "bun:test";

import { createWorkspacePort } from "../../../src/kernel/ports/workspace-port.js";

test("workspace port serializes mutations and keeps ids stable across rename", async () => {
  const seeds = [
    { name: "a", cwd: "/a" },
    { name: "b", cwd: "/b" },
  ];
  const port = createWorkspacePort({ localInstanceId: "i1", initial: seeds });

  const [first, second] = await Promise.allSettled([
    port.options.create!({ name: "c", cwd: "/c" }),
    port.options.create!({ name: "c", cwd: "/c2" }),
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
});
