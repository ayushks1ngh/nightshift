import { timestamp, type Ledger } from "./db.js";

/**
 * Where a run's recorded cost came from (D51): Tirion's own `usage.turn`; the session's running total
 * minus the total the session's previous run recorded; the session total itself, for a session's
 * first run; or `none` when Tirion reported no cost at all.
 */
export type CostBasis = "turn" | "session_diff" | "session_total" | "none";

/** One Tirion launch for a bug, kept so the morning report can sum cost per bug. */
export interface TirionRunInput {
  bugId: string;
  /** The workflow step that launched it, such as `reproduce`. */
  step: string;
  sessionId: string;
  exitCode: number;
  exitClassification: string;
  /** This run's own cost (`usage.turn.estimated_usd_micros`), when Tirion reported it. */
  costUsdMicros?: number;
  /** The session's running total after this run (`usage.session.estimated_usd_micros`), when reported. */
  sessionCostUsdMicros?: number;
  permissionDecisions: number;
}

export interface TirionRunRecord extends Omit<TirionRunInput, "costUsdMicros"> {
  id: number;
  nightId: string;
  /** This run's own cost, whatever its basis. */
  costUsdMicros: number;
  costBasis: CostBasis;
  at: string;
}

/** The one line the morning report and the backtest scorecard print about what their costs are. */
export const COST_NOTE =
  "Costs are Tirion's own local estimates of each run's model use, not a bill: the model use is covered by the subscription.";

/** What `recordTirionRun` recorded as the run's own cost. */
export interface RecordedCost {
  costUsdMicros: number;
  costBasis: CostBasis;
}

interface Row {
  id: number;
  night_id: string;
  bug_id: string;
  step: string;
  session_id: string;
  exit_code: number;
  exit_classification: string;
  cost_usd_micros: number;
  session_cost_usd_micros: number | null;
  cost_basis: CostBasis;
  permission_decisions: number;
  at: string;
}

/** The session total the session's latest earlier run recorded, in time order; undefined if none did. */
function previousSessionTotal(ledger: Ledger, sessionId: string): number | undefined {
  const row = ledger.db
    .prepare(
      `SELECT session_cost_usd_micros AS total FROM tirion_runs
       WHERE session_id = ? AND session_cost_usd_micros IS NOT NULL ORDER BY at DESC, id DESC LIMIT 1`,
    )
    .get(sessionId) as { total: number } | undefined;
  return row?.total;
}

/**
 * A run's own cost: Tirion's turn cost; without it, the session total minus the previous run's
 * session total (never below 0), or the session total for the session's first run (D51).
 */
function ownCost(ledger: Ledger, run: TirionRunInput): RecordedCost {
  if (run.costUsdMicros !== undefined) {
    return { costUsdMicros: Math.round(run.costUsdMicros), costBasis: "turn" };
  }
  if (run.sessionCostUsdMicros === undefined) {
    return { costUsdMicros: 0, costBasis: "none" };
  }
  const total = Math.round(run.sessionCostUsdMicros);
  const before = previousSessionTotal(ledger, run.sessionId);
  return before === undefined
    ? { costUsdMicros: total, costBasis: "session_total" }
    : { costUsdMicros: Math.max(0, total - before), costBasis: "session_diff" };
}

/** Records one launch and returns the cost it recorded as the launch's own. */
export function recordTirionRun(ledger: Ledger, nightId: string, run: TirionRunInput): RecordedCost {
  const cost = ownCost(ledger, run);
  ledger.db
    .prepare(
      `INSERT INTO tirion_runs
       (night_id, bug_id, step, session_id, exit_code, exit_classification, cost_usd_micros,
        session_cost_usd_micros, cost_basis, permission_decisions, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      nightId,
      run.bugId,
      run.step,
      run.sessionId,
      run.exitCode,
      run.exitClassification,
      cost.costUsdMicros,
      run.sessionCostUsdMicros === undefined ? null : Math.round(run.sessionCostUsdMicros),
      cost.costBasis,
      run.permissionDecisions,
      timestamp(ledger),
    );
  return cost;
}

/** The night's Tirion launches, oldest first; only one bug's when `bugId` is given. */
export function listTirionRuns(ledger: Ledger, nightId: string, bugId?: string): TirionRunRecord[] {
  const rows = (
    bugId === undefined
      ? ledger.db.prepare("SELECT * FROM tirion_runs WHERE night_id = ? ORDER BY id").all(nightId)
      : ledger.db.prepare("SELECT * FROM tirion_runs WHERE night_id = ? AND bug_id = ? ORDER BY id").all(nightId, bugId)
  ) as unknown as Row[];
  return rows.map((row) => ({
    id: row.id,
    nightId: row.night_id,
    bugId: row.bug_id,
    step: row.step,
    sessionId: row.session_id,
    exitCode: row.exit_code,
    exitClassification: row.exit_classification,
    costUsdMicros: row.cost_usd_micros,
    ...(row.session_cost_usd_micros === null ? {} : { sessionCostUsdMicros: row.session_cost_usd_micros }),
    costBasis: row.cost_basis,
    permissionDecisions: row.permission_decisions,
    at: row.at,
  }));
}

/** The total estimated Tirion cost of one bug, in micro-dollars. */
export function bugCostMicros(ledger: Ledger, nightId: string, bugId: string): number {
  return listTirionRuns(ledger, nightId, bugId).reduce((sum, run) => sum + run.costUsdMicros, 0);
}
