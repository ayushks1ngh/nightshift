# Task 03c: fix the SonarQube findings on PR #3, and per-night branch names

You are on branch `feat/reproduce` of Hindsight. Read `AGENTS.md`.

## 1. SonarQube quality gate failed on pull request #3

The gate is `ERROR` because the new-code reliability rating is 4 (D). SonarQube reported these 4 issues:

| Severity | File | Line | Finding |
|---|---|---|---|
| MAJOR | `src/roles/dispatcher.ts` | 37 | Simplify this regular expression to reduce its runtime, as it has super-linear performance due to backtracking. |
| CRITICAL | `src/target/git.ts` | 115 | Provide a compare function that depends on "String.localeCompare", to reliably sort elements alphabetically. |
| MAJOR | `src/target/junit.ts` | 35 | Simplify this regular expression to reduce its runtime, as it has super-linear performance due to backtracking. |
| MAJOR | `src/target/junit.ts` | 45 | Simplify this regular expression to reduce its runtime, as it has super-linear performance due to backtracking. |

Fix the code so that each finding is gone. Don't silence them.
- **The regexes:** use expressions without ambiguous nested or adjacent quantifiers, or replace a regex with plain string scanning where that is clearer. Inputs such as GitHub `Link` headers and JUnit XML come from outside, so backtracking matters.
- **The sort:** give it an explicit compare function, using `localeCompare` where the order is alphabetical, or a numeric compare where it is numeric.

Keep behaviour identical, and add tests for any edge case the rewrite touches. Never add `NOSONAR`, never mark an issue as accepted or false positive, and never change the SonarQube setup.

## 2. Branch and worktree names must include the night

A second night on the same day failed for every bug:

```
fatal: 'hindsight/black-5691' is already used by worktree at '.omega/worktrees/2026-12-20-ayushks1ngh-black/black-5691'
```

The bug branch must be unique per night: `hindsight/<night id>/<bug id>`. Update `ensureWorktree`, any code or tests that build the branch name, and `ARCHITECTURE.md` and `docs/prompts/04-locate-fix-publish-gate.md`, where they say `hindsight/<bug>`. A rerun of the **same** night must still reuse its own worktree and branch. Add a test in which two nights queue the same bug id and both get a worktree.

## Rules

- Commit on `feat/reproduce`. Do not push.
- Don't open `.env`. Don't change CI or Sonar files or coverage thresholds.

## Done when

`npm run lint && npm test` pass with coverage above 80%. Finish with the files changed and how each SonarQube finding was fixed.
