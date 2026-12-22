import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { distinctFixes, type DistinctFixes, type GradedCase } from "../backtest/shared-fixes.js";

/** The headline of a backtest scorecard, as `writeScorecard` left it in `runs/`. */
export interface ScorecardHeadline {
  /** The folder's name under `runs/`. */
  dir: string;
  startedAt: string;
  attempted: number;
  matches: { count: number; of: number };
  agrees: { count: number; of: number };
  /** The matches counted once per maintainers' fix, when scored bugs share one (D63). */
  distinct?: DistinctFixes;
}

const isRate = (value: unknown): value is { count: number; of: number } => {
  const rate = value as { count?: unknown; of?: unknown } | null | undefined;
  return typeof rate?.count === "number" && typeof rate.of === "number";
};

function read(runsDir: string, dir: string, target: string): ScorecardHeadline | undefined {
  try {
    const card = JSON.parse(readFileSync(join(runsDir, dir, "scorecard.json"), "utf8"));
    const totals = card?.totals;
    if (card?.target !== `backtest:${target}` || typeof card.startedAt !== "string" || !(totals?.attempted > 0)) {
      return undefined;
    }
    if (!isRate(totals.matches) || !isRate(totals.ourTestAgrees)) {
      return undefined;
    }
    // Counted from the rows, so a scorecard written before D63 is counted once per fix too.
    const distinct = Array.isArray(card.rows) ? distinctFixes(card.rows as GradedCase[]) : undefined;
    return {
      dir,
      startedAt: card.startedAt,
      attempted: totals.attempted,
      matches: totals.matches,
      agrees: totals.ourTestAgrees,
      ...(distinct === undefined ? {} : { distinct }),
    };
  } catch {
    // A missing or half-written scorecard is no scorecard; the report says when there is none.
    return undefined;
  }
}

/** The newest backtest scorecard of `target` in `runsDir` that scored a bug; undefined when there is none. */
export function latestScorecard(runsDir: string, target: string): ScorecardHeadline | undefined {
  if (!existsSync(runsDir)) {
    return undefined;
  }
  return readdirSync(runsDir)
    // `scorecardDir`'s names: a scratch ledger's tag and a `-2` are both optional.
    .filter((dir) => /^backtest-\d{4}-\d{2}-\d{2}(-[a-z0-9-]+)?$/.test(dir))
    .flatMap((dir) => read(runsDir, dir, target) ?? [])
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0];
}
