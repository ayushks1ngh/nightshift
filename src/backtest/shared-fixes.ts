/** What counting distinct fixes needs of a scorecard row. */
export interface GradedCase {
  id: string;
  /** The upstream PR that fixed it; null when no case was recorded, so it shares its fix with no other. */
  pr: number | null;
  verdict: string;
}

/** The other cases fixed by the same upstream PR as `row`. They have the same hidden tests (D63). */
export const sharesFixWith = (rows: readonly GradedCase[], row: GradedCase): string[] =>
  row.pr === null ? [] : rows.filter((other) => other.pr === row.pr && other.id !== row.id).map((other) => other.id);

export interface DistinctFixes {
  /** Distinct maintainers' fixes among the scored cases. */
  count: number;
  /** Of the fixes with a case the scorer could grade: those whose every graded case matches. */
  matches: { count: number; of: number };
}

/**
 * The scored cases counted once per maintainers' fix; undefined when no two of them share one, as the
 * per-case counts already say it all. A fix whose graded cases disagree is not a match (D63).
 */
export function distinctFixes(rows: readonly GradedCase[]): DistinctFixes | undefined {
  const scored = rows.filter((row) => row.verdict !== "not scored");
  const byFix = new Map<number | string, string[]>();
  for (const row of scored) {
    const fix = row.pr ?? row.id;
    byFix.set(fix, [...(byFix.get(fix) ?? []), row.verdict]);
  }
  if (byFix.size === scored.length) {
    return undefined;
  }
  const graded = [...byFix.values()]
    .map((verdicts) => verdicts.filter((verdict) => verdict === "matches maintainers" || verdict === "differs"))
    .filter((verdicts) => verdicts.length > 0);
  const matches = graded.filter((verdicts) => verdicts.every((verdict) => verdict === "matches maintainers")).length;
  return { count: byFix.size, matches: { count: matches, of: graded.length } };
}
