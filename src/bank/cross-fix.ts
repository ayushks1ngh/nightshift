import { bankResult, listBank, recordBankResult, type BankEntry, type BankResult, type Ledger } from "../ledger/index.js";
import type { TargetConfig } from "../target/config.js";
import { exec as realExec, type Exec } from "../target/exec.js";
import { DEFAULT_WORKTREES_ROOT, freshDetachedWorktree, removeWorktree, type Clone } from "../target/git.js";
import { writeHsTest } from "../target/hs-test.js";
import type { runTests as realRunTests } from "../target/run-tests.js";
import { bankWorktreePath, describeVerdict, runBankedTest, type BankVerdict } from "./classify.js";

/** The cross-fix check's time limit per fix check. */
export const CROSS_FIX_MS = 10 * 60_000;

export interface CrossFixInput {
  ledger: Ledger;
  nightId: string;
  config: TargetConfig;
  clone: Clone;
  /** The bug whose fix passed its checks; its own banked test is left out. */
  bugId: string;
  /** Its worktree, with the fix in it. */
  worktree: string;
  /** The night's base: the tree before the fix. */
  base: string;
  python: string;
  log: (message: string) => void;
  worktreesRoot?: string;
  timeLimitMs?: number;
  now?: () => number;
  exec?: Exec;
  runTests?: typeof realRunTests;
}

/** A banked bug the fix also affects. */
export interface CrossFixHit {
  bugId: string;
  issue: number;
  reason?: string;
}

export interface CrossFixResult {
  /** Still broken without the fix, passes with it. */
  alsoFixes: CrossFixHit[];
  /** Passes without the fix, fails with it. */
  regressions: CrossFixHit[];
  /** Left unchecked for lack of time. */
  unchecked: string[];
}

/**
 * Runs the other banked tests against a fix that passed the Fixer's checks (D55). Each test's result
 * before the fix is its result at the night's base, checkpointed in the ledger (the bank rerun's
 * result when upstream's head is the base, otherwise run once per night in a scratch worktree). A
 * test still broken before and passing with the fix is "also fixes"; a test passing before and
 * failing with it is a regression. Tests that changed or could not tell before are not run with the
 * fix: they would show nothing. Code only; stops starting tests after `CROSS_FIX_MS`.
 */
export async function crossFixCheck(input: CrossFixInput): Promise<CrossFixResult> {
  const exec = input.exec ?? realExec;
  const now = input.now ?? Date.now;
  const deadline = now() + (input.timeLimitMs ?? CROSS_FIX_MS);
  const others = listBank(input.ledger, input.config.key).filter((entry) => entry.bugId !== input.bugId);
  const result: CrossFixResult = { alsoFixes: [], regressions: [], unchecked: [] };
  if (others.length === 0) {
    return result;
  }
  const deps = { python: input.python, preview: input.config.preview, importName: input.config.importName, exec, runTests: input.runTests };
  const befores = await resultsAtBase(input, others, deadline, exec);
  for (const entry of others) {
    const before = befores.get(entry.bugId);
    if (before === undefined) {
      result.unchecked.push(entry.bugId);
      continue;
    }
    if (before.status !== "still_broken" && before.status !== "fixed_upstream") {
      continue;
    }
    if (now() >= deadline) {
      result.unchecked.push(entry.bugId);
      continue;
    }
    const after = await runBankedTest(input.worktree, entry, deps);
    const hit = { bugId: entry.bugId, issue: entry.issue };
    if (before.status === "still_broken" && after.status === "fixed_upstream") {
      result.alsoFixes.push(hit);
      input.log(`cross-fix: also fixes upstream issue ${entry.issue}: its banked test fails without this fix and passes with it`);
    } else if (before.status === "fixed_upstream" && (after.status === "still_broken" || after.status === "changed")) {
      result.regressions.push({ ...hit, reason: describeAfter(after) });
      input.log(`cross-fix: regression: the banked test of upstream issue ${entry.issue} passes without this fix and fails with it`);
    }
  }
  if (result.unchecked.length > 0) {
    input.log(`cross-fix: out of time; not checked: ${result.unchecked.join(", ")}`);
  }
  return result;
}

const describeAfter = (verdict: BankVerdict) => (verdict.gist === undefined ? describeVerdict(verdict) : `fails with "${verdict.gist}"`);

/** Each banked test's result at the night's base: from the ledger, or run now and checkpointed. */
async function resultsAtBase(input: CrossFixInput, entries: readonly BankEntry[], deadline: number, exec: Exec): Promise<Map<string, BankResult>> {
  const { ledger, nightId, config } = input;
  const now = input.now ?? Date.now;
  const found = new Map<string, BankResult>();
  const missing: BankEntry[] = [];
  for (const entry of entries) {
    const known = bankResult(ledger, nightId, entry.bugId, input.base);
    if (known === undefined) {
      missing.push(entry);
    } else {
      found.set(entry.bugId, known);
    }
  }
  if (missing.length === 0) {
    return found;
  }
  const path = bankWorktreePath(input.worktreesRoot ?? DEFAULT_WORKTREES_ROOT, nightId, "base");
  try {
    await freshDetachedWorktree(input.clone, path, input.base, exec);
    await writeHsTest(path, input.python, exec, config.cacheEnv);
    for (const entry of missing) {
      if (now() >= deadline) {
        break;
      }
      const verdict = await runBankedTest(path, entry, { python: input.python, preview: config.preview, importName: config.importName, exec, runTests: input.runTests });
      found.set(entry.bugId, recordBankResult(ledger, config.key, { nightId, bugId: entry.bugId, bankId: entry.id, commitSha: input.base, ...verdict }));
    }
  } finally {
    await removeWorktree(input.clone, path, exec).catch(() => undefined);
  }
  return found;
}

/** Why a fix is rejected for its regressions, as the Fixer's own checks say it. */
export function regressionReason(regressions: readonly CrossFixHit[]): string {
  const list = regressions.map((r) => `upstream issue ${r.issue} (${r.reason ?? "fails"})`).join("; ");
  return `the fix breaks ${regressions.length} banked test(s) that pass without it: ${list}`;
}
