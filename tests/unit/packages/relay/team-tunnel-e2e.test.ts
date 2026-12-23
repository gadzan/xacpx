import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "bun:test";
import { WebSocket } from "ws";

import {
  TEAM_TUNNEL,
  type TeamRemoteHost,
  type TeamRemoteTransport,
} from "@ganglion/xacpx-relay-protocol";

import { RelayChannel } from "../../../../packages/channel-relay/src/channel";
import type { RelayCredential } from "../../../../packages/channel-relay/src/credential-store";
import { startRelayServer } from "../../../../packages/relay/src/server";

class MemoryCredentialStore {
  constructor(private value: RelayCredential | null = null) {}
  load() { return this.value; }
  save(credential: RelayCredential) { this.value = credential; }
  clear() { this.value = null; }
}

async function waitUntil(predicate: () => boolean, label: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}`);
    await Bun.sleep(10);
  }
}

function makeTeamHost(name: string) {
  const host = {
    opened: [] as unknown[],
    called: [] as unknown[],
    events: [] as unknown[],
    closed: [] as unknown[],
    handleOpen(request: unknown) {
      host.opened.push(request);
      return { ok: true };
    },
    handleCall(request: { method: string; payload: unknown; sourceInstanceId: string }) {
      host.called.push(request);
      return { host: name, method: request.method, payload: request.payload, sourceInstanceId: request.sourceInstanceId };
    },
    handleEvent(request: unknown) {
      host.events.push(request);
    },
    onLinkClosed(event: unknown) {
      host.closed.push(event);
    },
  };
  return host;
}

async function startTeamChannel(input: {
  url: string;
  credentialStore: MemoryCredentialStore;
  host: TeamRemoteHost;
}) {
  const registryDir = mkdtempSync(join(tmpdir(), "xacpx-team-tunnel-e2e-"));
  const transports: TeamRemoteTransport[] = [];
  const channel = new RelayChannel(
    { url: input.url },
    {
      credentialStore: input.credentialStore,
      terminalRegistryDir: registryDir,
      teamRemoteHost: input.host,
      teamRemoteTransportReady: ({ transport }) => {
        transports.push(transport);
      },
    },
  );
  const controller = new AbortController();
  const started = channel.start({
    agent: { chat: async () => ({ text: "" }) },
    abortSignal: controller.signal,
    quota: {} as never,
    logger: {
      info: async () => {},
      warn: async () => {},
      error: async () => {},
      debug: async () => {},
    },
    control: {
      events: { subscribe: () => () => undefined },
      listSessions: () => [],
    } as never,
    coreVersion: "0.24.11-beta.2",
  } as never);
  await waitUntil(() => transports.length > 0, "team transport announcement");
  return {
    transports,
    transport: () => transports[transports.length - 1]!,
    async stop() {
      controller.abort();
      await started.catch(() => {});
      rmSync(registryDir, { recursive: true, force: true });
    },
  };
}

test("real hub + two connectors: same-account open, bidirectional calls/events, browser isolation, disconnect and reopen", async () => {
  const relay = await startRelayServer({ dbPath: ":memory:", httpPort: 0, host: "127.0.0.1" });
  const base = `http://127.0.0.1:${relay.httpPort}`;
  const account = relay.runtime.accounts.createAccount("team-owner");
  const { token: loginToken } = relay.runtime.accounts.createLoginToken(account.id);
  const login = await fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: loginToken }),
  });
  const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
  expect(cookie.length).toBeGreaterThan(0);

  const instanceA = relay.runtime.instances.registerInstanceForAccount(account.id, "team-a");
  const instanceB = relay.runtime.instances.registerInstanceForAccount(account.id, "team-b");
  const gatewayUrl = `ws://127.0.0.1:${relay.httpPort}/gateway`;
  const storeA = new MemoryCredentialStore({
    instanceId: instanceA.instanceId,
    credential: instanceA.credential,
    relayUrl: gatewayUrl,
  });
  const storeB = new MemoryCredentialStore({
    instanceId: instanceB.instanceId,
    credential: instanceB.credential,
    relayUrl: gatewayUrl,
  });

  const hostA = makeTeamHost("a");
  const hostB = makeTeamHost("b");
  let runA: Awaited<ReturnType<typeof startTeamChannel>> | undefined;
  let runB: Awaited<ReturnType<typeof startTeamChannel>> | undefined;
  let runB2: Awaited<ReturnType<typeof startTeamChannel>> | undefined;
  const browser = new WebSocket(`ws://127.0.0.1:${relay.httpPort}/ws/rpc`, { headers: { cookie } });
  const browserFrames: unknown[] = [];
  browser.on("message", (data) => browserFrames.push(JSON.parse(String(data))));
  // The hub legitimately pushes runtime.status to browser sessions when an
  // instance goes online/offline. Team-tunnel traffic must never reach them, so
  // leaks are asserted on tunnel frames while status broadcasts are pinned
  // separately below.
  const tunnelLeaks = () => browserFrames.filter((frame) => {
    const text = JSON.stringify(frame);
    return text.includes("instance.team.") || text.includes(TEAM_TUNNEL.TEAM_EVENT);
  });
  const offlineStatuses = () => browserFrames.filter((frame) => {
    const status = (frame as { type?: string; status?: { online?: boolean } }).status;
    return (frame as { type?: string }).type === "runtime.status" && status?.online === false;
  });

  try {
    await new Promise<void>((resolve, reject) => {
      browser.once("open", () => resolve());
      browser.once("error", reject);
    });

    runA = await startTeamChannel({ url: gatewayUrl, credentialStore: storeA, host: hostA });
    runB = await startTeamChannel({ url: gatewayUrl, credentialStore: storeB, host: hostB });
    await waitUntil(() => relay.runtime.gateway.isOnline(instanceA.instanceId), "instance A online");
    await waitUntil(() => relay.runtime.gateway.isOnline(instanceB.instanceId), "instance B online");
    await waitUntil(() => runA!.transport().isConnected(), "instance A client ready");
    await waitUntil(() => runB!.transport().isConnected(), "instance B client ready");
    const transportA = runA.transport();
    const transportB = runB.transport();

    const aEvents: unknown[] = [];
    const bEvents: unknown[] = [];
    const aClosed: unknown[] = [];
    transportA.onEvent((event) => aEvents.push(event));
    transportB.onEvent((event) => bEvents.push(event));
    transportA.onLinkClosed((event) => aClosed.push(event));

    expect(await transportA.openLink({
      linkId: "link-1",
      leadThreadId: "lead-1",
      targetInstanceId: instanceB.instanceId,
      sourceCoreVersion: "test",
    })).toEqual({ ok: true });
    expect(hostB.opened).toEqual([{
      linkId: "link-1",
      leadThreadId: "lead-1",
      sourceInstanceId: instanceA.instanceId,
      sourceCoreVersion: "test",
    }]);

    expect(await transportA.call({
      linkId: "link-1", method: "catalog", payload: { q: "a->b" },
    })).toEqual({
      host: "b", method: "catalog", payload: { q: "a->b" }, sourceInstanceId: instanceA.instanceId,
    });
    expect(await transportB.call({
      linkId: "link-1", method: "member.read", payload: { memberId: "tm_1" },
    })).toEqual({
      host: "a", method: "member.read", payload: { memberId: "tm_1" }, sourceInstanceId: instanceB.instanceId,
    });

    transportA.sendEvent({ linkId: "link-1", event: "member.updated", payload: { id: "tm_1" } });
    transportB.sendEvent({ linkId: "link-1", event: "dispatch.updated", payload: { id: "d_1" } });
    await waitUntil(() => hostB.events.length === 1 && bEvents.length === 1, "a->b event");
    await waitUntil(() => hostA.events.length === 1 && aEvents.length === 1, "b->a event");
    expect(bEvents[0]).toEqual({
      linkId: "link-1", event: "member.updated", payload: { id: "tm_1" }, sourceInstanceId: instanceA.instanceId,
    });
    expect(aEvents[0]).toEqual({
      linkId: "link-1", event: "dispatch.updated", payload: { id: "d_1" }, sourceInstanceId: instanceB.instanceId,
    });
    await Bun.sleep(120);
    expect(tunnelLeaks()).toEqual([]);

    await runB.stop();
    runB = undefined;
    await waitUntil(() => aClosed.length === 1, "link closed after peer disconnect");
    expect(aClosed[0]).toEqual({ linkId: "link-1", reason: "peer_disconnected" });
    await expect(transportA.call({ linkId: "link-1", method: "catalog", payload: {} }))
      .rejects.toMatchObject({ code: "DELIVERY_DENIED" });
    await waitUntil(() => offlineStatuses().length === 1, "offline runtime.status broadcast to browser");
    expect(offlineStatuses()[0]).toMatchObject({
      type: "runtime.status",
      status: { instanceId: instanceB.instanceId, online: false },
    });
    expect(tunnelLeaks()).toEqual([]);

    const hostB2 = makeTeamHost("b2");
    runB2 = await startTeamChannel({ url: gatewayUrl, credentialStore: storeB, host: hostB2 });
    await waitUntil(() => relay.runtime.gateway.isOnline(instanceB.instanceId), "instance B online after reopen");
    await waitUntil(() => runB2!.transport().isConnected(), "instance B client ready after reopen");
    expect(await transportA.openLink({
      linkId: "link-1",
      leadThreadId: "lead-1",
      targetInstanceId: instanceB.instanceId,
    })).toEqual({ ok: true });
    expect(await transportA.call({
      linkId: "link-1", method: "catalog", payload: { reopened: true },
    })).toEqual({
      host: "b2", method: "catalog", payload: { reopened: true }, sourceInstanceId: instanceA.instanceId,
    });
    await Bun.sleep(80);
    expect(tunnelLeaks()).toEqual([]);
    expect(TEAM_TUNNEL.TEAM_EVENT).toBe("instance.team.event");
  } finally {
    try { browser.close(); } catch { /* ignore */ }
    await runB?.stop();
    await runB2?.stop();
    await runA?.stop();
    await relay.close();
  }
});
