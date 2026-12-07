import { randomUUID } from "node:crypto";
import { rename } from "node:fs/promises";
import path from "node:path";

import { RpcError, defineRpc, s } from "@ganglion/xacpx-relay-protocol";

import type { Context } from "../context.js";
import type { AttachmentExtensionInput, KernelExtensionRegistry } from "../extensions.js";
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
  file: string;
}

export interface AttachmentsPluginOptions {
  instanceId?: string;
  getInstanceId?: () => string;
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
    variant: s.string().min(1).max(100).optional(),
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

function truncateUtf8(value: string, maxBytes: number): string {
  let bytes = 0;
  let result = "";
  for (const character of value) {
    const size = Buffer.byteLength(character, "utf8");
    if (bytes + size > maxBytes) break;
    bytes += size;
    result += character;
  }
  return result;
}

function truncateFilename(value: string, maxBytes: number): string {
  const dot = value.lastIndexOf(".");
  const suffix = dot > 0 && value.length - dot <= 16 ? value.slice(dot) : "";
  const suffixBytes = Buffer.byteLength(suffix, "utf8");
  const base = truncateUtf8(suffix ? value.slice(0, dot) : value, Math.max(0, maxBytes - suffixBytes));
  return `${base}${suffix}`;
}

function sanitizeFilename(value: string): string {
  const base = path.basename(value.replace(/\\/g, "/")).normalize("NFC");
  const safe = base
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, "-")
    .replace(/^[. ]+$/g, "")
    .trim()
    .replace(/[. ]+$/g, "");
  const truncated = truncateFilename(safe, 190);
  if (!truncated) return "attachment";
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(truncated) ? `_${truncated}` : truncated;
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

function requireSegment(value: string, label: string): string {
  if (!SAFE_SEGMENT.test(value)) throw new RpcError("invalid-attachment", `${label} is not a safe path segment`);
  return value;
}

export const attachmentsPlugin: KernelPlugin<AttachmentsPluginOptions> = (ctx, options) => {
  const storage = ctx.storage;
  if (!storage) throw new Error("attachments plugin requires plugin storage");
  const maxBytes = Math.min(options.maxBytes ?? MAX_ATTACHMENT_BYTES, MAX_ATTACHMENT_BYTES);
  const localInstance = () => options.getInstanceId?.() ?? options.instanceId;
  const extensions = ctx.get("kernelExtensions", false) as KernelExtensionRegistry | undefined;

  const requireThread = async (instanceId: string, threadId: string): Promise<void> => {
    assertLocalInstance(instanceId, localInstance());
    requireSegment(threadId, "threadId");
    await ctx.rpc.dispatch("threads.get", { instanceId, threadId });
  };

  const threadRoot = (threadId: string): string => `threads/${requireSegment(threadId, "threadId")}`;
  const metadataPath = (threadId: string, attachmentId: string): string =>
    `${threadRoot(threadId)}/${requireSegment(attachmentId, "attachmentId")}.json`;

  const validate = async (input: AttachmentExtensionInput): Promise<void> => {
    await extensions?.validateAttachment(input);
  };

  const preview = async (input: AttachmentExtensionInput, content: Uint8Array): Promise<{ mimeType: string; content: Uint8Array }> => {
    const result = await extensions?.previewAttachment({ ...input, content });
    return result ?? { mimeType: input.mimeType, content };
  };

  ctx.rpc.register(uploadRpc, async (input) => {
    await requireThread(input.instanceId, input.threadId);
    const mimeType = normalizeMimeType(input.mimeType);
    const buffer = decodeBase64(input.contentBase64, maxBytes);
    const filename = sanitizeFilename(input.filename);
    const kind = attachmentKind(mimeType);
    if (kind !== "image" && kind !== "audio") {
      throw new RpcError("unsupported-attachment", "runtime attachments support only image and audio files");
    }
    await validate({
      instanceId: input.instanceId,
      threadId: input.threadId,
      filename,
      mimeType,
      sizeBytes: buffer.byteLength,
      content: buffer,
    });
    const id = `att_${randomUUID()}`;
    const fileRel = `${threadRoot(input.threadId)}/${id}-${filename}`;
    const metadata: StoredAttachment = {
      id,
      threadId: input.threadId,
      filename,
      mimeType,
      sizeBytes: buffer.byteLength,
      kind,
      createdAt: new Date().toISOString(),
      file: fileRel,
    };
    const tempRel = `${threadRoot(input.threadId)}/.${id}.tmp-${randomUUID()}`;
    try {
      await storage.writeFile(tempRel, buffer);
      await rename(storage.resolve(tempRel), storage.resolve(fileRel));
      await storage.writeJson(metadataPath(input.threadId, id), metadata);
    } catch (error) {
      await storage.remove(tempRel).catch(() => {});
      await storage.remove(fileRel).catch(() => {});
      throw error;
    }
    return {
      id: metadata.id,
      filePath: storage.resolve(fileRel),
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
    let metadata: StoredAttachment | undefined;
    try {
      metadata = await storage.readJson<StoredAttachment>(metadataPath(input.threadId, attachmentId));
    } catch {
      throw new RpcError("invalid-attachment", "attachment metadata is unreadable");
    }
    if (!metadata || metadata.id !== attachmentId || metadata.threadId !== input.threadId || typeof metadata.file !== "string") {
      throw new RpcError("not-found", `attachment not found: ${attachmentId}`);
    }
    const filename = sanitizeFilename(metadata.filename);
    const mimeType = normalizeMimeType(metadata.mimeType);
    const original = await storage.readFile(metadata.file).catch((error) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new RpcError("not-found", `attachment not found: ${attachmentId}`);
      throw error;
    });
    if (original.byteLength > maxBytes) throw new RpcError("attachment-too-large", `attachment exceeds ${maxBytes} bytes`);
    const extensionInput: AttachmentExtensionInput = {
      instanceId: input.instanceId,
      threadId: input.threadId,
      filename,
      mimeType,
      sizeBytes: original.byteLength,
      content: original,
      ...(input.variant ? { variant: input.variant } : {}),
    };
    await validate(extensionInput);
    const rendered = await preview(extensionInput, original);
    const renderedMime = normalizeMimeType(rendered.mimeType);
    if (rendered.content.byteLength > maxBytes) throw new RpcError("attachment-too-large", `attachment preview exceeds ${maxBytes} bytes`);
    return {
      id: metadata.id,
      filename,
      mimeType: renderedMime,
      sizeBytes: rendered.content.byteLength,
      size: rendered.content.byteLength,
      kind: attachmentKind(renderedMime),
      contentBase64: Buffer.from(rendered.content).toString("base64"),
    };
  });
};

attachmentsPlugin.inject = ["rpc"];
