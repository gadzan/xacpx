import { expect, test } from "bun:test";
import { join } from "node:path";

import { checkAntigravity } from "../../../src/doctor/checks/antigravity-check";
import type { AppConfig } from "../../../src/config/types";

function config(agents: Record<string, { driver: string }>): AppConfig {
  return { agents, workspaces: {} } as unknown as AppConfig;
}

const WITH_ANTIGRAVITY = config({ antigravity: { driver: "antigravity" } });
const WITHOUT = config({ codex: { driver: "codex" } });

function options(overrides: {
  config?: AppConfig;
  onPath?: (binary: string) => boolean;
  settings?: string | null;
  env?: NodeJS.ProcessEnv;
  home?: string;
} = {}) {
  return {
    config: overrides.config ?? WITH_ANTIGRAVITY,
    platform: "darwin" as NodeJS.Platform,
    onPath: overrides.onPath ?? (() => true),
    readSettings: async () => overrides.settings ?? null,
    env: overrides.env ?? {},
    ...(overrides.home !== undefined ? { home: overrides.home } : {}),
  };
}

test("skipped unless a configured agent uses the antigravity driver", async () => {
  const skipped = await checkAntigravity(options({ config: WITHOUT }));
  expect(skipped).toEqual({
    id: "antigravity",
    label: "Antigravity",
    severity: "skip",
    summary: "no configured agent uses the antigravity driver",
  });
  // A custom name using the driver still counts.
  const renamed = await checkAntigravity(options({ config: config({ myAg: { driver: "antigravity" } }) }));
  expect(renamed.severity).not.toBe("skip");
});

test("passes when the runtime is on PATH and the profile is signed in unattended", async () => {
  const result = await checkAntigravity(
    options({ settings: JSON.stringify({ auth: { type: "oauth-personal" } }) }),
  );
  expect(result.severity).toBe("pass");
  expect(result.summary).toContain("agy acp");
  expect(result.summary).toContain("oauth-personal");
  expect(result.details).toContain("runtime: agy acp");
});

test("only the new agy CLI is enough for the runtime check", async () => {
  const result = await checkAntigravity(
    options({
      onPath: (binary) => binary === "agy",
      settings: JSON.stringify({ auth: { type: "oauth-personal" } }),
    }),
  );
  expect(result.severity).toBe("pass");
  expect(result.details).toContain("runtime: agy acp");
});

test("falls back to the legacy standalone runtime on each platform", async () => {
  const darwin = await checkAntigravity(
    options({
      onPath: (binary) => binary === "agy_acp_server.par",
      settings: JSON.stringify({ auth: { type: "oauth-personal" } }),
    }),
  );
  expect(darwin.severity).toBe("pass");
  expect(darwin.details).toContain("runtime: agy_acp_server.par");

  const windows = await checkAntigravity({
    ...options({
      onPath: (binary) => binary === "agy_acp_server.exe",
      settings: JSON.stringify({ auth: { type: "oauth-personal" } }),
    }),
    platform: "win32",
  });
  expect(windows.severity).toBe("pass");
  expect(windows.details).toContain("runtime: agy_acp_server.exe");
});

test("prefers agy acp when both runtimes are installed", async () => {
  const seen: string[] = [];
  const result = await checkAntigravity(
    options({
      onPath: (binary) => { seen.push(binary); return true; },
      settings: JSON.stringify({ auth: { type: "oauth-personal" } }),
    }),
  );
  expect(seen).toEqual(["agy"]);
  expect(result.details).toContain("runtime: agy acp");
});

test("a missing runtime binary is reported with the download guidance", async () => {
  const result = await checkAntigravity(
    options({ onPath: () => false, settings: JSON.stringify({ auth: { type: "oauth-personal" } }) }),
  );
  expect(result.severity).toBe("fail");
  expect(result.details).toEqual(["ACP runtime executable not found on PATH: agy or agy_acp_server.par"]);
  expect(result.suggestions?.join(" ")).toContain("official ACP registry");
  expect(result.suggestions?.join(" ")).toContain("agy acp");
});

test("POSIX falls back to the .par, not the .exe", async () => {
  const seen: string[] = [];
  const result = await checkAntigravity(
    options({
      onPath: (binary) => {
        seen.push(binary);
        return binary === "agy_acp_server.par";
      },
      settings: JSON.stringify({ auth: { type: "oauth-personal" } }),
    }),
  );
  expect(seen).toEqual(["agy", "agy_acp_server.par"]);
  expect(result.details).toContain("runtime: agy_acp_server.par");
});

test("a missing or unreadable profile is reported with the sign-in guidance", async () => {
  const missing = await checkAntigravity(options({ settings: null }));
  expect(missing.severity).toBe("fail");
  expect(missing.details?.[0]).toContain("no readable auth settings at");
  expect(missing.suggestions?.join(" ")).toContain("interactive ACP client");

  const corrupt = await checkAntigravity(options({ settings: "{not json" }));
  expect(corrupt.severity).toBe("fail");
  expect(corrupt.details?.[0]).toContain("no readable auth settings at");
});

test("a browser sign-in auth type cannot start unattended", async () => {
  const result = await checkAntigravity(
    options({ settings: JSON.stringify({ auth: { type: "browser" } }) }),
  );
  expect(result.severity).toBe("fail");
  expect(result.details).toEqual(['auth type "browser" cannot start unattended']);
  expect(result.suggestions?.join(" ")).toContain("oauth-personal");
});

test("both missing prerequisites are reported together", async () => {
  const result = await checkAntigravity(options({ onPath: () => false, settings: null }));
  expect(result.severity).toBe("fail");
  expect(result.summary).toBe("2 prerequisites are missing");
  expect(result.details).toHaveLength(2);
  expect(result.suggestions).toHaveLength(2);
});

test("the profile root is GEMINI_HOME, not HOME", async () => {
  let readPath = "";
  const result = await checkAntigravity({
    ...options({ settings: JSON.stringify({ auth: { type: "oauth-personal" } }) }),
    readSettings: async (path) => {
      readPath = path;
      return JSON.stringify({ auth: { type: "oauth-personal" } });
    },
    env: { GEMINI_HOME: "/custom/gemini" },
    home: "/should/not/be/used",
  });
  expect(readPath).toBe(join("/custom/gemini", "antigravity-acp", "settings.json"));
  expect(result.details).toContain(`auth profile: ${join("/custom/gemini", "antigravity-acp", "settings.json")}`);
});

// The production caller passes ONLY `{ config }` — no `env`, no `home`. A check
// that defaulted to `{}` would read `~/.gemini` while the runtime honours
// `GEMINI_HOME`, reporting a false failure on a correctly configured machine
// (or a false pass while spawn fails). This pins the real call shape.
test("honours GEMINI_HOME from the process environment with no env option", async () => {
  const previous = process.env.GEMINI_HOME;
  process.env.GEMINI_HOME = "/process/gemini";
  let readPath = "";
  try {
    const result = await checkAntigravity({
      config: WITH_ANTIGRAVITY,
      platform: "darwin",
      onPath: () => true,
      readSettings: async (path) => {
        readPath = path;
        return JSON.stringify({ auth: { type: "oauth-personal" } });
      },
    });
    expect(readPath).toBe(join("/process/gemini", "antigravity-acp", "settings.json"));
    expect(result.severity).toBe("pass");
  } finally {
    if (previous === undefined) delete process.env.GEMINI_HOME;
    else process.env.GEMINI_HOME = previous;
  }
});

// An explicit `env` still wins over the process environment.
test("an explicit env overrides the process environment", async () => {
  const previous = process.env.GEMINI_HOME;
  process.env.GEMINI_HOME = "/process/gemini";
  let readPath = "";
  try {
    await checkAntigravity({
      config: WITH_ANTIGRAVITY,
      platform: "darwin",
      onPath: () => true,
      env: { GEMINI_HOME: "/explicit/gemini" },
      readSettings: async (path) => {
        readPath = path;
        return null;
      },
    });
    expect(readPath).toBe(join("/explicit/gemini", "antigravity-acp", "settings.json"));
  } finally {
    if (previous === undefined) delete process.env.GEMINI_HOME;
    else process.env.GEMINI_HOME = previous;
  }
});
