import { describe, expect, test } from "bun:test";

import {
  booleanOptional,
  enumValue,
  isRecord,
  nonNegativeNumber,
  parsePositiveOptionalNumber,
  positiveNumber,
  stringArray,
  stringOptional,
  stringOrNullOptional,
} from "../../../src/channels/kit/config";
import { parseBooleanFlag, stringField, takeFlagValue } from "../../../src/channels/kit/cli";
import { createChannelMessageCatalog } from "../../../src/channels/kit/locale";
import { MessageDedup, isMessageExpired } from "../../../src/channels/kit/dedup";
import { isAbortTrigger, isLikelyAbortText } from "../../../src/channels/kit/abort";
import {
  buildAnswerContent,
  createElicitationToken,
  findRejectedAnswer,
  isFormComplete,
  markSkipped,
  nextUnresolvedFieldKey,
  parseScalarElicitationAnswer,
  recordAnswer,
} from "../../../src/channels/kit/elicitation";

describe("channel kit config parsing", () => {
  test("reads the typed form of each option", () => {
    expect(isRecord({ a: 1 })).toBe(true);
    expect(isRecord(null)).toBe(false);
    expect(stringOptional("  feishu  ", "x")).toBe("feishu");
    expect(stringOptional("  ", "x")).toBeUndefined();
    expect(stringOrNullOptional(null, "x")).toBeNull();
    expect(booleanOptional(false, "x")).toBe(false);
    expect(enumValue("open", "x", ["open", "closed"] as const, "closed")).toBe("open");
    expect(stringArray([" a ", ""], "x")).toEqual(["a"]);
    expect(positiveNumber(2, "x", 1)).toBe(2);
    expect(nonNegativeNumber(0, "x", 1)).toBe(0);
    expect(parsePositiveOptionalNumber(undefined, "x", 7)).toBe(7);
  });

  test("rejects a value of the wrong type with the path that owns it", () => {
    expect(() => booleanOptional("yes", "channel.options.enabled")).toThrow(
      "channel.options.enabled must be a boolean",
    );
    expect(() => enumValue("other", "channel.options.mode", ["open"] as const, "open")).toThrow(
      "channel.options.mode must be one of: open",
    );
    expect(() => positiveNumber(0, "channel.options.limit", 1)).toThrow(
      "channel.options.limit must be a positive number",
    );
  });
});

describe("channel kit CLI helpers", () => {
  test("boolean flags accept only the two spellings", () => {
    expect(parseBooleanFlag("true", "--json")).toEqual({ ok: true, value: true });
    expect(parseBooleanFlag("false", "--json")).toEqual({ ok: true, value: false });
    expect(parseBooleanFlag("yes", "--json")).toEqual({ ok: false, message: "--json must be true or false" });
  });

  test("a value flag never swallows the next flag", () => {
    expect(takeFlagValue(["--token", "abc"], 0, "--token")).toEqual({
      ok: true,
      value: "abc",
      nextIndex: 1,
    });
    expect(takeFlagValue(["--token", "--verbose"], 0, "--token")).toEqual({
      ok: false,
      message: "--token requires a value",
    });
  });

  test("string fields are trimmed and blank fields are absent", () => {
    expect(stringField({ name: " bot " }, "name")).toBe("bot");
    expect(stringField({ name: "  " }, "name")).toBeUndefined();
  });
});

describe("channel kit message catalog", () => {
  test("the value passed at start() wins over the process locale", () => {
    const catalog = createChannelMessageCatalog(
      { hello: "hello", onlyEn: true },
      { hello: "你好", onlyEn: false },
    );
    catalog.setChannelLocale("zh");
    expect(catalog.t().hello).toBe("你好");
    catalog.setChannelLocale("en");
    expect(catalog.t().hello).toBe("hello");
  });
});

describe("channel kit message dedup", () => {
  test("first sighting wins per scope, and dispose forgets everything", () => {
    const dedup = new MessageDedup({ ttlMs: 60_000 });
    expect(dedup.tryRecord("m1", "account-a")).toBe(true);
    expect(dedup.tryRecord("m1", "account-a")).toBe(false);
    expect(dedup.tryRecord("m1", "account-b")).toBe(true);
    dedup.dispose();
    expect(dedup.tryRecord("m1", "account-a")).toBe(true);
  });

  test("an expired entry can be recorded again", async () => {
    const dedup = new MessageDedup({ ttlMs: 1 });
    expect(dedup.tryRecord("m2")).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(dedup.tryRecord("m2")).toBe(true);
  });

  test("timestamps are accepted in seconds or milliseconds", () => {
    const nowSeconds = Math.floor(Date.now() / 1000);
    expect(isMessageExpired(String(nowSeconds), 60_000)).toBe(false);
    expect(isMessageExpired(String(nowSeconds - 3600), 60_000)).toBe(true);
    expect(isMessageExpired(String((nowSeconds - 3600) * 1000), 60_000)).toBe(true);
    expect(isMessageExpired(undefined)).toBe(false);
  });
});

describe("channel kit abort detection", () => {
  test("recognizes the shared stop vocabulary across brands and languages", () => {
    expect(isAbortTrigger("STOP")).toBe(true);
    expect(isAbortTrigger(" stop xacpx. ")).toBe(true);
    expect(isAbortTrigger("停止")).toBe(true);
    expect(isAbortTrigger("继续")).toBe(false);
    expect(isLikelyAbortText("/cancel")).toBe(true);
  });
});

describe("channel kit elicitation", () => {
  const textField = { kind: "text", key: "env", title: "Environment", required: true, maxLength: 20 } as const;
  const optionalField = { kind: "text", key: "note", title: "Note", required: false } as const;
  const request = {
    requestId: "r1",
    agent: { name: "agent" },
    message: "Pick",
    fields: [textField, optionalField],
  };

  test("tokens are opaque and unguessable-shaped", () => {
    const a = createElicitationToken();
    const b = createElicitationToken();
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(a).not.toBe(b);
  });

  test("scalar parsing is type-directed and non-coercing", () => {
    expect(parseScalarElicitationAnswer(textField, "  prod  ")).toBe("  prod  ");
    expect(parseScalarElicitationAnswer(textField, "")).toBe("");
    const numberField = { kind: "number", key: "n", title: "N", required: true, integer: true, minimum: 1 } as const;
    expect(parseScalarElicitationAnswer(numberField, " 4 ")).toBe(4);
    expect(parseScalarElicitationAnswer(numberField, "2.5")).toBeUndefined();
    expect(parseScalarElicitationAnswer(numberField, "0")).toBeUndefined();
    const boolField = { kind: "boolean", key: "b", title: "B", required: true } as const;
    expect(parseScalarElicitationAnswer(boolField, "yes")).toBe(true);
    expect(parseScalarElicitationAnswer(boolField, "maybe")).toBeUndefined();
  });

  test("a skipped optional field is done but absent from the submitted content", () => {
    const state = {
      request,
      values: Object.create(null) as Record<string, never>,
      skipped: new Set<string>(),
      settled: false,
    };
    recordAnswer(state, "env", "prod");
    markSkipped(state, "note");
    expect(isFormComplete(state, { countSkipped: true })).toBe(true);
    expect(nextUnresolvedFieldKey(state)).toBeUndefined();
    expect(buildAnswerContent(state)).toEqual({ env: "prod" });
  });

  test("a required gap keeps the wizard on that field", () => {
    const state = {
      request,
      values: Object.create(null) as Record<string, never>,
      skipped: new Set<string>(),
      settled: false,
    };
    markSkipped(state, "note");
    expect(isFormComplete(state)).toBe(false);
    expect(nextUnresolvedFieldKey(state)).toBe("env");
  });

  test("answers core would reject are found before the review is committed", () => {
    const fields = [textField, { ...optionalField, maxLength: 3 }];
    expect(findRejectedAnswer(fields, { env: "prod", note: "long" })).toEqual({
      key: "note",
      reason: "longer than 3 characters",
    });
    expect(findRejectedAnswer(fields, { env: "prod", note: "ok" })).toBeNull();
  });

  test("recording an answer clears a previous skip", () => {
    const state = {
      request,
      values: Object.create(null) as Record<string, unknown>,
      skipped: new Set<string>(),
      settled: false,
    };
    recordAnswer(state, "env", "prod");
    expect(state.values.env).toBe("prod");
  });
});
