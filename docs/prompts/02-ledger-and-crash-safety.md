# Task 02: the night ledger, the per-bug Omega workflow, and crash safety

Read `AGENTS.md`, then sections 3, 4, 5 and 11 of `docs/ARCHITECTURE.md`. Follow their rules.

## Goal

The crew's backbone, with **fake steps**: a night can process a queue of bugs through every state, be killed with `SIGKILL` at any moment, and resume on restart without re-running finished steps or repeating an outside effect. Real Tirion, GitHub and SonarQube calls come in later tasks; here every step is a stub you can swap.

## Work on a branch

Create `feat/omega-core` from the latest `main`. Commit there. **Do not push and do not open a pull request.**

## Omega facts (checked against `@future-agi/omega-core` 1.5.0)

Install `@future-agi/omega-core@^1.5.0` as a dependency. **Never** install or import anything from `@omega/*`; Omega's own docs use that name, but on npm it is an unrelated package. Read the type definitions in `node_modules/@future-agi/omega-core` for exact signatures. What we use:

- **Workflows:** `defineWorkflow({ id, name, steps }).workflow` (it returns `{ workflow, agents, tools }`), with `inputStep()`, `toolStep(id, tool, { arguments })` and `outputStep(id, …)`. Tools are `tool({ name, description, inputSchema: {}, execute })`.
- **Checkpoints:** `AgentWorkflowRunner` takes an `onEvent` handler and awaits it. On `event.kind === "workflow.checkpointed"`, save `event.checkpoint` before returning, so it is stored before the next step starts. Resume with `runner.resume(workflow, { input: checkpoint.state.input }, { checkpoint })`; finished steps are not run again, and the step that was running when the process died runs again.
- **Journal for outside effects:** `SqliteOmegaDurableTaskJournalStore.open(path)` and `runOmegaDurableTaskEpoch({ taskId, epochId, steps, journal })`. A step with `stepKind: "activity"` runs its handler once; after success, a re-run returns the journaled result instead of calling the handler again. Handlers receive an `idempotencyKey`.
- Omega's SQLite stores use Node's built-in `node:sqlite`. Use the same for our ledger; add no other database package.
- Without a durable tool journal, Omega prints the warning `OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT` once. That is expected: our steps are written to be safe to run twice.

## What to build

1. **`src/bug/states.ts`**: the states from `ARCHITECTURE.md` section 3 (`queued`, `triaged`, `reproduced`, `verified`, `located`, `fixed`, `pr_open`, `gate_passed`, `gate_failed`, `ready_for_review`, `stopped`) and a pure `canMove(from, to)`. Rules: forward one step at a time; `located` may be skipped; `gate_failed` goes back to `fixed` at most 3 times; any state except `ready_for_review` and `stopped` can go to `stopped`, and `stopped` needs a reason.
2. **`src/ledger/`**: the night ledger in SQLite at `.omega/night.sqlite` (path configurable, so tests use a temp dir). Tables for nights (id, target, base commit, start time, status), bugs (night id, bug id, title, state, stop reason, gate rounds, updated time), the latest workflow checkpoint per bug, and an append-only events table. Plain functions:
   - `openLedger(path)`;
   - `startOrResumeNight(target, baseSha)`: returns the existing unfinished night for that target, or a new one; the base commit of an existing night is never changed;
   - `enqueueBugs(nightId, bugs)`: idempotent;
   - `moveBug(nightId, bugId, to, reason?)`: rejects moves `canMove` forbids; writes the event in the same transaction;
   - `saveCheckpoint` / `loadCheckpoint`;
   - `unfinishedBugs(nightId)`.
3. **`src/omega/bug-workflow.ts`**: builds the Omega workflow for one bug. Steps in order: `triage`, `reproduce`, `verify`, `locate`, `fix`, `publish`. Each step calls an injected function (`StepFns`), records the resulting state in the ledger, and returns its result for the next step. A step may return "stop with reason", which moves the bug to `stopped` and ends the workflow. Checkpoints are saved to the ledger in `onEvent`. Export `runBug` and `resumeBug`.
4. **`src/omega/effects.ts`**: `runEffectOnce(journal, { taskId, stepId, handler })`, a thin wrapper over `runOmegaDurableTaskEpoch` with one `activity` step. The `publish` step will use it to push and open PRs later. The journal lives at `.omega/journal.sqlite`.
5. **`src/night-runner.ts`**: `runNight({ target, baseSha, bugs, steps, ledgerPath, journalPath, log })`. It opens the ledger, starts or resumes the night, enqueues the bugs, resumes unfinished bugs from their checkpoints first, then runs the rest one at a time. One bug throwing an error stops that bug with the reason; the night goes on.
6. **Run log:** every line goes to stdout and to `runs/<night-id>/night-shift.log`. The night id is `<YYYY-MM-DD>-<owner>-<repo>` from the night's start time. The runs folder is configurable, so tests write to a temp dir and never into `runs/`.
7. **`src/night.ts`**: add an optional `--demo <n>` argument that runs `n` fake bugs (ids `demo-1` … `demo-n`) with stub steps that wait about 2 seconds each and succeed. Base commit `demo`. Running it twice resumes instead of starting over. This is for watching the backbone work; it is not used in tests.
8. **The pull-the-plug test, `test/pull-the-plug.test.ts`.** Use a fixture script in `test/fixtures/` that runs a night with 3 fake bugs. Its stub steps append one line per call to an `effects.jsonl` file, and its `publish` step uses `runEffectOnce`. The fixture can be told to hang at a given step of a given bug. Scenarios, each in a fresh temp dir:
   - **Kill mid-step:** hang at `fix` of bug 2; wait until the ledger shows bug 2 at `located`; `SIGKILL` the child; run the night again in-process. Assert:
     - bug 1's steps ran exactly once;
     - bug 2's `triage` to `locate` ran once and `fix` ran twice;
     - all 3 bugs end at `pr_open`, since there is no gate yet.
   - **Kill right after the effect:** the fixture kills itself immediately after bug 1's publish effect succeeds, before the checkpoint is saved. Rerun. Assert the publish effect appears exactly once in `effects.jsonl`.
   - **Resume keeps the base commit:** a second run with a different `baseSha` for the same target reuses the first night's base commit.
9. Unit tests for `states.ts`, the ledger functions (including refusals) and `effects.ts`. Coverage on `src/` above 80%.
10. **Docs:** tick "Omega workflow with the bug states" and "Timestamped log" in `docs/TASKS.md`. Add a decision to `docs/DECISIONS.md` if you choose something others need to know (for example, keeping checkpoints in our ledger instead of Omega's own workflow run store).

## Rules for this task

- Don't open, print or copy `.env`.
- Don't change `ci.yml`, `sonar-project.properties` or the coverage thresholds.
- Plain functions, small modules, no classes of our own. Every wait in tests has a timeout, so a broken test fails instead of hanging CI.
- Spawn the fixture with `process.execPath` and `tsx`'s loader, so it works in CI the same as locally.

## Done when

- `npm run lint && npm test` pass on Node 22, with coverage above 80%.
- The pull-the-plug test passes 5 runs in a row: `for i in 1 2 3 4 5; do npx vitest run test/pull-the-plug.test.ts || break; done`.
- `npm run night -- --target octocat/hello-world --demo 3`, killed with Ctrl+C partway and run again, finishes the remaining bugs without redoing finished steps, and the log shows that.
- Everything is committed on `feat/omega-core`.

Finish by listing the files you created, the commands you ran with their results, and anything in the Omega API that did not match the facts above.
