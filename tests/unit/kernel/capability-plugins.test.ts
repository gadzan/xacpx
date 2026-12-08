import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "bun:test";
import { RpcError } from "@ganglion/xacpx-relay-protocol";

import type { EngineListInput } from "../../../src/bridge/engine/runtime-engine-contract.js";
import type { AppConfig } from "../../../src/config/types.js";
import type { Context } from "../../../src/kernel/context.js";
import { bootXacpxKernel } from "../../../src/kernel/bootstrap.js";
import type { RuntimeEngineLike } from "../../../src/kernel/runtime-service.js";
import type { AgentCapabilityProbeRequest } from "../../../src/transport/types.js";

const INSTANCE = "local-uuid";

function engine(defaultSession = "engine-native") {
  return {
    start() {},
    async dispose() {},
    async listAgentSessions(input: EngineListInput) {
      return {
        source: "agent" as const,
        cwd: input.cwd,
        sessions: [{ sessionId: defaultSession, title: "Engine native", cwd: input.cwd }],
      };
    },
    async prompt() { return { text: "ok" }; },
    async cancel() { return { cancelled: true, message: "cancelled" }; },
  } satisfies RuntimeEngineLike & { listAgentSessions(input: EngineListInput): Promise<unknown> };
}

async function createThread(boot: Awaited<ReturnType<typeof bootXacpxKernel>>): Promise<string> {
  const created = await boot.rpc.dispatch("threads.create", {
    instanceId: INSTANCE, kind: "direct", agent: "codex", workspace: "home", title: "Capability thread",
  }) as { thread: { id: string } };
  return created.thread.id;
}

async function upload(boot: Awaited<ReturnType<typeof bootXacpxKernel>>, threadId: string, filename: string) {
  return await boot.rpc.dispatch("plugin.attachments.upload", {
    instanceId: INSTANCE,
    threadId,
    filename,
    mimeType: "image/png",
    contentBase64: Buffer.from(`hello:${filename}`).toString("base64"),
  }) as { id: string; filePath: string; contentBase64?: string };
}

test("capability blocks are official plugin-host entries with persistent data and enable/disable", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-capability-plugins-"));
  const boot = await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: root }],
    runtime: { createEngine: () => engine() },
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
  });
  let threadId = "";
  let uploaded: Awaited<ReturnType<typeof upload>>;
  try {
    const listed = await boot.rpc.dispatch("plugins.list", {}) as {
      plugins: Array<{ id: string; enabled: boolean; rpcs: Array<{ name: string }> }>;
    };
    const capability = new Map(listed.plugins.map((plugin) => [plugin.id, plugin]));
    expect(capability.get("plugin-attachments")).toMatchObject({ enabled: true });
    expect(capability.get("plugin-attachments")!.rpcs.map((rpc) => rpc.name)).toContain("plugin.attachments.upload");
    expect(capability.get("plugin-native-sessions")).toMatchObject({ enabled: true });
    expect(capability.get("plugin-native-sessions")!.rpcs.map((rpc) => rpc.name)).toContain("plugin.native_sessions.list");
    expect(capability.get("plugin-usage")).toMatchObject({ enabled: true });
    expect(capability.get("plugin-usage")!.rpcs.map((rpc) => rpc.name)).toContain("plugin.usage.get");

    threadId = await createThread(boot);
    uploaded = await upload(boot, threadId, "persisted.txt");
    expect(existsSync(uploaded.filePath)).toBe(true);

    await boot.plugins.set("plugin-attachments", false);
    await expect(boot.rpc.dispatch("plugin.attachments.upload", {
      instanceId: INSTANCE, threadId, filename: "x.png", mimeType: "image/png", contentBase64: "eA==",
    })).rejects.toMatchObject({ code: "unknown-rpc" });
    expect(existsSync(uploaded.filePath)).toBe(true);
    await boot.plugins.set("plugin-attachments", true);
    await expect(boot.rpc.dispatch("plugin.attachments.read", {
      instanceId: INSTANCE, threadId, attachmentId: uploaded.id,
    })).resolves.toMatchObject({ id: uploaded.id });

    await boot.plugins.set("plugin-native-sessions", false);
    await boot.plugins.set("plugin-usage", false);
    await expect(boot.rpc.dispatch("plugin.native_sessions.list", {
      instanceId: INSTANCE, agent: "codex", workspace: "home",
    })).rejects.toMatchObject({ code: "unknown-rpc" });
    await expect(boot.rpc.dispatch("plugin.usage.get", {
      instanceId: INSTANCE, threadId,
    })).rejects.toMatchObject({ code: "unknown-rpc" });
  } finally {
    await boot.stop();
  }

  const second = await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: root }],
    runtime: { createEngine: () => engine() },
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
  });
  try {
    const listed = await second.rpc.dispatch("plugins.list", {}) as {
      plugins: Array<{ id: string; enabled: boolean }>;
    };
    const states = new Map(listed.plugins.map((plugin) => [plugin.id, plugin.enabled]));
    expect(states.get("plugin-attachments")).toBe(true);
    expect(states.get("plugin-native-sessions")).toBe(false);
    expect(states.get("plugin-usage")).toBe(false);
    await second.plugins.set("plugin-attachments", true);
    await expect(second.rpc.dispatch("plugin.attachments.read", {
      instanceId: INSTANCE, threadId, attachmentId: uploaded.id,
    })).resolves.toMatchObject({ id: uploaded.id });
  } finally {
    await second.stop();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try { rmSync(root, { recursive: true, force: true }); break; } catch { await Bun.sleep(25); }
    }
  }
});

test("runtime model and capability RPCs forward refresh to the cold probe", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-capability-refresh-"));
  const probes: AgentCapabilityProbeRequest[] = [];
  const boot = await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    config: {
      transport: { type: "acpx-bridge", permissionMode: "approve-all", nonInteractivePermissions: "deny" },
      channel: { type: "weixin", replyMode: "stream" },
      channels: [],
      plugins: [],
      agents: { codex: { driver: "codex" } },
      workspaces: {},
      orchestration: {},
    } as unknown as AppConfig,
    workspaces: [{ name: "home", cwd: root }],
    runtime: { createEngine: () => engine() },
    capabilityProbe: async (input) => {
      probes.push(input);
      return {
        ok: true,
        models: [{ modelId: "gpt-refresh", name: "Refresh" }],
        efforts: ["high"],
        currentEffort: "high",
        effortKnown: true,
      };
    },
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
  });
  try {
    await expect(boot.rpc.dispatch("runtime.models.get", {
      instanceId: INSTANCE, agent: "codex", workspace: "home", refresh: true,
    })).resolves.toMatchObject({
      models: [{ modelId: "gpt-refresh", source: "probe" }],
    });
    await expect(boot.rpc.dispatch("runtime.capabilities.get", {
      instanceId: INSTANCE, agent: "codex", workspace: "home", refresh: true,
    })).resolves.toMatchObject({
      models: [{ modelId: "gpt-refresh", source: "probe" }],
      efforts: { available: ["high"], current: "high", known: true },
    });
    expect(probes).toHaveLength(2);
    expect(probes.map((probe) => probe.refresh)).toEqual([true, true]);
    expect(probes.map((probe) => probe.cwd)).toEqual([root, root]);
  } finally {
    await boot.stop();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try { rmSync(root, { recursive: true, force: true }); break; } catch { await Bun.sleep(25); }
    }
  }
});

test("failing third-party enhancements fall back while validators stay fail-closed", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-capability-extension-errors-"));
  const extension = Object.assign((ctx: Context) => {
    ctx.kernelExtensions.registerAttachmentValidator({
      id: "acme:validator-error",
      priority: 100,
      validate(input) {
        if (input.filename === "deny-fail.txt") throw new Error("validator exploded");
      },
    });
    ctx.kernelExtensions.registerAttachmentPreview({
      id: "acme:preview-error",
      priority: 100,
      preview() { throw new Error("preview exploded"); },
    });
    ctx.kernelExtensions.registerNativeSessionScanner({
      id: "acme:scanner-error",
      priority: 100,
      scan() { throw new Error("scanner exploded"); },
    });
    ctx.kernelExtensions.registerUsageCalculator({
      id: "acme:usage-error",
      priority: 100,
      calculate() { throw new Error("calculator exploded"); },
    });
  }, { inject: ["kernelExtensions"] });
  const boot = await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: root }],
    runtime: { createEngine: () => engine() },
    plugins: [{ id: "acme-errors", name: "Acme errors", version: "1.0.0", component: extension }],
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
  });
  try {
    await boot.plugins.set("acme-errors", true);
    const threadId = await createThread(boot);
    const allowed = await upload(boot, threadId, "allow-fail.txt");
    const original = await boot.rpc.dispatch("plugin.attachments.read", {
      instanceId: INSTANCE, threadId, attachmentId: allowed.id,
    }) as { contentBase64: string };
    expect(Buffer.from(original.contentBase64, "base64").toString()).toBe("hello:allow-fail.txt");
    await expect(upload(boot, threadId, "deny-fail.txt")).rejects.toThrow("validator exploded");
    const sessions = await boot.rpc.dispatch("plugin.native_sessions.list", {
      instanceId: INSTANCE, agent: "codex", workspace: "home",
    }) as { sessions: Array<{ sessionId: string }> };
    expect(sessions.sessions[0]).toMatchObject({ sessionId: "engine-native" });
    await expect(boot.rpc.dispatch("plugin.usage.get", {
      instanceId: INSTANCE, threadId,
    })).resolves.toEqual({});
  } finally {
    await boot.stop();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try { rmSync(root, { recursive: true, force: true }); break; } catch { await Bun.sleep(25); }
    }
  }
});

test("disabling a plugin removes only its own extension, not a same-id replacement", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-capability-extension-identity-"));
  const makeExtension = (label: string, rendered: string, priority: number) => Object.assign((ctx: Context) => {
    ctx.kernelExtensions.registerAttachmentPreview({
      id: "acme:shared-preview",
      priority,
      preview() { return { mimeType: "text/plain", content: Buffer.from(`${label}:${rendered}`) }; },
    });
  }, { inject: ["kernelExtensions"] });
  const boot = await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: root }],
    runtime: { createEngine: () => engine() },
    plugins: [
      { id: "acme-a", name: "Acme A", version: "1.0.0", component: makeExtension("a", "from-a", 100) },
      { id: "acme-b", name: "Acme B", version: "1.0.0", component: makeExtension("b", "from-b", 200) },
    ],
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
  });
  try {
    await boot.plugins.set("acme-a", true);
    await boot.plugins.set("acme-b", true);
    const threadId = await createThread(boot);
    const uploaded = await upload(boot, threadId, "identity.txt");
    const read = async () => {
      const result = await boot.rpc.dispatch("plugin.attachments.read", {
        instanceId: INSTANCE, threadId, attachmentId: uploaded.id,
      }) as { contentBase64: string };
      return Buffer.from(result.contentBase64, "base64").toString();
    };
    expect(await read()).toBe("b:from-b");
    await boot.plugins.set("acme-a", false);
    expect(await read()).toBe("b:from-b");
    await boot.plugins.set("acme-b", false);
    expect(await read()).toBe("hello:identity.txt");
  } finally {
    await boot.stop();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try { rmSync(root, { recursive: true, force: true }); break; } catch { await Bun.sleep(25); }
    }
  }
});

test("third-party extensions can validate attachments and replace previews, scanners and usage", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-capability-extensions-"));
  const calls = { validate: 0, preview: 0, scan: 0, usage: 0 };
  const extension = Object.assign((ctx: Context) => {
    ctx.kernelExtensions.registerAttachmentValidator({
      id: "acme:deny",
      priority: 100,
      validate(input) {
        calls.validate += 1;
        if (input.filename === "deny.txt") throw new RpcError("attachment-rejected", "denied by extension");
      },
    });
    ctx.kernelExtensions.registerAttachmentPreview({
      id: "acme:preview",
      priority: 100,
      preview(input) {
        calls.preview += 1;
        return { mimeType: "text/plain", content: Buffer.from(`preview:${input.filename}`) };
      },
    });
    ctx.kernelExtensions.registerNativeSessionScanner({
      id: "acme:scanner",
      priority: 100,
      scan(input) {
        calls.scan += 1;
        return {
          source: "agent" as const,
          cwd: input.cwd,
          sessions: [{ sessionId: "acme-native", title: "Acme native", cwd: input.cwd }],
        };
      },
    });
    ctx.kernelExtensions.registerUsageCalculator({
      id: "acme:usage",
      priority: 100,
      calculate() {
        calls.usage += 1;
        return {
          contextTokens: 10,
          contextWindow: 100,
          percent: 10,
          inputTokens: 8,
          outputTokens: 2,
          eventSeq: 7,
          at: "2026-01-01T00:00:00.000Z",
        };
      },
    });
  }, { inject: ["kernelExtensions"] });

  const boot = await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: root }],
    runtime: { createEngine: () => engine() },
    plugins: [{ id: "acme-capabilities", name: "Acme capabilities", version: "1.0.0", component: extension }],
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
  });
  try {
    await boot.plugins.set("acme-capabilities", true);
    const threadId = await createThread(boot);
    const allowed = await upload(boot, threadId, "allow.txt");
    await expect(upload(boot, threadId, "deny.txt")).rejects.toMatchObject({ code: "attachment-rejected" });
    const preview = await boot.rpc.dispatch("plugin.attachments.read", {
      instanceId: INSTANCE, threadId, attachmentId: allowed.id,
    }) as { contentBase64: string; mimeType: string };
    expect(preview).toMatchObject({ mimeType: "text/plain" });
    expect(Buffer.from(preview.contentBase64, "base64").toString()).toBe("preview:allow.txt");

    const sessions = await boot.rpc.dispatch("plugin.native_sessions.list", {
      instanceId: INSTANCE, agent: "codex", workspace: "home",
    }) as { sessions: Array<{ sessionId: string }> };
    expect(sessions.sessions[0]).toMatchObject({ sessionId: "acme-native" });

    const usage = await boot.rpc.dispatch("plugin.usage.get", {
      instanceId: INSTANCE, threadId,
    }) as { usage: { contextTokens: number; inputTokens: number } };
    expect(usage.usage).toMatchObject({ contextTokens: 10, inputTokens: 8, eventSeq: 7 });

    await boot.plugins.set("acme-capabilities", false);
    const original = await boot.rpc.dispatch("plugin.attachments.read", {
      instanceId: INSTANCE, threadId, attachmentId: allowed.id,
    }) as { contentBase64: string };
    expect(Buffer.from(original.contentBase64, "base64").toString()).toBe("hello:allow.txt");
    const defaultSessions = await boot.rpc.dispatch("plugin.native_sessions.list", {
      instanceId: INSTANCE, agent: "codex", workspace: "home",
    }) as { sessions: Array<{ sessionId: string }> };
    expect(defaultSessions.sessions[0]).toMatchObject({ sessionId: "engine-native" });
    await expect(boot.rpc.dispatch("plugin.usage.get", {
      instanceId: INSTANCE, threadId,
    })).resolves.toEqual({});
    expect(calls).toMatchObject({ validate: 3, preview: 1, scan: 1, usage: 1 });
  } finally {
    await boot.stop();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try { rmSync(root, { recursive: true, force: true }); break; } catch { await Bun.sleep(25); }
    }
  }
});
