# Backtest scorecard: ayushks1ngh/black

Night `2026-12-20-backtest-ayushks1ngh-black`, started 2026-12-20T21:19:38.596Z. Every number below is counted from the night ledger by code; no model wrote any of it.

## Totals

- Bugs attempted and scored: 10
- Triaged as bugs: 8 of 10 (80%)
- Reproduced (a frozen test that fails with the reported symptom): 8 of 10 (80%)
- Fixed by our checks: 7 of 10 (70%)
- Our fix passes the maintainers' own tests: 4 of 7 (57%) of the fixes the scorer could grade
- Our frozen test passes on the maintainers' real fix: 6 of 8 (75%) of the frozen tests checked
- Hidden-scorer verdicts: matches maintainers 4, differs 3, cannot score 0, invalid oracle 0, no fix 3
- Estimated Tirion cost: $10.9655

Costs are Tirion's own local estimates of each run's model use, not a bill: the model use is covered by the subscription.

## Per bug

| Bug | Upstream issue | Triage | Reproduced | Fixed by our checks | Hidden scorer | Our test agrees with the real fix | Cost |
|---|---|---|---|---|---|---|---|
| bt-black-5836 | [5836](https://github.com/psf/black/issues/5836) `hug_parens_with_braces_and_square_brackets` isn't applied consistently | bug | yes | yes | matches maintainers: with our fix, 1 maintainers' test(s) that failed at the base pass | yes | $0.7217 |
| bt-black-5802 | [5802](https://github.com/psf/black/issues/5802) stable style change in 26.10.0: long string return annotations don't get wrapped in parentheses anymore | bug | yes | no | no fix: our checks accepted no fix | no | $0.6485 |
| bt-black-3210 | [3210](https://github.com/psf/black/issues/3210) string_processing: Worse formatting of assert | out_of_scope | no | no | no fix: our checks accepted no fix | n/a | $0.3632 |
| bt-black-5721 | [5721](https://github.com/psf/black/issues/5721) `code` key in `[tool.black]` pyproject.toml is accepted and hijacks normal runs | bug | yes | yes | matches maintainers: with our fix, 1 maintainers' test(s) that failed at the base pass | yes | $0.6423 |
| bt-black-458 | [458](https://github.com/psf/black/issues/458) Comments interfering with fluent formatting | bug | yes | yes | matches maintainers: with our fix, 1 maintainers' test(s) that failed at the base pass | yes | $0.9905 |
| bt-black-638 | [638](https://github.com/psf/black/issues/638) Bug: linebreak in comparison in parens with comments in conditional is not stable | bug | yes | yes | matches maintainers: with our fix, 1 maintainers' test(s) that failed at the base pass | yes | $1.1190 |
| bt-black-1654 | [1654](https://github.com/psf/black/issues/1654) New version removes blank in doctest, so all doctests fail. | not_bug | no | no | no fix: our checks accepted no fix | n/a | $0.1098 |
| bt-black-3409 | [3409](https://github.com/psf/black/issues/3409) string_processing: reformats to exceed line length and is also ugly | bug | yes | yes | differs: with our fix, 1 of the maintainers' tests fail: tests.test_format::test_simple_format[preview_long_strings__regression] | yes | $1.1087 |
| bt-black-3998 | [3998](https://github.com/psf/black/issues/3998) Inconsistent formatting of method call chain with comment | bug | yes | yes | differs: with our fix, 1 of the maintainers' tests fail: tests.test_format::test_simple_format[preview_method_chain_comment] | yes | $1.2251 |
| bt-black-3925 | [3925](https://github.com/psf/black/issues/3925) Black 23.9.1 reformat already clean code expression and creates a line too long | bug | yes | yes | differs: with our fix, 1 of the maintainers' tests fail: tests.test_format::test_simple_format[overlong_commented_rhs] | no | $4.0369 |

## How to read this

- Each bug is a real upstream bug that the maintainers already fixed with a merged pull request that added or changed tests. The crew worked on the code as it was just before that fix (the merge commit's first parent), in a copy with no git history, so the fix was not there to find.
- The maintainers' tests from their fix are the hidden answer key. The agents never see them; the scorer runs them only after the crew is done with a bug.
- **matches maintainers**: their tests fail without a fix and pass with ours. **differs**: at least one of their tests still fails with our fix. **cannot score**: their tests could not run against our fix (for example, they call a function only their fix added); never counted as a pass or a fail. **invalid oracle**: their tests do not fail at the base, so they cannot judge a fix. **no fix**: our checks accepted no fix.
- "Our test agrees with the real fix" runs our frozen reproduction test on the maintainers' real change: `yes` means our test fails on the bug and passes on their fix, which is good evidence the test is about the right thing.
- Every rate shows its raw counts. Small numbers swing a lot.
- **The model may have seen some of these upstream fixes in training.** The miner prefers recently closed bugs to reduce that, but it cannot rule it out, so a match is weaker evidence than the same result on a live bug.
