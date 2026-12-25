/**
 * IM-051 child probe. Runs in a FRESH process (spawned by
 * channel-set-enabled-rpc.test.ts) so the OPENCLAW_STATE_DIR weixin
 * pairing state can never leak across the batch (channel-status.test.ts
 * sets the same env var in-process; the two must not race).
 *
 * Drives the real lifecycle service (`setChannelLifecycle`) — the exact
 * surface the IM-051 RPC delegates to — against a config whose weixin
 * channel starts disabled:
 *  1. enable(true)   -> must refuse `not-configured` (no paired account)
 *  2. write a paired account file (indexed + token)
 *  3. enable(true)   -> must succeed `changed: true`
 *  4. disable(false) -> must succeed `changed: true`, and the account
 *     files must survive byte-identical.
 *
 * Output: one JSON line on stdout prefixed with PROBE_RESULT=.
 */
import { mkdtemp, readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { ConfigStore } from "../../../src/config/config-store";
import { setChannelLifecycle } from "../../../src/channels/channel-lifecycle-service";
import { hasChannelFactory } from "../../../src/channels/create-channel";
import { registerChannelPlugin } from "../../../src/channels/plugin";
import weixinPlugin from "../../../packages/channel-weixin/src/index";

const definition = weixinPlugin.channels![0]!;
if (!hasChannelFactory(definition.type)) registerChannelPlugin(definition);

const TOKEN = "wx-SECRET-should-never-leak";
const stateDir = process.env.OPENCLAW_STATE_DIR ?? "";
const dir = await mkdtemp(path.join(tmpdir(), "im051-wx-child-"));
const configPath = path.join(dir, "config.json");
await writeFile(configPath, JSON.stringify({
  transport: { type: "acpx-bridge" },
  agents: { codex: { driver: "codex" } },
  workspaces: { backend: { cwd: dir } },
  channels: [
    { id: "feishu", type: "feishu", enabled: true, options: { appId: "cli_main", appSecret: "fake-feishu-secret-001", domain: "feishu" } },
    { id: "weixin", type: "weixin", enabled: false },
  ],
}));
const store = new ConfigStore(configPath);
const before = await readFile(configPath, "utf8");

const refused = await setChannelLifecycle(store, { type: "weixin", enabled: true });
const unchangedAfterRefusal = (await readFile(configPath, "utf8")) === before;

const accountsDir = path.join(stateDir, "openclaw-weixin", "accounts");
await mkdir(accountsDir, { recursive: true });
await writeFile(path.join(accountsDir, "main.json"), JSON.stringify({ token: TOKEN }));
await writeFile(path.join(stateDir, "openclaw-weixin", "accounts.json"), JSON.stringify(["main"]));

const enabled = await setChannelLifecycle(store, { type: "weixin", enabled: true });
const disabled = await setChannelLifecycle(store, { type: "weixin", enabled: false });
const mainFile = await readFile(path.join(accountsDir, "main.json"), "utf8");
const indexFile = await readFile(path.join(stateDir, "openclaw-weixin", "accounts.json"), "utf8");

process.stdout.write(`PROBE_RESULT=${JSON.stringify({
  refused,
  unchangedAfterRefusal,
  enabled,
  disabled,
  mainFileHasToken: mainFile.includes(TOKEN),
  indexHasMain: indexFile.includes("main"),
})}\n`);
