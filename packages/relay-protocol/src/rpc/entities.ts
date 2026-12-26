import { s, type Infer, type OptionalSchema } from "./schema.js";

export const idSchema = s.string().min(1).max(200);
export const revisionSchema = s.number().int().min(0);
export const seqSchema = s.number().int().min(0);
export const timestampSchema = s.string().min(1).max(64);
export const limitSchema = s.number().int().min(1).max(200);
export const cursorSchema = s.string().min(1).max(512);

export const threadKindSchema = s.enum("session", "direct", "group", "topic");
export type ThreadKind = Infer<typeof threadKindSchema>;
export const threadUsageSchema = s.enum("chat", "team-internal");
export type ThreadUsage = Infer<typeof threadUsageSchema>;

export const switchTargetSchema = s.object({
  agent: idSchema,
  model: s.string().min(1).max(200).optional(),
  effort: s.string().min(1).max(100).optional(),
  executionInstanceId: idSchema.optional(),
});
export type SwitchTarget = Infer<typeof switchTargetSchema>;

export const policySchema = s.object({
  routing: s.enum("lead", "automatic", "manual"),
  collaboration: s.enum("none", "roundtable", "dispatch"),
  memory: s.enum("on", "off"),
  isolation: s.enum("shared", "dedicated", "worktree"),
});
export type Policy = Infer<typeof policySchema>;

export const teamMemberKindSchema = s.enum("worker", "partner");
export type TeamMemberKind = Infer<typeof teamMemberKindSchema>;

export const teamMemberSchema = s.object({
  id: idSchema,
  /** Lead/team owner instance. */
  instanceId: idSchema,
  /** Instance where the member thread lives; local members equal instanceId. */
  memberInstanceId: idSchema.optional(),
  leadThreadId: idSchema,
  memberThreadId: idSchema,
  kind: teamMemberKindSchema,
  label: s.string().min(1).max(500),
  roleTemplateId: idSchema.optional(),
  roleName: s.string().min(1).max(100).optional(),
  readOnly: s.boolean().optional(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});
export type TeamMember = Infer<typeof teamMemberSchema>;

export const teamRoleTemplateSchema = s.object({
  id: idSchema,
  name: s.string().min(1).max(100),
  description: s.string().max(500),
  prompt: s.string().min(1).max(8_000),
  readOnly: s.boolean(),
  builtin: s.boolean(),
  defaultAgent: idSchema.optional(),
  defaultModel: s.string().min(1).max(200).optional(),
  defaultEffort: s.string().min(1).max(100).optional(),
  createdAt: timestampSchema.optional(),
  updatedAt: timestampSchema.optional(),
});
export type TeamRoleTemplate = Infer<typeof teamRoleTemplateSchema>;

export const teamPresetSlotSchema = s.object({
  label: s.string().max(500).optional(),
  roleTemplateId: idSchema.optional(),
  roleName: s.string().min(1).max(100),
  rolePrompt: s.string().min(1).max(8_000),
  readOnly: s.boolean(),
  agent: idSchema.optional(),
  model: s.string().min(1).max(200).optional(),
  effort: s.string().min(1).max(100).optional(),
  memberInstanceId: idSchema.optional(),
});
export type TeamPresetSlot = Infer<typeof teamPresetSlotSchema>;

export const teamPresetSchema = s.object({
  id: idSchema,
  name: s.string().min(1).max(100),
  description: s.string().max(500),
  slots: s.array(teamPresetSlotSchema).min(1).max(20),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});
export type TeamPreset = Infer<typeof teamPresetSchema>;


export const teamDispatchStatusSchema = s.enum(
  "delivered", "running", "needs_approval", "completed", "failed", "stopped",
);
export type TeamDispatchStatus = Infer<typeof teamDispatchStatusSchema>;

export const teamDispatchSourceSchema = s.enum("user_mention", "lead_tool");
export type TeamDispatchSource = Infer<typeof teamDispatchSourceSchema>;

export const teamDispatchSchema = s.object({
  id: idSchema,
  /** Lead/team owner instance. */
  instanceId: idSchema,
  /** Instance where the member turn runs; local dispatches equal instanceId. */
  memberInstanceId: idSchema.optional(),
  leadThreadId: idSchema,
  memberThreadId: idSchema,
  source: teamDispatchSourceSchema,
  leadTurnId: idSchema.optional(),
  memberTurnId: idSchema.optional(),
  deliveryRequestId: idSchema,
  promptPreview: s.string().max(500),
  status: teamDispatchStatusSchema,
  resultSummary: s.string().max(4_000).optional(),
  error: s.string().max(4_000).optional(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});
export type TeamDispatch = Infer<typeof teamDispatchSchema>;

export const threadSchema = s.object({
  id: idSchema,
  kind: threadKindSchema,
  usage: threadUsageSchema.optional(),
  parentThreadId: idSchema.optional(),
  title: s.string().max(500).optional(),
  status: s.enum("active", "archived", "deleting", "deleted"),
  profileId: idSchema.optional(),
  workspaceId: idSchema.optional(),
  policy: policySchema.optional(),
  // Runtime shape stays a JSON object. The static type is intentionally broad so
  // older Thread fixtures can still attach arbitrary settings during the transition.
  settings: s.record(s.json()).optional() as unknown as OptionalSchema<unknown>,
  clearEpoch: revisionSchema,
  nextSeq: seqSchema,
  revision: revisionSchema,
  executionInstanceId: idSchema.optional(),
  executionDriver: s.string().min(1).max(100).optional(),
  switchTarget: switchTargetSchema.optional(),
  hasConversation: s.boolean().optional(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});
export type Thread = Infer<typeof threadSchema>;

export const profileSchema = s.object({
  id: idSchema,
  name: s.string().min(1).max(200),
  kind: s.enum("bot", "agent"),
  agent: idSchema,
  driver: s.string().min(1).max(100).optional(),
  avatar: s.json().optional(),
  instructions: s.string().max(100_000).optional(),
  memoryCursor: s.string().max(500).optional(),
  removalPhase: s.enum("active", "removing", "removed"),
  revision: revisionSchema,
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});
export type Profile = Infer<typeof profileSchema>;

export const memberSchema = s.object({
  id: idSchema,
  threadId: idSchema,
  profileId: idSchema,
  role: s.enum("lead", "member", "observer"),
  enabled: s.boolean(),
  memoryCursor: s.string().max(500).optional(),
  runtimeBinding: s.record(s.json()).optional(),
  revision: revisionSchema,
});
export type Member = Infer<typeof memberSchema>;

export const turnSchema = s.object({
  id: idSchema,
  threadId: idSchema,
  state: s.enum("accepted", "routing", "running", "waiting-human", "paused", "terminal"),
  source: s.enum("prompt", "orchestration", "schedule", "group"),
  requestId: idSchema,
  messageEventId: idSchema.optional(),
  target: switchTargetSchema.optional(),
  routingGeneration: revisionSchema,
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});
export type Turn = Infer<typeof turnSchema>;

export const workItemSchema = s.object({
  id: idSchema,
  threadId: idSchema,
  turnId: idSchema,
  memberId: idSchema.optional(),
  kind: s.enum("assignment", "member-turn", "roundtable"),
  state: s.enum("queued", "blocked", "running", "terminal"),
  dependsOn: s.array(idSchema).max(100),
  attempt: revisionSchema,
  revision: revisionSchema,
});
export type WorkItem = Infer<typeof workItemSchema>;

export const attemptSchema = s.object({
  id: idSchema,
  workItemId: idSchema,
  state: s.enum("pending", "claimed", "started", "settled", "indeterminate"),
  owner: s.string().max(200).optional(),
  leaseExpiresAt: timestampSchema.optional(),
  generation: revisionSchema,
  clearEpoch: revisionSchema,
  revision: revisionSchema,
});
export type Attempt = Infer<typeof attemptSchema>;

export const threadEventKindSchema = s.enum(
  "message", "trace", "route", "handoff", "switch", "interaction", "lifecycle",
);
export const threadEventSchema = s.object({
  id: idSchema,
  threadId: idSchema,
  seq: seqSchema,
  kind: threadEventKindSchema,
  payload: s.json(),
  turnId: idSchema.optional(),
  workItemId: idSchema.optional(),
  memberId: idSchema.optional(),
  createdAt: timestampSchema,
});
export type ThreadEvent = Infer<typeof threadEventSchema>;

export const workspaceSchema = s.object({
  id: idSchema,
  instanceId: idSchema.optional(),
  name: s.string().min(1).max(200),
  cwd: s.string().min(1).max(4_096),
  kind: s.enum("registered", "dedicated", "worktree"),
  parentWorkspaceId: idSchema.optional(),
  status: s.enum("active", "archived", "removing", "removed"),
  revision: revisionSchema,
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});
export type Workspace = Infer<typeof workspaceSchema>;

export const offeredPermissionOutcomeSchema = s.enum("allow_once", "allow_always", "reject_once", "reject_always");

export const interactionSchema = s.object({
  id: idSchema,
  instanceId: idSchema,
  threadId: idSchema,
  turnId: idSchema.optional(),
  workItemId: idSchema.optional(),
  kind: s.enum("question", "permission", "approval"),
  status: s.enum("open", "answered", "cancelled", "expired"),
  prompt: s.string().max(20_000),
  /** The decisions the agent actually offered. Optional so interactions that
   *  predate this field (and question interactions) stay readable; absent is
   *  "unknown", never "offers nothing". */
  availableOutcomes: s.array(offeredPermissionOutcomeSchema).max(4).optional(),
  /** PR-2 Tier-2 review reason (<=240 chars, redacted). Optional for wire compat. */
  autoReviewReason: s.string().max(240).optional(),
  /** PR-2: Tier-2 unavailable escalation marker. */
  autoReviewUnavailable: s.literal(true).optional(),
  /** PR-2 unavailable sub-code. */
  autoReviewUnavailableReason: s.enum("no_available_model", "quota_exhausted", "timeout", "configuration_unavailable").optional(),
  answer: s.json().optional(),
  /** Host-authoritative marker: this interaction belongs to a team member thread. */
  teamMember: s.boolean().optional(),
  createdAt: timestampSchema,
  expiresAt: timestampSchema.optional(),
});
export type Interaction = Infer<typeof interactionSchema>;

export const runtimeStatusSchema = s.object({
  instanceId: idSchema,
  name: s.string().max(200).optional(),
  online: s.boolean(),
  capabilities: s.array(s.string().max(200)).max(200),
  driver: s.string().max(100).optional(),
});
export type RuntimeStatus = Infer<typeof runtimeStatusSchema>;

export const pluginRpcManifestSchema = s.object({
  name: s.string().min(1).max(300),
  input: s.json(),
  output: s.json(),
});
/** Same shape as `pluginIdSchema` in definitions.ts; kept local so entities stays self-contained. */
const pluginRefSchema = s.string().min(1).max(100).pattern(/^[a-z][a-z0-9-]*$/);
export const pluginManifestSchema = s.object({
  id: s.string().min(1).max(100),
  name: s.string().min(1).max(200),
  version: s.string().min(1).max(100),
  enabled: s.boolean(),
  revision: revisionSchema,
  rpcs: s.array(pluginRpcManifestSchema).max(500),
  /** Hard dependencies: none of them may be missing or disabled while this plugin runs. */
  requires: s.array(pluginRefSchema).max(64).optional(),
  /** Soft dependencies: absence degrades this plugin but never blocks it. */
  optionalRequires: s.array(pluginRefSchema).max(64).optional(),
  /** Wave 4A: this domain is disabled only because a pre-merge fragment was disabled (ARCH-004 §2.4). */
  inheritedDisabled: s.boolean().optional(),
});
export type PluginManifest = Infer<typeof pluginManifestSchema>;
