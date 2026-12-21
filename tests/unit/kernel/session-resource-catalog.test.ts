import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { RelayChannel } from "../../../packages/channel-relay/src/channel";
import { createNoopAppLogger } from "../../../src/logging/app-logger";
import { bootXacpxKernel, type BootedXacpxKernel } from "../../../src/kernel/bootstrap";
import type { ChannelStartInput, SessionResourceLifecycleEvent } from "../../../src/channels/types";
import type { DbService } from "../../../src/threads/db";
import { InMemoryRmuxDriver } from "../../helpers/in-memory-rmux-driver";

const resources: Array<{ boot: BootedXacpxKernel; dir: string }> = [];

afterEach(async () => {
  while (resources.length > 0) {
    const entry = resources.pop()!;
    await entry.boot.stop();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        rmSync(entry.dir, { recursive: true, force: true });
        break;
      } catch {
        await Bun.sleep(25);
      }
    }
  }
});

async function boot(root: string): Promise<BootedXacpxKernel> {
  return bootXacpxKernel({
    instanceId: "paired-instance",
    stateDir: root,
    dbPath: join(root, "kernel.sqlite"),
    workspaces: [{ name: "ws", cwd: root }],
    marketPlugin: false,
    schedulerPlugin: false,
    mcpPlugin: false,
    webShellPlugin: false,
    channelBridge: { logger: createNoopAppLogger() },
  });
}

async function waitFor<T>(read: () => T | undefined, label: string): Promise<T> {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    const value = read();
    if (value !== undefined) return value;
    await Bun.sleep(10);
  }
  throw new Error(`timed out waiting for ${label}`);
}

test("kernel catalog reflects real threads and workspace lifecycle", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-catalog-"));
  const kernel = await boot(root);
  resources.push({ boot: kernel, dir: root });

  const created = await kernel.rpc.dispatch("threads.create", {
    instanceId: "paired-instance",
    kind: "direct",
    workspace: "ws",
    title: "Terminal thread",
  }) as { thread: { id: string } };
  const threadId = created.thread.id;

  expect(await kernel.sessionResources.list("relay")).toEqual([{
    channelId: "relay",
    logicalSessionId: threadId,
    internalAlias: threadId,
    displayAlias: "Terminal thread",
    workspace: "ws",
    cwd: root,
    archived: false,
  }]);
  expect(await kernel.sessionResources.resolve("relay:chat", threadId)).toMatchObject({
    logicalSessionId: threadId,
    channelId: "relay",
    workspace: "ws",
    cwd: root,
    archived: false,
  });
  expect(await kernel.sessionResources.resolve("relay:chat", "Terminal thread")).toMatchObject({
    logicalSessionId: threadId,
  });

  const events: SessionResourceLifecycleEvent[] = [];
  const unsubscribe = kernel.sessionResources.subscribe((event) => events.push(event));

  await kernel.rpc.dispatch("threads.archive", {
    instanceId: "paired-instance",
    threadId,
    archived: true,
  });
  const archived = await waitFor(
    () => events.find((event) => event.type === "archived"),
    "archived event",
  );
  expect(archived.session.logicalSessionId).toBe(threadId);
  expect((await kernel.sessionResources.list("relay"))[0]!.archived).toBe(true);

  await kernel.rpc.dispatch("threads.archive", {
    instanceId: "paired-instance",
    threadId,
    archived: false,
  });
  await waitFor(() => events.find((event) => event.type === "restored"), "restored event");

  await kernel.rpc.dispatch("threads.delete", {
    instanceId: "paired-instance",
    threadId,
    mode: "delete",
  });
  const removed = await waitFor(
    () => events.find((event) => event.type === "removed"),
    "removed event",
  );
  expect(removed.session.logicalSessionId).toBe(threadId);
  expect(await kernel.sessionResources.list("relay")).toEqual([]);
  unsubscribe();
});

test("internal team execution threads stay out of relay catalog list, resolve and snapshot", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-catalog-internal-"));
  const kernel = await boot(root);
  resources.push({ boot: kernel, dir: root });

  const lead = await kernel.rpc.dispatch("threads.create", {
    instanceId: "paired-instance",
    kind: "group",
    agent: "codex",
    workspace: "ws",
    title: "Lead",
  }) as { thread: { id: string } };
  const internalThread = await kernel.rpc.dispatch("threads.create", {
    instanceId: "paired-instance",
    kind: "session",
    agent: "codex",
    workspace: "ws",
    title: "Shared title",
  }) as { thread: { id: string } };
  const internalId = internalThread.thread.id;
  const internalDb = kernel.db as unknown as DbService;
  internalDb.transaction((session) => session.run("UPDATE threads SET usage = 'team-internal' WHERE id = ?", [internalId]), "immediate");

  const normal = await kernel.rpc.dispatch("threads.create", {
    instanceId: "paired-instance",
    kind: "direct",
    workspace: "ws",
    title: "Shared title",
  }) as { thread: { id: string } };

  const listed = await kernel.sessionResources.list("relay");
  expect(listed.map((item) => item.logicalSessionId)).toEqual(expect.arrayContaining([lead.thread.id, normal.thread.id]));
  expect(listed.some((item) => item.logicalSessionId === internalId)).toBe(false);

  // Same display title: the visible thread resolves, the hidden internal id never does.
  expect(await kernel.sessionResources.resolve("relay:chat", "Shared title")).toMatchObject({
    logicalSessionId: normal.thread.id,
  });
  expect(await kernel.sessionResources.resolve("relay:chat", internalId)).toBeNull();
  expect(await kernel.sessionResources.resolve("relay:chat", normal.thread.id)).toMatchObject({
    logicalSessionId: normal.thread.id,
  });

  // The lifecycle snapshot also excludes the internal thread.
  const unsubscribe = kernel.sessionResources.subscribe(() => {});
  const snapshot = (kernel.sessionResources as unknown as { snapshot: Map<string, { logicalSessionId: string }> }).snapshot;
  expect(snapshot.has(internalId)).toBe(false);
  expect(snapshot.has(normal.thread.id)).toBe(true);
  unsubscribe();

  // Public threads.create cannot request the internal usage; the query projection can still filter it.
  await expect(kernel.rpc.dispatch("threads.create", {
    instanceId: "paired-instance",
    kind: "direct",
    workspace: "ws",
    title: "Sneaky internal",
    usage: "team-internal",
  })).rejects.toThrow(/unknown key/);
  const internal = await kernel.rpc.dispatch("threads.list", {
    instanceId: "paired-instance",
    usage: "team-internal",
  }) as { items: Array<{ id: string }> };
  expect(internal.items.map((item) => item.id)).toContain(internalId);
});

test("catalog resolves an explicit thread id before the current chat binding", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-catalog-explicit-"));
  const kernel = await boot(root);
  resources.push({ boot: kernel, dir: root });
  const create = async (title: string): Promise<string> => {
    const result = await kernel.rpc.dispatch("threads.create", {
      instanceId: "paired-instance",
      kind: "direct",
      workspace: "ws",
      title,
    }) as { thread: { id: string } };
    return result.thread.id;
  };
  const a = await create("Bound thread A");
  const b = await create("Explicit thread B");
  const db = kernel.db as unknown as DbService;
  const bind = (accountId: string, threadId: string, chatKey = "bot:alpha:chat"): void => {
    db.transaction((session) => session.run(
      "INSERT INTO channel_threads(channel_id, account_id, chat_key, thread_id) VALUES (?, ?, ?, ?)",
      ["relay", accountId, chatKey, threadId],
    ), "immediate");
  };
  bind("beta", b);
  bind("alpha", a);

  expect((await kernel.sessionResources.resolve("bot:alpha:chat", b))?.logicalSessionId).toBe(b);
  expect((await kernel.sessionResources.resolve("bot:alpha:chat", ""))?.logicalSessionId).toBe(a);
  expect(await kernel.sessionResources.resolve("bot:gamma:chat", "Bound thread A")).toBeNull();

  const duplicateA = await create("Duplicate title");
  await create("Duplicate title");
  expect(await kernel.sessionResources.resolve("relay:free", "Duplicate title")).toBeNull();
  bind("alpha", a, "bot:shared");
  bind("beta", duplicateA, "bot:shared");
  expect(await kernel.sessionResources.resolve("bot:shared", "")).toBeNull();
  expect(await kernel.sessionResources.resolve("bot:shared", "Bound thread A")).toBeNull();

  await kernel.rpc.dispatch("threads.archive", {
    instanceId: "paired-instance",
    threadId: a,
    archived: true,
  });
  expect((await kernel.sessionResources.resolve("bot:alpha:chat", b))?.logicalSessionId).toBe(b);
  const bound = await kernel.sessionResources.resolve("bot:alpha:chat", "");
  expect(bound?.logicalSessionId).toBe(a);
  expect(bound?.archived).toBe(true);
});

test("channel bridge forwards the catalog and live instance id to every runtime", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-catalog-bridge-"));
  const seen: ChannelStartInput[] = [];
  const kernel = await bootXacpxKernel({
    instanceId: "paired-instance",
    stateDir: root,
    dbPath: join(root, "kernel.sqlite"),
    workspaces: [{ name: "ws", cwd: root }],
    marketPlugin: false,
    schedulerPlugin: false,
    mcpPlugin: false,
    webShellPlugin: false,
    channelRuntimes: [{ id: "capture", start: async (input) => { seen.push(input); } }],
  });
  resources.push({ boot: kernel, dir: root });

  expect(seen).toHaveLength(1);
  expect(seen[0]!.sessionResources).toBe(kernel.sessionResources);
  expect(seen[0]!.rpcGateway).toBe(kernel.rpcGateway);
  expect(seen[0]!.getInstanceId?.()).toBe("paired-instance");
  await kernel.setInstanceId("paired-after-relay");
  expect(seen[0]!.getInstanceId?.()).toBe("paired-after-relay");
});

test("relay terminal bootstrap accepts the kernel catalog and exposes it", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-catalog-relay-"));
  const kernel = await boot(root);
  resources.push({ boot: kernel, dir: root });
  const channel = new RelayChannel(
    { url: "ws://127.0.0.1:1", terminal: { enabled: true } },
    {
      terminalRegistryDir: join(root, "terminal-registry"),
      createTerminalDriver: () => new InMemoryRmuxDriver(),
    },
  );
  const logger = createNoopAppLogger();
  const privateChannel = channel as unknown as {
    bootstrapTerminal(input: unknown): Promise<void>;
    terminalReady: boolean;
  };

  try {
    await privateChannel.bootstrapTerminal({ logger, sessionResources: kernel.sessionResources });
    expect(privateChannel.terminalReady).toBe(true);
  } finally {
    await channel.stop();
  }
});
