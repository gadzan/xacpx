export type JsonSchema = Record<string, unknown>;
export type Path = Array<string | number>;
export declare class SchemaError extends Error {
    readonly path: Path;
    constructor(path: Path, message: string);
}
export interface Schema<T> {
    readonly _output?: T;
    parse(value: unknown, path?: Path): T;
    toJsonSchema(): JsonSchema;
    optional(): OptionalSchema<T>;
    nullable(): Schema<T | null>;
    refine(predicate: (value: T) => boolean, message: string): Schema<T>;
}
declare const OPTIONAL: unique symbol;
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
type OptionalKeys<S extends Shape> = {
    [K in keyof S]: S[K] extends OptionalSchema<any> ? K : never;
}[keyof S];
type InferObject<S extends Shape> = {
    [K in Exclude<keyof S, OptionalKeys<S>>]: Infer<S[K]>;
} & {
    [K in OptionalKeys<S>]?: Infer<S[K]>;
};
declare function string(): StringSchema;
declare function number(): NumberSchema;
declare function literal<T extends string | number | boolean | null>(value: T): Schema<T>;
declare function enumValues<const T extends readonly string[]>(...values: T): Schema<T[number]>;
declare function array<T>(item: Schema<T>): ArraySchema<T>;
declare function object<S extends Shape>(shape: S): Schema<InferObject<S>>;
declare function record<T>(valueSchema: Schema<T>): Schema<Record<string, T>>;
declare function union<const S extends readonly Schema<any>[]>(...schemas: S): Schema<Infer<S[number]>>;
declare function optional<T>(schema: Schema<T>): OptionalSchema<T>;
declare function nullable<T>(schema: Schema<T>): Schema<T | null>;
declare function refine<T>(schema: Schema<T>, predicate: (value: T) => boolean, message: string): Schema<T>;
declare function json(): Schema<JsonValue>;
export type JsonValue = null | boolean | number | string | JsonValue[] | JsonObject;
export interface JsonObject {
    [key: string]: JsonValue;
}
export declare const s: {
    string: typeof string;
    number: typeof number;
    boolean: () => Schema<boolean>;
    literal: typeof literal;
    enum: typeof enumValues;
    array: typeof array;
    object: typeof object;
    record: typeof record;
    union: typeof union;
    optional: typeof optional;
    nullable: typeof nullable;
    refine: typeof refine;
    json: typeof json;
};
export {};
