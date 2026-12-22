# Backtest scorecard: ayushks1ngh/black

Night `2026-12-21-backtest-ayushks1ngh-black-2`, started 2026-12-21T13:17:13.461Z. Every number below is counted from the night ledger by code; no model wrote any of it.

## Totals

- Bugs attempted and scored: 1
- Triaged as bugs: 1 of 1 (100%)
- Reproduced (a frozen test that fails with the reported symptom): 1 of 1 (100%)
- Fixed by our checks: 1 of 1 (100%)
- Our fix passes the maintainers' own tests: 0 of 1 (0%) of the fixes the scorer could grade
- Our frozen test passes on the maintainers' real fix: 1 of 1 (100%) of the frozen tests checked
- Hidden-scorer verdicts: matches maintainers 0, differs 1, cannot score 0, invalid oracle 0, no fix 0
- Estimated Tirion cost: $1.1016

Costs are Tirion's own local estimates of each run's model use, not a bill: the model use is covered by the subscription.

## Per bug

| Bug | Upstream issue | Triage | Reproduced | Fixed by our checks | Hidden scorer | Our test agrees with the real fix | Cost |
|---|---|---|---|---|---|---|---|
| bt-black-496 | [496](https://github.com/psf/black/issues/496) empty lines at end of file trimmed even with fmt: off | bug | yes | yes | differs: with our fix, 2 of the maintainers' tests fail: tests.test_black.BlackTestCase::test_fmt_off_unclosed_formats_preceding_code_and_preserves_trailing, tests.test_black.BlackTestCase::test_fmt_off_unclosed_trailing_blank_lines | yes | $1.1016 |

## How to read this

- Each bug is a real upstream bug that the maintainers already fixed with a merged pull request that added or changed tests. The crew worked on the code as it was just before that fix (the merge commit's first parent), in a copy with no git history, so the fix was not there to find.
- The maintainers' tests from their fix are the hidden answer key. The agents never see them; the scorer runs them only after the crew is done with a bug.
- **matches maintainers**: their tests fail without a fix and pass with ours. **differs**: at least one of their tests still fails with our fix. **cannot score**: their tests could not run against our fix (for example, they call a function only their fix added); never counted as a pass or a fail. **invalid oracle**: their tests do not fail at the base, so they cannot judge a fix. **no fix**: our checks accepted no fix.
- "Our test agrees with the real fix" runs our frozen reproduction test on the maintainers' real change: `yes` means our test fails on the bug and passes on their fix, which is good evidence the test is about the right thing.
- Every rate shows its raw counts. Small numbers swing a lot.
- **The model may have seen some of these upstream fixes in training.** The miner prefers recently closed bugs to reduce that, but it cannot rule it out, so a match is weaker evidence than the same result on a live bug.
