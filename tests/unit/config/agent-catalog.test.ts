import { createAgentRegistry } from "../../../src/acp/agent-registry";
import { expect, test } from "bun:test";
import { listAgentCatalog } from "../../../src/config/agent-catalog";
import { listAgentTemplates } from "../../../src/config/agent-templates";
import { getAgentTemplate } from "../../../src/config/agent-templates";
import { isLocalAgentBinDriver } from "../../../src/config/local-agent-bin";
import { resolveRuntimeAgentCommand } from "../../../src/config/resolve-agent-command";
import type { AppConfig } from "../../../src/config/types";

function cfg(agents: Record<string, { driver: string; command?: string; argv?: string[] }>): AppConfig {
  return { agents, workspaces: {} } as unknown as AppConfig;
}

const registry = createAgentRegistry({ onPath: () => false });
function catalog(
  config: AppConfig,
  options: {
    probe?: (binary: string) => boolean;
    registry?: typeof registry | null;
    platform?: NodeJS.Platform;
  } = {},
) {
  return listAgentCatalog(config, { registry, ...options });
}

test("grok-build and mux are explicit usable templates", () => {
  expect(getAgentTemplate("grok-build")).toEqual({ driver: "grok-build" });
  expect(getAgentTemplate("mux")).toEqual({ driver: "mux" });
  expect(listAgentTemplates()).toContain("grok-build");
  expect(listAgentTemplates()).toContain("mux");
});

// hermes is not in acpx's registry; resolveRuntimeAgentCommand supplies the shim
// command at spawn time, so the template itself stays command-free (config-portable).
test("hermes template is command-free (runtime shim supplies the command)", () => {
  expect(getAgentTemplate("hermes")).toEqual({ driver: "hermes" });
  expect(listAgentTemplates()).toContain("hermes");
});

test("hermes is 'yes' when the hermes binary is on PATH, else 'unknown'", () => {
  const yes = catalog(cfg({}), { probe: (bin) => bin === "hermes" });
  expect(yes.find((e) => e.driver === "hermes")!.installed).toBe("yes");
  const no = catalog(cfg({}), { probe: () => false });
  expect(no.find((e) => e.driver === "hermes")!.installed).toBe("unknown");
});

test("codex and claude are always builtin and configured-aware", () => {
  const cat = catalog(cfg({ codex: { driver: "codex" } }), { probe: () => false });
  const codex = cat.find((e) => e.driver === "codex")!;
  const claude = cat.find((e) => e.driver === "claude")!;
  expect(codex.installed).toBe("builtin");
  expect(codex.configured).toBe(true);
  expect(claude.installed).toBe("builtin");
  expect(claude.configured).toBe(false);
});

test("non-builtin driver is 'yes' when its binary is on PATH, else 'unknown'", () => {
  const cat = catalog(cfg({}), { probe: (bin) => bin === "gemini" });
  expect(cat.find((e) => e.driver === "gemini")!.installed).toBe("yes");
  expect(cat.find((e) => e.driver === "qwen")!.installed).toBe("unknown");
});

test("cursor probes the cursor-agent binary, not 'cursor'", () => {
  const seen: string[] = [];
  catalog(cfg({}), { probe: (bin) => { seen.push(bin); return false; } });
  expect(seen).toContain("cursor-agent");
  expect(seen).not.toContain("cursor");
});

// Regression: qoder's CLI is `qodercli`; probing "qoder" mislabelled an installed
// agent as "CLI not detected" in the web new-session dialog.
test("qoder is 'yes' when only the qodercli binary is on PATH", () => {
  const cat = catalog(cfg({}), { probe: (bin) => bin === "qodercli" });
  expect(cat.find((e) => e.driver === "qoder")!.installed).toBe("yes");
});

test("npx-launched drivers are builtin, not PATH-probed", () => {
  const seen: string[] = [];
  const cat = catalog(cfg({}), { probe: (bin) => { seen.push(bin); return false; } });
  for (const driver of ["pi", "kilocode", "opencode"]) {
    expect(cat.find((e) => e.driver === driver)!.installed).toBe("builtin");
    expect(seen).not.toContain(driver);
  }
});

test("configured is true when a config agent uses the driver under a different name", () => {
  const cat = catalog(cfg({ "my-gem": { driver: "gemini" } }), { probe: () => false });
  expect(cat.find((e) => e.driver === "gemini")!.configured).toBe(true);
});

// Drift guard against the REAL acpx dependency: every driver we offer must still be one
// acpx knows. `list()` is the canonical set; the two droid aliases are resolvable but not
// listed, so they fall back to the echo check — `resolve()` returns an unknown name
// unchanged instead of throwing, so a dropped name resolves to itself. (Membership first
// on purpose: the echo check alone would false-fail the day acpx ships a bare-invoked
// driver, which is acpx's argument style, not the thing under test.)
test("every template driver is still known to the acpx registry", () => {
  const registry = createAgentRegistry();
  const known = new Set(registry.list());
  // Drivers whose command xacpx itself supplies at runtime (e.g. the hermes shim,
  // or any local-fallback bin in LOCAL_AGENT_BINS like opencode/omp/reasonix) never
  // consult the acpx registry, so they are exempt from the drift guard.
  const dropped = listAgentTemplates().filter(
    (driver) =>
      !resolveRuntimeAgentCommand(driver, getAgentTemplate(driver)?.command, false) &&
      !known.has(driver) &&
      registry.resolve(driver) === driver &&
      !isLocalAgentBinDriver(driver),
  );
  expect(dropped).toEqual([]);
});

// The registry is loaded lazily and may be null: acpx is resolvable via PATH, in which case
// its runtime is not importable from here. That must degrade, never throw — src/main.ts pulls
// this module in on every command path, `doctor` included.
test("degrades to probing the bare driver name when acpx is unresolvable", () => {
  const seen: string[] = [];
  const cat = catalog(cfg({}), {
    probe: (bin) => { seen.push(bin); return bin === "qoder"; },
    registry: null,
  });
  expect(cat.find((e) => e.driver === "qoder")!.installed).toBe("yes");
  expect(seen).toContain("qoder");
  // Without the registry there is nothing to mark builtin, so npx drivers are probed by name.
  expect(cat.find((e) => e.driver === "opencode")!.installed).toBe("unknown");
  expect(cat).toHaveLength(listAgentTemplates().length);
});

test("every entry comes from listAgentTemplates and has the three fields", () => {
  const cat = catalog(cfg({}), { probe: () => false });
  expect(cat.length).toBeGreaterThanOrEqual(15);
  for (const e of cat) {
    expect(typeof e.driver).toBe("string");
    expect(typeof e.configured).toBe("boolean");
    expect(["builtin", "yes", "unknown"]).toContain(e.installed);
  }
});

// ── pool / zeroclaw templates ────────────────────────────────────────────────

test("pool and zeroclaw are command-free usable templates", () => {
  expect(getAgentTemplate("pool")).toEqual({ driver: "pool" });
  expect(getAgentTemplate("zeroclaw")).toEqual({ driver: "zeroclaw" });
  expect(listAgentTemplates()).toContain("pool");
  expect(listAgentTemplates()).toContain("zeroclaw");
});

// Registry drift guard: the pinned acpx must keep knowing pool/zeroclaw, else the
// templates would launch a driver acpx cannot resolve.
test("acpx registry knows pool and zeroclaw (drift guard)", () => {
  const names = listAgentTemplates();
  const registered = names.filter((name) => name === "pool" || name === "zeroclaw");
  const unknown = registered.filter((name) => {
    try {
      registry.resolve(name);
      return false;
    } catch {
      return true;
    }
  });
  expect(unknown).toEqual([]);
  // The registry's default commands are `pool acp` / `zeroclaw acp`.
  expect(registry.resolve("pool")).toEqual(["pool", "acp"]);
  expect(registry.resolve("zeroclaw")).toEqual(["zeroclaw", "acp"]);
});

test("pool and zeroclaw probe their own binaries when not builtin", () => {
  const cat = catalog(cfg({}), { probe: (bin) => bin === "pool" || bin === "zeroclaw" });
  expect(cat.find((e) => e.driver === "pool")!.installed).toBe("yes");
  expect(cat.find((e) => e.driver === "zeroclaw")!.installed).toBe("yes");
  const none = catalog(cfg({}), { probe: () => false });
  expect(none.find((e) => e.driver === "pool")!.installed).toBe("unknown");
  expect(none.find((e) => e.driver === "zeroclaw")!.installed).toBe("unknown");
});

// acpx 0.15 builtin (MiniMax Code): command-free template resolving to `mcode acp`.
test("mcode is a command-free usable template resolving to mcode acp", () => {
  expect(getAgentTemplate("mcode")).toEqual({ driver: "mcode" });
  expect(listAgentTemplates()).toContain("mcode");
  expect(registry.resolve("mcode")).toEqual(["mcode", "acp"]);
});

test("mcode probes its own binary when not builtin", () => {
  const cat = catalog(cfg({}), { probe: (bin) => bin === "mcode" });
  expect(cat.find((e) => e.driver === "mcode")!.installed).toBe("yes");
  const none = catalog(cfg({}), { probe: () => false });
  expect(none.find((e) => e.driver === "mcode")!.installed).toBe("unknown");
});

// acpx 0.20/0.22 builtins that arrived after the 0.19.5 pin: command-free
// templates, so the launch argv stays owned by acpx's registry.
test("octomind, goose, deepseek-harness and ante are command-free usable templates", () => {
  for (const driver of ["octomind", "goose", "deepseek-harness", "ante"]) {
    expect(getAgentTemplate(driver)).toEqual({ driver });
    expect(listAgentTemplates()).toContain(driver);
  }
  expect(registry.resolve("octomind")).toEqual(["octomind", "acp", "developer:general"]);
  expect(registry.resolve("goose")).toEqual(["goose", "acp"]);
  expect(registry.resolve("deepseek-harness")).toEqual(["dsh", "--profile", "acp"]);
  expect(registry.resolve("ante")).toEqual(["ante", "acp"]);
});

test("the acpx 0.20/0.22 builtins probe their own binaries when not builtin", () => {
  for (const [driver, binary] of [
    ["octomind", "octomind"],
    ["goose", "goose"],
    ["deepseek-harness", "dsh"],
    ["ante", "ante"],
  ] as const) {
    const yes = catalog(cfg({}), { probe: (bin) => bin === binary });
    expect(yes.find((e) => e.driver === driver)!.installed).toBe("yes");
    const none = catalog(cfg({}), { probe: () => false });
    expect(none.find((e) => e.driver === driver)!.installed).toBe("unknown");
  }
});

// acpx 0.16–0.17 builtins (plus fast-agent) that xacpx's template list had drifted
// behind: command-free templates, so the launch argv stays owned by acpx's registry.
test("antigravity, devin, fast-agent, fx and junie are command-free usable templates", () => {
  for (const driver of ["antigravity", "devin", "fast-agent", "fx", "junie"]) {
    expect(getAgentTemplate(driver)).toEqual({ driver });
    expect(listAgentTemplates()).toContain(driver);
  }
  expect(registry.resolve("devin")).toEqual(["devin", "acp"]);
  expect(registry.resolve("fast-agent")).toEqual(["uvx", "fast-agent-mcp", "acp"]);
  expect(registry.resolve("fx")).toEqual(["fx", "acp"]);
  expect(registry.resolve("junie")).toEqual(["junie", "--acp=true"]);
});

test("antigravity is installed when agy or the platform legacy runtime is on PATH", () => {
  const agyRegistry = createAgentRegistry({ platform: "win32", onPath: (bin) => bin === "agy" });
  const agy = catalog(cfg({}), {
    registry: agyRegistry,
    platform: "win32",
    probe: (bin) => bin === "agy",
  });
  expect(agy.find((e) => e.driver === "antigravity")!.installed).toBe("yes");

  const legacyRegistry = createAgentRegistry({ platform: "win32", onPath: (bin) => bin === "agy_acp_server.exe" });
  const legacy = catalog(cfg({}), {
    registry: legacyRegistry,
    platform: "win32",
    probe: (bin) => bin === "agy_acp_server.exe",
  });
  expect(legacy.find((e) => e.driver === "antigravity")!.installed).toBe("yes");

  const legacyPar = catalog(cfg({}), {
    registry: createAgentRegistry({ platform: "darwin", onPath: () => false }),
    platform: "darwin",
    probe: (bin) => bin === "agy_acp_server.par",
  });
  expect(legacyPar.find((e) => e.driver === "antigravity")!.installed).toBe("yes");

  const seen: string[] = [];
  const both = catalog(cfg({}), {
    platform: "win32",
    probe: (bin) => { seen.push(bin); return true; },
  });
  expect(both.find((e) => e.driver === "antigravity")!.installed).toBe("yes");
  expect(seen.filter((bin) => bin.includes("agy"))).toEqual(["agy"]);

  const none = catalog(cfg({}), { platform: "win32", probe: () => false });
  expect(none.find((e) => e.driver === "antigravity")!.installed).toBe("unknown");

  const explicit = catalog(
    cfg({ antigravity: { driver: "antigravity", command: "agy" } }),
    { platform: "win32", probe: (bin) => bin === "agy_acp_server.exe" },
  );
  expect(explicit.find((e) => e.driver === "antigravity")!.installed).toBe("unknown");

  const explicitCustom = catalog(
    cfg({ antigravity: { driver: "antigravity", command: "custom-agy --acp" } }),
    { platform: "win32", probe: (bin) => bin === "custom-agy" },
  );
  expect(explicitCustom.find((e) => e.driver === "antigravity")!.installed).toBe("yes");

  const cat = catalog(cfg({}), { probe: () => false });
  expect(cat.find((e) => e.driver === "fast-agent")!.installed).toBe("builtin");
  for (const [driver, binary] of [
    ["devin", "devin"],
    ["fx", "fx"],
    ["junie", "junie"],
  ] as const) {
    const yes = catalog(cfg({}), { probe: (bin) => bin === binary });
    expect(yes.find((e) => e.driver === driver)!.installed).toBe("yes");
    expect(cat.find((e) => e.driver === driver)!.installed).toBe("unknown");
  }
});

// Sync guard: every built-in acpx agent must have a template here, else `/agent add`
// and both web pickers can't reach it. Aliases (factory-droid/factorydroid → droid)
// are resolvable but not listed by `list()`, so they are not expected.
test("every acpx built-in agent has an xacpx template (sync guard)", () => {
  const missing = registry.list().filter((driver) => getAgentTemplate(driver) === null);
  expect(missing).toEqual([]);
});
