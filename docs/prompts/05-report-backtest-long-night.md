# Task 05: morning report, backtest with a hidden scorer, a night that fills its window, and pre-flight

Read `AGENTS.md`, `docs/PRD.md` (section 1, the end state), `docs/ARCHITECTURE.md` (sections 4, 10) and `docs/DECISIONS.md`. Then read `src/` and `test/`: tasks 02–04 built the ledger, workflows, target layer, Tirion runner, every role and the gate lane. Keep their style.

## Work on a branch

Create `feat/report-backtest` from the latest `main`. Commit there. **Do not push and do not open a pull request.**

## 1. Morning report: `src/report/`

`buildMorningReport(ledger, nightId)` returns Markdown. Every number comes from the ledger (bugs, events, `tirion_runs`, gate results); no model writes any of it. The night runner writes it to `runs/<night-id>/morning-report.md` when the night ends, and `npm run report -- --night <id>` rebuilds it at any time.

Sections, in order:

1. **Verdict line:**
   `N bugs read · T triaged as bugs · R reproduced · L located · F fixed · G passed SonarQube, waiting for you`.
2. **Needs you,** each item one line with a link:
   - PRs at `ready_for_review`, with their fork PR URL;
   - `needs_info` bugs, with the exact question to ask the reporter;
   - located culprits, with the commit and its author, so someone can be told.
3. **Case files,** one subsection per bug that got past triage:
   - the report title and the upstream issue as a link;
   - the frozen test path and its failure output, trimmed to 15 lines;
   - the culprit, or "not a regression";
   - the fix summary and diffstat;
   - the gate history, round by round;
   - the final state.
4. **Stopped, with reasons,** a table of every other bug: id, title, stopped at which step, the reason in one line.
5. **Cost and time:**
   - per bug: Tirion runs, estimated cost and wall time;
   - totals;
   - cost per bug that reached `ready_for_review`.
6. **Night facts:** start and end, base commit, resumes after a crash (counted from the ledger's resume events), and Tirion sessions run.

Links to upstream issues are fine here: this file lives in our repo, and files do not create GitHub cross-references.

Test it with a fixture ledger that covers every state.

## 2. Backtest lane: `src/backtest/`

This measures accuracy against history. It opens no PRs and touches no gate.

### a. Miner
`mineBacktestBugs(config, { since, limit, fetch, token })`. Use upstream issues labelled with the target's bug labels, closed since `since` (default 12 months ago), that were closed by a merged pull request. Find the PR through the issue's timeline events. Keep only PRs whose diff adds or changes files under the target's test dir. For each, record:
- the issue (number, title, body);
- the fix PR's merge commit, and its first parent (the **base**);
- the maintainers' test files from that diff.

It is read-only, paginated, and has timeouts.

### b. No peeking
The agent must not be able to see the fix.
- **Separate workspace:** build each backtest bug's workspace with `git archive <base> | tar -x` into `.omega/backtest/<night>/<bug>/work`, then `git init`, add all files and make one commit. The workspace has **no history**, so `git log` cannot reveal the future fix, and Tirion's sandbox cannot read our clone.
- **Own environment:** `ensureEnv` gets a variant for a workspace path, one venv per base.

### c. Pipeline
Run triage → reproduce → verify → fix in that workspace, with the same roles and checks. Skip locate (there is no history to bisect), publish and gate.

### d. Hidden scorer: `src/backtest/scorer.ts`
After the fix step finishes, or after the bug stops, build a **second** workspace the same way at the base. Then:
1. Copy in the maintainers' test files from the fix commit.
2. Run those tests on the **base** code. They must fail; otherwise mark `invalid oracle`.
3. Apply our fix's diff and run them again: all pass → `matches maintainers`; any fail → `differs`; cannot run → `cannot score`.
4. Also record whether our own frozen test passes on the maintainers' real fix (apply the fix commit's `src/` diff), as `our test agrees with the real fix: yes/no`.

The scorer never runs before the agent is done with that bug, and its files never enter the agent's workspace.

### e. Scorecard
`runs/backtest-<date>/scorecard.md` and `scorecard.json`:
- per bug: triage kind, reproduced, fixed by our checks, the hidden-scorer verdict, cost;
- totals and rates, with the raw counts next to every percentage;
- a short "how to read this" note, which says plainly that the model may have seen some upstream fixes in training.

### f. CLI
`npm run night -- --target ayushks1ngh/black --backtest --limit 20`.

## 3. A night that fills its window

The official run must last at least 6 hours, unattended.
- Add `--until <HH:MM>` (local time, next occurrence) and `--hours <n>`.
- The night runner works the live queue first, then keeps the gate lane polling, and fills the remaining time with backtest bugs in batches of 3. It stops starting new work 20 minutes before the deadline, finishes or checkpoints what is running, writes the morning report and exits 0.
- A heartbeat log line every 10 minutes keeps the log continuous.
- Killed and restarted, it resumes with the same deadline, which is stored in the ledger.

## 4. Pre-flight: `npm run preflight -- --target ayushks1ngh/black`

Prints a checklist, ✓ or ✗ with the reason, and exits non-zero if any must-pass check fails. **Never print a token.**
- Node ≥ 22.18; `tirion` on `PATH`; `tirion doctor` exits 0.
- A one-line Tirion prompt answers within 60 seconds (the model login works).
- `GITHUB_TOKEN` is set and has push access to the fork: `GET /repos/<fork>` shows `permissions.push`.
- `SONAR_TOKEN` is valid (`api/authentication/validate`).
- The fork's `hindsight-ci` workflow is active, and upstream workflows are disabled.
- At least 10 GB free disk; no other night process running.
- **Warning only:** the machine may sleep. Print the commands to keep it awake: `systemd-inhibit` where available, and on WSL a note to set the Windows power plan.

## 5. Tests and docs

- Tests with fakes:
  - the miner;
  - the "no history" workspace (assert `git log` shows one commit);
  - every scorer verdict;
  - the report sections;
  - the deadline logic with an injected clock, including resume keeping the deadline;
  - pre-flight with fake checks.

  Coverage on `src/` above 80%; the pull-the-plug tests still pass.
- **Docs:**
  - tick the matching items in `docs/TASKS.md`;
  - add the decisions (the no-history workspace, the scorer's verdicts, deadline filling) to `DECISIONS.md`;
  - update `ARCHITECTURE.md` section 10;
  - update the README's "How to run" with `night`, `report`, `preflight` and `--backtest`.

## Rules

- Don't open `.env`. Never write to `psf/black`. Never merge any PR. Don't change CI, Sonar files or coverage thresholds.
- The maintainers' tests are never shown to Tirion and never decide a merge.

## Done when

`npm run lint && npm test` pass, with coverage above 80%. Everything is committed on `feat/report-backtest`. Finish with the files changed, commands and results, and anything that behaved differently from this prompt.
