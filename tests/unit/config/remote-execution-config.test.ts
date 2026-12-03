import { expect, test } from "bun:test";

import { parseConfig } from "../../../src/config/load-config";

function raw(remoteExecution?: unknown) {
  return {
    transport: { type: "acpx-bridge" },
    agents: { codex: { driver: "codex" } },
    workspaces: { backend: { cwd: "/tmp/backend" } },
    ...(remoteExecution !== undefined ? { remoteExecution } : {}),
  };
}

test("remote execution is absent by default and enabled only by explicit config", () => {
  expect(parseConfig(raw()).remoteExecution).toBeUndefined();
  expect(parseConfig(raw({})).remoteExecution).toEqual({ enabled: false, allowedAgents: [] });
  expect(parseConfig(raw({ enabled: true, allowedAgents: ["codex", " codex ", "claude"] })).remoteExecution)
    .toEqual({ enabled: true, allowedAgents: ["codex", "claude"] });
});

test("remote execution rejects malformed policy instead of failing open", () => {
  expect(() => parseConfig(raw(true))).toThrow("remoteExecution must be an object");
  expect(() => parseConfig(raw({ enabled: "yes" }))).toThrow("remoteExecution.enabled must be a boolean");
  expect(() => parseConfig(raw({ allowedAgents: "codex" }))).toThrow("remoteExecution.allowedAgents must be an array");
  expect(() => parseConfig(raw({ allowedAgents: ["codex", ""] }))).toThrow("non-empty agent names");
});
