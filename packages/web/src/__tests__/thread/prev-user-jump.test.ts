import { describe, expect, it } from "vitest";
import { firstNonEmptyLine, pickPreviousOwnRowKey } from "../../thread/prev-user-jump";

describe("firstNonEmptyLine", () => {
  it("returns the first non-empty line, trimmed", () => {
    expect(firstNonEmptyLine("hello")).toBe("hello");
    expect(firstNonEmptyLine("\n\n  spaced out  \nsecond")).toBe("spaced out");
    expect(firstNonEmptyLine("\r\n\r\nword\r\nnext")).toBe("word");
  });

  it("collapses internal whitespace runs", () => {
    expect(firstNonEmptyLine("a\t  b   c")).toBe("a b c");
  });

  it("returns empty for blank input", () => {
    expect(firstNonEmptyLine("")).toBe("");
    expect(firstNonEmptyLine(" \n \t\n")).toBe("");
  });

  it("truncates past maxChars with an ellipsis", () => {
    const long = "x".repeat(80);
    const out = firstNonEmptyLine(long);
    expect(out.length).toBe(60);
    expect(out.endsWith("…")).toBe(true);
    expect(firstNonEmptyLine("y".repeat(10), 5)).toBe("yyyy…");
    expect(firstNonEmptyLine("short", 60)).toBe("short");
  });

  it("never splits a surrogate pair when truncating emoji", () => {
    const out = firstNonEmptyLine("😀".repeat(80));
    // 59 whole emoji + ellipsis, counted in code points.
    expect(Array.from(out)).toEqual([...Array.from("😀".repeat(59)), "…"]);
    // No lone surrogates anywhere in the result.
    for (let i = 0; i < out.length; i++) {
      const code = out.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff) expect(out.charCodeAt(i + 1)).toBeGreaterThanOrEqual(0xdc00);
      if (code >= 0xdc00 && code <= 0xdfff) expect(out.charCodeAt(i - 1)).toBeGreaterThanOrEqual(0xd800);
    }
  });
});

describe("pickPreviousOwnRowKey", () => {
  const entry = (key: string, top: number, text = key) => ({ key, top, text });

  it("returns null when nothing is above the viewport", () => {
    expect(pickPreviousOwnRowKey([])).toBeNull();
    expect(pickPreviousOwnRowKey([entry("a", 10), entry("b", 300)])).toBeNull();
    expect(pickPreviousOwnRowKey([entry("a", 0)])).toBeNull();
  });

  it("picks the nearest row above, honoring the fudge boundary", () => {
    const entries = [entry("a", -400, "First question"), entry("b", -120, "Second question"), entry("c", 40, "visible")];
    expect(pickPreviousOwnRowKey(entries)).toEqual({ key: "b", preview: "Second question" });
    // Exactly at -fudge is not above enough; one px beyond is.
    expect(pickPreviousOwnRowKey([entry("a", -24)])).toBeNull();
    expect(pickPreviousOwnRowKey([entry("a", -25)])?.key).toBe("a");
    expect(pickPreviousOwnRowKey([entry("a", -10)], 0)?.key).toBe("a");
  });

  it("walks one message further back per click as offsets change", () => {
    const rows = ["q1", "q2", "q3"].map((key) => entry(key, 0, key));
    const withTops = (tops: Record<string, number>) => rows.map((row) => ({ ...row, top: tops[row.key]! }));
    // Deep in the thread: q3 is above, q2/q1 further above.
    expect(pickPreviousOwnRowKey(withTops({ q1: -900, q2: -500, q3: -80 }))?.key).toBe("q3");
    // Landed on q3 (snapped near top): next click must go to q2, not stick on q3.
    expect(pickPreviousOwnRowKey(withTops({ q1: -900, q2: -180, q3: -4 }))?.key).toBe("q2");
    // Landed on q2: next is q1.
    expect(pickPreviousOwnRowKey(withTops({ q1: -160, q2: 0, q3: 300 }))?.key).toBe("q1");
    // At the very first question: nothing further.
    expect(pickPreviousOwnRowKey(withTops({ q1: 0, q2: 200, q3: 400 }))).toBeNull();
  });

  it("preview is the target row's first non-empty line", () => {
    const pick = pickPreviousOwnRowKey([{ key: "a", top: -100, text: "\n\n  Actual question here  \nmore" }]);
    expect(pick).toEqual({ key: "a", preview: "Actual question here" });
  });
});
