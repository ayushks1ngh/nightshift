import { join } from "node:path";
import { getBaseline, saveBaseline, type Baseline, type Ledger } from "../ledger/index.js";
import type { TargetConfig } from "./config.js";
import type { TargetEnv } from "./env.js";
import { exec as realExec, type Exec } from "./exec.js";
import { DEFAULT_WORKTREES_ROOT, freshDetachedWorktree, removeWorktree, type Clone } from "./git.js";
import { writeHsTest } from "./hs-test.js";
import { runTests as realRunTests } from "./run-tests.js";

/** How a baseline error's message starts. */
export const BASELINE_ERROR = "the full suite could not run at the base";

/**
 * The full suite could not run at a base: an error of the environment or the old code, not of the
 * bug being worked (D54).
 */
export class BaselineError extends Error {
  override name = "BaselineError";
}

/** The baseline run's time limit. */
export const BASELINE_MS = 15 * 60_000;

export interface BaselineOptions {
  worktreesRoot?: string;
  exec?: Exec;
  runTests?: typeof realRunTests;
  log?: (message: string) => void;
}

/**
 * The full suite's result at the night's base commit: run once in a clean worktree and kept in the
 * ledger, so a resumed night (same target, same base) reuses it. Throws a `BaselineError`, with the
 * reason, when the suite cannot run at all; the night cannot judge a fix without it.
 */
export async function ensureBaseline(
  ledger: Ledger,
  config: TargetConfig,
  clone: Clone,
  env: TargetEnv,
  base: string,
  options: BaselineOptions = {},
): Promise<Baseline> {
  const known = getBaseline(ledger, config.key, base);
  if (known !== undefined) {
    options.log?.(`reusing the baseline at ${base.slice(0, 12)}: ${describeBaseline(known)}`);
    return known;
  }
  const exec = options.exec ?? realExec;
  const path = join(options.worktreesRoot ?? DEFAULT_WORKTREES_ROOT, `baseline-${base.slice(0, 12)}`);
  options.log?.(`running the full suite at the base ${base.slice(0, 12)} for the baseline`);
  try {
    const worktree = await freshDetachedWorktree(clone, path, base, exec);
    await writeHsTest(worktree, env.python, exec, config.cacheEnv);
    const run = await (options.runTests ?? realRunTests)(worktree, config.testDir, BASELINE_MS, exec);
    if (run.status === "cannot_run") {
      throw new BaselineError(`${BASELINE_ERROR} ${base.slice(0, 12)}: ${run.reason ?? "unknown reason"}`);
    }
    const failing = run.tests.filter((t) => t.outcome === "failed" || t.outcome === "error");
    const baseline: Baseline = {
      passed: run.counts.passed,
      failed: failing.length,
      skipped: run.counts.skipped,
      failingIds: failing.map((t) => t.id),
    };
    saveBaseline(ledger, config.key, base, baseline);
    options.log?.(`baseline at ${base.slice(0, 12)}: ${describeBaseline(baseline)}`);
    return baseline;
  } finally {
    await removeWorktree(clone, path, exec).catch(() => undefined);
  }
}

export function describeBaseline(baseline: Baseline): string {
  const failing = baseline.failingIds.length === 0 ? "" : ` (${baseline.failingIds.join(", ")})`;
  return `${baseline.passed} passed, ${baseline.failed} failed${failing}, ${baseline.skipped} skipped`;
}
