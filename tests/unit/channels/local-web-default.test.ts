import { expect, test } from "bun:test";

import {
  DEFAULT_LOCAL_WEB_PLUGIN,
  applyLocalWebDefault,
  localWebAddress,
  resolveLocalWebChannel,
} from "../../../src/channels/local-web-default";
import type { AppConfig } from "../../../src/config/types";

function baseConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    transport: { type: "acpx-bridge", permissionMode: "approve-all", nonInteractivePermissions: "deny" },
    logging: { level: "info", maxSizeBytes: 2097152, maxFiles: 5, retentionDays: 7 },
    channel: { type: "weixin", replyMode: "verbose" },
    channels: [],
    plugins: [],
    agents: {},
    workspaces: {},
    orchestration: {
      maxPendingAgentRequestsPerCoordinator: 3,
      allowWorkerChainedRequests: false,
      allowedAgentRequestTargets: [],
      allowedAgentRequestRoles: [],
      progressHeartbeatSeconds: 300,
    },
    ...overrides,
  };
}

test("empty channels enable the default local web workbench", () => {
  const result = applyLocalWebDefault(baseConfig(), { NODE_ENV: "production" });

  expect(result.injected).toBe(true);
  expect(result.web?.isDefault).toBe(true);
  expect(result.config.channels).toEqual([
    { id: "web", type: "web", enabled: true, options: { port: 7138, terminal: { enabled: false } } },
  ]);
  expect(result.config.plugins).toEqual([{ name: DEFAULT_LOCAL_WEB_PLUGIN, enabled: true }]);
});

test("an explicit web channel wins over the default, including its port and token", () => {
  const explicit = {
    id: "web",
    type: "web",
    enabled: true,
    options: { host: "127.0.0.1", port: 9999, token: "secret" },
  };
  const result = applyLocalWebDefault(baseConfig({ channels: [explicit] }), { NODE_ENV: "production" });

  expect(result.injected).toBe(true);
  expect(result.config.channels).toEqual([explicit]);
  expect(result.config.plugins).toEqual([{ name: DEFAULT_LOCAL_WEB_PLUGIN, enabled: true }]);
  expect(localWebAddress(explicit)).toEqual({ url: "http://127.0.0.1:9999", tokenRequired: true });
});

test("an explicit web channel does not duplicate an already configured web plugin", () => {
  const explicit = { id: "web", type: "web", enabled: true, options: { port: 9999 } };
  const plugins = [{ name: DEFAULT_LOCAL_WEB_PLUGIN, enabled: true }];
  const result = applyLocalWebDefault(baseConfig({ channels: [explicit], plugins }), { NODE_ENV: "production" });

  expect(result.injected).toBe(false);
  expect(result.config.channels).toEqual([explicit]);
  expect(result.config.plugins).toEqual(plugins);
});

test("an explicit disabled web channel suppresses the default", () => {
  const result = applyLocalWebDefault(baseConfig({
    channels: [{ id: "web", type: "web", enabled: false }],
  }), { NODE_ENV: "production" });

  expect(result).toMatchObject({ injected: false, web: null });
  expect(result.config.channels).toEqual([{ id: "web", type: "web", enabled: false }]);
});

test("tests and headless runs never inject the default web channel", () => {
  expect(resolveLocalWebChannel(baseConfig(), { NODE_ENV: "test" })).toBeNull();
  expect(resolveLocalWebChannel(baseConfig(), { XACPX_NO_DEFAULT_WEB: "1" })).toBeNull();
});

test("the default port can be overridden for isolated verification", () => {
  const result = resolveLocalWebChannel(baseConfig(), {
    NODE_ENV: "production",
    XACPX_DEFAULT_WEB_PORT: "17138",
  });

  expect(result?.channel.options).toEqual({ port: 17138, terminal: { enabled: false } });
});

test("an already configured web plugin is not injected twice", () => {
  const result = applyLocalWebDefault(baseConfig({
    plugins: [{ name: DEFAULT_LOCAL_WEB_PLUGIN, enabled: true }],
  }), { NODE_ENV: "production" });

  expect(result.config.plugins).toEqual([{ name: DEFAULT_LOCAL_WEB_PLUGIN, enabled: true }]);
  expect(result.config.channels).toHaveLength(1);
});

test("IPv6 hosts are bracketed in the printed URL", () => {
  expect(localWebAddress({ id: "web", type: "web", enabled: true, options: { host: "::1", port: 7138 } })).toEqual({
    url: "http://[::1]:7138",
    tokenRequired: false,
  });
});
