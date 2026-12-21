# Morning report: 2026-12-21-ayushks1ngh-black

**8 bugs read** · 1 triaged as bugs · 1 reproduced · 0 located · 1 fixed · **1 passed SonarQube, waiting for you**

## Needs you

- **Review PR** [#3](https://github.com/ayushks1ngh/black/pull/3): string_processing: makes it impossible to use a comment to ignore a static type violation ([upstream issue 3802](https://github.com/psf/black/issues/3802))

## Carried over from earlier nights

| Bug | Title | From night | Now | Reason |
|---|---|---|---|---|
| black-5691 | --line-ranges selects the wrong source line with --skip-source-first-line | 2026-12-20-ayushks1ngh-black-5 | ready_for_review ([PR #1](https://github.com/ayushks1ngh/black/pull/1)) | fork PR #1 waiting for a person at ready_for_review from night 2026-12-20-ayushks1ngh-black-5 |
| black-5656 | Odd behavior from `black` when handling long `lambda` functions | 2026-12-20-ayushks1ngh-black-5 | ready_for_review ([PR #2](https://github.com/ayushks1ngh/black/pull/2)) | fork PR #2 waiting for a person at ready_for_review from night 2026-12-20-ayushks1ngh-black-5 |
| black-4411 | global config not possible if project contains a `pyproject.toml` | 2026-12-20-ayushks1ngh-black-5 | stopped | triaged as not_bug in night 2026-12-20-ayushks1ngh-black-5 at 2026-12-21T01:43:10.959Z; the upstream issue has not changed since |
| black-4208 | Future of `string_processing` | 2026-12-20-ayushks1ngh-black-4 | stopped | triaged as out_of_scope in night 2026-12-20-ayushks1ngh-black-4 at 2026-12-20T15:44:48.193Z; the upstream issue has not changed since |
| black-4196 | Enable enable-unstable-feature = ['string_processing'] without preview flag | 2026-12-20-ayushks1ngh-black-4 | stopped | triaged as out_of_scope in night 2026-12-20-ayushks1ngh-black-4 at 2026-12-20T15:45:03.982Z; the upstream issue has not changed since |

## Case files

### black-3802: string_processing: makes it impossible to use a comment to ignore a static type violation

- Report: [upstream issue 3802](https://github.com/psf/black/issues/3802)
- Frozen test: `tests/hindsight/test_black_3802.py`, node `tests/hindsight/test_black_3802.py::test_pragma_comment_stays_on_string_line_in_preview`
- Failure output (last 15 of 28 lines):

```text
            preview=True, enabled_features={black.mode.Preview.string_processing}
        )
        result = black.format_str(SOURCE, mode=mode)
        comment_lines = [line for line in result.splitlines() if "# pyright:" in line]
        assert len(comment_lines) == 1, result
>       assert '"foo bar baz qux"' in comment_lines[0], result
E       AssertionError: class A:
E             def __str__(self):
E                 return (  # pyright: ignore[reportGeneralTypeIssues] -- This is some special Django magic that we can't easily tell Pyright about
E                     "foo bar baz qux"
E                 )
E         
E       assert '"foo bar baz qux"' in "        return (  # pyright: ignore[reportGeneralTypeIssues] -- This is some special Django magic that we can't easily tell Pyright about"

tests/hindsight/test_black_3802.py:21: AssertionError
```

- Culprit: not a regression: fails at 26.3.1
- Fix (round 1): The preview string-processing transformers leave a line unchanged when a comment on it is a pragma, but `contains_pragma_comment` only recognised `# type:`, `# noqa` and `# pylint:`. So a `# pyright: ignore[...]` comment was treated as an ordinary comment and moved onto the `return (` line when the string was wrapped in parentheses. The fix adds `# pyright:` to the recognised pragma prefixes, so the line is left alone and the comment stays next to the expression it suppresses. The function is only used by the `Preview.string_processing` transformers, so the stable style is unchanged.

```text
 src/black/comments.py | 4 ++--
 1 file changed, 2 insertions(+), 2 deletions(-)
```

- Gate history:
  - Round 1: pushed and waiting for the gate (2026-12-21T02:13:42.304Z)
  - Round 1: gate passed: quality gate OK for ea045453c0e3 (2026-12-21T02:16:09.708Z)
  - Round 1: ready for review (2026-12-21T02:16:11.110Z)
- Final state: **ready_for_review**

## Stopped, with reasons

| Bug | Title | Stopped at | Reason |
|---|---|---|---|
| black-4177 | Line too long: Long from import | triage | triage: not_bug: Black's line splitting in linegen cannot split a dotted module name in a `from ... import`, never introduces backslash continuations, and does not wrap docstring or comment text, so leaving these lines over the limit is designed behaviour. The report asks for a style or feature change and shows no crash, invalid output, instability or regression. |
| black-4156 | [ISSUE] Github Action Black failing after successful reformatting. | triage | triage: out_of_scope: This is about using Black in GitHub Actions (CI). The action in action.yml runs `--check --diff` by default, which only reports files that would be reformatted and exits 1 on purpose, so this is expected behaviour, not a formatting or parsing defect. |
| black-4001 | Avoid parentheszing non-fluent attribute chain exceeding the line-length | triage | triage: not_bug: The report is a style question and suggestion: should non-fluent attribute chains be left unwrapped like names and strings when they are too long either way? Black's current output is valid, keeps the AST, is stable and is intended. The `can_be_split` heuristic used by `_maybe_split_omitting_optional_parens` in linegen.py only skips the optional parentheses for bodies it can show cannot be split, so asking to treat attribute chains the same way is a style preference, not a defect. |
| black-3955 | (🎁) String processing: re-enable wrap concatenated strings in parens in all cases | triage | triage: out_of_scope: This asks to bring back a behaviour in the unstable `string_processing` preview feature (wrapping implicitly concatenated strings in parentheses) that was reverted on purpose, and proposes new rules for when it applies. That is a design request about what a preview style should become, not a concrete defect in what the feature does now. |
| black-3946 | Black puts "pyright: ignore" comments on the wrong line | triage | triage: not_bug: Black is splitting a line that is too long and moving the trailing comment after the closing bracket, as its normal comment handling does; the output is valid, keeps the AST and is stable. `# pyright:` is not one of the pragma prefixes Black treats specially (`contains_pragma_comment` in comments.py knows only `# type:`, `# noqa` and `# pylint:`), so this is a feature request for new style behaviour. |
| black-3694 | gitignore patterns with trailing slashes are incorrectly handled | triage | triage: out_of_scope: The report is about file discovery: whether .gitignore patterns with a trailing slash exclude directories (gen_python_files / _path_is_ignored in src/black/files.py). That is a file-system matter, not a formatting or parsing defect that format_str can show. The code at this commit also already adds a trailing '/' to directory paths before matching. |
| black-3666 | blackd hangs | triage | triage: out_of_scope: The report is about the blackd HTTP server hanging under concurrent requests on Windows 10 / Python 3.11, which depends on the OS and server concurrency (blackd's executor/event loop), not on formatting or parsing. It gives no input code, and a black.format_str unit test cannot show it. |

## Cost and time

Wall time runs from the bug's first step to its last record in the ledger, waits for the gate included.

Costs are Tirion's own local estimates of each run's model use, not a bill: the model use is covered by the subscription.

| Bug | Tirion runs | Estimated cost | Wall time |
|---|---|---|---|
| black-4177 | 1 | $0.1077 | 20s |
| black-4156 | 1 | $0.1066 | 17s |
| black-4001 | 1 | $0.2357 | 39s |
| black-3955 | 1 | $0.1183 | 20s |
| black-3946 | 1 | $0.1418 | 28s |
| black-3802 | 3 | $0.7113 | 5m 43s |
| black-3694 | 1 | $0.1265 | 24s |
| black-3666 | 1 | $0.1236 | 22s |
| **Total** | **10** | **$1.6716** | **8m 34s** |

Cost per bug that reached ready_for_review: $1.6716 ($1.6716 over 1).

## Night facts

- Target: ayushks1ngh/black
- Start: 2026-12-21T02:08:23.238Z
- End: 2026-12-21T02:16:11.116Z
- Base commit: `27ded0d7558a028361aa00c0417f0f6520816dd5`
- Resumes after a crash: 1 (of 1 resumes in all)
- Tirion sessions run: 9 (10 launches)
- Model quota pauses: 0 (0 min paused)
- Outside errors: none
- Status: finished

Every number in this report is counted from the night ledger (`.omega/night.sqlite`) by code. No model wrote any of it.
