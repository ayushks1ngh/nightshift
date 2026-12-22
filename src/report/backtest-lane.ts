import type { Score } from "../backtest/scorer.js";
import { runErrorOf } from "../backtest/settled.js";
import { backtestNights, noteSavedAt, type Bug, type Ledger } from "../ledger/index.js";
import { loadFacts, note, startedMs, type Facts, type NightSpan } from "./facts.js";

/** A past bug the backtest lane worked on during a live night. */
export interface PastBug {
  /** The records of the backtest night it belongs to. */
  facts: Facts;
  bug: Bug;
  /** The hidden scorer's answer, when it came before the live night's end. */
  score?: Score;
}

export interface BacktestLane {
  worked: PastBug[];
  /** Bugs whose test suite could not run at their base commit, so no agent ever saw them (D54). */
  couldNotRun: Bug[];
  /** Bugs the hidden scorer answered for; a run error is not an answer. */
  scored: number;
}

/** The past bugs with a record during the live night, from the ledger's backtest nights of its target. */
export function backtestLane(ledger: Ledger, target: string, span: Pick<NightSpan, "start" | "end">): BacktestLane {
  const ran = backtestNights(ledger, target).flatMap((night) => {
    const facts = loadFacts(ledger, night.id);
    return facts.bugs.flatMap((bug) => pastBug(ledger, facts, bug, span) ?? []);
  });
  const isRunError = ({ score }: PastBug) => score !== undefined && runErrorOf(score) !== undefined;
  const neverWorked = (past: PastBug) => isRunError(past) && !past.facts.runs.some((run) => run.bugId === past.bug.id);
  return {
    worked: ran.filter((past) => !neverWorked(past)),
    couldNotRun: ran.filter(neverWorked).map(({ bug }) => bug),
    scored: ran.filter((past) => past.score !== undefined && !isRunError(past)).length,
  };
}

function pastBug(ledger: Ledger, facts: Facts, bug: Bug, { start, end }: Pick<NightSpan, "start" | "end">): PastBug | undefined {
  const scoredAt = Date.parse(noteSavedAt(ledger, facts.night.id, bug.id, "score") ?? "");
  const records = [...facts.events, ...facts.runs].filter((r) => r.bugId === bug.id).map((r) => Date.parse(r.at));
  const times = [startedMs(ledger, facts, bug.id) ?? Number.NaN, scoredAt, ...records];
  if (!times.some((at) => at >= start && at <= end)) {
    return undefined;
  }
  const score = scoredAt <= end ? note<Score>(ledger, facts.night, bug.id, "score") : undefined;
  return { facts, bug, ...(score === undefined ? {} : { score }) };
}
