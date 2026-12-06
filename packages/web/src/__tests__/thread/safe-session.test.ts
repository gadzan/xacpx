import { describe, expect, it } from "vitest";
import { advanceSafeSession, isSafeLocation, workbenchShellKey } from "../../lib/safe-session";

describe("workbench safe session", () => {
  it("recognizes the rescue paths and the safe query", () => {
    expect(isSafeLocation("/__rescue", undefined)).toBe(true);
    expect(isSafeLocation("/__rescue/plugins/web", undefined)).toBe(true);
    expect(isSafeLocation("/", "1")).toBe(true);
    expect(isSafeLocation("/", ["1"])).toBe(true);
    expect(isSafeLocation("/", undefined)).toBe(false);
  });

  it("keeps safe mode after a query-based entry and the startup query cleanup", () => {
    let active = advanceSafeSession(false, "/", undefined);
    expect(active).toBe(false);
    expect(workbenchShellKey("/", active)).toBe("/:normal");

    active = advanceSafeSession(active, "/", "1");
    expect(active).toBe(true);
    expect(workbenchShellKey("/", active)).toBe("/:safe");

    // The startup history rewrite drops ?safe=1. It must not remount the shell
    // or disable safe mode.
    active = advanceSafeSession(active, "/", undefined);
    expect(active).toBe(true);
    expect(workbenchShellKey("/", active)).toBe("/:safe");
  });

  it("remounts when a path change enters the rescue page", () => {
    expect(workbenchShellKey("/__rescue", true)).not.toBe(workbenchShellKey("/", false));
  });
});
