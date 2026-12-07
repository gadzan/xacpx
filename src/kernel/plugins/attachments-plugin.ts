import { randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import { RpcError, defineRpc, s } from "@ganglion/xacpx-relay-protocol";

import type { Context } from "../context.js";
import { assertLocalInstance, type KernelPlugin } from "./shared.js";

export const MAX_ATTACHMENT_BYTES = 16 * 1024 * 1024;
const MAX_ATTACHMENT_BASE64 = 4 * Math.ceil(MAX_ATTACHMENT_BYTES / 3);
const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/;
const MIME_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i;

type AttachmentKind = "image" | "file" | "audio" | "video";

interface StoredAttachment {
  id: string;
  threadId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  kind: AttachmentKind;
  createdAt: string;
}

export interface AttachmentsPluginOptions {
  instanceId?: string;
  /** Isolated root, normally `<coreHome>/attachments`. */
  rootDir: string;
  maxBytes?: number;
}

const uploadRpc = defineRpc(
  "plugin.attachments.upload",
  "attachments",
  s.object({
    instanceId: s.string().min(1).max(200),
    threadId: s.string().min(1).max(200),
    filename: s.string().min(1).max(500),
    mimeType: s.string().min(1).max(200),
    contentBase64: s.string().min(1).max(MAX_ATTACHMENT_BASE64),
  }),
  s.object({
    id: s.string().min(1).max(200),
    filePath: s.string().min(1).max(4_096),
    filename: s.string().min(1).max(500),
    mimeType: s.string().min(1).max(200),
    sizeBytes: s.number().int().min(0).max(MAX_ATTACHMENT_BYTES),
    size: s.number().int().min(0).max(MAX_ATTACHMENT_BYTES),
    kind: s.enum("image", "file", "audio", "video"),
    createdAt: s.string().min(1).max(64),
  }),
);

const readRpc = defineRpc(
  "plugin.attachments.read",
  "attachments",
  s.object({
    instanceId: s.string().min(1).max(200),
    threadId: s.string().min(1).max(200),
    attachmentId: s.string().min(1).max(200),
  }),
  s.object({
    id: s.string().min(1).max(200),
    filename: s.string().min(1).max(500),
    mimeType: s.string().min(1).max(200),
    sizeBytes: s.number().int().min(0).max(MAX_ATTACHMENT_BYTES),
    size: s.number().int().min(0).max(MAX_ATTACHMENT_BYTES),
    kind: s.enum("image", "file", "audio", "video"),
    contentBase64: s.string().min(1).max(MAX_ATTACHMENT_BASE64),
  }),
);

function sanitizeFilename(value: string): string {
  const base = path.basename(value.replace(/\\/g, "/")).normalize("NFC");
  const safe = base
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, "-")
    .replace(/^[. ]+$/g, "")
    .trim()
    .replace(/[. ]+$/g, "")
    .slice(0, 200);
  if (!safe) return "attachment";
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(safe) ? `_${safe}` : safe;
}

function normalizeMimeType(value: string): string {
  const mimeType = value.split(";", 1)[0]!.trim().toLowerCase();
  if (mimeType.length > 200 || !MIME_TYPE.test(mimeType)) {
    throw new RpcError("invalid-attachment", "attachment mimeType is not a valid media type");
  }
  return mimeType;
}

function attachmentKind(mimeType: string): AttachmentKind {
  if (mimeType.startsWith("image/")) return "image";
  if (mimeType.startsWith("audio/")) return "audio";
  if (mimeType.startsWith("video/")) return "video";
  return "file";
}

function decodeBase64(value: string, maxBytes: number): Buffer {
  if (value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) {
    throw new RpcError("invalid-attachment", "attachment contentBase64 is not canonical base64");
  }
  const buffer = Buffer.from(value, "base64");
  if (buffer.toString("base64") !== value) {
    throw new RpcError("invalid-attachment", "attachment contentBase64 is not canonical base64");
  }
  if (buffer.byteLength > maxBytes) throw new RpcError("attachment-too-large", `attachment exceeds ${maxBytes} bytes`);
  return buffer;
}

function inside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === "" || (!rel.startsWith(`..${path.sep}`) && rel !== ".." && !path.isAbsolute(rel));
}

function requireSegment(value: string, label: string): string {
  if (!SAFE_SEGMENT.test(value)) throw new RpcError("invalid-attachment", `${label} is not a safe path segment`);
  return value;
}

export const attachmentsPlugin: KernelPlugin<AttachmentsPluginOptions> = (ctx, options) => {
  const rootDir = path.resolve(options.rootDir);
  const maxBytes = Math.min(options.maxBytes ?? MAX_ATTACHMENT_BYTES, MAX_ATTACHMENT_BYTES);

  const requireThread = async (instanceId: string, threadId: string): Promise<void> => {
    assertLocalInstance(instanceId, options.instanceId);
    requireSegment(threadId, "threadId");
    await ctx.rpc.dispatch("threads.get", { instanceId, threadId });
  };

  const threadDir = (threadId: string): string => path.join(rootDir, requireSegment(threadId, "threadId"));
  const metadataPath = (threadId: string, attachmentId: string): string =>
    path.join(threadDir(threadId), `${requireSegment(attachmentId, "attachmentId")}.json`);

  ctx.rpc.register(uploadRpc, async (input) => {
    await requireThread(input.instanceId, input.threadId);
    const mimeType = normalizeMimeType(input.mimeType);
    const buffer = decodeBase64(input.contentBase64, maxBytes);
    const id = `att_${randomUUID()}`;
    const filename = sanitizeFilename(input.filename);
    const dir = threadDir(input.threadId);
    await mkdir(rootDir, { recursive: true, mode: 0o700 });
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const root = await realpath(rootDir);
    const resolvedDir = await realpath(dir);
    if (!inside(root, resolvedDir)) throw new RpcError("invalid-attachment", "attachment directory escapes the attachment root");
    const filePath = path.join(resolvedDir, `${id}-${filename}`);
    if (!inside(resolvedDir, filePath)) throw new RpcError("invalid-attachment", "attachment path escapes its thread directory");
    const metadata: StoredAttachment = {
      id,
      threadId: input.threadId,
      filename,
      mimeType,
      sizeBytes: buffer.byteLength,
      kind: attachmentKind(mimeType),
      createdAt: new Date().toISOString(),
    };
    await writeFile(filePath, buffer, { mode: 0o600 });
    try {
      await writeFile(metadataPath(input.threadId, id), JSON.stringify(metadata), { mode: 0o600 });
    } catch (error) {
      await rm(filePath, { force: true }).catch(() => {});
      throw error;
    }
    return {
      id: metadata.id,
      filePath,
      filename: metadata.filename,
      mimeType: metadata.mimeType,
      sizeBytes: metadata.sizeBytes,
      size: metadata.sizeBytes,
      kind: metadata.kind,
      createdAt: metadata.createdAt,
    };
  });

  ctx.rpc.register(readRpc, async (input) => {
    await requireThread(input.instanceId, input.threadId);
    const attachmentId = requireSegment(input.attachmentId, "attachmentId");
    let parsed: StoredAttachment;
    try {
      parsed = JSON.parse(await readFile(metadataPath(input.threadId, attachmentId), "utf8")) as StoredAttachment;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new RpcError("not-found", `attachment not found: ${attachmentId}`);
      throw new RpcError("invalid-attachment", "attachment metadata is unreadable");
    }
    if (parsed.id !== attachmentId || parsed.threadId !== input.threadId) {
      throw new RpcError("not-found", `attachment not found: ${attachmentId}`);
    }
    const dir = threadDir(input.threadId);
    const root = await realpath(rootDir);
    const resolvedDir = await realpath(dir);
    const candidate = path.join(resolvedDir, `${attachmentId}-${sanitizeFilename(parsed.filename)}`);
    let filePath: string;
    try {
      filePath = await realpath(candidate);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new RpcError("not-found", `attachment not found: ${attachmentId}`);
      throw error;
    }
    if (!inside(root, filePath) || !inside(resolvedDir, filePath)) {
      throw new RpcError("invalid-attachment", "attachment path escapes the attachment root");
    }
    const info = await stat(filePath);
    if (!info.isFile() || info.size > maxBytes) {
      throw new RpcError("attachment-too-large", `attachment exceeds ${maxBytes} bytes`);
    }
    const content = await readFile(filePath);
    return {
      id: parsed.id,
      filename: sanitizeFilename(parsed.filename),
      mimeType: normalizeMimeType(parsed.mimeType),
      sizeBytes: content.byteLength,
      size: content.byteLength,
      kind: attachmentKind(parsed.mimeType),
      contentBase64: content.toString("base64"),
    };
  });
};

attachmentsPlugin.inject = ["rpc"];
