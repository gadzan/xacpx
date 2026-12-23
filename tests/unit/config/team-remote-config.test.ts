import { expect, test } from "bun:test";

import { parseConfig } from "../../../src/config/load-config";

function raw(teamRemote?: unknown) {
  return {
    transport: { type: "acpx-bridge" },
    agents: { codex: { driver: "codex" } },
    workspaces: { backend: { cwd: "/tmp/backend" } },
    ...(teamRemote !== undefined ? { teamRemote } : {}),
  };
}

test("team remote defaults to disabled and accepts only explicit opt-in", () => {
  expect(parseConfig(raw()).teamRemote).toBeUndefined();
  expect(parseConfig(raw({})).teamRemote).toEqual({ enabled: false });
  expect(parseConfig(raw({ enabled: true })).teamRemote).toEqual({ enabled: true });
  expect(parseConfig(raw({ enabled: true, linkTtlDays: 3 })).teamRemote)
    .toEqual({ enabled: true, linkTtlDays: 3 });
});

test("team remote rejects malformed config instead of failing open", () => {
  expect(() => parseConfig(raw(true))).toThrow("teamRemote must be an object");
  expect(() => parseConfig(raw({ enabled: "yes" }))).toThrow("teamRemote.enabled must be a boolean");
  expect(() => parseConfig(raw({ linkTtlDays: 0 }))).toThrow("teamRemote.linkTtlDays must be a positive number");
  expect(() => parseConfig(raw({ linkTtlDays: "7" }))).toThrow("teamRemote.linkTtlDays must be a positive number");
});
