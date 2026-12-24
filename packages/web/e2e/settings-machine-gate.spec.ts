import { test, expect, type Page } from "./fixtures";

/**
 * `/settings` is its own route: the machine cards have no workbench scope to
 * inherit. This spec runs the page against a relay host description and checks
 * the gate the cards share with their probes — no machine picked means no card
 * and no plugin call, and once the reader picks one with the page's own picker
 * the cards read only that machine's directory.
 */

const RELAY_CONFIG = {
  hostMode: "relay",
  auth: { required: false, mode: "none" },
  capabilities: {
    multiInstance: true,
    pairing: true,
    invites: false,
    webPush: false,
    relayUpdate: false,
    agentDirectory: true,
    terminal: true,
    desktop: false,
    webShell: false,
  },
  defaultInstanceId: "i1",
  historyRetention: { mode: "server-side", days: 30, maxPerSession: 2000 },
};

const INSTANCES = [
  { instanceId: "i1", name: "Machine 1", online: true, capabilities: [] },
  { instanceId: "i2", name: "Machine 2", online: true, capabilities: [] },
];

const AGENT_NET = "plugin-agent-net";
const REMOTE_CONTROL = "plugin-remote-control";
const USAGE = "plugin-usage";

type Call = { scope: string; name: string; input: Record<string, unknown> };

function isMobile(): boolean {
  return test.info().project.name.includes("mobile");
}

function rpc(data: unknown) {
  return { status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data }) };
}

/**
 * A relay host whose machines each answer their own plugin directory. The
 * fixture's own `/api/rpc` handler stays in place for everything else.
 */
async function relaySetup(page: Page, byInstance: Record<string, Record<string, boolean>> = {}) {
  const calls: Call[] = [];
  const enabled: Record<string, Record<string, boolean>> = {};
  const row = (id: string, scope: string, on: boolean) => ({ id, name: id, version: "1.0.0", enabled: on, revision: 1, rpcs: [] });
  const rows = (scope: string) => [AGENT_NET, REMOTE_CONTROL, USAGE].map((id) => row(
    id,
    scope,
    enabled[scope]?.[id] ?? byInstance[scope]?.[id] !== false,
  ));

  await page.route("**/api/config", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify(RELAY_CONFIG),
  }));
  await page.route("**/api/instances/*/rpc", async (route, request) => {
    const path = new URL(request.url()).pathname;
    const scope = decodeURIComponent(/\/api\/instances\/([^/]+)\/rpc$/.exec(path)?.[1] ?? "");
    const body = JSON.parse(request.postData() ?? "{}") as { name?: string; input?: Record<string, unknown> };
    const name = body.name ?? "";
    calls.push({ scope, name, input: body.input ?? {} });
    if (name === "plugins.list") return route.fulfill(rpc({ plugins: rows(scope) }));
    if (name === "plugins.set") {
      const input = body.input as { pluginId: string; enabled: boolean };
      (enabled[scope] ??= {})[input.pluginId] = input.enabled;
      return route.fulfill(rpc({ plugin: row(input.pluginId, scope, input.enabled) }));
    }
    if (name === "plugin.agent_net.status") return route.fulfill(rpc({ instanceId: scope, peers: [] }));
    if (name === "plugin.agent_net.peers.list") return route.fulfill(rpc({ peers: [] }));
    if (name === "plugin.agent_net.invitations.list") return route.fulfill(rpc({ invitations: [] }));
    if (name === "plugin.remote_ctrl.capabilities") return route.fulfill(rpc({ webrtcSignalingReady: true, rfbAvailable: false }));
    if (name === "plugin.remote_ctrl.policy.get") return route.fulfill(rpc({ policy: {} }));
    if (name === "plugin.usage.history") return route.fulfill(rpc({ entries: [], totals: {} }));
    return route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ ok: false, error: `unexpected ${name}`, code: "unexpected" }) });
  });
  await page.route("**/api/rpc", async (route, request) => {
    const body = JSON.parse(request.postData() ?? "{}") as { name?: string; input?: Record<string, unknown> };
    const name = body.name ?? "";
    if (name === "remote.instances.list") {
      calls.push({ scope: "hub", name, input: body.input ?? {} });
      return route.fulfill(rpc({ instances: INSTANCES }));
    }
    // Anything plugin-shaped on the hub's own route is the unscoped probe or
    // list this page must never send: record it and answer like a real hub.
    if (name === "plugins.list") {
      calls.push({ scope: "hub", name, input: body.input ?? {} });
      return route.fulfill(rpc({ plugins: rows("i1") }));
    }
    if (name.startsWith("plugin.")) {
      calls.push({ scope: "hub", name, input: body.input ?? {} });
      return route.fulfill(rpc({}));
    }
    return route.fallback();
  });
  return { calls };
}

function pluginCalls(calls: Call[]): Call[] {
  return calls.filter((call) => call.name === "plugins.list" || call.name === "plugins.set" || call.name.startsWith("plugin."));
}

test("relay /settings leaves the machine cards out until a machine is picked", async ({ page }) => {
  test.skip(isMobile(), "desktop settings");
  const { calls } = await relaySetup(page);

  await page.goto("/settings", { waitUntil: "domcontentloaded" });
  await page.getByTestId("settings-nav-machines").click();
  // Relay/machine global settings stay usable in the same tab.
  await expect(page.getByTestId("instance-settings")).toBeVisible();
  await expect(page.getByTestId("settings-manage-instance-i2")).toBeVisible();

  // The three cards hold no space and nothing is probed.
  await expect(page.getByTestId("settings-section-agent-net")).toHaveCount(0);
  await expect(page.getByTestId("settings-section-remote-control")).toHaveCount(0);
  await page.getByTestId("settings-nav-usage").click();
  await expect(page.getByTestId("settings-section-usage-dashboard")).toHaveCount(0);

  await page.waitForTimeout(3000);
  expect(pluginCalls(calls)).toEqual([]);
});

test("relay /settings gates and probes only the machine the reader picked", async ({ page }) => {
  test.skip(isMobile(), "desktop settings");
  // Machine 1 has agent-net off; the other two blocks are on.
  const { calls } = await relaySetup(page, { i1: { "plugin-agent-net": false } });

  await page.goto("/settings", { waitUntil: "domcontentloaded" });
  await page.getByTestId("settings-nav-plugins").click();
  const select = page.getByTestId("plugins-machine-select");
  await expect(select).toBeEnabled();
  await select.click();
  await page.locator('[data-value="i1"]').click();
  await expect.poll(() => calls.some((call) => call.name === "plugins.list" && call.scope === "i1")).toBe(true);

  await page.getByTestId("settings-nav-machines").click();
  await expect(page.getByTestId("settings-section-remote-control")).toBeVisible();
  await expect(page.getByTestId("settings-section-agent-net")).toHaveCount(0);
  await expect.poll(() => calls.filter((call) => call.name === "plugin.remote_ctrl.capabilities").map((call) => call.scope))
    .toEqual(["i1"]);
  expect(calls.some((call) => call.name.startsWith("plugin.agent_net."))).toBe(false);

  // Turning the block off in the same page drops the card at once and stops
  // its probes; turning it back on restores both.
  await page.getByTestId("settings-nav-plugins").click();
  await page.getByTestId(`plugin-toggle-${REMOTE_CONTROL}`).click();
  await expect.poll(() => calls.some((call) => call.name === "plugins.set" && call.scope === "i1")).toBe(true);
  await page.getByTestId("settings-nav-machines").click();
  await expect(page.getByTestId("settings-section-remote-control")).toHaveCount(0);
  const probesAfterOff = calls.filter((call) => call.name === "plugin.remote_ctrl.capabilities").length;
  await page.waitForTimeout(1500);
  expect(calls.filter((call) => call.name === "plugin.remote_ctrl.capabilities").length).toBe(probesAfterOff);

  await page.getByTestId("settings-nav-plugins").click();
  await page.getByTestId(`plugin-toggle-${REMOTE_CONTROL}`).click();
  await page.getByTestId("settings-nav-machines").click();
  await expect(page.getByTestId("settings-section-remote-control")).toBeVisible();
  await expect.poll(() => calls.filter((call) => call.name === "plugin.remote_ctrl.capabilities").length)
    .toBeGreaterThan(probesAfterOff);

  // Never an unscoped plugin call on the relay, at any point.
  expect(pluginCalls(calls).filter((call) => call.scope === "hub")).toEqual([]);
});

test("relay expanded card bodies follow the picked machine, including a switch while open", async ({ page }) => {
  test.skip(isMobile(), "desktop settings");
  const { calls } = await relaySetup(page);

  const pickMachine = async (value: string) => {
    const select = page.getByTestId("plugins-machine-select");
    await expect(select).toBeEnabled();
    await select.click();
    await page.locator(`[data-value="${value}"]`).click();
  };
  const bodyCalls = (scope: string, name: string) => calls.filter((call) => call.name === name && call.scope === scope);

  await page.goto("/settings", { waitUntil: "domcontentloaded" });
  await page.getByTestId("settings-nav-plugins").click();
  await pickMachine("i2");
  await expect.poll(() => calls.some((call) => call.name === "plugins.list" && call.scope === "i2")).toBe(true);

  // Summary probes speak to i2; the expanded bodies must speak to i2 as well,
  // never to the hub-local fallback and never unscoped on the hub route.
  await page.getByTestId("settings-nav-machines").click();
  await expect(page.getByTestId("settings-section-agent-net-summary")).toBeVisible();
  await page.getByTestId("settings-section-agent-net-toggle").click();
  await expect(page.getByTestId("agent-net-section")).toBeVisible();
  await expect.poll(() => bodyCalls("i2", "plugin.agent_net.status").length).toBeGreaterThan(0);
  expect(bodyCalls("i2", "plugin.agent_net.status").every((call) => call.input.instanceId === "i2")).toBe(true);
  expect(bodyCalls("i2", "plugin.agent_net.peers.list").every((call) => call.input.instanceId === "i2")).toBe(true);
  expect(bodyCalls("i2", "plugin.agent_net.invitations.list").every((call) => call.input.instanceId === "i2")).toBe(true);

  await page.getByTestId("settings-section-remote-control-toggle").click();
  await expect.poll(() => bodyCalls("i2", "plugin.remote_ctrl.capabilities").length).toBeGreaterThan(1);
  expect(bodyCalls("i2", "plugin.remote_ctrl.capabilities").every((call) => call.input.instanceId === "i2")).toBe(true);
  expect(bodyCalls("i2", "plugin.remote_ctrl.policy.get").every((call) => call.input.instanceId === "i2")).toBe(true);
  expect(bodyCalls("i2", "plugin.remote_ctrl.policy.get").length).toBeGreaterThan(0);

  await page.getByTestId("settings-nav-usage").click();
  await page.getByTestId("settings-section-usage-dashboard-toggle").click();
  await expect.poll(() => bodyCalls("i2", "plugin.usage.history").length).toBeGreaterThan(1);
  expect(bodyCalls("i2", "plugin.usage.history").every((call) => call.input.instanceId === "i2")).toBe(true);

  // Switching machines while a body is open re-targets it: new reads name the
  // new machine, and the previous machine's busy/loaded state does not bleed.
  await page.getByTestId("settings-nav-machines").click();
  await page.getByTestId("settings-section-agent-net-toggle").click();
  await expect(page.getByTestId("agent-net-section")).toBeVisible();
  const i2StatusBefore = bodyCalls("i2", "plugin.agent_net.status").length;
  await page.getByTestId("settings-nav-plugins").click();
  await pickMachine("i1");
  await expect.poll(() => bodyCalls("i1", "plugin.agent_net.status").length).toBeGreaterThan(0);
  expect(bodyCalls("i1", "plugin.agent_net.status").every((call) => call.input.instanceId === "i1")).toBe(true);
  expect(bodyCalls("i1", "plugin.agent_net.peers.list").every((call) => call.input.instanceId === "i1")).toBe(true);
  expect(bodyCalls("i1", "plugin.agent_net.invitations.list").every((call) => call.input.instanceId === "i1")).toBe(true);
  // After the switch, no fresh body read for the old machine is issued.
  await page.waitForTimeout(600);
  expect(bodyCalls("i2", "plugin.agent_net.status").length).toBe(i2StatusBefore);

  // Still never an unscoped plugin call on the hub route.
  expect(pluginCalls(calls).filter((call) => call.scope === "hub")).toEqual([]);
});

test("a cold local /settings hot-syncs an external plugin toggle without a refresh", async ({ page, hub }) => {
  test.skip(isMobile(), "desktop settings");
  const agentNetProbes = () => hub.calls.filter((call) => call.name.startsWith("plugin.agent_net.")).length;

  // Cold direct entry: no workbench was ever mounted on this page, so nothing
  // has subscribed the realtime socket yet. The catalogue still lands first
  // and the three cards appear.
  await page.goto("/settings", { waitUntil: "domcontentloaded" });
  await page.getByTestId("settings-nav-machines").click();
  await expect(page.getByTestId("settings-section-agent-net-toggle")).toBeVisible();
  await expect.poll(() => agentNetProbes()).toBeGreaterThan(0);

  // Another client turns the block off: the card leaves at once on this page
  // (no refresh) and the summary probes go quiet with it.
  hub.setPluginEnabled("plugin-agent-net", false);
  await expect(page.getByTestId("settings-section-agent-net-toggle")).toHaveCount(0);
  const probesAfterOff = agentNetProbes();
  await page.waitForTimeout(1500);
  expect(agentNetProbes()).toBe(probesAfterOff);

  // Turning it back on restores the card and its probes on the same page.
  hub.setPluginEnabled("plugin-agent-net", true);
  await expect(page.getByTestId("settings-section-agent-net-toggle")).toBeVisible();
  await expect.poll(() => agentNetProbes()).toBeGreaterThan(probesAfterOff);

  // The same-page toggle still works after the external round-trip.
  await page.getByTestId("settings-nav-plugins").click();
  await page.getByTestId("plugin-toggle-plugin-agent-net").click();
  await expect.poll(() => hub.calls.some((call) => call.name === "plugins.set" && call.input.pluginId === "plugin-agent-net" && call.input.enabled === false)).toBe(true);
  await page.getByTestId("settings-nav-machines").click();
  await expect(page.getByTestId("settings-section-agent-net-toggle")).toHaveCount(0);
});

test("external plugin off moves focus out of the removed card instead of dropping it to the body", async ({ page, hub }) => {
  test.skip(isMobile(), "desktop settings");
  const agentNetProbes = () => hub.calls.filter((call) => call.name.startsWith("plugin.agent_net.")).length;
  const focusedTestId = () => page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    return el?.getAttribute?.("data-test") ?? el?.tagName ?? "none";
  });
  const machineToggles = () => page.evaluate(() => [...document.querySelectorAll('[data-test^="settings-section-"][data-test$="-toggle"]')].filter((el) => {
    const panel = el.closest('[data-test="settings-panel-machines"]');
    const r = (el as HTMLElement).getBoundingClientRect();
    return Boolean(panel) && !panel.hasAttribute("hidden") && r.width > 0 && r.height > 0;
  }).map((el) => el.getAttribute("data-test")));

  await page.goto("/settings", { waitUntil: "domcontentloaded" });
  await page.getByTestId("settings-nav-machines").click();
  await expect(page.getByTestId("settings-section-agent-net-toggle")).toBeVisible();
  await expect.poll(() => agentNetProbes()).toBeGreaterThan(0);

  // Focus rests on the card's own toggle, then the block goes off elsewhere.
  await page.getByTestId("settings-section-agent-net-toggle").focus();
  await expect.poll(async () => (await focusedTestId()) === "settings-section-agent-net-toggle").toBe(true);
  hub.setPluginEnabled("plugin-agent-net", false);
  await expect(page.getByTestId("settings-section-agent-net-toggle")).toHaveCount(0);
  const probesAfterOff = agentNetProbes();
  await page.waitForTimeout(300);
  // Focus must land on a surviving card's toggle in the same group — never BODY.
  expect(await focusedTestId()).not.toBe("BODY");
  expect(await focusedTestId()).toBe("settings-section-remote-control-toggle");
  await page.waitForTimeout(1200);
  expect(agentNetProbes()).toBe(probesAfterOff);

  // Re-enabling must not steal focus back.
  hub.setPluginEnabled("plugin-agent-net", true);
  await expect(page.getByTestId("settings-section-agent-net-toggle")).toBeVisible();
  await page.waitForTimeout(300);
  expect(await focusedTestId()).toBe("settings-section-remote-control-toggle");

  // Focus inside the expanded body is rescued the same way.
  await page.getByTestId("settings-section-agent-net-toggle").click();
  await expect(page.getByTestId("agent-net-section")).toBeVisible();
  // The refresh button is always rendered inside the expanded body (the
  // create-invite button only exists once peers have loaded).
  await page.getByTestId("agent-net-refresh").focus();
  await expect.poll(async () => (await focusedTestId()) === "agent-net-refresh").toBe(true);
  hub.setPluginEnabled("plugin-agent-net", false);
  await expect(page.getByTestId("settings-section-agent-net-toggle")).toHaveCount(0);
  await page.waitForTimeout(300);
  expect(await focusedTestId()).not.toBe("BODY");
  expect(await focusedTestId()).toBe("settings-section-remote-control-toggle");
  expect(await machineToggles()).toEqual(["settings-section-remote-control-toggle"]);

  // Focus on the group nav (outside every card) is left exactly where it was.
  await page.getByTestId("settings-nav-machines").focus();
  await expect.poll(async () => (await focusedTestId()) === "settings-nav-machines").toBe(true);
  hub.setPluginEnabled("plugin-agent-net", true);
  await expect(page.getByTestId("settings-section-agent-net-toggle")).toBeVisible();
  await page.waitForTimeout(300);
  expect(await focusedTestId()).toBe("settings-nav-machines");
  hub.setPluginEnabled("plugin-agent-net", false);
  await expect(page.getByTestId("settings-section-agent-net-toggle")).toHaveCount(0);
  await page.waitForTimeout(300);
  expect(await focusedTestId()).toBe("settings-nav-machines");
});

test("expanded card toggle focus is rescued when the block goes off (F1)", async ({ page, hub }) => {
  test.skip(isMobile(), "desktop settings");
  const focusedTestId = () => page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    return el?.getAttribute?.("data-test") ?? el?.tagName ?? "none";
  });
  await page.goto("/settings", { waitUntil: "domcontentloaded" });
  await page.getByTestId("settings-nav-machines").click();
  await expect(page.getByTestId("settings-section-agent-net-toggle")).toBeVisible();
  // Expand the Agent Net card (real click) and put focus back on its own
  // toggle — distinct from a collapsed-card toggle and from body focus.
  await page.getByTestId("settings-section-agent-net-toggle").click();
  await expect(page.getByTestId("agent-net-section")).toBeVisible();
  await page.getByTestId("settings-section-agent-net-toggle").focus();
  await expect.poll(async () => (await focusedTestId()) === "settings-section-agent-net-toggle").toBe(true);
  hub.setPluginEnabled("plugin-agent-net", false);
  await expect(page.getByTestId("settings-section-agent-net-toggle")).toHaveCount(0);
  await page.waitForTimeout(300);
  expect(await focusedTestId()).not.toBe("BODY");
  expect(await focusedTestId()).toBe("settings-section-remote-control-toggle");
});

test("focus returns to the general nav when the whole machines group disappears (F2)", async ({ page, hub }) => {
  test.skip(isMobile(), "desktop settings");
  const focusedTestId = () => page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    return el?.getAttribute?.("data-test") ?? el?.tagName ?? "none";
  });
  await page.goto("/settings", { waitUntil: "domcontentloaded" });
  await page.getByTestId("settings-nav-machines").click();
  await expect(page.getByTestId("settings-section-agent-net-toggle")).toBeVisible();
  await expect(page.getByTestId("settings-section-remote-control-toggle")).toBeVisible();
  // Empty the group from the top: remote-control off first, then focus the
  // last remaining card and stop Agent Net too. Without pairing capability
  // the machines group and its nav vanish with the last card.
  hub.setPluginEnabled("plugin-remote-control", false);
  await expect(page.getByTestId("settings-section-remote-control-toggle")).toHaveCount(0);
  await page.getByTestId("settings-section-agent-net-toggle").focus();
  await expect.poll(async () => (await focusedTestId()) === "settings-section-agent-net-toggle").toBe(true);
  hub.setPluginEnabled("plugin-agent-net", false);
  await expect(page.getByTestId("settings-section-agent-net-toggle")).toHaveCount(0);
  await page.waitForTimeout(300);
  // No empty-group nav is retained, nothing crosses to the usage card, and
  // focus is not dropped: it lands on the surviving general nav (the group
  // fallback the page applies when a group disappears).
  await expect(page.getByTestId("settings-nav-machines")).toHaveCount(0);
  expect(await focusedTestId()).not.toBe("BODY");
  expect(await focusedTestId()).toBe("settings-nav-general");
  // Usage group nav still exists untouched (the fallback did not stop there).
  await expect(page.getByTestId("settings-nav-usage")).toBeVisible();
});

test("a local /settings waits for the directory before probing", async ({ page }) => {
  test.skip(isMobile(), "desktop settings");
  const events: string[] = [];
  let release = (): void => {};
  let released = false;
  const gate = new Promise<void>((resolve) => { release = () => { released = true; resolve(); }; });
  await page.route("**/api/rpc", async (route, request) => {
    const body = JSON.parse(request.postData() ?? "{}") as { name?: string };
    const name = body.name ?? "";
    if (name === "plugins.list") {
      events.push(name);
      await gate;
    } else if (name.startsWith("plugin.agent_net.") || name.startsWith("plugin.remote_ctrl.") || name.startsWith("plugin.usage.")) {
      events.push(name);
    }
    return route.fallback();
  });

  await page.goto("/settings", { waitUntil: "domcontentloaded" });
  await page.getByTestId("settings-nav-machines").click();
  // The page asks for the catalogue itself (a fresh load has no workbench to
  // fetch it), and asks for no status before that answer lands.
  await expect.poll(() => events.includes("plugins.list")).toBe(true);
  await expect(page.getByTestId("settings-section-remote-control")).toHaveCount(0);
  expect(events.filter((name) => name.startsWith("plugin.agent_net.") || name.startsWith("plugin.remote_ctrl.") || name.startsWith("plugin.usage."))).toEqual([]);
  expect(released).toBe(false);

  release();
  await expect(page.getByTestId("settings-section-remote-control")).toBeVisible();
  await expect.poll(() => events.some((name) => name === "plugin.remote_ctrl.capabilities")).toBe(true);
  // Nothing was probed before the directory answered.
  expect(events.indexOf("plugins.list")).toBeLessThan(events.findIndex((name) => name.startsWith("plugin.")));
});
