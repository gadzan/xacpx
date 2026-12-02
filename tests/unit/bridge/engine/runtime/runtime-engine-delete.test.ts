import { expect, spyOn, test } from "bun:test";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { AcpSessionStore, type AcpSessionRecord } from "../../../../../src/acp/acp-session-store";
import { RuntimeEngine, findAcpSessionRecordId } from "../../../../../src/bridge/engine/runtime-engine";
import { RuntimeWorkerFence } from "../../../../../src/bridge/engine/runtime/runtime-worker-fence";
import { RuntimeWorkerManager } from "../../../../../src/bridge/engine/runtime/runtime-worker-manager";
import { physicalFenceKeyForSession } from "../../../../../src/bridge/engine/runtime/physical-session-identity";
import type { RuntimeWorkerClientDeps } from "../../../../../src/bridge/engine/runtime/runtime-worker-client";

const fakeWorkerClientDeps: RuntimeWorkerClientDeps = {
  platform: "win32",
  probeWindowsIdentity: async (pid) => ({ status: "found", identity: { pid, creationDate: "133500000000000000" } }),
  terminateProcessTree: async (target) => {
    try { process.kill(typeof target === "number" ? target : target.pid, "SIGKILL"); } catch {}
    return { rootOutcome: "killed", outcomes: [] };
  },
};

const sessionInput = {
  agent: "codex",
  cwd: "/repo",
  name: "delete-test-session",
  logicalSessionId: "uuid-logical-identity-only-never-a-record-id",
};

function recordPath(stateDir: string, sessionKey: string): string {
  return join(stateDir, `${createHash("sha256").update(sessionKey).digest("hex")}.json`);
}

async function seedRecord(
  stateDir: string,
  sessionKey: string,
  overrides: Partial<AcpSessionRecord> = {},
): Promise<AcpSessionRecord> {
  return new AcpSessionStore(stateDir).save({
    sessionKey,
    acpSessionId: `acp-${sessionKey}`,
    agent: "codex",
    agentCommand: "codex",
    cwd: sessionInput.cwd,
    messages: [{ role: "user", parts: [{ type: "text", text: `history for ${sessionKey}` }] }],
    ...overrides,
  });
}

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

test("findAcpSessionRecordId reads native records on disk without spawning workers", async () => {
  const dir = await mkdtemp(join(tmpdir(), "acp-find-"));
  try {
    await seedRecord(dir, "target-session-name");
    expect(await findAcpSessionRecordId("target-session-name", dir)).toEqual({
      kind: "found",
      recordId: "target-session-name",
    });
    expect(await findAcpSessionRecordId("non-existent-session", dir)).toEqual({ kind: "absent" });
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("full delete lifecycle: ensure → prompt → freeWarm → close → hard delete removes record and messages", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rt-del-full-"));
  const sessionsDir = join(dir, "acp-sessions");
  const entry = join(dir, "fake-worker.mjs");
  // The worker entry must exist at construction: the engine only builds its
  // worker manager for a real entry path.
  await withFakeWorker(entry);
  const engine = new RuntimeEngine({ workerClientDeps: fakeWorkerClientDeps, durableRootDir: join(dir, "durable"), workerEntryPath: entry, stateDir: sessionsDir, permissionMode: "approve-all" });
  try {
    const saved = await seedRecord(sessionsDir, sessionInput.name);
    const recordFile = recordPath(sessionsDir, saved.sessionKey);

    const reply = await engine.prompt({ ...sessionInput, text: "hi" });
    expect(reply.text).toBe("ok");
    expect((await engine.isSessionWarm(sessionInput)).warm).toBe(true);

    await engine.freeWarmProcess(sessionInput);
    expect((await engine.isSessionWarm(sessionInput)).warm).toBe(false);
    expect(await new AcpSessionStore(sessionsDir).load(saved.sessionKey)).toEqual(saved);

    // Ordinary close preserves the native record and its history.
    await engine.removeSession(sessionInput);
    const closed = await new AcpSessionStore(sessionsDir).load(saved.sessionKey);
    expect(closed).toBeDefined();
    expect(closed?.messages).toEqual(saved.messages);

    // Hard delete removes the record itself, including its embedded messages.
    await engine.deleteSession(sessionInput);
    await expect(access(recordFile)).rejects.toThrow();
    expect(await new AcpSessionStore(sessionsDir).load(saved.sessionKey)).toBeUndefined();

    // The logical identity is never a record filename.
    await expect(access(recordPath(sessionsDir, sessionInput.logicalSessionId))).rejects.toThrow();
    await expect(engine.deleteSession(sessionInput)).resolves.toEqual({});
  } finally {
    await engine.shutdown();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}, 15_000);

test("deleteRecordFilesStrict retries until the record is confirmed gone", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rt-del-retry-"));
  const sessionsDir = join(dir, "acp-sessions");
  const entry = join(dir, "fake-worker.mjs");
  const engine = new RuntimeEngine({ durableRootDir: join(dir, "durable"), workerEntryPath: entry, stateDir: sessionsDir, permissionMode: "approve-all" });
  const saved = await seedRecord(sessionsDir, "locked-session");
  const originalLoad = AcpSessionStore.prototype.load;
  let loadCalls = 0;
  const loadSpy = spyOn(AcpSessionStore.prototype, "load").mockImplementation(async function (this: AcpSessionStore, sessionKey: string) {
    loadCalls += 1;
    // The first verification still observes the record; the retry must re-read
    // the store rather than treating the successful unlink alone as proof.
    if (loadCalls === 1) return saved;
    return originalLoad.call(this, sessionKey);
  });
  try {
    await withFakeWorker(entry);
    engine["recordIds"].set(sessionInput.logicalSessionId, saved.sessionKey);
    await engine.deleteSession({ ...sessionInput, name: saved.sessionKey });
    expect(loadCalls).toBe(2);
    expect(await originalLoad.call(new AcpSessionStore(sessionsDir), saved.sessionKey)).toBeUndefined();
    await expect(access(recordPath(sessionsDir, saved.sessionKey))).rejects.toThrow();
  } finally {
    loadSpy.mockRestore();
    await engine.shutdown();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("corrupt native store fails lookup and delete closed instead of reporting absence", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rt-del-corrupt-"));
  const sessionsDir = join(dir, "acp-sessions");
  const entry = join(dir, "fake-worker.mjs");
  const engine = new RuntimeEngine({ durableRootDir: join(dir, "durable"), workerEntryPath: entry, stateDir: sessionsDir, permissionMode: "approve-all" });
  try {
    await withFakeWorker(entry);
    await mkdir(sessionsDir, { recursive: true });
    const corruptFile = recordPath(sessionsDir, sessionInput.name);
    await writeFile(corruptFile, "{ invalid json");

    expect(await findAcpSessionRecordId(sessionInput.name, sessionsDir)).toMatchObject({ kind: "failed" });
    await expect(engine.deleteSession(sessionInput)).rejects.toMatchObject({ code: "RUNTIME_INIT_FAILED" });
    expect(await readFile(corruptFile, "utf8")).toBe("{ invalid json");
  } finally {
    await engine.shutdown();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("G4 fail-closed 1: missing stateDir allows idempotent delete success", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rt-del-enoent-"));
  const entry = join(dir, "fake-worker.mjs");
  const engine = new RuntimeEngine({ durableRootDir: join(dir, "durable"), workerEntryPath: entry, stateDir: join(dir, "no-such", "acp-sessions"), permissionMode: "approve-all" });
  try {
    await withFakeWorker(entry);
    await expect(engine.deleteSession(sessionInput)).resolves.toEqual({});
  } finally {
    await engine.shutdown();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("G4 fail-closed 2: unreadable stateDir (non-ENOENT) rejects delete", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rt-del-unreadable-dir-"));
  const stateDirAsFile = join(dir, "acp-sessions");
  const entry = join(dir, "fake-worker.mjs");
  const engine = new RuntimeEngine({ durableRootDir: join(dir, "durable"), workerEntryPath: entry, stateDir: stateDirAsFile, permissionMode: "approve-all" });
  try {
    await withFakeWorker(entry);
    await writeFile(stateDirAsFile, "not-a-directory");
    await expect(engine.deleteSession(sessionInput)).rejects.toMatchObject({ code: "RUNTIME_INIT_FAILED" });
  } finally {
    await engine.shutdown();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("G4 recovery: a failed record removal keeps its tombstone and cached identity for retry", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rt-del-partial-recovery-"));
  const sessionsDir = join(dir, "acp-sessions");
  const entry = join(dir, "fake-worker.mjs");
  const engine = new RuntimeEngine({ durableRootDir: join(dir, "durable"), workerEntryPath: entry, stateDir: sessionsDir, permissionMode: "approve-all" });
  const originalRemove = AcpSessionStore.prototype.remove;
  let removeCalls = 0;
  const removeSpy = spyOn(AcpSessionStore.prototype, "remove").mockImplementation(async function (this: AcpSessionStore, sessionKey: string) {
    removeCalls += 1;
    if (removeCalls === 1) throw Object.assign(new Error("transient removal failure"), { code: "EBUSY" });
    return originalRemove.call(this, sessionKey);
  });
  const saved = await seedRecord(sessionsDir, "partial-session");
  const tombstoneFile = join(sessionsDir, `.xacpx-delete-tombstone-${encodeURIComponent(saved.sessionKey)}.json`);
  try {
    await withFakeWorker(entry);
    await expect(engine.deleteSession({ ...sessionInput, name: saved.sessionKey })).rejects.toThrow(/transient removal failure/);
    expect(await new AcpSessionStore(sessionsDir).load(saved.sessionKey)).toEqual(saved);
    expect(JSON.parse(await readFile(tombstoneFile, "utf8")).recordId).toBe(saved.sessionKey);
    expect(engine["recordIds"].get(sessionInput.logicalSessionId)).toBe(saved.sessionKey);

    // The same engine remembers the physical identity even though disk lookup
    // alone cannot distinguish a missing record from the failed deletion.
    await expect(engine.deleteSession({ ...sessionInput, name: saved.sessionKey })).resolves.toEqual({});
    expect(removeCalls).toBe(2);
    expect(await new AcpSessionStore(sessionsDir).load(saved.sessionKey)).toBeUndefined();
    await expect(access(tombstoneFile)).rejects.toThrow();
  } finally {
    removeSpy.mockRestore();
    await engine.shutdown();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}, 15_000);

test("G4 recovery across restart: tombstone allows cold delete after the record is gone", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rt-del-tombstone-restart-"));
  const sessionsDir = join(dir, "acp-sessions");
  const entry = join(dir, "fake-worker.mjs");
  const engine = new RuntimeEngine({ durableRootDir: join(dir, "durable"), workerEntryPath: entry, stateDir: sessionsDir, permissionMode: "approve-all" });
  try {
    await withFakeWorker(entry);
    await mkdir(sessionsDir, { recursive: true });
    const recordId = "tombstone-rec-2";
    const tombstoneFile = join(sessionsDir, `.xacpx-delete-tombstone-${encodeURIComponent(recordId)}.json`);
    await writeFile(tombstoneFile, JSON.stringify({ logicalSessionId: sessionInput.logicalSessionId, name: "tombstone-session", cwd: sessionInput.cwd, recordId }));

    await expect(engine.deleteSession({ ...sessionInput, name: "tombstone-session" })).resolves.toEqual({});
    await expect(access(tombstoneFile)).rejects.toThrow();
    expect(await new AcpSessionStore(sessionsDir).load(recordId)).toBeUndefined();
  } finally {
    await engine.shutdown();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("G4 transaction 1: tombstone write failure aborts before worker close and leaves the record intact", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rt-del-tomb-write-fail-"));
  const sessionsDir = join(dir, "acp-sessions");
  const closeMarker = join(dir, "worker-received-close.marker");
  const entry = join(dir, "close-check-worker.mjs");
  const saved = await seedRecord(sessionsDir, "tomb-fail-session");
  const tombstoneFile = join(sessionsDir, `.xacpx-delete-tombstone-${encodeURIComponent(saved.sessionKey)}.json`);
  let engine: RuntimeEngine | undefined;
  try {
    await writeFile(entry, [
      "let buffer='';",
      "process.stdin.on('data', (d) => {",
      "  buffer += d.toString();",
      "  let idx;",
      "  while ((idx = buffer.indexOf('\\n')) >= 0) {",
      "    const line = buffer.slice(0, idx); buffer = buffer.slice(idx + 1);",
      "    if (!line) continue;",
      "    try { const msg = JSON.parse(line);",
      `      if (msg.method === 'close') fs.writeFileSync(${JSON.stringify(closeMarker)}, 'closed');`,
      "      process.stdout.write(JSON.stringify({ id: msg.id, ok: true, result: {} }) + '\\n');",
      "      if (msg.method === 'shutdown') process.exit(0);",
      "    } catch {}",
      "  }",
      "});",
    ].join("\n"));
    // A directory at the atomic tombstone target makes rename fail.
    await mkdir(tombstoneFile);
    engine = new RuntimeEngine({ workerClientDeps: fakeWorkerClientDeps, durableRootDir: join(dir, "durable"), workerEntryPath: entry, stateDir: sessionsDir, permissionMode: "approve-all" });
    engine["recordIds"].set(sessionInput.logicalSessionId, saved.sessionKey);
    await engine["manager"]!.acquire(sessionInput.logicalSessionId, physicalFenceKeyForSession({ ...sessionInput, name: saved.sessionKey }));

    await expect(engine.deleteSession({ ...sessionInput, name: saved.sessionKey })).rejects.toMatchObject({ code: "RUNTIME_INIT_FAILED" });
    await expect(access(closeMarker)).rejects.toThrow();
    expect(await new AcpSessionStore(sessionsDir).load(saved.sessionKey)).toEqual(saved);
  } finally {
    await engine?.shutdown();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("G4 transaction 2: the tombstone exists before the worker receives close", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rt-del-tomb-ordering-"));
  const sessionsDir = join(dir, "acp-sessions");
  const observedMarker = join(dir, "tombstone-observed-on-close.json");
  const entry = join(dir, "tomb-ordering-worker.mjs");
  const saved = await seedRecord(sessionsDir, "order-session");
  const tombstoneFile = join(sessionsDir, `.xacpx-delete-tombstone-${encodeURIComponent(saved.sessionKey)}.json`);
  let engine: RuntimeEngine | undefined;
  try {
    await writeFile(entry, [
      "import fs from 'node:fs';",
      "let buffer='';",
      "process.stdin.on('data', (d) => {",
      "  buffer += d.toString();",
      "  let idx;",
      "  while ((idx = buffer.indexOf('\\n')) >= 0) {",
      "    const line = buffer.slice(0, idx); buffer = buffer.slice(idx + 1);",
      "    if (!line) continue;",
      "    try { const msg = JSON.parse(line);",
      "      if (msg.method === 'close') {",
      `        const content = fs.readFileSync(${JSON.stringify(tombstoneFile)}, 'utf8');`,
      `        fs.writeFileSync(${JSON.stringify(observedMarker)}, content, 'utf8');`,
      "      }",
      "      process.stdout.write(JSON.stringify({ id: msg.id, ok: true, result: {} }) + '\\n');",
      "      if (msg.method === 'shutdown') process.exit(0);",
      "    } catch {}",
      "  }",
      "});",
    ].join("\n"));
    engine = new RuntimeEngine({ workerClientDeps: fakeWorkerClientDeps, durableRootDir: join(dir, "durable"), workerEntryPath: entry, stateDir: sessionsDir, permissionMode: "approve-all" });
    engine["recordIds"].set(sessionInput.logicalSessionId, saved.sessionKey);
    await engine["manager"]!.acquire(sessionInput.logicalSessionId, physicalFenceKeyForSession({ ...sessionInput, name: saved.sessionKey }));

    await engine.deleteSession({ ...sessionInput, name: saved.sessionKey });
    expect(JSON.parse(await readFile(observedMarker, "utf8"))).toMatchObject({ recordId: saved.sessionKey, name: saved.sessionKey });
    expect(await new AcpSessionStore(sessionsDir).load(saved.sessionKey)).toBeUndefined();
    await expect(access(tombstoneFile)).rejects.toThrow();
  } finally {
    await engine.shutdown();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("G4 identity 1: deleting session B removes only B's record and messages", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rt-del-multi-ws-"));
  const sessionsDir = join(dir, "acp-sessions");
  const entry = join(dir, "fake-worker.mjs");
  const engine = new RuntimeEngine({ durableRootDir: join(dir, "durable"), workerEntryPath: entry, stateDir: sessionsDir, permissionMode: "approve-all" });
  try {
    await withFakeWorker(entry);
    const recA = await seedRecord(sessionsDir, "backend-a", { cwd: "/repo/a" });
    const recB = await seedRecord(sessionsDir, "backend-b", { cwd: "/repo/b" });

    await expect(engine.deleteSession({ ...sessionInput, logicalSessionId: "session-b-id", name: recB.sessionKey, cwd: recB.cwd })).resolves.toEqual({});
    expect(await new AcpSessionStore(sessionsDir).load(recB.sessionKey)).toBeUndefined();
    expect(await new AcpSessionStore(sessionsDir).load(recA.sessionKey)).toEqual(recA);
  } finally {
    await engine.shutdown();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("G4 identity 3: restart tombstone recovery matches by immutable logicalSessionId", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rt-del-tomb-lid-"));
  const sessionsDir = join(dir, "acp-sessions");
  const entry = join(dir, "fake-worker.mjs");
  const engine = new RuntimeEngine({ durableRootDir: join(dir, "durable"), workerEntryPath: entry, stateDir: sessionsDir, permissionMode: "approve-all" });
  try {
    await withFakeWorker(entry);
    await mkdir(sessionsDir, { recursive: true });
    const tomb1 = join(sessionsDir, ".xacpx-delete-tombstone-rec-tomb-1.json");
    const tomb2 = join(sessionsDir, ".xacpx-delete-tombstone-rec-tomb-2.json");
    await writeFile(tomb1, JSON.stringify({ logicalSessionId: "session-1", name: "common-name", cwd: "/repo/one", recordId: "rec-tomb-1" }));
    await writeFile(tomb2, JSON.stringify({ logicalSessionId: "session-2", name: "common-name", cwd: "/repo/two", recordId: "rec-tomb-2" }));

    await expect(engine.deleteSession({ ...sessionInput, logicalSessionId: "session-2", name: "common-name", cwd: "/repo/two" })).resolves.toEqual({});
    await expect(access(tomb2)).rejects.toThrow();
    await access(tomb1);
  } finally {
    await engine.shutdown();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("G4 identity 4: ambiguous tombstones fail closed and do not delete", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rt-del-tomb-ambig-"));
  const sessionsDir = join(dir, "acp-sessions");
  const entry = join(dir, "fake-worker.mjs");
  const engine = new RuntimeEngine({ durableRootDir: join(dir, "durable"), workerEntryPath: entry, stateDir: sessionsDir, permissionMode: "approve-all" });
  try {
    await withFakeWorker(entry);
    await mkdir(sessionsDir, { recursive: true });
    const tomb1 = join(sessionsDir, ".xacpx-delete-tombstone-rec-dup-1.json");
    const tomb2 = join(sessionsDir, ".xacpx-delete-tombstone-rec-dup-2.json");
    await writeFile(tomb1, JSON.stringify({ name: "legacy-dup", cwd: "/repo/dup", recordId: "rec-dup-1" }));
    await writeFile(tomb2, JSON.stringify({ name: "legacy-dup", cwd: "/repo/dup", recordId: "rec-dup-2" }));

    await expect(engine.deleteSession({ ...sessionInput, name: "legacy-dup", cwd: "/repo/dup" })).rejects.toMatchObject({ code: "RUNTIME_INIT_FAILED" });
    await access(tomb1);
    await access(tomb2);
  } finally {
    await engine.shutdown();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("G4 indeterminate 1: a record with a different cwd is absent and left intact", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rt-del-missing-cwd-"));
  const sessionsDir = join(dir, "acp-sessions");
  const entry = join(dir, "fake-worker.mjs");
  const engine = new RuntimeEngine({ durableRootDir: join(dir, "durable"), workerEntryPath: entry, stateDir: sessionsDir, permissionMode: "approve-all" });
  const saved = await seedRecord(sessionsDir, "backend", { cwd: "/repo/a" });
  try {
    await withFakeWorker(entry);
    await expect(engine.deleteSession({ ...sessionInput, name: saved.sessionKey, cwd: "/repo/b" })).resolves.toEqual({});
    expect(await new AcpSessionStore(sessionsDir).load(saved.sessionKey)).toEqual(saved);
  } finally {
    await engine.shutdown();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("G4 indeterminate 2: a record without matching agent identity is absent and left intact", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rt-del-missing-agent-"));
  const sessionsDir = join(dir, "acp-sessions");
  const entry = join(dir, "fake-worker.mjs");
  const engine = new RuntimeEngine({ durableRootDir: join(dir, "durable"), workerEntryPath: entry, stateDir: sessionsDir, permissionMode: "approve-all" });
  const saved = await seedRecord(sessionsDir, "backend", { agentCommand: "", agent: "" });
  try {
    await withFakeWorker(entry);
    await expect(engine.deleteSession({ ...sessionInput, name: saved.sessionKey, cwd: saved.cwd, agentCommand: "codex" })).resolves.toEqual({});
    expect(await new AcpSessionStore(sessionsDir).load(saved.sessionKey)).toEqual(saved);
  } finally {
    await engine.shutdown();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("G4 indeterminate 3: acpxAgent criterion alone rejects a non-matching native agent", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rt-del-acpx-agent-"));
  const sessionsDir = join(dir, "acp-sessions");
  const entry = join(dir, "fake-worker.mjs");
  const engine = new RuntimeEngine({ durableRootDir: join(dir, "durable"), workerEntryPath: entry, stateDir: sessionsDir, permissionMode: "approve-all" });
  const saved = await seedRecord(sessionsDir, "backend", { cwd: "/repo/b", agent: "claude", agentCommand: "claude" });
  try {
    await withFakeWorker(entry);
    await expect(engine.deleteSession({ ...sessionInput, name: saved.sessionKey, cwd: saved.cwd, acpxAgent: "codex", agentCommand: undefined, rawCommand: undefined })).resolves.toEqual({});
    expect(await new AcpSessionStore(sessionsDir).load(saved.sessionKey)).toEqual(saved);
  } finally {
    await engine.shutdown();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("G4 indeterminate 4: tombstone with different agentCommand is not claimed", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rt-del-tomb-agent-"));
  const sessionsDir = join(dir, "acp-sessions");
  const entry = join(dir, "fake-worker.mjs");
  const engine = new RuntimeEngine({ durableRootDir: join(dir, "durable"), workerEntryPath: entry, stateDir: sessionsDir, permissionMode: "approve-all" });
  try {
    await withFakeWorker(entry);
    await mkdir(sessionsDir, { recursive: true });
    const tombFile = join(sessionsDir, ".xacpx-delete-tombstone-rec-claude.json");
    await writeFile(tombFile, JSON.stringify({ name: "backend", cwd: "/repo/shared", agentCommand: "claude", recordId: "rec-claude-tomb" }));

    await expect(engine.deleteSession({ ...sessionInput, logicalSessionId: undefined, name: "backend", cwd: "/repo/shared", agentCommand: "codex" })).resolves.toEqual({});
    await access(tombFile);
  } finally {
    await engine.shutdown();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("G4 indeterminate 5: tombstone scan non-ENOENT error fails closed", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rt-del-tomb-readdir-fail-"));
  const sessionsDir = join(dir, "acp-sessions-file");
  const entry = join(dir, "fake-worker.mjs");
  const engine = new RuntimeEngine({ durableRootDir: join(dir, "durable"), workerEntryPath: entry, stateDir: sessionsDir, permissionMode: "approve-all" });
  try {
    await withFakeWorker(entry);
    await writeFile(sessionsDir, "not-a-directory");
    await expect(engine.deleteSession({ ...sessionInput, name: "test-session", cwd: "/repo/test" })).rejects.toMatchObject({ code: "RUNTIME_INIT_FAILED" });
  } finally {
    await engine.shutdown();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("G4 indeterminate 6: matching logicalSessionId with corrupt tombstone recordId rejects delete", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rt-del-tomb-bad-recid-"));
  const sessionsDir = join(dir, "acp-sessions");
  const entry = join(dir, "fake-worker.mjs");
  const engine = new RuntimeEngine({ workerEntryPath: entry, stateDir: sessionsDir, permissionMode: "approve-all" });
  const saved = await seedRecord(sessionsDir, "bad-tomb-session");
  const tombFile = join(sessionsDir, ".xacpx-delete-tombstone-bad.json");
  try {
    await withFakeWorker(entry);
    await writeFile(tombFile, JSON.stringify({ logicalSessionId: sessionInput.logicalSessionId, name: saved.sessionKey, cwd: saved.cwd, recordId: "" }));
    await expect(engine.deleteSession({ ...sessionInput, name: saved.sessionKey })).rejects.toMatchObject({ code: "RUNTIME_INIT_FAILED" });
    expect(await new AcpSessionStore(sessionsDir).load(saved.sessionKey)).toEqual(saved);
    await access(tombFile);
  } finally {
    await engine.shutdown();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("G4 barrier: deleteSession adopts a crashed deleter's deleting fence and completes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rt-del-adopt-"));
  const sessionsDir = join(dir, "acp-sessions");
  const fenceDir = join(dir, "fences");
  const queueDir = join(dir, "queue");
  const entry = join(dir, "fake-worker.mjs");
  // The worker entry must exist before construction: the engine only builds a
  // worker manager (and therefore the fence quiescence probe) for a real entry.
  await withFakeWorker(entry);
  const engine = new RuntimeEngine({ workerEntryPath: entry, stateDir: sessionsDir, fenceDir, queueDir, durableRootDir: dir, permissionMode: "approve-all" });
  const input = { agent: "codex", cwd: "/repo", name: "adopt-session", logicalSessionId: "lid-adopt" };
  const saved = await seedRecord(sessionsDir, input.name, { cwd: input.cwd });
  const tombstoneFile = join(sessionsDir, `.xacpx-delete-tombstone-${encodeURIComponent(saved.sessionKey)}.json`);
  const physical = physicalFenceKeyForSession(input);
  const fence = new RuntimeWorkerFence(fenceDir);
  try {
    await withFakeWorker(entry);
    await writeFile(tombstoneFile, JSON.stringify({ logicalSessionId: input.logicalSessionId, name: input.name, cwd: input.cwd, recordId: saved.sessionKey }));
    await fence.claim({ kind: "runtime-worker-owner", logicalSessionId: physical, generation: "gen-crashed", pid: 424242, bootstrapVerified: false, phase: "deleting", startedAt: new Date().toISOString(), agent: "runtime-worker" });

    await expect(engine.deleteSession(input)).resolves.toEqual({});
    expect(await new AcpSessionStore(sessionsDir).load(saved.sessionKey)).toBeUndefined();
    await expect(access(tombstoneFile)).rejects.toThrow();
    expect(await fence.read(physical)).toEqual({ kind: "absent" });
    await expect(engine.deleteSession(input)).resolves.toEqual({});
  } finally {
    await engine.shutdown();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}, 20_000);

test("G4 barrier: successor admission refuses while a deleting fence stands, succeeds after retire", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rt-del-admit-"));
  const sessionsDir = join(dir, "acp-sessions");
  const fenceDir = join(dir, "fences");
  const queueDir = join(dir, "queue");
  const entry = join(dir, "fake-worker.mjs");
  await withFakeWorker(entry);
  const engine = new RuntimeEngine({ workerClientDeps: fakeWorkerClientDeps, workerEntryPath: entry, stateDir: sessionsDir, fenceDir, queueDir, durableRootDir: dir, permissionMode: "approve-all" });
  const base = { agent: "codex", cwd: "/repo", name: "admit-session" };
  const saved = await seedRecord(sessionsDir, base.name, { cwd: base.cwd });
  const physical = physicalFenceKeyForSession({ ...base, logicalSessionId: "lid-old" });
  const fence = new RuntimeWorkerFence(fenceDir);
  try {
    await withFakeWorker(entry);
    await fence.claim({ kind: "runtime-worker-owner", logicalSessionId: physical, generation: "gen-deleter", pid: 424242, bootstrapVerified: false, phase: "deleting", startedAt: new Date().toISOString(), agent: "runtime-worker" });

    await expect(engine.prompt({ ...base, logicalSessionId: "lid-new", text: "hi" })).rejects.toThrow();
    expect(await new AcpSessionStore(sessionsDir).load(saved.sessionKey)).toEqual(saved);
    const blocked = await fence.read(physical);
    expect(blocked.kind).toBe("present");
    if (blocked.kind !== "present") return;
    expect(blocked.record).toMatchObject({ phase: "deleting", generation: "gen-deleter" });

    await fence.retireDeletion(physical, "gen-deleter");
    expect((await engine.prompt({ ...base, logicalSessionId: "lid-new", text: "hi" })).text).toBe("ok");
  } finally {
    await engine.shutdown();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}, 20_000);

test("G4 barrier: no-record delete lifts a crashed tail barrier when no tombstone stands", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rt-del-tail-"));
  const sessionsDir = join(dir, "acp-sessions");
  const fenceDir = join(dir, "fences");
  const queueDir = join(dir, "queue");
  const entry = join(dir, "fake-worker.mjs");
  await withFakeWorker(entry);
  const engine = new RuntimeEngine({ workerEntryPath: entry, stateDir: sessionsDir, fenceDir, queueDir, durableRootDir: dir, permissionMode: "approve-all" });
  const input = { agent: "codex", cwd: "/repo", name: "tail-session", logicalSessionId: "lid-tail" };
  const physical = physicalFenceKeyForSession(input);
  const fence = new RuntimeWorkerFence(fenceDir);
  try {
    await withFakeWorker(entry);
    await fence.claim({ kind: "runtime-worker-owner", logicalSessionId: physical, generation: "gen-tail", pid: 424242, bootstrapVerified: false, phase: "deleting", startedAt: new Date().toISOString(), agent: "runtime-worker" });
    await expect(engine.deleteSession(input)).resolves.toEqual({});
    expect(await fence.read(physical)).toEqual({ kind: "absent" });
  } finally {
    await engine.shutdown();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}, 20_000);

// The deleteSession-level refusal over a live barrier is deterministic below;
// concurrent calls may legitimately serialize into two idempotent successes.
test("G4 barrier: concurrent physical-deletion claims serialize to exactly one executor", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rt-del-claim-"));
  const fenceDir = join(dir, "fences");
  await withFakeWorker(join(dir, "fake-worker.mjs"));
  const managerA = new RuntimeWorkerManager({ entryPath: join(dir, "fake-worker.mjs"), fenceDir });
  const managerB = new RuntimeWorkerManager({ entryPath: join(dir, "fake-worker.mjs"), fenceDir });
  try {
    await mkdir(fenceDir, { recursive: true });
    const physical = physicalFenceKeyForSession({ agent: "codex", cwd: "/repo", name: "dual-session", logicalSessionId: "lid-dual-a" });
    const [a, b] = await Promise.allSettled([managerA.claimPhysicalDeletion(physical), managerB.claimPhysicalDeletion(physical)]);
    const succeeded = [a, b].filter((result) => result.status === "fulfilled");
    const refused = [a, b].filter((result) => result.status === "rejected");
    expect(succeeded).toHaveLength(1);
    expect(refused).toHaveLength(1);
    const loser = refused[0];
    if (loser?.status === "rejected") {
      expect(String((loser.reason as Error)?.message ?? loser.reason)).toMatch(/already running in this process/);
    }
    const winner = succeeded[0];
    if (winner?.status === "fulfilled" && winner.value) {
      const winnerManager = a.status === "fulfilled" ? managerA : managerB;
      await winnerManager.retirePhysicalDeletion(physical, winner.value.generation);
    }
    expect(await new RuntimeWorkerFence(fenceDir).read(physical)).toEqual({ kind: "absent" });
  } finally {
    await managerA.shutdownAll();
    await managerB.shutdownAll();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}, 20_000);

test("G4 barrier: deleteSession refuses while a live deleter's deleting fence stands", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rt-del-live-"));
  const sessionsDir = join(dir, "acp-sessions");
  const fenceDir = join(dir, "fences");
  const queueDir = join(dir, "queue");
  const entry = join(dir, "fake-worker.mjs");
  await withFakeWorker(entry);
  const engine = new RuntimeEngine({ workerEntryPath: entry, stateDir: sessionsDir, fenceDir, queueDir, durableRootDir: dir, permissionMode: "approve-all" });
  const input = { agent: "codex", cwd: "/repo", name: "live-session", logicalSessionId: "lid-live" };
  const saved = await seedRecord(sessionsDir, input.name, { cwd: input.cwd });
  const physical = physicalFenceKeyForSession(input);
  const fence = new RuntimeWorkerFence(fenceDir);
  let liveDeleter: ReturnType<typeof spawn> | undefined;
  try {
    await withFakeWorker(entry);
    liveDeleter = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", detached: true });
    liveDeleter.unref();
    await fence.claim({ kind: "runtime-worker-owner", logicalSessionId: physical, generation: "gen-live", pid: liveDeleter.pid, bootstrapVerified: false, phase: "deleting", startedAt: new Date().toISOString(), agent: "runtime-worker" });

    await expect(engine.deleteSession(input)).rejects.toThrow();
    expect(await new AcpSessionStore(sessionsDir).load(saved.sessionKey)).toEqual(saved);
    const blocked = await fence.read(physical);
    expect(blocked.kind).toBe("present");
    if (blocked.kind === "present") expect(blocked.record).toMatchObject({ phase: "deleting", generation: "gen-live" });
  } finally {
    liveDeleter?.kill("SIGKILL");
    await engine.shutdown();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}, 20_000);

test("deleteSession refuses while a turn is active and preserves the record for retry", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rt-del-active-turn-"));
  const sessionsDir = join(dir, "acp-sessions");
  const entry = join(dir, "fake-worker.mjs");
  const engine = new RuntimeEngine({ workerEntryPath: entry, stateDir: sessionsDir, permissionMode: "approve-all" });
  const saved = await seedRecord(sessionsDir, sessionInput.name);
  const tombstoneFile = join(sessionsDir, `.xacpx-delete-tombstone-${encodeURIComponent(saved.sessionKey)}.json`);
  try {
    await withFakeWorker(entry);
    // Deterministically hold the real active-turn gate; no worker timing race.
    engine["activeTurns"].set(sessionInput.logicalSessionId, 1);
    await expect(engine.deleteSession(sessionInput)).rejects.toMatchObject({ code: "RUNTIME_WORKER_TEARDOWN_PENDING" });
    expect(await new AcpSessionStore(sessionsDir).load(saved.sessionKey)).toEqual(saved);
    expect(JSON.parse(await readFile(tombstoneFile, "utf8")).recordId).toBe(saved.sessionKey);

    engine["activeTurns"].delete(sessionInput.logicalSessionId);
    await expect(engine.deleteSession(sessionInput)).resolves.toEqual({});
    expect(await new AcpSessionStore(sessionsDir).load(saved.sessionKey)).toBeUndefined();
    await expect(access(tombstoneFile)).rejects.toThrow();
  } finally {
    engine["activeTurns"].delete(sessionInput.logicalSessionId);
    await engine.shutdown();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}, 15_000);
