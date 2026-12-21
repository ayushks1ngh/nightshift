# Task 07d: let a stable-style regression be fixed in stable

You are on branch `feat/robust-night` of Hindsight. Read `AGENTS.md`, the black project rules in `src/target/config.ts` (D41), `src/tirion/prompts/`, `src/roles/verifier.ts` and `src/roles/fixer.ts`.

## What the backtest showed

Upstream issue 5802, "stable style change in 26.10.0: long string return annotations don't get wrapped in parentheses anymore", is a **stable-style regression**. A change meant for preview (upstream PR 5427) was not gated behind its preview check, so it changed stable output by accident. Black's maintainers fix such regressions in the stable style, restoring the earlier stable output. Our D41 rules treated it as an ordinary style change. They required preview, and our fixer check rejected the stable fix, so the bug was stopped.

## Do

1. **Project rules (black):** add the exception. A regression, meaning stable output that changed by accident in a recent release (the report names the release, or shows the earlier output), is fixed in the stable style by restoring the earlier stable output. The test asserts the earlier stable output without preview.
2. **Triage:** add a new `area` value, `regression`, for this case, alongside `style`, `crash`, `invalid_output` and `unstable`, or whatever the current set is. Update the triage schema, the prompt and the tests.
3. **Verifier and fixer checks:**
   - **For `regression`:** don't require preview in the test. The fix may change stable output only for the frozen test's input: the rest of the suite, preview tests excepted, must still match the baseline exactly, which is the same rule that D41 applies.
   - **For `style`:** keep the checks as they are.
4. **Tests,** covering each area through the verifier and fixer checks.
5. **A decision in `DECISIONS.md`.**

Commit on `feat/robust-night`. Do not push. Don't open `.env`. Don't change CI, Sonar files or coverage thresholds. `npm run lint && npm test` must pass.
