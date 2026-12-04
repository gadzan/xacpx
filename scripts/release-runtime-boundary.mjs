/**
 * Release-boundary test: the published xacpx tarball must install and start
 * its CLI without the removed bridge/runtime-worker subprocess entrypoints.
 * The script builds from the current checkout, packs exactly like the release
 * workflow, installs into an empty production tree, runs the packed CLI, and
 * asserts that no bridge or per-session worker bundle leaked into the package.
 *
 * Prompt.plan/event mapping remains covered by the in-process runtime tests;
 * this gate owns the shipped filesystem and executable boundary.
 *
 * Usage: node ./scripts/release-runtime-boundary.mjs [--keep-stage]
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const KEEP = process.argv.includes("--keep-stage");

function sh(cmd, args, options) {
  return execFileSync(cmd, args, {
    stdio: "pipe",
    encoding: "utf8",
    timeout: 600_000,
    ...(process.platform === "win32" ? { shell: true } : {}),
    ...options,
  });
}

const stage = mkdtempSync(join(tmpdir(), "xacpx-release-boundary-"));
const cleanup = () => {
  if (!KEEP) rmSync(stage, { recursive: true, force: true });
};
process.on("exit", cleanup);

console.log("building dist/ from current checkout (bun run build)...");
sh("bun", ["run", "build"], { cwd: REPO });
const tarball = sh("npm", ["pack", "--pack-destination", stage], { cwd: REPO }).trim().split("\n").pop().trim();
const tarballPath = join(stage, tarball);
console.log(`packed: ${tarballPath}`);

const installDir = join(stage, "install");
mkdirSync(installDir, { recursive: true });
sh("npm", ["init", "-y"], { cwd: installDir });
sh(
  "npm",
  [
    "install",
    tarballPath,
    "--omit=dev",
    "--no-audit",
    "--no-fund",
    "--registry=https://registry.npmjs.org/",
  ],
  { cwd: installDir },
);
console.log("tarball installed (production tree)");

const packageRoot = join(installDir, "node_modules", "@ganglion", "xacpx");
const packageJson = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8"));
const cli = join(packageRoot, "dist", "cli.js");
if (!existsSync(cli)) {
  throw new Error("packed tarball is missing dist/cli.js");
}
for (const removed of [
  "dist/bridge/bridge-main.js",
  "dist/bridge/engine/runtime/runtime-worker-main.js",
]) {
  if (existsSync(join(packageRoot, removed))) {
    throw new Error(`packed tarball still ships removed subprocess entrypoint: ${removed}`);
  }
}

const version = sh("node", [cli, "--version"], { cwd: installDir }).trim();
if (version !== packageJson.version) {
  throw new Error(`packed CLI version mismatch: ${version} != ${packageJson.version}`);
}
const help = sh("node", [cli, "--help"], { cwd: installDir });
if (!help.includes("channel") || !help.includes("doctor")) {
  throw new Error("packed CLI help is missing the channel/doctor surface");
}

console.log(`PASS: release tarball CLI ${version} starts without bridge/worker subprocess bundles.`);
