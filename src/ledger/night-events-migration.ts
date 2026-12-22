import type { DatabaseSync } from "node:sqlite";
import { rebuildTable } from "./rebuild-table.js";
import { NIGHT_EVENTS } from "./schema.js";

/** A ledger from before D61 has no `stopped` night event and no signal: rebuilt once, every row kept. */
export const allowStoppedEvents = (db: DatabaseSync): boolean =>
  rebuildTable(db, { table: "night_events", marker: "'stopped'", create: NIGHT_EVENTS, columns: ["id", "night_id", "kind", "at"] });
