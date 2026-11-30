import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { expect, test } from "bun:test";

import {
  antigravityAcpShimArgv,
  resolveAntigravityAcpShimEntry,
} from "../../../src/adapters/antigravity-shim";
import { hermesAcpShimArgv, resolveHermesAcpShimEntry } from "../../../src/adapters/hermes-shim";

/**
 * The shim entries the launchers hand to acpx must exist on disk after a build.
 *
 * Both shims are spawned as separate processes by acpx, so a missing file is not
 * a type error or a bundling warning — it is a spawn failure at session start,
 * on a machine that has no dev tree.
 *
 * Both resolvers anchor on `<dist>/adapters/...`, which is what `bun build
 * --outdir ./dist --root ./src` emits. That flatness is load-bearing far beyond
 * these two files: `package.json`'s `bin`, `scripts/verify-publish.mjs`'s
 * required-file list, `src/sessions/session-service.ts`'s worker path, and the
 * Windows packaged-CLI smoke all name `dist/cli.js` and friends literally.
 * `--root ./src` is what pins it: without it, `bun build` infers a common
 * root from the entrypoint set, and adding an entrypoint (antigravity-acp-shim)
 * silently re-nested every output under `dist/src/`.
 */

const ROOT = resolve(import.meta.dir, "../../..");

/**
 * The module URL a bundled install would have: a `.js` file under `dist/`.
 *
 * Deliberately NOT `import.meta.url`, which is a `.ts` source path when this
 * suite runs from a checkout and would exercise the dev branch instead of the
 * one that ships.
 */
const BUNDLED_MODULE_URL = pathToFileURL(join(ROOT, "dist", "config", "resolve-agent-command.js")).href;

function bundledShimEntries(): Array<{ name: string; entry: string; exists: boolean }> {
  return [
    {
      name: "antigravity",
      entry: resolveAntigravityAcpShimEntry(BUNDLED_MODULE_URL),
      exists: existsSync(resolveAntigravityAcpShimEntry(BUNDLED_MODULE_URL)),
    },
    {
      name: "hermes",
      entry: resolveHermesAcpShimEntry(BUNDLED_MODULE_URL),
      exists: existsSync(resolveHermesAcpShimEntry(BUNDLED_MODULE_URL)),
    },
  ];
}

test("every bundled shim entry resolves to a .js file under the dist tree", () => {
  for (const shim of bundledShimEntries()) {
    expect(shim.entry.endsWith(".js")).toBe(true);
    expect(shim.entry.startsWith(join(ROOT, "dist"))).toBe(true);
    expect(shim.entry).toMatch(/[\\/]dist[\\/]adapters[\\/][a-z-]+-acp-shim\.js$/);
  }
});

test("every shim entry the launchers produce exists on disk after a build", () => {
  const built = bundledShimEntries();
  // A checkout with no dist/ cannot answer this; the test gate builds first.
  const anyBuilt = built.some((shim) => shim.exists);
  if (!anyBuilt) {
    expect(existsSync(join(ROOT, "dist"))).toBe(false);
    return;
  }
  const missing = built.filter((shim) => !shim.exists).map((shim) => `${shim.name}: ${shim.entry}`);
  expect(missing).toEqual([]);
});

test("the launchers' argv points at the same entry the resolver computes", () => {
  // Guards against the argv helper and the entry resolver drifting apart, which
  // would spawn a process that does not exist.
  expect(antigravityAcpShimArgv(process.execPath, resolveAntigravityAcpShimEntry(BUNDLED_MODULE_URL))[1]).toBe(
    resolveAntigravityAcpShimEntry(BUNDLED_MODULE_URL),
  );
  expect(hermesAcpShimArgv(process.execPath, resolveHermesAcpShimEntry(BUNDLED_MODULE_URL))[1]).toBe(
    resolveHermesAcpShimEntry(BUNDLED_MODULE_URL),
  );
});

test("the shim entries are published by package.json's files field", () => {
  // `files: ["dist"]` is what ships them. If an entry ever lands outside dist/,
  // this is the only thing that would notice before a release.
  const pkg = require(join(ROOT, "package.json")) as { files?: string[] };
  expect(pkg.files).toContain("dist");
});
