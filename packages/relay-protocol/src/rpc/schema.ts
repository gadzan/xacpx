export type JsonSchema = Record<string, unknown>;
export type Path = Array<string | number>;

export class SchemaError extends Error {
  constructor(public readonly path: Path, message: string) {
    super(`${path.join(".") || "value"}: ${message}`);
    this.name = "SchemaError";
  }
}

export interface Schema<T> {
  readonly _output?: T;
  parse(value: unknown, path?: Path): T;
  toJsonSchema(): JsonSchema;
  optional(): OptionalSchema<T>;
  nullable(): Schema<T | null>;
  refine(predicate: (value: T) => boolean, message: string): Schema<T>;
}

const OPTIONAL = Symbol("rpc.optional");
export interface OptionalSchema<T> extends Schema<T | undefined> {
  readonly [OPTIONAL]: true;
}

export interface StringSchema extends Schema<string> {
  min(value: number): StringSchema;
  max(value: number): StringSchema;
  pattern(value: RegExp): StringSchema;
}
export interface NumberSchema extends Schema<number> {
  int(): NumberSchema;
  min(value: number): NumberSchema;
  max(value: number): NumberSchema;
}
export interface ArraySchema<T> extends Schema<T[]> {
  min(value: number): ArraySchema<T>;
  max(value: number): ArraySchema<T>;
}

export type Infer<S> = S extends Schema<infer T> ? T : never;
type Shape = Record<string, Schema<any>>;
type OptionalKeys<S extends Shape> = { [K in keyof S]: S[K] extends OptionalSchema<any> ? K : never }[keyof S];
type InferObject<S extends Shape> = {
  [K in Exclude<keyof S, OptionalKeys<S>>]: Infer<S[K]>;
} & {
  [K in OptionalKeys<S>]?: Infer<S[K]>;
};

const fail = (path: Path, message: string): never => { throw new SchemaError(path, message); };
const make = <T>(json: JsonSchema | (() => JsonSchema), parse: (value: unknown, path: Path) => T): Schema<T> => {
  const api: Schema<T> = {
    parse: (value, path = []) => parse(value, path),
    toJsonSchema: () => typeof json === "function" ? json() : json,
    optional: () => optional(api),
    nullable: () => nullable(api),
    refine: (predicate, message) => refine(api, predicate, message),
  };
  return api;
};
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function string(): StringSchema {
  let min = 0;
  let max = Number.POSITIVE_INFINITY;
  let pattern: RegExp | undefined;
  const json = (): JsonSchema => ({
    type: "string",
    ...(min > 0 ? { minLength: min } : {}),
    ...(Number.isFinite(max) ? { maxLength: max } : {}),
    ...(pattern ? { pattern: pattern.source } : {}),
  });
  const api: StringSchema = {
    ...make<string>(json, (value, path) => {
      if (typeof value !== "string") return fail(path, "expected string");
      if (value.length < min || value.length > max) return fail(path, `length must be ${min}..${max}`);
      if (pattern && !pattern.test(value)) return fail(path, "string does not match pattern");
      return value;
    }),
    min(value) { min = value; return api; },
    max(value) { max = value; return api; },
    pattern(value) { pattern = value; return api; },
  };
  return api;
}

function number(): NumberSchema {
  let integer = false;
  let min = Number.NEGATIVE_INFINITY;
  let max = Number.POSITIVE_INFINITY;
  const json = (): JsonSchema => ({
    type: integer ? "integer" : "number",
    ...(Number.isFinite(min) ? { minimum: min } : {}),
    ...(Number.isFinite(max) ? { maximum: max } : {}),
  });
  const api: NumberSchema = {
    ...make<number>(json, (value, path) => {
      if (typeof value !== "number" || !Number.isFinite(value)) return fail(path, "expected finite number");
      if (integer && !Number.isInteger(value)) return fail(path, "expected integer");
      if (value < min || value > max) return fail(path, `number must be ${min}..${max}`);
      return value;
    }),
    int() { integer = true; return api; },
    min(value) { min = value; return api; },
    max(value) { max = value; return api; },
  };
  return api;
}

function literal<T extends string | number | boolean | null>(value: T): Schema<T> {
  return make({ const: value }, (input, path) => input === value ? value : fail(path, `expected ${JSON.stringify(value)}`));
}

function enumValues<const T extends readonly string[]>(...values: T): Schema<T[number]> {
  return make({ enum: [...values] }, (input, path) =>
    typeof input === "string" && (values as readonly string[]).includes(input)
      ? input as T[number]
      : fail(path, `expected one of ${values.join(", ")}`));
}

function array<T>(item: Schema<T>): ArraySchema<T> {
  let min = 0;
  let max = Number.POSITIVE_INFINITY;
  const json = (): JsonSchema => ({
    type: "array",
    items: item.toJsonSchema(),
    ...(min > 0 ? { minItems: min } : {}),
    ...(Number.isFinite(max) ? { maxItems: max } : {}),
  });
  const api: ArraySchema<T> = {
    ...make(json, (value, path) => {
      if (!Array.isArray(value)) return fail(path, "expected array");
      if (value.length < min || value.length > max) return fail(path, `length must be ${min}..${max}`);
      return value.map((entry, index) => item.parse(entry, [...path, index]));
    }),
    min(value) { min = value; return api; },
    max(value) { max = value; return api; },
  };
  return api;
}

function object<S extends Shape>(shape: S): Schema<InferObject<S>> {
  const keys = Object.keys(shape);
  const json = (): JsonSchema => ({
    type: "object",
    properties: Object.fromEntries(keys.map((key) => [key, shape[key]!.toJsonSchema()])),
    required: keys.filter((key) => !(OPTIONAL in shape[key]!)),
    additionalProperties: false,
  });
  return make(json, (value, path) => {
    if (!isObject(value)) return fail(path, "expected object");
    for (const key of Object.keys(value)) if (!(key in shape)) fail([...path, key], "unknown key");
    const output: Record<string, unknown> = {};
    for (const key of keys) {
      const schema = shape[key]!;
      if (!(key in value) || value[key] === undefined) {
        if (OPTIONAL in schema) continue;
        fail([...path, key], "required");
      }
      output[key] = schema.parse(value[key], [...path, key]);
    }
    return output as InferObject<S>;
  });
}

function record<T>(valueSchema: Schema<T>): Schema<Record<string, T>> {
  return make({ type: "object", additionalProperties: valueSchema.toJsonSchema() }, (value, path) => {
    if (!isObject(value)) return fail(path, "expected object");
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, valueSchema.parse(entry, [...path, key])]));
  });
}

function union<const S extends readonly Schema<any>[]>(...schemas: S): Schema<Infer<S[number]>> {
  return make({ anyOf: schemas.map((schema) => schema.toJsonSchema()) }, (value, path) => {
    for (const schema of schemas) {
      try { return schema.parse(value, path); } catch (error) { if (!(error instanceof SchemaError)) throw error; }
    }
    return fail(path, "does not match any union member");
  });
}

function optional<T>(schema: Schema<T>): OptionalSchema<T> {
  return {
    ...make<T | undefined>(schema.toJsonSchema(), (value, path) => value === undefined ? undefined : schema.parse(value, path)),
    [OPTIONAL]: true as const,
  };
}

function nullable<T>(schema: Schema<T>): Schema<T | null> {
  return make({ anyOf: [schema.toJsonSchema(), { type: "null" }] }, (value, path) =>
    value === null ? null : schema.parse(value, path));
}

function refine<T>(schema: Schema<T>, predicate: (value: T) => boolean, message: string): Schema<T> {
  return make(schema.toJsonSchema(), (value, path) => {
    const parsed = schema.parse(value, path);
    return predicate(parsed) ? parsed : fail(path, message);
  });
}

function json(): Schema<JsonValue> {
  return make({}, (value, path): JsonValue => {
    if (value === null || typeof value === "string" || typeof value === "boolean") return value;
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (Array.isArray(value)) return value.map((entry, index) => json().parse(entry, [...path, index]));
    if (isObject(value)) return record(json()).parse(value, path) as JsonObject;
    return fail(path, "expected JSON value");
  });
}

export type JsonValue = null | boolean | number | string | JsonValue[] | JsonObject;
export interface JsonObject { [key: string]: JsonValue }

export const s = {
  string,
  number,
  boolean: () => make<boolean>({ type: "boolean" }, (value, path) =>
    typeof value === "boolean" ? value : fail(path, "expected boolean")),
  literal,
  enum: enumValues,
  array,
  object,
  record,
  union,
  optional,
  nullable,
  refine,
  json,
};
