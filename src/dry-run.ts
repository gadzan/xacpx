import { dirname } from "node:path";

import type { Agent } from "./channels/chat-agent";
import { resolveConfigPathForCurrentEnv } from "./config/config-path";
import { ensureConfigExists } from "./config/ensure-config";
import { loadConfig } from "./config/load-config";
import { bootXacpxKernel } from "./kernel";

interface DryRunOptions {
  turns: DryRunInputTurn[];
}

interface DryRunInputTurn {
  chatKey: string;
  input: string;
}

interface DryRunTurn {
  input: string;
  output: string;
}

interface DryRunRuntime {
  agent: Agent;
  dispose(): Promise<void>;
}

export interface DryRunKernelRuntimeOptions {
  /** Config to load; defaults to the active xacpx config path. */
  configPath?: string;
}

const DRY_RUN_CHANNEL = "dry-run";

export function parseDryRunArgs(args: string[]): DryRunOptions {
  let chatKey = "dry-run";
  const turns: DryRunInputTurn[] = [];

  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (!token) {
      continue;
    }
    if (token === "--") {
      continue;
    }
    if (token === "--chat-key") {
      chatKey = args[index + 1] ?? chatKey;
      index += 1;
      continue;
    }

    turns.push({ chatKey, input: token });
  }

  return { turns };
}

export async function runDryRun(agent: Agent, options: DryRunOptions): Promise<DryRunTurn[]> {
  const transcript: DryRunTurn[] = [];

  for (const turn of options.turns) {
    const response = await agent.chat({
      accountId: "dry-run",
      conversationId: turn.chatKey,
      text: turn.input,
      // Declare the chat type explicitly: channel turns without chatType fail
      // closed for privileged commands, and dry-run is always a direct chat.
      metadata: { chatType: "direct", origin: "human" as const },
    });

    transcript.push({
      input: turn.input,
      output: response.text ?? "",
    });
  }

  return transcript;
}

export async function executeDryRun(runtime: DryRunRuntime, options: DryRunOptions): Promise<DryRunTurn[]> {
  try {
    return await runDryRun(runtime.agent, options);
  } finally {
    await runtime.dispose();
  }
}

/**
 * Boot the same kernel the daemon uses, but with an in-memory database and an
 * inert runtime engine: slash commands exercise `ctx.commands`, `ctx.rpc` and
 * `ctx.threads` without launching an ACP agent. Plain text is echoed by the
 * mock runtime instead of waiting for a turn that will never complete.
 */
export async function createDryRunKernelRuntime(options: DryRunKernelRuntimeOptions = {}): Promise<DryRunRuntime> {
  const configPath = options.configPath ?? resolveConfigPathForCurrentEnv();
  await ensureConfigExists(configPath);
  const kernel = await bootXacpxKernel({
    stateDir: dirname(configPath),
    dbPath: ":memory:",
    config: await loadConfig(configPath),
    runtime: {
      createEngine: () => ({
        start: () => undefined,
        dispose: async () => {},
      }),
    },
    channels: [{ id: DRY_RUN_CHANNEL }],
  });
  const commands = kernel.channels.agentFor(DRY_RUN_CHANNEL);
  return {
    agent: {
      chat: async (request) => request.text.trim().startsWith("/")
        ? commands.chat(request)
        : { text: `[dry-run] mock runtime: ${request.text}` },
    },
    dispose: () => kernel.stop(),
  };
}

async function main(): Promise<void> {
  const options = parseDryRunArgs(process.argv.slice(2));
  if (options.turns.length === 0) {
    throw new Error('Usage: bun run dry-run --chat-key <id> "/thread new direct demo" "/status" [--chat-key <other-id> "/help"]');
  }

  const transcript = await executeDryRun(await createDryRunKernelRuntime(), options);

  for (const turn of transcript) {
    console.log(`> ${turn.input}`);
    console.log(turn.output);
  }
}

if (import.meta.main) {
  await main();
}
