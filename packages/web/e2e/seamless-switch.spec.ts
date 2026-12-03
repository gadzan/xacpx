import { test, expect, loginAndShowInstances } from "./fixtures";
import type { Page } from "@playwright/test";
import type { SwitchIntentDto, SwitchTargetDto } from "@ganglion/xacpx-relay-protocol";

const instanceId = "i1";
const alias = "demo";
const target: SwitchTargetDto = { agent: "claude", model: "sonnet", effort: "high" };

interface SwitchHarness {
  promptRequests: Array<Record<string, unknown>>;
  cancelRequests: Array<Record<string, unknown>>;
  switchRequests: Array<Record<string, unknown>>;
  pending: SwitchIntentDto | undefined;
  nextRevision: number;
  releaseFirstSet?: () => void;
}

async function installSwitchRoutes(page: Page, options: { deferFirstSet?: boolean; remoteMachine?: boolean } = {}): Promise<SwitchHarness> {
  const harness: SwitchHarness = { promptRequests: [], cancelRequests: [], switchRequests: [], pending: undefined, nextRevision: 1 };
  if (options.remoteMachine) {
    await page.route("**/api/instances", async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ instances: [
        { id: "i1", name: "e2e-pc", online: true, lastSeenAt: null, capabilities: [] },
        { id: "i2", name: "e2e-mac", online: true, lastSeenAt: null, capabilities: [] },
      ] }) });
    });
  }
  await page.route("**/api/instances/i1/rpc", async (route) => {
    const body = route.request().postDataJSON() as { type?: string; payload?: Record<string, unknown> };
    const type = body.type ?? "";
    const payload = body.payload ?? {};
    const result = async (value: unknown) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ result: value }) });
    if (type === "control.sessions.list") {
      await result({ sessions: [{ alias, agent: "codex", workspace: "/w", transportSession: "t1", running: true, archived: false, ...(harness.pending ? { pendingSwitch: harness.pending } : {}) }], hasMore: false });
      return;
    }
    if (type === "control.agents.list") {
      await result({ agents: payload.instanceId === "i2"
        ? [{ name: "remote-claude", driver: "claude" }]
        : [{ name: "codex", driver: "codex" }, { name: "claude", driver: "claude" }] });
      return;
    }
    if (type === "control.agents.capabilities.get") {
      const agent = payload.agent === "claude" || payload.agent === "remote-claude" ? "claude" : "codex";
      await result({
        status: "ready",
        models: [{ modelId: agent === "claude" ? "sonnet" : "gpt-5", name: agent === "claude" ? "Sonnet" : "GPT-5", source: "adapter" }],
        suggestions: [], efforts: { status: "unavailable" }, effect: { kind: "default" }, source: "runtime",
        appliedModelId: agent === "claude" ? "sonnet" : "gpt-5", fetchedAt: new Date().toISOString(),
      });
      return;
    }
    if (type === "control.session.model.get") {
      await result({ current: "gpt-5", available: ["gpt-5", "sonnet"] });
      return;
    }
    if (type === "control.session.effort.get") {
      await result({ current: "medium", available: ["low", "medium", "high"] });
      return;
    }
    if (type === "control.session.switch.set") {
      harness.switchRequests.push(payload);
      const revision = harness.nextRevision++;
      const pending = { target: payload.target as SwitchTargetDto, revision, clearEpoch: 0, createdAt: new Date().toISOString() };
      harness.pending = pending;
      if (options.deferFirstSet && harness.switchRequests.length === 1) {
        let release!: () => void;
        const gate = new Promise<void>((resolve) => { release = resolve; });
        harness.releaseFirstSet = release;
        await gate;
      }
      await result({ pending });
      return;
    }
    if (type === "control.session.switch.cancel") {
      harness.cancelRequests.push(payload);
      const revision = payload.controlRevision;
      if (revision === 1) {
        harness.pending = { target: { agent: "codex", model: "gpt-5.2" }, revision: 2, clearEpoch: 0, createdAt: new Date().toISOString() };
        harness.nextRevision = 3;
        await result({ cancelled: false, pending: harness.pending });
      } else {
        harness.pending = undefined;
        await result({ cancelled: true });
      }
      return;
    }
    if (type === "control.prompt") {
      harness.promptRequests.push(payload);
      await result({ ok: true });
      return;
    }
    await route.fallback();
  });
  await page.route("**/api/instances/i1/sessions/demo/messages*", async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("view") === "pending") {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ items: [] }) });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        hasMore: false,
        messages: [
          { id: 1, instanceId, sessionAlias: alias, direction: "out", text: "first reply", createdAt: "2026-12-03T00:00:00.000Z" },
          {
            id: 2, instanceId, sessionAlias: alias, direction: "out", text: "INTERNAL HANDOFF MUST NOT RENDER", createdAt: "2026-12-03T00:00:01.000Z",
            agentSwitch: { switchId: "switch-e2e", fromTarget: { agent: "codex", model: "gpt-5" }, toTarget: target, handoffMode: "full", clearEpoch: 0, resumeUsed: false },
          },
          {
            id: 3, instanceId, sessionAlias: alias, direction: "out", text: "second reply", createdAt: "2026-12-03T00:00:02.000Z",
            structured: {
              turnStatus: "done",
              parts: [
                { type: "text", text: "before\n\n" },
                { type: "tool", step: { toolCallId: "send-1", toolName: "agent_send", kind: "other", status: "success", title: "agent_send", agentMessageId: "m1" } },
                { type: "text", text: "second reply" },
              ],
            },
          },
          {
            id: 4, instanceId, sessionAlias: alias, direction: "out", text: "hello m1", createdAt: "2026-12-03T00:00:03.000Z",
            structured: {
              agentMessage: {
                kind: "agent_message", direction: "sent", messageId: "m1", conversationId: "conv-peer",
                peer: { handle: "agent:node_2:endpoint_b", displayName: "Worker B", agent: "codex" },
                content: "hello m1", createdAt: 1796265600000, status: "sent",
              },
            },
          },
        ],
      }),
    });
  });
  return harness;
}

async function openSession(page: Page): Promise<void> {
  await loginAndShowInstances(page);
  await page.locator('[data-test="session-row"]').first().locator('[data-test="session-name"]').evaluate((el) => (el as HTMLElement).click());
  await expect(page.locator("form textarea")).toBeVisible();
  await page.locator("form textarea").fill("hello");
}

async function registerClaudeSwitch(page: Page): Promise<void> {
  await page.getByTestId("seamless-switch-button").click();
  const panel = page.getByTestId("seamless-switch-panel");
  await expect(panel).toBeVisible();
  await expect.poll(() => panel.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    return rect.top >= 0 && rect.left >= 0 && rect.bottom <= window.innerHeight + 1 && rect.right <= window.innerWidth + 1;
  })).toBe(true);
  const agent = page.getByTestId("seamless-switch-agent");
  await agent.focus();
  await page.keyboard.press("ArrowDown");
  await expect(agent).toHaveValue("claude");
  const model = page.getByTestId("seamless-switch-model");
  await expect(model).toHaveValue("sonnet");
  await agent.focus();
  await page.keyboard.press("Tab");
  await expect(model).toBeFocused();
  await model.click();
  await page.getByTestId("model-picker-search").fill("sonnet");
  await page.getByTestId("model-option").click();
  // Escape closes the nested model list first, never the owned switch form.
  await model.click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("seamless-switch-panel")).toBeVisible();
  await expect(page.getByTestId("seamless-switch-model-list")).toHaveCount(0);
  await page.getByTestId("model-picker-effort").fill("high");
  await page.getByTestId("apply-seamless-switch").click();
}

test.describe("seamless in-conversation switch", () => {
  test("selects a remote execution machine, loads its open Agents, and returns to the owner explicitly", async ({ page }) => {
    const harness = await installSwitchRoutes(page, { remoteMachine: true });
    await openSession(page);
    await page.getByTestId("seamless-switch-button").click();
    const panel = page.getByTestId("seamless-switch-panel");
    await expect(panel).toBeVisible();
    const machine = page.getByTestId("seamless-switch-machine");
    await expect(machine.locator("option")).toHaveCount(2);
    await expect(machine.locator("option")).toContainText(["This machine · e2e-pc", "e2e-mac"]);
    await machine.selectOption("i2");
    await expect(page.getByTestId("seamless-switch-agent")).toHaveValue("remote-claude");
    await expect(page.getByTestId("seamless-switch-model")).toHaveValue("sonnet");
    await expect.poll(() => panel.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const apply = el.querySelector('[data-test="apply-seamless-switch"]')!.getBoundingClientRect();
      return rect.top >= 0 && rect.left >= 0 && rect.bottom <= window.innerHeight + 1 && rect.right <= window.innerWidth + 1
        && apply.top >= 0 && apply.bottom <= window.innerHeight + 1;
    })).toBe(true);
    await page.getByTestId("apply-seamless-switch").click();
    await expect.poll(() => harness.switchRequests.length).toBe(1);
    expect(harness.switchRequests[0]?.target).toMatchObject({ instanceId: "i2", agent: "remote-claude", model: "sonnet" });
    await expect(page.getByTestId("pending-switch")).toContainText("e2e-mac");

    await page.getByTestId("seamless-switch-button").click();
    await page.getByTestId("seamless-switch-machine").selectOption("");
    await expect(page.getByTestId("seamless-switch-agent")).toHaveValue("codex");
    await page.getByTestId("seamless-switch-model").fill("gpt-5.2");
    await page.getByTestId("apply-seamless-switch").click();
    await expect.poll(() => harness.switchRequests.length).toBe(2);
    expect(harness.switchRequests[1]?.target).toMatchObject({ instanceId: "i1", agent: "codex" });
  });

  test("an out-of-order older Set response cannot roll back the newer revision", async ({ page }) => {
    const harness = await installSwitchRoutes(page, { deferFirstSet: true });
    await openSession(page);
    await registerClaudeSwitch(page);
    await registerClaudeSwitch(page);
    await expect(page.getByTestId("pending-switch")).toBeVisible();
    harness.releaseFirstSet?.();
    await page.waitForTimeout(300);
    await expect.poll(() => harness.switchRequests.length).toBe(2);
    await page.getByTestId("cancel-pending-switch").click();
    await expect.poll(() => harness.cancelRequests.length).toBe(1);
    expect(harness.cancelRequests[0]?.controlRevision).toBe(2);
  });

  test("a Direct Bot header trigger opens a viewport-safe, hit-testable panel at the top edge", async ({ page }) => {
    const bot = { id: "b1", name: "Direct Bot", agent: "codex", workspace: "repo", enabled: true, profileRevision: 1, createdAt: "2026-12-03T00:00:00.000Z", updatedAt: "2026-12-03T00:00:00.000Z" };
    await page.addInitScript(() => localStorage.setItem("relay-locale", "en"));
    await page.route("**/api/instances/i1/rpc", async (route) => {
      const { type } = route.request().postDataJSON();
      let result: unknown;
      switch (type) {
        case "control.bots.list": result = { bots: [bot] }; break;
        case "control.bots.get": result = { bot }; break;
        case "control.agents.list": result = { agents: [{ name: "codex", driver: "codex" }, { name: "claude", driver: "claude" }] }; break;
        case "control.agents.capabilities.get": result = { status: "ready", models: [{ modelId: "gpt-5", name: "GPT-5", source: "adapter" }], suggestions: [], efforts: { status: "unavailable" }, effect: { kind: "default" }, source: "runtime", appliedModelId: "gpt-5", fetchedAt: new Date().toISOString() }; break;
        case "control.conversations.list": result = { conversations: [{ id: "c1", kind: "bot", title: bot.name, botIds: [bot.id], defaultTopicId: "t1", createdAt: bot.createdAt, updatedAt: bot.updatedAt }] }; break;
        case "control.topics.list": result = { topics: [{ id: "t1", conversationId: "c1", title: "Default", status: "active", defaultDirect: true, createdAt: bot.createdAt, updatedAt: bot.updatedAt }] }; break;
        case "control.conversation.history": result = { conversationId: "c1", topicId: "t1", messages: [], hasMoreBefore: false, hasMoreAfter: false }; break;
        case "control.conversation.timeline": result = { conversationId: "c1", topicId: "t1", entries: [], oldestSeq: 0, newestSeq: 0, hasMoreBefore: false, hasMoreAfter: false }; break;
        case "control.runs.list": result = { runs: [] }; break;
        default: return route.fallback();
      }
      await route.fulfill({ json: { result } });
    });
    await loginAndShowInstances(page);
    await page.getByTestId("instance-nav-bots").click();
    await page.getByTestId("bot-row").first().getByRole("button").first().click();
    await expect(page.locator('textarea[role="combobox"]')).toBeEnabled();
    await page.locator('[data-test="seamless-switch-button"]:visible').first().click();
    const panel = page.getByTestId("seamless-switch-panel");
    await expect(panel).toBeVisible();
    await expect.poll(() => panel.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + Math.min(rect.height / 2, 24));
      return rect.top >= 0 && rect.left >= 0 && rect.bottom <= window.innerHeight + 1 && rect.right <= window.innerWidth + 1 && !!hit && (hit === el || el.contains(hit));
    })).toBe(true);
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
  });

  test("registers without interrupting streaming, CAS-cancels safely, then draws the switch boundary", async ({ page, hub }) => {
    const harness = await installSwitchRoutes(page);
    await openSession(page);

    hub.send({ kind: "control-event", instanceId, event: { type: "turn-started", chatKey: "relay:e2e", sessionAlias: alias, startedAt: Date.now() } });
    hub.send({ kind: "control-event", instanceId, event: { type: "turn-output", chatKey: "relay:e2e", sessionAlias: alias, chunk: "still streaming" } });
    await expect(page.getByTestId("msg-streaming")).toContainText("still streaming");

    await registerClaudeSwitch(page);
    await expect(page.getByTestId("pending-switch")).toContainText("claude · sonnet · high");
    await expect(page.getByTestId("msg-streaming")).toContainText("still streaming");
    expect(harness.cancelRequests).toHaveLength(0);

    // Revision 1 lost to a newer selection: the UI adopts revision 2, never erases it.
    await page.getByTestId("cancel-pending-switch").click();
    await expect(page.getByTestId("pending-switch")).toContainText("codex · gpt-5.2");
    expect(harness.cancelRequests[0]?.controlRevision).toBe(1);
    await page.getByTestId("cancel-pending-switch").click();
    await expect(page.getByTestId("pending-switch")).toHaveCount(0);
    expect(harness.cancelRequests[1]?.controlRevision).toBe(2);

    await registerClaudeSwitch(page);
    await expect.poll(() => harness.switchRequests.length).toBe(2);
    await expect(page.getByTestId("pending-switch")).toBeVisible();
    await page.getByTestId("composer-send").click();
    await expect.poll(() => harness.promptRequests.length).toBe(1);
    hub.send({ kind: "control-event", instanceId, event: { type: "turn-started", chatKey: "relay:e2e", sessionAlias: alias, startedAt: Date.now() } });
    // Starting the consuming turn does not itself prove settlement. The intent
    // stays visible/cancellable until the matching successful finish.
    await expect(page.getByTestId("pending-switch")).toBeVisible();
    hub.send({ kind: "control-event", instanceId, event: { type: "turn-output", chatKey: "relay:e2e", sessionAlias: alias, chunk: "second reply" } });
    hub.send({ kind: "control-event", instanceId, event: { type: "turn-finished", chatKey: "relay:e2e", sessionAlias: alias, ok: true, text: "second reply", consumedRevision: harness.pending?.revision, effectiveTarget: target } });
    await expect(page.getByTestId("pending-switch")).toHaveCount(0);
    await expect(page.getByTestId("msg-agent-switch")).toContainText("codex · gpt-5");
    await expect(page.getByTestId("msg-agent-switch")).toContainText("claude · sonnet · high");
    await expect(page.locator("body")).not.toContainText("INTERNAL HANDOFF");
    // The existing OMP agent_send capsule still folds into its own turn and
    // expands in place; the new boundary row neither steals nor duplicates it.
    await expect(page.getByTestId("agent-message-card")).toHaveCount(0);
    await page.getByTestId("turn-peer-summary").click();
    await expect(page.getByTestId("msg-out").getByTestId("turn-agent-message")).toContainText("hello m1");
    await expect(page.getByTestId("agent-message-card")).toHaveCount(1);
  });
});
