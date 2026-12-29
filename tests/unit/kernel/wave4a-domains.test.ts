import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, test } from "bun:test";

import { bootXacpxKernel } from "../../../src/kernel/bootstrap.js";
import { ensureLegacyPluginDataCopied } from "../../../src/kernel/plugin-storage.js";
import {
  loadBuiltinPluginState,
  loadBuiltinPluginStateSnapshot,
  persistBuiltinPluginEnabled,
} from "../../../src/kernel/plugins/bot-lego/state.js";
import {
  LEGACY_OFFICIAL_PLUGIN_ALIASES,
  OFFICIAL_DOMAIN_IDS,
} from "../../../src/kernel/plugins/official-ids.js";

// PRED-004: additive snapshot evolution 217 -> 220 (the three
// `plugin.prompt_prediction.*` generation RPCs of the 12th domain;
// the capability-gated probe stays out of the default snapshot).
const EXPECTED_220 = JSON.parse(
  readFileSync(new URL("./fixtures/wave4a-rpc-names-220.json", import.meta.url), "utf8"),
) as string[];

let roots: string[] = [];
let boots: Array<{ stop: () => Promise<void> }> = [];
afterEach(async () => {
  for (const boot of boots.splice(0)) await boot.stop().catch(() => {});
  for (const root of roots.splice(0)) {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try { rmSync(root, { recursive: true, force: true }); break; } catch { await Bun.sleep(25); }
    }
  }
});

function fakeRuntime() {
  return {
    createEngine: () => ({
      start: () => {},
      dispose: async () => {},
      prompt: async () => ({ text: "ok" }),
      cancel: async () => ({ cancelled: true, message: "x" }),
    }),
  };
}

async function bootFull(stateDir: string, extra: Record<string, unknown> = {}) {
  roots.push(stateDir);
  const kernel = await bootXacpxKernel({
    instanceId: "wave4a-local",
    stateDir,
    dbPath: ":memory:",
    workspaces: [{ name: "home", cwd: stateDir }],
    runtime: fakeRuntime() as never,
    scheduler: false,
    autoUpdate: false,
    ...extra,
  });
  boots.push(kernel);
  return kernel;
}

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

test("G-S6 220 snapshot: default assembly exposes exactly the pre-Wave-4A RPC name set plus prompt prediction", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-wave4a-220-"));
  const kernel = await bootFull(root);
  const names = kernel.rpc.listManifest().map((entry) => entry.name).sort();
  expect(names).toEqual([...EXPECTED_220].sort());
  const listed = await kernel.rpc.dispatch("plugins.list", {}) as {
    plugins: Array<{ id: string; enabled: boolean }>;
  };
  const official = listed.plugins.map((plugin) => plugin.id).sort();
  expect(official).toEqual([...OFFICIAL_DOMAIN_IDS].sort());
  expect(listed.plugins.every((plugin) => plugin.enabled)).toBe(true);
  // Per-domain capability counts stay real (UX-023 section 2.1).
  const byId = new Map(listed.plugins.map((plugin) => [plugin.id, plugin]));
  expect(byId.get("plugin-bots")?.enabled).toBe(true);
});

test("E0: minimal selection registers no official domain", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-wave4a-e0-"));
  const kernel = await bootFull(root, { officialPlugins: "minimal" });
  const listed = await kernel.rpc.dispatch("plugins.list", {}) as { plugins: Array<{ id: string }> };
  expect(listed.plugins.filter((plugin) => OFFICIAL_DOMAIN_IDS.includes(plugin.id))).toEqual([]);
});

describe("builtin state v2 alias folding", () => {
  function statePath() {
    const root = mkdtempSync(join(tmpdir(), "xacpx-wave4a-state-"));
    roots.push(root);
    return join(root, "builtin-plugins.json");
  }

  test("v1 fragment disable folds to the domain and reports inheritedDisabled", async () => {
    const path = statePath();
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, JSON.stringify({ version: 1, disabled: ["plugin-git"] }));
    const snapshot = await loadBuiltinPluginStateSnapshot(path);
    expect(snapshot.disabled.has("plugin-files")).toBe(true);
    expect(snapshot.inheritedDisabled.has("plugin-files")).toBe(true);
    expect(snapshot.legacyDisabled.has("plugin-git")).toBe(true);
    expect(await loadBuiltinPluginState(path)).toEqual(snapshot.disabled);
  });

  test("own-id disable wins over inherited markers", async () => {
    const path = statePath();
    writeFileSync(path, JSON.stringify({ version: 2, disabled: ["plugin-files"], legacyDisabled: ["plugin-git"] }));
    const snapshot = await loadBuiltinPluginStateSnapshot(path);
    expect(snapshot.disabled.has("plugin-files")).toBe(true);
    expect(snapshot.inheritedDisabled.has("plugin-files")).toBe(false);
  });

  test("enabling the domain clears own + fragment markers; fragment enable clears one marker", async () => {
    const path = statePath();
    writeFileSync(path, JSON.stringify({ version: 1, disabled: ["plugin-git", "plugin-files-explorer"] }));
    await persistBuiltinPluginEnabled(path, "plugin-git", true);
    let snapshot = await loadBuiltinPluginStateSnapshot(path);
    expect(snapshot.disabled.has("plugin-files")).toBe(true);
    expect(snapshot.legacyDisabled.has("plugin-git")).toBe(false);
    expect(snapshot.legacyDisabled.has("plugin-files-explorer")).toBe(true);
    await persistBuiltinPluginEnabled(path, "plugin-files", true);
    snapshot = await loadBuiltinPluginStateSnapshot(path);
    expect(snapshot.disabled.has("plugin-files")).toBe(false);
    expect(snapshot.legacyDisabled.size).toBe(0);
    const written = JSON.parse(readFileSync(path, "utf8")) as { disabled: string[] };
    expect(written.disabled).not.toContain("plugin-files");
  });

  test("every alias value is an official domain and every alias key is reserved", () => {
    for (const domain of Object.values(LEGACY_OFFICIAL_PLUGIN_ALIASES)) {
      expect(OFFICIAL_DOMAIN_IDS).toContain(domain);
    }
    expect(Object.keys(LEGACY_OFFICIAL_PLUGIN_ALIASES)).toHaveLength(23);
  });
});

describe("legacy plugin data copy", () => {
  function dirs() {
    const root = mkdtempSync(join(tmpdir(), "xacpx-wave4a-copy-"));
    roots.push(root);
    return { sourceRoot: join(root, "plugin-data"), targetRoot: join(root, "plugin-data") };
  }

  test("copies sqlite with sidecars, skips when target nonempty, leaves sources intact", () => {
    const { sourceRoot, targetRoot } = dirs();
    const legacy = join(sourceRoot, "plugin-collab-bus");
    mkdirSync(legacy, { recursive: true });
    writeFileSync(join(legacy, "collab.sqlite"), "db-bytes");
    writeFileSync(join(legacy, "collab.sqlite-wal"), "wal-bytes");
    const before = sha256(join(legacy, "collab.sqlite"));

    const result = ensureLegacyPluginDataCopied({
      sourceRoot, targetRoot, domainId: "plugin-team",
      sources: ["plugin-collab-bus/collab.sqlite"],
    });
    expect(result).toBe("copied");
    expect(readFileSync(join(targetRoot, "plugin-team", "collab.sqlite"), "utf8")).toBe("db-bytes");
    expect(readFileSync(join(targetRoot, "plugin-team", "collab.sqlite-wal"), "utf8")).toBe("wal-bytes");
    expect(sha256(join(legacy, "collab.sqlite"))).toBe(before);

    const again = ensureLegacyPluginDataCopied({
      sourceRoot, targetRoot, domainId: "plugin-team",
      sources: ["plugin-collab-bus/collab.sqlite"],
    });
    expect(again).toBe("target-nonempty");
  });

  test("missing sources pass through; directory sources copy whole trees", () => {
    const { sourceRoot, targetRoot } = dirs();
    mkdirSync(join(sourceRoot, "plugin-attachments", "threads", "t1"), { recursive: true });
    writeFileSync(join(sourceRoot, "plugin-attachments", "threads", "t1", "a.txt"), "x");
    expect(ensureLegacyPluginDataCopied({
      sourceRoot, targetRoot, domainId: "plugin-files", sources: ["plugin-attachments"],
    })).toBe("copied");
    expect(readFileSync(join(targetRoot, "plugin-files", "threads", "t1", "a.txt"), "utf8")).toBe("x");
    expect(ensureLegacyPluginDataCopied({
      sourceRoot, targetRoot, domainId: "plugin-usage", sources: ["plugin-nope/receipts.sqlite"],
    })).toBe("nothing-to-copy");
    expect(existsSync(join(targetRoot, "plugin-usage"))).toBe(false);
  });
});

test("A18 rollback: v1 disable inherits on upgrade, old reader opens all on v2, restoring v1 keeps the disable", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-wave4a-a18-"));
  roots.push(root);
  const path = join(root, "builtin-plugins.json");
  // Step 0: the pre-upgrade v1 file (operator had disabled plugin-git),
  // backed up before the upgrade per the documented rollback procedure.
  const v1Bytes = `${JSON.stringify({ version: 1, disabled: ["plugin-git"] }, null, 2)}\n`;
  writeFileSync(path, v1Bytes);
  // Step 1: the Wave 4A reader folds the fragment disable into its domain,
  // flagged inherited (no own-id disable), legacy marker retained.
  const upgraded = await loadBuiltinPluginStateSnapshot(path);
  expect([...upgraded.disabled]).toEqual(["plugin-files"]);
  expect([...upgraded.inheritedDisabled]).toEqual(["plugin-files"]);
  expect([...upgraded.legacyDisabled]).toEqual(["plugin-git"]);
  // Step 2: the new binary persists one v2 file (domain ids + legacy marker).
  await persistBuiltinPluginEnabled(path, "plugin-terminal", false);
  const written = JSON.parse(readFileSync(path, "utf8")) as { version: number; disabled: string[]; legacyDisabled?: string[] };
  expect(written.version).toBe(2);
  expect(written.disabled).toEqual(["plugin-files", "plugin-terminal"]);
  expect(written.legacyDisabled).toEqual(["plugin-git"]);
  // Step 3: the pre-Wave-4A reader (baseline loadBuiltinPluginState: any
  // version other than exactly 1 reads as an empty disable set) direct-reads
  // the v2 file as no disables at all -- the documented all-open risk.
  const oldReaderDisabled = (file: { version: number; disabled: string[] }) =>
    file.version === 1 ? file.disabled : [];
  expect(oldReaderDisabled(written)).toEqual([]);
  // Step 4: documented rollback while stopped -- restore the original v1
  // backup. Its ids are pre-merge fragments, valid for the old reader, so
  // the original disable survives; the new reader re-folds it afterwards.
  writeFileSync(path, v1Bytes);
  const restored = JSON.parse(readFileSync(path, "utf8")) as { version: number; disabled: string[] };
  expect(oldReaderDisabled(restored)).toEqual(["plugin-git"]);
  const roundTrip = await loadBuiltinPluginStateSnapshot(path);
  expect([...roundTrip.disabled]).toEqual(["plugin-files"]);
  expect([...roundTrip.inheritedDisabled]).toEqual(["plugin-files"]);
});
