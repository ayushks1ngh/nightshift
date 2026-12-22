# Task 12b: the backtest can't run the suite at older bases (found on the official night)

Work on branch `submission/final` and commit there. **Do not push or open a pull request.**

## What happened

On the night of 21 Dec, every one of the 30 backtest cases stopped within a second, with:

`the full suite could not run at the base 5b7714f76844: no test report (exit 3): ENOENT … junit.xml`

The cause, reproduced by hand:
- Each case's environment installs today's pytest (9.2.0).
- Black's older `tests/optional.py` reads `config.inicfg`, which pytest 9.2 deprecates with `PytestRemovedIn10Warning`.
- Black's settings turn warnings into errors, so pytest stops with exit 3, an INTERNALERROR, before running any test.
- With `-W ignore::pytest.PytestDeprecationWarning`, the same base runs fine: 627 passed, 3 skipped.

`PytestRemovedIn10Warning` is a subclass of `PytestDeprecationWarning`. D49 already gives the Locator this flag (`LOCATE_PYTEST_ARGS` in `src/roles/locator.ts`), but nothing else gets it.

## What to change

1. **Use the flag for every pytest run.** Put `-W ignore::pytest.PytestDeprecationWarning` into the generated `hs-test` script (`src/target/hs-test.ts`), so that every run gets it:
   - baselines;
   - the Verifier;
   - the Fixer's suite;
   - the backtest scorer;
   - the Locator.

   Then remove the duplicate from the Locator. The flag only ignores pytest's own deprecation warnings, so results at the current HEAD don't change. Show that with a test.
2. **An error running the tests is not a verdict.** A backtest case stopped because the suite could not run at its base (`cannot_run`, or a baseline error) must not count as settled. A later backtest night picks it up again. That includes the 30 cases from night `2026-12-21-backtest-ayushks1ngh-black-3`: the ledger is evidence, so don't change old rows. Change how settled cases are chosen.
   - Cap the retries: if a case has hit the same error on 2 earlier nights, leave it out, and log why.
   - Do the same for live bugs stopped by a baseline or setup error, if that path exists.
3. **Count it as an outside error.** A baseline error counts as an outside error of its own kind in the morning report, not as a stop of the bug's own.
4. **Tests:**
   - `hs-test` carries the flag;
   - a baseline at an old base works with the fake exec;
   - a case stopped by a run error is picked up again by the next backtest night;
   - the 2-night cap.
5. **Records.** Add a decision to `DECISIONS.md` (a follow-up to D49), and add a line to `docs/EVALUATION.md` §6: "found by a real run".

`npm run lint && npm test` must pass, with coverage above 80%. Don't open `.env`. Don't change CI, Sonar files or coverage thresholds.
