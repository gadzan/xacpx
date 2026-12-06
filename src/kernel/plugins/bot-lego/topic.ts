import { RpcError, defineRpc, s } from "@ganglion/xacpx-relay-protocol";

import type { Context } from "../../context.js";
import { toRpcMember, toRpcThread } from "../../../threads/plugin/protocol.js";
import {
  asJson,
  asJsonArray,
  createAndPublish,
  currentInstanceId,
  memberSchema,
  sanitizePolicy,
  withLead,
  workspaceRef,
  type OfficialBotPluginConfig,
} from "./shared.js";

interface ListedMember {
  role: string;
  profileId: string;
  enabled: boolean;
}

const createRpc = defineRpc(
  "plugin.topic.create",
  "topic",
  s.object({
    parentThreadId: s.string().min(1).max(200),
    title: s.string().min(1).max(500).optional(),
    workspaceId: s.string().min(1).max(200).optional(),
    members: s.array(memberSchema).max(16).optional(),
    handoffMode: s.enum("none", "summary", "full").optional(),
    policy: s.json().optional(),
  }),
  s.object({ thread: s.json(), members: s.array(s.json()).max(16) }),
);

export function pluginTopic(ctx: Context, config: OfficialBotPluginConfig = {}): void {
  ctx.rpc.register(createRpc, async (input) => {
    const threads = ctx.threads as unknown as {
      core: { getThread(id: string): { id: string; workspaceId: string; nextSeq: number; policy: Record<string, unknown> } };
    };
    let parent: { id: string; workspaceId: string; nextSeq: number; policy: Record<string, unknown> };
    try {
      parent = threads.core.getThread(input.parentThreadId);
    } catch {
      throw new RpcError("unknown-parent", "parent thread not found");
    }
    const instanceId = currentInstanceId(config);
    const members = input.members?.length
      ? withLead(input.members)
      : ((await ctx.rpc.dispatch("participants.list", {
        instanceId,
        threadId: parent.id,
      })) as { members: ListedMember[] }).members
        .filter((member) => member.enabled)
        .map((member) => ({
          profile: { profileId: member.profileId },
          role: member.role,
        }));
    if (members.length === 0) throw new RpcError("missing-members", "parent thread has no members");
    const policy = sanitizePolicy(input.policy ?? parent.policy);
    if (input.handoffMode && input.handoffMode !== "none") {
      policy.handoff = {
        mode: input.handoffMode,
        sourceThreadId: parent.id,
        throughSeq: parent.nextSeq,
        consumed: false,
      };
    }
    const bundle = createAndPublish(ctx, instanceId, {
      ownerInstanceId: instanceId,
      thread: {
        kind: "topic",
        title: input.title ?? "Topic",
        parentThreadId: parent.id,
        policy,
      },
      workspace: workspaceRef(input.workspaceId ?? parent.workspaceId, instanceId),
      members,
    });
    return { thread: asJson(toRpcThread(bundle.thread)), members: asJsonArray(bundle.members.map(toRpcMember)) };
  });
}

pluginTopic.inject = ["rpc", "threads"] as const;
