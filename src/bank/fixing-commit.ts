import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  BISECT_GOOD,
  bisectScript,
  cleanGit,
  cleanUpBisect,
  firstBadCommit,
  IDENTITY,
  judgeCommit,
  LOCATE_MS,
  type CommitTestArgs,
} from "../roles/locator.js";
import { VERIFY_TEST_MS } from "../roles/verifier.js";
import { exec as realExec, tail, type Exec } from "../target/exec.js";
import { DEFAULT_WORKTREES_ROOT, freshDetachedWorktree, gitEnv, type Clone } from "../target/git.js";
import { writeHsTest } from "../target/hs-test.js";
import type { runTests as realRunTests } from "../target/run-tests.js";

/** The commit that fixed a banked bug upstream. */
export interface FixingCommit {
  sha: string;
  subject: string;
  date: string;
}

export type FixingCommitResult = { found: true; commit: FixingCommit; bisectLog: string } | { found: false; reason: string; bisectLog?: string };

export interface FixingCommitInput {
  clone: Clone;
  nightId: string;
  bugId: string;
  /** The banked base, where the test failed. */
  base: string;
  /** Upstream's head, where the test now passes. */
  head: string;
  testPath: string;
  testId: string;
  testText: string;
  expectedSymptom: string;
  python: string;
  log: (message: string) => void;
  worktreesRoot?: string;
  timeLimitMs?: number;
  exec?: Exec;
  runTests?: typeof realRunTests;
}

/** `.omega/worktrees/<night>/<bug>-fixbisect`. */
export const fixBisectPath = (root: string, nightId: string, bugId: string) => resolve(root, nightId, `${bugId}-fixbisect`);

const TERMS = { bad: "fixed", good: "broken" };

/**
 * Finds the upstream commit that fixed a banked bug: `git bisect` between the banked base (broken)
 * and upstream's head (fixed), with `--term-old broken --term-new fixed` and the Locator's bisect
 * script and controlled environment, the test's verdicts inverted. Says honestly when it cannot tell:
 * the base is not in head's history, the test does not fail with the symptom at the base in tonight's
 * environment, the bisect timed out, or only skipped commits are left. Never guesses. The bisect is
 * always reset and its worktree removed, after errors too, and a leftover one is cleared first.
 */
export async function findFixingCommit(input: FixingCommitInput): Promise<FixingCommitResult> {
  const exec = input.exec ?? realExec;
  const path = fixBisectPath(input.worktreesRoot ?? DEFAULT_WORKTREES_ROOT, input.nightId, input.bugId);
  const files = { frozenCopy: `${path}-test.py`, args: `${path}-args.json`, script: `${path}-run.sh` };
  const deadline = Date.now() + (input.timeLimitMs ?? LOCATE_MS);
  const left = () => Math.max(1000, deadline - Date.now());
  const short = (sha: string) => sha.slice(0, 12);
  await cleanUpBisect(input.clone, path, files, exec);
  try {
    const ancestor = await exec("git", ["merge-base", "--is-ancestor", input.base, input.head], { cwd: input.clone.dir, timeoutMs: 60_000, env: gitEnv() });
    if (ancestor.code !== 0 || ancestor.timedOut) {
      return { found: false, reason: `could not tell: the banked base ${short(input.base)} is not in the history of upstream's head ${short(input.head)}` };
    }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(files.frozenCopy, input.testText);
    const args: CommitTestArgs = {
      worktree: path,
      frozenCopy: files.frozenCopy,
      testPath: input.testPath,
      testId: input.testId,
      expectedSymptom: input.expectedSymptom,
      python: input.python,
      timeoutMs: VERIFY_TEST_MS,
      ...(input.clone.config.importName === undefined ? {} : { importName: input.clone.config.importName }),
      invert: true,
    };
    // git trusts the two ends it is given, so the broken end is checked first, in tonight's environment.
    await freshDetachedWorktree(input.clone, path, input.base, exec);
    await writeHsTest(path, input.python, exec, input.clone.config.cacheEnv);
    const atBase = await judgeCommit({ ...args, timeoutMs: Math.min(VERIFY_TEST_MS, left()) }, { exec, runTests: input.runTests });
    if (atBase.code !== BISECT_GOOD) {
      const why = atBase.reason ?? "it passes";
      return { found: false, reason: `could not tell: at the banked base ${short(input.base)} the test does not fail with the symptom (${why})` };
    }
    writeFileSync(files.args, JSON.stringify(args));
    writeFileSync(files.script, bisectScript(files.args));
    await cleanGit(exec, path, ["bisect", "start", "--term-old", TERMS.good, "--term-new", TERMS.bad, input.head, input.base]);
    const run = await exec("git", [...IDENTITY, "bisect", "run", "sh", files.script], { cwd: path, timeoutMs: left(), env: gitEnv() });
    const bisectLog = await cleanGit(exec, path, ["bisect", "log"]);
    if (run.timedOut) {
      return { found: false, reason: "could not tell: the bisect timed out", bisectLog };
    }
    const first = await firstBadCommit(exec, path, TERMS);
    if (first === undefined) {
      const output = tail(`${run.stdout}\n${run.stderr}`, 3);
      return { found: false, reason: `could not tell: the bisect named no single commit (git bisect run exited ${run.code}): ${output}`, bisectLog };
    }
    const shown = await cleanGit(exec, input.clone.dir, ["show", "-s", "--format=%H%n%s%n%aI", first]);
    const [sha = "", subject = "", date = ""] = shown.trim().split("\n");
    input.log(`bug bank: fixed upstream by ${short(sha)} "${subject}" on ${date}`);
    return { found: true, commit: { sha, subject, date }, bisectLog };
  } finally {
    await cleanUpBisect(input.clone, path, files, exec);
  }
}
