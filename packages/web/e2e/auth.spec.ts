import { test, expect } from "@playwright/test";

const CONFIG = {
  hostMode: "relay",
  auth: { required: true, mode: "token" },
  capabilities: {
    multiInstance: true,
    pairing: false,
    invites: false,
    webPush: false,
    relayUpdate: false,
    agentDirectory: true,
    terminal: true,
    desktop: false,
  },
  defaultInstanceId: "local",
  historyRetention: { mode: "server-side", days: 30, maxPerSession: 2000 },
};

test("requires a token, then opens the workbench after sign-in", async ({ page }) => {
  let signedIn = false;
  await page.route((url) => new URL(url).pathname.startsWith("/api/"), async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/config") {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(CONFIG) });
    }
    if (url.pathname === "/api/login") {
      signedIn = true;
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ username: "owner" }) });
    }
    if (url.pathname === "/api/me") {
      return route.fulfill({
        status: signedIn ? 200 : 401,
        contentType: "application/json",
        body: JSON.stringify(signedIn ? { username: "owner" } : { error: "unauthorized" }),
      });
    }
    if (url.pathname === "/api/logout") {
      signedIn = false;
      return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
    }
    if (url.pathname === "/api/version") {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ current: "1.0.0", latest: null, updateAvailable: false }) });
    }
    if (url.pathname !== "/api/rpc") {
      return route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "not-found" }) });
    }
    const body = JSON.parse(route.request().postData() ?? "{}") as { name?: string };
    const data = body.name === "remote.instances.list"
      ? { instances: [{ instanceId: "local", online: true, capabilities: [] }] }
      : body.name === "threads.list"
        ? { items: [] }
        : body.name === "workspaces.list"
          ? { workspaces: [] }
          : {};
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data }) });
  });
  await page.routeWebSocket(/\/ws\/rpc/, (socket) => {
    socket.onMessage(() => {});
  });

  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("login-window")).toBeVisible({ timeout: 20_000 });
  await page.getByTestId("token-input").fill("owner-token");
  await page.getByTestId("signin").click();
  await expect(page.getByTestId("workbench-shell")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("workbench-sidebar-host")).toBeVisible();
});
