import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BugState } from "../bug/states.js";
import { upstreamIssueNumber } from "../github/mentions.js";
import {
  bankHead,
  COST_NOTE,
  countOutsideErrors,
  crashResumes,
  getBug,
  getNight,
  getNote,
  listBugs,
  listCarriedOver,
  listEvents,
  listNightEvents,
  listQuotaPauses,
  listBank,
  listBankFixes,
  listBankResults,
  listTirionRuns,
  outsideErrorCounts,
  pausedMs,
  type Bug,
  type BugEvent,
  type Ledger,
  type Night,
  type OutsideErrorKind,
  type TirionRunRecord,
} from "../ledger/index.js";
import type { CrossFixHit } from "../bank/cross-fix.js";
import { noCulprit, type LocateResult } from "../roles/locator.js";
import { gapIntents, skepticLine, type SkepticNote } from "../roles/skeptic.js";
import type { FixNote } from "../roles/steps.js";
import type { Reproduction } from "../roles/verifier.js";
import { DEFAULT_RUNS_DIR } from "../run-log.js";

/** How much of the frozen test's failure output a case file shows. */
export const FAILURE_LINES = 15;

/** The step a bug was on when it stopped, from the state it stopped in. */
const STEP_IN: Readonly<Record<BugState, string>> = {
  queued: "triage",
  triaged: "reproduce",
  reproduced: "verify",
  verified: "locate or fix",
  located: "fix",
  fixed: "challenge or publish",
  pr_open: "gate",
  gate_passed: "gate comment",
  gate_failed: "fix (gate round)",
  ready_for_review: "none",
  stopped: "none",
};

interface Facts {
  night: Night;
  bugs: Bug[];
  events: BugEvent[];
  runs: TirionRunRecord[];
}

const note = <T>(ledger: Ledger, night: Night, bugId: string, key: Parameters<typeof getNote>[3]) => getNote<T>(ledger, night.id, bugId, key);
const reached = (facts: Facts, bugId: string, state: BugState) => facts.events.some((e) => e.bugId === bugId && e.to === state);
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const cell = (text: string) => oneLine(text).replace(/\|/g, "\\|");
const usd = (micros: number) => `$${(micros / 1_000_000).toFixed(4)}`;
const issueLink = (bug: Bug) => (bug.url === undefined ? `upstream issue ${upstreamIssueNumber(bug.id)}` : `[upstream issue ${upstreamIssueNumber(bug.id)}](${bug.url})`);

/** `1h 02m`, `12m 05s` or `40s`. */
export function duration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  const [h, m, s] = [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60), seconds % 60];
  const two = (n: number) => String(n).padStart(2, "0");
  if (h > 0) {
    return `${h}h ${two(m)}m`;
  }
  return m > 0 ? `${m}m ${two(s)}s` : `${s}s`;
}

/** The question for a `needs_info` triage stop: `triage: needs_info: <reason> (ask: <question>)`. */
export function needsInfoQuestion(stopReason: string): string | undefined {
  if (!stopReason.startsWith("triage: needs_info:")) {
    return undefined;
  }
  const at = stopReason.lastIndexOf(" (ask: ");
  if (at === -1 || !stopReason.endsWith(")")) {
    return `(no question recorded) ${stopReason.slice("triage: needs_info:".length).trim()}`;
  }
  return stopReason.slice(at + " (ask: ".length, -1);
}

/** A fenced code block that the text cannot close early. */
function fenced(text: string): string[] {
  let fence = "```";
  while (text.includes(fence)) {
    fence += "`";
  }
  return [`${fence}text`, text, fence];
}

/** The morning report for a night, as Markdown. Every number comes from the ledger; no model writes any of it. */
export function buildMorningReport(ledger: Ledger, nightId: string): string {
  const night = getNight(ledger, nightId);
  if (night === undefined) {
    throw new Error(`night ${nightId} is not in the ledger`);
  }
  const facts: Facts = { night, bugs: listBugs(ledger, nightId), events: listEvents(ledger, nightId), runs: listTirionRuns(ledger, nightId) };
  const pastTriage = facts.bugs.filter((bug) => reached(facts, bug.id, "triaged"));
  return [
    `# Morning report: ${night.id}`,
    "",
    verdictLine(ledger, facts),
    "",
    ...needsYou(ledger, facts),
    ...carriedOver(ledger, facts),
    ...alreadyFixed(ledger, facts),
    ...bugBank(ledger, facts),
    ...caseFiles(ledger, facts, pastTriage),
    ...stoppedTable(ledger, facts, pastTriage),
    ...costAndTime(ledger, facts),
    ...nightFacts(ledger, facts),
  ].join("\n");
}

function verdictLine(ledger: Ledger, facts: Facts): string {
  const count = (pick: (bug: Bug) => boolean) => facts.bugs.filter(pick).length;
  const located = count((bug) => note<LocateResult>(ledger, facts.night, bug.id, "locate")?.located === true);
  return [
    `**${facts.bugs.length} bugs read**`,
    `${count((bug) => reached(facts, bug.id, "triaged"))} triaged as bugs`,
    `${count((bug) => reached(facts, bug.id, "verified"))} reproduced`,
    `${located} located`,
    `${count((bug) => reached(facts, bug.id, "fixed"))} fixed`,
    `**${count((bug) => bug.state === "ready_for_review")} passed SonarQube, waiting for you**`,
  ].join(" · ");
}

function needsYou(ledger: Ledger, facts: Facts): string[] {
  const { night } = facts;
  const items: string[] = [];
  for (const bug of facts.bugs.filter((b) => b.state === "ready_for_review" && b.prNumber !== undefined)) {
    items.push(`- **Review PR** [#${bug.prNumber}](https://github.com/${night.target}/pull/${bug.prNumber}): ${oneLine(bug.title)} (${issueLink(bug)})`);
  }
  for (const bug of facts.bugs) {
    const question = bug.state === "stopped" ? needsInfoQuestion(bug.stopReason ?? "") : undefined;
    if (question !== undefined) {
      items.push(`- **Ask the reporter** on ${issueLink(bug)}: ${oneLine(question)}`);
    }
  }
  for (const bug of facts.bugs) {
    const found = note<LocateResult>(ledger, night, bug.id, "locate");
    if (found?.located === true) {
      const { sha, subject, author, date } = found.culprit;
      items.push(
        `- **Tell ${oneLine(author)}**: [\`${sha.slice(0, 12)}\`](https://github.com/${night.target}/commit/${sha}) "${oneLine(subject)}" (${date.slice(0, 10)}) introduced ${issueLink(bug)}`,
      );
    }
  }
  return ["## Needs you", "", ...(items.length === 0 ? ["Nothing tonight."] : items), ""];
}

/**
 * Bugs this night left out because an earlier night already worked on them (D48), with the reason and
 * where each stands now in its own night (the gate lane may have moved it tonight).
 */
function carriedOver(ledger: Ledger, facts: Facts): string[] {
  const carried = listCarriedOver(ledger, facts.night.id);
  const out = ["## Carried over from earlier nights", ""];
  if (carried.length === 0) {
    return [...out, "Nothing carried over.", ""];
  }
  out.push("| Bug | Title | From night | Now | Reason |", "|---|---|---|---|---|");
  for (const item of carried) {
    const earlier = getBug(ledger, item.fromNight, item.bugId);
    const pr = earlier?.prNumber === undefined ? "" : ` ([PR #${earlier.prNumber}](https://github.com/${facts.night.target}/pull/${earlier.prNumber}))`;
    out.push(`| ${item.bugId} | ${cell(item.title)} | ${item.fromNight} | ${earlier?.state ?? "unknown"}${pr} | ${cell(item.reason)} |`);
  }
  return [...out, ""];
}

/**
 * Banked bugs whose test passes at upstream's head tonight, with the commit the inverted bisect named
 * (D55). Issue numbers are plain text, and the commit is not linked: it is upstream's.
 */
function alreadyFixed(ledger: Ledger, facts: Facts): string[] {
  const out = ["## Already fixed upstream: candidates to close", ""];
  const head = bankHead(ledger, facts.night.id);
  if (head === undefined) {
    return [...out, "The bug bank was not rerun tonight.", ""];
  }
  const passing = listBankResults(ledger, facts.night.id, head).filter((r) => r.status === "fixed_upstream");
  if (passing.length === 0) {
    return [...out, "None tonight: no banked test passes at upstream's head.", ""];
  }
  const entries = new Map(listBank(ledger, facts.night.target).map((e) => [e.bugId, e]));
  const fixes = new Map(listBankFixes(ledger, facts.night.id).map((f) => [f.bugId, f]));
  out.push(`Banked tests that now pass at upstream's \`${head.slice(0, 12)}\`, with the commit that fixed each, found by \`git bisect\`:`, "");
  out.push("| Issue | Fixing commit | Subject | Date |", "|---|---|---|---|");
  for (const result of passing) {
    const issue = `upstream issue ${entries.get(result.bugId)?.issue ?? upstreamIssueNumber(result.bugId)}`;
    const fix = fixes.get(result.bugId);
    if (fix?.found === true) {
      out.push(`| ${issue} | \`${(fix.sha ?? "").slice(0, 12)}\` | ${cell(fix.subject ?? "")} | ${(fix.date ?? "").slice(0, 10)} |`);
    } else {
      out.push(`| ${issue} | not found | ${cell(fix?.reason ?? "not bisected yet (out of time)")} | |`);
    }
  }
  return [...out, ""];
}

/** Counts of tonight's bank rerun at upstream's head (D55). */
function bugBank(ledger: Ledger, facts: Facts): string[] {
  const out = ["## Bug bank", ""];
  const banked = listBank(ledger, facts.night.target).length;
  const head = bankHead(ledger, facts.night.id);
  if (head === undefined) {
    return [...out, `${banked} banked test(s); not rerun tonight (an empty bank, or upstream could not be fetched).`, ""];
  }
  const results = listBankResults(ledger, facts.night.id, head);
  const count = (status: string) => results.filter((r) => r.status === status).length;
  return [
    ...out,
    `Every banked reproduction test, rerun by code at upstream's \`${head.slice(0, 12)}\`: ${results.length} of ${banked} checked tonight.`,
    "",
    "| Still broken | Fixed upstream | Changed | Can't tell |",
    "|---|---|---|---|",
    `| ${count("still_broken")} | ${count("fixed_upstream")} | ${count("changed")} | ${count("cant_tell")} |`,
    "",
  ];
}

function gateHistory(facts: Facts, bugId: string): string[] {
  const lines: string[] = [];
  let round = 0;
  for (const event of facts.events.filter((e) => e.bugId === bugId)) {
    const why = event.reason === undefined ? "" : `: ${oneLine(event.reason)}`;
    if (event.to === "pr_open") {
      round++;
      lines.push(`  - Round ${round}: pushed and waiting for the gate (${event.at})`);
    } else if (round > 0 && ["gate_failed", "gate_passed", "ready_for_review", "stopped"].includes(event.to)) {
      const what = { gate_failed: "gate failed", gate_passed: "gate passed", ready_for_review: "ready for review", stopped: "stopped" }[event.to as string];
      lines.push(`  - Round ${round}: ${what}${why} (${event.at})`);
    }
  }
  return lines.length === 0 ? ["  - No PR was opened."] : lines;
}

function caseFiles(ledger: Ledger, facts: Facts, bugs: readonly Bug[]): string[] {
  const out = ["## Case files", ""];
  if (bugs.length === 0) {
    out.push("No bug got past triage.", "");
  }
  for (const bug of bugs) {
    const repro = note<Reproduction & { failure?: string }>(ledger, facts.night, bug.id, "repro");
    const located = note<LocateResult>(ledger, facts.night, bug.id, "locate");
    const fix = note<FixNote>(ledger, facts.night, bug.id, "fix");
    out.push(`### ${bug.id}: ${oneLine(bug.title)}`, "", `- Report: ${issueLink(bug)}`);
    if (bug.testPath === undefined) {
      out.push("- Frozen test: none");
    } else {
      out.push(`- Frozen test: \`${bug.testPath}\`${repro === undefined ? "" : `, node \`${repro.testId}\``}`);
      const failure = repro?.failure?.trim();
      if (failure === undefined || failure === "") {
        out.push("- Failure output: not recorded");
      } else {
        const lines = failure.split("\n");
        const shown = lines.slice(-FAILURE_LINES).join("\n");
        out.push(`- Failure output${lines.length > FAILURE_LINES ? ` (last ${FAILURE_LINES} of ${lines.length} lines)` : ""}:`, "", ...fenced(shown), "");
      }
    }
    if (located?.located === true) {
      const { sha, subject, author, date } = located.culprit;
      out.push(`- Culprit: \`${sha.slice(0, 12)}\` "${oneLine(subject)}" by ${oneLine(author)} on ${date.slice(0, 10)} (good at ${located.goodTag})`);
    } else {
      out.push(`- Culprit: ${noCulprit(located === undefined ? "the Locator did not run" : oneLine(located.reason))}`);
    }
    if (fix === undefined) {
      out.push("- Fix: none");
    } else {
      out.push(`- Fix (round ${fix.round}): ${oneLine(fix.summary)}`);
      if (fix.diffstat !== undefined && fix.diffstat !== "") {
        out.push("", ...fenced(fix.diffstat), "");
      }
    }
    const also = note<CrossFixHit[]>(ledger, facts.night, bug.id, "also_fixes") ?? [];
    if (also.length > 0) {
      out.push(`- Also fixes: ${also.map((hit) => `upstream issue ${hit.issue}`).join(", ")} (their banked tests pass with this fix)`);
    }
    if (reached(facts, bug.id, "fixed")) {
      out.push(...skepticFacts(note<SkepticNote>(ledger, facts.night, bug.id, "skeptic")));
    }
    out.push("- Gate history:", ...gateHistory(facts, bug.id));
    out.push(`- Final state: **${bug.state}**${bug.stopReason === undefined ? "" : `: ${oneLine(bug.stopReason)}`}`, "");
  }
  return out;
}

/** What the Skeptic's tests showed, by code, and the gaps left for the reviewer (D56). */
function skepticFacts(found: SkepticNote | undefined): string[] {
  const gaps = gapIntents(found);
  return [
    `- ${skepticLine(found)}`,
    ...(found?.keptSha === undefined ? [] : [`  - Kept in the PR: \`${found.path}\``]),
    ...gaps.map((intent) => `  - Open question (fails with and without the fix): ${oneLine(intent)}`),
  ];
}

/** How many fixes the Skeptic challenged, sent back, and stopped as a regression. */
function skepticTotals(ledger: Ledger, facts: Facts): string {
  const notes = facts.bugs.flatMap((bug) => note<SkepticNote>(ledger, facts.night, bug.id, "skeptic") ?? []);
  const count = (pick: (n: SkepticNote) => boolean) => notes.filter(pick).length;
  const back = count((n) => n.sentBack === true);
  const stopped = count((n) => n.done === true && n.tests.some((t) => t.outcome === "regression"));
  return `- Skeptic: ${count((n) => n.skipped === undefined)} fix(es) challenged, ${back} sent back to the Fixer, ${stopped} stopped as a regression, ${count((n) => n.skipped !== undefined)} skipped`;
}

/** Where a stop happened; a baseline error is an outside error, not a stop of the bug's own (D54). */
const BASELINE_STOP = "setup: outside error (baseline)";

function stoppedTable(ledger: Ledger, facts: Facts, pastTriage: readonly Bug[]): string[] {
  const others = facts.bugs.filter((bug) => !pastTriage.includes(bug));
  const out = ["## Stopped, with reasons", ""];
  if (others.length === 0) {
    return [...out, "Every bug got past triage.", ""];
  }
  out.push("| Bug | Title | Stopped at | Reason |", "|---|---|---|---|");
  for (const bug of others) {
    const stop = facts.events.filter((e) => e.bugId === bug.id && e.to === "stopped").at(-1);
    const outside = countOutsideErrors(ledger, facts.night.id, "baseline", bug.id) > 0;
    const [step, reason] =
      stop === undefined
        ? ["not started", "the night ended before this bug was reached"]
        : [outside ? BASELINE_STOP : STEP_IN[stop.from], bug.stopReason ?? stop.reason ?? ""];
    out.push(`| ${bug.id} | ${cell(bug.title)} | ${step} | ${cell(reason)} |`);
  }
  return [...out, ""];
}

/** When the bug's work started (the night runner's note) and its last record in the ledger. */
function wallTimeMs(ledger: Ledger, facts: Facts, bugId: string): number {
  const times = [
    ...facts.events.filter((e) => e.bugId === bugId).map((e) => e.at),
    ...facts.runs.filter((r) => r.bugId === bugId).map((r) => r.at),
  ].map((at) => Date.parse(at));
  if (times.length === 0) {
    return 0;
  }
  const started = note<string>(ledger, facts.night, bugId, "started_at");
  const first = started === undefined ? Math.min(...times) : Date.parse(started);
  return Math.max(...times) - first;
}

function costAndTime(ledger: Ledger, facts: Facts): string[] {
  const out = [
    "## Cost and time",
    "",
    "Wall time runs from the bug's first step to its last record in the ledger, waits for the gate included.",
    "",
    COST_NOTE,
    "",
    "| Bug | Tirion runs | Estimated cost | Wall time |",
    "|---|---|---|---|",
  ];
  let micros = 0;
  let wall = 0;
  for (const bug of facts.bugs) {
    const runs = facts.runs.filter((r) => r.bugId === bug.id);
    const cost = runs.reduce((sum, r) => sum + r.costUsdMicros, 0);
    const ms = wallTimeMs(ledger, facts, bug.id);
    micros += cost;
    wall += ms;
    out.push(`| ${bug.id} | ${runs.length} | ${usd(cost)} | ${duration(ms)} |`);
  }
  out.push(`| **Total** | **${facts.runs.length}** | **${usd(micros)}** | **${duration(wall)}** |`, "");
  const ready = facts.bugs.filter((bug) => bug.state === "ready_for_review").length;
  out.push(`Cost per bug that reached ready_for_review: ${ready === 0 ? "none reached it" : `${usd(micros / ready)} (${usd(micros)} over ${ready})`}.`, "");
  return out;
}

function nightFacts(ledger: Ledger, facts: Facts): string[] {
  const events = listNightEvents(ledger, facts.night.id);
  const last = events.at(-1);
  const end = last?.kind === "end" ? last.at : "not ended cleanly yet (still running, or the last run was killed)";
  const sessions = new Set(facts.runs.map((r) => r.sessionId)).size;
  const pauses = listQuotaPauses(ledger, facts.night.id);
  const ender = pauses.find((pause) => pause.endsNight);
  const minutes = Math.round(pausedMs(pauses) / 60_000);
  const outside = outsideErrorCounts(ledger, facts.night.id);
  return [
    "## Night facts",
    "",
    `- Target: ${facts.night.target}`,
    `- Start: ${facts.night.startedAt}`,
    `- End: ${end}`,
    ...(facts.night.deadline === undefined ? [] : [`- Deadline: ${facts.night.deadline}`]),
    `- Base commit: \`${facts.night.baseSha}\``,
    `- Resumes after a crash: ${crashResumes(events)} (of ${events.filter((e) => e.kind === "resume").length} resumes in all)`,
    `- Tirion sessions run: ${sessions} (${facts.runs.length} launches)`,
    `- Model quota pauses: ${pauses.length} (${minutes} min paused)`,
    outsideErrorsLine(outside),
    skepticTotals(ledger, facts),
    ...(ender === undefined
      ? []
      : [`- Ended early: the model quota ran out at ${ender.at} and resets at ${ender.resetsAt}, after the night's stop time, so the night ended there`]),
    `- Status: ${facts.night.status}`,
    "",
    "Every number in this report is counted from the night ledger (`.omega/night.sqlite`) by code. No model wrote any of it.",
    "",
  ];
}

/** The night's outside errors (GitHub, SonarQube, git's network, a base's suite) by what they did (D43, D54). */
export function outsideErrorsLine(counts: Record<OutsideErrorKind, number>): string {
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
  if (total === 0) {
    return "- Outside errors: none";
  }
  const parts = [
    `${counts.retried} call(s) retried`,
    `${counts.deferred} bug deferral(s)`,
    `${counts.stopped} bug(s) stopped`,
    `${counts.mining} mining failure(s)`,
    `${counts.gate} gate check(s) failed`,
    `${counts.baseline} baseline error(s)`,
  ];
  return `- Outside errors: ${parts.join(", ")}`;
}

export function morningReportPath(nightId: string, runsDir = DEFAULT_RUNS_DIR): string {
  return join(runsDir, nightId, "morning-report.md");
}

/** Writes `runs/<night id>/morning-report.md` and returns its path. */
export function writeMorningReport(ledger: Ledger, nightId: string, runsDir?: string): string {
  const path = morningReportPath(nightId, runsDir);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, buildMorningReport(ledger, nightId));
  return path;
}
