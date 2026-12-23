import { s, type Infer, type Schema } from "./schema.js";
import {
  attemptSchema,
  cursorSchema,
  idSchema,
  interactionSchema,
  limitSchema,
  memberSchema,
  pluginManifestSchema,
  policySchema,
  revisionSchema,
  runtimeStatusSchema,
  seqSchema,
  switchTargetSchema,
  teamDispatchSchema,
  teamMemberSchema,
  teamPresetSchema,
  teamRoleTemplateSchema,
  threadEventSchema,
  threadKindSchema,
  threadSchema,
  threadUsageSchema,
  turnSchema,
  workItemSchema,
  workspaceSchema,
  type ThreadKind,
} from "./entities.js";

export interface RpcDefinition<I extends Schema<any> = Schema<any>, O extends Schema<any> = Schema<any>> {
  readonly name: string;
  readonly domain: string;
  readonly input: I;
  readonly output: O;
}

export function defineRpc<I extends Schema<any>, O extends Schema<any>>(
  name: string,
  domain: string,
  input: I,
  output: O,
): RpcDefinition<I, O> {
  return { name, domain, input, output };
}

const threadScope = s.object({ instanceId: idSchema, threadId: idSchema });
const page = <T extends Schema<any>>(item: T) => s.object({
  items: s.array(item).max(200),
  nextCursor: cursorSchema.optional(),
});
const ok = () => s.object({ ok: s.literal(true) });
const modelSchema = s.object({
  modelId: idSchema,
  name: s.string().max(200).optional(),
  source: s.string().max(100).optional(),
  capabilities: s.array(s.string().max(100)).max(100).optional(),
});
const agentSchema = s.object({
  name: idSchema,
  driver: s.string().min(1).max(100),
  workspaces: s.array(s.string().max(500)).max(200).optional(),
  configured: s.boolean().optional(),
  installed: s.enum("builtin", "yes", "unknown").optional(),
  modelCandidates: s.array(s.string().max(200)).max(200).optional(),
});
const attachmentSchema = s.object({
  id: idSchema,
  filename: s.string().min(1).max(500),
  mimeType: s.string().min(1).max(200),
  size: s.number().int().min(0),
  kind: s.enum("image", "file", "audio", "video"),
  filePath: s.string().max(4_096).optional(),
});
const mentionSchema = s.object({
  range: s.array(s.number().int().min(0)).min(2).max(2),
  handle: s.string().min(1).max(300),
});
const base64Schema = s.string().max(350_000).refine((value) =>
  value.length % 4 === 0 && /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value),
"invalid base64");
const pluginIdSchema = s.string().min(1).max(100).pattern(/^[a-z][a-z0-9-]*$/);

const threadsInput = {
  list: s.object({
    instanceId: idSchema.optional(),
    kind: threadKindSchema.optional(),
    usage: threadUsageSchema.optional(),
    cursor: cursorSchema.optional(),
    limit: limitSchema.optional(),
  }),
  get: threadScope,
  create: s.object({
    instanceId: idSchema,
    kind: threadKindSchema,
    parentThreadId: idSchema.optional(),
    agent: idSchema.optional(),
    botId: idSchema.optional(),
    groupId: idSchema.optional(),
    workspace: idSchema.optional(),
    title: s.string().max(500).optional(),
    executionInstanceId: idSchema.optional(),
    target: switchTargetSchema.optional(),
  }),
  update: s.refine(s.object({
    instanceId: idSchema,
    threadId: idSchema,
    title: s.string().max(500).optional(),
    settings: s.record(s.json()).optional(),
    expectedRevision: revisionSchema.optional(),
  }), (value) => value.title !== undefined || value.settings !== undefined, "update requires title or settings"),
  archive: s.object({
    instanceId: idSchema,
    threadId: idSchema,
    archived: s.boolean(),
    expectedRevision: revisionSchema.optional(),
  }),
  delete: s.object({
    instanceId: idSchema,
    threadId: idSchema,
    mode: s.enum("detach", "delete"),
    expectedRevision: revisionSchema.optional(),
  }),
  fork: s.refine(s.object({
    instanceId: idSchema,
    threadId: idSchema,
    atMessageId: idSchema.optional(),
    atRunId: idSchema.optional(),
    targetAgent: idSchema.optional(),
    targetKind: s.literal("session").optional(),
    executionInstanceId: idSchema.optional(),
    handoffMode: s.enum("none", "summary", "full").optional(),
    title: s.string().min(1).max(500).pattern(/\S/).optional(),
    detachParent: s.boolean().optional(),
  }), (value) => value.atMessageId === undefined || value.atRunId === undefined, "fork boundary is ambiguous"),
  "switch.set": s.object({
    instanceId: idSchema,
    threadId: idSchema,
    target: switchTargetSchema,
    expectedRevision: revisionSchema.optional(),
  }),
  "switch.cancel": s.object({
    instanceId: idSchema,
    threadId: idSchema,
    revision: revisionSchema,
  }),
  "timeline.get": s.refine(s.object({
    instanceId: idSchema,
    threadId: idSchema,
    beforeSeq: seqSchema.optional(),
    afterSeq: seqSchema.optional(),
    limit: limitSchema.optional(),
  }), (value) => value.beforeSeq === undefined || value.afterSeq === undefined, "timeline cursor is ambiguous"),
};

const turnsInput = {
  send: s.object({
    instanceId: idSchema,
    threadId: idSchema,
    text: s.string().max(100_000),
    attachments: s.array(attachmentSchema).max(20).optional(),
    mentions: s.array(mentionSchema).max(32).optional(),
    target: switchTargetSchema.optional(),
    requestId: idSchema,
  }),
  cancel: s.refine(s.object({
    instanceId: idSchema,
    threadId: idSchema,
    runId: idSchema.optional(),
    requestId: idSchema.optional(),
  }), (value) => value.runId !== undefined || value.requestId !== undefined, "cancel requires runId or requestId"),
  compact: s.object({
    instanceId: idSchema,
    threadId: idSchema,
  }),
  "queue.list": threadScope,
  "queue.pause": s.object({
    instanceId: idSchema,
    threadId: idSchema,
    paused: s.boolean(),
  }),
  "queue.cancel": s.object({ instanceId: idSchema, threadId: idSchema, queueItemId: idSchema }),
  "queue.move": s.object({
    instanceId: idSchema,
    threadId: idSchema,
    queueItemId: idSchema,
    targetIndex: s.number().int().min(0).max(1_000_000),
  }),
  "queue.merge": s.object({
    instanceId: idSchema,
    threadId: idSchema,
    queueItemIds: s.array(s.string().min(1)).min(2).max(20),
  }),
  "queue.edit": s.refine(s.object({
    instanceId: idSchema,
    threadId: idSchema,
    queueItemId: idSchema,
    text: s.string().min(1).max(100_000),
    requestId: idSchema.optional(),
  }), (value) => value.text.trim().length > 0, "text cannot be blank"),
  "runs.list": s.object({
    instanceId: idSchema,
    threadId: idSchema,
    cursor: cursorSchema.optional(),
    limit: limitSchema.optional(),
  }),
  "runs.get": s.object({ instanceId: idSchema, threadId: idSchema, runId: idSchema }),
  "trace.get": s.object({
    instanceId: idSchema,
    threadId: idSchema,
    runId: idSchema,
    memberTurnId: idSchema.optional(),
    attempt: revisionSchema.optional(),
    cursor: seqSchema.optional(),
    limit: limitSchema.optional(),
  }),
};

const teamPresetSlotInputSchema = s.object({
  label: s.string().max(500).optional(),
  roleTemplateId: idSchema.optional(),
  roleName: s.string().min(1).max(100).optional(),
  rolePrompt: s.string().min(1).max(8_000).optional(),
  readOnly: s.boolean().optional(),
  agent: idSchema.optional(),
  model: s.string().min(1).max(200).optional(),
  effort: s.string().min(1).max(100).optional(),
  memberInstanceId: idSchema.optional(),
});

const teamTemplatesMutateInput = s.union(
  s.object({
    instanceId: idSchema,
    kind: s.literal("role"),
    id: idSchema.optional(),
    name: s.string().min(1).max(100),
    description: s.string().max(500).optional(),
    prompt: s.string().min(1).max(8_000),
    readOnly: s.boolean(),
    defaultAgent: idSchema.optional(),
    defaultModel: s.string().min(1).max(200).optional(),
    defaultEffort: s.string().min(1).max(100).optional(),
  }),
  s.object({
    instanceId: idSchema,
    kind: s.literal("preset"),
    id: idSchema.optional(),
    name: s.string().min(1).max(100),
    description: s.string().max(500).optional(),
    slots: s.array(teamPresetSlotInputSchema).min(1).max(20),
  }),
);

const teamInputs = {
  membersList: s.object({ instanceId: idSchema, leadThreadId: idSchema }),
  membersCreate: s.object({
    instanceId: idSchema,
    leadThreadId: idSchema,
    /** Target member instance; omitted/local creates locally. */
    memberInstanceId: idSchema.optional(),
    /** Only allowed when memberInstanceId targets a remote instance. */
    workspaceId: idSchema.optional(),
    label: s.string().max(500).optional(),
    agent: idSchema.optional(),
    model: s.string().min(1).max(200).optional(),
    effort: s.string().min(1).max(100).optional(),
    roleTemplateId: idSchema.optional(),
    roleName: s.string().min(1).max(100).optional(),
    rolePrompt: s.string().min(1).max(8_000).optional(),
    readOnly: s.boolean().optional(),
    requestId: idSchema.optional(),
    memberInstanceId: idSchema.optional(),
    workspaceId: idSchema.optional(),
  }),
  membersAttach: s.object({
    instanceId: idSchema,
    leadThreadId: idSchema,
    memberThreadId: idSchema,
    /** Target instance where memberThreadId lives; omitted/local attaches locally. */
    memberInstanceId: idSchema.optional(),
    label: s.string().max(500).optional(),
    roleTemplateId: idSchema.optional(),
    roleName: s.string().min(1).max(100).optional(),
    rolePrompt: s.string().min(1).max(8_000).optional(),
    readOnly: s.boolean().optional(),
    memberInstanceId: idSchema.optional(),
  }),
  membersDetach: s.object({
    instanceId: idSchema,
    leadThreadId: idSchema,
    memberThreadId: idSchema,
    stopActiveTurn: s.boolean().optional(),
  }),
  membersDispatch: s.refine(s.object({
    instanceId: idSchema,
    leadThreadId: idSchema,
    memberThreadIds: s.array(idSchema).min(1).max(20),
    text: s.string().min(1).max(100_000),
    requestId: idSchema,
  }), (value) => value.text.trim().length > 0 && new Set(value.memberThreadIds).size === value.memberThreadIds.length, "dispatch requires non-blank text and unique member threads"),
  dispatchesList: s.object({
    instanceId: idSchema,
    leadThreadId: idSchema,
    limit: limitSchema.optional(),
  }),
  templatesList: s.object({ instanceId: idSchema }),
  templatesMutate: teamTemplatesMutateInput,
  templatesRemove: s.object({
    instanceId: idSchema,
    kind: s.enum("role", "preset"),
    id: idSchema,
  }),
};

const runtimeInput = {
  "models.get": s.object({
    instanceId: idSchema,
    executionInstanceId: idSchema.optional(),
    agent: idSchema,
    workspace: idSchema,
    refresh: s.boolean().optional(),
  }),
  "capabilities.get": s.object({
    instanceId: idSchema,
    executionInstanceId: idSchema.optional(),
    agent: idSchema,
    workspace: idSchema,
    botId: idSchema.optional(),
    refresh: s.boolean().optional(),
  }),
  "health.get": s.object({ instanceId: idSchema }),
};

const workspaceMutate = s.union(
  s.object({ instanceId: idSchema, executionInstanceId: idSchema.optional(), action: s.literal("create"), name: s.string().min(1).max(200), cwd: s.string().min(1).max(4_096) }),
  s.object({ instanceId: idSchema, executionInstanceId: idSchema.optional(), action: s.literal("remove"), workspaceId: idSchema }),
  s.object({ instanceId: idSchema, executionInstanceId: idSchema.optional(), action: s.literal("rename"), workspaceId: idSchema, name: s.string().min(1).max(200) }),
);
const participantMutate = s.union(
  s.object({ instanceId: idSchema, threadId: idSchema, action: s.literal("add"), botId: idSchema, role: s.enum("lead", "member", "observer").optional() }),
  s.refine(s.object({
    instanceId: idSchema,
    threadId: idSchema,
    action: s.literal("update"),
    participantId: idSchema,
    role: s.enum("lead", "member", "observer").optional(),
    enabled: s.boolean().optional(),
  }), (value) => value.role !== undefined || value.enabled !== undefined, "participant update is empty"),
);

export const CORE_RPCS = {
  "threads.list": defineRpc("threads.list", "threads", threadsInput.list, page(threadSchema)),
  "threads.get": defineRpc("threads.get", "threads", threadsInput.get, s.object({ thread: threadSchema })),
  "threads.create": defineRpc("threads.create", "threads", threadsInput.create, s.object({ thread: threadSchema })),
  "threads.update": defineRpc("threads.update", "threads", threadsInput.update, s.object({ thread: threadSchema })),
  "threads.archive": defineRpc("threads.archive", "threads", threadsInput.archive, s.object({ thread: threadSchema })),
  "threads.delete": defineRpc("threads.delete", "threads", threadsInput.delete, ok()),
  "threads.fork": defineRpc("threads.fork", "threads", threadsInput.fork, s.object({ thread: threadSchema })),
  "threads.switch.set": defineRpc("threads.switch.set", "threads", threadsInput["switch.set"], s.object({ thread: threadSchema })),
  "threads.switch.cancel": defineRpc("threads.switch.cancel", "threads", threadsInput["switch.cancel"], s.object({ thread: threadSchema })),
  "threads.timeline.get": defineRpc("threads.timeline.get", "threads", threadsInput["timeline.get"], s.object({
    events: s.array(threadEventSchema).max(200),
    nextSeq: seqSchema.optional(),
    hasMore: s.boolean(),
    clearEpoch: revisionSchema,
    revision: revisionSchema,
  })),

  "turns.send": defineRpc("turns.send", "turns", turnsInput.send, s.object({ turn: turnSchema, event: threadEventSchema })),
  "turns.cancel": defineRpc("turns.cancel", "turns", turnsInput.cancel, s.object({ turn: turnSchema })),
  "turns.compact": defineRpc("turns.compact", "turns", turnsInput.compact, s.object({
    compacted: s.literal(true),
    usage: s.object({
      contextTokens: s.number().int().min(0),
      contextWindow: s.number().int().min(1),
      percent: s.number().min(0).max(100).optional(),
    }).optional(),
  })),
  "turns.compact.status": defineRpc("turns.compact.status", "turns", turnsInput.compact, s.object({
    available: s.boolean(),
    reason: s.enum(
      "thread-unavailable",
      "remote-unavailable",
      "runtime-busy",
      "pending-switch",
      "ambiguous-target",
      "no-warm-session",
      "compact-unsupported",
    ).optional(),
  })),
  "turns.queue.list": defineRpc("turns.queue.list", "turns", turnsInput["queue.list"], s.object({ items: s.array(workItemSchema).max(200), paused: s.boolean().optional() })),
  "turns.queue.pause": defineRpc("turns.queue.pause", "turns", turnsInput["queue.pause"], s.object({ paused: s.boolean(), items: s.array(workItemSchema).max(200) })),
  "turns.queue.cancel": defineRpc("turns.queue.cancel", "turns", turnsInput["queue.cancel"], ok()),
  "turns.queue.move": defineRpc("turns.queue.move", "turns", turnsInput["queue.move"], s.object({ items: s.array(workItemSchema).max(200) })),
  "turns.queue.merge": defineRpc("turns.queue.merge", "turns", turnsInput["queue.merge"], s.object({
    keptQueueItemId: idSchema,
    keptTurnId: idSchema,
    text: s.string().max(2_100_000),
    revision: revisionSchema,
    items: s.array(workItemSchema).max(200),
  })),
  "turns.queue.edit": defineRpc("turns.queue.edit", "turns", turnsInput["queue.edit"], s.object({
    ok: s.literal(true),
    turnId: idSchema,
    queueItemId: idSchema,
    text: s.string().min(1).max(100_000),
    revision: revisionSchema,
    event: threadEventSchema.optional(),
  })),
  "turns.runs.list": defineRpc("turns.runs.list", "turns", turnsInput["runs.list"], page(turnSchema)),
  "turns.runs.get": defineRpc("turns.runs.get", "turns", turnsInput["runs.get"], s.object({
    turn: turnSchema,
    workItems: s.array(workItemSchema).max(200),
    attempts: s.array(attemptSchema).max(500),
  })),
  "turns.trace.get": defineRpc("turns.trace.get", "turns", turnsInput["trace.get"], s.object({
    events: s.array(threadEventSchema).max(200),
    nextSeq: seqSchema.optional(),
    hasMore: s.boolean(),
    recordingState: s.enum("recording", "complete", "interrupted", "unavailable"),
    completenessReason: s.string().max(200).optional(),
  })),

  "interactions.list": defineRpc("interactions.list", "interactions", s.object({
    instanceId: idSchema.optional(),
    limit: limitSchema.optional(),
  }), s.object({ interactions: s.array(interactionSchema).max(200) })),
  "interactions.respond": defineRpc("interactions.respond", "interactions", s.object({
    instanceId: idSchema,
    interactionId: idSchema,
    answer: s.union(s.string().max(4_000), s.record(s.json())),
    requestId: idSchema.optional(),
  }), s.object({ interaction: interactionSchema })),

  "runtime.models.get": defineRpc("runtime.models.get", "runtime", runtimeInput["models.get"], s.object({ models: s.array(modelSchema).max(500) })),
  "runtime.capabilities.get": defineRpc("runtime.capabilities.get", "runtime", runtimeInput["capabilities.get"], s.object({
    models: s.array(modelSchema).max(500),
    efforts: s.record(s.json()),
    commands: s.record(s.json()),
  })),
  "runtime.health.get": defineRpc("runtime.health.get", "runtime", runtimeInput["health.get"], s.object({ status: runtimeStatusSchema })),

  "remote.instances.list": defineRpc("remote.instances.list", "remote", s.object({ includeOffline: s.boolean().optional() }), s.object({
    instances: s.array(runtimeStatusSchema).max(500),
  })),
  "remote.agents.list": defineRpc("remote.agents.list", "remote", s.object({ executionInstanceId: idSchema }), s.object({
    agents: s.array(agentSchema).max(500),
  })),

  "workspaces.list": defineRpc("workspaces.list", "workspaces", s.object({
    instanceId: idSchema,
    executionInstanceId: idSchema.optional(),
  }), s.object({ workspaces: s.array(workspaceSchema).max(500) })),
  "workspaces.mutate": defineRpc("workspaces.mutate", "workspaces", workspaceMutate, s.object({ workspace: workspaceSchema })),

  "participants.list": defineRpc("participants.list", "participants", threadScope, s.object({ members: s.array(memberSchema).max(500) })),
  "participants.mutate": defineRpc("participants.mutate", "participants", participantMutate, s.object({ member: memberSchema })),
  "participants.remove": defineRpc("participants.remove", "participants", s.object({
    instanceId: idSchema,
    threadId: idSchema,
    participantId: idSchema,
  }), ok()),

  "policies.get": defineRpc("policies.get", "policies", threadScope, s.object({ policy: policySchema })),
  "policies.update": defineRpc("policies.update", "policies", s.refine(s.object({
    instanceId: idSchema,
    threadId: idSchema,
    routing: s.enum("lead", "automatic", "manual").optional(),
    collaboration: s.enum("none", "roundtable", "dispatch").optional(),
    memory: s.enum("on", "off").optional(),
    isolation: s.enum("shared", "dedicated", "worktree").optional(),
    expectedRevision: revisionSchema.optional(),
  }), (value) => value.routing !== undefined || value.collaboration !== undefined || value.memory !== undefined || value.isolation !== undefined, "policy update is empty"), s.object({
    policy: policySchema,
    revision: revisionSchema,
  })),

  "files.read": defineRpc("files.read", "files", s.object({
    instanceId: idSchema,
    executionInstanceId: idSchema.optional(),
    path: s.string().min(1).max(4_096),
  }), s.object({ path: s.string().max(4_096), content: s.string().max(2_000_000), revision: revisionSchema.optional() })),
  "files.write": defineRpc("files.write", "files", s.object({
    instanceId: idSchema,
    executionInstanceId: idSchema.optional(),
    path: s.string().min(1).max(4_096),
    content: s.string().max(1_000_000),
    expectedRevision: revisionSchema.optional(),
  }), s.object({ path: s.string().max(4_096), revision: revisionSchema })),
  "files.diff": defineRpc("files.diff", "files", s.object({
    instanceId: idSchema,
    executionInstanceId: idSchema.optional(),
    workspace: idSchema,
  }), s.object({ diff: s.json() })),

  "terminal.open": defineRpc("terminal.open", "terminal", s.object({
    instanceId: idSchema,
    threadId: idSchema.optional(),
    cols: s.number().int().min(2).max(500).optional(),
    rows: s.number().int().min(1).max(300).optional(),
    // Explicit private fallback: omitted/false keeps the normal multi-device
    // shared session behavior; true hides the PTY from shared list/attach.
    exclusive: s.boolean().optional(),
  }), s.object({ terminalId: idSchema, generation: idSchema, cols: s.number().int().min(2).max(500), rows: s.number().int().min(1).max(300) })),
  "terminal.input": defineRpc("terminal.input", "terminal", s.object({
    instanceId: idSchema,
    terminalId: idSchema,
    dataBase64: base64Schema,
  }), ok()),
  "terminal.resize": defineRpc("terminal.resize", "terminal", s.object({
    instanceId: idSchema,
    terminalId: idSchema,
    cols: s.number().int().min(2).max(500),
    rows: s.number().int().min(1).max(300),
  }), ok()),
  "terminal.close": defineRpc("terminal.close", "terminal", s.object({ instanceId: idSchema, terminalId: idSchema }), ok()),

  "desktop.open": defineRpc("desktop.open", "desktop", s.object({ instanceId: idSchema }), s.object({
    streamId: idSchema,
    wsPath: s.string().min(1).max(500),
    expiresAt: s.number().int().min(0),
    security: s.enum("none", "password", "token"),
  })),
  "desktop.close": defineRpc("desktop.close", "desktop", s.object({ instanceId: idSchema, streamId: idSchema }), ok()),

  "team.members.list": defineRpc("team.members.list", "team", teamInputs.membersList, s.object({
    members: s.array(teamMemberSchema).max(200),
    dispatches: s.array(teamDispatchSchema).max(200),
  })),
  "team.members.create": defineRpc("team.members.create", "team", teamInputs.membersCreate, s.object({
    member: teamMemberSchema,
    thread: threadSchema,
  })),
  "team.members.attach": defineRpc("team.members.attach", "team", teamInputs.membersAttach, s.object({
    member: teamMemberSchema,
    alreadyMember: s.boolean(),
  })),
  "team.members.detach": defineRpc("team.members.detach", "team", teamInputs.membersDetach, s.object({
    detached: s.boolean(),
    stoppedTurnId: idSchema.optional(),
  })),
  "team.members.dispatch": defineRpc("team.members.dispatch", "team", teamInputs.membersDispatch, s.object({
    dispatches: s.array(teamDispatchSchema).max(200),
  })),
  "team.dispatches.list": defineRpc("team.dispatches.list", "team", teamInputs.dispatchesList, s.object({
    dispatches: s.array(teamDispatchSchema).max(200),
  })),
  "team.templates.list": defineRpc("team.templates.list", "team", teamInputs.templatesList, s.object({
    roles: s.array(teamRoleTemplateSchema).max(205),
    presets: s.array(teamPresetSchema).max(200),
  })),
  "team.templates.mutate": defineRpc("team.templates.mutate", "team", teamInputs.templatesMutate, s.object({
    role: teamRoleTemplateSchema.optional(),
    preset: teamPresetSchema.optional(),
  })),
  "team.templates.remove": defineRpc("team.templates.remove", "team", teamInputs.templatesRemove, s.object({
    removed: s.boolean(),
  })),

  "plugins.list": defineRpc("plugins.list", "plugins", s.object({}), s.object({ plugins: s.array(pluginManifestSchema).max(500) })),
  "plugins.set": defineRpc("plugins.set", "plugins", s.object({
    pluginId: pluginIdSchema,
    enabled: s.boolean(),
    config: s.json().optional(),
  }), s.object({ plugin: pluginManifestSchema })),

  "settings.get": defineRpc("settings.get", "settings", s.object({
    scope: s.enum("user", "instance"),
    instanceId: idSchema.optional(),
    key: s.string().max(200).optional(),
  }).refine((value) => value.scope !== "instance" || value.instanceId !== undefined, "instance scope requires instanceId"), s.object({ value: s.json() })),
  "settings.update": defineRpc("settings.update", "settings", s.object({
    scope: s.enum("user", "instance"),
    instanceId: idSchema.optional(),
    key: s.string().min(1).max(200),
    value: s.json(),
    expectedRevision: revisionSchema.optional(),
  }).refine((value) => value.scope !== "instance" || value.instanceId !== undefined, "instance scope requires instanceId"), s.object({ revision: revisionSchema })),
} as const;

export type CoreRpcName = keyof typeof CORE_RPCS;
export type CoreRpcMap = { [K in CoreRpcName]: (typeof CORE_RPCS)[K] };
export const CORE_RPC_NAMES = Object.keys(CORE_RPCS) as CoreRpcName[];
export type CoreRpcInput<K extends CoreRpcName> = Infer<(typeof CORE_RPCS)[K]["input"]>;
export type CoreRpcOutput<K extends CoreRpcName> = Infer<(typeof CORE_RPCS)[K]["output"]>;
export type { ThreadKind };
