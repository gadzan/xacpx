import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { nextTick } from "vue";
import type { PluginManifest } from "@ganglion/xacpx-relay-protocol";
import { createThreadEngine } from "../../thread/store";
import {
  EMPTY_PLUGIN_REGISTRY,
  PLUGIN_ID,
  TEAM_PLUGIN_ID,
  isPluginCapabilityEnabled,
  registryFromManifests,
} from "../../thread/plugin-gate";
import { fakeClient, makeRuntimeStatus } from "./helpers";

function manifest(id: string, enabled: boolean): PluginManifest {
  return { id, name: id, version: "1.0.0", enabled, revision: 1, rpcs: [] } as PluginManifest;
}

describe("plugin capability gate", () => {
  it("never gates a kernel surface", () => {
    expect(isPluginCapabilityEnabled(EMPTY_PLUGIN_REGISTRY, undefined)).toBe(true);
    const empty = registryFromManifests([], true);
    expect(isPluginCapabilityEnabled(empty, undefined)).toBe(true);
  });

  it("keeps every surface visible until the catalogue has answered once", () => {
    // The first frame must not flash built-in UI away: `loaded: false` is the
    // "we have not asked yet" state, not "nothing is installed".
    expect(isPluginCapabilityEnabled(EMPTY_PLUGIN_REGISTRY, PLUGIN_ID.files)).toBe(true);
    expect(isPluginCapabilityEnabled(EMPTY_PLUGIN_REGISTRY, PLUGIN_ID.team)).toBe(true);
  });

  it("gates strictly on an explicit enabled === false", () => {
    const registry = registryFromManifests([manifest(PLUGIN_ID.files, false), manifest(PLUGIN_ID.terminal, true)], true);
    expect(isPluginCapabilityEnabled(registry, PLUGIN_ID.files)).toBe(false);
    expect(isPluginCapabilityEnabled(registry, PLUGIN_ID.terminal)).toBe(true);
  });

  it("hides every plugin-bound surface when the catalogue is empty (E0)", () => {
    const registry = registryFromManifests([], true);
    for (const id of Object.values(PLUGIN_ID)) {
      expect(isPluginCapabilityEnabled(registry, id)).toBe(false);
    }
    // Kernel surfaces survive an empty shell: that is what E0 still offers.
    expect(isPluginCapabilityEnabled(registry, undefined)).toBe(true);
  });

  it("treats an absent row as absent, so a subset boot cannot mount a block it does not run", () => {
    // `officialPlugins: ["plugin-files"]` lists exactly one block. Every other
    // bound id must be off: mounting plugin-terminal or plugin-agent-net there
    // would call RPCs the kernel does not own.
    const registry = registryFromManifests([manifest(PLUGIN_ID.files, true)], true);
    expect(isPluginCapabilityEnabled(registry, PLUGIN_ID.files)).toBe(true);
    for (const id of [
      PLUGIN_ID.terminal,
      PLUGIN_ID.desktop,
      PLUGIN_ID.remote,
      PLUGIN_ID.scheduler,
      PLUGIN_ID.agentNet,
      PLUGIN_ID.remoteControl,
      PLUGIN_ID.usage,
    ]) {
      expect(isPluginCapabilityEnabled(registry, id), `${id} must be off on a subset boot`).toBe(false);
    }
    // The one forward-compatibility exception stays scoped to the pre-Wave-2B
    // daemon: it names other blocks and simply has no `plugin-team` row.
    expect(isPluginCapabilityEnabled(registry, TEAM_PLUGIN_ID)).toBe(true);
  });

  it("does not extend that exception to any other id", () => {
    // Non-empty catalogue, no `plugin-agent-net` row: still off. Only
    // `plugin-team` gets the pre-Wave-2B pass.
    const registry = registryFromManifests([manifest(PLUGIN_ID.files, true), manifest(PLUGIN_ID.terminal, true)], true);
    expect(isPluginCapabilityEnabled(registry, PLUGIN_ID.usage)).toBe(false);
    expect(isPluginCapabilityEnabled(registry, PLUGIN_ID.agentNet)).toBe(false);
  });
});

describe("plugin-team four-state forward compatibility (W26)", () => {
  it("1. a backend that ships plugin-team and enables it shows the team surface", () => {
    const registry = registryFromManifests([manifest(TEAM_PLUGIN_ID, true), manifest(PLUGIN_ID.files, true)], true);
    expect(isPluginCapabilityEnabled(registry, TEAM_PLUGIN_ID)).toBe(true);
  });

  it("2. a backend that ships plugin-team and disables it hides the team surface", () => {
    const registry = registryFromManifests([manifest(TEAM_PLUGIN_ID, false), manifest(PLUGIN_ID.files, true)], true);
    expect(isPluginCapabilityEnabled(registry, TEAM_PLUGIN_ID)).toBe(false);
  });

  it("3. an older daemon without a plugin-team row keeps the existing team UI", () => {
    // A pre-Wave-2B daemon (any release built before 4732a3468): it lists its
    // official blocks and simply has no `plugin-team` row, because the block did
    // not exist yet. Hiding the team UI there would be a regression for every
    // deployment that has not upgraded, so this fixture is deliberately kept
    // *without* `plugin-team` even now that main ships it.
    const registry = registryFromManifests([
      manifest(PLUGIN_ID.files, true),
      manifest(PLUGIN_ID.terminal, true),
      manifest(PLUGIN_ID.desktop, true),
      manifest(PLUGIN_ID.remote, true),
    ], true);
    expect(registry.known.has(TEAM_PLUGIN_ID)).toBe(false);
    expect(isPluginCapabilityEnabled(registry, TEAM_PLUGIN_ID)).toBe(true);
    // The pass is scoped to that one id: an absent *other* block stays off.
    expect(isPluginCapabilityEnabled(registry, PLUGIN_ID.agentNet)).toBe(false);
  });

  it("4. an E0 empty shell hides the team surface entirely", () => {
    const registry = registryFromManifests([], true);
    expect(isPluginCapabilityEnabled(registry, TEAM_PLUGIN_ID)).toBe(false);
  });
});

describe("per-instance registry derivation", () => {
  const originalInnerWidth = window.innerWidth;
  beforeEach(() => {
    Object.defineProperty(window, "innerWidth", { value: 1440, configurable: true });
  });
  afterEach(() => {
    Object.defineProperty(window, "innerWidth", { value: originalInnerWidth, configurable: true });
  });

  function engine(plugins: PluginManifest[], hostMode: "local" | "relay") {
    const fake = fakeClient({
      "plugins.list": () => ({ plugins }),
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1"), makeRuntimeStatus("i2")] }),
    }, { config: async () => ({ hostMode, defaultInstanceId: "i1" }) });
    return createThreadEngine(fake.client);
  }

  it("is empty until this instance has listed its plugins", async () => {
    const store = engine([manifest(PLUGIN_ID.files, true)], "local");
    expect(store.pluginRegistryFor("i1").loaded).toBe(false);
    await store.ensureHostMode();
    expect(store.pluginRegistryFor("i1").loaded).toBe(false);
    await store.listPlugins();
    const registry = store.pluginRegistryFor("i1");
    expect(registry.loaded).toBe(true);
    expect([...registry.known]).toEqual([PLUGIN_ID.files]);
    expect([...registry.enabled]).toEqual([PLUGIN_ID.files]);
  });

  it("keeps one cell per instance on a relay host and never reads another machine's", async () => {
    const store = engine([manifest(PLUGIN_ID.files, true)], "relay");
    await store.ensureHostMode();
    await store.listPlugins({ instanceId: "i1" });
    expect(store.pluginRegistryFor("i1").enabled.has(PLUGIN_ID.files)).toBe(true);
    // i2 has never answered: its view stays permissive instead of borrowing i1's.
    expect(store.pluginRegistryFor("i2").loaded).toBe(false);
    expect(isPluginCapabilityEnabled(store.pluginRegistryFor("i2"), PLUGIN_ID.files)).toBe(true);
  });

  it("keeps the previous frame when a refresh fails", async () => {
    let fail = false;
    const offline = fakeClient({
      "plugins.list": () => {
        if (fail) throw new Error("offline");
        return { plugins: [manifest(PLUGIN_ID.files, false)] };
      },
    }, { config: async () => ({ hostMode: "local", defaultInstanceId: "i1" }) });
    const store = createThreadEngine(offline.client);
    await store.ensureHostMode();
    await store.listPlugins();
    expect(store.pluginRegistryFor().enabled.has(PLUGIN_ID.files)).toBe(false);
    fail = true;
    await expect(store.listPlugins()).rejects.toThrow("offline");
    await nextTick();
    // The confirmed `enabled: false` survives the failure: a network blip is not
    // evidence that the plugin was turned back on.
    expect(store.pluginRegistryFor().loaded).toBe(true);
    expect(store.pluginRegistryFor().enabled.has(PLUGIN_ID.files)).toBe(false);
  });

  it("counts a successful toggle as a confirmed answer even before the first list", async () => {
    const toggled = fakeClient({
      "plugins.set": (input) => ({
        plugin: manifest(String((input as { pluginId: string }).pluginId), Boolean((input as { enabled: boolean }).enabled)),
      }),
    }, { config: async () => ({ hostMode: "local", defaultInstanceId: "i1" }) });
    const store = createThreadEngine(toggled.client);
    await store.ensureHostMode();
    expect(store.pluginRegistryFor().loaded).toBe(false);
    await store.setPlugin(PLUGIN_ID.usage, false);
    expect(store.pluginRegistryFor().loaded).toBe(true);
    expect(isPluginCapabilityEnabled(store.pluginRegistryFor(), PLUGIN_ID.usage)).toBe(false);
  });

  it("reads the confirmed instance, not the last loaded one, after a machine switch", async () => {
    // A relay host with two machines that answer different catalogues.
    const fake = fakeClient({
      "plugins.list": (_input, routing) => ({
        plugins: routing?.instanceId === "i2"
          ? [manifest(PLUGIN_ID.files, false)]
          : [manifest(PLUGIN_ID.files, true)],
      }),
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1"), makeRuntimeStatus("i2")] }),
    }, { config: async () => ({ hostMode: "relay", defaultInstanceId: "i1" }) });
    const store = createThreadEngine(fake.client);
    await store.ensureHostMode();
    await store.listPlugins({ instanceId: "i1" });
    expect(isPluginCapabilityEnabled(store.pluginRegistryFor(), PLUGIN_ID.files)).toBe(true);

    // The workbench moves to i2 but its directory has not landed yet. The no-arg
    // read must follow the switch and report i2's unanswered cell (permissive),
    // never i1's now-stale `enabled: true`.
    store.setPluginGateConfirmedInstance("i2");
    expect(store.pluginRegistryFor().loaded).toBe(false);

    await store.listPlugins({ instanceId: "i2" });
    // Now i2's real answer decides, and i1's does not leak in.
    expect(store.pluginRegistryFor().loaded).toBe(true);
    expect(isPluginCapabilityEnabled(store.pluginRegistryFor(), PLUGIN_ID.files)).toBe(false);

    // Switching back reads i1's own cell again, which never changed.
    store.setPluginGateConfirmedInstance("i1");
    expect(isPluginCapabilityEnabled(store.pluginRegistryFor(), PLUGIN_ID.files)).toBe(true);
  });

  it("gates device surfaces on plugin-remote in one place", async () => {
    const store = engine([manifest(PLUGIN_ID.remote, false)], "relay");
    await store.ensureHostMode();
    await store.listPlugins({ instanceId: "i1" });
    await store.loadRemoteInstances();
    expect(store.data.remoteInstances.length).toBeGreaterThan(1);
    // Raw data stays intact so re-enabling restores everything at once.
    expect(store.deviceInstances("i1")).toEqual([]);
  });
});
