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

/**
 * Each process that worked on a night (D61). An older ledger's table, without `stopped`, is rebuilt
 * once with every row kept (`night-events-migration.ts`).
 */
export const NIGHT_EVENTS = `-- When a process started or resumed the night, and when it ended it cleanly or was stopped by a signal.
-- A 'resume' right after a 'start' or another 'resume' means the process before it died with no record.
CREATE TABLE IF NOT EXISTS night_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  night_id TEXT NOT NULL REFERENCES nights (id),
  kind TEXT NOT NULL CHECK (kind IN ('start', 'resume', 'end', 'stopped')),
  at TEXT NOT NULL,
  signal TEXT CHECK ((kind = 'stopped') = (signal IS NOT NULL))
);
CREATE TRIGGER IF NOT EXISTS night_events_no_update BEFORE UPDATE ON night_events
BEGIN SELECT RAISE(ABORT, 'night events are append-only'); END;
CREATE TRIGGER IF NOT EXISTS night_events_no_delete BEFORE DELETE ON night_events
BEGIN SELECT RAISE(ABORT, 'night events are append-only'); END;`;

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

${NIGHT_EVENTS}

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

-- The bug bank: every reproduction a live night's Verifier accepted, rerun at the start of each live
-- night (D55). Append-only: a bug verified again adds a newer row, and the newest row per
-- (target, bug_id) is the bank's entry; the same test from the same night is never added twice.
-- needs_preview is 1 when the Verifier held the test to the target's preview rule (D44).
CREATE TABLE IF NOT EXISTS test_bank (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target TEXT NOT NULL,
  bug_id TEXT NOT NULL,
  issue INTEGER NOT NULL,
  test_path TEXT NOT NULL,
  test_id TEXT NOT NULL,
  test_text TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  expected_symptom TEXT NOT NULL,
  failure_gist TEXT NOT NULL,
  base_sha TEXT NOT NULL,
  night_id TEXT NOT NULL,
  needs_preview INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL CHECK (source IN ('verifier', 'migration')),
  at TEXT NOT NULL,
  UNIQUE (target, bug_id, night_id, sha256)
);
CREATE TRIGGER IF NOT EXISTS test_bank_no_update BEFORE UPDATE ON test_bank
BEGIN SELECT RAISE(ABORT, 'the test bank is append-only'); END;
CREATE TRIGGER IF NOT EXISTS test_bank_no_delete BEFORE DELETE ON test_bank
BEGIN SELECT RAISE(ABORT, 'the test bank is append-only'); END;

-- The upstream commit a night reruns the bank at, fetched once per night so a restart reruns at the same one.
CREATE TABLE IF NOT EXISTS bank_heads (
  night_id TEXT PRIMARY KEY REFERENCES nights (id),
  target TEXT NOT NULL,
  head_sha TEXT NOT NULL,
  at TEXT NOT NULL
);

-- One banked test's result at one commit in one night: the bank rerun's checkpoint per test (D55).
CREATE TABLE IF NOT EXISTS bank_results (
  night_id TEXT NOT NULL REFERENCES nights (id),
  target TEXT NOT NULL,
  bug_id TEXT NOT NULL,
  bank_id INTEGER NOT NULL REFERENCES test_bank (id),
  commit_sha TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('still_broken', 'fixed_upstream', 'changed', 'cant_tell')),
  gist TEXT,
  reason TEXT,
  at TEXT NOT NULL,
  PRIMARY KEY (night_id, bug_id, commit_sha)
);
CREATE TRIGGER IF NOT EXISTS bank_results_no_update BEFORE UPDATE ON bank_results
BEGIN SELECT RAISE(ABORT, 'bank results are append-only'); END;
CREATE TRIGGER IF NOT EXISTS bank_results_no_delete BEFORE DELETE ON bank_results
BEGIN SELECT RAISE(ABORT, 'bank results are append-only'); END;

-- The commit that fixed a banked bug upstream, from an inverted bisect; one per night and bug (D55).
CREATE TABLE IF NOT EXISTS bank_fixes (
  night_id TEXT NOT NULL REFERENCES nights (id),
  target TEXT NOT NULL,
  bug_id TEXT NOT NULL,
  bank_id INTEGER NOT NULL REFERENCES test_bank (id),
  test_sha TEXT NOT NULL,
  head_sha TEXT NOT NULL,
  found INTEGER NOT NULL,
  sha TEXT,
  subject TEXT,
  date TEXT,
  reason TEXT,
  at TEXT NOT NULL,
  PRIMARY KEY (night_id, bug_id)
);
CREATE TRIGGER IF NOT EXISTS bank_fixes_no_update BEFORE UPDATE ON bank_fixes
BEGIN SELECT RAISE(ABORT, 'bank fixes are append-only'); END;
CREATE TRIGGER IF NOT EXISTS bank_fixes_no_delete BEFORE DELETE ON bank_fixes
BEGIN SELECT RAISE(ABORT, 'bank fixes are append-only'); END;

-- The one-time fill of the bank from older nights' notes, once per target (D55).
CREATE TABLE IF NOT EXISTS bank_migrations (
  target TEXT PRIMARY KEY,
  added INTEGER NOT NULL,
  skipped INTEGER NOT NULL,
  at TEXT NOT NULL
);

-- Lessons a night recorded from rejections by code, and the prompts that got lessons (D59). The lessons
-- themselves live in the target's memory store, where they expire; these rows are the night's evidence.
-- The gate lane may learn from an earlier night's bug, so bug_id has no foreign key to this night's bugs.
CREATE TABLE IF NOT EXISTS lessons_learned (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  night_id TEXT NOT NULL REFERENCES nights (id),
  bug_id TEXT NOT NULL,
  role TEXT NOT NULL,
  kind TEXT NOT NULL,
  content TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('stored', 'refreshed')),
  occurrences INTEGER NOT NULL,
  expires_at TEXT NOT NULL,
  observation TEXT NOT NULL,
  at TEXT NOT NULL,
  UNIQUE (observation, role, content)
);
CREATE TRIGGER IF NOT EXISTS lessons_learned_no_update BEFORE UPDATE ON lessons_learned
BEGIN SELECT RAISE(ABORT, 'learned lessons are append-only'); END;
CREATE TRIGGER IF NOT EXISTS lessons_learned_no_delete BEFORE DELETE ON lessons_learned
BEGIN SELECT RAISE(ABORT, 'learned lessons are append-only'); END;

CREATE TABLE IF NOT EXISTS lessons_used (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  night_id TEXT NOT NULL REFERENCES nights (id),
  bug_id TEXT NOT NULL,
  step TEXT NOT NULL,
  prompt TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  occurrences INTEGER NOT NULL,
  at TEXT NOT NULL,
  UNIQUE (night_id, bug_id, step, prompt, content)
);
CREATE TRIGGER IF NOT EXISTS lessons_used_no_update BEFORE UPDATE ON lessons_used
BEGIN SELECT RAISE(ABORT, 'used lessons are append-only'); END;
CREATE TRIGGER IF NOT EXISTS lessons_used_no_delete BEFORE DELETE ON lessons_used
BEGIN SELECT RAISE(ABORT, 'used lessons are append-only'); END;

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
