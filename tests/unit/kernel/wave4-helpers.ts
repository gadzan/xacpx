import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { bootXacpxKernel } from "../../../src/kernel/bootstrap.js";
import type { RuntimeEngineLike } from "../../../src/kernel/runtime-service.js";
import type { TerminalPortInput } from "../../../src/kernel/ports/terminal-port.js";
import type { DesktopHost } from "../../../src/kernel/plugins/desktop-plugin.js";
import type { ConfigStore } from "../../../src/config/config-store.js";
import type { AppConfig } from "../../../src/config/types.js";

export const INSTANCE = "wave4-local";

function engine(): RuntimeEngineLike {
  return {
    start() {},
    async dispose() {},
    async prompt() { return { text: "ok" }; },
    async cancel() { return { cancelled: true, message: "cancelled" }; },
  };
}

export interface BootWave4Options {
  workspace?: string;
  terminal?: Omit<TerminalPortInput, "localInstanceId">;
  config?: AppConfig;
  configStore?: ConfigStore;
  desktopHost?: DesktopHost;
}

export async function bootWave4(root: string, options: BootWave4Options = {}) {
  return await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: options.workspace ?? root }],
    runtime: { createEngine: () => engine() },
    scheduler: { intervalMs: 5 },
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
    ...(options.terminal ? { terminal: options.terminal } : {}),
    ...(options.desktopHost ? { desktop: { host: options.desktopHost } } : {}),
    ...(options.config ? { config: options.config } : {}),
    ...(options.configStore ? { configStore: options.configStore } : {}),
  });
}

export function tempRoot(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export async function cleanupRoot(root: string): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try { rmSync(root, { recursive: true, force: true }); return; } catch { await Bun.sleep(25); }
  }
}
