import { type ChannelElicitationField, type ChannelElicitationOption, type ChannelElicitationValue } from "./elicitation-types.js";
export const ELICITATION_SCHEMA_LIMITS = {
  maxFields: 20,
  maxFieldKeyLength: 128,
  maxFieldTitleLength: 256,
  maxFieldDescriptionLength: 1000,
  maxOptionsPerField: 100,
  maxOptionLabelLength: 256,
  maxOptionValueLength: 256,
  maxDefaultValueLength: 256,
  maxFormatLength: 64,
  maxUint32: 0xffffffff,
  maxRequiredNames: 20,
  maxDiagnosticKeyChars: 64,
  maxNormalizedFormChars: 256_000,
  maxAcceptedAnswerChars: 65_536,
  maxMessageLength: 8000,
  maxPatternLength: 512,
} as const;
export interface NormalizedElicitationForm {
  message: string;
  schemaTitle?: string;
  schemaDescription?: string;
  fields: ChannelElicitationField[];
}
export type ElicitationNormalizationResult = { ok: true; form: NormalizedElicitationForm } | { ok: false; reason: string };
export type ElicitationSchemaFailureCategory = "malformed_request" | "unsupported_mode" | "malformed_schema" | "resource_exceeded";
function fail(category: ElicitationSchemaFailureCategory, detail: string): ElicitationNormalizationResult {
  return { ok: false, reason: `${category}: ${detail}` };
}
type Plain = Record<string, unknown>;
function asPlain(value: unknown): Plain | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Plain) : undefined;
}
function boundedKeyLabel(key: string): string {
  const max = ELICITATION_SCHEMA_LIMITS.maxDiagnosticKeyChars;
  return key.length <= max ? key : `${key.slice(0, max)}...(${key.length} chars)`;
}
function readString(holder: Plain, key: string): string | undefined {
  const value = holder[key];
  return typeof value === "string" ? value : undefined;
}
function readOptionalBoundedString(holder: Plain, key: string, max: number): { ok: true; value?: string } | { ok: false } {
  const value = holder[key];
  if (value === undefined || value === null) return { ok: true };
  if (typeof value !== "string" || value.length > max) return { ok: false };
  return { ok: true, value };
}
function readSalvagedMetadataString(holder: Plain, key: string, max: number): { ok: true; value?: string } | { ok: false } {
  const value = holder[key];
  if (value === undefined || value === null) return { ok: true };
  if (typeof value !== "string") return { ok: true };
  if (value.length > max) return { ok: false };
  return { ok: true, value };
}
function readRequiredBoundedString(holder: Plain, key: string, max: number): { ok: true; value: string } | { ok: false } {
  const value = holder[key];
  if (typeof value !== "string" || value.length > max) return { ok: false };
  return { ok: true, value };
}
function readOptionalStringArray(
  holder: Plain,
  key: string,
  max: number,
  maxItemLength = ELICITATION_SCHEMA_LIMITS.maxOptionValueLength,
): { ok: true; value?: string[] } | { ok: false } {
  const value = holder[key];
  if (value === undefined || value === null) return { ok: true };
  if (!Array.isArray(value) || value.length > max) return { ok: false };
  for (const item of value) {
    if (typeof item !== "string" || item.length > maxItemLength) return { ok: false };
  }
  return { ok: true, value: value as string[] };
}
function readSalvagedStringArray(holder: Plain, key: string, max: number): { ok: true; value?: string[] } | { ok: false } {
  const value = holder[key];
  if (value === undefined || value === null) return { ok: true };
  if (!Array.isArray(value)) return { ok: true };
  if (value.length > max) return { ok: false };
  const kept: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    if (item.length > ELICITATION_SCHEMA_LIMITS.maxOptionValueLength) return { ok: false };
    kept.push(item);
  }
  return { ok: true, value: kept };
}
function readOptionalPositiveInteger(holder: Plain, key: string, max?: number): { ok: true; value?: number } | { ok: false } {
  const value = holder[key];
  if (value === undefined || value === null) return { ok: true };
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) return { ok: false };
  if (max !== undefined && value > max) return { ok: false };
  return { ok: true, value };
}
function readOptionalBoolean(holder: Plain, key: string): { ok: true; value?: boolean } | { ok: false } {
  const value = holder[key];
  if (value === undefined || value === null) return { ok: true };
  if (typeof value !== "boolean") return { ok: false };
  return { ok: true, value };
}
function normalizeField(key: string, property: Plain): { ok: true; field: ChannelElicitationField } | { ok: false; detail: string } {
  if (key.length > ELICITATION_SCHEMA_LIMITS.maxFieldKeyLength) {
    return { ok: false, detail: `field key too long: ${key.length}` };
  }
  const title = readSalvagedMetadataString(property, "title", ELICITATION_SCHEMA_LIMITS.maxFieldTitleLength);
  if (!title.ok) return { ok: false, detail: `field "${boundedKeyLabel(key)}" has an invalid title` };
  const description = readSalvagedMetadataString(property, "description", ELICITATION_SCHEMA_LIMITS.maxFieldDescriptionLength);
  if (!description.ok) return { ok: false, detail: `field "${boundedKeyLabel(key)}" has an invalid description` };
  const fieldTitle = title.value ?? key;
  const common = {
    key,
    title: fieldTitle,
    ...(description.value !== undefined ? { description: description.value } : {}),
  };
  const rawType = property.type;
  if (typeof rawType !== "string") {
    return { ok: false, detail: `field "${boundedKeyLabel(key)}" has no type` };
  }
  switch (rawType) {
    case "string": {
      const minLength = readOptionalPositiveInteger(property, "minLength", ELICITATION_SCHEMA_LIMITS.maxUint32);
      if (!minLength.ok) return { ok: false, detail: `field "${boundedKeyLabel(key)}" has an invalid minLength` };
      const maxLength = readOptionalPositiveInteger(property, "maxLength", ELICITATION_SCHEMA_LIMITS.maxUint32);
      if (!maxLength.ok) return { ok: false, detail: `field "${boundedKeyLabel(key)}" has an invalid maxLength` };
      if (minLength.value !== undefined && maxLength.value !== undefined && minLength.value > maxLength.value) {
        return { ok: false, detail: `field "${boundedKeyLabel(key)}" has minLength > maxLength` };
      }
      const pattern = readOptionalBoundedString(property, "pattern", ELICITATION_SCHEMA_LIMITS.maxPatternLength);
      if (!pattern.ok) return { ok: false, detail: `field "${boundedKeyLabel(key)}" has an invalid pattern` };
      const formatClaim = property.format;
      if (formatClaim !== undefined && formatClaim !== null && typeof formatClaim !== "string") {
        return { ok: false, detail: `field "${boundedKeyLabel(key)}" format is not a string` };
      }
      const format: string | undefined = typeof formatClaim === "string" && formatClaim.length <= ELICITATION_SCHEMA_LIMITS.maxFormatLength ? formatClaim : undefined;
      if (formatClaim !== undefined && formatClaim !== null && format === undefined) {
        return { ok: false, detail: `field "${boundedKeyLabel(key)}" format exceeds ${ELICITATION_SCHEMA_LIMITS.maxFormatLength} chars` };
      }
      const defaultRaw = property.default;
      const defaultUsable =
        typeof defaultRaw === "string" &&
        codePointLength(defaultRaw) <= ELICITATION_SCHEMA_LIMITS.maxDefaultValueLength &&
        !(minLength.value !== undefined && codePointLength(defaultRaw) < minLength.value) &&
        !(maxLength.value !== undefined && codePointLength(defaultRaw) > maxLength.value) &&
        formatMatches(format, defaultRaw);
      const defaultValue = defaultUsable ? defaultRaw : undefined;
      const enumValues = readOptionalStringArray(property, "enum", ELICITATION_SCHEMA_LIMITS.maxOptionsPerField);
      if (!enumValues.ok) return { ok: false, detail: `field "${boundedKeyLabel(key)}" has an invalid enum` };
      if (enumValues.value !== undefined && Array.isArray(property.oneOf)) {
        return { ok: false, detail: `field "${boundedKeyLabel(key)}" mixes enum and oneOf` };
      }
      const titled = readTitledOptions(property.oneOf);
      if (!titled.ok) return { ok: false, detail: titled.detail ?? `field "${boundedKeyLabel(key)}" has an invalid oneOf` };
      const options = titled.options ?? enumValues.value?.map((value) => ({ value, label: value }));
      if (options && options.length > ELICITATION_SCHEMA_LIMITS.maxOptionsPerField) {
        return { ok: false, detail: `field "${boundedKeyLabel(key)}" exceeds ${ELICITATION_SCHEMA_LIMITS.maxOptionsPerField} options` };
      }
      if (options) {
        if (hasDuplicateOptions(options)) {
          return { ok: false, detail: `field "${boundedKeyLabel(key)}" has ambiguous option values` };
        }
        const safeDefault =
          typeof defaultValue === "string" &&
          defaultValue.length <= ELICITATION_SCHEMA_LIMITS.maxDefaultValueLength &&
          options.some((option) => option.value === defaultValue)
            ? defaultValue
            : undefined;
        return {
          ok: true,
          field: {
            ...common,
            kind: "single-select",
            required: false,
            options,
            ...(safeDefault !== undefined ? { defaultValue: safeDefault } : {}),
            ...(minLength.value !== undefined ? { minLength: minLength.value } : {}),
            ...(maxLength.value !== undefined ? { maxLength: maxLength.value } : {}),
            ...(format !== undefined ? { format } : {}),
            ...(pattern.value !== undefined ? { pattern: pattern.value } : {}),
          },
        };
      }
      return {
        ok: true,
        field: {
          ...common,
          kind: "text",
          required: false,
          ...(minLength.value !== undefined ? { minLength: minLength.value } : {}),
          ...(maxLength.value !== undefined ? { maxLength: maxLength.value } : {}),
          ...(pattern.value !== undefined ? { pattern: pattern.value } : {}),
          ...(format !== undefined ? { format } : {}),
          ...(typeof defaultValue === "string" ? { defaultValue } : {}),
        },
      };
    }
    case "number":
    case "integer": {
      const isInteger = rawType === "integer";
      const minimum = readOptionalNumber(property, "minimum");
      if (!minimum.ok) return { ok: false, detail: `field "${boundedKeyLabel(key)}" has an invalid minimum` };
      const maximum = readOptionalNumber(property, "maximum");
      if (!maximum.ok) return { ok: false, detail: `field "${boundedKeyLabel(key)}" has an invalid maximum` };
      if (minimum.value !== undefined && maximum.value !== undefined && minimum.value > maximum.value) {
        return { ok: false, detail: `field "${boundedKeyLabel(key)}" has minimum > maximum` };
      }
      const defaultRaw = property.default;
      const defaultValue =
        typeof defaultRaw === "number" &&
        Number.isFinite(defaultRaw) &&
        (!isInteger || Number.isInteger(defaultRaw)) &&
        !((minimum.value !== undefined && defaultRaw < minimum.value) || (maximum.value !== undefined && defaultRaw > maximum.value))
          ? defaultRaw
          : undefined;
      return {
        ok: true,
        field: {
          ...common,
          kind: "number",
          required: false,
          integer: isInteger,
          ...(minimum.value !== undefined ? { minimum: minimum.value } : {}),
          ...(maximum.value !== undefined ? { maximum: maximum.value } : {}),
          ...(defaultValue !== undefined ? { defaultValue } : {}),
        },
      };
    }
    case "boolean": {
      const defaultValue = readOptionalBoolean(property, "default");
      return {
        ok: true,
        field: {
          ...common,
          kind: "boolean",
          required: false,
          ...(defaultValue.ok && defaultValue.value !== undefined ? { defaultValue: defaultValue.value } : {}),
        },
      };
    }
    case "array": {
      const minItems = readOptionalPositiveInteger(property, "minItems");
      if (!minItems.ok) return { ok: false, detail: `field "${boundedKeyLabel(key)}" has an invalid minItems` };
      const maxItems = readOptionalPositiveInteger(property, "maxItems");
      if (!maxItems.ok) return { ok: false, detail: `field "${boundedKeyLabel(key)}" has an invalid maxItems` };
      if (minItems.value !== undefined && maxItems.value !== undefined && minItems.value > maxItems.value) {
        return { ok: false, detail: `field "${boundedKeyLabel(key)}" has minItems > maxItems` };
      }
      const items = asPlain(property.items);
      if (!items) return { ok: false, detail: `field "${boundedKeyLabel(key)}" has no items schema` };
      const rawItemType = items.type;
      const itemTypePresent = rawItemType !== undefined && rawItemType !== null;
      const hasEnum = items.enum !== undefined && items.enum !== null;
      const hasAnyOf = items.anyOf !== undefined && items.anyOf !== null;
      if (itemTypePresent) {
        if (rawItemType !== "string") {
          return { ok: false, detail: `field "${boundedKeyLabel(key)}" has unsupported multi-select item type "${boundedKeyLabel(String(rawItemType))}"` };
        }
        if (!hasEnum) {
          return { ok: false, detail: `field "${boundedKeyLabel(key)}" string items have no enum` };
        }
        if (hasAnyOf) {
          return { ok: false, detail: `field "${boundedKeyLabel(key)}" items mix enum and anyOf` };
        }
      } else {
        if (!hasAnyOf) {
          return { ok: false, detail: `field "${boundedKeyLabel(key)}" items have neither enum nor anyOf` };
        }
        if (hasEnum) {
          return { ok: false, detail: `field "${boundedKeyLabel(key)}" items mix enum and anyOf` };
        }
      }
      const enumItems = readOptionalStringArray(items, "enum", ELICITATION_SCHEMA_LIMITS.maxOptionsPerField);
      if (!enumItems.ok) return { ok: false, detail: `field "${boundedKeyLabel(key)}" has invalid item enum` };
      const titled = readTitledOptions(items.anyOf);
      if (!titled.ok) return { ok: false, detail: titled.detail ?? `field "${boundedKeyLabel(key)}" has invalid item anyOf` };
      const options = titled.options ?? enumItems.value?.map((value) => ({ value, label: value }));
      if (!options || options.length === 0) {
        return { ok: false, detail: `field "${boundedKeyLabel(key)}" multi-select has no options` };
      }
      if (options.length > ELICITATION_SCHEMA_LIMITS.maxOptionsPerField) {
        return { ok: false, detail: `field "${boundedKeyLabel(key)}" exceeds ${ELICITATION_SCHEMA_LIMITS.maxOptionsPerField} options` };
      }
      if (hasDuplicateOptions(options)) {
        return { ok: false, detail: `field "${boundedKeyLabel(key)}" has ambiguous option values` };
      }
      const defaultRaw = readSalvagedStringArray(property, "default", ELICITATION_SCHEMA_LIMITS.maxOptionsPerField);
      const filtered =
        defaultRaw.ok && defaultRaw.value !== undefined
          ? defaultRaw.value.filter((value, index, all) => all.indexOf(value) === index && options.some((option) => option.value === value))
          : undefined;
      const withinItems =
        filtered !== undefined &&
        !(minItems.value !== undefined && filtered.length < minItems.value) &&
        !(maxItems.value !== undefined && filtered.length > maxItems.value);
      const defaultValues = withinItems ? filtered : undefined;
      return {
        ok: true,
        field: {
          ...common,
          kind: "multi-select",
          required: false,
          options,
          ...(minItems.value !== undefined ? { minItems: minItems.value } : {}),
          ...(maxItems.value !== undefined ? { maxItems: maxItems.value } : {}),
          ...(defaultValues !== undefined && defaultValues.length > 0 ? { defaultValue: defaultValues } : {}),
        },
      };
    }
    default:
      return { ok: false, detail: `field "${boundedKeyLabel(key)}" has unsupported type "${boundedKeyLabel(rawType)}"` };
  }
}
function hasDuplicateValues(values: readonly string[]): boolean {
  return new Set(values).size !== values.length;
}
function hasDuplicateOptions(options: readonly ChannelElicitationOption[]): boolean {
  const seen = new Set<string>();
  for (const option of options) {
    if (seen.has(option.value)) return true;
    seen.add(option.value);
  }
  return false;
}
function readTitledOptions(value: unknown): { ok: true; options?: ChannelElicitationOption[] } | { ok: false; detail: string } {
  if (value === undefined || value === null) return { ok: true };
  if (!Array.isArray(value)) return { ok: false, detail: "titled options must be an array" };
  if (value.length > ELICITATION_SCHEMA_LIMITS.maxOptionsPerField) {
    return { ok: false, detail: `titled options exceed ${ELICITATION_SCHEMA_LIMITS.maxOptionsPerField}` };
  }
  const options = value.map((entry) => {
    const option = asPlain(entry);
    if (!option) return undefined;
    const optionValue = readString(option, "const");
    if (optionValue === undefined || optionValue.length > ELICITATION_SCHEMA_LIMITS.maxOptionValueLength) return undefined;
    const label = readRequiredBoundedString(option, "title", ELICITATION_SCHEMA_LIMITS.maxOptionLabelLength);
    const description = readSalvagedMetadataString(option, "description", ELICITATION_SCHEMA_LIMITS.maxFieldDescriptionLength);
    if (!label.ok || !description.ok) return undefined;
    return {
      value: optionValue,
      label: label.value,
      ...(description.value !== undefined ? { description: description.value } : {}),
    } satisfies ChannelElicitationOption;
  });
  if (options.some((option) => option === undefined)) {
    return { ok: false, detail: "malformed titled option" };
  }
  return { ok: true, options: options as ChannelElicitationOption[] };
}
function readOptionalNumber(holder: Plain, key: string): { ok: true; value?: number } | { ok: false } {
  const value = holder[key];
  if (value === undefined || value === null) return { ok: true };
  if (typeof value !== "number" || !Number.isFinite(value)) return { ok: false };
  return { ok: true, value };
}
export function normalizeAcpElicitationForm(request: unknown): ElicitationNormalizationResult {
  const record = asPlain(request);
  if (!record) return fail("malformed_request", "request is not an object");
  const mode = record.mode;
  if (mode !== "form") {
    return fail("unsupported_mode", `mode "${typeof mode === "string" ? boundedKeyLabel(mode) : "unknown"}" is not form`);
  }
  const message = record.message;
  if (typeof message !== "string") return fail("malformed_request", "message is not a string");
  if (message.length > ELICITATION_SCHEMA_LIMITS.maxMessageLength) {
    return fail("resource_exceeded", `message exceeds ${ELICITATION_SCHEMA_LIMITS.maxMessageLength} chars`);
  }
  const schema = asPlain(record.requestedSchema);
  if (!schema) return fail("malformed_schema", "requestedSchema is not an object");
  const schemaType = schema.type;
  if (schemaType !== undefined && schemaType !== null && schemaType !== "object") {
    void schemaType;
  }
  const schemaTitle = readSalvagedMetadataString(schema, "title", ELICITATION_SCHEMA_LIMITS.maxFieldTitleLength);
  if (!schemaTitle.ok) return fail("malformed_schema", "requestedSchema.title is invalid");
  const schemaDescription = readSalvagedMetadataString(schema, "description", ELICITATION_SCHEMA_LIMITS.maxFieldDescriptionLength);
  if (!schemaDescription.ok) return fail("malformed_schema", "requestedSchema.description is invalid");
  const schemaMeta = {
    ...(schemaTitle.value !== undefined ? { schemaTitle: schemaTitle.value } : {}),
    ...(schemaDescription.value !== undefined ? { schemaDescription: schemaDescription.value } : {}),
  };
  const properties = schema.properties;
  if (properties === null) {
    return fail("malformed_schema", "requestedSchema.properties must not be null");
  }
  const propertiesRecord = properties === undefined ? {} : asPlain(properties);
  if (!propertiesRecord) return fail("malformed_schema", "requestedSchema.properties is not an object");
  const propertyKeys: string[] = [];
  for (const key in propertiesRecord) {
    if (!Object.hasOwn(propertiesRecord, key)) continue;
    propertyKeys.push(key);
    if (propertyKeys.length > ELICITATION_SCHEMA_LIMITS.maxFields) {
      return fail("resource_exceeded", `form exceeds ${ELICITATION_SCHEMA_LIMITS.maxFields} fields`);
    }
  }
  const entries: Array<[string, unknown]> = propertyKeys.map((key) => [key, propertiesRecord[key]]);
  const required = schema.required;
  let requiredNames: string[] = [];
  if (required !== undefined && required !== null) {
    if (!Array.isArray(required)) {
      return fail("malformed_schema", "requestedSchema.required is not a string array");
    }
    if (required.length > ELICITATION_SCHEMA_LIMITS.maxRequiredNames) {
      return fail("resource_exceeded", `required exceeds ${ELICITATION_SCHEMA_LIMITS.maxRequiredNames} names`);
    }
    if (!required.every((name) => typeof name === "string")) {
      return fail("malformed_schema", "requestedSchema.required is not a string array");
    }
    if (hasDuplicateValues(required)) {
      return fail("malformed_schema", "requestedSchema.required repeats a name");
    }
    for (const name of required) {
      if (name.length > ELICITATION_SCHEMA_LIMITS.maxFieldKeyLength) {
        return fail("resource_exceeded", "required name exceeds the field key bound");
      }
      if (!Object.hasOwn(propertiesRecord, name)) {
        return fail("malformed_schema", `required "${boundedKeyLabel(name)}" is not a form field`);
      }
    }
    requiredNames = required;
  }
  const requiredSet = new Set(requiredNames);
  const fields: ChannelElicitationField[] = [];
  for (const [key, rawProperty] of entries) {
    const property = asPlain(rawProperty);
    if (!property) return fail("malformed_schema", `field "${boundedKeyLabel(key)}" is not an object`);
    if (property.type === "object") {
      return fail("malformed_schema", `field "${boundedKeyLabel(key)}" is a nested object`);
    }
    if (property.properties !== undefined || property.requestedSchema !== undefined) {
      return fail("malformed_schema", `field "${boundedKeyLabel(key)}" declares nested schema members`);
    }
    const normalized = normalizeField(key, property);
    if (!normalized.ok) return fail("malformed_schema", normalized.detail);
    const requiredField = requiredSet.has(key);
    fields.push({ ...normalized.field, required: requiredField } as ChannelElicitationField);
  }
  const metaChars = (schemaTitle.value?.length ?? 0) + (schemaDescription.value?.length ?? 0);
  const totalChars = message.length + metaChars + fields.reduce((sum, field) => sum + measureFieldChars(field), 0);
  if (totalChars > ELICITATION_SCHEMA_LIMITS.maxNormalizedFormChars) {
    return fail("resource_exceeded", `normalized form exceeds ${ELICITATION_SCHEMA_LIMITS.maxNormalizedFormChars} chars`);
  }
  return { ok: true, form: { message, ...schemaMeta, fields } };
}
function measureFieldChars(field: ChannelElicitationField): number {
  let chars = field.key.length + field.title.length + (field.description?.length ?? 0);
  if (field.kind === "text" || field.kind === "single-select") {
    chars += field.format?.length ?? 0;
  }
  if (field.kind === "text") {
    chars += (field.defaultValue?.length ?? 0) + (field.pattern?.length ?? 0);
  } else if (field.kind === "single-select" || field.kind === "multi-select") {
    for (const option of field.options) {
      chars += option.value.length + option.label.length + (option.description?.length ?? 0);
    }
    if (field.kind === "single-select") {
      chars += (field.defaultValue?.length ?? 0) + (field.pattern?.length ?? 0);
    } else {
      for (const value of field.defaultValue ?? []) chars += value.length;
    }
  } else if (field.kind === "boolean") {
    chars += 1;
  }
  return chars;
}
export type ElicitationAnswerValidationResult = { ok: true; content: Record<string, ChannelElicitationValue> } | { ok: false; reason: string };
function codePointLength(value: string): number {
  let count = 0;
  for (const _char of value) count += 1;
  return count;
}
import Ajv from "ajv";
import addFormats from "ajv-formats";
const formatValidator = ((): {
  email: (value: string) => boolean;
  uri: (value: string) => boolean;
} => {
  const ajv = new Ajv({ allErrors: false, strict: false });
  addFormats(ajv);
  const email = ajv.compile({ type: "string", format: "email" });
  const uri = ajv.compile({ type: "string", format: "uri" });
  return {
    email: (value: string) => email(value) === true,
    uri: (value: string) => uri(value) === true,
  };
})();
function toUtcLeapInstant(year: string, month: string, day: string, hours: number, minutes: number, offsetMinutes: number): string | undefined {
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  if (m < 1 || m > 12) return undefined;
  if (d < 1 || d > daysInMonth(y, m)) return undefined;
  const utcMinuteOfDay = hours * 60 + minutes - offsetMinutes;
  const normalized = ((utcMinuteOfDay % (24 * 60)) + 24 * 60) % (24 * 60);
  if (normalized !== 23 * 60 + 59) return undefined;
  const dayShift = Math.floor(utcMinuteOfDay / (24 * 60));
  if (y < 1972) return undefined;
  const ordinal = daysFromCivil(y, m, d);
  const shifted = civilFromDays(ordinal + dayShift);
  return `${String(shifted[0]).padStart(4, "0")}-${String(shifted[1]).padStart(2, "0")}-${String(shifted[2]).padStart(2, "0")}`;
}
function daysFromCivil(y: number, m: number, d: number): number {
  const yy = m <= 2 ? y - 1 : y;
  const era = Math.floor(yy / 400);
  const yoe = yy - era * 400; // [0, 399]
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1; // [0, 365]
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy; // [0, 146096]
  return era * 146097 + doe - 719468;
}
function civilFromDays(z: number): [number, number, number] {
  const shifted = z + 719468;
  const era = Math.floor(shifted / 146097);
  const doe = shifted - era * 146097; // [0, 146096]
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365); // [0, 399]
  const yy = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100)); // [0, 365]
  const mp = Math.floor((5 * doy + 2) / 153); // [0, 11]
  const dd = doy - Math.floor((153 * mp + 2) / 5) + 1; // [1, 31]
  const mm = mp + (mp < 10 ? 3 : -9); // [1, 12]
  const year = yy + (mm <= 2 ? 1 : 0);
  return [year, mm, dd];
}
export function satisfiesElicitationFormat(format: string | undefined, value: string): boolean {
  switch (format) {
    case "email":
      return isEmail(value);
    case "uri":
      return isUri(value);
    case "date":
      return isDate(value);
    case "date-time":
      return isDateTime(value);
    default:
      return true;
  }
}
function isEmail(value: string): boolean {
  return formatValidator.email(value);
}
function isUri(value: string): boolean {
  return formatValidator.uri(value);
}
function formatMatches(format: string | undefined, value: string): boolean {
  switch (format) {
    case "email":
      return isEmail(value);
    case "uri":
      return isUri(value);
    case "date":
      return isDate(value);
    case "date-time":
      return isDateTime(value);
    default:
      return true;
  }
}
const RFC3339_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(\.\d+)?([Zz]|[+-]\d{2}:\d{2})$/;
const LEAP_SECOND_DATES: ReadonlySet<string> = new Set([
  "1972-06-30",
  "1972-12-31",
  "1973-12-31",
  "1974-12-31",
  "1975-12-31",
  "1976-12-31",
  "1977-12-31",
  "1978-12-31",
  "1979-12-31",
  "1981-06-30",
  "1982-06-30",
  "1983-06-30",
  "1985-06-30",
  "1987-12-31",
  "1989-12-31",
  "1990-12-31",
  "1992-06-30",
  "1993-06-30",
  "1994-06-30",
  "1995-12-31",
  "1997-06-30",
  "1998-12-31",
  "2005-12-31",
  "2008-12-31",
  "2012-06-30",
  "2015-06-30",
  "2016-12-31",
]);
const CALENDAR_DAYS: readonly number[] = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}
function daysInMonth(year: number, month: number): number {
  if (month === 2 && isLeapYear(year)) return 29;
  return CALENDAR_DAYS[month - 1] ?? 0;
}
function isDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12) return false;
  return day >= 1 && day <= daysInMonth(year, month);
}
function isDateTime(value: string): boolean {
  const match = RFC3339_DATE_TIME.exec(value);
  if (!match) return false;
  const [, year, month, day, hoursRaw, minutesRaw, secondsRaw, , offset] = match;
  if (
    year === undefined ||
    month === undefined ||
    day === undefined ||
    hoursRaw === undefined ||
    minutesRaw === undefined ||
    secondsRaw === undefined ||
    offset === undefined
  ) {
    return false;
  }
  if (!isDate(`${year}-${month}-${day}`)) return false;
  const hours = Number(hoursRaw);
  const minutes = Number(minutesRaw);
  const seconds = Number(secondsRaw);
  if (hours > 23 || minutes > 59) return false;
  let offsetMinutes = 0;
  if (offset !== "Z" && offset !== "z") {
    const parsed = /^([+-])(\d{2}):(\d{2})$/.exec(offset);
    if (!parsed) return false;
    const offsetHours = Number(parsed[2]);
    const offsetMins = Number(parsed[3]);
    if (offsetHours > 23 || offsetMins > 59) return false;
    offsetMinutes = (parsed[1] === "-" ? -1 : 1) * (offsetHours * 60 + offsetMins);
  }
  if (seconds === 60) {
    const utcInstant = toUtcLeapInstant(year, month, day, hours, minutes, offsetMinutes);
    if (utcInstant === undefined) return false;
    return LEAP_SECOND_DATES.has(utcInstant);
  } else if (seconds > 60) {
    return false;
  }
  return true;
}
export function validateElicitationAnswer(
  fields: readonly ChannelElicitationField[],
  content: Record<string, ChannelElicitationValue> | null | undefined,
): ElicitationAnswerValidationResult {
  const source = content ?? {};
  if (typeof source !== "object" || Array.isArray(source)) {
    return { ok: false, reason: "answer is not an object" };
  }
  const byKey = new Map(fields.map((field) => [field.key, field]));
  const maxAnswerKeys = fields.length;
  const answerKeys: string[] = [];
  for (const key in source) {
    if (!Object.hasOwn(source, key)) continue;
    answerKeys.push(key);
    if (answerKeys.length > maxAnswerKeys) {
      return { ok: false, reason: "unexpected answer key beyond the form field count" };
    }
  }
  for (const [index, key] of answerKeys.entries()) {
    if (!byKey.has(key)) {
      return { ok: false, reason: `unexpected answer key at index ${index}` };
    }
  }
  const out: Record<string, ChannelElicitationValue> = Object.create(null);
  let totalChars = 0;
  for (const field of fields) {
    const present = Object.hasOwn(source, field.key);
    if (!present) {
      if (field.required) return { ok: false, reason: `missing required field "${field.key}"` };
      continue;
    }
    const rawValue = Object.getOwnPropertyDescriptor(source, field.key)!.value;
    let value: unknown = rawValue;
    if (Array.isArray(rawValue)) {
      const length = rawValue.length;
      if (typeof length !== "number" || !Number.isSafeInteger(length) || length < 0) {
        return { ok: false, reason: "accepted answer exceeds the core size limit" };
      }
      if (length > ELICITATION_SCHEMA_LIMITS.maxOptionsPerField) {
        return { ok: false, reason: "accepted answer exceeds the core size limit" };
      }
      if (field.kind === "multi-select" && length > field.options.length) {
        return { ok: false, reason: "accepted answer exceeds the core size limit" };
      }
      const snapshot: unknown[] = new Array(length);
      let snapshotChars = 0;
      for (let index = 0; index < length; index += 1) {
        const item = rawValue[index];
        snapshot[index] = item;
        snapshotChars += typeof item === "string" ? item.length : 1;
        if (snapshotChars > ELICITATION_SCHEMA_LIMITS.maxAcceptedAnswerChars) {
          return { ok: false, reason: "accepted answer exceeds the core size limit" };
        }
      }
      value = snapshot;
    }
    totalChars += field.key.length + rawAnswerChars(field, value);
    if (totalChars > ELICITATION_SCHEMA_LIMITS.maxAcceptedAnswerChars) {
      return { ok: false, reason: "accepted answer exceeds the core size limit" };
    }
    const validated = validateFieldValue(field, value);
    if (!validated.ok) return { ok: false, reason: validated.reason };
    Object.defineProperty(out, field.key, {
      value: Array.isArray(validated.value) ? [...validated.value] : validated.value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return { ok: true, content: out };
}
function rawAnswerChars(field: ChannelElicitationField, value: unknown): number {
  if (typeof value === "string") return value.length;
  if (typeof value === "number" || typeof value === "boolean") return 1;
  if (!Array.isArray(value)) return 0;
  let chars = 0;
  for (const item of value) {
    if (typeof item === "string") chars += item.length;
    else chars += 1;
    if (chars > ELICITATION_SCHEMA_LIMITS.maxAcceptedAnswerChars) break;
  }
  return chars;
}
type FieldValueResult = { ok: true; value: ChannelElicitationValue } | { ok: false; reason: string };
function validateFieldValue(field: ChannelElicitationField, value: unknown): FieldValueResult {
  switch (field.kind) {
    case "text": {
      if (typeof value !== "string") return { ok: false, reason: `field "${field.key}" must be a string` };
      if (field.minLength !== undefined && codePointLength(value) < field.minLength) {
        return { ok: false, reason: `field "${field.key}" is shorter than ${field.minLength}` };
      }
      if (field.maxLength !== undefined && codePointLength(value) > field.maxLength) {
        return { ok: false, reason: `field "${field.key}" exceeds ${field.maxLength} chars` };
      }
      if (field.format === "email" && !isEmail(value)) {
        return { ok: false, reason: `field "${field.key}" is not an email` };
      }
      if (field.format === "uri" && !isUri(value)) {
        return { ok: false, reason: `field "${field.key}" is not a uri` };
      }
      if (field.format === "date" && !isDate(value)) {
        return { ok: false, reason: `field "${field.key}" is not a date` };
      }
      if (field.format === "date-time" && !isDateTime(value)) {
        return { ok: false, reason: `field "${field.key}" is not a date-time` };
      }
      return { ok: true, value };
    }
    case "single-select": {
      if (typeof value !== "string") return { ok: false, reason: `field "${field.key}" must be a string` };
      if (!field.options.some((option) => option.value === value)) {
        return { ok: false, reason: `field "${field.key}" value is not an offered option` };
      }
      if (field.minLength !== undefined && codePointLength(value) < field.minLength) {
        return { ok: false, reason: `field "${field.key}" is shorter than ${field.minLength}` };
      }
      if (field.maxLength !== undefined && codePointLength(value) > field.maxLength) {
        return { ok: false, reason: `field "${field.key}" exceeds ${field.maxLength} chars` };
      }
      if (field.format === "email" && !isEmail(value)) {
        return { ok: false, reason: `field "${field.key}" is not an email` };
      }
      if (field.format === "uri" && !isUri(value)) {
        return { ok: false, reason: `field "${field.key}" is not a uri` };
      }
      if (field.format === "date" && !isDate(value)) {
        return { ok: false, reason: `field "${field.key}" is not a date` };
      }
      if (field.format === "date-time" && !isDateTime(value)) {
        return { ok: false, reason: `field "${field.key}" is not a date-time` };
      }
      return { ok: true, value };
    }
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        return { ok: false, reason: `field "${field.key}" must be a finite number` };
      }
      if (field.integer && !Number.isInteger(value)) {
        return { ok: false, reason: `field "${field.key}" must be an integer` };
      }
      if (field.minimum !== undefined && value < field.minimum) {
        return { ok: false, reason: `field "${field.key}" is below ${field.minimum}` };
      }
      if (field.maximum !== undefined && value > field.maximum) {
        return { ok: false, reason: `field "${field.key}" exceeds ${field.maximum}` };
      }
      return { ok: true, value };
    }
    case "boolean": {
      if (typeof value !== "boolean") return { ok: false, reason: `field "${field.key}" must be a boolean` };
      return { ok: true, value };
    }
    case "multi-select": {
      if (!Array.isArray(value) || !value.every((item): item is string => typeof item === "string")) {
        return { ok: false, reason: `field "${field.key}" must be a string array` };
      }
      if (hasDuplicateValues(value)) {
        return { ok: false, reason: `field "${field.key}" repeats values` };
      }
      for (const item of value) {
        if (!field.options.some((option) => option.value === item)) {
          return { ok: false, reason: `field "${field.key}" value is not an offered option` };
        }
      }
      if (field.minItems !== undefined && value.length < field.minItems) {
        return { ok: false, reason: `field "${field.key}" selects fewer than ${field.minItems}` };
      }
      if (field.maxItems !== undefined && value.length > field.maxItems) {
        return { ok: false, reason: `field "${field.key}" selects more than ${field.maxItems}` };
      }
      return { ok: true, value };
    }
  }
}
export function summarizeElicitationSchema(fields: readonly ChannelElicitationField[]): {
  fieldCount: number;
  kinds: string[];
} {
  const kinds = new Set<string>();
  for (const field of fields) kinds.add(field.kind);
  return { fieldCount: fields.length, kinds: [...kinds].sort() };
}
