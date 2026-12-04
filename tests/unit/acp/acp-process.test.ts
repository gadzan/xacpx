import { describe, expect, test } from "bun:test";

import {
  AgentSpawnError,
  buildAgentProcessEnv,
  buildAgentSpawnCommand,
  spawnAcpProcess,
  type AcpProcessExit,
} from "../../../src/acp/acp-process";

describe("ACP process launch adaptation", () => {
  test("uses the shared JS-entrypoint spawn behavior", () => {
    expect(buildAgentSpawnCommand("/tmp/agent.mjs", ["--acp"], { platform: "linux" })).toEqual({
      command: process.execPath,
      args: ["/tmp/agent.mjs", "--acp"],
    });
    expect(buildAgentSpawnCommand("agent", ["acp"], { platform: "linux" })).toEqual({
      command: "agent",
      args: ["acp"],
    });
  });

  test("adapts an explicit Windows .cmd path to cmd.exe with escaped arguments", () => {
    const launch = buildAgentSpawnCommand("C:\\My Tools\\agent.cmd", ["--acp", "two words"], {
      platform: "win32",
      env: { ComSpec: "C:\\Windows\\System32\\cmd.exe" },
      cwd: "D:\\work",
      exists: (candidate) => candidate.endsWith(".cmd"),
    });
    expect(launch.command).toBe("C:\\Windows\\System32\\cmd.exe");
    expect(launch.args.slice(0, 3)).toEqual(["/d", "/s", "/c"]);
    expect(launch.args[3]).toContain("C:\\My^ Tools\\agent.cmd");
    expect(launch.args[3]).toContain("two^ words^");
    expect(launch.windowsVerbatimArguments).toBe(true);
  });

  test("resolves bare Windows npm shims through PATH/PATHEXT and double-escapes their args", () => {
    const resolved: string[] = [];
    const launch = buildAgentSpawnCommand("npx", ["@scope/agent", "two words"], {
      platform: "win32",
      env: { Path: "C:\\node;D:\\tools", PATHEXT: ".EXE;.CMD" },
      exists: (candidate) => {
        resolved.push(candidate);
        return candidate === "C:\\node\\npx.CMD";
      },
    });
    expect(resolved).toContain("C:\\node\\npx.CMD");
    expect(launch.args[3]).toContain("C:\\node\\npx.CMD");
    // Not a node_modules/.bin shim, so single-caret escaping applies.
    expect(launch.args[3]).toContain("^\"two^ words^\"");
    expect(launch.args[3]).not.toContain("^^^\"");
    expect(launch.windowsVerbatimArguments).toBe(true);
  });

  test("leaves real Windows executables and POSIX commands direct", () => {
    expect(buildAgentSpawnCommand("C:\\tools\\agent.exe", ["acp"], {
      platform: "win32",
      exists: () => true,
    })).toEqual({ command: "C:\\tools\\agent.exe", args: ["acp"] });
    expect(buildAgentSpawnCommand("npx", ["agent"], {
      platform: "win32",
      env: { PATH: "C:\\node" },
      exists: () => false,
    })).toEqual({ command: "npx", args: ["agent"] });
  });
});

describe("ACP child environment isolation", () => {
  test("inherits everything when no allow/block policy is configured", () => {
    expect(buildAgentProcessEnv({ parentEnv: { PATH: "/bin", SECRET: "kept" } }))
      .toEqual({ PATH: "/bin", SECRET: "kept" });
  });

  test("an empty allowlist keeps essentials, LC_/XDG_ names and auth grants", () => {
    const env = buildAgentProcessEnv({
      parentEnv: {
        PATH: "/bin", HOME: "/home/me", SECRET: "dropped", LANG: "en_US.UTF-8",
        LC_ALL: "C", XDG_CONFIG_HOME: "/xdg", ACPX_AUTH_TOKEN: "grant", PATH_EXTRA: "dropped",
      },
      agentProcessEnvAllow: [],
      platform: "linux",
    });
    expect(env).toEqual({
      PATH: "/bin", HOME: "/home/me", LANG: "en_US.UTF-8", LC_ALL: "C",
      XDG_CONFIG_HOME: "/xdg", ACPX_AUTH_TOKEN: "grant",
    });
  });

  test("block wins over allow and inheritance, while the explicit overlay wins last", () => {
    const parent = { PATH: "/bin", TOKEN: "parent", ACPX_AUTH_TOKEN: "protected" };
    const env = buildAgentProcessEnv({
      parentEnv: parent,
      agentProcessEnvAllow: ["TOKEN"],
      agentProcessEnvBlock: ["TOKEN", "ACPX_AUTH_TOKEN"],
      agentProcessEnv: { TOKEN: "explicit", ONLY_CHILD: "yes" },
      platform: "linux",
    });
    expect(env).toEqual({ PATH: "/bin", ACPX_AUTH_TOKEN: "protected", TOKEN: "explicit", ONLY_CHILD: "yes" });
    expect(parent).toEqual({ PATH: "/bin", TOKEN: "parent", ACPX_AUTH_TOKEN: "protected" });
  });

  test("compares names case-insensitively on Windows", () => {
    const env = buildAgentProcessEnv({
      parentEnv: { Path: "C:\\bin", SystemRoot: "C:\\Windows", Secret: "parent" },
      agentProcessEnvAllow: ["secret"],
      agentProcessEnvBlock: ["SECRET"],
      agentProcessEnv: { secret: "explicit" },
      platform: "win32",
    });
    expect(env.Path).toBe("C:\\bin");
    expect(env.SystemRoot).toBe("C:\\Windows");
    expect(env.Secret).toBeUndefined();
    expect(env.secret).toBe("explicit");
  });

  test("validates policy names and overlay values once at the boundary", () => {
    expect(() => buildAgentProcessEnv({ agentProcessEnvAllow: ["BAD=NAME"] })).toThrow(/agentProcessEnvAllow/);
    expect(() => buildAgentProcessEnv({ agentProcessEnvBlock: [""] })).toThrow(/agentProcessEnvBlock/);
    expect(() => buildAgentProcessEnv({ agentProcessEnv: { BAD: "nul\0value" } })).toThrow(/agentProcessEnv/);
  });
});

describe("ACP process lifecycle and diagnostics", () => {
  test("orders lifecycle events, captures stderr, and attributes a non-zero exit", async () => {
    const events: string[] = [];
    let exit: AcpProcessExit | undefined;
    const child = await spawnAcpProcess({
      command: process.execPath,
      args: ["-e", "process.stdout.write('ready'); process.stderr.write('first\\nsecond'); process.exitCode = 7"],
      cwd: process.cwd(),
      launchId: "launch-test",
      processLaunchScope: { kind: "runtime-probe", agent: "codex" },
      processLifecycle: {
        onBeforeSpawn(launch) { events.push(`before:${launch.launchId}`); },
        onSpawned(started) { events.push(`spawned:${started.pid}`); },
        onExit(observed) { events.push("exit"); exit = observed; },
      },
    });
    expect(events).toEqual(["before:launch-test", `spawned:${child.child.pid}`]);
    expect(child.launch.scope).toEqual({ kind: "runtime-probe", agent: "codex" });
    expect(child.started.pid).toBe(child.child.pid);
    const result = await child.waitForExit();
    expect(child.stderrSummary()).toBe("first second");
    expect(result.exitCode).toBe(7);
    expect(result.signal).toBeNull();
    expect(exit).toEqual(result);
    expect(events.at(-1)).toBe("exit");
  });

  test("retains only the bounded stderr tail and bounds the summary", async () => {
    const child = await spawnAcpProcess({
      command: process.execPath,
      args: ["-e", "process.stderr.write('x'.repeat(4096) + 'TAIL')"],
      cwd: process.cwd(),
      maxStderrBytes: 1024,
      maxStderrSummaryChars: 64,
    });
    await child.waitForExit();
    expect(Buffer.byteLength(child.getStderr(), "utf8")).toBeLessThanOrEqual(1024);
    expect(child.getStderr().endsWith("TAIL")).toBe(true);
    expect(child.stderrSummary().length).toBeLessThanOrEqual(64);
    expect(child.stderrSummary().endsWith("TAIL")).toBe(true);
  });

  test("supports disabling stderr retention", async () => {
    const child = await spawnAcpProcess({
      command: process.execPath,
      args: ["-e", "process.stderr.write('secret')"],
      cwd: process.cwd(),
      maxStderrBytes: 0,
    });
    await child.waitForExit();
    expect(child.getStderr()).toBe("");
    expect(child.stderrSummary()).toBe("");
  });

  test("a rejected onBeforeSpawn prevents launch and preserves the rejection", async () => {
    const rejection = new Error("admission denied");
    let failureEvents = 0;
    await expect(spawnAcpProcess({
      command: "this-command-must-not-be-spawned",
      args: [],
      cwd: process.cwd(),
      processLifecycle: {
        onBeforeSpawn() { throw rejection; },
        onSpawnFailed() { failureEvents += 1; },
      },
    })).rejects.toBe(rejection);
    expect(failureEvents).toBe(0);
  });

  test("attributes spawn ENOENT and reports the failure lifecycle event", async () => {
    let failure: { error: unknown; command: string } | undefined;
    const command = `missing-acp-agent-${process.pid}-${Date.now()}`;
    await expect(spawnAcpProcess({
      command,
      args: ["acp"],
      cwd: process.cwd(),
      processLifecycle: {
        onSpawnFailed(observed) {
          failure = observed;
          throw new Error("failure observer failed");
        },
      },
    })).rejects.toMatchObject({ name: "AgentSpawnError", kind: "not-found", code: "ENOENT", command });
    expect(failure?.command).toBe(command);
    expect(failure?.error).toBeInstanceOf(AgentSpawnError);
  });

  test("cleans up a spawned-but-rejected child before returning and still reports its exit", async () => {
    const rejection = new Error("spawn admission rejected");
    let exit: AcpProcessExit | undefined;
    await expect(spawnAcpProcess({
      command: process.execPath,
      args: ["-e", "setTimeout(() => {}, 10000)"],
      cwd: process.cwd(),
      processLifecycle: {
        onSpawned() { throw rejection; },
        onExit(observed) { exit = observed; },
      },
    })).rejects.toBe(rejection);
    expect(exit).toBeDefined();
    expect(exit!.pid).toBeGreaterThan(0);
    if (process.platform !== "win32") expect(exit!.signal).toBe("SIGKILL");
  });

  test("terminateTree releases the ACP root through the platform tree-cleanup path", async () => {
    const acpProcess = await spawnAcpProcess({
      command: process.execPath,
      args: ["-e", "setTimeout(() => {}, 10000)"],
      cwd: process.cwd(),
    });
    await acpProcess.terminateTree("SIGKILL");
    const exit = await acpProcess.waitForExit();
    expect(exit.pid).toBe(acpProcess.started.pid);
  });

  test("failure/exit observer errors do not replace process outcomes", async () => {
    const child = await spawnAcpProcess({
      command: process.execPath,
      args: ["-e", "process.exit(3)"],
      cwd: process.cwd(),
      processLifecycle: {
        onExit() { throw new Error("observer failed"); },
      },
    });
    expect((await child.waitForExit()).exitCode).toBe(3);
  });
});
