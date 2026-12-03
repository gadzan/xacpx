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
}

async function installSwitchRoutes(page: Page): Promise<SwitchHarness> {
  const harness: SwitchHarness = { promptRequests: [], cancelRequests: [], switchRequests: [], pending: undefined, nextRevision: 1 };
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
      await result({ agents: [{ name: "codex", driver: "codex" }, { name: "claude", driver: "claude" }] });
      return;
    }
    if (type === "control.agents.capabilities.get") {
      const agent = payload.agent === "claude" ? "claude" : "codex";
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
      harness.pending = { target: payload.target as SwitchTargetDto, revision: harness.nextRevision++, clearEpoch: 0, createdAt: new Date().toISOString() };
      await result({ pending: harness.pending });
      return;
    }
    if (type === "control.session.switch.cancel") {
      harness.cancelRequests.push(payload);
      const revision = payload.controlRevision;
      if (revision === 1) {
        harness.pending = { target: { agent: "codex", model: "gpt-5.2" }, revision: 2, clearEpoch: 0, createdAt: new Date().toISOString() };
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
  await expect(page.getByTestId("seamless-switch-panel")).toBeVisible();
  await page.getByTestId("seamless-switch-agent").selectOption("claude");
  await expect(page.getByTestId("seamless-switch-model")).toHaveValue("sonnet");
  await page.getByTestId("model-picker-effort").fill("high");
  await page.getByTestId("apply-seamless-switch").click();
}

test.describe("seamless in-conversation switch", () => {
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
    await expect(page.getByTestId("pending-switch")).toBeVisible();
    await page.getByTestId("composer-send").click();
    await expect.poll(() => harness.promptRequests.length).toBe(1);
    hub.send({ kind: "control-event", instanceId, event: { type: "turn-started", chatKey: "relay:e2e", sessionAlias: alias, startedAt: Date.now() } });
    await expect(page.getByTestId("pending-switch")).toHaveCount(0);
    hub.send({ kind: "control-event", instanceId, event: { type: "turn-output", chatKey: "relay:e2e", sessionAlias: alias, chunk: "second reply" } });
    hub.send({ kind: "control-event", instanceId, event: { type: "turn-finished", chatKey: "relay:e2e", sessionAlias: alias, ok: true, text: "second reply" } });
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
