# Task 21: two backtest bugs found by a real run on the second target

Work on branch `submission/final` and commit there. **Do not push or open a pull request.** Never open `/home/ayush/nightshift/.omega`: use temporary ledgers and fixtures.

A real standalone backtest of `ayushks1ngh/packaging` ran with a scratch ledger:

```
npm run night -- --target ayushks1ngh/packaging --backtest --limit 7 --ledger .omega/packaging/night.sqlite
```

Its night id was `2026-12-22-scratch-night-backtest-ayushks1ngh-packaging`. It found two bugs.

## 1. The scorecard folder name is mangled for a scratch ledger

The scorecard was written to `runs/backtest-2026-12-221ngh-packaging/`.

**Cause:** `scorecardDir` in `src/backtest/scorecard.ts` takes the suffix as `night.id.slice(nightIdFor(...).length)`. With a scratch tag in the id, the prefix lengths don't line up, so it cuts the id in the middle.

**Fix:** derive the folder name properly.
- Without a tag, keep `runs/backtest-<date>[-N]` exactly as before, so existing folders stay valid.
- With a tag, use `runs/backtest-<date>-<tag>[-N]`, e.g. `runs/backtest-2026-12-22-scratch-night`.
- Check that nothing else uses the same slicing: run logs, worktree names, the report's link to the scorecard, the handover "How far to trust this" lookup.
- Add tests for: plain, `-2`, a tag, and a tag with `-2`.

## 2. A standalone backtest dies on the model quota

During the live night, the backtest lane waits out a quota pause. A standalone `--backtest` instead logs `error: the backtest failed: … hit the model quota (… resets at …)`, exits 1, and leaves the remaining cases unscored until a person reruns it.

**Fix:** a standalone backtest must pause like a live night.
- Record the pause in the ledger the same way as a live night, and log it.
- Wait until the reset time plus the same margin, then resume the same bug first.
- Honour `--hours` and `--until` when given. If the quota comes back after the stop time, stop cleanly, log a line saying so, and write the scorecard for the cases done so far.
- Without `--hours` or `--until`, wait however long the reset is.
- A kill during the pause, then a rerun, resumes the pause.
- The single-instance lock (D53) still holds.

Add a test that drives a standalone backtest through a fake quota error, a pause and a resume. Use injected clocks and sleeps, with no real waiting.

## Rules

- Record the decision in `DECISIONS.md` and tick `TASKS.md`.
- `npm run lint && npm test` must pass, with coverage above 80%.
- Don't weaken any existing test.
