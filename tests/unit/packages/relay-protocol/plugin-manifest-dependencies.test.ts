import { describe, expect, test } from "bun:test";

import { CORE_RPCS } from "../../../../packages/relay-protocol/src/rpc/definitions";
import { pluginManifestSchema } from "../../../../packages/relay-protocol/src/rpc/entities";
import { SchemaError } from "../../../../packages/relay-protocol/src/rpc/schema";

const baseManifest = {
  id: "plugin-demo",
  name: "Demo",
  version: "1.0.0",
  enabled: true,
  revision: 0,
  rpcs: [],
};

describe("plugin manifest dependency fields", () => {
  test("both dependency lists are optional, so pre-Wave-1 manifests still parse", () => {
    expect(pluginManifestSchema.parse(baseManifest)).toEqual(baseManifest);
    expect(() => JSON.stringify(pluginManifestSchema.toJsonSchema())).not.toThrow();
  });

  test("requires and optionalRequires round-trip as ordered plugin id lists", () => {
    const manifest = {
      ...baseManifest,
      requires: ["plugin-memory"],
      optionalRequires: ["plugin-scheduler", "plugin-usage"],
    };
    expect(pluginManifestSchema.parse(manifest)).toEqual(manifest);
  });

  test("an empty list is valid and stays empty rather than becoming undefined", () => {
    expect(pluginManifestSchema.parse({ ...baseManifest, requires: [] }).requires).toEqual([]);
  });

  test("a malformed plugin id is rejected in either list", () => {
    expect(() => pluginManifestSchema.parse({ ...baseManifest, requires: ["Bad_Id"] })).toThrow(SchemaError);
    expect(() => pluginManifestSchema.parse({ ...baseManifest, optionalRequires: ["plugin ok"] })).toThrow(SchemaError);
  });

  test("a list longer than 64 entries is rejected", () => {
    const tooMany = Array.from({ length: 65 }, (_, index) => `plugin-${index}`);
    expect(() => pluginManifestSchema.parse({ ...baseManifest, requires: tooMany })).toThrow(SchemaError);
    expect(pluginManifestSchema.parse({ ...baseManifest, requires: tooMany.slice(0, 64) }).requires).toHaveLength(64);
  });
});

describe("plugins.set cascade input", () => {
  test("cascade is optional so every existing caller keeps working", () => {
    expect(() => CORE_RPCS["plugins.set"].input.parse({ pluginId: "acme", enabled: false })).not.toThrow();
  });

  test("cascade is accepted as a boolean", () => {
    expect(CORE_RPCS["plugins.set"].input.parse({ pluginId: "acme", enabled: false, cascade: true }))
      .toMatchObject({ cascade: true });
  });

  test("cascade must be a boolean", () => {
    expect(() => CORE_RPCS["plugins.set"].input.parse({ pluginId: "acme", enabled: false, cascade: "yes" }))
      .toThrow(SchemaError);
  });

  test("the output manifest may carry dependencies", () => {
    const output = CORE_RPCS["plugins.set"].output.toJsonSchema();
    expect(JSON.stringify(output)).toContain("requires");
  });
});
