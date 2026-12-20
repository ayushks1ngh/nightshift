import { FINAL_STATES, whyNot, type BugState } from "../bug/states.js";
import { inTransaction, timestamp, type Ledger } from "./db.js";

export interface BugInput {
  id: string;
  title: string;
  /** The report text. Untrusted: written by a stranger. */
  body?: string;
  url?: string;
}

export interface Bug extends BugInput {
  nightId: string;
  state: BugState;
  stopReason?: string;
  gateRounds: number;
  updatedAt: string;
  /** The verified reproduction test, relative to the worktree. */
  testPath?: string;
  /** The sha256 of that test file when it was verified (D14). */
  frozenTestSha?: string;
  /** The fork PR the Publisher opened. */
  prNumber?: number;
  /** Set while an outside effect is blocked by an earlier attempt's claim: retry after this time. */
  deferredUntil?: string;
}

export interface BugEvent {
  id: number;
  nightId: string;
  bugId: string;
  from: BugState;
  to: BugState;
  reason?: string;
  at: string;
}

interface BugRow {
  night_id: string;
  bug_id: string;
  title: string;
  state: BugState;
  stop_reason: string | null;
  gate_rounds: number;
  updated_at: string;
  body: string | null;
  url: string | null;
  test_path: string | null;
  frozen_test_sha: string | null;
  pr_number: number | null;
  deferred_until: string | null;
}

interface EventRow {
  id: number;
  night_id: string;
  bug_id: string;
  from_state: BugState;
  to_state: BugState;
  reason: string | null;
  at: string;
}

const toBug = (row: BugRow): Bug => ({
  nightId: row.night_id,
  id: row.bug_id,
  title: row.title,
  state: row.state,
  ...(row.stop_reason === null ? {} : { stopReason: row.stop_reason }),
  gateRounds: row.gate_rounds,
  updatedAt: row.updated_at,
  ...(row.body === null ? {} : { body: row.body }),
  ...(row.url === null ? {} : { url: row.url }),
  ...(row.test_path === null ? {} : { testPath: row.test_path }),
  ...(row.frozen_test_sha === null ? {} : { frozenTestSha: row.frozen_test_sha }),
  ...(row.pr_number === null ? {} : { prNumber: row.pr_number }),
  ...(row.deferred_until === null ? {} : { deferredUntil: row.deferred_until }),
});

/** Adds bugs to a night's queue as `queued`. Bugs already queued are left as they are. Returns how many were added. */
export function enqueueBugs(ledger: Ledger, nightId: string, bugs: readonly BugInput[]): number {
  return inTransaction(ledger, () => {
    const last = ledger.db.prepare("SELECT MAX(position) AS last FROM bugs WHERE night_id = ?").get(nightId) as {
      last: number | null;
    };
    let position = last.last ?? 0;
    const insert = ledger.db.prepare(
      "INSERT OR IGNORE INTO bugs (night_id, bug_id, title, body, url, position, state, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'queued', ?)",
    );
    let added = 0;
    for (const bug of bugs) {
      const { changes } = insert.run(
        nightId,
        bug.id,
        bug.title,
        bug.body ?? null,
        bug.url ?? null,
        position + 1,
        timestamp(ledger),
      );
      position += Number(changes);
      added += Number(changes);
    }
    return added;
  });
}

export function getBug(ledger: Ledger, nightId: string, bugId: string): Bug | undefined {
  const row = ledger.db.prepare("SELECT * FROM bugs WHERE night_id = ? AND bug_id = ?").get(nightId, bugId);
  return row === undefined ? undefined : toBug(row as unknown as BugRow);
}

/** Every bug of the night, in queue order. */
export function listBugs(ledger: Ledger, nightId: string): Bug[] {
  const rows = ledger.db.prepare("SELECT * FROM bugs WHERE night_id = ? ORDER BY position").all(nightId);
  return (rows as unknown as BugRow[]).map(toBug);
}

/** Bugs not yet in a final state (`ready_for_review` or `stopped`), in queue order. */
export function unfinishedBugs(ledger: Ledger, nightId: string): Bug[] {
  return listBugs(ledger, nightId).filter((bug) => !FINAL_STATES.includes(bug.state));
}

/**
 * Moves a bug to `to` and appends the event, in one transaction. Throws when `canMove` forbids
 * the move, leaving the bug as it was.
 */
export function moveBug(ledger: Ledger, nightId: string, bugId: string, to: BugState, reason?: string): Bug {
  return inTransaction(ledger, () => {
    const bug = getBug(ledger, nightId, bugId);
    if (bug === undefined) {
      throw new Error(`bug ${bugId} is not in night ${nightId}`);
    }
    const refusal = whyNot(bug.state, to, { gateRounds: bug.gateRounds, reason });
    if (refusal !== undefined) {
      throw new Error(`bug ${bugId} cannot move from ${bug.state} to ${to}: ${refusal}`);
    }
    const at = timestamp(ledger);
    const gateRounds = bug.state === "gate_failed" && to === "fixed" ? bug.gateRounds + 1 : bug.gateRounds;
    const stopReason = to === "stopped" ? reason : null;
    ledger.db
      .prepare(
        "UPDATE bugs SET state = ?, stop_reason = ?, gate_rounds = ?, updated_at = ? WHERE night_id = ? AND bug_id = ?",
      )
      .run(to, stopReason ?? null, gateRounds, at, nightId, bugId);
    ledger.db
      .prepare("INSERT INTO events (night_id, bug_id, from_state, to_state, reason, at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(nightId, bugId, bug.state, to, reason ?? null, at);
    return getBug(ledger, nightId, bugId) as Bug;
  });
}

/** Records the verified reproduction test and its hash. Once set, they are never changed (D14). */
export function freezeTest(ledger: Ledger, nightId: string, bugId: string, testPath: string, sha256: string): void {
  inTransaction(ledger, () => {
    const bug = getBug(ledger, nightId, bugId);
    if (bug === undefined) {
      throw new Error(`bug ${bugId} is not in night ${nightId}`);
    }
    if (bug.frozenTestSha !== undefined && (bug.frozenTestSha !== sha256 || bug.testPath !== testPath)) {
      throw new Error(`bug ${bugId} already has a frozen test ${bug.testPath} (${bug.frozenTestSha})`);
    }
    ledger.db
      .prepare("UPDATE bugs SET test_path = ?, frozen_test_sha = ? WHERE night_id = ? AND bug_id = ?")
      .run(testPath, sha256, nightId, bugId);
  });
}

/** Records the fork PR opened for the bug. */
export function setPrNumber(ledger: Ledger, nightId: string, bugId: string, prNumber: number): void {
  ledger.db.prepare("UPDATE bugs SET pr_number = ? WHERE night_id = ? AND bug_id = ?").run(prNumber, nightId, bugId);
}

/** Marks the bug to be retried no earlier than `until` (an ISO time), or clears the mark with undefined. */
export function deferBug(ledger: Ledger, nightId: string, bugId: string, until: string | undefined): void {
  ledger.db
    .prepare("UPDATE bugs SET deferred_until = ? WHERE night_id = ? AND bug_id = ?")
    .run(until ?? null, nightId, bugId);
}

/** The night's state changes, oldest first. */
export function listEvents(ledger: Ledger, nightId: string): BugEvent[] {
  const rows = ledger.db.prepare("SELECT * FROM events WHERE night_id = ? ORDER BY id").all(nightId);
  return (rows as unknown as EventRow[]).map((row) => ({
    id: row.id,
    nightId: row.night_id,
    bugId: row.bug_id,
    from: row.from_state,
    to: row.to_state,
    ...(row.reason === null ? {} : { reason: row.reason }),
    at: row.at,
  }));
}
