import { realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";

import { RpcError } from "@ganglion/xacpx-relay-protocol";

const MAX_TURN_ATTACHMENT_BYTES = 16 * 1024 * 1024;

export interface TurnAttachmentPath {
  filePath?: string;
  filename?: string;
  mimeType: string;
  kind: string;
  size?: number;
}

export interface TurnAttachmentScope {
  attachments: readonly TurnAttachmentPath[];
  threadId: string;
  workspaceCwd: string;
  managedRoot?: string;
}

function inside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

async function realOrUndefined(path: string): Promise<string | undefined> {
  try {
    return await realpath(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/**
 * The runtime may only read attachment bytes from this plugin's own thread
 * directory or from the thread's registered workspace. The kind/MIME pair is
 * also checked here because ACP can consume only image/audio blocks.
 */
export async function validateTurnAttachmentPaths(scope: TurnAttachmentScope): Promise<void> {
  if (scope.attachments.length === 0) return;
  const managedRoot = scope.managedRoot ? await realOrUndefined(scope.managedRoot) : undefined;
  const workspaceRoot = await realOrUndefined(scope.workspaceCwd);
  if (!workspaceRoot) throw new RpcError("invalid-attachment", "thread workspace is not readable");
  const threadRoot = managedRoot ? await realOrUndefined(join(managedRoot, "threads", scope.threadId)) : undefined;

  for (const attachment of scope.attachments) {
    if (!attachment.filePath) throw new RpcError("invalid-attachment", "attachment has no readable filePath");
    if (attachment.kind !== "image" && attachment.kind !== "audio") {
      throw new RpcError("unsupported-attachment", "runtime attachments support only image and audio files");
    }
    if ((attachment.kind === "image" && !attachment.mimeType.startsWith("image/"))
      || (attachment.kind === "audio" && !attachment.mimeType.startsWith("audio/"))) {
      throw new RpcError("invalid-attachment", "attachment kind does not match its mimeType");
    }
    const info = await stat(attachment.filePath).catch(() => undefined);
    if (!info?.isFile()) throw new RpcError("invalid-attachment", "attachment is not a readable file");
    if (info.size > MAX_TURN_ATTACHMENT_BYTES) throw new RpcError("attachment-too-large", "attachment exceeds 16 MiB");
    const file = await realOrUndefined(attachment.filePath);
    if (!file) throw new RpcError("invalid-attachment", "attachment is not a readable file");

    if (managedRoot && inside(managedRoot, file)) {
      if (!threadRoot || !inside(threadRoot, file)) {
        throw new RpcError("attachment-cross-thread", "attachment belongs to another thread");
      }
      continue;
    }
    if (!inside(workspaceRoot, file)) {
      throw new RpcError("attachment-outside-workspace", "attachment path is outside the thread workspace");
    }
  }
}
