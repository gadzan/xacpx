import { describe, expect, it } from "vitest";
import { botColumnBusy, pageIndexForScroll } from "../lib/split-pager";

describe("pageIndexForScroll", () => {
  it("rounds to the nearest page and clamps into range", () => {
    expect(pageIndexForScroll(0, 400, 3)).toBe(0);
    expect(pageIndexForScroll(399, 400, 3)).toBe(1);
    expect(pageIndexForScroll(850, 400, 3)).toBe(2);
    expect(pageIndexForScroll(5000, 400, 3)).toBe(2);
    expect(pageIndexForScroll(-50, 400, 3)).toBe(0);
  });

  it("reads page 0 when the container has no width yet", () => {
    expect(pageIndexForScroll(0, 0, 3)).toBe(0);
    expect(pageIndexForScroll(100, 0, 3)).toBe(0);
    expect(pageIndexForScroll(0, 400, 0)).toBe(0);
  });
});

describe("botColumnBusy", () => {
  it("is busy only with a resolved conversation and a live run state", () => {
    expect(botColumnBusy("c1", "running")).toBe(true);
    expect(botColumnBusy("c1", "queued")).toBe(true);
    expect(botColumnBusy("c1", "waiting-human")).toBe(true);
    expect(botColumnBusy("c1", "paused")).toBe(true);
    expect(botColumnBusy("c1", "completed")).toBe(false);
    expect(botColumnBusy("c1", "failed")).toBe(false);
    expect(botColumnBusy("c1", "cancelled")).toBe(false);
    expect(botColumnBusy("c1", null)).toBe(false);
    expect(botColumnBusy(null, "running")).toBe(false);
    expect(botColumnBusy(undefined, undefined)).toBe(false);
  });
});
