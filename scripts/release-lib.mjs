/**
 * Pure planning logic for coordinated releases.
 *
 * Everything here is a function of its arguments — no git, no filesystem, no
 * network — so the version policy and the derived-metadata table can be unit
 * tested directly. `scripts/release.mjs` supplies the git/file reads and the
 * writes; `docs/release-automation.md` documents the contract.
 *
 * The table below is the single source of truth for "which paths belong to
 * which published package". It has to stay in sync with the publish workflows
 * under `.github/workflows/publish-*.yml`.
 */

/** @typedef {"core"|"relay-protocol"|"web"|"control-bridge"|"relay"|"channel-relay"|"channel-web"|"channel-feishu"|"channel-discord"|"channel-yuanbao"|"channel-weixin"} PackageId */

/**
 * Published packages, in publish-dependency order.
 *
 * `sourcePaths` are repo-relative POSIX prefixes that make the package stale.
 * Docs and tests are deliberately excluded: neither changes shipped bytes, and
 * a release for them is noise.
 */
export const PACKAGE_REGISTRY = [
  {
    id: "relay-protocol",
    npmName: "@ganglion/xacpx-relay-protocol",
    tagPrefix: "relay-protocol-v",
    manifestPath: "packages/relay-protocol/package.json",
    sourcePaths: ["packages/relay-protocol/src/", "packages/relay-protocol/dist/"],
    // Zero runtime deps, and relay + channel-relay install it, so it must be on
    // npm before either of them starts.
    wave: 1,
  },
  {
    id: "web",
    npmName: "@ganglion/xacpx-web",
    tagPrefix: "web-v",
    manifestPath: "packages/web/package.json",
    // The dashboard is its own package. relay depends on it instead of embedding
    // a copy, so a UI-only change no longer ships as a relay release.
    sourcePaths: ["packages/web/src/", "packages/web/public/", "packages/web/assets/", "packages/web/index.js", "packages/web/index.d.ts"],
    wave: 2,
  },
  {
    id: "control-bridge",
    npmName: "@ganglion/xacpx-control-bridge",
    tagPrefix: "control-bridge-v",
    manifestPath: "packages/control-bridge/package.json",
    sourcePaths: ["packages/control-bridge/src/"],
    wave: 2,
  },
  {
    id: "relay",
    npmName: "@ganglion/xacpx-relay",
    tagPrefix: "relay-v",
    manifestPath: "packages/relay/package.json",
    sourcePaths: ["packages/relay/src/"],
    wave: 3,
  },
  {
    id: "channel-relay",
    npmName: "@ganglion/xacpx-channel-relay",
    tagPrefix: "channel-relay-v",
    manifestPath: "packages/channel-relay/package.json",
    sourcePaths: ["packages/channel-relay/src/"],
    pluginEntryPath: "packages/channel-relay/src/index.ts",
    wave: 3,
  },
  {
    id: "channel-web",
    npmName: "@ganglion/xacpx-channel-web",
    tagPrefix: "channel-web-v",
    manifestPath: "packages/channel-web/package.json",
    sourcePaths: ["packages/channel-web/src/"],
    pluginEntryPath: "packages/channel-web/src/index.ts",
    // The root package depends on this plugin to ship the default local web
    // workbench. It must publish before core in the same wave so `npm i -g`
    // resolves the range written into the core manifest.
    wave: 4,
  },
  {
    id: "core",
    npmName: "@ganglion/xacpx",
    tagPrefix: "v",
    manifestPath: "package.json",
    sourcePaths: ["src/", "patches/"],
    wave: 4,
  },
  {
    id: "channel-feishu",
    npmName: "@ganglion/xacpx-channel-feishu",
    tagPrefix: "channel-feishu-v",
    manifestPath: "packages/channel-feishu/package.json",
    sourcePaths: ["packages/channel-feishu/src/"],
    pluginEntryPath: "packages/channel-feishu/src/index.ts",
    wave: 4,
  },
  {
    id: "channel-discord",
    npmName: "@ganglion/xacpx-channel-discord",
    tagPrefix: "channel-discord-v",
    manifestPath: "packages/channel-discord/package.json",
    sourcePaths: ["packages/channel-discord/src/"],
    pluginEntryPath: "packages/channel-discord/src/index.ts",
    wave: 4,
  },
  {
    id: "channel-weixin",
    npmName: "@ganglion/xacpx-channel-weixin",
    tagPrefix: "channel-weixin-v",
    manifestPath: "packages/channel-weixin/package.json",
    sourcePaths: ["packages/channel-weixin/src/"],
    pluginEntryPath: "packages/channel-weixin/src/index.ts",
    wave: 4,
  },
  {
    id: "channel-yuanbao",
    npmName: "@ganglion/xacpx-channel-yuanbao",
    tagPrefix: "channel-yuanbao-v",
    manifestPath: "packages/channel-yuanbao/package.json",
    sourcePaths: ["packages/channel-yuanbao/src/"],
    wave: 4,
  },
];

/**
 * Per-package build script and publish-verification id.
 *
 * `publish`'s pre-flight gate needs to build and verify only the packages this
 * release ships. A package outside the release set owns no changed path (that
 * is what put it outside the set), so its artifact is the same one already on
 * npm — rebuilding it verifies a byte stream nobody is about to publish, while
 * the shipping packages are still built and verified in full. The unscoped
 * `verify:publish` still runs in the publish workflow before `npm publish`, so
 * nothing ships on the strength of this scope alone.
 */
export const RELEASE_ARTIFACTS = {
  core: { build: "build", verifyId: "root" },
  "relay-protocol": { build: "build:relay-protocol", verifyId: "relay-protocol" },
  web: { build: "build:web", verifyId: "web" },
  "control-bridge": { build: "build:control-bridge", verifyId: "control-bridge" },
  relay: { build: "build:relay", verifyId: "relay" },
  "channel-relay": { build: "build:channel-relay", verifyId: "channel-relay" },
  "channel-web": { build: "build:channel-web", verifyId: "channel-web" },
  "channel-feishu": { build: "build:channel-feishu", verifyId: "channel-feishu" },
  "channel-discord": { build: "build:channel-discord", verifyId: "channel-discord" },
  "channel-weixin": { build: "build:channel-weixin", verifyId: "channel-weixin" },
  "channel-yuanbao": { build: "build:channel-yuanbao", verifyId: "channel-yuanbao" },
};

/**
 * Builds, verification ids and extra compiles for a release set, or null when
 * any id is unmapped.
 *
 * Null means "run the unscoped gate": a package this map cannot describe is one
 * whose artifact cannot be assumed unchanged, and guessing there would trade a
 * minute of build time for a publish that fails after the tag exists.
 *
 * The one entry that is not "a package this release ships": a protocol release
 * rewrites the protocol range in consumers it is not publishing, so those
 * consumers are compiled even though their artifacts are not rebuilt. A consumer
 * that also ships is skipped — its own build compiles it. `web` is one of
 * those consumers even though its protocol range lives in devDependencies:
 * the published package has no runtime dependencies, and vue-tsc is what
 * notices a renamed protocol export.
 *
 * @param {string[]} releaseIds
 * @returns {{builds:string[], verifyIds:string[], compiles:Array<{id:string,command:string,args:string[],cwd?:string}>}|null}
 */
export function gateScope(releaseIds) {
  const specs = releaseIds.map((id) => RELEASE_ARTIFACTS[id]);
  if (specs.some((spec) => spec === undefined)) return null;
  const covered = new Set(releaseIds);
  // relay's own build runs `build:web` and `build:control-bridge`, and
  // channel-relay's build runs `build:control-bridge`, so those are already
  // typechecked.
  if (covered.has("relay")) {
    covered.add("web");
    covered.add("control-bridge");
  }
  if (covered.has("channel-relay")) covered.add("control-bridge");
  if (covered.has("channel-web")) {
    covered.add("web");
    covered.add("control-bridge");
  }
  const compiles = releaseIds.includes("relay-protocol")
    ? PROTOCOL_CONSUMERS
      .filter((id) => !covered.has(id))
      .map((id) => ({ id, ...PROTOCOL_CONSUMER_COMPILE[id] }))
    : [];
  return {
    builds: specs.map((spec) => spec.build),
    verifyIds: specs.map((spec) => spec.verifyId),
    compiles,
  };
}

/**
 * Plugins that pin `minXacpxVersion` and `peerDependencies.xacpx` to the exact
 * core release they were verified against.
 *
 * They statically import runtime named exports from `xacpx/plugin-api`, which
 * ESM resolves during linking — before the plugin's default export (and so
 * before `minXacpxVersion`'s runtime check) ever runs. The published floor is
 * the only guard, so it must track core on every core release.
 *
 * `channel-yuanbao` is deliberately absent: its floor is `0.17.0` and it does
 * not import the newer runtime exports.
 */
export const CORE_FLOOR_TRACKERS = ["channel-relay", "channel-feishu", "channel-discord", "channel-weixin"];

/**
 * The root package ships `@ganglion/xacpx-channel-web` so a plain global
 * install has the local web workbench. A channel-web release therefore has to
 * republish core with the matching caret range. Core is deliberately NOT a
 * floor tracker for channel-web: that would form a release cycle, and an older
 * verified channel-web keeps working against a newer core.
 */
export const CHANNEL_WEB_RANGE_FOLLOWERS = ["core"];

/** Every consumer compiled by the protocol release gate. */
export const PROTOCOL_CONSUMERS = ["relay", "web", "channel-relay", "channel-web", "control-bridge"];

/** Consumers that publish a relay-protocol range requiring release rewrites. */
export const PROTOCOL_RANGE_CONSUMERS = ["relay", "web", "channel-relay", "control-bridge"];

/**
 * Packages whose published dependency on `@ganglion/xacpx-web` must name the
 * web version that just shipped. npm's `^X.Y.Z` does not match `X.Y.Z-beta.N`,
 * so a dashboard beta would otherwise make `npm i -g @ganglion/xacpx-relay`
 * fail with ETARGET. These are republished with web, not merely rewritten.
 */
export const WEB_RANGE_FOLLOWERS = ["relay", "channel-web"];

/** No package retains a published dependency on the retired control bridge. */
export const BRIDGE_RANGE_FOLLOWERS = [];

/**
 * The local web channel no longer imports `@ganglion/xacpx-channel-relay/terminal`.
 */
export const CHANNEL_RELAY_RANGE_FOLLOWERS = [];

/**
 * How to compile each protocol consumer, for the gate that runs when the
 * protocol ships.
 *
 * A protocol release rewrites the range in all three consumers, but a consumer's
 * own build is only in the gate when that consumer also ships. Two things make
 * that a real hole rather than a theoretical one: the relay builds mark the
 * protocol `--external`, so a removed or renamed export surfaces when a consumer
 * is *compiled* rather than when it is bundled; and the root `tsc --noEmit` does
 * not cover this, because its `include` lists `src` only.
 *
 * Compiling is the cheap half of building. Measured here: 13s (relay), 17s
 * (channel-relay), 117s (web, vue-tsc).
 */
export const PROTOCOL_CONSUMER_COMPILE = {
  relay: {
    command: "bun",
    args: ["x", "tsc", "-p", "packages/relay/tsconfig.json"],
    prepare: ["build:control-bridge"],
  },
  "channel-relay": {
    command: "bun",
    args: ["x", "tsc", "-p", "packages/channel-relay/tsconfig.json"],
    prepare: ["build:control-bridge"],
  },
  web: { command: "bun", args: ["x", "vue-tsc", "--noEmit"], cwd: "packages/web", prepare: [] },
  "control-bridge": {
    command: "bun",
    args: ["x", "tsc", "-p", "packages/control-bridge/tsconfig.json"],
    prepare: ["build:plugin-api"],
  },
  "channel-web": {
    command: "bun",
    args: ["x", "tsc", "-p", "packages/channel-web/tsconfig.json"],
    prepare: ["build:channel-relay"],
  },
};

/** Files carrying the core-floor literals that must move with a core release. */
export const CORE_FLOOR_TEST_FILES = {
  "channel-relay": "tests/unit/packages/channel-relay/channel-relay-plugin.test.ts",
  "channel-feishu": "tests/unit/packages/channel-feishu/feishu-plugin.test.ts",
  "channel-discord": "tests/unit/packages/channel-discord/discord-plugin.test.ts",
  "channel-weixin": "tests/unit/packages/channel-weixin/weixin-plugin.test.ts",
  "channel-web": "tests/unit/packages/channel-web/plugin.test.ts",
};

export const METADATA_TEST_FILE = "tests/unit/packages/package-metadata.test.ts";

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
const BETA = /^beta\.(\d+)$/;

/**
 * @param {string} value
 * @returns {{major:number,minor:number,patch:number,prerelease:string|null}|null}
 */
export function parseVersion(value) {
  const match = SEMVER.exec(String(value ?? ""));
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ?? null,
  };
}

/**
 * @param {{major:number,minor:number,patch:number,prerelease:string|null}} version
 */
export function formatVersion(version) {
  const base = `${version.major}.${version.minor}.${version.patch}`;
  return version.prerelease ? `${base}-${version.prerelease}` : base;
}

/**
 * Compare two versions by SemVer precedence. A prerelease ranks below the same
 * release (so `1.0.0-beta.1 < 1.0.0`), and numeric prerelease identifiers
 * compare numerically (`beta.2 < beta.10`).
 *
 * @returns {-1|0|1}
 */
export function compareVersions(left, right) {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (!a || !b) throw new Error(`cannot compare non-semver versions: ${left} / ${right}`);
  for (const key of ["major", "minor", "patch"]) {
    if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1;
  }
  if (a.prerelease === b.prerelease) return 0;
  if (a.prerelease === null) return 1;
  if (b.prerelease === null) return -1;
  const aParts = a.prerelease.split(".");
  const bParts = b.prerelease.split(".");
  for (let i = 0; i < Math.max(aParts.length, bParts.length); i += 1) {
    const x = aParts[i];
    const y = bParts[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    if (xn && yn) return Number(x) < Number(y) ? -1 : 1;
    if (xn !== yn) return xn ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

/** @param {"patch"|"minor"|"major"} bump */
export function bumpBase(version, bump) {
  if (bump === "major") return { major: version.major + 1, minor: 0, patch: 0, prerelease: null };
  if (bump === "minor") return { major: version.major, minor: version.minor + 1, patch: 0, prerelease: null };
  if (bump === "patch") return { major: version.major, minor: version.minor, patch: version.patch + 1, prerelease: null };
  throw new Error(`unknown bump level: ${bump}`);
}

/** The version a beta counter would have had immediately before `version`. */
export function precedingBeta(version) {
  const parsed = parseVersion(version);
  if (!parsed?.prerelease) throw new Error(`${version} is not a prerelease`);
  const match = BETA.exec(parsed.prerelease);
  if (!match || Number(match[1]) === 0) return null;
  return `${parsed.major}.${parsed.minor}.${parsed.patch}-beta.${Number(match[1]) - 1}`;
}

/**
 * Decide the next version for one package.
 *
 * The rule that matters: while a base version is still unreleased, a new beta
 * increments the counter (`X.Y.Z-beta.2` -> `X.Y.Z-beta.3`). It must NOT move
 * the base and reset to `-beta.0` — that claims a version nobody shipped and
 * burns a number per beta. `newCycle` is the explicit escape hatch for when
 * the operator really does want the next base.
 *
 * `baseReleased` is whether `X.Y.Z` (the base, without the prerelease) already
 * exists as a published tag. When it does, the manifest is inconsistent with
 * the tag history and we refuse instead of guessing.
 *
 * @param {{current:string, target:"beta"|"stable", bump?:"patch"|"minor"|"major", newCycle?:boolean, baseReleased?:boolean}} input
 */
export function nextVersion({ current, target, bump = "patch", newCycle = false, baseReleased = false }) {
  const parsed = parseVersion(current);
  if (!parsed) throw new Error(`current version ${current} is not semver`);
  const base = `${parsed.major}.${parsed.minor}.${parsed.patch}`;

  if (target === "stable") {
    if (parsed.prerelease) return base;
    return formatVersion(bumpBase(parsed, bump));
  }

  if (target !== "beta") throw new Error(`unknown target: ${target}`);

  if (!parsed.prerelease) {
    // Stable manifest -> open a fresh beta line on the bumped base.
    return `${formatVersion(bumpBase(parsed, bump))}-beta.0`;
  }

  const match = BETA.exec(parsed.prerelease);
  if (!match || newCycle) {
    if (baseReleased) throw new Error(`${base} is already released; cannot reuse it as a new beta base`);
    return newCycle ? `${formatVersion(bumpBase(parsed, bump))}-beta.0` : `${base}-beta.0`;
  }

  if (baseReleased) {
    throw new Error(
      `manifest is ${current} but ${base} is already a released tag; refusing to guess — reconcile the manifest or pass an explicit base`,
    );
  }
  return `${base}-beta.${Number(match[1]) + 1}`;
}

/**
 * Root `package.json` fields that change what core publishes.
 *
 * `scripts` and `devDependencies` are deliberately absent: adding a dev script
 * ships nothing, so it must not trigger a core release. `version` is absent
 * too — bumping it IS the release, not evidence for one.
 */
export const CORE_SHIPPED_FIELDS = [
  "name",
  "bin",
  "main",
  "types",
  "type",
  "exports",
  "files",
  "engines",
  "dependencies",
  "optionalDependencies",
  "peerDependencies",
  "publishConfig",
];

/**
 * Whether a root package.json edit changes shipped behavior.
 *
 * Without this, a commit that only adds an npm script reads as "core changed",
 * and because a core release republishes every floor tracker, one dev-tooling
 * edit would fan out into five package releases.
 *
 * @param {unknown} before parsed package.json at the last core tag (null if none)
 * @param {unknown} after parsed package.json at HEAD
 */
export function rootManifestShipsChanges(before, after) {
  if (!before || typeof before !== "object" || typeof after !== "object" || after === null) return true;
  for (const field of CORE_SHIPPED_FIELDS) {
    const left = JSON.stringify(before[field] ?? null);
    const right = JSON.stringify(after[field] ?? null);
    if (left !== right) return true;
  }
  return false;
}

/**
 * Map a repo-relative path to the package that owns it.
 *
 * @returns {PackageId|null} null for paths that ship nothing (docs, tests, CI).
 */
export function packageForPath(path) {
  const normalized = String(path).replaceAll("\\", "/");
  for (const pkg of PACKAGE_REGISTRY) {
    for (const prefix of pkg.sourcePaths) {
      if (normalized === prefix || normalized.startsWith(prefix)) return pkg.id;
    }
  }
  if (normalized === "package.json") return "core";
  if (normalized.startsWith("patches/")) return "core";
  if (normalized.startsWith("platform-packages/")) return "channel-relay";
  return null;
}

/**
 * Which packages a change set makes stale.
 *
 * @param {string[]} changedPaths
 * @returns {PackageId[]} sorted by registry order
 */
export function detectChanged(changedPaths) {
  const hit = new Set();
  for (const path of changedPaths) {
    const id = packageForPath(path);
    if (id) hit.add(id);
  }
  const ordered = PACKAGE_REGISTRY.filter((pkg) => hit.has(pkg.id)).map((pkg) => pkg.id);
  // platform-packages changes ride along with their owner and have no
  // independent release of their own.
  return ordered;
}

/**
 * Expand a change set into the full set of releases, including packages that
 * must be republished only so a published floor keeps tracking core.
 *
 * @param {{changed:PackageId[]}} input
 * @returns {{releases:PackageId[], floorTrackers:PackageId[], webFollowers:PackageId[], bridgeFollowers:PackageId[], channelRelayFollowers:PackageId[]}} `releases` in registry order
 */
export function expandReleaseSet({ changed }) {
  const changedSet = new Set(changed);
  const coreReleased = changedSet.has("core");
  const webReleased = changedSet.has("web");
  const bridgeReleased = changedSet.has("control-bridge");
  const channelRelayReleased = changedSet.has("channel-relay");
  const channelWebReleased = changedSet.has("channel-web");
  const floorTrackers = coreReleased ? CORE_FLOOR_TRACKERS.filter((id) => !changedSet.has(id)) : [];
  const webFollowers = webReleased ? WEB_RANGE_FOLLOWERS.filter((id) => !changedSet.has(id)) : [];
  const bridgeFollowers = bridgeReleased ? BRIDGE_RANGE_FOLLOWERS.filter((id) => !changedSet.has(id)) : [];
  const channelRelayFollowers = channelRelayReleased
    ? CHANNEL_RELAY_RANGE_FOLLOWERS.filter((id) => !changedSet.has(id))
    : [];

  // A core release always republishes every floor-tracker, even one with no
  // source change: its published peer range would otherwise point at an older
  // core than the one it was verified against.
  const all = new Set(changed);
  if (coreReleased) for (const id of CORE_FLOOR_TRACKERS) all.add(id);
  // Same shape for the dashboard: the follower's published range has to name
  // the web version, so rewriting the manifest without publishing it would
  // leave `npm i -g` on the old range.
  if (webReleased) for (const id of WEB_RANGE_FOLLOWERS) all.add(id);
  if (bridgeReleased) for (const id of BRIDGE_RANGE_FOLLOWERS) all.add(id);
  if (channelRelayReleased) for (const id of CHANNEL_RELAY_RANGE_FOLLOWERS) all.add(id);
  if (channelWebReleased) for (const id of CHANNEL_WEB_RANGE_FOLLOWERS) all.add(id);

  // A protocol release bumps the range in all three consumers, but a consumer
  // only gets republished if it has changes of its own: the range bump alone
  // changes no shipped behavior, and npm matches prereleases only when the
  // range names them (`^X.Y.Z` excludes `X.Y.Z-beta.N`).

  const releases = PACKAGE_REGISTRY.filter((pkg) => all.has(pkg.id)).map((pkg) => pkg.id);
  return { releases, floorTrackers, webFollowers, bridgeFollowers, channelRelayFollowers };
}

/**
 * Group releases into publish waves. Within a wave the packages share no
 * dependency and can be pushed concurrently; between waves the next wave's
 * packages install the previous wave's output from npm.
 *
 * relay and channel-relay sit in the same wave but the CLI pushes them one at
 * a time on purpose: both are heavy ubuntu jobs and running them together
 * invites hosted-runner contention.
 *
 * @param {PackageId[]} releases
 * @returns {PackageId[][]}
 */
export function publishWaves(releases) {
  const set = new Set(releases);
  const waves = [];
  for (const wave of [1, 2, 3, 4]) {
    const ids = PACKAGE_REGISTRY.filter((pkg) => pkg.wave === wave && set.has(pkg.id)).map((pkg) => pkg.id);
    if (ids.length > 0) waves.push(ids);
  }
  return waves;
}

function registryEntry(id) {
  const entry = PACKAGE_REGISTRY.find((pkg) => pkg.id === id);
  if (!entry) throw new Error(`unknown package id: ${id}`);
  return entry;
}

/** Tag name for a package version. */
export function tagFor(id, version) {
  return `${registryEntry(id).tagPrefix}${version}`;
}

/**
 * Which tags pointing at the release commit belong to this batch.
 *
 * A tag is created immediately before its workflow is pushed, so on a resumed
 * publish the release tags at HEAD are exactly the waves that already went out.
 * An arbitrary tag, or one whose suffix is not semver, is not a release wave.
 * Longest prefix first keeps an overlapping future prefix from claiming a tag.
 *
 * @param {string[]} tags
 * @returns {Array<{tag:string,id:string,npmName:string,version:string}>}
 */
export function releaseTagsAtHead(tags, registry = PACKAGE_REGISTRY) {
  const byPrefix = [...registry].sort((a, b) => b.tagPrefix.length - a.tagPrefix.length);
  return tags.flatMap((tag) => {
    const entry = byPrefix.find((pkg) => tag.startsWith(pkg.tagPrefix));
    if (!entry) return [];
    const version = tag.slice(entry.tagPrefix.length);
    if (!parseVersion(version)) return [];
    return [{ tag, id: entry.id, npmName: entry.npmName, version }];
  });
}

/**
 * Already-pushed tags whose versions never reached npm.
 *
 * `publish` drops a package from its pending set as soon as its tag exists. A
 * workflow that failed before publishing would otherwise be skipped silently
 * on resume, and the remaining waves would ship against a version that is not
 * on the registry. The I/O stays injected. `confirm` checks the registry and
 * `repairFor` returns the operator's next command for one unconfirmed tag, or
 * null when re-pushing the tag is the answer.
 */
export async function collectResumeBlockers({ tagged, confirm, repairFor = () => null }) {
  const checked = await Promise.all(tagged.map(async (entry) => ({
    entry,
    ok: await confirm(entry.npmName, entry.version),
  })));
  return checked.filter(({ ok }) => !ok).map(({ entry }) => ({
    ...entry,
    repair: repairFor(entry) ?? `git push origin ${entry.tag}`,
  }));
}

/**
 * The "expected floor" invariants a released tree must satisfy.
 *
 * These are the ones that have actually broken CI: a plugin whose published
 * peer range lagged core, and protocol ranges that stopped matching after a
 * protocol prerelease.
 *
 * @param {{versions:Record<string,string|undefined>, manifests:Record<string,any>}} input
 * @returns {string[]} violations (empty when consistent)
 */
export function collectFloorViolations({ versions, manifests }) {
  const violations = [];
  const core = versions.core;
  if (!core) return ["cannot check floors without a core version"];

  for (const id of CORE_FLOOR_TRACKERS) {
    const entry = registryEntry(id);
    const manifest = manifests[entry.manifestPath];
    if (!manifest) continue;
    const peer = manifest.peerDependencies?.xacpx;
    const expectedPeer = `>=${core}`;
    if (peer !== expectedPeer) {
      violations.push(`${entry.manifestPath}: peer xacpx ${peer} != ${expectedPeer}`);
    }
    const floor = manifests[`${entry.id}:minXacpxVersion`];
    if (floor && floor !== core) {
      violations.push(`${entry.id}: minXacpxVersion ${floor} != ${core}`);
    }
  }

  const protocol = versions["relay-protocol"];
  if (protocol) {
    const expected = `^${protocol}`;
    for (const id of PROTOCOL_RANGE_CONSUMERS) {
      const entry = registryEntry(id);
      const manifest = manifests[entry.manifestPath];
      if (!manifest) continue;
      // `web` keeps the protocol in devDependencies: the published tarball has
      // no runtime dependencies, and vite already bundled the types.
      const deps = id === "web" ? manifest.devDependencies : manifest.dependencies;
      const range = deps?.["@ganglion/xacpx-relay-protocol"];
      if (range !== expected) {
        violations.push(`${entry.manifestPath}: protocol range ${range} != ${expected}`);
      }
    }
  }

  const web = versions.web;
  if (web) {
    const expected = `^${web}`;
    const relay = manifests[registryEntry("relay").manifestPath];
    const range = relay?.dependencies?.["@ganglion/xacpx-web"];
    if (relay && range !== expected) {
      violations.push(`${registryEntry("relay").manifestPath}: web range ${range} != ${expected}`);
    }
  }

  const bridge = versions["control-bridge"];
  if (bridge) {
    const expected = `^${bridge}`;
    for (const id of BRIDGE_RANGE_FOLLOWERS) {
      const manifest = manifests[registryEntry(id).manifestPath];
      const range = manifest?.dependencies?.["@ganglion/xacpx-control-bridge"];
      if (manifest && range !== expected) {
        violations.push(`${registryEntry(id).manifestPath}: control-bridge range ${range} != ${expected}`);
      }
    }
  }

  const channelRelay = versions["channel-relay"];
  if (channelRelay) {
    const expected = `^${channelRelay}`;
    for (const id of CHANNEL_RELAY_RANGE_FOLLOWERS) {
      const manifest = manifests[registryEntry(id).manifestPath];
      const range = manifest?.dependencies?.["@ganglion/xacpx-channel-relay"];
      if (manifest && range !== expected) {
        violations.push(`${registryEntry(id).manifestPath}: channel-relay range ${range} != ${expected}`);
      }
    }
  }

  const channelWeb = versions["channel-web"];
  if (channelWeb) {
    const expected = `^${channelWeb}`;
    for (const id of CHANNEL_WEB_RANGE_FOLLOWERS) {
      const manifest = manifests[registryEntry(id).manifestPath];
      const range = manifest?.dependencies?.["@ganglion/xacpx-channel-web"];
      if (manifest && range !== expected) {
        violations.push(`${registryEntry(id).manifestPath}: channel-web range ${range} != ${expected}`);
      }
    }
  }

  return violations;
}

/**
 * Build the ordered edit list for a plan. Returned rather than applied so the
 * plan can be printed, diffed, and unit tested.
 *
 * @param {{releases:PackageId[], versions:Record<string,string>, previousVersions:Record<string,string>}} input
 */
export function collectEdits({ releases, versions, previousVersions }) {
  const edits = [];
  const released = new Set(releases);
  const coreReleased = released.has("core");
  const protocolReleased = released.has("relay-protocol");
  const channelRelayReleased = released.has("channel-relay");

  for (const id of releases) {
    const entry = registryEntry(id);
    edits.push({
      kind: "json-value",
      file: entry.manifestPath,
      path: ["version"],
      from: previousVersions[id] ?? null,
      to: versions[id],
      reason: `publish ${id} at the new version`,
    });
  }

  if (coreReleased) {
    const from = previousVersions.core;
    const to = versions.core;
    for (const id of CORE_FLOOR_TRACKERS) {
      const entry = registryEntry(id);
      edits.push({
        kind: "json-value",
        file: entry.manifestPath,
        path: ["peerDependencies", "xacpx"],
        from: `>=${from}`,
        to: `>=${to}`,
        reason: `${id} statically imports core runtime exports; the peer floor is its only guard`,
      });
      edits.push({
        kind: "text-replace-all",
        file: entry.pluginEntryPath,
        from: `minXacpxVersion: "${from}"`,
        to: `minXacpxVersion: "${to}"`,
        reason: `${id} runtime floor`,
      });
      const testFile = CORE_FLOOR_TEST_FILES[id];
      if (testFile) {
        edits.push({
          kind: "text-replace-all",
          file: testFile,
          from,
          to,
          reason: `${id} test expectations follow the floor`,
        });
      }
    }
    edits.push({
      kind: "text-replace-all",
      file: METADATA_TEST_FILE,
      from,
      to,
      reason: "root version + feishu peer assertions",
    });
  }

  if (protocolReleased) {
    const from = `^${previousVersions["relay-protocol"]}`;
    const to = `^${versions["relay-protocol"]}`;
    for (const id of PROTOCOL_RANGE_CONSUMERS) {
      edits.push({
        kind: "json-value",
        file: registryEntry(id).manifestPath,
        path: [id === "web" ? "devDependencies" : "dependencies", "@ganglion/xacpx-relay-protocol"],
        from,
        to,
        reason: "prerelease ranges must name the exact prerelease; `^X.Y.Z` would not match it",
      });
    }
  }

  if (released.has("web")) {
    const from = `^${previousVersions.web}`;
    const to = `^${versions.web}`;
    for (const id of WEB_RANGE_FOLLOWERS) {
      edits.push({
        kind: "json-value",
        file: registryEntry(id).manifestPath,
        path: ["dependencies", "@ganglion/xacpx-web"],
        from,
        to,
        reason: "npm excludes prereleases from a caret range, so the follower must name this web version",
      });
    }
  }

  if (released.has("control-bridge")) {
    const from = `^${previousVersions["control-bridge"]}`;
    const to = `^${versions["control-bridge"]}`;
    for (const id of BRIDGE_RANGE_FOLLOWERS) {
      edits.push({
        kind: "json-value",
        file: registryEntry(id).manifestPath,
        path: ["dependencies", "@ganglion/xacpx-control-bridge"],
        from,
        to,
        reason: "npm excludes prereleases from a caret range, so the follower must name this bridge version",
      });
    }
  }

  if (released.has("channel-relay")) {
    const from = `^${previousVersions["channel-relay"]}`;
    const to = `^${versions["channel-relay"]}`;
    for (const id of CHANNEL_RELAY_RANGE_FOLLOWERS) {
      edits.push({
        kind: "json-value",
        file: registryEntry(id).manifestPath,
        path: ["dependencies", "@ganglion/xacpx-channel-relay"],
        from,
        to,
        reason: "npm excludes prereleases from a caret range, so the follower must name this channel-relay version",
      });
    }
  }

  if (released.has("channel-web")) {
    const from = `^${previousVersions["channel-web"]}`;
    const to = `^${versions["channel-web"]}`;
    for (const id of CHANNEL_WEB_RANGE_FOLLOWERS) {
      edits.push({
        kind: "json-value",
        file: registryEntry(id).manifestPath,
        path: ["dependencies", "@ganglion/xacpx-channel-web"],
        from,
        to,
        reason: "core ships the default local web workbench, so its dependency must name this channel-web version",
      });
    }
  }

  if (channelRelayReleased) {
    edits.push({
      kind: "script",
      script: "sync-rmux-bridge-versions.mjs",
      reason: "the 5 rmux-bridge platform packages and channel-relay's optional pins ship as one unit",
    });
  }

  return edits;
}

/**
 * The merged PRs inside each package's changelog window, oldest first.
 *
 * A PR belongs to a package when it merged after that package's last tag *and*
 * touched a path that changed since it. Both halves are required. The time bound
 * is not redundant: a path can be touched again long after it last shipped, so
 * an old PR's file list can intersect today's `changedPaths` purely because the
 * same file shows up in both — without the bound, one release re-lists every PR
 * that ever edited a file it happens to touch again.
 *
 * The repo squash-merges, so a commit subject already carries the PR title and
 * number; going to the PR list directly is still better because it yields the
 * PR's own file list rather than a commit-graph walk, and because it carries the
 * description that `notes` hands to whoever writes the CHANGELOG entry.
 *
 * @param {{prs:Array<{number:number,title:string,mergedAt:string,files:Array<string|{path:string}>,body?:string}>, changedPaths:Record<string,string[]>, sinceById?:Record<string,number>}} input
 *   `sinceById` maps package id -> its last tag's commit time in epoch ms; a
 *   package absent from it has no lower bound (it has never shipped).
 * @returns {Record<string,Array<{number:number,title:string,mergedAt:string,body:string}>>}
 */
export function prsForPackages({ prs, changedPaths, sinceById = {} }) {
  const ordered = [...prs].sort((a, b) => String(a.mergedAt).localeCompare(String(b.mergedAt)));
  const byPackage = {};
  for (const id of Object.keys(changedPaths)) byPackage[id] = [];
  for (const pr of ordered) {
    // `gh pr list --json files` yields objects ({path, additions, …}), not
    // strings; a bare string list is accepted too so a caller can pass either.
    const touched = new Set(
      (pr.files ?? [])
        .map((file) => (typeof file === "string" ? file : file?.path))
        .filter(Boolean),
    );
    const mergedAt = Date.parse(pr.mergedAt);
    for (const [id, paths] of Object.entries(changedPaths)) {
      const since = sinceById[id];
      if (since !== undefined && !(mergedAt > since)) continue;
      if (!paths.some((path) => touched.has(path))) continue;
      // `body` is only present when the caller asked gh for it; the changelog
      // draft needs the title, `notes` needs the description.
      byPackage[id].push({
        number: pr.number,
        title: pr.title,
        mergedAt: pr.mergedAt,
        body: typeof pr.body === "string" ? pr.body : "",
      });
    }
  }
  return byPackage;
}

/** The same selection, formatted as one changelog bullet per PR. */
export function assignPrsToPackages(input) {
  const byPackage = prsForPackages(input);
  return Object.fromEntries(
    Object.entries(byPackage).map(([id, list]) => [id, list.map((pr) => `${pr.title} (#${pr.number})`)]),
  );
}

/**
 * Where a PR description stops being changelog material.
 *
 * Two shapes, because the repo's PRs use both: a markdown heading (`## Tests`,
 * anything after it is that section) and a bare label line (`Validation:` with
 * nothing else on the line). A sentence that merely starts with "Tests pass …"
 * is prose, not a boundary, so the label form requires the line to end there.
 */
const SECTION_HEADING = /^#{1,6}\s*(?:verification|validat(?:e|ed|ion)|tests?|testing|screenshots?|验证|测试|截图)/i;
const SECTION_LABEL = /^(?:verification|validat(?:e|ed|ion)|tests?|testing|screenshots?|验证|测试|截图)\s*[:：]\s*$/i;

/**
 * The part of a PR description that can feed a CHANGELOG entry.
 *
 * Cuts at the first verification-style heading or label: a release reader wants
 * what changed, not how it was checked, and screenshots/test steps are noise in
 * a file whose convention is one line per user-visible change.
 *
 * @param {string} body
 * @returns {string} the description, or "" when the body opens with verification
 */
export function changelogMaterial(body) {
  const kept = [];
  for (const line of String(body ?? "").split("\n")) {
    const trimmed = line.trim();
    if (SECTION_HEADING.test(trimmed) || SECTION_LABEL.test(trimmed)) break;
    kept.push(line);
  }
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

// CHANGELOG.md's own vocabulary: `### Added` / `### Fixed` / `### Changed` and
// friends, with no conventional-commit prefixes on the bullets. Mapping the
// type is mechanical, so the draft does it; deciding that a given feat is
// really a "Changed" is prose work and stays with the human.
const SECTION_ORDER = ["Added", "Changed", "Fixed", "Docs", "Tests"];
const SECTION_FOR_TYPE = {
  feat: "Added",
  feature: "Added",
  fix: "Fixed",
  docs: "Docs",
  doc: "Docs",
  test: "Tests",
  tests: "Tests",
};
const KNOWN_TYPES = new Set([
  ...Object.keys(SECTION_FOR_TYPE),
  "chore", "refactor", "perf", "style", "build", "ci", "revert",
]);

/**
 * Split a commit subject into its section and its prose.
 *
 * Only a prefix whose type is a real conventional-commit type is stripped, so a
 * subject that merely contains a colon (`Update README: clarify`) survives
 * intact instead of losing its first word to the parser.
 *
 * @param {string} subject
 * @returns {{section:string, text:string}}
 */
export function splitBullet(subject) {
  const match = /^([A-Za-z]+)(?:\([^()]*\))?!?:\s+(.+)$/s.exec(subject);
  const type = match ? match[1].toLowerCase() : "";
  if (!match || !KNOWN_TYPES.has(type)) return { section: "Changed", text: subject };
  return { section: SECTION_FOR_TYPE[type] ?? "Changed", text: match[2] };
}

/**
 * Render the CHANGELOG blocks for a release from the commit subjects that
 * produced it. The prose is mechanical on purpose: it is a starting point the
 * operator edits, not a substitute for writing the entry.
 *
 * @param {{date:string, releases:Array<{id:PackageId,from:string,to:string,npmName?:string,subjects:string[]}>}} input
 */
export function renderChangelog(input) {
  const { date, releases } = input;
  const lines = [];
  for (const release of releases) {
    lines.push(`## [${changelogHeading(release)}] - ${date}`, "");
    if (release.subjects.length === 0) {
      lines.push("- Patch release; no user-visible behavior change beyond the version bump.", "");
      continue;
    }
    const sections = new Map();
    for (const subject of release.subjects) {
      const { section, text } = splitBullet(subject);
      if (!sections.has(section)) sections.set(section, []);
      sections.get(section).push(text);
    }
    const names = [...sections.keys()].sort(
      (a, b) => SECTION_ORDER.indexOf(a) - SECTION_ORDER.indexOf(b),
    );
    for (const name of names) {
      lines.push(`### ${name}`, "");
      for (const text of sections.get(name)) lines.push(`- ${text}`);
      lines.push("");
    }
  }
  return lines.join("\n");
}

/** Core is labelled bare; every other package is prefixed with its id. */
export function changelogHeading(release) {
  return release.id === "core" ? release.to : `${release.id} ${release.to}`;
}

export const CHANGELOG_HEADER = "# Changelog\n";
const UNRELEASED_HEADING = "## [Unreleased]";

/**
 * LF-only view of a file that a platform may have checked out with CRLF.
 *
 * Every offset and separator below is written against `\n`, so a Windows
 * checkout with `core.autocrlf=true` (the default there) would otherwise fail
 * the header test and mangle the section boundaries. Normalising at this
 * boundary keeps the one format the file is committed in — LF — independent of
 * how git happened to write it on this machine.
 */
function toLf(text) {
  return String(text).replace(/\r\n/g, "\n");
}

/**
 * Splice a release block into CHANGELOG.md.
 *
 * An `## [Unreleased]` section counts only when it is the FIRST section — this
 * file legitimately carries older `## [Unreleased]` headings deep in its
 * history, and relabelling one of those would rewrite a shipped entry and
 * orphan the current cycle's prose. When the top section is Unreleased, its text
 * becomes the primary package's entry and the remaining packages get generated
 * headings after it.
 *
 * @param {{current:string, releases:Array<{id:PackageId,from:string,to:string}>, date:string, draft:string}} input
 * @returns {string} the new file contents, LF-terminated
 */
export function spliceChangelog({ current, releases, date, draft }) {
  const source = toLf(current);
  if (!source.startsWith(CHANGELOG_HEADER)) {
    throw new Error("CHANGELOG.md does not start with `# Changelog`");
  }
  const body = source.slice(CHANGELOG_HEADER.length).replace(/^\n+/, "");
  const [first, ...others] = releases;
  if (!first) throw new Error("spliceChangelog needs at least one release");

  if (!body.startsWith(UNRELEASED_HEADING)) {
    // `draft` already ends with a newline after its last bullet; the extra one
    // separates it from whatever section follows.
    return `${CHANGELOG_HEADER}${draft}\n${body}`;
  }

  const afterHeading = body.slice(UNRELEASED_HEADING.length).replace(/^\n+/, "");
  const nextSection = afterHeading.indexOf("\n## [");
  const authored = (nextSection === -1 ? afterHeading : afterHeading.slice(0, nextSection)).trimEnd();
  const tail = nextSection === -1 ? "" : afterHeading.slice(nextSection + 1);

  let block = `## [${changelogHeading(first)}] - ${date}\n`;
  block += authored.length > 0 ? `\n${authored}\n` : "\n";
  if (others.length > 0) {
    block += `\n${renderChangelog({ date, releases: others.map((release) => ({ ...release, subjects: [] })) })}`;
  }
  return `${CHANGELOG_HEADER}${block}${tail ? `\n${tail}` : ""}`;
}
