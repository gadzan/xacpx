import { RpcError, defineRpc, s } from "@ganglion/xacpx-relay-protocol";

import type { Context } from "../../context.js";
import type { DbService } from "../../../threads/db.js";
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
    title: s.string().max(500).optional(),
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
    const trimmedTitle = typeof input.title === "string" ? input.title.trim() : "";
    const untitled = trimmedTitle.length === 0;
    const bundle = createAndPublish(ctx, instanceId, {
      ownerInstanceId: instanceId,
      thread: {
        kind: "topic",
        title: untitled ? "Topic" : trimmedTitle,
        parentThreadId: parent.id,
        policy,
      },
      workspace: workspaceRef(input.workspaceId ?? parent.workspaceId, instanceId),
      members,
    });
    if (untitled) {
      // TOPIC-004: persist the pending auto-title marker after the bundle
      // exists, bypassing `sanitizePolicy`'s interaction-policy whitelist.
      // `reservedRev` pins the creation revision; a later manual rename
      // clears the marker through `threads.update`.
      const db = ctx.db as unknown as DbService;
      const nextPolicy = {
        ...bundle.thread.policy,
        autoTitle: { pending: true, reservedRev: bundle.thread.revision },
      };
      db.transaction((session) => {
        const changed = session.run(
          "UPDATE threads SET policy_json = ? WHERE id = ? AND revision = ?",
          [JSON.stringify(nextPolicy), bundle.thread.id, bundle.thread.revision],
        );
        if (Number(changed.changes) !== 1) throw new RpcError("revision-conflict", "topic auto-title marker conflict");
      }, "immediate");
    }
    return { thread: asJson(toRpcThread(bundle.thread)), members: asJsonArray(bundle.members.map(toRpcMember)) };
  });
}

pluginTopic.inject = ["rpc", "threads", "db"] as const;
