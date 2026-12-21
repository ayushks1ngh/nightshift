import { timestamp, type Ledger } from "./db.js";

/** What a banked test showed at one commit (D55). */
export type BankStatus = "still_broken" | "fixed_upstream" | "changed" | "cant_tell";

export const BANK_STATUSES: readonly BankStatus[] = ["still_broken", "fixed_upstream", "changed", "cant_tell"];

/** A reproduction to keep in the bank. */
export interface BankInput {
  target: string;
  bugId: string;
  issue: number;
  testPath: string;
  testId: string;
  /** The test file's full text. */
  testText: string;
  sha256: string;
  expectedSymptom: string;
  /** The short failure gist: the failure's first line, or the expected symptom when no failure was kept. */
  failureGist: string;
  /** The base commit it failed on. */
  baseSha: string;
  /** The night it came from. */
  nightId: string;
  /** The Verifier held it to the target's preview rule (a style bug, D44). */
  needsPreview: boolean;
  source: "verifier" | "migration";
}

/** A bank entry: the newest row for its bug. */
export interface BankEntry extends BankInput {
  id: number;
  at: string;
}

/** One banked test's result at one commit in one night. */
export interface BankResult {
  nightId: string;
  bugId: string;
  bankId: number;
  commitSha: string;
  status: BankStatus;
  gist?: string;
  reason?: string;
  at: string;
}

/** The fixing commit of a banked bug, or why the bisect could not tell. */
export interface BankFix {
  nightId: string;
  bugId: string;
  bankId: number;
  testSha: string;
  headSha: string;
  found: boolean;
  sha?: string;
  subject?: string;
  date?: string;
  reason?: string;
  at: string;
}

interface EntryRow {
  id: number;
  target: string;
  bug_id: string;
  issue: number;
  test_path: string;
  test_id: string;
  test_text: string;
  sha256: string;
  expected_symptom: string;
  failure_gist: string;
  base_sha: string;
  night_id: string;
  needs_preview: number;
  source: "verifier" | "migration";
  at: string;
}

const toEntry = (row: EntryRow): BankEntry => ({
  id: row.id,
  target: row.target,
  bugId: row.bug_id,
  issue: row.issue,
  testPath: row.test_path,
  testId: row.test_id,
  testText: row.test_text,
  sha256: row.sha256,
  expectedSymptom: row.expected_symptom,
  failureGist: row.failure_gist,
  baseSha: row.base_sha,
  nightId: row.night_id,
  needsPreview: row.needs_preview === 1,
  source: row.source,
  at: row.at,
});

const NEWEST = `SELECT * FROM test_bank t WHERE t.id = (SELECT MAX(id) FROM test_bank WHERE target = t.target AND bug_id = t.bug_id)`;

/**
 * Keeps a reproduction in the bank. A bug already banked is refreshed by a newer row, never a
 * duplicate: the same test from the same night is kept once. Returns what happened.
 */
export function bankTest(ledger: Ledger, input: BankInput): "added" | "refreshed" | "unchanged" {
  const before = bankEntry(ledger, input.target, input.bugId);
  const { changes } = ledger.db
    .prepare(
      `INSERT OR IGNORE INTO test_bank (target, bug_id, issue, test_path, test_id, test_text, sha256, expected_symptom,
         failure_gist, base_sha, night_id, needs_preview, source, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.target,
      input.bugId,
      input.issue,
      input.testPath,
      input.testId,
      input.testText,
      input.sha256,
      input.expectedSymptom,
      input.failureGist,
      input.baseSha,
      input.nightId,
      input.needsPreview ? 1 : 0,
      input.source,
      timestamp(ledger),
    );
  if (Number(changes) === 0) {
    return "unchanged";
  }
  return before === undefined ? "added" : "refreshed";
}

/** The bank's entry for one bug: its newest row. */
export function bankEntry(ledger: Ledger, target: string, bugId: string): BankEntry | undefined {
  const row = ledger.db.prepare(`${NEWEST} AND t.target = ? AND t.bug_id = ?`).get(target, bugId);
  return row === undefined ? undefined : toEntry(row as unknown as EntryRow);
}

/** Every bug in the target's bank, one entry each (its newest row), by bug id. */
export function listBank(ledger: Ledger, target: string): BankEntry[] {
  const rows = ledger.db.prepare(`${NEWEST} AND t.target = ? ORDER BY t.bug_id`).all(target);
  return (rows as unknown as EntryRow[]).map(toEntry);
}

/** When each banked bug of the target was last checked, in any night; bugs never checked are absent. */
export function lastChecked(ledger: Ledger, target: string): Map<string, string> {
  const rows = ledger.db.prepare("SELECT bug_id, MAX(at) AS at FROM bank_results WHERE target = ? GROUP BY bug_id").all(target) as {
    bug_id: string;
    at: string;
  }[];
  return new Map(rows.map((row) => [row.bug_id, row.at]));
}

/** The upstream commit the night reruns the bank at, kept the first time so a restart uses the same one. */
export function keepBankHead(ledger: Ledger, nightId: string, target: string, headSha: string): string {
  ledger.db.prepare("INSERT OR IGNORE INTO bank_heads (night_id, target, head_sha, at) VALUES (?, ?, ?, ?)").run(nightId, target, headSha, timestamp(ledger));
  return bankHead(ledger, nightId) as string;
}

export function bankHead(ledger: Ledger, nightId: string): string | undefined {
  const row = ledger.db.prepare("SELECT head_sha FROM bank_heads WHERE night_id = ?").get(nightId) as { head_sha: string } | undefined;
  return row?.head_sha;
}

interface ResultRow {
  night_id: string;
  bug_id: string;
  bank_id: number;
  commit_sha: string;
  status: BankStatus;
  gist: string | null;
  reason: string | null;
  at: string;
}

const toResult = (row: ResultRow): BankResult => ({
  nightId: row.night_id,
  bugId: row.bug_id,
  bankId: row.bank_id,
  commitSha: row.commit_sha,
  status: row.status,
  ...(row.gist === null ? {} : { gist: row.gist }),
  ...(row.reason === null ? {} : { reason: row.reason }),
  at: row.at,
});

/** Keeps a banked test's result at a commit; the first one recorded for the night stands. */
export function recordBankResult(ledger: Ledger, target: string, result: Omit<BankResult, "at">): BankResult {
  ledger.db
    .prepare(
      `INSERT OR IGNORE INTO bank_results (night_id, target, bug_id, bank_id, commit_sha, status, gist, reason, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(result.nightId, target, result.bugId, result.bankId, result.commitSha, result.status, result.gist ?? null, result.reason ?? null, timestamp(ledger));
  return bankResult(ledger, result.nightId, result.bugId, result.commitSha) as BankResult;
}

export function bankResult(ledger: Ledger, nightId: string, bugId: string, commitSha: string): BankResult | undefined {
  const row = ledger.db.prepare("SELECT * FROM bank_results WHERE night_id = ? AND bug_id = ? AND commit_sha = ?").get(nightId, bugId, commitSha);
  return row === undefined ? undefined : toResult(row as unknown as ResultRow);
}

/** The night's results at one commit, by bug id. */
export function listBankResults(ledger: Ledger, nightId: string, commitSha: string): BankResult[] {
  const rows = ledger.db.prepare("SELECT * FROM bank_results WHERE night_id = ? AND commit_sha = ? ORDER BY bug_id").all(nightId, commitSha);
  return (rows as unknown as ResultRow[]).map(toResult);
}

interface FixRow {
  night_id: string;
  bug_id: string;
  bank_id: number;
  test_sha: string;
  head_sha: string;
  found: number;
  sha: string | null;
  subject: string | null;
  date: string | null;
  reason: string | null;
  at: string;
}

const toFix = (row: FixRow): BankFix => ({
  nightId: row.night_id,
  bugId: row.bug_id,
  bankId: row.bank_id,
  testSha: row.test_sha,
  headSha: row.head_sha,
  found: row.found === 1,
  ...(row.sha === null ? {} : { sha: row.sha }),
  ...(row.subject === null ? {} : { subject: row.subject }),
  ...(row.date === null ? {} : { date: row.date }),
  ...(row.reason === null ? {} : { reason: row.reason }),
  at: row.at,
});

/** Keeps the night's bisect result for a bug; the first one recorded for the night stands. */
export function recordBankFix(ledger: Ledger, target: string, fix: Omit<BankFix, "at">): BankFix {
  ledger.db
    .prepare(
      `INSERT OR IGNORE INTO bank_fixes (night_id, target, bug_id, bank_id, test_sha, head_sha, found, sha, subject, date, reason, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      fix.nightId,
      target,
      fix.bugId,
      fix.bankId,
      fix.testSha,
      fix.headSha,
      fix.found ? 1 : 0,
      fix.sha ?? null,
      fix.subject ?? null,
      fix.date ?? null,
      fix.reason ?? null,
      timestamp(ledger),
    );
  return bankFix(ledger, fix.nightId, fix.bugId) as BankFix;
}

export function bankFix(ledger: Ledger, nightId: string, bugId: string): BankFix | undefined {
  const row = ledger.db.prepare("SELECT * FROM bank_fixes WHERE night_id = ? AND bug_id = ?").get(nightId, bugId);
  return row === undefined ? undefined : toFix(row as unknown as FixRow);
}

/** The night's bisect results, by bug id. */
export function listBankFixes(ledger: Ledger, nightId: string): BankFix[] {
  const rows = ledger.db.prepare("SELECT * FROM bank_fixes WHERE night_id = ? ORDER BY bug_id").all(nightId);
  return (rows as unknown as FixRow[]).map(toFix);
}

/** A fixing commit an earlier night already found for the same banked test (same sha256), if any. */
export function knownFix(ledger: Ledger, target: string, bugId: string, testSha: string): BankFix | undefined {
  const row = ledger.db
    .prepare("SELECT * FROM bank_fixes WHERE target = ? AND bug_id = ? AND test_sha = ? AND found = 1 ORDER BY at DESC LIMIT 1")
    .get(target, bugId, testSha);
  return row === undefined ? undefined : toFix(row as unknown as FixRow);
}

/** Whether the one-time fill from older nights' notes already ran for the target. */
export function bankMigrated(ledger: Ledger, target: string): boolean {
  return ledger.db.prepare("SELECT 1 FROM bank_migrations WHERE target = ?").get(target) !== undefined;
}

export function recordBankMigration(ledger: Ledger, target: string, added: number, skipped: number): void {
  ledger.db.prepare("INSERT OR IGNORE INTO bank_migrations (target, added, skipped, at) VALUES (?, ?, ?, ?)").run(target, added, skipped, timestamp(ledger));
}

/** A bug an earlier night froze a test for: where to look for the test's text. */
export interface FrozenBug {
  nightId: string;
  bugId: string;
  baseSha: string;
  testPath: string;
  sha256: string;
}

/** Every bug of the target's nights with a frozen test, oldest night first. */
export function frozenBugs(ledger: Ledger, target: string): FrozenBug[] {
  return ledger.db
    .prepare(
      `SELECT b.night_id AS nightId, b.bug_id AS bugId, n.base_sha AS baseSha, b.test_path AS testPath, b.frozen_test_sha AS sha256
       FROM bugs b JOIN nights n ON n.id = b.night_id
       WHERE n.target = ? AND b.test_path IS NOT NULL AND b.frozen_test_sha IS NOT NULL
       ORDER BY n.started_at, n.id, b.bug_id`,
    )
    .all(target) as unknown as FrozenBug[];
}
