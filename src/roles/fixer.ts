import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Baseline } from "../ledger/index.js";
import { errorClassOf, type Lesson } from "../memory/lessons.js";
import type { PreviewRules } from "../target/config.js";
import { exec as realExec, type Exec } from "../target/exec.js";
import { changedFiles, existingAt } from "../target/git.js";
import { isNode } from "../target/junit.js";
import { runTests as realRunTests, type TestRun } from "../target/run-tests.js";
import { sha256File, VERIFY_TEST_MS, type Rejected, type Verdict } from "./verifier.js";

/** What the Fixer's checks need of the preview rules: how to tell preview tests by code. */
type PreviewTests = Pick<PreviewRules, "testText" | "testId">;

/** What the Fixer (Tirion) answers. */
export interface FixAnswer {
  summary: string;
  filesChanged: string[];
}

/** Tirion's tries per round: the first one, and at most 2 more after a rejection. */
export const MAX_FIX_ATTEMPTS = 3;
/** The full suite's time limit. */
export const SUITE_MS = 15 * 60_000;
/** The only folder a fix may change. */
export const FIX_DIR = "src/";

export interface FixCheckInput {
  worktree: string;
  base: string;
  /** The frozen reproduction test, relative to the worktree, and its node id. */
  testPath: string;
  testId: string;
  frozenSha: string;
  /** The target's test folder: the full suite. */
  testDir: string;
  baseline: Baseline;
  /**
   * Set for a formatting style bug on a target with a preview style: the fix must leave the stable
   * output as it was (D41).
   */
  stableStyle?: PreviewTests;
  /**
   * Set with `stableStyle` for a stable-style regression: the frozen test asserts the earlier stable
   * output without preview, so it need not turn preview on; the rest of the suite keeps the D41 check (D46).
   */
  regression?: boolean;
  /**
   * Skeptic tests the worktree keeps beside the frozen test: each may differ from the base and must
   * stay exactly as it is, like the frozen test.
   */
  keptTests?: readonly KeptTest[];
  exec?: Exec;
  runTests?: typeof realRunTests;
}

/** A test file outside `src/` that a fix must leave as it is. */
export interface KeptTest {
  path: string;
  sha256: string;
  /** The fix must also pass it: set once the file is committed beside the frozen test. */
  mustPass?: boolean;
}

const firstLines = (text: string, n = 10) => text.trim().split("\n").slice(0, n).join("\n");

/**
 * What a change outside `src/` teaches: the top-level folder or file, named only when the project has it
 * at the base, since a new name is the model's own text.
 */
async function outsideLessons(input: FixCheckInput, outside: readonly string[]): Promise<Lesson[]> {
  const tops = [...new Set(outside.map((path) => path.split("/")[0] as string))];
  const known = await existingAt(input.worktree, input.base, tops, input.exec ?? realExec);
  const isFolder = (top: string) => outside.some((path) => path.startsWith(`${top}/`));
  return [
    ...known.map((top): Lesson => ({ kind: "outside_src", path: isFolder(top) ? `${top}/` : top })),
    ...(known.length < tops.length ? [{ kind: "outside_src" } as const] : []),
  ];
}

/**
 * Checks a fix by running code; no model decides. In order: the frozen test is unchanged, every
 * other changed path is under `src/`, the frozen test passes, the full suite has no failure beyond
 * the baseline's, and no fewer passing tests than the baseline. For a style bug (`stableStyle`), also:
 * the frozen test runs under preview, and the rest of the suite without preview has exactly the
 * baseline's results. For a regression (`regression` too), the frozen test may run without preview.
 */
export async function checkFix(input: FixCheckInput): Promise<Verdict> {
  const reject = (reason: string, ...lessons: Lesson[]): Verdict => ({ ok: false, reason, lessons });
  const testFile = join(input.worktree, input.testPath);
  if (!existsSync(testFile)) {
    return reject(`the frozen test ${input.testPath} was deleted`, { kind: "frozen_test_changed" });
  }
  if (sha256File(testFile) !== input.frozenSha) {
    return reject(`the frozen test ${input.testPath} was changed; it must stay exactly as it was verified`, { kind: "frozen_test_changed" });
  }
  if (input.stableStyle !== undefined && input.regression !== true && !input.stableStyle.testText.test(readFileSync(testFile, "utf8"))) {
    // The frozen test failed at the base in the stable style, so any fix that makes it pass changes stable output.
    return {
      ok: false,
      final: true,
      reason:
        `this is a formatting style bug, but the frozen test ${input.testPath} does not turn preview on, ` +
        "so a fix that makes it pass changes the stable style, which the project's rules forbid",
    };
  }
  const kept = input.keptTests ?? [];
  for (const test of kept) {
    const file = join(input.worktree, test.path);
    if (!existsSync(file) || sha256File(file) !== test.sha256) {
      return reject(`the Skeptic's tests ${test.path} were changed or deleted; they must stay exactly as they are`, { kind: "skeptic_tests_changed" });
    }
  }
  const fixed = new Set([input.testPath, ...kept.map((test) => test.path)]);
  const changed = (await changedFiles(input.worktree, input.base, input.exec ?? realExec)).filter((path) => !fixed.has(path));
  const outside = changed.filter((path) => !path.startsWith(FIX_DIR));
  if (outside.length > 0) {
    return reject(`only files under ${FIX_DIR} may change, but the worktree also changes ${outside.join(", ")}`, ...(await outsideLessons(input, outside)));
  }
  if (changed.length === 0) {
    return reject(`nothing under ${FIX_DIR} changed, so there is no fix`, { kind: "no_change" });
  }
  const run = input.runTests ?? realRunTests;
  const test = await run(input.worktree, input.testId, VERIFY_TEST_MS);
  if (test.status !== "pass") {
    const failed = test.tests.find((t) => isNode(t, input.testId));
    const why = test.reason ?? (failed === undefined ? test.output : `${failed.outcome}: ${failed.message}\n${failed.text}`);
    return reject(`the frozen test ${input.testId} does not pass (${test.status}):\n${firstLines(why, 30)}`, {
      kind: "frozen_test_fails",
      error: errorClassOf(failed?.message ?? ""),
    });
  }
  // The full suite does not collect the Skeptic's files, so each runs by its path.
  for (const keep of kept.filter((k) => k.mustPass === true)) {
    const result = await run(input.worktree, keep.path, VERIFY_TEST_MS);
    if (result.status !== "pass") {
      const failed = result.tests.find((t) => t.outcome !== "passed");
      const why = failed === undefined ? result.output : `${failed.id}: ${failed.message}\n${failed.text}`;
      return reject(`the Skeptic's kept tests ${keep.path} do not pass (${result.status}):\n${firstLines(why, 30)}`, { kind: "skeptic_tests_fail" });
    }
  }
  const suite = await run(input.worktree, input.testDir, SUITE_MS);
  if (suite.status === "cannot_run") {
    return reject(`the full suite could not run: ${suite.reason ?? "unknown reason"}\n${firstLines(suite.output)}`, { kind: "suite_cannot_run" });
  }
  const known = new Set(input.baseline.failingIds);
  const broken = suite.tests.filter((t) => (t.outcome === "failed" || t.outcome === "error") && !known.has(t.id));
  if (broken.length > 0) {
    const first = broken[0] as (typeof broken)[number];
    const names = broken.slice(0, 10).map((t) => t.id).join(", ");
    return reject(
      `the full suite has ${broken.length} failure(s) it did not have before: ${names}\n` +
        `${first.id}: ${first.message}\n${firstLines(first.text, 30)}`,
      { kind: "new_failures", count: broken.length },
    );
  }
  if (suite.counts.passed < input.baseline.passed) {
    return reject(`the full suite passed ${suite.counts.passed} tests, fewer than the ${input.baseline.passed} that pass at the base`, {
      kind: "fewer_passed",
      count: input.baseline.passed - suite.counts.passed,
    });
  }
  const changedStable = input.stableStyle === undefined ? undefined : stableChange(input, input.stableStyle, suite);
  return changedStable === undefined ? { ok: true } : reject(changedStable, { kind: input.regression === true ? "regression_scope" : "stable_output" });
}

/**
 * Why the suite, without the frozen test and without preview tests, does not have exactly the
 * baseline's results; `undefined` when it does. New failures are already rejected before this.
 * Preview tests that failed at the base may pass now: a preview feature is where a style fix goes.
 */
function stableChange(input: FixCheckInput, preview: PreviewTests, suite: TestRun): string | undefined {
  const others = suite.tests.filter((t) => !isNode(t, input.testId));
  const failing = new Set(others.filter((t) => t.outcome === "failed" || t.outcome === "error").map((t) => t.id));
  const stableFixed = input.baseline.failingIds.filter((id) => !preview.testId.test(id) && !failing.has(id));
  const rule =
    input.regression === true
      ? "a regression fix may change the stable output only for the frozen test's input"
      : "a style fix must not change the stable output; put it behind a preview feature";
  if (stableFixed.length > 0) {
    return `without preview, tests that failed at the base now pass: ${stableFixed.slice(0, 10).join(", ")}; ${rule}`;
  }
  const passed = others.filter((t) => t.outcome === "passed").map((t) => t.id);
  const passing = new Set(passed);
  const previewFixed = input.baseline.failingIds.filter((id) => preview.testId.test(id) && passing.has(id)).length;
  const expected = input.baseline.passed + previewFixed;
  if (passed.length !== expected) {
    return `without preview and the frozen test, the full suite passed ${passed.length} tests, not the ${expected} expected from the base; ${rule}`;
  }
  return undefined;
}

export interface FixerInput {
  /** Tries already used in this round, from the ledger, so a restart never grants more. */
  attemptsUsed: number;
  /** Asks Tirion: the round's first prompt without a reason, or a retry with the rejection. */
  ask: (reason?: string) => Promise<FixAnswer>;
  check: () => Promise<Verdict>;
  /** Commits the accepted fix and returns the commit. */
  commit: () => Promise<string>;
  log: (message: string) => void;
  /** Called with each rejection and the try it is for. */
  onReject?: (verdict: Rejected, attempt: number) => Promise<void>;
}

export type FixOutcome = { accepted: true; commit: string } | { accepted: false; reason: string };

/**
 * One round of fixing: asks Tirion (unless a try in this round already ran, as after a restart),
 * checks the worktree, sends a rejection back at most until `MAX_FIX_ATTEMPTS` tries are used, and
 * commits once the checks pass.
 */
export async function runFixer(input: FixerInput): Promise<FixOutcome> {
  let attempts = input.attemptsUsed;
  if (attempts === 0) {
    await input.ask();
    attempts = 1;
  }
  for (;;) {
    const verdict = await input.check();
    if (verdict.ok) {
      break;
    }
    const first = verdict.reason.split("\n")[0] as string;
    input.log(`fix rejected: ${first}`);
    await input.onReject?.(verdict, attempts);
    if (attempts >= MAX_FIX_ATTEMPTS || verdict.final === true) {
      return { accepted: false, reason: `fix rejected after ${attempts} tries: ${first}` };
    }
    attempts++;
    input.log(`asking Tirion to fix it again (try ${attempts} of ${MAX_FIX_ATTEMPTS})`);
    await input.ask(verdict.reason);
  }
  const commit = await input.commit();
  input.log(`fix accepted and committed: ${commit.slice(0, 12)}`);
  return { accepted: true, commit };
}
