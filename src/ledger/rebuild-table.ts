import type { DatabaseSync } from "node:sqlite";

/** A table whose CHECK an older ledger has in a narrower form; SQLite cannot alter a CHECK in place. */
export interface Rebuild {
  table: string;
  /** Text only the new table's SQL holds, such as the kind it gained. */
  marker: string;
  /** Creates the table and its append-only triggers, `<table>_no_update` and `<table>_no_delete`. */
  create: string;
  /** The older table's columns, copied as they are. */
  columns: readonly string[];
}

function isStale(db: DatabaseSync, { table, marker }: Rebuild): boolean {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql: string } | undefined;
  return row !== undefined && !row.sql.includes(marker);
}

/**
 * Rebuilds an older ledger's table once in its new form, in one transaction, copying every row as it
 * was (ids included), and puts back its append-only triggers. A second run changes nothing. Returns
 * whether it rebuilt the table.
 */
export function rebuildTable(db: DatabaseSync, rebuild: Rebuild): boolean {
  if (!isStale(db, rebuild)) {
    return false;
  }
  const { table, create } = rebuild;
  const old = `${table}_old`;
  const columns = rebuild.columns.join(", ");
  db.exec("BEGIN IMMEDIATE");
  try {
    // Checked again under the write lock: another process may have rebuilt it meanwhile.
    const rebuilt = isStale(db, rebuild);
    if (rebuilt) {
      db.exec(`DROP TRIGGER IF EXISTS ${table}_no_update;
        DROP TRIGGER IF EXISTS ${table}_no_delete;
        ALTER TABLE ${table} RENAME TO ${old};
        ${create}
        INSERT INTO ${table} (${columns}) SELECT ${columns} FROM ${old} ORDER BY id;
        DROP TABLE ${old};`);
    }
    db.exec("COMMIT");
    return rebuilt;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
