import { describe, expect, it } from "vitest";
import { makeRuntimeStatus } from "./helpers";
import {
  buildRosterDevices,
  diffRoster,
  moveRosterEntryToSlot,
  normalizeRosterDraft,
  parseRosterDraft,
  rosterDraftStorageKey,
  serializeRosterDraft,
  shiftRosterEntry,
} from "../../thread/team-roster-draft";
import { builtinTeamTemplates, type TeamRosterEntry } from "../../thread/team-roster-model";

const entry = (id: string, responsibility = `Owns ${id}`): TeamRosterEntry => ({
  id,
  title: id.toUpperCase(),
  responsibility,
  templateId: id,
});

describe("team roster draft model", () => {
  it("describes additions, removals, edits, and order changes without mutating inputs", () => {
    const saved = [entry("a"), entry("b"), entry("c")];
    expect(diffRoster(saved, saved)).toMatchObject({ total: 0, reordered: false, added: [], removed: [], edited: [] });

    const draft = [entry("c"), { ...entry("a"), responsibility: "New duty" }, entry("d")];
    const diff = diffRoster(saved, draft);
    expect(diff.added.map((item) => item.id)).toEqual(["d"]);
    expect(diff.removed.map((item) => item.id)).toEqual(["b"]);
    expect(diff.edited).toHaveLength(1);
    expect(diff.edited[0]).toMatchObject({ id: "a", fields: ["responsibility"] });
    expect(diff.reordered).toBe(true);
    expect(diff.total).toBe(4);
    expect(saved.map((item) => item.id)).toEqual(["a", "b", "c"]);
  });

  it("moves entries to a slot among the remaining entries and shifts within bounds", () => {
    const list = [entry("a"), entry("b"), entry("c")];
    expect(moveRosterEntryToSlot(list, "c", 0).map((item) => item.id)).toEqual(["c", "a", "b"]);
    expect(moveRosterEntryToSlot(list, "a", 2).map((item) => item.id)).toEqual(["b", "c", "a"]);
    expect(moveRosterEntryToSlot(list, "a", 99).map((item) => item.id)).toEqual(["b", "c", "a"]);
    expect(moveRosterEntryToSlot(list, "b", 1).map((item) => item.id)).toEqual(["a", "b", "c"]);
    expect(shiftRosterEntry(list, "b", -1).map((item) => item.id)).toEqual(["b", "a", "c"]);
    expect(shiftRosterEntry(list, "b", 1).map((item) => item.id)).toEqual(["a", "c", "b"]);
    expect(shiftRosterEntry(list, "a", -1).map((item) => item.id)).toEqual(["a", "b", "c"]);
    expect(shiftRosterEntry(list, "c", 1).map((item) => item.id)).toEqual(["a", "b", "c"]);
  });

  it("reads and writes drafts with strict validation and separates accounts and threads", () => {
    const keyA = rosterDraftStorageKey("account-a", "i1", "t1");
    const keyB = rosterDraftStorageKey("account-b", "i1", "t1");
    const keyOtherThread = rosterDraftStorageKey("account-a", "i1", "t2");
    expect(keyA).toBeTruthy();
    expect(new Set([keyA, keyB, keyOtherThread]).size).toBe(3);
    expect(keyA).toContain(encodeURIComponent("account-a"));
    expect(rosterDraftStorageKey(null, "i1", "t1")).toBeNull();

    const roster: TeamRosterEntry[] = [entry("a"), { ...entry("b"), responsibility: "" }];
    const baseline: TeamRosterEntry[] = [entry("a")];
    expect(parseRosterDraft(serializeRosterDraft(roster, baseline))).toEqual({ roster, baseline });
    expect(parseRosterDraft(serializeRosterDraft(roster))).toEqual({ roster, baseline: null });
    expect(parseRosterDraft(JSON.stringify({ version: 1, roster }))).toEqual({ roster, baseline: null });
    expect(parseRosterDraft(JSON.stringify({ version: 3, roster }))).toBeNull();
    expect(parseRosterDraft(JSON.stringify({ version: 2, roster, baseline: "bad" }))).toBeNull();
    expect(parseRosterDraft(JSON.stringify({ version: 2, roster, baseline: [{ id: "bad id" }] }))).toBeNull();
    expect(parseRosterDraft(JSON.stringify({ version: 1, roster: [{ id: "bad id" }] }))).toBeNull();
    expect(parseRosterDraft(null)).toBeNull();
    expect(parseRosterDraft("{not json")).toBeNull();
    expect(normalizeRosterDraft([{ id: "bad id", title: "Bad", responsibility: "x" }])).toBeNull();
    expect(normalizeRosterDraft([{ id: "a", title: "A", responsibility: "x" }, { id: "a", title: "B", responsibility: "y" }])).toBeNull();
    expect(normalizeRosterDraft([{ id: "a", title: "A", responsibility: "x".repeat(501) }])).toBeNull();
    expect(normalizeRosterDraft(Array.from({ length: 9 }, (_, index) => entry(`m${index}`)))).toBeNull();
    expect(normalizeRosterDraft([])).toEqual([]);
  });

  it("groups devices with only the current device available, even when a remote instance is online", () => {
    const devices = buildRosterDevices([
      makeRuntimeStatus("i1", { name: "Workbench", online: true }),
      makeRuntimeStatus("i2", { name: "Build box", online: true }),
      makeRuntimeStatus("i3", { name: "Spare", online: false }),
      makeRuntimeStatus("i2", { name: "Duplicate", online: true }),
    ], "i1", "Workbench");
    expect(devices).toEqual([
      { id: "i1", name: "Workbench", current: true, online: true, available: true },
      { id: "i2", name: "Build box", current: false, online: true, available: false, reason: "remote-unverified" },
      { id: "i3", name: "Spare", current: false, online: false, available: false, reason: "offline" },
    ]);
  });

  it("offers developer + tester as a built-in formation", () => {
    const formations = builtinTeamTemplates().formations;
    expect(formations.find((formation) => formation.id === "dev-test")?.roleIds).toEqual(["developer", "tester"]);
  });
});
