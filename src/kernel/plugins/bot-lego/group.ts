import { defineRpc, s } from "@ganglion/xacpx-relay-protocol";

import type { Context } from "../../context.js";
import { toRpcMember, toRpcThread } from "../../../threads/plugin/protocol.js";
import {
  createAndPublish,
  currentInstanceId,
  asJson,
  asJsonArray,
  memberSchema,
  sanitizePolicy,
  withLead,
  workspaceRef,
  type MemberSpec,
  type OfficialBotPluginConfig,
} from "./shared.js";

interface GroupTemplate {
  id: string;
  name: string;
  description: string;
  policy: { routing: "automatic"; collaboration: "roundtable"; memory: "off" };
  members: Array<{
    name: string;
    agent: string;
    role: NonNullable<MemberSpec["role"]>;
    instructions?: string;
  }>;
}

const GROUP_TEMPLATES: GroupTemplate[] = [
  {
    id: "code-review",
    name: "Two-person code review",
    description: "One author answers; one reviewer challenges correctness and regressions.",
    policy: { routing: "automatic", collaboration: "roundtable", memory: "off" },
    members: [
      {
        name: "Author",
        agent: "codex",
        role: "lead",
        instructions: "Explain the intended behavior and the smallest relevant diff. Reply to review findings with evidence, not reassurance.",
      },
      {
        name: "Reviewer",
        agent: "claude",
        role: "member",
        instructions: "Review for correctness, security, and missing tests. Report concrete file-level findings and separate blockers from nits.",
      },
    ],
  },
  {
    id: "roundtable",
    name: "Multi-agent roundtable",
    description: "Several specialists answer the same prompt from different angles.",
    policy: { routing: "automatic", collaboration: "roundtable", memory: "off" },
    members: [
      {
        name: "Facilitator",
        agent: "codex",
        role: "lead",
        instructions: "Frame the question, keep the discussion on the decision to make, and summarize agreements and open disagreements.",
      },
      {
        name: "Architect",
        agent: "claude",
        role: "member",
        instructions: "Evaluate boundaries, interfaces, and trade-offs. Challenge designs that add avoidable complexity.",
      },
      {
        name: "Researcher",
        agent: "codex",
        role: "member",
        instructions: "Bring evidence, cite sources or files, and state what remains uncertain instead of filling gaps with guesses.",
      },
    ],
  },
];

const templateSchema = s.object({
  id: s.string(),
  name: s.string(),
  description: s.string(),
  policy: s.json(),
  members: s.array(memberSchema).min(1).max(16),
});
const templatesRpc = defineRpc(
  "plugin.group.templates",
  "group",
  s.object({}),
  s.object({ templates: s.array(templateSchema).max(50) }),
);
const createRpc = defineRpc(
  "plugin.group.create",
  "group",
  s.object({
    title: s.string().min(1).max(500).optional(),
    workspaceId: s.string().min(1).max(200).optional(),
    policy: s.json().optional(),
    members: s.array(memberSchema).min(2).max(16),
  }),
  s.object({ thread: s.json(), members: s.array(s.json()).max(16) }),
);

export function pluginGroup(ctx: Context, config: OfficialBotPluginConfig = {}): void {
  ctx.rpc.register(templatesRpc, () => ({
    templates: GROUP_TEMPLATES.map((template) => ({
      ...template,
      policy: { ...template.policy },
      members: template.members.map((member) => ({ ...member })),
    })),
  }));
  ctx.rpc.register(createRpc, (input) => {
    const instanceId = currentInstanceId(config);
    const bundle = createAndPublish(ctx, instanceId, {
      ownerInstanceId: instanceId,
      thread: {
        kind: "group",
        title: input.title ?? "Group",
        policy: sanitizePolicy(input.policy),
      },
      workspace: workspaceRef(input.workspaceId, instanceId),
      members: withLead(input.members),
    });
    return { thread: asJson(toRpcThread(bundle.thread)), members: asJsonArray(bundle.members.map(toRpcMember)) };
  });
}

pluginGroup.inject = ["rpc", "threads"] as const;
