import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { assertNoUpstreamMention } from "../github/mentions.js";
import { log as stdoutLog } from "../log.js";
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
  /** Where a failed tag fetch is reported; stdout by default. */
  log?: (message: string) => void;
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
 * Clones the fork into `<root>/<repo>` (once), makes sure `upstream` is set, fetches both, and then
 * upstream's tags (`fetchUpstreamTags`). Safe to run again at any point: a clone cut short is thrown
 * away and redone. The clone and each fetch are tried again after a network failure (`withRetry`).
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
  const clone = { dir, config };
  await fetchUpstreamTags(clone, { ...options, exec: run, url });
  return clone;
}

/** `-c` settings that keep any credential out of a public read: no credential helper, no extra header. */
const NO_CREDENTIALS = ["-c", "credential.helper=", "-c", "http.extraHeader="];

/**
 * Fetches upstream's tags into the clone, so the Locator has releases to compare with: a fork made
 * from the default branch only has none (D47). A public, read-only fetch with no credentials: no
 * secret in the environment, no global or system git config (so no credential helper, stored header
 * or URL rewrite), and no prompt. Tags are only ever fetched here, never pushed. A failure, after the
 * retries, is logged and the night goes on: the Locator then finds no release tag, as before.
 * Returns whether the tags were fetched.
 */
export async function fetchUpstreamTags(clone: Clone, options: CloneOptions = {}): Promise<boolean> {
  try {
    // Explicit refspec with --no-tags: exactly upstream's tags, nothing else; `+` follows a moved tag.
    await publicFetch(clone, "+refs/tags/*:refs/tags/*", `tags from ${clone.config.upstream}`, options);
    return true;
  } catch (error) {
    const say = options.log ?? ((message: string) => stdoutLog(message));
    say(`git: could not fetch release tags from ${clone.config.upstream}, going on without them: ${(error as Error).message}`);
    return false;
  }
}

/** Where the clone keeps upstream's default branch as the bug bank last fetched it (D55). */
export const UPSTREAM_HEAD_REF = "refs/hindsight/upstream-head";

/**
 * Fetches upstream's default branch into `UPSTREAM_HEAD_REF` and returns its commit: the same
 * public, read-only fetch as `fetchUpstreamTags`, with the same controlled environment. Throws a
 * clear error when it fails after its retries; the caller decides what that means.
 */
export async function fetchUpstreamHead(clone: Clone, options: CloneOptions = {}): Promise<string> {
  const branch = clone.config.defaultBranch;
  await publicFetch(clone, `+refs/heads/${branch}:${UPSTREAM_HEAD_REF}`, `${clone.config.upstream} ${branch}`, options);
  const run = options.exec ?? realExec;
  return (await execOk(run, "git", ["rev-parse", `${UPSTREAM_HEAD_REF}^{commit}`], { cwd: clone.dir, timeoutMs: GIT_MS, env: gitEnv() })).trim();
}

/** A public fetch from upstream into the clone, with no credential of any kind and no prompt (D47). */
async function publicFetch(clone: Clone, refspec: string, what: string, options: CloneOptions): Promise<void> {
  const run = options.exec ?? realExec;
  const url = (options.url ?? githubUrl)(clone.config.upstream);
  const env = { ...gitEnv(), GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" };
  const args = [...NO_CREDENTIALS, "fetch", "--quiet", "--no-recurse-submodules", "--no-tags", url, refspec];
  await withRetry(`git: fetching ${what}`, () => execOk(run, "git", args, { cwd: clone.dir, timeoutMs: FETCH_MS, env }), options.retry);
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

/** Those of `paths` (files or folders) that exist in the tree of `commit`, in the given order. */
export async function existingAt(worktree: string, commit: string, paths: readonly string[], exec: Exec = realExec): Promise<string[]> {
  if (paths.length === 0) {
    return [];
  }
  const found = new Set((await git(exec, worktree, ["ls-tree", "-z", "--name-only", commit, "--", ...paths])).split("\0"));
  return paths.filter((path) => found.has(path));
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
