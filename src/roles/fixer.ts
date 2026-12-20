import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Baseline } from "../ledger/index.js";
import { exec as realExec, type Exec } from "../target/exec.js";
import { changedFiles } from "../target/git.js";
import { isNode } from "../target/junit.js";
import { runTests as realRunTests } from "../target/run-tests.js";
import { sha256File, VERIFY_TEST_MS, type Verdict } from "./verifier.js";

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
  exec?: Exec;
  runTests?: typeof realRunTests;
}

const firstLines = (text: string, n = 10) => text.trim().split("\n").slice(0, n).join("\n");

/**
 * Checks a fix by running code; no model decides. In order: the frozen test is unchanged, every
 * other changed path is under `src/`, the frozen test passes, the full suite has no failure beyond
 * the baseline's, and no fewer passing tests than the baseline.
 */
export async function checkFix(input: FixCheckInput): Promise<Verdict> {
  const reject = (reason: string): Verdict => ({ ok: false, reason });
  const testFile = join(input.worktree, input.testPath);
  if (!existsSync(testFile)) {
    return reject(`the frozen test ${input.testPath} was deleted`);
  }
  if (sha256File(testFile) !== input.frozenSha) {
    return reject(`the frozen test ${input.testPath} was changed; it must stay exactly as it was verified`);
  }
  const changed = (await changedFiles(input.worktree, input.base, input.exec ?? realExec)).filter((path) => path !== input.testPath);
  const outside = changed.filter((path) => !path.startsWith(FIX_DIR));
  if (outside.length > 0) {
    return reject(`only files under ${FIX_DIR} may change, but the worktree also changes ${outside.join(", ")}`);
  }
  if (changed.length === 0) {
    return reject(`nothing under ${FIX_DIR} changed, so there is no fix`);
  }
  const run = input.runTests ?? realRunTests;
  const test = await run(input.worktree, input.testId, VERIFY_TEST_MS);
  if (test.status !== "pass") {
    const failed = test.tests.find((t) => isNode(t, input.testId));
    const why = test.reason ?? (failed === undefined ? test.output : `${failed.outcome}: ${failed.message}\n${failed.text}`);
    return reject(`the frozen test ${input.testId} does not pass (${test.status}):\n${firstLines(why, 30)}`);
  }
  const suite = await run(input.worktree, input.testDir, SUITE_MS);
  if (suite.status === "cannot_run") {
    return reject(`the full suite could not run: ${suite.reason ?? "unknown reason"}\n${firstLines(suite.output)}`);
  }
  const known = new Set(input.baseline.failingIds);
  const broken = suite.tests.filter((t) => (t.outcome === "failed" || t.outcome === "error") && !known.has(t.id));
  if (broken.length > 0) {
    const first = broken[0] as (typeof broken)[number];
    const names = broken.slice(0, 10).map((t) => t.id).join(", ");
    return reject(
      `the full suite has ${broken.length} failure(s) it did not have before: ${names}\n` +
        `${first.id}: ${first.message}\n${firstLines(first.text, 30)}`,
    );
  }
  if (suite.counts.passed < input.baseline.passed) {
    return reject(`the full suite passed ${suite.counts.passed} tests, fewer than the ${input.baseline.passed} that pass at the base`);
  }
  return { ok: true };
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
    if (attempts >= MAX_FIX_ATTEMPTS) {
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
