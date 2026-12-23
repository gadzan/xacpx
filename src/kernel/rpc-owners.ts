import { CORE_RPCS, RpcError, type CoreRpcName } from "@ganglion/xacpx-relay-protocol";

/**
 * Where every core RPC is implemented today.
 *
 * `kernel:*` entries are microkernel primitives that stay in Core forever.
 * `plugin:<id>` entries are first-class official plugins (Wave 2A moved
 * files/terminal/desktop/workspaces/remote out; Wave 2B/DEV-020 moved team).
 * Zero `block:*` owners remain (G-S1); the workspaces
 * table and WorkspaceFs stay kernel primitives — only the management RPCs
 * moved to `plugin-workspaces` (D4).
 *
 * This table is a read-only fact, not a switch: nothing dispatches on it yet.
 * The gate below keeps it exact so a new `CORE_RPCS` entry cannot be added
 * without saying who owns it — that is what makes the Wave 2 cutover auditable.
 */
export type CoreRpcOwner =
  | "kernel:threads"
  | "kernel:turns"
  | "kernel:interactions"
  | "kernel:participants"
  | "kernel:policies"
  | "kernel:plugins"
  | "kernel:settings"
  | "kernel:runtime"
  | "plugin:plugin-files"
  | "plugin:plugin-terminal"
  | "plugin:plugin-desktop"
  | "plugin:plugin-workspaces"
  | "plugin:plugin-remote"
  | "plugin:plugin-team";

export const RPC_OWNERS: Readonly<Record<CoreRpcName, CoreRpcOwner>> = {
  // Microkernel: conversation state, turns, and the interaction gate.
  "threads.list": "kernel:threads",
  "threads.get": "kernel:threads",
  "threads.create": "kernel:threads",
  "threads.update": "kernel:threads",
  "threads.archive": "kernel:threads",
  "threads.delete": "kernel:threads",
  "threads.fork": "kernel:threads",
  "threads.switch.set": "kernel:threads",
  "threads.switch.cancel": "kernel:threads",
  "threads.timeline.get": "kernel:threads",

  "turns.send": "kernel:turns",
  "turns.cancel": "kernel:turns",
  "turns.compact": "kernel:turns",
  "turns.compact.status": "kernel:turns",
  "turns.queue.list": "kernel:turns",
  "turns.queue.pause": "kernel:turns",
  "turns.queue.cancel": "kernel:turns",
  "turns.queue.move": "kernel:turns",
  "turns.queue.merge": "kernel:turns",
  "turns.queue.edit": "kernel:turns",
  "turns.runs.list": "kernel:turns",
  "turns.runs.get": "kernel:turns",
  "turns.trace.get": "kernel:turns",

  "interactions.list": "kernel:interactions",
  "interactions.respond": "kernel:interactions",

  "participants.list": "kernel:participants",
  "participants.mutate": "kernel:participants",
  "participants.remove": "kernel:participants",

  "policies.get": "kernel:policies",
  "policies.update": "kernel:policies",

  "plugins.list": "kernel:plugins",
  "plugins.set": "kernel:plugins",

  "settings.get": "kernel:settings",
  "settings.update": "kernel:settings",

  "workspaces.list": "plugin:plugin-workspaces",
  "workspaces.mutate": "plugin:plugin-workspaces",

  "runtime.models.get": "kernel:runtime",
  "runtime.capabilities.get": "kernel:runtime",
  "runtime.health.get": "kernel:runtime",

  "remote.instances.list": "plugin:plugin-remote",
  "remote.agents.list": "plugin:plugin-remote",

  // Business capabilities: owned by first-class official plugins (Wave 2).
  "files.read": "plugin:plugin-files",
  "files.write": "plugin:plugin-files",
  "files.diff": "plugin:plugin-files",

  "terminal.open": "plugin:plugin-terminal",
  "terminal.input": "plugin:plugin-terminal",
  "terminal.resize": "plugin:plugin-terminal",
  "terminal.close": "plugin:plugin-terminal",

  "desktop.open": "plugin:plugin-desktop",
  "desktop.close": "plugin:plugin-desktop",

  "team.members.list": "plugin:plugin-team",
  "team.members.create": "plugin:plugin-team",
  "team.members.attach": "plugin:plugin-team",
  "team.members.detach": "plugin:plugin-team",
  "team.members.dispatch": "plugin:plugin-team",
  "team.dispatches.list": "plugin:plugin-team",
  "team.templates.list": "plugin:plugin-team",
  "team.templates.mutate": "plugin:plugin-team",
  "team.templates.remove": "plugin:plugin-team",
};

/** One plugin's declared RPC prefixes, as the ownership gate sees them. */
export interface RpcPrefixOwner {
  id: string;
  rpcPrefixes?: readonly string[];
}

/**
 * Fail loudly when the ownership table and `CORE_RPCS` disagree.
 *
 * Called by CI. It asserts three things: every core RPC has an owner, the table
 * has no stale rows, and no two plugins declare overlapping RPC prefixes (a
 * prefix claimed twice would make `plugins.list` attribute one plugin's RPCs to
 * another).
 */
export function assertCoreRpcOwnershipComplete(
  plugins: readonly RpcPrefixOwner[] = [],
  // Defaults are the shipped tables; tests substitute them to prove each
  // assertion actually fires instead of trusting a passing no-op.
  owners: Readonly<Record<string, string>> = RPC_OWNERS,
  rpcs: Readonly<Record<string, unknown>> = CORE_RPCS,
): void {
  const coreNames = Object.keys(rpcs);
  const claimed = Object.keys(owners);

  const unowned = coreNames.filter((name) => !(name in owners));
  if (unowned.length > 0) {
    throw new RpcError("core-rpc-owner-missing", `CORE_RPCS without an owner: ${unowned.join(", ")}`);
  }
  const stale = claimed.filter((name) => !(name in rpcs));
  if (stale.length > 0) {
    throw new RpcError("core-rpc-owner-unknown", `RPC_OWNERS lists RPCs that no longer exist: ${stale.join(", ")}`);
  }

  const seen = new Map<string, string>();
  for (const plugin of plugins) {
    for (const prefix of plugin.rpcPrefixes ?? []) {
      const existing = seen.get(prefix);
      if (existing !== undefined && existing !== plugin.id) {
        throw new RpcError(
          "core-rpc-prefix-conflict",
          `plugins "${existing}" and "${plugin.id}" both claim RPC prefix "${prefix}"`,
        );
      }
      seen.set(prefix, plugin.id);
    }
  }
}
