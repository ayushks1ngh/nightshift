import { timestamp, type Ledger } from "./db.js";

/**
 * What an outside error (GitHub, SonarQube, git's network) did to the night (D43):
 * - `retried`: a call failed and was tried again;
 * - `deferred`: a bug's step failed after its retries and the bug waits for a later pass;
 * - `stopped`: a bug stopped because of one;
 * - `mining`: mining backtest cases failed;
 * - `gate`: a gate-lane check failed and waits for the next pass;
 * - `baseline`: the full suite could not run at a bug's base, so the bug stopped (D54).
 */
export type OutsideErrorKind = "retried" | "deferred" | "stopped" | "mining" | "gate" | "baseline";

export const OUTSIDE_ERROR_KINDS: readonly OutsideErrorKind[] = ["retried", "deferred", "stopped", "mining", "gate", "baseline"];

/** Records one outside error, with its message (never a token: errors never carry one). */
export function recordOutsideError(ledger: Ledger, nightId: string, kind: OutsideErrorKind, message: string, bugId?: string): void {
  ledger.db
    .prepare("INSERT INTO outside_errors (night_id, bug_id, kind, message, at) VALUES (?, ?, ?, ?, ?)")
    .run(nightId, bugId ?? null, kind, message.slice(0, 1000), timestamp(ledger));
}

/** How many outside errors of `kind` the night had, for one bug when `bugId` is given. */
export function countOutsideErrors(ledger: Ledger, nightId: string, kind: OutsideErrorKind, bugId?: string): number {
  const row = (
    bugId === undefined
      ? ledger.db.prepare("SELECT COUNT(*) AS n FROM outside_errors WHERE night_id = ? AND kind = ?").get(nightId, kind)
      : ledger.db.prepare("SELECT COUNT(*) AS n FROM outside_errors WHERE night_id = ? AND kind = ? AND bug_id = ?").get(nightId, kind, bugId)
  ) as { n: number };
  return row.n;
}

/** The night's outside errors, counted by kind. */
export function outsideErrorCounts(ledger: Ledger, nightId: string): Record<OutsideErrorKind, number> {
  return Object.fromEntries(OUTSIDE_ERROR_KINDS.map((kind) => [kind, countOutsideErrors(ledger, nightId, kind)])) as Record<OutsideErrorKind, number>;
}
