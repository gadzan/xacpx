/**
 * Built-artifact capability gate.
 *
 * The M5 release-hardening requirement: form capability must be verified on the
 * BUILT artifact, not only against source-level unit tests. A source test can pass
 * while the shipped bundle lies, because `elicitationModes` is derived from config
 * and constructor wiring — exactly the parts a bundler, a tree-shake, or a stale
 * tracked `dist` can silently change.
 *
 * This loads each channel's PRODUCTION bundle (`dist/index.js` under each
 * package, the file the plugin loader consumes) and resolves the channel by the
 * same chain `loadConfiguredPlugins()` uses:
 *
 *   import(module) → validateWeacpxPlugin() → plugin.channels[] → factory()
 *
 * NOT by scanning exports for a `*Channel` class and `new`-ing it. That shortcut
 * skips the default export, the channel definition, the factory wiring, and the
 * plugin validator — the layers whose breakage leaves a bundle that imports
 * cleanly but registers nothing at install time. The mutations that prove it
 * matters: setting the built Feishu bundle's `default.channels` to `[]` while
 * keeping the named class export passes every test under the shortcut; so does a
 * wrong `apiVersion` or a `name` that does not match the installed package. All
 * three fail here.
 *
 * It then asserts what the resolved runtime declares:
 *
 *   - Feishu with no `cardActions` on any account      -> no form capability
 *   - Feishu with a mixed account set (one lacks it)   -> no form capability
 *   - Feishu with every inbound account configured    -> form capability
 *   - Feishu, Discord                                   -> never `url`
 *   - Discord with a real renderer                     -> form capability
 *
 * Legacy relay interaction testing moved to the unified RPC interaction path;
 * the relay bundle no longer advertises a connector-side elicitation capability.
 *
 * The mixed-account case is the one that matters most: the plugin contract has no
 * route-scoped capability, so a channel where SOME accounts can deliver a form and
 * others cannot cannot describe itself truthfully. Declaring form there makes every
 * request routed to the listener-less account fail closed — the agent is told
 * "form works here" and then every one of its requests is cancelled.
 *
 * NOT run by default `npm test` (that is `tests/unit/**`), and NOT left manual
 * either: the Linux CI leg runs this after `Build (all packages)`, which is the
 * step that produces the bundles it consumes. Run locally with:
 *
 *   bun run build:packages
 *   bun test tests/smoke/acp-elicitation-capability-artifact.test.ts
 */
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "bun:test";

import { validateWeacpxPlugin } from "../../src/plugins/validate-plugin";

const ROOT = join(import.meta.dir, "..", "..");

/**
 * A `require` rooted at the REPO root, which is what `createRequire(pluginHome/package.json)`
 * approximates in production: resolution runs from a package.json, not from this
 * test file's directory. Using this repo's root package.json keeps the gate on the
 * same resolution basis the plugin loader has when it loads a linked plugin.
 */
const requires = createRequire(join(ROOT, "package.json"));

/**
 * The shape a built channel's runtime must expose for this probe.
 *
 * `requestElicitation` is here because `MessageChannelRegistry.supportedElicitationModes()`
 * is a two-part predicate: it skips any channel whose `requestElicitation` is not a
 * function, THEN reads `elicitationModes` (and excludes `failedStartupChannels`).
 * A gate that checks only the declaration would stay green on a runtime that
 * declares `form` but cannot deliver it — which core reports as no form support at
 * all. See the assertion at the bottom of each positive case.
 */
interface ChannelRuntimeLike {
  readonly id: string;
  readonly elicitationModes: readonly string[];
  readonly requestElicitation?: (request: unknown) => Promise<unknown>;
}

/**
 * A minimal `cardActions` block that passes `parseCardActions`.
 *
 * `encryptKey` and `verificationToken` are both REQUIRED, and the port is a real
 * integer — a config missing either is rejected at construction, which is the
 * fail-closed shape this probe depends on: a listener that cannot start must never
 * leave a channel advertising a capability it cannot serve.
 */
const CARD_ACTIONS = {
  encryptKey: "k".repeat(32),
  verificationToken: "vt",
  host: "127.0.0.1",
  port: 9801,
  path: "/webhook/card",
};

/**
 * Resolve a built channel the way production does — through `validateWeacpxPlugin`,
 * the channel definition, and its factory.
 *
 * A previous revision of this gate located the runtime by scanning bundle exports
 * for a function named `*Channel` and `new`-ing it directly. That bypassed every
 * layer production actually walks, so a bundle whose `default.channels` was empty
 * (or whose factory was wired wrong) stayed fully green while being unable to
 * register anything at install time.
 *
 * Reading `default` directly would still not be enough. Production runs the module
 * through `validateWeacpxPlugin()` first, which rejects:
 *
 *   - a missing/unusable default export
 *   - an `apiVersion` (or min/compatible version ceiling) it cannot load
 *   - a plugin `name` that does not match the installed package name
 *   - a `channels` that is not an array, a duplicate channel `type`, or an entry
 *     with a non-callable factory or a mismatched `cliProvider.type`
 *
 * Any of those makes the plugin unloadable, so they are checked by the real
 * validator here rather than reimplemented. The package name below must match the
 * `name` each bundle's default export declares.
 */
async function channelFrom(
  packageName: string,
  type: string,
  options: unknown,
  deps: unknown = {},
): Promise<ChannelRuntimeLike> {
  const pack = requirePack(packageName);
  // No `currentXacpxVersion` override: the default is `readVersion()`, i.e. the
  // real core version this checkout builds, which is exactly the comparison the
  // validator performs at install time. An explicit pin here would only let a
  // bundle's version floor go unsatisfied in production while passing here.
  const plugin = validateWeacpxPlugin(pack, packageName);
  const definition = plugin.channels.find((entry) => entry.type === type);
  if (definition === undefined) {
    throw new Error(
      `${packageName} registers no channel of type "${type}" ` +
        `(found: ${plugin.channels.map((c) => c.type).join(", ") || "none"})`,
    );
  }
  const runtime = definition.factory(options, deps);
  // NOTE ON WHAT THIS CANNOT PROVE
  //
  // A structural check is all a bundle-level smoke can honestly do about the
  // implementation half. `typeof requestElicitation === "function"` is also true
  // for a body that unconditionally throws, and there is no way to tell that from
  // here: every real renderer's response to an unstarted channel is ALSO a throw
  // (the documented fail-closed refusal), so "it throws" cannot separate a stub
  // from a working implementation. Driving a real end-to-end delivery needs a hub,
  // a browser, and a network — which is exactly what `relay-channel-elicitation.test.ts`
  // does at unit level against source, and what no built-artifact smoke can do.
  //
  // So the closure claims what is actually verified — built declaration, built
  // registration, and the STRUCTURAL half of core's predicate — and explicitly
  // does not claim built-artifact deliverability.
  return runtime;
}

/**
 * Load a built channel bundle the way the plugin loader resolves it: by PACKAGE
 * NAME, not by a path into the working tree.
 *
 * `loadConfiguredPlugins()` does `createRequire(pluginHome/package.json).resolve(packageName)`
 * and then dynamic-imports the resolved entry. That resolution reads each package's
 * `main`/`exports`, so a bundle whose entry pointer is wrong — or whose dist is
 * missing — fails to load in production even though the file on disk is fine.
 *
 * Reading `join(ROOT, "packages/.../dist/index.js")` directly skips that step
 * entirely: it would stay green on a package that cannot be installed. Resolving
 * by name here means this gate fails for the same reason production would.
 *
 * The name still throws (rather than silently passing on source) when the package
 * cannot be resolved at all, because this gate is about the SHIPPED artifact.
 */
function requirePack(packageName: string): Record<string, unknown> {
  const resolved = requires.resolve(packageName);
  if (!existsSync(resolved)) {
    throw new Error(
      `${packageName} resolves to ${resolved}, which does not exist — run \`bun run build:packages\` first. ` +
      `This gate is about the SHIPPED artifact, so it refuses to pass on source.`,
    );
  }
  return require(resolved) as Record<string, unknown>;
}

test("feishu bundle: an account set with NO cardActions declares no form capability", async () => {
  // Without `cardActions` the card-callback listener never starts, so there is no
  // path for a human's answer to arrive. The WS client still starts and the channel
  // still receives messages, which is exactly why the old unconditional declaration
  // was a lie rather than a harmless default.
  const noCardActions = await channelFrom(
    "@ganglion/xacpx-channel-feishu",
    "feishu",
    {
      type: "feishu",
      accounts: {
        a1: { appId: "cli_x", appSecret: "s", enabled: true, configured: true },
        a2: { appId: "cli_y", appSecret: "s", enabled: true, configured: true },
      },
    },
  );
  expect(noCardActions.elicitationModes).toEqual([]);
});

test("feishu bundle: a MIXED account set declares no channel-wide form capability", async () => {
  // The dangerous configuration. One account can deliver a form, another cannot,
  // and the plugin contract has no route-scoped capability — `elicitationModes` is
  // one answer for the whole channel. Declaring form here means every request routed
  // to the listener-less account fails closed at "no card-callback channel".
  const mixed = await channelFrom(
    "@ganglion/xacpx-channel-feishu",
    "feishu",
    {
      type: "feishu",
      accounts: {
        a1: {
          appId: "cli_x",
          appSecret: "s",
          enabled: true,
          configured: true,
          cardActions: CARD_ACTIONS,
        },
        // a2 has no `cardActions`: inbound-capable, answer-incapable.
        a2: { appId: "cli_y", appSecret: "s", enabled: true, configured: true },
      },
    },
  );
  expect(mixed.elicitationModes).toEqual([]);
});

test("feishu bundle: an account set where EVERY inbound account has cardActions declares form", async () => {
  const allCapable = await channelFrom(
    "@ganglion/xacpx-channel-feishu",
    "feishu",
    {
      type: "feishu",
      accounts: {
        a1: { appId: "cli_x", appSecret: "s", enabled: true, configured: true, cardActions: CARD_ACTIONS },
        a2: { appId: "cli_y", appSecret: "s", enabled: true, configured: true, cardActions: CARD_ACTIONS },
      },
    },
  );
  expect(allCapable.elicitationModes).toEqual(["form"]);
  // The implementation half of core's predicate: `supportedElicitationModes()`
  // skips a channel with no `requestElicitation` before it ever reads the
  // declaration above, so a bundle that declares form but cannot deliver it is
  // reported as no form support at all.
  expect(typeof allCapable.requestElicitation).toBe("function");
});

test("feishu bundle never declares URL mode", async () => {
  // The plugin-facing union is `"form"` only. URL mode would advertise a capability
  // core cannot deliver: there is no URL dispatch, no `elicitationId`, no
  // `elicitation/complete`, and no consent-before-navigation step.
  const withForm = await channelFrom(
    "@ganglion/xacpx-channel-feishu",
    "feishu",
    {
      type: "feishu",
      accounts: {
        a1: { appId: "cli_x", appSecret: "s", enabled: true, configured: true, cardActions: CARD_ACTIONS },
      },
    },
  );
  // Asserted on the configuration that DOES declare form, so the probe cannot pass
  // by reading an empty list.
  expect(withForm.elicitationModes).toEqual(["form"]);
  expect(withForm.elicitationModes).not.toContain("url");
  // Same implementation half as the all-capable case: the declaration is only
  // truthful if this runtime can actually deliver.
  expect(typeof withForm.requestElicitation).toBe("function");
});

test("discord bundle: form capability is declared, not merely not-wrong", async () => {
  // Discord renders in an existing authenticated DM surface, so its bundle must
  // declare form. The previous version asserted only "every declared mode is in
  // the allowed set" and "url is absent" — both of which pass on
  // `elicitationModes = []`. An empty array is exactly what a bundle that was
  // tree-shaken, or built from a stale tracked dist, would produce, so that shape
  // of assertion could not detect the failure it was written for. `toEqual` can.
  //
  // Resolved through the plugin entry and factory, so an empty `channels` array or
  // a wrong `type` in the bundle fails here instead of silently passing.
  const channel = await channelFrom(
    "@ganglion/xacpx-channel-discord",
    "discord",
    { type: "discord", token: "t" },
  );
  expect(channel.elicitationModes).toEqual(["form"]);
  // Core's predicate skips a channel with no `requestElicitation` before reading
  // the declaration, so `["form"]` alone would not make this channel deliverable.
  expect(typeof channel.requestElicitation).toBe("function");
});
