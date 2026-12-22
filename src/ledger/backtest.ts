import type { Ledger } from "./db.js";
import { listNightEvents, listNights, type Night } from "./nights.js";

/** The ledger target of a backtest night, kept apart from the live night of the same fork. */
export const backtestTarget = (key: string) => `backtest:${key}`;

/** Every backtest night of a live target, oldest first. */
export const backtestNights = (ledger: Ledger, key: string): Night[] => listNights(ledger).filter((night) => night.target === backtestTarget(key));

/**
 * The times (ISO) of the records, from `from` on, that backtests left while they filled live nights of
 * `key`: the live night's process was alive then. A backtest run on its own records its end or its
 * stop, which a filler never does, so its records are left out.
 */
export function fillerRecordTimes(ledger: Ledger, key: string, from: string): string[] {
  return backtestNights(ledger, key).flatMap(({ id }) => {
    const processes = listNightEvents(ledger, id);
    const rows = ledger.db
      .prepare(
        `SELECT at FROM events WHERE night_id = ? AND at >= ?
         UNION ALL SELECT at FROM tirion_runs WHERE night_id = ? AND at >= ?
         UNION ALL SELECT at FROM bug_notes WHERE night_id = ? AND at >= ?`,
      )
      .all(id, from, id, from, id, from) as { at: string }[];
    return rows
      .map((row) => row.at)
      .filter((at) => {
        const next = processes.find((event) => event.at >= at)?.kind;
        return next !== "end" && next !== "stopped";
      });
  });
}
