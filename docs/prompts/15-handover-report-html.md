# Task 15: the handover, a morning report people want to read

Read `src/report/report.ts`, `src/report/cli.ts`, `src/ledger/` and a real report in `runs/`. Work on branch `submission/final` and commit there. **Do not push or open a pull request.**

Write `morning-report.html` next to `morning-report.md`, every time the Markdown report is written, and from `npm run report`. It is one self-contained file: inline CSS, inline SVG, no JavaScript needed, no CDN, no web fonts. It must work offline and when printed.

**Every number, word and status comes from the ledger, through code. No model writes any of it.**

## Sections, in this order

1. **The night in one line.** For example: "8 h 02 m · 23 bugs read · 3 fixes waiting for you · 2 already fixed upstream · paused 3 h 45 m for the model quota · killed once, resumed cleanly".
2. **What went wrong, first and honestly.** Show:
   - stopped bugs, grouped by reason, each with its count and the bug ids;
   - outside errors by kind;
   - kills and resumes (from `night_events`);
   - quota pauses;
   - Skeptic regressions;
   - gate failures.

   If any of these is zero, say so in one plain line.
3. **Needs you: one proof card per PR.** Each card shows:
   - the title and the fork PR link;
   - an evidence checklist with ✓, ✗ or "not run":
     - the frozen test fails at base, for the reported reason;
     - it passes with the fix;
     - the full suite matches the baseline;
     - stable output is unchanged, or the fix is behind Preview;
     - the Skeptic's result;
     - the culprit commit, or "always broken";
     - also fixes upstream issue N;
     - CI;
     - the SonarQube gate, with its new-code coverage;
   - minutes taken and estimated cost.
4. **Already fixed upstream: candidates to close.** From the bug bank (task 13), if it is present.
5. **The night as a picture.** An inline SVG timeline: x is the time of night, one row per bug, a coloured segment per step. Mark quota pauses as shaded bands, a kill as a red line, and a resume as a green line, all with readable labels. Colours must pass WCAG AA contrast and be told apart by labels or patterns too, not by colour alone.
6. **How far to trust this.** The latest backtest scorecard's headline: our fix matches the maintainers' hidden tests in a of b, and our test passes on their fix in c of d. Link the scorecard. If there isn't one, say so.
7. **Cost.** Tirion runs, total estimated cost, and the cost per fixed bug.

## Requirements

- **Security.** Titles and every piece of report text come from untrusted bug reports. HTML-escape everything, and allow no raw HTML from data. Add a test with a hostile title such as `<script>alert(1)</script>` and `"onmouseover=`. Links go only to the fork or to files inside `runs/`.
- **Look.** Calm and readable: system font stack, a max width of about 860px, light and dark through `prefers-color-scheme`, print styles, and a tone a person would enjoy. Section headings may be friendly ("While you slept"), but the facts stay exact.
- **Tests.** Build a report from a fixture ledger. Check that the sections appear in order, the escaping, the empty-night case, and the timeline for a night with a kill and a pause.
- **Checks.** `npm run lint && npm test` must pass, with coverage above 80%.
- Don't open `.env`. Don't change CI, Sonar files or coverage thresholds.
