/** Keeps `tirion_runs` append-only; dropped only inside the one-off cost correction (D51). */
export const TIRION_RUNS_NO_UPDATE = `CREATE TRIGGER IF NOT EXISTS tirion_runs_no_update BEFORE UPDATE ON tirion_runs
BEGIN SELECT RAISE(ABORT, 'tirion runs are append-only'); END;`;

/**
 * Outside errors (GitHub, SonarQube, git's network, a base's suite) and what they did, for the
 * morning report (D43, D54). An older ledger's table, without `baseline`, is rebuilt once with every
 * row kept (`outside-errors-migration.ts`).
 */
export const OUTSIDE_ERRORS = `-- bug_id may name a backtest bug, so it has no foreign key.
CREATE TABLE IF NOT EXISTS outside_errors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  night_id TEXT NOT NULL REFERENCES nights (id),
  bug_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('retried', 'deferred', 'stopped', 'mining', 'gate', 'baseline')),
  message TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS outside_errors_no_update BEFORE UPDATE ON outside_errors
BEGIN SELECT RAISE(ABORT, 'outside errors are append-only'); END;
CREATE TRIGGER IF NOT EXISTS outside_errors_no_delete BEFORE DELETE ON outside_errors
BEGIN SELECT RAISE(ABORT, 'outside errors are append-only'); END;`;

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
-- cost_usd_micros is the launch's own cost; cost_basis says how it was found (D51).
-- session_cost_usd_micros is the session's running total after the launch, when known.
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
  session_cost_usd_micros INTEGER,
  cost_basis TEXT,
  FOREIGN KEY (night_id, bug_id) REFERENCES bugs (night_id, bug_id)
);
${TIRION_RUNS_NO_UPDATE}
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

-- Each process that worked on a night: when it started or resumed it, and when it ended it cleanly.
-- A 'resume' right after anything but an 'end' means the process before it died.
CREATE TABLE IF NOT EXISTS night_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  night_id TEXT NOT NULL REFERENCES nights (id),
  kind TEXT NOT NULL CHECK (kind IN ('start', 'resume', 'end')),
  at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS night_events_no_update BEFORE UPDATE ON night_events
BEGIN SELECT RAISE(ABORT, 'night events are append-only'); END;
CREATE TRIGGER IF NOT EXISTS night_events_no_delete BEFORE DELETE ON night_events
BEGIN SELECT RAISE(ABORT, 'night events are append-only'); END;

-- quota_pause events: the night waited for the model plan's usage window to reset (D40).
CREATE TABLE IF NOT EXISTS quota_pauses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  night_id TEXT NOT NULL REFERENCES nights (id),
  bug_id TEXT,
  resets_at TEXT NOT NULL,
  resume_at TEXT NOT NULL,
  at TEXT NOT NULL,
  ended_at TEXT,
  ends_night INTEGER NOT NULL DEFAULT 0
);
CREATE TRIGGER IF NOT EXISTS quota_pauses_no_delete BEFORE DELETE ON quota_pauses
BEGIN SELECT RAISE(ABORT, 'quota pauses are kept'); END;

${OUTSIDE_ERRORS}

-- Bugs a new night did not queue because an earlier night already worked on them, and why (D48).
-- bug_id is not in this night's bugs table, so it has no foreign key to it.
CREATE TABLE IF NOT EXISTS carried_over (
  night_id TEXT NOT NULL REFERENCES nights (id),
  bug_id TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT,
  from_night TEXT NOT NULL,
  reason TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (night_id, bug_id)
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

/** Columns `tirion_runs` gained later (D51); added to an older file when missing. */
export const ADDED_TIRION_RUN_COLUMNS: Readonly<Record<string, string>> = {
  session_cost_usd_micros: "INTEGER",
  cost_basis: "TEXT",
};

/** Columns `nights` gained later; added to an older file when missing. */
export const ADDED_NIGHT_COLUMNS: Readonly<Record<string, string>> = {
  deadline: "TEXT",
};
