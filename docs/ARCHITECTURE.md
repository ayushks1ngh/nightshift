# Hindsight: architecture

One sentence: **Omega runs the night and remembers every step, Tirion writes every line of code, plain code checks the results, and SonarQube decides what is eligible to merge.**

Status: design, written 19 Dec 2026 before any code. Items marked *(verify)* are assumptions to confirm in the first build tasks.

## 1. The pieces

```
                         ┌───────────────────────── our machine ─────────────────────────┐
  GitHub                 │                                                                │
  ┌──────────────┐  read │  ┌──────────────── Omega crew (Node 22, TypeScript) ────────┐  │
  │ target fork  │◀──────┼──│ Dispatcher → Triage → Reproducer → Verifier → Locator    │  │
  │ issues, code │  push │  │            → Fixer → Gatekeeper → Reporter                │  │
  │ pull requests│◀──────┼──│                                                           │  │
  └──────┬───────┘       │  │  state: SQLite (checkpoints + side-effect journal)        │  │
         │ PR opened     │  └───────┬──────────────────────┬────────────────────────────┘  │
         ▼               │          │ task + schema         │ run tests, bisect            │
  ┌──────────────┐       │          ▼                       ▼                              │
  │ GitHub       │       │   ┌─────────────┐        ┌──────────────────┐                 │
  │ Actions:     │       │   │ Tirion      │ edits  │ target checkout  │                 │
  │ tests +      │       │   │ (headless)  │───────▶│ in a git worktree│                 │
  │ SonarScanner │       │   └──────┬──────┘        │ + pinned Docker  │                 │
  └──────┬───────┘       │          │ SonarQube MCP └──────────────────┘                 │
         ▼               │          ▼ (issues on the PR)                                  │
  ┌──────────────┐ poll  │                                                                │
  │ SonarQube    │◀──────┼── Gatekeeper reads the PR quality gate                         │
  │ Cloud (Free) │       │                                                                │
  └──────────────┘       │  runs/<night-id>/  log, events, morning report                 │
                         └────────────────────────────────────────────────────────────────┘
```

Two GitHub repos, two SonarQube projects:

| Repo | What it holds | SonarQube's job |
|---|---|---|
| `ayushks1ngh/nightshift` (this repo) | The crew's own code | Its gate must pass on `main`: a hackathon rule |
| `ayushks1ngh/<target>` (a fork, chosen in `TASKS.md`) | The project whose bugs we work on | Gates every fix the crew proposes |

## 2. The crew and who does what

Model calls are used only where judgement is needed. Everything that can be checked by running code is plain code, so the crew cannot talk itself into a pass.

| Role | Kind | Does | Hands to |
|---|---|---|---|
| **Dispatcher** | Plain code | Reads open issues through `gh api`, filters to bug reports, orders the queue, gives each bug a stable id | Triage |
| **Triage** | Omega agent (model) | Reads one report and decides: is it a bug, are there steps to reproduce, which area of the code. Returns JSON | Reproducer, or "not reproducible" with a question for the reporter |
| **Reproducer** | Tirion | Writes one test that should fail because of this bug. Returns the test path and the expected failure, as JSON | Verifier |
| **Verifier** | Plain code | Runs the test in the pinned environment. Accepts it only if it fails, and fails with the symptom from the report (not an import or setup error). Up to 2 retries with feedback to Tirion | Locator |
| **Locator** | Plain code | If an older release passes the test, runs `git bisect run` and records the culprit commit. Otherwise marks "not a regression" | Fixer |
| **Fixer** | Tirion, same session as the Reproducer | Writes the fix. Must make the test pass, keep the whole suite green and not reduce the test count | Gatekeeper |
| **Gatekeeper** | Plain code + Tirion | Pushes a branch, opens the PR into the fork's `main`, waits for CI and the SonarQube gate. On a failed gate, sends SonarQube's findings back to Tirion (up to 3 rounds). On a pass, marks the PR ready for a person | Reporter |
| **Reporter** | Plain code + Omega agent (model) | Builds the morning report. All numbers come from the saved records; the model only writes the short summary, labelled as model-written | (the engineer) |

## 3. One bug's journey

Each bug moves through these states. Every arrow is saved to disk before the next step starts.

```
queued → triaged → reproduced → verified → located → fixed → pr_open → gate_passed → ready_for_review
   │         │          │           │          │         │        │           │
   └─────────┴──────────┴───────────┴──────────┴─────────┴────────┴───────────┴──▶ stopped(reason)
```

`located` is skipped for bugs that are not regressions. `stopped` always carries a reason, such as "not reproducible", "fix broke other tests", or "gate failed 3 times". That reason goes straight into the morning report.

## 4. Crash safety: how the pull-the-plug test passes

Two Omega mechanisms, both verified to exist in the published packages:

1. **Workflow checkpoints.** Each bug runs as an Omega workflow (`defineWorkflow` + `AgentWorkflowRunner`). After every step, the checkpoint is written to disk before the next step starts. A restart loads the last checkpoint and runs only what is left. Verified on 17 Dec with a probe: a workflow killed with `SIGKILL` mid-step resumed and re-ran only the interrupted step.
2. **A journal for outside effects.** Pushing a branch, opening a PR and posting a status are journaled steps with idempotency keys (`runOmegaDurableTaskEpoch` with `SqliteOmegaDurableTaskJournalStore`). After a crash, a finished effect is read from the journal, never done again. So a kill during "open PR" never creates two PRs.

The interrupted step itself may run again; every step is written so that running it twice is safe. Tirion runs reuse the same session id per bug, so a rerun continues the conversation instead of starting from scratch.

## 5. How Omega runs Tirion

Tirion is launched as a supervised command by Omega (`CommandSubagentRunner` / `SubagentSupervisor`). The call looks like this *(flags verified in `tirion --help`, combination to verify)*:

```sh
tirion --prompt @task.md \
  --session-id bug-<id> --resume-existing \
  --output-schema @schemas/<step>.json \
  --format result-json --result-file <run-dir>/<step>.json \
  --prompt-permission-mode fail-on-ask \
  --timeout 900
```

- `--output-schema` makes Tirion return JSON that our code validates, so a malformed answer is caught at once.
- `fail-on-ask` means a run never waits for a person; anything needing approval fails the step instead, and the reason is logged.
- Exit code `75` means the model connection was lost and a rerun is safe, so it is retried automatically.
- Omega's default limit for a subagent is 2 minutes, which is too short. Set `timeoutMs` above Tirion's own `--timeout`.

## 6. SonarQube on the free plan

- **No Vortex.** Sonar's in-agent checking needs a paid plan; Sonar confirmed participants don't get it ([tirion discussion #4](https://github.com/tirioncode/tirion/discussions/4)).
- **The gate is the pull request's quality gate.** The free plan analyses `main` and pull requests into `main`. The Gatekeeper polls `api/qualitygates/project_status?projectKey=<key>&pullRequest=<n>` with a user token.
- **Analysis runs in GitHub Actions, not automatic analysis**, so coverage is uploaded and the default gate's coverage condition on new code means something. The reproduction test is what covers the fix.
- **Tirion reads SonarQube's findings itself** through the SonarQube MCP server, added in the user settings with only read tools enabled and a per-tool allow rule each. Tools that change issue status are never enabled, so the agent cannot make a finding go away by marking it "accepted".
- **We never change the quality gate.** We keep the default "Sonar way" gate on both projects.

## 7. Backtest mode

Same pipeline, different issue source and one extra step:

1. Pick a date D. Take bugs that were open on D and later closed by a pull request that added a test.
2. Check out the target as it was on D, and run the crew on those bugs.
3. After the crew finishes a bug, run the maintainers' own test from their real fix against the crew's fix. The agents never see this test, and it never decides a merge; it only fills in the scorecard.

## 8. Planned layout of this repo

```
src/
  night.ts            entry point: npm run night
  roles/              dispatcher, triage, reproducer, verifier, locator, fixer, gatekeeper, reporter
  omega/              workflow definition, checkpoint store, journal
  tirion/             runner, prompts, schemas/
  sonar/              gate polling, MCP setup check
  target/             git worktrees, Docker environment, test runner, bisect
  report/             morning report builder
test/                 unit tests, the pull-the-plug test
runs/<night-id>/      night-shift.log, events.jsonl, morning-report.md (committed)
.omega/               local state, SQLite (not committed)
```

## 9. Configuration and secrets

All secrets come from the environment or a local `.env` that Git ignores. Never in code, prompts, logs or commits.

| Name | What for |
|---|---|
| `GITHUB_TOKEN` | Reading issues, pushing branches and opening PRs on the fork only |
| `SONAR_TOKEN` | Reading the quality gate and findings |
| Model key for Omega agents | Triage and Reporter (provider not chosen yet: see `DECISIONS.md`) |
| Tirion's model | Configured inside Tirion, not passed by us |

## 10. Known traps, from research

| Trap | Guard |
|---|---|
| Omega cookbook code imports `@omega/core`, a name owned by an unrelated npm package | Import only `@future-agi/omega-*`; check before every install |
| Omega 1.4.2 has a security bug fixed in 1.5.0 | Use 1.5.0 or later |
| Omega's file stores give up on a lock after 15 s | Use the SQLite stores |
| Durable-task claims expire after 10 minutes and are not renewed *(verify)* | Keep each journaled step short; Tirion runs are workflow steps, not journal claims |
| Tirion ignores allow rules for MCP servers passed with `--mcp-config` | Add the SonarQube MCP server in user settings instead |
| SonarQube checks sometimes stay "Expected" for a long time | Poll with a time limit; on timeout, stop the bug with that reason |
| The laptop sleeps, logins expire, usage limits hit | Pre-flight checklist before each official run |
