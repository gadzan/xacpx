import { randomUUID } from "node:crypto";

import { RpcError, defineRpc, s } from "@ganglion/xacpx-relay-protocol";

import type { AgentConfig } from "../../../config/types.js";
import type { Context } from "../../context.js";
import type { McpPlugin } from "../mcp-plugin.js";
import { assertLocalInstance, type KernelPlugin } from "../shared.js";
import { getAgentPackageSpec, isManagedDriver, listManagedDrivers } from "./catalog.js";
import {
  assertSafeBinaryName,
  binaryNameFor,
  createLimiter,
  detectBinary,
  execFileSafe,
  probeVersion,
  type ProbeOptions,
} from "./detector.js";
import {
  AGENT_LIFECYCLE_PLUGIN_ID,
  AGENT_LIFECYCLE_SOURCES,
  AGENT_LIFECYCLE_STATUSES,
  type AgentDiagnosticItem,
  type AgentLifecycleAction,
  type AgentLifecycleJob,
  type AgentLifecycleRecord,
  type AgentPackageSpec,
  type AgentSuggestedAction,
  type NpmLatestFetcher,
} from "./ids.js";
import { AgentLifecycleStore } from "./lifecycle-store.js";
import {
  RELEASE_CACHE_TTL_MS,
  defaultNpmLatestFetcher,
  diagnoseRecord,
  hasUpdate,
} from "./updater.js";

export interface AgentLifecyclePluginOptions {
  instanceId?: string;
  getInstanceId?: () => string;
  /** Static agent config map; when absent the plugin reads live config via `getConfig`. */
  config?: { agents: Record<string, AgentConfig> };
  /** Live config source; wins over the static `config` snapshot. */
  getConfig?: () => { agents: Record<string, AgentConfig> } | Promise<{ agents: Record<string, AgentConfig> } | undefined> | undefined;
  /** Injects the npm "latest" lookup for deterministic offline tests. */
  fetchLatestVersion?: NpmLatestFetcher;
  /** Injects the allowlisted command runner for deterministic install tests. */
  runCommand?: (command: readonly string[]) => Promise<{ output: string; error?: string }>; 
  /** Detector/probe overrides (extra search dirs, concurrency, timeouts). */
  probe?: ProbeOptions;
  /** Wall-clock source for deterministic tests. */
  now?: () => Date;
}

const driverField = s.string().min(1).max(200);
const driversField = s.array(driverField).max(200).optional();

const packageSpecSchema = s.object({
  driver: driverField,
  manager: s.enum("npm", "bun", "uv", "brew", "manual"),
  packageName: s.string().max(300).optional(),
  binaryName: s.string().max(200).optional(),
  installCmd: s.array(s.string()).max(20),
  upgradeCmd: s.array(s.string()).max(20),
  minRecommendedVersion: s.string().max(100).optional(),
});

const diagnosticSchema = s.object({
  code: s.string().max(200),
  level: s.enum("ok", "warn", "error"),
  message: s.string().max(2000),
  hint: s.string().max(1000).optional(),
});

const recordSchema = s.object({
  driver: driverField,
  name: s.string().max(300),
  configured: s.boolean(),
  status: s.enum(...AGENT_LIFECYCLE_STATUSES),
  source: s.enum(...AGENT_LIFECYCLE_SOURCES),
  binaryPath: s.string().max(1000).optional(),
  installedVersion: s.string().max(100).optional(),
  latestVersion: s.string().max(100).optional(),
  updateAvailable: s.boolean(),
  executable: s.boolean(),
  lastScannedAt: s.string(),
  lastCheckedUpdateAt: s.string().optional(),
  packageSpec: packageSpecSchema.optional(),
  diagnostics: s.array(diagnosticSchema).max(100),
  lastError: s.string().max(2000).optional(),
});

const jobSchema = s.object({
  id: driverField,
  driver: driverField,
  action: s.enum("install", "upgrade"),
  status: s.enum("running", "verifying", "succeeded", "failed"),
  command: s.array(s.string()).max(20),
  fromVersion: s.string().max(100).optional(),
  toVersion: s.string().max(100).optional(),
  outputTail: s.string().max(20000),
  error: s.string().max(2000).optional(),
  startedAt: s.string(),
  finishedAt: s.string().optional(),
});

const scanRpc = defineRpc(
  "plugin.agent_lifecycle.scan",
  "agent_lifecycle",
  s.object({
    drivers: driversField,
    force: s.boolean().optional(),
    includeUnconfigured: s.boolean().optional(),
  }),
  s.object({
    items: s.array(recordSchema).max(500),
    scannedAt: s.string(),
    cached: s.boolean(),
  }),
);

const statusRpc = defineRpc(
  "plugin.agent_lifecycle.status",
  "agent_lifecycle",
  s.object({ driver: driverField.optional() }),
  s.object({
    items: s.array(recordSchema).max(500),
    activeJobs: s.array(jobSchema).max(100),
    recentJobs: s.array(jobSchema).max(200),
  }),
);

const checkUpdatesRpc = defineRpc(
  "plugin.agent_lifecycle.checkUpdates",
  "agent_lifecycle",
  s.object({ drivers: driversField, force: s.boolean().optional() }),
  s.object({
    items: s.array(recordSchema).max(500),
    checkedAt: s.string(),
    offlineFallback: s.boolean(),
  }),
);

const doctorRpc = defineRpc(
  "plugin.agent_lifecycle.doctor",
  "agent_lifecycle",
  s.object({ driver: driverField }),
  s.object({
    driver: driverField,
    healthy: s.boolean(),
    record: recordSchema,
    checks: s.array(diagnosticSchema).max(100),
    suggestedAction: s.enum("install", "upgrade", "fix-path", "none"),
  }),
);

const installRpc = defineRpc(
  "plugin.agent_lifecycle.install",
  "agent_lifecycle",
  s.object({ driver: driverField, dryRun: s.boolean().optional() }),
  s.object({ ok: s.boolean(), job: jobSchema, record: recordSchema }),
);

const upgradeRpc = defineRpc(
  "plugin.agent_lifecycle.upgrade",
  "agent_lifecycle",
  s.object({ driver: driverField, dryRun: s.boolean().optional() }),
  s.object({ ok: s.boolean(), job: jobSchema, record: recordSchema }),
);

const OUTPUT_TAIL_LIMIT = 4000;
const SCAN_CACHE_TTL_MS = 60_000;

function tailOutput(text: string): string {
  return text.length > OUTPUT_TAIL_LIMIT ? text.slice(-OUTPUT_TAIL_LIMIT) : text;
}

/** Run a whitelisted argv array. Never a shell line: Windows .cmd shims and
 *  extensionless npm/npx go through cmd.exe with per-arg quoting. */
function runAllowlistedCommand(command: readonly string[]): Promise<{ output: string; error?: string }> {
  if (command.length === 0) return Promise.resolve({ output: "", error: "no allowlisted command" });
  const [file, ...args] = command as [string, ...string[]];
  return new Promise((resolve) => {
    execFileSafe(file, args, { shell: false, windowsHide: true, timeout: 300_000, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      const output = tailOutput(`${stdout ?? ""}${stderr ?? ""}`);
      if (error) {
        resolve({ output, error: error.message });
        return;
      }
      resolve({ output });
    });
  });
}

export const agentLifecyclePlugin: KernelPlugin<AgentLifecyclePluginOptions> = (ctx, options = {}) => {
  const local = () => options.getInstanceId?.() ?? options.instanceId ?? "local";
  const nowIso = () => (options.now?.() ?? new Date()).toISOString();
  if (!ctx.storage) throw new RpcError("plugin-storage-unavailable", "agent lifecycle requires plugin storage");
  const store = new AgentLifecycleStore(ctx.storage.openSqlite("agent-lifecycle"));
  const fetchLatest = options.fetchLatestVersion ?? defaultNpmLatestFetcher;
  const probeOptions: ProbeOptions = options.probe ?? {};
  const probeLimiter = createLimiter(probeOptions.concurrency ?? 4);
  /** Per-driver in-process locks for install/upgrade. */
  const runningDrivers = new Set<string>();

  const assertLocal = () => assertLocalInstance(undefined, local());

  const currentConfig = async (): Promise<{ agents: Record<string, AgentConfig> }> => {
    try {
      const fromGetter = await options.getConfig?.();
      if (fromGetter) return fromGetter;
    } catch {
      // A missing/corrupt live config must not break scans; fall back below.
    }
    if (options.config) return options.config;
    return { agents: {} };
  };

  const resolveDrivers = async (drivers?: string[], includeUnconfigured = true): Promise<string[]> => {
    const configured = (await currentConfig()).agents;
    if (drivers && drivers.length > 0) {
      for (const driver of drivers) await assertManaged(driver);
      return [...new Set(drivers)];
    }
    const managed = listManagedDrivers(configured);
    if (includeUnconfigured) return managed;
    return managed.filter((driver) => driver in configured);
  };

  const assertManaged = async (driver: string): Promise<void> => {
    try {
      assertSafeBinaryName(driver);
    } catch {
      throw new RpcError("unknown-driver", `unknown agent driver: ${driver}`);
    }
    if (!isManagedDriver(driver, (await currentConfig()).agents)) {
      throw new RpcError("unknown-driver", `unknown agent driver: ${driver}`);
    }
  };

  const probeOne = async (driver: string): Promise<AgentLifecycleRecord> => {
    const configuredAgents = (await currentConfig()).agents;
    const config = configuredAgents[driver];
    const spec = getAgentPackageSpec(driver);
    const binaryName = binaryNameFor(driver, config);
    const detected = await detectBinary(driver, binaryName, config, probeOptions);
    const diagnostics: AgentDiagnosticItem[] = [...detected.diagnostics];
    let installedVersion: string | undefined;
    let lastError: string | undefined;
    if (detected.binaryPath && detected.executable) {
      const probe = await probeLimiter(() => probeVersion(detected.binaryPath!, config, probeOptions));
      if (probe.version) {
        installedVersion = probe.version;
      } else if (probe.error) {
        lastError = probe.error;
        diagnostics.push({ code: "probe-error", level: "error", message: probe.error });
      }
    }
    const record: AgentLifecycleRecord = {
      driver,
      name: driver,
      configured: config !== undefined,
      status: "unknown",
      source: detected.source,
      ...(detected.binaryPath ? { binaryPath: detected.binaryPath } : {}),
      ...(installedVersion ? { installedVersion } : {}),
      updateAvailable: false,
      executable: detected.executable,
      lastScannedAt: nowIso(),
      ...(spec ? { packageSpec: spec } : {}),
      diagnostics,
      ...(lastError ? { lastError } : {}),
    };
    if (!detected.binaryPath) {
      diagnostics.push({
        code: "binary-missing",
        level: "error",
        message: `No executable found for ${driver}.`,
        hint: spec && spec.manager !== "manual"
          ? `Install it with: ${spec.installCmd.join(" ")}`
          : "Install the agent or set a custom command path.",
      });
    }
    record.status = statusOf(record);
    return record;
  };

  const statusOf = (record: AgentLifecycleRecord): AgentLifecycleRecord["status"] => {
    if (!record.binaryPath && record.source === "unknown") return "not-installed";
    if (record.binaryPath && !record.executable) return "broken";
    if (record.lastError) return "broken";
    if (record.updateAvailable) return "outdated";
    if (record.installedVersion) return "ready";
    return "unknown";
  };

  const withLatest = (record: AgentLifecycleRecord, latest?: string): AgentLifecycleRecord => {
    if (!latest) return record;
    const next: AgentLifecycleRecord = {
      ...record,
      latestVersion: latest,
      lastCheckedUpdateAt: nowIso(),
      updateAvailable: hasUpdate({ ...record, latestVersion: latest }),
    };
    next.status = statusOf(next);
    return next;
  };

  const scanDrivers = async (drivers: string[], force: boolean): Promise<{ items: AgentLifecycleRecord[]; cached: boolean }> => {
    const now = Date.now();
    const items: AgentLifecycleRecord[] = [];
    let anyCached = false;
    for (const driver of drivers) {
      const cached = store.getScan(driver);
      if (!force && cached && now - new Date(cached.lastScannedAt).getTime() < SCAN_CACHE_TTL_MS) {
        items.push(cached);
        anyCached = true;
        continue;
      }
      const fresh = await probeOne(driver);
      const release = store.getRelease(driver);
      const merged = release?.latestVersion ? withLatest(fresh, release.latestVersion) : fresh;
      store.upsertScan(merged);
      items.push(merged);
    }
    return { items, cached: !force && anyCached };
  };

  const checkOne = async (record: AgentLifecycleRecord, force: boolean): Promise<{ record: AgentLifecycleRecord; offline: boolean }> => {
    const spec = record.packageSpec ?? getAgentPackageSpec(record.driver);
    if (!spec?.packageName) return { record, offline: false };
    const cached = store.getRelease(record.driver);
    const freshEnough = cached
      && Date.now() - new Date(cached.checkedAt).getTime() < RELEASE_CACHE_TTL_MS
      && cached.latestVersion;
    if (!force && freshEnough) {
      return { record: withLatest(record, cached.latestVersion), offline: false };
    }
    const result: { version?: string; error?: string } = await fetchLatest(spec.packageName).catch((error: unknown) => ({
      error: error instanceof Error ? error.message : String(error),
    }));
    if (result.version) {
      store.upsertRelease({
        driver: record.driver,
        packageName: spec.packageName,
        latestVersion: result.version,
        checkedAt: nowIso(),
      });
      const merged = withLatest(record, result.version);
      store.upsertScan(merged);
      return { record: merged, offline: false };
    }
    // Offline / upstream failure: keep the cached latest when we have one and
    // never throw — the caller reports offlineFallback instead.
    if (cached?.latestVersion) {
      return { record: withLatest(record, cached.latestVersion), offline: true };
    }
    store.upsertRelease({
      driver: record.driver,
      packageName: spec.packageName,
      checkedAt: nowIso(),
      error: result.error ?? "upstream unavailable",
    });
    return { record: { ...record, lastCheckedUpdateAt: nowIso() }, offline: true };
  };

  ctx.rpc.register(scanRpc, async (input) => {
    assertLocal();
    const drivers = await resolveDrivers(input.drivers, input.includeUnconfigured ?? true);
    const { items, cached } = await scanDrivers(drivers, input.force ?? false);
    return { items, scannedAt: nowIso(), cached };
  });

  ctx.rpc.register(statusRpc, async (input) => {
    assertLocal();
    const items = input.driver
      ? [store.getScan(input.driver)].filter((item): item is AgentLifecycleRecord => item !== undefined)
      : store.listScans();
    const allJobs = store.listJobs(input.driver, 50);
    return {
      items,
      activeJobs: store.listActiveJobs().filter((job) => !input.driver || job.driver === input.driver),
      recentJobs: allJobs,
    };
  });

  ctx.rpc.register(checkUpdatesRpc, async (input) => {
    assertLocal();
    const drivers = await resolveDrivers(input.drivers, true);
    let offlineFallback = false;
    const items: AgentLifecycleRecord[] = [];
    for (const driver of drivers) {
      let record = store.getScan(driver);
      if (!record) {
        record = await probeOne(driver);
        store.upsertScan(record);
      }
      const { record: checked, offline } = await checkOne(record, input.force ?? false);
      offlineFallback = offlineFallback || offline;
      items.push(checked);
    }
    return { items, checkedAt: nowIso(), offlineFallback };
  });

  ctx.rpc.register(doctorRpc, async (input) => {
    assertLocal();
    await assertManaged(input.driver);
    let record = store.getScan(input.driver);
    if (!record) {
      record = await probeOne(input.driver);
      store.upsertScan(record);
    }
    const { record: checked } = await checkOne(record, false);
    const report = diagnoseRecord(checked);
    return {
      driver: input.driver,
      healthy: report.healthy,
      record: checked,
      checks: report.checks,
      suggestedAction: report.suggestedAction as AgentSuggestedAction,
    };
  });

  const runLifecycle = async (action: AgentLifecycleAction, driver: string, dryRun: boolean) => {
    assertLocal();
    // Acquire synchronously before any await: two cold-cache calls must not
    // both pass the busy check while the first is still probing. Managedness
    // is verified inside the lock (config may be async).
    if (runningDrivers.has(driver)) {
      throw new RpcError("lifecycle-busy", `agent lifecycle already running for ${driver}`);
    }
    runningDrivers.add(driver);
    try {
      await assertManaged(driver);
      return await runLifecycleLocked(action, driver, dryRun);
    } finally {
      runningDrivers.delete(driver);
    }
  };

  const runLifecycleLocked = async (action: AgentLifecycleAction, driver: string, dryRun: boolean) => {
    const spec = getAgentPackageSpec(driver) ?? { driver, manager: "manual" as const, installCmd: [], upgradeCmd: [] };
    const command = action === "install" ? spec.installCmd : spec.upgradeCmd;
    let record = store.getScan(driver) ?? (await probeOne(driver));
    store.upsertScan(record);

    const job: AgentLifecycleJob = {
      id: randomUUID(),
      driver,
      action,
      status: "running",
      command: [...command],
      ...(record.installedVersion ? { fromVersion: record.installedVersion } : {}),
      outputTail: "",
      startedAt: nowIso(),
    };

    if (dryRun) {
      store.insertJob({ ...job, status: "succeeded", outputTail: "dry-run: no command executed", finishedAt: nowIso() });
      return { ok: true, job: { ...job, status: "succeeded" as const, outputTail: "dry-run: no command executed", finishedAt: nowIso() }, record };
    }

    if (spec.manager === "manual" || command.length === 0) {
      const error = `${driver} has no allowlisted automated ${action} command (manual manager)`;
      const failed: AgentLifecycleJob = { ...job, status: "failed", error, finishedAt: nowIso() };
      store.insertJob(failed);
      return { ok: false, job: failed, record };
    }

    store.insertJob(job);
    try {
      const { output, error } = await (options.runCommand ?? runAllowlistedCommand)(command);
      job.outputTail = tailOutput(output);
      if (error) {
        job.error = error;
      }
      // Re-probe sandboxed --version to verify the result before claiming success.
      job.status = "verifying";
      store.updateJob(job);
      const verified = await probeOne(driver);
      record = verified;
      if (!error && verified.installedVersion) {
        job.status = "succeeded";
        job.toVersion = verified.installedVersion;
      } else if (!error) {
        job.error = `post-${action} verification found no readable version for ${driver}`;
        job.status = "failed";
      } else {
        job.status = "failed";
      }
      job.finishedAt = nowIso();
      store.updateJob(job);
      const release = store.getRelease(driver);
      const merged = release?.latestVersion ? withLatest(record, release.latestVersion) : record;
      store.upsertScan(merged);
      return { ok: job.status === "succeeded", job: { ...job }, record: merged };
    } catch (error) {
      job.status = "failed";
      job.error = error instanceof Error ? error.message : String(error);
      job.finishedAt = nowIso();
      store.updateJob(job);
      throw error;
    }
  };

  ctx.rpc.register(installRpc, async (input) => runLifecycle("install", input.driver, input.dryRun ?? false));
  ctx.rpc.register(upgradeRpc, async (input) => runLifecycle("upgrade", input.driver, input.dryRun ?? false));

  ctx.inject(["mcp"], (subCtx) => {
    const mcp = (subCtx as unknown as { mcp?: McpPlugin }).mcp
      ?? (ctx as unknown as { mcp?: McpPlugin }).mcp;
    if (!mcp) return;
    mcp.registerTool({
      name: "agents.lifecycle.scan",
      description: "Scan installed agent CLIs: binary presence, version, and health",
      inputSchema: s.object({
        drivers: driversField,
        force: s.boolean().optional(),
      }).toJsonSchema(),
    }, async (raw) => {
      const input = raw as { drivers?: string[]; force?: boolean };
      const result = await ctx.rpc.dispatch("plugin.agent_lifecycle.scan", {
        ...(input.drivers ? { drivers: input.drivers } : {}),
        ...(typeof input.force === "boolean" ? { force: input.force } : {}),
      });
      return result;
    });
    mcp.registerTool({
      name: "agents.lifecycle.doctor",
      description: "Run structured health diagnostics for one agent driver",
      inputSchema: s.object({ driver: driverField }).toJsonSchema(),
    }, async (raw) => {
      const input = raw as { driver: string };
      return ctx.rpc.dispatch("plugin.agent_lifecycle.doctor", { driver: input.driver });
    });
  });
};

// `storage` is provided directly on the scoped context by the plugin host, not by a
// Cordis service, so it stays out of inject (which blocks activation until a service
// with that name appears and never does).
agentLifecyclePlugin.inject = ["rpc", "db"];

export { AGENT_LIFECYCLE_PLUGIN_ID };
export type { AgentPackageSpec };
