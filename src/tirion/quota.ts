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

/** `resets in 3h 44m` (or `2h`, `15m`, `45s`) as milliseconds; undefined when the text has none. */
export function parseResetsIn(text: string): number | undefined {
  const match = /resets in\s+((?:\d+\s*[hms]\s*)+)/i.exec(text);
  if (match === null) {
    return undefined;
  }
  const unit = { h: 3_600_000, m: 60_000, s: 1000 } as const;
  let ms = 0;
  for (const [, n, u] of (match[1] as string).matchAll(/(\d+)\s*([hms])/gi)) {
    ms += Number(n) * unit[(u as string).toLowerCase() as keyof typeof unit];
  }
  return ms;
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
