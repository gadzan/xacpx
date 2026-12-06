import { describe, expect, it } from "vitest";
import {
  adapterFor,
  GENERIC_THREAD_ADAPTER,
  KIND_ADAPTERS,
  KindRegistry,
  type ThreadKindAdapter,
  type ThreadKindRegistration,
} from "../../thread/kind-adapters";

const { kind: _sessionKind, ...sessionAdapter } = KIND_ADAPTERS.session;

function presentation(title: string, participants = false): Omit<ThreadKindAdapter, "kind"> {
  return {
    ...sessionAdapter,
    fallbackTitle: title,
    capabilities: { ...sessionAdapter.capabilities, participants },
  };
}

function registration(overrides: Partial<ThreadKindRegistration> = {}): ThreadKindRegistration {
  return {
    kind: "session",
    adapter: presentation("Custom session"),
    ...overrides,
  };
}

describe("KindRegistry", () => {
  it("keeps built-in adapters and returns a generic adapter for unknown or removed kinds", () => {
    const registry = new KindRegistry();
    expect(registry.adapterFor(undefined).kind).toBe("session");
    expect(registry.adapterFor("group").capabilities.roundtable).toBe(true);

    const unknown = registry.adapterFor("someday-kind");
    expect(unknown.kind).toBe("someday-kind");
    expect(unknown.fallbackTitle).toBe("Thread");
    expect(unknown.capabilities).toMatchObject({
      participants: false,
      policies: false,
      mentions: false,
      roundtable: false,
      worktree: false,
      persona: false,
      topicDrawer: false,
      stopAll: false,
    });
    expect(unknown.capabilities.switchTarget).toBe(true);
    expect(unknown.capabilities.fork).toBe(true);
    expect(() => registry.adapterFor(undefined)).not.toThrow();
  });

  it("uses the highest priority provider and falls back automatically after unregister", () => {
    const registry = new KindRegistry();
    const unregister = registry.register(registration({ priority: 10, adapter: presentation("High") }), "plugin.high");

    expect(registry.adapterFor("session").fallbackTitle).toBe("High");
    expect(registry.hasCustomProvider("session")).toBe(true);

    unregister();
    unregister();
    expect(registry.adapterFor("session").fallbackTitle).toBe("Session");
    expect(registry.hasCustomProvider("session")).toBe(false);
  });

  it("breaks equal-priority ties lexicographically by owner and then keeps the latest same-owner contribution", () => {
    const registry = new KindRegistry();
    registry.register(registration({ adapter: presentation("From B"), priority: 1 }), "plugin.b");
    registry.register(registration({ adapter: presentation("From A"), priority: 1 }), "plugin.a");
    expect(registry.adapterFor("session").fallbackTitle).toBe("From A");

    const registrySameOwner = new KindRegistry();
    registrySameOwner.register(registration({ adapter: presentation("First"), priority: 1 }), "plugin.a");
    registrySameOwner.register(registration({ adapter: presentation("Second"), priority: 1 }), "plugin.a");
    expect(registrySameOwner.adapterFor("session").fallbackTitle).toBe("Second");
  });

  it("lists only enabled creation entries and lets plugins rename or hide built-in kinds", () => {
    const registry = new KindRegistry();
    expect(registry.creatableKinds()).toEqual([
      { kind: "session", label: "Session", pluginId: "builtin" },
      { kind: "direct", label: "Direct", pluginId: "builtin" },
      { kind: "group", label: "Group", pluginId: "builtin" },
    ]);

    const unregisterDirect = registry.register(
      registration({ kind: "direct", adapter: presentation("Direct"), create: { label: "New bot" }, priority: 1 }),
      "plugin.bots",
    );
    const unregisterGroup = registry.register(
      registration({ kind: "group", adapter: presentation("Group"), create: false, priority: 1 }),
      "plugin.bots",
    );
    registry.register(registration({ adapter: presentation("Session skin"), priority: 1 }), "plugin.skin");

    expect(registry.creatableKinds()).toEqual([
      { kind: "session", label: "Session", pluginId: "builtin" },
      { kind: "direct", label: "New bot", pluginId: "plugin.bots" },
    ]);

    unregisterDirect();
    unregisterGroup();
    expect(registry.creatableKinds().map((entry) => entry.label)).toEqual(["Session", "Direct", "Group"]);
  });

  it("keeps the top-level adapter query backward compatible and fallback-safe", () => {
    expect(adapterFor(undefined)).toEqual(KIND_ADAPTERS.session);
    const unknown = adapterFor("not-registered");
    expect(unknown.kind).toBe("not-registered");
    expect(unknown.fallbackTitle).toBe(GENERIC_THREAD_ADAPTER.fallbackTitle);
  });
});
