import { test as base, expect, type Page } from "@playwright/test";
import { officialPluginManifests } from "../src/__tests__/thread/helpers";

export { expect };

/** Opens the mobile bar's menu: global shortcuts at home, conversation details in a pane. */
export async function openMobileActions(page: Page): Promise<void> {
  if (!base.info().project.name.includes("mobile")) return;
  const bar = page.getByTestId("mobile-session-bar");
  const more = bar.getByTestId("mobile-more");
  if (!(await more.isVisible().catch(() => false))) return;
  const home = await bar.evaluate((element) => element.classList.contains("is-home"));
  await more.click();
  await expect(page.getByTestId(home ? "mobile-actions" : "mobile-session-details-sheet")).toBeVisible();
}

type Kind = "session" | "direct" | "group" | "topic";
type Thread = {
  id: string;
  kind: Kind;
  status: "active" | "archived";
  title?: string;
  workspaceId?: string;
  executionInstanceId?: string;
  executionDriver?: string;
  switchTarget?: { agent: string; model?: string; effort?: string; executionInstanceId?: string };
  settings?: Record<string, unknown>;
  clearEpoch: number;
  nextSeq: number;
  revision: number;
  createdAt: string;
  updatedAt: string;
};
type Event = {
  id: string;
  threadId: string;
  seq: number;
  kind: string;
  payload: unknown;
  turnId?: string;
  createdAt: string;
};
type Interaction = {
  id: string;
  instanceId: string;
  threadId: string;
  kind: "question" | "permission" | "approval";
  status: "open" | "answered" | "cancelled";
  prompt: string;
  answer?: unknown;
  createdAt: string;
};
type MockPlugin = {
  id: string;
  name: string;
  version: string;
  enabled: boolean;
  revision: number;
  webRevision?: number;
  webAssetUrl?: string;
  styleAssetUrl?: string;
  rpcs: unknown[];
};

type MockWorkItem = {
  id: string;
  threadId: string;
  turnId: string;
  kind: "member-turn";
  state: "running";
  dependsOn: string[];
  attempt: number;
  revision: number;
};

type MockTeamMember = {
  id: string;
  instanceId: string;
  leadThreadId: string;
  memberThreadId: string;
  kind: "worker" | "partner";
  label: string;
  createdAt: string;
  updatedAt: string;
};

type MockTeamDispatch = {
  id: string;
  instanceId: string;
  leadThreadId: string;
  memberThreadId: string;
  source: "user_mention" | "lead_tool";
  leadTurnId?: string;
  memberTurnId?: string;
  deliveryRequestId: string;
  promptPreview: string;
  status: "delivered" | "running" | "needs_approval" | "completed" | "failed" | "stopped";
  resultSummary?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
};

export interface MockTerminalSession {
  id: string;
  sessionId: string;
  terminalId: string;
  cwd: string;
  alive: boolean;
  viewerCount: number;
  controllerId?: string;
  bufferBytes: number;
  buffer?: string;
  createdAt?: string;
  threadId?: string;
}

export interface MockHub {
  calls: Array<{ name: string; input: Record<string, unknown> }>;
  assetRequests: string[];
  handle(name: string, input: Record<string, unknown>): unknown | Promise<unknown>;
  enablePlugin(id: string): void;
  /** PRED-008: inject the 12th official domain + prediction RPC behavior for this spec only. */
  enablePromptPrediction(options?: { prediction?: string | null; retryable?: boolean; probeOutcome?: string }): void;
  /** Flip a plugin's backend state like another client would, then broadcast it. */
  setPluginEnabled(id: string, enabled: boolean): void;
  emitPluginChanged(id: string): void;
  emitThread(threadId: string, kind: string, payload: unknown, extra?: { turnId?: string; createdAt?: string }): void;
  emitInteraction(threadId: string, kind?: Interaction["kind"]): void;
  setInteraction(threadId: string, kind: Interaction["kind"], prompt: string): void;
  /** Publish the persisted PTY sessions the terminal viewer plugin can attach to. */
  setTerminalSessions(sessions: MockTerminalSession[]): void;
  /** Make the next conditional terminal close fail once, to exercise retry feedback. */
  failNextTerminalClose(error?: string): void;
  /** AUTO-021 F-5: make the next `threads.update` fail once (injected rejection). */
  failNextThreadUpdate(error?: string): void;
  /** IM-055: steer the fake channel write RPCs from a spec. Default: save succeeds, set_enabled succeeds (and flips the snapshot row), verify succeeds. Setting a field to an error-code string makes that RPC return {ok:false,errorCode} once per matching call. */
  setChannelWriteBehavior(behavior: {
    saveErrorCode?: string;
    setEnabledErrorCode?: string;
    verifyOutcome?: string;
    holdVerify?: boolean;
    /** IM-063: force the next channel-level set_enabled to fail with this code (after any account-level call already succeeded). */
    channelSetEnabledErrorCode?: string;
    /** IM-063: force set_enabled-to-disable on the only enabled account of a group to fail as the real backend does. */
    lastEnabledAccount?: boolean;
    /** IM-063: seed the type as a single named account (the real list synthesizes enabled from channelBit && accountBit; a first save lands both bits off). */
    seededNamedAccount?: { type: string; accountId: string; enabled: boolean };
  }): void;
  /** IM-055: release a held verify probe (see setChannelWriteBehavior). */
  releaseVerify(): void;
  /** Resolve attachments uploads held open by the mock so the test can inspect the busy state. */
  releaseUploads(): void;
  /** Turn id returned by the latest `turns.send` for a thread, for realtime frames. */
  lastTurnId(threadId: string): string | undefined;
  /** PRED-008: drive one full running -> settled cycle so the host's phase watcher sees a real completion. */
  completeTurn(threadId: string): void;
  /** TOPIC-008: seed dynamic topic state into the mock thread table so
   *  plugin.topics.list / topic.create / rename / archive all move together. */
  seedTopics(parentThreadId: string, topics: Array<{ threadId: string; title: string; archived?: boolean; revision?: number; autoTitlePending?: boolean; autoTitleUntitled?: boolean; activeTurnCount?: number; pendingApprovals?: number }>): void;
  /** TOPIC-008: broadcast a thread.updated lifecycle frame (auto-name landed). */
  emitTopicUpdated(threadId: string, title: string): void;
}

const NOW = "2026-12-04T00:00:00.000Z";
const LOCAL = "local";

/** 1x1 JPEG: enough for the encoded desktop stream to paint a frame in E2E. */
const TINY_JPEG_BASE64 =
  "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==";
const E2E_DESKTOP_STREAM_PROFILE = {
  quality: "relay" as const,
  maxBitrateKbps: 1_500,
  maxFps: 15,
  maxEdge: 1_280,
  jpegQuality: 7,
};
const REMOTE = "remote-1";
const sockets: Array<{ send(data: string): void }> = [];

function makeThread(id: string, title: string, overrides: Partial<Thread> = {}): Thread {
  return {
    id,
    kind: "session",
    status: "active",
    title,
    workspaceId: "w1",
    executionInstanceId: LOCAL,
    executionDriver: "codex",
    switchTarget: { agent: "codex" },
    clearEpoch: 0,
    nextSeq: 0,
    revision: 1,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function makeEvent(thread: Thread, kind: string, payload: unknown): Event {
  thread.nextSeq += 1;
  thread.revision += 1;
  return {
    id: `event-${thread.id}-${thread.nextSeq}`,
    threadId: thread.id,
    seq: thread.nextSeq,
    kind,
    payload,
    createdAt: NOW,
  };
}

export const test = base.extend<{ hub: MockHub }>({
  hub: async ({}, use) => {
    const threads: Thread[] = [
      makeThread("t1", "Ship the release"),
      makeThread("t2", "Review the diff", {
        kind: "group",
        executionDriver: "claude",
        settings: { description: "Review the diff before it ships" },
      }),
      makeThread("t3", "Review the diff", { kind: "session" }),
    ];
    const events = new Map<string, Event[]>([
      ["t1", [makeEvent(threads[0]!, "message", { text: "Release is staged.", role: "assistant" })]],
      ["t2", []],
      ["t3", []],
    ]);
    let nextNewThreadNumber = 3;
    const interactions: Interaction[] = [];
    const teamMembers: MockTeamMember[] = [];
    const teamDispatches: MockTeamDispatch[] = [];
    const calls: MockHub["calls"] = [];
    // IM-031: the fake target machine's channel snapshot + market catalog.
    // Rows model every IM-013 priority the UI must render distinctly.
    const channelSnapshot = {
      generatedAt: NOW,
      channelErrors: { yuanbao: { code: "start_failed", at: NOW } },
      channels: [
        { type: "discord", accountId: "acct-main", installed: "installed", enabled: true, configured: true, verification: { state: "unverified" }, connection: { state: "connected" } },
        { type: "discord", accountId: "acct-backup", installed: "installed", enabled: false, configured: false, verification: { state: "unverified" }, connection: { state: "unknown" } },
        { type: "feishu", accountId: null, installed: "installed", enabled: true, configured: null, verification: { state: "unverified" }, connection: { state: "unknown" } },
        { type: "weixin", accountId: null, installed: "installed", enabled: true, configured: false, verification: { state: "unverified" }, connection: { state: "unknown" } },
        { type: "yuanbao", accountId: null, installed: "not_installed", enabled: false, configured: false, verification: { state: "unverified" }, connection: { state: "unknown" } },
        { type: "relay", accountId: null, installed: "installed", enabled: true, configured: true, verification: { state: "unverified" }, connection: { state: "unknown" } },
        { type: "web", accountId: null, installed: "installed", enabled: true, configured: true, verification: { state: "unverified" }, connection: { state: "unknown" } },
      ],
    };
    const marketCatalog = [
      { id: "channel-discord", name: "@ganglion/xacpx-channel-discord", description: "Discord", spec: "@ganglion/xacpx-channel-discord@latest", kind: "official", category: "channel", installed: true, enabled: true, version: "1.0.0", hasServer: true, hasWebUi: false },
      { id: "channel-feishu", name: "@ganglion/xacpx-channel-feishu", description: "Feishu", spec: "@ganglion/xacpx-channel-feishu@latest", kind: "official", category: "channel", installed: false, enabled: false, hasServer: true, hasWebUi: false },
      { id: "channel-yuanbao", name: "@ganglion/xacpx-channel-yuanbao", description: "Yuanbao", spec: "@ganglion/xacpx-channel-yuanbao@latest", kind: "official", category: "channel", installed: false, enabled: false, hasServer: true, hasWebUi: false },
    ];
    const marketInstalled = new Set<string>();
    // IM-055: steerable fake channel writes (see MockHub.setChannelWriteBehavior).
    const channelWrite: { saveErrorCode?: string; setEnabledErrorCode?: string; verifyOutcome?: string; holdVerify?: boolean; channelSetEnabledErrorCode?: string; lastEnabledAccount?: boolean; seededNamedAccount?: { type: string; accountId: string; enabled: boolean } } = {};
    // IM-063: dual-bit model for the seeded row — synthesized enabled is channelBit && accountBit, exactly like the real list builder.
    const channelBitByType = new Map<string, boolean>();
    const accountBitByKey = new Map<string, boolean>();
    const verifyWaiters: Array<() => void> = [];
    const workItems = new Map<string, MockWorkItem[]>();
    const lastTurnIds = new Map<string, string>();
    // Wave 4B terminal viewer state. Empty by default models the real
    // plugin-missing host: plugin.terminal.* is unavailable and the shell opens
    // an exclusive core terminal. Seeding sessions turns the viewer plugin on.
    let terminalSessions: MockTerminalSession[] = [];
    let terminalCloseFailure: string | null = null;
    let threadUpdateFailure: string | null = null;
    const predictionBehavior = { prediction: "Reply with the release checklist" as string | null, retryable: false, probeOutcome: "ok" };
    const viewers = new Set<string>();
    let controllerId: string | undefined;
    let adminAgents: Array<{ name: string; driver: string; model?: string }> = [
      { name: "codex", driver: "codex" },
    ];
    let adminFeatures = {
      permissionMode: "approve-all",
      remote: { enabled: false, allowedAgents: [] as string[] },
      desktop: { enabled: false, available: false },
      terminal: { enabled: true, idleTimeoutSeconds: 900 },
      files: { writeEnabled: true },
    };
    const adminDiagnostics = {
      autoCollab: { available: false, configured: false, config: "unavailable", probe: "unavailable", status: "unavailable", detail: "Automatic collaboration probe is not configured on this host." },
      jev: { available: false, configured: false, config: "unavailable", probe: "unavailable", status: "unavailable", detail: "JEV probe is not configured on this host." },
    };
    sockets.length = 0;
    // The official catalogue a normal daemon reports, so the Wave 3 gate sees the
    // blocks the shell actually renders. `plugin-scheduler` stays off: that is
    // `OFFICIAL_DEFAULT_DISABLED_PLUGINS` on the real backend, and the fixture
    // has no background-task RPC to drive it anyway.
    const plugins: MockPlugin[] = [...officialPluginManifests({ "plugin-scheduler": false }), {
      id: "echo",
      name: "Echo",
      version: "1.0.0",
      enabled: false,
      revision: 1,
      rpcs: [],
    }, {
      id: "web",
      name: "Web UI",
      version: "1.0.0",
      enabled: false,
      revision: 1,
      webRevision: 1,
      webAssetUrl: "/api/plugins/web/web/asset.js",
      styleAssetUrl: "/api/plugins/web/web/style.css",
      rpcs: [],
    }, {
      id: "bad",
      name: "Bad Web UI",
      version: "1.0.0",
      enabled: false,
      revision: 1,
      webRevision: 1,
      webAssetUrl: "/api/plugins/bad/web/asset.js",
      rpcs: [],
    }, {
      id: "full-ui",
      name: "Full UI",
      version: "1.0.0",
      enabled: false,
      revision: 1,
      webRevision: 1,
      webAssetUrl: "/api/plugins/full-ui/web/asset.js",
      rpcs: [],
    }];
    let settingsRevision = 1;
    // Remote-control lease starts unheld, like a real instance: only an acquire
    // makes the host notice visible, so layout geometry tests see no banner.
    let e2eLeaseActive = false;
    let readme = "# xacpx\n\nLocal-first workbench.\n";
    const uploadWaiters: Array<() => void> = [];
    const fileTree = (path = "") => ({
      workspaceId: "xacpx",
      root: "/repo/xacpx",
      path,
      depth: 1,
      entries: path === "src"
        ? [{
          name: "index.ts", relativePath: "src/index.ts", isDir: false, size: 12,
          mtime: NOW, mtimeMs: 1, isBinary: false,
        }]
        : [
          { name: "src", relativePath: "src", isDir: true, size: 0, mtime: NOW, mtimeMs: 1 },
          { name: "README.md", relativePath: "README.md", isDir: false, size: readme.length, mtime: NOW, mtimeMs: 2, isBinary: false },
        ],
      skipped: [],
      truncated: false,
    });

    function find(threadId: unknown): Thread {
      const thread = threads.find((entry) => entry.id === threadId);
      if (!thread) throw new Error(`unknown thread ${String(threadId)}`);
      return thread;
    }

    function respond(name: string, input: Record<string, unknown>): unknown {
      switch (name) {
        case "remote.instances.list":
          return { instances: [
            { instanceId: LOCAL, online: true, capabilities: [] },
            { instanceId: REMOTE, online: true, capabilities: [] },
          ] };
        case "remote.agents.list":
          return { agents: input.executionInstanceId === REMOTE
            ? [{ name: "claude", driver: "claude" }]
            : [{ name: "codex", driver: "codex" }] };
        case "threads.list": {
          const instanceId = String(input.instanceId ?? LOCAL);
          return { items: threads.filter((thread) => (thread.executionInstanceId ?? LOCAL) === instanceId) };
        }
        case "threads.get":
          return { thread: find(input.threadId) };
        case "threads.create": {
          const kind = (input.kind as Kind | undefined) ?? "session";
          // A Bot brings its own private workspace, allocated right after creation;
          // Sessions and Groups keep picking a registered one.
          const workspace = typeof input.workspace === "string"
            ? input.workspace
            : typeof input.workspaceId === "string"
              ? input.workspaceId
              : kind === "direct" ? undefined : "w1";
          const thread = makeThread(
            `t-new-${nextNewThreadNumber++}`,
            String(input.title ?? (kind === "group" ? "New group" : kind === "direct" ? "New bot" : "New session")),
            {
              kind,
              ...(workspace ? { workspaceId: workspace } : {}),
              executionInstanceId: typeof input.executionInstanceId === "string" ? input.executionInstanceId : LOCAL,
              executionDriver: typeof input.agent === "string" ? input.agent : "codex",
              switchTarget: { agent: typeof input.agent === "string" ? input.agent : "codex" },
              // A Bot is a `direct` Thread with a profile; the Group member picker
              // reads that profile id, so the mock has to echo it like the daemon.
              ...(kind === "direct" ? { profileId: String(input.profileId ?? input.botId ?? `bot-${threads.length + 1}`) } : {}),
            },
          );
          threads.unshift(thread);
          events.set(thread.id, kind === "direct"
            ? [makeEvent(thread, "lifecycle", { action: "thread.created" })]
            : []);
          return { thread };
        }
        case "plugin.attachments.upload":
          return new Promise((resolve) => {
            uploadWaiters.push(() => resolve({
              id: "att-slow",
              filename: String(input.filename ?? "slow.png"),
              mimeType: String(input.mimeType ?? "image/png"),
              size: 5,
              sizeBytes: 5,
              kind: "image",
              createdAt: NOW,
              filePath: "/managed/slow.png",
            }));
          });
        case "plugin.bots.allocateWorkspace": {
          const thread = find(input.threadId);
          const workspaceId = `w-bot-${thread.id}`;
          const path = `/plugins/plugin-bot-lifecycle/workspaces/${thread.id}`;
          thread.workspaceId = workspaceId;
          thread.settings = { ...(thread.settings ?? {}), botWorkspace: { workspaceId, path, managed: true } };
          thread.revision += 1;
          thread.updatedAt = NOW;
          return {
            workspace: { id: workspaceId, name: `bot-${thread.id}`, cwd: path, managed: true },
            bot: { threadId: thread.id, revision: thread.revision, workspaceId },
          };
        }
        case "threads.update": {
          if (threadUpdateFailure !== null) {
            const error = threadUpdateFailure;
            threadUpdateFailure = null;
            throw new Error(error);
          }
          const thread = find(input.threadId);
          if (typeof input.title === "string") thread.title = input.title;
          if (typeof input.settings === "object" && input.settings !== null && !Array.isArray(input.settings)) {
            thread.settings = { ...(thread.settings ?? {}), ...input.settings as Record<string, unknown> };
          }
          thread.revision += 1;
          thread.updatedAt = NOW;
          return { thread };
        }
        case "threads.archive": {
          const thread = find(input.threadId);
          thread.status = input.archived === true ? "archived" : "active";
          thread.revision += 1;
          return { thread };
        }
        case "plugin.topics.list": {
          const parentThreadId = String(input.parentThreadId ?? "");
          const includeArchived = input.includeArchived === true;
          const rows = threads
            .filter((thread) => thread.parentThreadId === parentThreadId)
            .filter((thread) => includeArchived || thread.status !== "archived")
            .map((thread) => {
              const marker = (thread.policy as { autoTitle?: { pending?: unknown; untitled?: unknown } } | undefined)?.autoTitle;
              return {
                threadId: thread.id,
                title: thread.title ?? thread.id,
                archived: thread.status === "archived",
                workspaceId: thread.workspaceId ?? "w1",
                activeTurnCount: (workItems.get(thread.id) ?? []).length,
                pendingApprovals: interactions.filter((entry) => entry.threadId === thread.id && entry.status === "open").length,
                lastActiveAt: thread.updatedAt,
                revision: thread.revision,
                ...(marker?.pending === true ? { autoTitlePending: true } : {}),
                ...(marker?.untitled === true ? { autoTitleUntitled: true } : {}),
              };
            });
          return { topics: rows };
        }
        case "plugin.topic.create": {
          const parent = find(input.parentThreadId);
          const title = typeof input.title === "string" && input.title.trim() ? input.title.trim() : "Topic";
          const untitled = !(typeof input.title === "string" && input.title.trim());
          const thread = makeThread(`topic-${++nextNewThreadNumber}`, title, {
            kind: "topic",
            parentThreadId: parent.id,
            workspaceId: parent.workspaceId,
            ...(untitled ? { policy: { autoTitle: { pending: true, reservedRev: 1 } } as Thread["policy"] } : {}),
          });
          threads.push(thread);
          events.set(thread.id, []);
          return { thread, members: [] };
        }
        case "threads.delete":
          return { ok: true };
        case "threads.switch.set": {
          const thread = find(input.threadId);
          const target = input.target as Thread["switchTarget"];
          thread.switchTarget = target;
          thread.executionInstanceId = target?.executionInstanceId ?? LOCAL;
          thread.executionDriver = target?.agent ?? thread.executionDriver;
          thread.revision += 1;
          return { thread };
        }
        case "threads.switch.cancel": {
          const thread = find(input.threadId);
          thread.revision += 1;
          return { thread };
        }
        case "threads.timeline.get": {
          const thread = find(input.threadId);
          const list = [...(events.get(thread.id) ?? [])].sort((left, right) => left.seq - right.seq);
          const beforeSeq = typeof input.beforeSeq === "number" ? input.beforeSeq : undefined;
          const visible = beforeSeq === undefined ? list : list.filter((event) => event.seq < beforeSeq);
          const limit = typeof input.limit === "number" ? input.limit : visible.length;
          return {
            events: visible.slice(Math.max(0, visible.length - limit)),
            hasMore: visible.length > limit,
            clearEpoch: thread.clearEpoch,
            revision: thread.revision,
          };
        }
        case "turns.send": {
          const thread = find(input.threadId);
          const event = makeEvent(thread, "message", { text: String(input.text ?? ""), role: "user" });
          events.get(thread.id)?.push(event);
          const turn = {
            id: `turn-${thread.id}-${thread.nextSeq}`,
            threadId: thread.id,
            state: "running",
            source: "prompt",
            requestId: String(input.requestId ?? "request"),
            routingGeneration: 0,
            createdAt: NOW,
            updatedAt: NOW,
          };
          lastTurnIds.set(thread.id, turn.id);
          workItems.set(thread.id, [
            ...(workItems.get(thread.id) ?? []).filter((item) => item.turnId !== turn.id),
            {
              id: `wi-${turn.id}`,
              threadId: thread.id,
              turnId: turn.id,
              kind: "member-turn",
              state: "running",
              dependsOn: [],
              attempt: 0,
              revision: 1,
            },
          ]);
          return { turn, event };
        }
        case "turns.cancel": {
          const thread = find(input.threadId);
          return { turn: {
            id: String(input.runId ?? "turn"),
            threadId: thread.id,
            state: "cancelled",
            source: "prompt",
            routingGeneration: 0,
            createdAt: NOW,
            updatedAt: NOW,
          } };
        }
        case "turns.runs.list":
          return { items: [] };
        case "turns.queue.list": {
          const thread = find(input.threadId);
          return { items: workItems.get(thread.id) ?? [] };
        }
        case "interactions.list":
          return { interactions: interactions.filter((entry) => entry.instanceId === input.instanceId) };
        case "interactions.respond": {
          const interaction = interactions.find((entry) => entry.id === input.interactionId);
          if (!interaction) throw new Error("interaction not found");
          interaction.status = "answered";
          interaction.answer = input.answer;
          return { interaction };
        }
        case "runtime.models.get":
        case "runtime.capabilities.get":
          return {
            models: [
              { modelId: "fast", name: "Fast" },
              { modelId: "openai/gpt-5-codex", name: "GPT-5 Codex" },
              { modelId: "openai/gpt-5", name: "GPT-5" },
              { modelId: "anthropic/claude-sonnet", name: "Claude Sonnet" },
              { modelId: "google/gemini-2.5-pro", name: "Gemini 2.5 Pro" },
              { modelId: "deepseek/deepseek-chat", name: "DeepSeek Chat" },
              { modelId: "qwen/qwen3-coder", name: "Qwen3 Coder" },
              { modelId: "xai/grok-4", name: "Grok 4" },
              { modelId: "meta/llama-4", name: "Llama 4" },
            ],
            efforts: {
              available: ["low", "medium", "high", "xhigh", "max", "ultra"],
              current: "low",
              known: true,
            },
            commands: {},
          };
        case "runtime.health.get":
          return { status: { instanceId: LOCAL, online: true, capabilities: [] } };
        case "workspaces.list":
          return { workspaces: [{
            id: "w1",
            name: "xacpx",
            cwd: "/repo/xacpx",
            kind: "registered",
            status: "active",
            revision: 1,
            createdAt: NOW,
            updatedAt: NOW,
          }] };
        case "team.templates.list":
          return { roles: [], presets: [] };
        case "team.members.list": {
          const instanceId = String(input.instanceId ?? LOCAL);
          const leadThreadId = String(input.leadThreadId ?? "");
          return {
            members: teamMembers.filter((member) => (
              member.instanceId === instanceId && member.leadThreadId === leadThreadId
            )),
            dispatches: teamDispatches.filter((dispatch) => (
              dispatch.instanceId === instanceId && dispatch.leadThreadId === leadThreadId
            )),
          };
        }
        case "team.members.create": {
          const instanceId = String(input.instanceId ?? LOCAL);
          const leadThreadId = String(input.leadThreadId ?? "");
          const label = String(input.label ?? "Worker");
          const thread = makeThread(`t-team-${threads.length + 1}`, label, {
            kind: "session",
            executionInstanceId: instanceId,
            executionDriver: typeof input.agent === "string" ? input.agent : "codex",
            switchTarget: { agent: typeof input.agent === "string" ? input.agent : "codex" },
          });
          threads.unshift(thread);
          events.set(thread.id, []);
          const member: MockTeamMember = {
            id: `tm-${teamMembers.length + 1}`,
            instanceId,
            leadThreadId,
            memberThreadId: thread.id,
            kind: "worker",
            label,
            createdAt: NOW,
            updatedAt: NOW,
          };
          teamMembers.push(member);
          return { member, thread };
        }
        case "team.members.attach": {
          const instanceId = String(input.instanceId ?? LOCAL);
          const leadThreadId = String(input.leadThreadId ?? "");
          const thread = find(input.memberThreadId);
          if (thread.kind !== "session" && thread.kind !== "direct") {
            throw new Error("team-member-kind-unsupported");
          }
          const existing = teamMembers.find((member) => (
            member.instanceId === instanceId
            && member.leadThreadId === leadThreadId
            && member.memberThreadId === thread.id
          ));
          if (existing) return { member: existing, alreadyMember: true };
          const member: MockTeamMember = {
            id: `tm-${teamMembers.length + 1}`,
            instanceId,
            leadThreadId,
            memberThreadId: thread.id,
            kind: "partner",
            label: typeof input.label === "string" && input.label ? input.label : (thread.title ?? thread.id),
            createdAt: NOW,
            updatedAt: NOW,
          };
          teamMembers.push(member);
          return { member, alreadyMember: false };
        }
        case "team.members.detach": {
          const instanceId = String(input.instanceId ?? LOCAL);
          const leadThreadId = String(input.leadThreadId ?? "");
          const memberThreadId = String(input.memberThreadId ?? "");
          const index = teamMembers.findIndex((member) => (
            member.instanceId === instanceId
            && member.leadThreadId === leadThreadId
            && member.memberThreadId === memberThreadId
          ));
          if (index < 0) return { detached: false };
          teamMembers.splice(index, 1);
          const stopped = (workItems.get(memberThreadId) ?? []).find((item) => item.state === "running");
          if (stopped) workItems.set(memberThreadId, []);
          return { detached: true, ...(stopped ? { stoppedTurnId: stopped.turnId } : {}) };
        }
        case "team.members.dispatch": {
          const instanceId = String(input.instanceId ?? LOCAL);
          const leadThreadId = String(input.leadThreadId ?? "");
          const requestId = String(input.requestId ?? "request");
          const text = String(input.text ?? "").trim();
          const memberIds = Array.isArray(input.memberThreadIds) ? input.memberThreadIds.map(String) : [];
          const dispatches: MockTeamDispatch[] = [];
          for (const memberThreadId of memberIds) {
            if (!teamMembers.some((member) => (
              member.instanceId === instanceId
              && member.leadThreadId === leadThreadId
              && member.memberThreadId === memberThreadId
            ))) {
              throw new Error(`thread is not a member of this lead: ${memberThreadId}`);
            }
            const existing = teamDispatches.find((dispatch) => (
              dispatch.leadThreadId === leadThreadId
              && dispatch.deliveryRequestId === `td-${requestId}-${memberThreadId}`
            ));
            if (existing) {
              dispatches.push(existing);
              continue;
            }
            const member = find(memberThreadId);
            const turn = {
              id: `turn-${memberThreadId}-${member.nextSeq + 1}`,
              threadId: memberThreadId,
              state: "running",
              source: "prompt",
              requestId: `td-${requestId}-${memberThreadId}`,
              routingGeneration: 0,
              createdAt: NOW,
              updatedAt: NOW,
            };
            lastTurnIds.set(memberThreadId, turn.id);
            workItems.set(memberThreadId, [
              {
                id: `wi-${turn.id}`,
                threadId: memberThreadId,
                turnId: turn.id,
                kind: "member-turn",
                state: "running",
                dependsOn: [],
                attempt: 0,
                revision: 1,
              },
            ]);
            const startEvent = {
              ...makeEvent(member, "lifecycle", { action: "turn.started" }),
              turnId: turn.id,
              workItemId: `wi-${turn.id}`,
            };
            events.get(memberThreadId)?.push(startEvent);
            const frame = { type: "thread.event", instanceId, threadId: memberThreadId, seq: startEvent.seq, event: startEvent };
            for (const socket of sockets) socket.send(JSON.stringify(frame));
            const dispatch: MockTeamDispatch = {
              id: `tdp-${requestId}-${memberThreadId}`,
              instanceId,
              leadThreadId,
              memberThreadId,
              source: "user_mention",
              memberTurnId: turn.id,
              deliveryRequestId: `td-${requestId}-${memberThreadId}`,
              promptPreview: text.slice(0, 200),
              status: "delivered",
              createdAt: NOW,
              updatedAt: NOW,
            };
            teamDispatches.unshift(dispatch);
            dispatches.push(dispatch);
          }
          const lead = find(leadThreadId);
          const existingLeadEvent = (events.get(lead.id) ?? []).some((event) => {
            const payload = event.payload as { metadata?: { source?: string; teamDispatchRequestId?: string } };
            return event.kind === "message"
              && payload.metadata?.source === "team-dispatch"
              && payload.metadata.teamDispatchRequestId === requestId;
          });
          if (!existingLeadEvent && dispatches.length > 0) {
            events.get(lead.id)?.push(makeEvent(lead, "message", {
              text,
              role: "user",
              metadata: {
                source: "team-dispatch",
                teamDispatchRequestId: requestId,
                teamDispatchIds: dispatches.map((dispatch) => dispatch.id),
              },
            }));
          }
          return { dispatches };
        }
        case "team.dispatches.list": {
          const instanceId = String(input.instanceId ?? LOCAL);
          const leadThreadId = String(input.leadThreadId ?? "");
          const limit = typeof input.limit === "number" ? input.limit : 50;
          return {
            dispatches: teamDispatches.filter((dispatch) => (
              dispatch.instanceId === instanceId && dispatch.leadThreadId === leadThreadId
            )).slice(0, limit),
          };
        }
        case "plugins.list":
          return { plugins };
        case "plugin.prompt_prediction.get":
          return {
            prediction: predictionBehavior.prediction,
            revision: typeof input.revision === "number" ? input.revision : 1,
            ...(predictionBehavior.retryable ? { retryable: true } : {}),
          };
        case "plugin.prompt_prediction.cancel":
        case "plugin.prompt_prediction.dismiss":
          return { ok: true };
        case "plugin.prompt_prediction.probe":
          return { outcome: predictionBehavior.probeOutcome };
        case "plugin.channel_status.list":
          if (channelWrite.seededNamedAccount) {
            // IM-063: replace the type with a single named-account row
            // and seed both bits; every later list re-synthesizes
            // enabled from the bits, exactly like the real builder.
            const seed = channelWrite.seededNamedAccount;
            const kept = channelSnapshot.channels.filter((c) => c.type !== seed.type);
            kept.push({ type: seed.type, accountId: seed.accountId, installed: "installed", enabled: seed.enabled, configured: true, verification: { state: "unverified" }, connection: { state: "unknown" } } as (typeof channelSnapshot.channels)[number]);
            channelSnapshot.channels = kept;
            channelBitByType.set(seed.type, seed.enabled);
            accountBitByKey.set(seed.type + ':' + seed.accountId, seed.enabled);
            channelWrite.seededNamedAccount = undefined;
          }
          for (const c of channelSnapshot.channels) {
            const channelBit = channelBitByType.get(c.type);
            if (channelBit === undefined || !c.accountId) continue;
            const accountBit = accountBitByKey.get(c.type + ':' + c.accountId);
            if (accountBit !== undefined) c.enabled = channelBit && accountBit;
          }
          return JSON.parse(JSON.stringify(channelSnapshot)) as typeof channelSnapshot;
        case "plugin.channel_status.save_credentials": {
          if (channelWrite.saveErrorCode) return { ok: false, errorCode: channelWrite.saveErrorCode };
          const ch = channelSnapshot.channels.find((c) => c.type === input.type && (!input.accountId || c.accountId === input.accountId));
          const created = !ch || ch.configured !== true;
          if (ch) ch.configured = true;
          return { ok: true, changed: true, channelCreated: false, accountCreated: created };
        }
        case "plugin.channel_status.set_enabled": {
          if (channelWrite.setEnabledErrorCode) return { ok: false, errorCode: channelWrite.setEnabledErrorCode };
          if (!input.accountId && channelWrite.channelSetEnabledErrorCode) return { ok: false, errorCode: channelWrite.channelSetEnabledErrorCode };
          if (input.accountId && input.enabled === false && channelWrite.lastEnabledAccount) {
            const group = channelSnapshot.channels.filter((c) => c.type === input.type);
            const enabledOthers = group.filter((c) => c.accountId !== input.accountId && c.enabled === true);
            if (enabledOthers.length === 0) return { ok: false, errorCode: "last-enabled-account" };
          }
          if (channelBitByType.has(input.type as string)) {
            if (input.accountId) accountBitByKey.set((input.type as string) + ':' + input.accountId, input.enabled === true);
            else channelBitByType.set(input.type as string, input.enabled === true);
            for (const c of channelSnapshot.channels) {
              if (c.type !== input.type || !c.accountId) continue;
              const accountBit = accountBitByKey.get((c.type as string) + ':' + c.accountId);
              if (accountBit !== undefined) c.enabled = (channelBitByType.get(c.type as string) ?? false) && accountBit;
            }
            return { ok: true, changed: true };
          }
          const ch = channelSnapshot.channels.find((c) => c.type === input.type && (!input.accountId || c.accountId === input.accountId))
            ?? channelSnapshot.channels.find((c) => c.type === input.type);
          if (ch) ch.enabled = input.enabled === true;
          return { ok: true, changed: true };
        }
        case "plugin.channel_status.verify": {
          const reply = {
            type: input.type,
            accountId: input.accountId ?? null,
            outcome: channelWrite.verifyOutcome ?? "verified",
            ...(input.operationId ? { operationId: input.operationId } : {}),
            verifiedAt: NOW,
          };
          // IM-067: only the held-verify path stays async; every other branch
          // returns synchronously so sync hub.handle(...) callers keep working.
          if (channelWrite.holdVerify) return new Promise<unknown>((resolve) => { verifyWaiters.push(() => resolve(reply)); });
          return reply;
        }
        case "plugin.channel_status.cancel":
          return { type: input.type, accountId: input.accountId ?? null, operationId: input.operationId, cancelled: true };
        case "plugin.market.catalog":
          return { plugins: [
            { id: "official", name: "Web UI", spec: "@ganglion/xacpx-plugin-web", description: "Official Web UI plugin" },
            { id: "echo", name: "Echo", spec: "@ganglion/xacpx-plugin-echo", description: "Official echo plugin" },
            ...marketCatalog.map((entry) => ({
              ...entry,
              installed: entry.installed || marketInstalled.has(entry.spec),
              enabled: entry.installed || marketInstalled.has(entry.spec) ? entry.enabled : false,
            })),
          ] };
        case "plugin.market.install": {
          const spec = typeof input.spec === "string" ? input.spec : "";
          const entry = marketCatalog.find((candidate) => candidate.spec === spec);
          if (entry) {
            // IM-031 discover installs land disabled (enable:false).
            marketInstalled.add(spec);
            return { plugin: { ...entry, installed: true, enabled: input.enable === true } };
          }
          const id = input.kind === "local" ? "local-web" : String(input.spec).includes("echo") ? "echo" : "web";
          let plugin = plugins.find((candidate) => candidate.id === id);
          if (!plugin) {
            plugin = { id, name: "Local Web UI", version: "1.0.0", enabled: true, revision: 1, webRevision: 1, webAssetUrl: `/api/plugins/${id}/web/asset.js`, rpcs: [] };
            plugins.push(plugin);
          }
          plugin.enabled = true;
          plugin.revision += 1;
          return { plugin };
        }
        case "plugin.files.tree":
          return fileTree(typeof input.path === "string" ? input.path : "");
        case "plugin.files.search":
          return {
            workspaceId: "xacpx",
            query: String(input.query ?? ""),
            mode: input.mode === "content" ? "content" : "filename",
            matches: ["src/index.ts"],
            hits: [{ path: "src/index.ts", line: 1, text: "export const value = 1;" }],
            truncated: false,
          };
        case "plugin.files.mkdir":
          return { path: String(input.path ?? ""), created: true, ok: true };
        case "plugin.files.rename":
          return { path: String(input.newPath ?? input.path ?? "") };
        case "plugin.files.copy":
          return { path: String(input.targetPath ?? input.path ?? "") };
        case "plugin.files.delete":
          return { path: String(input.path ?? ""), deleted: true, ok: true };
        case "plugin.files.download":
          return { path: String(input.path ?? ""), base64: "IyB4YWNweAo=", size: 7, mimeType: "text/markdown" };
        case "plugin.files.create":
          return { path: String(input.path ?? "") };
        case "files.read":
          return { path: String(input.path ?? ""), content: readme, revision: 2 };
        case "files.write":
          readme = String(input.content ?? "");
          return { path: String(input.path ?? ""), revision: 3 };
        case "plugin.git.status":
          return {
            workspaceId: "xacpx", branch: "main", detached: false,
            upstream: "origin/main", ahead: 1, behind: 0,
            staged: [], unstaged: ["README.md"], untracked: ["notes.md"], conflicted: [],
            files: [
              { path: "README.md", index: " ", worktree: "M", conflicted: false },
              { path: "notes.md", index: "?", worktree: "?", conflicted: false },
            ],
            truncated: false,
          };
        case "plugin.git.diff":
          return {
            diff: "@@ -1,2 +1,3 @@\n # xacpx\n-\n+Local-first workbench.\n+More.\n",
            path: String(input.path ?? ""),
            staged: input.staged === true,
            truncated: false,
          };
        case "plugin.git.branches":
          return { current: "main", branches: ["main", "release"] };
        case "plugin.git.stage":
        case "plugin.git.unstage":
        case "plugin.git.discard":
        case "plugin.git.untrack":
          return { paths: input.paths ?? [input.path] };
        case "plugin.git.createBranch":
          return { name: String(input.name ?? "") };
        case "plugin.git.checkout":
          return { branch: String(input.branch ?? "main") };
        case "plugin.commands.list":
          return { commands: [
            { name: "/help", aliases: [], description: "List every registered command" },
            { name: "/status", aliases: [], description: "Show the bound Thread and runtime health" },
          ] };
        case "plugin.commands.exec": {
          const command = String(input.text ?? "");
          if (command === "/help") {
            return { handled: true, reply: "Available commands: /help, /status" };
          }
          if (command === "/status") {
            return { handled: true, reply: "Thread status: local/t1 online" };
          }
          return { handled: false };
        }
        case "plugins.set": {
          const plugin = plugins.find((entry) => entry.id === input.pluginId);
          if (!plugin) throw new Error("plugin not found");
          plugin.enabled = input.enabled === true;
          plugin.revision += 1;
          const frame = { type: "plugin.changed", pluginId: plugin.id, enabled: plugin.enabled, revision: plugin.revision };
          for (const socket of sockets) socket.send(JSON.stringify(frame));
          return { plugin };
        }
        case "plugin.market.catalog":
          return { plugins: [
            { id: "official", name: "Web UI", spec: "@ganglion/xacpx-plugin-web", description: "Official Web UI plugin" },
            { id: "echo", name: "Echo", spec: "@ganglion/xacpx-plugin-echo", description: "Official echo plugin" },
          ] };
        case "plugin.market.install": {
          const id = input.kind === "local" ? "local-web" : String(input.spec).includes("echo") ? "echo" : "web";
          let plugin = plugins.find((entry) => entry.id === id);
          if (!plugin) {
            plugin = { id, name: "Local Web UI", version: "1.0.0", enabled: true, revision: 1, webRevision: 1, webAssetUrl: `/api/plugins/${id}/web/asset.js`, rpcs: [] };
            plugins.push(plugin);
          }
          plugin.enabled = true;
          plugin.revision += 1;
          return { plugin };
        }
        case "plugin.market.reload": {
          const plugin = plugins.find((entry) => entry.id === input.pluginId);
          if (!plugin) throw new Error("plugin not found");
          plugin.revision += 1;
          plugin.webRevision = (plugin.webRevision ?? 1) + 1;
          return { plugin };
        }
        case "plugin.market.uninstall": {
          const index = plugins.findIndex((entry) => entry.id === input.pluginId);
          if (index >= 0) plugins.splice(index, 1);
          return { ok: true };
        }
        case "settings.get":
          if (input.key === "promptPrediction.general") {
            return { value: { enabled: true, fallbackToAcp: false, allowLoopbackHttp: false }, revision: settingsRevision };
          }
          if (input.key === "promptPrediction.direct") {
            return { value: { enabled: false, transport: "openai-chat", hasApiKey: false }, revision: settingsRevision };
          }
          return { value: null, revision: settingsRevision };
        case "settings.update":
          settingsRevision += 1;
          return { revision: settingsRevision };
        case "terminal.open":
          return { terminalId: "term-1", generation: "g1", cols: 80, rows: 24 };
        case "terminal.input":
        case "terminal.resize":
        case "terminal.close":
          return { ok: true };
        case "plugin.terminal.sessions":
          if (terminalSessions.length === 0) throw new Error("unknown-rpc: terminal session plugin is not enabled");
          return { sessions: terminalSessions.filter((session) => session.alive) };
        case "plugin.terminal.attach": {
          if (terminalSessions.length === 0) throw new Error("unknown-rpc: terminal session plugin is not enabled");
          const sessionId = String(input.sessionId ?? input.terminalId ?? "");
          // A PTY opened through core terminal.* is tracked by the plugin too;
          // missing seed state is a live session, not an error.
          const session = terminalSessions.find((entry) => entry.terminalId === sessionId) ?? {
            id: sessionId,
            sessionId,
            terminalId: sessionId,
            cwd: "/repo",
            alive: true,
            viewerCount: 0,
            bufferBytes: 0,
          };
          const viewerId = String(input.viewerId ?? "");
          viewers.add(viewerId);
          if (input.takeover === true || !controllerId || !viewers.has(controllerId)) controllerId = viewerId;
          return {
            sessionId,
            terminalId: sessionId,
            buffer: session.buffer ?? "",
            replay: session.buffer ?? "",
            lastSeq: 1,
            truncated: false,
            viewerId,
            viewers: [...viewers].sort(),
            viewerCount: viewers.size,
            ...(controllerId ? { controllerId } : {}),
            canWrite: controllerId === viewerId,
          };
        }
        case "plugin.terminal.takeover": {
          if (terminalSessions.length === 0) throw new Error("unknown-rpc: terminal session plugin is not enabled");
          const sessionId = String(input.sessionId ?? input.terminalId ?? "");
          const viewerId = String(input.viewerId ?? "");
          const previousControllerId = controllerId;
          viewers.add(viewerId);
          controllerId = viewerId;
          return {
            sessionId,
            controllerId,
            ...(previousControllerId ? { previousControllerId } : {}),
            viewers: [...viewers].sort(),
            viewerCount: viewers.size,
            canWrite: true,
          };
        }
        case "plugin.terminal.detach": {
          if (terminalSessions.length === 0) throw new Error("unknown-rpc: terminal session plugin is not enabled");
          const viewerId = String(input.viewerId ?? "");
          const detached = viewers.delete(viewerId);
          if (controllerId === viewerId) controllerId = viewers.values().next().value;
          return { sessionId: input.sessionId, viewerId, detached, viewers: [...viewers].sort(), viewerCount: viewers.size };
        }
        case "plugin.terminal.closeIfUnwatched": {
          if (terminalSessions.length === 0) throw new Error("unknown-rpc: terminal session plugin is not enabled");
          const sessionId = String(input.sessionId ?? input.terminalId ?? "");
          const viewerId = typeof input.viewerId === "string" ? input.viewerId : undefined;
          if (terminalCloseFailure !== null) {
            const error = terminalCloseFailure;
            terminalCloseFailure = null;
            return {
              sessionId,
              ...(viewerId ? { viewerId } : {}),
              detached: false,
              viewers: [...viewers].sort(),
              viewerCount: viewers.size,
              ...(controllerId ? { controllerId } : {}),
              closed: false,
              outcome: "close-failed",
              error,
            };
          }
          let detached = false;
          if (viewerId) {
            detached = viewers.delete(viewerId);
            if (controllerId === viewerId) controllerId = viewers.values().next().value;
          }
          const remaining = [...viewers].sort();
          const base = {
            sessionId,
            ...(viewerId ? { viewerId } : {}),
            detached,
            viewers: remaining,
            viewerCount: remaining.length,
            ...(controllerId ? { controllerId } : {}),
          };
          const session = terminalSessions.find((entry) => entry.terminalId === sessionId);
          if (!session || !session.alive) return { ...base, closed: false, outcome: "absent" };
          if (remaining.length > 0) return { ...base, closed: false, outcome: "still-watched" };
          session.alive = false;
          return { ...base, closed: true, outcome: "closed" };
        }
        case "plugin.terminal.write":
        case "plugin.terminal.resize":
          if (terminalSessions.length === 0) throw new Error("unknown-rpc: terminal session plugin is not enabled");
          return { ok: true, sessionId: input.sessionId, viewerId: input.viewerId };
        case "plugin.admin.browseDir": {
          const requested = typeof input.path === "string" && input.path ? input.path : "/repo";
          const entries = requested === "/repo"
            ? [
              { name: "app", path: "/repo/app", isDir: true, readable: true },
              { name: "notes.md", path: "/repo/notes.md", isDir: false, readable: true },
            ]
            : [];
          return {
            currentPath: requested,
            ...(requested === "/repo" ? { parentPath: "/" } : {}),
            home: "/home/e2e",
            roots: ["/"],
            entries,
            truncated: false,
          };
        }
        case "plugin.admin.agents.list":
          return {
            agents: adminAgents,
            templates: [{ name: "codex", driver: "codex" }, { name: "claude", driver: "claude" }],
            catalog: [{ name: "codex", driver: "codex" }, { name: "claude", driver: "claude" }],
          };
        case "plugin.admin.agents.upsert": {
          const name = String(input.name ?? "");
          const driver = String(input.driver ?? input.template ?? name);
          const agent = { name, driver, ...(typeof input.model === "string" && input.model ? { model: input.model } : {}) };
          adminAgents = [...adminAgents.filter((entry) => entry.name !== name), agent];
          return { agent };
        }
        case "plugin.admin.agents.remove": {
          const name = String(input.name ?? "");
          adminAgents = adminAgents.filter((entry) => entry.name !== name);
          return { name, removed: true, ok: true };
        }
        case "plugin.admin.features.get":
          return { features: adminFeatures, diagnostics: adminDiagnostics };
        case "plugin.admin.features.update": {
          const patch = (input.features ?? {}) as Record<string, unknown>;
          if (typeof patch.permissionMode === "string") adminFeatures = { ...adminFeatures, permissionMode: patch.permissionMode };
          const remote = patch.remote as { enabled?: boolean; allowedAgents?: string[] } | undefined;
          if (remote) {
            adminFeatures = {
              ...adminFeatures,
              remote: {
                enabled: remote.enabled ?? adminFeatures.remote.enabled,
                allowedAgents: remote.allowedAgents ?? adminFeatures.remote.allowedAgents,
              },
            };
          }
          return { features: adminFeatures, diagnostics: adminDiagnostics, restartRequired: true, updated: true };
        }
        case "desktop.open":
          return {
            streamId: "stream-1",
            wsPath: "/desktop/stream-1",
            expiresAt: Date.now() + 60_000,
            security: "none",
          };
        case "desktop.close":
          return { ok: true };
        case "plugin.remote_ctrl.capabilities":
          return {
            transports: ["rfb"],
            preferredTransport: "rfb",
            rfbAvailable: true,
            webrtcSignalingReady: false,
            displays: [{ id: "d1", label: "Main display", primary: true }],
            policy: { clipboardSyncEnabled: false, allowTakeover: true, preferredTransport: "rfb" },
          };
        case "plugin.remote_ctrl.lease.acquire":
          e2eLeaseActive = true;
          return { lease: { leaseId: "lease-e2e", holderId: String(input.holderId ?? "web-e2e"), transport: "rfb", displayId: "d1" } };
        case "plugin.remote_ctrl.lease.heartbeat":
          return { active: e2eLeaseActive };
        case "plugin.remote_ctrl.lease.release":
          e2eLeaseActive = false;
          return { ok: true };
        case "plugin.remote_ctrl.lease.status":
          return e2eLeaseActive
            ? { active: true, lease: { leaseId: "lease-e2e", transport: "rfb", displayId: "d1" }, inputOwner: true }
            : { active: false, inputOwner: false };
        case "plugin.desktop_stream.status":
          return {
            available: true,
            platform: "linux",
            capture: { supported: true, backend: "x11grab" },
            encoder: { present: true, version: "6.1.1" },
            codec: "image/jpeg",
            mode: "encoded",
            profile: E2E_DESKTOP_STREAM_PROFILE,
            frameBudgetBytes: 9_183,
            wireBudgetBytes: 12_500,
            wireBytesPerSecond: 187_500,
            transports: ["direct", "relay", "screenshots"],
            leaseRequired: true,
            screenshotIntervalMs: 1_000,
          };
        case "plugin.desktop_stream.open":
          return {
            streamId: "ds-e2e",
            mode: "encoded",
            codec: "image/jpeg",
            profile: E2E_DESKTOP_STREAM_PROFILE,
            frameBudgetBytes: 9_183,
            wireBudgetBytes: 12_500,
            wireBytesPerSecond: 187_500,
            transports: ["direct", "relay", "screenshots"],
            degraded: false,
          };
        case "plugin.desktop_stream.frame":
          return {
            seq: Number(input.seq ?? 1),
            contentType: "image/jpeg",
            dataBase64: TINY_JPEG_BASE64,
            bytes: 4,
            capturedAt: new Date().toISOString(),
            reused: false,
            dropped: 0,
          };
        case "plugin.desktop_stream.screenshot":
          return {
            contentType: "image/jpeg",
            dataBase64: TINY_JPEG_BASE64,
            bytes: 4,
            capturedAt: new Date().toISOString(),
            reused: false,
          };
        case "plugin.desktop_stream.close":
          return { ok: true };
        case "policies.get":
          return { policy: { routing: "lead", collaboration: "roundtable", memory: "on", isolation: "shared" } };
        case "policies.update":
          return { policy: { routing: "lead", collaboration: "roundtable", memory: "on", isolation: "shared", ...input } };
        case "participants.list":
          return input.threadId === "t2"
            ? { members: [
              { id: "member-ada", threadId: "t2", profileId: "codex", role: "lead", enabled: true, revision: 1 },
              { id: "member-lin", threadId: "t2", profileId: "claude", role: "member", enabled: true, revision: 1 },
            ] }
            : { members: [] };
        case "plugin.groups.update":
          return { description: input.description, collaboration: "roundtable", rounds: 2, revision: 1 };
        case "plugin.groups.roundState":
          return {
            roundtable: true,
            rounds: 2,
            currentRound: 1,
            state: "running",
            turnId: "turn-round",
            members: [
              { participantId: "member-ada", name: "Ada", state: "running" },
              { participantId: "member-lin", name: "Lin", state: "pending" },
            ],
          };
        default:
          return {};
      }
    }

    const hub: MockHub = {
      calls,
      assetRequests: [],
      handle: respond,
      releaseUploads() {
        for (const release of uploadWaiters.splice(0)) release();
      },
      setChannelWriteBehavior(behavior) {
        Object.assign(channelWrite, behavior);
      },
      releaseVerify() {
        for (const release of verifyWaiters.splice(0)) release();
      },
      setTerminalSessions(sessions) {
        terminalSessions = sessions;
        terminalCloseFailure = null;
        viewers.clear();
        controllerId = sessions.find((session) => session.controllerId)?.controllerId;
        if (controllerId) viewers.add(controllerId);
      },
      failNextTerminalClose(error = "Terminal close failed") {
        terminalCloseFailure = error;
      },
      failNextThreadUpdate(error = "injected threads.update failure") {
        threadUpdateFailure = error;
      },
      enablePlugin(id) {
        const plugin = plugins.find((entry) => entry.id === id);
        if (!plugin) throw new Error(`unknown plugin ${id}`);
        plugin.enabled = true;
        plugin.revision += 1;
      },
      enablePromptPrediction(options) {
        if (options?.prediction !== undefined) predictionBehavior.prediction = options.prediction;
        if (options?.retryable !== undefined) predictionBehavior.retryable = options.retryable;
        if (options?.probeOutcome !== undefined) predictionBehavior.probeOutcome = options.probeOutcome;
        let plugin = plugins.find((entry) => entry.id === "plugin-prompt-prediction");
        if (!plugin) {
          plugin = { id: "plugin-prompt-prediction", name: "Prompt Prediction", version: "1.0.0", enabled: true, revision: 1, rpcs: [] } as MockPlugin;
          plugins.push(plugin);
        } else {
          plugin.enabled = true;
          plugin.revision += 1;
        }
      },
      setPluginEnabled(id, enabled) {
        const plugin = plugins.find((entry) => entry.id === id);
        if (!plugin) throw new Error(`unknown plugin ${id}`);
        plugin.enabled = enabled;
        plugin.revision += 1;
        const frame = { type: "plugin.changed", pluginId: id, enabled: plugin.enabled, revision: plugin.revision };
        for (const socket of sockets) socket.send(JSON.stringify(frame));
      },
      seedTopics(parentThreadId, topicRows) {
        for (const row of topicRows) {
          const thread = makeThread(row.threadId, row.title, {
            kind: "topic",
            parentThreadId,
            status: row.archived ? "archived" : "active",
            revision: row.revision ?? 1,
            ...(row.autoTitlePending || row.autoTitleUntitled
              ? { policy: { autoTitle: { pending: row.autoTitlePending === true, untitled: row.autoTitleUntitled === true } } as unknown as Thread["policy"] }
              : {}),
          });
          const existing = threads.findIndex((entry) => entry.id === thread.id);
          if (existing >= 0) threads[existing] = thread;
          else threads.push(thread);
          if (!events.has(thread.id)) events.set(thread.id, []);
          if (row.activeTurnCount) {
            workItems.set(thread.id, Array.from({ length: row.activeTurnCount }, (_, index) => ({
              id: `wi-${thread.id}-${index}`,
              turnId: `turn-${thread.id}-${index}`,
              memberId: "lead",
              state: "running",
            } as MockWorkItem)));
          }
        }
      },
      emitTopicUpdated(threadId, title) {
        const thread = find(threadId);
        thread.title = title;
        thread.revision += 1;
        const policy = { ...((thread.policy as Record<string, unknown> | undefined) ?? {}) };
        delete (policy as { autoTitle?: unknown }).autoTitle;
        thread.policy = policy as Thread["policy"];
        const event = makeEvent(thread, "lifecycle", { action: "thread.updated", detail: { title, revision: thread.revision } });
        events.get(thread.id)?.push(event);
        const frame = { type: "thread.event", instanceId: LOCAL, threadId, seq: event.seq, event };
        for (const socket of sockets) socket.send(JSON.stringify(frame));
      },
      completeTurn(threadId) {
        const thread = find(threadId);
        const turnId = lastTurnIds.get(thread.id) ?? `turn-${thread.id}-complete`;
        const started = makeEvent(thread, "lifecycle", { action: "turn.started", turnStatus: "running" });
        started.turnId = turnId;
        events.get(thread.id)?.push(started);
        for (const socket of sockets) socket.send(JSON.stringify({ type: "thread.event", instanceId: LOCAL, threadId, seq: started.seq, event: started }));
        // PRED-008 R2 B-1: the settled turn leaves the running queue in the
        // same step, so a racing turns.queue.list cannot read it back stale.
        workItems.set(thread.id, (workItems.get(thread.id) ?? []).filter((item) => item.turnId !== turnId));
        const settled = makeEvent(thread, "lifecycle", { action: "turn.settled", turnStatus: "completed" });
        settled.turnId = turnId;
        events.get(thread.id)?.push(settled);
        for (const socket of sockets) socket.send(JSON.stringify({ type: "thread.event", instanceId: LOCAL, threadId, seq: settled.seq, event: settled }));
      },
      emitPluginChanged(id) {
        const plugin = plugins.find((entry) => entry.id === id);
        if (!plugin) throw new Error(`unknown plugin ${id}`);
        const frame = { type: "plugin.changed", pluginId: id, enabled: plugin.enabled, revision: plugin.revision };
        for (const socket of sockets) socket.send(JSON.stringify(frame));
      },
      emitThread(threadId, kind, payload, extra) {
        const thread = find(threadId);
        const event: Event = { ...makeEvent(thread, kind, payload), ...(extra ?? {}) };
        events.get(thread.id)?.push(event);
        if (kind === "lifecycle") {
          const action = (payload as { action?: unknown } | null)?.action;
          if (action === "thread.cleared") workItems.delete(thread.id);
          else if (["turn.settled", "turn.failed", "turn.cancelled"].includes(String(action)) && event.turnId) {
            const remaining = (workItems.get(thread.id) ?? []).filter((item) => item.turnId !== event.turnId);
            if (remaining.length) workItems.set(thread.id, remaining);
            else workItems.delete(thread.id);
          }
        }
        const frame = { type: "thread.event", instanceId: LOCAL, threadId, seq: event.seq, event };
        for (const socket of sockets) socket.send(JSON.stringify(frame));
      },
      emitInteraction(threadId, kind = "question") {
        const thread = find(threadId);
        const interaction: Interaction = {
          id: `ask-${interactions.length + 1}`,
          instanceId: LOCAL,
          threadId: thread.id,
          kind,
          status: "open",
          prompt: kind === "permission" ? "Allow the next command?" : "Which branch?",
          createdAt: NOW,
        };
        interactions.push(interaction);
        const frame = { type: "interaction.updated", interaction };
        for (const socket of sockets) socket.send(JSON.stringify(frame));
      },
      lastTurnId(threadId) {
        return lastTurnIds.get(threadId);
      },
      setInteraction(threadId, kind, prompt) {
        interactions.push({
          id: `ask-seed-${interactions.length + 1}`,
          instanceId: LOCAL,
          threadId,
          kind,
          status: "open",
          prompt,
          createdAt: NOW,
          // A current daemon reports the decisions the agent offered on the
          // instance-scoped list; realtime frames stay legacy-shaped.
          ...(kind === "permission" ? { availableOutcomes: ["allow_once", "reject_once"] as const } : {}),
        });
      },
    };

    await use(hub);
  },

  page: async ({ page, hub }, use) => {
    await page.route((url) => new URL(url).pathname.startsWith("/api/"), async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.pathname === "/api/config") {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            hostMode: "local",
            auth: { required: false, mode: "none" },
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
            defaultInstanceId: LOCAL,
            historyRetention: { mode: "server-side", days: 30, maxPerSession: 2000 },
          }),
        });
      }
      if (url.pathname === "/api/me") {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ username: "e2e" }) });
      }
      if (url.pathname === "/api/version") {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ current: "1.0.0", latest: null, updateAvailable: false }) });
      }
      if (url.pathname === "/api/login") {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ username: "e2e" }) });
      }
      if (url.pathname.startsWith("/api/plugins/") && url.pathname.endsWith("/asset.js")) {
        hub.assetRequests.push(url.pathname);
        if (url.pathname.includes("/full-ui/")) {
          return route.fulfill({
            status: 200,
            contentType: "application/javascript",
            body: 'export function activate(ui) { ui.registerCommand({ id: "ship", label: "Ship release", description: "Deploy the current branch", keywords: ["deploy", "production"], category: "Release", shortcut: "Ctrl+Enter", run: () => ui.toast("Plugin command ran", { tone: "success" }) }); ui.override("inbox", (el) => { const box = document.createElement("aside"); box.dataset.test = "plugin-inbox"; box.textContent = "Plugin inbox"; el.append(box); }); ui.slot("composer.toolbar", (el) => { const button = document.createElement("button"); button.type = "button"; button.className = "plugin-composer-tool"; button.dataset.test = "plugin-composer-tool"; button.textContent = "Plugin tool"; el.append(button); }); ui.slot("composer.actions", (el) => { const button = document.createElement("button"); button.type = "button"; button.className = "plugin-composer-action"; button.dataset.test = "plugin-composer-action"; button.textContent = "Act"; el.append(button); }); ui.style(".plugin-composer-tool { height: 1.75rem; padding: 0 0.5rem; border: 1px solid var(--border); border-radius: 999px; background: transparent; color: inherit; font: inherit; font-size: 0.75rem; } .plugin-composer-action { width: 44px; height: 44px; flex: none; border: 1px solid var(--border); border-radius: 999px; background: transparent; color: inherit; font: inherit; font-size: 0.75rem; }"); }',
          });
        }
        const bad = url.pathname.includes("/bad/");
        return route.fulfill({
          status: 200,
          contentType: "application/javascript",
          body: bad
            ? 'export function activate(ui) { ui.slot("topbar.right", () => { throw new Error("bad plugin boom"); }); }'
            : 'export function activate(ui) { const version = new URL(import.meta.url).searchParams.get("v"); ui.slot("topbar.right", (el) => { const button = document.createElement("button"); button.dataset.test = "plugin-topbar"; button.textContent = `Plugin v${version}`; el.append(button); }); ui.override("pane.empty", (el) => { const box = document.createElement("div"); box.dataset.test = "plugin-empty"; box.textContent = "Plugin empty state"; el.append(box); }); ui.style("[data-test=workbench-shell] { --xacpx-plugin-marker: 1; }"); }',
        });
      }
      if (url.pathname.startsWith("/api/plugins/") && url.pathname.endsWith("/style.css")) {
        hub.assetRequests.push(url.pathname);
        return route.fulfill({ status: 200, contentType: "text/css", body: ":root { --xacpx-plugin-style: 1; }" });
      }
      if (url.pathname !== "/api/rpc") {
        return route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "not-found" }) });
      }
      const body = JSON.parse(request.postData() ?? "{}") as { name?: string; input?: Record<string, unknown> };
      const name = body.name ?? "";
      const input = body.input ?? {};
      hub.calls.push({ name, input });
      try {
        const data = await hub.handle(name, input);
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true, data }),
        });
      } catch (error) {
        const code = error && typeof error === "object" && typeof (error as { code?: unknown }).code === "string"
          ? (error as { code: string }).code
          : "rpc-failed";
        return route.fulfill({
          status: 400,
          contentType: "application/json",
          body: JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error), code }),
        });
      }
    });

    await page.routeWebSocket(/\/ws\/rpc/, (socket) => {
      socket.onMessage(() => {});
      // Realtime frames are pushed by `hub.emitThread` / `hub.emitInteraction`.
      sockets.push(socket);
    });
    await use(page);
  },
});
