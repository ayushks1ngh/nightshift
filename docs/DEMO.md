# Demo video script (3 minutes or less)

One idea per shot. Record at 1080p, with the terminal font at 16pt or larger. Every number shown on screen comes from a real file; [EVALUATION.md](EVALUATION.md) lists the sources.

| Time | Show | Say (one line each) |
|---|---|---|
| 0:00–0:15 | Black's GitHub issues page: 31 open bugs | "Open-source projects have more bug reports than maintainers have evenings. Hindsight is a night crew that turns bug reports into proof by morning." |
| 0:15–0:35 | `docs/ARCHITECTURE.md` diagram | "Omega runs a durable workflow per bug. Tirion triages, writes a failing test and a fix. Code, not a model, decides whether the test fails and whether the suite still passes. SonarQube gates every fix. A person merges." |
| 0:35–1:05 | The morning report (`runs/<night>/morning-report.md`), then fork PR #1: the failing test, the fix, a green check | "This morning: 'black-5691: --line-ranges off by one'. A frozen test that failed before and passes now, the fix, and a passed quality gate, waiting for us." |
| 1:05–1:20 | SonarQube PR view for fork PR #1 (gate passed, 100% coverage on new code) | "Every fix goes through the SonarQube gate. If it fails, the findings go back to Tirion, up to three rounds." |
| 1:20–2:05 | **Pull the plug, live.** Terminal 1: `npm run night -- --target ayushks1ngh/black --limit 3` working on a bug. Terminal 2: `pkill -9 -f "src/night.ts"`. Terminal 1 dies. Run the same command again: the log says `resuming after triage, reproduce, verify…` and only that step reruns. Then `gh pr list -R ayushks1ngh/black`: one PR per bug, no duplicates. | "Let's kill it mid-step, no warning. ... Restart. It picks up exactly where it stopped: no repeated model call, no second push, no duplicate PR." |
| 2:05–2:30 | `runs/backtest-2026-12-20/scorecard.md` totals | "We also replay ten bugs black's maintainers already fixed, on code with no history. A hidden scorer runs their tests on our fixes: four of seven match, and our test passes on their real fix in six of eight." |
| 2:30–2:50 | The official night's log: start and end times, heartbeats, the quota pause and resume | "The official run: N hours unattended, with every step in the log. When the model quota ran out, it paused and resumed on its own." |
| 2:50–3:00 | README: badge, tools used, licence | "Built with Tirion, Omega and SonarQube Cloud. Open source under MIT." |

## Before recording

- **Pull-the-plug shot:** use a bug that is not already settled, or do the shot during the official night itself. A new night leaves out bugs that earlier nights settled (D48). Don't use `--fresh` on the default ledger.
- **Ready in tabs:** fork PR #1, its SonarQube PR page, the scorecard, and the official night's log.
- **No secrets on screen:** never show `.env`, and `printenv` only with care.
- **Fill in N** from the official night's log, the first and last timestamp. Never round up.
