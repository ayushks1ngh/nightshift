import type { DatabaseSync } from "node:sqlite";
import { rebuildTable } from "./rebuild-table.js";
import { OUTSIDE_ERRORS } from "./schema.js";

/** A ledger from before D54 allows only the first five kinds of outside error: rebuilt once, every row kept. */
export const widenOutsideErrorKinds = (db: DatabaseSync): boolean =>
  rebuildTable(db, {
    table: "outside_errors",
    marker: "'baseline'",
    create: OUTSIDE_ERRORS,
    columns: ["id", "night_id", "bug_id", "kind", "message", "at"],
  });
