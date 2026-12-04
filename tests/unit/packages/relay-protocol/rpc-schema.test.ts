import { describe, expect, it } from "bun:test";
import { Infer, SchemaError, s } from "../../../../packages/relay-protocol/src/rpc/schema";

describe("rpc schema combinators", () => {
  it("infers object types and keeps optional properties optional", () => {
    const schema = s.object({ name: s.string(), age: s.number().int().min(0).optional() });
    type Value = Infer<typeof schema>;
    const value: Value = { name: "Ada" };
    expect(schema.parse(value)).toEqual({ name: "Ada" });
    expect(schema.parse({ name: "Ada", age: 36 })).toEqual({ name: "Ada", age: 36 });
    // @ts-expect-error age is numeric when present
    const invalid: Value = { name: "Ada", age: "36" };
    expect(invalid.age).toBe("36");
  });

  it("rejects unknown keys and distinguishes null from absence", () => {
    const schema = s.object({ required: s.string(), nullable: s.string().nullable().optional() });
    expect(schema.parse({ required: "x", nullable: null })).toEqual({ required: "x", nullable: null });
    expect(() => schema.parse({ required: "x", extra: true })).toThrow(SchemaError);
    expect(() => schema.parse({ required: "x", nullable: undefined })).not.toThrow();
    expect(() => schema.parse({ required: "x", nullable: 1 })).toThrow(SchemaError);
  });

  it("enforces string, number and array bounds", () => {
    expect(s.string().min(2).max(4).parse("abc")).toBe("abc");
    expect(() => s.string().min(2).parse("a")).toThrow(SchemaError);
    expect(() => s.string().max(2).parse("abc")).toThrow(SchemaError);
    expect(s.number().int().min(0).max(2).parse(2)).toBe(2);
    expect(() => s.number().int().parse(1.5)).toThrow(SchemaError);
    expect(() => s.number().parse(Number.NaN)).toThrow(SchemaError);
    expect(s.array(s.number()).min(1).max(2).parse([1])).toEqual([1]);
    expect(() => s.array(s.number()).max(1).parse([1, 2])).toThrow(SchemaError);
  });

  it("supports literal, enum, union, record and refinement", () => {
    expect(s.literal("x").parse("x")).toBe("x");
    expect(() => s.literal("x").parse("y")).toThrow(SchemaError);
    expect(s.enum("a", "b").parse("b")).toBe("b");
    expect(s.union(s.string(), s.number()).parse(1)).toBe(1);
    expect(s.record(s.number()).parse({ a: 1 })).toEqual({ a: 1 });
    const refined = s.object({ from: s.number(), to: s.number() }).refine((value) => value.to >= value.from, "invalid range");
    expect(refined.parse({ from: 1, to: 2 })).toEqual({ from: 1, to: 2 });
    expect(() => refined.parse({ from: 2, to: 1 })).toThrow("invalid range");
  });

  it("exports JSON Schema with strict objects and required optionality", () => {
    const schema = s.object({
      name: s.string().min(1),
      age: s.number().int().optional(),
      tag: s.enum("a", "b").nullable(),
      values: s.array(s.boolean()).min(1),
    });
    expect(schema.toJsonSchema()).toEqual({
      type: "object",
      properties: {
        name: { type: "string", minLength: 1 },
        age: { type: "integer" },
        tag: { anyOf: [{ enum: ["a", "b"] }, { type: "null" }] },
        values: { type: "array", items: { type: "boolean" }, minItems: 1 },
      },
      required: ["name", "tag", "values"],
      additionalProperties: false,
    });
  });

  it("accepts only JSON values in json()", () => {
    expect(s.json().parse({ a: [1, true, null, "x"] })).toEqual({ a: [1, true, null, "x"] });
    expect(() => s.json().parse(undefined)).toThrow(SchemaError);
    expect(() => s.json().parse(Number.POSITIVE_INFINITY)).toThrow(SchemaError);
    expect(() => s.json().parse(() => undefined)).toThrow(SchemaError);
  });

  it("reports the failing path", () => {
    const schema = s.object({ user: s.object({ age: s.number().int() }) });
    try {
      schema.parse({ user: { age: "old" } });
      expect.unreachable("parse should fail");
    } catch (error) {
      expect(error).toBeInstanceOf(SchemaError);
      expect((error as SchemaError).path).toEqual(["user", "age"]);
    }
  });
});
