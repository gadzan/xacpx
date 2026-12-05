import { randomUUID } from "node:crypto";

import type { AcpClientFactory } from "../../../acp/native-acp-runtime";
import { RuntimeSession, type RuntimeSessionHost } from "./runtime-session";
import { RuntimeSessionTeardownPendingError } from "./runtime-session-errors";

interface SessionEntry {
  client: RuntimeSession;
  physicalKey: string;
}

/**
 * In-process owner of RuntimeSession instances.
 *
 * This replaces the former process-per-session worker manager. There is no
 * spawn, no stdio protocol and no durable ownership record: the session is a plain
 * object in the daemon, while its ACP agent remains the only child process.
 * The deletion barrier is still serialized in-process so hard deletes cannot
 * race a live session.
 */
export class RuntimeSessionPool {
  private readonly sessions = new Map<string, SessionEntry>();
  private readonly deleting = new Set<string>();
  private readonly deletionGenerations = new Map<string, string>();

  constructor(
    private readonly host: RuntimeSessionHost,
    private readonly clientFactory?: AcpClientFactory,
    private readonly options: { shutdownWaitMs?: number } = {},
  ) {}

  async acquire(logicalKey: string, physicalKey = logicalKey): Promise<RuntimeSession> {
    const existing = this.sessions.get(logicalKey);
    if (existing?.client.alive && existing.client.lifecycle !== "stopped" && !existing.client.shuttingDown) {
      existing.physicalKey = physicalKey;
      return existing.client;
    }
    if (existing?.client.shuttingDown) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          existing.client.shutdown(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new RuntimeSessionTeardownPendingError(
              `runtime session for "${logicalKey}" is still shutting down`,
            )), this.options.shutdownWaitMs ?? 8_000);
            timer.unref?.();
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
    if (existing) this.sessions.delete(logicalKey);
    const client = new RuntimeSession(logicalKey, this.host, undefined, this.clientFactory);
    this.sessions.set(logicalKey, { client, physicalKey });
    return client;
  }

  get(logicalKey: string): RuntimeSession | undefined {
    return this.sessions.get(logicalKey)?.client;
  }

  deleteSession(logicalKey: string, client?: RuntimeSession): void {
    const entry = this.sessions.get(logicalKey);
    if (!entry) return;
    if (!client || entry.client === client) this.sessions.delete(logicalKey);
  }

  async release(logicalKey: string, client?: RuntimeSession): Promise<void> {
    const entry = this.sessions.get(logicalKey);
    if (!entry) return;
    if (client && entry.client !== client) return;
    if (entry.client.alive && entry.client.lifecycle !== "stopped" && entry.client.lifecycle !== "failed") {
      throw new RuntimeSessionTeardownPendingError(`runtime session for "${logicalKey}" is still live; refusing release`);
    }
    this.sessions.delete(logicalKey);
  }

  isWarm(logicalKey: string): boolean {
    const client = this.sessions.get(logicalKey)?.client;
    return Boolean(
      client
      && client.alive
      && client.isBootstrapVerified
      && (client.lifecycle === "ready" || client.lifecycle === "busy" || client.lifecycle === "idle"),
    );
  }

  list(): RuntimeSession[] {
    return [...this.sessions.values()].map((entry) => entry.client);
  }

  findSiblingPhysicalOwner(physicalKey: string, exceptLogicalKey: string): { logicalKey: string; client: RuntimeSession } | undefined {
    for (const [logicalKey, entry] of this.sessions) {
      if (logicalKey === exceptLogicalKey || entry.physicalKey !== physicalKey) continue;
      if (entry.client.alive && entry.client.lifecycle !== "failed" && entry.client.lifecycle !== "stopped") {
        return { logicalKey, client: entry.client };
      }
    }
    return undefined;
  }

  assertLogicalOwnershipReleased(logicalKey: string): void {
    const client = this.sessions.get(logicalKey)?.client;
    if (client && client.alive && client.lifecycle !== "stopped" && client.lifecycle !== "failed") {
      throw new RuntimeSessionTeardownPendingError(`runtime session for "${logicalKey}" is still live; refusing logical release`);
    }
  }

  async assertOwnershipQuiescent(logicalKey: string, _physicalKey: string, _options?: { allowDeleting?: boolean; selfDischargeWaitMs?: number }): Promise<void> {
    const client = this.sessions.get(logicalKey)?.client;
    if (client && (client.alive || client.lifecycle !== "stopped")) {
      throw new RuntimeSessionTeardownPendingError(`runtime session for "${logicalKey}" is still active (lifecycle: ${client.lifecycle})`);
    }
  }

  async readDeletionBarrier(physicalKey: string): Promise<string | null> {
    return this.deletionGenerations.get(physicalKey) ?? null;
  }

  async claimPhysicalDeletion(physicalKey: string): Promise<{ generation: string; adopted: boolean }> {
    if (this.deleting.has(physicalKey)) {
      throw new RuntimeSessionTeardownPendingError(`physical deletion for "${physicalKey}" is already running in this process`);
    }
    this.deleting.add(physicalKey);
    const generation = randomUUID();
    this.deletionGenerations.set(physicalKey, generation);
    return { generation, adopted: false };
  }

  async revalidatePhysicalDeletion(physicalKey: string, generation: string): Promise<void> {
    if (this.deletionGenerations.get(physicalKey) !== generation) {
      throw new RuntimeSessionTeardownPendingError(`physical deletion barrier for "${physicalKey}" changed before unlink`);
    }
  }

  async retirePhysicalDeletion(physicalKey: string, generation: string): Promise<void> {
    try {
      if (this.deletionGenerations.get(physicalKey) === generation) {
        this.deletionGenerations.delete(physicalKey);
      }
    } finally {
      this.deleting.delete(physicalKey);
    }
  }

  releaseDeletionClaim(physicalKey: string): void {
    this.deleting.delete(physicalKey);
  }

  async shutdownAll(graceMs = 2_000): Promise<void> {
    const entries = [...this.sessions.entries()];
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const results = await Promise.race([
        Promise.allSettled(entries.map(async ([key, entry]) => {
          await entry.client.shutdown();
          await this.release(key, entry.client);
        })),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new RuntimeSessionTeardownPendingError(
            `runtime session shutdown exceeded ${graceMs}ms grace`,
          )), graceMs);
          timer.unref?.();
        }),
      ]);
      const failures = results.flatMap((result, index) => (
        result.status === "rejected" ? [{ key: entries[index]![0], error: result.reason }] : []
      ));
      if (failures.length > 0) {
        throw new RuntimeSessionTeardownPendingError(
          `runtime session shutdown failed for ${failures.map((failure) => `"${failure.key}": ${failure.error instanceof Error ? failure.error.message : String(failure.error)}`).join(", ")}`,
        );
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
