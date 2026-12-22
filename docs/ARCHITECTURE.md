# Hindsight: architecture

One sentence: **Omega runs the night and remembers every step, Tirion writes every line of code, plain code checks every result, and SonarQube decides what is eligible to merge.**

Status: built and running. This page began as the design of 19 Dec 2026; it is kept current as the code changes. The (verify) items were confirmed in the build tasks, and anything that turned out differently is recorded in `DECISIONS.md`. [`SPONSOR_TECHNOLOGY.md`](SPONSOR_TECHNOLOGY.md) maps each sponsor tool to the file and line that uses it.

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

### The same view as a diagram, plus one bug's night

#### Architecture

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
      T[Triage] --> R[Reproducer] --> V[Verifier] --> L[Locator<br/>git bisect] --> F[Fixer] --> P[Publisher]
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
  G -. reworks a failed gate .-> TI
  P -- push + open PR, once --> FK
  FK --> CI --> SQ
  G -- polls --> CI
  G -- polls --> SQ
  W <--> J
  G <--> J
  J --> REP
```

#### One bug's night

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
  O->>T: Try to break the fix: at most 5 tests next to it (own session, the Skeptic)
  C->>C: Run each without and with the fix; a regression goes back to the Fixer once
  O->>GH: Push branch + open PR (journalled, runs once)
  GH->>S: CI runs tests, coverage, scan
  O->>S: Poll the quality gate
  alt gate failed (up to 3 rounds)
    O->>T: Here are the findings, fix them
  else gate passed
    O->>GH: Comment "ready for review" (a person merges)
  end
```

## 2. Roles

Models are used only where judgement is needed. Anything that can be decided by running code is plain code, so the crew cannot talk itself into a pass.

| Role | Kind | Does | Output |
|---|---|---|---|
| **Dispatcher** | Plain code | At night start: syncs the fork with upstream and freezes that commit as the night's base. Reads upstream's open issues (read-only), keeps likely bugs, orders the queue | Queue rows in the ledger |
| **Triage** | Tirion, read-only, own session (D21) | Reads one report. Bug, not a bug, needs info, out of scope, or suspicious? Which area of code? | JSON verdict; anything but `bug` stops the bug, with the question to ask the reporter for `needs_info` |
| **Reproducer** | Tirion | Writes one test that fails because of this bug | JSON: test path, expected symptom |
| **Verifier** | Plain code | Runs the test. Accepts only if it fails **with the reported symptom**, not an import or setup error. Then records the test file's hash: the test is frozen from here on | Verified test, or retry with feedback (max 2) |
| **Locator** | Plain code | Tries up to 6 release tags (fetched read-only from upstream into the clone, D47), newest first, for one where the frozen test passes; then `git bisect run` with a wrapper script: pass = good, fails with the symptom = bad, cannot run (or cannot import black) = skip (exit 125), each skip logged with its reason. Old commits run with pytest's own deprecation warnings ignored, since the night's environment has the base's newer pytest (D49). Only when some older release passes (`src/roles/locator.ts`) | Culprit commit; "not a regression" only when the oldest tag tried fails with the symptom; otherwise "could not tell", with the skipped tags and why |
| **Fixer** | Tirion, same session, then plain code | Tirion writes the fix from the report, the frozen test's failure and the culprit diff. Plain code checks it: frozen test unchanged, only `src/` changed, frozen test passes, no full-suite failure beyond the night's baseline, passed count not lower. A rejection goes back to Tirion at most 2 more times; an accepted fix is committed as Hindsight (`src/roles/fixer.ts`) | Fix commit |
| **Skeptic** | Tirion, own session, then plain code (D56) | The `challenge` step. One turn sees the report, the frozen test, the fix diff and the project's rules, and writes at most 5 tests to `tests/hindsight/skeptic_<bug>.py`. Code runs each at the base and with the fix. Passes then fails: a regression, sent back to the Fixer once; still failing stops the bug. Fails then passes: extra proof, kept in the PR once it passes inside the full suite. Fails on both: a gap, listed in the PR as an open question. Anything else is dropped. An answer that changes any other file is rejected; the fix stands (`src/roles/skeptic.ts`) | Kept tests, open questions |
| **Publisher** | Plain code | Pushes the bug's branch (`push-<round>`) and opens a PR into the fork's default branch (`open-pr`), both journaled, after looking up an open PR for the branch (`src/roles/publisher.ts`) | PR number |
| **Gatekeeper** | Plain code | Polls CI (`hindsight-ci`, up to 40 minutes) and then the SonarQube gate (up to 15 minutes) for every open PR (`src/lanes/gate.ts`). Pass → one PR comment with the conditions, then ready for a person. Fail → CI's failed job and log tail, or SonarQube's failed conditions, new issues and coverage, become a new work item for the Fixer, same session | Gate result per PR |
| **Reporter** | Plain code | Builds the morning report from the ledger, as Markdown and as one self-contained HTML page (D58), whose timeline includes the past bugs the backtest lane worked on that night (D61). No model writes any of it | `runs/<night-id>/morning-report.md`, `morning-report.html` |

## 3. One bug's journey

```
queued ─▶ triaged ─▶ reproduced ─▶ verified ─▶ located* ─▶ fixed ─▶ pr_open ─▶ gate_passed ─▶ ready_for_review
                                                             ▲          │
                                                             └─ gate_failed (round ≤ 3)
any state ─▶ stopped(reason)          * skipped when the bug is not a regression
```

The Skeptic's `challenge` step runs between `fixed` and `pr_open`. It has a checkpoint of its own but no state: the bug stays `fixed`. It runs once per bug, not in gate rounds.

Every state change is written to the ledger before the next step starts. `stopped` always carries a reason ("not reproducible", "fix broke other tests", "gate failed 3 times", "timed out"), and that reason goes straight into the morning report.

## 4. Two lanes, so the night is never idle

- **Work lane:** one bug at a time through Triage → Publisher. This is where Tirion runs, so it is serial, which keeps model use and cost predictable.
- **Gate lane:** a polling loop over all open PRs. CI and SonarQube take minutes per PR; the work lane moves on to the next bug meanwhile.
- **Failed gate:** becomes a high-priority work item for the same bug, so the Fixer resumes the same Tirion session with SonarQube's findings.
- **Alternation** (`src/night-runner.ts`): after each work-lane bug, the gate lane gets one non-blocking pass. The work order is gate rounds, interrupted bugs, untouched bugs, then deferred bugs whose wait is over. When the work queue is empty, the night polls the gate lane every 30 seconds until every PR is final or its time limits expire, and waits out any deferred bug.
- **Backtest lane:** fills the night when the live queue is empty (section 8).
- **Bug bank** (`src/bank/`, D55): every accepted reproduction is kept in the ledger's `test_bank`. Before a live night queues new bugs, plain code reruns each banked test at upstream's default branch (fetched read-only), checkpointed per test and capped at 25 minutes; a test that now passes gets its fixing commit from `git bisect --term-old broken --term-new fixed`. Each accepted fix is also run against the other banked tests: one it makes pass is "also fixes upstream issue N" in the PR, one it breaks rejects the fix.
- **Crew memory** (`src/memory/`, D59): on live nights, each rejection by code (Verifier, the Fixer's checks, Skeptic, SonarQube gate) becomes an `AVOID: ...` lesson for that target and role, written from a fixed template and never from report or model text. It is kept with `@future-agi/omega-memory`, merged with repeats, and expires after 14 days; expired lessons are deleted when a night starts. Each Tirion prompt ends with at most 5 lessons for its role, in at most 800 characters, as data. The ledger keeps what was learned and which prompt got what, for both reports. A failing store never stops the night.
- **Across nights** (D48): a new night does not queue a bug an earlier night of the target already settled (an open, merged or closed PR, a triage verdict on an unchanged issue, or a stop less than 24 hours old), and its gate lane also polls earlier nights' PRs that still wait. The report lists those bugs as carried over.

## 5. Crash safety: how the pull-the-plug test passes

Kill the process at any moment, run `npm run night` again, and it carries on:

1. **Ledger first.** On start, the crew reads the ledger in `.omega/night.sqlite` and resumes every bug that is not finished. The night's base commit is read from the ledger too, never recomputed.
2. **Workflow checkpoints.** Each bug runs as an Omega workflow (`defineWorkflow` + `AgentWorkflowRunner`) that saves a checkpoint before each next step. A restart runs only what is left. Verified on 17 Dec with a probe: a workflow killed with `SIGKILL` mid-step resumed and re-ran only the interrupted step.
3. **Journal for outside effects.** Push, open PR and comment are journaled steps with idempotency keys (`runOmegaDurableTaskEpoch` with `SqliteOmegaDurableTaskJournalStore`). A finished effect is read back, never repeated, so a kill during "open PR" never makes two PRs. The Publisher also looks up an existing PR for the branch before opening one.
4. **Leftover Tirion processes.** A killed crew can leave a Tirion child running *(verify)*. Before every launch, the runner scans `/proc/*/cmdline` for a `tirion` process with `--session-id <this session>` and kills it, so a crashed night never blocks its own resume. What it kills is logged.
5. **Every step is safe to run twice.** The interrupted step may run again, so no step depends on running exactly once.
6. **An effect a dead run still holds is deferred, not failed.** When the crew died inside push or "open PR", Omega's claim on that journal step refuses a rerun until its lease ends. The step then marks the bug `deferred_until` the lease's end and leaves it in its state; the night runner retries deferred bugs after the rest of the queue (D30). Push, open-PR and the gate comment use a 3-minute lease; the open-PR lookup (before the effect and again inside it) prevents a duplicate PR.
7. **What later steps need is in the ledger.** The verified reproduction, the Locator's result, the fix summary, the pushed head and the gate findings are `bug_notes` rows, so a gate round or a restart never depends on data passed between workflow steps (D32). The `skeptic` note also records how far the challenge got (answer, results, sent back, judged again), so a kill or a quota pause inside it goes on from there.
8. **One night at a time per ledger.** A night takes `night.lock` beside its ledger (`O_EXCL`; pid, start time, command line, host) before it opens the ledger. A second night on the same ledger exits 3 while the first runs; a lock whose pid is dead (after `kill -9`) is taken over and logged. Live nights, `--backtest` and `--demo` take it; `report` and `scorecard` do not (D53), nor does `npm run watch`, the live view, which opens the ledger read-only (D60). `npm run demo:plug` runs the whole kill-and-resume test, lock check included, and judges it from the ledger and journal.
9. **A stop on purpose is told from a kill.** On SIGINT or SIGTERM the night writes a `stopped` event with the signal's name to `night_events`, releases the lock and exits 130 or 143. A `resume` after it is not a crash. `kill -9` leaves no record, which is how the reports know it was a kill (D61).

## 6. How Omega runs Tirion

Omega launches Tirion as a supervised command (`CommandSubagentRunner`, with `createShellSubagentProfile` and `LocalSandbox({ mode: "local", root: <worktree>, inheritEnv: false })`; `src/tirion/runner.ts`). The prompt goes on stdin:

```sh
tirion --prompt - --session-id hs-<night>-<bug> --resume-existing --in-process \
  --format result-json --result-file <tmp>/result.json \
  --prompt-permission-mode allow-and-record \
  --timeout <sec> -q
```

There is no `--allow-network`, so Tirion's shell keeps its default network (package registries only), and `allow-and-record` still refuses every network request and anything only a person may approve (D22). Triage runs in its own session, `hs-<night>-<bug>-triage`, and so does the Skeptic, `hs-<night>-<bug>-skeptic`, so it never sees the Fixer's reasoning; the Reproducer, the Verifier's retries and later the Fixer share `hs-<night>-<bug>`.

| Behaviour | Rule |
|---|---|
| Typed answers | Default `fenced` mode (D25): no `--output-schema`, since Tirion on the `claude_code` provider does not support it. The prompt ends with an instruction to finish with one fenced `json` block matching `src/tirion/schemas/<step>.json`, shown inline; our code takes the last `json` block of the result's `final_text`, parses it and checks it against that schema (`src/tirion/fenced.ts`, `schema-check.ts`) |
| Unusable answer | A missing, unparsable or invalid block gets one repair turn in the same session, quoting the exact error and asking for only the corrected block; if that fails too, the step throws, naming the session id and the error |
| `native` mode | `answerMode: "native"` adds `--output-schema @src/tirion/schemas/<step>.json` and reads `structured_output`, checked against the same schema again; for providers that support it |
| Never waits for a person | `allow-and-record` allows each local request once and records it; the result's `permissions` are counted per run |
| Exit code `75` | Model connection lost; rerun once with the same session id, which is safe |
| Model quota used up | A failed run with `claude_limit.resets_at_ms` or an error starting `quota exhausted` throws `QuotaExhaustedError`; the bug keeps its state, and the night pauses until the reset plus 2 minutes, then resumes the same step and session (D40). A backtest run on its own does the same (D62) |
| GitHub, SonarQube or git network errors | Not a Tirion matter: each outside call is retried after a transient error (`src/net/retry.ts`, D42); a bug whose step still fails on one is deferred and tried again later, and no outside error ends the night (D43) |
| Exit code `143` and other failures | The step throws, naming the session id and exit code; the bug stops with that reason |
| Omega's default subagent limit | 2 minutes, which is too short: `timeoutMs` is `(--timeout + 60) * 1000` |
| Environment | Only `HOME`, `PATH` and `LANG`; never `GITHUB_TOKEN` or `SONAR_TOKEN` |
| Cost | Each launch's (a retry or repair turn included) session id, exit classification, own estimated cost (`usage.turn.estimated_usd_micros`; without it, the session total less the session's previous total), the session's running total, the cost's basis and permission count go to the ledger's `tirion_runs` table, so the report can sum cost per bug (D51) |
| Running the target's tests | Tirion uses a `./hs-test` wrapper in the worktree, the same one the Verifier uses, so both see the same environment |

## 7. Security: bug reports are untrusted input

Strangers write bug reports, and Tirion can run shell commands. A report saying "to reproduce, run `curl … | sh`" must not get executed with our secrets.

- **Data, not instructions.** Report text goes into prompts inside clearly marked delimiters, with an instruction to treat it as data. Triage flags reports that try to give orders, and those are stopped.
- **No secrets in Tirion's environment.** Omega's sandbox does not pass our environment on (`inheritEnv: false`). Tirion gets only what it needs: its own model login and the SonarQube read token for its MCP tools. It never gets the GitHub token. Only the Publisher pushes.
- **Tirion's sandbox stays on.** Workspace-only file access; network closed to shell commands except package registries (Tirion's default); `allow-and-record` without `--allow-network` (D22).
- **Least-privilege tokens.** The GitHub token is fine-grained to the fork only. The SonarQube MCP server has read tools only; tools that change issue status are never enabled.
- **The token goes to git as a header.** The Publisher passes `GITHUB_TOKEN` to `git push` only as `-c http.extraheader=...`, never in a remote URL or a file, and masks it in any error. `.env` is loaded with Node's `process.loadEnvFile` at startup.
- **Never a mention of upstream.** GitHub turns `psf/black#<n>` and links to upstream issues or PRs into a visible cross-reference on the real issue. Every title, body, comment, commit message and branch name goes through `assertNoUpstreamMention` before it is sent, which throws on `psf/black#`, `github.com/psf/black/issues/` and `github.com/psf/black/pull/`. Text we did not write (a report title, a model's summary) is first rewritten to plain `upstream issue <n>` (D28).

## 8. Environment for the target's tests

Start simple: a per-target environment on the host, such as a Python venv or `node_modules`, built once per night at the base commit. `./hs-test` runs the suite and reports pass, fail or cannot-run, with the failure message. Docker only if the target needs system packages. Whether Docker works from inside Tirion's sandbox is untested *(verify)*.

For a Python target (`src/target/`):

- **One venv per base commit** at `.omega/envs/<repo>-<base12>`, built from the clone in `.omega/targets/<repo>` checked out at the base: `uv` when it is on `PATH`, otherwise `python -m venv` and pip 25.1 or later (for `--group`). A marker file written last makes it reusable across bugs and restarts; a failed install leaves no marker and is rebuilt.
- **Each bug gets a worktree** at `.omega/worktrees/<night>/<bug>` on branch `hindsight/<night>/<bug>`, at the base. The night is in the branch name so that a second night can take up the same bug while the first night's worktree still holds its branch; a rerun of the same night reuses its worktree and branch.
- **The editable install points at the clone, not the worktree.** So `hs-test` puts `<worktree>/src` first on `PYTHONPATH` and runs `<venv>/bin/python -m pytest "$@"`; Python then imports the worktree's code. It also sets `PYTHONDONTWRITEBYTECODE=1`, and runs are made with `-p no:cacheprovider`, so a test run leaves the worktree unchanged. `hs-test` is written per worktree and listed in its `info/exclude`, so it is never committed. Next to it, `hs-expect-fail` runs `hs-test` and inverts the result for a test meant to fail: exit 0 when pytest exits 1, 1 when it exits 0, 2 when the tests cannot run (D27).
- **`runTests`** calls `./hs-test <selector> -p no:cacheprovider --junitxml=<tmp>` and reads the JUnit XML: `pass`, `fail`, or `cannot_run` (pytest exit 2 to 5, a time limit, no report, or a collection error).

Measured on 20 Dec at black `27ded0d` (WSL2): `tests/test_format.py` 366 passed in 32 s; the whole suite 774 passed and 4 skipped in 40 s.

- **`hs-test` isolates black's cache.** Each run sets `BLACK_CACHE_DIR` and `XDG_CACHE_HOME` to a temp dir of its own and removes it after, so a cache written by one commit's code is never read by another's. Bisect depends on this.
- **Target tests never see our secrets.** `runTests` and the Locator's import check pass our environment without any variable that looks like a token, key or password (`withoutSecrets`), since the tests run code written from a stranger's report.
- **Baseline per base commit** (`src/target/baseline.ts`). After `ensureEnv`, the full suite runs once at the base in a clean detached worktree, `.omega/worktrees/baseline-<base12>`, with a 15-minute limit. The passed, failed and skipped counts and the ids of tests already failing are kept in the ledger's `baselines` table, keyed by target and base, so a resumed night reuses them. If the suite cannot run, the night stops with that reason. The Fixer's checks compare against it (D29).

For bisect, the Locator uses a detached worktree `.omega/worktrees/<night>/<bug>-bisect`, the night's environment, and a copy of the frozen test kept beside it. The `git bisect run` script runs `src/roles/bisect-step.ts` with Node, which copies the test in, checks that `import black` loads the commit's own code (otherwise skip), runs it with `hs-test` and removes the copy. Older commits are not given their own dependencies: a commit that cannot run in the night's environment is a skip (D31). `git bisect reset` and removing the worktree happen after every run, after errors too, and before a run in case a killed one left them.

### Per-target checks (D57)

Everything above runs for every target. Checks that only make sense for one project run only when its entry in `src/target/config.ts` asks for them; nothing in `src/` tests for black by name.

| Config field | What it turns on | black | packaging |
|---|---|---|---|
| `preview` | The Verifier rejects a `style` bug's test that does not turn preview on (D44); the Fixer's stable-output check for `style` and `regression` bugs (D41, D46); the preview notes in the reproduce and fix prompts | set | none |
| `importName` | The Locator skips a commit where `import <name>` does not load that commit's own code (`ownCodeProblem`, D16); the bug bank makes the same check before it runs a banked test, and when it bisects for the fixing commit | `black` | `packaging` |
| `cacheEnv` | `hs-test` points these variables at a fresh temp dir per run and removes it after, in every worktree, the bank's and the Skeptic's included | `BLACK_CACHE_DIR`, `XDG_CACHE_HOME` | none: `hs-test` just runs pytest |
| `prompts` | The target's own words in the prompts: what the project is, the triage `bug` and `out_of_scope` kinds, the `area` choices, and how a test calls the project | formatter wording | PyPA specifications wording |
| `projectRules` | The project's contribution rules in the triage, reproduce and fix prompts (D41) | stability policy | specs, strict mypy, `filterwarnings = error`, `--strict-markers`, `-p no:tmpdir` |
| `live: false` | A live night exits 2 (`<target> is set up for backtests only: ...`); pre-flight marks push access, SonarQube and the fork's workflows "not needed for backtests" and still requires the backtest miner check | live | backtests only |

The upstream-mention guard (`assertNoUpstreamMention`, `scrubUpstreamMentions`) covers the upstream of every known target. The 247-file stable-output recheck in the README was done by hand, outside the crew, so no target runs it.

## 9. SonarQube on the free plan

- **No Vortex.** Sonar confirmed participants don't get it ([tirion discussion #4](https://github.com/tirioncode/tirion/discussions/4)).
- **The gate is the PR quality gate** into the fork's default branch. That branch is whatever upstream calls it, `main` or `master`; the free plan analyses the default branch and PRs into it. The Gatekeeper polls `api/qualitygates/project_status?projectKey=<key>&pullRequest=<n>`.
- **Analysis runs in our own GitHub Actions workflow** on the fork, with coverage, so a fix without a test fails the coverage condition. Actions are off by default on forks, so we turn them on, and turn off upstream's own workflows on the fork.
- **The gate is read for the PR's head.** The Gatekeeper waits for the `hindsight-ci` run on the head commit, then polls `api/project_pull_requests/list` until the PR's latest analysis is of that head (its commit, or, since a `pull_request` run analyses GitHub's merge commit, an analysis dated after that CI run started), and only then reads the gate (D33).
- **A failed gate goes back to the Fixer** in the same Tirion session with the findings in the prompt; the round's fix is checked like the first one, must change something since the commit that failed, and is pushed as `push-<round>`. After round 3 fails, the bug stops with `gate failed 3 times`.
- **Tirion reads SonarQube's findings itself** through the SonarQube MCP server, added in Tirion's user settings with one allow rule per read tool.
- **We never change the quality gate.** The default "Sonar way" stays on both projects.

## 10. Backtest mode

Measures accuracy. It opens no PRs and touches no gate. Code: `src/backtest/`.

1. **Miner** (`miner.ts`): upstream issues with the target's bug labels, closed in the last 12 months (or `since`), that a merged PR closed, found through GraphQL's `closedByPullRequestsReferences` (50 issues per query, with a token), or through the issue's REST timeline when GraphQL has none or there is no token (D52). It warns when 20 or more closed bugs have no fixing PR at all. Only PRs that add or change files under the target's test folder are kept, and a bug whose fixing PR is already a case of the night is skipped (D63). Each case records the issue, the PR's merge commit, its first parent (the **base**) and the maintainers' test files. Read-only, paginated, with a timeout per call.
2. **No peeking** (`workspace.ts`, D36): each bug is worked in `.omega/backtest/<night>/<bug>/work`, made with `git archive <base> | tar -x`, `git init` and one commit. It has no history, so the fix cannot be found in it. The venv is one per base (`ensureEnvAt`).
3. **Pipeline** (`lane.ts`): triage → reproduce → verify → fix, with the same roles and checks as a live night. Locate, the Skeptic's challenge, publish and the gate are skipped. Bugs run in batches of 3, in a ledger night with target `backtest:<fork>`.
4. **Hidden scorer** (`scorer.ts`, D37): once the agent is done with a bug, a second history-free workspace at the base gets the maintainers' tests. They must fail at the base (else `invalid oracle`); with our fix's `src/` diff applied they all pass (`matches maintainers`), some fail (`differs`), or they cannot run (`cannot score`); with no accepted fix it is `no fix`. Our frozen test is also run on the maintainers' real `src/` change: `our test agrees with the real fix: yes/no`.
5. **Scorecard** (`scorecard.ts`): `runs/backtest-<date>[-N]/scorecard.md` and `scorecard.json` (`runs/backtest-<date>-<tag>[-N]/` for a scratch ledger, D62), rewritten after every bug, every rate with its raw counts, and a note that the model may have seen some upstream fixes in training. When bugs of an older night share a maintainers' fix, it names them and also counts matches over distinct fixes (`shared-fixes.ts`, D63). `npm run scorecard -- --night <id>` rebuilds them from the ledger without running any bug again (`cli.ts`).

`--backtest --mine-only` mines exactly as a new backtest night would, lists each case and its base, and exits: no clone, no Tirion call, nothing queued. With `--backtest`, `--ledger <path>` uses a scratch ledger (its journal and night ids as for a live night, D48) and `--fresh` queues cases earlier backtest nights settled.

Run it alone with `npm run night -- --target <fork> --backtest --limit 20`, or let a night with `--until`/`--hours` fill its spare time with it (D38): live queue first, then the gate lane, then backtest batches, no new work 20 minutes before the deadline, a heartbeat every 10 minutes, and the deadline kept in the ledger across restarts. Run alone, it also takes `--until`/`--hours`, and waits out the model quota as a live night does (`quota-pause.ts`, D62).

## 11. Planned layout of this repo

```
src/
  night.ts            entry point: npm run night
  ledger/             SQLite queue, states, night base commit
  lanes/              work lane, gate lane, backtest lane
  roles/              dispatcher, triage, reproducer, verifier, locator, fixer, publisher, gatekeeper, reporter
  omega/              workflow definition, checkpoint store, journal
  tirion/             runner, process cleanup, prompts, schemas/
  memory/             lesson templates, and the lesson store per target
  sonar/              gate polling, MCP readiness check
  target/             fork sync, worktrees, hs-test wrapper, bisect script
  report/             morning report builders, Markdown and HTML; npm run report
  watch/              the live terminal view: snapshot, frame, log tail; npm run watch
  backtest/           miner, history-free workspaces, hidden scorer, scorecard; npm run scorecard
  preflight.ts        npm run preflight
test/                 unit tests; the pull-the-plug test
runs/<night-id>/      night-shift.log, events.jsonl, morning-report.md, morning-report.html (committed)
.omega/               local state (not committed)
```

## 12. Configuration and secrets

From the environment or a local `.env` that Git ignores. Never in code, prompts, logs or commits.

| Name | Used by | Scope |
|---|---|---|
| `GITHUB_TOKEN` | Dispatcher (read upstream issues), Publisher (push, open PR) | Fine-grained: contents and PRs on the fork only |
| `SONAR_TOKEN` | Gatekeeper; Tirion's SonarQube MCP server | User token |
| Omega agent model key | Reporter (Triage runs on Tirion, D21) | Provider not chosen yet: see `DECISIONS.md` |
| Tirion's model | Tirion | Configured inside Tirion |

## 13. Known traps

| Trap | Guard |
|---|---|
| Omega's cookbook imports `@omega/core`, a name owned by an unrelated npm package | Import only `@future-agi/omega-*` |
| Omega 1.4.2 has a security bug fixed in 1.5.0 | Use 1.5.0 or later (1.5.0 checked 19 Dec) |
| Omega file stores give up on a lock after 15 s | SQLite stores for the night's state. The crew memory is a file store, but only advice: a failure is logged and the night goes on (D59) |
| Durable-task claims expire after 10 minutes (Omega 1.5.0 default, checked 20 Dec) | Journal only short effects (push, PR, comment) with a 3-minute lease; a rerun inside a dead attempt's lease defers the bug (section 5); Tirion runs are workflow steps, not journal claims |
| Tirion ignores allow rules for MCP servers passed with `--mcp-config` | Add the SonarQube MCP server in Tirion's user settings |
| pytest does not collect `skeptic_*.py`, and pytest 9 drops a file given beside its own folder | The full suite with the Skeptic's file runs with `-o python_files=...` naming it; a gate round runs the file by its path (D56) |
| SonarQube checks sometimes stay "Expected" | Gate polling has a time limit; on timeout the bug stops with that reason |
| Forked repos have issues and Actions turned off | Read issues from upstream; turn Actions on in the fork |
| The machine sleeps, logins expire, usage limits hit | Pre-flight checklist before each official run |
