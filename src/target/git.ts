import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { assertNoUpstreamMention } from "../github/mentions.js";
import { withRetry, type RetryOptions } from "../net/retry.js";
import { byCodeUnit } from "../order.js";
import { repoName, type TargetConfig } from "./config.js";
import { exec as realExec, execOk, withoutSecrets, type Exec } from "./exec.js";

export const DEFAULT_TARGETS_ROOT = ".omega/targets";
export const DEFAULT_WORKTREES_ROOT = ".omega/worktrees";

const GIT_MS = 60_000;
const FETCH_MS = 10 * 60_000;

/** A local clone of the fork, with `origin` (the fork) and `upstream`. */
export interface Clone {
  dir: string;
  config: TargetConfig;
}

export interface CloneOptions {
  root?: string;
  exec?: Exec;
  /** Maps `owner/repo` to a clone URL; tests point it at local repositories. */
  url?: (ownerRepo: string) => string;
  /** How a transient clone or fetch failure is retried; injected in tests. */
  retry?: RetryOptions;
}

const githubUrl = (ownerRepo: string) => `https://github.com/${ownerRepo}.git`;

/**
 * A controlled environment for git: no secrets, no inherited `GIT_*` variables (such as `GIT_DIR` or
 * `GIT_INDEX_FILE` from a hook that runs us), and no system-wide git config, so git behaves the same
 * on every machine.
 */
export function gitEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const kept = Object.entries(withoutSecrets(env)).filter(([name]) => !name.startsWith("GIT_"));
  return { ...Object.fromEntries(kept), GIT_CONFIG_NOSYSTEM: "1" };
}

export function git(run: Exec, cwd: string, args: readonly string[], timeoutMs = GIT_MS): Promise<string> {
  return execOk(run, "git", args, { cwd, timeoutMs });
}

/**
 * Clones the fork into `<root>/<repo>` (once), makes sure `upstream` is set, and fetches both.
 * Safe to run again at any point: a clone cut short is thrown away and redone. The clone and each
 * fetch are tried again after a network failure (`withRetry`).
 */
export async function ensureClone(config: TargetConfig, root = DEFAULT_TARGETS_ROOT, options: CloneOptions = {}): Promise<Clone> {
  const run = options.exec ?? realExec;
  const url = options.url ?? githubUrl;
  const dir = resolve(root, repoName(config.fork));
  if (!existsSync(join(dir, ".git"))) {
    // Clone beside the target and rename, so a kill mid-clone never leaves a half clone in place.
    const partial = `${dir}.partial`;
    mkdirSync(dirname(dir), { recursive: true });
    await withRetry(
      `git: cloning ${config.fork}`,
      async () => {
        rmSync(partial, { recursive: true, force: true });
        await execOk(run, "git", ["clone", "--no-checkout", url(config.fork), partial], { timeoutMs: FETCH_MS });
      },
      options.retry,
    );
    rmSync(dir, { recursive: true, force: true });
    renameSync(partial, dir);
  }
  const remotes = (await git(run, dir, ["remote"])).split("\n");
  if (!remotes.includes("upstream")) {
    await git(run, dir, ["remote", "add", "upstream", url(config.upstream)]);
  }
  // Fetch by URL with explicit refspecs: the same as `git fetch <remote>`, and the command names its host.
  const fetchFrom = (repo: string, args: readonly string[]) =>
    withRetry(`git: fetching ${repo}`, () => git(run, dir, ["fetch", "--quiet", "--prune", ...args], FETCH_MS), options.retry);
  await fetchFrom(config.fork, [url(config.fork), "+refs/heads/*:refs/remotes/origin/*"]);
  await fetchFrom(config.upstream, ["--no-tags", url(config.upstream), "+refs/heads/*:refs/remotes/upstream/*"]);
  return { dir, config };
}

/** The fork's `origin/<default branch>` commit: the base of a new night. */
export async function baseCommit(clone: Clone, exec: Exec = realExec): Promise<string> {
  return (await git(exec, clone.dir, ["rev-parse", `origin/${clone.config.defaultBranch}^{commit}`])).trim();
}

export interface WorktreeOptions {
  root?: string;
  exec?: Exec;
}

/**
 * `hindsight/<night id>/<bug id>`: the branch a bug's work is committed on. The night is part of it, so
 * a second night can queue the same bug while the first night's worktree still holds its branch.
 */
export const bugBranch = (nightId: string, bugId: string) => `hindsight/${nightId}/${bugId}`;

/**
 * Makes `<root>/<night>/<bug>` a worktree of the clone on branch `hindsight/<night>/<bug>` at `base`, or
 * reuses it when it is already there. Returns its absolute path.
 */
export async function ensureWorktree(
  clone: Clone,
  nightId: string,
  bugId: string,
  base: string,
  options: WorktreeOptions = {},
): Promise<string> {
  const run = options.exec ?? realExec;
  const path = resolve(options.root ?? DEFAULT_WORKTREES_ROOT, nightId, bugId);
  if (existsSync(join(path, ".git"))) {
    return path;
  }
  // A worktree removed by hand, or a run killed mid-add, leaves stale records behind.
  rmSync(path, { recursive: true, force: true });
  await git(run, clone.dir, ["worktree", "prune"]);
  mkdirSync(dirname(path), { recursive: true });
  const branch = bugBranch(nightId, bugId);
  const exists = (await run("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { cwd: clone.dir, timeoutMs: GIT_MS })).code === 0;
  const args = exists ? ["worktree", "add", path, branch] : ["worktree", "add", "-b", branch, path, base];
  await git(run, clone.dir, args);
  return path;
}

/**
 * Every path that differs from `base` in the worktree: committed, staged, unstaged and untracked
 * (ignored files excluded), relative to the worktree root and sorted.
 */
export async function changedFiles(worktree: string, base: string, exec: Exec = realExec): Promise<string[]> {
  const tracked = await git(exec, worktree, ["diff", "--name-only", "--no-renames", base]);
  const status = await git(exec, worktree, ["status", "--porcelain", "--untracked-files=all"]);
  const untracked = status
    .split("\n")
    .filter((line) => line.startsWith("?? "))
    .map((line) => unquote(line.slice(3)));
  const all = new Set([...tracked.split("\n"), ...untracked].filter((line) => line !== ""));
  return [...all].sort(byCodeUnit);
}

// Git quotes paths with unusual characters; such a path never matches our expected test path anyway.
function unquote(path: string): string {
  return path.startsWith('"') && path.endsWith('"') ? path.slice(1, -1) : path;
}

export const HINDSIGHT_AUTHOR = "Hindsight <hindsight@users.noreply.github.com>";

/** Commits one file on the worktree's branch as Hindsight. Does nothing when it is already committed. */
export async function commitFile(worktree: string, path: string, message: string, exec: Exec = realExec): Promise<string> {
  return commitPaths(worktree, [path], message, exec);
}

/**
 * Commits every change (added, changed, deleted) under `paths` on the worktree's branch as Hindsight,
 * and returns HEAD. Does nothing but return HEAD when there is nothing to commit, so it is safe to
 * run again. The message is checked for upstream mentions first.
 */
export async function commitPaths(worktree: string, paths: readonly string[], message: string, exec: Exec = realExec): Promise<string> {
  assertNoUpstreamMention(message, "a commit message");
  await git(exec, worktree, ["add", "--all", "--", ...paths]);
  const staged = await git(exec, worktree, ["diff", "--cached", "--name-only", "--", ...paths]);
  if (staged.trim() !== "") {
    await git(exec, worktree, [
      "-c",
      "user.name=Hindsight",
      "-c",
      "user.email=hindsight@users.noreply.github.com",
      "commit",
      "--quiet",
      `--author=${HINDSIGHT_AUTHOR}`,
      "-m",
      message,
      "--",
      ...paths,
    ]);
  }
  return (await git(exec, worktree, ["rev-parse", "HEAD"])).trim();
}

/**
 * Makes `path` a fresh worktree of the clone with `commit` checked out detached (no branch), removing
 * whatever was there first, such as one left behind by a killed run. Returns the absolute path.
 */
export async function freshDetachedWorktree(clone: Clone, path: string, commit: string, exec: Exec = realExec): Promise<string> {
  const absolute = resolve(path);
  await removeWorktree(clone, absolute, exec);
  mkdirSync(dirname(absolute), { recursive: true });
  await git(exec, clone.dir, ["worktree", "add", "--detach", "--force", absolute, commit]);
  return absolute;
}

/** Removes a worktree and its records. Safe when it is not there. */
export async function removeWorktree(clone: Clone, path: string, exec: Exec = realExec): Promise<void> {
  const absolute = resolve(path);
  if (existsSync(join(absolute, ".git"))) {
    await exec("git", ["worktree", "remove", "--force", absolute], { cwd: clone.dir, timeoutMs: GIT_MS });
  }
  rmSync(absolute, { recursive: true, force: true });
  await git(exec, clone.dir, ["worktree", "prune"]);
}
