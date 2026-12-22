# Demo script and pitches

Every number said or shown must come from a real file: `runs/`, a PR, or [EVALUATION.md](EVALUATION.md). Don't round numbers up. Don't stage anything.

## Pitches

### 30 seconds

> Open-source maintainers have more bug reports than evenings. Hindsight is a night crew for your bug tracker. Overnight, for each open bug, it writes a test that fails for the reported reason, bisects to the commit that caused it, writes a fix, and opens a pull request that has already passed CI and the SonarQube quality gate. In the morning you review a short list; nothing merges without you. We ran it on psf/black: 4 real fixes, every one green, rechecked independently.

### 1 minute

Add to the 30-second version:

> Omega runs one durable workflow per bug, so you can `kill -9` it at any moment and it resumes without repeating a step, a model call or a pull request. We did that live in the middle of a Tirion fix. Tirion is the only thing that writes code, and it built Hindsight itself from 22 written tasks. Code, not a model, decides whether a test fails, whether the suite passes and whether the gate is green. And we hold it to a hard standard: replayed on 10 bugs black's maintainers already fixed, our fix passes their hidden tests in 4 of 7, and our test agrees with their real fix in 6 of 8.

### 3-minute demo video (shot list)

| Time | Show | Say |
|---|---|---|
| 0:00–0:12 | psf/black's issues page, filtered to `T: bug` | "Black has dozens of open bug reports. Hindsight works through them overnight." |
| 0:12–0:40 | **Tirion building Hindsight.** `docs/prompts/` listing → open `12-single-instance-and-demo-plug.md` → a short cut of the terminal running `tirion --prompt … --result-file` → the PR it produced, with the SonarQube gate passed | "Every feature was a written task for Tirion: 22 of them. Tirion wrote the code, then SonarQube gated each PR. When it flagged a critical issue in PR 5, Tirion fixed it." |
| 0:40–1:00 | The architecture diagram (README Mermaid) | "Omega runs a durable workflow per bug: triage, reproduce, verify, bisect, fix, publish. Tirion writes the code; plain code checks everything; SonarQube gates; a person merges." |
| 1:00–1:35 | **The official night's morning report** (HTML if ready), then one fork PR: the failing test, the fix, CI green, the SonarQube gate comment | "This morning: [real bug from the official night]. A test that failed before and passes now, the fix, and a passed gate, waiting for review." |
| 1:35–2:20 | **Pull the plug.** `npm run demo:plug`, or live on a real night: the kill line, the restart, the verdict table (`steps not repeated ✓`, `one PR per bug ✓`) | "Kill -9 mid-step, no warning. Restart: it resumes where it stopped. No step repeated, no duplicate pull request. Judges can run this exact command, with no tokens." |
| 2:20–2:40 | `runs/backtest-2026-12-20/scorecard.md` | "Are the fixes right? We replayed 10 bugs the maintainers already fixed. A hidden scorer runs their tests on ours: 4 of 7 match, 3 of 6 if each fix counts once, and our test passes on their fix in 6 of 8. It works on a second codebase too: pypa/packaging." |
| 2:40–2:55 | The official night's log: first and last timestamp, a quota pause if one happened, the morning report path | "The official run: [N] hours unattended, every step in a readable log." |
| 2:55–3:00 | README header | "Hindsight. You sleep; it brings proof." |

### 5-minute talk

1. **Problem (0:30).** Bug backlogs grow faster than maintainers' time. The slow part isn't typing the fix; it's reproducing the bug, finding when it broke and proving the fix is safe.
2. **What Hindsight leaves you (0:45).** For each bug:
   - a frozen failing test;
   - the culprit commit;
   - a fix with CI and the gate green;
   - an honest line when it stopped, and why.
3. **Live demo (1:30).** Use the 3-minute sequence from 1:00 to 2:20.
4. **Trust (1:00).**
   - Checks are code, not models.
   - Bug text is untrusted data, and Tirion never sees a token.
   - Nothing is ever written upstream; the crew never merges.
   - Scored against the maintainers' own fixes.
5. **The sponsor tools together (0:45).** Omega holds the night's state, so it is safe to kill. Tirion is the only code writer, built the product, and fixed SonarQube findings in it. SonarQube decides what is eligible for review.
6. **Limits and what's next (0:30).**
   - No live culprit commit yet.
   - Small samples.
   - The model quota limits throughput.
   - Next: parallel bugs, a GitHub App.

## Before recording

- **Pull-the-plug shot.** Use `npm run demo:plug`, which needs no tokens and is repeatable. For a real-night kill, use a bug that isn't settled yet. Never run `--fresh` on the default ledger.
- **Tabs to have open:**
  - a fork PR from the official night;
  - its SonarQube PR page;
  - `scorecard.md`;
  - the official night's log;
  - the Tirion prompt file;
  - the nightshift PR #5 conversation, which shows the SonarQube critical finding and Tirion's fix.
- **No secrets on screen.** Never show `.env` or `printenv`.
- **Settings:** 1080p, terminal font 16 pt or larger, 3:00 or less in total.

## Backup plan

| If this fails | Do this |
|---|---|
| The official night ends early or stops | Show the 20–21 Dec nights in `runs/` (both real). State the real length; never claim 6 h unless the log shows it. Rerun the night on 22 Dec, in time to meet the 6-hour rule before the deadline. |
| The model quota runs out while recording | Every shot uses recorded evidence (`runs/`, PRs) or `demo:plug`, which uses no model. |
| GitHub or SonarQube is down | Use screenshots taken on 22 Dec of the PR and gate pages (kept in `docs/media/`, not faked; captured from the real pages). |
| `demo:plug` fails on the recording machine | Run the manual sequence from `docs/DEMO.md`: start the demo night, `pkill -9 -f src/night.ts`, start it again. |
| The video is over 3:00 | Cut the 0:12–0:40 Tirion segment to 20 s and the backtest shot to 10 s. |
