import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BugState } from "../src/bug/states.js";
import {
  bankEntry,
  bankTest,
  closeLedger,
  COST_NOTE,
  keepBankHead,
  recordBankFix,
  recordBankResult,
  enqueueBugs,
  freezeTest,
  moveBug,
  openLedger,
  recordNightEvent,
  recordOutsideError,
  recordTirionRun,
  setNote,
  setPrNumber,
  startOrResumeNight,
  type Ledger,
} from "../src/ledger/index.js";
import { reportMain } from "../src/report/cli.js";
import { duration } from "../src/report/facts.js";
import { buildMorningReport, needsInfoQuestion, writeMorningReport } from "../src/report/report.js";
import { tempDir } from "./helpers.js";

let temp: ReturnType<typeof tempDir>;
let ledger: Ledger;
let clock: number;
let nightId: string;

const URL = (n: number) => `https://github.com/psf/black/issues/${n}`;
const PATH: readonly BugState[] = ["triaged", "reproduced", "verified", "located", "fixed", "pr_open"];

/** Moves a bug along `states`, one minute per move. */
function walk(bugId: string, states: readonly (BugState | [BugState, string])[]): void {
  for (const step of states) {
    clock += 60_000;
    const [to, reason] = typeof step === "string" ? [step, undefined] : step;
    moveBug(ledger, nightId, bugId, to, reason);
  }
}

function run(bugId: string, step: string, micros: number, session = `hs-${nightId}-${bugId}`): void {
  clock += 30_000;
  recordTirionRun(ledger, nightId, { bugId, step, sessionId: session, exitCode: 0, exitClassification: "success", costUsdMicros: micros, permissionDecisions: 1 });
}

const repro = (bugId: string, lines = 3) => ({
  testPath: `tests/hindsight/test_${bugId}.py`,
  testId: `tests/hindsight/test_${bugId}.py::test_bug`,
  expectedSymptom: "boom",
  failure: Array.from({ length: lines }, (_, i) => `line ${i + 1}${i === 0 ? " ``` not a fence" : ""}`).join("\n"),
});

function verified(bugId: string, lines?: number): void {
  const r = repro(bugId, lines);
  freezeTest(ledger, nightId, bugId, r.testPath, "a".repeat(64));
  setNote(ledger, nightId, bugId, "repro", r);
}

/** A night with a bug in every state, as the night runner and the gate lane leave them. */
function fixtureNight(): void {
  const { night } = startOrResumeNight(ledger, "ayushks1ngh/black", "27ded0d1234567890abcdef");
  nightId = night.id;
  recordNightEvent(ledger, nightId, "start");
  const ids = ["ready", "gatefail", "passed", "propen", "fixed", "located", "verified", "reproduced", "triaged", "queued", "notbug", "needsinfo", "verifystop"];
  enqueueBugs(
    ledger,
    nightId,
    ids.map((id, i) => ({ id: `black-${id}`, title: `Bug ${id} | with a pipe`, url: URL(100 + i) })),
  );
  setNote(ledger, nightId, "black-ready", "started_at", new Date(clock).toISOString());
  run("black-ready", "triage", 100_000, `hs-${nightId}-black-ready-triage`);
  walk("black-ready", ["triaged", "reproduced", "verified"]);
  verified("black-ready", 20);
  setNote(ledger, nightId, "black-ready", "locate", {
    located: true,
    culprit: { sha: "c".repeat(40), subject: "Speed up the parser", author: "Jane Doe", date: "2026-11-02T10:00:00+00:00" },
    goodTag: "25.1.0",
    bisectLog: "",
  });
  run("black-ready", "reproduce", 400_000);
  walk("black-ready", ["located", "fixed", "pr_open", ["gate_failed", "SonarQube quality gate failed: new_coverage"], "fixed", "pr_open"]);
  run("black-ready", "fix-1", 500_000);
  walk("black-ready", [["gate_passed", "quality gate OK for abcdef012345"], "ready_for_review"]);
  setPrNumber(ledger, nightId, "black-ready", 7);
  setNote(ledger, nightId, "black-ready", "fix", {
    summary: "Keep the parens\nfor tuples",
    filesChanged: ["src/black/linegen.py"],
    round: 2,
    diffstat: " src/black/linegen.py | 4 ++--\n 1 file changed, 2 insertions(+), 2 deletions(-)",
  });

  walk("black-gatefail", [...PATH, ["gate_failed", "CI failed: job tests ended failure"]]);
  walk("black-passed", [...PATH, "gate_passed"]);
  walk("black-propen", PATH);
  walk("black-fixed", ["triaged", "reproduced", "verified", "fixed"]);
  setNote(ledger, nightId, "black-fixed", "locate", { located: false, reason: "not a regression: fails at 22.1.0" });
  setNote(ledger, nightId, "black-fixed", "fix", { summary: "A fix", filesChanged: [], round: 1 });
  verified("black-fixed");
  walk("black-located", ["triaged", "reproduced", "verified", "located"]);
  setNote(ledger, nightId, "black-located", "locate", {
    located: true,
    culprit: { sha: "d".repeat(40), subject: "Refactor", author: "Sam Roe", date: "2026-10-01T00:00:00Z" },
    goodTag: "25.9.0",
    bisectLog: "",
  });
  walk("black-verified", ["triaged", "reproduced", "verified"]);
  walk("black-reproduced", ["triaged", "reproduced"]);
  walk("black-triaged", ["triaged"]);
  walk("black-notbug", [["stopped", "triage: not_bug: a style | preference"]]);
  walk("black-needsinfo", [["stopped", "triage: needs_info: no code sample (ask: Which version of black, and what input?)"]]);
  walk("black-verifystop", ["triaged", "reproduced", ["stopped", "verify: reproduction rejected after 2 retries: passes"]]);

  clock += 3_600_000;
  recordNightEvent(ledger, nightId, "resume");
  recordNightEvent(ledger, nightId, "end");
  clock += 60_000;
  recordNightEvent(ledger, nightId, "resume");
  recordNightEvent(ledger, nightId, "end");
}

beforeEach(() => {
  temp = tempDir("report-");
  clock = Date.parse("2026-12-20T21:30:00.000Z");
  ledger = openLedger(join(temp.dir, "night.sqlite"), { now: () => new Date(clock) });
  fixtureNight();
});

afterEach(() => {
  closeLedger(ledger);
  temp.remove();
});

const section = (report: string, title: string) => {
  const start = report.indexOf(`## ${title}`);
  const next = report.indexOf("\n## ", start + 1);
  return report.slice(start, next === -1 ? undefined : next);
};

describe("buildMorningReport", () => {
  it("has the sections in order and a verdict line counted from the ledger", () => {
    const report = buildMorningReport(ledger, nightId);
    const order = ["## Needs you", "## Case files", "## Stopped, with reasons", "## Cost and time", "## Night facts"].map((h) => report.indexOf(h));
    expect(order.every((at, i) => at > 0 && (i === 0 || at > (order[i - 1] as number)))).toBe(true);
    expect(report.split("\n")[2]).toBe(
      "**13 bugs read** · 10 triaged as bugs · 7 reproduced · 2 located · 5 fixed · **1 passed SonarQube, waiting for you**",
    );
  });

  it("lists what needs a person: the PR to review, the question to ask, the culprit's author", () => {
    const needs = section(buildMorningReport(ledger, nightId), "Needs you");
    expect(needs).toContain("- **Review PR** [#7](https://github.com/ayushks1ngh/black/pull/7): Bug ready | with a pipe ([upstream issue ready](https://github.com/psf/black/issues/100))");
    expect(needs).toContain(
      "- **Ask the reporter** on [upstream issue needsinfo](https://github.com/psf/black/issues/111): Which version of black, and what input?",
    );
    expect(needs).toContain(`- **Tell Jane Doe**: [\`cccccccccccc\`](https://github.com/ayushks1ngh/black/commit/${"c".repeat(40)}) "Speed up the parser" (2026-11-02)`);
    expect(needs).toContain("**Tell Sam Roe**");
  });

  it("writes a case file for every bug past triage, with the failure, culprit, fix, gate rounds and final state", () => {
    const cases = section(buildMorningReport(ledger, nightId), "Case files");
    const headings = cases.split("\n").filter((line) => line.startsWith("### ")).map((line) => line.split(":")[0]);
    expect(headings).toEqual(
      ["ready", "gatefail", "passed", "propen", "fixed", "located", "verified", "reproduced", "triaged", "verifystop"].map((id) => `### black-${id}`),
    );
    const ready = cases.slice(cases.indexOf("### black-ready"), cases.indexOf("### black-gatefail"));
    expect(ready).toContain("- Frozen test: `tests/hindsight/test_black-ready.py`, node `tests/hindsight/test_black-ready.py::test_bug`");
    expect(ready).toContain("- Failure output (last 15 of 20 lines):");
    expect(ready).toContain("line 6\n");
    expect(ready).not.toContain("line 5\n");
    expect(ready).toContain('- Culprit: `cccccccccccc` "Speed up the parser" by Jane Doe on 2026-11-02 (good at 25.1.0)');
    expect(ready).toContain("- Fix (round 2): Keep the parens for tuples");
    expect(ready).toContain(" 1 file changed, 2 insertions(+), 2 deletions(-)");
    expect(ready).toMatch(/Round 1: gate failed: SonarQube quality gate failed: new_coverage/);
    expect(ready).toMatch(/Round 2: gate passed: quality gate OK for abcdef012345/);
    expect(ready).toMatch(/Round 2: ready for review/);
    expect(ready).toContain("- Final state: **ready_for_review**");
    // A failure that holds three backticks gets a longer fence.
    expect(cases).toContain("````text\nline 1 ``` not a fence");
    const fixed = cases.slice(cases.indexOf("### black-fixed"), cases.indexOf("### black-located"));
    expect(fixed).toContain("- Culprit: not a regression: fails at 22.1.0\n");
    expect(fixed).toContain("- Failure output:\n");
    expect(fixed).toContain("  - No PR was opened.");
    const triaged = cases.slice(cases.indexOf("### black-triaged"), cases.indexOf("### black-verifystop"));
    expect(triaged).toContain("- Frozen test: none");
    expect(triaged).toContain("- Culprit: not found (the Locator did not run)");
    expect(triaged).toContain("- Fix: none");
    expect(cases).toContain("- Final state: **stopped**: verify: reproduction rejected after 2 retries: passes");
    expect(cases).toMatch(/black-gatefail[\s\S]*Round 1: gate failed: CI failed: job tests ended failure/);
  });

  it("lists banked bugs already fixed upstream with the fixing commit, counts the bank, and names what a fix also fixes, all as plain text", () => {
    const before = buildMorningReport(ledger, nightId);
    expect(section(before, "Already fixed upstream: candidates to close")).toContain("The bug bank was not rerun tonight.");
    expect(section(before, "Bug bank")).toContain("0 banked test(s); not rerun tonight");

    const head = "e".repeat(40);
    keepBankHead(ledger, nightId, "ayushks1ngh/black", head);
    const statuses = { "black-11": "fixed_upstream", "black-12": "fixed_upstream", "black-13": "still_broken", "black-14": "changed", "black-15": "cant_tell", "black-16": "fixed_upstream" } as const;
    for (const [bugId, status] of Object.entries(statuses)) {
      const n = Number(bugId.split("-")[1]);
      bankTest(ledger, {
        target: "ayushks1ngh/black",
        bugId,
        issue: n,
        testPath: `tests/hindsight/test_${n}.py`,
        testId: `tests/hindsight/test_${n}.py::test_bug`,
        testText: "x",
        sha256: "s",
        expectedSymptom: "boom",
        failureGist: "AssertionError: boom",
        baseSha: "b".repeat(40),
        nightId: "earlier",
        needsPreview: false,
        source: "verifier",
      });
      const bankId = bankEntry(ledger, "ayushks1ngh/black", bugId)?.id as number;
      recordBankResult(ledger, "ayushks1ngh/black", { nightId, bugId, bankId, commitSha: head, status });
    }
    const id = (bugId: string) => bankEntry(ledger, "ayushks1ngh/black", bugId)?.id as number;
    recordBankFix(ledger, "ayushks1ngh/black", { nightId, bugId: "black-11", bankId: id("black-11"), testSha: "s", headSha: head, found: true, sha: "f".repeat(40), subject: "Fix | the parser", date: "2026-12-01T10:00:00Z" });
    recordBankFix(ledger, "ayushks1ngh/black", { nightId, bugId: "black-12", bankId: id("black-12"), testSha: "s", headSha: head, found: false, reason: "could not tell: the bisect timed out" });
    setNote(ledger, nightId, "black-ready", "also_fixes", [{ bugId: "black-13", issue: 13 }]);

    const report = buildMorningReport(ledger, nightId);
    const fixed = section(report, "Already fixed upstream: candidates to close");
    expect(fixed).toContain("Banked tests that now pass at upstream's `eeeeeeeeeeee`");
    expect(fixed).toContain("| upstream issue 11 | `ffffffffffff` | Fix \\| the parser | 2026-12-01 |");
    expect(fixed).toContain("| upstream issue 12 | not found | could not tell: the bisect timed out | |");
    expect(fixed).toContain("| upstream issue 16 | not found | not bisected yet (out of time) | |");
    expect(fixed).not.toMatch(/github\.com|#\d/);
    const bank = section(report, "Bug bank");
    expect(bank).toContain("6 of 6 checked tonight");
    expect(bank).toContain("| Still broken | Fixed upstream | Changed | Can't tell |\n|---|---|---|---|\n| 1 | 3 | 1 | 1 |");
    expect(section(report, "Case files")).toContain("- Also fixes: upstream issue 13 (their banked tests pass with this fix)");
  });

  it("shows what the Skeptic found per fix, and counts the fixes it sent back", () => {
    const test = (name: string, outcome: "extra_proof" | "gap" | "regression") => ({ testId: `p::${name}`, intent: `probes ${name}`, outcome });
    setNote(ledger, nightId, "black-ready", "skeptic", {
      path: "tests/hindsight/skeptic_black_ready.py",
      tests: [test("a", "extra_proof"), test("b", "gap"), test("c", "extra_proof")],
      sentBack: true,
      keptSha: "s",
      done: true,
    });
    setNote(ledger, nightId, "black-notbug", "skeptic", { path: "p", tests: [], skipped: "--no-skeptic", done: true });
    const report = buildMorningReport(ledger, nightId);
    const cases = section(report, "Case files");
    expect(cases).toContain(
      "- Skeptic: 3 tests: 2 extra proof, 1 gap, 0 regressions; sent the fix back to the Fixer once\n" +
        "  - Kept in the PR: `tests/hindsight/skeptic_black_ready.py`\n" +
        "  - Open question (fails with and without the fix): probes b",
    );
    expect(cases).toContain("- Skeptic: did not run for this bug");
    expect(section(report, "Night facts")).toContain("- Skeptic: 1 fix(es) challenged, 1 sent back to the Fixer, 0 stopped as a regression, 1 skipped");
  });

  it("says when no banked test passes at upstream's head", () => {
    keepBankHead(ledger, nightId, "ayushks1ngh/black", "e".repeat(40));
    expect(section(buildMorningReport(ledger, nightId), "Already fixed upstream: candidates to close")).toContain("None tonight");
  });

  it("puts every other bug in the stopped table, with the step and the reason", () => {
    const stopped = section(buildMorningReport(ledger, nightId), "Stopped, with reasons");
    expect(stopped).toContain("| black-queued | Bug queued \\| with a pipe | not started | the night ended before this bug was reached |");
    expect(stopped).toContain("| black-notbug | Bug notbug \\| with a pipe | triage | triage: not_bug: a style \\| preference |");
    expect(stopped).toContain("| black-needsinfo |");
    expect(stopped.split("\n").filter((line) => line.startsWith("| black-"))).toHaveLength(3);
  });

  it("counts a baseline error as an outside error of its own kind, not as a stop of the bug's own", () => {
    const reason = "error: the full suite could not run at the base d078e8eee282: no test report (exit 3)";
    enqueueBugs(ledger, nightId, [{ id: "bt-black-1951", title: "Past bug" }]);
    walk("bt-black-1951", [["stopped", reason]]);
    recordOutsideError(ledger, nightId, "baseline", reason.slice("error: ".length), "bt-black-1951");
    const report = buildMorningReport(ledger, nightId);
    expect(section(report, "Stopped, with reasons")).toContain(`| bt-black-1951 | Past bug | setup: outside error (baseline) | ${reason} |`);
    expect(section(report, "Night facts")).toContain(
      "- Outside errors: 0 call(s) retried, 0 bug deferral(s), 0 bug(s) stopped, 0 mining failure(s), 0 gate check(s) failed, 1 baseline error(s)",
    );
  });

  it("sums cost and wall time per bug, in total, and per bug ready for review", () => {
    const cost = section(buildMorningReport(ledger, nightId), "Cost and time");
    expect(cost).toContain("| black-ready | 3 | $1.0000 | 12m 30s |");
    expect(cost).toContain("| black-queued | 0 | $0.0000 | 0s |");
    expect(cost).toMatch(/\| \*\*Total\*\* \| \*\*3\*\* \| \*\*\$1\.0000\*\* \|/);
    expect(cost).toContain("Cost per bug that reached ready_for_review: $1.0000 ($1.0000 over 1).");
    expect(cost).toContain(COST_NOTE);
  });

  it("states the night's facts, counting only resumes after a crash", () => {
    const facts = section(buildMorningReport(ledger, nightId), "Night facts");
    expect(facts).toContain("- Start: 2026-12-20T21:30:00.000Z");
    expect(facts).toContain("- End: 2026-12-20T23:22:30.000Z");
    expect(facts).toContain("- Base commit: `27ded0d1234567890abcdef`");
    expect(facts).toContain("- Resumes after a crash: 1 (of 2 resumes in all)");
    expect(facts).toContain("- Tirion sessions run: 2 (3 launches)");
    expect(facts).not.toContain("Deadline");
  });

  it("says plainly when nothing needs anyone and no bug got far", () => {
    const { night } = startOrResumeNight(ledger, "octocat/empty", "abc");
    recordNightEvent(ledger, night.id, "start");
    const report = buildMorningReport(ledger, night.id);
    expect(report).toContain("**0 bugs read**");
    expect(report).toContain("Nothing tonight.");
    expect(report).toContain("No bug got past triage.");
    expect(report).toContain("Every bug got past triage.");
    expect(report).toContain("none reached it");
    expect(report).toContain("- End: not ended cleanly yet");
    expect(() => buildMorningReport(ledger, "no-such-night")).toThrow("night no-such-night is not in the ledger");
  });

  it("is written to runs/<night id>/morning-report.md", () => {
    const path = writeMorningReport(ledger, nightId, join(temp.dir, "runs"));
    expect(path).toBe(join(temp.dir, "runs", nightId, "morning-report.md"));
    expect(readFileSync(path, "utf8")).toBe(buildMorningReport(ledger, nightId));
  });
});

describe("report helpers", () => {
  it("formats durations", () => {
    expect(duration(40_000)).toBe("40s");
    expect(duration(725_000)).toBe("12m 05s");
    expect(duration(3_720_000)).toBe("1h 02m");
    expect(duration(-5)).toBe("0s");
  });

  it("reads the question out of a needs_info stop", () => {
    expect(needsInfoQuestion("triage: needs_info: vague (ask: Which input?)")).toBe("Which input?");
    expect(needsInfoQuestion("triage: needs_info: vague")).toBe("(no question recorded) vague");
    expect(needsInfoQuestion("triage: not_bug: style")).toBeUndefined();
  });
});

describe("npm run report", () => {
  it("rebuilds the report for a night, and returns 2 for bad arguments or an unknown night", () => {
    closeLedger(ledger);
    const out: string[] = [];
    const err: string[] = [];
    const deps = { ledgerPath: join(temp.dir, "night.sqlite"), runsDir: join(temp.dir, "runs"), out: (t: string) => out.push(t), err: (t: string) => err.push(t) };
    expect(reportMain(["--night", nightId], deps)).toBe(0);
    expect(existsSync(join(temp.dir, "runs", nightId, "morning-report.md"))).toBe(true);
    expect(existsSync(join(temp.dir, "runs", nightId, "morning-report.html"))).toBe(true);
    expect(out[0]).toContain(`morning report written to ${join(temp.dir, "runs", nightId, "morning-report.md")}`);
    expect(reportMain([], deps)).toBe(2);
    expect(reportMain(["--night", "--x"], deps)).toBe(2);
    expect(err[0]).toContain("usage: npm run report -- --night <night id>");
    expect(reportMain(["--night", "nope"], deps)).toBe(2);
    expect(err.at(-1)).toContain("night nope is not in the ledger");
    ledger = openLedger(join(temp.dir, "night.sqlite"));
  });
});
