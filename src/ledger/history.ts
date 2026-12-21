import type { BugState } from "../bug/states.js";
import { listBugs, type Bug } from "./bugs.js";
import { inTransaction, timestamp, type Ledger } from "./db.js";
import { getNight } from "./nights.js";

/** A bug a new night left out because an earlier night already worked on it (D48). */
export interface CarriedOver {
  bugId: string;
  title: string;
  url?: string;
  /** The earlier night whose outcome decided it. */
  fromNight: string;
  reason: string;
}

interface CarriedRow {
  bug_id: string;
  title: string;
  url: string | null;
  from_night: string;
  reason: string;
}

/** The nights of `target`, oldest first. */
function nightIdsOf(ledger: Ledger, target: string): string[] {
  const rows = ledger.db.prepare("SELECT id FROM nights WHERE target = ? ORDER BY started_at, rowid").all(target) as { id: string }[];
  return rows.map((row) => row.id);
}

/**
 * The newest outcome of each bug in the nights of `target` other than `exceptNight`: the bug's record
 * in the latest such night where it left the work lane. Bugs still in the work lane there are no outcome.
 */
export function latestOutcomes(ledger: Ledger, target: string, workStates: readonly BugState[], exceptNight?: string): Map<string, Bug> {
  const latest = new Map<string, Bug>();
  for (const nightId of nightIdsOf(ledger, target).filter((id) => id !== exceptNight)) {
    for (const bug of listBugs(ledger, nightId).filter((b) => !workStates.includes(b.state))) {
      latest.set(bug.id, bug);
    }
  }
  return latest;
}

/** Bugs in `states` in the other nights of `nightId`'s target, oldest night first: work that carries over. */
export function earlierBugsIn(ledger: Ledger, nightId: string, states: readonly BugState[]): Bug[] {
  const night = getNight(ledger, nightId);
  if (night === undefined) {
    return [];
  }
  return nightIdsOf(ledger, night.target)
    .filter((id) => id !== nightId)
    .flatMap((id) => listBugs(ledger, id).filter((bug) => states.includes(bug.state)));
}

/** How many bugs of `target`'s nights have a fork PR. */
export function countOpenedPrs(ledger: Ledger, target: string): number {
  const row = ledger.db
    .prepare("SELECT COUNT(*) AS n FROM bugs JOIN nights ON nights.id = bugs.night_id WHERE nights.target = ? AND bugs.pr_number IS NOT NULL")
    .get(target) as { n: number };
  return row.n;
}

/** Keeps the night's carried-over bugs. One already kept is left as it was, so a rerun adds nothing. */
export function recordCarriedOver(ledger: Ledger, nightId: string, bugs: readonly CarriedOver[]): void {
  inTransaction(ledger, () => {
    const insert = ledger.db.prepare(
      "INSERT OR IGNORE INTO carried_over (night_id, bug_id, title, url, from_night, reason, at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    for (const bug of bugs) {
      insert.run(nightId, bug.bugId, bug.title, bug.url ?? null, bug.fromNight, bug.reason, timestamp(ledger));
    }
  });
}

/** The night's carried-over bugs, in the order they were kept. */
export function listCarriedOver(ledger: Ledger, nightId: string): CarriedOver[] {
  const rows = ledger.db.prepare("SELECT * FROM carried_over WHERE night_id = ? ORDER BY rowid").all(nightId) as unknown as CarriedRow[];
  return rows.map((row) => ({
    bugId: row.bug_id,
    title: row.title,
    ...(row.url === null ? {} : { url: row.url }),
    fromNight: row.from_night,
    reason: row.reason,
  }));
}
