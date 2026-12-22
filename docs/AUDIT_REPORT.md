# Audit report

**Date:** 21 Dec 2026, 20:30–21:00 IST.
**Code audited:** `main` at `a6b5bb7`, checked out in a separate worktree so that the official night's checkout stayed untouched.
**Method:** every result below comes from a command we ran. Nothing is inferred.

## 1. Build and static checks

| Check | Command | Result |
|---|---|---|
| Node version | `nvm use` (`.nvmrc`) | v22.23.2 |
| Clean install | `npm ci` | ok |
| Build | `npm run build` | ok; `dist/` written |
| Lint and type-check | `npm run lint` (ESLint, `tsc --noEmit` on `src/` and `test/`) | ok, 0 problems |
| Unit tests | `npm test` | **36 files, 501 tests, all passing** |
| Coverage | Vitest v8 | statements 95.87%, branches 89.63%, functions 93.39%, lines 96.51% |
| Dependency audit | `npm audit` | **0 vulnerabilities** |
| Outdated | `npm outdated` | `@future-agi/omega-core` 1.5.0 → 1.9.0 available (not upgraded; see SPONSOR_TECHNOLOGY.md); `typescript` 6 → 7 and `@types/node` 22 → 26 (major versions; not upgraded) |
| SonarQube, this repo | API `qualitygates/project_status` | gate **OK**; 0 bugs, 0 vulnerabilities, 0 code smells; 93.7% coverage; 0% duplication |
| SonarQube, fork PRs #1–#4 | API `issues/search?pullRequest=N` | 0 open issues on each |

## 2. Inputs and edge cases (CLI)

| Input | Expected | Actual |
|---|---|---|
| `npm run night` with no arguments | usage message, exit 2 | usage message, exit 2 |
| `--target nope` | rejected | exit 2 |
| `--target psf/black`, the upstream repo | rejected: we never write upstream | exit 2, `unknown target "psf/black"; known targets: ayushks1ngh/black` |
| `--limit 0`, `--limit abc` | rejected | exit 2, `--limit "abc" must be a whole number from 1 to 100` |
| `--until 25:00` | rejected | exit 2, `--until "25:00" must be a 24-hour local time like 06:30` |
| `--hours -2` | rejected | exit 2 |
| `--until` and `--hours` together | rejected | exit 2 |
| `--demo 3 --backtest` | rejected | exit 2 |
| A real night without tokens | clear error, nothing written to GitHub | exit 1, `GITHUB_TOKEN and SONAR_TOKEN must be set, in the environment or in .env` |
| `npm run report -- --night does-not-exist` | clear error | exit 2, `night does-not-exist is not in the ledger` |
| `npm run scorecard` with no arguments | usage message | exit 2 |

## 3. User journeys

| Journey | Result |
|---|---|
| **Try it with no tokens:** `npm run night -- --target octocat/hello-world --demo 3` | 3 simulated bugs run every step to `pr_open`; the morning report is written to `.omega/demo/runs/…` |
| **Pull-the-plug with no tokens:** start the demo night, SIGKILL it during bug 1's locate step, start it again | It resumed with `resuming after triage, reproduce, verify, locate` and `fake PR already open (idempotencyKey …/open-pr)`. **No finished step ran again.** |
| **Real night on psf/black issues** | Seen live on 20–21 Dec: 4 fork PRs, all with CI and the gate green. See [EVALUATION.md](EVALUATION.md). |
| **Real pull-the-plug during a Tirion fix** | Seen live on 21 Dec at 02:12:43Z: one push and one PR afterwards. See EVALUATION.md §5. |
| **Model quota runs out mid-night** | Seen live: paused at 03:17, resumed at 07:02. |
| **Pre-flight before a night** | `npm run preflight` checks Node, Tirion (on PATH, `tirion doctor`, model login), GitHub push access, the SonarQube token, the fork's workflows, the backtest miner, disk space, whether another night is running, and the sleep settings. |

## 4. Issues found

| # | Severity | Where | Problem | Cause | Fix | Status |
|---|---|---|---|---|---|---|
| A1 | **High** | `src/night.ts` | **Two `npm run night` processes on the same ledger run the same night at once.** In the demo, both ran every step of every bug. The journal kept effects single (`fake PR already open`), but on a real night every Tirion step would run twice, and git worktrees and pushes would race. | Only `npm run preflight` looked for another night; the night command itself had no lock. | An exclusive lock file per ledger directory, which takes over a stale lock left by a dead pid, so that `kill -9` followed by a restart still works. A second process exits 3. | **Fixed** (task 12, built by Tirion, commit `4f7a000`); 526 tests pass |
| A2 | Medium | demo / docs | The judges will run the pull-the-plug test themselves, but doing it by hand is fiddly. In our first try, a `setsid … &` kill missed its target. | No scripted proof | `npm run demo:plug`: starts, SIGKILLs and restarts the demo, then prints a verdict computed from the ledger and journal | **Fixed** (task 12); a real run passes in 25 s |
| A3 | Medium | sponsor tools | Only `@future-agi/omega-core` is used; the official starter installs `omega-sdk` and `omega-memory` too. | We didn't need them early on | Use `omega-memory` operational lessons for lessons the crew learns across nights (roadmap P1-3) | `omega-memory` added after the audit (D59); `omega-sdk` not used |
| A4 | Medium | live evidence | The rework loop after a failed gate has never been triggered on a real night; it is shown only by tests. | Every fork PR has passed the gate first time | Say so honestly in the docs and the demo; we won't stage a failure | Documented |
| A5 | Low | live evidence | No live culprit commit yet: none of the bugs picked so far had a passing older release. | The bugs picked so far | Say so honestly; the backtest scores bisect on past regressions | Documented |
| A6 | Low | `docs/ARCHITECTURE.md` | The header still says "design, before any code" | An old status line | Updated in this branch | **Fixed** |
| A7 | Low | fork `ayushks1ngh/black` `main` | SonarQube shows 5 issues on black's own vendored code: 4 path-traversal taint flows in `blib2to3/pgen2` and 1 BLOCKER `__slots__` finding in `pytree.py`. | Upstream code, not ours | Out of scope; never marked as accepted | Noted |
| A8 | Info | `src/` | Frozen test docstrings contain upstream issue URLs. | Tirion quotes the issue | File contents don't create GitHub cross-references, so this is harmless (checked on fork PRs #1–#4: 0 references on upstream). | No change |

## 5. Security review

- **Secrets:**
  - `.env` is git-ignored (mode 600).
  - We grepped `runs/`, the fork PR bodies and the commits for tokens: 0 found.
  - Tirion runs with `inheritEnv: false` and gets only HOME, PATH and LANG.
- **Upstream:**
  - The `assertNoUpstreamMention` guard runs on every PR title, PR body, comment, commit message and branch name.
  - 0 references from us appear on upstream issues 5691, 5656, 3802 or 4411.
- **Untrusted input:**
  - Bug report text reaches Tirion only as quoted data inside a fenced block.
  - Tirion's answers are parsed as JSON and checked by code; they never run as commands.
- **The night never merges:** the crew has no merge code path at all.

## 6. Scored against the official rubric

These scores are our own judgement against the published criteria. The real judges' scores may differ.

| Criterion (points) | Before this audit | Expected after the P0 and P1 items and the video | Main reason points are lost |
|---|---|---|---|
| Tirion and SonarQube (25) | 20 | 21 | SonarQube findings fixed in the open are from our own build (PRs #5 and #6), not from the night's fork PRs. Tirion's work must show in the video. |
| Omega (25) | 18 | 21 | `omega-core` only; the roles are mostly code steps plus Tirion, not Omega agents talking to each other; no single-instance lock (A1) |
| Tools together (20) | 16 | 17 | The rework loop after a failed gate has run only in tests (A4) |
| Would a real team leave it running? (20) | 15 | 17 | One target; small samples; strict triage; the quota limits throughput |
| Demo video (10) | 0 (not recorded) | 7–8 | Depends on recording quality |
| **Total** | **69 + video** | **83–84** | |

### Why Hindsight could lose

1. **The demo could fall flat.** A judge spends about 3 minutes. If the video doesn't show a real failing test turning green, a real PR with a passing gate and a real `kill -9`, the depth of the work goes unseen.
2. **Shinier rivals.** Witness Shift and Graveyard Shift have dashboards, HTML reports and READMEs that lead with results.
3. **The "agents" can be questioned.** Our roles are steps of a deterministic workflow. Tirion is the only model-driven worker, and code makes every decision. Some judges may expect agents that talk to each other.
4. **Small numbers.** 4 live PRs and 10 backtest bugs.

### Why Hindsight could win

1. **A real chore on a real, well-known project,** with real open issues, and results checked independently and against the maintainers' own fixes.
2. **"Checks are code, not models",** applied everywhere: tests, bisect, the gate, test counts and stability are all decided by running code.
3. **Crash safety proven live during a Tirion fix,** with the evidence committed.
4. **Honest reporting:** our own mistakes are written into the evaluation and the morning reports.
