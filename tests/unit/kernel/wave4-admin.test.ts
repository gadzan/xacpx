import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";

import { ConfigStore } from "../../../src/config/config-store.js";
import type { DesktopHost } from "../../../src/kernel/plugins/desktop-plugin.js";
import { cleanupRoot, bootWave4, INSTANCE, tempRoot } from "./wave4-helpers.js";

const roots: string[] = [];

afterEach(async () => {
  while (roots.length > 0) await cleanupRoot(roots.pop()!);
});

async function bootAdmin(options: { desktopHost?: DesktopHost; desktopEnabled?: boolean } = {}) {
  const root = tempRoot("xacpx-wave4-admin-");
  roots.push(root);
  mkdirSync(join(root, "ws"), { recursive: true });
  const configPath = join(root, "config.json");
  writeFileSync(configPath, JSON.stringify({
    transport: { permissionMode: "approve-all", nonInteractivePermissions: "deny" },
    agents: {},
    workspaces: {},
    ...(options.desktopEnabled !== undefined ? { desktop: { enabled: options.desktopEnabled } } : {}),
  }));
  const configStore = new ConfigStore(configPath);
  const config = await configStore.load();
  const instance = await bootWave4(root, { config, configStore, ...(options.desktopHost ? { desktopHost: options.desktopHost } : {}) });
  return { root, configPath, configStore, instance };
}

describe("Wave 4 instance administration", () => {
  test("browses directories without leaving the chosen path", async () => {
    const { root, instance } = await bootAdmin();
    try {
      const listed = await instance.rpc.dispatch("plugin.admin.browseDir", {
        instanceId: INSTANCE, path: root,
      }) as { currentPath: string; parentPath?: string; roots: string[]; entries: Array<{ name: string; isDir: boolean; readable: boolean }> };
      expect(listed.currentPath).toBe(root);
      expect(listed.entries.some((entry) => entry.name === "ws" && entry.isDir)).toBe(true);
      expect(listed.roots.length).toBeGreaterThan(0);
      expect(listed.entries.every((entry) => entry.readable)).toBe(true);

      const parent = await instance.rpc.dispatch("plugin.admin.browseDir", {
        instanceId: INSTANCE, path: join(root, "ws"),
      }) as { parentPath?: string };
      expect(parent.parentPath).toBe(root);

      await expect(instance.rpc.dispatch("plugin.admin.browseDir", {
        instanceId: INSTANCE, path: join(root, "missing"),
      })).rejects.toMatchObject({ code: "not-found" });
      await expect(instance.rpc.dispatch("plugin.admin.browseDir", {
        instanceId: INSTANCE, path: join(root, "config.json"),
      })).rejects.toMatchObject({ code: "not-a-directory" });
      await expect(instance.rpc.dispatch("plugin.admin.browseDir", {
        instanceId: "other", path: root,
      })).rejects.toMatchObject({ code: "instance-mismatch" });
    } finally {
      await instance.stop();
    }
  });

  test("lists, creates, edits and removes custom agents and persists env", async () => {
    const { configStore, instance } = await bootAdmin();
    try {
      const initial = await instance.rpc.dispatch("plugin.admin.agents.list", {
        instanceId: INSTANCE,
      }) as { agents: unknown[]; templates: Array<{ name: string }> };
      expect(initial.agents).toEqual([]);
      expect(initial.templates.map((entry) => entry.name)).toContain("codex");

      const created = await instance.rpc.dispatch("plugin.admin.agents.upsert", {
        instanceId: INSTANCE,
        name: "custom",
        driver: "custom",
        command: "node",
        env: { WAVE4_FLAG: "on" },
        model: "custom-model",
      }) as { agent: { name: string; driver: string; env?: Record<string, string> } };
      expect(created.agent).toMatchObject({ name: "custom", driver: "custom", env: { WAVE4_FLAG: "on" } });
      expect((await configStore.load()).agents.custom?.env).toEqual({ WAVE4_FLAG: "on" });

      await instance.rpc.dispatch("plugin.admin.agents.upsert", {
        instanceId: INSTANCE, name: "custom", command: "python",
      });
      expect((await configStore.load()).agents.custom).toMatchObject({ driver: "custom", command: "python", env: { WAVE4_FLAG: "on" } });

      await instance.rpc.dispatch("plugin.admin.agents.upsert", {
        instanceId: INSTANCE, name: "custom", env: {},
      });
      expect((await configStore.load()).agents.custom?.env).toBeUndefined();
      const cleared = await instance.rpc.dispatch("plugin.admin.agents.list", {
        instanceId: INSTANCE,
      }) as { agents: Array<{ name: string; env?: Record<string, string> }> };
      expect(cleared.agents.find((agent) => agent.name === "custom")?.env).toBeUndefined();

      await instance.rpc.dispatch("plugin.admin.agents.upsert", {
        instanceId: INSTANCE, name: "codexish", template: "codex",
      });
      await instance.rpc.dispatch("plugin.admin.agents.upsert", {
        instanceId: INSTANCE, name: "plain-codex", driver: "codex",
      });
      expect((await configStore.load()).agents.codexish?.driver).toBe("codex");
      expect((await configStore.load()).agents["plain-codex"]?.driver).toBe("codex");

      await expect(instance.rpc.dispatch("plugin.admin.agents.upsert", {
        instanceId: INSTANCE, name: "broken", driver: "custom",
      })).rejects.toMatchObject({ code: "invalid-agent" });
      await expect(instance.rpc.dispatch("plugin.admin.agents.upsert", {
        instanceId: INSTANCE, name: "bad name/with slash", driver: "custom", command: "node",
      })).rejects.toMatchObject({ code: "invalid-agent" });

      const listed = await instance.rpc.dispatch("plugin.admin.agents.list", {
        instanceId: INSTANCE,
      }) as { agents: Array<{ name: string; command?: string }> };
      expect(listed.agents.find((agent) => agent.name === "custom")?.command).toBe("python");

      await instance.rpc.dispatch("plugin.admin.agents.remove", {
        instanceId: INSTANCE, name: "custom",
      });
      expect((await configStore.load()).agents.custom).toBeUndefined();
    } finally {
      await instance.stop();
    }
  });

  test("reads and updates core feature switches with restart guidance", async () => {
    const { configStore, instance } = await bootAdmin();
    try {
      const initial = await instance.rpc.dispatch("plugin.admin.features.get", {
        instanceId: INSTANCE,
      }) as {
        features: { permissionMode: string; terminal: { enabled: boolean }; remote: { enabled: boolean } };
        diagnostics: { autoCollab: { available: boolean; status: string }; jev: { available: boolean; status: string } };
      };
      expect(initial.features.permissionMode).toBe("approve-all");
      expect(initial.features.terminal.enabled).toBe(false);
      expect(initial.features.remote.enabled).toBe(false);
      expect((initial.features as { desktop: { available: boolean } }).desktop.available).toBe(false);
      expect(initial.diagnostics.autoCollab.available).toBe(false);
      expect(initial.diagnostics.jev.status).toBe("unavailable");

      const updated = await instance.rpc.dispatch("plugin.admin.features.update", {
        instanceId: INSTANCE,
        features: {
          permissionMode: "deny-all",
          remote: { enabled: true, allowedAgents: ["codex"] },
          desktop: { enabled: false },
          terminal: { enabled: true, idleTimeoutSeconds: 30 },
        },
      }) as {
        features: { permissionMode: string; remote: { enabled: boolean; allowedAgents: string[] }; desktop: { enabled: boolean }; terminal: { enabled: boolean; idleTimeoutSeconds: number } };
        restartRequired: boolean;
      };
      expect(updated.restartRequired).toBe(true);
      expect(updated.features.permissionMode).toBe("deny-all");
      expect(updated.features.remote).toEqual({ enabled: true, allowedAgents: ["codex"] });
      expect(updated.features.desktop.enabled).toBe(false);
      expect(updated.features.desktop.available).toBe(false);
      expect(updated.features.terminal).toMatchObject({ enabled: true, idleTimeoutSeconds: 30 });

      const persisted = await configStore.load();
      expect(persisted.transport.permissionMode).toBe("deny-all");
      expect(persisted.remoteExecution).toEqual({ enabled: true, allowedAgents: ["codex"] });
      expect(persisted.desktop).toEqual({ enabled: false });
      expect(persisted.terminal).toMatchObject({ enabled: true, idleTimeoutSeconds: 30 });

      await expect(instance.rpc.dispatch("plugin.admin.features.update", {
        instanceId: INSTANCE, features: {},
      })).rejects.toMatchObject({ code: "invalid-features" });
      await expect(instance.rpc.dispatch("plugin.admin.features.get", {
        instanceId: "other",
      })).rejects.toMatchObject({ code: "instance-mismatch" });
    } finally {
      await instance.stop();
    }
  });

  test("reports desktop availability only when a host is injected and the switch is on", async () => {
    const host = {
      open: () => { throw new Error("not opened in this test"); },
      close: async () => {},
    } as DesktopHost;
    const enabled = await bootAdmin({ desktopHost: host });
    try {
      const features = await enabled.instance.rpc.dispatch("plugin.admin.features.get", {
        instanceId: INSTANCE,
      }) as { features: { desktop: { enabled: boolean; available: boolean } } };
      expect(features.features.desktop).toEqual({ enabled: true, available: true });
    } finally {
      await enabled.instance.stop();
    }

    const disabled = await bootAdmin({ desktopHost: host, desktopEnabled: false });
    try {
      const features = await disabled.instance.rpc.dispatch("plugin.admin.features.get", {
        instanceId: INSTANCE,
      }) as { features: { desktop: { enabled: boolean; available: boolean } } };
      expect(features.features.desktop).toEqual({ enabled: false, available: false });
      await expect(disabled.instance.rpc.dispatch("desktop.open", {
        instanceId: INSTANCE,
      })).rejects.toMatchObject({ code: "desktop-unavailable" });
    } finally {
      await disabled.instance.stop();
    }
  });
});
