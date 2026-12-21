# Task 07: a night that survives the network, and earlier preview checks

Read `AGENTS.md`, `docs/ARCHITECTURE.md` and `docs/DECISIONS.md`, then `src/`. Tasks 01–06 are merged.

Work on branch `feat/robust-night`, which already exists in this worktree, created from `main`. Commit there. **Do not push or open a pull request.**

## What real runs showed

1. **A network blip ended a whole run.** The first GitHub request of a backtest failed with `GitHub: reading closed issues of psf/black (page 1) failed: fetch failed`. GitHub answered normally seconds later, with 4,997 of 5,000 calls left. The night exited. An unattended 6+ hour night will meet blips like this.
2. **A style bug's test was rejected too late.** For upstream issue 5802, triage said `area: style`, but the reproduction test formatted without preview. The verifier accepted it and froze it. Only the fixer check (D41) rejected the fix, so a fix attempt was spent for nothing, and the bug stopped. On the maintainers' real fix, which went behind preview, our frozen test did not pass.
3. **Triage dropped a real preview-feature bug.** Upstream issue 3210 is a concrete wrong output from the `string_processing` preview feature, and the maintainers fixed it. Triage called it `out_of_scope`, because `src/tirion/prompts/triage.md` puts "a design discussion about `--preview` features or `string_processing`" out of scope.

## Do

1. **Retry transient errors**, in one small module, such as `src/net/retry.ts`:
   - **Cover every outside call:** GitHub REST (`src/github/api.ts`), the SonarQube API, and `git` fetch, push and clone.
   - **What counts as transient:** network errors (`fetch failed`, `ECONNRESET`, `ETIMEDOUT`, `EAI_AGAIN`, timeouts), HTTP 429, 500, 502, 503 and 504, and GitHub's secondary rate limit (a 403 with `retry-after` or `x-ratelimit-remaining: 0`).
   - **Backoff:** about 5 tries with exponential backoff and jitter (2 s, then 4–8 s, up to about 60 s). Honour `retry-after` and `x-ratelimit-reset`, waiting at most 15 minutes.
   - **Logging:** each retry logs one line.
   - **Never retry:** 4xx errors such as 401, 404 or 422. A `git push` that is rejected as non-fast-forward is not transient either.
   - **Idempotency:** retries must not break the effects journal; a retried effect is still one effect.
   - **Testing:** the clock and sleep are injected.
2. **No outside error ends the night:**
   - **A bug's step:** if it throws an unexpected error after the retries, that bug is stopped with the error as its reason (or left to resume on the next pass, if the error is transient), and the night goes on to the next bug.
   - **Mining:** if mining backtest cases fails, the night logs it and tries again on the next backtest batch; with `--backtest` alone, it exits with a clear error.
   - **Exit code:** the night exits non-zero only for config errors or a crash of its own code.
   - **Morning report:** an "Outside errors" line with counts.
3. **Check preview in the verifier:** when the target has `preview` rules and triage's `area` is `style`, a reproduction whose test does not match `preview.testText` is rejected. The rejection goes back to Tirion through the existing verifier retry, so Tirion can rewrite the test with preview on before anything is frozen. Keep the D41 fixer check as a second line. Test both.
4. **Triage prompt:**
   - **In scope:** a concrete defect in a preview or unstable feature (a crash, wrong output, or unstable output under `--preview`, `--unstable` or `string_processing`) is a `bug`.
   - **Still `out_of_scope`:** only design discussions or requests about what a preview style should become.
   - Update the prompt and its tests.
5. **Docs:** add a decision for each change, and tick a line in `docs/TASKS.md`.

## Rules

- Don't open `.env`. Don't change CI, Sonar files or coverage thresholds. Never write to GitHub.

## Done when

`npm run lint && npm test` pass, with coverage above 80%. Finish with what changed and the test results.
