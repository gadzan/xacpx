import { expect, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildApp } from "../../../src/main";
import type { SessionTransport } from "../../../src/transport/types";
import { rmTemp } from "../../helpers/rm-temp";

function config(remoteExecution?: unknown) {
  return {
    transport: { type: "acpx-bridge", permissionMode: "approve-all", nonInteractivePermissions: "deny" },
    logging: { level: "error", maxSizeBytes: 1024, maxFiles: 1, retentionDays: 1 },
    agents: {
      codex: { driver: "codex" },
      claude: { driver: "claude" },
    },
    workspaces: { backend: { cwd: "/tmp/backend" } },
    ...(remoteExecution !== undefined ? { remoteExecution } : {}),
  };
}

async function paths() {
  const dir = await mkdtemp(join(tmpdir(), "xacpx-remote-wire-"));
  const configPath = join(dir, "config.json");
  const statePath = join(dir, "state.json");
  await writeFile(configPath, JSON.stringify(config({ enabled: true, allowedAgents: ["codex", "claude"] })));
  return { dir, configPath, statePath };
}

function fakeTransport(): SessionTransport {
  return {
    ensureSession: async () => {},
    prompt: async () => ({ text: "ok" }),
    cancel: async () => ({ cancelled: false, message: "none" }),
    hasSession: async () => true,
  };
}

test("buildApp exposes a remote host only when explicitly enabled", async () => {
  const p = await paths();
  try {
    const enabled = await buildApp(p, { createRuntimeTransport: async () => fakeTransport() });
    expect(enabled.remoteAgentHost).toBeDefined();
    await enabled.dispose();
  } finally {
    await rmTemp(p.dir);
  }
});

test("buildApp omits the remote host when remote execution is disabled", async () => {
  const p = await paths();
  await writeFile(p.configPath, JSON.stringify(config({ enabled: false, allowedAgents: ["codex"] })));
  try {
    const disabled = await buildApp(p, { createRuntimeTransport: async () => fakeTransport() });
    expect(disabled.remoteAgentHost).toBeUndefined();
    await disabled.dispose();
  } finally {
    await rmTemp(p.dir);
  }
});
