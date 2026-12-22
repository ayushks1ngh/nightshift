import { timestamp, type Ledger } from "./db.js";

/** Keeps `checkpoint` as the bug's latest workflow checkpoint, replacing the one before. */
export function saveCheckpoint(ledger: Ledger, nightId: string, bugId: string, checkpoint: unknown): void {
  ledger.db
    .prepare(
      `INSERT INTO checkpoints (night_id, bug_id, checkpoint, saved_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (night_id, bug_id) DO UPDATE SET checkpoint = excluded.checkpoint, saved_at = excluded.saved_at`,
    )
    .run(nightId, bugId, JSON.stringify(checkpoint), timestamp(ledger));
}

/** When the bug's latest checkpoint was saved (ISO): the end of its last finished step. */
export function checkpointSavedAt(ledger: Ledger, nightId: string, bugId: string): string | undefined {
  const row = ledger.db.prepare("SELECT saved_at FROM checkpoints WHERE night_id = ? AND bug_id = ?").get(nightId, bugId) as
    | { saved_at: string }
    | undefined;
  return row?.saved_at;
}

/** The bug's latest workflow checkpoint, or undefined when none was saved. */
export function loadCheckpoint(ledger: Ledger, nightId: string, bugId: string): unknown {
  const row = ledger.db
    .prepare("SELECT checkpoint FROM checkpoints WHERE night_id = ? AND bug_id = ?")
    .get(nightId, bugId) as { checkpoint: string } | undefined;
  return row === undefined ? undefined : JSON.parse(row.checkpoint);
}
