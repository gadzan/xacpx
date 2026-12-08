import { describe, expect, it } from "vitest";
import { extractEffortOptions } from "../thread/capabilities";

describe("extractEffortOptions", () => {
  it("reads the documented record in backend order", () => {
    expect(extractEffortOptions({
      available: ["low", "medium", "high", "xhigh", "max", "ultra"],
      current: "low",
      known: true,
    })).toEqual(["low", "medium", "high", "xhigh", "max", "ultra"]);
  });

  it("returns no options for an empty documented record without leaking metadata", () => {
    expect(extractEffortOptions({ available: [], current: "low", known: false })).toEqual([]);
  });

  it("returns no options when metadata is present but available is not a list", () => {
    expect(extractEffortOptions({ current: "low", known: true })).toEqual([]);
    expect(extractEffortOptions({ available: "high", current: "low", known: true })).toEqual([]);
  });

  it("accepts a bare list", () => {
    expect(extractEffortOptions(["low", "high", "low"])).toEqual(["low", "high"]);
  });

  it("keeps the legacy map working and drops disabled entries", () => {
    expect(extractEffortOptions({ low: {}, medium: true, high: false })).toEqual(["low", "medium"]);
  });

  it("deduplicates, drops empty values, and preserves the documented order", () => {
    expect(extractEffortOptions({
      available: ["high", "", "low", " high ", null, "ultra", "low"],
      current: "high",
      known: true,
    })).toEqual(["high", "low", "ultra"]);
  });

  it("returns no options for unknown shapes", () => {
    expect(extractEffortOptions(null)).toEqual([]);
    expect(extractEffortOptions(undefined)).toEqual([]);
    expect(extractEffortOptions("high")).toEqual([]);
    expect(extractEffortOptions({})).toEqual([]);
  });
});
