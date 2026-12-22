# Task 20: fix three things that real use of the handover showed

Work on branch `submission/final` and commit there. **Do not push or open a pull request.** Never open `/home/ayush/nightshift/.omega`: use fixture ledgers.

We built the handover (D58) for the real official night `2026-12-21-ayushks1ngh-black-3` from a copy of the ledger. Three things were wrong.

## 1. A deliberate stop is shown as a kill

At 00:31 IST, a person stopped the night on purpose with SIGINT, to apply a fix, then restarted it. The ledger had no clean end record, so the report says "killed once" and draws a red kill line.

**Change:** on SIGINT or SIGTERM, the night records a night event `stopped` with the signal name before it exits. The report and the timeline then show "stopped by SIGINT, resumed HH:MM", marked differently from a kill, which has no record. A real `kill -9` must still show as a kill. Keep `demo:plug` working.

**Tests:**
- SIGTERM to a real child night records `stopped`;
- SIGKILL doesn't;
- the report wording for both.

## 2. The timeline hides the backtest lane

That night the live lane finished in 3 minutes. Then the backtest lane worked for 6 hours on 12 past bugs, in backtest night `2026-12-21-backtest-ayushks1ngh-black-4`, which ran inside the live night. The picture shows only the live bugs, so the night looks empty.

**Change:**
- Add the backtest bugs that ran during the live night's window to the SVG timeline, in their own group headed "Backtest lane (past bugs, hidden scorer)". Use the same step colours, with ✓ for matching the maintainers' tests, ≠ for differs, and × for stopped.
- Add them to "The same picture as a table" too.
- Add one summary line to the night-in-one-line header, for example "12 past bugs scored".

Data must come from the ledger only.

## 3. Small layout bug

Table header cells wrap mid-word ("Coun / t"). Make header cells `white-space: nowrap`, and give count columns a sensible minimum width.

## Rules

- All text stays HTML-escaped.
- No scripts.
- Record the decision in `DECISIONS.md`.
- `npm run lint && npm test` must pass, with coverage above 80%.
