import { expect, test, describe } from "bun:test";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";

import { AcpSessionStore } from "../../../../../src/acp/acp-session-store";
import { RuntimeEngine, type EngineSessionInput } from "../../../../../src/bridge/engine/runtime-engine";
import { RuntimeWorkerManager, WorkerTeardownPendingError } from "../../../../../src/bridge/engine/runtime/runtime-worker-manager";
import { RuntimeWorkerFence, type RuntimeWorkerFenceRecord } from "../../../../../src/bridge/engine/runtime/runtime-worker-fence";
import { physicalFenceKeyForSession as computePhysicalFenceKey } from "../../../../../src/bridge/engine/runtime/physical-session-identity";
import { windowsJobNameForGeneration } from "../../../../../src/process/windows-job-query";
import type { RuntimeWorkerClientDeps } from "../../../../../src/bridge/engine/runtime/runtime-worker-client";

function recordPath(stateDir: string, sessionKey: string): string {
  return join(stateDir, `${createHash("sha256").update(sessionKey).digest("hex")}.json`);
}

async function seedRecord(stateDir: string, sessionKey: string): Promise<string> {
  await new AcpSessionStore(stateDir).save({
    sessionKey,
    acpSessionId: `acp-${sessionKey}`,
    agent: "codex",
    agentCommand: "codex",
    cwd: "/repo",
    messages: [{ role: "user", parts: [{ type: "text", text: "preserved history" }] }],
  });
  return recordPath(stateDir, sessionKey);
}

const fakeWorkerClientDeps: RuntimeWorkerClientDeps = {
  platform: "win32",
  probeWindowsIdentity: async (pid) => ({ status: "found", identity: { pid, creationDate: "133500000000000000" } }),
  terminateProcessTree: async (target) => {
    try { process.kill(typeof target === "number" ? target : target.pid, "SIGKILL"); } catch {}
    return { rootOutcome: "killed", outcomes: [] };
  },
};

async function withFakeWorker(entry: string): Promise<void> {
  await writeFile(
    entry,
    [
      "let buffer='';",
      "process.stdin.on('data', (d) => {",
      "  buffer += d.toString();",
      "  let idx;",
      "  while ((idx = buffer.indexOf('\\n')) >= 0) {",
      "    const line = buffer.slice(0, idx); buffer = buffer.slice(idx + 1);",
      "    if (!line) continue;",
      "    try { const msg = JSON.parse(line);",
      "      if (msg.method === 'ensure') {",
      "        process.stdout.write(JSON.stringify({ id: msg.id, ok: true, result: { ready: true, sessionKey: msg.params?.sessionKey, acpxRecordId: msg.params?.sessionKey } }) + '\\n');",
      "      } else if (msg.method === 'prompt') {",
      "        process.stdout.write(JSON.stringify({ id: msg.id, event: 'text_delta', payload: { type: 'text_delta', text: 'ok' } }) + '\\n');",
      "        process.stdout.write(JSON.stringify({ id: msg.id, ok: true, result: { result: { status: 'completed' }, finalText: 'ok' } }) + '\\n');",
      "      } else {",
      "        process.stdout.write(JSON.stringify({ id: msg.id, ok: true, result: {} }) + '\\n');",
      "      }",
      "      if (msg.method === 'shutdown') process.exit(0);",
      "    } catch {}",
      "  }",
      "});",
    ].join("\n"),
  );
}


describe("RuntimeWorkerManager assertOwnershipQuiescent & physicalFenceKeyFor", () => {
  test("assertOwnershipQuiescent succeeds when worker is absent and fence is absent", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rt-mgr-fence-"));
    const fenceDir = join(dir, "fences");
    await mkdir(fenceDir, { recursive: true });
    try {
      const entry = join(dir, "fake-worker.mjs");
      await withFakeWorker(entry);
      const manager = new RuntimeWorkerManager({ entryPath: entry, fenceDir, clientDeps: fakeWorkerClientDeps });
      await expect(manager.assertOwnershipQuiescent("logical-1", "physical-1")).resolves.toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  test("assertOwnershipQuiescent throws WorkerTeardownPendingError when worker is active", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rt-mgr-fence-"));
    const fenceDir = join(dir, "fences");
    await mkdir(fenceDir, { recursive: true });
    try {
      const entry = join(dir, "fake-worker.mjs");
      await withFakeWorker(entry);
      const manager = new RuntimeWorkerManager({ entryPath: entry, fenceDir, clientDeps: fakeWorkerClientDeps });
      const worker = await manager.acquire("logical-active", "physical-1");
      await worker.request("ensure", {});
      await expect(manager.assertOwnershipQuiescent("logical-active", "physical-1")).rejects.toThrow(
        WorkerTeardownPendingError,
      );
      await manager.shutdownAll();
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  test("assertOwnershipQuiescent throws WorkerTeardownPendingError when fence is present and not discharged", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rt-mgr-fence-"));
    const fenceDir = join(dir, "fences");
    await mkdir(fenceDir, { recursive: true });
    try {
      const entry = join(dir, "fake-worker.mjs");
      await withFakeWorker(entry);
      const manager = new RuntimeWorkerManager({ entryPath: entry, fenceDir, clientDeps: fakeWorkerClientDeps });
      const fence = new RuntimeWorkerFence(fenceDir);
      await fence.write({
        kind: "runtime-worker-owner",
        logicalSessionId: "physical-active",
        generation: "gen-1",
        pid: 12345,
        creationDate: null,
        bootstrapVerified: true,
        phase: "admitted",
        startedAt: new Date().toISOString(),
        agent: "runtime-worker",
      });

      await expect(manager.assertOwnershipQuiescent("logical-1", "physical-active")).rejects.toThrow(
        WorkerTeardownPendingError,
      );
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  test("POSIX: a stale owned fence with a gone owner discharges and unblocks hard delete", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rt-mgr-fence-"));
    const fenceDir = join(dir, "fences");
    await mkdir(fenceDir, { recursive: true });
    try {
      const entry = join(dir, "fake-worker.mjs");
      await withFakeWorker(entry);
      const fence = new RuntimeWorkerFence(fenceDir);
      await fence.write({
        kind: "runtime-worker-owner",
        logicalSessionId: "physical-stale",
        generation: "gen-stale",
        pid: 424242,
        creationDate: null,
        bootstrapVerified: false,
        phase: "owned",
        startedAt: new Date().toISOString(),
        agent: "runtime-worker",
      });
      // Deterministic probe, not a real child pid: a non-detached child shares
      // the parent's process group, so kill(-pid, 0) would return ESRCH whether
      // the child is alive or dead — that would make this test vacuous. The
      // real-ESRCH path is covered by the detached-child case below.
      const manager = new RuntimeWorkerManager({
        entryPath: entry,
        fenceDir,
        clientDeps: { platform: "linux", probeProcessGroup: () => "gone" as const },
      });
      await expect(manager.assertOwnershipQuiescent("logical-stale", "physical-stale", {
        allowDeleting: true,
        selfDischargeWaitMs: 0,
      })).resolves.toBeUndefined();
      // The stale fence is retired off disk, not just skipped in memory.
      expect((await fence.read("physical-stale")).kind).toBe("absent");
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  test("POSIX: a stale owned fence with a real dead process group discharges via ESRCH", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rt-mgr-fence-"));
    const fenceDir = join(dir, "fences");
    await mkdir(fenceDir, { recursive: true });
    try {
      const entry = join(dir, "fake-worker.mjs");
      await withFakeWorker(entry);
      // Detached so the child owns its process group: kill(-pid, 0) proves the
      // group gone only after the child actually exits and is reaped.
      const deadPid = await new Promise<number>((resolve, reject) => {
        const child = spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore", detached: true });
        const pid = child.pid;
        if (pid === undefined) { reject(new Error("no child pid")); return; }
        child.unref();
        child.on("exit", () => resolve(pid));
        child.on("error", reject);
      });
      const fence = new RuntimeWorkerFence(fenceDir);
      await fence.write({
        kind: "runtime-worker-owner",
        logicalSessionId: "physical-stale",
        generation: "gen-stale",
        pid: deadPid,
        creationDate: null,
        bootstrapVerified: false,
        phase: "owned",
        startedAt: new Date().toISOString(),
        agent: "runtime-worker",
      });
      const manager = new RuntimeWorkerManager({ entryPath: entry, fenceDir, clientDeps: { platform: "linux" } });
      await expect(manager.assertOwnershipQuiescent("logical-stale", "physical-stale", {
        allowDeleting: true,
        selfDischargeWaitMs: 0,
      })).resolves.toBeUndefined();
      expect((await fence.read("physical-stale")).kind).toBe("absent");
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  test("POSIX: a live owner keeps refusing and the fence stays on disk", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rt-mgr-fence-"));
    const fenceDir = join(dir, "fences");
    await mkdir(fenceDir, { recursive: true });
    try {
      const entry = join(dir, "fake-worker.mjs");
      await withFakeWorker(entry);
      const fence = new RuntimeWorkerFence(fenceDir);
      await fence.write({
        kind: "runtime-worker-owner",
        logicalSessionId: "physical-live",
        generation: "gen-live",
        pid: 424243,
        creationDate: null,
        bootstrapVerified: false,
        phase: "owned",
        startedAt: new Date().toISOString(),
        agent: "runtime-worker",
      });
      const manager = new RuntimeWorkerManager({
        entryPath: entry,
        fenceDir,
        clientDeps: { platform: "linux", probeProcessGroup: () => "alive" as const },
      });
      await expect(manager.assertOwnershipQuiescent("logical-live", "physical-live", {
        allowDeleting: true,
        selfDischargeWaitMs: 0,
      })).rejects.toThrow(WorkerTeardownPendingError);
      expect((await fence.read("physical-live")).kind).toBe("present");
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  test("a deleting fence is never discharged by the quiescence probe", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rt-mgr-fence-"));
    const fenceDir = join(dir, "fences");
    await mkdir(fenceDir, { recursive: true });
    try {
      const entry = join(dir, "fake-worker.mjs");
      await withFakeWorker(entry);
      const fence = new RuntimeWorkerFence(fenceDir);
      await fence.write({
        kind: "runtime-worker-owner",
        logicalSessionId: "physical-deleting",
        generation: "gen-deleting",
        pid: 424244,
        creationDate: null,
        bootstrapVerified: false,
        phase: "deleting",
        startedAt: new Date().toISOString(),
        agent: "runtime-worker",
      });
      // Even a gone-owner probe must not touch the in-flight delete barrier.
      const manager = new RuntimeWorkerManager({
        entryPath: entry,
        fenceDir,
        clientDeps: { platform: "linux", probeProcessGroup: () => "gone" as const },
      });
      await expect(manager.assertOwnershipQuiescent("logical-deleting", "physical-deleting", {
        selfDischargeWaitMs: 0,
      })).rejects.toThrow(WorkerTeardownPendingError);
      expect((await fence.read("physical-deleting")).kind).toBe("present");
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  test("an admitted fence with a gone pid still refuses (may have adapter descendants)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rt-mgr-fence-"));
    const fenceDir = join(dir, "fences");
    await mkdir(fenceDir, { recursive: true });
    try {
      const entry = join(dir, "fake-worker.mjs");
      await withFakeWorker(entry);
      const fence = new RuntimeWorkerFence(fenceDir);
      await fence.write({
        kind: "runtime-worker-owner",
        logicalSessionId: "physical-admitted",
        generation: "gen-admitted",
        pid: 424245,
        creationDate: null,
        bootstrapVerified: true,
        phase: "admitted",
        startedAt: new Date().toISOString(),
        agent: "runtime-worker",
      });
      // No generation-bound Job evidence means no containment proof: POSIX
      // never publishes "admitted", so such a record is fabricated or foreign
      // and the manager keeps the P1-12 fail-closed pin.
      const manager = new RuntimeWorkerManager({
        entryPath: entry,
        fenceDir,
        clientDeps: { platform: "linux", probeProcessGroup: () => "gone" as const },
      });
      await expect(manager.assertOwnershipQuiescent("logical-admitted", "physical-admitted", {
        allowDeleting: true,
        selfDischargeWaitMs: 0,
      })).rejects.toThrow(WorkerTeardownPendingError);
      expect((await fence.read("physical-admitted")).kind).toBe("present");
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  test("Windows: a stale admitted fence is discharged once supervisor, worker and Job are proven gone", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rt-mgr-fence-"));
    const fenceDir = join(dir, "fences");
    await mkdir(fenceDir, { recursive: true });
    try {
      const entry = join(dir, "fake-worker.mjs");
      await withFakeWorker(entry);
      const fence = new RuntimeWorkerFence(fenceDir);
      const generation = "c3e656a0-aee8-46ee-ace9-66658efc9b26";
      // Exactly what a hard host kill leaves behind: the worker never reached
      // its EOF gate, so the durable fence stays "admitted" while every
      // process and the generation-bound Job are gone.
      await fence.write({
        kind: "runtime-worker-owner",
        logicalSessionId: "physical-admitted",
        generation,
        pid: 424245,
        creationDate: "134374955039010012",
        bootstrapVerified: true,
        phase: "admitted",
        startedAt: new Date().toISOString(),
        agent: "runtime-worker",
        jobName: windowsJobNameForGeneration(generation)!,
        jobAttested: true,
        supervisorPid: 424246,
        supervisorCreationDate: "134374955005369909",
      });
      const manager = new RuntimeWorkerManager({
        entryPath: entry,
        fenceDir,
        clientDeps: {
          platform: "win32",
          probeWindowsIdentity: async () => ({ status: "missing" }),
          querySupervisorContainment: async () => "absent",
        },
      });
      await expect(manager.assertOwnershipQuiescent("logical-admitted", "physical-admitted", {
        allowDeleting: true,
        selfDischargeWaitMs: 0,
      })).resolves.toBeUndefined();
      expect((await fence.read("physical-admitted")).kind).toBe("absent");
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  test("Windows: an admitted fence whose Job still holds processes keeps refusing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rt-mgr-fence-"));
    const fenceDir = join(dir, "fences");
    await mkdir(fenceDir, { recursive: true });
    try {
      const entry = join(dir, "fake-worker.mjs");
      await withFakeWorker(entry);
      const fence = new RuntimeWorkerFence(fenceDir);
      const generation = "2ca2e989-988a-4f67-9c43-0b5017c424aa";
      await fence.write({
        kind: "runtime-worker-owner",
        logicalSessionId: "physical-admitted-live-job",
        generation,
        pid: 424247,
        creationDate: "134374955039010013",
        bootstrapVerified: true,
        phase: "admitted",
        startedAt: new Date().toISOString(),
        agent: "runtime-worker",
        jobName: windowsJobNameForGeneration(generation)!,
        jobAttested: true,
        supervisorPid: 424248,
        supervisorCreationDate: "134374955005369910",
      });
      const manager = new RuntimeWorkerManager({
        entryPath: entry,
        fenceDir,
        clientDeps: {
          platform: "win32",
          probeWindowsIdentity: async () => ({ status: "missing" }),
          querySupervisorContainment: async () => "active",
        },
      });
      await expect(manager.assertOwnershipQuiescent("logical-admitted", "physical-admitted-live-job", {
        allowDeleting: true,
        selfDischargeWaitMs: 0,
      })).rejects.toThrow(/present and not discharged \(phase: admitted/);
      expect((await fence.read("physical-admitted-live-job")).kind).toBe("present");
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  test("Windows: an admitted fence without Job evidence keeps refusing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rt-mgr-fence-"));
    const fenceDir = join(dir, "fences");
    await mkdir(fenceDir, { recursive: true });
    try {
      const entry = join(dir, "fake-worker.mjs");
      await withFakeWorker(entry);
      const fence = new RuntimeWorkerFence(fenceDir);
      await fence.write({
        kind: "runtime-worker-owner",
        logicalSessionId: "physical-admitted-no-job",
        generation: "gen-admitted-no-job",
        pid: 424249,
        creationDate: "134374955039010014",
        bootstrapVerified: true,
        phase: "admitted",
        startedAt: new Date().toISOString(),
        agent: "runtime-worker",
      });
      const manager = new RuntimeWorkerManager({
        entryPath: entry,
        fenceDir,
        clientDeps: { platform: "win32", probeWindowsIdentity: async () => ({ status: "missing" }) },
      });
      await expect(manager.assertOwnershipQuiescent("logical-admitted", "physical-admitted-no-job", {
        allowDeleting: true,
        selfDischargeWaitMs: 0,
      })).rejects.toThrow(/present and not discharged \(phase: admitted/);
      expect((await fence.read("physical-admitted-no-job")).kind).toBe("present");
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  test("assertOwnershipQuiescent throws WorkerTeardownPendingError when fence is unreadable", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rt-mgr-fence-"));
    const fenceDir = join(dir, "fences");
    await mkdir(fenceDir, { recursive: true });
    try {
      const entry = join(dir, "fake-worker.mjs");
      await withFakeWorker(entry);
      const manager = new RuntimeWorkerManager({ entryPath: entry, fenceDir, clientDeps: fakeWorkerClientDeps });
      await writeFile(join(fenceDir, "physical-corrupt.json"), "invalid json content");

      await expect(manager.assertOwnershipQuiescent("logical-1", "physical-corrupt")).rejects.toThrow(
        WorkerTeardownPendingError,
      );
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  test("assertOwnershipQuiescent retires discharged fence and resolves", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rt-mgr-fence-"));
    const fenceDir = join(dir, "fences");
    await mkdir(fenceDir, { recursive: true });
    try {
      const entry = join(dir, "fake-worker.mjs");
      await withFakeWorker(entry);
      const manager = new RuntimeWorkerManager({ entryPath: entry, fenceDir, clientDeps: fakeWorkerClientDeps });
      const fence = new RuntimeWorkerFence(fenceDir);
      await fence.write({
        kind: "runtime-worker-owner",
        logicalSessionId: "physical-discharged",
        generation: "gen-1",
        pid: 12345,
        creationDate: null,
        bootstrapVerified: true,
        phase: "discharged",
        startedAt: new Date().toISOString(),
        agent: "runtime-worker",
      });

      await expect(manager.assertOwnershipQuiescent("logical-1", "physical-discharged")).resolves.toBeUndefined();
      expect(await fence.read("physical-discharged")).toEqual({ kind: "absent" });
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  test("physicalFenceKeyFor returns mapping when acquired and undefined after release", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rt-mgr-fence-"));
    const fenceDir = join(dir, "fences");
    await mkdir(fenceDir, { recursive: true });
    try {
      const entry = join(dir, "fake-worker.mjs");
      await withFakeWorker(entry);
      const manager = new RuntimeWorkerManager({ entryPath: entry, fenceDir, clientDeps: fakeWorkerClientDeps });
      expect(manager.physicalFenceKeyFor("logical-1")).toBeUndefined();
      const worker = await manager.acquire("logical-1", "phys-key-1");
      await worker.request("ensure", {});
      expect(manager.physicalFenceKeyFor("logical-1")).toBe("phys-key-1");
      await worker.shutdown();
      await manager.release("logical-1", worker);
      expect(manager.physicalFenceKeyFor("logical-1")).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
});

describe("RuntimeEngine G4 physical fence delete quiescence", () => {
  test("fresh Host + physical admitted fence + no logical worker => delete rejects and record untouched", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rt-g4-fence-fresh-"));
    const sessionsDir = join(dir, ".acpx", "sessions");
    const fenceDir = join(dir, ".acpx", "worker-fences");
    await mkdir(sessionsDir, { recursive: true });
    await mkdir(fenceDir, { recursive: true });

    const sessionInput: EngineSessionInput = {
      agent: "codex",
      cwd: "/repo",
      name: "fresh-host-session",
      logicalSessionId: "logical-fresh-1",
    };

    try {
      const entry = join(dir, "fake-worker.mjs");
      await withFakeWorker(entry);

      const recordFile = await seedRecord(sessionsDir, sessionInput.name);

      const physicalKey = computePhysicalFenceKey(sessionInput);
      const fence = new RuntimeWorkerFence(fenceDir);
      await fence.write({
        kind: "runtime-worker-owner",
        logicalSessionId: physicalKey,
        generation: "dead-host-gen",
        pid: 99999,
        creationDate: null,
        bootstrapVerified: true,
        phase: "admitted",
        startedAt: new Date().toISOString(),
        agent: "runtime-worker",
      });

      // Fresh Host instance with no in-memory worker
      const engine = new RuntimeEngine({
        workerClientDeps: fakeWorkerClientDeps,
        workerEntryPath: entry,
        stateDir: sessionsDir,
        fenceDir,
        workerQuiescenceTimeoutMs: 100,
        permissionMode: "approve-all",
      });

      // Delete MUST reject because physical fence is undischarged
      await expect(engine.deleteSession(sessionInput)).rejects.toMatchObject({
        code: "RUNTIME_WORKER_TEARDOWN_PENDING",
      });

      // Record on disk MUST remain untouched
      const content = await readFile(recordFile, "utf-8");
      expect(JSON.parse(content)).toMatchObject({
        sessionKey: sessionInput.name,
        cwd: sessionInput.cwd,
        agentCommand: sessionInput.agent,
        messages: [{ role: "user", parts: [{ type: "text", text: "preserved history" }] }],
      });

      await engine.shutdown();
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  test("fresh Host + stale admitted fence proven gone (Job absent) => delete succeeds", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rt-g4-fence-stale-admitted-"));
    const sessionsDir = join(dir, ".acpx", "sessions");
    const fenceDir = join(dir, ".acpx", "worker-fences");
    await mkdir(sessionsDir, { recursive: true });
    await mkdir(fenceDir, { recursive: true });

    const sessionInput: EngineSessionInput = {
      agent: "codex",
      cwd: "/repo",
      name: "stale-admitted-session",
      logicalSessionId: "logical-stale-admitted-1",
    };

    try {
      const entry = join(dir, "fake-worker.mjs");
      await withFakeWorker(entry);

      const recordFile = await seedRecord(sessionsDir, sessionInput.name);

      // The reported production shape: a hard host kill left the fence in
      // "admitted" with its worker + supervisor births recorded, while the
      // generation-bound Job drained with the killed host.
      const physicalKey = computePhysicalFenceKey(sessionInput);
      const fence = new RuntimeWorkerFence(fenceDir);
      const generation = "c3e656a0-aee8-46ee-ace9-66658efc9b26";
      await fence.write({
        kind: "runtime-worker-owner",
        logicalSessionId: physicalKey,
        generation,
        pid: 29396,
        creationDate: "134374955039010012",
        bootstrapVerified: true,
        phase: "admitted",
        startedAt: new Date().toISOString(),
        agent: "runtime-worker",
        jobName: windowsJobNameForGeneration(generation)!,
        jobAttested: true,
        supervisorPid: 21500,
        supervisorCreationDate: "134374955005369909",
      });

      const engine = new RuntimeEngine({
        workerClientDeps: {
          platform: "win32",
          probeWindowsIdentity: async () => ({ status: "missing" }),
          querySupervisorContainment: async () => "absent",
          terminateProcessTree: async () => ({ rootOutcome: "gone", outcomes: [] }),
        },
        workerEntryPath: entry,
        stateDir: sessionsDir,
        fenceDir,
        workerQuiescenceTimeoutMs: 100,
        permissionMode: "approve-all",
      });

      await expect(engine.deleteSession(sessionInput)).resolves.toEqual({});
      await expect(access(recordFile)).rejects.toThrow();
      expect(await fence.read(physicalKey)).toEqual({ kind: "absent" });
      await engine.shutdown();
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  test("unreadable fence => fail-closed", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rt-g4-fence-unreadable-"));
    const sessionsDir = join(dir, ".acpx", "sessions");
    const fenceDir = join(dir, ".acpx", "worker-fences");
    await mkdir(sessionsDir, { recursive: true });
    await mkdir(fenceDir, { recursive: true });

    const sessionInput: EngineSessionInput = {
      agent: "codex",
      cwd: "/repo",
      name: "corrupt-fence-session",
      logicalSessionId: "logical-corrupt-1",
    };

    try {
      const entry = join(dir, "fake-worker.mjs");
      await withFakeWorker(entry);

      const recordFile = await seedRecord(sessionsDir, sessionInput.name);

      const physicalKey = computePhysicalFenceKey(sessionInput);
      const corruptFenceFile = join(fenceDir, `${encodeURIComponent(physicalKey)}.json`);
      await writeFile(corruptFenceFile, "corrupted { json !!");

      const engine = new RuntimeEngine({
        workerClientDeps: fakeWorkerClientDeps,
        workerEntryPath: entry,
        stateDir: sessionsDir,
        fenceDir,
        workerQuiescenceTimeoutMs: 100,
        permissionMode: "approve-all",
      });

      await expect(engine.deleteSession(sessionInput)).rejects.toMatchObject({
        code: "RUNTIME_WORKER_TEARDOWN_PENDING",
      });
      // Record MUST be untouched
      const content = await readFile(recordFile, "utf-8");
      expect(JSON.parse(content)).toMatchObject({
        sessionKey: sessionInput.name,
        messages: [{ role: "user", parts: [{ type: "text", text: "preserved history" }] }],
      });
      await engine.shutdown();
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  test("discharged => retire + success", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rt-g4-fence-discharged-"));
    const sessionsDir = join(dir, ".acpx", "sessions");
    const fenceDir = join(dir, ".acpx", "worker-fences");
    await mkdir(sessionsDir, { recursive: true });
    await mkdir(fenceDir, { recursive: true });

    const sessionInput: EngineSessionInput = {
      agent: "codex",
      cwd: "/repo",
      name: "discharged-session",
      logicalSessionId: "logical-discharged-1",
    };

    try {
      const entry = join(dir, "fake-worker.mjs");
      await withFakeWorker(entry);

      const recordFile = await seedRecord(sessionsDir, sessionInput.name);

      const physicalKey = computePhysicalFenceKey(sessionInput);
      const fence = new RuntimeWorkerFence(fenceDir);
      await fence.write({
        kind: "runtime-worker-owner",
        logicalSessionId: physicalKey,
        generation: "old-discharged-gen",
        pid: 88888,
        creationDate: null,
        bootstrapVerified: true,
        phase: "discharged",
        startedAt: new Date().toISOString(),
        agent: "runtime-worker",
      });

      const engine = new RuntimeEngine({
        workerClientDeps: fakeWorkerClientDeps,
        workerEntryPath: entry,
        stateDir: sessionsDir,
        fenceDir,
        workerQuiescenceTimeoutMs: 100,
        permissionMode: "approve-all",
      });

      // Discharged fence is retired and deleteSession succeeds
      await expect(engine.deleteSession(sessionInput)).resolves.toEqual({});

      // Record file is deleted
      await expect(access(recordFile)).rejects.toThrow();

      // Fence file is retired (absent)
      expect(await fence.read(physicalKey)).toEqual({ kind: "absent" });

      await engine.shutdown();
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  test("logical!=physical quiescence uses physical key", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rt-g4-fence-diffkey-"));
    const sessionsDir = join(dir, ".acpx", "sessions");
    const fenceDir = join(dir, ".acpx", "worker-fences");
    await mkdir(sessionsDir, { recursive: true });
    await mkdir(fenceDir, { recursive: true });

    const sessionInput: EngineSessionInput = {
      agent: "codex",
      cwd: "/repo",
      name: "named-session-123",
      logicalSessionId: "uuid-arbitrary-logical-id-999",
    };

    try {
      const entry = join(dir, "fake-worker.mjs");
      await withFakeWorker(entry);

      const recordFile = await seedRecord(sessionsDir, sessionInput.name);

      const physicalKey = computePhysicalFenceKey(sessionInput);
      expect(physicalKey).not.toBe(sessionInput.logicalSessionId);

      const fence = new RuntimeWorkerFence(fenceDir);
      // Write admitted fence under PHYSICAL key
      await fence.write({
        kind: "runtime-worker-owner",
        logicalSessionId: physicalKey,
        generation: "gen-diff",
        pid: 77777,
        creationDate: null,
        bootstrapVerified: true,
        phase: "admitted",
        startedAt: new Date().toISOString(),
        agent: "runtime-worker",
      });

      const engine = new RuntimeEngine({
        workerClientDeps: fakeWorkerClientDeps,
        workerEntryPath: entry,
        stateDir: sessionsDir,
        fenceDir,
        workerQuiescenceTimeoutMs: 100,
        permissionMode: "approve-all",
      });

      // Delete checks physical key -> rejects because physical fence is admitted
      await expect(engine.deleteSession(sessionInput)).rejects.toMatchObject({
        code: "RUNTIME_WORKER_TEARDOWN_PENDING",
      });
      // Record is untouched
      const content = await readFile(recordFile, "utf-8");
      expect(JSON.parse(content)).toMatchObject({
        sessionKey: sessionInput.name,
        cwd: sessionInput.cwd,
        agentCommand: sessionInput.agent,
        messages: [{ role: "user", parts: [{ type: "text", text: "preserved history" }] }],
      });
      await engine.shutdown();
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  test("two aliases same physical => sibling blocks delete", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rt-g4-fence-aliases-"));
    const sessionsDir = join(dir, ".acpx", "sessions");
    const fenceDir = join(dir, ".acpx", "worker-fences");
    await mkdir(sessionsDir, { recursive: true });
    await mkdir(fenceDir, { recursive: true });

    const sibling1: EngineSessionInput = {
      agent: "codex",
      cwd: "/repo",
      name: "shared-physical-session",
      logicalSessionId: "alias-worker-1",
    };

    const sibling2: EngineSessionInput = {
      agent: "codex",
      cwd: "/repo",
      name: "shared-physical-session",
      logicalSessionId: "alias-worker-2",
    };

    try {
      const entry = join(dir, "fake-worker.mjs");
      await withFakeWorker(entry);

      const recordFile = await seedRecord(sessionsDir, sibling1.name);

      const engine = new RuntimeEngine({
        workerClientDeps: fakeWorkerClientDeps,
        workerEntryPath: entry,
        stateDir: sessionsDir,
        fenceDir,
        workerQuiescenceTimeoutMs: 100,
        permissionMode: "approve-all",
      });

      // Sibling 1 ensures/prompts -> spawns worker, creates admitted physical fence
      const promptResult = await engine.prompt({ ...sibling1, text: "hello" });
      expect(promptResult.text).toBe("ok");

      // Physical fence is now on disk for the shared physical identity
      const physicalKey = computePhysicalFenceKey(sibling1);
      const fence = new RuntimeWorkerFence(fenceDir);
      const fenceRead = await fence.read(physicalKey);
      expect(fenceRead.kind).toBe("present");
      if (fenceRead.kind === "present") {
        expect(fenceRead.record.phase).toMatch(/owned|admitted/);
      }
      // Now Sibling 2 (which has no in-memory worker for "alias-worker-2") attempts to deleteSession
      await expect(engine.deleteSession(sibling2)).rejects.toMatchObject({
        code: "RUNTIME_WORKER_TEARDOWN_PENDING",
      });

      // Shared record file is STILL present on disk
      const content = await readFile(recordFile, "utf-8");
      expect(JSON.parse(content)).toMatchObject({
        sessionKey: sibling1.name,
        cwd: sibling1.cwd,
        agentCommand: sibling1.agent,
        messages: [{ role: "user", parts: [{ type: "text", text: "preserved history" }] }],
      });
      await engine.shutdown();
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  test("releaseLogicalSession drops alias state but keeps the shared physical record", async () => {
      const dir = await mkdtemp(join(tmpdir(), "rt-g4-release-alias-"));
      const sessionsDir = join(dir, ".acpx", "sessions");
      const fenceDir = join(dir, ".acpx", "worker-fences");
      const queueDir = join(dir, ".acpx", "runtime-queue");
      await mkdir(sessionsDir, { recursive: true });
      await mkdir(fenceDir, { recursive: true });
      await mkdir(queueDir, { recursive: true });

      const sibling1: EngineSessionInput = {
        agent: "codex",
        cwd: "/repo",
        name: "shared-physical-session",
        logicalSessionId: "alias-worker-1",
      };
      const sibling2: EngineSessionInput = {
        agent: "codex",
        cwd: "/repo",
        name: "shared-physical-session",
        logicalSessionId: "alias-worker-2",
      };

      try {
        const entry = join(dir, "fake-worker.mjs");
        await withFakeWorker(entry);

        const recordFile = await seedRecord(sessionsDir, sibling1.name);

        const engine = new RuntimeEngine({
          workerClientDeps: fakeWorkerClientDeps,
          workerEntryPath: entry,
          stateDir: sessionsDir,
          fenceDir,
          queueDir,
          workerQuiescenceTimeoutMs: 100,
          permissionMode: "approve-all",
          // TTL fully disabled: the chain must succeed without any idle reap.
          idleTtlMs: 0,
        });
        const manager: any = (engine as any).manager;
        const store = (engine as any).getQueueStore();

        // Warm A and seed A's own queue journal directly (store layer only —
        // no drain kick, so the journal is deterministically present).
        const promptResult = await engine.prompt({ ...sibling1, text: "hello" });
        expect(promptResult.text).toBe("ok");
        const oldPid: number = manager.get("alias-worker-1").ref.pid;
        await store.enqueue("alias-worker-1", {
          messageId: "m-a1",
          text: "queued-a",
          mode: "queue",
        });
        expect(await store.hasPending("alias-worker-1")).toBe(true);

        // Release A's logical alias: worker/mapping/journal gone, shared
        // physical record and history untouched, fence retired.
        await engine.releaseLogicalSession(sibling1);
        expect(manager.get("alias-worker-1")).toBeUndefined();
        expect(manager.physicalFenceKeyFor("alias-worker-1")).toBeUndefined();
        expect(await store.hasPending("alias-worker-1")).toBe(false);
        try {
          process.kill(oldPid, 0);
          expect.unreachable("old worker process must be dead after release");
        } catch {
          // ESRCH: dead as required.
        }
        expect(JSON.parse(await readFile(recordFile, "utf-8"))).toMatchObject({
          sessionKey: sibling1.name,
          cwd: sibling1.cwd,
          agentCommand: sibling1.agent,
          messages: [{ role: "user", parts: [{ type: "text", text: "preserved history" }] }],
        });
        const physicalKey = computePhysicalFenceKey(sibling1);
        const fence = new RuntimeWorkerFence(fenceDir);
        expect((await fence.read(physicalKey)).kind).toBe("absent");

        // B remains fully usable on the same physical record.
        const promptB = await engine.prompt({ ...sibling2, text: "hello" });
        expect(promptB.text).toBe("ok");
        const newPid: number = manager.get("alias-worker-2").ref.pid;
        expect(newPid).not.toBe(oldPid);

        // Last-alias hard delete removes everything: record, fence, workers.
        await engine.deleteSession(sibling2);
        expect(manager.workers().length).toBe(0);
        await expect(access(recordFile)).rejects.toThrow();
        expect((await fence.read(physicalKey)).kind).toBe("absent");
        await engine.shutdown();
      } finally {
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      }
    });

  test("releaseLogicalSession succeeds while a sibling still owns the shared fence", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rt-g4-release-sibling-"));
    const sessionsDir = join(dir, ".acpx", "sessions");
    const fenceDir = join(dir, ".acpx", "worker-fences");
    const queueDir = join(dir, ".acpx", "runtime-queue");
    await mkdir(sessionsDir, { recursive: true });
    await mkdir(fenceDir, { recursive: true });
    await mkdir(queueDir, { recursive: true });

    const sibling1: EngineSessionInput = {
      agent: "codex",
      cwd: "/repo",
      name: "shared-physical-session",
      logicalSessionId: "alias-worker-1",
    };
    const sibling2: EngineSessionInput = {
      agent: "codex",
      cwd: "/repo",
      name: "shared-physical-session",
      logicalSessionId: "alias-worker-2",
    };

    try {
      const entry = join(dir, "fake-worker.mjs");
      await withFakeWorker(entry);

      const recordFile = await seedRecord(sessionsDir, sibling1.name);

      const engine = new RuntimeEngine({
        workerClientDeps: fakeWorkerClientDeps,
        workerEntryPath: entry,
        stateDir: sessionsDir,
        fenceDir,
        queueDir,
        workerQuiescenceTimeoutMs: 100,
        permissionMode: "approve-all",
        idleTtlMs: 0,
      });
      const manager: any = (engine as any).manager;
      const store = (engine as any).getQueueStore();
      const fence = new RuntimeWorkerFence(fenceDir);
      const physicalKey = computePhysicalFenceKey(sibling1);

      // Warm the SIBLING first: it legitimately owns the shared fence.
      const promptB = await engine.prompt({ ...sibling2, text: "hello" });
      expect(promptB.text).toBe("ok");
      const siblingPid: number = manager.get("alias-worker-2").ref.pid;

      // Cold A carries a durable journal. Releasing A must succeed WITHOUT
      // requiring the sibling's fence to disappear — and must not delete
      // queued work before the release is verified (journal assertions run
      // after the verified release, not before).
      await store.enqueue("alias-worker-1", { messageId: "m-a1", text: "queued-a", mode: "queue" });
      expect(await store.hasPending("alias-worker-1")).toBe(true);
      await engine.releaseLogicalSession(sibling1);
      expect(manager.get("alias-worker-1")).toBeUndefined();
      expect(manager.physicalFenceKeyFor("alias-worker-1")).toBeUndefined();
      expect(await store.hasPending("alias-worker-1")).toBe(false);
      // Sibling untouched: still alive, still owns the admitted fence, and
      // the shared physical record is intact.
      expect(manager.get("alias-worker-2")?.ref.pid).toBe(siblingPid);
      const fenceRead = await fence.read(physicalKey);
      expect(fenceRead.kind).toBe("present");
      if (fenceRead.kind === "present") {
        expect(fenceRead.record.phase).toMatch(/owned|admitted/);
      }
      expect(JSON.parse(await readFile(recordFile, "utf-8"))).toMatchObject({
        sessionKey: sibling1.name,
        cwd: sibling1.cwd,
        agentCommand: sibling1.agent,
        messages: [{ role: "user", parts: [{ type: "text", text: "preserved history" }] }],
      });
      await engine.shutdown();
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
});
