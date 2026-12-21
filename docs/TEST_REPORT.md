# Test report

These are the final checks on branch `submission/final`, which is `main` plus task 12 and the docs. We ran them on 21 Dec 2026 at about 21:10 IST, on Node 22.23.2 under WSL2 Linux. Every row is a command we actually ran, with its real result.

## Automated checks

| Test | Expected | Actual | Status |
|---|---|---|---|
| `npm ci` | clean install | exit 0 | ✅ |
| `npm run build` | compiles to `dist/` | exit 0 | ✅ |
| `npm run lint`, with ESLint and `tsc --noEmit` | 0 problems | exit 0 | ✅ |
| `npm test` (Vitest) | all pass | **38 files, 526 tests, all passing** | ✅ |
| Coverage: statements, branches, functions and lines | above the 80% floor | 95.87%, 89.13%, 93.68%, 96.49% | ✅ |
| `npm audit` | 0 vulnerabilities | 0 | ✅ |
| SonarQube gate on `main`, this repo | OK | OK: 0 bugs, 0 vulnerabilities, 0 code smells | ✅ |
| SonarQube issues on fork PRs #1–#4 | 0 new | 0 on each | ✅ |

## Command-line inputs

| Test | Expected | Actual | Status |
|---|---|---|---|
| `night` with no arguments | exit 2 with a usage line | exit 2 | ✅ |
| `--target nope` | exit 2 | exit 2 | ✅ |
| `--target psf/black` (upstream) | refused, exit 2 | exit 2, `unknown target` | ✅ |
| `--limit abc` | exit 2 | exit 2 | ✅ |
| `--until 25:00` | exit 2 | exit 2 | ✅ |
| `--until` together with `--hours` | exit 2 | exit 2 | ✅ |
| `--demo` together with `--backtest` | exit 2 | exit 2 | ✅ |
| `report --night nope` | exit 2 | exit 2 | ✅ |
| A real night with no tokens | exit 1 with a clear message | exit 1, `GITHUB_TOKEN and SONAR_TOKEN must be set` | ✅ |

## Crash safety and running one night at a time

| Test | Expected | Actual | Status |
|---|---|---|---|
| `night --demo 3`, with no tokens | 3 bugs reach `pr_open`; a morning report is written | done; report at `.omega/demo/runs/…/morning-report.md` | ✅ |
| A second `night` started on the same ledger while the first runs, as two real processes | refused, exit 3 | exit 3, `another night is already running on this ledger (pid 427047, since …); not starting a second one` | ✅ |
| `npm run demo:plug` | SIGKILL mid-step, restart, nothing repeated, one PR per bug, exit 0 | `PASS`, killed during demo-2 reproduce, the stale lock taken over; exit 0 in about 25 s | ✅ |
| Unit tests with a real SIGKILL (`test/pull-the-plug.test.ts`) | exactly one PR; no repeated effects | pass | ✅ |
| Live `kill -9` during a real Tirion fix, 21 Dec at 02:12:43Z | resumes; one push, one PR | done (fork PR #3); see EVALUATION.md §5 | ✅ |
| Live pause for the model quota | pauses, then resumes on its own | paused at 03:17, resumed at 07:02 | ✅ |

## Quality of the fixes (from EVALUATION.md)

| Test | Expected | Actual | Status |
|---|---|---|---|
| Each fork PR's test fails before its fix and passes after it | 4 of 4 | 4 of 4 | ✅ |
| black's full suite with each fix applied | no new failures | 905 → 906 passing | ✅ |
| Stable output on 247 stdlib files | 0 differences | 0 | ✅ |
| Backtest: our fix passes the maintainers' hidden tests | as many as possible | 4 of 7 | ⚠️ honest partial |
| Backtest: our test passes on the maintainers' real fix | as many as possible | 6 of 8 | ⚠️ honest partial |

## Not yet tested

| Test | Why not | Plan |
|---|---|---|
| Official 6-hour night | It starts at 21:30 IST tonight | Commit its log and report on 22 Dec |
| A gate failure on a real night, sent back to Tirion | Every fork PR has passed the gate first time so far | It is covered by `test/gate.test.ts`. We won't stage one. |
| A culprit commit found on a live bug | No live bug so far was a regression with a passing older release | Shown by tests only |
| `demo:plug` on macOS | We have no Mac to test on | Linux and WSL tested; it uses only POSIX process groups |
