import { inTransaction, timestamp, type Ledger } from "./db.js";

export type NightStatus = "running" | "finished";

export interface Night {
  id: string;
  target: string;
  baseSha: string;
  startedAt: string;
  status: NightStatus;
  /** When the night must be done (ISO), set once by `--until` or `--hours` and kept across restarts. */
  deadline?: string;
}

export type NightEventKind = "start" | "resume" | "end";

export interface NightEvent {
  kind: NightEventKind;
  at: string;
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
  deadline: string | null;
}

const toNight = (row: NightRow): Night => ({
  id: row.id,
  target: row.target,
  baseSha: row.base_sha,
  startedAt: row.started_at,
  status: row.status,
  ...(row.deadline === null ? {} : { deadline: row.deadline }),
});

/** `<YYYY-MM-DD>-<owner>-<repo>` from the night's start time (UTC); a backtest target gives `<date>-backtest-<owner>-<repo>`. */
export function nightIdFor(target: string, startedAt: string): string {
  return `${startedAt.slice(0, 10)}-${target.replace(/[/:]/g, "-")}`;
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

/** Every night in the ledger, oldest first. */
export function listNights(ledger: Ledger): Night[] {
  return (ledger.db.prepare("SELECT * FROM nights ORDER BY started_at, rowid").all() as unknown as NightRow[]).map(toNight);
}

/**
 * Returns the unfinished night for `target`, or starts a new one at `baseSha`. The base commit of an
 * existing night is never changed, so a restart works against the same frozen commit. A new night's
 * id carries `tag` when given (`<date>-<tag>-<owner>-<repo>`), so a scratch ledger's nights never
 * share an id, and so a branch or worktree, with the real ledger's (D48).
 */
export function startOrResumeNight(ledger: Ledger, target: string, baseSha: string, tag?: string): NightStart {
  return inTransaction(ledger, () => {
    const existing = currentNight(ledger, target);
    if (existing !== undefined) {
      return { night: existing, resumed: true };
    }
    const startedAt = timestamp(ledger);
    const id = freeId(ledger, nightIdFor(tag === undefined ? target : `${tag}:${target}`, startedAt));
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

/**
 * Sets the night's deadline unless it already has one, and returns the deadline in force. A restarted
 * night keeps the deadline it was first given, whatever the new command line says.
 */
export function keepDeadline(ledger: Ledger, nightId: string, deadline: Date | undefined): string | undefined {
  return inTransaction(ledger, () => {
    const current = getNight(ledger, nightId)?.deadline;
    if (current !== undefined || deadline === undefined) {
      return current;
    }
    const value = deadline.toISOString();
    ledger.db.prepare("UPDATE nights SET deadline = ? WHERE id = ?").run(value, nightId);
    return value;
  });
}

/** Records that a process started, resumed or cleanly ended the night. */
export function recordNightEvent(ledger: Ledger, nightId: string, kind: NightEventKind): void {
  ledger.db.prepare("INSERT INTO night_events (night_id, kind, at) VALUES (?, ?, ?)").run(nightId, kind, timestamp(ledger));
}

/** The night's process events, oldest first. */
export function listNightEvents(ledger: Ledger, nightId: string): NightEvent[] {
  return ledger.db
    .prepare("SELECT kind, at FROM night_events WHERE night_id = ? ORDER BY id")
    .all(nightId)
    .map((row) => ({ kind: row.kind as NightEventKind, at: row.at as string }));
}

/** How many times the night was resumed after a process died: a `resume` with no `end` since the event before it. */
export function crashResumes(events: readonly NightEvent[]): number {
  let crashes = 0;
  events.forEach((event, i) => {
    if (event.kind === "resume" && i > 0 && events[i - 1]?.kind !== "end") {
      crashes++;
    }
  });
  return crashes;
}

// A second night for the same target on the same day gets `-2`, `-3`, ...
function freeId(ledger: Ledger, base: string): string {
  let id = base;
  for (let n = 2; getNight(ledger, id) !== undefined; n++) {
    id = `${base}-${n}`;
  }
  return id;
}
