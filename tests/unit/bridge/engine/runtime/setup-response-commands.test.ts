import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import type { AgentCommand } from "../../../../../src/transport/types";
import { RuntimeEngine } from "../../../../../src/bridge/engine/runtime-engine";

const SETUP_COMMANDS_AGENT = resolve(import.meta.dir, "../../../../fixtures/mock-acp-setup-commands-agent.mjs");

test("RuntimeEngine receives commands returned only by the ACP session/new setup response", async () => {
  const dir = await mkdtemp(join(tmpdir(), "xacpx-setup-commands-"));
  const seen: Array<{ agent: string; cwd: string; commands: AgentCommand[] }> = [];
  const engine = new RuntimeEngine({
    stateDir: join(dir, "sessions"),
    queueDir: join(dir, "queue"),
    permissionMode: "approve-all",
    sessionInitTimeoutMs: 20_000,
    onAgentCommands: (input, commands) => {
      seen.push({ agent: input.agent, cwd: input.cwd, commands });
    },
  });
  try {
    engine.start();
    const input = {
      agent: "mock",
      cwd: dir,
      name: "setup-commands",
      logicalSessionId: "setup-commands-lid",
      agentArgv: [process.execPath, SETUP_COMMANDS_AGENT],
    };
    const reply = await engine.prompt({ ...input, text: "hello" });
    expect(reply.text).toBe("ok");
    expect(seen.some((entry) => entry.commands.some((command) => command.name === "deploy"))).toBe(true);
    const deploy = seen.flatMap((entry) => entry.commands).find((command) => command.name === "deploy");
    expect(deploy).toMatchObject({
      name: "deploy",
      description: "Deploy the current branch",
      hasInput: true,
      kind: "skill",
    });
  } finally {
    await engine.dispose();
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);
