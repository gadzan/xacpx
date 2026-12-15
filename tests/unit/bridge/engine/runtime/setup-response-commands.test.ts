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

test("setup-response commands are reported even when the first ensure is not a prompt", async () => {
  const dir = await mkdtemp(join(tmpdir(), "xacpx-setup-commands-noprompt-"));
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
      name: "setup-commands-cold",
      logicalSessionId: "setup-commands-cold-lid",
      agentArgv: [process.execPath, SETUP_COMMANDS_AGENT],
    };
    // `setMode` ensures the session without ever publishing it in the prompt
    // catalog, so a notification-only report would be dropped here.
    await engine.setMode({ ...input, modeId: "code" });
    expect(seen.flatMap((entry) => entry.commands).map((command) => command.name))
      .toEqual(["deploy", "status-check"]);
    // A second ensure for the same warm session must not report the same list again.
    await engine.setMode({ ...input, modeId: "code" });
    expect(seen).toHaveLength(1);
  } finally {
    await engine.dispose();
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);
