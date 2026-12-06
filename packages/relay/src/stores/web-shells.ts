import { randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, relative, resolve, sep, win32 } from "node:path";

import { RpcError } from "@ganglion/xacpx-relay-protocol";

import type { SqlDriver } from "../db.js";

const MAX_BUNDLE_FILES = 200;
const MAX_BUNDLE_BYTES = 16 * 1024 * 1024;
const MAX_BASE64_LENGTH = 4 * Math.ceil(MAX_BUNDLE_BYTES / 3);
const SAFE_ACCOUNT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

export interface AccountWebShellStatus {
  mode: "builtin" | "instance" | "bundle";
  instanceId: string | null;
  previewMode: "none" | "instance" | "bundle";
  previewInstanceId: string | null;
  bundleFiles: number;
  bundleBytes: number;
  updatedAt: string | null;
}

export interface WebShellBundleFile {
  path: string;
  contentBase64: string;
}

export interface WebShellUpdate {
  mode?: "builtin" | "instance" | "bundle";
  instanceId?: string | null;
  previewMode?: "none" | "instance" | "bundle";
  previewInstanceId?: string | null;
}

export interface WebShellAsset {
  body: Uint8Array;
  contentType: string;
}

interface WebShellRow {
  account_id: string;
  mode: "builtin" | "instance" | "bundle";
  instance_id: string | null;
  preview_mode: "none" | "instance" | "bundle";
  preview_instance_id: string | null;
  bundle_files: number;
  bundle_bytes: number;
  preview_bundle_files: number;
  preview_bundle_bytes: number;
  updated_at: string | null;
}

interface WebShellStoreOptions {
  bundleRoot: string;
  now?: () => Date;
}

function within(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function contentTypeFor(path: string): string {
  switch (extname(path).toLowerCase()) {
    case ".html":
    case ".htm": return "text/html; charset=utf-8";
    case ".js":
    case ".mjs": return "text/javascript; charset=utf-8";
    case ".css": return "text/css; charset=utf-8";
    case ".json":
    case ".map": return "application/json; charset=utf-8";
    case ".svg": return "image/svg+xml";
    case ".png": return "image/png";
    case ".jpg":
    case ".jpeg": return "image/jpeg";
    case ".gif": return "image/gif";
    case ".webp": return "image/webp";
    case ".ico": return "image/x-icon";
    case ".woff": return "font/woff";
    case ".woff2": return "font/woff2";
    case ".wasm": return "application/wasm";
    case ".txt": return "text/plain; charset=utf-8";
    default: return "application/octet-stream";
  }
}

function safeAssetPath(relPath: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(relPath);
  } catch {
    throw new RpcError("invalid-web-shell-asset", "invalid web shell asset path");
  }
  if (decoded.includes("\0") || decoded.includes("\\") || isAbsolute(decoded) || win32.isAbsolute(decoded) || /^[A-Za-z]:/.test(decoded)) {
    throw new RpcError("invalid-web-shell-asset", "invalid web shell asset path");
  }
  if (decoded.split("/").some((part) => part === ".." || part === ".")) {
    throw new RpcError("invalid-web-shell-asset", "invalid web shell asset path");
  }
  return !decoded || decoded.endsWith("/") ? `${decoded}index.html` : decoded;
}

/** Read a static tree with the same realpath, size, and SPA rules for builtin and account bundles. */
export async function readStaticAsset(root: string, relPath: string, fallbackIndex = true): Promise<WebShellAsset> {
  const safePath = safeAssetPath(relPath);
  const realRoot = await realpath(root);
  let candidate: string;
  try {
    candidate = await realpath(resolve(realRoot, safePath));
    if ((await stat(candidate)).isDirectory()) candidate = await realpath(join(candidate, "index.html"));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if ((code !== "ENOENT" && code !== "ENOTDIR") || !fallbackIndex || extname(safePath)) {
      if (code === "ENOENT" || code === "ENOTDIR") throw new RpcError("web-shell-asset-not-found", `web shell asset not found: ${safePath}`);
      throw error;
    }
    candidate = await realpath(join(realRoot, "index.html")).catch(() => {
      throw new RpcError("web-shell-asset-not-found", `web shell asset not found: ${safePath}`);
    });
  }
  if (!within(realRoot, candidate)) throw new RpcError("invalid-web-shell-asset", "web shell asset escapes its root");
  const info = await stat(candidate).catch(() => undefined);
  if (!info?.isFile()) throw new RpcError("web-shell-asset-not-found", `web shell asset not found: ${safePath}`);
  if (info.size > MAX_BUNDLE_BYTES) throw new RpcError("web-shell-asset-too-large", "web shell asset is too large");
  let body: Buffer;
  try {
    body = await readFile(candidate);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") throw new RpcError("web-shell-asset-not-found", `web shell asset not found: ${safePath}`);
    throw error;
  }
  if (body.byteLength > MAX_BUNDLE_BYTES) throw new RpcError("web-shell-asset-too-large", "web shell asset is too large");
  return { body: new Uint8Array(body), contentType: contentTypeFor(candidate) };
}

function defaultStatus(): AccountWebShellStatus {
  return {
    mode: "builtin",
    instanceId: null,
    previewMode: "none",
    previewInstanceId: null,
    bundleFiles: 0,
    bundleBytes: 0,
    updatedAt: null,
  };
}

function emptyRow(accountId: string): WebShellRow {
  return {
    account_id: accountId,
    mode: "builtin",
    instance_id: null,
    preview_mode: "none",
    preview_instance_id: null,
    bundle_files: 0,
    bundle_bytes: 0,
    preview_bundle_files: 0,
    preview_bundle_bytes: 0,
    updated_at: null,
  };
}

function toStatus(row: WebShellRow | undefined): AccountWebShellStatus {
  if (!row) return defaultStatus();
  return {
    mode: row.mode,
    instanceId: row.instance_id,
    previewMode: row.preview_mode,
    previewInstanceId: row.preview_instance_id,
    bundleFiles: row.bundle_files,
    bundleBytes: row.bundle_bytes,
    updatedAt: row.updated_at,
  };
}

function decodeBundle(files: unknown): Array<{ path: string; body: Buffer }> {
  if (!Array.isArray(files) || files.length === 0 || files.length > MAX_BUNDLE_FILES) {
    throw new RpcError("invalid-web-shell-bundle", `bundle must contain 1..${MAX_BUNDLE_FILES} files`);
  }
  const paths = new Set<string>();
  let total = 0;
  const decoded = files.map((value: unknown) => {
    if (typeof value !== "object" || value === null) throw new RpcError("invalid-web-shell-bundle", "invalid bundle file");
    const file = value as { path?: unknown; contentBase64?: unknown };
    if (typeof file.path !== "string" || !file.path || file.path.length > 4_096) {
      throw new RpcError("invalid-web-shell-bundle", "bundle file path must be a non-empty string");
    }
    if (isAbsolute(file.path) || win32.isAbsolute(file.path) || /^[A-Za-z]:/.test(file.path) || file.path.includes("\\") || file.path.includes("\0")) {
      throw new RpcError("invalid-web-shell-bundle", "bundle file path must be relative");
    }
    if (file.path.split("/").some((part) => part === "" || part === "." || part === "..")) {
      throw new RpcError("invalid-web-shell-bundle", "bundle file path contains an invalid segment");
    }
    if (paths.has(file.path)) throw new RpcError("invalid-web-shell-bundle", `duplicate bundle file: ${file.path}`);
    paths.add(file.path);
    if (typeof file.contentBase64 !== "string" || file.contentBase64.length > MAX_BASE64_LENGTH || !BASE64.test(file.contentBase64)) {
      throw new RpcError("invalid-web-shell-bundle", `invalid base64 content: ${file.path}`);
    }
    const body = Buffer.from(file.contentBase64, "base64");
    if (body.toString("base64") !== file.contentBase64) throw new RpcError("invalid-web-shell-bundle", `invalid base64 content: ${file.path}`);
    total += body.byteLength;
    if (total > MAX_BUNDLE_BYTES) throw new RpcError("web-shell-bundle-too-large", "bundle exceeds 16 MiB");
    return { path: file.path, body };
  });
  if (!paths.has("index.html")) throw new RpcError("invalid-web-shell-bundle", "bundle must contain index.html");
  return decoded;
}

export class WebShellStore {
  private readonly now: () => Date;
  private readonly mutations = new Map<string, Promise<unknown>>();

  constructor(private readonly db: SqlDriver, private readonly options: WebShellStoreOptions) {
    this.now = options.now ?? (() => new Date());
  }

  private accountRoot(accountId: string): string {
    if (!SAFE_ACCOUNT_ID.test(accountId)) throw new RpcError("invalid-account-id", "invalid account id");
    return join(this.options.bundleRoot, accountId);
  }

  private row(accountId: string): WebShellRow | undefined {
    return this.db.get<WebShellRow>("SELECT * FROM account_web_shells WHERE account_id = ?", [accountId]);
  }

  getStatus(accountId: string): AccountWebShellStatus {
    this.accountRoot(accountId);
    return toStatus(this.row(accountId));
  }

  async update(accountId: string, input: WebShellUpdate, ownsInstance: (instanceId: string, accountId: string) => boolean): Promise<AccountWebShellStatus> {
    this.accountRoot(accountId);
    if (input.mode !== undefined && input.mode !== "builtin" && input.mode !== "instance" && input.mode !== "bundle") {
      throw new RpcError("invalid-web-shell-mode", "invalid web shell mode");
    }
    if (input.previewMode !== undefined && input.previewMode !== "none" && input.previewMode !== "instance" && input.previewMode !== "bundle") {
      throw new RpcError("invalid-web-shell-preview-mode", "invalid preview mode");
    }
    if (input.instanceId !== undefined && input.instanceId !== null && typeof input.instanceId !== "string") {
      throw new RpcError("invalid-instance-id", "invalid instanceId");
    }
    if (input.previewInstanceId !== undefined && input.previewInstanceId !== null && typeof input.previewInstanceId !== "string") {
      throw new RpcError("invalid-preview-instance-id", "invalid previewInstanceId");
    }
    const current = this.row(accountId) ?? emptyRow(accountId);
    const mode = input.mode ?? current.mode;
    if (mode !== "builtin" && mode !== "instance" && mode !== "bundle") throw new RpcError("invalid-web-shell-mode", "invalid web shell mode");
    let instanceId: string | null = null;
    if (mode === "instance") {
      instanceId = input.instanceId ?? current.instance_id;
      if (!instanceId) throw new RpcError("instance-required", "instanceId is required for instance mode");
      if (!ownsInstance(instanceId, accountId)) throw new RpcError("instance-not-owned", "instance not found");
    }
    if (mode === "bundle" && current.bundle_files < 1) throw new RpcError("bundle-required", "upload an active bundle before activating bundle mode");

    const previewMode = input.previewMode ?? current.preview_mode;
    if (previewMode !== "none" && previewMode !== "instance" && previewMode !== "bundle") {
      throw new RpcError("invalid-web-shell-preview-mode", "invalid preview mode");
    }
    let previewInstanceId: string | null = null;
    if (previewMode === "instance") {
      previewInstanceId = input.previewInstanceId ?? current.preview_instance_id;
      if (!previewInstanceId) throw new RpcError("preview-instance-required", "previewInstanceId is required for instance preview");
      if (!ownsInstance(previewInstanceId, accountId)) throw new RpcError("instance-not-owned", "preview instance not found");
    }
    if (previewMode === "bundle" && current.preview_bundle_files < 1) throw new RpcError("preview-bundle-required", "upload a preview bundle before activating bundle preview");

    const updatedAt = this.now().toISOString();
    this.db.run(
      `INSERT INTO account_web_shells
        (account_id, mode, instance_id, preview_mode, preview_instance_id, bundle_files, bundle_bytes, preview_bundle_files, preview_bundle_bytes, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(account_id) DO UPDATE SET
        mode = excluded.mode, instance_id = excluded.instance_id, preview_mode = excluded.preview_mode,
        preview_instance_id = excluded.preview_instance_id, bundle_files = excluded.bundle_files,
        bundle_bytes = excluded.bundle_bytes, preview_bundle_files = excluded.preview_bundle_files,
        preview_bundle_bytes = excluded.preview_bundle_bytes, updated_at = excluded.updated_at`,
      [
        accountId, mode, instanceId, previewMode, previewInstanceId,
        current.bundle_files, current.bundle_bytes, current.preview_bundle_files, current.preview_bundle_bytes, updatedAt,
      ],
    );
    return this.getStatus(accountId);
  }

  private enqueue<T>(accountId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.mutations.get(accountId) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(work);
    const tracked = next.finally(() => {
      if (this.mutations.get(accountId) === tracked) this.mutations.delete(accountId);
    });
    this.mutations.set(accountId, tracked);
    return tracked;
  }

  replaceBundle(accountId: string, target: "active" | "preview", files: unknown): Promise<AccountWebShellStatus> {
    return this.enqueue(accountId, () => this.replaceBundleNow(accountId, target, files));
  }

  private async replaceBundleNow(accountId: string, target: "active" | "preview", files: unknown): Promise<AccountWebShellStatus> {
    if (target !== "active" && target !== "preview") throw new RpcError("invalid-web-shell-target", "invalid bundle target");
    const decoded = decodeBundle(files);
    const accountRoot = this.accountRoot(accountId);
    const destination = join(accountRoot, target);
    const temporary = join(accountRoot, `.${target}.${randomUUID()}.tmp`);
    const backup = join(accountRoot, `.${target}.${randomUUID()}.old`);
    const bytes = decoded.reduce((total, file) => total + file.body.byteLength, 0);
    await mkdir(accountRoot, { recursive: true });
    await mkdir(temporary, { recursive: true });
    let movedOld = false;
    let installed = false;
    try {
      for (const file of decoded) {
        const path = join(temporary, ...file.path.split("/"));
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, file.body, { flag: "wx" });
      }
      try {
        await rename(destination, backup);
        movedOld = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      try {
        await rename(temporary, destination);
        installed = true;
      } catch (error) {
        if (movedOld) await rename(backup, destination);
        throw error;
      }

      const current = this.row(accountId) ?? emptyRow(accountId);
      const bundleFiles = target === "active" ? decoded.length : current.bundle_files;
      const bundleBytes = target === "active" ? bytes : current.bundle_bytes;
      const previewBundleFiles = target === "preview" ? decoded.length : current.preview_bundle_files;
      const previewBundleBytes = target === "preview" ? bytes : current.preview_bundle_bytes;
      const updatedAt = this.now().toISOString();
      this.db.run(
        `INSERT INTO account_web_shells
          (account_id, mode, instance_id, preview_mode, preview_instance_id, bundle_files, bundle_bytes, preview_bundle_files, preview_bundle_bytes, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(account_id) DO UPDATE SET
          bundle_files = excluded.bundle_files, bundle_bytes = excluded.bundle_bytes,
          preview_bundle_files = excluded.preview_bundle_files, preview_bundle_bytes = excluded.preview_bundle_bytes,
          updated_at = excluded.updated_at`,
        [
          accountId, current.mode, current.instance_id, current.preview_mode, current.preview_instance_id,
          bundleFiles, bundleBytes, previewBundleFiles, previewBundleBytes, updatedAt,
        ],
      );
    } catch (error) {
      if (installed) {
        await rm(destination, { recursive: true, force: true });
        if (movedOld) await rename(backup, destination);
      }
      await rm(temporary, { recursive: true, force: true });
      throw error;
    }
    if (movedOld) await rm(backup, { recursive: true, force: true });
    return this.getStatus(accountId);
  }

  async readBundleAsset(accountId: string, target: "active" | "preview", relPath: string): Promise<WebShellAsset> {
    if (target !== "active" && target !== "preview") throw new RpcError("invalid-web-shell-target", "invalid bundle target");
    const pending = this.mutations.get(accountId);
    if (pending) await pending.catch(() => {});
    const read = () => this.readBundleAssetNow(accountId, target, relPath);
    try {
      return await read();
    } catch (error) {
      const retry = this.mutations.get(accountId);
      if ((error as { code?: unknown }).code !== "web-shell-asset-not-found" || !retry) throw error;
      await retry.catch(() => {});
      return await read();
    }
  }

  private async readBundleAssetNow(accountId: string, target: "active" | "preview", relPath: string): Promise<WebShellAsset> {
    const row = this.row(accountId);
    const files = target === "active" ? row?.bundle_files : row?.preview_bundle_files;
    if (!row || !files) throw new RpcError("web-shell-not-configured", `${target} bundle is not configured`);
    return await readStaticAsset(join(this.accountRoot(accountId), target), relPath, true);
  }

  reset(accountId: string): Promise<AccountWebShellStatus> {
    return this.enqueue(accountId, () => this.resetNow(accountId));
  }

  private async resetNow(accountId: string): Promise<AccountWebShellStatus> {
    const root = this.accountRoot(accountId);
    const backup = join(this.options.bundleRoot, `.${accountId}.${randomUUID()}.deleted`);
    let moved = false;
    try {
      await rename(root, backup);
      moved = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    try {
      const updatedAt = this.now().toISOString();
      this.db.run(
        `INSERT INTO account_web_shells
          (account_id, mode, instance_id, preview_mode, preview_instance_id, bundle_files, bundle_bytes, preview_bundle_files, preview_bundle_bytes, updated_at)
         VALUES (?, 'builtin', NULL, 'none', NULL, 0, 0, 0, 0, ?)
         ON CONFLICT(account_id) DO UPDATE SET
          mode = 'builtin', instance_id = NULL, preview_mode = 'none', preview_instance_id = NULL,
          bundle_files = 0, bundle_bytes = 0, preview_bundle_files = 0, preview_bundle_bytes = 0, updated_at = excluded.updated_at`,
        [accountId, updatedAt],
      );
    } catch (error) {
      if (moved) await rename(backup, root);
      throw error;
    }
    if (moved) await rm(backup, { recursive: true, force: true });
    return this.getStatus(accountId);
  }
}
