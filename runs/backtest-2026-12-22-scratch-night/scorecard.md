# Backtest scorecard: ayushks1ngh/packaging

Night `2026-12-22-scratch-night-backtest-ayushks1ngh-packaging`, started 2026-12-22T01:32:56.508Z. Every number below is counted from the night ledger by code; no model wrote any of it.

## Totals

- Bugs attempted and scored: 7
- Triaged as bugs: 3 of 7 (43%)
- Reproduced (a frozen test that fails with the reported symptom): 3 of 7 (43%)
- Fixed by our checks: 3 of 7 (43%)
- Our fix passes the maintainers' own tests: 2 of 3 (67%) of the fixes the scorer could grade
- Our frozen test passes on the maintainers' real fix: 3 of 3 (100%) of the frozen tests checked
- Hidden-scorer verdicts: matches maintainers 2, differs 1, cannot score 1, invalid oracle 0, no fix 3
- Estimated Tirion cost: $4.4911

Costs are Tirion's own local estimates of each run's model use, not a bill: the model use is covered by the subscription.

## Per bug

| Bug | Upstream issue | Triage | Reproduced | Fixed by our checks | Hidden scorer | Our test agrees with the real fix | Cost |
|---|---|---|---|---|---|---|---|
| bt-packaging-577 | [577](https://github.com/pypa/packaging/issues/577) migrating from distlib.wheel: `packaging.utils.parse_wheel_filename` allows illegal platform tags | not_bug | no | no | no fix: our checks accepted no fix | n/a | $0.2416 |
| bt-packaging-831 | [831](https://github.com/pypa/packaging/issues/831) Unclear documentation and error messages around combining post releases and prefix matches | not_bug | no | no | no fix: our checks accepted no fix | n/a | $0.2344 |
| bt-packaging-909 | [909](https://github.com/pypa/packaging/issues/909) Bug: `parse_wheel_filenames` accepts wheel filenames with unsorted compressed tag sets | not_bug | no | no | no fix: our checks accepted no fix | n/a | $0.2305 |
| bt-packaging-504 | [504](https://github.com/pypa/packaging/issues/504) Document or rename `markers.format_full_version()` | not_bug | no | no | cannot score: the maintainers' tests could not run at the base: pytest exited 2 | n/a | $0.0734 |
| bt-packaging-766 | [766](https://github.com/pypa/packaging/issues/766) Arbitrary equality not matching when a prerelease? Even with `prereleases=True` | bug | yes | yes | matches maintainers: with our fix, 24 maintainers' test(s) that failed at the base pass | yes | $1.3058 |
| bt-packaging-978 | [978](https://github.com/pypa/packaging/issues/978) arbitrary equality and version normalization | bug | yes | yes | matches maintainers: with our fix, 24 maintainers' test(s) that failed at the base pass | yes | $1.6706 |
| bt-packaging-810 | [810](https://github.com/pypa/packaging/issues/810) `Specifier` Greater than comparison returns incorrect result for a version with dev+local parts | bug | yes | yes | differs: with our fix, 1 of the maintainers' tests fail: tests.test_specifiers.TestSpecifier::test_specifiers[1.0+local->1.0.dev1-True] | yes | $0.7349 |

## How to read this

- Each bug is a real upstream bug that the maintainers already fixed with a merged pull request that added or changed tests. The crew worked on the code as it was just before that fix (the merge commit's first parent), in a copy with no git history, so the fix was not there to find.
- The maintainers' tests from their fix are the hidden answer key. The agents never see them; the scorer runs them only after the crew is done with a bug.
- **matches maintainers**: their tests fail without a fix and pass with ours. **differs**: at least one of their tests still fails with our fix. **cannot score**: their tests could not run against our fix (for example, they call a function only their fix added); never counted as a pass or a fail. **invalid oracle**: their tests do not fail at the base, so they cannot judge a fix. **no fix**: our checks accepted no fix.
- "Our test agrees with the real fix" runs our frozen reproduction test on the maintainers' real change: `yes` means our test fails on the bug and passes on their fix, which is good evidence the test is about the right thing.
- Every rate shows its raw counts. Small numbers swing a lot.
- **The model may have seen some of these upstream fixes in training.** The miner prefers recently closed bugs to reduce that, but it cannot rule it out, so a match is weaker evidence than the same result on a live bug.
