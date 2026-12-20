/** The night ledger's tables. Every statement is safe to run on an existing database. */
export const SCHEMA = `
CREATE TABLE IF NOT EXISTS nights (
  id TEXT PRIMARY KEY,
  target TEXT NOT NULL,
  base_sha TEXT NOT NULL,
  started_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running', 'finished'))
);
-- At most one unfinished night per target.
CREATE UNIQUE INDEX IF NOT EXISTS nights_one_running ON nights (target) WHERE status = 'running';

CREATE TABLE IF NOT EXISTS bugs (
  night_id TEXT NOT NULL REFERENCES nights (id),
  bug_id TEXT NOT NULL,
  title TEXT NOT NULL,
  position INTEGER NOT NULL,
  state TEXT NOT NULL,
  stop_reason TEXT,
  gate_rounds INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  body TEXT,
  url TEXT,
  test_path TEXT,
  frozen_test_sha TEXT,
  pr_number INTEGER,
  deferred_until TEXT,
  PRIMARY KEY (night_id, bug_id)
);

-- Only the latest workflow checkpoint per bug.
CREATE TABLE IF NOT EXISTS checkpoints (
  night_id TEXT NOT NULL,
  bug_id TEXT NOT NULL,
  checkpoint TEXT NOT NULL,
  saved_at TEXT NOT NULL,
  PRIMARY KEY (night_id, bug_id),
  FOREIGN KEY (night_id, bug_id) REFERENCES bugs (night_id, bug_id)
);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  night_id TEXT NOT NULL,
  bug_id TEXT NOT NULL,
  from_state TEXT NOT NULL,
  to_state TEXT NOT NULL,
  reason TEXT,
  at TEXT NOT NULL,
  FOREIGN KEY (night_id, bug_id) REFERENCES bugs (night_id, bug_id)
);
CREATE TRIGGER IF NOT EXISTS events_no_update BEFORE UPDATE ON events
BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
CREATE TRIGGER IF NOT EXISTS events_no_delete BEFORE DELETE ON events
BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;

-- One row per Tirion launch, so the morning report can sum cost per bug.
CREATE TABLE IF NOT EXISTS tirion_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  night_id TEXT NOT NULL,
  bug_id TEXT NOT NULL,
  step TEXT NOT NULL,
  session_id TEXT NOT NULL,
  exit_code INTEGER NOT NULL,
  exit_classification TEXT NOT NULL,
  cost_usd_micros INTEGER NOT NULL,
  permission_decisions INTEGER NOT NULL,
  at TEXT NOT NULL,
  FOREIGN KEY (night_id, bug_id) REFERENCES bugs (night_id, bug_id)
);
CREATE TRIGGER IF NOT EXISTS tirion_runs_no_update BEFORE UPDATE ON tirion_runs
BEGIN SELECT RAISE(ABORT, 'tirion runs are append-only'); END;
CREATE TRIGGER IF NOT EXISTS tirion_runs_no_delete BEFORE DELETE ON tirion_runs
BEGIN SELECT RAISE(ABORT, 'tirion runs are append-only'); END;

-- What a step learned about a bug that later steps or the gate lane need (repro, culprit, fix, findings).
CREATE TABLE IF NOT EXISTS bug_notes (
  night_id TEXT NOT NULL,
  bug_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (night_id, bug_id, key),
  FOREIGN KEY (night_id, bug_id) REFERENCES bugs (night_id, bug_id)
);

-- The full suite at a base commit, run once and reused by every night at that base.
CREATE TABLE IF NOT EXISTS baselines (
  target TEXT NOT NULL,
  base_sha TEXT NOT NULL,
  passed INTEGER NOT NULL,
  failed INTEGER NOT NULL,
  skipped INTEGER NOT NULL,
  failing_ids TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (target, base_sha)
);
`;

/** Columns `bugs` gained after the first ledgers were made; added to an older file when missing. */
export const ADDED_BUG_COLUMNS: Readonly<Record<string, string>> = {
  body: "TEXT",
  url: "TEXT",
  test_path: "TEXT",
  frozen_test_sha: "TEXT",
  pr_number: "INTEGER",
  deferred_until: "TEXT",
};
