import { describe, expect, it, vi } from "vitest";
import {
  applyCompletion,
  CompletionRegistry,
  completionQueryAt,
} from "../lib/completion-registry";

describe("completion registry", () => {
  it("serves slash commands and Agent skills through one built-in provider", async () => {
    const registry = new CompletionRegistry();
    expect(registry.providers("/").map((provider) => provider.providerId)).toEqual(["commands"]);

    const items = await registry.complete("/", "he", {
      commands: [
        { name: "help", description: "List commands", hasInput: false, kind: "command" },
        { name: "helper", description: "Agent skill", hasInput: true, kind: "skill" },
        { name: "status", description: "Ignored" },
      ],
    }, 0, 3);

    expect(items.map((item) => item.label)).toEqual(["/help", "/helper"]);
    expect(items.map((item) => item.kind)).toEqual(["command", "skill"]);
    expect(items[1]?.badge).toBe("Skill");
  });

  it("badges plugin-sourced slash commands with their source plugin id, keeping built-ins and skills unchanged", async () => {
    const registry = new CompletionRegistry();
    const items = await registry.complete("/", "", {
      commands: [
        { name: "/help", aliases: [], description: "List commands", kind: "command" },
        { name: "/acme-now", aliases: ["acme"], description: "Acme now", kind: "command", sourcePluginId: "acme" },
        { name: "/zeta-plan", aliases: [], description: "Zeta plan", kind: "command", sourcePluginId: "zeta" },
        { name: "/legacy", aliases: [], description: "Legacy row", kind: "command" },
        { name: "/blank", aliases: [], description: "Blank source", kind: "command", sourcePluginId: "  " },
        { name: "/weird", aliases: [], description: "Non-string source", kind: "command", sourcePluginId: 42 as unknown as string },
        { name: "/helper", aliases: [], description: "Agent skill", kind: "skill", sourcePluginId: "skilly" },
        { name: "/status", aliases: [], description: "Status", kind: "command", sourcePluginId: "status-plugin" },
      ],
    }, 0, 3);
    const byLabel = new Map(items.map((item) => [item.label, item]));
    expect(byLabel.get("/acme-now")?.badge).toBe("acme");
    expect(byLabel.get("/zeta-plan")?.badge).toBe("zeta");
    expect(byLabel.get("/help")?.badge).toBeUndefined();
    expect(byLabel.get("/legacy")?.badge).toBeUndefined();
    expect(byLabel.get("/blank")?.badge).toBeUndefined();
    expect(byLabel.get("/weird")?.badge).toBeUndefined();
    expect(byLabel.get("/helper")?.badge).toBe("Skill");
    // /status has two levels (quick-action insert vs session execution):
    // never badge it as if this row named its executor.
    expect(byLabel.get("/status")?.badge).toBeUndefined();
    expect(items.map((item) => item.label)).toContain("/acme-now");
    expect(items.map((item) => item.label)).toContain("/zeta-plan");
  });

  it("disambiguates duplicate member names while inserting the stable handle", async () => {

    const registry = new CompletionRegistry();
    const items = await registry.complete("@", "re", {
      members: [
        { id: "m1", profileId: "reviewer-a", name: "Reviewer", role: "lead" },
        { id: "m2", profileId: "reviewer-b", name: "Reviewer", role: "observer" },
      ],
    }, 0, 3);

    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ label: "@Reviewer", insert: "@reviewer-a", detail: "reviewer-a" });
    expect(items[1]).toMatchObject({ label: "@Reviewer", insert: "@reviewer-b", detail: "reviewer-b" });
  });

  it("limits @ completion to the visible team while a Lead team has members", async () => {
    const registry = new CompletionRegistry();
    const context = {
      instanceId: "i1",
      threadId: "lead-1",
      locale: "en",
      members: [{ id: "lead-self", profileId: "mock", name: "mock" }],
      peers: [
        { id: "bot-ivy", kind: "direct" as const, title: "Ivy", profileId: "ivy" },
        { id: "session-kite", kind: "session" as const, title: "Kite" },
      ],
      teamMembers: [
        { id: "member-1", teamMemberId: "tm-1", name: "Worker 1", handle: "Worker-1", profileId: "Worker", status: "Idle" },
        { id: "member-2", teamMemberId: "tm-2", name: "已有伙伴", handle: "Partner", profileId: "Partner", status: "Running" },
      ],
    };
    expect((await registry.complete("@", "", context)).map((item) => item.id))
      .toEqual(["team-member:tm-1", "team-member:tm-2"]);
    expect(await registry.complete("@", "@ivy", context)).toEqual([]);
    expect(await registry.complete("@", "@mock", context)).toEqual([]);
    expect((await registry.complete("@", "@worker", context)).map((item) => item.id))
      .toEqual(["team-member:tm-1"]);
  });

  it("keeps normal @ member and peer completion when the Lead team is empty", async () => {
    const registry = new CompletionRegistry();
    const items = await registry.complete("@", "", {
      instanceId: "i1",
      threadId: "lead-1",
      members: [{ id: "lead-self", profileId: "mock", name: "mock" }],
      peers: [{ id: "bot-ivy", kind: "direct", title: "Ivy" }],
      teamMembers: [],
    });
    expect(items.map((item) => item.id)).toEqual(["member:lead-self", "peer:bot-ivy"]);
  });

  it("orders third-party providers by priority and unregisters them cleanly", async () => {
    const registry = new CompletionRegistry();
    const unregisterLow = registry.register("plugin-a", {
      id: "low",
      trigger: "#",
      priority: 5,
      provide: () => [{ id: "low", label: "low", insert: "#low" }],
    });
    const unregisterHigh = registry.register("plugin-b", {
      id: "high",
      trigger: "#",
      priority: 20,
      provide: () => [{ id: "high", label: "high", insert: "#high" }],
    });

    const first = await registry.complete("#", "", {});
    expect(first.map((item) => item.label)).toEqual(["high", "low"]);
    expect(first.map((item) => item.data?.providerId)).toEqual(["high", "low"]);

    unregisterHigh();
    expect((await registry.complete("#", "", {})).map((item) => item.label)).toEqual(["low"]);

    unregisterLow();
    unregisterLow();
    expect(await registry.complete("#", "", {})).toEqual([]);
    expect(registry.triggers()).toEqual(["/", "@"]);
  });

  it("isolates a throwing provider so built-ins and other plugins still answer", async () => {
    const registry = new CompletionRegistry();
    const warnings: unknown[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => { warnings.push(args); };
    try {
      registry.register("plugin-broken", {
        id: "explode",
        trigger: "/",
        priority: 100,
        provide: () => { throw new Error("boom"); },
      });
      registry.register("plugin-async-broken", {
        id: "reject",
        trigger: "/",
        priority: 90,
        provide: async () => { throw new Error("async boom"); },
      });
      const items = await registry.complete("/", "he", {
        commands: [{ name: "help", description: "List commands" }],
      });
      expect(items.map((item) => item.label)).toEqual(["/help"]);
      expect(warnings).toHaveLength(2);
    } finally {
      console.warn = original;
    }
  });

  it("times out a hung plugin provider without blocking built-ins", async () => {
    vi.useFakeTimers();
    const warnings: unknown[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => { warnings.push(args); };
    try {
      const registry = new CompletionRegistry();
      registry.register("plugin-hung", {
        id: "never",
        trigger: "/",
        priority: 100,
        provide: () => new Promise(() => {}),
      });
      const pending = registry.complete("/", "he", {
        commands: [{ name: "help", description: "List commands" }],
      });
      await vi.advanceTimersByTimeAsync(500);
      expect((await pending).map((item) => item.label)).toEqual(["/help"]);
      expect(warnings).toHaveLength(1);
    } finally {
      console.warn = original;
      vi.useRealTimers();
    }
  });

  it("unregisters every trigger owned by a disabled plugin", () => {
    const registry = new CompletionRegistry();
    registry.register("plugin-a", {
      id: "multi",
      trigger: ["#", "$"],
      provide: () => [],
    });
    registry.register("plugin-b", {
      id: "other",
      trigger: "#",
      provide: () => [],
    });
    registry.unregisterOwner("plugin-a");
    expect(registry.providers("#").map((provider) => provider.ownerId)).toEqual(["plugin-b"]);
    expect(registry.providers("$")).toEqual([]);
  });
});

describe("completion query helpers", () => {
  it("finds slash and mention tokens at the caret only", () => {
    expect(completionQueryAt("/he", 3, ["/", "@"])).toMatchObject({
      trigger: "/",
      query: "he",
      start: 0,
      end: 3,
    });
    expect(completionQueryAt("hello\n/he", 9, ["/"])).toMatchObject({ trigger: "/", query: "he", start: 6 });
    // A slash token after whitespace is a command, not a path.
    expect(completionQueryAt("hello /he", 9, ["/"])).toMatchObject({ trigger: "/", query: "he", start: 6 });
    expect(completionQueryAt("use /help now", 13, ["/"])).toBeNull();
    // URLs and relative paths never open the slash menu.
    expect(completionQueryAt("https://example.com", 20, ["/"])).toBeNull();
    expect(completionQueryAt("src/foo/bar", 11, ["/"])).toBeNull();
    expect(completionQueryAt("./scripts/run", 13, ["/"])).toBeNull();
    expect(completionQueryAt("/etc/hosts", 10, ["/"])).toBeNull();
    expect(completionQueryAt("hi @rev", 7, ["@"])).toMatchObject({ trigger: "@", query: "rev", start: 3 });
    expect(completionQueryAt("mail@example", 12, ["@"])).toBeNull();
    expect(completionQueryAt("tag #one", 8, ["#"])).toMatchObject({ trigger: "#", query: "one" });
  });

  it("tiers exact, alias, prefix, boundary, substring, fuzzy and description matches", async () => {
    const registry = new CompletionRegistry();
    const commands = [
      { name: "statusbar", description: "Prefix match" },
      { name: "guide", description: "Print help for commands" },
      { name: "autohelp", description: "Substring match" },
      { name: "assist", aliases: ["help"], description: "Alias match" },
      { name: "my-help", description: "Boundary match" },
      { name: "helper", description: "Prefix row" },
      { name: "h_e_l_p", description: "Fuzzy match" },
      { name: "help", description: "Exact row" },
    ];
    const items = await registry.complete("/", "help", { commands }, 0, 5);
    expect(items.map((item) => item.label.replace(/^\//, ""))).toEqual([
      "help",
      "assist",
      "helper",
      "my-help",
      "autohelp",
      "h_e_l_p",
      "guide",
    ]);
  });

  it("supports Chinese and English name and description search across sources", async () => {
    const registry = new CompletionRegistry();
    const items = await registry.complete("/", "摘要", {
      commands: [
        { name: "总结", description: "梳理当前会话要点" },
        { name: "digest", description: "生成中文摘要并附引用" },
        { name: "review", description: "Review code without touching files" },
      ],
    }, 0, 2);
    expect(items.map((item) => item.label)).toEqual(["/digest"]);
    const english = await registry.complete("/", "review", {
      commands: [{ name: "audit", description: "Review code without touching files" }],
    }, 0, 2);
    expect(english.map((item) => item.label)).toEqual(["/audit"]);
    const chineseName = await registry.complete("/", "总结", {
      commands: [{ name: "总结", description: "梳理当前会话要点" }],
    }, 0, 2);
    expect(chineseName.map((item) => item.label)).toEqual(["/总结"]);
  });

  it("does not truncate a large catalog at 24 rows", async () => {
    const registry = new CompletionRegistry();
    const commands = Array.from({ length: 30 }, (_, index) => ({
      name: `cmd-${String(index).padStart(2, "0")}`,
      description: `Command ${index}`,
    }));
    const items = await registry.complete("/", "cmd", { commands }, 0, 4);
    expect(items).toHaveLength(30);
  });

  it("does not let a short Latin query match every description", async () => {
    const registry = new CompletionRegistry();
    const items = await registry.complete("/", "d", {
      commands: [
        { name: "deploy", description: "Ship the app" },
        { name: "help", description: "List every registered command" },
        { name: "status", description: "Show the bound Thread and runtime health" },
      ],
    }, 0, 2);
    expect(items.map((item) => item.label)).toEqual(["/deploy"]);
    const short = await registry.complete("/", "he", {
      commands: [
        { name: "help", description: "List every registered command" },
        { name: "status", description: "Show the bound Thread and runtime health" },
      ],
    }, 0, 2);
    expect(short.map((item) => item.label)).toEqual(["/help"]);
  });

  it("preserves equal-score catalog order for display", async () => {
    const registry = new CompletionRegistry();
    const items = await registry.complete("/", "", {
      commands: [{ name: "beta" }, { name: "alpha" }, { name: "gamma" }],
    }, 0, 1);
    expect(items.map((item) => item.label)).toEqual(["/beta", "/alpha", "/gamma"]);
  });

  it("replaces only the active token and adds a space only when the item wants one", () => {
    const query = { trigger: "/", query: "he", start: 2, end: 5 };
    expect(applyCompletion("x /he y", query, {
      id: "help",
      label: "/help",
      insert: "/help",
      kind: "command",
      hasInput: true,
    })).toEqual({ text: "x /help  y", caret: 8 });

    expect(applyCompletion("x /he", query, {
      id: "help",
      label: "/help",
      insert: "/help",
      kind: "command",
      hasInput: false,
    })).toEqual({ text: "x /help", caret: 7 });

    expect(applyCompletion("x @re", { trigger: "@", query: "re", start: 2, end: 5 }, {
      id: "m1",
      label: "@Reviewer",
      insert: "@reviewer",
      kind: "member",
    })).toEqual({ text: "x @reviewer ", caret: 12 });
  });
});
