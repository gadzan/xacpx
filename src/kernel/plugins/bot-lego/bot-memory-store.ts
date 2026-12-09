import { mkdir, readdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";

import { RpcError } from "@ganglion/xacpx-relay-protocol";
import writeFileAtomic from "write-file-atomic";

import type { PluginStorage } from "../../plugin-storage.js";

export const BOT_MEMORY_TYPES = ["user", "feedback", "project", "reference"] as const;
export type BotMemoryType = (typeof BOT_MEMORY_TYPES)[number];

export const BOT_MEMORY_TITLE_MAX = 100;
export const BOT_MEMORY_BODY_MAX_BYTES = 56 * 1024;
export const BOT_MEMORY_ABOUT_ME_MAX_BYTES = 8 * 1024;
export const BOT_MEMORY_CHANGED = "bot-memory-changed";
export const BOT_MEMORY_FILENAME_RE = /^(user|feedback|project|reference)_[a-z0-9][a-z0-9_-]{0,80}\.md$/;

export interface BotMemorySummary {
  filename: string;
  type: BotMemoryType;
  title: string;
  preview: string;
  updatedAt: string;
}

export interface BotMemoryDetail {
  filename: string;
  type: BotMemoryType;
  title: string;
  body: string;
  updatedAt: string;
}

export interface BotMemoryMeta {
  enabled: boolean;
  aboutMe: string;
}

interface MemoryFrontmatter {
  title: string;
  type: BotMemoryType;
  updatedAt: string;
}

type MemoryFile = BotMemoryDetail;

function invalid(message: string): never {
  throw new RpcError("invalid-argument", message);
}

function notFound(message = "bot memory not found"): never {
  throw new RpcError("not-found", message);
}

function memoryChanged(): never {
  throw new RpcError("precondition-failed", BOT_MEMORY_CHANGED);
}

export function normalizeBotMemoryTitle(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function normalizeBotMemoryBody(value: string): string {
  return value.trim();
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

function validateTitle(value: string): string {
  if (typeof value !== "string") invalid("memory title must be a string");
  const title = normalizeBotMemoryTitle(value);
  if (!title) invalid("memory title is required");
  if (title.length > BOT_MEMORY_TITLE_MAX) invalid(`memory title must be at most ${BOT_MEMORY_TITLE_MAX} characters`);
  return title;
}

function validateBody(value: string): string {
  if (typeof value !== "string") invalid("memory body must be a string");
  const body = normalizeBotMemoryBody(value);
  if (!body) invalid("memory body is required");
  if (byteLength(value) > BOT_MEMORY_BODY_MAX_BYTES) invalid("memory body exceeds 56KB");
  return body;
}

function validateType(value: string): BotMemoryType {
  if (!(BOT_MEMORY_TYPES as readonly string[]).includes(value)) invalid("invalid memory type");
  return value as BotMemoryType;
}

function validateFilename(value: string): string {
  if (typeof value !== "string" || !BOT_MEMORY_FILENAME_RE.test(value)) invalid("invalid memory filename");
  return value;
}

function safeBotThreadId(threadId: string): string {
  if (/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(threadId) && threadId !== "." && threadId !== "..") return threadId;
  return Buffer.from(threadId, "utf8").toString("base64url");
}

function slugify(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 80)
    .replace(/[-_]+$/g, "");
  if (!slug) return "memory";
  return /^[a-z0-9]/.test(slug) ? slug : `memory-${slug}`.slice(0, 80);
}

function availableSlug(slug: string, suffix: number): string {
  if (suffix === 1) return slug;
  const marker = `-${suffix}`;
  return `${slug.slice(0, 80 - marker.length).replace(/[-_]+$/g, "")}${marker}`;
}

function quotedScalar(value: string): string {
  return JSON.stringify(value);
}

function parseScalar(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith("\"")) {
    try { return JSON.parse(trimmed) as string; } catch { return trimmed.slice(1).replace(/"$/, ""); }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) return trimmed.slice(1, -1).replace(/''/g, "'");
  return trimmed;
}

function serializeMemory(meta: MemoryFrontmatter, body: string): string {
  return `---\ntitle: ${quotedScalar(meta.title)}\ntype: ${meta.type}\nupdatedAt: ${meta.updatedAt}\n---\n\n${body.trim()}\n`;
}

function parseMemory(raw: string, filename: string): MemoryFile {
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(raw.replace(/\r\n/g, "\n"));
  if (!match) invalid(`invalid memory frontmatter: ${filename}`);
  const fields = new Map<string, string>();
  for (const line of match[1]!.split("\n")) {
    const field = /^([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/.exec(line);
    if (field) fields.set(field[1]!, field[2]!);
  }
  const prefixType = filename.split("_", 1)[0]!;
  const type = validateType(fields.get("type") ?? prefixType);
  const updatedAt = fields.get("updatedAt") ?? new Date(0).toISOString();
  return {
    filename,
    type,
    title: normalizeBotMemoryTitle(parseScalar(fields.get("title") ?? "Memory")),
    body: normalizeBotMemoryBody(match[2]!),
    updatedAt,
  };
}

function preview(body: string): string {
  const compact = body
    .trim()
    .split("\n")
    .slice(0, 2)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  return compact.length > 160 ? `${compact.slice(0, 159)}…` : compact;
}

function summary(entry: MemoryFile): BotMemorySummary {
  return {
    filename: entry.filename,
    type: entry.type,
    title: entry.title,
    preview: preview(entry.body),
    updatedAt: entry.updatedAt,
  };
}

function sortRecent(a: BotMemorySummary, b: BotMemorySummary): number {
  return Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || a.filename.localeCompare(b.filename);
}

function nextUpdatedAt(previous?: string): string {
  const prior = previous ? Date.parse(previous) : 0;
  const now = Date.now();
  return new Date(Math.max(now, Number.isFinite(prior) ? prior + 1 : 0)).toISOString();
}

async function atomicWrite(path: string, contents: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFileAtomic(path, contents, { encoding: "utf8" });
}

async function readTextIfPresent(path: string): Promise<string | undefined> {
  try { return await readFile(path, "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}
export class BotMemoryStore {
  private readonly locks = new Map<string, Promise<void>>();

  constructor(private readonly storage: PluginStorage) {}

  private async exclusive<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(key) ?? Promise.resolve();
    const run = previous.catch(() => {}).then(fn);
    const tail = run.then(() => undefined, () => undefined);
    this.locks.set(key, tail);
    void tail.then(() => { if (this.locks.get(key) === tail) this.locks.delete(key); });
    return run;
  }

  private botRel(threadId: string, suffix = ""): string {
    return `bots/${safeBotThreadId(threadId)}${suffix}`;
  }

  private memoriesRel(threadId: string): string {
    return this.botRel(threadId, "/memories");
  }

  private memoryRel(threadId: string, filename: string): string {
    return `${this.memoriesRel(threadId)}/${validateFilename(filename)}`;
  }

  private async readMeta(threadId: string): Promise<BotMemoryMeta> {
    const value = await this.storage.readJson<Partial<BotMemoryMeta>>(this.botRel(threadId, "/meta.json"));
    return {
      enabled: value?.enabled !== false,
      aboutMe: typeof value?.aboutMe === "string" ? value.aboutMe : "",
    };
  }

  private async writeMeta(threadId: string, meta: BotMemoryMeta): Promise<void> {
    await atomicWrite(this.storage.resolve(this.botRel(threadId, "/meta.json")), JSON.stringify(meta, null, 2));
  }

  private async readMemory(threadId: string, filename: string): Promise<MemoryFile> {
    const rel = this.memoryRel(threadId, filename);
    const raw = await readTextIfPresent(this.storage.resolve(rel));
    if (raw === undefined) notFound();
    return parseMemory(raw, filename);
  }

  private async writeMemory(threadId: string, entry: MemoryFile): Promise<void> {
    const body = validateBody(entry.body);
    const title = validateTitle(entry.title);
    const meta: MemoryFrontmatter = { title, type: entry.type, updatedAt: entry.updatedAt };
    await atomicWrite(this.storage.resolve(this.memoryRel(threadId, entry.filename)), serializeMemory(meta, body));
  }

  async listWithMeta(threadId: string, query = ""): Promise<{ entries: BotMemorySummary[]; enabled: boolean; aboutMe: string }> {
    const memDir = this.storage.resolve(this.memoriesRel(threadId));
    let names: string[] = [];
    try {
      names = await readdir(memDir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const needle = query.trim().toLowerCase();
    const entries: BotMemorySummary[] = [];
    for (const name of names) {
      if (!BOT_MEMORY_FILENAME_RE.test(name)) continue;
      const entry = await this.readMemory(threadId, name);
      if (needle && !`${entry.title}\n${entry.body}`.toLowerCase().includes(needle)) continue;
      entries.push(summary(entry));
    }
    entries.sort(sortRecent);
    return { entries, ...(await this.readMeta(threadId)) };
  }

  async read(threadId: string, filename: string): Promise<BotMemoryDetail> {
    return this.readMemory(threadId, filename);
  }

  /** Full entries for turn injection; the RPC list intentionally returns summaries only. */
  async listDetails(threadId: string): Promise<{ entries: BotMemoryDetail[]; config: BotMemoryMeta }> {
    const memDir = this.storage.resolve(this.memoriesRel(threadId));
    let names: string[] = [];
    try {
      names = await readdir(memDir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const entries: BotMemoryDetail[] = [];
    for (const name of names) {
      if (BOT_MEMORY_FILENAME_RE.test(name)) entries.push(await this.readMemory(threadId, name));
    }
    entries.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || a.filename.localeCompare(b.filename));
    return { entries, config: await this.readMeta(threadId) };
  }

  async create(threadId: string, type: BotMemoryType, title: string, body: string): Promise<BotMemoryDetail> {
    const memoryType = validateType(type);
    const normalizedTitle = validateTitle(title);
    const normalizedBody = validateBody(body);
    return this.exclusive(threadId, async () => {
      const memDir = this.storage.resolve(this.memoriesRel(threadId));
      await mkdir(memDir, { recursive: true });
      const names = await readdir(memDir);
      const taken = new Set(names);
      const base = slugify(normalizedTitle);
      let filename = "";
      for (let suffix = 1; suffix < 10_000; suffix += 1) {
        const slug = availableSlug(base, suffix);
        const candidate = `${memoryType}_${slug}.md`;
        if (!taken.has(candidate)) { filename = candidate; break; }
      }
      if (!filename) invalid("could not allocate a unique memory filename");
      const entry: MemoryFile = {
        filename,
        type: memoryType,
        title: normalizedTitle,
        body: normalizedBody,
        updatedAt: nextUpdatedAt(),
      };
      await this.writeMemory(threadId, entry);
      return entry;
    });
  }

  async update(threadId: string, filename: string, title: string, body: string, expectedUpdatedAt: string): Promise<BotMemoryDetail> {
    const safeFilename = validateFilename(filename);
    const normalizedTitle = validateTitle(title);
    const normalizedBody = validateBody(body);
    if (typeof expectedUpdatedAt !== "string" || !expectedUpdatedAt) invalid("expectedUpdatedAt is required");
    return this.exclusive(threadId, async () => {
      const current = await this.readMemory(threadId, safeFilename);
      if (current.updatedAt !== expectedUpdatedAt) memoryChanged();
      const entry: MemoryFile = {
        ...current,
        title: normalizedTitle,
        body: normalizedBody,
        updatedAt: nextUpdatedAt(current.updatedAt),
      };
      await this.writeMemory(threadId, entry);
      return entry;
    });
  }

  async delete(threadId: string, filename: string, expectedUpdatedAt: string): Promise<{ deleted: true }> {
    const safeFilename = validateFilename(filename);
    if (typeof expectedUpdatedAt !== "string" || !expectedUpdatedAt) invalid("expectedUpdatedAt is required");
    return this.exclusive(threadId, async () => {
      const current = await this.readMemory(threadId, safeFilename);
      if (current.updatedAt !== expectedUpdatedAt) memoryChanged();
      const rel = this.memoryRel(threadId, safeFilename);
      await this.storage.remove(rel);
      return { deleted: true } as const;
    });
  }

  async getConfig(threadId: string): Promise<BotMemoryMeta> {
    return this.readMeta(threadId);
  }

  async setConfig(threadId: string, patch: Partial<BotMemoryMeta>): Promise<BotMemoryMeta> {
    if (patch.enabled !== undefined && typeof patch.enabled !== "boolean") invalid("enabled must be a boolean");
    if (patch.aboutMe !== undefined) {
      if (typeof patch.aboutMe !== "string") invalid("aboutMe must be a string");
      if (byteLength(patch.aboutMe) > BOT_MEMORY_ABOUT_ME_MAX_BYTES) invalid("aboutMe exceeds 8KB");
    }
    return this.exclusive(threadId, async () => {
      const current = await this.readMeta(threadId);
      const next: BotMemoryMeta = {
        enabled: patch.enabled ?? current.enabled,
        aboutMe: patch.aboutMe ?? current.aboutMe,
      };
      await this.writeMeta(threadId, next);
      return next;
    });
  }
}

