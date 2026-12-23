# Evaluation

How we checked that Hindsight works, using several separate methods so that no single check, and no model, is the judge. Every number below comes from a real run on 20–22 December 2026 and can be traced to a file in [`runs/`](../runs/), a pull request, or a command you can rerun. Where something failed, it says so.

Targets: [psf/black](https://github.com/psf/black) (read-only), with fixes going only to our fork [ayushks1ngh/black](https://github.com/ayushks1ngh/black). A second, unrelated codebase, [pypa/packaging](https://github.com/pypa/packaging), was backtested through our fork [ayushks1ngh/packaging](https://github.com/ayushks1ngh/packaging) (section 4b).

## 1. Summary

| Method | What it checks | Result |
|---|---|---|
| Live nights on open bugs | Does the whole loop work for real? | 11 open bugs read in the two latest nights. 4 fork PRs, each with a failing test and a fix, all 4 **passed CI and the SonarQube gate** with 0 new issues. 8 bugs turned away with a stated reason (1 of those wrongly, see 6). |
| Independent recheck of every fork PR | Is the crew's own "checked" claim true? | 3 of 3 hold: the test fails before the fix and passes after it, the full suite still passes, and the bug report's own steps now behave as expected. |
| Stable-style check on a 247-file corpus | Does a fix break black's stability promise? | **0 bytes changed** in stable output for all 3 fixes. |
| Backtest against maintainers' hidden tests | Are the fixes *right*, judged by people who know black? | 10 past bugs: 7 fixed by our checks, **4 of 7 pass the maintainers' own tests** (3 of 6 counting each maintainers' fix once, since two cases share one). Our test passes on the maintainers' real fix in 6 of 8. A second run on 30 other past bugs (over two nights): 20 fixed, **9 of 18 distinct fixes match** (10 of 19 cases), and **our test agrees with the real fix in 21 of 23**. |
| Coverage of the open backlog | Does it get through a real project's open bugs? | All 30 of psf/black's open `T: bug` issues have a decision: 4 fork PRs, 2 need information from the reporter, 13 out of scope, 11 not a bug. |
| Second target (pypa/packaging) | Does it work beyond black? | 7 past bugs: 3 fixed, 2 of 3 match the maintainers' tests (1 of 2 counting each fix once), our test agrees with the real fix in 3 of 3. Triage turned away 2 real bugs (section 4b). |
| Official unattended night | Does it run for hours with nobody watching? | Started 21 Dec 21:30 IST and ran out of work at 21:35 (pytest crashed on old commits). After the fix it was restarted at 00:32 and then ran **6 h 9 min to 06:41 with no further restart**, including a 4 h 16 min quota pause it resumed from on its own; exit 0 (section 5). |
| Real pull-the-plug | Is it safe to kill at any moment? | `kill -9` during a fix, then a restart: only the interrupted step reran, **no new model call, one push, one PR**. |
| Model quota | What happens when the plan's usage limit is hit mid-night? | The night paused itself at 03:17 and **resumed on its own at 07:02**; nothing failed. |
| Safety audit | Did we touch upstream or leak secrets? | 0 references from us on any upstream issue; no upstream links in fork PRs or commits; 0 tokens in logs; 0 tags pushed to the fork. |
| Engineering quality | Is the crew's own code sound? | 15 PRs, **every one through CI and the SonarQube gate before merge**. Some needed a fix first: 2 failed the gate and Tirion fixed them, and on PR 14 one test failed only on GitHub's runner and one minor finding was fixed. `main`: gate OK, 763 tests, 94.9% coverage on SonarQube, 0 bugs, 0 vulnerabilities, 0 code smells, all ratings A. |

## 2. Live nights (open upstream bugs)

Two nights on the newest open bugs labelled `T: bug` in psf/black. Each produced a [morning report](../runs/).

| Upstream issue | Outcome | Fork PR | Gate | Est. cost |
|---|---|---|---|---|
| 5691 `--line-ranges` off by one with `--skip-source-first-line` | fixed | [#1](https://github.com/ayushks1ngh/black/pull/1) | passed (new code 100% covered) | $0.74 |
| 5656 long `lambda` exceeds line length | fixed behind black's existing `Preview` feature | [#2](https://github.com/ayushks1ngh/black/pull/2) | passed | $1.99 |
| 3802 `# pyright: ignore` moved off its line by `string_processing` | fixed (one line) | [#3](https://github.com/ayushks1ngh/black/pull/3) | passed | $0.71 |
| 4411, 4177, 4001, 3946 | not a bug (feature requests or intended behaviour) | | | about $0.11 each |
| 4156, 3666, 3955 | out of scope (GitHub Action, blackd on Windows, design of an unstable feature) | | | about $0.12 each |
| 2893 long keyword argument (night `2026-12-21-ayushks1ngh-black-2`) | fixed | [#4](https://github.com/ayushks1ngh/black/pull/4) | passed | $1.34 |
| 3694 `.gitignore` trailing slash | out of scope: **wrong**, since it is black's own file discovery; fixed in triage afterwards (D50) | | | $0.13 |

Costs are Tirion's own local estimates, covered by the Claude subscription. From the first Tirion call to a PR waiting with a passed gate took 6–11 minutes per bug, not counting the quota pause.

## 3. Independent recheck of the fork PRs

Done by Claude Code, outside the crew's code: a fresh clone of the fork, a fresh Python environment, and black run directly.

| PR | Frozen test before / after fix | Full suite before → after | Bug report's own steps |
|---|---|---|---|
| #1 | fails / passes | 905 → 906 passed, none broken | all four cases in the report (`2-2`, `3-3`, `1-1`, stdin) now behave as expected; all four were wrong before |
| #2 | fails / passes | 905 → 906 | the reported line now fits in 88 columns with `--preview`; stable output unchanged |
| #3 | fails / passes | 905 → 906 | the pragma comment stays on its line with `string_processing` |

**Stability corpus.** 247 files of CPython's standard library, formatted with the base and with each fix (`-t py310 --config /dev/null`):

- Stable output: **0 differences** for #1, #2 and #3.
- `--preview`: #2 changes 2 files. Both are long lambdas, the syntax tree is identical, one line that was over 88 columns now fits, and a second pass is a no-op.
- `--preview` with `string_processing`: #3 changes 0 files.

A trap we hit and record here: black's own `pyproject.toml` turns preview on for its repository, so running black inside the repo is not a stable-mode test. All checks above run from outside it.

## 4. Backtest against the maintainers' hidden tests

[Scorecard](../runs/backtest-2026-12-20/scorecard.md). For 10 bugs that black's maintainers fixed in the last year:

- **How it ran:** the crew worked on the code as it was just before each fix, in a copy with no git history, so the fix was not there to find.
- **The scoring:** afterwards, a scorer the agents never see ran the maintainers' own tests against our fix.

| | Count |
|---|---|
| Triaged as a bug | 8 of 10 |
| Reproduced with a failing test | 8 of 10 |
| Fixed by our checks | 7 of 10 |
| **Our fix passes the maintainers' tests** | **4 of 7** (5836, 5721, 458, 638) |
| Fix differs from the maintainers' chosen output | 3 of 7 (3409, 3998, 3925). These are valid formatting, but not the exact layout the maintainers picked |
| **Our test passes on the maintainers' real fix** | **6 of 8**: the test is about the right behaviour |
| Estimated cost | $10.97 in total, about $1.10 per bug |

Misses, and what we changed because of them:

- **5802:** a stable-style *regression*. Our new stability policy blocked the fix in stable, but black fixes regressions in stable. Added a `regression` area (D46).
- **3210:** a concrete defect in a preview feature, called out of scope. Triage changed (D45).
- **1654:** triage called it intended behaviour, and the maintainers later changed it. Not changed; noted as a judgement miss.
- **Caveat:** the model may have seen some of these fixes in training. The miner prefers recent bugs, but a backtest match is weaker evidence than a live bug.

The first backtest also caught a bad case: a "fix" pull request that only added a test. The scorer correctly called it an invalid oracle, and the miner now skips such PRs (task 06b).

## 4b. A second codebase: pypa/packaging

[Scorecard](../runs/backtest-2026-12-22-scratch-night/scorecard.md), night `2026-12-22-scratch-night-backtest-ayushks1ngh-packaging`, on its own ledger. The same crew and checks ran with only a target entry added (D57), against a suite of about 61,000–62,000 tests at each old base.

| | Count |
|---|---|
| Past bugs scored | 7 (from 18 closed bugs in the last year that had a fixing PR with tests) |
| Triaged as a bug | 3 of 7 |
| Fixed by our checks | 3 of 7 |
| **Our fix passes the maintainers' tests** | **2 of 3** (766, 978). Both are fixed by the same upstream PR, so counted once it is **1 of 2** |
| Fix differs | 810: 1 of the maintainers' parametrised cases (`1.0+local > 1.0.dev1`) still fails |
| **Our test passes on the maintainers' real fix** | **3 of 3** |
| Estimated cost | $4.49 |

Misses, reported rather than tuned away:

- **Triage too strict on a library:** 577 and 909 (`parse_wheel_filename` accepting illegal filenames) were called "not a bug", but the maintainers fixed them. Since these cases are also the test set, we did not tune triage on them.
- **504** was a documentation and rename request, which triage correctly turned away. The scorer could not run its tests either, and it is not counted.

This run also found two bugs in the crew, both fixed the same morning (section 6).

## 5. Crash safety and the model quota

**Unit tests:** [`test/pull-the-plug.test.ts`](../test/pull-the-plug.test.ts) kills the crew with SIGKILL during a step, and during "open PR" both before and after GitHub created it. It checks for exactly one PR and no repeated effects.

**Live:** night `2026-12-21-ayushks1ngh-black`, [log](../runs/2026-12-21-ayushks1ngh-black/night-shift.log).

- **The kill:** at 02:12:43 UTC, `kill -9` hit the whole process group (npm, tsx, node, esbuild) during black-3802's fix check, just after Tirion had answered.
- **The restart:** 10 s later it logged `resuming after triage, reproduce, verify, locate`. The fix step reran its code checks **without a new Tirion session**, because the answer was journaled. Then it pushed once and opened one PR (#3).
- **Afterwards on the fork:** 3 branches and 3 PRs, one per bug; 0 tags.

**The official unattended night:** `2026-12-21-ayushks1ngh-black-3`, [log](../runs/2026-12-21-ayushks1ngh-black-3/night-shift.log), [report](../runs/2026-12-21-ayushks1ngh-black-3/morning-report.md).

- **The run:** it started at 21:30:33 IST on 21 Dec and ran out of work at 21:35:36. Every backtest case had stopped at once (see below), so it only kept a heartbeat until we stopped it at 00:31. It was restarted at 00:32:23 and then ran **6 h 9 min, to 06:41:33 on 22 Dec, with no further restart**. It exited 0, starting no new work in the last 20 minutes as designed.
- **Live lane:** 8 open bugs read, all turned away with a stated reason. 7 were not a bug, out of scope or needed information; for 1581 it drafted a question for the reporter.
- **Backtest lane:** worked through the rest of the night and scored 12 past bugs in [`backtest-2026-12-21-4`](../runs/backtest-2026-12-21-4/scorecard.md). Our test agreed with the real fix in 8 of 9.

**Night 2:** `2026-12-22-ayushks1ngh-black`, [log](../runs/2026-12-22-ayushks1ngh-black/night-shift.log). It ran from 20:53 on 22 Dec to 01:41 on 23 Dec IST, from the code merged in PR #14, and exited 0.

- **Live lane:** there were no new live bugs, because every open bug already had a decision. Since the Skeptic and crew memory act only on new live fixes, neither ran on a real bug. They are tested in unit tests and `demo:plug`.
- **Bug bank:** its first real rerun found all 5 banked bugs still broken at upstream main `c85984d`. Our fork PRs are still needed.
- **Backtest lane:** it finished the 18 remaining cases of `backtest-2026-12-21-4`. That scorecard now holds 30 bugs:
  - 20 fixed;
  - 10 of 19 graded fixes match the maintainers, or 9 of 18 counting each fix once;
  - our test agrees with the real fix in 21 of 23;
  - estimated cost $37.93.
- **One deliberate restart, and why:** at 00:31 IST we stopped it with SIGINT to apply D54. Every backtest case had stopped at once, because pytest 9.2 crashed on old commits. It was restarted from a frozen copy of the fixed code and resumed the same night with the same deadline. The handover shows that gap; since D61, a SIGINT or SIGTERM is recorded as a stop, not a kill.
- **The quota pause:** inside that 6 h 9 min it ran out of model quota at 01:05:31 IST, waited 4 h 16 min on its own, and resumed at 05:22:00.

**Model quota:** night `2026-12-20-ayushks1ngh-black-5` hit the Claude plan's 5-hour limit on its first Tirion call at 03:17 IST.

- It logged `model quota exhausted; pausing until 2026-12-21 07:02`.
- It kept a heartbeat every 10 minutes and resumed at exactly 07:02.
- Then it finished all 3 bugs.

## 6. What real runs found, and what we fixed

Each item below was found by a real run, not a unit test. Tirion fixed it in its own pull request, and each one passed the SonarQube gate.

| Found | Fix |
|---|---|
| `--output-schema` not supported for the Claude provider | fenced JSON answers, checked by our code ([PR #3](https://github.com/ayushks1ngh/nightshift/pull/3)) |
| Tirion's completion recovery treats a failing test as unfinished work | `hs-expect-fail` wrapper ([PR #3](https://github.com/ayushks1ngh/nightshift/pull/3)) |
| Bisect test passed locally, failed on GitHub's runner | read the culprit from `refs/bisect`, with a controlled git environment ([PR #4](https://github.com/ayushks1ngh/nightshift/pull/4)) |
| Usage limit stopped Tirion mid-task | the night pauses until the reset ([PR #6](https://github.com/ayushks1ngh/nightshift/pull/6)) |
| Backtest mined a test-only "fix" PR; a fix changed black's stable style | miner filter; black's stability policy as a checked rule ([PR #6](https://github.com/ayushks1ngh/nightshift/pull/6)) |
| One network blip ended a whole run | retries with backoff; outside errors never end a night ([PR #7](https://github.com/ayushks1ngh/nightshift/pull/7)) |
| Fork had no release tags, so the Locator never ran; pushes could leak tags | fetch tags read-only from upstream; `--no-follow-tags` ([PR #7](https://github.com/ayushks1ngh/nightshift/pull/7)) |
| A new night would redo bugs that already had open PRs | screen bugs by their newest outcome across nights ([PR #8](https://github.com/ayushks1ngh/nightshift/pull/8)) |
| Locator skipped every older release (pytest deprecation at old tags) and then misreported | run old commits correctly; say "could not tell" honestly ([PR #9](https://github.com/ayushks1ngh/nightshift/pull/9)) |
| Costs counted a resumed session's running total again on every run ($18.50 reported, $10.97 real) | per-run cost, plus a one-time ledger correction ([PR #10](https://github.com/ayushks1ngh/nightshift/pull/10)) |
| Packaging backtest: a scratch ledger's scorecard was written to a mangled folder (`backtest-2026-12-221ngh-packaging`) | folder name built from the night's parts, not by slicing the id (D62) |
| Packaging backtest: a standalone backtest failed when the model quota ran out | it pauses and resumes like a live night, and honours `--hours` and `--until` (D62). The rerun resumed bt-packaging-978 at the fix step, without repeating earlier steps |
| Packaging backtest: two cases shared one maintainers' fix, so one fix counted twice | the miner skips the second case; the scorecard and handover count each fix once. This also corrected black's 20 Dec headline, from 4 of 7 to 3 of 6 distinct fixes (D63) |
| Official night of 21 Dec: all 30 backtest cases stopped in a second, as the full suite could not run at their old bases (pytest 9.2 deprecation, exit 3), and would never have been tried again | every pytest run ignores pytest's own deprecations; a run error is an outside error, not a verdict, and a later backtest night retries the case, at most until the same error on 2 nights (D54; found by a real run) |

## 7. Known limits

- **Culprit commits:** no live bug so far was a regression with a passing older release, so the "commit that caused it" output is shown only by tests and has not yet appeared on a live bug.
- **Strict triage:** 7 of 8 bugs in the second live night were turned away. Most refusals were reasonable (feature requests, OS-specific problems), but one was wrong (3694).
- **Exact output:** formatting fixes often differ from the maintainers' exact choice (3 of 7). A person still reviews every PR; the crew never merges.
- **Strict triage on a library:** 2 of the 4 packaging bugs turned away were real bugs.
- **Small numbers:** 40 scored backtest bugs on black (10 + 30, in two scorecards), 7 on packaging, and 31 open bugs read on live nights (every live night in the ledger). Rates swing a lot at this size.
- **Quota:** the Claude plan's 5-hour window, not the code, limits how many bugs a night can do. The night pauses rather than fails.

## 8. How to rerun these checks

```sh
npm test                                     # unit tests, including pull-the-plug
npm run preflight -- --target ayushks1ngh/black
npm run night -- --target ayushks1ngh/black --limit 3
npm run night -- --target ayushks1ngh/black --backtest --limit 10
npm run scorecard -- --night 2026-12-20-backtest-ayushks1ngh-black
npm run report -- --night 2026-12-21-ayushks1ngh-black
```
