import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { Baseline } from "../ledger/index.js";
import { VERIFY_TEST_MS } from "../roles/verifier.js";
import { exec as realExec, execOk, tail, type Exec } from "../target/exec.js";
import { git, type Clone } from "../target/git.js";
import { writeHsTest } from "../target/hs-test.js";
import { isNode, type TestCase } from "../target/junit.js";
import { runTests as realRunTests, type TestRun } from "../target/run-tests.js";
import type { BacktestCase } from "./miner.js";
import { extractCommit, historyFreeWorkspace, type Workspace } from "./workspace.js";

/** What the hidden scorer says about one backtest bug (D37). */
export type ScoreVerdict = "matches maintainers" | "differs" | "cannot score" | "invalid oracle" | "no fix";
export const VERDICTS: readonly ScoreVerdict[] = ["matches maintainers", "differs", "cannot score", "invalid oracle", "no fix"];

/** Whether our frozen test passes on the maintainers' real fix; `n/a` when there is no frozen test. */
export type Agreement = "yes" | "no" | "n/a";

export interface Score {
  verdict: ScoreVerdict;
  /** Why, in one line. */
  detail: string;
  /** The maintainers' tests that fail at the base (and not in the baseline): our fix must make them pass. */
  oracle: string[];
  ourTestAgrees: Agreement;
  agreeDetail: string;
}

export interface ScoreInput {
  clone: Clone;
  kase: BacktestCase;
  /** The agent's workspace, when one was made. Only read: its fix diff and its frozen test. */
  agent?: Workspace;
  /** Whether our checks accepted a fix (the bug reached `fixed`). */
  fixed: boolean;
  /** Our frozen reproduction test, when the Verifier froze one. */
  frozen?: { testPath: string; testId: string };
  python: string;
  /** The full suite at the base: tests already failing there are not part of the oracle. */
  baseline: Baseline;
  testDir: string;
  /** The bug's backtest folder; the scorer works in `score` and `score-real` inside it, never in the agent's. */
  dir: string;
  exec?: Exec;
  runTests?: typeof realRunTests;
}

/** How the scorer says the maintainers' tests could not run at the base (`cannot_run`). */
export const ORACLE_CANNOT_RUN = "the maintainers' tests could not run at the base";

/** The scorer's test runs may take as long as the full suite. */
export const SCORE_MS = 15 * 60_000;

const TEST_MODULE = /^test_.*\.py$|_test\.py$/;

/**
 * What to run for the maintainers' test files: the files themselves when all are test modules;
 * otherwise (a data file, such as one of black's `tests/data/cases/*.py`) the whole test folder,
 * since the modules that read data files are not in the diff.
 */
export function testSelector(testFiles: readonly string[], testDir: string): string[] {
  return testFiles.every((file) => TEST_MODULE.test(basename(file))) ? [...testFiles] : [testDir];
}

const brokenIds = (run: TestRun, baseline: Baseline): string[] => {
  const known = new Set(baseline.failingIds);
  return run.tests.filter((t) => (t.outcome === "failed" || t.outcome === "error") && !known.has(t.id)).map((t) => t.id);
};

const list = (ids: readonly string[]) => `${ids.slice(0, 5).join(", ")}${ids.length > 5 ? ` and ${ids.length - 5} more` : ""}`;

/**
 * Grades one backtest bug with the maintainers' own tests, after the agent is done with it:
 * 1. a fresh history-free workspace at the base, with the maintainers' test files from the fix commit;
 * 2. their tests must fail at the base, beyond the baseline's failures, or the oracle is invalid;
 * 3. our fix's `src/` diff is applied and the tests run again: all pass, `matches maintainers`; any
 *    fail, `differs`; cannot run, `cannot score`;
 * 4. separately, our frozen test is run on the maintainers' real `src/` change.
 * Nothing here is written to the agent's workspace, and the scorer's workspaces are removed after.
 */
export async function scoreBug(input: ScoreInput): Promise<Score> {
  const exec = input.exec ?? realExec;
  const run = input.runTests ?? realRunTests;
  const dir = join(input.dir, "score");
  try {
    const verdict = await grade(input, dir, exec, run);
    const agreement = await agrees(input, exec, run);
    return { ...verdict, ...agreement };
  } finally {
    for (const path of [dir, join(input.dir, "score-real")]) {
      rmSync(path, { recursive: true, force: true });
    }
  }
}

type Verdict = Pick<Score, "verdict" | "detail" | "oracle">;

async function grade(input: ScoreInput, dir: string, exec: Exec, run: typeof realRunTests): Promise<Verdict> {
  const { kase, baseline } = input;
  const ws = await historyFreeWorkspace(input.clone, kase.baseSha, dir, { exec, fresh: true });
  await extractCommit(input.clone, kase.mergeSha, ws.dir, kase.testFiles, exec);
  await writeHsTest(ws.dir, input.python, exec, input.clone.config.cacheEnv);
  const selector = testSelector(kase.testFiles, input.testDir);

  const before = await run(ws.dir, selector, SCORE_MS, exec);
  let oracle: string[] = [];
  if (before.status === "cannot_run") {
    // A test that cannot even be collected at the base (it imports what the fix added) still fails there.
    if (!before.reason?.startsWith("collection error")) {
      return { verdict: "cannot score", detail: `${ORACLE_CANNOT_RUN}: ${before.reason ?? "unknown reason"}`, oracle };
    }
  } else {
    oracle = brokenIds(before, baseline);
    if (oracle.length === 0) {
      return { verdict: "invalid oracle", detail: "the maintainers' tests do not fail at the base", oracle };
    }
  }
  if (!input.fixed || input.agent === undefined) {
    return { verdict: "no fix", detail: "our checks accepted no fix", oracle };
  }
  const patch = await git(exec, input.agent.dir, ["diff", "--binary", input.agent.root, "HEAD", "--", "src/"]);
  if (patch.trim() === "") {
    return { verdict: "no fix", detail: "our fix changes nothing under src/", oracle };
  }
  const applied = await applyPatch(ws.dir, patch, exec);
  if (applied !== undefined) {
    return { verdict: "cannot score", detail: `our fix's diff does not apply at the base: ${applied}`, oracle };
  }
  const after = await run(ws.dir, selector, SCORE_MS, exec);
  if (after.status === "cannot_run") {
    return { verdict: "cannot score", detail: `the maintainers' tests could not run with our fix: ${after.reason ?? "unknown reason"}`, oracle };
  }
  const passed = (id: string) => after.tests.some((t: TestCase) => isNode(t, id) && t.outcome === "passed");
  const stillFailing = oracle.filter((id) => !passed(id));
  const broken = brokenIds(after, baseline).filter((id) => !oracle.includes(id));
  const failing = [...stillFailing, ...broken];
  if (failing.length > 0) {
    return { verdict: "differs", detail: `with our fix, ${failing.length} of the maintainers' tests fail: ${list(failing)}`, oracle };
  }
  if (after.tests.length === 0) {
    return { verdict: "cannot score", detail: "no test ran with our fix", oracle };
  }
  const what = oracle.length === 0 ? "the maintainers' tests (not collectable at the base)" : `${oracle.length} maintainers' test(s) that failed at the base`;
  return { verdict: "matches maintainers", detail: `with our fix, ${what} pass`, oracle };
}

/** Whether our frozen test passes on the base plus the maintainers' real `src/` change. */
async function agrees(input: ScoreInput, exec: Exec, run: typeof realRunTests): Promise<Pick<Score, "ourTestAgrees" | "agreeDetail">> {
  const { kase, frozen, agent } = input;
  if (frozen === undefined || agent === undefined || !existsSync(join(agent.dir, frozen.testPath))) {
    return { ourTestAgrees: "n/a", agreeDetail: "no frozen test" };
  }
  const patch = await git(exec, input.clone.dir, ["diff", "--binary", kase.baseSha, kase.mergeSha, "--", "src/"]);
  if (patch.trim() === "") {
    return { ourTestAgrees: "n/a", agreeDetail: "the real fix changes nothing under src/" };
  }
  const ws = await historyFreeWorkspace(input.clone, kase.baseSha, join(input.dir, "score-real"), { exec, fresh: true });
  const applied = await applyPatch(ws.dir, patch, exec);
  if (applied !== undefined) {
    return { ourTestAgrees: "no", agreeDetail: `the real fix does not apply: ${applied}` };
  }
  const target = join(ws.dir, frozen.testPath);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(join(agent.dir, frozen.testPath), target);
  await writeHsTest(ws.dir, input.python, exec, input.clone.config.cacheEnv);
  const result = await run(ws.dir, frozen.testId, VERIFY_TEST_MS, exec);
  if (result.status === "pass") {
    return { ourTestAgrees: "yes", agreeDetail: "our frozen test passes on the real fix" };
  }
  const why = result.status === "cannot_run" ? `cannot run: ${result.reason ?? "unknown reason"}` : "fails";
  return { ourTestAgrees: "no", agreeDetail: `our frozen test ${why} on the real fix` };
}

/** Applies a patch in `dir`; returns why it failed, or undefined. */
async function applyPatch(dir: string, patch: string, exec: Exec): Promise<string | undefined> {
  const temp = mkdtempSync(join(tmpdir(), "hs-patch-"));
  try {
    const file = join(temp, "fix.patch");
    writeFileSync(file, patch.endsWith("\n") ? patch : `${patch}\n`);
    await execOk(exec, "git", ["apply", "--whitespace=nowarn", file], { cwd: dir, timeoutMs: 60_000 });
    return undefined;
  } catch (error) {
    return tail((error as Error).message, 2);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
