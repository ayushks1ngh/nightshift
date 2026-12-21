# Task 13: the bug bank, plus "already fixed upstream", found by bisect

Read `AGENTS.md`, `docs/ARCHITECTURE.md` and `docs/DECISIONS.md`, then `src/roles/verifier.ts`, `src/roles/locator.ts`, `src/roles/bisect-step.ts`, `src/roles/dispatcher.ts`, `src/target/git.ts`, `src/ledger/` and `src/report/report.ts`. Work on branch `submission/final` and commit there. **Do not push or open a pull request.**

## Why

Every test the Verifier freezes is proof, checked by code, that a reported bug exists. Today that proof is used once, then forgotten. Keep it, and rerun it every night. This turns the crew's past work into a regression suite made of real user reports. It also answers a question maintainers really have: **"Which open reports has someone already fixed?"** A frozen test that starts passing on upstream's default branch means the bug was fixed, and `git bisect` can name the commit that fixed it.

## What to build

1. **The bank.** When the Verifier accepts a reproduction, store it in a new append-only ledger table, `test_bank`. A bug already in the bank is refreshed, not duplicated. Store:
   - target, bug id and upstream issue number;
   - the test file's full text, its path, node id and sha256;
   - the short failure gist;
   - the base commit it failed on;
   - the night it came from.

   Add a one-time migration that fills the bank from existing ledger notes, wherever the test text can still be found. Where it can't, skip that bug and log it.
2. **Rerun the bank at the start of each live night.** This is code only, with no model calls. Do it before the Dispatcher queues new bugs:
   - Fetch upstream's default branch read-only, with the same controlled git environment as `fetchUpstreamTags`.
   - In a scratch worktree at upstream HEAD, write each banked test and run its node id, using the same Python environment, the same timeouts and the same preview rules as the Verifier.
   - Classify each result:
     - **still broken:** fails, with the same failure gist;
     - **fixed upstream:** passes;
     - **changed:** fails, but differently;
     - **can't tell:** a setup error, or a timeout.
3. **Find the fixing commit.** For each **fixed upstream** test, run `git bisect` between the banked base (fails) and upstream HEAD (passes), using `--term-old broken --term-new fixed`. Reuse the Locator's bisect script and its controlled environment. The first `fixed` commit is the fixing commit. Record its sha, its subject and its date. If bisect can't tell, say so honestly; never guess.
4. **Cross-fix check.** When the Fixer's checks pass for bug X, run every other **still broken** banked test against X's fixed tree. Each one that now passes counts as "also fixes upstream issue N". Write that in the PR body as plain text, never as a link or as `owner/repo#N`, and in the report. A banked test that passed before X's fix and fails with it is a regression: reject the fix, with a reason, as the Fixer's own checks do.
5. **Morning report.** Add a section "Already fixed upstream: candidates to close", with the issue number, the fixing commit's short sha and subject, and the date. Add a section "Bug bank", with counts of still broken, fixed upstream, changed and can't tell.
6. **Crash safety.** The bank rerun is resumable. Results are checkpointed per test, so a restart doesn't rerun finished tests in the same night. Bisect runs are per bug and idempotent.
7. **Limits.**
   - Cap the bank rerun at 25 minutes a night, oldest-checked first, and log what was skipped.
   - It must never block the work lane: if upstream can't be fetched, log it and carry on.

## Rules

- Nothing is ever written upstream: no comments, no issues, no links that create cross-references (`assertNoUpstreamMention` for every PR text).
- Test results come only from running code, never from a model.
- Tests: the bank's storage and migration, the classification (using the existing fakes for exec), the inverted bisect, the cross-fix check (also fixes, and regression), the report sections, and a resume after a kill.
- Record the decision in `DECISIONS.md`.
- `npm run lint && npm test` must pass, and coverage must stay above 80%.
- Don't open `.env`. Don't change CI, Sonar files or coverage thresholds.
