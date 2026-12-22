import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { BankEntry, BankStatus } from "../ledger/index.js";
import { outputGist, ownCodeProblem } from "../roles/locator.js";
import { normalizeSpace, setupProblem, VERIFY_TEST_MS } from "../roles/verifier.js";
import type { PreviewRules } from "../target/config.js";
import type { Exec } from "../target/exec.js";
import { isNode } from "../target/junit.js";
import { runTests as realRunTests, type TestRun } from "../target/run-tests.js";

/** What one banked test showed at one tree, and why. */
export interface BankVerdict {
  status: BankStatus;
  /** The failure's gist, when it failed. */
  gist?: string;
  /** Why it could not tell, or how the failure changed. */
  reason?: string;
}

const MAX_GIST = 300;

/** `.omega/worktrees/<night>/bank-<label>`: a scratch worktree for the bank. */
export const bankWorktreePath = (root: string, nightId: string, label: string) => resolve(root, nightId, `bank-${label}`);

/** The short failure gist: the failure's first non-empty line, spaces normalized, at most 300 characters. */
export function failureGist(failure: string): string {
  const first = failure.split("\n").find((line) => line.trim() !== "") ?? "";
  const gist = normalizeSpace(first);
  return gist.length > MAX_GIST ? `${gist.slice(0, MAX_GIST - 3)}...` : gist;
}

/**
 * Classifies a run of a banked test, by code: it passes (`fixed_upstream`); it fails and its failure
 * still contains the banked gist (`still_broken`); it fails some other way (`changed`); or it could
 * not run, timed out, was skipped, or failed with a setup error (`cant_tell`).
 */
export function classifyRun(run: TestRun, entry: Pick<BankEntry, "testId" | "testPath" | "failureGist">): BankVerdict {
  const cantTell = (reason: string): BankVerdict => ({ status: "cant_tell", reason });
  if (run.status === "cannot_run") {
    const gist = outputGist(run.output);
    return cantTell(`the test could not run: ${run.reason ?? "unknown reason"}${gist === "" ? "" : `; output: ${gist}`}`);
  }
  const test = run.tests.find((t) => isNode(t, entry.testId));
  if (test === undefined) {
    return cantTell("the test is not in the test report");
  }
  if (test.outcome === "passed") {
    return { status: "fixed_upstream" };
  }
  if (test.outcome === "skipped") {
    return cantTell(`the test was skipped: ${failureGist(test.message)}`);
  }
  const failure = `${test.message}\n${test.text}`;
  const gist = failureGist(failure);
  const problem = setupProblem(failure, entry.testPath);
  if (problem !== undefined) {
    return { status: "cant_tell", gist, reason: problem };
  }
  if (normalizeSpace(failure).includes(normalizeSpace(entry.failureGist))) {
    return { status: "still_broken", gist };
  }
  return { status: "changed", gist, reason: `it failed with "${entry.failureGist}" and now fails with "${gist}"` };
}

export interface RunBankedDeps {
  python: string;
  /** The target's preview rules; a test banked under them must still turn preview on (D44). */
  preview?: PreviewRules;
  /** The target's package (`TargetConfig.importName`), which must load from the tree; without one, no import check is made. */
  importName?: string;
  timeoutMs?: number;
  exec?: Exec;
  runTests?: typeof realRunTests;
}

/**
 * Writes a banked test into `worktree`, runs its node id the way the Verifier does (same `hs-test`,
 * same time limit), classifies the result, and removes the file again. Never throws: anything that
 * goes wrong is `cant_tell`. A path the tree already has is left alone, so a tree's own file is
 * never overwritten.
 */
export async function runBankedTest(worktree: string, entry: BankEntry, deps: RunBankedDeps): Promise<BankVerdict> {
  const target = join(worktree, entry.testPath);
  if (existsSync(target)) {
    return { status: "cant_tell", reason: `${entry.testPath} already exists in this tree` };
  }
  if (entry.needsPreview && deps.preview !== undefined && !deps.preview.testText.test(entry.testText)) {
    return { status: "cant_tell", reason: "a style bug's test must turn preview on, and this one does not" };
  }
  try {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, entry.testText);
    const problem = deps.importName === undefined ? undefined : await ownCodeProblem(worktree, deps.python, deps.importName, deps.exec);
    if (problem !== undefined) {
      return { status: "cant_tell", reason: problem };
    }
    const run = await (deps.runTests ?? realRunTests)(worktree, entry.testId, deps.timeoutMs ?? VERIFY_TEST_MS, deps.exec);
    return classifyRun(run, entry);
  } catch (error) {
    return { status: "cant_tell", reason: `the run failed: ${(error as Error).message}` };
  } finally {
    rmSync(target, { force: true });
  }
}

/** How a verdict reads in the night's log. */
export function describeVerdict(verdict: BankVerdict): string {
  const words: Record<BankStatus, string> = {
    still_broken: "still broken",
    fixed_upstream: "passes",
    changed: "fails differently",
    cant_tell: "can't tell",
  };
  const why = verdict.reason ?? (verdict.status === "still_broken" ? verdict.gist : undefined);
  return `${words[verdict.status]}${why === undefined || why === "" ? "" : ` (${why})`}`;
}
