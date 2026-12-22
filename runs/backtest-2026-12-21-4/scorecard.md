# Backtest scorecard: ayushks1ngh/black

Night `2026-12-21-backtest-ayushks1ngh-black-4`, started 2026-12-21T19:02:23.934Z. Every number below is counted from the night ledger by code; no model wrote any of it.

## Totals

- Bugs attempted and scored: 30
- Triaged as bugs: 23 of 30 (77%)
- Reproduced (a frozen test that fails with the reported symptom): 23 of 30 (77%)
- Fixed by our checks: 20 of 30 (67%)
- Our fix passes the maintainers' own tests: 10 of 19 (53%) of the fixes the scorer could grade
- Distinct maintainers' fixes: 29; matches over distinct fixes: 9 of 18
- Our frozen test passes on the maintainers' real fix: 21 of 23 (91%) of the frozen tests checked
- Hidden-scorer verdicts: matches maintainers 10, differs 9, cannot score 1, invalid oracle 2, no fix 8
- Estimated Tirion cost: $37.9287

Costs are Tirion's own local estimates of each run's model use, not a bill: the model use is covered by the subscription.

## Per bug

| Bug | Upstream issue | Triage | Reproduced | Fixed by our checks | Hidden scorer | Our test agrees with the real fix | Cost |
|---|---|---|---|---|---|---|---|
| bt-black-3424 | [3424](https://github.com/psf/black/issues/3424) string_processing: Instability with line length = 8 and parenthesized string | bug | yes | yes | differs: with our fix, 1 of the maintainers' tests fail: tests.test_format::test_simple_format[preview_long_strings__small_line_length] | no | $2.8256 |
| bt-black-3372 | [3372](https://github.com/psf/black/issues/3372) # fmt: off block is partially reformatted | bug | yes | yes | differs: with our fix, 1 of the maintainers' tests fail: tests.test_format::test_simple_format[fmtonoff_comments_before_fmt_on] | yes | $1.1712 |
| bt-black-2581 | [2581](https://github.com/psf/black/issues/2581) Removal of redundant parenthesis causes surprising formatting | not_bug | no | no | no fix: our checks accepted no fix | n/a | $0.4908 |
| bt-black-3466 | [3466](https://github.com/psf/black/issues/3466) string_processing: Extra parentheses added even when string isn't split | bug | yes | no | no fix: our checks accepted no fix | yes | $3.8650 |
| bt-black-3664 | [3664](https://github.com/psf/black/issues/3664) Multi-line raw strings do not get merged properly into a single string | not_bug | no | no | no fix: our checks accepted no fix | n/a | $0.2458 |
| bt-black-2105 | [2105](https://github.com/psf/black/issues/2105) Confusing error - OSError: AF_UNIX path too long - when default temporary directory is too long | out_of_scope | no | no | no fix: our checks accepted no fix | n/a | $0.1204 |
| bt-black-3497 | [3497](https://github.com/psf/black/issues/3497) string_processing: Multiline string concatenated to be over line length in function argument default value | bug | yes | yes | matches maintainers: with our fix, 1 maintainers' test(s) that failed at the base pass | yes | $1.0822 |
| bt-black-3681 | [3681](https://github.com/psf/black/issues/3681) Addition of type ignore causes undesirable splitting on another line | bug | yes | yes | matches maintainers: with our fix, 1 maintainers' test(s) that failed at the base pass | yes | $1.2889 |
| bt-black-3113 | [3113](https://github.com/psf/black/issues/3113) Black doesn't wrap functions with parameter comments | bug | yes | no | no fix: our checks accepted no fix | yes | $3.3470 |
| bt-black-5488 | [5488](https://github.com/psf/black/issues/5488) Black goes over line-length limit when wrapping long dicts in already long line | bug | yes | yes | differs: with our fix, 1 of the maintainers' tests fail: tests.test_format::test_simple_format[preview_long_dict_values] | yes | $1.9696 |
| bt-black-4052 | [4052](https://github.com/psf/black/issues/4052) Improve `adjusted_lines`'s diff algorithm used in `--line-ranges`. | bug | yes | no | no fix: our checks accepted no fix | yes | $2.4683 |
| bt-black-3713 | [3713](https://github.com/psf/black/issues/3713) A comment before a multiplication line inside a func call makes the line unnecessarily explode | bug | yes | yes | matches maintainers: with our fix, 1 maintainers' test(s) that failed at the base pass | yes | $1.1111 |
| bt-black-4026 | [4026](https://github.com/psf/black/issues/4026) Single line with binary operator in commented list causes additional line breaks | bug | yes | yes | matches maintainers: with our fix, 1 maintainers' test(s) that failed at the base pass | yes | $1.4853 |
| bt-black-1951 | [1951](https://github.com/psf/black/issues/1951) black performance scales non-linearly with the number of files to process | out_of_scope | no | no | invalid oracle: the maintainers' tests do not fail at the base | n/a | $0.2373 |
| bt-black-3665 | [3665](https://github.com/psf/black/issues/3665) string_processing: duplicates comments when reformatting a multi-line call with comments in the middle | bug | yes | yes | differs: with our fix, 1 of the maintainers' tests fail: tests.test_format::test_simple_format[preview_long_strings__duplicate_comments] | yes | $0.8082 |
| bt-black-3855 | [3855](https://github.com/psf/black/issues/3855) string_processing: Error when re-flowing implicitly concatenated r-strings | bug | yes | yes | differs: with our fix, 1 of the maintainers' tests fail: tests.test_format::test_simple_format[preview_long_strings__regression] | yes | $0.7893 |
| bt-black-3268 | [3268](https://github.com/psf/black/issues/3268) Trailing comma gives newline on wrong expressions | bug | yes | yes | matches maintainers: with our fix, 1 maintainers' test(s) that failed at the base pass | yes | $1.3921 |
| bt-black-3505 | [3505](https://github.com/psf/black/issues/3505) "unindent does not match any outer indentation level" for valid Python syntax | bug | yes | yes | differs: with our fix, 1 of the maintainers' tests fail: tests.test_black::test_fmt_off_reindent_reports_black_not_the_user | no | $1.9031 |
| bt-black-5379 | [5379](https://github.com/psf/black/issues/5379) `find_project_root` raises `ValueError` for sources on different Windows drives | out_of_scope | no | no | no fix: our checks accepted no fix | n/a | $0.1142 |
| bt-black-3869 | [3869](https://github.com/psf/black/issues/3869) Failure to consistently format inline type comments on a multi-line attribute access | bug | yes | yes | matches maintainers: with our fix, 2 maintainers' test(s) that failed at the base pass | yes | $1.5297 |
| bt-black-3926 | [3926](https://github.com/psf/black/issues/3926) Long string in return annotation does not get split if there's parameters | bug | yes | yes | differs: with our fix, 1 of the maintainers' tests fail: tests.test_format::test_simple_format[preview_return_annotation_brackets_string] | yes | $1.3757 |
| bt-black-5328 | [5328](https://github.com/psf/black/issues/5328) Formatting a dictionary with a long string and type ignore fails on --unstable | bug | yes | yes | matches maintainers: with our fix, 1 maintainers' test(s) that failed at the base pass | yes | $0.8969 |
| bt-black-3741 | [3741](https://github.com/psf/black/issues/3741) Black moves same-block trailing comment inside expression wrapped with parentheses | bug | yes | yes | differs: with our fix, 1 of the maintainers' tests fail: tests.test_format::test_simple_format[trailing_comment_after_optional_parens] | yes | $1.1309 |
| bt-black-2516 | [2516](https://github.com/psf/black/issues/2516) Running in Jupyter Notebook raises 'OutStream' object has no attribute 'buffer' | out_of_scope | no | no | no fix: our checks accepted no fix | n/a | $0.1034 |
| bt-black-5214 | [5214](https://github.com/psf/black/issues/5214) Leaf.bracket_depth not initialized | needs_info | no | no | invalid oracle: the maintainers' tests do not fail at the base | n/a | $0.1279 |
| bt-black-4430 | [4430](https://github.com/psf/black/issues/4430) `--line-ranges` formats lines outside of range | bug | yes | yes | differs: with our fix, 2 of the maintainers' tests fail: tests.test_black.BlackTestCase::test_line_ranges_preserves_unselected_prefix_trailing_whitespace, tests.test_format::test_simple_format[line_ranges_preserve_outside_prefix] | yes | $2.1714 |
| bt-black-5378 | [5378](https://github.com/psf/black/issues/5378) Notebook assignment magics fail to parse when preceded by non-ASCII characters | bug | yes | yes | cannot score: the maintainers' tests could not run at the base: pytest exited 5 | yes | $0.7844 |
| bt-black-5307 | [5307](https://github.com/psf/black/issues/5307) Crash on `async def`/`with` and a semicolon on the same line | bug | yes | yes | matches maintainers: with our fix, 1 maintainers' test(s) that failed at the base pass | yes | $1.3427 |
| bt-black-5285 | [5285](https://github.com/psf/black/issues/5285) Empty new line added after docstring when using `--line-ranges` | bug | yes | yes | matches maintainers: with our fix, 1 maintainers' test(s) that failed at the base pass | yes | $0.8243 |
| bt-black-4036 | [4036](https://github.com/psf/black/issues/4036) hug_parens_with_braces_and_square_brackets: "Black produced code that is not equivalent to the source" error in preview mode on function call with two `type:ignore` comments | bug | yes | yes | matches maintainers: with our fix, 1 maintainers' test(s) that failed at the base pass | yes | $0.9257 |

## Bugs that share a fix

One maintainers' fix closed each group of bugs below, so they have the same hidden tests and are not independent evidence. Counted over distinct fixes, a fix is a match only when every one of its bugs that the scorer could grade matches.

- bt-black-3713 shares its fix with bt-black-4026 (upstream PR 5455)
- bt-black-4026 shares its fix with bt-black-3713 (upstream PR 5455)

## How to read this

- Each bug is a real upstream bug that the maintainers already fixed with a merged pull request that added or changed tests. The crew worked on the code as it was just before that fix (the merge commit's first parent), in a copy with no git history, so the fix was not there to find.
- The maintainers' tests from their fix are the hidden answer key. The agents never see them; the scorer runs them only after the crew is done with a bug.
- **matches maintainers**: their tests fail without a fix and pass with ours. **differs**: at least one of their tests still fails with our fix. **cannot score**: their tests could not run against our fix (for example, they call a function only their fix added); never counted as a pass or a fail. **invalid oracle**: their tests do not fail at the base, so they cannot judge a fix. **no fix**: our checks accepted no fix.
- "Our test agrees with the real fix" runs our frozen reproduction test on the maintainers' real change: `yes` means our test fails on the bug and passes on their fix, which is good evidence the test is about the right thing.
- Every rate shows its raw counts. Small numbers swing a lot.
- **The model may have seen some of these upstream fixes in training.** The miner prefers recently closed bugs to reduce that, but it cannot rule it out, so a match is weaker evidence than the same result on a live bug.
