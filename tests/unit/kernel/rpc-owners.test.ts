import { describe, expect, test } from "bun:test";

import { CORE_RPCS, type CoreRpcName } from "@ganglion/xacpx-relay-protocol";

import {
  RPC_OWNERS,
  assertCoreRpcOwnershipComplete,
  type CoreRpcOwner,
} from "../../../src/kernel/rpc-owners.js";

const CORE_NAMES = Object.keys(CORE_RPCS) as CoreRpcName[];

/** The ownership table as it ships, expressed as plugin-shaped rows for the gate. */
const OFFICIAL_PREFIXES = [
  { id: "plugin-bot-lifecycle", rpcPrefixes: ["plugin.bots."] },
  { id: "plugin-group-orchestrator", rpcPrefixes: ["plugin.groups."] },
  { id: "plugin-topic-manager", rpcPrefixes: ["plugin.topics."] },
  { id: "plugin-worktree", rpcPrefixes: ["plugin.worktree."] },
  { id: "plugin-trace", rpcPrefixes: ["plugin.trace."] },
  { id: "plugin-files-explorer", rpcPrefixes: ["plugin.files."] },
  { id: "plugin-git", rpcPrefixes: ["plugin.git."] },
  { id: "plugin-terminal-session", rpcPrefixes: ["plugin.terminal."] },
  { id: "plugin-instance-admin", rpcPrefixes: ["plugin.admin."] },
  { id: "plugin-memory", rpcPrefixes: ["plugin.memory."] },
  { id: "plugin-topic", rpcPrefixes: ["plugin.topic."] },
  { id: "plugin-group", rpcPrefixes: ["plugin.group."] },
  { id: "plugin-persona-bot", rpcPrefixes: ["plugin.persona_bot."] },
  { id: "official-bot-capabilities", rpcPrefixes: ["plugin.bot_caps."] },
  { id: "plugin-attachments", rpcPrefixes: ["plugin.attachments."] },
  { id: "plugin-native-sessions", rpcPrefixes: ["plugin.native_sessions."] },
  { id: "plugin-usage", rpcPrefixes: ["plugin.usage."] },
  { id: "plugin-scheduler", rpcPrefixes: ["plugin.scheduler."] },
  { id: "plugin-collab-bus", rpcPrefixes: ["plugin.collab."] },
  { id: "plugin-run-receipts", rpcPrefixes: ["plugin.run-receipts."] },
  { id: "plugin-agent-net", rpcPrefixes: ["plugin.agent_net."] },
  { id: "plugin-remote-control", rpcPrefixes: ["plugin.remote_ctrl."] },
  { id: "plugin-seamless-switch", rpcPrefixes: ["plugin.seamless_switch."] },
  { id: "plugin-agent-lifecycle", rpcPrefixes: ["plugin.agent_lifecycle."] },
  { id: "plugin-desktop-stream", rpcPrefixes: ["plugin.desktop_stream."] },
  { id: "plugin-files", rpcPrefixes: ["files."] },
  { id: "plugin-terminal", rpcPrefixes: ["terminal."] },
  { id: "plugin-desktop", rpcPrefixes: ["desktop."] },
  { id: "plugin-workspaces", rpcPrefixes: ["workspaces."] },
  { id: "plugin-remote", rpcPrefixes: ["remote."] },
  { id: "plugin-team", rpcPrefixes: ["team."] },
];

describe("core RPC ownership", () => {
  test("every one of the 59 core RPCs has exactly one owner", () => {
    expect(CORE_NAMES).toHaveLength(59);
    expect(Object.keys(RPC_OWNERS).sort()).toEqual([...CORE_NAMES].sort());
    // A duplicate key would silently collapse in the literal; the counts prove
    // the table is a 1:1 mapping rather than 59 rows over fewer names.
    expect(new Set(Object.keys(RPC_OWNERS)).size).toBe(59);
  });

  test("the shipped table and official prefixes pass the CI gate", () => {
    expect(() => assertCoreRpcOwnershipComplete(OFFICIAL_PREFIXES)).not.toThrow();
  });

  test("the gate fails when a core RPC has no owner", () => {
    const first = CORE_NAMES[0]!;
    const { [first]: _removed, ...rest } = RPC_OWNERS;
    expect(() => assertCoreRpcOwnershipComplete(OFFICIAL_PREFIXES, rest))
      .toThrow(new RegExp(`CORE_RPCS without an owner: ${first}`));
  });

  test("the gate fails when the table lists an RPC that no longer exists", () => {
    const extended = { ...RPC_OWNERS, "retired.rpc": "kernel:threads" } as unknown as typeof RPC_OWNERS;
    expect(() => assertCoreRpcOwnershipComplete(OFFICIAL_PREFIXES, extended))
      .toThrow(/RPC_OWNERS lists RPCs that no longer exist: retired\.rpc/);
  });

  test("the gate fails when two plugins claim the same RPC prefix", () => {
    expect(() => assertCoreRpcOwnershipComplete([
      ...OFFICIAL_PREFIXES,
      { id: "plugin-rival", rpcPrefixes: ["plugin.files."] },
    ])).toThrow(/both claim RPC prefix "plugin\.files\."/);
  });

  test("plugin owners name the Wave 2A+2B domains, zero block:* owners remain (G-S1)", () => {
    const owners = Object.values(RPC_OWNERS) as CoreRpcOwner[];
    expect(owners.every((owner) => owner.startsWith("kernel:") || owner.startsWith("plugin:"))).toBe(true);
    // Wave 2A moved the five capability domains to first-class official plugins.
    const moved = {
      "files.read": "plugin:plugin-files",
      "terminal.open": "plugin:plugin-terminal",
      "desktop.open": "plugin:plugin-desktop",
      "workspaces.list": "plugin:plugin-workspaces",
      "remote.instances.list": "plugin:plugin-remote",
    } as const;
    for (const [rpc, owner] of Object.entries(moved)) {
      expect(RPC_OWNERS[rpc as CoreRpcName]).toBe(owner);
    }
    // Wave 2B (DEV-020) moved team to plugin-team; no block owners remain.
    expect(RPC_OWNERS["team.members.list"]).toBe("plugin:plugin-team");
    expect(owners.filter((owner) => owner.startsWith("block:"))).toHaveLength(0);
    // Conversation state never leaves the microkernel.
    for (const rpc of ["threads.get", "turns.send", "interactions.respond", "plugins.set"] as const) {
      expect(RPC_OWNERS[rpc].startsWith("kernel:")).toBe(true);
    }
  });
});
