import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocketServer, WebSocket as WsClient } from "ws";
import { startRelayServer, type RelayServerHandle } from "../../packages/relay/src/server";
import {
  MSG,
  decodeEnvelope,
  parseWebServerEvent,
  webClientEnvelope,
  type PublishedAgentEndpointDto,
  type MessageRecordDto,
  type WebServerEvent,
} from "@ganglion/xacpx-relay-protocol";
import { InstanceStore } from "../../packages/relay/src/stores/instances";
import type { MessageHistoryStore } from "../../packages/relay/src/stores/messages";
import { InstanceGateway } from "../../packages/relay/src/gateway/instance-gateway";
import { RelayChannel } from "../../packages/channel-relay/src/channel";
import { CredentialStore } from "../../packages/channel-relay/src/credential-store";
import { MessageChannelRegistry } from "../../src/channels/channel-registry";
import { buildApp, type AppRuntime } from "../../src/main";
import { resolveAcpxCommand } from "../../src/config/resolve-acpx-command";
import { encodeAgentHandle } from "../../src/orchestration/agent-handle";
import { registerKnownChannelId } from "../../src/channels/channel-scope";
import { stableCoordinatorSession } from "../../src/orchestration/coordinator-identity";
registerKnownChannelId("feishu");
const MOCK_AGENT = fileURLToPath(
  new URL("../fixtures/mock-acp-agent.mjs", import.meta.url),
);
const ACPX = resolveAcpxCommand({});

interface HubHarness {
  gateway: InstanceGateway;
  instances: InstanceStore;
  messages: MessageHistoryStore;
  accounts: AccountStore;
  account: { id: string; username: string };
  hubUrl: string;
  httpUrl: string;
  close: () => Promise<void>;
}

async function setupHub(): Promise<HubHarness> {
  const relay = await startRelayServer({
    dbPath: ":memory:",
    httpPort: 0,
    host: "127.0.0.1",
  });
  const account = relay.runtime.accounts.createAccount("alice");

  return {
    gateway: relay.runtime.gateway,
    instances: relay.runtime.instances,
    messages: relay.runtime.messages,
    accounts: relay.runtime.accounts,
    account: { id: account.id, username: "alice" },
    hubUrl: `ws://127.0.0.1:${relay.httpPort}`,
    httpUrl: `http://127.0.0.1:${relay.httpPort}`,
    close: async () => {
      await relay.close();
    },
  };
}

interface RealDaemon {
  runtime: AppRuntime;
  home: string;
  channel: RelayChannel;
  instanceId: string;
  wsDir: string;
  chatKey: string;
  sessionAlias: string;
  coordinatorSession: string;
  readPrompts: () => Promise<string[]>;
  dispose: () => Promise<void>;
}
async function setupDaemon(
  name: string,
  hub: HubHarness,
  options: {
    alias: string;
    displayName: string;
  },
): Promise<RealDaemon> {
  const root = await mkdtemp(join(tmpdir(), `xacpx-ux-hd-${name}-`));
  const home = join(root, "home");
  const wsDir = join(root, "ws");
  await mkdir(home, { recursive: true });
  await mkdir(wsDir, { recursive: true });

  const paired = hub.instances.issuePairingToken(
    hub.account.id,
    `inst-${name}`,
    600_000,
  );
  const creds = new CredentialStore(join(home, "credential.json"));
  creds.save({
    hubUrl: hub.hubUrl,
    token: paired.token,
    instanceId: paired.instanceId,
  });

  const config = {
    agents: {
      mock: {
        driver: "mock",
        argv: ["node", MOCK_AGENT],
      },
    },
    workspaces: {
      default: {
        cwd: wsDir,
      },
    },
    transport: {
      type: "acpx-bridge",
      command: ACPX,
    },
    logging: { level: "error" },
  };
  await writeFile(join(home, "config.json"), JSON.stringify(config, null, 2));
  await writeFile(join(home, "state.json"), JSON.stringify({}, null, 2));
  const channel = new RelayChannel(
    { url: hub.hubUrl, pairingToken: paired.token, name: `inst-${name}` } as never,
    {
      credentialStore: creds,
      terminalRegistryDir: join(home, "relay"),
      endpointSyncDebounceMs: 20,
    },
  );
  const channels = new MessageChannelRegistry([channel]);
  const abort = new AbortController();
  const runtime = await buildApp(
    {
      configPath: join(home, "config.json"),
      statePath: join(home, "state.json"),
      orchestrationSocketPath: join(home, "orchestration.sock"),
    },
    {
      channel: channels,
      canReapQueueOwners: () => true,
    },
  );

  void channels.startAll({
    agent: runtime.agent,
    abortSignal: abort.signal,
    quota: runtime.quota,
    logger: runtime.logger,
    coreVersion: "0.22.0",
    control: runtime.control,
    sessionResources: runtime.sessionResources,
    activeTurns: runtime.activeTurns,
  } as never);
  const chatKey = `relay:${name}`;
  const session = await runtime.control.createSession(chatKey, options.alias, "mock", "default");
  await runtime.control.setSessionDisplayName(
    chatKey,
    options.alias,
    options.displayName,
  );
  channel.syncAgentEndpointsNow();

  const readPrompts = async (): Promise<string[]> => {
    try {
      const raw = await readFile(join(wsDir, ".mock-agent-prompts.json"), "utf8");
      return JSON.parse(raw) as string[];
    } catch {
      return [];
    }
  };

  return {
    runtime,
    home,
    channel,
    instanceId: paired.instanceId,
    wsDir,
    chatKey,
    sessionAlias: options.alias,
    coordinatorSession: session.transportSession,
    readPrompts,
    dispose: async () => {
      abort.abort();
      await runtime.dispose();
      await rm(root, { recursive: true, force: true }).catch(() => {});
    },
  };
}

async function waitUntil(
  fn: () => boolean | Promise<boolean>,
  timeoutMs = 20_000,
  context?: () => string,
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await fn()) return;
    await Bun.sleep(50);
  }
  const extra = context ? ` (${context()})` : "";
  throw new Error(`waitUntil timed out after ${timeoutMs}ms${extra}`);
}

test(
  "Production Collaboration UX Hard Gate: Canonical Directory -> @Mention -> Directive -> Inbound Wake -> History Persistence",
  async () => {
    const hub = await setupHub();

    const daemonA = await setupDaemon("daemonA", hub, {
      alias: "coordinator",
      displayName: "Main Coordinator",
    });

    const daemonB = await setupDaemon("daemonB", hub, {
      alias: "backend",
      displayName: "Backend Service",
    });

    // Warm up session B BEFORE opening web client observation window
    const warmB = await daemonB.runtime.control.prompt({
      chatKey: daemonB.chatKey,
      sessionAlias: daemonB.sessionAlias,
      text: "warmup-B",
      senderId: "test",
      isOwner: true,
    });
    expect(warmB.ok).toBe(true);

    const webToken = hub.accounts.createWebSession(hub.account.id, "tok-1", 600_000);
    const webWs = new WsClient(`${hub.hubUrl}/ws`, {
      headers: { cookie: `xrelay_session=${webToken}` },
    });
    const webEvents: WebServerEvent[] = [];
    webWs.on("message", (raw) => {
      const decoded = decodeEnvelope(String(raw));
      if (decoded.ok) {
        const ev = parseWebServerEvent(decoded.envelope);
        if (ev) webEvents.push(ev);
      }
    });
    await new Promise<void>((resolve, reject) => {
      webWs.on("open", () => resolve());
      webWs.on("error", reject);
    });

    try {
      let instA!: { id: string };
      let instB!: { id: string };
      await waitUntil(() => {
        const list = hub.instances.listByAccount(hub.account.id);
        const a = list.find((i) => i.name === "inst-daemonA");
        const b = list.find((i) => i.name === "inst-daemonB");
        if (a && b) {
          instA = a;
          instB = b;
          return true;
        }
        return false;
      });

      // Subscribe web client to instances
      webWs.send(JSON.stringify(webClientEnvelope({ kind: "subscribe", instanceIds: [instA.id, instB.id] })));

      await waitUntil(() => {
        const lastDir = webEvents.filter((e): e is Extract<WebServerEvent, { kind: "agent-directory" }> => e.kind === "agent-directory").pop();
        if (!lastDir) return false;
        const hasA = lastDir.endpoints.some((e) => e.displayName === "Main Coordinator");
        const hasB = lastDir.endpoints.some((e) => e.displayName === "Backend Service");
        return hasA && hasB;
      });
      // 2. Web client fetches canonical directory from HTTP bootstrap endpoint
      const dirRes = await fetch(`${hub.httpUrl}/api/agent-directory`, {
        headers: { cookie: `xrelay_session=${webToken}` },
      });
      expect(dirRes.status).toBe(200);
      const dirData = (await dirRes.json()) as { endpoints: PublishedAgentEndpointDto[] };
      const epA = dirData.endpoints.find((e) => e.displayName === "Main Coordinator")!;
      const epB = dirData.endpoints.find((e) => e.displayName === "Backend Service")!;
      expect(epA).toBeDefined();
      expect(epB).toBeDefined();
      const handleA = encodeAgentHandle({ nodeId: epA.nodeId, endpointId: epA.endpointId });
      const handleB = encodeAgentHandle({ nodeId: epB.nodeId, endpointId: epB.endpointId });
      const rpcRes = (await hub.gateway.sendRequest(instA.id, "control.prompt", {
        chatKey: daemonA.chatKey,
        sessionAlias: daemonA.sessionAlias,
        text: "Please coordinate with @Backend Service regarding schema migration",
        senderId: "user-alice",
        agentMentions: [
          {
            range: [23, 39],
            handle: handleB, // Canonical handle from published directory
          },
        ],
      })) as { ok?: boolean };
      expect(rpcRes.ok).toBe(true);
      // 4. Verify Session A executed with the trusted collaboration directive
      await waitUntil(async () => {
        const p = await daemonA.readPrompts();
        return p.some((text) => text.includes("<xacpx-collaboration-directive origin=\"xacpx-server\">"));
      });
      const turnPromptA = (await daemonA.readPrompts()).find((t) => t.includes("<xacpx-collaboration-directive origin=\"xacpx-server\">"))!;
      expect(turnPromptA).toContain(`handle="${handleB}"`);
      expect(turnPromptA).toContain('display-name="Backend Service"');
      expect(turnPromptA).toContain("<user-prompt>\nPlease coordinate with @Backend Service regarding schema migration\n</user-prompt>");
      // 5. Session A sends peer message to Session B
      // Hard Gate: Capture baseline event index so assertions ONLY evaluate events emitted AFTER peer send
      const eventStartIndex = webEvents.length;

      const receiptA = await daemonA.runtime.agentMessaging!.send(
        { coordinatorSession: daemonA.coordinatorSession },
        {
          to: handleB,
          content: "Can we drop legacy_id in v2?",
        },
      );
      expect(["injected", "queued"]).toContain(receiptA.status);
      expect(receiptA.messageId).toBeDefined();
      // 6. Hard Gate: Active+idle Session B WAKES UP and Relay Web receives live turn pipeline!
      // Assert that strictly POST-SEND events contain B's turn-started (working), turn-output, and turn-finished (idle)
      let bOutputChunk = "";
      await waitUntil(
        () => {
          const peerEvents = webEvents.slice(eventStartIndex);
          const bStarted = peerEvents.some(
            (e) => e.kind === "control-event" && e.instanceId === instB.id && e.event?.type === "turn-started" && e.event?.sessionAlias === "backend",
          );
          const bOutput = peerEvents.find(
            (e) => e.kind === "control-event" && e.instanceId === instB.id && e.event?.type === "turn-output" && e.event?.sessionAlias === "backend",
          );
          if (bOutput && bOutput.kind === "control-event" && bOutput.event.type === "turn-output") {
            bOutputChunk = bOutput.event.chunk;
          }
          const bFinished = peerEvents.some(
            (e) => e.kind === "control-event" && e.instanceId === instB.id && e.event?.type === "turn-finished" && e.event?.sessionAlias === "backend" && e.event?.ok === true,
          );
          return bStarted && Boolean(bOutputChunk) && bFinished;
        },
        25_000,
        () => `peerEvents=${JSON.stringify(webEvents.slice(eventStartIndex))}`,
      );

      // Verify Session B's live turn output contains the exact incoming envelope
      expect(bOutputChunk).toContain("&lt;xacpx-message");
      expect(bOutputChunk).toContain(handleA);
      expect(bOutputChunk).toContain(receiptA.messageId);
      expect(bOutputChunk).toContain("Can we drop legacy_id in v2?");

      // 7. Session B replies to Session A
      const replyStartIndex = webEvents.length;
      const replyReceipt = await daemonB.runtime.agentMessaging!.send(
        { coordinatorSession: daemonB.coordinatorSession },
        {
          to: handleA,
          content: "Yes, legacy_id is deprecated and safe to drop.",
          replyTo: receiptA.messageId,
        },
      );
      expect(["injected", "queued"]).toContain(replyReceipt.status);
      let aReplyChunk = "";
      await waitUntil(
        () => {
          const replyEvents = webEvents.slice(replyStartIndex);
          const aStarted = replyEvents.some(
            (e) => e.kind === "control-event" && e.instanceId === instA.id && e.event?.type === "turn-started" && e.event?.sessionAlias === "coordinator",
          );
          const aOutput = replyEvents.find(
            (e) => e.kind === "control-event" && e.instanceId === instA.id && e.event?.type === "turn-output" && e.event?.sessionAlias === "coordinator",
          );
          if (aOutput && aOutput.kind === "control-event" && aOutput.event.type === "turn-output") {
            aReplyChunk = aOutput.event.chunk;
          }
          const aFinished = replyEvents.some(
            (e) => e.kind === "control-event" && e.instanceId === instA.id && e.event?.type === "turn-finished" && e.event?.sessionAlias === "coordinator" && e.event?.ok === true,
          );
          return aStarted && Boolean(aReplyChunk) && aFinished;
        },
        25_000,
        () => `replyEvents=${JSON.stringify(webEvents.slice(replyStartIndex))}`,
      );

      expect(aReplyChunk).toContain("&lt;xacpx-message");
      expect(aReplyChunk).toContain("Yes, legacy_id is deprecated and safe to drop.");
      expect(aReplyChunk).toContain(receiptA.messageId);
      const pageA = hub.messages.listBySession(hub.account.id, instA.id, "coordinator");
      const pageB = hub.messages.listBySession(hub.account.id, instB.id, "backend");
      const messagesA = pageA.messages;
      const messagesB = pageB.messages;

      // Session A must have the Outbound Sent card and Inbound Received reply card
      const sentOnA = messagesA.find((m) => m.structured?.agentMessage?.direction === "sent");
      expect(sentOnA).toBeDefined();
      expect(sentOnA!.structured?.agentMessage?.content).toBe("Can we drop legacy_id in v2?");
      expect(sentOnA!.structured?.agentMessage?.peer.displayName).toBe("Backend Service");

      const replyOnA = messagesA.find((m) => m.structured?.agentMessage?.direction === "received");
      expect(replyOnA).toBeDefined();
      expect(replyOnA!.structured?.agentMessage?.content).toBe("Yes, legacy_id is deprecated and safe to drop.");
      expect(replyOnA!.structured?.agentMessage?.replyTo).toBe(receiptA.messageId);

      // Session B must have the Inbound Received card and Outbound Sent reply card
      const receivedOnB = messagesB.find((m) => m.structured?.agentMessage?.direction === "received");
      expect(receivedOnB).toBeDefined();
      expect(receivedOnB!.structured?.agentMessage?.content).toBe("Can we drop legacy_id in v2?");
      expect(receivedOnB!.structured?.agentMessage?.peer.displayName).toBe("Main Coordinator");

      const sentReplyOnB = messagesB.find((m) => m.structured?.agentMessage?.direction === "sent");
      expect(sentReplyOnB).toBeDefined();
      expect(sentReplyOnB!.structured?.agentMessage?.content).toBe("Yes, legacy_id is deprecated and safe to drop.");
      expect(sentReplyOnB!.structured?.agentMessage?.replyTo).toBe(receiptA.messageId);

      // Gate C: Timeline Purity — No raw <xacpx-message> user row exists in the hub transcript
      const rawInboundUserRowB = messagesB.find(
        (m) => m.direction === "in" && m.text.includes("<xacpx-message") && !m.structured?.agentMessage,
      );
      expect(rawInboundUserRowB).toBeUndefined();

      // Gate A: Working Target Serialization (Queue-Next-Turn, NEVER Parallel Turn)
      const busyEventStart = webEvents.length;
      const delayedTurnB = daemonB.runtime.control.prompt({
        chatKey: daemonB.chatKey,
        sessionAlias: daemonB.sessionAlias,
        text: "delay-3000",
        senderId: "test",
        isOwner: true,
      });

      // Wait until B has claimed the in-flight slot and is actively running
      await waitUntil(() => daemonB.runtime.control.isBusy(daemonB.chatKey, daemonB.sessionAlias));

      const queuedReceipt = await daemonA.runtime.agentMessaging!.send(
        { coordinatorSession: daemonA.coordinatorSession },
        {
          to: handleB,
          content: "Queued while B was busy",
        },
      );
      expect(queuedReceipt.status).toBe("queued");
      await delayedTurnB;
      await waitUntil(() => {
        const afterEvents = webEvents.slice(busyEventStart);
        return afterEvents.filter(
          (e) => e.kind === "control-event" && e.instanceId === instB.id && e.event?.type === "turn-finished" && e.event?.sessionAlias === "backend",
        ).length >= 2;
      });

      // Strict event sequence ordering assertion: first turn-started < first turn-finished < peer turn-started
      const bControlEvents = webEvents
        .slice(busyEventStart)
        .filter((e) => e.kind === "control-event" && e.instanceId === instB.id && e.event?.sessionAlias === "backend");
      const firstTurnStartedIdx = bControlEvents.findIndex((e) => e.event?.type === "turn-started");
      const firstTurnFinishedIdx = bControlEvents.findIndex((e) => e.event?.type === "turn-finished");
      const peerTurnStartedIdx = bControlEvents.findIndex((e, idx) => idx > firstTurnFinishedIdx && e.event?.type === "turn-started");
      expect(firstTurnStartedIdx).toBeGreaterThanOrEqual(0);
      expect(firstTurnFinishedIdx).toBeGreaterThan(firstTurnStartedIdx);
      expect(peerTurnStartedIdx).toBeGreaterThan(firstTurnFinishedIdx);
      // Gate B: Admission Failure Honesty (Queue Depth Limit Rejection)
      // Fill B's prompt queue up to QUEUE_MAX_DEPTH (20 items) while B is running
      const holderTurn = daemonB.runtime.control.prompt({
        chatKey: daemonB.chatKey,
        sessionAlias: daemonB.sessionAlias,
        text: "delay-3000",
        senderId: "test",
        isOwner: true,
      });
      await waitUntil(() => daemonB.runtime.control.isBusy(daemonB.chatKey, daemonB.sessionAlias));
      const fillerPromises: Promise<unknown>[] = [];
      for (let i = 0; i < 20; i++) {
        fillerPromises.push(
          daemonB.runtime.control.prompt({
            chatKey: daemonB.chatKey,
            sessionAlias: daemonB.sessionAlias,
            text: `filler-prompt-${i}`,
            senderId: "test",
            isOwner: true,
          }),
        );
      }
      await waitUntil(() => daemonB.runtime.control.queueLength(daemonB.chatKey, daemonB.sessionAlias) === 20);
      // Next peer message MUST be honestly rejected with MESSAGE_QUEUE_FULL
      await expect(
        daemonA.runtime.agentMessaging!.send(
          { coordinatorSession: daemonA.coordinatorSession },
          {
            to: handleB,
            content: "Should exceed queue capacity",
          },
        ),
      ).rejects.toMatchObject({
        code: "MESSAGE_QUEUE_FULL",
      });

      // Failed delivery MUST create a failed message card on sender timeline (Non-blocker 3)
      await waitUntil(() => {
        const page = hub.messages.listBySession(hub.account.id, instA.id, daemonA.sessionAlias);
        return page.messages.some(
          (m) => m.structured?.agentMessage?.content === "Should exceed queue capacity" && m.structured?.agentMessage?.status === "failed",
        );
      });
      const failedCard = hub.messages.listBySession(hub.account.id, instA.id, daemonA.sessionAlias).messages.find(
        (m) => m.structured?.agentMessage?.content === "Should exceed queue capacity" && m.structured?.agentMessage?.status === "failed",
      );
      expect(failedCard).toBeDefined();

      await holderTurn;
      await Promise.all(fillerPromises);
      // Gate D: Archive Race Safety (Fail Closed, Never Restore Sleeping Session)
      // Archive Session B
      await daemonB.runtime.control.archiveSession(daemonB.chatKey, daemonB.sessionAlias);

      // Inbound peer message must fail closed with TARGET_NOT_FOUND or TARGET_UNAVAILABLE
      try {
        await daemonA.runtime.agentMessaging!.send(
          { coordinatorSession: daemonA.coordinatorSession },
          {
            to: handleB,
            content: "Message to sleeping session",
          },
        );
        expect.unreachable();
      } catch (err: unknown) {
        const code = (err as { code?: string }).code;
        expect(["TARGET_UNAVAILABLE", "TARGET_NOT_FOUND"]).toContain(code);
      }
      // Session B must still be archived (not automatically woken up by peer message)
      const bInternalAlias = await daemonB.runtime.sessions.resolveAliasForChat(daemonB.chatKey, daemonB.sessionAlias);
      const bArchivedCheck = await daemonB.runtime.sessions.getSession(bInternalAlias);
      expect(bArchivedCheck?.archived).toBe(true);

      // Negative Hard Gate 1: Raw @Backend typing without structured mention produces NO directive
      const rawPrompt = await daemonA.runtime.control.prompt({
        chatKey: daemonA.chatKey,
        sessionAlias: daemonA.sessionAlias,
        text: "Tell @Backend Service to hold off",
        senderId: "user-alice",
      });
      expect(rawPrompt.ok).toBe(true);
      const rawPromptRecord = (await daemonA.readPrompts()).pop()!;
      expect(rawPromptRecord).not.toContain("<xacpx-collaboration-directive");
      expect(rawPromptRecord).not.toContain("<user-prompt>");
      expect(rawPromptRecord).toContain("Tell @Backend Service to hold off");
      // Gate E — Cross-Target Isolation
      const reviewerSession = await daemonB.runtime.control.createSession(daemonB.chatKey, "reviewer", "mock", "default");
      await daemonB.runtime.control.setSessionDisplayName(daemonB.chatKey, "reviewer", "Reviewer Agent");
      await daemonB.runtime.control.unarchiveSession(daemonB.chatKey, daemonB.sessionAlias);
      daemonB.channel.syncAgentEndpointsNow();

      await waitUntil(async () => {
        const list = await daemonA.runtime.agentMessaging!.listReachable({ coordinatorSession: daemonA.coordinatorSession });
        return (
          list.some((e) => e.displayName === "Reviewer Agent") &&
          list.some((e) => e.displayName === "Backend Service")
        );
      });

      const listE = await daemonA.runtime.agentMessaging!.listReachable({ coordinatorSession: daemonA.coordinatorSession });
      const handleReviewer = listE.find((e) => e.displayName === "Reviewer Agent")!.handle;
      const handleBackendFresh = listE.find((e) => e.displayName === "Backend Service")!.handle;

      // Concurrently send A -> Backend and A -> Reviewer
      const [receiptE1, receiptE2] = await Promise.all([
        daemonA.runtime.agentMessaging!.send(
          { coordinatorSession: daemonA.coordinatorSession },
          { to: handleBackendFresh, content: "Directive to Backend Service" },
        ),
        daemonA.runtime.agentMessaging!.send(
          { coordinatorSession: daemonA.coordinatorSession },
          { to: handleReviewer, content: "Directive to Reviewer Agent" },
        ),
      ]);
      expect(receiptE1.status).toBe("injected");
      expect(receiptE2.status).toBe("injected");

      await waitUntil(async () => {
        const prompts = await daemonB.readPrompts();
        return (
          prompts.some((p) => p.includes("Directive to Backend Service")) &&
          prompts.some((p) => p.includes("Directive to Reviewer Agent"))
        );
      });
      await waitUntil(() => !daemonB.runtime.control.isBusy(daemonB.chatKey, "backend") && !daemonB.runtime.control.isBusy(daemonB.chatKey, "reviewer"));

      // Gate F — Cross-Source Queue Context Preservation
      const gateFStart = webEvents.length;
      const peerTurnF = daemonA.runtime.agentMessaging!.send(
        { coordinatorSession: daemonA.coordinatorSession },
        { to: handleBackendFresh, content: "delay-1500 Peer prompt on Backend" },
      );
      await waitUntil(() => daemonB.runtime.control.isBusy(daemonB.chatKey, daemonB.sessionAlias));
      const userPromptF = daemonB.runtime.control.prompt({
        chatKey: daemonB.chatKey,
        sessionAlias: daemonB.sessionAlias,
        text: "Relay Web User Prompt",
        senderId: "web-alice",
        isOwner: true,
      });
      await waitUntil(() => daemonB.runtime.control.queueLength(daemonB.chatKey, daemonB.sessionAlias) === 1);
      await peerTurnF;
      await userPromptF;

      await waitUntil(() => {
        return webEvents
          .slice(gateFStart)
          .some(
            (e) =>
              e.kind === "control-event" &&
              e.instanceId === instB.id &&
              e.event?.type === "turn-started" &&
              e.event?.prompt === "Relay Web User Prompt",
          );
      });
      const userEventF = webEvents
        .slice(gateFStart)
        .find(
          (e) =>
            e.kind === "control-event" &&
            e.instanceId === instB.id &&
            e.event?.type === "turn-started" &&
            e.event?.prompt === "Relay Web User Prompt",
        );
      expect(userEventF).toBeDefined();
      expect(userEventF!.event?.chatKey).toBe(daemonB.chatKey);
      // Gate G — Exact Canonical Identity (relay:backend vs feishu:backend)
      await daemonB.runtime.control.createSession("feishu:test", "backend", "mock", "default");
      await daemonB.runtime.control.setSessionDisplayName("feishu:test", "backend", "Feishu Backend");
      daemonB.channel.syncAgentEndpointsNow();

      await waitUntil(async () => {
        const list = await daemonA.runtime.agentMessaging!.listReachable({ coordinatorSession: daemonA.coordinatorSession });
        return list.some((e) => e.displayName === "Feishu Backend");
      });
      const listG = await daemonA.runtime.agentMessaging!.listReachable({ coordinatorSession: daemonA.coordinatorSession });
      const epFeishu = listG.find((e) => e.displayName === "Feishu Backend")!;

      // Make relay:backend busy
      const relayBusyTurn = daemonB.runtime.control.prompt({
        chatKey: daemonB.chatKey,
        sessionAlias: daemonB.sessionAlias,
        text: "delay-2000 Busy turn on relay backend",
        senderId: "test",
        isOwner: true,
      });
      await waitUntil(() => daemonB.runtime.control.isBusy(daemonB.chatKey, daemonB.sessionAlias));

      // Send peer message to feishu:backend -> MUST be injected immediately (NOT queued behind relay:backend)
      const feishuReceipt = await daemonA.runtime.agentMessaging!.send(
        { coordinatorSession: daemonA.coordinatorSession },
        { to: epFeishu.handle, content: "Hello Feishu Backend" },
      );
      expect(feishuReceipt.status).toBe("injected");
      await relayBusyTurn;
      // Gate H — Actual Archive Race (Removing Teardown Guard)
      let unblockArchive!: () => void;
      const archiveGate = new Promise<void>((resolve) => {
        unblockArchive = resolve;
      });
      const controlAny = daemonB.runtime.control as unknown as {
        deps: { archiveSessionWithTransport: (alias: string) => Promise<void> };
      };
      const origArchiveTransport = controlAny.deps.archiveSessionWithTransport;
      controlAny.deps.archiveSessionWithTransport = async (alias: string) => {
        await archiveGate;
        return await origArchiveTransport(alias);
      };

      const archiveReviewerPromise = daemonB.runtime.control.archiveSession(daemonB.chatKey, "reviewer");

      // Wait until clearSession has completed and removing is set
      await waitUntil(() => {
        return daemonB.runtime.control.queueLength(daemonB.chatKey, "reviewer") === 0;
      });

      // While archive teardown is in flight, an inbound peer message MUST immediately reject with TARGET_UNAVAILABLE
      await expect(
        daemonA.runtime.agentMessaging!.send(
          { coordinatorSession: daemonA.coordinatorSession },
          { to: handleReviewer, content: "Message during in-flight archive" },
        ),
      ).rejects.toMatchObject({
        code: "TARGET_UNAVAILABLE",
      });

      // Queue length must remain 0 (never enqueued!)
      expect(daemonB.runtime.control.queueLength(daemonB.chatKey, "reviewer")).toBe(0);

      // Release archive
      unblockArchive();
      await archiveReviewerPromise;
      controlAny.deps.archiveSessionWithTransport = origArchiveTransport;
      const revInternal = await daemonB.runtime.sessions.resolveAliasForChat(daemonB.chatKey, "reviewer");
      const revState = await daemonB.runtime.sessions.getSession(revInternal);
      expect(revState?.archived).toBe(true);

      // Gate I — Peer Turn Route-Context Isolation (Blocker 1)
      // 1. Human prompt establishes real coordinator route context
      await daemonB.runtime.control.prompt({
        chatKey: daemonB.chatKey,
        sessionAlias: daemonB.sessionAlias,
        text: "Human prompt establishing real route context",
        senderId: "alice",
        isOwner: true,
      });
      const bCoordinatorSession = daemonB.coordinatorSession;
      const routeKey = stableCoordinatorSession(bCoordinatorSession);
      const readStateB = async () =>
        JSON.parse(await readFile(join(daemonB.home, "state.json"), "utf8"));
      const stateBefore = (await readStateB()).orchestration?.coordinatorRoutes?.[routeKey];
      expect(stateBefore).toBeDefined();
      expect(stateBefore.chatKey).toBe(daemonB.chatKey);
      // 2. Peer message from A arrives and executes on B
      const peerTurnI = await daemonA.runtime.agentMessaging!.send(
        { coordinatorSession: daemonA.coordinatorSession },
        { to: handleBackendFresh, content: "Peer message to test route isolation" },
      );
      expect(peerTurnI.status).toBe("injected");
      await waitUntil(async () => {
        const prompts = await daemonB.readPrompts();
        return prompts.some((p) => p.includes("Peer message to test route isolation"));
      });
      await waitUntil(() => !daemonB.runtime.control.isBusy(daemonB.chatKey, daemonB.sessionAlias));
      // 3. Coordinator route on B MUST still point to real human chatKey, NOT relay:agent-message:...
      const stateAfter = (await readStateB()).orchestration?.coordinatorRoutes?.[routeKey];
      expect(stateAfter).toBeDefined();
      expect(stateAfter.chatKey).toBe(daemonB.chatKey);
      expect(stateAfter.chatKey).not.toContain("agent-message");

      // Gate J — Logical Agent Live Activity Lifecycle (Blocker 2)
      // 1. Wait for B to be settled idle in A's directory after Gate I finishes
      await waitUntil(async () => {
        const list = await daemonA.runtime.agentMessaging!.listReachable({ coordinatorSession: daemonA.coordinatorSession });
        const ep = list.find((e) => e.displayName === "Backend Service");
        return ep?.state === "idle" && ep?.activity?.status === "idle";
      });
      const listJ1 = await daemonA.runtime.agentMessaging!.listReachable({ coordinatorSession: daemonA.coordinatorSession });
      const epBJ1 = listJ1.find((e) => e.displayName === "Backend Service");
      expect(epBJ1).toBeDefined();
      expect(epBJ1!.state).toBe("idle");
      expect(epBJ1!.activity?.status).toBe("idle");
      // 2. B starts a long-running turn
      const bLiveTurn = daemonB.runtime.control.prompt({
        chatKey: daemonB.chatKey,
        sessionAlias: daemonB.sessionAlias,
        text: "delay-2500 Live activity status test",
        senderId: "alice",
        isOwner: true,
      });
      await waitUntil(() => daemonB.runtime.control.isBusy(daemonB.chatKey, daemonB.sessionAlias));

      // 3. Remote A directory automatically reflects B as working
      await waitUntil(async () => {
        const list = await daemonA.runtime.agentMessaging!.listReachable({ coordinatorSession: daemonA.coordinatorSession });
        const b = list.find((e) => e.displayName === "Backend Service");
        return b?.state === "running" && b?.activity?.status === "working";
      });

      // 4. B finishes turn
      await bLiveTurn;

      // 5. Remote A directory automatically returns B to idle
      await waitUntil(async () => {
        const list = await daemonA.runtime.agentMessaging!.listReachable({ coordinatorSession: daemonA.coordinatorSession });
        const b = list.find((e) => e.displayName === "Backend Service");
        return b?.state === "idle" && b?.activity?.status === "idle";
      });

      // Gate K — Selector Criteria Validation (Non-blocker 1)
      // selector: {} must be rejected
      await expect(
        daemonA.runtime.agentMessaging!.send(
          { coordinatorSession: daemonA.coordinatorSession },
          { selector: {}, content: "Empty selector" },
        ),
      ).rejects.toMatchObject({
        code: "TARGET_NOT_FOUND",
      });
    } finally {
      webWs.close();
      await daemonA.dispose();
      await daemonB.dispose();
      await hub.close();
    }
  },
  120_000,
);
