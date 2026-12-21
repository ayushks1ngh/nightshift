import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { upstreamIssueNumber } from "../github/mentions.js";
import {
  bankEntry,
  bankMigrated,
  bankTest,
  frozenBugs,
  getNote,
  recordBankMigration,
  type FrozenBug,
  type Ledger,
} from "../ledger/index.js";
import { STYLE_AREA } from "../roles/steps.js";
import { normalizeSpace, type Reproduction } from "../roles/verifier.js";
import { exec as realExec, type Exec } from "../target/exec.js";
import { bugBranch, DEFAULT_WORKTREES_ROOT, gitEnv, type Clone } from "../target/git.js";
import { failureGist } from "./classify.js";

export interface MigrateInput {
  ledger: Ledger;
  target: string;
  clone: Clone;
  log: (message: string, bugId?: string) => void;
  worktreesRoot?: string;
  exec?: Exec;
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/**
 * The frozen test's text, from wherever it can still be found with the frozen sha256: the bug's
 * worktree, its branch in the clone, or its branch as pushed to the fork. Undefined when none matches.
 */
export async function findTestText(bug: FrozenBug, clone: Clone, worktreesRoot: string, exec: Exec): Promise<string | undefined> {
  const file = resolve(worktreesRoot, bug.nightId, bug.bugId, bug.testPath);
  if (existsSync(file)) {
    const text = readFileSync(file, "utf8");
    if (sha256(text) === bug.sha256) {
      return text;
    }
  }
  const branch = bugBranch(bug.nightId, bug.bugId);
  for (const ref of [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`]) {
    const shown = await exec("git", ["show", `${ref}:${bug.testPath}`], { cwd: clone.dir, timeoutMs: 60_000, env: gitEnv() });
    if (shown.code === 0 && !shown.timedOut && sha256(shown.stdout) === bug.sha256) {
      return shown.stdout;
    }
  }
  return undefined;
}

/**
 * The one-time fill of the bank from the target's earlier nights (D55): every bug with a frozen test
 * and a reproduction note goes in, oldest night first, wherever its test's text can still be found
 * with the frozen sha256. A bug whose text cannot be found is skipped and logged. Runs once per
 * target; returns what it did, or undefined when it already ran.
 */
export async function migrateBank(input: MigrateInput): Promise<{ added: number; skipped: number } | undefined> {
  const { ledger, target } = input;
  if (bankMigrated(ledger, target)) {
    return undefined;
  }
  const exec = input.exec ?? realExec;
  const root = input.worktreesRoot ?? DEFAULT_WORKTREES_ROOT;
  let added = 0;
  let skipped = 0;
  for (const bug of frozenBugs(ledger, target)) {
    const repro = getNote<Reproduction & { failure?: string }>(ledger, bug.nightId, bug.bugId, "repro");
    if (repro === undefined) {
      input.log(`bug bank: not banked from night ${bug.nightId}: no reproduction note`, bug.bugId);
      skipped++;
      continue;
    }
    const text = await findTestText(bug, input.clone, root, exec);
    if (text === undefined) {
      input.log(`bug bank: not banked from night ${bug.nightId}: the frozen test ${bug.testPath} (sha256 ${bug.sha256.slice(0, 12)}) can no longer be found`, bug.bugId);
      skipped++;
      continue;
    }
    const failure = repro.failure?.trim() ?? "";
    const area = getNote<{ area?: string }>(ledger, bug.nightId, bug.bugId, "triage")?.area;
    const had = bankEntry(ledger, target, bug.bugId) !== undefined;
    const outcome = bankTest(ledger, {
      target,
      bugId: bug.bugId,
      issue: Number(upstreamIssueNumber(bug.bugId)),
      testPath: bug.testPath,
      testId: repro.testId,
      testText: text,
      sha256: bug.sha256,
      expectedSymptom: repro.expectedSymptom,
      failureGist: failure === "" ? normalizeSpace(repro.expectedSymptom) : failureGist(failure),
      baseSha: bug.baseSha,
      nightId: bug.nightId,
      needsPreview: area === STYLE_AREA,
      source: "migration",
    });
    if (outcome !== "unchanged" && !had) {
      added++;
    }
  }
  recordBankMigration(ledger, target, added, skipped);
  input.log(`bug bank: filled from earlier nights: ${added} bug(s) banked, ${skipped} skipped`);
  return { added, skipped };
}
