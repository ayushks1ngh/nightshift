import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { freezeTest, type Ledger } from "../ledger/index.js";
import type { Lesson } from "../memory/lessons.js";
import type { PreviewRules, TargetConfig } from "../target/config.js";
import { exec as realExec, type Exec } from "../target/exec.js";
import { changedFiles, commitFile } from "../target/git.js";
import { isNode } from "../target/junit.js";
import { runTests as realRunTests, type TestRun } from "../target/run-tests.js";

/** What the Reproducer returns. */
export interface Reproduction {
  testPath: string;
  testId: string;
  expectedSymptom: string;
}

/**
 * A check's result. An accepted reproduction carries the failure output, for the morning report. A
 * `final` rejection is one no further try can fix, so no try is spent on it. `lessons` is what the
 * rejection teaches later work, as facts the check itself established (D59).
 */
export type Verdict = { ok: true; failure?: string } | Rejected;
export interface Rejected {
  ok: false;
  reason: string;
  final?: boolean;
  lessons?: readonly Lesson[];
}

/** How many times a rejected reproduction goes back to Tirion. */
export const MAX_VERIFY_RETRIES = 2;
export const VERIFY_TEST_MS = 5 * 60_000;

/** `tests/hindsight/test_black_1234.py` for bug `black-1234`, `tests/hindsight/test_packaging_928.py` for `packaging-928`. */
export function reproTestPath(config: TargetConfig, bugId: string): string {
  return `${config.reproDir}/test_${bugId.replace(/-/g, "_")}.py`;
}

export const normalizeSpace = (text: string) => text.replace(/\s+/g, " ").trim();

const SETUP_ERRORS = /\b(ImportError|ModuleNotFoundError|SyntaxError|NameError)\b/;
const MISSING_FIXTURE = /fixture '[^']*' not found/;
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Why a failure is a broken test rather than the bug, or undefined when it looks like the bug. */
export const setupProblem = (failureText: string, testPath: string): string | undefined => setupFault(failureText, testPath)?.reason;

function setupFault(failureText: string, testPath: string): { reason: string; lesson: Lesson } | undefined {
  const error = SETUP_ERRORS.exec(failureText)?.[1];
  if (error !== undefined) {
    return { reason: `the test fails with ${error}, which means the test is broken, not that it shows the bug`, lesson: { kind: "setup_error", error } };
  }
  if (MISSING_FIXTURE.test(failureText)) {
    return { reason: "the test uses a fixture that does not exist", lesson: { kind: "missing_fixture" } };
  }
  // pytest ends a traceback with `<file>:<line>: <exception>` for the frame that raised.
  if (new RegExp(`^${escapeRegExp(testPath)}:\\d+: AttributeError`, "m").test(failureText)) {
    return { reason: "the test fails with an AttributeError raised in the test file itself", lesson: { kind: "setup_error", error: "AttributeError" } };
  }
  return undefined;
}

export interface CheckInput {
  worktree: string;
  base: string;
  expectedPath: string;
  repro: Reproduction;
  timeoutMs?: number;
  exec?: Exec;
  runTests?: typeof realRunTests;
}

/** Checks one reproduction by running it. Plain code: no model decides whether it passed. */
export async function checkReproduction(input: CheckInput): Promise<Verdict> {
  const { repro, expectedPath } = input;
  const reject = (reason: string, ...lessons: Lesson[]): Verdict => ({ ok: false, reason, ...(lessons.length === 0 ? {} : { lessons }) });
  if (repro.testPath !== expectedPath) {
    return reject(`the test must be the new file ${expectedPath}, not ${repro.testPath}`);
  }
  if (!repro.testId.startsWith(`${expectedPath}::`)) {
    return reject(`the test id ${repro.testId} must name a test in ${expectedPath}, as ${expectedPath}::<test name>`);
  }
  const symptom = normalizeSpace(repro.expectedSymptom);
  if (symptom === "") {
    return reject("expectedSymptom is empty");
  }
  const changed = await changedFiles(input.worktree, input.base, input.exec ?? realExec);
  if (changed.length !== 1 || changed[0] !== expectedPath) {
    const list = changed.length === 0 ? "nothing" : changed.join(", ");
    return reject(`the only change must be the new file ${expectedPath}; the worktree changes ${list}`, ...(changed.length === 0 ? [] : [{ kind: "extra_files" } as const]));
  }
  const run: TestRun = await (input.runTests ?? realRunTests)(input.worktree, repro.testId, input.timeoutMs ?? VERIFY_TEST_MS);
  if (run.status === "cannot_run") {
    return reject(`the test could not run: ${run.reason ?? "unknown reason"}\n${run.output}`, { kind: "cannot_run" });
  }
  if (run.status === "pass") {
    return reject(`${repro.testId} passes on the current code, so it does not show the bug`, { kind: "not_reproduced" });
  }
  const test = run.tests.find((t) => isNode(t, repro.testId));
  if (test === undefined) {
    return reject(`${repro.testId} did not run; the tests that ran were ${run.tests.map((t) => t.id).join(", ") || "none"}`);
  }
  if (test.outcome !== "failed") {
    return reject(`${repro.testId} ended as ${test.outcome}, not failed: ${test.message}`, { kind: "cannot_run" });
  }
  const failure = `${test.message}\n${test.text}`;
  const fault = setupFault(failure, expectedPath);
  if (fault !== undefined) {
    return reject(`${fault.reason}: ${test.message}`, fault.lesson);
  }
  if (!normalizeSpace(failure).includes(symptom)) {
    return reject(`the failure output does not contain the expected symptom "${repro.expectedSymptom}". It was:\n${failure.slice(-2000)}`, { kind: "wrong_symptom" });
  }
  return { ok: true, failure };
}

export interface VerifyInput extends Omit<CheckInput, "repro"> {
  ledger: Ledger;
  nightId: string;
  bugId: string;
  /** The Reproducer's answer. */
  first: Reproduction;
  /** Retries already used, from the ledger, so a restart never grants more. */
  retriesUsed: number;
  /** Resumes the same Tirion session with the rejection, and returns its new answer. */
  retry: (reason: string) => Promise<Reproduction>;
  log: (message: string) => void;
  /** Called with each rejection and the retries used before it. */
  onReject?: (verdict: Rejected, retries: number) => Promise<void>;
  check?: (repro: Reproduction) => Promise<Verdict>;
  /**
   * Set for a formatting style bug on a target with a preview style: the test must turn preview on,
   * or it is rejected before it runs and goes back to Tirion (D44).
   */
  preview?: PreviewRules;
}

/**
 * Why the test at `expectedPath` cannot be accepted for a style bug: nothing in it turns preview on.
 * Undefined when it does, when there are no preview rules, or when the file is missing (the check
 * says so).
 */
export function previewProblem(worktree: string, expectedPath: string, preview: PreviewRules | undefined): string | undefined {
  const file = join(worktree, expectedPath);
  if (preview === undefined || !existsSync(file) || preview.testText.test(readFileSync(file, "utf8"))) {
    return undefined;
  }
  return (
    `this is a formatting style bug, and the project's rules put a style fix behind preview, so the test must format with preview on ` +
    `(for example ${preview.howTo}); ` +
    `nothing in ${expectedPath} turns preview on. A test that fails in the stable style can only pass if the stable style changes, which the rules forbid`
  );
}

export type VerifyOutcome =
  | { accepted: true; repro: Reproduction; sha256: string; commit: string; failure?: string }
  | { accepted: false; reason: string };

export const sha256File = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

/**
 * Checks the reproduction, sends a rejection back to Tirion at most `MAX_VERIFY_RETRIES` times in
 * all, and on acceptance freezes the test (path and sha256 in the ledger) and commits it on the
 * worktree's branch as Hindsight. For a style bug (`preview`), a test that does not turn preview on
 * is rejected before it runs.
 */
export async function verifyReproduction(input: VerifyInput): Promise<VerifyOutcome> {
  const check = input.check ?? ((repro: Reproduction) => checkReproduction({ ...input, repro }));
  let repro = input.first;
  let retries = input.retriesUsed;
  let failure: string | undefined;
  for (;;) {
    const problem = previewProblem(input.worktree, input.expectedPath, input.preview);
    const verdict: Verdict = problem === undefined ? await check(repro) : { ok: false, reason: problem, lessons: [{ kind: "no_preview" }] };
    if (verdict.ok) {
      failure = verdict.failure;
      break;
    }
    input.log(`reproduction rejected: ${verdict.reason.split("\n")[0]}`);
    await input.onReject?.(verdict, retries);
    if (retries >= MAX_VERIFY_RETRIES) {
      return { accepted: false, reason: `reproduction rejected after ${retries} retries: ${verdict.reason.split("\n")[0]}` };
    }
    retries++;
    input.log(`asking Tirion to fix the test (retry ${retries} of ${MAX_VERIFY_RETRIES})`);
    repro = await input.retry(verdict.reason);
  }
  const sha256 = sha256File(join(input.worktree, input.expectedPath));
  freezeTest(input.ledger, input.nightId, input.bugId, input.expectedPath, sha256);
  const commit = await commitFile(
    input.worktree,
    input.expectedPath,
    `Add reproduction test for ${input.bugId}`,
    input.exec ?? realExec,
  );
  input.log(`reproduction accepted and frozen: ${input.expectedPath} sha256 ${sha256.slice(0, 12)}, commit ${commit.slice(0, 12)}`);
  return { accepted: true, repro, sha256, commit, ...(failure === undefined ? {} : { failure }) };
}
