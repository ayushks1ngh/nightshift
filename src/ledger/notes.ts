import { timestamp, type Ledger } from "./db.js";

/** What a step learned about a bug that a later step, a gate round or the report needs. */
export type NoteKey =
  | "triage"
  | "repro"
  | "locate"
  | "fix"
  | "head_sha"
  | "ci_passed"
  | "gate_findings"
  | "started_at"
  | "backtest_case"
  | "score";

/** Keeps `value` under `key` for the bug, replacing what was there. */
export function setNote(ledger: Ledger, nightId: string, bugId: string, key: NoteKey, value: unknown): void {
  ledger.db
    .prepare(
      `INSERT INTO bug_notes (night_id, bug_id, key, value, at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (night_id, bug_id, key) DO UPDATE SET value = excluded.value, at = excluded.at`,
    )
    .run(nightId, bugId, key, JSON.stringify(value), timestamp(ledger));
}

/** The bug's note under `key`, or undefined when there is none. The caller knows its shape. */
export function getNote<T>(ledger: Ledger, nightId: string, bugId: string, key: NoteKey): T | undefined {
  const row = ledger.db
    .prepare("SELECT value FROM bug_notes WHERE night_id = ? AND bug_id = ? AND key = ?")
    .get(nightId, bugId, key) as { value: string } | undefined;
  return row === undefined ? undefined : (JSON.parse(row.value) as T);
}

/** The ids of bugs that have a note under `key` in any night of `target`, finished or not. */
export function bugsWithNote(ledger: Ledger, target: string, key: NoteKey): Set<string> {
  const rows = ledger.db
    .prepare("SELECT DISTINCT n.bug_id AS id FROM bug_notes n JOIN nights ON nights.id = n.night_id WHERE nights.target = ? AND n.key = ?")
    .all(target, key) as { id: string }[];
  return new Set(rows.map((row) => row.id));
}

/** The full suite's result at a base commit. */
export interface Baseline {
  passed: number;
  failed: number;
  skipped: number;
  /** Ids of the tests that already fail (or error) at the base. */
  failingIds: string[];
}

export function saveBaseline(ledger: Ledger, target: string, baseSha: string, baseline: Baseline): void {
  ledger.db
    .prepare(
      `INSERT OR REPLACE INTO baselines (target, base_sha, passed, failed, skipped, failing_ids, at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      target,
      baseSha,
      baseline.passed,
      baseline.failed,
      baseline.skipped,
      JSON.stringify(baseline.failingIds),
      timestamp(ledger),
    );
}

export function getBaseline(ledger: Ledger, target: string, baseSha: string): Baseline | undefined {
  const row = ledger.db.prepare("SELECT * FROM baselines WHERE target = ? AND base_sha = ?").get(target, baseSha) as
    | { passed: number; failed: number; skipped: number; failing_ids: string }
    | undefined;
  if (row === undefined) {
    return undefined;
  }
  return { passed: row.passed, failed: row.failed, skipped: row.skipped, failingIds: JSON.parse(row.failing_ids) as string[] };
}
