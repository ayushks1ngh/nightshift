import { writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * A stand-in for an environment's python with today's pytest, run by `hs-test` as `python -m pytest`.
 * It reads the checked-out commit's `pytest-mode` file and writes a JUnit report of two tests,
 * `test_ok` (passes) and `test_bug` (fails), exiting 1, as black's suite would under its
 * `filterwarnings = ["error"]`:
 * - `head`: the current code uses no deprecated pytest API, so the flags change nothing;
 * - `old`: an older `tests/optional.py` reads `config.inicfg`, which pytest deprecates with
 *   `PytestRemovedIn10Warning` (a `PytestDeprecationWarning`); unless
 *   `-W ignore::pytest.PytestDeprecationWarning` is given, pytest stops with an INTERNALERROR
 *   (exit 3, no report) before any test runs;
 * - `own-warning`: `test_ok` hits the project's own `DeprecationWarning`, which the flag must not hide.
 */
export const FAKE_PYTEST = `#!/bin/sh
quiet=no; prev=""
for a in "$@"; do
  case "$a" in --junitxml=*) xml="\${a#--junitxml=}";; esac
  if [ "$prev" = "-W" ] && [ "$a" = "ignore::pytest.PytestDeprecationWarning" ]; then quiet=yes; fi
  prev="$a"
done
mode=$(cat pytest-mode 2>/dev/null || echo head)
if [ "$mode" = old ] && [ "$quiet" != yes ]; then
  echo 'INTERNALERROR>   File "tests/optional.py", line 60, in pytest_configure'
  echo 'INTERNALERROR> pytest.PytestRemovedIn10Warning: config.inicfg is deprecated'
  exit 3
fi
ok=''
if [ "$mode" = own-warning ]; then ok='<failure message="DeprecationWarning: black.old_api is deprecated">DeprecationWarning</failure>'; fi
printf '<testsuite><testcase classname="tests.test_a" name="test_ok">%s</testcase><testcase classname="tests.test_a" name="test_bug"><failure message="AssertionError: wrong output">wrong output</failure></testcase></testsuite>' "$ok" > "$xml"
exit 1
`;

/** Writes the fake python into `dir` and returns its path. */
export function writeFakePytest(dir: string): string {
  const path = join(dir, "python");
  writeFileSync(path, FAKE_PYTEST, { mode: 0o755 });
  return path;
}
