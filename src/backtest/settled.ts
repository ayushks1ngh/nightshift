import { notesOf, type Ledger } from "../ledger/index.js";
import { BASELINE_ERROR } from "../target/baseline.js";
import { ORACLE_CANNOT_RUN, type Score } from "./scorer.js";

/** A case that hit the same run error on this many earlier nights is not queued again (D54). */
export const MAX_RUN_ERROR_NIGHTS = 2;

/** The scorer's prefix when it threw, as it did on a baseline error before D54. */
const SCORER_FAILED = "the scorer failed: ";

/** A path in a message, such as a temp dir's `junit.xml`, differs on every run; it is not part of the error. */
const PATH = /(?<![\w.])\/[^\s'",)]+/g;

/**
 * The run error a score records, as one line with its paths left out; undefined when the score is a
 * verdict. A run error means the suite could not run at the case's base: a baseline error, or the
 * maintainers' tests could not run there. Old scores (the scorer threw on a baseline error) count too.
 */
export function runErrorOf(score: Score): string | undefined {
  if (score.verdict !== "cannot score") {
    return undefined;
  }
  const detail = score.detail.startsWith(SCORER_FAILED) ? score.detail.slice(SCORER_FAILED.length) : score.detail;
  if (!detail.startsWith(BASELINE_ERROR) && !detail.startsWith(ORACLE_CANNOT_RUN)) {
    return undefined;
  }
  return detail.replace(PATH, "<path>").replace(/\s+/g, " ").trim();
}

export interface Settled {
  /** Cases an earlier night scored with a verdict: never queued again. */
  settled: Set<string>;
  /** Cases left out after the same run error on `MAX_RUN_ERROR_NIGHTS` earlier nights, with why. */
  capped: Map<string, string>;
}

/**
 * Which backtest cases earlier nights of `target` settled. A case with a verdict is settled. A case
 * that only ever stopped on a run error is not, and a later night queues it again, unless the same
 * run error came back on `MAX_RUN_ERROR_NIGHTS` nights; then it is left out, with the reason.
 */
export function settledCases(ledger: Ledger, target: string): Settled {
  const settled = new Set<string>();
  const errors = new Map<string, Map<string, string[]>>();
  for (const note of notesOf<Score>(ledger, target, "score")) {
    const error = runErrorOf(note.value);
    if (error === undefined) {
      settled.add(note.bugId);
      continue;
    }
    const byError = errors.get(note.bugId) ?? new Map<string, string[]>();
    byError.set(error, [...(byError.get(error) ?? []), note.nightId]);
    errors.set(note.bugId, byError);
  }
  const capped = new Map<string, string>();
  for (const [bugId, byError] of errors) {
    if (settled.has(bugId)) {
      continue;
    }
    for (const [error, nights] of byError) {
      if (nights.length >= MAX_RUN_ERROR_NIGHTS) {
        capped.set(bugId, `the same run error on ${nights.length} earlier nights (${nights.join(", ")}): ${error}`);
        break;
      }
    }
  }
  return { settled, capped };
}
