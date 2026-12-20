# Task 05b: SonarQube finding on PR #5

You are on branch `feat/report-backtest` of Hindsight. Read `AGENTS.md`.

The SonarQube quality gate on pull request #5 is `ERROR`: the new-code reliability rating is 4 (D), because of one finding.

| Severity | File | Line | Finding |
|---|---|---|---|
| CRITICAL | `src/backtest/miner.ts` | 113 | Provide a compare function that depends on "String.localeCompare", to reliably sort elements alphabetically. |

This is the second time this rule has fired (task 03c fixed it in `src/target/git.ts`).

1. Fix it with an explicit compare function, keeping the behaviour identical, with a test if the order matters.
2. Search all of `src/` for any other `.sort()` or `.toSorted()` call without a compare function, and fix those the same way.
3. Add a lint rule so this can't come back unnoticed: for example `@typescript-eslint/require-array-sort-compare` in `eslint.config.js`. Adding a stricter lint rule is allowed; weakening one is not.

Never add `NOSONAR` and never mark the issue as accepted. Commit on `feat/report-backtest`. Do not push. `npm run lint && npm test` must pass.
