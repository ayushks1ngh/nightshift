import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkFix, MAX_FIX_ATTEMPTS, runFixer, type FixCheckInput } from "../src/roles/fixer.js";
import { sha256File, type Verdict } from "../src/roles/verifier.js";
import type { TestCase } from "../src/target/junit.js";
import type { TestRun } from "../src/target/run-tests.js";
import { git, makeRepo, tempDir } from "./helpers.js";

const TEST_PATH = "tests/hindsight/test_black_7.py";
const TEST_ID = `${TEST_PATH}::test_bug`;
const BASELINE = { passed: 2, failed: 1, skipped: 0, failingIds: ["tests.test_old::test_known"] };

const tc = (id: string, outcome: TestCase["outcome"], message = ""): TestCase => ({ id, outcome, message, text: `${message} details` });

function testRun(status: TestRun["status"], tests: TestCase[], reason?: string): TestRun {
  const counts = { total: tests.length, passed: 0, failed: 0, error: 0, skipped: 0 };
  for (const t of tests) {
    counts[t.outcome]++;
  }
  return { status, tests, counts, durationMs: 1, output: "pytest output", ...(reason === undefined ? {} : { reason }) };
}

const PASSING_TEST = testRun("pass", [tc("tests.hindsight.test_black_7::test_bug", "passed")]);
const GOOD_SUITE = testRun("fail", [
  tc("tests.test_a::test_a", "passed"),
  tc("tests.test_b::test_b", "passed"),
  tc("tests.test_old::test_known", "failed", "known"),
  tc("tests.hindsight.test_black_7::test_bug", "passed"),
]);

let temp: ReturnType<typeof tempDir>;
let worktree: string;
let base: string;
let frozenSha: string;

beforeEach(() => {
  temp = tempDir("fixer-");
  worktree = makeRepo(join(temp.dir, "repo"));
  base = git(worktree, "rev-parse", "HEAD");
  mkdirSync(join(worktree, "tests", "hindsight"));
  writeFileSync(join(worktree, TEST_PATH), "def test_bug():\n    assert fixed()\n");
  git(worktree, "add", ".");
  git(worktree, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "-m", "repro");
  frozenSha = sha256File(join(worktree, TEST_PATH));
  writeFileSync(join(worktree, "src", "black", "__init__.py"), "WHERE = 'fixed'\n");
});

afterEach(() => temp.remove());

function input(test: TestRun, suite: TestRun = GOOD_SUITE): FixCheckInput & { runs: string[] } {
  const runs: string[] = [];
  return {
    worktree,
    base,
    testPath: TEST_PATH,
    testId: TEST_ID,
    frozenSha,
    testDir: "tests",
    baseline: BASELINE,
    runs,
    runTests: async (_worktree, selector) => {
      runs.push(String(selector));
      return selector === "tests" ? suite : test;
    },
  };
}

describe("checkFix", () => {
  it("accepts a fix under src/ that passes the frozen test and keeps the suite at the baseline", async () => {
    const fix = input(PASSING_TEST);
    expect(await checkFix(fix)).toEqual({ ok: true });
    expect(fix.runs).toEqual([TEST_ID, "tests"]);
  });

  it("rejects a changed frozen test", async () => {
    writeFileSync(join(worktree, TEST_PATH), "def test_bug():\n    pass\n");
    expect(await checkFix(input(PASSING_TEST))).toEqual({
      ok: false,
      reason: `the frozen test ${TEST_PATH} was changed; it must stay exactly as it was verified`,
    });
  });

  it("rejects a deleted frozen test", async () => {
    rmSync(join(worktree, TEST_PATH));
    expect(await checkFix(input(PASSING_TEST))).toEqual({ ok: false, reason: `the frozen test ${TEST_PATH} was deleted` });
  });

  it("rejects a change outside src/, such as an edited test or config file", async () => {
    writeFileSync(join(worktree, "tests", "test_a.py"), "def test_a():\n    return\n");
    writeFileSync(join(worktree, "pyproject.toml"), "[tool]\n");
    expect(await checkFix(input(PASSING_TEST))).toEqual({
      ok: false,
      reason: "only files under src/ may change, but the worktree also changes pyproject.toml, tests/test_a.py",
    });
  });

  it("rejects a fix that changes nothing", async () => {
    git(worktree, "checkout", "--", "src");
    expect(await checkFix(input(PASSING_TEST))).toEqual({ ok: false, reason: "nothing under src/ changed, so there is no fix" });
  });

  it("rejects a fix when the frozen test does not pass", async () => {
    const failing = testRun("fail", [tc("tests.hindsight.test_black_7::test_bug", "failed", "AssertionError: still broken")]);
    const verdict = await checkFix(input(failing));
    expect(verdict.ok).toBe(false);
    expect((verdict as { reason: string }).reason).toContain(`the frozen test ${TEST_ID} does not pass (fail):\nfailed: AssertionError: still broken`);
    const cannot = await checkFix(input(testRun("cannot_run", [], "pytest exited 4")));
    expect((cannot as { reason: string }).reason).toContain("does not pass (cannot_run):\npytest exited 4");
  });

  it("rejects a fix when the full suite cannot run", async () => {
    const verdict = await checkFix(input(PASSING_TEST, testRun("cannot_run", [], "timed out after 900 s")));
    expect((verdict as { reason: string }).reason).toMatch(/^the full suite could not run: timed out after 900 s/);
  });

  it("rejects a fix that breaks a test beyond the baseline's failures", async () => {
    const suite = testRun("fail", [
      tc("tests.test_a::test_a", "passed"),
      tc("tests.test_b::test_b", "error", "TypeError: boom"),
      tc("tests.test_old::test_known", "failed", "known"),
      tc("tests.test_c::test_c", "passed"),
    ]);
    const verdict = await checkFix(input(PASSING_TEST, suite));
    expect((verdict as { reason: string }).reason).toMatch(
      /^the full suite has 1 failure\(s\) it did not have before: tests.test_b::test_b\ntests.test_b::test_b: TypeError: boom/,
    );
  });

  it("rejects a fix when fewer tests pass than at the base", async () => {
    const suite = testRun("pass", [tc("tests.test_a::test_a", "passed"), tc("tests.test_b::test_b", "skipped")]);
    expect(await checkFix(input(PASSING_TEST, suite))).toEqual({
      ok: false,
      reason: "the full suite passed 1 tests, fewer than the 2 that pass at the base",
    });
  });
});

describe("runFixer", () => {
  function fixer(verdicts: Verdict[], attemptsUsed = 0) {
    const asked: (string | undefined)[] = [];
    const logs: string[] = [];
    let commits = 0;
    const outcome = runFixer({
      attemptsUsed,
      ask: async (reason) => {
        asked.push(reason);
        return { summary: "s", filesChanged: [] };
      },
      check: async () => verdicts.shift() ?? { ok: true },
      commit: async () => {
        commits++;
        return "abcdef0123456789";
      },
      log: (message) => logs.push(message),
    });
    return { outcome, asked, logs, commits: () => commits };
  }

  it("asks, checks and commits", async () => {
    const run = fixer([{ ok: true }]);
    expect(await run.outcome).toEqual({ accepted: true, commit: "abcdef0123456789" });
    expect(run.asked).toEqual([undefined]);
    expect(run.logs).toEqual(["fix accepted and committed: abcdef012345"]);
  });

  it("sends the exact reason back, at most 2 more times, then stops", async () => {
    const no = { ok: false as const, reason: "the frozen test was changed\nmore detail" };
    const run = fixer([no, no, no]);
    expect(await run.outcome).toEqual({ accepted: false, reason: "fix rejected after 3 tries: the frozen test was changed" });
    expect(run.asked).toEqual([undefined, no.reason, no.reason]);
    expect(run.commits()).toBe(0);
    expect(MAX_FIX_ATTEMPTS).toBe(3);
  });

  it("after a restart, checks the worktree before asking again and grants no extra tries", async () => {
    const run = fixer([{ ok: false, reason: "nope" }, { ok: true }], 2);
    expect(await run.outcome).toEqual({ accepted: true, commit: "abcdef0123456789" });
    expect(run.asked).toEqual(["nope"]);
    const spent = fixer([{ ok: false, reason: "nope" }], 3);
    expect(await spent.outcome).toEqual({ accepted: false, reason: "fix rejected after 3 tries: nope" });
    expect(spent.asked).toEqual([]);
  });
});
