# Task 04b: the bisect test fails only in GitHub Actions

You are on branch `feat/full-loop` of Hindsight. Read `AGENTS.md`, `src/roles/locator.ts` and `test/locator.test.ts`.

## The problem

In CI (GitHub Actions, `ubuntu-latest`, Node 22), one test fails. Locally, with git 2.43, all 312 tests pass.

```
FAIL test/locator.test.ts > locate > finds a passing release, bisects to the culprit with skips, and cleans up
AssertionError: expected { located: false, …(3) } to match object { located: true, goodTag: '1.0', …(1) }
- "culprit": { "author": "Ann", "sha": "f22b5c66…", "subject": "three: the culprit" },
  "goodTag": "1.0",
- "located": true,
+ "located": false,
```

The good tag is found, so the failure is in the `git bisect run` stage, or in how its output is parsed.

## Do

1. **Find the real cause.** Look for anything that depends on the machine. Candidates:
   - the git version: `ubuntu-latest` ships a newer git, whose `git bisect run` output or exit codes may differ;
   - the default branch name, `init.defaultBranch`;
   - a missing global `user.name` or `user.email` in CI;
   - how the bisect script is made executable or invoked (`#!/bin/sh` vs bash, `/tmp` mounted `noexec`);
   - environment variables leaking in, such as `GIT_DIR` or `GIT_*` from the test runner;
   - parsing "is the first bad commit" from stdout vs reading `refs/bisect/bad`.

   If you can, install or download a newer git locally to reproduce. If not, reason from the code and git's documented behaviour.
2. **Make the locator robust** whatever the cause: read the culprit from `git rev-parse refs/bisect/bad` after `git bisect run` finishes, rather than parsing human-readable output. Run git with a controlled environment: `GIT_CONFIG_NOSYSTEM=1`, explicit `-c user.name/-c user.email` where it commits, and no inherited `GIT_*` variables. Invoke the bisect script explicitly through `sh <script>`, not by relying on the executable bit.
3. **Make the test explain itself.** When `located` is false, the result already carries a reason: assert on the whole result, so a CI failure shows the reason. Do not weaken the test: it must still require `located: true`, the good tag and the exact culprit.

## Rules

- Commit on `feat/full-loop`. Do not push.
- Don't open `.env`. Don't change CI or Sonar files or coverage thresholds.

## Done when

`npm run lint && npm test` pass, and `test/locator.test.ts` passes 5 runs in a row. Explain the root cause you found, or say plainly if you could not confirm it.
