export interface FlowBoardRole {
  key: string;
  title: string;
  responsibility?: string;
}

/** Per-task action state forwarded from the Team panel into the board. */
export interface FlowBoardTaskActionState {
  busy?: Record<string, "cancel" | "retry" | "">;
  errors?: Record<string, string>;
}

export interface FlowBoardTask {
  id: string;
  title: string;
  roleId: string;
  dependsOn: string[];
  status?: string;
  resultSummary?: string;
  error?: string;
}

export interface TeamFlowSummary {
  flowId: string;
  name: string;
  description: string;
  roleCount: number;
  taskCount: number;
  version: number;
  updatedAt: string;
  lastRunAt: string | null;
  lastRunStatus: string | null;
}

export interface TeamFlowDetail {
  flowId: string;
  instanceId?: string;
  name: string;
  description: string;
  executionWorkspaceId: string | null;
  roles: FlowBoardRole[];
  tasks: Array<{ id: string; title: string; roleId: string; dependsOn: string[] }>;
  version: number;
  createdAt: string;
  updatedAt: string;
  lastGoalId: string | null;
  lastBatchSeq: number | null;
}

export type FlowNodeTone = "planned" | "running" | "succeeded" | "failed" | "blocked";

export interface FlowNodeLayout extends FlowBoardTask {
  layer: number;
  x: number;
  y: number;
  width: number;
  height: number;
  roleTitle: string;
  roleResponsibility?: string;
}

export interface FlowEdgeLayout {
  from: string;
  to: string;
  d: string;
  tone: FlowNodeTone;
}

export interface FlowBoardLayout {
  nodes: FlowNodeLayout[];
  edges: FlowEdgeLayout[];
  width: number;
  height: number;
  layerCount: number;
}

export const FLOW_NODE_WIDTH = 176;
export const FLOW_NODE_HEIGHT = 92;
export const FLOW_LAYER_GAP = 48;
export const FLOW_ROW_GAP = 18;
export const FLOW_BOARD_PADDING = 18;
export const FLOW_COMPACT_NODE_WIDTH = 150;
export const FLOW_COMPACT_NODE_HEIGHT = 78;
export const FLOW_COMPACT_GAP = 12;

export interface FlowLayoutOptions {
  /** Compact cards for the narrow right-sidebar slot and the mobile drawer. */
  compact?: boolean;
  /**
   * Narrow layouts stack dependency layers top-down and wrap each layer inside
   * this width, so a long chain needs zero horizontal scrolling. Ignored by the
   * roomy left-to-right layout.
   */
  maxWidth?: number;
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function text(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length ? trimmed : undefined;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string" && entry.length > 0)
    : [];
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function nullableString(value: unknown): string | null {
  return typeof value === "string" && value.length ? value : null;
}

function normalizeRole(raw: unknown): FlowBoardRole | null {
  const record = recordOf(raw);
  const key = text(record.key) ?? text(record.id);
  if (!key) return null;
  return {
    key,
    title: text(record.title) ?? key,
    ...(text(record.responsibility) ? { responsibility: text(record.responsibility) } : {}),
  };
}

function normalizeFlowTask(raw: unknown): { id: string; title: string; roleId: string; dependsOn: string[] } | null {
  const record = recordOf(raw);
  const id = text(record.id);
  if (!id) return null;
  return {
    id,
    title: text(record.title) ?? id,
    roleId: text(record.roleId ?? record.role) ?? "",
    dependsOn: stringList(record.dependsOn ?? record.depends_on),
  };
}

export function normalizeFlowSummary(raw: unknown): TeamFlowSummary | null {
  const record = recordOf(raw);
  const flowId = text(record.flowId ?? record.id);
  if (!flowId) return null;
  return {
    flowId,
    name: text(record.name) ?? flowId,
    description: typeof record.description === "string" ? record.description : "",
    roleCount: Math.max(0, numberOr(record.roleCount, 0)),
    taskCount: Math.max(0, numberOr(record.taskCount, 0)),
    version: Math.max(1, numberOr(record.version, 1)),
    updatedAt: text(record.updatedAt) ?? "",
    lastRunAt: nullableString(record.lastRunAt),
    lastRunStatus: text(record.lastRunStatus) ?? null,
  };
}

export function normalizeFlowList(raw: unknown): TeamFlowSummary[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    const summary = normalizeFlowSummary(entry);
    return summary ? [summary] : [];
  });
}

export function normalizeFlowDetail(raw: unknown): TeamFlowDetail | null {
  const record = recordOf(raw);
  const flowId = text(record.flowId ?? record.id);
  if (!flowId) return null;
  const roles = Array.isArray(record.roles)
    ? record.roles.flatMap((entry) => {
      const role = normalizeRole(entry);
      return role ? [role] : [];
    })
    : [];
  const tasks = Array.isArray(record.tasks)
    ? record.tasks.flatMap((entry) => {
      const task = normalizeFlowTask(entry);
      return task ? [task] : [];
    })
    : [];
  return {
    flowId,
    ...(text(record.instanceId) ? { instanceId: text(record.instanceId) } : {}),
    name: text(record.name) ?? flowId,
    description: typeof record.description === "string" ? record.description : "",
    executionWorkspaceId: nullableString(record.executionWorkspaceId),
    roles,
    tasks,
    version: Math.max(1, numberOr(record.version, 1)),
    createdAt: text(record.createdAt) ?? "",
    updatedAt: text(record.updatedAt) ?? "",
    lastGoalId: nullableString(record.lastGoalId),
    lastBatchSeq: typeof record.lastBatchSeq === "number" && Number.isFinite(record.lastBatchSeq)
      ? record.lastBatchSeq
      : null,
  };
}

export function flowStatusTone(status: string | undefined): FlowNodeTone {
  const key = (status ?? "planned").trim().toLowerCase();
  if (key === "running" || key === "dispatching" || key === "dispatched") return "running";
  if (key === "succeeded" || key === "completed") return "succeeded";
  if (key === "failed" || key === "cancelled") return "failed";
  if (key === "blocked") return "blocked";
  return "planned";
}

/**
 * Deterministic layered DAG layout on the longest-path layer index.
 *
 * Depends on the longest-path layer index. The default board flows layers left
 * to right. A compact board given a `maxWidth` instead stacks layers top-down
 * and indents each layer, so a deep chain stays readable in a 320 px column with
 * zero horizontal scrolling.
 */
export function layoutTeamFlow(
  inputTasks: readonly FlowBoardTask[],
  inputRoles: readonly FlowBoardRole[],
  options: FlowLayoutOptions = {},
): FlowBoardLayout {
  const stacked = options.compact === true && typeof options.maxWidth === "number";
  const pad = stacked ? 12 : FLOW_BOARD_PADDING;
  const layerGap = stacked ? 26 : FLOW_LAYER_GAP;
  const rowGap = stacked ? 10 : FLOW_ROW_GAP;
  const nodeH = stacked ? FLOW_COMPACT_NODE_HEIGHT : FLOW_NODE_HEIGHT;
  const tasks: FlowBoardTask[] = [];
  const byId = new Map<string, FlowBoardTask>();
  for (const raw of inputTasks) {
    const id = text(raw.id);
    if (!id || byId.has(id)) continue;
    const task: FlowBoardTask = {
      id,
      title: text(raw.title) ?? id,
      roleId: text(raw.roleId) ?? "",
      dependsOn: raw.dependsOn.filter((dep) => dep && dep !== id),
      ...(raw.status ? { status: raw.status } : {}),
      ...(raw.resultSummary ? { resultSummary: raw.resultSummary } : {}),
      ...(raw.error ? { error: raw.error } : {}),
    };
    byId.set(id, task);
    tasks.push(task);
  }
  const layers = new Map<string, number>(tasks.map((task) => [task.id, 0] as const));
  const maxPasses = Math.max(1, tasks.length);
  for (let pass = 0; pass < maxPasses; pass += 1) {
    let changed = false;
    for (const task of tasks) {
      let wanted = layers.get(task.id) ?? 0;
      for (const dep of task.dependsOn) {
        if (!byId.has(dep)) continue;
        const depLayer = layers.get(dep) ?? 0;
        if (depLayer + 1 > wanted) wanted = depLayer + 1;
      }
      if (wanted !== (layers.get(task.id) ?? 0)) {
        layers.set(task.id, wanted);
        changed = true;
      }
    }
    if (!changed) break;
  }

  const roleByKey = new Map(inputRoles.map((role) => [role.key, role] as const));
  const groups = new Map<number, FlowBoardTask[]>();
  for (const task of tasks) {
    const layer = layers.get(task.id) ?? 0;
    const list = groups.get(layer) ?? [];
    list.push(task);
    groups.set(layer, list);
  }
  const sortedLayers = [...groups.keys()].sort((left, right) => left - right);
  const layerCount = sortedLayers.length ? sortedLayers[sortedLayers.length - 1]! + 1 : 0;
  const maxRows = Math.max(0, ...sortedLayers.map((layer) => groups.get(layer)?.length ?? 0));
  const available = (options.maxWidth ?? 360) - pad * 2;
  const stackedIndent = stacked
    ? Math.min(16, Math.floor((available * 0.4) / Math.max(1, layerCount - 1)))
    : 0;
  const nodeW = stacked
    ? Math.max(140, available - stackedIndent * Math.max(0, layerCount - 1))
    : FLOW_NODE_WIDTH;
  const width = stacked
    ? pad * 2 + nodeW + stackedIndent * Math.max(0, layerCount - 1)
    : layerCount > 0
      ? pad * 2 + layerCount * nodeW + (layerCount - 1) * layerGap
      : pad * 2;
  const height = maxRows > 0
    ? pad * 2 + maxRows * nodeH + (maxRows - 1) * rowGap + (stacked ? (layerCount - 1) * layerGap : 0)
    : pad * 2;
  const nodes: FlowNodeLayout[] = [];
  let bandTop = pad;
  for (const layer of sortedLayers) {
    const entries = groups.get(layer) ?? [];
    for (let row = 0; row < entries.length; row += 1) {
      const task = entries[row]!;
      const role = roleByKey.get(task.roleId);
      nodes.push({
        ...task,
        status: task.status ?? "planned",
        layer,
        x: stacked ? pad + layer * stackedIndent : pad + layer * (nodeW + layerGap),
        y: stacked
          ? bandTop + row * (nodeH + rowGap)
          : pad + row * (nodeH + rowGap),
        width: nodeW,
        height: nodeH,
        roleTitle: role?.title ?? task.roleId,
        ...(role?.responsibility ? { roleResponsibility: role.responsibility } : {}),
      });
    }
    if (stacked) bandTop += entries.length * (nodeH + rowGap) + layerGap;
  }
  const nodeById = new Map(nodes.map((node) => [node.id, node] as const));
  const boardHeight = stacked ? Math.max(pad * 2, bandTop - layerGap + pad) : height;
  const edges: FlowEdgeLayout[] = [];
  const seenEdges = new Set<string>();
  for (const task of tasks) {
    const target = nodeById.get(task.id);
    if (!target) continue;
    for (const dep of task.dependsOn) {
      const source = nodeById.get(dep);
      if (!source) continue;
      const key = `${source.id}->${target.id}`;
      if (seenEdges.has(key)) continue;
      seenEdges.add(key);
      const sx = stacked ? source.x + source.width / 2 : source.x + source.width;
      const sy = stacked ? source.y + source.height : source.y + source.height / 2;
      const tx = stacked ? target.x + target.width / 2 : target.x;
      const ty = stacked ? target.y : target.y + target.height / 2;
      const bend = stacked ? Math.max(14, (ty - sy) * 0.55) : Math.max(22, Math.abs(tx - sx) * 0.5);
      const d = stacked
        ? `M ${sx} ${sy} C ${sx} ${sy + bend}, ${tx} ${ty - bend}, ${tx} ${ty}`
        : `M ${sx} ${sy} C ${sx + bend} ${sy}, ${tx - bend} ${ty}, ${tx} ${ty}`;
      edges.push({ from: source.id, to: target.id, d, tone: flowStatusTone(target.status) });
    }
  }
  return { nodes, edges, width, height: boardHeight, layerCount };
}
