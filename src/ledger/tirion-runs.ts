import { timestamp, type Ledger } from "./db.js";

/** One Tirion launch for a bug, kept so the morning report can sum cost per bug. */
export interface TirionRunInput {
  bugId: string;
  /** The workflow step that launched it, such as `reproduce`. */
  step: string;
  sessionId: string;
  exitCode: number;
  exitClassification: string;
  costUsdMicros: number;
  permissionDecisions: number;
}

export interface TirionRunRecord extends TirionRunInput {
  id: number;
  nightId: string;
  at: string;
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
  permission_decisions: number;
  at: string;
}

export function recordTirionRun(ledger: Ledger, nightId: string, run: TirionRunInput): void {
  ledger.db
    .prepare(
      `INSERT INTO tirion_runs
       (night_id, bug_id, step, session_id, exit_code, exit_classification, cost_usd_micros, permission_decisions, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      nightId,
      run.bugId,
      run.step,
      run.sessionId,
      run.exitCode,
      run.exitClassification,
      Math.round(run.costUsdMicros),
      run.permissionDecisions,
      timestamp(ledger),
    );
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
    permissionDecisions: row.permission_decisions,
    at: row.at,
  }));
}

/** The total estimated Tirion cost of one bug, in micro-dollars. */
export function bugCostMicros(ledger: Ledger, nightId: string, bugId: string): number {
  return listTirionRuns(ledger, nightId, bugId).reduce((sum, run) => sum + run.costUsdMicros, 0);
}
