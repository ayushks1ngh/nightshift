# Task 06b: lessons from the first real backtest, and the README badge

You are on branch `feat/quota-readme` of Hindsight. Read `AGENTS.md`, `src/backtest/miner.ts`, `src/tirion/prompts/` and `src/roles/fixer.ts`.

## What the first real backtest showed

Upstream issue 3086, "Black not line wrapping tuples with long strings", was mined with upstream PR 5889 as its fix. But that PR **only added a test case** (`tests/data/cases/preview_yield_tuple_long_string.py`). The behaviour had been fixed earlier, under black's `--preview` mode. So:
- the hidden scorer correctly said `invalid oracle`, because the maintainers' test already passes at the base;
- our crew reproduced the bug in black's **stable** style, and Tirion changed stable formatting to fix it. Black's stability policy forbids that: style changes go behind a preview feature first. A maintainer would reject such a PR.

## Do

1. **Miner:** keep a fix PR only if its diff changes files under the target's source dir (`src/` for black) **and** under its test dir. PRs that change only tests are not fixes. Add `sourceDir` to `TargetConfig` (`src` for black). Test it.
2. **Black's stability policy.** Add a target-specific "project rules" text to `TargetConfig`, shown to Tirion in the triage, reproduce and fix prompts. For black, summarise the policy in a few lines:
   - the stable style changes only in yearly releases;
   - a formatting change must be added behind a new or existing `Preview` feature (`src/black/mode.py`) and tested with a `# flags: --preview` case or `Mode(preview=True)`;
   - exceptions, allowed in stable: crashes, output that is not valid Python or changes the AST, and unstable formatting (a second pass changes the output).

   Triage should call a request to change stable style `not_bug` unless it is one of those exceptions. Reproduce must test under `--preview` when the bug is a style issue. The fix must not change stable output.
3. **A fixer check in code:** after a fix, if the bug's triage `area` is formatting style (not a crash, invalid output or instability), the whole suite **without** preview must have exactly the baseline's results. The frozen test may use preview. Record a clear reason on rejection. Test it.
4. **README:** add the SonarQube badge for project `ayushks1ngh_nightshift` (quality gate status, `https://sonarcloud.io/api/project_badges/measure?project=ayushks1ngh_nightshift&metric=alert_status`, linking to `https://sonarcloud.io/summary/new_code?id=ayushks1ngh_nightshift`), and remove the badge TODO.
5. Add a decision to `DECISIONS.md` about honouring the target project's own contribution rules.

## Rules

Commit on `feat/quota-readme`. Do not push. Don't open `.env`. Don't change CI, Sonar files or coverage thresholds. `npm run lint && npm test` must pass, with coverage above 80%.
