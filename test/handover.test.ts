import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  closeLedger,
  enqueueBugs,
  finishNight,
  keepBankHead,
  moveBug,
  recordCarriedOver,
  recordNightEvent,
  recordOutsideError,
  recordQuotaPause,
  recordTirionRun,
  setNote,
  startOrResumeNight,
} from "../src/ledger/index.js";
import { buildHandover } from "../src/report/handover.js";
import { commitLink, escapeHtml, html, prLink } from "../src/report/html.js";
import { latestScorecard } from "../src/report/latest-scorecard.js";
import { writeMorningReport } from "../src/report/report.js";
import { THEMES } from "../src/report/style.js";
import { placeLabels, STEPS, ticks } from "../src/report/timeline.js";
import { BASE, CULPRIT, fullNight, HEAD, HOSTILE, openNight, TARGET, type FixtureNight } from "./fakes/handover-night.js";
import { tempDir } from "./helpers.js";

let temp: ReturnType<typeof tempDir>;
let night: FixtureNight;
let runsDir: string;

beforeEach(() => {
  temp = tempDir("handover-");
  runsDir = join(temp.dir, "runs");
});

afterEach(() => {
  closeLedger(night.ledger);
  temp.remove();
});

const full = () => (night = fullNight(join(temp.dir, "night.sqlite")));
const open = (target?: string) => (night = openNight(join(temp.dir, "night.sqlite"), target));
const page = () => buildHandover(night.ledger, night.nightId, runsDir);

/** One section's HTML. */
const part = (report: string, id: string) => report.slice(report.indexOf(`id="${id}"`), report.indexOf("</section>", report.indexOf(`id="${id}"`)));
/** What a reader sees: tags dropped, spaces joined. */
const words = (text: string) => text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
/** The proof card of one PR. */
const card = (report: string, pr: number) => report.split("<article").find((c) => c.includes(`PR #${pr}<`)) ?? "";
/** A card's checklist as `mark: what (detail)` lines. */
const checks = (text: string) =>
  [...text.matchAll(/<li><span class="mark (\w+)">[^<]*<\/span><span>([^<]*)<span class="sub">(.*?)<\/span><\/span><\/li>/gs)].map((m) => `${m[1]}: ${m[2]} (${words(m[3] as string).trim()})`);

function scorecard(dir: string, card: unknown): void {
  mkdirSync(join(runsDir, dir), { recursive: true });
  writeFileSync(join(runsDir, dir, "scorecard.json"), typeof card === "string" ? card : JSON.stringify(card));
}
const scored = (startedAt: string, matches: number, target = `backtest:${TARGET}`) => ({
  target,
  startedAt,
  totals: { attempted: 10, matches: { count: matches, of: 7 }, ourTestAgrees: { count: 6, of: 8 } },
});

describe("the handover page", () => {
  it("has every section, in order, after the night in one line", () => {
    full();
    const report = page();
    const found = [...report.matchAll(/<(?:header|section) id="([\w-]+)"/g)].map((m) => m[1]);
    expect(found).toEqual(["night", "wrong", "needs-you", "fixed-upstream", "lessons", "lessons-used", "picture", "trust", "cost"]);
    expect(report).toContain(
      '<p class="lead">8h 02m · 5 bugs read · 1 not reached · 1 fix waiting for you · 2 already fixed upstream · paused 3h 45m for the model quota · killed once, resumed cleanly</p>',
    );
  });

  it("is one self-contained file: no script, no outside file, and links only to the fork and runs/", () => {
    full();
    scorecard("backtest-2026-12-20", scored("2026-12-20T00:00:00Z", 4));
    const report = page();
    expect(report).toContain("default-src 'none'");
    expect(report).not.toMatch(/<script|<link|<img|<iframe|@import|\bsrc=|url\((?!#)/i);
    const links = [...report.matchAll(/href="([^"]*)"/g)].map((m) => m[1] as string);
    expect(links.length).toBeGreaterThan(4);
    expect(links.filter((l) => !l.startsWith(`https://github.com/${TARGET}/`)).sort((a, b) => a.length - b.length)).toEqual(["morning-report.md", "../backtest-2026-12-20/scorecard.md"]);
  });

  it("escapes hostile text from reports, commits and the Skeptic everywhere it appears", () => {
    full();
    const report = page();
    expect(report).toContain("&lt;script&gt;alert(1)&lt;/script&gt; &quot;onmouseover=alert(2) x=&#39;");
    expect(report).toContain("Speed up &lt;the&gt; parser");
    expect(report).toContain("a &lt;b&gt;tab&lt;/b&gt; in the string");
    expect(report).toContain("Fix the &lt;parser&gt;");
    expect(report).toContain("GitHub is &lt;down&gt;");
    expect(report).not.toMatch(/<script|<b>|<the>|<parser>|<down>|"onmouseover/);
    // No tag on the page carries an event handler.
    expect(report.match(/<[a-z][^>]*\son\w+\s*=/i)).toBeNull();
  });

  it("says what went wrong: stops by reason, outside errors, the kill, the pause, the Skeptic and the gate", () => {
    full();
    const wrong = part(page(), "wrong");
    expect(wrong).toContain("<td>Triage: not a bug</td><td>2</td><td>black-103, black-104</td>");
    expect(wrong).toContain("<td>No fix passed the checks</td><td>1</td><td>black-102</td>");
    expect(wrong).toContain("<td>An outside error that did not go away</td><td>1</td><td>black-105</td>");
    expect(wrong).toContain("Not finished: black-106 (not reached).");
    expect(wrong).toContain("Outside errors: 2 calls retried, 1 bug stopped.");
    expect(wrong).toContain("Killed once: after 22:04, resumed 22:10 UTC.");
    expect(wrong).toContain("Model quota pauses: 1, 3h 45m in all (23:30 to 03:15 UTC).");
    expect(wrong).toContain("Skeptic regressions, in 1 fix challenged: 1 fix sent back once and repaired (black-101).");
    expect(wrong).toContain("black-102 at 04:25 UTC: SonarQube quality gate failed: new_coverage");
  });

  it("gives each PR a proof card, the ready ones first, with the evidence the ledger holds", () => {
    full();
    const needs = part(page(), "needs-you");
    expect(needs.indexOf("PR #7")).toBeLessThan(needs.indexOf("PR #8"));
    const ready = card(needs, 7);
    expect(ready).toContain(`href="https://github.com/${TARGET}/pull/7"`);
    expect(ready).toContain("Ready for your review.");
    expect(ready).toContain("Took 1h 38m, waits included. Estimated cost $0.7500 over 1 Tirion run.");
    expect(ready).toContain(`href="https://github.com/${TARGET}/commit/${CULPRIT}"`);
    const marks = checks(ready);
    expect(marks).toHaveLength(9);
    expect(marks.every((m) => m.startsWith("yes: "))).toBe(true);
    expect(marks[2]).toContain("(400 passed and 2 failed at the base)");
    expect(marks[3]).toContain("the fix is behind Preview");
    expect(marks[4]).toContain("2 tests: 1 extra proof, 1 gap, 0 regressions; sent the fix back to the Fixer once");
    expect(marks[6]).toContain("also fixes upstream issue 13");
    expect(marks[8]).toBe("yes: The SonarQube quality gate passed (new-code coverage 92.5%)");

    const failed = card(needs, 8);
    expect(failed).toContain("Not ready: stopped, fix: fix rejected after 3 tries.");
    expect(checks(failed).slice(3)).toEqual([
      "not_run: Stable output is unchanged, or the fix is behind Preview (this check is for style bugs and stable-style regressions only)",
      "not_run: The Skeptic tried to break the fix, and could not (skipped (--no-skeptic))",
      "yes: The commit that caused it is known, or it was always broken (always broken, as far back as we looked: it fails at 22.1.0 too)",
      "not_run: Checked against the other banked bugs (no other banked test was run for it)",
      "yes: CI is green on the pull request (at bbbbbbbbbbbb)",
      "no: The SonarQube quality gate passed (SonarQube quality gate failed: new_coverage; new-code coverage 40.0%)",
    ]);
  });

  it("lists banked bugs fixed upstream as plain text, with the bank's counts", () => {
    full();
    const fixed = part(page(), "fixed-upstream");
    expect(words(fixed)).toContain("The bug bank reran 3 of its 3 tests at upstream's eeeeeeeeeeee : 1 still broken, 2 fixed upstream, 0 failing in another way, 0 could not tell.");
    expect(fixed).toContain("<td>upstream issue 11</td><td><code>dddddddddddd</code> Fix the &lt;parser&gt;</td><td>2026-12-01</td>");
    expect(fixed).toContain("<td>upstream issue 12</td><td>not found: not bisected yet (out of time)</td>");
    expect(fixed).not.toMatch(/href|#\d/);
  });

  it("adds up the cost, per fixed bug and per fix that waits", () => {
    full();
    const cost = part(page(), "cost");
    expect(cost).toContain("Tirion runs: 2");
    expect(cost).toContain("Total estimated cost: $1.0000");
    expect(cost).toContain("passed our own checks: $0.5000 ($1.0000 over 2)");
    expect(cost).toContain("past CI and SonarQube: $1.0000 ($1.0000 over 1)");
  });

  it("is written beside the Markdown report", () => {
    full();
    const path = writeMorningReport(night.ledger, night.nightId, runsDir);
    expect(path).toBe(join(runsDir, night.nightId, "morning-report.md"));
    expect(readFileSync(join(runsDir, night.nightId, "morning-report.html"), "utf8")).toBe(page());
  });
});

describe("an empty night", () => {
  it("says in one plain line each that nothing happened", () => {
    open("octocat/empty");
    recordNightEvent(night.ledger, night.nightId, "start");
    night.at(3);
    recordNightEvent(night.ledger, night.nightId, "end");
    const report = page();
    expect(report).toContain('<p class="lead">3m 00s · 0 bugs read · 0 fixes waiting for you · 0 already fixed upstream</p>');
    for (const line of [
      "No bug was stopped.",
      "Outside errors (GitHub, SonarQube, the network, a base&#39;s own suite): none.",
      "Kills: none.",
      "Model quota pauses: none.",
      "Skeptic regressions: none, in 0 fixes challenged.",
      "Gate failures: none.",
      "Nothing tonight: no pull request was opened.",
      "The bug bank was not rerun this night. It holds 0 tests.",
      "No bug was worked on, so there is nothing to draw.",
      "There is no backtest scorecard for octocat/empty yet",
      "no bug was fixed",
      "none got there",
    ]) {
      expect(report).toContain(line);
    }
    expect(report).not.toMatch(/Not finished|<svg|NaN|undefined|Infinity/);
    expect(() => buildHandover(night.ledger, "no-such-night")).toThrow("night no-such-night is not in the ledger");
  });
});

describe("proof cards with less evidence", () => {
  /** A bug at `pr_open` with PR 9 and nothing but the push behind it. */
  function pushedBug(target?: string): void {
    open(target);
    night.queue("x-1");
    night.walk("x-1", ["triaged", "reproduced", "verified", "fixed", "pr_open"]);
    night.pushed("x-1", 9);
  }
  const note = (key: Parameters<typeof setNote>[3], value: unknown) => setNote(night.ledger, night.nightId, "x-1", key, value);
  const marks = () => checks(card(page(), 9));

  it("marks a check the ledger has no result for as not run", () => {
    pushedBug();
    expect(marks().slice(2)).toEqual([
      "yes: The full suite matches the baseline (no new failure, and no fewer passing tests)",
      "not_run: Stable output is unchanged, or the fix is behind Preview (this check is for style bugs and stable-style regressions only)",
      "not_run: The Skeptic tried to break the fix, and could not (did not run for this bug)",
      "not_run: The commit that caused it is known, or it was always broken (the Locator did not run)",
      "not_run: Checked against the other banked bugs (no other banked test was run for it)",
      "not_run: CI is green on the pull request (no result in the ledger)",
      "not_run: The SonarQube quality gate passed (no result in the ledger)",
    ]);
  });

  it("claims nothing for a PR with no frozen test or fix behind it", () => {
    open();
    night.queue("x-1");
    night.ledger.db.prepare("UPDATE bugs SET pr_number = 9").run();
    note("triage", { kind: "bug", reason: "", area: "style" });
    expect(marks()).toHaveLength(9);
    expect(marks().every((m) => m.startsWith("not_run: "))).toBe(true);
  });

  it("leaves the Preview line out for a target without a preview style", () => {
    pushedBug("ayushks1ngh/packaging");
    const report = page();
    expect(checks(card(report, 9))).toHaveLength(8);
    expect(report).not.toMatch(/black|Preview/);
    expect(report).toContain('href="https://github.com/ayushks1ngh/packaging/pull/9"');
  });

  it("shows a Skeptic regression as a no, and an unfinished or rejected challenge as not run", () => {
    pushedBug();
    const tests = [{ testId: "p::a", intent: "a", outcome: "regression" }];
    note("skeptic", { path: "p", tests });
    expect(marks()[4]).toMatch(/^not_run: .*the challenge did not finish/);
    note("skeptic", { path: "p", tests, sentBack: true, done: true });
    expect(marks()[4]).toMatch(/^no: .*1 regression; sent the fix back/);
    expect(page()).toContain("1 fix with a regression left (x-1)");
    note("skeptic", { path: "p", tests: [], rejected: "wrote no file", done: true });
    expect(marks()[4]).toMatch(/^not_run: .*answer rejected/);
  });

  it("does not call a bug always broken when the Locator could not tell", () => {
    pushedBug();
    note("locate", { located: false, reason: "not a regression: no release tag to compare with" });
    expect(marks()[5]).toMatch(/^no: .*no commit named: not a regression: no release tag/);
  });

  it("describes a stable-style regression, and a bank check that found nothing more", () => {
    pushedBug();
    note("triage", { kind: "bug", reason: "", area: "regression" });
    note("also_fixes", []);
    night.banked(13, "still_broken", BASE);
    expect(marks()[3]).toMatch(/^yes: .*a regression fix/);
    expect(marks()[6]).toMatch(/^yes: .*it also fixes none of those checked, and breaks none/);
  });

  it("reads CI and the gate for the PR's head only, not from an earlier round", () => {
    pushedBug();
    note("ci_passed", { sha: HEAD });
    note("gate_result", { sha: HEAD, status: "ERROR", newCoverage: "40.0" });
    night.walk("x-1", [["gate_failed", "CI failed: job tests ended failure"]]);
    note("ci_passed", { sha: "0".repeat(40) });
    expect(marks()[7]).toMatch(/^no: .*CI failed: job tests/);
    night.walk("x-1", ["fixed", "pr_open"]);
    note("head_sha", "9".repeat(40));
    expect(marks().slice(7).every((m) => m.startsWith("not_run: "))).toBe(true);
    night.walk("x-1", ["gate_passed"]);
    expect(marks()[8]).toContain("yes: The SonarQube quality gate passed (new-code coverage is not in the ledger)");
    note("gate_result", { sha: "9".repeat(40), status: "OK" });
    expect(marks()[8]).toContain("SonarQube gave no new-code coverage");
  });

  it("shows a timeout as a no", () => {
    pushedBug();
    night.walk("x-1", [["stopped", "SonarQube timed out: no analysis of the PR's head commit"]]);
    expect(marks()[8]).toMatch(/^no: .*SonarQube timed out/);
    expect(part(page(), "wrong")).toContain("CI or SonarQube timed out");
  });

  it("lists PRs carried over from an earlier night", () => {
    pushedBug();
    finishNight(night.ledger, night.nightId);
    const later = startOrResumeNight(night.ledger, TARGET, BASE).night.id;
    recordCarriedOver(night.ledger, later, [
      { bugId: "x-1", title: "Old <bug>", fromNight: night.nightId, reason: "fork PR #9 waiting for a person" },
      { bugId: "x-2", title: "No PR", fromNight: night.nightId, reason: "stopped" },
    ]);
    const needs = part(buildHandover(night.ledger, later, runsDir), "needs-you");
    expect(words(needs)).toContain("PR #9 for x-1, Old &lt;bug&gt;: fork PR #9 waiting for a person");
    expect(needs).not.toContain("x-2");
  });
});

describe("what went wrong, by reason", () => {
  it("puts every kind of stop in a group of its own", () => {
    open();
    const reasons: Record<string, string> = {
      a: "triage: needs_info: vague",
      b: "triage: new_kind: x",
      c: "verify: reproduction rejected",
      d: "locate: no verified reproduction in the ledger",
      e: "Skeptic found a regression: p::a",
      f: "challenge: no frozen test",
      g: "gate failed 3 times",
      h: "gate: no PR number",
      i: "error: boom",
      j: "error: the full suite could not run at the base",
    };
    for (const [id, reason] of Object.entries(reasons)) {
      night.queue(id);
      night.walk(id, [["stopped", reason]]);
    }
    recordOutsideError(night.ledger, night.nightId, "baseline", "exit 3", "j");
    const groups = [...part(page(), "wrong").matchAll(/<td>([^<]*)<\/td><td>1<\/td><td>(\w)<\/td>/g)].map((m) => `${m[2]} ${m[1]}`);
    expect(groups).toEqual([
      "a Triage: the report needs more information",
      "b Triage: another reason",
      "c The reproduction was not verified",
      "d The search for the commit could not start",
      "e The Skeptic found a regression",
      "f The Skeptic&#39;s challenge could not start",
      "g The gate failed too many times",
      "h The gate could not be checked",
      "i An error in the crew&#39;s own run",
      "j The full suite could not run at the base (an outside error)",
    ]);
  });
});

describe("the timeline", () => {
  it("draws a row per bug, the pause as a labelled band, the kill in red and the resume in green", () => {
    full();
    const picture = part(page(), "picture");
    const svg = picture.slice(picture.indexOf('<svg class="night"'), picture.indexOf("</svg>"));
    expect([...svg.matchAll(/<text class="row" x="0"[^>]*>([^<]*)</g)].map((m) => m[1])).toEqual([101, 102, 103, 104, 105, 106].map((n) => `black-${n}`));
    expect(svg.match(/class="band"/g)).toHaveLength(1);
    expect(svg.match(/<line class="kill"/g)).toHaveLength(1);
    expect(svg.match(/<line class="resume"/g)).toHaveLength(1);
    expect(svg).toContain("✕ killed after 22:04");
    expect(svg).toContain("▶ resumed 22:10");
    expect(svg).toContain("▨ quota pause 23:30–03:15");
    expect(svg).toContain("not reached");
    // 23:30 is 120 of 482 minutes in, on an axis from 150 to 836.
    expect(svg).toContain('<rect class="band" x="320.8"');
    expect(svg).toContain("<title>locate, 22:25 to 22:40 UTC (15m 00s)</title>");
    expect(picture).toContain("locate, then fix 03:51–04:03");
    expect(picture).toContain("fix after a failed gate 04:25–04:35");
  });

  it("draws work that has not finished, an open pause and a restart after a clean end", () => {
    open();
    const { ledger, nightId } = night;
    recordNightEvent(ledger, nightId, "start");
    night.queue("a-very-long-bug-id-that-does-not-fit");
    night.queue("gate");
    night.walk("gate", ["triaged", "reproduced", "verified", "fixed", "pr_open"]);
    recordNightEvent(ledger, nightId, "end");
    night.at(40);
    recordNightEvent(ledger, nightId, "resume");
    night.at(50);
    night.run("a-very-long-bug-id-that-does-not-fit", "triage", 1);
    recordQuotaPause(ledger, nightId, { resetsAt: "2026-12-20T23:28:00.000Z", resumeAt: "2026-12-20T23:30:00.000Z" });
    const report = page();
    expect(report).toContain("50m 00s so far · 2 bugs read");
    expect(report).toContain("not ended cleanly yet");
    expect(report).toContain("Kills: none. Started again once after a clean end.");
    expect(report).toContain("22:20 until a planned 23:30");
    expect(report).toContain("quota pause 22:20–23:30 (planned)");
    expect(report).toContain("a-very-long-bug-id-…");
    expect(report).toContain("CI and gate 21:55–22:20");
  });

  it("counts a kill that was resumed but has not ended, and a pause that ended the night", () => {
    open();
    const { ledger, nightId } = night;
    recordNightEvent(ledger, nightId, "start");
    night.at(10);
    recordNightEvent(ledger, nightId, "resume");
    night.at(20);
    recordNightEvent(ledger, nightId, "resume");
    recordQuotaPause(ledger, nightId, { resetsAt: "2026-12-21T09:00:00.000Z", resumeAt: "2026-12-21T09:02:00.000Z", endsNight: true });
    keepBankHead(ledger, nightId, TARGET, "e".repeat(40));
    const report = page();
    expect(report).toContain("killed twice, resumed twice");
    expect(report).toContain("21:50, which ended the night because the quota came back too late (09:00)");
    expect(report).not.toContain("▨ quota pause");
    expect(report).toContain("None tonight: no banked test passes there.");
  });

  it("draws a stop on purpose apart from a kill, with the signal and the resume", () => {
    open();
    const { ledger, nightId } = night;
    recordNightEvent(ledger, nightId, "start");
    night.at(30);
    recordNightEvent(ledger, nightId, "stopped", "SIGINT");
    let report = page();
    expect(report).toContain("30m 00s so far · 0 bugs read · 0 fixes waiting for you · 0 already fixed upstream · stopped by SIGINT, not resumed yet</p>");
    expect(report).toContain("not ended yet: stopped by SIGINT at 2026-12-20T22:00:00.000Z, not resumed yet");
    night.at(31);
    recordNightEvent(ledger, nightId, "resume");
    night.at(50);
    recordNightEvent(ledger, nightId, "resume");
    night.at(60);
    recordNightEvent(ledger, nightId, "end");
    report = page();
    expect(report).toContain("killed once, resumed cleanly · stopped by SIGINT, resumed 22:01 UTC</p>");
    expect(report).toContain("Killed once: after 22:01, resumed 22:20 UTC.");
    expect(report).toContain("Stopped on purpose once: at 22:00, stopped by SIGINT, resumed 22:01 (UTC).");
    const picture = part(report, "picture");
    expect(picture).toContain("■ stopped by SIGINT, resumed 22:01</text>");
    expect(picture).toContain("✕ killed after 22:01</text>");
    expect(picture.match(/<line class="stop"/g)).toHaveLength(1);
    expect(picture.match(/<line class="kill"/g)).toHaveLength(1);
    expect(picture.match(/<line class="resume"/g)).toHaveLength(2);
    expect(picture).toContain("Kills: 1. Stops on purpose: 1. Resumes: 2.");
  });

  it("keeps a later night's work on an old PR out of this night's picture", () => {
    open();
    night.queue("gate");
    night.walk("gate", ["triaged", "reproduced", "verified", "fixed", "pr_open"]);
    recordNightEvent(night.ledger, night.nightId, "start");
    recordNightEvent(night.ledger, night.nightId, "end");
    night.at(3000);
    night.walk("gate", ["gate_passed", "ready_for_review"]);
    const report = page();
    expect(report).toContain("25m 00s · 1 bug read");
    expect(report).toContain("CI and gate 21:55–21:55");
    expect(report).not.toContain("gate comment");
  });

  it("stacks labels that would overlap and keeps them inside the picture", () => {
    const at = (x: number) => ({ x, text: "0123456789", css: "" });
    const placed = placeLabels([at(10), at(20), at(300), at(859)]);
    expect(placed.map((l) => l.lane)).toEqual([0, 1, 0, 0]);
    expect((placed[3] as { x: number }).x).toBeCloseTo(784);
  });

  it("puts at most 9 round times on the axis, however long the night", () => {
    const hour = 3_600_000;
    for (const hours of [0.05, 1, 8, 30, 400]) {
      const found = ticks(0, hours * hour);
      expect(found.length).toBeGreaterThan(1);
      expect(found.length).toBeLessThanOrEqual(9);
    }
    expect(ticks(hour / 2, 4 * hour)).toEqual([1, 2, 3, 4].flatMap((h) => [h * hour - hour / 2, h * hour]));
  });

  it("has colours that pass WCAG AA in light and dark, and never tells steps apart by colour alone", () => {
    const channel = (hex: string, i: number) => {
      const v = parseInt(hex.slice(i, i + 2), 16) / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    };
    const light = (hex: string) => 0.2126 * channel(hex, 1) + 0.7152 * channel(hex, 3) + 0.0722 * channel(hex, 5);
    const contrast = (a: string, b: string) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05);
    for (const theme of Object.values(THEMES)) {
      for (const text of [theme.ink, theme.muted, theme.link, theme.good, theme.bad, theme.pause]) {
        expect(contrast(text, theme.bg)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(text, theme.card)).toBeGreaterThanOrEqual(4.5);
      }
      for (const step of Object.values(STEPS)) {
        expect(contrast(step.colour, theme.bg)).toBeGreaterThanOrEqual(3);
        expect(contrast(step.colour, "#ffffff")).toBeGreaterThanOrEqual(4.5);
      }
    }
    const steps = Object.values(STEPS);
    expect(new Set(steps.map((s) => s.letter)).size).toBe(steps.length);
    expect(new Set(steps.map((s) => s.pattern)).size).toBe(steps.length);
  });
});

describe("the backtest lane in the picture", () => {
  type Steps = Parameters<FixtureNight["walk"]>[1];
  const FIXED: Steps = ["triaged", "reproduced", "verified", "fixed"];
  const iso = (minutes: number) => new Date(Date.parse("2026-12-20T21:30:00.000Z") + minutes * 60_000).toISOString();
  const answer = (verdict: string, detail = "") => ({ verdict, detail, oracle: [], ourTestAgrees: "n/a", agreeDetail: "" });

  /** Opens a backtest night in the live night's ledger; `bug` works one past bug from `from`, a state every `each` minutes. */
  function backtest() {
    const { ledger } = night;
    const { id } = startOrResumeNight(ledger, `backtest:${TARGET}`, "history").night;
    recordNightEvent(ledger, id, "start");
    const bug = (name: string, from: number, states: Steps, score?: unknown, title = name) => {
      enqueueBugs(ledger, id, [{ id: name, title }]);
      let minutes = from;
      night.at(minutes);
      setNote(ledger, id, name, "started_at", iso(minutes));
      for (const step of states) {
        minutes += 5;
        night.at(minutes);
        const [to, reason] = typeof step === "string" ? [step, undefined] : step;
        moveBug(ledger, id, name, to, reason);
      }
      if (score !== undefined) {
        night.at(minutes + 2);
        setNote(ledger, id, name, "score", score);
      }
    };
    return { id, bug };
  }

  const live = () => {
    open();
    recordNightEvent(night.ledger, night.nightId, "start");
    night.queue("black-1");
    night.walk("black-1", [["stopped", "triage: not_bug: fine"]], 3);
  };
  const end = (minutes: number) => {
    night.at(minutes);
    recordNightEvent(night.ledger, night.nightId, "end");
  };
  const svgOf = (report: string) => report.slice(report.indexOf('<svg class="night"'), report.indexOf("</svg>", report.indexOf('<svg class="night"')));
  /** The table's lines under the backtest heading, as `bug | steps | result`. */
  const tableOf = (report: string) => {
    const picture = part(report, "picture");
    return [...picture.slice(picture.indexOf('scope="rowgroup"')).matchAll(/<tr><th scope="row">(.*?)<\/th><td>(.*?)<\/td><td>(.*?)<\/td><\/tr>/g)].map((m) => m.slice(1).join(" | "));
  };

  it("draws the past bugs in a group of their own, with the scorer's answer, in the picture, the table and the header", () => {
    live();
    const { bug } = backtest();
    bug("bt-1", 10, FIXED, answer("matches maintainers"), HOSTILE);
    bug("bt-2", 40, FIXED, answer("differs"));
    bug("bt-3", 70, [["stopped", "triage: not_bug: fine"]], answer("no fix"));
    bug("bt-4", 80, FIXED, answer("cannot score", "our fix's diff does not apply at the base: x"));
    bug("bt-5", 110, ["triaged"]);
    bug("bt-6", 118, []);
    end(120);
    const report = page();
    expect(report).toContain('<p class="lead">2h 00m · 1 bug read · 0 fixes waiting for you · 0 already fixed upstream · 4 past bugs scored</p>');
    const svg = svgOf(report);
    expect([...svg.matchAll(/<text class="(?:row|group-name)" x="0"[^>]*>([^<]*)</g)].map((m) => m[1])).toEqual([
      "black-1",
      "Backtest lane (past bugs, hidden scorer)",
      ...[1, 2, 3, 4, 5, 6].map((n) => `bt-${n}`),
    ]);
    expect([...svg.matchAll(/<text class="row halo"[^>]*>([^<]*)</g)].map((m) => m[1])).toEqual(["×", "✓", "≠", "×", "?", "started"]);
    expect(svg).toContain("<title>fix, 21:55 to 22:00 UTC (5m 00s)</title>");
    expect(svg).toContain(STEPS.fix.colour);
    expect(svg).toContain("&lt;script&gt;alert(1)");
    expect(report).not.toMatch(/<script|"onmouseover/);
    // Every row is inside the picture.
    const height = Number(/viewBox="0 0 860 (\d+)"/.exec(svg)?.[1]);
    expect(Math.max(...[...svg.matchAll(/ y="([\d.]+)"/g)].map((m) => Number(m[1])))).toBeLessThan(height);
    expect(tableOf(report)).toEqual([
      "bt-1 | triage 21:40–21:45, reproduce 21:45–21:50, verify 21:50–21:55, fix 21:55–22:00 | ✓ matches maintainers",
      "bt-2 | triage 22:10–22:15, reproduce 22:15–22:20, verify 22:20–22:25, fix 22:25–22:30 | ≠ differs",
      "bt-3 | triage 22:40–22:45 | × stopped",
      "bt-4 | triage 22:50–22:55, reproduce 22:55–23:00, verify 23:00–23:05, fix 23:05–23:10 | ? no answer from the scorer: cannot score",
      "bt-5 | triage 23:20–23:25 | not scored yet",
      "bt-6 | started | not scored yet",
    ]);
    expect(part(report, "picture")).toContain("? means the scorer could not tell");
  });

  it("takes only the work done inside the night, and only from its own target's backtests", () => {
    open();
    const early = backtest();
    early.bug("bt-early", -60, [["stopped", "x"]], answer("no fix"));
    early.bug("bt-across", -7, FIXED, answer("matches maintainers"));
    recordNightEvent(night.ledger, night.nightId, "start");
    early.bug("bt-late", 25, FIXED, answer("differs"));
    early.bug("bt-after", 60, [["stopped", "x"]], answer("no fix"));
    const other = startOrResumeNight(night.ledger, "backtest:ayushks1ngh/packaging", "history").night.id;
    enqueueBugs(night.ledger, other, [{ id: "bt-other", title: "other" }]);
    setNote(night.ledger, other, "bt-other", "started_at", iso(5));
    end(32);
    const report = page();
    expect(tableOf(report)).toEqual([
      "bt-across | reproduce 21:30–21:33, verify 21:33–21:38, fix 21:38–21:43 | ✓ matches maintainers",
      "bt-late | triage 21:55–22:00, reproduce 22:00–22:02 | not scored yet",
    ]);
    expect(report).toContain(" · 1 past bug scored</p>");
  });

  it("counts apart the bugs whose suite could not run at their base, since no agent saw them", () => {
    live();
    const { id, bug } = backtest();
    const cannotRun = "the full suite could not run at the base abc: no test report (exit 3)";
    bug("bt-1", 10, [["stopped", `error: ${cannotRun}`]], answer("cannot score", cannotRun));
    bug("bt-2", 20, [["stopped", `error: ${cannotRun}`]], answer("cannot score", `the scorer failed: ${cannotRun}`));
    end(40);
    let report = page();
    expect(report).not.toContain("scored</p>");
    expect(svgOf(report)).not.toContain("bt-1");
    expect(report).toContain("2 more past bugs are not drawn: the test suite could not run at the base commit, so no agent worked on them.");
    expect(tableOf(report)).toEqual(["2 not drawn | bt-1, bt-2 | the suite could not run at the base"]);
    // The agent did work on this one: only the scorer's answer is missing.
    recordTirionRun(night.ledger, id, { bugId: "bt-2", step: "triage", sessionId: "s", exitCode: 0, exitClassification: "success", costUsdMicros: 1, permissionDecisions: 0 });
    report = page();
    expect(tableOf(report).map((line) => line.split(" | ")[0])).toEqual(["bt-2", "1 not drawn"]);
    expect(report).toContain("1 more past bug is not drawn");
    expect(report).not.toContain("scored</p>");
  });

  it("lets the backtest lane's records say how long an unended night ran, but not a backtest run on its own", () => {
    live();
    const { id, bug } = backtest();
    bug("bt-1", 10, FIXED, answer("differs"));
    expect(page()).toContain('<p class="lead">32m 00s so far');
    night.at(100);
    recordNightEvent(night.ledger, id, "resume");
    bug("bt-2", 101, [["stopped", "x"]], answer("no fix"));
    night.at(110);
    recordNightEvent(night.ledger, id, "end");
    expect(page()).toContain('<p class="lead">32m 00s so far');
    night.at(120);
    recordNightEvent(night.ledger, night.nightId, "resume");
    expect(page()).toContain("Killed once: after 22:02, resumed 23:30 UTC.");
  });
});

describe("the tables", () => {
  it("never break a header inside a word, and give a count its room", () => {
    full();
    const report = page();
    expect(report).toContain("\nth{white-space:nowrap}\n");
    expect(report).toMatch(/\nth\.count\{min-width:[\d.]+em\}/);
    expect(report).toContain('<th class="count">Count</th>');
  });
});

describe("how far to trust it", () => {
  it("quotes and links the newest scorecard of the night's own target", () => {
    full();
    scorecard("backtest-2026-12-19", scored("2026-12-19T00:00:00Z", 1));
    scorecard("backtest-2026-12-20-2", scored("2026-12-20T09:00:00Z", 4));
    scorecard("backtest-2026-12-21", scored("2026-12-21T00:00:00Z", 7, "backtest:ayushks1ngh/packaging"));
    scorecard("backtest-2026-12-22", "{ half written");
    scorecard("backtest-2026-12-23", { ...scored("2026-12-23T00:00:00Z", 1), totals: { attempted: 0 } });
    scorecard("backtest-2026-12-24", { ...scored("2026-12-24T00:00:00Z", 1), totals: { attempted: 2, matches: null } });
    scorecard("backtest-x", scored("2026-12-25T00:00:00Z", 1));
    const trust = part(page(), "trust");
    expect(words(trust)).toContain("our fix matches the maintainers' hidden tests in 4 of 7 , and our test passes on their fix in 6 of 8 .");
    expect(trust).toContain('href="../backtest-2026-12-20-2/scorecard.md"');
    expect(latestScorecard(runsDir, "octocat/none")).toBeUndefined();
  });

  it("counts each maintainers' fix once when past bugs share one, and says so", () => {
    full();
    const row = (id: string, pr: number, verdict: string) => ({ id, pr, verdict });
    const own = [row("a", 1, "matches maintainers"), row("b", 2, "differs"), row("c", 3, "no fix")];
    const totals = { attempted: 4, matches: { count: 2, of: 3 }, ourTestAgrees: { count: 3, of: 3 } };
    // As a scorecard written before D63: rows with their PRs, and no distinct count in the totals.
    scorecard("backtest-2026-12-20", { ...scored("2026-12-20T00:00:00Z", 2), rows: [...own, row("d", 1, "matches maintainers")], totals });
    const shared = words(part(page(), "trust"));
    expect(shared).toContain(
      "On 4 past bugs the maintainers had already fixed with 3 distinct fixes, our fix matches the maintainers' hidden tests in 1 of 2 distinct fixes, and our test passes on their fix in 3 of 3 bugs.",
    );
    expect(shared).toContain("Each fix counts once, as a match only when every graded bug of it matches; per bug, it is 2 of 3.");

    scorecard("backtest-2026-12-21", { ...scored("2026-12-21T00:00:00Z", 2), rows: [...own, row("d", 4, "matches maintainers")], totals });
    const separate = words(part(page(), "trust"));
    expect(separate).toContain("hidden tests in 2 of 3 , and our test passes on their fix in 3 of 3 .");
    expect(separate).not.toContain("distinct");
  });

  it("finds the scorecard of a scratch ledger's backtest, and not a folder with a mangled name", () => {
    full();
    scorecard("backtest-2026-12-20", scored("2026-12-20T00:00:00Z", 1));
    scorecard("backtest-2026-12-221ngh-packaging", scored("2026-12-22T09:00:00Z", 2));
    scorecard("backtest-2026-12-21-scratch-night-2", scored("2026-12-21T09:00:00Z", 4));
    expect(part(page(), "trust")).toContain('href="../backtest-2026-12-21-scratch-night-2/scorecard.md"');
  });
});

describe("html", () => {
  beforeEach(() => void open());

  it("escapes every value that is not already safe, markup-shaped objects included", () => {
    const fake = { toString: () => "<i>" } as unknown as string;
    expect(String(html`<p title="${'"x'}">${["<b>", html`<i>ok</i>`, 3, undefined]}${fake}</p>`)).toBe('<p title="&quot;x">&lt;b&gt;<i>ok</i>3&lt;i&gt;</p>');
    expect(escapeHtml("a\u0000b\u202ec\n`&'")).toBe("a\ufffdb\ufffdc\n&#96;&amp;&#39;");
  });

  it("links only well-formed fork names and full commits", () => {
    expect(String(prLink("backtest:o/r", 3))).toBe('<a href="https://github.com/o/r/pull/3">PR #3</a>');
    expect(String(prLink('o/r"><script>', 3))).toBe("PR #3");
    expect(String(commitLink("o/r", '"><script>'))).toBe("<code>&quot;&gt;&lt;script&gt;</code>");
  });
});
