import type { ThreadEvent } from "@ganglion/xacpx-relay-protocol";

export type ManagedAttachmentKind = "image" | "audio" | "file" | "video";

export const MAX_ATTACHMENT_BYTES = 16 * 1024 * 1024;

/** The upload response is also accepted by `turns.send`. */
export interface ManagedAttachment {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  size: number;
  kind: ManagedAttachmentKind;
  createdAt?: string;
  filePath?: string;
}

export interface ReadManagedAttachment extends ManagedAttachment {
  contentBase64: string;
}

export interface StagedAttachment {
  localId: string;
  filename: string;
  mimeType: string;
  size: number;
  kind: "image" | "audio";
  status: "uploading" | "ready" | "error";
  previewUrl?: string;
  attachment?: ManagedAttachment;
  error?: string;
}

export type AttachmentRejection = "empty" | "too-large" | "unsupported";

export interface AttachmentValidation {
  ok: boolean;
  mimeType: string;
  kind?: "image" | "audio";
  reason?: AttachmentRejection;
}

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp"]);
const AUDIO_EXTENSIONS = new Set(["mp3", "wav", "ogg", "oga", "m4a", "aac", "flac", "webm"]);

export function attachmentKind(mimeType: string): ManagedAttachmentKind {
  if (mimeType.startsWith("image/")) return "image";
  if (mimeType.startsWith("audio/")) return "audio";
  if (mimeType.startsWith("video/")) return "video";
  return "file";
}

function extensionOf(filename: string): string {
  return filename.split(".").pop()?.toLowerCase() ?? "";
}

/** Browser File objects sometimes carry an empty MIME type; infer the media type. */
export function attachmentMime(file: File): string {
  const explicit = file.type.trim().toLowerCase();
  if (explicit) return explicit;
  const extension = extensionOf(file.name);
  if (IMAGE_EXTENSIONS.has(extension)) return `image/${extension === "jpg" ? "jpeg" : extension}`;
  if (AUDIO_EXTENSIONS.has(extension)) return `audio/${extension}`;
  return "";
}

export function validateAttachmentFile(file: File): AttachmentValidation {
  if (file.size <= 0) return { ok: false, mimeType: file.type, reason: "empty" };
  if (file.size > MAX_ATTACHMENT_BYTES) return { ok: false, mimeType: file.type, reason: "too-large" };
  const mimeType = attachmentMime(file);
  if (!mimeType.startsWith("image/") && !mimeType.startsWith("audio/")) {
    return { ok: false, mimeType, reason: "unsupported" };
  }
  return { ok: true, mimeType, kind: mimeType.startsWith("image/") ? "image" : "audio" };
}

export function formatAttachmentBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0 B";
  if (value < 1024) return `${Math.round(value)} B`;
  if (value < 1024 * 1024) return `${Math.round(value / 1024)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

export async function fileToBase64(file: File): Promise<string> {
  if (typeof FileReader !== "undefined") {
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(reader.error ?? new Error("could not read the attachment"));
      reader.onload = () => {
        const result = typeof reader.result === "string" ? reader.result : "";
        resolve(result.slice(result.indexOf(",") + 1));
      };
      reader.readAsDataURL(file);
    });
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return btoa(binary);
}

/** `null` means the attachment plugin is not mounted/enabled on this instance. */
export function rpcUnavailable(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const value = error as { code?: unknown; status?: unknown };
  const code = typeof value.code === "string" ? value.code.toLowerCase() : "";
  return value.status === 404
    || code === "method_not_found"
    || code === "method-not-found"
    || code === "unknown-rpc"
    || code === "invalid-rpc-name"
    || code === "unknown_method";
}

export function isManagedAttachment(value: unknown): value is ManagedAttachment {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return typeof record.id === "string" && record.id.length > 0
    && typeof record.filename === "string" && record.filename.length > 0
    && typeof record.mimeType === "string"
    && (typeof record.size === "number" || typeof record.sizeBytes === "number")
    && (record.kind === "image" || record.kind === "audio" || record.kind === "file" || record.kind === "video");
}

function normalizeAttachment(value: unknown): ManagedAttachment | undefined {
  if (!isManagedAttachment(value)) return undefined;
  const record = value as unknown as Record<string, unknown>;
  const size = typeof record.size === "number"
    ? record.size
    : Number(record.sizeBytes ?? 0);
  return {
    id: String(record.id),
    filename: String(record.filename),
    mimeType: String(record.mimeType),
    size,
    sizeBytes: typeof record.sizeBytes === "number" ? record.sizeBytes : size,
    kind: record.kind as ManagedAttachmentKind,
    ...(typeof record.createdAt === "string" ? { createdAt: record.createdAt } : {}),
    ...(typeof record.filePath === "string" ? { filePath: record.filePath } : {}),
  };
}

/** Every managed attachment referenced by a message event, oldest first. */
export function attachmentsFromEvents(events: readonly ThreadEvent[]): ManagedAttachment[] {
  const seen = new Set<string>();
  const attachments: ManagedAttachment[] = [];
  for (const event of events) {
    const payload = event.payload;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) continue;
    const record = payload as Record<string, unknown>;
    const values = Array.isArray(record.attachments)
      ? record.attachments
      : record.attachment === undefined ? [] : [record.attachment];
    for (const value of values) {
      const attachment = normalizeAttachment(value);
      if (!attachment || seen.has(attachment.id)) continue;
      seen.add(attachment.id);
      attachments.push(attachment);
    }
  }
  return attachments;
}

/** The subset `turns.send` validates: metadata plus the managed file path. */
export function toSendAttachment(attachment: ManagedAttachment) {
  return {
    id: attachment.id,
    filename: attachment.filename,
    mimeType: attachment.mimeType,
    size: attachment.size,
    kind: attachment.kind,
    ...(attachment.filePath ? { filePath: attachment.filePath } : {}),
  };
}

export function attachmentObjectUrl(contentBase64: string, mimeType: string): string {
  const binary = atob(contentBase64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return URL.createObjectURL(new Blob([bytes], { type: mimeType }));
}
