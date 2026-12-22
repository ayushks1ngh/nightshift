import type { BugState } from "../../src/bug/states.js";
import {
  bankEntry,
  bankTest,
  endQuotaPause,
  enqueueBugs,
  freezeTest,
  keepBankHead,
  moveBug,
  openLedger,
  recordBankFix,
  recordBankResult,
  recordNightEvent,
  recordOutsideError,
  recordQuotaPause,
  recordTirionRun,
  saveBaseline,
  setNote,
  setPrNumber,
  startOrResumeNight,
  type BankStatus,
  type Ledger,
} from "../../src/ledger/index.js";

export const TARGET = "ayushks1ngh/black";
export const BASE = "27ded0d1".padEnd(40, "0");
export const HEAD = "a".repeat(40);
export const UPSTREAM_HEAD = "e".repeat(40);
export const CULPRIT = "c".repeat(40);
export const HOSTILE = `<script>alert(1)</script> "onmouseover=alert(2) x='`;
const START = Date.parse("2026-12-20T21:30:00.000Z");
const MIN = 60_000;

export interface FixtureNight {
  ledger: Ledger;
  nightId: string;
  /** Sets the ledger's clock to `minutes` after the night's start. */
  at: (minutes: number) => void;
  /** Queues a bug. */
  queue: (id: string, title?: string) => void;
  /** Moves a bug through `states`, `each` minutes apart, from the clock's time on. */
  walk: (id: string, states: readonly (BugState | readonly [BugState, string])[], each?: number) => void;
  run: (id: string, step: string, micros: number) => void;
  /** Leaves what a bug with an accepted fix and a pushed PR has in the ledger. */
  pushed: (id: string, pr: number, head?: string) => void;
  /** Banks an earlier night's reproduction and tonight's result for it at `commit`. */
  banked: (issue: number, status: BankStatus, commit?: string) => void;
}

/** An empty night in a fresh ledger at `path`, with a clock the test sets. */
export function openNight(path: string, target = TARGET): FixtureNight {
  let clock = START;
  const ledger = openLedger(path, { now: () => new Date(clock) });
  const nightId = startOrResumeNight(ledger, target, BASE).night.id;
  return {
    ledger,
    nightId,
    at: (minutes) => {
      clock = START + minutes * MIN;
    },
    queue: (id, title = `Bug ${id}`) => void enqueueBugs(ledger, nightId, [{ id, title }]),
    walk: (id, states, each = 5) => {
      for (const step of states) {
        clock += each * MIN;
        const [to, reason] = typeof step === "string" ? [step, undefined] : step;
        moveBug(ledger, nightId, id, to, reason);
      }
    },
    run: (id, step, micros) =>
      void recordTirionRun(ledger, nightId, { bugId: id, step, sessionId: `hs-${id}`, exitCode: 0, exitClassification: "success", costUsdMicros: micros, permissionDecisions: 0 }),
    pushed: (id, pr, head = HEAD) => {
      const testPath = `tests/hindsight/test_${id}.py`;
      freezeTest(ledger, nightId, id, testPath, "f".repeat(64));
      setNote(ledger, nightId, id, "repro", { testPath, testId: `${testPath}::test_bug`, expectedSymptom: `AssertionError: ${id}` });
      setNote(ledger, nightId, id, "head_sha", head);
      setPrNumber(ledger, nightId, id, pr);
    },
    banked: (issue, status, commit = UPSTREAM_HEAD) => {
      const bugId = `black-${issue}`;
      const testPath = `tests/hindsight/test_${issue}.py`;
      bankTest(ledger, {
        target,
        bugId,
        issue,
        testPath,
        testId: `${testPath}::test_bug`,
        testText: "x",
        sha256: "s",
        expectedSymptom: "boom",
        failureGist: "boom",
        baseSha: BASE,
        nightId: "earlier",
        needsPreview: false,
        source: "verifier",
      });
      recordBankResult(ledger, target, { nightId, bugId, bankId: bankEntry(ledger, target, bugId)?.id as number, commitSha: commit, status });
    },
  };
}

/**
 * A full night, 21:30 to 05:32 UTC: a fix ready for review under a hostile title, a PR whose gate
 * failed, stops, a kill, a quota pause, outside errors, and a bank rerun that found fixed bugs.
 */
export function fullNight(path: string): FixtureNight {
  const night = openNight(path);
  const { ledger, nightId, at, queue, walk, run, pushed, banked } = night;
  recordNightEvent(ledger, nightId, "start");
  saveBaseline(ledger, TARGET, BASE, { passed: 400, failed: 2, skipped: 1, failingIds: ["a", "b"] });

  keepBankHead(ledger, nightId, TARGET, UPSTREAM_HEAD);
  banked(11, "fixed_upstream");
  banked(12, "fixed_upstream");
  banked(13, "still_broken");
  banked(13, "still_broken", BASE);
  const bankId = (bugId: string) => bankEntry(ledger, TARGET, bugId)?.id as number;
  recordBankFix(ledger, TARGET, { nightId, bugId: "black-11", bankId: bankId("black-11"), testSha: "s", headSha: UPSTREAM_HEAD, found: true, sha: "d".repeat(40), subject: "Fix the <parser>", date: "2026-12-01T10:00:00Z" });

  queue("black-101", HOSTILE);
  queue("black-102", "Trailing comma is lost");
  queue("black-103");
  queue("black-104");
  queue("black-105", "Decorators <b>moved</b>");
  queue("black-106");

  setNote(ledger, nightId, "black-101", "started_at", new Date(START + 10 * MIN).toISOString());
  at(10);
  walk("black-101", ["triaged", "reproduced"], 12);
  at(40);
  recordNightEvent(ledger, nightId, "resume");
  walk("black-101", ["verified", "located", "fixed", "pr_open"], 15);
  run("black-101", "fix-1", 750_000);
  pushed("black-101", 7);
  setNote(ledger, nightId, "black-101", "triage", { kind: "bug", reason: "", area: "style" });
  setNote(ledger, nightId, "black-101", "locate", { located: true, culprit: { sha: CULPRIT, subject: "Speed up <the> parser", author: "Jane Doe", date: "2026-11-02T10:00:00Z" }, goodTag: "25.1.0", bisectLog: "" });
  setNote(ledger, nightId, "black-101", "also_fixes", [{ bugId: "black-13", issue: 13 }]);
  setNote(ledger, nightId, "black-101", "skeptic", {
    path: "tests/hindsight/skeptic_black_101.py",
    tests: [
      { testId: "p::a", intent: "nested parens", outcome: "extra_proof" },
      { testId: "p::b", intent: "a <b>tab</b> in the string", outcome: "gap" },
    ],
    sentBack: true,
    refixed: true,
    keptSha: "s",
    done: true,
  });
  setNote(ledger, nightId, "black-101", "ci_passed", { sha: HEAD });
  setNote(ledger, nightId, "black-101", "gate_result", { sha: HEAD, status: "OK", newCoverage: "92.5" });
  walk("black-101", [["gate_passed", "quality gate OK"], "ready_for_review"], 4);

  at(120);
  const pause = recordQuotaPause(ledger, nightId, { bugId: "black-102", resetsAt: new Date(START + 343 * MIN).toISOString(), resumeAt: new Date(START + 345 * MIN).toISOString() });
  at(345);
  endQuotaPause(ledger, pause.id);

  walk("black-102", ["triaged", "reproduced", "verified", "fixed", "pr_open"], 12);
  run("black-102", "fix-1", 250_000);
  pushed("black-102", 8, "b".repeat(40));
  setNote(ledger, nightId, "black-102", "triage", { kind: "bug", reason: "", area: "crash" });
  setNote(ledger, nightId, "black-102", "locate", { located: false, reason: "not a regression: fails at 22.1.0" });
  setNote(ledger, nightId, "black-102", "skeptic", { path: "p", tests: [], skipped: "--no-skeptic", done: true });
  setNote(ledger, nightId, "black-102", "ci_passed", { sha: "b".repeat(40) });
  setNote(ledger, nightId, "black-102", "gate_result", { sha: "b".repeat(40), status: "ERROR", newCoverage: "40.0" });
  walk("black-102", [["gate_failed", "SonarQube quality gate failed: new_coverage"], ["stopped", "fix: fix rejected after 3 tries"]], 10);

  walk("black-103", [["stopped", "triage: not_bug: a style preference"]]);
  walk("black-104", [["stopped", "triage: not_bug: works as designed"]]);
  walk("black-105", ["triaged", ["stopped", "error: GitHub is <down>"]]);
  recordOutsideError(ledger, nightId, "retried", "GitHub: HTTP 502");
  recordOutsideError(ledger, nightId, "retried", "GitHub: HTTP 502");
  recordOutsideError(ledger, nightId, "stopped", "GitHub is down", "black-105");
  at(482);
  recordNightEvent(ledger, nightId, "end");
  return night;
}
