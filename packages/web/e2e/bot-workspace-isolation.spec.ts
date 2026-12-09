import { test, expect } from "./fixtures";

test("never offers a Bot-private workspace in the shared session picker", async ({ page, hub }) => {
  const original = hub.handle.bind(hub);
  const listed = await original("workspaces.list", {}) as { workspaces: Array<Record<string, unknown>> };
  const dedicated = {
    id: "bot-private",
    name: "bot-private",
    cwd: "/repo/.xacpx/bots/private",
    kind: "dedicated",
    status: "active",
    revision: 1,
    createdAt: "2026-12-04T00:00:00.000Z",
    updatedAt: "2026-12-04T00:00:00.000Z",
  };
  hub.handle = async (name, input) => name === "workspaces.list"
    ? { workspaces: [...listed.workspaces, dedicated] }
    : original(name, input);

  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("workbench-shell")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("thread-row-t1")).toBeAttached();
  await page.getByTestId("workbench-new").click();
  await expect(page.getByTestId("thread-dialog")).toBeVisible();

  const workspace = page.getByTestId("thread-dialog-workspace");
  await expect(workspace).toHaveAttribute("data-selected", "w1");
  await workspace.click();
  await expect(page.locator('[data-test="workspace-option"]')).toHaveCount(1);
  await expect(page.locator('[data-test="workspace-option"][data-value="bot-private"]')).toHaveCount(0);
  await expect(page.locator('[data-test="workspace-option"][data-value="w1"]')).toBeVisible();
});
