import { describe, expect, it } from "vitest";
import { buildSplitPickItems, takenPaneKeys } from "../lib/split-pick-items";
import type { SplitColumn } from "../stores/split-layout";

const instances = [
  {
    id: "i1",
    name: "prod",
    online: true,
    sessions: [
      { alias: "a1", displayName: "Alpha", agent: "codex" },
      { alias: "a2", agent: "claude" },
    ],
  },
  { id: "i2", name: "sleepy", online: false, sessions: [{ alias: "z9", agent: "codex" }] },
];
const bots = {
  i1: [
    { id: "b1", name: "Reviewer", enabled: true },
    { id: "b2", name: "Old", enabled: false },
    { id: "b3", name: "Gone", enabled: true, retired: true },
  ],
};

describe("buildSplitPickItems", () => {
  it("lists sessions then bots per online instance, skipping offline ones", () => {
    const items = buildSplitPickItems(instances, bots, new Set());
    expect(items.map((i) => i.key)).toEqual([
      "session:i1:a1",
      "session:i1:a2",
      "bot:i1:b1",
    ]);
    expect(items[0]).toMatchObject({ kind: "session", label: "Alpha", sub: "prod · codex" });
    expect(items[2]).toMatchObject({ kind: "bot", label: "Reviewer", sub: "prod" });
  });

  it("excludes already-open targets via the taken set", () => {
    // Taken holds pane keys (`session::i1::a1`), exactly what takenPaneKeys yields.
    const taken = new Set(["session::i1::a1", "bot::i1::b1"]);
    const items = buildSplitPickItems(instances, bots, taken);
    expect(items.map((i) => i.key)).toEqual(["session:i1:a2"]);
  });

  it("yields nothing when every instance is offline", () => {
    const items = buildSplitPickItems([{ ...instances[0]!, online: false }], bots, new Set());
    expect(items).toEqual([]);
  });
});

describe("takenPaneKeys", () => {
  it("keys columns by pane identity, including bot topics", () => {
    const columns = [
      { id: "c1", target: { kind: "session", instanceId: "i1", sessionAlias: "a1" }, widthFraction: 1 },
      { id: "c2", target: { kind: "bot", instanceId: "i1", botId: "b1", topicId: "t1" }, widthFraction: 1 },
    ] as SplitColumn[];
    expect(takenPaneKeys(columns)).toEqual(new Set(["session::i1::a1", "bot::i1::b1#t1"]));
  });
});
