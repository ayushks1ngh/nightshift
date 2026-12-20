/** How long to wait when a run says the quota is exhausted but gives no reset time. */
export const UNKNOWN_RESET_WAIT_MS = 60 * 60_000;

/** Thrown when a Tirion run stopped because the model plan's usage window is used up. */
export class QuotaExhaustedError extends Error {
  /** When the quota comes back. */
  readonly resetsAt: Date;
  /** The kind of limit, such as `five_hour`, when the result said. */
  readonly limitKind?: string;

  constructor(message: string, resetsAt: Date, limitKind?: string) {
    super(message);
    this.name = "QuotaExhaustedError";
    this.resetsAt = resetsAt;
    if (limitKind !== undefined) {
      this.limitKind = limitKind;
    }
  }
}

/** What the result file said about the quota, as `parseTirionResult` reads it. */
export interface QuotaFacts {
  /** `claude_limit.resets_at_ms`. */
  resetsAtMs?: number;
  /** `claude_limit.kind`. */
  kind?: string;
}

const PHRASE = "resets in";

/**
 * `resets in 3h 44m` (or `2h`, `15m`, `45s`) as milliseconds; undefined when the text has none.
 * The first `resets in` followed by whitespace and at least one `<digits> <unit>` wins. Scanned by
 * hand rather than with a repeated-group regex, which backtracks super-linearly on long input.
 */
export function parseResetsIn(text: string): number | undefined {
  const phrase = /resets in/gi;
  for (let found = phrase.exec(text); found !== null; found = phrase.exec(text)) {
    const ms = durationAt(text, found.index + PHRASE.length);
    if (ms !== undefined) {
      return ms;
    }
  }
  return undefined;
}

/** The duration starting with whitespace at `start`, such as ` 3h 44m`; undefined when there is none. */
function durationAt(text: string, start: number): number | undefined {
  let i = skipSpace(text, start);
  if (i === start) {
    return undefined;
  }
  let ms: number | undefined;
  for (;;) {
    const digitsEnd = skipDigits(text, i);
    const unitAt = skipSpace(text, digitsEnd);
    const unit = unitMs(text.charAt(unitAt));
    if (digitsEnd === i || unit === undefined) {
      return ms;
    }
    ms = (ms ?? 0) + Number(text.slice(i, digitsEnd)) * unit;
    i = skipSpace(text, unitAt + 1);
  }
}

function skipSpace(text: string, i: number): number {
  while (i < text.length && /\s/.test(text.charAt(i))) {
    i++;
  }
  return i;
}

function skipDigits(text: string, i: number): number {
  while (i < text.length && text.charAt(i) >= "0" && text.charAt(i) <= "9") {
    i++;
  }
  return i;
}

function unitMs(ch: string): number | undefined {
  switch (ch) {
    case "h":
    case "H":
      return 3_600_000;
    case "m":
    case "M":
      return 60_000;
    case "s":
    case "S":
      return 1000;
    default:
      return undefined;
  }
}

/**
 * The quota error for a run that did not end well, or undefined when the run was not stopped by the
 * quota. The reset time comes from `claude_limit.resets_at_ms`; only without it is `resets in …`
 * parsed from the error, counted from `now`; with neither, the wait is `UNKNOWN_RESET_WAIT_MS`.
 */
export function quotaError(
  sessionId: string,
  error: string | undefined,
  quota: QuotaFacts | undefined,
  now: Date,
): QuotaExhaustedError | undefined {
  const resetsAtMs = quota?.resetsAtMs;
  const exhausted = error?.trim().toLowerCase().startsWith("quota exhausted") === true;
  if (resetsAtMs === undefined && !exhausted) {
    return undefined;
  }
  const at = resetsAtMs ?? now.getTime() + (parseResetsIn(error ?? "") ?? UNKNOWN_RESET_WAIT_MS);
  const resetsAt = new Date(at);
  const detail = error ?? "claude_limit reached";
  return new QuotaExhaustedError(
    `tirion session ${sessionId} hit the model quota (${detail}); resets at ${resetsAt.toISOString()}`,
    resetsAt,
    quota?.kind,
  );
}
