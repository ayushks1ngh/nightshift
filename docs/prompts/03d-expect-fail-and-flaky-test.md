# Task 03d: reproduction runs end "incomplete", and a flaky test

You are on branch `feat/reproduce` of Hindsight. Read `AGENTS.md`, `src/tirion/`, `src/target/` and `src/roles/`.

## 1. Tirion gives up on a test that fails on purpose

In the real night, triage worked. But the reproduce step for upstream issue 5691 ended like this:

```
tirion session hs-2026-12-20-ayushks1ngh-black-3-black-5691 exited 1 (incomplete):
warning: stopped early because the model did not produce a usable result after retrying.
Completion recovery stopped: the check still fails after one request, with no file changed since.
The check `./hs-test tests/hindsight/test_black_5691.py 2>&1 | tail -25` still fails
```

Tirion has a built-in completion check: when the last check command it ran still fails, it treats the task as unfinished. For the reproduce step, though, a failing test is the goal.

### Fix, in two parts

**a. `hs-expect-fail` wrapper.** Write a second executable, `hs-expect-fail`, into each worktree next to `hs-test`, and add it to the worktree's `.git/info/exclude`. It runs `./hs-test "$@"`, prints the output, and exits:
- `0` when pytest exited `1` (tests ran and at least one failed: the bug reproduces);
- `1` when pytest exited `0` (the test passes, so the bug was not reproduced);
- `2` otherwise (it could not run), with a one-line reason.

Update `src/tirion/prompts/reproduce.md` and the retry prompt: Tirion confirms the reproduction with `./hs-expect-fail <file>`, which must exit 0. It should still read the failure output, to check the failure is the reported symptom.

**b. Accept an answer from an `incomplete` run.** If Tirion exits non-zero with `exit_classification` `incomplete`, but `final_text` holds a fenced JSON answer that validates against the step's schema, the runner returns that answer. It is marked `incomplete: true`, and the event is logged. Any other non-zero exit still throws. This is safe because the Verifier decides, by running the test in code. Use it for `reproduce` and `fix`, not for `triage`.

Add tests for both: the wrapper's exit-code mapping (with a fake `hs-test`), and the runner accepting a valid answer from an incomplete run but rejecting an invalid one.

## 2. Flaky pull-the-plug test

`test/pull-the-plug.test.ts`, "keeps the first night's base commit when resumed with another", intermittently sees triage run twice. The test kills the child as soon as bug-1 reaches `triaged`. That can happen **before** the workflow checkpoint after triage is saved, and then re-running triage is the designed behaviour (the interrupted step runs again).

Fix the test, not the crew: kill only once the ledger holds a checkpoint showing triage completed for bug-1, or assert "at least once and at most twice" if waiting for the checkpoint is not possible.
- Keep the test's purpose: the base commit is kept.
- Do not delete or skip it, and do not loosen any other assertion.

Run the file 10 times in a row to show it is stable.

## Rules

- Commit on `feat/reproduce`. Do not push.
- Don't open `.env`. Don't change CI or Sonar files or coverage thresholds.

## Done when

`npm run lint && npm test` pass, with coverage above 80%, and the pull-the-plug file passes 10 runs in a row.
