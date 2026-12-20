# Task 06c: one SonarQube finding on PR #6

You are on branch `feat/quota-readme` of Hindsight. Read `AGENTS.md` and `src/tirion/quota.ts`.

The quality gate on PR #6 passes, but SonarQube reports one open issue, and we fix findings rather than leave them:

| Severity | File | Line | Finding |
|---|---|---|---|
| MAJOR | `src/tirion/quota.ts` | 37 | Simplify this regular expression to reduce its runtime, as it has super-linear performance due to backtracking. |

Rewrite that parsing without ambiguous quantifiers, or with plain string scanning, keeping its behaviour identical. Add tests for the edge cases you touch. Never add `NOSONAR`. Commit on `feat/quota-readme`; do not push. `npm run lint && npm test` must pass.
