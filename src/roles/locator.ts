import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { exec as realExec, execOk, tail, withoutSecrets, type Exec } from "../target/exec.js";
import { DEFAULT_WORKTREES_ROOT, freshDetachedWorktree, gitEnv, removeWorktree, type Clone } from "../target/git.js";
import { writeHsTest } from "../target/hs-test.js";
import { isNode } from "../target/junit.js";
import { runTests as realRunTests, type TestRun } from "../target/run-tests.js";
import { normalizeSpace, setupProblem, VERIFY_TEST_MS } from "./verifier.js";

/** `git bisect run` exit codes. */
export const BISECT_GOOD = 0;
export const BISECT_BAD = 1;
export const BISECT_SKIP = 125;

/** Release tags: `24.1.0`, `23.12`; never pre-releases such as `19.10b0`. */
export const RELEASE_TAG = /^\d+\.\d+(\.\d+)?$/;
/** How many release tags are tried, newest first, when looking for one where the test passes. */
export const MAX_TAGS = 6;
/** The Locator's whole time limit: the tag search and the bisect. */
export const LOCATE_MS = 20 * 60_000;

/** The release tags in `tags`, newest version first. */
export function releaseTags(tags: readonly string[]): string[] {
  const version = (tag: string) => tag.split(".").map(Number);
  return tags
    .filter((tag) => RELEASE_TAG.test(tag))
    .sort((a, b) => {
      const [x, y] = [version(a), version(b)];
      for (let i = 0; i < 3; i++) {
        const diff = (y[i] ?? 0) - (x[i] ?? 0);
        if (diff !== 0) {
          return diff;
        }
      }
      return 0;
    });
}

export interface StepCheck {
  run: TestRun;
  testId: string;
  testPath: string;
  expectedSymptom: string;
  /** Whether the target's package at this commit imports the commit's own code (true when the target names no package). */
  importsOwnCode: boolean;
}

/** A bisect exit code, and for a skip, why. */
export interface CommitVerdict {
  code: number;
  reason?: string;
}

/**
 * The line of a run's output that says most about why it went wrong: the last one naming an error,
 * exception or warning, else the last line. At most 300 characters.
 */
export function outputGist(output: string): string {
  const lines = output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const telling = lines.filter((line) => /(Error|Exception|Warning)\b/.test(line)).at(-1) ?? lines.at(-1) ?? "";
  return telling.length > 300 ? `${telling.slice(0, 297)}...` : telling;
}

const firstLine = (text: string) => text.trim().split("\n")[0] ?? "";
const withGist = (output: string) => (outputGist(output) === "" ? "" : `; output: ${outputGist(output)}`);

/**
 * What one commit means to bisect: good (0) only when the frozen test ran and passed; bad (1) only
 * when it failed with the frozen symptom and not with a setup error; skip (125) for everything else,
 * including a commit whose own code cannot even be imported (D16). A skip says why.
 */
export function bisectVerdict(check: StepCheck): CommitVerdict {
  const skip = (reason: string): CommitVerdict => ({ code: BISECT_SKIP, reason });
  const { run } = check;
  if (!check.importsOwnCode) {
    return skip("the target's package does not import this commit's own code");
  }
  if (run.status === "cannot_run") {
    return skip(`the test could not run: ${run.reason ?? "unknown reason"}${withGist(run.output)}`);
  }
  const test = run.tests.find((t) => isNode(t, check.testId));
  if (test === undefined) {
    return skip(`the frozen test is not in the test report${withGist(run.output)}`);
  }
  if (run.status === "pass") {
    return test.outcome === "passed" ? { code: BISECT_GOOD } : skip(`the frozen test was ${test.outcome}`);
  }
  if (test.outcome !== "failed") {
    return skip(`the frozen test ended in ${test.outcome}: ${firstLine(test.message)}`);
  }
  const failure = `${test.message}\n${test.text}`;
  const problem = setupProblem(failure, check.testPath);
  if (problem !== undefined) {
    return skip(problem);
  }
  if (normalizeSpace(failure).includes(normalizeSpace(check.expectedSymptom))) {
    return { code: BISECT_BAD };
  }
  return skip(`the frozen test fails differently: ${firstLine(test.message)}`);
}

export const bisectExitCode = (check: StepCheck): number => bisectVerdict(check).code;

/** What `bisect-step` needs to judge one commit; written as JSON next to the bisect worktree. */
export interface CommitTestArgs {
  /** The worktree checked out at the commit. */
  worktree: string;
  /** A copy of the frozen test, outside the worktree. */
  frozenCopy: string;
  testPath: string;
  testId: string;
  expectedSymptom: string;
  python: string;
  timeoutMs: number;
  /** The target's package (`TargetConfig.importName`); without one, no import check is made. */
  importName?: string;
  /**
   * For the bug bank's search for the commit that fixed a bug (D55), with `--term-old broken
   * --term-new fixed`: a commit where the test fails with the symptom is old (exit 0), one where it
   * passes is new (exit 1). Skips stay skips.
   */
  invert?: boolean;
}

/** A verdict for `git bisect --term-old broken --term-new fixed`: pass and fail swap; a skip stays a skip. */
export function invertVerdict(verdict: CommitVerdict): CommitVerdict {
  if (verdict.code === BISECT_GOOD) {
    return { code: BISECT_BAD };
  }
  return verdict.code === BISECT_BAD ? { code: BISECT_GOOD } : verdict;
}

export interface CommitTestDeps {
  exec?: Exec;
  runTests?: typeof realRunTests;
}

/**
 * Why the environment's python, run in `worktree` as `hs-test` runs it, does not import the package
 * `name` (`black`, `packaging`) from the worktree; undefined when it does.
 */
export async function ownCodeProblem(worktree: string, python: string, name: string, exec: Exec = realExec): Promise<string | undefined> {
  if (!/^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*$/.test(name)) {
    return `"${name}" is not a Python package name`;
  }
  const what = `\`import ${name}\``;
  const result = await exec(python, ["-c", `import ${name}; print(${name}.__file__)`], {
    cwd: worktree,
    timeoutMs: 60_000,
    env: { ...withoutSecrets(), PYTHONPATH: join(worktree, "src"), PYTHONDONTWRITEBYTECODE: "1" },
  });
  if (result.timedOut) {
    return `${what} timed out`;
  }
  if (result.code !== 0) {
    return `${what} failed (exit ${result.code}): ${outputGist(`${result.stdout}\n${result.stderr}`)}`;
  }
  const file = result.stdout.trim().split("\n").at(-1) ?? "";
  return resolve(file).startsWith(`${resolve(worktree)}/`) ? undefined : `${what} loaded ${file || "nothing"}, not this commit's code`;
}

/**
 * Copies the frozen test into the worktree at its commit, runs it, and returns the bisect exit
 * code with, for a skip, its reason. The copy is removed afterwards, so the next checkout is clean.
 * Never throws: anything that goes wrong is a skip.
 */
export async function judgeCommit(args: CommitTestArgs, deps: CommitTestDeps = {}): Promise<CommitVerdict> {
  const target = join(args.worktree, args.testPath);
  try {
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(args.frozenCopy, target);
    const problem = args.importName === undefined ? undefined : await ownCodeProblem(args.worktree, args.python, args.importName, deps.exec);
    if (problem !== undefined) {
      return { code: BISECT_SKIP, reason: problem };
    }
    const run = await (deps.runTests ?? realRunTests)(args.worktree, args.testId, args.timeoutMs, deps.exec);
    const verdict = bisectVerdict({ run, importsOwnCode: true, ...args });
    return args.invert === true ? invertVerdict(verdict) : verdict;
  } catch (error) {
    return { code: BISECT_SKIP, reason: `the step failed: ${(error as Error).message}` };
  } finally {
    rmSync(target, { force: true });
  }
}

/** `judgeCommit`'s exit code alone. */
export async function testCommit(args: CommitTestArgs, deps: CommitTestDeps = {}): Promise<number> {
  return (await judgeCommit(args, deps)).code;
}

const STEP_WORDS: Readonly<Record<number, string>> = {
  [BISECT_GOOD]: "good: the frozen test passes",
  [BISECT_BAD]: "bad: the frozen test fails with the symptom",
  [BISECT_SKIP]: "skip: the frozen test cannot run here, or fails differently",
};

const INVERTED_STEP_WORDS: Readonly<Record<number, string>> = {
  [BISECT_GOOD]: "broken: the banked test fails with the symptom",
  [BISECT_BAD]: "fixed: the banked test passes",
  [BISECT_SKIP]: "skip: the banked test cannot run here, or fails differently",
};

/**
 * The body of one `git bisect run` step: reads `CommitTestArgs` from `argsFile`, judges the commit,
 * says what it found on `write`, and returns the exit code. A broken args file is a skip.
 */
export async function bisectStep(argsFile: string, write: (text: string) => void, deps: CommitTestDeps = {}): Promise<number> {
  let verdict: CommitVerdict;
  let words = STEP_WORDS;
  try {
    const args = JSON.parse(readFileSync(argsFile, "utf8")) as CommitTestArgs;
    words = args.invert === true ? INVERTED_STEP_WORDS : STEP_WORDS;
    verdict = await judgeCommit(args, deps);
  } catch (error) {
    verdict = { code: BISECT_SKIP, reason: `could not read ${argsFile}: ${(error as Error).message}` };
  }
  const why = verdict.reason === undefined ? "" : ` (${verdict.reason})`;
  write(`hindsight bisect: ${words[verdict.code] ?? verdict.code}${why}\n`);
  return verdict.code;
}

export interface Culprit {
  sha: string;
  subject: string;
  author: string;
  date: string;
}

export type LocateResult =
  | { located: true; culprit: Culprit; goodTag: string; bisectLog: string }
  | { located: false; reason: string; goodTag?: string; bisectLog?: string };

export interface LocateInput {
  clone: Clone;
  nightId: string;
  bugId: string;
  base: string;
  /** The bug's worktree, where the frozen test lives. */
  bugWorktree: string;
  testPath: string;
  testId: string;
  expectedSymptom: string;
  python: string;
  log: (message: string) => void;
  worktreesRoot?: string;
  timeLimitMs?: number;
  exec?: Exec;
  runTests?: typeof realRunTests;
}

/** `.omega/worktrees/<night>/<bug>-bisect`. */
export const bisectWorktreePath = (root: string, nightId: string, bugId: string) => resolve(root, nightId, `${bugId}-bisect`);

const RESULT_WORDS: Readonly<Record<number, string>> = {
  [BISECT_GOOD]: "passes",
  [BISECT_BAD]: "fails with the symptom",
  [BISECT_SKIP]: "cannot run (skip)",
};

/** One release tag the Locator tried. */
export interface TagResult {
  tag: string;
  verdict: CommitVerdict;
}

/**
 * Why no release tag passed, from the tags tried, newest first. "Not a regression" only when the
 * test really failed with the symptom at the oldest tag tried; when the oldest tags were skips, the
 * Locator could not tell, and says where and why.
 */
export function noPassingRelease(tried: readonly TagResult[]): string {
  const oldest = tried.at(-1);
  if (oldest === undefined) {
    return "could not tell: no release tag was tried";
  }
  if (oldest.verdict.code === BISECT_BAD) {
    return `not a regression: fails at ${oldest.tag}`;
  }
  let start = tried.length;
  while (start > 0 && tried[start - 1]?.verdict.code !== BISECT_BAD) {
    start--;
  }
  const skipped = tried.slice(start);
  const reasons = [...new Set(skipped.map((t) => t.verdict.reason ?? "unknown reason"))];
  const bad = tried[start - 1];
  const failsAt = bad === undefined ? "" : `; it fails with the symptom at ${bad.tag}`;
  return `could not tell: the test could not run at ${skipped.map((t) => t.tag).join(", ")} (${reasons.join("; ")})${failsAt}`;
}

/**
 * How a PR or the report names a missing culprit: "not a regression" only when the Locator found
 * that; otherwise "not found" with its reason, such as "could not tell: ...".
 */
export function noCulprit(reason: string | undefined): string {
  if (reason === undefined) {
    return "not found";
  }
  return reason.startsWith("not a regression") ? reason : `not found (${reason})`;
}

/**
 * Finds the commit that caused the bug. First a release tag where the frozen test passes (at most
 * `MAX_TAGS`, newest first; a tag where it fails with the symptom is bad, so the search goes on);
 * without one, the bug is not a regression, or the Locator could not tell (`noPassingRelease`). Then `git bisect run` between
 * that tag and the base, with `bisect-step` as the script. The bisect is always reset and its
 * worktree removed, after errors too, and a leftover one from a killed run is cleared first.
 */
export async function locate(input: LocateInput): Promise<LocateResult> {
  const exec = input.exec ?? realExec;
  const root = input.worktreesRoot ?? DEFAULT_WORKTREES_ROOT;
  const path = bisectWorktreePath(root, input.nightId, input.bugId);
  const files = { frozenCopy: `${path}-test.py`, args: `${path}-args.json`, script: `${path}-run.sh` };
  const deadline = Date.now() + (input.timeLimitMs ?? LOCATE_MS);
  const left = () => Math.max(1000, deadline - Date.now());
  await cleanUpBisect(input.clone, path, files, exec);
  try {
    mkdirSync(dirname(path), { recursive: true });
    copyFileSync(join(input.bugWorktree, input.testPath), files.frozenCopy);
    const args = (worktree: string): CommitTestArgs => ({
      worktree,
      frozenCopy: files.frozenCopy,
      testPath: input.testPath,
      testId: input.testId,
      expectedSymptom: input.expectedSymptom,
      python: input.python,
      timeoutMs: Math.min(VERIFY_TEST_MS, left()),
      ...(input.clone.config.importName === undefined ? {} : { importName: input.clone.config.importName }),
    });

    const tags = releaseTags((await cleanGit(exec, input.clone.dir, ["tag", "--list", "--merged", input.base])).split("\n")).slice(0, MAX_TAGS);
    if (tags.length === 0) {
      return { located: false, reason: "not a regression: no release tag to compare with" };
    }
    let goodTag: string | undefined;
    const tried: TagResult[] = [];
    for (const tag of tags) {
      if (Date.now() >= deadline) {
        return { located: false, reason: `timed out looking for a release where the test passes (tried up to ${tag})` };
      }
      await freshDetachedWorktree(input.clone, path, tag, exec);
      await writeHsTest(path, input.python, exec, input.clone.config.cacheEnv);
      const verdict = await judgeCommit(args(path), { exec, runTests: input.runTests });
      tried.push({ tag, verdict });
      const why = verdict.reason === undefined ? "" : `: ${verdict.reason}`;
      input.log(`locate: at release ${tag} the frozen test ${RESULT_WORDS[verdict.code] ?? `gave exit ${verdict.code}`}${why}`);
      if (verdict.code === BISECT_GOOD) {
        goodTag = tag;
        break;
      }
    }
    if (goodTag === undefined) {
      return { located: false, reason: noPassingRelease(tried) };
    }

    writeFileSync(files.args, JSON.stringify({ ...args(path), timeoutMs: VERIFY_TEST_MS }));
    writeFileSync(files.script, bisectScript(files.args));
    await cleanGit(exec, path, ["bisect", "start", input.base, goodTag]);
    // Through `sh`, so neither the script's executable bit nor a `noexec` mount matters.
    const run = await exec("git", [...IDENTITY, "bisect", "run", "sh", files.script], { cwd: path, timeoutMs: left(), env: gitEnv() });
    const bisectLog = await cleanGit(exec, path, ["bisect", "log"]);
    if (run.timedOut) {
      return { located: false, reason: "bisect timed out", goodTag, bisectLog };
    }
    const first = await firstBadCommit(exec, path);
    if (first === undefined) {
      const output = tail(`${run.stdout}\n${run.stderr}`, 3);
      return { located: false, reason: `bisect named no single commit (git bisect run exited ${run.code}): ${output}`, goodTag, bisectLog };
    }
    const shown = await cleanGit(exec, input.clone.dir, ["show", "-s", "--format=%H%n%s%n%an%n%aI", first]);
    const [sha = "", subject = "", author = "", date = ""] = shown.trim().split("\n");
    return { located: true, culprit: { sha, subject, author, date }, goodTag, bisectLog };
  } finally {
    await cleanUpBisect(input.clone, path, files, exec);
  }
}

const GIT_MS = 60_000;

// Bisect writes refs and reflogs, which want an identity; a CI machine may have none configured.
export const IDENTITY = ["-c", "user.name=Hindsight", "-c", "user.email=hindsight@users.noreply.github.com"];

/** git with a controlled environment (`gitEnv`) and an explicit identity, so it behaves the same on every machine. */
export function cleanGit(exec: Exec, cwd: string, args: readonly string[]): Promise<string> {
  return execOk(exec, "git", [...IDENTITY, ...args], { cwd, timeoutMs: GIT_MS, env: gitEnv() });
}

/** The bisect's terms: `bad`/`good` by default; the bug bank uses `fixed`/`broken` (D55). */
export interface BisectTerms {
  bad: string;
  good: string;
}

const DEFAULT_TERMS: BisectTerms = { bad: "bad", good: "good" };

/**
 * The bisect's first bad commit (the first `fixed` one with the bank's terms), read from its refs rather than from git's human-readable output,
 * which changes between git versions: the bisect has found it when `refs/bisect/bad` is the only
 * commit left that is not reachable from a good commit. Undefined when the bisect ended without one,
 * such as when only skipped commits are left, or when it was cut short.
 */
export async function firstBadCommit(exec: Exec, worktree: string, terms: BisectTerms = DEFAULT_TERMS): Promise<string | undefined> {
  const bad = await exec("git", ["rev-parse", "--verify", "--quiet", `refs/bisect/${terms.bad}^{commit}`], { cwd: worktree, timeoutMs: GIT_MS, env: gitEnv() });
  if (bad.code !== 0 || bad.timedOut) {
    return undefined;
  }
  const lines = (text: string) => text.split("\n").filter((line) => line !== "");
  const goods = lines(await cleanGit(exec, worktree, ["for-each-ref", "--format=%(objectname)", `refs/bisect/${terms.good}-*`]));
  if (goods.length === 0) {
    return undefined;
  }
  const candidates = lines(await cleanGit(exec, worktree, ["rev-list", bad.stdout.trim(), "--not", ...goods]));
  return candidates.length === 1 ? candidates[0] : undefined;
}

/** `git bisect reset` and removing the bisect worktree and its files; never throws, so it can run in `finally`. */
export async function cleanUpBisect(clone: Clone, path: string, files: Record<string, string>, exec: Exec): Promise<void> {
  try {
    await exec("git", [...IDENTITY, "bisect", "reset"], { cwd: path, timeoutMs: GIT_MS, env: gitEnv() });
  } catch {
    // No worktree, so no bisect to reset.
  }
  await removeWorktree(clone, path, exec).catch(() => undefined);
  for (const file of Object.values(files)) {
    rmSync(file, { force: true });
  }
}

/**
 * The `git bisect run` script: runs `bisect-step` with Node, through `tsx` when the crew itself runs
 * from TypeScript sources.
 */
export function bisectScript(argsFile: string): string {
  const here = fileURLToPath(import.meta.url);
  const ext = extname(here);
  const step = join(dirname(here), `bisect-step${ext}`);
  const loader = ext === ".ts" ? ["--import", tsxLoader()] : [];
  const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
  return ["#!/bin/sh", `exec ${[process.execPath, ...loader, step, argsFile].map(quote).join(" ")}`, ""].join("\n");
}

function tsxLoader(): string {
  const require = createRequire(import.meta.url);
  const manifest = require.resolve("tsx/package.json");
  const entry = (JSON.parse(readFileSync(manifest, "utf8")) as { exports?: { ".": unknown } }).exports?.["."];
  return typeof entry === "string" ? pathToFileURL(join(dirname(manifest), entry)).href : "tsx";
}
