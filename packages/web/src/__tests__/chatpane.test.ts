import { setActivePinia, createPinia } from "pinia";
import { mount } from "@vue/test-utils";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { i18n } from "../i18n";

vi.mock("../api/client", () => ({
  ApiError: class extends Error { constructor(public code: string, public status: number) { super(code); } },
  api: { get: vi.fn(), rpc: vi.fn() },
}));
// ChatPane mounts MessageList → AgentIcon → the brand-SVG bundle, which Node cannot
// open on some Windows boxes (EPERM). Stub it like the other transcript tests do.
vi.mock("../lib/agent-icons", () => ({ agentIconSvg: () => null }));

import ChatPane from "../components/ChatPane.vue";
import { api } from "../api/client";
import { useChatStore } from "../stores/chat";
import { useInstancesStore } from "../stores/instances";
import { useFilesStore } from "../stores/files";
import { useComposerStore } from "../stores/composer";

beforeEach(() => setActivePinia(createPinia()));
afterEach(() => { i18n.global.locale.value = "en"; });

function seedInstance() {
  const instances = useInstancesStore();
  instances.instances.push({
    id: "i1", name: "prod-box", online: true, lastSeenAt: null,
    sessions: [{ alias: "backend", agent: "codex", workspace: "gaia" }],
    agents: [], workspaces: [], agentCatalog: [],
  } as never);
}

it("renders workspace, instance and agent context chips for the current session", async () => {
  seedInstance();
  const chat = useChatStore();
  chat.select("i1", "backend");
  const w = mount(ChatPane);
  await w.vm.$nextTick();
  expect(w.find('[data-test="ctx-chip-workspace"]').text()).toContain("gaia");
  expect(w.find('[data-test="ctx-chip-instance"]').text()).toContain("prod-box");
  expect(w.find('[data-test="ctx-chip-agent"]').text()).toContain("codex");
});

it("clicking the workspace chip emits show-files", async () => {
  seedInstance();
  const chat = useChatStore();
  chat.select("i1", "backend");
  const w = mount(ChatPane);
  await w.vm.$nextTick();
  await w.find('[data-test="ctx-chip-workspace"]').trigger("click");
  expect(w.emitted("show-files")).toBeTruthy();
});

it("renders a git summary chip and clicking it opens the Changes tab", async () => {
  seedInstance();
  const chat = useChatStore();
  const files = useFilesStore();
  chat.select("i1", "backend");
  const w = mount(ChatPane);
  await w.vm.$nextTick();
  // Set after mount so the immediate watch (which clears it via the mocked rpc)
  // doesn't overwrite our fixture. The pane reads its own workspace's entry, so
  // the fixture goes into that key (see files.gitSummaryByKey).
  files.gitSummaryByKey["i1\0gaia"] = { workspace: "gaia", changedCount: 3 };
  await w.vm.$nextTick();
  const chip = w.find('[data-test="git-summary"]');
  expect(chip.exists()).toBe(true);
  expect(chip.text()).toContain("3 changed");
  await chip.trigger("click");
  expect(files.tab).toBe("changes");
  expect(w.emitted("show-files")).toBeTruthy();
});

it("split column: swaps the 44px header for the shared 28px strip", async () => {
  seedInstance();
  const chat = useChatStore();
  chat.select("i1", "backend");
  // The scoped pane loads its own transcript on mount; the api mock resolves nothing.
  vi.mocked(api.get).mockResolvedValue({ messages: [], hasMore: false } as never);
  vi.mocked(api.rpc).mockResolvedValue({ workspace: "gaia", files: [], diff: "", truncated: false } as never);
  const w = mount(ChatPane, {
    props: { instanceId: "i1", sessionAlias: "backend", paneMode: "split", splitCompactHeader: true },
  });
  await w.vm.$nextTick();
  // No 44px glass header and no duplicate title: the workbench's 34px identity
  // row already names the column, and this row is metadata only.
  expect(w.find("[data-conversation-header]").exists()).toBe(false);
  expect(w.find("h1").exists()).toBe(false);
  const strip = w.find('[data-test="split-context-strip"]');
  expect(strip.exists()).toBe(true);
  // Same chips, same test ids, inside the shared strip.
  expect(strip.find('[data-test="ctx-chip-workspace"]').text()).toContain("gaia");
  expect(strip.find('[data-test="ctx-chip-instance"]').text()).toContain("prod-box");
  expect(strip.find('[data-test="ctx-chip-agent"]').text()).toContain("codex");
  // Every chip is the shared 20px micro-chip, so Bot and Session rows match.
  expect(strip.find('[data-test="ctx-chip-workspace"]').classes()).toContain("split-chip");
});

it("shows the thinking bubble in the transcript while a live turn is active (no composer HUD)", async () => {
  const chat = useChatStore();
  chat.select("i1", "backend");
  chat.applyEvent({ kind: "control-event", instanceId: "i1", event: { type: "turn-started", chatKey: "c", sessionAlias: "backend" } } as never);
  const w = mount(ChatPane);
  await w.vm.$nextTick();
  // The status HUD is gone; the bubble lives in the transcript body (MessageList).
  expect(w.find('[data-test="turn-hud"]').exists()).toBe(false);
  expect(w.find('[data-test="hud-quip"]').exists()).toBe(false);
  expect(w.find('[data-test="live-working"]').exists()).toBe(true);
});

it("stacks plan and composer as document-flow layers (plan → input), no status HUD", async () => {
  seedInstance();
  const chat = useChatStore();
  chat.select("i1", "backend");
  chat.applyEvent({ kind: "control-event", instanceId: "i1", event: { type: "turn-started", chatKey: "c", sessionAlias: "backend" } } as never);
  chat.applyEvent({ kind: "control-event", instanceId: "i1", event: {
    type: "plan", sessionAlias: "backend",
    entries: [{ content: "a", status: "completed" }, { content: "b", status: "in_progress" }],
  } } as never);
  const w = mount(ChatPane);
  await w.vm.$nextTick();

  const area = w.find('[data-test="composer-area"]');
  expect(area.exists()).toBe(true);
  const stack = area.find('[data-test="composer-stack"]');
  expect(stack.exists()).toBe(true);
  expect(stack.classes()).toContain("composer-stack");
  expect(stack.classes()).not.toContain("absolute");

  // The status HUD layer is gone; the working quip now lives in the transcript.
  expect(stack.find('[data-test="turn-hud"]').exists()).toBe(false);
  const plan = stack.find('[data-test="plan-panel"]');
  expect(plan.exists()).toBe(true);
  expect(plan.classes()).toContain("stack-layer--plan");
  // Plan is now the topmost strip, so it no longer pulls up under a status layer.
  expect(plan.classes()).not.toContain("stack-layer--pull");
  expect(plan.classes()).not.toContain("shadow-e1");
  expect(plan.classes()).not.toContain("shadow-float");

  // DOM order: plan (middle) → composer (top). Composer still pulls under the plan.
  const stackEl = stack.element as HTMLElement;
  const planEl = plan.element as HTMLElement;
  const composerEl = stackEl.querySelector(".stack-layer--composer") as HTMLElement | null;
  expect(composerEl).toBeTruthy();
  expect(composerEl!.classList.contains("stack-layer--pull")).toBe(true);
  const kids = [...stackEl.children] as HTMLElement[];
  expect(kids.indexOf(planEl)).toBeLessThan(kids.indexOf(composerEl!));
});

it("stacks the pending-prompt queue as its own layer between plan and input", async () => {
  seedInstance();
  const chat = useChatStore();
  chat.select("i1", "backend");
  // Queue present without busy/plan: it alone must pull the composer up.
  chat.applyEvent({ kind: "control-event", instanceId: "i1", event: {
    type: "queue-updated", chatKey: "c", sessionAlias: "backend",
    items: [{ id: "q1", textPreview: "queued prompt", enqueuedAt: "t" }],
  } } as never);
  const w = mount(ChatPane);
  await w.vm.$nextTick();

  const stackEl = w.find('[data-test="composer-stack"]').element as HTMLElement;
  const queue = w.find('[data-test="queue-strip"]');
  expect(queue.exists()).toBe(true);
  expect(queue.classes()).toContain("stack-layer--queue");
  const composerEl = stackEl.querySelector(".stack-layer--composer") as HTMLElement;
  // Queue visible but no status/plan: the pull-up is driven by the queue alone.
  expect(composerEl.classList.contains("stack-layer--pull")).toBe(true);
  // DOM order keeps the layering: status → queue → composer.
  const kids = [...stackEl.children] as HTMLElement[];
  expect(kids.indexOf(queue.element as HTMLElement)).toBeLessThan(kids.indexOf(composerEl));
});

it("grouped sidebar: sleeping row lives only in groupArchived — avatar still shows its driver", async () => {
  // Production shape (grouped sidebar): archived rows are paged into
  // inst.groupArchived[*].sessions and stay OUT of inst.sessions. inst.agents is
  // not loaded. Only the row's own SessionDto.driver can drive the icon.
  const instances = useInstancesStore();
  instances.instances.push({
    id: "i1", name: "prod-box", online: true, lastSeenAt: null,
    sessions: [{ alias: "active", agent: "codex", workspace: "ws" }],
    groupArchived: {
      "workspace:ws": {
        sessions: [{ alias: "sleepy", agent: "my-kimi", driver: "kimi", workspace: "ws", archived: true }],
        loaded: true, hasMore: false, nextOffset: 1,
      },
    },
    agents: [], workspaces: [], agentCatalog: [],
  } as never);
  const chat = useChatStore();
  chat.select("i1", "sleepy");
  // The avatar rides the assistant bubble row — seed one so it renders.
  chat.messages.push({
    instanceId: "i1", sessionAlias: "sleepy", direction: "out",
    text: "hello", createdAt: new Date().toISOString(),
  } as never);
  const w = mount(ChatPane);
  await w.vm.$nextTick();
  const icon = w.find('[data-test="agent-icon"]');
  expect(icon.exists()).toBe(true);
  expect(icon.attributes("data-driver")).toBe("kimi");
});

it("flat sidebar: archiving the SELECTED session keeps the avatar driver through the real transition", async () => {
  // The full production sequence: row starts ACTIVE (archived:false) →
  // archiveSession RPC → optimistic archived flag → loadSessions replace whose
  // active-only page no longer contains the row → keep-rule retains it →
  // findSessionRow still resolves the open chat's driver.
  const instances = useInstancesStore();
  instances.instances.push({
    id: "i1", name: "prod-box", online: true, lastSeenAt: null,
    sessions: [{ alias: "main", agent: "my-kimi", driver: "kimi", workspace: "ws", transportSession: "t1", running: false, archived: false }],
    agents: [], workspaces: [], agentCatalog: [],
  } as never);
  const chat = useChatStore();
  chat.select("i1", "main");
  chat.messages.push({
    instanceId: "i1", sessionAlias: "main", direction: "out",
    text: "hello", createdAt: new Date().toISOString(),
  } as never);

  const rpc = vi.spyOn(api, "rpc").mockImplementation(async (_id: string, type: string) => {
    if (type === "control.sessions.archive") return {}; // connector returns {} — no row back
    if (type === "control.agents.list") return { agents: [] };
    // Post-archive refresh: active-only page WITHOUT the just-slept row.
    return {
      sessions: [{ alias: "other", agent: "codex", workspace: "ws2", transportSession: "t2", running: false, archived: false }],
      hasMore: false,
    };
  });
  await instances.archiveSession("i1", "main");
  rpc.mockRestore();

  // The optimistic flag + retain rule kept the selected row across the refresh…
  const kept = instances.byId("i1")!.sessions.find((s) => s.alias === "main");
  expect(kept?.archived).toBe(true);
  // …and findSessionRow (what ChatPane resolves with) still yields the driver.
  expect(instances.findSessionRow("i1", "main")?.driver).toBe("kimi");

  const w = mount(ChatPane);
  await w.vm.$nextTick();
  const icon = w.find('[data-test="agent-icon"]');
  expect(icon.exists()).toBe(true);
  expect(icon.attributes("data-driver")).toBe("kimi");
});

it("flat sidebar: a failed archive rolls the optimistic archived flag back (transport throw)", async () => {
  const instances = useInstancesStore();
  instances.instances.push({
    id: "i1", name: "prod-box", online: true, lastSeenAt: null,
    sessions: [{ alias: "main", agent: "my-kimi", driver: "kimi", workspace: "ws", transportSession: "t1", running: false, archived: false }],
    agents: [], workspaces: [], agentCatalog: [],
  } as never);
  const rpc = vi.spyOn(api, "rpc").mockImplementation(async (_id: string, type: string) => {
    if (type === "control.sessions.archive") throw new Error("archive failed");
    if (type === "control.agents.list") return { agents: [] };
    return { sessions: [], hasMore: false };
  });
  await expect(instances.archiveSession("i1", "main")).rejects.toThrow("archive failed");
  rpc.mockRestore();
  // Rollback: the row stays active-looking so the sidebar doesn't grey a live session.
  expect(instances.byId("i1")!.sessions.find((s) => s.alias === "main")?.archived).toBe(false);
});

it("flat sidebar: a connector ErrorPayload (HTTP 200 {error:…}) archive also rolls back", async () => {
  // The control bridge wraps connector business errors as a RESOLVED {error:{code,
  // message}} payload — api.rpc does NOT reject. Only unwrap() surfaces it, so this
  // test locks that archiveSession routes through unwrap and the optimistic flag
  // still rolls back (the gap called out in #304 review round 3).
  const instances = useInstancesStore();
  instances.instances.push({
    id: "i1", name: "prod-box", online: true, lastSeenAt: null,
    sessions: [{ alias: "main", agent: "my-kimi", driver: "kimi", workspace: "ws", transportSession: "t1", running: false, archived: false }],
    agents: [], workspaces: [], agentCatalog: [],
  } as never);
  const rpc = vi.spyOn(api, "rpc").mockImplementation(async (_id: string, type: string) => {
    if (type === "control.sessions.archive") return { error: { code: "session-still-draining", message: "session \"main\" is still finishing a stopped turn; retry in a moment" } };
    if (type === "control.agents.list") return { agents: [] };
    return { sessions: [], hasMore: false };
  });
  await expect(instances.archiveSession("i1", "main")).rejects.toThrow("still finishing a stopped turn");
  // Assert BEFORE mockRestore: Vitest's mockRestore runs mockReset first, which
  // clears the call history — after restore, "not called" is vacuously true.
  // The follow-up refetch never ran (the RPC aborted before loadSessions).
  expect(rpc).not.toHaveBeenCalledWith("i1", "control.sessions.list", expect.anything());
  rpc.mockRestore();
  expect(instances.byId("i1")!.sessions.find((s) => s.alias === "main")?.archived).toBe(false);
});

it("removeSession: a connector ErrorPayload rejects before any purge or refetch", async () => {
  // The store's remove purges the tail cache + view snapshots then refetches —
  // all of that must be gated on a successful delete, not a resolved {error:…}.
  const instances = useInstancesStore();
  instances.instances.push({
    id: "i1", name: "prod-box", online: true, lastSeenAt: null,
    sessions: [{ alias: "main", agent: "my-kimi", driver: "kimi", workspace: "ws", transportSession: "t1", running: false, archived: false }],
    agents: [], workspaces: [], agentCatalog: [],
  } as never);
  const chat = useChatStore();
  const purgeSpy = vi.spyOn(chat, "purgeTailCache").mockImplementation(() => {});
  const rpc = vi.spyOn(api, "rpc").mockImplementation(async (_id: string, type: string) => {
    if (type === "control.sessions.remove") return { error: { code: "still-finishing-turn", message: "session \"main\" is still finishing a stopped turn; retry in a moment" } };
    if (type === "control.agents.list") return { agents: [] };
    return { sessions: [], hasMore: false };
  });
  await expect(instances.removeSession("i1", "main")).rejects.toThrow("still finishing a stopped turn");
  expect(purgeSpy).not.toHaveBeenCalled();
  expect(rpc).not.toHaveBeenCalledWith("i1", "control.sessions.list", expect.anything());
  rpc.mockRestore();
  purgeSpy.mockRestore();
});

it("unarchiveSession: a connector ErrorPayload rejects without a follow-up reload", async () => {
  const instances = useInstancesStore();
  instances.instances.push({
    id: "i1", name: "prod-box", online: true, lastSeenAt: null,
    sessions: [{ alias: "main", agent: "my-kimi", driver: "kimi", workspace: "ws", transportSession: "t1", running: false, archived: true }],
    agents: [], workspaces: [], agentCatalog: [],
  } as never);
  const rpc = vi.spyOn(api, "rpc").mockImplementation(async (_id: string, type: string) => {
    if (type === "control.sessions.unarchive") return { error: { code: "session-missing", message: "session \"main\" does not exist" } };
    if (type === "control.agents.list") return { agents: [] };
    return { sessions: [], hasMore: false };
  });
  await expect(instances.unarchiveSession("i1", "main")).rejects.toThrow("does not exist");
  expect(rpc).not.toHaveBeenCalledWith("i1", "control.sessions.list", expect.anything());
  rpc.mockRestore();
});

it("hides the thinking bubble when no turn is active", () => {
  const chat = useChatStore();
  chat.select("i1", "backend");
  const w = mount(ChatPane);
  expect(w.find('[data-test="live-working"]').exists()).toBe(false);
});

it("clears staged attachments when switching session so they don't leak to the next target", async () => {
  seedInstance();
  const instances = useInstancesStore();
  instances.instances.push({
    id: "i1", name: "prod-box", online: true, lastSeenAt: null,
    sessions: [{ alias: "frontend", agent: "codex", workspace: "gaia" }],
    agents: [], workspaces: [], agentCatalog: [],
  } as never);
  const chat = useChatStore();
  const composer = useComposerStore();
  chat.select("i1", "backend");
  const w = mount(ChatPane);
  await w.vm.$nextTick();
  // Stage a chip on the current session.
  composer.pending.push({ id: "p1", filename: "a.png", mimeType: "image/png", size: 3, kind: "image", status: "ready" });
  expect(composer.pending).toHaveLength(1);
  // Switch to a different session on the same instance → staged chips drop.
  chat.select("i1", "frontend");
  await w.vm.$nextTick();
  expect(composer.pending).toHaveLength(0);
});

it("shows the booting view (not the composer) for a session that is still creating", async () => {
  const instances = useInstancesStore();
  instances.instances.push({
    id: "i1", name: "prod-box", online: true, lastSeenAt: null,
    sessions: [{ alias: "backend", agent: "codex", workspace: "gaia", transportSession: "", running: false, archived: false, creating: true, creatingSince: Date.now() - 12_000 }],
    agents: [], workspaces: [], agentCatalog: [],
  } as never);
  const chat = useChatStore();
  chat.select("i1", "backend");
  const w = mount(ChatPane);
  await w.vm.$nextTick();
  const booting = w.find('[data-test="session-booting"]');
  expect(booting.exists()).toBe(true);
  expect(booting.text()).toContain("Starting codex");
  expect(booting.text()).toMatch(/1[12]s/); // elapsed ~12s
  expect(w.find('[data-test="booting-cancel"]').exists()).toBe(true);
});

it("cancelling a booting session drops its row and clears the selection", async () => {
  const instances = useInstancesStore();
  instances.instances.push({
    id: "i1", name: "prod-box", online: true, lastSeenAt: null,
    sessions: [{ alias: "backend", agent: "codex", workspace: "gaia", transportSession: "", running: false, archived: false, creating: true, creatingSince: Date.now() }],
    agents: [], workspaces: [], agentCatalog: [],
  } as never);
  const chat = useChatStore();
  chat.select("i1", "backend");
  const w = mount(ChatPane);
  await w.vm.$nextTick();
  await w.find('[data-test="booting-cancel"]').trigger("click");
  expect(instances.byId("i1")!.sessions).toHaveLength(0);
  expect(chat.sessionAlias).toBeNull();
});

it("surfaces a create failure in the booting view with a dismiss action", async () => {
  const instances = useInstancesStore();
  instances.instances.push({
    id: "i1", name: "prod-box", online: true, lastSeenAt: null,
    sessions: [{ alias: "backend", agent: "codex", workspace: "gaia", transportSession: "", running: false, archived: false, creating: false, createError: "agent not installed" }],
    agents: [], workspaces: [], agentCatalog: [],
  } as never);
  const chat = useChatStore();
  chat.select("i1", "backend");
  const w = mount(ChatPane);
  await w.vm.$nextTick();
  const booting = w.find('[data-test="session-booting"]');
  expect(booting.exists()).toBe(true);
  expect(booting.text()).toContain("agent not installed");
  await w.find('[data-test="booting-dismiss"]').trigger("click");
  expect(chat.sessionAlias).toBeNull();
});

it("removes the thinking bubble when the turn finishes", async () => {
  const chat = useChatStore();
  chat.select("i1", "backend");
  chat.applyEvent({ kind: "control-event", instanceId: "i1", event: { type: "turn-started", chatKey: "c", sessionAlias: "backend" } } as never);
  const w = mount(ChatPane);
  await w.vm.$nextTick();
  expect(w.find('[data-test="live-working"]').exists()).toBe(true);

  chat.applyEvent({ kind: "control-event", instanceId: "i1", event: { type: "turn-finished", chatKey: "c", sessionAlias: "backend", ok: true } } as never);
  await w.vm.$nextTick();
  expect(w.find('[data-test="live-working"]').exists()).toBe(false);
  w.unmount();
});

it("moves the thinking bubble to the newly selected busy session", async () => {
  const instances = useInstancesStore();
  instances.instances.push({
    id: "i1", name: "prod-box", online: true, lastSeenAt: null,
    sessions: [
      { alias: "backend", agent: "codex", workspace: "gaia" },
      { alias: "frontend", agent: "codex", workspace: "gaia" },
    ],
    agents: [], workspaces: [], agentCatalog: [],
  } as never);
  const chat = useChatStore();
  chat.select("i1", "backend");
  chat.applyEvent({ kind: "control-event", instanceId: "i1", event: { type: "turn-started", chatKey: "c", sessionAlias: "backend" } } as never);
  chat.applyEvent({ kind: "control-event", instanceId: "i1", event: { type: "turn-started", chatKey: "c", sessionAlias: "frontend" } } as never);
  const w = mount(ChatPane);
  await w.vm.$nextTick();
  expect(w.findAll('[data-test="live-working"]')).toHaveLength(1);

  // Switching to the already-busy B renders B's own bubble — never both at once.
  chat.select("i1", "frontend");
  await w.vm.$nextTick();
  expect(w.findAll('[data-test="live-working"]')).toHaveLength(1);
  w.unmount();
});
