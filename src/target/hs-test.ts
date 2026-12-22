import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { exec as realExec, type Exec } from "./exec.js";
import { git } from "./git.js";

export const HS_TEST = "hs-test";
export const HS_EXPECT_FAIL = "hs-expect-fail";

/**
 * pytest arguments for every run. Each environment is built once, with today's pytest, so an older
 * commit's own test setup can run under a newer pytest than it was written for. Black's
 * `filterwarnings = ["error"]` then turns pytest's deprecation of an API the old `tests/optional.py`
 * uses (`config.inicfg`, `PytestRemovedIn10Warning`) into an INTERNALERROR before any test runs.
 * Only pytest's own deprecations are ignored, so the project's own warnings still fail (D49, D54).
 */
export const PYTEST_ARGS = ["-W", "ignore::pytest.PytestDeprecationWarning"] as const;

const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

/**
 * The `hs-test` script for a worktree. It runs the environment's pytest with the worktree's `src`
 * first on `PYTHONPATH`, so the worktree's code is tested, not the clone the editable install points
 * at. No bytecode is written, so a test run leaves the worktree as it was. For a target that caches
 * results between runs, its `cacheEnv` variables (black's `BLACK_CACHE_DIR`, `XDG_CACHE_HOME`) point
 * at a temp dir of its own per run, so a cache written by one commit's code is never read by
 * another's (bisect depends on it). pytest gets `PYTEST_ARGS`.
 */
export function hsTestScript(worktree: string, python: string, cacheEnv: readonly string[] = []): string {
  for (const name of cacheEnv) {
    if (!/^[A-Z_][A-Z0-9_]*$/.test(name)) {
      throw new Error(`hs-test: "${name}" is not an environment variable name`);
    }
  }
  const head = [
    "#!/bin/sh",
    "# Written by Hindsight for this worktree; never committed.",
    `PYTHONPATH=${quote(join(worktree, "src"))}\${PYTHONPATH:+:$PYTHONPATH}`,
    "PYTHONDONTWRITEBYTECODE=1",
  ];
  const pytest = `${quote(python)} -m pytest ${PYTEST_ARGS.join(" ")} "$@"`;
  if (cacheEnv.length === 0) {
    return [...head, "export PYTHONPATH PYTHONDONTWRITEBYTECODE", `exec ${pytest}`, ""].join("\n");
  }
  return [
    ...head,
    'cache=$(mktemp -d "${TMPDIR:-/tmp}/hs-cache-XXXXXX") || exit 3',
    ...cacheEnv.map((name) => `${name}="$cache"`),
    `export PYTHONPATH PYTHONDONTWRITEBYTECODE ${cacheEnv.join(" ")}`,
    pytest,
    "status=$?",
    'rm -rf "$cache"',
    'exit "$status"',
    "",
  ].join("\n");
}

/**
 * The `hs-expect-fail` script for a worktree: runs `hs-test` with its arguments, prints its output,
 * and turns pytest's exit code around for a test that should fail. Exits 0 when pytest exited 1
 * (tests ran and at least one failed: the bug reproduces), 1 when pytest exited 0 (the bug was not
 * reproduced), and 2 with a one-line reason otherwise (the tests could not run).
 */
export function hsExpectFailScript(worktree: string): string {
  return [
    "#!/bin/sh",
    "# Written by Hindsight for this worktree; never committed.",
    "# Exits 0 when the test fails (the bug reproduces), 1 when it passes, 2 when it cannot run.",
    `${quote(join(worktree, HS_TEST))} "$@"`,
    "status=$?",
    'case "$status" in',
    '  1) echo "hs-expect-fail: OK, the test failed, so the bug reproduces (pytest exited 1)"; exit 0 ;;',
    '  0) echo "hs-expect-fail: NOT REPRODUCED, the test passed (pytest exited 0)"; exit 1 ;;',
    '  2) reason="the run was interrupted or a test file could not be collected" ;;',
    '  3) reason="pytest hit an internal error" ;;',
    '  4) reason="pytest was called wrongly (bad arguments or path)" ;;',
    '  5) reason="no tests were collected" ;;',
    '  *) reason="pytest did not finish normally" ;;',
    "esac",
    'echo "hs-expect-fail: CANNOT RUN, $reason (pytest exited $status)"',
    "exit 2",
    "",
  ].join("\n");
}

/** Lists `/<name>` in the worktree's `info/exclude` once, so the file is never committed. */
async function exclude(worktree: string, name: string, exec: Exec): Promise<void> {
  const gitPath = (await git(exec, worktree, ["rev-parse", "--git-path", "info/exclude"])).trim();
  const file = isAbsolute(gitPath) ? gitPath : resolve(worktree, gitPath);
  const line = `/${name}`;
  const current = existsSync(file) ? readFileSync(file, "utf8") : "";
  if (!current.split("\n").includes(line)) {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${current === "" || current.endsWith("\n") ? "" : "\n"}${line}\n`);
  }
}

/**
 * Writes `<worktree>/hs-test` and `<worktree>/hs-expect-fail` (both executable) and lists them in
 * the worktree's `info/exclude`, so they are never committed and never show as a change. Returns
 * the `hs-test` path. `cacheEnv` is the target's (see `hsTestScript`). Safe to run again.
 */
export async function writeHsTest(worktree: string, python: string, exec: Exec = realExec, cacheEnv: readonly string[] = []): Promise<string> {
  const path = join(worktree, HS_TEST);
  writeFileSync(path, hsTestScript(worktree, python, cacheEnv), { mode: 0o755 });
  writeFileSync(join(worktree, HS_EXPECT_FAIL), hsExpectFailScript(worktree), { mode: 0o755 });
  await exclude(worktree, HS_TEST, exec);
  await exclude(worktree, HS_EXPECT_FAIL, exec);
  return path;
}
