import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

import { coreHomeDir } from "../runtime/core-home";

export interface AcpSessionMessagePart {
  type: string;
  machineToolName?: string;
  [key: string]: unknown;
}

export interface AcpSessionMessage {
  role: "user" | "agent";
  parts: AcpSessionMessagePart[];
  id?: string;
  createdAt?: string;
  [key: string]: unknown;
}

export interface AcpSessionRecord {
  sessionKey: string;
  acpSessionId: string;
  agent: string;
  agentCommand: string | string[];
  cwd: string;
  model?: string;
  effort?: string;
  modeId?: string;
  closed: boolean;
  createdAt: string;
  updatedAt: string;
  messages: AcpSessionMessage[];
}

export type AcpSessionInput = Pick<
  AcpSessionRecord,
  "sessionKey" | "acpSessionId" | "agent" | "agentCommand" | "cwd"
> & Partial<Pick<
  AcpSessionRecord,
  "model" | "effort" | "modeId" | "closed" | "createdAt" | "updatedAt" | "messages"
>>;

/**
 * Canonical xacpx-owned ACP session store root. Every native Runtime and every
 * native-history reader resolves here, so a record written by one process is
 * discoverable by another without a shared index file. Deliberately NOT
 * `~/.acpx/sessions`: that directory belongs to the legacy acpx CLI.
 */
export function defaultAcpStateDir(): string {
  const home = process.env.HOME ?? process.env.USERPROFILE ?? homedir();
  return path.join(coreHomeDir(home), "acp-sessions");
}

/** Small JSON-per-session store. Every mutation lands through tmp + rename. */
export class AcpSessionStore {
  readonly stateDir: string;

  constructor(stateDir: string | { stateDir: string }) {
    this.stateDir = path.resolve(typeof stateDir === "string" ? stateDir : stateDir.stateDir);
  }

  async save(input: AcpSessionInput): Promise<AcpSessionRecord> {
    const existing = await this.load(input.sessionKey);
    const now = new Date().toISOString();
    const record: AcpSessionRecord = {
      ...input,
      agentCommand: Array.isArray(input.agentCommand) ? [...input.agentCommand] : input.agentCommand,
      closed: input.closed ?? existing?.closed ?? false,
      createdAt: input.createdAt ?? existing?.createdAt ?? now,
      updatedAt: input.updatedAt ?? now,
      messages: input.messages ?? existing?.messages ?? [],
    };
    await this.writeRecord(record);
    return record;
  }

  async load(sessionKey: string): Promise<AcpSessionRecord | undefined> {
    const filePath = this.filePath(sessionKey);
    try {
      return JSON.parse(await readFile(filePath, "utf8")) as AcpSessionRecord;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
  }

  async list(): Promise<AcpSessionRecord[]> {
    await mkdir(this.stateDir, { recursive: true });
    const entries = await readdir(this.stateDir, { withFileTypes: true });
    const records: AcpSessionRecord[] = [];
    for (const entry of entries) {
      // Record files are `<sha256>.json`; dotfiles are the store's own atomic
      // temp files and the runtime's delete tombstones, never records.
      if (!entry.isFile() || !entry.name.endsWith(".json") || entry.name.startsWith(".")) continue;
      records.push(JSON.parse(await readFile(path.join(this.stateDir, entry.name), "utf8")) as AcpSessionRecord);
    }
    return records.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }

  async remove(sessionKey: string): Promise<boolean> {
    try {
      await unlink(this.filePath(sessionKey));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  }

  async appendMessage(sessionKey: string, message: AcpSessionMessage): Promise<AcpSessionRecord> {
    const record = await this.load(sessionKey);
    if (!record) throw new Error(`Unknown ACP session: ${sessionKey}`);
    record.messages.push(message);
    record.updatedAt = new Date().toISOString();
    await this.writeRecord(record);
    return record;
  }

  async findByAcpSessionId(acpSessionId: string): Promise<AcpSessionRecord | undefined> {
    for (const record of await this.list()) {
      if (record.acpSessionId === acpSessionId) return record;
    }
    return;
  }

  private filePath(sessionKey: string): string {
    const digest = createHash("sha256").update(sessionKey).digest("hex");
    return path.join(this.stateDir, `${digest}.json`);
  }

  private async writeRecord(record: AcpSessionRecord): Promise<void> {
    await mkdir(this.stateDir, { recursive: true });
    const filePath = this.filePath(record.sessionKey);
    const temporaryPath = path.join(
      this.stateDir,
      `.${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`,
    );
    try {
      await writeFile(temporaryPath, `${JSON.stringify(record, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
      await rename(temporaryPath, filePath);
    } catch (error) {
      await unlink(temporaryPath).catch(() => {});
      throw error;
    }
  }
}
