# Task 04: locate, fix, publish, and the SonarQube gate lane

Read `AGENTS.md`, `docs/ARCHITECTURE.md` (sections 2–9) and `docs/DECISIONS.md`. Then read the existing code in `src/` and `test/`: tasks 02 and 03 built the ledger, the per-bug Omega workflow, `runEffectOnce`, the target layer (`ensureClone`, `ensureWorktree`, `ensureEnv`, `hs-test`, `runTests`), the Tirion runner and the triage, reproduce and verify steps. Keep their style.

## Goal

The full loop on the black fork: a verified bug is located (bisect), fixed by Tirion, checked, pushed as a branch, opened as a PR into the fork's `main`, and gated by CI plus SonarQube. A failed gate goes back to Tirion with SonarQube's findings, up to 3 rounds. A passing PR ends at `ready_for_review`. **Nothing is ever merged by the crew.**

## Work on a branch

Create `feat/full-loop` from the latest `main`. Commit there. **Do not push this repo's branch and do not open a pull request in `ayushks1ngh/nightshift`.** In the manual check, the crew itself may push to and open PRs on `ayushks1ngh/black` only.

## Hard rule: never touch upstream, not even by mention

Nothing the crew writes to GitHub may contain the strings `psf/black#`, `github.com/psf/black/issues/` or `github.com/psf/black/pull/`. This covers PR titles, bodies, comments, commit messages and branch names. GitHub turns such text into a visible cross-reference on the real upstream issue. Refer to upstream issues as plain text, for example `upstream issue 4177`.

Add one function, `assertNoUpstreamMention(text)`, that throws if the text contains any of those strings. Call it on every title, body, comment and commit message before it is sent, and give it tests.

## What to build

### 1. Baseline per night: `src/target/baseline.ts`
After `ensureEnv`, run the full suite once at the base commit, in a clean worktree, with a 15-minute limit. Store in the ledger:
- the passed, failed and skipped counts;
- the ids of tests that already fail at the base.

Do this once per night: a resumed night reuses it. If the baseline cannot run, the night stops with a clear reason.

### 2. `hs-test` isolation
Set `BLACK_CACHE_DIR` and `XDG_CACHE_HOME` to a per-run temp dir inside `hs-test`, so a cache written by one commit's code is never read by another's. Bisect depends on this.

### 3. Locator: `src/roles/locator.ts`
Plain code.
- **Finding a known-good point:** list release tags matching `^\d+\.\d+(\.\d+)?$`, newest first, and try at most 6. For each, make a separate worktree `.omega/worktrees/<night>/<bug>-bisect` at the tag, copy the frozen test file in, and run it with `hs-test` pointed at that worktree. The first tag where the test **passes** is the good point. If none passes, return `{ skipped: true, reason: "not a regression: fails at <oldest tag tried>" }`.
- **Bisecting:** otherwise run `git bisect start <base> <goodTag>` and `git bisect run <script>`. The script copies the frozen test in, runs it, and exits:
  - `0` when the test passes;
  - `1` when it fails with the frozen `expectedSymptom`;
  - `125` otherwise (cannot run, or a different failure).

  The total time limit is 20 minutes. Record the culprit sha, subject, author name, date and the bisect log in the ledger. Always run `git bisect reset` and remove the bisect worktree, including after errors and on resume.
- Old commits may need different dependencies. If the test cannot even import black at a commit, that is `125`, never `1`.

### 4. Fixer: `src/roles/fixer.ts` and `src/tirion/prompts/fix.md`, `schemas/fix.json`
Tirion, same session id as the bug's reproduce step. The prompt holds:
- the untrusted report, delimited as in task 03;
- the frozen test path and its failure output;
- the culprit commit's subject and diff (truncated to 300 lines) when located.

The rules in the prompt:
- change files under `src/` only;
- never edit, delete or skip any test, and never touch `tests/`, CI or config files;
- run `./hs-test <frozen test>`, then `./hs-test tests`.

The answer is `{ summary, filesChanged }`.

After Tirion returns, plain code checks **all** of these:
- the frozen test's sha256 is unchanged;
- every changed path is under `src/`;
- the frozen test passes;
- the full suite has no failures beyond the baseline's;
- the passed count is not lower than the baseline's.

On failure, it resumes the same session with the exact reason, at most 2 more times, then stops the bug. On success, it commits the fix on `hindsight/<night>/<bug>` with a message that passes `assertNoUpstreamMention`, author `Hindsight <hindsight@users.noreply.github.com>`, and moves the bug to `fixed`.

### 5. Publisher: `src/roles/publisher.ts`
- **Token and loading:** `GITHUB_TOKEN` must be set. Load `.env` with Node's `process.loadEnvFile` when the file exists, at startup in `night.ts`. Never log the token. Pass it to git as an `http.extraheader` through `git -c`, never in a remote URL or a file.
- **Push:** push `hindsight/<night>/<bug>` (`bugBranch(nightId, bugId)`) to `origin` with `--force-with-lease`, through `runEffectOnce` with step id `push-<round>`.
- **Open the PR:** first look up an open PR for head `ayushks1ngh:hindsight/<night>/<bug>`. If there is none, create one into `main` through `runEffectOnce` with step id `open-pr`.
  - Title: `Hindsight: <bug title>`.
  - Body: the triage reason, the frozen test, the culprit (sha and subject, or "not a regression"), the fix summary, and plain text `upstream issue <n>`, with no link.
  - Then move the bug to `pr_open` and store the PR number.
- **The gap from task 02:** if `runEffectOnce` fails because a previous attempt's claim is still held (the crew died mid-effect), do **not** stop the bug. Leave it in its state and mark it `deferred_until` the lease expiry; the night runner retries deferred bugs after the rest of the queue. Use a 3-minute `claimLeaseMs` for push and open-PR; the existing-PR lookup prevents duplicates. Test this case.

### 6. Gate lane: `src/lanes/gate.ts`
Plain code, polling every 30 seconds, for every bug at `pr_open`:
1. **Wait for CI.** Wait for the `hindsight-ci` workflow run on the PR's head sha to complete (GitHub Actions REST API), up to 40 minutes. On a timeout, stop the bug with `CI timed out`.
2. **CI failed:** move to `gate_failed` with the failed job's name and the last 80 lines of its log.
3. **CI passed:** poll `GET https://sonarcloud.io/api/qualitygates/project_status?projectKey=ayushks1ngh_black&pullRequest=<n>` with `SONAR_TOKEN` as basic-auth user, until the PR's latest analysis is for the head sha (check `api/project_pull_requests/list`), for up to 15 minutes.
   - **`OK`:** move to `gate_passed`, then `ready_for_review`. Post one PR comment on the fork, through `runEffectOnce`, with the gate result and the conditions table.
   - **`ERROR`:** move to `gate_failed`, recording the failed conditions, the new issues from `api/issues/search?componentKeys=ayushks1ngh_black&pullRequest=<n>&resolved=false`, and uncovered new lines if available.
4. **A `gate_failed` bug** goes back to the Fixer in the work lane with those findings as the reason, in the same Tirion session. After its checks pass, it is pushed with the next `push-<round>`. This is round 2, then 3. After round 3 fails, stop the bug with `gate failed 3 times`.

The night runner alternates: after each work-lane bug, it does one non-blocking gate pass. When the work queue is empty, it keeps polling the gate lane until every PR is final or the gate time limits expire.

### 7. Sonar MCP for Tirion (optional, only if cheap)
If the user-level Tirion settings already contain an MCP server named `sonarqube_ci`, the Tirion runner passes `SONARQUBE_TOKEN` (from `SONAR_TOKEN`) in Tirion's environment, so Tirion can read findings itself. Otherwise the findings in the prompt are enough. Never pass `GITHUB_TOKEN`.

### 8. Tests
Fakes only, as in task 03, for:
- the bisect exit-code mapping, and the good-tag search;
- the fixer checks, one test per rule;
- `assertNoUpstreamMention`;
- the publisher with a fake GitHub API: lookup, create, an existing PR, and the deferred-claim case;
- the gate lane with fake GitHub and SonarQube APIs: CI fail, gate OK, gate ERROR → round 2, three failures → stop, the timeouts.

Also extend the pull-the-plug test: kill during `open-pr` and rerun, and there is exactly one PR in the fake API. Coverage on `src/` stays above 80%.

### 9. Docs
- Update `ARCHITECTURE.md` where the design changed (baseline, deferred effects, the upstream-mention rule).
- Add the decisions to `DECISIONS.md`.
- Add rule 11 to `AGENTS.md`: never write `psf/black#` or upstream issue links anywhere on GitHub.
- Tick the Locator, Fixer, Publisher and gate-lane items in `TASKS.md`.

## Rules for this task

- Never open, print or copy `.env` yourself. The code loads it at runtime.
- Never merge any PR. Never push to any `main`. Never write to `psf/black` or `ayushks1ngh/nightshift` on GitHub.
- Don't change `ci.yml`, `sonar-project.properties` or coverage thresholds.

## Done when

- `npm run lint && npm test` pass with coverage above 80%; the pull-the-plug tests pass 3 runs in a row.
- Everything is committed on `feat/full-loop`. The reviewer runs the real end-to-end night.

Finish with the files changed, commands run and results, and anything in Omega, Tirion, GitHub or SonarQube that behaved differently from this prompt.

## Also in this task

- Tick "Reproducer + Verifier working on one real bug" in `docs/TASKS.md`. The reviewer's real night on 20 Dec verified and froze a reproduction for upstream issue 5691.
- `GITHUB_TOKEN` may not be set on this machine yet. Build and test everything with fakes; the reviewer runs the real night once the token exists.
- Let the fix step accept a valid answer from an `incomplete` Tirion run, as reproduce does since task 03d. Whether the fix works is still decided only by the fixer's checks in code.
