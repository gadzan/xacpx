import type { Context } from "../context.js";
import type { Component } from "../context.js";
import type { KernelPluginDefinition } from "../plugin-host.js";
import type { OfficialPluginFamilies } from "../presets.js";
import {
  BOTS_PLUGIN_ID,
  CLAUDE_PLUGINS_PLUGIN_ID,
  DESKTOP_PLUGIN_ID,
  FILES_PLUGIN_ID,
  PROMPT_PREDICTION_PLUGIN_ID,
  REMOTE_PLUGIN_ID,
  TEAM_PLUGIN_ID,
  TERMINAL_PLUGIN_ID,
  WORKSPACES_PLUGIN_ID,
} from "./official-ids.js";
import { SCHEDULER_PLUGIN_ID } from "./scheduler-plugin.js";

/**
 * Wave 4A (ARCH-004 \u00a72.1, ARCH-005 \u00a74): aggregate the 33 pre-merge
 * official fragments into the 11 capability domains. Each domain composes
 * the unchanged fragment components in one PluginHost entry: the fragments
 * keep their own options closures and RPC names (D1), storage now resolves
 * under the domain id, and intra-domain dependency edges disappear.
 * Fragment ids survive only as `LEGACY_OFFICIAL_PLUGIN_ALIASES` keys.
 */

function componentOf(definition: KernelPluginDefinition): Component {
  const component = definition.component ?? definition.apply ?? definition.service;
  if (!component) throw new Error(`official fragment "${definition.id}" has no component`);
  return component;
}

function injectOf(component: Component): readonly string[] {
  const inject = (component as { inject?: readonly string[] }).inject;
  return inject ?? [];
}

interface DomainSpec {
  id: string;
  name: string;
  /** Fragment ids absorbed by this domain, in mount order. */
  fragments: readonly string[];
  optionalRequires?: readonly string[];
  /**
   * `plugin-team-remote` must wait for plugin-team's root-context "team"
   * service (the old hard edge). Inside the domain it mounts from an
   * inject callback instead of synchronously, preserving that ordering.
   */
  deferUntilTeam?: boolean;
}

/**
 * Domain enable order matters beyond cosmetics: thread/turn.before hook
 * chains run in registration order, and hooks prepend blocks, so the LAST
 * registered hook lands outermost in the composed prompt. Baseline
 * (pre-Wave-4A) registration order for the four text-prepending hooks was:
 * bot fragments (persona/memory/caps/group-orchestrator, stage 1) < collab
 * (wave17, stage 1) < seamless handoff (wave20, stage 1) < team role
 * (stage-2 service). The collab hook also wins/loses the 200k budget
 * differently by position: running first it slices only the live user
 * text, and seamless then sizes its handoff block into the remaining
 * room; running last it slices the tail of the already-composed
 * handoff+user text. This list therefore mounts plugin-team (collab
 * fragment first, then the team service) BEFORE plugin-agent-net
 * (seamless), restoring collab < seamless. The one unavoidable residual:
 * the team-role hook now registers before seamless instead of after it
 * (a domain mounts contiguously; splitting the team domain would invert
 * collab instead). Role-outermost vs handoff-outermost changes only
 * nesting — the role prompt still slices only itself to the remaining
 * budget and seamless still sizes its block around everything before it,
 * so no user text is amputated either way (regression:
 * seamless-switch-plugin.test.ts "collab block nests inside...").
 */
const DOMAIN_SPECS: readonly DomainSpec[] = [
  {
    id: SCHEDULER_PLUGIN_ID,
    name: "Scheduler",
    fragments: [SCHEDULER_PLUGIN_ID],
  },
  {
    id: BOTS_PLUGIN_ID,
    name: "Bots",
    fragments: [
      "plugin-router", "plugin-persona-bot", "plugin-memory", "plugin-group",
      "plugin-topic", "official-bot-capabilities", "plugin-bot-lifecycle",
      "plugin-group-orchestrator", "plugin-topic-manager", "plugin-native-sessions",
      "plugin-agent-lifecycle",
    ],
    optionalRequires: [WORKSPACES_PLUGIN_ID, SCHEDULER_PLUGIN_ID],
  },
  {
    id: "plugin-usage",
    name: "Usage",
    fragments: ["plugin-usage", "plugin-trace", "plugin-run-receipts"],
  },
  {
    id: TEAM_PLUGIN_ID,
    name: "Team",
    // Collab fragment first: its turn.before hook must register before the
    // team service's role hook and before seamless (see order note above).
    fragments: ["plugin-collab-bus", "plugin-team", "plugin-team-remote"],
    deferUntilTeam: true,
  },
  {
    id: "plugin-agent-net",
    name: "Agent Net",
    fragments: ["plugin-agent-net", "plugin-seamless-switch"],
  },
  {
    id: "plugin-remote-control",
    name: "Remote Control",
    fragments: ["plugin-remote-control"],
    optionalRequires: [REMOTE_PLUGIN_ID],
  },
  {
    id: DESKTOP_PLUGIN_ID,
    name: "Desktop",
    fragments: ["plugin-desktop", "plugin-desktop-stream"],
    optionalRequires: ["plugin-remote-control"],
  },
  {
    id: FILES_PLUGIN_ID,
    name: "Files",
    fragments: ["plugin-files", "plugin-files-explorer", "plugin-git", "plugin-attachments"],
    optionalRequires: [WORKSPACES_PLUGIN_ID],
  },
  {
    id: TERMINAL_PLUGIN_ID,
    name: "Terminal",
    fragments: ["plugin-terminal", "plugin-terminal-session"],
  },
  {
    id: WORKSPACES_PLUGIN_ID,
    name: "Workspaces",
    fragments: ["plugin-workspaces", "plugin-worktree", "plugin-instance-admin"],
  },
  {
    id: REMOTE_PLUGIN_ID,
    name: "Remote",
    fragments: ["plugin-remote"],
  },
  {
    id: PROMPT_PREDICTION_PLUGIN_ID,
    name: "Prompt prediction",
    fragments: [PROMPT_PREDICTION_PLUGIN_ID],
  },
  {
    id: CLAUDE_PLUGINS_PLUGIN_ID,
    name: "Claude plugins",
    fragments: [CLAUDE_PLUGINS_PLUGIN_ID],
  },
];

function allDefinitions(families: OfficialPluginFamilies): KernelPluginDefinition[] {
  return [
    ...(families.capabilityBlocks ?? []),
    ...(families.team ?? []),
    ...(families.scheduler ?? []),
    ...(families.bot ?? []),
    ...(families.capabilities ?? []),
    ...(families.wave3 ?? []),
    ...(families.wave4 ?? []),
    ...(families.wave17 ?? []),
    ...(families.runReceipts ?? []),
    ...(families.agentNet ?? []),
    ...(families.remoteControl ?? []),
    ...(families.seamlessSwitch ?? []),
    ...(families.agentLifecycle ?? []),
    ...(families.desktopStream ?? []),
    ...(families.promptPrediction ?? []),
    ...(families.claudePlugins ?? []),
  ];
}

function domainDefinition(
  spec: DomainSpec,
  byFragmentId: ReadonlyMap<string, KernelPluginDefinition>,
): KernelPluginDefinition | undefined {
  const present = spec.fragments
    .map((fragmentId) => byFragmentId.get(fragmentId))
    .filter((definition): definition is KernelPluginDefinition => definition !== undefined);
  if (present.length === 0) return undefined;

  const components = present.map(componentOf);
  // The deferred team-remote fragment injects the "team" service its own
  // domain creates; declaring it on the fiber would deadlock activation
  // (the body mounts it through ctx.inject instead -- see DomainSpec).
  const inject = [...new Set(components.flatMap(injectOf))].filter(
    (service) => !(spec.deferUntilTeam && service === "team"),
  );
  const rpcPrefixes = [
    ...new Set([
      ...present.flatMap((definition) => [
        `plugin.${definition.id}.`,
        ...(definition.rpcPrefixes ?? []),
      ]),
    ]),
  ];
  const deferred = spec.deferUntilTeam
    ? present.find((definition) => definition.id === "plugin-team-remote")
    : undefined;
  const immediate = deferred
    ? present.filter((definition) => definition.id !== deferred.id)
    : present;
  // Invoke fragment components synchronously in declaration order.
  // Nested ctx.plugin fibers register turn.before listeners a tick late,
  // which flips hook order versus the pre-Wave-4A sequential mounts and
  // changes composed prompt prefixes. Direct calls keep the baseline
  // order; Cordis disposes their registrations with the domain fiber
  // because they register on the domain's scoped context. Class-shaped
  // components (if a fragment ever becomes one) must go through
  // ctx.plugin instead -- today every official fragment is a function.
  const component = Object.assign(
    (ctx: Context, config: unknown) => {
      for (const definition of immediate) {
        (componentOf(definition) as (ctx: Context, config: unknown) => unknown)(ctx, config);
      }
      if (deferred) {
        const deferredComponent = componentOf(deferred);
        ctx.inject(["team"], (subCtx) => {
          (deferredComponent as (ctx: Context, config: unknown) => unknown)(subCtx, config);
        });
      }
    },
    { inject },
  );
  return {
    id: spec.id,
    name: spec.name,
    version: "1.0.0",
    component,
    rpcPrefixes,
    ...(spec.optionalRequires && spec.optionalRequires.length > 0
      ? { optionalRequires: spec.optionalRequires }
      : {}),
  };
}

/**
 * The 11 Wave 4A domain definitions, in DOMAIN_SPECS order (the baseline
 * stage-relative order documented there -- it fixes thread/turn.before
 * hook registration order, which composed prompt prefixes depend on).
 * Fragments absent from `families` are skipped; a domain with no fragment
 * present is omitted entirely (partial presets in tests). Every fragment
 * id may appear in at most one domain (DOMAIN_SPECS is the single source).
 */
export function buildOfficialDomainDefinitions(
  families: OfficialPluginFamilies,
): KernelPluginDefinition[] {
  const byFragmentId = new Map(allDefinitions(families).map((definition) => [definition.id, definition]));
  const definitions: KernelPluginDefinition[] = [];
  for (const spec of DOMAIN_SPECS) {
    const definition = domainDefinition(spec, byFragmentId);
    if (definition) definitions.push(definition);
  }
  return definitions;
}
