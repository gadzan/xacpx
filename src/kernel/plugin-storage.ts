import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import {
  cpSync,
  existsSync,
  readdirSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  type Dirent,
} from "node:fs";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import writeFileAtomic from "write-file-atomic";

import { coreHomeDir } from "../runtime/core-home.js";

export type PluginSqliteParam = string | number | Uint8Array | null;

export interface PluginSqliteDb {
  readonly name: string;
  readonly path: string;
  exec(sql: string): void;
  run(sql: string, params?: ReadonlyArray<PluginSqliteParam>): void;
  get<T = Record<string, unknown>>(sql: string, params?: ReadonlyArray<PluginSqliteParam>): T | undefined;
  all<T = Record<string, unknown>>(sql: string, params?: ReadonlyArray<PluginSqliteParam>): T[];
  transaction<T>(fn: () => T): T;
  close(): void;
}

export interface PluginKvStore {
  get<T = unknown>(key: string): T | undefined;
  set(key: string, value: unknown): void;
  delete(key: string): boolean;
  list(prefix?: string): Array<{ key: string; value: unknown }>;
  clear(): void;
}

export interface PluginStorage {
  readonly pluginId: string;
  readonly dataDir: string;
  readonly ephemeral: boolean;
  resolve(relPath: string): string;
  openSqlite(name?: string): PluginSqliteDb;
  readonly kv: PluginKvStore;
  readFile(relPath: string): Promise<Uint8Array>;
  writeFile(relPath: string, data: Uint8Array | string): Promise<void>;
  readJson<T = unknown>(relPath: string): Promise<T | undefined>;
  writeJson(relPath: string, value: unknown): Promise<void>;
  remove(relPath: string): Promise<void>;
}

export interface PluginStorageHandle extends PluginStorage {
  /** Host-owned cleanup; plugins normally let the fiber dispose call this. */
  close(): void;
}

export interface PluginStorageOptions {
  /** Persistent root. Defaults to <coreHome>/plugin-data. */
  rootDir?: string;
  /** Tests and in-memory kernels never write below the real core home. */
  ephemeral?: boolean;
}

export interface PluginStorageInspection {
  pluginId: string;
  dataDir: string;
  exists: boolean;
  files: number;
  bytes: number;
}

const PLUGIN_ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
const SQLITE_NAME = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const require = createRequire(import.meta.url);

type SqlParams = ReadonlyArray<PluginSqliteParam>;

interface SqliteStatement {
  run(...params: SqlParams): { changes: number | bigint; lastInsertRowid: number | bigint };
  get(...params: SqlParams): unknown;
  all(...params: SqlParams): unknown[];
}

interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

function openDatabase(path: string): SqliteDatabase {
  if (typeof Bun !== "undefined") {
    const { Database } = require("bun:sqlite") as { Database: new (path: string) => SqliteDatabase };
    return new Database(path);
  }
  const { DatabaseSync } = require("node:sqlite") as { DatabaseSync: new (path: string) => SqliteDatabase };
  return new DatabaseSync(path);
}

function isInside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** realpath the nearest existing ancestor, then append the not-yet-created tail. */
function realPathWithMissing(path: string): string {
  let current = path;
  const tail: string[] = [];
  while (true) {
    try {
      // lstat sees broken symlinks too; realpath then rejects them instead of
      // treating the link as a not-yet-created directory.
      lstatSync(current);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const parent = dirname(current);
      if (parent === current) throw new Error(`cannot resolve path: ${path}`);
      tail.unshift(basename(current));
      current = parent;
      continue;
    }
    try {
      return join(realpathSync(current), ...tail);
    } catch (error) {
      throw new Error(`cannot resolve path: ${path} (${error instanceof Error ? error.message : String(error)})`);
    }
  }
}

export function assertPluginId(pluginId: string): void {
  if (typeof pluginId !== "string" || !PLUGIN_ID.test(pluginId)) {
    throw new Error("plugin id must match ^[a-z0-9][a-z0-9-]{0,47}$");
  }
}

function assertSqliteName(name: string): void {
  if (!SQLITE_NAME.test(name)) throw new Error("sqlite name must match ^[a-z0-9][a-z0-9_-]{0,47}$");
}

function safeRelativePath(relPath: string): string[] {
  if (
    typeof relPath !== "string"
    || relPath.length === 0
    || relPath.includes("\\")
    || relPath.includes("\0")
    || isAbsolute(relPath)
    || /^[a-zA-Z]:/.test(relPath)
  ) {
    throw new Error("plugin storage path must be relative without backslashes or absolute paths");
  }
  const parts = relPath.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) {
    throw new Error("plugin storage path must not contain empty or dot segments");
  }
  return parts;
}

class SqliteDb implements PluginSqliteDb {
  private closed = false;
  constructor(
    readonly name: string,
    readonly path: string,
    private readonly database: SqliteDatabase,
    private readonly onClose: () => void,
  ) {}
  private assertOpen(): void {
    if (this.closed) throw new Error(`sqlite database is closed: ${this.path}`);
  }
  exec(sql: string): void {
    this.assertOpen();
    this.database.exec(sql);
  }
  run(sql: string, params: SqlParams = []): void {
    this.assertOpen();
    this.database.prepare(sql).run(...params);
  }
  get<T = Record<string, unknown>>(sql: string, params: SqlParams = []): T | undefined {
    this.assertOpen();
    return (this.database.prepare(sql).get(...params) as T | null | undefined) ?? undefined;
  }
  all<T = Record<string, unknown>>(sql: string, params: SqlParams = []): T[] {
    this.assertOpen();
    return this.database.prepare(sql).all(...params) as T[];
  }
  transaction<T>(fn: () => T): T {
    this.assertOpen();
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      if (result !== null && typeof result === "object" && "then" in result) {
        throw new Error("sqlite transaction callback must be synchronous");
      }
      this.database.exec("COMMIT");
      return result;
    } catch (error) {
      try { this.database.exec("ROLLBACK"); } catch { /* BEGIN may have failed. */ }
      throw error;
    }
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    try { this.database.close(); } finally { this.onClose(); }
  }
}

class PluginStorageImpl implements PluginStorageHandle {
  readonly kv: PluginKvStore;
  private readonly databases = new Set<SqliteDb>();
  private kvDatabase?: SqliteDb;
  private closed = false;

  constructor(
    readonly pluginId: string,
    readonly dataDir: string,
    readonly ephemeral: boolean,
    private readonly onClose: () => void,
  ) {
    this.kv = {
      get: <T = unknown>(key: string): T | undefined => {
        const row = this.kvDb().get<{ value_json: string }>("SELECT value_json FROM kv WHERE key = ?", [key]);
        return row ? JSON.parse(row.value_json) as T : undefined;
      },
      set: (key: string, value: unknown): void => {
        const json = JSON.stringify(value);
        if (json === undefined) throw new Error("plugin KV cannot serialize undefined");
        this.kvDb().run("INSERT INTO kv(key, value_json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json", [key, json]);
      },
      delete: (key: string): boolean => {
        const db = this.kvDb();
        const before = db.get<{ count: number }>("SELECT COUNT(*) AS count FROM kv WHERE key = ?", [key])?.count ?? 0;
        if (before === 0) return false;
        db.run("DELETE FROM kv WHERE key = ?", [key]);
        return true;
      },
      list: (prefix = ""): Array<{ key: string; value: unknown }> => this.kvDb().all<{ key: string; value_json: string }>(
        "SELECT key, value_json FROM kv WHERE instr(key, ?) = 1 ORDER BY key",
        [prefix],
      ).map((row) => ({ key: row.key, value: JSON.parse(row.value_json) as unknown })),
      clear: (): void => { this.kvDb().exec("DELETE FROM kv"); },
    };
  }

  private assertOpen(): void {
    if (this.closed) throw new Error(`plugin storage is closed: ${this.pluginId}`);
  }

  resolve(relPath: string): string {
    this.assertOpen();
    assertNotSymlink(this.dataDir);
    const target = join(this.dataDir, ...safeRelativePath(relPath));
    if (!isInside(realPathWithMissing(this.dataDir), realPathWithMissing(target))) {
      throw new Error("plugin storage path escapes the plugin data directory");
    }
    return target;
  }

  openSqlite(name = "plugin"): PluginSqliteDb {
    this.assertOpen();
    assertSqliteName(name);
    const path = this.ephemeral ? ":memory:" : this.resolve(`${name}.sqlite`);
    if (!this.ephemeral) mkdirSync(dirname(path), { recursive: true });
    const database = openDatabase(path);
    database.exec("PRAGMA busy_timeout = 5000");
    if (path !== ":memory:") database.exec("PRAGMA journal_mode = WAL");
    const handle = new SqliteDb(name, path, database, () => {
      this.databases.delete(handle);
      if (this.kvDatabase === handle) this.kvDatabase = undefined;
    });
    this.databases.add(handle);
    return handle;
  }

  private kvDb(): SqliteDb {
    this.assertOpen();
    if (this.kvDatabase) return this.kvDatabase;
    const path = this.ephemeral ? ":memory:" : this.resolve("_kv.sqlite");
    if (!this.ephemeral) mkdirSync(dirname(path), { recursive: true });
    const database = openDatabase(path);
    database.exec("PRAGMA busy_timeout = 5000");
    if (path !== ":memory:") database.exec("PRAGMA journal_mode = WAL");
    const handle = new SqliteDb("_kv", path, database, () => {
      this.databases.delete(handle);
      if (this.kvDatabase === handle) this.kvDatabase = undefined;
    });
    this.databases.add(handle);
    this.kvDatabase = handle;
    handle.exec("CREATE TABLE IF NOT EXISTS kv(key TEXT PRIMARY KEY, value_json TEXT NOT NULL)");
    return handle;
  }

  async readFile(relPath: string): Promise<Uint8Array> {
    return new Uint8Array(await readFile(this.resolve(relPath)));
  }

  async writeFile(relPath: string, data: Uint8Array | string): Promise<void> {
    const target = this.resolve(relPath);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, data);
  }

  async readJson<T = unknown>(relPath: string): Promise<T | undefined> {
    let raw: Uint8Array;
    try {
      raw = await readFile(this.resolve(relPath));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
    return JSON.parse(Buffer.from(raw).toString("utf8")) as T;
  }

  async writeJson(relPath: string, value: unknown): Promise<void> {
    const json = JSON.stringify(value);
    if (json === undefined) throw new Error("plugin storage cannot serialize undefined as JSON");
    const target = this.resolve(relPath);
    await mkdir(dirname(target), { recursive: true });
    await writeFileAtomic(target, json, { encoding: "utf8" });
  }

  async remove(relPath: string): Promise<void> {
    await rm(this.resolve(relPath), { force: true });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const database of [...this.databases]) database.close();
    this.databases.clear();
    this.kvDatabase = undefined;
    this.onClose();
  }
}

export function defaultPluginDataRoot(home = homedir()): string {
  return join(coreHomeDir(home), "plugin-data");
}

function assertNotSymlink(path: string): void {
  try {
    if (lstatSync(path).isSymbolicLink()) throw new Error(`plugin data directory must not be a symlink: ${path}`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

function storageTarget(rootDir: string, pluginId: string): string {
  assertPluginId(pluginId);
  const root = realPathWithMissing(rootDir);
  const target = join(rootDir, pluginId);
  assertNotSymlink(target);
  if (!isInside(root, realPathWithMissing(target))) {
    throw new Error("plugin data directory escapes the storage root");
  }
  return target;
}

export async function inspectPluginStorage(rootDir: string, pluginId: string): Promise<PluginStorageInspection> {
  const dataDir = storageTarget(rootDir, pluginId);
  try {
    const root = await readdir(dataDir, { withFileTypes: true });
    let files = 0;
    let bytes = 0;
    const walk = async (dir: string, entries: Dirent[]): Promise<void> => {
      for (const entry of entries) {
        const full = join(dir, entry.name);
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          await walk(full, await readdir(full, { withFileTypes: true }));
        } else if (entry.isFile()) {
          files += 1;
          bytes += lstatSync(full).size;
        }
      }
    };
    await walk(dataDir, root);
    return { pluginId, dataDir, exists: true, files, bytes };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { pluginId, dataDir, exists: false, files: 0, bytes: 0 };
    throw error;
  }
}

async function removeWithRetry(path: string, recursive: boolean): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      await rm(path, { recursive, force: true });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if ((code !== "EBUSY" && code !== "EPERM") || attempt === 19) throw error;
      await new Promise<void>((resolve) => { setTimeout(resolve, 50 + attempt * 25); });
    }
  }
}

export async function purgePluginStorage(rootDir: string, pluginId: string): Promise<void> {
  await removeWithRetry(storageTarget(rootDir, pluginId), true);
}

/** Owns the root lifetime and creates one lazy, isolated storage per plugin. */
export class PluginStorageManager {
  private ephemeralRoot?: string;
  private readonly storages = new Set<PluginStorageImpl>();

  constructor(private readonly options: PluginStorageOptions = {}) {}

  get ephemeral(): boolean { return this.options.ephemeral === true; }

  rootDir(): string {
    if (!this.ephemeral) return resolve(this.options.rootDir ?? defaultPluginDataRoot());
    this.ephemeralRoot ??= join(tmpdir(), `xacpx-plugin-data-${randomUUID()}`);
    return this.ephemeralRoot;
  }

  create(pluginId: string): PluginStorageHandle {
    const dataDir = storageTarget(this.rootDir(), pluginId);
    const storage = new PluginStorageImpl(pluginId, dataDir, this.ephemeral, () => this.storages.delete(storage));
    this.storages.add(storage);
    return storage;
  }

  storageDir(pluginId: string): string {
    return storageTarget(this.rootDir(), pluginId);
  }

  inspect(pluginId: string): Promise<PluginStorageInspection> {
    return inspectPluginStorage(this.rootDir(), pluginId);
  }

  async purge(pluginId: string): Promise<void> {
    assertPluginId(pluginId);
    for (const storage of this.storages) if (storage.pluginId === pluginId) storage.close();
    await purgePluginStorage(this.rootDir(), pluginId);
  }

  async dispose(): Promise<void> {
    for (const storage of [...this.storages]) storage.close();
    this.storages.clear();
    if (this.ephemeralRoot) {
      const root = this.ephemeralRoot;
      this.ephemeralRoot = undefined;
      // Windows may release SQLite file handles a few hundred ms after close().
      await removeWithRetry(root, true);
    }
  }
}

/**
 * Wave 4A (ARCH-004 section 2.3): one-time copy of a fragment's plugin
 * data into its consolidated domain directory, before the domain first
 * mounts. Same guard as the Wave 2B team migration: copy only while the
 * target directory is empty, never delete or move the legacy directory
 * (rollback-safe), missing sources pass through. `sources` are storage-
 * root-relative paths (`<legacyId>` for a whole directory, whose contents
 * land in the domain root, or `<legacyId>/<rest>` landing at `<rest>`).
 * SQLite sidecars (`-wal`/`-shm`) travel with their database file.
 */
export type LegacyPluginDataCopyResult = "copied" | "target-nonempty" | "nothing-to-copy";

export function ensureLegacyPluginDataCopied(input: {
  sourceRoot: string;
  targetRoot: string;
  domainId: string;
  sources: readonly string[];
}): LegacyPluginDataCopyResult {
  const targetDir = storageTarget(input.targetRoot, input.domainId);
  if (existsSync(targetDir) && readdirSync(targetDir).length > 0) return "target-nonempty";
  let copied = false;
  const copyPath = (from: string, to: string): void => {
    if (!existsSync(from) || lstatSync(from).isSymbolicLink()) return;
    mkdirSync(dirname(to), { recursive: true });
    cpSync(from, to, { recursive: true });
    copied = true;
  };
  for (const source of input.sources) {
    const segments = source.split("/").filter(Boolean);
    if (segments.length === 0) continue;
    const from = join(input.sourceRoot, ...segments);
    const to = segments.length === 1
      ? targetDir
      : join(targetDir, ...segments.slice(1));
    copyPath(from, to);
    if (segments.length > 1 && lstatSync(from, { throwIfNoEntry: false })?.isFile()) {
      for (const suffix of ["-wal", "-shm"]) copyPath(`${from}${suffix}`, `${to}${suffix}`);
    }
  }
  return copied ? "copied" : "nothing-to-copy";
}
