import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { exec as realExec, execOk, type Exec } from "../target/exec.js";
import { git, type Clone } from "../target/git.js";

/** Where backtest workspaces live: `<root>/<night>/<bug>/work` for the agent, `score*` beside it for the scorer. */
export const DEFAULT_BACKTEST_ROOT = ".omega/backtest";

const ARCHIVE_MS = 5 * 60_000;

/** The folder that holds one backtest bug's workspaces. */
export const backtestBugDir = (root: string, nightId: string, bugId: string) => resolve(root, nightId, bugId);

/** A history-free workspace and its one commit. */
export interface Workspace {
  dir: string;
  /** The workspace's only commit before the agent works: the files of the base, nothing else. */
  root: string;
}

/**
 * Writes the files of `commit` from the clone into `dir` (which must exist), optionally only `paths`,
 * with `git archive` and `tar`. The archive goes through a temp file, so a failure of either program is
 * reported, not lost in a pipe.
 */
export async function extractCommit(clone: Clone, commit: string, dir: string, paths: readonly string[] = [], exec: Exec = realExec): Promise<void> {
  const temp = mkdtempSync(join(tmpdir(), "hs-archive-"));
  const tar = join(temp, "files.tar");
  try {
    await git(exec, clone.dir, ["archive", "--format=tar", "-o", tar, commit, ...(paths.length === 0 ? [] : ["--", ...paths])], ARCHIVE_MS);
    await execOk(exec, "tar", ["-xf", tar, "-C", dir], { timeoutMs: ARCHIVE_MS });
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

const IDENTITY = ["-c", "user.name=Hindsight", "-c", "user.email=hindsight@users.noreply.github.com", "-c", "commit.gpgsign=false"];

/** The workspace's first commit. */
export async function rootCommit(dir: string, exec: Exec = realExec): Promise<string> {
  const roots = (await git(exec, dir, ["rev-list", "--max-parents=0", "HEAD"])).trim().split("\n");
  if (roots.length !== 1 || roots[0] === "") {
    throw new Error(`the workspace ${dir} must have exactly one root commit, found ${roots.length}`);
  }
  return roots[0] as string;
}

/**
 * Makes `dir` a git repository with the files of `commit` and none of its history: `git archive
 * <commit> | tar -x`, then `git init`, add everything and make one commit. `git log` there cannot
 * show anything after `commit`, such as the fix the backtest grades against (D36).
 *
 * Built beside `dir` and renamed into place, so a kill mid-build never leaves half a workspace. An
 * existing workspace is kept (a restarted night goes on with the agent's work) unless `fresh` is set.
 */
export async function historyFreeWorkspace(
  clone: Clone,
  commit: string,
  dir: string,
  options: { exec?: Exec; fresh?: boolean } = {},
): Promise<Workspace> {
  const exec = options.exec ?? realExec;
  const path = resolve(dir);
  if (options.fresh !== true && existsSync(join(path, ".git"))) {
    return { dir: path, root: await rootCommit(path, exec) };
  }
  const partial = `${path}.partial`;
  rmSync(partial, { recursive: true, force: true });
  mkdirSync(partial, { recursive: true });
  try {
    await extractCommit(clone, commit, partial, [], exec);
    await git(exec, partial, ["init", "--quiet", "--initial-branch=main"]);
    await git(exec, partial, ["add", "--all"]);
    await git(exec, partial, [...IDENTITY, "commit", "--quiet", "--no-verify", "-m", `Backtest base ${commit.slice(0, 12)}`]);
  } catch (error) {
    rmSync(partial, { recursive: true, force: true });
    throw new Error(`could not build a workspace at ${commit.slice(0, 12)}: ${(error as Error).message}`, { cause: error });
  }
  rmSync(path, { recursive: true, force: true });
  mkdirSync(dirname(path), { recursive: true });
  renameSync(partial, path);
  return { dir: path, root: await rootCommit(path, exec) };
}
