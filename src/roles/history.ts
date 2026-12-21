import { WORK_LANE_STATES, type BugState } from "../bug/states.js";
import type { PullState } from "../github/api.js";
import { latestOutcomes, type Bug, type CarriedOver, type Ledger } from "../ledger/index.js";
import type { OpenBug } from "./dispatcher.js";

/** A bug that stopped for a reason other than triage gets one new attempt this long after it stopped. */
export const RETRY_AFTER_MS = 24 * 3_600_000;
/** An earlier night's bug in one of these states has a PR waiting on a person: it is not queued again. */
export const WAITING_STATES: readonly BugState[] = ["pr_open", "gate_passed", "ready_for_review", "gate_failed"];
/** Triage verdicts that stand until the upstream issue changes. */
const TRIAGE_STOP = /^triage: (not_bug|out_of_scope|needs_info):/;
const MAX_REASON = 160;

/** What a new night did with a bug an earlier night already worked on. */
export interface HistoryDecision extends CarriedOver {
  /** True when the bug is queued again; false when it is carried over (left out). */
  queue: boolean;
}

export interface ScreenDeps {
  ledger: Ledger;
  target: string;
  now: Date;
  /** Reads a fork PR's state from GitHub, read-only. */
  prState: (prNumber: number) => Promise<PullState>;
}

export interface Screened {
  /** The bugs to queue, in their order. */
  queue: OpenBug[];
  /** One per bug that an earlier night worked on, queued again or not. */
  decisions: HistoryDecision[];
}

type Verdict = { queue: boolean; reason: string };
const skip = (reason: string): Verdict => ({ queue: false, reason });
const again = (reason: string): Verdict => ({ queue: true, reason });

/**
 * Looks each open bug up in the earlier nights of the target and keeps out those an earlier night
 * already settled, by the bug's newest outcome (D48):
 * - its fork PR was merged or closed by a person: done, never again;
 * - its PR waits on a person (`pr_open`, `gate_passed`, `ready_for_review`, `gate_failed`): carried over;
 * - triage stopped it as `not_bug`, `out_of_scope` or `needs_info`: left out unless the upstream issue
 *   changed after that triage;
 * - it stopped for another reason: left out for `RETRY_AFTER_MS` after it stopped, then queued once more.
 * Bugs no earlier night worked on are queued as they are.
 */
export async function screenBugs(bugs: readonly OpenBug[], deps: ScreenDeps): Promise<Screened> {
  const outcomes = latestOutcomes(deps.ledger, deps.target, WORK_LANE_STATES);
  const queue: OpenBug[] = [];
  const decisions: HistoryDecision[] = [];
  for (const bug of bugs) {
    const earlier = outcomes.get(bug.id);
    if (earlier === undefined) {
      queue.push(bug);
      continue;
    }
    const verdict = await decide(bug, earlier, deps);
    decisions.push({ bugId: bug.id, title: bug.title, ...(bug.url === undefined ? {} : { url: bug.url }), fromNight: earlier.nightId, ...verdict });
    if (verdict.queue) {
      queue.push(bug);
    }
  }
  return { queue, decisions };
}

async function decide(bug: OpenBug, earlier: Bug, deps: ScreenDeps): Promise<Verdict> {
  const n = earlier.prNumber;
  if (n !== undefined) {
    let pr: PullState;
    try {
      pr = await deps.prState(n);
    } catch (error) {
      // Not knowing is no reason to open a second PR for the same bug.
      return skip(`fork PR #${n} from night ${earlier.nightId} could not be read, so the bug is not queued again: ${(error as Error).message}`);
    }
    if (pr.merged) {
      return skip(`done: fork PR #${n} from night ${earlier.nightId} was merged`);
    }
    if (pr.state === "closed") {
      return skip(`done: fork PR #${n} from night ${earlier.nightId} was closed`);
    }
  }
  return decideByState(bug, earlier, deps.now);
}

/** The rules that need no GitHub call: by the earlier outcome's state, stop reason and times. */
export function decideByState(bug: OpenBug, earlier: Bug, now: Date): Verdict {
  const where = `night ${earlier.nightId}`;
  if (WAITING_STATES.includes(earlier.state)) {
    const pr = earlier.prNumber === undefined ? "" : `fork PR #${earlier.prNumber} `;
    return skip(`${pr}waiting for a person at ${earlier.state} from ${where}`);
  }
  // Every other outcome is `stopped`; it moved there last, so `updatedAt` is when it stopped.
  const stoppedAt = earlier.updatedAt;
  const triage = TRIAGE_STOP.exec(earlier.stopReason ?? "");
  if (triage !== null) {
    if (bug.updatedAt !== undefined && Date.parse(bug.updatedAt) > Date.parse(stoppedAt)) {
      return again(`triaged as ${triage[1]} in ${where} at ${stoppedAt}, but the upstream issue changed at ${bug.updatedAt}: queued again`);
    }
    return skip(`triaged as ${triage[1]} in ${where} at ${stoppedAt}; the upstream issue has not changed since`);
  }
  const why = shorten(earlier.stopReason ?? "no reason recorded");
  const retryAt = Date.parse(stoppedAt) + RETRY_AFTER_MS;
  if (now.getTime() < retryAt) {
    return skip(`stopped in ${where} (${why}); one new attempt after ${new Date(retryAt).toISOString()}`);
  }
  return again(`stopped in ${where} more than 24 h ago (${why}): one new attempt`);
}

function shorten(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= MAX_REASON ? line : `${line.slice(0, MAX_REASON - 1)}…`;
}
