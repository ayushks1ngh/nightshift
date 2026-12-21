import { type AnswerMode, checkAnswer, parseFencedAnswer, type Checked } from "./fenced.js";
import type { QuotaFacts } from "./quota.js";
import type { Schema } from "./schema-check.js";

/** What we read from Tirion's `result-json` file. */
export interface TirionResultFile {
  sessionId: string;
  exitCode: number;
  exitClassification: string;
  /**
   * This run's own cost: `usage.turn.estimated_usd_micros`. Undefined when Tirion did not report a
   * turn; the ledger then works it out from the session total (D51).
   */
  turnCostUsdMicros?: number;
  /** The whole session's running total so far: `usage.session.estimated_usd_micros`. */
  sessionCostUsdMicros?: number;
  permissionDecisions: number;
  /**
   * The schema-checked answer: `structured_output` in `native` mode, the last fenced `json` block
   * of `final_text` in `fenced` mode. Undefined when there is none.
   */
  answer?: unknown;
  /** Why there is no valid answer, from Tirion (`structured_output_error`) or our own check. */
  answerError?: string;
  error?: string;
  /** `claude_limit`, when the run hit the model plan's usage limit. */
  quota?: QuotaFacts;
}

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const micros = (usage: unknown): number | undefined => {
  const cost = asRecord(usage).estimated_usd_micros;
  return typeof cost === "number" && Number.isFinite(cost) && cost >= 0 ? cost : undefined;
};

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

function nativeAnswer(raw: Record<string, unknown>, schema: Schema): Checked {
  if (raw.structured_output === undefined || raw.structured_output === null) {
    return { error: text(raw.structured_output_error) ?? "no structured_output in the result" };
  }
  return checkAnswer(raw.structured_output, schema);
}

/**
 * Parses Tirion's `result-json` text. The answer (`structured_output`, or the last fenced `json`
 * block of `final_text`) is checked against `schema` by our own code, since it decides what the
 * crew does next.
 */
export function parseTirionResult(json: string, schema: Schema, mode: AnswerMode = "native"): TirionResultFile {
  let raw: Record<string, unknown>;
  try {
    raw = asRecord(JSON.parse(json));
  } catch (error) {
    throw new Error(`tirion result file is not JSON: ${(error as Error).message}`, { cause: error });
  }
  const usage = asRecord(raw.usage);
  const turnCost = micros(usage.turn);
  const sessionCost = micros(usage.session);
  const result: TirionResultFile = {
    sessionId: typeof raw.session_id === "string" ? raw.session_id : "",
    exitCode: typeof raw.exit_code === "number" ? raw.exit_code : -1,
    exitClassification: typeof raw.exit_classification === "string" ? raw.exit_classification : "unknown",
    ...(turnCost === undefined ? {} : { turnCostUsdMicros: turnCost }),
    ...(sessionCost === undefined ? {} : { sessionCostUsdMicros: sessionCost }),
    permissionDecisions: countPermissions(raw.permissions),
  };
  const error = text(raw.error);
  if (error !== undefined) {
    result.error = error;
  }
  const limit = asRecord(raw.claude_limit);
  if (typeof limit.resets_at_ms === "number" && Number.isFinite(limit.resets_at_ms)) {
    result.quota = { resetsAtMs: limit.resets_at_ms, ...(typeof limit.kind === "string" ? { kind: limit.kind } : {}) };
  }
  const checked = mode === "fenced" ? parseFencedAnswer(text(raw.final_text) ?? "", schema) : nativeAnswer(raw, schema);
  if (checked.error !== undefined) {
    result.answerError = checked.error;
  } else {
    result.answer = checked.answer;
  }
  return result;
}
