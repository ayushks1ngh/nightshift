# Tasks

Step-by-step checklist from now to submission. Tick items as they are done, and add who did them. Submission closes **Wed 23 Dec, 23:59 IST**; we aim to submit by **18:00 IST** that day.

Roles (assign names at the first team call):

- **A, Runtime:** Omega workflow, saved state, recovery, running the official nights.
- **B, Agent and gate:** Tirion calls and schemas, SonarQube CI and gate loop, GitHub side effects.
- **C, Target and story:** choosing the target, test environment, checks, backtest, morning report, demo video.

All crew code is written with Tirion. If you use another AI tool, add it to the README.

## Fri 19 Dec: set up and prove one bug end to end

### Accounts and tools (everyone)

- [ ] Install Tirion, connect a model, decline session trace uploads unless you want to share them.
- [ ] `nvm install` in this repo, then `npm i -g @future-agi/omega@latest` (1.5.0 or later).
- [ ] Star [future-agi/omega](https://github.com/future-agi/omega) (prize draw).
- [ ] Accept the GitHub invite to this repo.

### SonarQube (B)

- [ ] Sign in to SonarQube Cloud with GitHub, import the `ayushks1ngh` organisation on the Free plan, add this repo.
- [ ] Create a SonarQube user token; store it as a GitHub Actions secret and in local `.env` files only.
- [ ] Add the SonarScanner GitHub Action with coverage to this repo. Gate passes on `main`.
- [ ] Add the SonarQube MCP server to Tirion's user settings with read-only tools and one allow rule per tool. `tirion permissions check mcp --target mcp__sonarqube_ci__get_project_quality_gate_status` says `allow`.
- [ ] Open a probe PR of 20+ lines to see how the coverage condition behaves.

### Target (C)

- [ ] Shortlist 3–4 candidate projects: active, Python or TypeScript, tests under about 3 minutes, many open bug reports with steps to reproduce, fixes that come with tests.
- [ ] For each, try to reproduce 5 open bugs by hand or with Tirion. Record how many reproduce.
- [ ] Pick the target, fork it, import the fork into SonarQube, add our CI workflow with coverage. Record the choice in `DECISIONS.md`.
- [ ] On the fork: turn on GitHub Actions, turn off upstream's own workflows, note the default branch name.
- [ ] Build the host test environment and the `./hs-test` wrapper (pass, fail with message, cannot run).

### Crew skeleton (A and B, with Tirion)

- [x] Scaffold the TypeScript project: `npm run night`, `npm test`, lint, coverage. (Tirion)
- [x] Omega workflow with the bug states from `ARCHITECTURE.md`, checkpoints in SQLite. (Tirion)
- [ ] Tirion runner: session id per bug, output schema, `fail-on-ask`, `--in-process`, timeout, retry on exit 75, PID recorded.
- [ ] Verify: kill the crew while Tirion runs; does a Tirion process survive, and does `--resume-existing` work after cleanup?
- [ ] Verify: Tirion's sandbox can run `./hs-test` and has no GitHub token in its environment.
- [x] Reproducer + Verifier working on one real bug. (Tirion; the reviewer's real night on 20 Dec verified and froze a reproduction for upstream issue 5691)
- [x] Timestamped log to `runs/<night-id>/night-shift.log`. (Tirion)

### Pivot gate: 18:00 IST

- [ ] At least 15 open bugs on the target look reproducible, and one bug has gone through reproduce → verify. If not, switch target or switch to the accessibility crew (see `DECISIONS.md`).

### Night

- [ ] 2-hour rehearsal run. Check the log in the morning.

## Sat 20 Dec: the full loop, then official run 1

- [x] Locator: `git bisect run` with a good / bad / skip wrapper, culprit recorded. (Tirion)
- [x] Locator test fails only in GitHub Actions: culprit read from `refs/bisect/*`, git run in a controlled environment, script run through `sh` (D35). (Tirion)
- [x] Fixer: fix in the same Tirion session; full suite green; test count not lower; frozen test unchanged; protected paths untouched. (Tirion)
- [x] Publisher: push and open a PR into the fork's default branch (journaled, existing PR looked up first, no duplicates). (Tirion)
- [x] Gate lane: poll CI and the gate for all open PRs with a time limit; a failed gate sends findings back to the Fixer, up to 3 rounds. (Tirion)
- [ ] Prompt-injection test: a planted bug report that tries to give orders is stopped at Triage.
- [x] Morning report v1, numbers from saved records: `runs/<night-id>/morning-report.md`, `npm run report -- --night <id>`. (Tirion)
- [x] Scripted pull-the-plug test: kill during a step and during "open PR"; restart; no duplicate PR, no repeated finished step. (Tirion)
- [ ] 1-hour daytime dry run.
- [ ] **Pre-flight checklist** (below), then **official run 1** from about 21:30, aiming for 7–8 hours.

## Sun 21 Dec: audit, fix, backtest

- [ ] Read run 1's log and report. Fix what broke.
- [ ] Backtest mode: past bugs, hidden scorer, scorecard committed.
  - [x] Code: miner, history-free workspace, hidden scorer, scorecard, `--backtest`. (Tirion)
  - [ ] A real backtest run, with its scorecard committed.
  - [x] Lessons from the first real backtest: the miner skips test-only PRs; black's stability policy in the prompts and a stable-output fix check (D41). (Tirion)
- [x] A night that fills its window: `--until` / `--hours`, backtest batches, heartbeat, deadline kept across restarts. (Tirion)
- [x] `npm run preflight`: the checks below that code can make. (Tirion)
- [x] Pause the night when the model quota runs out, and resume the same step after the reset (D40). (Tirion)
- [x] A night that survives the network: retries for every outside call, no outside error ends the night, a preview check at verify time, triage keeps preview-feature defects (D42–D45). (Tirion)
- [x] Stable-style regressions: a `regression` triage area, fixed in the stable style by restoring the earlier output, with the rest of the stable suite unchanged (D46). (Tirion)
- [x] The Locator gets release tags: the clone fetches upstream's tags read-only and without credentials, never pushes them, and goes on without them if the fetch fails (D47). (Tirion)
- [x] Across nights: a new night leaves out bugs earlier nights settled (open, merged or closed PRs; triage verdicts until the issue changes; other stops for 24 hours), polls their waiting PRs, lists them as carried over, and `--fresh` for scratch ledgers (D48). (Tirion)
- [x] The Locator no longer skips every older release: old commits run under the night's newer pytest with its deprecation warnings ignored, skips log their reason, "not a regression" only when the oldest tag tried fails with the symptom, else "could not tell"; triage keeps black's own file discovery and configuration bugs in scope (D49, D50). (Tirion)
- [x] README rewritten for the judges; evidence links still to add after the official run. (Tirion)
- [x] Each Tirion run's own cost (`usage.turn`), not its resumed session's running total; existing ledgers corrected once; the report and scorecard say costs are local estimates; `npm run scorecard -- --night <id>` (D51). (Tirion)
- [x] The backtest miner finds fixing PRs through GraphQL, which the fork-only token can read, with the REST timeline as fallback; it warns when it finds none, and pre-flight checks it on a known fix (D52). (Tirion)
- [x] One night at a time: a lock per ledger, exit 3 for a second night, stale locks taken over; `npm run demo:plug` runs the pull-the-plug test in one command with a verdict from the ledger and journal (D53). (Tirion)
- [ ] Record the pull-the-plug clip for the demo.
- [ ] Polish the morning report; decide on Slack or Discord delivery.
- [ ] **Pre-flight checklist**, then **run 2**: a retry if run 1 fell short, otherwise a second night.
- [ ] At least one 6-hour-plus log committed under `runs/`.

## Mon 22 Dec: demo and docs

- [x] The backtest runs the suite at older bases: every pytest run ignores pytest's own deprecations; a run error is an outside error (`baseline`), not a verdict, and a later backtest night retries the case, until the same error on 2 nights (D54). (Tirion)
- [x] The bug bank: every accepted reproduction is kept in `test_bank` (filled once from older nights' notes), rerun by code at upstream's head at the start of each live night (resumable, 25 minutes at most, never blocks the work lane); a test that now passes gets its fixing commit from an inverted `git bisect`; each fix is checked against the other banked tests (also fixes, or a regression that rejects it); the morning report lists candidates to close and the bank's counts (D55). (Tirion)
- [x] The Skeptic: a `challenge` step between fix and publish, where a separate Tirion session writes at most 5 tests against the fix and code runs each without and with it; a regression goes back to the Fixer once, then stops the bug; extra proof is kept in the PR; gaps become open questions for the reviewer; `--no-skeptic` skips it (D56). (Tirion)
- [x] Second target, pypa/packaging, for backtests only: black-only checks run only when a target's config asks for them (`preview`, `importName`, `cacheEnv`, prompt wording); `live: false` refuses a live night with exit 2, and pre-flight skips the live-only checks; `--backtest --mine-only`, and `--fresh` and `--ledger` with `--backtest` (D57). (Tirion)
- [x] The handover: `morning-report.html` beside the Markdown report, one self-contained page with what went wrong, a proof card per PR (the bank's and the Skeptic's results included), bugs already fixed upstream, a timeline and the latest scorecard; the gate lane keeps new-code coverage in the ledger (D58). (Tirion)
- [x] Crew memory: rejections by code become expiring lessons per target and role with `@future-agi/omega-memory`, given to later prompts as data and listed in both reports; no report or model text can get into one (D59). (Tirion)
- [x] `npm run watch`: a read-only live view of the night for a terminal (time left, model quota, current step with the Skeptic's progress, queue, bug bank, gate and backtest lanes, last 8 log events, kills, cost), and `--once` for one frame (D60). (Tirion)
- [x] The handover after real use: SIGINT and SIGTERM are recorded as a stop on purpose, not a kill; the timeline, its table and the header show the past bugs the backtest lane worked on; table headers no longer wrap mid-word (D61). (Tirion)
- [x] Two backtest bugs from the first real packaging run: the scorecard folder of a scratch ledger is `runs/backtest-<date>-<tag>[-N]`, not a mangled id; a backtest run on its own pauses for the model quota as a live night does, resumes the same bug, and takes `--until` and `--hours` (D62). (Tirion)
- [x] One maintainers' fix counts once in a backtest: the miner and the lane skip a past bug whose fixing PR is already a case; the scorecard marks bugs that share a fix and counts matches over distinct fixes; the handover uses that count (D63). (Tirion)
- [x] The pre-flight's backtest miner check reads several known fixes per target, skips and names one whose PR was deleted upstream, and warns when none is left (D64). (Tirion)
- [x] With `GITHUB_TOKEN` set, run the pre-flight and `--backtest --mine-only` for `ayushks1ngh/packaging` (D57). Done 22 Dec: every check passed except "No other night", because the black night was running. The miner found 7 cases among 18 closed bugs (577, 831, 909, 504, 766, 978, 810). (a person)

- [ ] Demo video, 3 minutes or less: Tirion building the crew with SonarQube checks, a night at work, the pull-the-plug test, the morning report.
- [ ] README: what the crew does, how to run it, results, every AI tool used.
- [ ] SonarQube badge in the README; gate passing on `main`.
- [ ] Export a few Tirion sessions as evidence of how the project was built.
- [ ] **Feature freeze at 18:00.** An optional run 3 is for extra data only.

## Tue 23 Dec: submit

- [ ] Re-check: repo public, licence, no secrets, gate passing, logs present, video plays.
- [ ] Submit on the WeMakeDevs project page: repo, SonarQube link, video, feedback form.
- [ ] Optional: X and LinkedIn posts tagging Sonar, Future AGI and WeMakeDevs, links added to the submission.
- [ ] **Submitted by 18:00 IST.**

## Pre-flight checklist (before every official run)

Run `npm run preflight -- --target ayushks1ngh/black` first: it checks Node, Tirion and its model login, both tokens, the fork's workflows, disk space and other running nights, and prints how to keep the machine awake. The items below are still for a person.

- [ ] Machine plugged in; sleep and hibernate off; Windows Update paused.
- [ ] Tirion and Omega model logins valid for the whole night; a fallback model set.
- [ ] Don't build with Tirion during the 5 hours before an official run.
- [ ] GitHub and SonarQube tokens valid.
- [ ] Omega subagent timeout above Tirion's `--timeout`.
- [ ] Disk space checked; old worktrees cleaned.
- [ ] Start time noted; nobody touches the machine until the run ends. Answering an agent's question counts as touching it.
