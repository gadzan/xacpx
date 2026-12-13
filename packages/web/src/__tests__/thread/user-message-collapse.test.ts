import { describe, expect, it } from "vitest";
import {
  AUTOMATION_USER_MESSAGE_VISUAL_LINE_THRESHOLD,
  LONG_USER_MESSAGE_VISUAL_LINE_THRESHOLD,
  estimateUserMessageVisualLines,
  shouldCollapseUserMessage,
  userMessageCollapseThreshold,
} from "../../thread/user-message-collapse";

const lines = (count: number, fill = "x") => Array.from({ length: count }, () => fill).join("\n");

describe("user message visual-line estimate", () => {
  it("counts explicit line breaks and ignores surrounding whitespace", () => {
    expect(estimateUserMessageVisualLines("")).toBe(0);
    expect(estimateUserMessageVisualLines("   \n  ")).toBe(0);
    expect(estimateUserMessageVisualLines("one")).toBe(1);
    expect(estimateUserMessageVisualLines("a\nb\nc")).toBe(3);
    expect(estimateUserMessageVisualLines("\n\n padded \n\n")).toBe(1);
    expect(estimateUserMessageVisualLines(lines(14))).toBe(14);
  });

  it("handles CRLF and CR breaks", () => {
    expect(estimateUserMessageVisualLines("a\r\nb\rc\nd")).toBe(4);
  });

  it("wraps long single lines by width (60 half-width units per visual line)", () => {
    expect(estimateUserMessageVisualLines("x".repeat(60))).toBe(1);
    expect(estimateUserMessageVisualLines("x".repeat(61))).toBe(2);
    expect(estimateUserMessageVisualLines("x".repeat(120))).toBe(2);
    expect(estimateUserMessageVisualLines("x".repeat(121))).toBe(3);
  });

  it("counts CJK/full-width characters as double width", () => {
    // 30 CJK chars = 60 units = one visual line; 31 chars wraps.
    expect(estimateUserMessageVisualLines("中".repeat(30))).toBe(1);
    expect(estimateUserMessageVisualLines("中".repeat(31))).toBe(2);
    // Mixed: 20 CJK (40 units) + 20 ASCII = 60 units = one line.
    expect(estimateUserMessageVisualLines("中".repeat(20) + "x".repeat(20))).toBe(1);
  });
});

describe("shouldCollapseUserMessage", () => {
  it("never collapses short or empty messages", () => {
    expect(shouldCollapseUserMessage("")).toBe(false);
    expect(shouldCollapseUserMessage("hi")).toBe(false);
    expect(shouldCollapseUserMessage(lines(14))).toBe(false);
  });

  it("collapses past the ordinary 14-line threshold", () => {
    expect(LONG_USER_MESSAGE_VISUAL_LINE_THRESHOLD).toBe(14);
    expect(shouldCollapseUserMessage(lines(15))).toBe(true);
    expect(shouldCollapseUserMessage("x".repeat(60 * 15))).toBe(true);
    expect(shouldCollapseUserMessage("中".repeat(31 * 15))).toBe(true);
    // 31 CJK chars = 2 visual lines; 7 such lines = 14, still expanded.
    expect(shouldCollapseUserMessage("中".repeat(31 * 7))).toBe(false);
  });

  it("uses the tighter automation threshold when requested", () => {
    expect(AUTOMATION_USER_MESSAGE_VISUAL_LINE_THRESHOLD).toBe(4);
    expect(userMessageCollapseThreshold(true)).toBe(4);
    expect(userMessageCollapseThreshold(false)).toBe(14);
    expect(shouldCollapseUserMessage(lines(5), 4)).toBe(true);
    expect(shouldCollapseUserMessage(lines(4), 4)).toBe(false);
    expect(shouldCollapseUserMessage(lines(5), userMessageCollapseThreshold(false))).toBe(false);
  });
});
