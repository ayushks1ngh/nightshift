import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { exec as realExec, type Exec } from "./exec.js";
import { git } from "./git.js";

export const HS_TEST = "hs-test";

const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

/**
 * The `hs-test` script for a worktree. It runs the environment's pytest with the worktree's `src`
 * first on `PYTHONPATH`, so the worktree's code is tested, not the clone the editable install points
 * at. No bytecode is written, so a test run leaves the worktree as it was.
 */
export function hsTestScript(worktree: string, python: string): string {
  return [
    "#!/bin/sh",
    "# Written by Hindsight for this worktree; never committed.",
    `PYTHONPATH=${quote(join(worktree, "src"))}\${PYTHONPATH:+:$PYTHONPATH}`,
    "PYTHONDONTWRITEBYTECODE=1",
    "export PYTHONPATH PYTHONDONTWRITEBYTECODE",
    `exec ${quote(python)} -m pytest "$@"`,
    "",
  ].join("\n");
}

/**
 * Writes `<worktree>/hs-test` (executable) and lists it in the worktree's `info/exclude`, so it is
 * never committed and never shows as a change. Safe to run again.
 */
export async function writeHsTest(worktree: string, python: string, exec: Exec = realExec): Promise<string> {
  const path = join(worktree, HS_TEST);
  writeFileSync(path, hsTestScript(worktree, python), { mode: 0o755 });
  const gitPath = (await git(exec, worktree, ["rev-parse", "--git-path", "info/exclude"])).trim();
  const exclude = isAbsolute(gitPath) ? gitPath : resolve(worktree, gitPath);
  const line = `/${HS_TEST}`;
  const current = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
  if (!current.split("\n").includes(line)) {
    mkdirSync(dirname(exclude), { recursive: true });
    appendFileSync(exclude, `${current === "" || current.endsWith("\n") ? "" : "\n"}${line}\n`);
  }
  return path;
}
