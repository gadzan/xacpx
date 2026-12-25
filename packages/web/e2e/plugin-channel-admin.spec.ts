import { test, expect, type Page } from "./fixtures";

/**
 * IM-031 plugin administration first cut on /settings:
 * kernel segment untouched, channels segment reads the real
 * plugin.channel_status.list snapshot with IM-013 v1.2 priorities, and
 * discover installs official channel packages with enable:false only.
 */
async function openSettings(page: Page): Promise<void> {
  await page.goto("/settings");
  await page.getByTestId("settings-nav-plugins").click();
  await expect(page.getByTestId("plugins-setting")).toBeVisible();
  await expect(page.getByTestId("plugins-segment-channels")).toBeVisible();
}

function callsNamed(hub: { calls: Array<{ name: string; input: Record<string, unknown> }> }, name: string) {
  return hub.calls.filter((c) => c.name === name);
}

test("channels segment renders real per-account priorities and boundaries", async ({ page, hub }) => {
  await openSettings(page);
  await page.getByTestId("plugins-segment-channels").click();

  await expect(page.getByTestId("channels-setting")).toBeVisible();
  await expect.poll(() => callsNamed(hub, "plugin.channel_status.list").length).toBeGreaterThan(0);

  // P6 connected lights on the observed fact alone; acct-backup stays put.
  await expect(page.getByTestId("channel-pill-discord-acct-main")).toHaveText("Connected");
  await expect(page.getByTestId("channel-meta-discord-acct-main")).toContainText("Not manually verified yet");
  await expect(page.getByTestId("channel-pill-discord-acct-backup")).toHaveText("Disabled");
  // IM-055: the disabled+unconfigured backup now carries the real next
  // step (configure + switch), so the old permission hint is gone.
  await expect(page.getByTestId("channel-hint-discord-acct-backup")).toHaveCount(0);
  await expect(page.getByTestId("channel-configure-discord-acct-backup")).toBeVisible();
  // P4 configured=null is unknown, never 未配置.
  await expect(page.getByTestId("channel-pill-feishu-default")).toHaveText("Config status unknown");
  // Weixin: only the real CLI, no QR surface, no write buttons anywhere.
  await expect(page.getByTestId("channel-pill-weixin-default")).toHaveText("Not configured");
  await expect(page.getByTestId("channel-weixin-default")).toContainText("xacpx channel login weixin");
  await expect(page.getByTestId("channel-weixin-copy-default")).toBeVisible();
  // P1 not installed jumps to discover.
  await expect(page.getByTestId("channel-pill-yuanbao-default")).toHaveText("Not installed");
  await expect(page.getByTestId("channel-goto-discover-yuanbao-default")).toBeVisible();
  // Channel-level start failure stays separate from account verification.
  await expect(page.getByTestId("channel-error-yuanbao")).toContainText("start_failed");
  await expect(page.getByTestId("channel-error-yuanbao")).toContainText("does not mean this account failed authentication");
  // relay/web are read-only boundary rows: no pill, no form.
  await expect(page.getByTestId("channel-boundary-relay")).toBeVisible();
  await expect(page.getByTestId("channel-boundary-web")).toBeVisible();
  await expect(page.getByTestId("channel-pill-relay-default")).toHaveCount(0);
  // IM-055: real write affordances render exactly where the capability
  // exists (configure for installed IM channels, verify for the enabled
  // configured discord main, switches for installed IM channels) — and
  // nowhere else: no button for weixin forms, boundary channels, or the
  // not-installed yuanbao row.
  await expect(page.getByTestId("channel-verify-discord-acct-main")).toBeVisible();
  await expect(page.getByTestId("channel-configure-feishu-default")).toBeVisible();
  await expect(page.getByTestId("channel-configure-discord-acct-backup")).toBeVisible();
  await expect(page.getByTestId("channel-enabled-discord-acct-backup")).toBeVisible();
  await expect(page.getByTestId("channel-configure-weixin-default")).toHaveCount(0);
  await expect(page.getByTestId("channel-verify-weixin-default")).toHaveCount(0);
  await expect(page.getByTestId("channel-verify-yuanbao-default")).toHaveCount(0);
  await expect(page.getByTestId("channel-configure-yuanbao-default")).toHaveCount(0);
  await expect(page.getByTestId("channels-setting")).not.toContainText("Coming soon");
});

test("discover installs an official package with enable:false and never twice", async ({ page, hub }) => {
  await openSettings(page);
  await page.getByTestId("plugins-segment-discover").click();
  await expect(page.getByTestId("discover-setting")).toBeVisible();
  await expect.poll(() => callsNamed(hub, "plugin.market.catalog").length).toBeGreaterThan(0);

  // Already-installed official package: pill, no install button.
  await expect(page.getByTestId("discover-installed-discord")).toHaveText("Installed");
  await expect(page.getByTestId("discover-install-discord")).toHaveCount(0);
  // Not in catalog: read-only row, no button (no invented spec).
  await expect(page.getByTestId("discover-not-in-catalog-weixin")).toBeVisible();
  await expect(page.getByTestId("discover-install-weixin")).toHaveCount(0);

  await page.getByTestId("discover-install-yuanbao").click();
  await expect.poll(() => callsNamed(hub, "plugin.market.install").length).toBe(1);
  const install = callsNamed(hub, "plugin.market.install")[0];
  expect(install.input).toMatchObject({ kind: "npm", spec: "@ganglion/xacpx-channel-yuanbao@latest", enable: false });
  // After install the row flips to installed and the offer disappears;
  // the channels segment is shown next (installed hand-off).
  await expect(page.getByTestId("discover-installed-yuanbao")).toHaveCount(0);
  await expect(page.getByTestId("channels-setting")).toBeVisible();
  await page.getByTestId("plugins-segment-discover").click();
  await expect(page.getByTestId("discover-installed-yuanbao")).toHaveText("Installed");
  await expect(page.getByTestId("discover-install-yuanbao")).toHaveCount(0);
  expect(callsNamed(hub, "plugin.market.install").length).toBe(1);
});

test("kernel segment is the default and stays untouched", async ({ page, hub }) => {
  await openSettings(page);
  await expect.poll(() => callsNamed(hub, "plugins.list").length).toBeGreaterThan(0);
  await expect(page.getByTestId("plugins-segment-kernel")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("channel-pill-discord-acct-main")).toHaveCount(0);
  await page.getByTestId("plugins-segment-channels").click();
  await expect(page.getByTestId("channel-pill-discord-acct-main")).toHaveText("Connected");
  await page.getByTestId("plugins-segment-kernel").click();
  await expect(page.getByTestId("plugins-setting")).toBeVisible();
  await expect(page.getByTestId("channels-setting")).toHaveCount(0);
});

const RELAY_CONFIG = {
  hostMode: "relay",
  auth: { required: false, mode: "none" },
  capabilities: { multiInstance: true, pairing: true, invites: false, webPush: false, relayUpdate: false, agentDirectory: true, terminal: true, desktop: false, webShell: false },
  defaultInstanceId: "i1",
  historyRetention: { mode: "server-side", days: 30, maxPerSession: 2000 },
};
const INSTANCES = [
  { instanceId: "i1", name: "Machine 1", online: true, capabilities: [] },
  { instanceId: "i2", name: "Machine 2", online: true, capabilities: [] },
];
function rpcBody(data: unknown) {
  return { status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data }) };
}
const SNAPSHOT = (accountId: string) => ({
  generatedAt: 1,
  channelErrors: {},
  channels: [
    { type: "discord", accountId, installed: "installed", enabled: true, configured: true, verification: { state: "unverified" }, connection: { state: "unknown" } },
  ],
});

async function relayChannelSetup(page: Page) {
  const calls: Array<{ scope: string; name: string; input: Record<string, unknown> }> = [];
  await page.route("**/api/config", (route) => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify(RELAY_CONFIG),
  }));
  await page.route("**/api/instances/*/rpc", async (route, request) => {
    const path = new URL(request.url()).pathname;
    const scope = decodeURIComponent(/\/api\/instances\/([^/]+)\/rpc$/.exec(path)?.[1] ?? "");
    const body = JSON.parse(request.postData() ?? "{}") as { name?: string; input?: Record<string, unknown> };
    const name = body.name ?? "";
    calls.push({ scope, name, input: body.input ?? {} });
    if (name === "plugins.list") return route.fulfill(rpcBody({ plugins: [] }));
    if (name === "plugin.channel_status.list") return route.fulfill(rpcBody(SNAPSHOT(scope === "i1" ? "acct-one" : "acct-two")));
    if (name === "plugin.market.catalog") return route.fulfill(rpcBody({ plugins: [] }));
    return route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ ok: false, error: `unexpected ${name}`, code: "unexpected" }) });
  });
  await page.route("**/api/rpc", async (route, request) => {
    const body = JSON.parse(request.postData() ?? "{}") as { name?: string; input?: Record<string, unknown> };
    const name = body.name ?? "";
    if (name === "remote.instances.list") {
      calls.push({ scope: "hub", name, input: body.input ?? {} });
      return route.fulfill(rpcBody({ instances: INSTANCES }));
    }
    if (name.startsWith("plugin.") || name === "plugins.list") {
      calls.push({ scope: "hub", name, input: body.input ?? {} });
      return route.fulfill(rpcBody({}));
    }
    return route.fallback();
  });
  return calls;
}

test("relay: no machine picked means zero channel probes; picking scopes every call", async ({ page }) => {
  const calls = await relayChannelSetup(page);
  await page.goto("/settings", { waitUntil: "domcontentloaded" });
  await page.getByTestId("settings-nav-plugins").click();
  await page.getByTestId("plugins-segment-channels").click();
  await expect(page.getByTestId("channels-pick-machine")).toBeVisible();
  await page.getByTestId("plugins-segment-discover").click();
  await expect(page.getByTestId("discover-pick-machine")).toBeVisible();
  await page.waitForTimeout(600);
  expect(calls.filter((c) => c.name === "plugin.channel_status.list" || c.name === "plugin.market.catalog")).toEqual([]);

  // Pick Machine 1: only its scoped snapshot lands.
  await page.getByTestId("plugins-segment-channels").click();
  await page.getByTestId("plugins-machine-select").click();
  await page.getByText("Machine 1", { exact: true }).last().click();
  await expect(page.getByTestId("channel-pill-discord-acct-one")).toBeVisible();
  const scoped = calls.filter((c) => c.name === "plugin.channel_status.list");
  expect(scoped.length).toBeGreaterThan(0);
  expect(scoped.every((c) => c.scope === "i1")).toBe(true);
  // Switch to Machine 2: machine 1's row must not survive under the new name.
  await page.getByTestId("plugins-machine-select").click();
  await page.getByText("Machine 2", { exact: true }).last().click();
  await expect(page.getByTestId("channel-pill-discord-acct-two")).toBeVisible();
  await expect(page.getByTestId("channel-pill-discord-acct-one")).toHaveCount(0);
});

test("channels jump focuses the target install button even when the catalog answers late", async ({ page }) => {
  // Delay the catalog so the jump lands before the rows exist — the exact
  // condition a single animation frame cannot survive.
  await page.route("**/api/rpc", async (route, request) => {
    const body = JSON.parse(request.postData() ?? "{}") as { name?: string };
    if (body.name === "plugin.market.catalog") await new Promise((resolve) => setTimeout(resolve, 400));
    return route.fallback();
  });
  await openSettings(page);
  await page.getByTestId("plugins-segment-channels").click();
  const jump = page.getByTestId("channel-goto-discover-yuanbao-default");
  await expect(jump).toBeVisible();
  await jump.click();
  await expect(page.getByTestId("discover-install-yuanbao")).toBeVisible();
  await expect(page.getByTestId("discover-install-yuanbao")).toBeFocused();
});

test("390px keeps one column with no horizontal overflow in both new segments", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openSettings(page);
  await page.getByTestId("plugins-segment-channels").click();
  await expect(page.getByTestId("channel-pill-discord-acct-main")).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await page.getByTestId("plugins-segment-discover").click();
  await expect(page.getByTestId("discover-install-yuanbao")).toBeVisible();
  const overflow2 = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow2).toBeLessThanOrEqual(0);
});

test("IM-055 credential form saves a sparse patch and clears the draft", async ({ page, hub }) => {
  await openSettings(page);
  await page.getByTestId("plugins-segment-channels").click();
  // Feishu (configured=null in the fixture) still offers the form; Weixin never does.
  await page.getByTestId("channel-configure-feishu-default").click();
  await expect(page.getByTestId("credentials-form-feishu-default")).toBeVisible();
  const secret = page.getByTestId("credential-appSecret-feishu-default");
  await expect(secret).toHaveAttribute("type", "password");
  await expect(secret).toHaveValue("");
  await page.getByTestId("credential-appId-feishu-default").fill("cli_fake_e2e");
  await secret.fill("fake_e2e_secret_1");
  await page.getByTestId("channel-save-feishu-default").click();
  await expect.poll(() => callsNamed(hub, "plugin.channel_status.save_credentials").length).toBe(1);
  expect(callsNamed(hub, "plugin.channel_status.save_credentials")[0].input).toMatchObject({
    type: "feishu",
    credentials: { appId: "cli_fake_e2e", appSecret: "fake_e2e_secret_1" },
  });
  // Draft cleared in the DOM and success stated inline; never auto-enabled.
  await expect(page.getByTestId("credential-appSecret-feishu-default")).toHaveValue("");
  await expect(page.getByTestId("channel-save-success-feishu-default")).toBeVisible();
  await expect(page.getByTestId("channel-enabled-feishu-default")).toHaveAttribute("aria-checked", "true");
  // Weixin: no form and no configure affordance, terminal CLI only.
  await expect(page.getByTestId("channel-configure-weixin-default")).toHaveCount(0);
  await expect(page.getByTestId("credentials-form-weixin-default")).toHaveCount(0);
});

test("IM-055 save failure keeps the app id, clears the secret and guides recovery", async ({ page, hub }) => {
  hub.setChannelWriteBehavior({ saveErrorCode: "invalid-credentials" });
  await openSettings(page);
  await page.getByTestId("plugins-segment-channels").click();
  await page.getByTestId("channel-configure-feishu-default").click();
  await page.getByTestId("credential-appId-feishu-default").fill("cli_fake_e2e");
  await page.getByTestId("credential-appSecret-feishu-default").fill("fake_e2e_secret_1");
  await page.getByTestId("channel-save-feishu-default").click();
  await expect(page.getByTestId("channel-save-error-feishu-default")).toBeVisible();
  await expect(page.getByTestId("credential-appId-feishu-default")).toHaveValue("cli_fake_e2e");
  await expect(page.getByTestId("credential-appSecret-feishu-default")).toHaveValue("");
});

test("IM-055 switch flips per account, rolls back on refusal with guidance", async ({ page, hub }) => {
  await openSettings(page);
  await page.getByTestId("plugins-segment-channels").click();
  const backup = page.getByTestId("channel-enabled-discord-acct-backup");
  await expect(backup).toHaveAttribute("aria-checked", "false");
  // Enabling an unconfigured backup is refused by the fake host: rollback + guidance.
  hub.setChannelWriteBehavior({ setEnabledErrorCode: "not-configured" });
  await backup.click();
  await expect(page.getByTestId("channel-toggle-error-discord-acct-backup")).toBeVisible();
  await expect(backup).toHaveAttribute("aria-checked", "false");
  expect(callsNamed(hub, "plugin.channel_status.set_enabled")[0].input).toMatchObject({
    type: "discord", accountId: "acct-backup", enabled: true,
  });
  // No switch for boundary channels.
  await expect(page.getByTestId("channel-enabled-relay-default")).toHaveCount(0);
  await expect(page.getByTestId("channel-enabled-web-default")).toHaveCount(0);
});

test("IM-055 explicit verify shows in-flight cancel and maps the outcome", async ({ page, hub }) => {
  hub.setChannelWriteBehavior({ holdVerify: true, verifyOutcome: "cancelled" });
  await openSettings(page);
  await page.getByTestId("plugins-segment-channels").click();
  const verify = page.getByTestId("channel-verify-discord-acct-main");
  await expect(verify).toBeVisible();
  await verify.click();
  await expect(page.getByTestId("channel-verify-cancel-discord-acct-main")).toBeVisible();
  await expect.poll(() => callsNamed(hub, "plugin.channel_status.verify").length).toBeGreaterThan(0);
  const opId = String(callsNamed(hub, "plugin.channel_status.verify")[0].input.operationId ?? "");
  expect(opId.length).toBeGreaterThan(0);
  await page.getByTestId("channel-verify-cancel-discord-acct-main").click();
  await expect.poll(() => callsNamed(hub, "plugin.channel_status.cancel").length).toBeGreaterThan(0);
  expect(callsNamed(hub, "plugin.channel_status.cancel")[0].input).toMatchObject({
    type: "discord", accountId: "acct-main", operationId: opId,
  });
  hub.releaseVerify();
  await expect(page.getByTestId("channel-verify-result-discord-acct-main")).toContainText("cancelled");
});

test("IM-059 save success clears busy: a second consecutive save goes through", async ({ page, hub }) => {
  await openSettings(page);
  await page.getByTestId("plugins-segment-channels").click();
  await page.getByTestId("channel-configure-feishu-default").click();
  await expect(page.getByTestId("credentials-form-feishu-default")).toBeVisible();
  await page.getByTestId("credential-appSecret-feishu-default").fill("fake_e2e_secret_1");
  await page.getByTestId("channel-save-feishu-default").click();
  await expect.poll(() => callsNamed(hub, "plugin.channel_status.save_credentials").length).toBe(1);
  await expect(page.getByTestId("channel-save-success-feishu-default")).toBeVisible();
  // Busy cleared by the post-success refresh: button usable, no stuck copy.
  await expect(page.getByTestId("channel-save-feishu-default")).toBeEnabled();
  await expect(page.getByTestId("credentials-form-feishu-default")).not.toContainText("Saving");
  await page.getByTestId("credential-appSecret-feishu-default").fill("fake_e2e_secret_2");
  await page.getByTestId("channel-save-feishu-default").click();
  await expect.poll(() => callsNamed(hub, "plugin.channel_status.save_credentials").length).toBe(2);
  expect(callsNamed(hub, "plugin.channel_status.save_credentials")[1].input).toMatchObject({
    type: "feishu",
    credentials: { appSecret: "fake_e2e_secret_2" },
  });
});

test("IM-059 verify completion restores the verify button; explicit refresh clears stale success", async ({ page, hub }) => {
  await openSettings(page);
  await page.getByTestId("plugins-segment-channels").click();
  const verify = page.getByTestId("channel-verify-discord-acct-main");
  await expect(verify).toBeVisible();
  await verify.click();
  await expect.poll(() => callsNamed(hub, "plugin.channel_status.verify").length).toBe(1);
  const firstOp = String(callsNamed(hub, "plugin.channel_status.verify")[0].input.operationId ?? "");
  // Mobile reports this span hidden while its text is present (IM-055 note): assert content.
  await expect(page.getByTestId("channel-verify-result-discord-acct-main")).toContainText("Verified");
  // Busy cleared: verify button back (not stuck on Verifying…/Cancel).
  await expect(page.getByTestId("channel-verify-discord-acct-main")).toBeVisible();
  await expect(page.getByTestId("channel-verify-cancel-discord-acct-main")).toHaveCount(0);
  await expect(page.getByTestId("channels-setting")).not.toContainText("Verifying");
  await verify.click();
  await expect.poll(() => callsNamed(hub, "plugin.channel_status.verify").length).toBe(2);
  expect(String(callsNamed(hub, "plugin.channel_status.verify")[1].input.operationId ?? "")).not.toBe(firstOp);
  // A save earns success copy; explicit manual refresh clears the stale copy.
  await page.getByTestId("channel-configure-feishu-default").click();
  await page.getByTestId("credential-appSecret-feishu-default").fill("fake_e2e_secret_3");
  await page.getByTestId("channel-save-feishu-default").click();
  await expect(page.getByTestId("channel-save-success-feishu-default")).toBeVisible();
  await page.getByTestId("channels-refresh").click();
  await expect(page.getByTestId("channel-save-success-feishu-default")).toHaveCount(0);
});

test("IM-058 F1 save failure lands focus on the first field, never BODY", async ({ page, hub }) => {
  hub.setChannelWriteBehavior({ saveErrorCode: "invalid-credentials" });
  await openSettings(page);
  await page.getByTestId("plugins-segment-channels").click();
  await page.getByTestId("channel-configure-feishu-default").click();
  await page.getByTestId("credential-appId-feishu-default").fill("cli_fake_e2e");
  await page.getByTestId("credential-appSecret-feishu-default").fill("fake_e2e_secret_1");
  await page.getByTestId("channel-save-feishu-default").click();
  await expect(page.getByTestId("channel-save-error-feishu-default")).toBeVisible();
  await expect.poll(async () => page.evaluate(() => document.activeElement?.getAttribute("data-test") ?? "")).toBe("credential-appId-feishu-default");
});

test("IM-063 newly saved channel: one switch click drives account then channel enable and the verify button appears", async ({ page, hub }) => {
  hub.setChannelWriteBehavior({ seededNamedAccount: { type: "feishu", accountId: "acct-main", enabled: false } });
  await openSettings(page);
  await page.getByTestId("plugins-segment-channels").click();
  const backup = page.getByTestId("channel-enabled-feishu-acct-main");
  await expect(backup).toHaveAttribute("aria-checked", "false");
  await expect(page.getByTestId("channel-verify-feishu-acct-main")).toHaveCount(0);
  await backup.click();
  await expect.poll(() => callsNamed(hub, "plugin.channel_status.set_enabled"))
    .toEqual([
      expect.objectContaining({ input: expect.objectContaining({ type: "feishu", accountId: "acct-main", enabled: true }) }),
      expect.objectContaining({ input: { type: "feishu", enabled: true } }),
    ]);
  await expect(backup).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("channel-verify-feishu-acct-main")).toBeVisible();
  await expect(page.getByTestId("channel-toggle-success-feishu-acct-main")).toContainText("Configuration updated");
});

test("IM-063 single-account channel: disabling falls back from account refusal to channel-level close", async ({ page, hub }) => {
  hub.setChannelWriteBehavior({ seededNamedAccount: { type: "feishu", accountId: "acct-main", enabled: true }, lastEnabledAccount: true });
  await openSettings(page);
  await page.getByTestId("plugins-segment-channels").click();
  const main = page.getByTestId("channel-enabled-feishu-acct-main");
  await expect(main).toHaveAttribute("aria-checked", "true");
  await main.click();
  await expect(main).toHaveAttribute("aria-checked", "false");
  // IM-067: aria-checked flips optimistically before the channel-level
  // second step is issued, so poll the wire calls instead of reading once.
  await expect.poll(() => callsNamed(hub, "plugin.channel_status.set_enabled").map((c) => c.input)).toEqual([
    { type: "feishu", accountId: "acct-main", enabled: false },
    { type: "feishu", enabled: false },
  ]);
  await expect(page.getByTestId("channel-toggle-success-feishu-acct-main")).toBeVisible();
});

test("IM-063 multi-account channel: enabling a second account while one is enabled sends no channel-level call", async ({ page, hub }) => {
  await openSettings(page);
  await page.getByTestId("plugins-segment-channels").click();
  const backup = page.getByTestId("channel-enabled-discord-acct-backup");
  await expect(backup).toHaveAttribute("aria-checked", "false");
  await backup.click();
  await expect.poll(() => callsNamed(hub, "plugin.channel_status.set_enabled").length).toBe(1);
  expect(callsNamed(hub, "plugin.channel_status.set_enabled")[0].input).toEqual({
    type: "discord", accountId: "acct-backup", enabled: true,
  });
  await expect(page.getByTestId("channel-toggle-success-discord-acct-backup")).toBeVisible();
});
