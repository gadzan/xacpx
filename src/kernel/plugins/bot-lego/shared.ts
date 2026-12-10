import { RpcError, s, type JsonValue } from "@ganglion/xacpx-relay-protocol";

import type { Context } from "../../context.js";
import { toRpcEvent } from "../../../threads/plugin/protocol.js";
import { emitThreadEvent } from "../../../threads/plugin/realtime.js";
import type {
  CreateThreadBundleInput,
  CreateThreadBundleResult,
  ThreadPolicy,
  ThreadProfileRef,
} from "../../../threads/types.js";

export interface OfficialBotPluginConfig {
  getInstanceId?: () => string;
  /** Optional directory for plugin-private state; the capabilities store falls back to ctx.storage / core home. */
  stateDir?: string;
}

export interface MemberSpec {
  profileId?: string;
  name?: string;
  agent?: string;
  role?: "lead" | "member" | "observer";
  instructions?: string;
  avatar?: unknown;
}

export const memberSchema = s.object({
  profileId: s.string().min(1).max(200).optional(),
  name: s.string().min(1).max(200).optional(),
  agent: s.string().min(1).max(100).optional(),
  role: s.enum("lead", "member", "observer").optional(),
  instructions: s.string().max(200_000).optional(),
  avatar: s.json().optional(),
});

export function currentInstanceId(config: OfficialBotPluginConfig | undefined): string {
  return config?.getInstanceId?.() ?? "local";
}

export function workspaceRef(workspaceId: string | undefined, instanceId: string): CreateThreadBundleInput["workspace"] {
  if (workspaceId) return { id: workspaceId };
  return {
    ensure: {
      id: `ws_${instanceId}`,
      name: `ws_${instanceId}`,
      path: process.cwd(),
      kind: "registered",
      executionInstanceId: instanceId,
    },
  };
}

export function profileRef(spec: MemberSpec): ThreadProfileRef {
  if (spec.profileId) return { profileId: spec.profileId };
  if (!spec.name || !spec.agent) throw new RpcError("invalid-member", "member requires profileId or name and agent");
  return {
    ensure: {
      name: spec.name,
      agent: spec.agent,
      driver: spec.agent,
      ...(spec.instructions ? { instructions: spec.instructions } : {}),
      ...(spec.avatar !== undefined ? { avatar: spec.avatar } : {}),
    },
  };
}

/** A group needs a lead; the first role-less member becomes one rather than adding a synthetic bot. */
export function withLead(members: readonly MemberSpec[]): Array<{ profile: ThreadProfileRef; role: string }> {
  if (members.length === 0) throw new RpcError("missing-members", "at least one member is required");
  const hasLead = members.some((member) => member.role === "lead");
  const fallbackLead = members.findIndex((member) => member.role === undefined);
  return members.map((member, index) => ({
    profile: profileRef(member),
    role: member.role ?? (!hasLead && index === fallbackLead ? "lead" : "member"),
  }));
}

export function sanitizePolicy(input: unknown): ThreadPolicy {
  const value = typeof input === "object" && input !== null && !Array.isArray(input)
    ? input as Record<string, unknown>
    : {};
  return {
    ...(value.routing === "lead" || value.routing === "automatic" || value.routing === "manual" ? { routing: value.routing } : {}),
    ...(value.collaboration === "none" || value.collaboration === "roundtable" || value.collaboration === "dispatch"
      ? { collaboration: value.collaboration } : {}),
    ...(value.memory === "on" || value.memory === "off" ? { memory: value.memory } : {}),
    ...(value.isolation === "shared" || value.isolation === "dedicated" || value.isolation === "worktree"
      ? { isolation: value.isolation } : {}),
  };
}

export function asJson<T>(value: T): JsonValue {
  return value as unknown as JsonValue;
}

export function asJsonArray<T>(values: readonly T[]): JsonValue[] {
  return values as unknown as JsonValue[];
}

export function createAndPublish(
  ctx: Context,
  instanceId: string,
  input: CreateThreadBundleInput,
): CreateThreadBundleResult {
  const bundle = (ctx.threads as unknown as { creation: { createBundle: (value: CreateThreadBundleInput) => CreateThreadBundleResult } })
    .creation.createBundle(input);
  emitThreadEvent(ctx, instanceId, toRpcEvent(bundle.event));
  return bundle;
}
