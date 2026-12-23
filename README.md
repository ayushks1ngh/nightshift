# Hindsight

[![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=ayushks1ngh_nightshift&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=ayushks1ngh_nightshift)
[![Licence: MIT](https://img.shields.io/badge/licence-MIT-blue.svg)](LICENSE)

**Hindsight turns your open bug reports into review-ready pull requests while you sleep.**

Run one command before you leave. Overnight, a crew of AI agents works through the bug tracker. For each real bug it writes a test that fails for the reported reason, traces regressions to the commit that caused them, writes a fix, and opens a pull request that has already passed your CI and your SonarQube quality gate. In the morning you get a report and a short list of pull requests to review. Nothing merges without you.

> **Morning report**
>
> **8 bugs read** · 1 triaged as a bug · 1 reproduced · 1 fixed · **1 passed SonarQube, waiting for you**
>
> **Needs you:** review PR #3, "string_processing: makes it impossible to use a comment to ignore a static type violation"

<sub>From a real morning report on [psf/black](https://github.com/psf/black). Every number in a report is counted from saved records, not written by a model.</sub>

## Demo

- **Watch the demo (1 min 32 s):** [Hindsight: One Night, One Bug](https://www.youtube.com/watch?v=ns2i5u7pQI0)
- **See it survive a crash in 30 seconds:** `npm ci && npm run demo:plug` ([below](#try-the-pull-the-plug-test-yourself)). No tokens needed.
- **Real output:** the [fork's pull requests](https://github.com/ayushks1ngh/black/pulls) and the run logs and morning reports in [`runs/`](runs/).

## What you get for each bug

| | |
|---|---|
| **A verdict** | bug, not a bug, out of scope, or needs more information, with the reason in one paragraph. |
| **A frozen failing test** | a new test file that fails on today's code with the reported symptom. Code runs it to check; the test is then locked by its hash. |
| **The commit that caused it** | when an older release passes the test, `git bisect` names the commit where it broke. |
| **A fix that passed your gate** | a pull request with the test, the fix and the evidence. It has passed your full test suite with nothing newly failing and passed the SonarQube quality gate. If the gate fails, the findings go back to the agent, up to 3 rounds. |
| **Cost and time** | per bug, in the morning report. |

## Use cases

- **Clear a bug backlog.** Point it at a project with dozens of open bug reports. By morning, each report is either sorted out with a reason or has a pull request waiting for review.
- **Triage without the busywork.** Feature requests, editor-specific problems and reports with no reproduction are labelled with a reason, so people spend their time on real bugs.
- **Turn a vague report into a failing test.** Even when no fix is proposed, the frozen test is a precise, runnable statement of the bug that anyone can pick up.
- **Find out what broke it.** For regressions, it bisects between the last good release and today to name the culprit commit.
- **Respect the project's own rules.** Each project can give its contribution rules to the crew, and some are enforced in code. For black, for example, a style fix must go behind a preview feature, and code checks that stable output does not change.
- **Measure before you trust it.** Backtest mode replays bugs your maintainers already fixed, on code with no history, and scores the crew's fixes with the maintainers' own tests, which the agents never see. You get a scorecard for *your* project before you rely on it.

## How it works

### Architecture

```mermaid
flowchart LR
  subgraph GH[GitHub]
    UP[(Upstream project<br/>open bug reports)]
    FK[(Your fork)]
    CI[GitHub Actions<br/>tests + coverage + scan]
  end
  SQ[SonarQube Cloud<br/>quality gate]
  subgraph M[Your machine: npm run night]
    D[Dispatcher] --> W
    subgraph W[Omega workflow, one per bug]
      T[Triage] --> R[Reproducer] --> V[Verifier] --> L[Locator<br/>git bisect] --> F[Fixer] --> K[Skeptic] --> P[Publisher]
    end
    G[Gatekeeper lane]
    B[Backtest lane<br/>fills idle time]
    J[(Omega journal + ledger<br/>.omega/*.sqlite)]
    TI[[Tirion, headless<br/>sandboxed, no tokens]]
    REP[Morning report]
  end
  UP -- read only --> D
  R -. writes the test .-> TI
  F -. writes the fix .-> TI
  K -. tries to break the fix .-> TI
  G -. reworks a failed gate .-> TI
  P -- push + open PR, once --> FK
  FK --> CI --> SQ
  G -- polls --> CI
  G -- polls --> SQ
  W <--> J
  G <--> J
  J --> REP
```

### One bug's night

```mermaid
sequenceDiagram
  autonumber
  participant O as Omega workflow
  participant T as Tirion
  participant C as Code checks
  participant GH as Fork on GitHub
  participant S as SonarQube
  O->>T: Triage this report (as quoted data)
  T-->>O: bug / not a bug / out of scope (JSON)
  O->>T: Write a test that fails for the reported reason
  C->>C: Run it: fails on the default branch, for that reason? Freeze it
  C->>C: git bisect with the frozen test → culprit commit
  O->>T: Fix it (src/ only, stable style unchanged)
  C->>C: Frozen test passes, full suite = baseline, stable corpus unchanged
  O->>GH: Push branch + open PR (journalled, runs once)
  GH->>S: CI runs tests, coverage, scan
  O->>S: Poll the quality gate
  alt gate failed (up to 3 rounds)
    O->>T: Here are the findings, fix them
  else gate passed
    O->>GH: Comment "ready for review" (a person merges)
  end
```


- **One durable workflow per bug.** Triage, Reproduce, Verify, Locate, Fix, Publish. A checkpoint is saved after every step.
- **Safe to kill at any moment.** Pull the plug and run the same command again: it resumes each bug where it stopped, with no duplicate pull request and no repeated model call. Every outside action (push, open PR) goes through a journal with an idempotency key.
- **Checks are code, not models.** Whether a test fails, what it fails with, test counts, bisect results and the quality gate are all decided by running code. The agent writes; plain code judges.
- **A person merges.** The crew only opens pull requests, on your fork.
- **One night at a time.** Each ledger has a lock: a second `npm run night` on it exits with code 3, and a lock left by a killed night is taken over on restart.
- **Built to run unattended.** Outside calls retry with backoff. One bug's error never ends the night. If the model's usage limit is reached, the night pauses until it resets and then carries on. A deadline (`--until 07:00`) fills the night, and a heartbeat goes to the log every 10 minutes.

## Quick start

You need Git, [nvm](https://github.com/nvm-sh/nvm) (Node 22, from `.nvmrc`), Python with [uv](https://github.com/astral-sh/uv), and Tirion, Sonar's coding agent, with a model connected. It runs on macOS, Linux or WSL.

```sh
git clone https://github.com/ayushks1ngh/nightshift.git hindsight
cd hindsight
nvm install && nvm use
npm ci
cp .env.example .env     # GITHUB_TOKEN and SONAR_TOKEN; .env is ignored by Git
npm test

# Try it with no tokens: a simulated night with 3 bugs.
npm run night -- --target octocat/hello-world --demo 3
```

### Try the pull-the-plug test yourself

One command, with no tokens, no Tirion and no network:

```sh
npm ci && npm run demo:plug
```

It starts a simulated night of 3 bugs in a fresh folder under `.omega/demo-plug/`, checks that a second start on the same ledger is refused, kills the night's whole process group with `SIGKILL` while bug 2 is mid-step, starts the same night again, and judges the result from the ledger and the journal, not from the log. It exits 0 only when every check holds. A real run:

```text
demo:plug: a demo night with 3 bugs, state in .omega/demo-plug/2026-12-21T23-57-52-233Z
night started (pid 566543, in its own process group)
lock check: a second start was refused with exit 3 ✓
pulled the plug at 2026-12-21T23:58:02.841Z during demo-2 reproduce
started the same night again: took over a stale lock from pid 566543 (not running)
night finished (exit 0)

bug     finished before the kill                              ran once  PRs  state
demo-1  triage reproduce verify locate fix challenge publish  ✓         1 ✓  pr_open ✓
demo-2  triage                                                ✓         1 ✓  pr_open ✓
demo-3  (none)                                                ✓         1 ✓  pr_open ✓

PASS: nothing that finished before the kill ran again, one PR per bug, every bug at pr_open
```

A real night:

```sh
npm run preflight -- --target <your-fork>           # every check ✓ or ✗ with the reason
npm run night -- --target <your-fork> --until 07:00  # live bugs first, then backtest batches
npm run report -- --night <night-id>                 # rebuild a morning report (Markdown and HTML) from the ledger
```

| Command | What it does |
|---|---|
| `npm run night -- --target <fork> --limit 5` | One night on the 5 newest open bug reports. |
| `npm run night -- --target <fork> --until 07:00` | Work until 07:00. Starts no new work in the last 20 minutes; the deadline survives a restart. |
| `npm run night -- --target <fork> --no-skeptic` | Skip the Skeptic, the agent that tries to break each fix. The PRs and the report say it was skipped. |
| `npm run night -- --target <fork> --backtest --limit 20` | Score the crew on 20 past bugs your maintainers fixed. Opens no PR. Waits out the model quota; takes `--until` or `--hours` too. |
| `npm run watch` | A live view of the night in a second terminal: time left, current step, queue, PRs waiting, last log events, cost. Only reads; Ctrl-C ends it. `--once` prints one frame, `--ledger <path>` and `--night <id>` choose what to show. |
| `npm run scorecard -- --night <id>` | Rebuild a backtest scorecard from the ledger. |
| `npm run preflight -- --target <fork>` | Checks Node, Tirion, the model login, token access, the fork's CI, SonarQube, the backtest miner and disk space. |

A new night leaves out bugs that earlier nights already settled: open PRs are carried over, and reports already triaged are not looked at again unless they change.

## Use it on your project

Supported today: **Python projects on GitHub tested with pytest.** Adding a project is one entry in [`src/target/config.ts`](src/target/config.ts). Two examples are there:

- **[psf/black](https://github.com/psf/black)** (`--target ayushks1ngh/black`): live nights and backtests. Its entry turns on black's own checks: the preview and stable-style rules, black's cache isolation in `hs-test`, and the `import black` check in bisect.
- **[pypa/packaging](https://github.com/pypa/packaging)** (`--target ayushks1ngh/packaging`), the second example: **backtests only** for now (`live: false`). Its fork has no CI workflow and no SonarQube project yet, so `npm run night -- --target ayushks1ngh/packaging` exits 2 with `ayushks1ngh/packaging is set up for backtests only: add the fork's CI workflow and a SonarQube project first (see README)`; `--backtest` runs. To make it live, do steps 2 and 3 below for it and remove `live: false`.

Before a first backtest on a new target, check the miner without any model call: `npm run night -- --target <fork> --backtest --mine-only --fresh --ledger /tmp/mine.sqlite` lists the past bugs it finds and their base commits, then exits.

1. **Fork the project.** Bug reports are read from the original (read-only); fixes go only to your fork.
2. **Add the CI workflow to your fork:** pytest with coverage, then the SonarQube scan. Copy [`hindsight-ci.yml`](https://github.com/ayushks1ngh/black/blob/main/.github/workflows/hindsight-ci.yml) from our black fork and adapt the paths. Create a project in [SonarQube Cloud](https://sonarcloud.io) and keep its default quality gate.
3. **Create a fine-grained GitHub token** for the fork only: Contents read and write, Pull requests read and write, Actions read-only. Put it in `.env`. The agent never sees this token; only plain code uses it.
4. **Add a target entry** with:
   - the upstream repository and your fork;
   - the bug labels;
   - the Python version and install extras;
   - the source and test folders;
   - the SonarQube project key;
   - the project's contribution rules in plain words, and its own words in the prompts (what it is, what counts as a bug, how a test calls it);
   - optionally: `importName` (the package bisect checks loads each commit's own code), `cacheEnv` (variables `hs-test` points at a fresh cache per run), `preview` (only for a project with a preview style, like black), and `live: false` until steps 2 and 3 are done.
5. **Run `npm run preflight -- --target <your-fork>`,** then a backtest, before your first night. For a backtest-only target, pre-flight marks push access, SonarQube and the fork's workflows "not needed for backtests"; the backtest miner check must still pass.

## Track record

Measured on [psf/black](https://github.com/psf/black) (details and sources in [docs/EVALUATION.md](docs/EVALUATION.md)):

- **Live bugs:** 4 pull requests on the fork ([#1](https://github.com/ayushks1ngh/black/pull/1), [#2](https://github.com/ayushks1ngh/black/pull/2), [#3](https://github.com/ayushks1ngh/black/pull/3), [#4](https://github.com/ayushks1ngh/black/pull/4)). Each has a failing test and a fix, and each passed CI and the SonarQube gate.
- **Rechecked by hand,** outside the crew's code: every test fails before its fix and passes after it, the full suite still passes, and **0 bytes** of black's stable output changed across 247 real Python files.
- **Backtest:** on 10 bugs black's maintainers had already fixed, 7 were fixed, and **4 of those 7 pass the maintainers' own hidden tests** (3 of 6 if you count each maintainers' fix once, since two cases share one). In 6 of 8 cases, our test also passes on the maintainers' real fix. A second, larger run on **30 other past bugs** fixed 20; **9 of 18** distinct maintainers' fixes match their hidden tests, and **our test is right in 21 of 23 (91%)**.
- **Every open bug read:** psf/black has 30 open issues labelled as bugs, and after four nights every one has a decision: 4 fix pull requests, 2 questions back to the reporter, and 24 turned away with a stated reason (13 out of scope, 11 not a bug).
- **A second codebase:** on 7 past bugs of [pypa/packaging](https://github.com/pypa/packaging), with only a target entry added, 3 were fixed. 2 of those 3 pass the maintainers' tests (1 of 2 counting each fix once), and our test passes on the real fix in 3 of 3.
- **Left running overnight:** the official night started at 21:30 IST and ran out of work at 21:35, when pytest crashed on old commits. We fixed that and restarted it at 00:32. From then it ran **6 h 9 min, to 06:41, with no further restart**, including a 4 h 16 min model quota pause it resumed from on its own, and exited cleanly ([log](runs/2026-12-21-ayushks1ngh-black-3/night-shift.log)).
- **Pulled the plug** with `kill -9` during a live fix: the night resumed with no repeated model call and exactly one pull request.
- **About $0.10–$0.25 per report triaged** and **$0.70–$2 per bug fixed**, from the agent's own estimates.

Known limits: triage is strict and sometimes wrong, and a formatting fix can differ from the exact output a maintainer would choose. Read [EVALUATION.md](docs/EVALUATION.md) before relying on it.

## Safety

- **Read-only on the original project.** It reads bug reports and never posts there: no issues, comments or pull requests. Pull requests go to your fork.
- **No cross-references upstream.** Titles, bodies and commit messages say "upstream issue N" as plain text, so GitHub adds no back-link to the original issue (`assertNoUpstreamMention`).
- **Bug reports are untrusted input.** Report text goes to the agent as delimited data, never as instructions. Triage stops reports that try to give orders.
- **The agent holds no credentials.** Its environment is only `HOME`, `PATH` and `LANG`; pushes and pull requests are made by plain code.
- **Quality gates are never weakened.** No skipped tests, no lowered thresholds, no suppressed findings.

## Built with

- **Tirion**, Sonar's coding agent, is the coding agent. At night it triages, writes the reproduction tests and writes the fixes. It also built this codebase, task by task; every prompt is in [`docs/prompts/`](docs/prompts/).
- **[Omega](https://www.npmjs.com/package/@future-agi/omega-core)** (`@future-agi/omega-core`) provides the durable workflows, checkpoints, the effect journal, and the sandboxed supervision of each agent run. `@future-agi/omega-memory` keeps the lessons learned from rejected work for later nights.
- **[SonarQube Cloud](https://sonarcloud.io)** is the quality gate on every fix the crew proposes, and on this repository.
- **GitHub Actions** runs CI with tests and coverage. **Claude Code** was used for research, planning and review.

Design notes: [PRD](docs/PRD.md) · [Architecture](docs/ARCHITECTURE.md) · [Decisions](docs/DECISIONS.md) · [Evaluation](docs/EVALUATION.md) · [How each tool is used](docs/SPONSOR_TECHNOLOGY.md) · [Test report](docs/TEST_REPORT.md)

## Roadmap

- Several bugs at once within a night.
- A GitHub App with a scheduled nightly run.
- Draft "needs more info" replies for reports that can't be reproduced, for a person to post.

The full ranked list is in [docs/IMPROVEMENT_ROADMAP.md](docs/IMPROVEMENT_ROADMAP.md).

## Authors

Team Hexel Studio:

- Ayush Kr. Singh ([@ayushks1ngh](https://github.com/ayushks1ngh)): design and build; drove Tirion and ran the nights
- Khushwant Sanwalot: team member
- Harshil Makhija: team member

## Licence

[MIT](LICENSE)
