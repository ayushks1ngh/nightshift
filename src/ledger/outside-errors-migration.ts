import type { DatabaseSync } from "node:sqlite";
import { OUTSIDE_ERRORS } from "./schema.js";

const OLD = "outside_errors_before_d54";

const stale = (db: DatabaseSync): boolean => {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'outside_errors'").get() as { sql: string } | undefined;
  return row !== undefined && !row.sql.includes("'baseline'");
};

/**
 * A ledger from before D54 allows only the first five kinds of outside error, in a CHECK that SQLite
 * cannot alter. This rebuilds the table once with the `baseline` kind added, copying every row as it
 * was (same id, night, bug, kind, message and time), and puts back its append-only triggers. A
 * second run changes nothing. Returns whether it rebuilt the table.
 */
export function widenOutsideErrorKinds(db: DatabaseSync): boolean {
  if (!stale(db)) {
    return false;
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    // Checked again under the write lock: another process may have rebuilt it meanwhile.
    const rebuilt = stale(db);
    if (rebuilt) {
      db.exec(`DROP TRIGGER IF EXISTS outside_errors_no_update;
        DROP TRIGGER IF EXISTS outside_errors_no_delete;
        ALTER TABLE outside_errors RENAME TO ${OLD};
        ${OUTSIDE_ERRORS}
        INSERT INTO outside_errors (id, night_id, bug_id, kind, message, at)
          SELECT id, night_id, bug_id, kind, message, at FROM ${OLD} ORDER BY id;
        DROP TABLE ${OLD};`);
    }
    db.exec("COMMIT");
    return rebuilt;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
