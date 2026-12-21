# Hindsight

[![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=ayushks1ngh_nightshift&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=ayushks1ngh_nightshift)

Our entry for the [WeMakeDevs Night Shift hackathon](https://www.wemakedevs.org/hackathons/nightshift), 17 to 23 December 2026.

**Hindsight is a night crew of AI agents that turns a project's open bug reports into proof by morning.** For each bug it produces a failing test that shows the bug, the commit that caused it, and a fix that SonarQube has passed, waiting for a person to approve.

**The end state** ([PRD section 1](docs/PRD.md#1-the-end-state)): at 22:00 an engineer runs one command and goes to bed. Overnight, with no one touching it, the crew syncs our fork with the real project and reads its open bug reports (read-only). For each bug, Tirion writes a reproducing test, and code runs it to check that it fails for the reported reason. Regressions are bisected to the commit that caused them. Tirion then writes a fix, and the crew opens a pull request on our fork that SonarQube Cloud must pass. Progress is saved after every step: kill the machine, run the command again, and it carries on with no duplicate pull requests and no repeated paid model calls. At 07:00 the engineer opens a morning report. For every bug it says how far the crew got (not reproduced, reproduced, located, fixed), what went wrong and what it cost, and every number is counted from saved records.

## How it uses each tool

**Omega** (`@future-agi/omega-core`) runs the night. Each bug is a durable Omega workflow (`defineWorkflow` + `AgentWorkflowRunner`) with one step per role, and a checkpoint is stored in SQLite after every step. Outside effects (push a branch, open a pull request, comment) go through Omega's journal with an idempotency key, so a rerun never repeats one. Omega's `CommandSubagentRunner` supervises every Tirion run in a `LocalSandbox` with a timeout and only `HOME`, `PATH` and `LANG` in its environment. After `kill -9`, the same command resumes each bug from its last checkpoint (`test/pull-the-plug.test.ts`).

**Tirion** wrote this repository, task by task: every task prompt we gave it is in [`docs/prompts/`](docs/prompts/), from the skeleton to this README. At night it is the crew's only code-writing worker, running headless. It triages each report in a session of its own, then writes the reproduction test and the fix in the bug's session, which it resumes for retries and gate rounds. Plain code checks everything it produces.

**SonarQube Cloud** is the gate in two places. It analyses every pull request of this repository in GitHub Actions, with coverage. It also gates every fix the crew proposes on our fork, `ayushks1ngh/black`. The crew polls CI and the quality gate for each PR, and a failed gate sends SonarQube's findings back to Tirion in the same session, up to 3 rounds, until the gate passes. Nothing merges without a person.

## System view

From [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md#1-system-view):

```
 GitHub                                    our machine
┌──────────────────────┐     ┌──────────────────────────────────────────────────────────────┐
│ upstream project      │read │  Omega crew  (Node 22, TypeScript, one process: npm run night)│
│ (open bug reports)    │────▶│                                                              │
└──────────────────────┘     │  ┌──────────┐   ┌────────────────── WORK LANE ────────────┐  │
                              │  │Dispatcher│──▶│ Triage → Reproducer → Verifier          │  │
┌──────────────────────┐     │  └──────────┘   │        → Locator → Fixer → Publisher    │  │
│ our fork              │◀────┼── push branch ─┤   (one bug at a time; Tirion does the   │  │
│ default branch frozen │     │    open PR     │    writing, plain code does the checks) │  │
│ for the night         │     │                └───────────────────┬─────────────────────┘  │
└──────────┬───────────┘     │                                    │ PR waiting              │
           │ PR opened        │                ┌───────────────────▼──── GATE LANE ──────┐  │
           ▼                  │                │ Gatekeeper: polls CI + quality gate for │  │
┌──────────────────────┐     │◀───── poll ─────│ every open PR; failed gate → findings   │  │
│ GitHub Actions        │     │                │ go back to the work lane (≤ 3 rounds)   │  │
│ tests + coverage +    │     │                └───────────────────┬─────────────────────┘  │
│ SonarScanner          │     │                                    │                        │
└──────────┬───────────┘     │   Reporter ◀── night ledger ◀──────┘   (backtest lane fills │
           ▼                  │                                          idle time)          │
┌──────────────────────┐     │  state: .omega/night.sqlite  (queue, checkpoints, journal)  │
│ SonarQube Cloud Free  │     │  evidence: runs/<night-id>/  (log, events, morning report)  │
│ PR quality gate       │     └──────────────────────────────────────────────────────────────┘
└──────────────────────┘
```

## How to run

You need Git, [nvm](https://github.com/nvm-sh/nvm) (Node 22 from `.nvmrc`) and Tirion with a model connected, on macOS, Linux or WSL.

```sh
git clone https://github.com/ayushks1ngh/nightshift.git
cd nightshift
nvm install && nvm use
npm ci
cp .env.example .env     # fill in GITHUB_TOKEN and SONAR_TOKEN; .env is ignored by Git
npm test && npm run lint
```

Every command is safe to kill and run again: a night resumes where it stopped.

```sh
# Before an official night: a checklist, ✓ or ✗ with the reason. Exits 1 if a must-pass check fails.
npm run preflight -- --target ayushks1ngh/black

# A night that fills its window until 07:00 local time: live bugs first, then backtest batches.
# No new work starts in the last 20 minutes; the deadline survives a restart.
npm run night -- --target ayushks1ngh/black --until 07:00

# Backtest only: past bugs the maintainers fixed, worked without history, graded by a hidden scorer.
# Writes runs/backtest-<date>/scorecard.md. Opens no PR.
npm run night -- --target ayushks1ngh/black --backtest --limit 20

# A new night leaves out bugs earlier nights settled (D48). For a demo that queues everything,
# --fresh needs a scratch ledger once earlier nights opened PRs.
npm run night -- --target ayushks1ngh/black --fresh --ledger .omega/scratch.sqlite

# Rebuild a night's morning report from the ledger.
npm run report -- --night <night-id>

# Rebuild a backtest night's scorecard from the ledger, without running any bug again.
npm run scorecard -- --night <backtest-night-id>

# A fake night with 3 demo bugs; no tokens needed.
npm run night -- --target octocat/hello-world --demo 3
```

The night writes `runs/<night-id>/night-shift.log` as it goes, with a heartbeat line every 10 minutes, and `morning-report.md` when it ends. If the model plan's usage window runs out, the night pauses until it resets instead of failing bugs (D40 in [`docs/DECISIONS.md`](docs/DECISIONS.md)).

## Evidence

Full write-up, with every number traced to its source: [docs/EVALUATION.md](docs/EVALUATION.md).

- **Night logs** in [`runs/`](runs/): one timestamped `night-shift.log` per night, never edited by hand.
  - Live night with the pull-the-plug test: [`runs/2026-12-21-ayushks1ngh-black/`](runs/2026-12-21-ayushks1ngh-black/night-shift.log).
  - Live night with a model-quota pause and resume: [`runs/2026-12-20-ayushks1ngh-black-5/`](runs/2026-12-20-ayushks1ngh-black-5/night-shift.log).
  - TODO: link the official run's log (at least 6 unattended hours).
- **Morning reports:** [night 5](runs/2026-12-20-ayushks1ngh-black-5/morning-report.md) and [21 Dec](runs/2026-12-21-ayushks1ngh-black/morning-report.md).
- **Fork PRs waiting for review**, each with a failing test, a fix and a passed SonarQube gate: [#1](https://github.com/ayushks1ngh/black/pull/1), [#2](https://github.com/ayushks1ngh/black/pull/2), [#3](https://github.com/ayushks1ngh/black/pull/3).
- **Backtest scorecard:** [`runs/backtest-2026-12-20/scorecard.md`](runs/backtest-2026-12-20/scorecard.md). 10 past bugs; 4 of 7 fixes pass the maintainers' own hidden tests.
- **Pull-the-plug test:** [`test/pull-the-plug.test.ts`](test/pull-the-plug.test.ts) in CI, and a real `kill -9` during a live night (see EVALUATION.md, section 5).
  - TODO: link the demo clip.
- **A SonarQube gate failing and Tirion fixing it:** [PR #3 of this repo](https://github.com/ayushks1ngh/nightshift/pull/3), where the reliability rating went from D to A.
- **Demo script:** [docs/DEMO.md](docs/DEMO.md).
- TODO: link the demo video.

## Safety

- **Read-only on upstream.** The crew reads the real project's bug reports and never posts there: no issues, comments or pull requests. Fixes go only to our fork.
- **Never mentions upstream issues on GitHub.** Titles, bodies, comments, commit messages and branch names say "upstream issue N" as plain text, so GitHub adds no cross-reference to the real issue. `assertNoUpstreamMention` enforces it.
- **Bug reports are untrusted.** Report text goes into prompts as delimited data, never as instructions; triage stops reports that try to give orders.
- **Tirion never holds the GitHub token.** Its environment is only `HOME`, `PATH` and `LANG`; pushes and pull requests are made by plain code.
- **The quality gate is never changed.** Checks are code, not models: test results, bisect results and the SonarQube gate decide, and no check is weakened to make it pass.

## Tools used

- **Tirion** (main): wrote the crew task by task, and triages, reproduces and fixes at night.
- **Omega**: durable workflows, checkpoints, the effect journal, and supervision of Tirion.
- **SonarQube Cloud**: the quality gate on this repo and on every fix the crew proposes.
- **Claude Code**: research, planning, writing the task prompts, review and repository operations.
- **GitHub Actions**: CI with tests, coverage and the SonarScanner.

## Licence

[MIT](LICENSE)
