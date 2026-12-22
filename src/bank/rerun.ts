import {
  BANK_STATUSES,
  bankFix,
  bankHead,
  bankResult,
  keepBankHead,
  knownFix,
  lastChecked,
  listBank,
  listBankResults,
  recordBankFix,
  recordBankResult,
  type BankEntry,
  type BankStatus,
  type Ledger,
} from "../ledger/index.js";
import type { RetryOptions } from "../net/retry.js";
import { LOCATE_MS } from "../roles/locator.js";
import type { TargetConfig } from "../target/config.js";
import { exec as realExec, type Exec } from "../target/exec.js";
import { DEFAULT_WORKTREES_ROOT, fetchUpstreamHead, freshDetachedWorktree, removeWorktree, type Clone } from "../target/git.js";
import { writeHsTest } from "../target/hs-test.js";
import type { runTests as realRunTests } from "../target/run-tests.js";
import { bankWorktreePath, describeVerdict, runBankedTest } from "./classify.js";
import { findFixingCommit, type FixingCommitInput, type FixingCommitResult } from "./fixing-commit.js";
import { migrateBank } from "./migrate.js";

/** The bank rerun's whole time limit per night, bisects included. */
export const BANK_RERUN_MS = 25 * 60_000;

export interface BankRerunInput {
  ledger: Ledger;
  nightId: string;
  config: TargetConfig;
  clone: Clone;
  /** The night's Python environment, the Verifier's. */
  python: string;
  log: (message: string, bugId?: string) => void;
  worktreesRoot?: string;
  timeLimitMs?: number;
  /** The clock for the time limit; replaced in tests. */
  now?: () => number;
  exec?: Exec;
  runTests?: typeof realRunTests;
  /** Fetches upstream's head; replaced in tests. */
  fetchHead?: (clone: Clone) => Promise<string>;
  findFix?: (input: FixingCommitInput) => Promise<FixingCommitResult>;
  retry?: RetryOptions;
}

export interface BankRerunSummary {
  head?: string;
  counts: Record<BankStatus, number>;
  /** Tests run by this call; those already checkpointed tonight are not run again. */
  ran: number;
  /** Bugs left for another night: out of time. */
  skipped: string[];
}

const zeroCounts = (): Record<BankStatus, number> => Object.fromEntries(BANK_STATUSES.map((s) => [s, 0])) as Record<BankStatus, number>;

/** Bugs never checked first, then the longest unchecked, then by bank id. */
export function oldestCheckedFirst(entries: readonly BankEntry[], checked: ReadonlyMap<string, string>): BankEntry[] {
  return [...entries].sort((a, b) => {
    const [x, y] = [checked.get(a.bugId) ?? "", checked.get(b.bugId) ?? ""];
    return x < y ? -1 : x > y ? 1 : a.id - b.id;
  });
}

/**
 * Reruns the bug bank at the start of a live night (D55). Code only, no model. Fills the bank once
 * from earlier nights' notes, fetches upstream's default branch read-only (kept for the night, so a
 * restart reruns at the same commit), writes each banked test into a scratch worktree at that commit
 * and runs it as the Verifier would, oldest-checked first, checkpointing each result in the ledger.
 * For each test that now passes it bisects for the fixing commit, once per bug and night. Stops
 * starting work after `BANK_RERUN_MS` and logs what it skipped. When upstream cannot be fetched it
 * logs that and returns: the work lane never waits on the bank.
 */
export async function rerunBank(input: BankRerunInput): Promise<BankRerunSummary> {
  const { ledger, nightId, config } = input;
  const exec = input.exec ?? realExec;
  const root = input.worktreesRoot ?? DEFAULT_WORKTREES_ROOT;
  const now = input.now ?? Date.now;
  const deadline = now() + (input.timeLimitMs ?? BANK_RERUN_MS);
  const say = input.log;
  const counts = zeroCounts();

  await migrateBank({ ledger, target: config.key, clone: input.clone, log: say, worktreesRoot: root, exec });
  const entries = listBank(ledger, config.key);
  if (entries.length === 0) {
    say("bug bank: empty; nothing to rerun");
    return { counts, ran: 0, skipped: [] };
  }
  let head = bankHead(ledger, nightId);
  if (head === undefined) {
    try {
      const fetched = await (input.fetchHead ?? ((clone: Clone) => fetchUpstreamHead(clone, { exec, retry: input.retry, log: say })))(input.clone);
      head = keepBankHead(ledger, nightId, config.key, fetched);
    } catch (error) {
      say(`bug bank: could not fetch ${config.upstream} ${config.defaultBranch}, so the bank is not rerun tonight: ${(error as Error).message}`);
      return { counts, ran: 0, skipped: entries.map((e) => e.bugId) };
    }
  }
  say(`bug bank: rerunning ${entries.length} banked test(s) at ${config.upstream} ${config.defaultBranch} ${head.slice(0, 12)}`);

  const todo = oldestCheckedFirst(
    entries.filter((e) => bankResult(ledger, nightId, e.bugId, head as string) === undefined),
    lastChecked(ledger, config.key),
  );
  const skipped: string[] = [];
  let ran = 0;
  if (todo.length > 0) {
    const path = bankWorktreePath(root, nightId, "head");
    try {
      await freshDetachedWorktree(input.clone, path, head, exec);
      await writeHsTest(path, input.python, exec, config.cacheEnv);
      for (const entry of todo) {
        if (now() >= deadline) {
          skipped.push(entry.bugId);
          continue;
        }
        const verdict = await runBankedTest(path, entry, { python: input.python, preview: config.preview, importName: config.importName, exec, runTests: input.runTests });
        recordBankResult(ledger, config.key, { nightId, bugId: entry.bugId, bankId: entry.id, commitSha: head, ...verdict });
        ran++;
        say(`bug bank: upstream issue ${entry.issue} ${describeVerdict(verdict)}`, entry.bugId);
      }
    } finally {
      await removeWorktree(input.clone, path, exec).catch(() => undefined);
    }
  }

  const results = listBankResults(ledger, nightId, head);
  for (const result of results) {
    counts[result.status]++;
  }
  const bisectSkipped = await bisectFixed(input, head, entries, deadline, exec);
  const outOfTime = [...skipped, ...bisectSkipped];
  if (outOfTime.length > 0) {
    say(`bug bank: out of time (${Math.round((input.timeLimitMs ?? BANK_RERUN_MS) / 60_000)} min); left for another night: ${outOfTime.join(", ")}`);
  }
  say(
    `bug bank: ${counts.still_broken} still broken, ${counts.fixed_upstream} fixed upstream, ${counts.changed} changed, ` +
      `${counts.cant_tell} can't tell (of ${entries.length} banked)`,
  );
  return { head, counts, ran, skipped: outOfTime };
}

/**
 * The fixing commit of each test that passes at `head` tonight, once per bug and night: reused from an
 * earlier night that found it for the same test, otherwise bisected. Returns the bugs left for lack of time.
 */
async function bisectFixed(input: BankRerunInput, head: string, entries: readonly BankEntry[], deadline: number, exec: Exec): Promise<string[]> {
  const { ledger, nightId, config } = input;
  const now = input.now ?? Date.now;
  const skipped: string[] = [];
  for (const result of listBankResults(ledger, nightId, head).filter((r) => r.status === "fixed_upstream")) {
    const entry = entries.find((e) => e.bugId === result.bugId);
    if (entry === undefined || bankFix(ledger, nightId, entry.bugId) !== undefined) {
      continue;
    }
    const say = (message: string) => input.log(message, entry.bugId);
    const base = { nightId, bugId: entry.bugId, bankId: entry.id, testSha: entry.sha256, headSha: head };
    const known = knownFix(ledger, config.key, entry.bugId, entry.sha256);
    if (known !== undefined) {
      recordBankFix(ledger, config.key, { ...base, found: true, sha: known.sha, subject: known.subject, date: known.date });
      say(`bug bank: fixing commit already known from night ${known.nightId}: ${known.sha?.slice(0, 12)}`);
      continue;
    }
    if (now() >= deadline) {
      skipped.push(`${entry.bugId} (bisect)`);
      continue;
    }
    let found: FixingCommitResult;
    try {
      found = await (input.findFix ?? findFixingCommit)({
        clone: input.clone,
        nightId,
        bugId: entry.bugId,
        base: entry.baseSha,
        head,
        testPath: entry.testPath,
        testId: entry.testId,
        testText: entry.testText,
        expectedSymptom: entry.expectedSymptom,
        python: input.python,
        log: say,
        worktreesRoot: input.worktreesRoot,
        timeLimitMs: Math.min(LOCATE_MS, Math.max(1000, deadline - now())),
        exec,
        runTests: input.runTests,
      });
    } catch (error) {
      found = { found: false, reason: `could not tell: the bisect failed: ${(error as Error).message}` };
    }
    if (found.found) {
      recordBankFix(ledger, config.key, { ...base, found: true, ...found.commit });
    } else {
      recordBankFix(ledger, config.key, { ...base, found: false, reason: found.reason });
      say(`bug bank: no fixing commit named: ${found.reason}`);
    }
  }
  return skipped;
}
