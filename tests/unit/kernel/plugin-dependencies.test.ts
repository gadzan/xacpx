import { describe, expect, test } from "bun:test";

import { RpcError } from "@ganglion/xacpx-relay-protocol";

import { createXacpxKernel } from "../../../src/kernel/index.js";

const fakeRuntime = () => ({
  createEngine: () => ({ start: () => {}, dispose: async () => {} }),
});

/** A plugin whose only observable effect is a counter, so ordering is provable. */
function probe(id: string, log: string[], dependencies: { requires?: string[]; optionalRequires?: string[] } = {}) {
  const component = () => { log.push(id); };
  return {
    id,
    name: id,
    version: "1.0.0",
    component,
    ...(dependencies.requires ? { requires: dependencies.requires } : {}),
    ...(dependencies.optionalRequires ? { optionalRequires: dependencies.optionalRequires } : {}),
  };
}

describe("plugin dependency graph", () => {
  test("enabling a plugin whose hard dependency is missing fails without starting it", async () => {
    const kernel = await createXacpxKernel({ runtime: fakeRuntime() });
    const log: string[] = [];
    try {
      kernel.plugins.register(probe("child", log, { requires: ["parent"] }));
      await expect(kernel.plugins.set("child", true)).rejects.toMatchObject({
        code: "plugin-dependency-unsatisfied",
      });
      await expect(kernel.plugins.set("child", true)).rejects.toThrow("parent");
      // Nothing ran: the half-started plugin would be the only way to observe that.
      expect(log).toEqual([]);
      expect(kernel.plugins.list()[0]?.enabled).toBe(false);
      expect(kernel.plugins.list()[0]?.requires).toEqual(["parent"]);

      // Registering the dependency and enabling both in order works.
      kernel.plugins.register(probe("parent", log));
      await kernel.plugins.set("parent", true);
      await kernel.plugins.set("child", true);
      expect(log).toEqual(["parent", "child"]);
    } finally {
      await kernel.stop();
    }
  });

  test("enabling a plugin whose hard dependency is registered but disabled is refused", async () => {
    const kernel = await createXacpxKernel({ runtime: fakeRuntime() });
    try {
      kernel.plugins.register(probe("parent", []));
      kernel.plugins.register(probe("child", [], { requires: ["parent"] }));
      await expect(kernel.plugins.set("child", true)).rejects.toMatchObject({
        code: "plugin-dependency-unsatisfied",
      });
    } finally {
      await kernel.stop();
    }
  });

  test("disabling a hard dependency is refused while a dependent is enabled", async () => {
    const kernel = await createXacpxKernel({ runtime: fakeRuntime() });
    try {
      kernel.plugins.register(probe("parent", []));
      kernel.plugins.register(probe("child", [], { requires: ["parent"] }));
      await kernel.plugins.set("parent", true);
      await kernel.plugins.set("child", true);

      const failure = await kernel.plugins.set("parent", false).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(RpcError);
      expect((failure as RpcError).code).toBe("plugin-dependency-active");
      expect((failure as RpcError).message).toContain("child");
      // The refusal is not a partial stop: both stay up.
      expect(kernel.plugins.list().map((plugin) => [plugin.id, plugin.enabled]))
        .toEqual([["child", true], ["parent", true]]);
    } finally {
      await kernel.stop();
    }
  });

  test("cascade disable stops transitive dependents in reverse topological order", async () => {
    const kernel = await createXacpxKernel({ runtime: fakeRuntime() });
    const started: string[] = [];
    const changes: Array<[string, boolean]> = [];
    try {
      kernel.plugins.onChange((manifest) => { changes.push([manifest.id, manifest.enabled]); });
      kernel.plugins.register(probe("base", started));
      kernel.plugins.register(probe("middle", started, { requires: ["base"] }));
      kernel.plugins.register(probe("leaf", started, { requires: ["middle"] }));
      await kernel.plugins.enableMany(["leaf"]);
      expect(started).toEqual(["base", "middle", "leaf"]);
      changes.length = 0;

      const base = await kernel.plugins.set("base", false, undefined, { cascade: true });
      expect(base.enabled).toBe(false);
      // Leaf before middle before base: a dependent never outlives its dependency.
      expect(changes).toEqual([["leaf", false], ["middle", false], ["base", false]]);
      expect(kernel.plugins.list().every((plugin) => plugin.enabled)).toBe(false);
    } finally {
      await kernel.stop();
    }
  });

  test("a soft dependency may be missing, and disabling it is not refused", async () => {
    const kernel = await createXacpxKernel({ runtime: fakeRuntime() });
    try {
      kernel.plugins.register(probe("helper", []));
      kernel.plugins.register(probe("consumer", [], { optionalRequires: ["helper"] }));
      await kernel.plugins.set("consumer", true);
      expect(kernel.plugins.list().find((plugin) => plugin.id === "consumer"))
        .toMatchObject({ enabled: true, optionalRequires: ["helper"] });
      expect(kernel.plugins.list().find((plugin) => plugin.id === "consumer")?.requires).toBeUndefined();

      await kernel.plugins.set("helper", true);
      const disabled = await kernel.plugins.set("helper", false);
      expect(disabled.enabled).toBe(false);
      const changes: string[] = [];
      kernel.plugins.onChange((manifest) => { changes.push(manifest.id); });
      await kernel.plugins.set("helper", true);
      expect(changes).toEqual(["helper"]);
      // The dependent was never touched: a soft dependency disabling itself
      // leaves reconciliation to the consumer, exactly as documented.
      expect(kernel.plugins.list().find((plugin) => plugin.id === "consumer")?.enabled).toBe(true);
    } finally {
      await kernel.stop();
    }
  });

  test("resolveEnableOrder sorts dependencies first and rejects cycles", async () => {
    const kernel = await createXacpxKernel({ runtime: fakeRuntime() });
    try {
      kernel.plugins.register(probe("b", [], { requires: [] }));
      kernel.plugins.register(probe("a", [], { requires: ["b"] }));
      kernel.plugins.register(probe("c", [], { requires: ["a"] }));
      expect(kernel.plugins.resolveEnableOrder(["c", "b"])).toEqual(["b", "a", "c"]);

      kernel.plugins.register(probe("loop-x", [], { requires: ["loop-y"] }));
      kernel.plugins.register(probe("loop-y", [], { requires: ["loop-x"] }));
      expect(() => kernel.plugins.resolveEnableOrder(["loop-x"])).toThrow(/plugin dependency cycle/);
      await expect(async () => kernel.plugins.enableMany(["loop-x"])).toThrow();
    } finally {
      await kernel.stop();
    }
  });

  test("enableMany checks the whole closure before enabling anything", async () => {
    const kernel = await createXacpxKernel({ runtime: fakeRuntime() });
    const log: string[] = [];
    try {
      kernel.plugins.register(probe("ready", log));
      kernel.plugins.register(probe("needs-absent", log, { requires: ["absent"] }));
      await expect(kernel.plugins.enableMany(["ready", "needs-absent"])).rejects.toMatchObject({
        code: "plugin-dependency-unsatisfied",
      });
      // Not one plugin started: a batch failure never leaves half a preset up.
      expect(log).toEqual([]);
      expect(kernel.plugins.list().every((plugin) => !plugin.enabled)).toBe(true);
    } finally {
      await kernel.stop();
    }
  });

  test("enableMany is idempotent for already-enabled plugins", async () => {
    const kernel = await createXacpxKernel({ runtime: fakeRuntime() });
    const log: string[] = [];
    try {
      kernel.plugins.register(probe("base", log));
      kernel.plugins.register(probe("child", log, { requires: ["base"] }));
      await kernel.plugins.enableMany(["child"]);
      log.length = 0;
      const manifests = await kernel.plugins.enableMany(["child"]);
      expect(manifests).toEqual([]);
      expect(log).toEqual([]);
    } finally {
      await kernel.stop();
    }
  });

  test("registration rejects self-dependency and invalid ids, and de-duplicates", async () => {
    const kernel = await createXacpxKernel({ runtime: fakeRuntime() });
    try {
      expect(() => kernel.plugins.register(probe("self", [], { requires: ["self"] })))
        .toThrow(/invalid requires entry/);
      expect(() => kernel.plugins.register(probe("bogus", [], { requires: ["Not_Valid"] })))
        .toThrow(/invalid requires entry/);
      kernel.plugins.register(probe("other", []));
      const manifest = kernel.plugins.register(probe("dedup", [], {
        optionalRequires: ["other", "other"],
      }));
      expect(manifest.optionalRequires).toEqual(["other"]);
    } finally {
      await kernel.stop();
    }
  });

  test("a dependency-free manifest keeps its exact pre-Wave-1 wire shape", async () => {
    const kernel = await createXacpxKernel({ runtime: fakeRuntime() });
    try {
      const manifest = kernel.plugins.register(probe("plain", []));
      expect(Object.keys(manifest).sort()).toEqual(["enabled", "id", "name", "revision", "rpcs", "version"]);
    } finally {
      await kernel.stop();
    }
  });

  test("plugins.set forwards cascade from the RPC input", async () => {
    const kernel = await createXacpxKernel({ runtime: fakeRuntime() });
    try {
      kernel.plugins.register(probe("base", []));
      kernel.plugins.register(probe("child", [], { requires: ["base"] }));
      await kernel.rpc.dispatch("plugins.set", { pluginId: "base", enabled: true });
      await kernel.rpc.dispatch("plugins.set", { pluginId: "child", enabled: true });
      await expect(kernel.rpc.dispatch("plugins.set", { pluginId: "base", enabled: false }))
        .rejects.toMatchObject({ code: "plugin-dependency-active" });
      const cascaded = await kernel.rpc.dispatch("plugins.set", {
        pluginId: "base", enabled: false, cascade: true,
      }) as { plugin: { enabled: boolean } };
      expect(cascaded.plugin.enabled).toBe(false);
      expect(kernel.plugins.list().every((plugin) => !plugin.enabled)).toBe(true);
    } finally {
      await kernel.stop();
    }
  });
});
