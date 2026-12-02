import { coreEnv } from "../runtime/core-env";
import { quoteIfNeeded } from "../util/text";

export interface XacpxMcpServerSpec {
  name: string;
  type: "stdio";
  command: string;
  args: string[];
}

/**
 * The `xacpx mcp-stdio` server an agent child is handed so it can talk to this
 * daemon (orchestration, scheduled tasks, peer messaging).
 */
export function buildXacpxMcpServerSpec(input: {
  xacpxCommand: string;
  coordinatorSession: string;
  sourceHandle?: string;
}): XacpxMcpServerSpec {
  const { command, args } = splitCommandLine(input.xacpxCommand);
  return {
    name: "xacpx",
    type: "stdio",
    command,
    args: [
      ...args,
      "mcp-stdio",
      "--coordinator-session",
      input.coordinatorSession,
      ...(input.sourceHandle ? ["--source-handle", input.sourceHandle] : ["--internal-session-tools"]),
    ],
  };
}

/**
 * How to invoke this daemon's own CLI: an explicit override first, then the
 * entry point this process was started with.
 */
export function resolveDefaultXacpxCommand(env: NodeJS.ProcessEnv): string {
  const cliCommand = coreEnv("CLI_COMMAND", env);
  if (cliCommand?.trim()) return cliCommand.trim();
  const daemonArg0 = coreEnv("DAEMON_ARG0", env);
  if (daemonArg0?.trim()) {
    return `${quoteIfNeeded(process.execPath)} ${quoteIfNeeded(daemonArg0.trim())}`;
  }
  if (process.argv[1]) {
    return `${quoteIfNeeded(process.execPath)} ${quoteIfNeeded(process.argv[1])}`;
  }
  return "xacpx";
}

/** POSIX-ish command line split: quotes group, backslash escapes outside `'`. */
function splitCommandLine(value: string): { command: string; args: string[] } {
  const parts: string[] = [];
  let current = "";
  let quote: "'" | "\"" | null = null;
  let escaping = false;

  for (const char of value) {
    if (escaping) {
      current += char;
      escaping = false;
      continue;
    }
    if (char === "\\" && quote !== "'") {
      escaping = true;
      continue;
    }
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
      continue;
    }
    if (char === "'" || char === "\"") {
      quote = char;
      continue;
    }
    if (/\s/.test(char)) {
      if (current.length > 0) {
        parts.push(current);
        current = "";
      }
      continue;
    }
    current += char;
  }
  if (escaping) current += "\\";
  if (quote) throw new Error("xacpx MCP command has an unterminated quote");
  if (current.length > 0) parts.push(current);
  if (parts.length === 0) throw new Error("xacpx MCP command must not be empty");
  return { command: parts[0]!, args: parts.slice(1) };
}
