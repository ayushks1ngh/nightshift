import { inTransaction, timestamp, type Ledger } from "./db.js";

export type NightStatus = "running" | "finished";

export interface Night {
  id: string;
  target: string;
  baseSha: string;
  startedAt: string;
  status: NightStatus;
}

export interface NightStart {
  night: Night;
  /** True when an unfinished night for the target was picked up again. */
  resumed: boolean;
}

interface NightRow {
  id: string;
  target: string;
  base_sha: string;
  started_at: string;
  status: NightStatus;
}

const toNight = (row: NightRow): Night => ({
  id: row.id,
  target: row.target,
  baseSha: row.base_sha,
  startedAt: row.started_at,
  status: row.status,
});

/** `<YYYY-MM-DD>-<owner>-<repo>` from the night's start time (UTC). */
export function nightIdFor(target: string, startedAt: string): string {
  return `${startedAt.slice(0, 10)}-${target.replace("/", "-")}`;
}

/** The unfinished night for `target`, if there is one. */
export function currentNight(ledger: Ledger, target: string): Night | undefined {
  const row = ledger.db.prepare("SELECT * FROM nights WHERE target = ? AND status = 'running'").get(target);
  return row === undefined ? undefined : toNight(row as unknown as NightRow);
}

export function getNight(ledger: Ledger, nightId: string): Night | undefined {
  const row = ledger.db.prepare("SELECT * FROM nights WHERE id = ?").get(nightId);
  return row === undefined ? undefined : toNight(row as unknown as NightRow);
}

/**
 * Returns the unfinished night for `target`, or starts a new one at `baseSha`. The base commit of an
 * existing night is never changed, so a restart works against the same frozen commit.
 */
export function startOrResumeNight(ledger: Ledger, target: string, baseSha: string): NightStart {
  return inTransaction(ledger, () => {
    const existing = currentNight(ledger, target);
    if (existing !== undefined) {
      return { night: existing, resumed: true };
    }
    const startedAt = timestamp(ledger);
    const id = freeId(ledger, nightIdFor(target, startedAt));
    ledger.db
      .prepare("INSERT INTO nights (id, target, base_sha, started_at, status) VALUES (?, ?, ?, ?, 'running')")
      .run(id, target, baseSha, startedAt);
    return { night: { id, target, baseSha, startedAt, status: "running" }, resumed: false };
  });
}

/** Marks a night finished, so the next run for its target starts a new one. */
export function finishNight(ledger: Ledger, nightId: string): void {
  ledger.db.prepare("UPDATE nights SET status = 'finished' WHERE id = ?").run(nightId);
}

// A second night for the same target on the same day gets `-2`, `-3`, ...
function freeId(ledger: Ledger, base: string): string {
  let id = base;
  for (let n = 2; getNight(ledger, id) !== undefined; n++) {
    id = `${base}-${n}`;
  }
  return id;
}
