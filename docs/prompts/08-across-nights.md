# Task 08: don't redo across nights what an earlier night already did

Read `AGENTS.md`, `docs/ARCHITECTURE.md` and `docs/DECISIONS.md`, then `src/night-runner.ts`, `src/night.ts`, `src/ledger/` and `src/github/api.ts`. You are on branch `feat/across-nights`, made from `main`. Commit there. **Do not push or open a pull request.**

## The problem

Every run of `npm run night` after a finished night starts a new night (`…-black-5`, `…-black-6`), and it queues the newest open upstream bugs again. Night 5 opened fork PRs #1 (upstream issue 5691) and #2 (upstream issue 5656), both `ready_for_review`. The next night would triage, reproduce and fix them again, and open duplicate PRs on new branches. The official run is one long night, but restarts, rehearsals and the demo all start fresh nights.

## Do

1. **Before queuing a bug, look at the earlier nights** in the ledger for the same target, using the newest outcome of that upstream issue:
   - **An open Hindsight PR waiting on a person** (`pr_open`, `gate_passed`, `ready_for_review`, `gate_failed`): don't queue the bug again. Its gate lane work carries over into the new night: the new night's gate lane also polls the earlier nights' PRs that are still waiting.
   - **`stopped` as `not_bug`, `out_of_scope` or `needs_info`:** skip it, unless the upstream issue's `updated_at` is later than that triage, which means new information.
   - **`stopped` for another reason** (a failed check, out of tries): skip it for 24 hours, then allow one new attempt.
   - **A PR that a person has merged or closed:** that's done; never queue it again. Read the fork PR's state with the existing GitHub client, a read-only call.
2. **Log one line per skipped bug,** with the reason. The morning report lists "Carried over from earlier nights" separately.
3. **Add `--fresh`:** ignore history and queue everything, for demos with a scratch ledger only. It refuses to run against the default ledger if earlier nights opened PRs, unless it's also given `--ledger <path>`.
4. **Tests:** each rule, the carry-over of gate polling, the `updated_at` exception, and the refusal of `--fresh`.
5. **A decision in `DECISIONS.md`.**

## Rules

- Don't open `.env`. Don't change CI, Sonar files or coverage thresholds. Never write to GitHub.

## Done when

`npm run lint && npm test` pass, with coverage above 80%. Finish with what changed.
