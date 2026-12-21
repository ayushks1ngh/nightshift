# Task 10: count each Tirion run's own cost, not its session's running total

Read `AGENTS.md`, `src/tirion/result.ts`, `src/ledger/` and `src/report/`. You are on branch `fix/cost-per-run`, made from `main`. Commit there. **Do not push or open a pull request.**

## The bug

`parseTirionResult` reads `usage.session.estimated_usd_micros`. In Tirion's result JSON, that is the **running total of the whole session**. This run's own cost is `usage.turn.estimated_usd_micros`. Example from a real result file:

```json
"usage": { "turn": { "estimated_usd_micros": 2951929, "input_tokens": 3079381, ... },
           "session": { "estimated_usd_micros": ... } }
```

The crew resumes one Tirion session across reproduce, its verifier retries and the fix rounds. So every resumed run recorded the session total so far, and the ledger then **summed** those totals. Backtest bug bt-black-3925 logged five runs of one session: $0.85, $1.16, $1.65, $2.40 and $3.26. The scorecard showed $10.10, while the real total was about $3.26, plus $0.78 for its separate triage session.

## Do

1. **The run's own cost:** record `usage.turn.estimated_usd_micros`. If `turn` is missing, fall back to the session total minus the session total recorded by the previous run of the same session id. If there was no previous run, use the session total.
2. **Correct the rows already in existing ledgers:**
   - add a ledger migration that re-derives each `tirion_runs` row's cost, for rows from before this fix, as the difference from the previous row of the same session id in time order, never below 0;
   - mark the corrected rows, for example in a `cost_basis` column (`turn`, `session_diff`, `session_total`), so a migration that runs twice changes nothing;
   - the night logs are evidence and stay as they were.
3. **Morning report and backtest scorecard:** show cost from the corrected rows, and say in one line that costs are Tirion's local estimates, covered by the subscription.
4. **Regenerate the backtest scorecard** from the ledger:
   - add or reuse a command such as `npm run scorecard -- --night <id>`, so `runs/backtest-<date>/scorecard.*` can be rebuilt without running bugs again;
   - running it for `2026-12-20-backtest-ayushks1ngh-black` must rewrite only the scorecard files;
   - do the same for morning reports with `npm run report -- --night <id>`, if that isn't already supported.
5. **Tests:** turn, fallback and migration, using five real-shaped rows of one session, with an idempotent rerun. Add a decision to `DECISIONS.md`.

## Rules

- Don't open `.env`. Don't change CI, Sonar files or coverage thresholds. Never write to GitHub. Don't hand-edit anything under `runs/`; only regenerate it through the crew's own commands. `npm run lint && npm test` must pass.
