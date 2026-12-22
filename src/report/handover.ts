import {
  bankHead,
  COST_NOTE,
  getBug,
  listBank,
  listBankFixes,
  listBankResults,
  listCarriedOver,
  listQuotaPauses,
  OUTSIDE_ERROR_KINDS,
  outsideErrorCounts,
  pausedMs,
  type BankStatus,
  type Bug,
  type Ledger,
  type OutsideErrorKind,
} from "../ledger/index.js";
import { FINAL_STATES } from "../bug/states.js";
import type { SkepticNote } from "../roles/skeptic.js";
import { DEFAULT_RUNS_DIR } from "../run-log.js";
import { backtestLane, type BacktestLane } from "./backtest-lane.js";
import { proofChecks, type Check, type Mark } from "./evidence.js";
import {
  clockTime,
  costOf,
  duration,
  loadFacts,
  nightSpan,
  note,
  notEnded,
  oneLine,
  reached,
  stopWords,
  usd,
  wallTimeMs,
  type Facts,
  type NightSpan,
} from "./facts.js";
import { html, prLink, type Html, type HtmlValue } from "./html.js";
import { latestScorecard } from "./latest-scorecard.js";
import { LEARNED_NOTE, learnedTonight, NOTHING_LEARNED, NOTHING_USED, usedTonight } from "./lessons.js";
import { groupStops } from "./stops.js";
import { CSS } from "./style.js";
import { timeline } from "./timeline.js";

/** What every section is built from. */
interface Page {
  ledger: Ledger;
  facts: Facts;
  span: NightSpan;
  /** The past bugs the backtest lane worked on during the night. */
  lane: BacktestLane;
  runsDir: string;
}

const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
const times = (n: number) => (n === 1 ? "once" : n === 2 ? "twice" : `${n} times`);
const ids = (bugs: readonly Bug[]) => bugs.map((bug) => bug.id).join(", ");

/** The night as one self-contained HTML page. Every fact comes from the ledger; no model writes any of it. */
export function buildHandover(ledger: Ledger, nightId: string, runsDir: string = DEFAULT_RUNS_DIR): string {
  const facts = loadFacts(ledger, nightId);
  const span = nightSpan(ledger, facts);
  const page: Page = { ledger, facts, span, lane: backtestLane(ledger, facts.night.target, span), runsDir };
  // The policy lets the page load and run nothing, in case any text ever got past the escaping.
  const document = html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Morning report: ${nightId}</title>
<style>`;
  return `${document}${CSS}</style>
</head>
<body>
<main>
${[theNight, wentWrong, needsYou, fixedUpstream, lessonsLearned, lessonsUsed, picture, trust, cost].map((section) => section(page)).join("\n")}
<footer>${footer(page)}</footer>
</main>
</body>
</html>
`;
}

const section = (id: string, title: string, ...body: HtmlValue[]): Html => html`<section id="${id}">\n<h2>${title}</h2>\n${body}\n</section>`;

/** Banked bugs whose test passes at upstream's head tonight. */
function passingUpstream({ ledger, facts }: Page) {
  const head = bankHead(ledger, facts.night.id);
  return head === undefined ? [] : listBankResults(ledger, facts.night.id, head).filter((r) => r.status === "fixed_upstream");
}

const isReady = (bug: Bug) => bug.state === "ready_for_review";

/** Whether any work on the bug started: it left the queue, or Tirion ran for it. */
const wasRead = (facts: Facts, bug: Bug) => bug.state !== "queued" || facts.runs.some((run) => run.bugId === bug.id);

function theNight(page: Page): Html {
  const { ledger, facts, span, lane } = page;
  const { night, bugs } = facts;
  const read = bugs.filter((bug) => wasRead(facts, bug)).length;
  const paused = pausedMs(listQuotaPauses(ledger, night.id));
  const kills = span.kills.length;
  const parts = [
    `${duration(span.end - span.start)}${span.ended ? "" : " so far"}`,
    `${plural(read, "bug")} read`,
    ...(read === bugs.length ? [] : [`${bugs.length - read} not reached`]),
    `${plural(bugs.filter(isReady).length, "fix", "fixes")} waiting for you`,
    `${passingUpstream(page).length} already fixed upstream`,
    ...(lane.scored === 0 ? [] : [`${plural(lane.scored, "past bug")} scored`]),
    ...(paused === 0 ? [] : [`paused ${duration(paused)} for the model quota`]),
    ...(kills === 0 ? [] : [`killed ${times(kills)}, resumed ${span.ended ? "cleanly" : times(kills)}`]),
    ...span.stops.map((stop) => `${stopWords(stop)}${stop.resumedAt === undefined ? "" : " UTC"}`),
  ];
  const until = span.ended ? `ended ${new Date(span.end).toISOString()}` : notEnded(span);
  return html`<header id="night">
<h1>While you slept</h1>
<p class="lead">${parts.join(" · ")}</p>
<p class="small">${night.target}, base <code>${night.baseSha.slice(0, 12)}</code>. Started ${night.startedAt}, ${until}. Night ${night.id}.</p>
</header>`;
}

const ERROR_WORDS: Readonly<Record<OutsideErrorKind, (n: number) => string>> = {
  retried: (n) => `${plural(n, "call")} retried`,
  deferred: (n) => `${plural(n, "bug step")} put off to a later pass`,
  stopped: (n) => `${plural(n, "bug")} stopped`,
  mining: (n) => `${plural(n, "failure")} finding backtest cases`,
  gate: (n) => `${plural(n, "gate check")} failed and tried again later`,
  baseline: (n) => `${plural(n, "baseline run")} that could not run`,
};

function wentWrong(page: Page): Html {
  const { ledger, facts } = page;
  const groups = groupStops(ledger, facts.bugs);
  const stopped = groups.reduce((sum, group) => sum + group.bugs.length, 0);
  const stops =
    stopped === 0
      ? html`<p>No bug was stopped.</p>`
      : html`<h3>${plural(stopped, "bug")} stopped, by reason</h3>
<table><thead><tr><th>Reason</th><th class="count">Count</th><th>Bugs</th></tr></thead><tbody>${groups.map((g) => html`<tr><td>${g.reason}</td><td>${g.bugs.length}</td><td>${ids(g.bugs)}</td></tr>`)}</tbody></table>
<details><summary>Every reason in full</summary><ul>${groups.flatMap((g) => g.bugs).map((bug) => html`<li><strong>${bug.id}</strong> ${oneLine(bug.title)}: ${oneLine(bug.stopReason ?? "")}</li>`)}</ul></details>`;
  const lines = [unfinishedLine(facts), outsideLine(page), killsLine(page.span), stopsLine(page.span), pausesLine(page), skepticLines(page), gateLine(facts)];
  return section("wrong", "What went wrong", stops, html`<ul>${lines.map((line) => (line === undefined ? undefined : html`<li>${line}</li>`))}</ul>`);
}

function unfinishedLine(facts: Facts): string | undefined {
  const open = facts.bugs.filter((bug) => !FINAL_STATES.includes(bug.state));
  return open.length === 0 ? undefined : `Not finished: ${open.map((bug) => `${bug.id} (${wasRead(facts, bug) ? bug.state : "not reached"})`).join(", ")}.`;
}

function outsideLine({ ledger, facts }: Page): string {
  const counts = outsideErrorCounts(ledger, facts.night.id);
  const seen = OUTSIDE_ERROR_KINDS.filter((kind) => counts[kind] > 0);
  return seen.length === 0
    ? "Outside errors (GitHub, SonarQube, the network, a base's own suite): none."
    : `Outside errors: ${seen.map((kind) => ERROR_WORDS[kind](counts[kind])).join(", ")}.`;
}

function killsLine({ kills, restarts }: NightSpan): string {
  const again = restarts.length === 0 ? "" : ` Started again ${times(restarts.length)} after a clean end.`;
  if (kills.length === 0) {
    return `Kills: none.${again}`;
  }
  return `Killed ${times(kills.length)}: ${kills.map((k) => `after ${clockTime(k.after)}, resumed ${clockTime(k.resumedAt)} UTC`).join("; ")}.${again}`;
}

/** A stop by a signal is somebody's choice, so it is never counted as a kill (D61). */
function stopsLine({ stops }: NightSpan): string | undefined {
  return stops.length === 0
    ? undefined
    : `Stopped on purpose ${times(stops.length)}: ${stops.map((stop) => `at ${clockTime(stop.at)}, ${stopWords(stop)}`).join("; ")} (UTC).`;
}

function pausesLine({ ledger, facts }: Page): string {
  const pauses = listQuotaPauses(ledger, facts.night.id);
  if (pauses.length === 0) {
    return "Model quota pauses: none.";
  }
  const at = (iso: string) => clockTime(Date.parse(iso));
  const each = pauses.map((p) => {
    if (p.endsNight) {
      return `${at(p.at)}, which ended the night because the quota came back too late (${at(p.resetsAt)})`;
    }
    return p.endedAt === undefined ? `${at(p.at)} until a planned ${at(p.resumeAt)}` : `${at(p.at)} to ${at(p.endedAt)}`;
  });
  return `Model quota pauses: ${pauses.length}, ${duration(pausedMs(pauses))} in all (${each.join("; ")} UTC).`;
}

function skepticLines({ ledger, facts }: Page): string {
  const notes = facts.bugs.flatMap((bug) => {
    const found = note<SkepticNote>(ledger, facts.night, bug.id, "skeptic");
    return found === undefined ? [] : [{ bug, found }];
  });
  const ran = notes.filter(({ found }) => found.skipped === undefined && found.rejected === undefined).length;
  const left = notes.filter(({ found }) => found.tests.some((t) => t.outcome === "regression")).map(({ bug }) => bug);
  const repaired = notes.filter(({ bug, found }) => found.sentBack === true && !left.includes(bug)).map(({ bug }) => bug);
  if (left.length + repaired.length === 0) {
    return `Skeptic regressions: none, in ${plural(ran, "fix", "fixes")} challenged.`;
  }
  const parts = [
    ...(repaired.length === 0 ? [] : [`${plural(repaired.length, "fix", "fixes")} sent back once and repaired (${ids(repaired)})`]),
    ...(left.length === 0 ? [] : [`${plural(left.length, "fix", "fixes")} with a regression left (${ids(left)})`]),
  ];
  return `Skeptic regressions, in ${plural(ran, "fix", "fixes")} challenged: ${parts.join(", ")}.`;
}

function gateLine(facts: Facts): Html | string {
  const failures = facts.events.filter((e) => e.to === "gate_failed");
  if (failures.length === 0) {
    return "Gate failures: none.";
  }
  return html`Gate failures: ${failures.length}.<ul>${failures.map((e) => html`<li>${e.bugId} at ${clockTime(Date.parse(e.at))} UTC: ${oneLine(e.reason ?? "no reason recorded")}</li>`)}</ul>`;
}

const MARKS: Readonly<Record<Mark, string>> = { yes: "✓ yes", no: "✗ no", not_run: "not run" };

const checkItem = ({ mark, what, detail }: Check): Html =>
  html`<li><span class="mark ${mark}">${MARKS[mark]}</span><span>${what}<span class="sub">${detail}</span></span></li>`;

function proofCard({ ledger, facts }: Page, bug: Bug): Html {
  const runs = facts.runs.filter((run) => run.bugId === bug.id);
  const state = isReady(bug) ? "Ready for your review." : `Not ready: ${bug.state}${bug.stopReason === undefined ? "" : `, ${oneLine(bug.stopReason)}`}.`;
  return html`<article class="card">
<h3>${oneLine(bug.title)}</h3>
<p>${prLink(facts.night.target, bug.prNumber as number)} for ${bug.id}. ${state}</p>
<ul class="checks">${proofChecks(ledger, facts, bug).map(checkItem)}</ul>
<p class="small">Took ${duration(wallTimeMs(ledger, facts, bug.id))}, waits included. Estimated cost ${usd(costOf(runs))} over ${plural(runs.length, "Tirion run")}.</p>
</article>`;
}

function needsYou(page: Page): Html {
  const { ledger, facts } = page;
  const withPr = facts.bugs.filter((bug) => bug.prNumber !== undefined);
  const cards = [...withPr.filter(isReady), ...withPr.filter((bug) => !isReady(bug))].map((bug) => proofCard(page, bug));
  const earlier = listCarriedOver(ledger, facts.night.id).flatMap((item) => {
    const bug = getBug(ledger, item.fromNight, item.bugId);
    return bug?.prNumber === undefined ? [] : [html`<li>${prLink(facts.night.target, bug.prNumber)} for ${item.bugId}, ${oneLine(item.title)}: ${oneLine(item.reason)}</li>`];
  });
  return section(
    "needs-you",
    "Needs you",
    cards.length === 0 ? html`<p>Nothing tonight: no pull request was opened.</p>` : cards,
    earlier.length === 0 ? undefined : html`<h3>Pull requests from earlier nights</h3><ul>${earlier}</ul>`,
  );
}

const BANK_WORDS: readonly (readonly [BankStatus, string])[] = [
  ["still_broken", "still broken"],
  ["fixed_upstream", "fixed upstream"],
  ["changed", "failing in another way"],
  ["cant_tell", "could not tell"],
];

function fixedUpstream(page: Page): Html {
  const { ledger, facts } = page;
  const { night } = facts;
  const title = "Already fixed upstream: candidates to close";
  const bank = listBank(ledger, night.target);
  const head = bankHead(ledger, night.id);
  if (head === undefined) {
    return section("fixed-upstream", title, html`<p>The bug bank was not rerun this night. It holds ${plural(bank.length, "test")}.</p>`);
  }
  const results = listBankResults(ledger, night.id, head);
  const counts = BANK_WORDS.map(([status, words]) => `${results.filter((r) => r.status === status).length} ${words}`).join(", ");
  const summary = html`<p>The bug bank reran ${results.length} of its ${plural(bank.length, "test")} at upstream's <code>${head.slice(0, 12)}</code>: ${counts}.</p>`;
  const passing = passingUpstream(page);
  if (passing.length === 0) {
    return section("fixed-upstream", title, summary, html`<p>None tonight: no banked test passes there.</p>`);
  }
  const entries = new Map(bank.map((entry) => [entry.bugId, entry]));
  const fixes = new Map(listBankFixes(ledger, night.id).map((fix) => [fix.bugId, fix]));
  const rows = passing.map(({ bugId }) => {
    const fix = fixes.get(bugId);
    const commit =
      fix?.found === true
        ? html`<td><code>${(fix.sha ?? "").slice(0, 12)}</code> ${oneLine(fix.subject ?? "")}</td><td>${(fix.date ?? "").slice(0, 10)}</td>`
        : html`<td>not found: ${oneLine(fix?.reason ?? "not bisected yet (out of time)")}</td><td></td>`;
    return html`<tr><td>upstream issue ${entries.get(bugId)?.issue ?? bugId}</td>${commit}</tr>`;
  });
  return section("fixed-upstream", title, summary, html`<table><thead><tr><th>Report</th><th>Fixed by, from git bisect</th><th>Date</th></tr></thead><tbody>${rows}</tbody></table>`);
}

function lessonsLearned({ ledger, facts }: Page): Html {
  const lines = learnedTonight(ledger, facts.night.id);
  const title = "Lessons learned tonight";
  if (lines.length === 0) {
    return section("lessons", title, html`<p>${NOTHING_LEARNED}</p>`);
  }
  const rows = lines.map(
    (l) => html`<tr><td>${l.content}</td><td>${l.role}</td><td>${l.isNew ? "new" : "refreshed"}</td><td>${l.seen}</td><td>${l.bugs.join(", ")}</td></tr>`,
  );
  return section(
    "lessons",
    title,
    html`<p>${LEARNED_NOTE}</p>
<table><thead><tr><th>Lesson</th><th>For</th><th>Tonight</th><th class="count">Times seen</th><th>Bugs</th></tr></thead><tbody>${rows}</tbody></table>`,
  );
}

function lessonsUsed({ ledger, facts }: Page): Html {
  const prompts = usedTonight(ledger, facts.night.id);
  const items = prompts.map(
    (p) => html`<li>${p.bugId}, step <code>${p.step}</code>, prompt <code>${p.prompt}</code>:<ul>${p.lessons.map((l) => html`<li>${l.content}</li>`)}</ul></li>`,
  );
  return section("lessons-used", "Lessons used", prompts.length === 0 ? html`<p>${NOTHING_USED}</p>` : html`<ul>${items}</ul>`);
}

const picture = ({ ledger, facts, span, lane }: Page): Html => section("picture", "The night as a picture", timeline(ledger, facts, span, lane));

function trust({ facts, runsDir }: Page): Html {
  const target = facts.night.target.replace(/^backtest:/, "");
  const card = latestScorecard(runsDir, target);
  const title = "How far to trust this";
  if (card === undefined) {
    return section("trust", title, html`<p>There is no backtest scorecard for ${target} yet, so there is no track record to show.</p>`);
  }
  const { matches, agrees, distinct } = card;
  const record =
    distinct === undefined
      ? html`<p>On ${plural(card.attempted, "past bug")} the maintainers had already fixed, our fix matches the maintainers' hidden tests in <strong>${matches.count} of ${matches.of}</strong>, and our test passes on their fix in <strong>${agrees.count} of ${agrees.of}</strong>.</p>`
      : html`<p>On ${plural(card.attempted, "past bug")} the maintainers had already fixed with ${plural(distinct.count, "distinct fix", "distinct fixes")}, our fix matches the maintainers' hidden tests in <strong>${distinct.matches.count} of ${distinct.matches.of}</strong> distinct fixes, and our test passes on their fix in <strong>${agrees.count} of ${agrees.of}</strong> bugs.</p>
<p>Some of these bugs share one maintainers' fix, and so the same hidden tests. Each fix counts once, as a match only when every graded bug of it matches; per bug, it is ${matches.count} of ${matches.of}.</p>`;
  return section(
    "trust",
    title,
    html`${record}
<p class="small"><a href="../${card.dir}/scorecard.md">The full scorecard</a>, from ${card.startedAt.slice(0, 10)}. Small numbers swing a lot, and the model may have seen some of those fixes in training.</p>`,
  );
}

function cost({ facts }: Page): Html {
  const total = costOf(facts.runs);
  const per = (bugs: readonly Bug[], none: string) => (bugs.length === 0 ? none : `${usd(total / bugs.length)} (${usd(total)} over ${bugs.length})`);
  return section(
    "cost",
    "What it cost",
    html`<ul>
<li>Tirion runs: ${facts.runs.length}</li>
<li>Total estimated cost: ${usd(total)}</li>
<li>Cost per fixed bug, where the fix passed our own checks: ${per(facts.bugs.filter((bug) => reached(facts, bug.id, "fixed")), "no bug was fixed")}</li>
<li>Cost per fix waiting for you, past CI and SonarQube: ${per(facts.bugs.filter(isReady), "none got there")}</li>
</ul>
<p class="small">${COST_NOTE}</p>`,
  );
}

const footer = ({ facts }: Page): Html =>
  html`Code built this page from the night ledger, and code decided every number and status in it; no model wrote any of it. Titles are quoted from the bug reports. Stop reasons, symptoms and open questions are quoted from the crew's records, where some of the words are a model's. The same night in Markdown, with each case file: <a href="morning-report.md">morning-report.md</a>. Night status: ${facts.night.status}.`;
