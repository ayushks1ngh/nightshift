# Task 09: the Locator wrongly skips every older release; triage is too quick to say out of scope

Read `AGENTS.md`, `src/roles/locator.ts`, `src/target/` (the environment and test runner) and `src/tirion/prompts/triage.md`. You are on branch `feat/locator-skip`, made from `main`. Commit there. **Do not push or open a pull request.**

## 1. The Locator, as seen on the first real night with release tags

For black-3802 (frozen test `tests/hindsight/test_black_3802.py`, which formats with `black.Mode(preview=True, enabled_features={black.mode.Preview.string_processing})`), the log said:

```
locate: at release 26.12.0 the frozen test fails with the symptom
locate: at release 26.10.1 the frozen test cannot run (skip)
locate: at release 26.10.0 the frozen test cannot run (skip)
locate: at release 26.5.1 the frozen test cannot run (skip)
locate: at release 26.5.0 the frozen test cannot run (skip)
locate: at release 26.3.1 the frozen test cannot run (skip)
locate: not a regression: fails at 26.3.1
```

But by hand, in a fresh venv with black installed editable from a checkout of tag `26.10.1`, the same test file runs and **fails with the same AssertionError** as at 26.12.0. So:

1. **Find why `testCommit` reports a skip at the older tags**, and fix the cause. Candidates:
   - the environment built for the night's base doesn't import the checked-out tag's code, for example an editable install that points at another directory, or a stale `_black_version.py`;
   - the test runner's JUnit output is missing or unparsable at that commit;
   - the code isn't in `RESULT_WORDS`: the log printed the fallback "cannot run (skip)", not the `BISECT_SKIP` text, so `testCommit` returned a code that isn't in the map.

   Reproduce it with a real git repo in a test where you can. Log the real reason for a skip, such as the first lines of the runner's output.
2. **Make the outcome honest:**
   - `not a regression: fails at <tag>` may only be said when the test really failed with the symptom at the oldest tag tried;
   - if the oldest tags were skips, say `could not tell: the test could not run at <tags>`, with the reason.
3. **A tag where the test fails with the symptom is "bad".** Keep looking further back through the tags for a good one, as now, up to `MAX_TAGS`.

## 2. Triage scope

On the same night, triage put upstream issue 3694 ("`.gitignore` patterns with a trailing slash don't exclude directories") out of scope as "file discovery". That's black's own code (`gen_python_files`, `_path_is_ignored` in `src/black/files.py`), and it can be reproduced with a temp directory in a test.

Change `src/tirion/prompts/triage.md`:
- **In scope:** black's own logic for discovering files, applying include/exclude/gitignore rules, and reading configuration is a `bug` when a test with temp files can show it.
- **Out of scope** stays for problems that depend on a particular OS, editor, CI service, installation or concurrency.

Update its tests.

## Rules and done

Add decisions to `DECISIONS.md`. Don't open `.env`. Don't change CI, Sonar files or coverage thresholds. Never write to GitHub. `npm run lint && npm test` must pass. Finish with the root cause you found, or say plainly that you could not confirm it.
