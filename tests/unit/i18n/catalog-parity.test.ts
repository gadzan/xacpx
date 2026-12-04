import { describe, expect, it } from "bun:test";
import { en } from "../../../src/i18n/messages/en";
import { zh } from "../../../src/i18n/messages/zh";

function messageShape(value: unknown): unknown {
  if (typeof value === "function") return `function:${value.length}`;
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, messageShape(child)]),
    );
  }
  return typeof value;
}

describe("i18n catalog parity", () => {
  it("keeps both locales aligned with the English catalog", () => {
    expect(messageShape(zh)).toEqual(messageShape(en));
  });
});
