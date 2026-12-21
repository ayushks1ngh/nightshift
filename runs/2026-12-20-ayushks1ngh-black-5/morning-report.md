# Morning report: 2026-12-20-ayushks1ngh-black-5

**3 bugs read** · 2 triaged as bugs · 2 reproduced · 0 located · 2 fixed · **2 passed SonarQube, waiting for you**

## Needs you

- **Review PR** [#1](https://github.com/ayushks1ngh/black/pull/1): --line-ranges selects the wrong source line with --skip-source-first-line ([upstream issue 5691](https://github.com/psf/black/issues/5691))
- **Review PR** [#2](https://github.com/ayushks1ngh/black/pull/2): Odd behavior from `black` when handling long `lambda` functions ([upstream issue 5656](https://github.com/psf/black/issues/5656))

## Carried over from earlier nights

Nothing carried over.

## Case files

### black-5691: --line-ranges selects the wrong source line with --skip-source-first-line

- Report: [upstream issue 5691](https://github.com/psf/black/issues/5691)
- Frozen test: `tests/hindsight/test_black_5691.py`, node `tests/hindsight/test_black_5691.py::test_line_ranges_refer_to_original_source_with_skip_source_first_line`
- Failure output (last 15 of 45 lines):

```text
        assert result.exit_code == 0, result.output
    
        # Line 2 of the original file is `x=1`; only it should be formatted.
>       assert src.read_text(encoding="utf-8") == "not a Python header\nx = 1\ny=2\n"
E       AssertionError: assert 'not a Python...nx=1\ny = 2\n' == 'not a Python...nx = 1\ny=2\n'
E         
E           not a Python header
E         - x = 1
E         ?  - -
E         + x=1
E         - y=2
E         + y = 2
E         ?  + +

tests/hindsight/test_black_5691.py:32: AssertionError
```

- Culprit: not a regression: no release tag to compare with
- Fix (round 1): With --skip-source-first-line, format_file_in_place() and format_stdin_to_stdout() removed the header line before formatting but passed the --line-ranges numbers unchanged, so they were read against the shortened input and every range landed one line too late. A new helper, lines_without_first_line() in src/black/ranges.py, moves each range up one line, and both functions call it when they remove the header. A range that covers only the header becomes (0, 0), which sanitized_lines() already drops, so selecting only the header leaves the input unchanged.

```text
 src/black/__init__.py |  7 ++++++-
 src/black/ranges.py   | 11 +++++++++++
 2 files changed, 17 insertions(+), 1 deletion(-)
```

- Gate history:
  - Round 1: pushed and waiting for the gate (2026-12-21T01:35:11.768Z)
  - Round 1: gate passed: quality gate OK for 4d59bb0536bf (2026-12-21T01:42:42.166Z)
  - Round 1: ready for review (2026-12-21T01:42:44.633Z)
- Final state: **ready_for_review**

### black-5656: Odd behavior from `black` when handling long `lambda` functions

- Report: [upstream issue 5656](https://github.com/psf/black/issues/5656)
- Frozen test: `tests/hindsight/test_black_5656.py`, node `tests/hindsight/test_black_5656.py::test_long_lambda_assignment_respects_line_length`
- Failure output (last 15 of 26 lines):

```text
        black.assert_equivalent(SOURCE, result)
        black.assert_stable(SOURCE, result, mode=mode)
    
        too_long = [line for line in result.splitlines() if len(line) > mode.line_length]
>       assert not too_long, (
            f"lines longer than {mode.line_length} characters in output:\n{result}"
        )
E       AssertionError: lines longer than 88 characters in output:
E         XpressDirect._addCols = lambda self, prob, objx, mstart, mrwind, dmatval, bdl, bdu, names, types: prob.addcols(
E             objx, mstart, mrwind, dmatval, bdl, bdu, names, types
E         )
E         
E       assert not ['XpressDirect._addCols = lambda self, prob, objx, mstart, mrwind, dmatval, bdl, bdu, names, types: prob.addcols(']

tests/hindsight/test_black_5656.py:25: AssertionError
```

- Culprit: not a regression: no release tag to compare with
- Fix (round 1): Black never splits a lambda's parameter list, and the lambda body had no brackets to split on. So when splitting the right-hand side, black always dropped the optional parentheses and split at the last call in the body, leaving `X = lambda <params>: prob.addcols(` far over the line length. In preview mode, the change wraps lambda bodies in invisible parentheses, skipping lambdas that `# fmt: skip`/`# fmt: off` hides. It also keeps the optional parentheses around a lambda or its body when dropping them would leave the unsplittable head over the line length. This is gated on the existing `avoid_parens_for_unbreakable_rhs_in_assignments` preview feature, because a new feature would need a docs change outside `src/`; the stable style is unchanged.

```text
 src/black/linegen.py | 35 +++++++++++++++++++++++++++++++++++
 1 file changed, 35 insertions(+)
```

- Gate history:
  - Round 1: pushed and waiting for the gate (2026-12-21T01:42:40.690Z)
  - Round 1: gate passed: quality gate OK for 474c7a4c0b94 (2026-12-21T01:45:22.440Z)
  - Round 1: ready for review (2026-12-21T01:45:24.199Z)
- Final state: **ready_for_review**

## Stopped, with reasons

| Bug | Title | Stopped at | Reason |
|---|---|---|---|
| black-4411 | global config not possible if project contains a `pyproject.toml` | triage | triage: not_bug: This is a feature request about config discovery, not a formatting defect: `find_pyproject_toml` in `src/black/files.py` deliberately uses the project's `pyproject.toml` whenever one exists and only falls back to the user-level config (`find_user_pyproject_toml`) when there is none. No formatting output is involved. |

## Cost and time

Wall time runs from the bug's first step to its last record in the ledger, waits for the gate included.

Costs are Tirion's own local estimates of each run's model use, not a bill: the model use is covered by the subscription.

| Bug | Tirion runs | Estimated cost | Wall time |
|---|---|---|---|
| black-5691 | 4 | $0.7407 | 3h 55m |
| black-5656 | 3 | $1.9904 | 10m 12s |
| black-4411 | 1 | $0.1232 | 26s |
| **Total** | **8** | **$2.8543** | **4h 06m** |

Cost per bug that reached ready_for_review: $1.4272 ($2.8543 over 2).

## Night facts

- Target: ayushks1ngh/black
- Start: 2026-12-20T21:47:13.563Z
- End: 2026-12-21T01:45:24.206Z
- Base commit: `27ded0d7558a028361aa00c0417f0f6520816dd5`
- Resumes after a crash: 0 (of 0 resumes in all)
- Tirion sessions run: 5 (8 launches)
- Model quota pauses: 1 (225 min paused)
- Outside errors: none
- Status: finished

Every number in this report is counted from the night ledger (`.omega/night.sqlite`) by code. No model wrote any of it.
