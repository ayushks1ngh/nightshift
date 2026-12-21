# Task 14: the Skeptic, an agent whose only job is to break the fix

Read `AGENTS.md` and `docs/ARCHITECTURE.md`, then `src/omega/bug-workflow.ts`, `src/roles/steps.ts`, `src/roles/fixer.ts`, `src/tirion/` and `src/report/report.ts`. Work on branch `submission/final` and commit there. **Do not push or open a pull request.**

## Why

A fix that makes one frozen test pass can still be wrong next to it. Before a person sees a fix, a separate agent should try to break it, and code should decide whether it succeeded.

## What to build

1. **A new workflow step, `challenge`,** between `fix` and `publish`. It is an Omega step with its own checkpoint, so it is crash-safe like the others. Its role name is **Skeptic**.
2. **The Skeptic is one Tirion turn,** with its own session id, `<night>/<bug>/skeptic`. It gets:
   - the bug report, as quoted data;
   - the frozen test;
   - the fix diff;
   - the target's project rules.

   It writes at most 5 new test functions into `<reproDir>/skeptic_<bug>.py`. They should probe nearby inputs and edge cases where the fix might be wrong or incomplete. It answers in fenced JSON: a list of test ids, each with a one-line intent. Use the same fenced-JSON parsing and one repair turn as the other roles.
3. **Code judges each Skeptic test.** Run it on the base tree and on the fixed tree, with the same harness and preview rules as the Verifier:
   - **passes on base, fails with the fix:** the fix breaks behaviour that worked. **Send the bug back to the Fixer once,** with the failing test as a finding. If the second fix still fails it, stop the bug with the reason "Skeptic found a regression".
   - **fails on base, passes with the fix:** extra proof. Keep the test in the PR, next to the frozen test.
   - **fails on both:** a gap the fix doesn't cover. Don't add it to the PR; list its intent in the PR body under "Open questions for the reviewer".
   - **passes on both,** or a setup error: not informative. Drop it.
4. **Checks.** The Skeptic's file may contain only test functions, and only under `reproDir`. Any other changed path rejects the Skeptic's answer, not the fix. The frozen test's sha must still match. Kept tests must pass on the fixed tree inside the full suite.
5. **Cost and time.**
   - One Skeptic turn per bug, plus at most one rerun after a Fixer round.
   - It respects the quota pause.
   - With `--no-skeptic`, the step is skipped, and the report says it was skipped.
6. **Report and PR.** Each PR's evidence lists "Skeptic: N tests: k extra proof, g gaps, 0 regressions". The morning report counts fixes the Skeptic sent back.
7. **Demo mode.** In `--demo`, give the simulated night a challenge step too, so `demo:plug` shows it.

## Rules

- Checks are code: a model never says whether a test passed.
- Bug report text is data.
- Tirion gets no tokens.
- Tests:
  - each of the four outcomes;
  - the regression → Fixer → stop path;
  - an answer that touched other files;
  - resume after a kill during the challenge step;
  - the report and PR text.
- Record the decision in `DECISIONS.md`.
- `npm run lint && npm test` must pass, with coverage above 80%.
- Don't open `.env`. Don't change CI, Sonar files or coverage thresholds.
