/** The subset of JSON Schema our output schemas use. */
export interface Schema {
  type?: "object" | "string" | "number" | "integer" | "boolean" | "array";
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean;
  enum?: unknown[];
  items?: Schema;
  description?: string;
}

/** Checks `value` against `schema`. Returns the problems found, empty when it is valid. */
export function checkSchema(value: unknown, schema: Schema, path = "answer"): string[] {
  if (schema.enum !== undefined && !schema.enum.includes(value)) {
    return [`${path} must be one of ${schema.enum.map((v) => JSON.stringify(v)).join(", ")}`];
  }
  switch (schema.type) {
    case undefined:
      return [];
    case "object":
      return checkObject(value, schema, path);
    case "array":
      return Array.isArray(value)
        ? value.flatMap((item, i) => (schema.items === undefined ? [] : checkSchema(item, schema.items, `${path}[${i}]`)))
        : [`${path} must be an array`];
    case "integer":
      return Number.isInteger(value) ? [] : [`${path} must be an integer`];
    default:
      return typeof value === schema.type ? [] : [`${path} must be a ${schema.type}`];
  }
}

function checkObject(value: unknown, schema: Schema, path: string): string[] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return [`${path} must be an object`];
  }
  const record = value as Record<string, unknown>;
  const properties = schema.properties ?? {};
  const problems = (schema.required ?? []).filter((key) => !(key in record)).map((key) => `${path}.${key} is missing`);
  for (const [key, item] of Object.entries(record)) {
    const sub = properties[key];
    if (sub !== undefined) {
      problems.push(...checkSchema(item, sub, `${path}.${key}`));
    } else if (schema.additionalProperties === false) {
      problems.push(`${path}.${key} is not allowed`);
    }
  }
  return problems;
}
