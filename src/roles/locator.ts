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
  /** Whether `import black` at this commit loads the commit's own code. */
  importsOwnCode: boolean;
}

/**
 * What one commit means to bisect: good (0) only when the frozen test ran and passed; bad (1) only
 * when it failed with the frozen symptom and not with a setup error; skip (125) for everything else,
 * including a commit whose own black cannot even be imported (D16).
 */
export function bisectExitCode(check: StepCheck): number {
  if (!check.importsOwnCode || check.run.status === "cannot_run") {
    return BISECT_SKIP;
  }
  const test = check.run.tests.find((t) => isNode(t, check.testId));
  if (test === undefined) {
    return BISECT_SKIP;
  }
  if (check.run.status === "pass") {
    return test.outcome === "passed" ? BISECT_GOOD : BISECT_SKIP;
  }
  if (test.outcome !== "failed") {
    return BISECT_SKIP;
  }
  const failure = `${test.message}\n${test.text}`;
  if (setupProblem(failure, check.testPath) !== undefined) {
    return BISECT_SKIP;
  }
  return normalizeSpace(failure).includes(normalizeSpace(check.expectedSymptom)) ? BISECT_BAD : BISECT_SKIP;
}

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
}

export interface CommitTestDeps {
  exec?: Exec;
  runTests?: typeof realRunTests;
}

/** True when the environment's python, run in `worktree` as `hs-test` runs it, imports black from the worktree. */
export async function importsOwnBlack(worktree: string, python: string, exec: Exec = realExec): Promise<boolean> {
  const result = await exec(python, ["-c", "import black; print(black.__file__)"], {
    cwd: worktree,
    timeoutMs: 60_000,
    env: { ...withoutSecrets(), PYTHONPATH: join(worktree, "src"), PYTHONDONTWRITEBYTECODE: "1" },
  });
  const file = result.stdout.trim().split("\n").at(-1) ?? "";
  return result.code === 0 && !result.timedOut && resolve(file).startsWith(`${resolve(worktree)}/`);
}

/**
 * Copies the frozen test into the worktree at its commit, runs it, and returns the bisect exit
 * code. The copy is removed afterwards, so the next checkout is clean. Never throws: anything that
 * goes wrong is a skip.
 */
export async function testCommit(args: CommitTestArgs, deps: CommitTestDeps = {}): Promise<number> {
  const target = join(args.worktree, args.testPath);
  try {
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(args.frozenCopy, target);
    const importsOwnCode = await importsOwnBlack(args.worktree, args.python, deps.exec);
    if (!importsOwnCode) {
      return BISECT_SKIP;
    }
    const run = await (deps.runTests ?? realRunTests)(args.worktree, args.testId, args.timeoutMs, deps.exec);
    return bisectExitCode({ run, importsOwnCode, ...args });
  } catch {
    return BISECT_SKIP;
  } finally {
    rmSync(target, { force: true });
  }
}

const STEP_WORDS: Readonly<Record<number, string>> = {
  [BISECT_GOOD]: "good: the frozen test passes",
  [BISECT_BAD]: "bad: the frozen test fails with the symptom",
  [BISECT_SKIP]: "skip: the frozen test cannot run here, or fails differently",
};

/**
 * The body of one `git bisect run` step: reads `CommitTestArgs` from `argsFile`, judges the commit,
 * says what it found on `write`, and returns the exit code. A broken args file is a skip.
 */
export async function bisectStep(argsFile: string, write: (text: string) => void, deps: CommitTestDeps = {}): Promise<number> {
  let code: number;
  try {
    code = await testCommit(JSON.parse(readFileSync(argsFile, "utf8")) as CommitTestArgs, deps);
  } catch {
    code = BISECT_SKIP;
  }
  write(`hindsight bisect: ${STEP_WORDS[code] ?? code}\n`);
  return code;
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

const RESULT_WORDS: Readonly<Record<number, string>> = { [BISECT_GOOD]: "passes", [BISECT_BAD]: "fails with the symptom" };

/**
 * Finds the commit that caused the bug. First a release tag where the frozen test passes (at most
 * `MAX_TAGS`, newest first); without one, the bug is not a regression. Then `git bisect run` between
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
  await cleanUp(input.clone, path, files, exec);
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
    });

    const tags = releaseTags((await cleanGit(exec, input.clone.dir, ["tag", "--list", "--merged", input.base])).split("\n")).slice(0, MAX_TAGS);
    if (tags.length === 0) {
      return { located: false, reason: "not a regression: no release tag to compare with" };
    }
    let goodTag: string | undefined;
    for (const tag of tags) {
      if (Date.now() >= deadline) {
        return { located: false, reason: `timed out looking for a release where the test passes (tried up to ${tag})` };
      }
      await freshDetachedWorktree(input.clone, path, tag, exec);
      await writeHsTest(path, input.python, exec);
      const code = await testCommit(args(path), { exec, runTests: input.runTests });
      input.log(`locate: at release ${tag} the frozen test ${RESULT_WORDS[code] ?? "cannot run (skip)"}`);
      if (code === BISECT_GOOD) {
        goodTag = tag;
        break;
      }
    }
    if (goodTag === undefined) {
      return { located: false, reason: `not a regression: fails at ${tags.at(-1) as string}` };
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
    await cleanUp(input.clone, path, files, exec);
  }
}

const GIT_MS = 60_000;

// Bisect writes refs and reflogs, which want an identity; a CI machine may have none configured.
const IDENTITY = ["-c", "user.name=Hindsight", "-c", "user.email=hindsight@users.noreply.github.com"];

/** git with a controlled environment (`gitEnv`) and an explicit identity, so it behaves the same on every machine. */
function cleanGit(exec: Exec, cwd: string, args: readonly string[]): Promise<string> {
  return execOk(exec, "git", [...IDENTITY, ...args], { cwd, timeoutMs: GIT_MS, env: gitEnv() });
}

/**
 * The bisect's first bad commit, read from its refs rather than from git's human-readable output,
 * which changes between git versions: the bisect has found it when `refs/bisect/bad` is the only
 * commit left that is not reachable from a good commit. Undefined when the bisect ended without one,
 * such as when only skipped commits are left, or when it was cut short.
 */
export async function firstBadCommit(exec: Exec, worktree: string): Promise<string | undefined> {
  const bad = await exec("git", ["rev-parse", "--verify", "--quiet", "refs/bisect/bad^{commit}"], { cwd: worktree, timeoutMs: GIT_MS, env: gitEnv() });
  if (bad.code !== 0 || bad.timedOut) {
    return undefined;
  }
  const lines = (text: string) => text.split("\n").filter((line) => line !== "");
  const goods = lines(await cleanGit(exec, worktree, ["for-each-ref", "--format=%(objectname)", "refs/bisect/good-*"]));
  if (goods.length === 0) {
    return undefined;
  }
  const candidates = lines(await cleanGit(exec, worktree, ["rev-list", bad.stdout.trim(), "--not", ...goods]));
  return candidates.length === 1 ? candidates[0] : undefined;
}

// `git bisect reset` and removing the bisect worktree; never throws, so it can run in `finally`.
async function cleanUp(clone: Clone, path: string, files: Record<string, string>, exec: Exec): Promise<void> {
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
