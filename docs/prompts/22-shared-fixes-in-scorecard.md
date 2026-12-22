# Task 22: don't count one upstream fix twice in the scorecard

Work on branch `submission/final` and commit there. **Do not push or open a pull request.** Never open `/home/ayush/nightshift/.omega`.

## The problem

The real packaging backtest (`runs/backtest-2026-12-22-scratch-night/scorecard.md`) scored two cases that share one maintainers' fix:
- bt-packaging-766 and bt-packaging-978, both at base e9385363dcbd;
- both fixed by upstream PR 1124, so both have the same hidden tests.

Both show "matches maintainers", and the totals count 2 matches. They are not independent evidence, and the scorecard must say so.

## Changes

1. **Miner:** when a later case's fixing PR is already used by a case in this backtest night, skip it and log `backtest: skipping upstream issue N: its fix, PR M, is already a case (issue K)`. Apply the same check when filling the lane during a live night.
2. **Scorecard (Markdown and JSON):** for ledgers that already hold such pairs:
   - mark the cases that share a fixing PR, e.g. "shares its fix with bt-packaging-766";
   - add one totals line counting distinct fixes, e.g. "Distinct maintainers' fixes: 6; matches over distinct fixes: 1 of 2".
   - Keep the existing per-case lines unchanged so old scorecards still read the same.
3. **Handover:** the "How far to trust this" line uses the distinct-fix count when it differs, and says so.
4. **Tests** for the miner skip, the scorecard on a ledger with a pair, and the handover line.

The PR number of each case's fix is already in the ledger or the backtest case record. If it isn't, add it in a backwards-compatible way.

## Rules

- Record the decision in `DECISIONS.md` and tick `TASKS.md`.
- `npm run lint && npm test` must pass.
- Never edit files under `runs/`. Rebuild the packaging scorecard into a temporary directory to check your work.
