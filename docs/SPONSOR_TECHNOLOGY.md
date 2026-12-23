# How Hindsight uses Tirion, Omega and SonarQube

This page lists each sponsor tool, the part of its documentation we relied on, and the exact place in our code where we use it. Every claim here can be checked in the repository or in the linked run evidence.

Documentation versions read:
- Omega: `future-agi/omega` at commit `9526fd88`, 17 Dec 2026, on npm as `@future-agi/omega-core` 1.5.0. Version 1.9.0 is out; see [Version note](#version-note).
- Tirion: `tirioncode/tirion` at commit `b946053`, 14 Dec 2026; we ran CLI `0.5.0.983`.
- SonarQube Cloud: the public Web API, Free plan, EU region.

## 1. Tirion: wrote the project, and writes every fix at night

Tirion has two jobs here: it built Hindsight, and at night it is the only thing that writes code for the crew.

### 1a. Tirion built Hindsight

- **Every feature started as a written task for Tirion.** All 33 prompts are in [`docs/prompts/`](prompts/), numbered in build order, from `01-skeleton-and-ci.md` to `22-shared-fixes-in-scorecard.md`; lettered files such as `03b` are follow-up tasks.
- **Tirion ran each task headless.** Tasks 01 to 11 each had their own branch and PR. Tasks 12 to 22 were built on one branch and merged as [#14](https://github.com/ayushks1ngh/nightshift/pull/14). [#11](https://github.com/ayushks1ngh/nightshift/pull/11), [#13](https://github.com/ayushks1ngh/nightshift/pull/13) and [#15](https://github.com/ayushks1ngh/nightshift/pull/15) are evidence and docs. All 15 PRs in this repo ([#1](https://github.com/ayushks1ngh/nightshift/pull/1) to [#15](https://github.com/ayushks1ngh/nightshift/pull/15)) passed CI and the SonarQube gate before merge.
- **Tirion's session results were saved.** We kept the result file (`--result-file`) of 24 headless sessions, tasks 02 to 12. Together they show about 110 M input tokens (most of them cached), 1.1 M output tokens and an estimated US$74 at list price. The Claude plan covered that cost, so nothing was billed.
  - 21 sessions ended `completed`.
  - 3 ended `failed`, because they hit the plan's model quota. Each was resumed with `--resume-existing` and finished.
- **Tasks 12b to 22, and two CI fixes, took at least 16 more headless runs.** Their estimates, read from each run's result file when it finished, total about US$53 (task 19, the second target, was the largest at about $9.70). Those result files were in a temporary folder that has since been cleared, so only two survive. These figures come from our notes taken at the time, not from files you can check.
- **People reviewed and steered.** Claude Code (Anthropic) wrote the task prompts and the design docs, reviewed Tirion's diffs and ran the independent checks. It didn't write the crew's source code; Tirion did. That is the split the rules ask for: Tirion is the main tool, and other AI tools are listed in the README.

### 1b. Tirion is the crew's only code writer

| What | Where | How |
|---|---|---|
| Headless runs | [`src/tirion/runner.ts`](../src/tirion/runner.ts) | `tirion --prompt … --session-id … --resume-existing --prompt-permission-mode allow-and-record --allow-network=hosts --timeout … --result-file … -q` |
| A sandbox with no secrets | `runner.ts:119-134` | Started through Omega's `CommandSubagentRunner` in a `LocalSandbox` with `inheritEnv: false`. Tirion gets only `HOME`, `PATH` and `LANG`, so the GitHub token never reaches it (rule 10 in `AGENTS.md`). |
| Answers as data | [`docs/prompts/03b-fenced-json-answers.md`](prompts/03b-fenced-json-answers.md) | `--output-schema` isn't supported with the `claude_code` provider, so Tirion answers in fenced JSON, gets one repair turn, and code checks the result. |
| Cost per run | `src/ledger/tirion-runs.ts` (decision D51) | Recorded from `usage.turn`, not `usage.session`, which is a running total. |
| Model quota | `src/tirion/quota.ts` (decision D40) | When `claude_limit.resets_at_ms` is reached or Tirion exits with 75, the night pauses until the quota resets. Seen live: paused at 03:17, resumed at 07:02. |

Tirion writes the failing test (Reproducer), the fix (Fixer) and the rework after a failed gate (Gatekeeper rounds). Code never asks Tirion whether something passed: test runs, bisect and the SonarQube gate decide (rule 4).

Sources:
- the Tirion README, "Install" and CLI sections;
- [tirioncode.com/docs/quickstart](https://www.tirioncode.com/docs/quickstart/);
- `tirion help` and `tirion --help` for 0.5.0.983 (`--result-file`, `--resume-existing`, `--prompt-permission-mode`).

## 2. Omega: runs the night, and remembers every step

| Omega feature | Docs | Where we use it | What it gives us |
|---|---|---|---|
| `defineWorkflow` and `AgentWorkflowRunner` with an `OmegaRuntime` | `docs/public-docs/orchestration/workflows.md`: "recording a checkpoint after each round so a run can wait, fail and resume" | [`src/omega/bug-workflow.ts:102-183`](../src/omega/bug-workflow.ts) | One durable workflow per bug: triage → reproduce → verify → locate → fix → challenge → publish. Each step is a role with typed input and output. |
| `runOmegaDurableTaskEpoch` and `SqliteOmegaDurableTaskJournalStore` | `docs/public-docs/orchestration/durable-runs.md`; cookbook 39, "crash-safe workflow" | [`src/omega/effects.ts:61-78`](../src/omega/effects.ts) (`runEffectOnce`) | Every outside effect is journalled under an idempotency key: push, open PR, PR comment, gate rework. A restart replays the receipt instead of doing the effect again. |
| `CommandSubagentRunner`, `createShellSubagentProfile` and `LocalSandbox` | `docs/public-docs/orchestration/subagents.md`; `integrations/tools/code-workers.md`; cookbook 52, "supervise CLI subagents" | [`src/tirion/runner.ts`](../src/tirion/runner.ts) | Omega supervises Tirion as a worker: timeout, sandbox, a scrubbed environment and the exit code. |
| `recordOperationalLesson`, `FileMemoryStore` and `purgeExpired` from `@future-agi/omega-memory` | cookbook 32, "time travel and expiring lessons"; the package's own type docs | [`src/memory/crew-memory.ts`](../src/memory/crew-memory.ts), called from `src/roles/steps.ts` and `src/lanes/gate.ts` | Work that code rejected becomes a lesson for that target and role: merged, counted, expired after 14 days. Later Tirion prompts get at most 5 (decision D59). |
| A nightly schedule | cookbook 41, "nightly scheduled agent" | `npm run night -- --until 07:00`, with checks before the run ([`src/preflight.ts`](../src/preflight.ts)) | One night runs once and stops before the deadline; the run log is in `runs/<night>/`. |

### Roles that hand work to each other

- **Dispatcher.** Picks bugs, ranks them and skips the ones an earlier night already handled (decision D48).
- **Reproducer.** Tirion writes a test.
- **Verifier.** Code checks that the test fails on the default branch for the reported reason.
- **Locator.** `git bisect` with that test finds the culprit commit.
- **Fixer.** Tirion writes the fix; code checks it.
- **Skeptic.** A separate Tirion session writes tests to break the fix; code runs them without and with it, and a regression goes back to the Fixer once (decision D56).
- **Publisher.** Pushes to the fork and opens the PR, journalled.
- **Gatekeeper lane.** Polls CI and the SonarQube gate, and sends findings back to Tirion, for at most 3 rounds.
- **Backtest lane.** Runs in idle time.

Each handoff is a state change in the ledger (`src/bug/states.ts`) plus an Omega checkpoint.

### Crash safety

Crash safety has been shown three ways:
- **Live, on the real night.** On 21 Dec at 02:12:43Z, `kill -9` hit the night during a Tirion fix. After the restart, no step that had finished ran again, no new Tirion session started for the finished work, and there was exactly one push and one PR (fork [PR #3](https://github.com/ayushks1ngh/black/pull/3)).
- **In tests.** `test/pull-the-plug.test.ts` sends a real SIGKILL to the night process.
- **As a one-command demo anyone can run.** `npm run demo:plug` needs no tokens (task 12).

### Version note

We pinned `@future-agi/omega-core@^1.5.0`, which resolves to 1.5.0, because that was current when we started. Version 1.9.0 came out during the event, but we didn't upgrade two days before the deadline.

`@future-agi/omega-memory` was added on 22 Dec and is pinned at 1.9.0, its latest version. It runs on live nights only, and so far only tests have exercised it: no real night has run with lessons yet.

`@future-agi/omega-sdk` is not used.

## 3. SonarQube Cloud: decides what may be merged

| Project | Gate on `main` | Evidence |
|---|---|---|
| `ayushks1ngh_nightshift` (this repo) | **Passed** | 0 bugs, 0 vulnerabilities, 0 code smells; 93.7% coverage; 0% duplication; A ratings |
| `ayushks1ngh_black` (the fork Hindsight fixes) | Passed on each fix PR | Fork PRs #1–#4 each have 0 new issues and a passing gate |

**Findings found and fixed in the open**, during the build of this repo:
- PR #5: a CRITICAL finding, `Array.prototype.sort` without a compare function in `src/backtest/miner.ts`. Fixed by Tirion in task 05b.
- PR #6: a MAJOR finding, a regex open to super-linear backtracking in `src/tirion/quota.ts`. Fixed by Tirion in task 06c.

Both are visible in the PR history and in the SonarQube activity.

**At night,** the Gatekeeper lane ([`src/lanes/gate.ts`](../src/lanes/gate.ts)):
- reads `api/qualitygates/project_status?projectKey=…&pullRequest=N` and `api/issues/search` for the PR;
- when the gate fails, hands the findings to Tirion as a new fix round, for at most 3 rounds;
- marks a PR "ready for a person" only when CI and the gate both pass.

The crew never merges. A person merges.

**Rules we keep:**
- we never change the gate;
- no `NOSONAR`;
- no issue is marked accepted or a false positive;
- no coverage exclusions were added to make a gate pass.

Honest gap: no fork PR has failed the gate during a real night, so the rework loop at night has run only in tests. `test/gate.test.ts` covers a failed gate sent back to the Fixer as round 2, pushed again and ending ready for review, and stopping after the third failed gate.

## 4. How the three fit together (the "best" level)

> "Your Omega agents hand every code change to Tirion, and nothing gets merged until SonarQube passes it."

- **Every code change goes through Tirion.** At night, the Reproducer, the Fixer and the gate rework are Tirion runs supervised by Omega. Plain code only reads, checks and calls git and GitHub; it never writes code in the target project.
- **Nothing is merged until SonarQube passes it.** Hindsight merges nothing at all. A PR is marked ready for review only after fork CI and the SonarQube gate pass. In this repo, every one of the 15 PRs was merged only after CI and its gate passed.
