import type { DatabaseSync } from "node:sqlite";
import { TIRION_RUNS_NO_UPDATE } from "./schema.js";

interface Row {
  id: number;
  session_id: string;
  cost_usd_micros: number;
  session_cost_usd_micros: number | null;
  cost_basis: string | null;
}

const pending = (db: DatabaseSync) => db.prepare("SELECT 1 FROM tirion_runs WHERE cost_basis IS NULL LIMIT 1").get() !== undefined;

/**
 * Before D51 each `tirion_runs` row held its session's running total, not the run's own cost, and
 * those rows have no `cost_basis`. This keeps each such total in `session_cost_usd_micros` and sets
 * the cost to the difference from the session's previous row in time order (never below 0), or to
 * the total for a session's first row. Corrected rows get a `cost_basis`, so a second run changes
 * nothing. Returns how many rows it corrected.
 */
export function correctSessionTotals(db: DatabaseSync): number {
  if (!pending(db)) {
    return 0;
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    // Checked again under the write lock: another process may have corrected them meanwhile.
    const corrected = pending(db) ? rewrite(db) : 0;
    db.exec("COMMIT");
    return corrected;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function rewrite(db: DatabaseSync): number {
  const rows = db
    .prepare("SELECT id, session_id, cost_usd_micros, session_cost_usd_micros, cost_basis FROM tirion_runs ORDER BY session_id, at, id")
    .all() as unknown as Row[];
  const update = db.prepare("UPDATE tirion_runs SET cost_usd_micros = ?, session_cost_usd_micros = ?, cost_basis = ? WHERE id = ?");
  const lastTotal = new Map<string, number>();
  let corrected = 0;
  // The rows are append-only; the trigger is lifted for this one correction, inside its transaction.
  db.exec("DROP TRIGGER IF EXISTS tirion_runs_no_update");
  for (const row of rows) {
    if (row.cost_basis === null) {
      const total = row.cost_usd_micros;
      const before = lastTotal.get(row.session_id);
      const [cost, basis] = before === undefined ? [total, "session_total"] : [Math.max(0, total - before), "session_diff"];
      update.run(cost, total, basis, row.id);
      lastTotal.set(row.session_id, total);
      corrected++;
    } else if (row.session_cost_usd_micros !== null) {
      lastTotal.set(row.session_id, row.session_cost_usd_micros);
    }
  }
  db.exec(TIRION_RUNS_NO_UPDATE);
  return corrected;
}
