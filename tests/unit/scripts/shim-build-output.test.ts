import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";

import { afterAll, expect, test } from "bun:test";
import {
  antigravityAcpShimArgv,
  resolveAntigravityAcpShimEntry,
} from "../../../src/adapters/antigravity-shim";
import { hermesAcpShimArgv, resolveHermesAcpShimEntry } from "../../../src/adapters/hermes-shim";

/**
 * The shim entries the launchers hand to acpx must exist under the layout the
 * build actually emits.
 *
 * Both shims are spawned as separate processes by acpx, so a wrong path is not
 * a type error or a bundling warning — it is a spawn failure at session start,
 * on a machine that has no dev tree.
 *
 * The layout is flat (`<dist>/adapters/<name>-acp-shim.js`) because
 * `bun build --outdir ./dist --root ./src` pins it, and that flatness is
 * load-bearing far beyond these two files: `package.json`'s `bin`,
 * `scripts/verify-publish.mjs`'s required-file list, the runtime-worker path in
 * `src/sessions/session-service.ts`, and the Windows packaged-CLI smoke all name
 * `dist/cli.js` and friends literally. Without `--root`, bun infers a common
 * root from the entrypoint set, and adding one entrypoint (antigravity-acp-shim)
 * silently re-nested every output under `dist/src/`.
 *
 * The guard builds the shims into a scratch dist with the real flags and
 * resolves against THAT, so it never depends on the repo's own dist/ state —
 * `npm test` runs before CI's build step, where dist/ may hold unrelated
 * artifacts or none of ours.
 */

const ROOT = resolve(import.meta.dir, "../../..");

/** A bundled install's module URL: a `.js` file directly under `dist/`.
 *
 * Deliberately NOT `import.meta.url`, which is a `.ts` source path when this
 * suite runs from a checkout and would exercise the dev branch instead of the
 * one that ships.
 */
function bundledModuleUrl(dist: string): string {
  return pathToFileURL(join(dist, "cli.js")).href;
}

/** Build the shim entrypoints into a scratch dist with the real build flags.
 * Returns null when bun is unavailable — there is nothing to verify with. */
function buildScratchDist(): string | null {
  const bun = Bun.which("bun");
  if (bun === null) return null;
  const out = join(mkdtempSync(join(tmpdir(), "xacpx-shim-build-")), "dist");
  const result = spawnSync(
    bun,
    [
      "build",
      "./src/adapters/hermes-acp-shim.ts",
      "./src/adapters/antigravity-acp-shim.ts",
      "--outdir",
      out,
      "--root",
      "./src",
      "--target",
      "node",
    ],
    { cwd: ROOT, encoding: "utf8" },
  );
  if (result.error !== undefined || result.status !== 0) {
    throw new Error(
      `shim build failed: ${result.error?.message ?? result.stderr?.slice(-800) ?? `exit ${result.status}`}`,
    );
  }
  return out;
}

const scratchDist = buildScratchDist();
afterAll(() => {
  if (scratchDist === null) return;
  rmSync(resolve(scratchDist, ".."), { recursive: true, force: true });
});

function entries(): Array<{ name: string; entry: string }> {
  if (scratchDist === null) return [];
  const moduleUrl = bundledModuleUrl(scratchDist);
  return [
    { name: "antigravity", entry: resolveAntigravityAcpShimEntry(moduleUrl) },
    { name: "hermes", entry: resolveHermesAcpShimEntry(moduleUrl) },
  ];
}

test("the shim entries the launchers produce exist under the built layout", () => {
  if (scratchDist === null) return; // No bun on PATH: nothing to verify with.
  const missing = entries().filter((e) => !existsSync(e.entry)).map((e) => `${e.name}: ${e.entry}`);
  expect(missing).toEqual([]);
});

test("each shim entry resolves to a .js file directly under dist/adapters", () => {
  for (const { entry } of entries()) {
    expect(entry.endsWith(".js")).toBe(true);
    expect(entry).toMatch(/[\\/]dist[\\/]adapters[\\/][a-z-]+-acp-shim\.js$/);
    // A source path leaking in means the resolver took its dev branch.
    expect(entry).not.toMatch(/[\\/]src[\\/]adapters[\\/][a-z-]+-acp-shim\.ts$/);
  }
});

test("the launchers' argv points at the same entry the resolver computes", () => {
  if (scratchDist === null) return;
  const moduleUrl = bundledModuleUrl(scratchDist);
  // Guards against the argv helper and the entry resolver drifting apart, which
  // would spawn a process that does not exist.
  expect(antigravityAcpShimArgv(process.execPath, resolveAntigravityAcpShimEntry(moduleUrl))[1]).toBe(
    resolveAntigravityAcpShimEntry(moduleUrl),
  );
  expect(hermesAcpShimArgv(process.execPath, resolveHermesAcpShimEntry(moduleUrl))[1]).toBe(
    resolveHermesAcpShimEntry(moduleUrl),
  );
});

test("the shim entries are published by package.json's files field", () => {
  // `files: ["dist"]` is what ships them. If an entry ever lands outside dist/,
  // this is the only thing that would notice before a release.
  const pkg = require(join(ROOT, "package.json")) as { files?: string[] };
  expect(pkg.files).toContain("dist");
});
