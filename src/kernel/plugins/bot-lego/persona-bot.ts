import { RpcError, defineRpc, s } from "@ganglion/xacpx-relay-protocol";

import type { Context } from "../../context.js";
import { toRpcMember, toRpcThread } from "../../../threads/plugin/protocol.js";
import { MAX_HOOK_INPUT_CHARS } from "../../../threads/plugin/threads-plugin.js";
import type { ThreadTurnBeforeEvent } from "../../../threads/types.js";
import {
  asJson,
  asJsonArray,
  createAndPublish,
  currentInstanceId,
  workspaceRef,
  type OfficialBotPluginConfig,
} from "./shared.js";

const PERSONA_PRESETS = [
  {
    id: "architect",
    name: "Architect",
    description: "Designs boundaries, interfaces, and trade-offs before implementation.",
    instructions: "You are the Architect. Start from constraints and invariants, then propose the smallest coherent design. Name interfaces, ownership, and failure modes. Challenge unnecessary complexity and state trade-offs explicitly. Do not write large patches until the design is agreed.",
  },
  {
    id: "reviewer",
    name: "Reviewer",
    description: "Reviews changes for correctness, security, regressions, and missing evidence.",
    instructions: "You are the Reviewer. Find concrete defects before style issues. Verify claims against code and tests, call out missing cases, and distinguish blockers from nits. Report file and line evidence, and do not approve a change whose behavior you could not verify.",
  },
  {
    id: "researcher",
    name: "Researcher",
    description: "Gathers evidence, compares sources, and summarizes uncertainty.",
    instructions: "You are the Researcher. Separate verified facts from inference. Cite exact sources or file paths, compare alternatives, and surface uncertainty instead of guessing. End with the decision-ready summary and the questions that remain open.",
  },
  {
    id: "debugger",
    name: "Debugger",
    description: "Reproduces failures, narrows causes, and verifies the fix.",
    instructions: "You are the Debugger. Reproduce the failure first, then reduce it to the smallest deterministic case. State the suspected cause and the evidence that would confirm or refute it. Fix the root cause, add a regression test, and rerun the original failing path.",
  },
] as const;

const presetSchema = s.object({
  id: s.string(),
  name: s.string(),
  description: s.string(),
  instructions: s.string(),
});
const presetsRpc = defineRpc(
  "plugin.persona_bot.presets",
  "persona-bot",
  s.object({}),
  s.object({ presets: s.array(presetSchema).max(50) }),
);
const createRpc = defineRpc(
  "plugin.persona_bot.create",
  "persona-bot",
  s.object({
    name: s.string().min(1).max(200),
    agent: s.string().min(1).max(100),
    instructions: s.string().max(MAX_HOOK_INPUT_CHARS).optional(),
    avatar: s.json().optional(),
    workspaceId: s.string().min(1).max(200).optional(),
    title: s.string().min(1).max(500).optional(),
  }),
  s.object({ thread: s.json(), members: s.array(s.json()).max(16) }),
);

function injectPersona(ctx: Context, event: ThreadTurnBeforeEvent): void {
  const policy = (ctx.threads as unknown as { core: { getThread(id: string): { policy: Record<string, unknown> } } })
    .core.getThread(event.threadId).policy;
  const settings = typeof policy.settings === "object" && policy.settings !== null && !Array.isArray(policy.settings)
    ? policy.settings as Record<string, unknown>
    : {};
  const instructions = typeof settings.instructions === "string"
    ? settings.instructions.trim()
    : event.profile.instructions?.trim();
  if (!instructions) return;
  const persona = typeof settings.persona === "string" && settings.persona.trim()
    ? settings.persona.trim()
    : event.profile.persona?.trim() || event.profile.name;
  const header = `[BOT PERSONA — ${persona}]\n`;
  const footer = "\n[END BOT PERSONA]\n\n";
  const original = event.input.text;
  const budget = MAX_HOOK_INPUT_CHARS - original.length - header.length - footer.length;
  if (budget <= 0) return;
  event.input.text = `${header}${instructions.slice(0, budget)}${footer}${original}`;
  event.annotations.personaInjected = true;
  event.annotations.personaProfileId = event.profile.id;
}

export function pluginPersonaBot(ctx: Context, config: OfficialBotPluginConfig = {}): void {
  ctx.on("thread/turn.before", (event) => injectPersona(ctx, event));
  ctx.rpc.register(presetsRpc, () => ({ presets: PERSONA_PRESETS.map((preset) => ({ ...preset })) }));
  ctx.rpc.register(createRpc, (input) => {
    const instanceId = currentInstanceId(config);
    const thread = {
      kind: "direct" as const,
      title: input.title ?? `${input.name} bot`,
    };
    const bundle = createAndPublish(ctx, instanceId, {
      ownerInstanceId: instanceId,
      thread,
      workspace: workspaceRef(input.workspaceId, instanceId),
      members: [{
        profile: {
          ensure: {
            name: input.name,
            agent: input.agent,
            driver: input.agent,
            ...(input.instructions ? { instructions: input.instructions } : {}),
            ...(input.avatar !== undefined ? { avatar: input.avatar } : {}),
          },
        },
        role: "lead",
      }],
    });
    if (bundle.thread.kind !== "direct") throw new RpcError("invalid-thread-kind", "persona create must produce a direct thread");
    return { thread: asJson(toRpcThread(bundle.thread)), members: asJsonArray(bundle.members.map(toRpcMember)) };
  });
}

pluginPersonaBot.inject = ["rpc", "threads"] as const;
