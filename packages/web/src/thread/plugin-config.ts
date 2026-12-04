import type { JsonValue, PluginManifest } from "@ganglion/xacpx-relay-protocol";

export interface PluginSchemaObject {
  type?: string | string[];
  title?: string;
  description?: string;
  properties?: Record<string, PluginSchemaObject>;
  required?: string[];
  enum?: Array<string | number | boolean>;
  anyOf?: PluginSchemaObject[];
  oneOf?: PluginSchemaObject[];
  items?: PluginSchemaObject;
}

export type PluginConfigFieldType = "string" | "number" | "boolean" | "enum" | "json";

export interface PluginConfigField {
  key: string;
  label: string;
  type: PluginConfigFieldType;
  required: boolean;
  description?: string;
  options?: Array<string | number | boolean>;
}

function isSchemaObject(value: unknown): value is PluginSchemaObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Plugins declare a dedicated config RPC so the panel can build its form from
 * the same JSON Schema the RPC layer already emits. There is deliberately no
 * fallback to the first RPC: rendering an unrelated command's arguments as
 * plugin settings would silently persist the wrong shape.
 */
export function pluginConfigSchema(plugin: PluginManifest): PluginSchemaObject | null {
  const rpc = plugin.rpcs.find((candidate) =>
    /(^|\.)(config|configure|configuration|settings|options)$/i.test(candidate.name),
  );
  return isSchemaObject(rpc?.input) ? rpc.input : null;
}

function fieldType(schema: PluginSchemaObject): PluginConfigFieldType {
  const choices = schema.enum ?? schema.anyOf?.find((option) => option.enum)?.enum
    ?? schema.oneOf?.find((option) => option.enum)?.enum;
  if (choices?.length) return "enum";
  if (schema.type === "boolean") return "boolean";
  if (schema.type === "number" || schema.type === "integer") return "number";
  if (schema.type === "object" || schema.type === "array") return "json";
  return "string";
}

export function pluginConfigFields(plugin: PluginManifest): PluginConfigField[] {
  const schema = pluginConfigSchema(plugin);
  if (!schema?.properties) return [];
  const required = new Set(schema.required ?? []);
  return Object.entries(schema.properties).map(([key, property]) => {
    const choices = property.enum
      ?? property.anyOf?.find((option) => option.enum)?.enum
      ?? property.oneOf?.find((option) => option.enum)?.enum;
    return {
      key,
      label: property.title ?? key,
      type: fieldType(property),
      required: required.has(key),
      ...(property.description ? { description: property.description } : {}),
      ...(choices?.length ? { options: choices } : {}),
    };
  });
}

export function configFromSettings(value: JsonValue): Record<string, JsonValue> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  return { ...(value as Record<string, JsonValue>) };
}
