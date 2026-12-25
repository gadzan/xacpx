import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "bun:test";

import { persistBuiltinPluginEnabled } from "../../../src/kernel/plugins/bot-lego/state";
import { OFFICIAL_BOT_PLUGIN_IDS } from "../../../src/kernel/plugins/bot-lego/ids";

function cleanup(path: string) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try { rmSync(path, { recursive: true, force: true }); return; } catch { Bun.sleepSync(25); }
  }
}

test("concurrent official plugin state writes keep every disabled id", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-builtin-state-"));
  const path = join(root, "builtin-plugins.json");
  try {
    await Promise.all([...OFFICIAL_BOT_PLUGIN_IDS].map((id) => persistBuiltinPluginEnabled(path, id, false)));
    const state = JSON.parse(readFileSync(path, "utf8")) as { disabled: string[] };
    // Wave 4A: fragment ids fold into the plugin-bots domain on write.
    expect(new Set(state.disabled)).toEqual(new Set(["plugin-bots"]));

    await persistBuiltinPluginEnabled(path, "plugin-bots", true);
    expect((JSON.parse(readFileSync(path, "utf8")) as { disabled: string[] }).disabled).toEqual([]);
  } finally {
    cleanup(root);
  }
});
