# Morning report: 2026-12-21-ayushks1ngh-black-2

**10 bugs read** · 2 triaged as bugs · 2 reproduced · 0 located · 1 fixed · **1 passed SonarQube, waiting for you**

## Needs you

- **Review PR** [#4](https://github.com/ayushks1ngh/black/pull/4): Line too long: Keyword argument ([upstream issue 2893](https://github.com/psf/black/issues/2893))
- **Ask the reporter** on [upstream issue 3627](https://github.com/psf/black/issues/3627): Could you paste the contents of repro.txt (or a smaller excerpt that still hangs) inline in the issue, give the exact black version and options you ran, and confirm whether it still hangs on the latest black release?

## Carried over from earlier nights

| Bug | Title | From night | Now | Reason |
|---|---|---|---|---|
| black-5691 | --line-ranges selects the wrong source line with --skip-source-first-line | 2026-12-20-ayushks1ngh-black-5 | ready_for_review ([PR #1](https://github.com/ayushks1ngh/black/pull/1)) | fork PR #1 waiting for a person at ready_for_review from night 2026-12-20-ayushks1ngh-black-5 |
| black-5656 | Odd behavior from `black` when handling long `lambda` functions | 2026-12-20-ayushks1ngh-black-5 | ready_for_review ([PR #2](https://github.com/ayushks1ngh/black/pull/2)) | fork PR #2 waiting for a person at ready_for_review from night 2026-12-20-ayushks1ngh-black-5 |
| black-4411 | global config not possible if project contains a `pyproject.toml` | 2026-12-20-ayushks1ngh-black-5 | stopped | triaged as not_bug in night 2026-12-20-ayushks1ngh-black-5 at 2026-12-21T01:43:10.959Z; the upstream issue has not changed since |
| black-4208 | Future of `string_processing` | 2026-12-20-ayushks1ngh-black-4 | stopped | triaged as out_of_scope in night 2026-12-20-ayushks1ngh-black-4 at 2026-12-20T15:44:48.193Z; the upstream issue has not changed since |
| black-4196 | Enable enable-unstable-feature = ['string_processing'] without preview flag | 2026-12-20-ayushks1ngh-black-4 | stopped | triaged as out_of_scope in night 2026-12-20-ayushks1ngh-black-4 at 2026-12-20T15:45:03.982Z; the upstream issue has not changed since |
| black-4177 | Line too long: Long from import | 2026-12-21-ayushks1ngh-black | stopped | triaged as not_bug in night 2026-12-21-ayushks1ngh-black at 2026-12-21T02:08:43.681Z; the upstream issue has not changed since |
| black-4156 | [ISSUE] Github Action Black failing after successful reformatting. | 2026-12-21-ayushks1ngh-black | stopped | triaged as out_of_scope in night 2026-12-21-ayushks1ngh-black at 2026-12-21T02:09:01.085Z; the upstream issue has not changed since |
| black-4001 | Avoid parentheszing non-fluent attribute chain exceeding the line-length | 2026-12-21-ayushks1ngh-black | stopped | triaged as not_bug in night 2026-12-21-ayushks1ngh-black at 2026-12-21T02:09:40.056Z; the upstream issue has not changed since |
| black-3955 | (🎁) String processing: re-enable wrap concatenated strings in parens in all cases | 2026-12-21-ayushks1ngh-black | stopped | triaged as out_of_scope in night 2026-12-21-ayushks1ngh-black at 2026-12-21T02:10:00.179Z; the upstream issue has not changed since |
| black-3946 | Black puts "pyright: ignore" comments on the wrong line | 2026-12-21-ayushks1ngh-black | stopped | triaged as not_bug in night 2026-12-21-ayushks1ngh-black at 2026-12-21T02:10:28.503Z; the upstream issue has not changed since |
| black-3802 | string_processing: makes it impossible to use a comment to ignore a static type violation | 2026-12-21-ayushks1ngh-black | ready_for_review ([PR #3](https://github.com/ayushks1ngh/black/pull/3)) | fork PR #3 waiting for a person at ready_for_review from night 2026-12-21-ayushks1ngh-black |
| black-3694 | gitignore patterns with trailing slashes are incorrectly handled | 2026-12-21-ayushks1ngh-black | stopped | triaged as out_of_scope in night 2026-12-21-ayushks1ngh-black at 2026-12-21T02:14:06.947Z; the upstream issue has not changed since |
| black-3666 | blackd hangs | 2026-12-21-ayushks1ngh-black | stopped | triaged as out_of_scope in night 2026-12-21-ayushks1ngh-black at 2026-12-21T02:14:29.484Z; the upstream issue has not changed since |

## Case files

### black-3581: Inference of target versions from `requires-python` config is incorrect.

- Report: [upstream issue 3581](https://github.com/psf/black/issues/3581)
- Frozen test: `tests/hindsight/test_black_3581.py`, node `tests/hindsight/test_black_3581.py::test_exclusive_greater_than_minor_version_includes_that_minor`
- Failure output (last 15 of 24 lines):

```text
            {"project": {"requires-python": ">3.7,<3.10"}}
        )
        equivalent = black.files.infer_target_version(
            {"project": {"requires-python": ">3.7.0,<3.10"}}
        )
    
        assert equivalent == expected
>       assert result == expected
E       assert [<TargetVersi...sion.PY39: 9>] == [<TargetVersi...sion.PY39: 9>]
E         
E         At index 0 diff: <TargetVersion.PY38: 8> != <TargetVersion.PY37: 7>
E         Right contains one more item: <TargetVersion.PY39: 9>
E         Use -v to get more diff

tests/hindsight/test_black_3581.py:23: AssertionError
```

- Culprit: not a regression: fails at 26.3.1
- Fix (round 1): `strip_specifier_set` in src/black/files.py rewrote a `>` specifier to `>=X.Y` only when the version had three or more parts, so `>3.7` left out 3.7 even though under PEP 440 3.7.1 satisfies it. The fix cuts `>X.Y` down to major.minor and turns it into `>=`, so `>3.7,<3.10` and `>3.7.0,<3.10` both give [PY37, PY38, PY39] and the frozen test passes. The existing `tests/test_black.py::BlackTestCase::test_infer_target_version` asserts the old result for the same call (`>3.7,<3.10` -> [PY38, PY39]), so no honest change under src/ can pass both. Its expected values for `>3.7,<3.10`, `>3.7,!=3.8,!=3.9` and `>3.10,<3.11` must be updated by someone allowed to edit tests, or the checker must treat that failure as expected.
- Gate history:
  - No PR was opened.
- Final state: **stopped**: fix: fix rejected after 3 tries: the full suite has 1 failure(s) it did not have before: tests.test_black.BlackTestCase::test_infer_target_version

### black-2893: Line too long: Keyword argument

- Report: [upstream issue 2893](https://github.com/psf/black/issues/2893)
- Frozen test: `tests/hindsight/test_black_2893.py`, node `tests/hindsight/test_black_2893.py::test_long_keyword_argument_value_respects_line_length`
- Failure output (last 15 of 16 lines):

```text
assert not ['    long_long_long_long_long_long_long_long_long_long_long_arg=long_long_long_long_long_class.long_long_long_long_attr']
def test_long_keyword_argument_value_respects_line_length() -> None:
        mode = black.Mode(preview=True)
        result = black.format_str(SOURCE, mode=mode)
    
        # Output must stay valid and stable.
        black.assert_equivalent(SOURCE, result)
        assert black.format_str(result, mode=mode) == result
    
        too_long = [line for line in result.splitlines() if len(line) > mode.line_length]
>       assert not too_long, f"lines longer than {mode.line_length}: {too_long!r}"
E       AssertionError: lines longer than 88: ['    long_long_long_long_long_long_long_long_long_long_long_arg=long_long_long_long_long_class.long_long_long_long_attr']
E       assert not ['    long_long_long_long_long_long_long_long_long_long_long_arg=long_long_long_long_long_class.long_long_long_long_attr']

tests/hindsight/test_black_2893.py:27: AssertionError
```

- Culprit: not a regression: fails at 26.3.1
- Fix (round 1): Black only adds invisible parentheses around values in places like assignments, never around a keyword argument's value. So for `name=value` the only split point was the call's own brackets, and a too-long `name=value` stayed as one line over the limit. With preview on (under the existing `wrap_long_dict_values_in_parens` feature), keyword argument values not already in brackets now get invisible parentheses, so black can split them as `name=(` / value / `)`, as it does for assignments. A guard keeps the old output when even `name=(` would not fit and the value cannot be split, so existing preview output such as `preview_cantfit_string` is unchanged, and stable (non-preview) output does not change at all.

```text
 src/black/linegen.py | 32 ++++++++++++++++++++++++++++++++
 1 file changed, 32 insertions(+)
```

- Gate history:
  - Round 1: pushed and waiting for the gate (2026-12-21T12:53:31.914Z)
  - Round 1: gate passed: quality gate OK for 190ab7424df3 (2026-12-21T12:56:59.900Z)
  - Round 1: ready for review (2026-12-21T12:57:01.708Z)
- Final state: **ready_for_review**

## Stopped, with reasons

| Bug | Title | Stopped at | Reason |
|---|---|---|---|
| black-3627 | Black hangs indefinitely trying to format a file with ridiculously long nested dicts | triage | triage: needs_info: The only reproduction is an attached file behind a link, so the report has no input to test. Similar generated nested-dict inputs format in seconds on the current source, and CHANGES.md lists many speed fixes since 23.1.0 for long and deeply nested collections (the line splitting in linegen), so whether black still hangs can't be shown without the real input. (ask: Could you paste the contents of repro.txt (or a smaller excerpt that still hangs) inline in the issue, give the exact black version and options you ran, and confirm whether it still hangs on the latest black release?) |
| black-3576 | Inferred project root and config file are not aligned | triage | triage: not_bug: Black finds the project root from the source paths (find_project_root in src/black/files.py, called from main), not from --config, and exclude patterns are documented as relative to that root; making the root follow the config file is a feature request. The specific case, where the package pyproject.toml files have no [tool.black] section, is already handled because find_project_root skips such files. |
| black-3571 | jupyter notebook files and pycharm filewatcher: Following files have changes that cannot be undone | triage | triage: out_of_scope: The failure is PyCharm's undo history breaking after its file watcher runs black on a .ipynb file, so it depends on the editor and its file-watcher setup. The report shows no defect in black's own notebook formatting (src/black/handle_ipynb_magics.py / format_ipynb_string) that a unit test could reproduce. |
| black-3552 | Tests do not reflect real-world CLI file-discovery behavior | triage | triage: not_bug: This is a request to improve the test suite: make tests/test_black.py's assert_collected_sources and the get_sources ctx.obj['root'] setup mimic real CLI use (relative paths and a root found by find_project_root). It shows no current defect in black's own file discovery; the concrete bug it mentions, #3384, is a separate report already handled in #3385. |
| black-3410 | string_processing: Ugly reformatting of string literal with .format() method | triage | triage: out_of_scope: The reporter prefers the old layout and asks that the stable style not adopt it (ref. #3407), which is a design discussion about what the string_processing preview feature (StringParenStripper/string splitting in src/black/linegen.py and trans.py) should become. On this checkout the input is unchanged in stable and preview mode; with string_processing on, the output is valid, keeps the AST and is stable, and the dangling `.format` line no longer appears. |
| black-3179 | Large (4.6MB) parser test code takes 4+ minutes to check. | triage | triage: not_bug: The report is only about slow runtime on a 4.6MB, 100,000-line generated file (black's blib2to3 parser and linegen). It shows no crash, wrong, invalid or unstable output, so it is a performance improvement request, not a formatting defect a unit test can show. |
| black-3040 | black does not exclude files in git submodules | triage | triage: not_bug: Black deliberately treats the nearest directory with .git (including a submodule's .git file) as the project root in find_project_root (src/black/files.py), and get_sources matches --force-exclude against paths relative to that root, so this is intended behavior; the report asks for a new --project-root option, which is a feature request. |
| black-2843 | pylint inline comments wrapped to wrong line | triage | triage: not_bug: The output is valid, keeps the AST and is stable. Black's line splitting in linegen keeps a trailing comment after the closing bracket on purpose, and moving pylint pragma comments to the first line would be a new style, not a defect; the reporter says it is not technically a bug. |

## Cost and time

Wall time runs from the bug's first step to its last record in the ledger, waits for the gate included.

Costs are Tirion's own local estimates of each run's model use, not a bill: the model use is covered by the subscription.

| Bug | Tirion runs | Estimated cost | Wall time |
|---|---|---|---|
| black-3627 | 1 | $0.3355 | 1m 42s |
| black-3581 | 5 | $1.2283 | 5m 44s |
| black-3576 | 1 | $0.1438 | 25s |
| black-3571 | 1 | $0.0995 | 17s |
| black-3552 | 1 | $0.1075 | 17s |
| black-3410 | 1 | $0.2064 | 45s |
| black-3179 | 1 | $0.1074 | 22s |
| black-3040 | 1 | $0.1561 | 27s |
| black-2893 | 3 | $1.3390 | 9m 30s |
| black-2843 | 1 | $0.1005 | 18s |
| **Total** | **16** | **$3.8239** | **19m 47s** |

Cost per bug that reached ready_for_review: $3.8239 ($3.8239 over 1).

## Night facts

- Target: ayushks1ngh/black
- Start: 2026-12-21T12:37:32.545Z
- End: 2026-12-21T13:02:00.034Z
- Deadline: 2026-12-21T13:22:00.000Z
- Base commit: `27ded0d7558a028361aa00c0417f0f6520816dd5`
- Resumes after a crash: 0 (of 0 resumes in all)
- Tirion sessions run: 12 (16 launches)
- Model quota pauses: 0 (0 min paused)
- Outside errors: none
- Status: finished

Every number in this report is counted from the night ledger (`.omega/night.sqlite`) by code. No model wrote any of it.
