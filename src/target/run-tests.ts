import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exec as realExec, tail, withoutSecrets, type Exec } from "./exec.js";
import { HS_TEST } from "./hs-test.js";
import { parseJunit, type TestCase } from "./junit.js";

export type TestRunStatus = "pass" | "fail" | "cannot_run";

export interface TestCounts {
  total: number;
  passed: number;
  failed: number;
  error: number;
  skipped: number;
}

export interface TestRun {
  status: TestRunStatus;
  tests: TestCase[];
  counts: TestCounts;
  durationMs: number;
  /** Why the run is `cannot_run`. */
  reason?: string;
  /** The end of pytest's console output, for messages. */
  output: string;
}

// pytest: 2 interrupted, 3 internal error, 4 usage error, 5 no tests collected.
const CANNOT_RUN_EXITS = new Set([2, 3, 4, 5]);

export function countTests(tests: readonly TestCase[]): TestCounts {
  const counts: TestCounts = { total: tests.length, passed: 0, failed: 0, error: 0, skipped: 0 };
  for (const test of tests) {
    counts[test.outcome]++;
  }
  return counts;
}

/**
 * Runs `./hs-test <selector> -p no:cacheprovider <pytestArgs> --junitxml=<tmp>` in the worktree and
 * reads the JUnit report. `cannot_run` when pytest exits 2 to 5, the time limit is hit, the report
 * is missing, or a module could not be collected.
 */
export async function runTests(
  worktree: string,
  selector: string | readonly string[],
  timeoutMs: number,
  exec: Exec = realExec,
  pytestArgs: readonly string[] = [],
): Promise<TestRun> {
  const temp = mkdtempSync(join(tmpdir(), "hs-junit-"));
  const xmlPath = join(temp, "junit.xml");
  const selectors = typeof selector === "string" ? [selector] : [...selector];
  const started = Date.now();
  try {
    const result = await exec(join(worktree, HS_TEST), [...selectors, "-p", "no:cacheprovider", ...pytestArgs, `--junitxml=${xmlPath}`], {
      cwd: worktree,
      timeoutMs,
      env: withoutSecrets(),
    });
    const durationMs = Date.now() - started;
    const output = tail(`${result.stdout}\n${result.stderr}`, 30);
    const base = { durationMs, output };
    const empty = { ...base, tests: [], counts: countTests([]) };
    if (result.timedOut) {
      return { ...empty, status: "cannot_run", reason: `timed out after ${Math.round(timeoutMs / 1000)} s` };
    }
    let report;
    try {
      report = parseJunit(readFileSync(xmlPath, "utf8"));
    } catch (error) {
      return { ...empty, status: "cannot_run", reason: `no test report (exit ${result.code}): ${(error as Error).message}` };
    }
    const found = { ...base, tests: report.tests, counts: countTests(report.tests) };
    if (CANNOT_RUN_EXITS.has(result.code)) {
      return { ...found, status: "cannot_run", reason: `pytest exited ${result.code}` };
    }
    if (report.collectionErrors.length > 0) {
      const first = report.collectionErrors[0] as TestCase;
      return { ...found, status: "cannot_run", reason: `collection error in ${first.id}: ${tail(first.text, 3)}` };
    }
    if (result.code === 0) {
      return { ...found, status: "pass" };
    }
    if (result.code === 1) {
      return { ...found, status: "fail" };
    }
    return { ...found, status: "cannot_run", reason: `pytest exited ${result.code}` };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
