import type { Thread, ThreadEvent } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, ThreadScope } from "../thread/store";
import { threadSettings } from "../lib/bot-avatar-state";
import { recordOf, timelinePart } from "../lib/turn-parts";
import { displayInstanceName } from "../thread/instance-name";

export interface GlanceEnvironment {
  machineName: string;
  engine: string;
  model: string;
  effort: string;
  workspace: string;
  workspacePath: string;
  dedicated: boolean;
}

export interface GlanceOutput {
  key: string;
  kind: "file" | "link";
  label: string;
  detail?: string;
  url?: string;
}

const FILE_KEYS = new Set([
  "path",
  "file_path",
  "filePath",
  "filename",
  "notebook_path",
  "target_file",
  "files",
  "paths",
  "changed_files",
]);
const PATH_PATTERN = /(?:\*\*\* (?:Update|Add|Delete) File:|\|\s*(?:Add|Update|Delete) File:)\s*([^\r\n]+)/g;

function pathStrings(value: unknown, depth = 0, sink: string[] = []): string[] {
  if (depth >= 4) return sink;
  if (Array.isArray(value)) {
    for (const item of value) pathStrings(item, depth + 1, sink);
    return sink;
  }
  const record = recordOf(value);
  if (!record) return sink;
  for (const key of FILE_KEYS) {
    const path = record[key];
    if (typeof path === "string" && path.trim()) sink.push(path.trim());
    else if (Array.isArray(path)) {
      for (const item of path) if (typeof item === "string" && item.trim()) sink.push(item.trim());
    }
  }
  for (const [key, item] of Object.entries(record)) {
    if (!FILE_KEYS.has(key)) pathStrings(item, depth + 1, sink);
  }
  return sink;
}

function textStrings(value: unknown, depth = 0, sink: string[] = []): string[] {
  if (typeof value === "string") {
    sink.push(value);
    return sink;
  }
  if (depth >= 4) return sink;
  if (Array.isArray(value)) {
    for (const item of value) textStrings(item, depth + 1, sink);
    return sink;
  }
  const record = recordOf(value);
  if (record) for (const item of Object.values(record)) textStrings(item, depth + 1, sink);
  return sink;
}

function basename(value: string): string {
  const parts = value.split(/[\\/]/);
  return parts[parts.length - 1] || value;
}

function prLabel(url: string): string {
  const github = url.match(/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/i);
  if (github) return `PR #${github[3]} · ${github[2]}`;
  const gitlab = url.match(/gitlab\.[^/]+\/([^/]+)\/([^/]+)\/-\/merge_requests\/(\d+)/i);
  if (gitlab) return `MR !${gitlab[3]} · ${gitlab[2]}`;
  return url;
}

function successfulTool(status: unknown): boolean {
  return status === "success" || status === "completed" || status === "done";
}

/** Read-only projection of the latest successful tool events. */
export function glanceOutputs(events: readonly ThreadEvent[]): GlanceOutput[] {
  const seen = new Set<string>();
  const result: GlanceOutput[] = [];
  for (let index = events.length - 1; index >= 0 && result.length < 30; index -= 1) {
    const { part, streamType } = timelinePart(events[index]!);
    if (streamType !== "prompt.tool_event") continue;
    const tool = recordOf(part.event ?? part);
    if (!tool || !successfulTool(tool.status)) continue;
    const values = [tool.rawInput, tool.rawOutput, tool.input, tool.output, tool.content, tool.summary];
    const files = new Set<string>();
    for (const text of pathStrings(values)) {
      if (text.trim().match(/^[A-Za-z]:\\/) || text.trim().startsWith("/")) files.add(text.trim());
    }
    for (const text of textStrings(values)) {
      for (const match of text.matchAll(PATH_PATTERN)) {
        if (match[1]?.trim()) files.add(match[1].trim());
      }
    }
    for (const path of files) {
      const key = `file:${path}`;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({ key, kind: "file", label: basename(path), detail: path });
      if (result.length >= 30) break;
    }
    const links = new Set<string>();
    for (const text of textStrings(values)) {
      for (const match of text.matchAll(/https?:\/\/[^\s"'<>]+/g)) {
        const url = match[0].replace(/[),.;]+$/, "");
        if (/\/pull\/\d+|\/merge_requests\/\d+/.test(url)) links.add(url);
      }
    }
    for (const url of links) {
      const key = `link:${url}`;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({ key, kind: "link", label: prLabel(url), detail: url, url });
      if (result.length >= 30) break;
    }
  }
  return result;
}

export function glanceEnvironment(thread: Thread, events: readonly ThreadEvent[], store: ThreadEngine, scope: ThreadScope): GlanceEnvironment {
  const settings = threadSettings(thread, events);
  const targetMachine = thread.switchTarget?.executionInstanceId ?? thread.executionInstanceId ?? scope.instanceId;
  const owner = thread.switchTarget?.agent ?? thread.executionDriver ?? "";
  const modelId = thread.switchTarget?.model ?? "";
  const model = modelId ? store.modelsFor(scope).find((entry) => entry.modelId === modelId)?.name?.trim() || modelId : "";
  const workspaceId = thread.workspaceId ?? "";
  const registered = store.workspacesFor(scope).find((entry) => entry.id === workspaceId);
  const botWorkspace = recordOf(settings.botWorkspace);
  const nestedWorkspace = recordOf(settings.workspace);
  const dedicated = botWorkspace?.managed === true
    || settings.dedicatedWorkspace === true
    || nestedWorkspace?.managed === true;
  const workspaceName = dedicated
    ? typeof botWorkspace?.name === "string" && botWorkspace.name
      ? botWorkspace.name
      : typeof botWorkspace?.path === "string" && botWorkspace.path
        ? basename(botWorkspace.path)
        : registered?.name ?? workspaceId
    : registered?.name ?? workspaceId;
  const workspacePath = typeof botWorkspace?.path === "string" && botWorkspace.path
    ? botWorkspace.path
    : registered?.cwd ?? "";
  return {
    machineName: displayInstanceName(store, targetMachine),
    engine: owner,
    model,
    effort: thread.switchTarget?.effort ?? "",
    workspace: workspaceName,
    workspacePath,
    dedicated,
  };
}
