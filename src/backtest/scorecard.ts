import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bugCostMicros, COST_NOTE, getNight, getNote, listBugs, listEvents, nightIdParts, type Ledger, type Night } from "../ledger/index.js";
import { DEFAULT_RUNS_DIR } from "../run-log.js";
import type { TriageVerdict } from "../roles/steps.js";
import type { BacktestCase } from "./miner.js";
import { VERDICTS, type Agreement, type Score, type ScoreVerdict } from "./scorer.js";
import { distinctFixes, sharesFixWith } from "./shared-fixes.js";

/** One scored backtest bug, as the scorecard shows it. Every value comes from the ledger. */
export interface ScorecardRow {
  id: string;
  issue: number | null;
  title: string;
  url: string | null;
  /** The upstream PR whose tests are the answer key. */
  pr: number | null;
  base: string | null;
  /** `bug`, `not_bug`, `needs_info`, ...; `none` when triage did not answer. */
  triage: string;
  reproduced: boolean;
  fixed: boolean;
  verdict: ScoreVerdict | "not scored";
  detail: string;
  ourTestAgrees: Agreement;
  costUsd: number;
  state: string;
  /** The other bugs of this night that the same upstream PR fixed; left out when there is none (D63). */
  sharesFixWith?: string[];
}

export interface Rate {
  count: number;
  of: number;
  /** Rounded percent, or null when `of` is 0. */
  percent: number | null;
}

export interface Scorecard {
  nightId: string;
  target: string;
  startedAt: string;
  rows: ScorecardRow[];
  totals: {
    attempted: number;
    triagedAsBug: Rate;
    reproduced: Rate;
    fixed: Rate;
    /** Of the fixes whose maintainers' tests are a valid answer key and could run. */
    matches: Rate;
    /** The scored bugs counted once per maintainers' fix; left out when no two of them share one (D63). */
    distinctFixes?: { count: number; matches: Rate };
    verdicts: Record<ScoreVerdict, number>;
    ourTestAgrees: Rate;
    costUsd: number;
  };
}

const rate = (count: number, of: number): Rate => ({ count, of, percent: of === 0 ? null : Math.round((count / of) * 100) });

/** The triage kind from the triage note, or from a `triage: <kind>: ...` stop reason. */
function triageKind(ledger: Ledger, nightId: string, bugId: string, stopReason: string | undefined): string {
  const verdict = getNote<TriageVerdict>(ledger, nightId, bugId, "triage");
  if (verdict !== undefined) {
    return verdict.kind;
  }
  return /^triage: ([a-z_]+):/.exec(stopReason ?? "")?.[1] ?? "none";
}

/** The scorecard of a backtest night, built from the ledger only. */
export function buildScorecard(ledger: Ledger, nightId: string): Scorecard {
  const night = getNight(ledger, nightId);
  if (night === undefined) {
    throw new Error(`night ${nightId} is not in the ledger`);
  }
  const events = listEvents(ledger, nightId);
  const reached = (bugId: string, state: string) => events.some((e) => e.bugId === bugId && e.to === state);
  const bugs = listBugs(ledger, nightId).map((bug): ScorecardRow => {
    const kase = getNote<BacktestCase>(ledger, nightId, bug.id, "backtest_case");
    const score = getNote<Score>(ledger, nightId, bug.id, "score");
    return {
      id: bug.id,
      issue: kase?.issue.number ?? null,
      title: bug.title,
      url: bug.url ?? null,
      pr: kase?.pr ?? null,
      base: kase?.baseSha ?? null,
      triage: triageKind(ledger, nightId, bug.id, bug.stopReason),
      reproduced: reached(bug.id, "verified"),
      fixed: reached(bug.id, "fixed"),
      verdict: score?.verdict ?? "not scored",
      detail: score?.detail ?? "",
      ourTestAgrees: score?.ourTestAgrees ?? "n/a",
      costUsd: bugCostMicros(ledger, nightId, bug.id) / 1_000_000,
      state: bug.state,
    };
  });
  const rows = bugs.map((row): ScorecardRow => {
    const others = sharesFixWith(bugs, row);
    return others.length === 0 ? row : { ...row, sharesFixWith: others };
  });
  const distinct = distinctFixes(rows);
  const scored = rows.filter((row) => row.verdict !== "not scored");
  const count = (pick: (row: ScorecardRow) => boolean) => scored.filter(pick).length;
  const verdicts = Object.fromEntries(VERDICTS.map((v) => [v, count((row) => row.verdict === v)])) as Record<ScoreVerdict, number>;
  const gradable = verdicts["matches maintainers"] + verdicts.differs;
  const agreed = count((row) => row.ourTestAgrees === "yes");
  return {
    nightId,
    target: night.target,
    startedAt: night.startedAt,
    rows,
    totals: {
      attempted: scored.length,
      triagedAsBug: rate(count((row) => row.triage === "bug"), scored.length),
      reproduced: rate(count((row) => row.reproduced), scored.length),
      fixed: rate(count((row) => row.fixed), scored.length),
      matches: rate(verdicts["matches maintainers"], gradable),
      ...(distinct === undefined ? {} : { distinctFixes: { count: distinct.count, matches: rate(distinct.matches.count, distinct.matches.of) } }),
      verdicts,
      ourTestAgrees: rate(agreed, agreed + count((row) => row.ourTestAgrees === "no")),
      costUsd: scored.reduce((sum, row) => sum + row.costUsd, 0),
    },
  };
}

const usd = (value: number) => `$${value.toFixed(4)}`;
const pct = (r: Rate) => `${r.count} of ${r.of}${r.percent === null ? "" : ` (${r.percent}%)`}`;
const cell = (text: string) => text.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
const yesNo = (value: boolean) => (value ? "yes" : "no");

/** The bugs that share a maintainers' fix, below the per-bug table, whose lines stay as they were (D63). */
function sharedFixLines(rows: readonly ScorecardRow[]): string[] {
  const shared = rows.filter((row) => row.sharesFixWith !== undefined);
  if (shared.length === 0) {
    return [];
  }
  return [
    "## Bugs that share a fix",
    "",
    "One maintainers' fix closed each group of bugs below, so they have the same hidden tests and are not independent evidence. Counted over distinct fixes, a fix is a match only when every one of its bugs that the scorer could grade matches.",
    "",
    ...shared.map((row) => `- ${row.id} shares its fix with ${row.sharesFixWith?.join(", ")} (upstream PR ${row.pr})`),
    "",
  ];
}

/** The scorecard as Markdown. */
export function scorecardMarkdown(card: Scorecard): string {
  const t = card.totals;
  const distinct = t.distinctFixes;
  const lines = [
    `# Backtest scorecard: ${card.target.replace(/^backtest:/, "")}`,
    "",
    `Night \`${card.nightId}\`, started ${card.startedAt}. Every number below is counted from the night ledger by code; no model wrote any of it.`,
    "",
    "## Totals",
    "",
    `- Bugs attempted and scored: ${t.attempted}`,
    `- Triaged as bugs: ${pct(t.triagedAsBug)}`,
    `- Reproduced (a frozen test that fails with the reported symptom): ${pct(t.reproduced)}`,
    `- Fixed by our checks: ${pct(t.fixed)}`,
    `- Our fix passes the maintainers' own tests: ${pct(t.matches)} of the fixes the scorer could grade`,
    ...(distinct === undefined
      ? []
      : [`- Distinct maintainers' fixes: ${distinct.count}; matches over distinct fixes: ${distinct.matches.count} of ${distinct.matches.of}`]),
    `- Our frozen test passes on the maintainers' real fix: ${pct(t.ourTestAgrees)} of the frozen tests checked`,
    `- Hidden-scorer verdicts: ${VERDICTS.map((v) => `${v} ${t.verdicts[v]}`).join(", ")}`,
    `- Estimated Tirion cost: ${usd(t.costUsd)}`,
    "",
    COST_NOTE,
    "",
    "## Per bug",
    "",
    "| Bug | Upstream issue | Triage | Reproduced | Fixed by our checks | Hidden scorer | Our test agrees with the real fix | Cost |",
    "|---|---|---|---|---|---|---|---|",
    ...card.rows.map((row) => {
      const issue = row.url === null ? String(row.issue ?? "") : `[${row.issue ?? row.id}](${row.url})`;
      const verdict = row.detail === "" ? row.verdict : `${row.verdict}: ${row.detail}`;
      return `| ${row.id} | ${issue} ${cell(row.title)} | ${row.triage} | ${yesNo(row.reproduced)} | ${yesNo(row.fixed)} | ${cell(verdict)} | ${row.ourTestAgrees} | ${usd(row.costUsd)} |`;
    }),
    "",
    ...sharedFixLines(card.rows),
    "## How to read this",
    "",
    "- Each bug is a real upstream bug that the maintainers already fixed with a merged pull request that added or changed tests. The crew worked on the code as it was just before that fix (the merge commit's first parent), in a copy with no git history, so the fix was not there to find.",
    "- The maintainers' tests from their fix are the hidden answer key. The agents never see them; the scorer runs them only after the crew is done with a bug.",
    "- **matches maintainers**: their tests fail without a fix and pass with ours. **differs**: at least one of their tests still fails with our fix. **cannot score**: their tests could not run against our fix (for example, they call a function only their fix added); never counted as a pass or a fail. **invalid oracle**: their tests do not fail at the base, so they cannot judge a fix. **no fix**: our checks accepted no fix.",
    "- \"Our test agrees with the real fix\" runs our frozen reproduction test on the maintainers' real change: `yes` means our test fails on the bug and passes on their fix, which is good evidence the test is about the right thing.",
    "- Every rate shows its raw counts. Small numbers swing a lot.",
    "- **The model may have seen some of these upstream fixes in training.** The miner prefers recently closed bugs to reduce that, but it cannot rule it out, so a match is weaker evidence than the same result on a live bug.",
    "",
  ];
  return lines.join("\n");
}

/** `runs/backtest-<date>`, then a scratch ledger's `-<tag>` and the night's `-2`, `-3` when it has them (D62). */
export function scorecardDir(night: Night, runsDir = DEFAULT_RUNS_DIR): string {
  const { tag, suffix } = nightIdParts(night);
  return join(runsDir, `backtest-${night.startedAt.slice(0, 10)}${tag === undefined ? "" : `-${tag}`}${suffix}`);
}

/** Writes `scorecard.md` and `scorecard.json` for a backtest night, and returns the Markdown path. */
export function writeScorecard(ledger: Ledger, nightId: string, runsDir?: string): string {
  const card = buildScorecard(ledger, nightId);
  const dir = scorecardDir(getNight(ledger, nightId) as Night, runsDir);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "scorecard.json"), `${JSON.stringify(card, null, 2)}\n`);
  const path = join(dir, "scorecard.md");
  writeFileSync(path, scorecardMarkdown(card));
  return path;
}
