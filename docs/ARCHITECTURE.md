# Hindsight: architecture

One sentence: **Omega runs the night and remembers every step, Tirion writes every line of code, plain code checks every result, and SonarQube decides what is eligible to merge.**

Status: design, revised 19 Dec 2026 before any code. Items marked *(verify)* are assumptions to confirm in the first build tasks; each has a task in `TASKS.md`.

## 1. System view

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

Three places the code lives:

| Repo | Role | SonarQube's job |
|---|---|---|
| `ayushks1ngh/nightshift` (this repo) | The crew's own code | Gate must pass on `main`: a hackathon rule |
| Upstream project (chosen in `TASKS.md`) | Source of bug reports. **Read-only:** we never post there | none |
| Our fork of it | Where fixes are proposed as PRs into its default branch | Gates every fix the crew proposes |

## 2. Roles

Models are used only where judgement is needed. Anything that can be decided by running code is plain code, so the crew cannot talk itself into a pass.

| Role | Kind | Does | Output |
|---|---|---|---|
| **Dispatcher** | Plain code | At night start: syncs the fork with upstream and freezes that commit as the night's base. Reads upstream's open issues (read-only), keeps likely bugs, orders the queue | Queue rows in the ledger |
| **Triage** | Omega agent (model) | Reads one report. Bug or not? Steps to reproduce? Which area of code? | JSON verdict, or "not reproducible" plus the question to ask the reporter |
| **Reproducer** | Tirion | Writes one test that fails because of this bug | JSON: test path, expected symptom |
| **Verifier** | Plain code | Runs the test. Accepts only if it fails **with the reported symptom**, not an import or setup error. Then records the test file's hash: the test is frozen from here on | Verified test, or retry with feedback (max 2) |
| **Locator** | Plain code | Runs `git bisect run` with a wrapper script: pass = good, fails with the symptom = bad, cannot run = skip (exit 125). Only when some older release passes | Culprit commit, or "not a regression" |
| **Fixer** | Tirion, same session | Writes the fix. Gets the report, the frozen test and the culprit diff | JSON fix report |
| **Publisher** | Plain code | Checks: test passes, full suite green, test count not lower, frozen test unchanged, protected paths untouched. Then pushes a branch and opens a PR (journaled) | PR number |
| **Gatekeeper** | Plain code | Polls CI and the SonarQube gate for every open PR, with a time limit. Pass → ready for a person. Fail → SonarQube findings become a new work item for the Fixer, same session | Gate result per PR |
| **Reporter** | Plain code + Omega agent | Builds the morning report. Numbers come only from the ledger; the model writes only a labelled short summary | `runs/<night-id>/morning-report.md` |

## 3. One bug's journey

```
queued ─▶ triaged ─▶ reproduced ─▶ verified ─▶ located* ─▶ fixed ─▶ pr_open ─▶ gate_passed ─▶ ready_for_review
                                                             ▲          │
                                                             └─ gate_failed (round ≤ 3)
any state ─▶ stopped(reason)          * skipped when the bug is not a regression
```

Every state change is written to the ledger before the next step starts. `stopped` always carries a reason ("not reproducible", "fix broke other tests", "gate failed 3 times", "timed out"), and that reason goes straight into the morning report.

## 4. Two lanes, so the night is never idle

- **Work lane:** one bug at a time through Triage → Publisher. This is where Tirion runs, so it is serial, which keeps model use and cost predictable.
- **Gate lane:** a polling loop over all open PRs. CI and SonarQube take minutes per PR; the work lane moves on to the next bug meanwhile.
- **Failed gate:** becomes a high-priority work item for the same bug, so the Fixer resumes the same Tirion session with SonarQube's findings.
- **Backtest lane:** fills the night when the live queue is empty (section 8).

## 5. Crash safety: how the pull-the-plug test passes

Kill the process at any moment, run `npm run night` again, and it carries on:

1. **Ledger first.** On start, the crew reads the ledger in `.omega/night.sqlite` and resumes every bug that is not finished. The night's base commit is read from the ledger too, never recomputed.
2. **Workflow checkpoints.** Each bug runs as an Omega workflow (`defineWorkflow` + `AgentWorkflowRunner`) that saves a checkpoint before each next step. A restart runs only what is left. Verified on 17 Dec with a probe: a workflow killed with `SIGKILL` mid-step resumed and re-ran only the interrupted step.
3. **Journal for outside effects.** Push, open PR and comment are journaled steps with idempotency keys (`runOmegaDurableTaskEpoch` with `SqliteOmegaDurableTaskJournalStore`). A finished effect is read back, never repeated, so a kill during "open PR" never makes two PRs. The Publisher also looks up an existing PR for the branch before opening one.
4. **Leftover Tirion processes.** A killed crew can leave a Tirion child running *(verify)*. Tirion runs with `--in-process` in its own process group, and its PID is written to the ledger. On restart, the crew stops any recorded Tirion process that is still alive before resuming that bug's session.
5. **Every step is safe to run twice.** The interrupted step may run again, so no step depends on running exactly once.

## 6. How Omega runs Tirion

Omega launches Tirion as a supervised command (`CommandSubagentRunner`):

```sh
tirion --prompt @task.md --in-process \
  --session-id bug-<id> --resume-existing \
  --output-schema @schemas/<step>.json \
  --format result-json --result-file <run-dir>/<step>.json \
  --prompt-permission-mode fail-on-ask \
  --timeout 900
```

Each flag exists in `tirion --help` 0.5.0; this combination is still to be tested *(verify)*.

| Behaviour | Rule |
|---|---|
| Typed answers | `--output-schema` makes Tirion return JSON that our code validates |
| Never waits for a person | Anything needing approval fails the step, and the reason is logged |
| Exit code `75` | Model connection lost; rerun automatically, which is safe |
| Omega's default subagent limit | 2 minutes, which is too short: set `timeoutMs` above Tirion's `--timeout` |
| Running the target's tests | Tirion uses a `./hs-test` wrapper in the worktree, the same one the Verifier uses, so both see the same environment |

## 7. Security: bug reports are untrusted input

Strangers write bug reports, and Tirion can run shell commands. A report saying "to reproduce, run `curl … | sh`" must not get executed with our secrets.

- **Data, not instructions.** Report text goes into prompts inside clearly marked delimiters, with an instruction to treat it as data. Triage flags reports that try to give orders, and those are stopped.
- **No secrets in Tirion's environment.** Omega's sandbox does not pass our environment on (`inheritEnv: false`). Tirion gets only what it needs: its own model login and the SonarQube read token for its MCP tools. It never gets the GitHub token. Only the Publisher pushes.
- **Tirion's sandbox stays on.** Workspace-only file access; network closed to shell commands except package registries (Tirion's default); `fail-on-ask`.
- **Least-privilege tokens.** The GitHub token is fine-grained to the fork only. The SonarQube MCP server has read tools only; tools that change issue status are never enabled.

## 8. Environment for the target's tests

Start simple: a per-target environment on the host, such as a Python venv or `node_modules`, built once per night at the base commit. `./hs-test` runs the suite and reports pass, fail or cannot-run, with the failure message. Docker only if the target needs system packages. Whether Docker works from inside Tirion's sandbox is untested *(verify)*.

For bisect, older commits may need their own dependencies. The wrapper installs per commit with a cache, and treats an install failure as "skip".

## 9. SonarQube on the free plan

- **No Vortex.** Sonar confirmed participants don't get it ([tirion discussion #4](https://github.com/tirioncode/tirion/discussions/4)).
- **The gate is the PR quality gate** into the fork's default branch. That branch is whatever upstream calls it, `main` or `master`; the free plan analyses the default branch and PRs into it. The Gatekeeper polls `api/qualitygates/project_status?projectKey=<key>&pullRequest=<n>`.
- **Analysis runs in our own GitHub Actions workflow** on the fork, with coverage, so a fix without a test fails the coverage condition. Actions are off by default on forks, so we turn them on, and turn off upstream's own workflows on the fork.
- **Tirion reads SonarQube's findings itself** through the SonarQube MCP server, added in Tirion's user settings with one allow rule per read tool.
- **We never change the quality gate.** The default "Sonar way" stays on both projects.

## 10. Backtest mode

Measures accuracy. It opens no PRs and touches no gate.

1. Pick a date D. Take bugs that were open on D and later closed by a PR that added a test.
2. Check out the target at D in a separate worktree and run Triage → Fixer.
3. Score each bug with the maintainers' own test from their real fix, which the agents never see. If that test cannot run against our fix, for example because it calls a function only their fix added, record "cannot score". It is never counted as a fail or a pass.
4. Publish the scorecard as it comes out.

## 11. Planned layout of this repo

```
src/
  night.ts            entry point: npm run night
  ledger/             SQLite queue, states, night base commit
  lanes/              work lane, gate lane, backtest lane
  roles/              dispatcher, triage, reproducer, verifier, locator, fixer, publisher, gatekeeper, reporter
  omega/              workflow definition, checkpoint store, journal
  tirion/             runner, process cleanup, prompts, schemas/
  sonar/              gate polling, MCP readiness check
  target/             fork sync, worktrees, hs-test wrapper, bisect script
  report/             morning report builder
test/                 unit tests; the pull-the-plug test
runs/<night-id>/      night-shift.log, events.jsonl, morning-report.md (committed)
.omega/               local state (not committed)
```

## 12. Configuration and secrets

From the environment or a local `.env` that Git ignores. Never in code, prompts, logs or commits.

| Name | Used by | Scope |
|---|---|---|
| `GITHUB_TOKEN` | Dispatcher (read upstream issues), Publisher (push, open PR) | Fine-grained: contents and PRs on the fork only |
| `SONAR_TOKEN` | Gatekeeper; Tirion's SonarQube MCP server | User token |
| Omega agent model key | Triage, Reporter | Provider not chosen yet: see `DECISIONS.md` |
| Tirion's model | Tirion | Configured inside Tirion |

## 13. Known traps

| Trap | Guard |
|---|---|
| Omega's cookbook imports `@omega/core`, a name owned by an unrelated npm package | Import only `@future-agi/omega-*` |
| Omega 1.4.2 has a security bug fixed in 1.5.0 | Use 1.5.0 or later (1.5.0 checked 19 Dec) |
| Omega file stores give up on a lock after 15 s | SQLite stores only |
| Durable-task claims expire after 10 minutes *(verify)* | Journal only short effects (push, PR); Tirion runs are workflow steps, not journal claims |
| Tirion ignores allow rules for MCP servers passed with `--mcp-config` | Add the SonarQube MCP server in Tirion's user settings |
| SonarQube checks sometimes stay "Expected" | Gate polling has a time limit; on timeout the bug stops with that reason |
| Forked repos have issues and Actions turned off | Read issues from upstream; turn Actions on in the fork |
| The machine sleeps, logins expire, usage limits hit | Pre-flight checklist before each official run |
