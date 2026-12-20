import { checkSchema, type Schema } from "./schema-check.js";

/** What we read from Tirion's `result-json` file. */
export interface TirionResultFile {
  sessionId: string;
  exitCode: number;
  exitClassification: string;
  costUsdMicros: number;
  permissionDecisions: number;
  /** The schema-checked answer (`structured_output`); undefined when there is none. */
  structuredOutput?: unknown;
  /** Why there is no valid answer, from Tirion (`structured_output_error`) or our own check. */
  answerError?: string;
  error?: string;
}

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const text = (value: unknown): string | undefined =>
  typeof value === "string" ? value : value === undefined || value === null ? undefined : JSON.stringify(value);

/** How many permission decisions the run recorded: an array, or an object holding one. */
export function countPermissions(permissions: unknown): number {
  if (Array.isArray(permissions)) {
    return permissions.length;
  }
  const record = asRecord(permissions);
  for (const key of ["decisions", "requests", "records"]) {
    const list = record[key];
    if (Array.isArray(list)) {
      return list.length;
    }
  }
  return typeof record.count === "number" ? record.count : 0;
}

/**
 * Parses Tirion's `result-json` text. The answer is `structured_output`, checked against `schema`
 * by our own code as well, since the answer decides what the crew does next.
 */
export function parseTirionResult(json: string, schema: Schema): TirionResultFile {
  let raw: Record<string, unknown>;
  try {
    raw = asRecord(JSON.parse(json));
  } catch (error) {
    throw new Error(`tirion result file is not JSON: ${(error as Error).message}`, { cause: error });
  }
  const usage = asRecord(asRecord(raw.usage).session);
  const cost = usage.estimated_usd_micros;
  const result: TirionResultFile = {
    sessionId: typeof raw.session_id === "string" ? raw.session_id : "",
    exitCode: typeof raw.exit_code === "number" ? raw.exit_code : -1,
    exitClassification: typeof raw.exit_classification === "string" ? raw.exit_classification : "unknown",
    costUsdMicros: typeof cost === "number" && Number.isFinite(cost) ? cost : 0,
    permissionDecisions: countPermissions(raw.permissions),
  };
  const error = text(raw.error);
  if (error !== undefined) {
    result.error = error;
  }
  if (raw.structured_output === undefined || raw.structured_output === null) {
    result.answerError = text(raw.structured_output_error) ?? "no structured_output in the result";
    return result;
  }
  const problems = checkSchema(raw.structured_output, schema);
  if (problems.length > 0) {
    result.answerError = `the answer does not match the schema: ${problems.join("; ")}`;
    return result;
  }
  result.structuredOutput = raw.structured_output;
  return result;
}
