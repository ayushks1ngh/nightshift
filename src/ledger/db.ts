import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Clock } from "../log.js";
import { correctSessionTotals } from "./cost-migration.js";
import { allowStoppedEvents } from "./night-events-migration.js";
import { widenOutsideErrorKinds } from "./outside-errors-migration.js";
import { ADDED_BUG_COLUMNS, ADDED_NIGHT_COLUMNS, ADDED_TIRION_RUN_COLUMNS, SCHEMA } from "./schema.js";

/** The default ledger path, relative to the working directory. */
export const DEFAULT_LEDGER_PATH = ".omega/night.sqlite";

const BUSY_TIMEOUT_MS = 5000;
/** A reader that redraws every second gives up sooner and tries again. */
const READER_TIMEOUT_MS = 500;

export interface Ledger {
  readonly db: DatabaseSync;
  readonly path: string;
  readonly now: Clock;
}

export interface LedgerOptions {
  now?: Clock;
}

/** Opens (and creates, if needed) the night ledger at `path`. */
export function openLedger(path: string = DEFAULT_LEDGER_PATH, options: LedgerOptions = {}): Ledger {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  // WAL lets a reader (a test, a status command) look while the crew writes.
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;`);
  db.exec(SCHEMA);
  addMissingColumns(db, "bugs", ADDED_BUG_COLUMNS);
  addMissingColumns(db, "nights", ADDED_NIGHT_COLUMNS);
  addMissingColumns(db, "tirion_runs", ADDED_TIRION_RUN_COLUMNS);
  correctSessionTotals(db);
  widenOutsideErrorKinds(db);
  allowStoppedEvents(db);
  return { db, path, now: options.now ?? (() => new Date()) };
}

/**
 * Opens an existing ledger only to look at it: SQLite refuses every write, nothing is created or
 * migrated, and a missing file throws. An older ledger may lack newer tables; the caller copes.
 */
export function openLedgerReadOnly(path: string, options: LedgerOptions = {}): Ledger {
  const db = new DatabaseSync(path, { readOnly: true });
  db.exec(`PRAGMA busy_timeout = ${READER_TIMEOUT_MS}`);
  return { db, path, now: options.now ?? (() => new Date()) };
}

// A ledger made by an older version keeps working: new columns are added, nothing is rewritten
// (except the one-off correction of old Tirion run costs, D51, and the one-off rebuilds of
// `outside_errors`, D54, and `night_events`, D61, that keep their rows).
// Checked again under the write lock, so two processes opening the same old file never both add one.
function addMissingColumns(db: DatabaseSync, table: string, columns: Readonly<Record<string, string>>): void {
  const missing = () => {
    const have = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name));
    return Object.entries(columns).filter(([name]) => !have.has(name));
  };
  if (missing().length === 0) {
    return;
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const [name, type] of missing()) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function closeLedger(ledger: Ledger): void {
  if (ledger.db.isOpen) {
    ledger.db.close();
  }
}

/** Runs `work` in one write transaction: all of it lands, or none of it. */
export function inTransaction<T>(ledger: Ledger, work: () => T): T {
  ledger.db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    ledger.db.exec("COMMIT");
    return result;
  } catch (error) {
    ledger.db.exec("ROLLBACK");
    throw error;
  }
}

export function timestamp(ledger: Ledger): string {
  return ledger.now().toISOString();
}
