# Task 18: `npm run watch`, a live view of the night for a terminal

Work on branch `submission/final` and commit there. **Do not push or open a pull request.**

Add `npm run watch -- [--night <id>] [--ledger <path>]`. It is a read-only terminal view that opens the ledger read-only and redraws every second with ANSI codes. Use no new dependencies, unless one is tiny and well known.

The view shows:
- **A header:** the night id, the time elapsed and left until `--until`, and the state of the model quota (working, or paused until HH:MM).
- **Work lane:** the current bug, its step, and how long it has been in that step.
- **The queue:** counts for each state.
- **Gate lane:** PRs waiting for CI, the gate or the proof, each with its round.
- **Backtest lane:** if it is active.
- **The last 8 log events.**
- **A footer:** kills and resumes so far, and the cost so far.

**Behaviour:**
- It must not take the night lock or write to the ledger.
- It should handle a missing ledger and a night that has ended.
- It should work in an 80-column terminal, and exit cleanly on Ctrl-C.
- With `--once`, it prints one frame and exits, for tests and CI.

**Tests:** the frame renders from a fixture ledger, and `--once` works.

`npm run lint && npm test` must pass, with coverage above 80%.
