# Decisions

Why things are the way they are. Newest at the bottom. To change a decision, add a new entry that replaces it; don't edit the old one.

Format: **Decision**, then why, then what we gave up.

---

## D1. Build Hindsight: bug reports to proof (19 Dec 2026)

**Decision:** The crew turns open bug reports into a failing test, a culprit commit and a SonarQube-passed fix.

**Why:**
- It saves engineers the slowest part of a bug, getting it to reproduce, and stays useful even when the fix fails.
- Every result is checked by running code (the test fails before, passes after), not by a model's opinion.
- It makes the SonarQube gate do real work: a fix adds new code, and the gate requires that code to be tested.
- Of about 335 public entries we found on 18 Dec, about half fix SonarQube warnings; about 5 work on bug reports.

**Gave up:** Two runners-up: an accessibility clean-up crew (easier, but GitHub and Deque already do it) and a Kubernetes Ingress NGINX to Gateway API migrator (an empty niche, but harder to set up and SonarQube barely checks YAML). The full comparison is in the team's local research report, not in this repo.

## D2. Live bugs are the product; history is only the backtest (19 Dec 2026)

**Decision:** The crew works on currently open bug reports. Replaying past bugs is used only to measure accuracy, with the maintainers' own tests as a hidden answer key.

**Why:** Replaying history as the product looks like a staged demo, which the rules disqualify, and no team needs last year's bugs fixed. A backtest is what earns trust before a team lets the crew loose.

**Gave up:** A demo built entirely on bugs with known answers, which would have been more predictable.

## D3. A person approves every merge (19 Dec 2026)

**Decision:** The crew prepares the pull request and SonarQube decides whether it is eligible; a person merges.

**Why:** No senior engineer lets a bot merge behaviour changes to `main` overnight. The rules require that nothing merges until SonarQube passes, not that the bot merges.

**Gave up:** A "fully autonomous merge" headline.

## D4. Work on a fork, never on the real project (19 Dec 2026)

**Decision:** The target is our fork. The crew never opens issues, comments or pull requests on the upstream project.

**Why:** Maintainers are already flooded with AI-written pull requests. We will not add to that.

**Gave up:** Upstream merges as proof of usefulness.

## D5. No Vortex: SonarQube MCP plus the pull-request gate (17 Dec 2026)

**Decision:** Tirion reads SonarQube findings through the SonarQube MCP server with a user token; the crew polls the PR quality gate through the web API.

**Why:** Vortex needs a paid SonarQube plan, and Sonar confirmed participants don't get it ([tirion discussion #4](https://github.com/tirioncode/tirion/discussions/4)). Sonar's maintainer recommended this setup instead.

**Gave up:** Vortex's in-agent checking before a task finishes.

## D6. Keep the default quality gate (19 Dec 2026)

**Decision:** Both SonarQube projects keep the default "Sonar way" gate.

**Why:** Rule 5 says the event's gate cannot be changed or weakened. Switching even to the stricter "Sonar way for agentic AI" gate is a change. We will ask the organisers on Discord before considering it.

**Gave up:** For now, the stricter gate as a show of rigour.

## D7. SonarQube analysis runs in GitHub Actions (19 Dec 2026)

**Decision:** Use the SonarScanner in CI with coverage upload, not automatic analysis.

**Why:** Automatic analysis cannot import coverage, so the default gate's coverage condition on new code would mean little. With coverage, a fix without a test fails the gate, which is what we want.

**Gave up:** Zero-setup automatic analysis.

## D8. Plain code checks, models only for judgement (19 Dec 2026)

**Decision:** Running tests, matching the failure to the report, bisecting, counting tests, opening PRs and reading the gate are plain code. Models are used for triage, writing tests and fixes, and the report summary.

**Why:** A model checking its own work can talk itself into a pass. Running code can't.

**Gave up:** Some flexibility, such as letting an agent decide a slightly different failure "counts".

## D9. TypeScript on Node 22, Omega packages only from `@future-agi` (17 Dec 2026)

**Decision:** The crew is TypeScript on Node 22 (pinned in `.nvmrc`), using `@future-agi/omega-core`, `-sdk` and `-memory` at 1.5.0 or later.

**Why:** Omega needs Node 22.18 or later. Omega's cookbook imports `@omega/core`, which on npm belongs to an unrelated package; 1.5.0 fixes a related security bug in 1.4.2.

**Gave up:** Nothing significant.

## D10. Tirion writes the code (17 Dec 2026)

**Decision:** Tirion is the main tool that builds this repo, and the only tool that edits the target's code at night. Other AI tools used are listed in the README.

**Why:** Hackathon rule. It also makes "Tirion is central" true, which Sonar's judges score.

**Gave up:** Using whichever coding assistant each person prefers for the crew's code.

## D11. Read bugs from the real project, propose fixes on our fork (19 Dec 2026)

**Decision:** The Dispatcher reads open issues from the upstream project, read-only. Fixes go as PRs into our fork's default branch, which is synced with upstream and frozen at the start of each night.

**Why:** Forks have issues turned off, so the bugs only exist upstream. Freezing the base keeps a night's results consistent and resumable.

**Gave up:** Picking up bugs reported during the night.

## D12. Two lanes: work and gate (19 Dec 2026)

**Decision:** One lane runs bugs through Tirion one at a time; a second lane polls CI and the SonarQube gate for all open PRs. A failed gate sends the bug back to the work lane.

**Why:** CI plus SonarQube takes minutes per PR. Waiting in line would leave Tirion idle for much of the night.

**Gave up:** The simplicity of one bug start to finish at a time.

## D13. Bug reports are untrusted input (19 Dec 2026)

**Decision:** Report text goes to models as marked data. Tirion runs in its sandbox with no GitHub token; only plain code pushes and opens PRs.

**Why:** Anyone can write a bug report, and Tirion can run shell commands. A report must not be able to steer the agent or reach our secrets.

**Gave up:** Letting Tirion open PRs itself with `tirion pr`.

## D14. The reproduction test is frozen once verified (19 Dec 2026)

**Decision:** After the Verifier accepts a reproduction test, its hash is recorded, and any later change to it stops the bug.

**Why:** Otherwise the Fixer could make the bug "go away" by weakening the test.

**Gave up:** Letting the Fixer improve a clumsy test.

## D15. Host environment first, Docker only if needed (19 Dec 2026)

**Decision:** The target's tests run in a per-target environment on the host (a venv or `node_modules`), through one `./hs-test` wrapper that Tirion and the checks share.

**Why:** It is quicker to build, and running Docker from inside Tirion's sandbox is unproven.

**Gave up:** Full isolation, until a target needs it.

## D16. Bisect skips commits that cannot run the test (19 Dec 2026)

**Decision:** The bisect wrapper says "good" only when the test passes, "bad" only when it fails with the reported symptom, and "skip" otherwise.

**Why:** A test written for today's code often cannot run on old commits. Counting that as "bad" would blame the wrong commit.

**Gave up:** Nothing; some bugs will end without a culprit, which is reported honestly.

## D17. Workflow checkpoints live in our night ledger (20 Dec 2026)

**Decision:** Each bug's latest Omega workflow checkpoint is saved in `.omega/night.sqlite` next to the bug's state, from the runner's `onEvent` handler on `workflow.checkpointed`. We do not use Omega's own workflow run store. Every Omega tool step re-checks the ledger before recording a state, so the step that re-runs after a crash records nothing twice.

**Why:** One file holds everything a restart needs (night, base commit, queue, states, checkpoints) and one transaction model. The runner awaits `onEvent`, so a checkpoint is stored before the next step starts. Omega warns `OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT` once per process; that is expected, because our steps are safe to run twice and outside effects go through the journal (D18).

**Gave up:** Omega's run history views and approval queues, which we don't use.

## D18. Outside effects: one journal epoch per attempt (20 Dec 2026)

**Decision:** `runEffectOnce` runs an effect as one `activity` step in `.omega/journal.sqlite`. After a failed attempt, the next attempt uses a new epoch (`open-pr`, `open-pr#2`, ...), because Omega refuses to restart a failed step in the same epoch. The handler always gets the same key, `<task id>/<step id>`, so a retry can look up what an earlier attempt did.

**Why:** A succeeded effect is replayed, never repeated, and a failed one can still be retried. If the crew dies *during* an effect, Omega's claim blocks a rerun for 10 minutes (the claim lease); after that the step can run again. This errs towards "no duplicate PR", which is why the Publisher also looks up an existing PR before opening one.

**Gave up:** Instant retry of an effect interrupted mid-call.

## D19. A night stays open until every bug is final; the demo keeps its own state (20 Dec 2026)

**Decision:** A night is marked finished only when every bug is `ready_for_review` or `stopped`. Until then, every `npm run night` for that target resumes it, with its first base commit. A second night for the same target on the same day gets the id `<date>-<owner>-<repo>-2`. `--demo` keeps its ledger, journal and run log under `.omega/demo/`, not `.omega/` and `runs/`.

**Why:** Bugs at `pr_open` still need the gate lane, so the night is not done. Demo runs must never resume, block or pollute a real night or the evidence in `runs/`.

**Gave up:** Demo logs in `runs/`.

## D20. Target: psf/black, with eemeli/yaml as a later second lane (20 Dec 2026)

**Decision:** The crew's main target is `psf/black`, the Python code formatter, worked on our fork. `eemeli/yaml` (TypeScript) is added as a second live lane only once black works end to end.

**Why:** On 20 Dec, black had 31 open bugs labelled `T: bug` (25 with code samples) and 92 labelled bugs closed in 2026, so it supplies both a live queue and a large backtest. Its bug reports carry exact input code, and its tests are data-driven case files. It is pure Python and well known. Other candidates were inactive (arrow, pyyaml), had few open bugs (rich, sqlglot, zod, markdown-it-py), or had a weak backtest (dateutil, date-fns). Counts are from the GitHub API; test-suite time was not yet measured.

**Gave up:** A TypeScript-only crew and target. Black's remaining open bugs skew hard, so the live fix rate may be low; the backtest carries the scorecard.

## D21. Triage runs on Tirion (20 Dec 2026)

**Decision:** Triage is a read-only Tirion turn with an output schema (`kind`, `reason`, `area`, `question`), in its own session `hs-<night>-<bug>-triage`, instead of an Omega agent with its own model. This replaces the "Omega agent (model)" kind for Triage in `ARCHITECTURE.md` section 2.

**Why:** The whole crew then needs one model login, Tirion's, and no separate model key or provider choice for Omega agents. Triage can also read black's source in the worktree to judge a report. Plain code still decides everything after the verdict: anything but `bug` stops the bug with the kind in its reason.

**Gave up:** A cheaper, smaller model for triage, and a triage step that cannot touch files at all: "read-only" is an instruction in the prompt, and the Verifier's new-file-only check is what catches stray edits.

## D22. `allow-and-record` without `--allow-network` replaces `fail-on-ask` (20 Dec 2026)

**Decision:** Tirion runs with `--prompt-permission-mode allow-and-record` and no `--allow-network`.

**Why:** With `fail-on-ask`, the first ordinary approval (running `./hs-test`, writing the test file) fails the whole run, so a reproduction can never be written unattended. `allow-and-record` allows each such local request once and records it in the result (we count them per run), while Tirion still refuses network requests without `--allow-network` and refuses requests only a person may approve. The real safety lines stay elsewhere: no tokens in Tirion's environment (only `HOME`, `PATH`, `LANG`), Tirion's own sandbox, the report fenced as untrusted data, and plain-code checks on the result.

**Gave up:** A run that stops on any request we did not foresee. Tirion may now take local actions we did not list; the permission count and the session log show what it did.

## D23. A reproduction is one new file, and nothing else (20 Dec 2026)

**Decision:** The Reproducer may add exactly one file, `tests/hindsight/test_<bug id with - as _>.py`. The Verifier accepts it only if, against the base, that file is the only change (committed, staged, unstaged or untracked), and the test fails (not errors) with the reported symptom and not with an import, syntax, name or fixture error. A rejection goes back to the same Tirion session at most 2 times; the retries already spent are counted from the ledger, so a restart grants no more.

**Why:** A new file can never weaken or delete an existing test (AGENTS.md rule 5), its path is known in advance, so the check is exact, and it freezes cleanly by its sha256 (D14). It also keeps the later Fixer diff apart from the test.

**Gave up:** Adding a case to black's own data-driven test files (`tests/data/cases/`), which is how maintainers would usually write it, and any helper or data file next to the test.

## D24. Tirion launches get their own ledger table (20 Dec 2026)

**Decision:** Each Tirion launch (bug, step, session id, exit code and classification, estimated cost, permission count) is a row in an append-only `tirion_runs` table, not a row in `events`.

**Why:** `events` records state changes and requires a from and to state; a launch is not one, and a bug can have several launches per state (a retry after exit 75, Verifier retries). A separate table sums cost per bug with one query, and the Verifier counts its spent retries from it.

**Gave up:** One timeline table for everything; the report joins two tables instead.

## D25. Tirion answers as fenced JSON, checked by our code (20 Dec 2026)

**Decision:** By default (`answerMode: "fenced"`) Tirion is launched without `--output-schema`. The prompt ends with an instruction to finish the answer with exactly one fenced code block tagged `json` matching the schema, which is shown inline. Our code takes the last such block from `final_text`, parses it and checks it against the same schema file with our own small checker (`src/tirion/schema-check.ts`, the keywords our schemas use), not `ajv`. An unusable answer gets one repair turn in the same session, quoting the exact error; a second failure stops the step, naming the session and the error. Both launches go to `tirion_runs`. `answerMode: "native"` keeps `--output-schema` for providers that support it.

**Why:** The first real night failed at every triage: Tirion on the `claude_code` provider (the Claude plan) has no structured-output support and refuses `--output-schema`. The checker was already in the repo and already checked native answers, so it is less code than adding `ajv`. Validity is still decided by code, never by a model (D8).

**Gave up:** The provider's own guarantee that the answer matches the schema; a malformed answer now costs a repair turn, and a model that fails twice stops the bug.

## D26. A bug's branch is named after the night too (20 Dec 2026)

**Decision:** The branch for a bug's work is `hindsight/<night id>/<bug id>` (`bugBranch(nightId, bugId)`), not `hindsight/<bug id>`. A rerun of the same night reuses its worktree and branch; a later night gets its own.

**Why:** A second night on the same day failed for every bug: git refuses to check out a branch that another worktree (the first night's) already holds.

**Gave up:** One branch, and one fork PR, per bug across nights; a bug taken up again on a later night opens a new PR from its new branch.

## D27. A reproduction is confirmed with `hs-expect-fail`, and an `incomplete` run's valid answer is used (20 Dec 2026)

**Decision:** Each worktree gets a second wrapper, `hs-expect-fail`, next to `hs-test` (also in `info/exclude`). It runs `hs-test` with its arguments, prints the output, and exits 0 when pytest exited 1 (the bug reproduces), 1 when pytest exited 0, and 2 with a one-line reason otherwise. The reproduce and retry prompts tell Tirion to make `./hs-expect-fail <test>` its last command, unpiped, and to see it exit 0. Separately, with `acceptIncomplete` the runner returns a schema-valid fenced answer from a run that exited non-zero as `incomplete`, marked `incomplete: true` and logged; any other non-zero exit still throws, and an invalid answer gets no repair turn. The reproduce and verify (retry) steps use it, and the fix step will; triage never does. A `verify` launch that ended `incomplete` counts as a spent retry.

**Why:** Tirion's completion check treats a task whose last check command still fails as unfinished. For a reproduction, a failing test is the goal, so the first real night's reproduce of black 5691 ended `incomplete` with a good answer thrown away. Taking that answer is safe because the Verifier decides by running the test (D8); a triage verdict has no such check.

**Gave up:** Treating every non-zero Tirion exit as a failure; a run Tirion itself calls unfinished can now move a bug on, but only into the Verifier.

## D28. Nothing the crew writes to GitHub mentions upstream (20 Dec 2026)

**Decision:** No PR title, body, comment, commit message or branch name may contain `psf/black#`, `github.com/psf/black/issues/` or `github.com/psf/black/pull/`. `assertNoUpstreamMention` (`src/github/mentions.ts`) throws on any of them and runs on every one of those before it is sent, inside `createPr`, `createComment`, `commitPaths` and `pushBranch`. Text we did not write (a report title, Tirion's fix summary, the triage reason) is first rewritten by `scrubUpstreamMentions` to plain `upstream issue <n>`, and `@` mentions are broken, so a bug never stops just because its report linked itself. Upstream issues are named as plain text, `upstream issue 5691`. AGENTS.md rule 11.

**Why:** GitHub turns those strings into a visible cross-reference on the real upstream issue, which is writing to upstream (D4) in all but name.

**Gave up:** Clickable links from our PRs to the reports they fix.

## D29. The Fixer is judged against a baseline of the full suite at the base (20 Dec 2026)

**Decision:** Once per base commit, after the environment is built, the full suite runs in a clean detached worktree (15-minute limit) and its passed, failed and skipped counts and failing test ids go into the ledger's `baselines` table. A fix passes only if: the frozen test's sha256 is unchanged; every other changed path is under `src/` (and something there changed); the frozen test passes; the full suite has no failed or errored test outside the baseline's failing ids; and the passed count is not lower than the baseline's. A rejection quotes the exact reason back to the same Tirion session at most 2 more times per round; the tries already spent are counted from `tirion_runs` (`fix-<round>` rows), so a restart grants no more. An accepted fix is committed on `hindsight/<night>/<bug>` as Hindsight. If the baseline cannot run, the night stops.

**Why:** "Full suite green" is wrong for a project with tests that already fail or are flaky at the base; comparing to the base is what "no new failures" means. Keying by base commit makes a resumed night reuse it.

**Gave up:** 15 minutes at the start of a new night, and catching a fix that turns a test that already failed into a different failure.

## D30. An effect still claimed by a dead run defers the bug (20 Dec 2026)

**Decision:** When `runEffectOnce` is refused because an earlier attempt's claim is still held (the crew died mid-effect), it throws `EffectClaimedError` with the lease's end. The workflow step that hit it marks the bug `deferred_until` that time, without changing its state, and does not keep the failed checkpoint. The night runner retries deferred bugs after the rest of the queue, waiting for their time when nothing else is left. Push, open-PR and the gate comment use a 3-minute `claimLeaseMs`; open-PR looks up an open PR for the branch before the effect and again inside it.

**Why:** This closes the gap left in D18: stopping the bug would throw away a verified fix because the crew crashed at the wrong second. Three minutes is longer than any one push or API call, and the lookup makes a takeover after the lease safe.

**Gave up:** An immediate retry after a crash during an effect.

## D31. The Locator searches release tags and never installs old dependencies (20 Dec 2026)

**Decision:** The Locator tries release tags matching `^\d+\.\d+(\.\d+)?$`, newest first, at most 6, in a detached worktree `<night>/<bug>-bisect`, with the frozen test copied in. The first tag where the test passes is the good point; if none passes, the bug is "not a regression: fails at <oldest tag tried>" and the bug stays `verified`. Otherwise `git bisect run` between the base and that tag, 20 minutes in all, with a script that runs `src/roles/bisect-step.ts`: exit 0 when the test passes, 1 when it fails with the frozen symptom, 125 otherwise. Every commit is tested in the night's environment, with no per-commit install; a commit whose own `black` cannot be imported, or whose test cannot run, is a skip (D16). A Locator error never stops a bug: the culprit is extra evidence. This replaces the per-commit install in `ARCHITECTURE.md` section 8.

**Why:** Installs per commit would cost minutes each and need the network; most regressions in black are recent enough to run in today's environment, and a skip is the honest answer when they are not.

**Gave up:** Culprits for regressions old enough to need other dependencies.

## D32. Steps keep what later steps need in a `bug_notes` table; a gate round runs outside the workflow (20 Dec 2026)

**Decision:** The verified reproduction, the Locator's result, the fix answer, the pushed head and the gate findings are rows in `bug_notes` (night, bug, key). A failed gate's round is not a new Omega workflow: the night runner runs the fix step (from `gate_failed`) and then the publish step (from `fixed`), chosen by the bug's state in the ledger, in the bug's Tirion session. Round `r` records its Tirion launches as `fix-<r>`, pushes as `push-<r>`, and must change something since the commit the gate failed on.

**Why:** The bug's workflow has finished by the time a gate fails, and Omega's checkpoint holds the first round's step outputs. Deciding by state is safe to run twice, like every step.

**Gave up:** Omega checkpoints for gate rounds; a crash mid-round re-runs that round's step, which is safe.

## D33. The gate is read only for an analysis of the PR's head (20 Dec 2026)

**Decision:** The Gatekeeper waits up to 40 minutes after a push for the `hindsight-ci` run on the head commit. A failed run becomes findings (the failed job's name and the last 80 lines of its log). After CI passes, it polls `api/project_pull_requests/list` for up to 15 minutes until the PR's analysis is of the head: the same commit, or dated after the passing CI run started, since a `pull_request` run analyses GitHub's merge commit. Only then does it read `api/qualitygates/project_status`: `OK` goes to `gate_passed`, one journaled comment, then `ready_for_review`; `ERROR` goes to `gate_failed` with the failed conditions, the new issues and the new-code coverage. An API error waits for the next pass until both time limits are over.

**Why:** Reading the gate before the new analysis lands would report the previous round's result.

**Gave up:** A faster pass that trusts whatever gate status is there.

## D34. No SonarQube MCP in Tirion for now (20 Dec 2026)

**Decision:** The Tirion runner does not pass `SONARQUBE_TOKEN`: the user-level Tirion settings on the crew's machine have no `sonarqube_ci` MCP server yet. The gate findings in the fix prompt are what Tirion gets. Tirion's environment stays `HOME`, `PATH` and `LANG`.

**Why:** Task 04 asked for it only if it was cheap, and it is not wired on this machine; findings in the prompt are enough to act on.

**Gave up:** Tirion looking up rule descriptions and more issue detail itself.

## D35. The Locator reads the culprit from bisect refs, and runs git in a controlled environment (20 Dec 2026)

**Decision:** After `git bisect run`, the culprit is `refs/bisect/bad`, and only when it is the one commit left that no `refs/bisect/good-*` reaches (`git rev-list bad --not <goods>` lists exactly one commit). The exit code and stdout of `git bisect run` only go into the reason when nothing is located. The Locator's git calls get `gitEnv()`: no secrets, no inherited `GIT_*` variables, `GIT_CONFIG_NOSYSTEM=1`, plus an explicit `-c user.name/-c user.email`. The bisect script is run as `sh <script>`.

**Why:** The Locator test passed locally (git 2.43) and failed in GitHub Actions with `located: false`. Parsing `<sha> is the first bad commit` from human-readable output, and trusting the exit code, depend on the git version; the other machine-dependent inputs (inherited `GIT_DIR` from a hook, system config, a missing identity, a `noexec` mount) are removed at the same time.

**Gave up:** Parsing `git bisect run` output, which is cheaper but not stable across git versions.

## D36. A backtest bug is worked in a workspace with no history (21 Dec 2026)

**Decision:** Each backtest bug gets `.omega/backtest/<night>/<bug>/work`, built with `git archive <base>` and `tar -x`, then `git init`, add all and one commit. The steps get it through `RealStepDeps.workspace`, and its one commit is the base the Fixer's checks diff against. Locate is skipped (there is nothing to bisect), and so are publish and the gate. The venv is one per base, built by `ensureEnvAt` from a history-free copy of the base, and the baseline is the full suite at that base. A backtest night is a ledger night with target `backtest:<fork>`, so its bugs, Tirion runs and costs stay apart from the live night's.

**Why:** A worktree of our clone carries the whole history, so `git log` or `git show` would hand Tirion the maintainers' fix. With no history and no path into the clone, the only way to the fix is to find it.

**Gave up:** Culprits in backtest results; worktrees, which are cheaper to make.

## D37. The hidden scorer's five verdicts (21 Dec 2026)

**Decision:** After the agent is done with a bug (`fixed` or `stopped`), the scorer builds a second history-free workspace at the base, adds the maintainers' test files from the merge commit, and runs them (the files themselves, or the whole test folder when a data file changed). The tests that fail there and not in the baseline are the oracle; if none fail, the verdict is `invalid oracle`. A test file that cannot be collected at the base counts as failing there. Then our fix's `src/` diff is applied: all pass is `matches maintainers`, any oracle test still failing or a new failure is `differs`, a diff that does not apply or tests that cannot run is `cannot score`, and no accepted fix is `no fix`. Separately, our frozen test is run on the maintainers' real `src/` change: `our test agrees with the real fix: yes/no/n/a`. The match rate is counted over `matches` plus `differs` only, with raw counts next to it.

**Why:** `cannot score` and `invalid oracle` say something about the answer key, not about our fix, so counting them either way would bend the rate. The scorer's files never enter the agent's workspace, and the maintainers' tests never reach Tirion or decide a merge.

**Gave up:** Judging a fix by reading it, or asking a model whether it matches.

## D38. A night with a deadline fills its window (21 Dec 2026)

**Decision:** `--until HH:MM` (the next such local time) or `--hours n` sets the night's deadline. It is stored in `nights.deadline` the first time and kept across restarts, whatever a restart's flags say. The night runner works the live queue first, polls the gate lane, then runs backtest batches of 3 bugs (30 mined, bugs already scored by an earlier backtest night left out), and idles with gate passes until 20 minutes before the deadline. From then on it starts nothing new: the bug or backtest bug that is running finishes or checkpoints. Then it writes the morning report and exits 0. A heartbeat line goes to the log every 10 minutes. The runner records `start`, `resume` and `end` in `night_events`; a `resume` that does not follow an `end` is a resume after a crash.

**Why:** The official run must last at least 6 hours unattended, and a live queue of 10 bugs can be done in less. Backtest bugs are useful work that touches no gate.

**Gave up:** Killing a running step at the deadline; it could leave a half-done effect that the next night would have to clear up.

## D39. Every sort has a compare function; paths sort by code unit (21 Dec 2026)

**Decision:** Every `.sort()` and `.toSorted()` passes a compare function, enforced by `@typescript-eslint/require-array-sort-compare` with `ignoreStringArrays: false` (type-aware lint over `src/` and `test/`, using `tsconfig.test.json`). Paths sort with `byCodeUnit` from `src/order.ts`: plain UTF-16 code-unit order, the same order a bare `.sort()` gave.

**Why:** SonarQube rates a bare sort as a critical reliability bug, and it failed the gate twice (`src/target/git.ts`, then `src/backtest/miner.ts`). `localeCompare` would make the order depend on the machine's locale and differ from git's.

**Gave up:** `localeCompare`; `NOSONAR` or accepting the issue.

## D40. The night pauses when the model quota runs out (21 Dec 2026)

**Decision:** A Tirion run that did not exit 0 and whose result has `claude_limit.resets_at_ms`, or an `error` starting with `quota exhausted`, throws `QuotaExhaustedError` with the reset time (`src/tirion/quota.ts`). `resets in 3h 44m` is parsed only when `claude_limit` is missing; with neither, the crew waits an hour and tries again. The error passes through the bug's workflow unchanged, and the bug keeps its state and checkpoint. The night runner records a `quota_pause` row in the ledger (`quota_pauses`) and logs `model quota exhausted; pausing until <local time>`. It then sleeps until the reset plus 2 minutes, in steps of at most the poll interval, with gate polls (they use no model) and the 10-minute heartbeat going on. After the pause it resumes the same bug first, at the step that failed, with the same session id and `--resume-existing`. A process killed during a pause finds the open row on restart and waits for the stored time. If the resume time is at or after the night's cutoff (20 minutes before the deadline), the night ends at once, writes the morning report and says why there. The report counts the pauses and their minutes.

**Why:** The crew runs on a Claude plan with a rolling 5-hour usage window. On an unattended night, a used-up window must not stop bugs or end the night: the work is still good, and the quota comes back at a known time.

**Gave up:** Stopping the bug with the quota error as its reason; retrying on a timer without reading the reset time; a `quota_pause` kind in `night_events`, whose `CHECK` constraint cannot change in a ledger that already exists.

## D41. The crew honours the target project's own contribution rules (21 Dec 2026)

**Decision:** Each target's `TargetConfig` carries `projectRules`, a short summary of the project's own rules for changes, shown to Tirion between `<project-rules>` tags in the triage, reproduce and fix prompts. For black it is the stability policy: the stable style changes only in the yearly release; a style change goes behind a `Preview` feature in `src/black/mode.py` and is tested with `# flags: --preview` or `Mode(preview=True)`; only crashes, invalid or AST-changing output and unstable formatting may change stable output at once. Triage's `area` is now one of `style`, `crash`, `invalid_output`, `unstable`, `other`, and a request to change the stable style is `not_bug` unless it is an exception. For a `style` bug, `checkFix` also checks, by code, with the target's `preview` rules: the frozen test's text turns preview on (otherwise the rejection is final, as any fix that makes a stable-mode test pass changes stable output, and no try is spent on it), and the suite without the frozen test and without preview tests (ids matching `/preview/i`) has exactly the baseline's results: no baseline failure fixed, and exactly the baseline's passing count plus the preview tests the fix makes pass. Notes from older nights with a free-text `area` are not treated as `style`. The backtest miner keeps a fix PR only if it changes files under the target's `sourceDir` as well as its test folder.

**Why:** The first real backtest (upstream issue 3086) showed both failures: the mined PR only added a test for behaviour already fixed under `--preview`, and Tirion fixed the bug by changing black's stable style, a PR any black maintainer would reject. A fix the project cannot merge is not a fix, however green its tests are.

**Gave up:** Running the suite with preview forced off (black has no switch for it, and patching `Mode` from a test plugin would change what is tested); judging by a model whether a diff changes stable output; checking the reproduction test for preview at verify time (left for later; the fix check catches it at no extra Tirion cost). D44 adds that check.

## D42. Every outside call is retried after a transient error (21 Dec 2026)

**Decision:** One module, `src/net/retry.ts`, runs outside calls through `withRetry`: 5 tries in all, waiting 2 s, then 4–8 s, 8–16 s and so on (doubling with jitter, at most 60 s), or as long as the server's `retry-after` or, with no calls left, `x-ratelimit-reset` asks, at most 15 minutes. Transient means a network error or time-out (Node's codes such as `ECONNRESET`, `ETIMEDOUT`, `EAI_AGAIN`, `fetch failed`, or git's `Could not resolve host`, `early EOF` and the like), HTTP 429, 500, 502, 503 or 504 (`HttpError` keeps the status and the waiting headers, never request headers), or GitHub's secondary rate limit (a 403 with `retry-after` or `x-ratelimit-remaining: 0`). Any other 4xx and a rejected `git push` (`[rejected]`, non-fast-forward, stale info) are never retried. Each retry logs one line, `<call>: try N of 5 failed: <error>; trying again in S s`, into the night's log and counts in the ledger. `request()` in `src/http.ts` retries GET and HEAD only, so every GitHub and SonarQube read (the dispatcher, the miner and the gate's reads included) is covered; writes are retried by their caller, inside their journal effect: the push (pushing the same commit again changes nothing), opening a PR and the gate comment (both look for an existing one first on every try). So a retried effect is still one effect, with one journal step. The clone and both fetches in `ensureClone` are retried too; a clone throws away its partial copy before each try. The clock, sleep and jitter are injected for tests. A loop never retries an error an inner loop already gave up on.

**Why:** The first GitHub request of a real backtest failed with `fetch failed`; GitHub answered normally seconds later, with 4,997 of 5,000 calls left, but the run had already exited. An unattended night of 6 hours or more will meet blips like this.

**Gave up:** Retrying every POST inside `request()` (a create whose answer was lost would be sent twice); retrying the whole bug step (it reruns Tirion and costs quota); a retry library (a few dozen lines, and we need our own log line and ledger counts).

## D43. No outside error ends the night (21 Dec 2026)

**Decision:** The error `withRetry` finally lets go is marked as an outside error (transient or not), and that mark survives the journal effect (the handler's error is the `cause`) and the bug workflow (kept beside a quota error), so the night can tell it from a fault of our own code. A bug whose step failed on a transient outside error after its retries keeps its state and checkpoint and is deferred for 10 minutes (D30's deferral), at most 3 times; the fourth stops it with the error as its reason. Any other error stops the bug, as before; either way the night goes on to the next bug. In the backtest lane the same bug is left unscored for a later batch, at most 3 times. When the live night's filler fails to mine backtest cases, it logs why, records it, answers `"wait"`, and mines again on a batch at least 5 minutes later; `--backtest` alone ends with `backtest: mining past bugs failed: ...`, since it has nothing else to do. A real night's setup (clone and fetch, environment, baseline, reading upstream's bugs) that fails on a transient outside error after its calls' retries is tried again up to 4 times, 5 minutes apart; only then does the night exit non-zero, as it has nothing to work on. Every retry, deferral, stop, mining failure and failed gate check of this kind is a row in the ledger's append-only `outside_errors` table, and the morning report has a line `Outside errors: N call(s) retried, N bug deferral(s), N bug(s) stopped, N mining failure(s), N gate check(s) failed` (or `none`).

**Why:** One blip must cost one bug at most a short wait, never the night. The counts show in the morning how unreliable the outside world was, from saved records.

**Gave up:** A new bug state for "waiting on the network" (the deferral already does it); a kind in `night_events`, whose `CHECK` constraint cannot change in a ledger that already exists; going on with a night whose setup never worked.

## D44. A style bug's test must turn preview on before it is frozen (21 Dec 2026)

**Decision:** When triage's `area` is `style` and the target has `preview` rules, the Verifier reads the reproduction test before running it; if nothing in it matches `preview.testText`, it is rejected with a reason that names `black.Mode(preview=True)` and `# flags: --preview`, and the rejection goes back to Tirion's session through the Verifier's usual retries, so Tirion rewrites the test with preview on before anything is frozen. The D41 check in `checkFix` stays as a second line.

**Why:** On upstream issue 5802 the Verifier froze a stable-mode test for a style bug; only the fix check rejected it, after a fix attempt was spent, and the bug stopped. On the maintainers' real fix, which went behind preview, our frozen test did not pass. A rejection at verify time costs one short retry instead.

**Gave up:** Making the test run itself both ways; leaving it to the fix check alone.

## D45. Triage keeps concrete defects in preview features (21 Dec 2026)

**Decision:** The triage prompt calls a concrete defect in a preview or unstable feature (a crash, wrong output, or unstable output under `--preview`, `--unstable` or a feature such as `string_processing`) a `bug`. Only design discussions or requests about what a preview style should become are `out_of_scope`.

**Why:** Upstream issue 3210 is a concrete wrong output from `string_processing` that the maintainers fixed, and triage dropped it as `out_of_scope` because the prompt put "a design discussion about `--preview` features or `string_processing`" out of scope. Preview features are where black's style fixes go (D41), so their defects are exactly the bugs we can fix.

**Gave up:** Dropping the preview clause entirely (design debates about the future style are still not bugs a test can show).

## D46. A stable-style regression is fixed in the stable style (21 Dec 2026)

**Decision:** Triage's `area` gains `regression`: stable output (without preview) that changed by accident in a recent release, where the report names the release or shows the earlier output. Black's project rules (D41) now list it as an exception: it is fixed in the stable style by restoring the earlier stable output, and the test asserts that output without preview. For a `regression`, the Verifier does not require preview in the test (D44 applies to `style` only), and `checkFix` gets the target's `preview` rules with `regression: true`: the frozen test need not turn preview on, but the rest of the suite, without the frozen test and preview tests, must still have exactly the baseline's results, the same check D41 applies to `style`. `style`, `crash`, `invalid_output`, `unstable` and `other` keep their checks.

**Why:** The backtest showed upstream issue 5802 is a stable-style regression: a change meant for preview (upstream PR 5427) was not gated behind its preview check and changed stable output in 26.10.0. The maintainers fix such regressions in the stable style. D41 treated it as an ordinary style change, required preview, and the fixer check rejected the stable fix, so the bug stopped.

**Gave up:** Telling a regression apart by code (by running the frozen test at the previous release): the Locator already does that for the culprit, but only after the test is frozen, and a regression's test must be written without preview from the start; letting a regression's fix change any other stable output.

## D47. The clone fetches upstream's release tags, read-only (21 Dec 2026)

**Decision:** Every time `ensureClone` sets up or refreshes the target clone, after the branch fetches, it fetches upstream's tags into the local clone only: `git -c credential.helper= -c http.extraHeader= fetch --quiet --no-recurse-submodules --no-tags https://github.com/<upstream>.git +refs/tags/*:refs/tags/*`, an explicit refspec so it takes exactly upstream's tags (`+` follows a tag that moved). It is a public read with no credentials: the environment has no secrets and no `GIT_*` variables (`gitEnv`), `GIT_CONFIG_GLOBAL=/dev/null` and `GIT_CONFIG_NOSYSTEM=1` drop every credential helper, stored header and URL rewrite, and `GIT_TERMINAL_PROMPT=0` stops a prompt. It runs through `withRetry` (D42); when it still fails, the night logs `git: could not fetch release tags from <upstream>, going on without them: ...` and goes on, and the Locator says "no release tag" as before. Tags never go to the fork: nothing pushes them, and the publisher's push now passes `--no-follow-tags`, because the fix branches contain upstream's history, so a `push.followTags` setting on the machine would otherwise send every annotated release tag along. Backtest workspaces get no tags: they are history-free on purpose (D36) and the backtest lane skips the Locator ("the workspace has no history to bisect"), so a tag would have nothing to point at there.

**Why:** The first real night logged `locate: not a regression: no release tag to compare with` for every bug. The fork was created from the default branch only, which drops tags, so the crew could never name the commit that caused a bug, one of its three promised outputs. Upstream has every release tag.

**Gave up:** Pushing the tags to the fork once (a write the crew does not need, and a fork's tags are ours to keep clean); fetching tags with the `upstream` remote's default refspec (`--tags` on a named remote would also follow its config, which a machine can change); ending the night when the tags cannot be fetched (the other two outputs do not need them).

## D48. A new night does not redo what an earlier night already did (21 Dec 2026)

**Decision:** Before a new night queues upstream's open bugs, it looks each one up in the earlier nights of the same target in the ledger and goes by the bug's newest outcome there (the latest night where it left the work lane; `src/roles/history.ts`):

- Its fork PR was merged or closed by a person: done, never queued again. The PR's state is read with the existing GitHub client (`pullState`, a read-only `GET /pulls/<n>` on the fork). When that read fails after its retries, the bug is left out for the night rather than risk a second PR.
- Its PR waits on a person (`pr_open`, `gate_passed`, `ready_for_review`, `gate_failed`): left out. The new night's gate lane also polls earlier nights' bugs still at `pr_open` or `gate_passed`, each in its own night (its notes, events, comment marker and journal keys stay that night's), and the night keeps polling until they are final, as it does for its own. A `gate_failed` bug needs a Fixer round in its own night's work lane, so it is only left out. In practice a finished night has only final bugs (a night finishes only then), so the carry-over matters for ledgers where a night was finished with PRs still open.
- Triage stopped it as `not_bug`, `out_of_scope` or `needs_info`: left out, unless the upstream issue's `updated_at` is later than that stop, which means new information. A `suspicious` triage counts as another reason.
- It stopped for any other reason: left out for 24 hours after it stopped, then queued once more. A night that stops it again is the newest outcome and starts the 24 hours again.

The screen runs before `--limit`, so the limit counts new work. Each bug an earlier night worked on gets one line in the night's log (`not queued: <reason>` or `queued again: <reason>`), and those left out are kept in a new `carried_over` ledger table and listed in the morning report under "Carried over from earlier nights", with where each stands now. A resumed night does none of this: it keeps its queue (D11).

`--fresh` ignores the earlier nights and queues every open bug, for demos. It refuses to run (exit 2) against the default ledger when earlier nights of the target opened PRs, unless `--ledger <path>` names another file. A ledger other than the default gets its journal beside it (`<name>.journal.sqlite`), and its nights' ids carry `scratch-<name>` (`2026-12-21-scratch-demo-ayushks1ngh-black`), so a scratch night never shares a branch, a worktree, a journal key or a comment marker with a real night of the same day.

**Why:** Every `npm run night` after a finished night starts a new night and queued the newest open bugs again. Night 5 opened fork PRs #1 (upstream issue 5691) and #2 (upstream issue 5656), both `ready_for_review`; the next night would have triaged, reproduced and fixed them again and opened duplicate PRs on new branches. Restarts, rehearsals and the demo all start fresh nights.

**Gave up:** Keeping one night open forever (the report, the base commit and the deadline are per night); skipping every bug an earlier night saw (an issue that gains information, or a bug that hit an outside failure, deserves another try); asking GitHub for every bug's PR by branch (the ledger already has the PR number); one retry ever for a stopped bug (the crew's checks improve between nights, and the task says to go by the newest outcome).

## D49. The Locator runs old commits' tests under the night's pytest, with pytest's deprecations ignored, and says when it could not tell (21 Dec 2026)

**Decision:** Every commit the Locator tries (the release tags and each `git bisect run` step) runs the frozen test with `-W ignore::pytest.PytestDeprecationWarning` (`LOCATE_PYTEST_ARGS`), passed through a new optional `pytestArgs` of `runTests`. A skip now carries its reason: the run's `reason` and the telling line of its output (`outputGist`: the last line naming an error, exception or warning), a failed `import black`, a test missing from the report, or a different failure. The log reads `locate: at release <tag> the frozen test cannot run (skip): <reason>`, and the bisect step prints it too. When no tag passes, the result is `not a regression: fails at <tag>` only when the test failed with the symptom at the oldest tag tried; when the oldest tags were skips it is `could not tell: the test could not run at <tags> (<reasons>); it fails with the symptom at <tag>` (`noPassingRelease`). A tag that fails with the symptom is bad, and the search goes on further back, up to `MAX_TAGS`, as before. The PR and the morning report say `not a regression: ...` only for that reason, and `not found (<reason>)` for any other missing culprit (`noCulprit`), where they used to say "not a regression" for every one.

**Why:** On the first night with release tags, black-3802 logged a skip at every release older than 26.12.0 and then "not a regression: fails at 26.3.1", which was false: the test never ran there. Root cause, reproduced on the real clone: the night's environment is built once, for the base, and its open `pytest>=7` resolved to pytest 9.2.0. Releases up to 26.10.1 have a `tests/optional.py` that reads `config.inicfg`, which pytest 9 deprecates with `PytestRemovedIn10Warning`, and black's `filterwarnings = ["error"]` turns that into an INTERNALERROR in `pytest_configure`: pytest exits 3 and writes no JUnit report, so `runTests` said `cannot_run` and `testCommit` returned 125 (skip). Upstream moved off `config.inicfg` after 26.10.1, so only the newest release ran. With the flag, 26.10.1 back to 26.3.1 fail with the same AssertionError as 26.12.0, and the Locator now says, truthfully, "not a regression: fails at 26.3.1". The fallback text "cannot run (skip)" was the skip's ordinary wording, since `RESULT_WORDS` had no entry for 125; it has one now.

**Gave up:** An environment per tag with the tag's own dependencies (minutes of installs per tag, and per bisect step); pinning an older pytest in the night's environment (the base's own tests are meant to run under the base's resolved dependencies); ignoring every `DeprecationWarning` (it would hide black's own warnings from the frozen test); calling a run of skips "not a regression".

## D50. Triage keeps black's own file discovery and configuration logic in scope (21 Dec 2026)

**Decision:** The triage prompt calls a defect in black's own logic for discovering files, applying include, exclude, `extend-exclude`, `force-exclude` and `.gitignore` rules, or reading its configuration a `bug` when a test with temporary files and directories can show it, and names `gen_python_files` and `_path_is_ignored` in `src/black/files.py` as examples. `out_of_scope` is now for problems that depend on a particular operating system, editor or editor plugin, CI service, way of installing or packaging black, or concurrency, plus preview design discussions (D45). "File systems" as a blanket category is gone.

**Why:** On the same night triage put upstream issue 3694 (`.gitignore` patterns with a trailing slash don't exclude directories) out of scope as "file discovery". That is black's own code, and a test with a temporary directory reproduces it.

**Gave up:** Listing each in-scope function (the prompt names examples, and triage may read black's source).

## D51. A Tirion run's cost is its own turn, not its session's running total (21 Dec 2026)

**Decision:** `parseTirionResult` reads a run's own cost from `usage.turn.estimated_usd_micros` and the session's running total from `usage.session.estimated_usd_micros`, and `recordTirionRun` keeps both. When a result has no `turn`, the run's cost is the session total less the session total recorded by the session's latest earlier run (never below 0), or the session total for the session's first run. Each `tirion_runs` row says how its cost was found in a new `cost_basis` column (`turn`, `session_diff`, `session_total`, or `none` when Tirion reported no cost), next to a new `session_cost_usd_micros`. Opening a ledger from before this corrects its rows once (`src/ledger/cost-migration.ts`): each row without a `cost_basis` held its session's total, which moves to `session_cost_usd_micros`, and its cost becomes the difference from the previous row of the same session in time order (`at`, then id), never below 0. The append-only trigger is lifted for that one update, inside its transaction, and put back. Corrected rows have a `cost_basis`, so a second open changes nothing. The morning report and the backtest scorecard read the corrected rows and say in one line that the costs are Tirion's local estimates, covered by the subscription. `npm run scorecard -- --night <id>` rebuilds a backtest night's `scorecard.md` and `scorecard.json` from the ledger, as `npm run report` already did for morning reports. The night logs keep the costs they logged.

**Why:** The crew resumes one Tirion session across reproduce, the verifier retries and the fix rounds, and `usage.session` is that session's running total. Every resumed run recorded the total so far, and the report summed them: backtest bug bt-black-3925 logged $0.85, $1.16, $1.65, $2.40 and $3.26 for five runs of one session, and the scorecard showed $10.10, where the session cost $3.26, plus $0.78 for its separate triage session.

**Gave up:** Summing only each session's last row (a session that spans steps would charge everything to the last step, and a per-step cost is useful); rewriting the night logs (they are evidence); keeping old rows as they were and correcting only in the report (every reader of `tirion_runs` would have to know).

## D52. The backtest miner finds fixing PRs through GraphQL, and says when it finds none (21 Dec 2026)

**Decision:** With a token, the miner reads each closed bug's fixing PR from GraphQL (`src/backtest/closing-pr.ts`): one read-only query per batch of up to 50 issues, one alias each (`i<n>: issue(number: <n>)`), asking for `closedByPullRequestsReferences(first: 10)` (number, `merged`, `mergeCommit.oid`, repository) and the issue's last `ClosedEvent` and its `closer`. It keeps merged PRs of the same repository and chooses as before (`chooseClosingPr`, shared with the REST path): the PR the last close names, by merge commit or by number, or, when the close names nothing, the only merged one. Batches are read lazily, from the issue the loop is at, so a miner that reaches its limit early sends one query. The issue list, the file filters (a change under `sourceDir` and an added or changed file under `testDir`), the merge commit's parent and the skip of already scored bugs are unchanged. An issue GraphQL returns nothing for, or no merged PR of the project for, is read through its REST timeline as before; so is every issue when there is no token, since GraphQL needs one. GraphQL errors come with HTTP 200 (`src/github/graphql.ts`): an answer without data, or with a `RATE_LIMITED` error, is an error, tried again through `withRetry` when transient (rate limit, time-out) and otherwise reported with GitHub's message; an answer with data and errors is used, the errors logged once, and the issues it has nothing for go to the timeline. Only queries are sent; the client refuses anything else. When the miner looks at 20 or more closed bugs and finds a fixing PR for none, it logs `backtest: found no fixing pull request for any of N closed bugs; the token may hide cross-references`. The pre-flight checklist has a must-pass "Backtest miner" check that reads the target's `knownFix` (upstream issue 5836, fixed by PR 5837) through the same code path (`findFixingPr`) and passes only when it finds that PR, saying whether GraphQL or the timeline found it.

**Why:** The deadline rehearsal skipped all 92 closed bugs with "no merged pull request of the project references it" and found 0 cases, where the same miner found 10 before `GITHUB_TOKEN` was set. Checked by hand: with our fine-grained token, scoped to the fork, GitHub's REST timeline for upstream leaves out `cross-referenced` events (issue 5836 shows 2 events with the token, 3 without, the missing one the link to merged PR 5837). GraphQL with the same token returns the link. The miner failed silently, and nothing before the night would have caught it.

**Gave up:** Listing the closed issues through GraphQL too (`repository.issues(...)` with a cursor; the REST listing works with the token and keeps the `since` window and the no-token path as they were); dropping the token for the miner's REST reads (an unauthenticated rate limit of 60 calls an hour cannot mine a night's worth of cases); dropping the REST timeline (it still finds links GraphQL does not count as closing, such as a PR that mentions the issue without a closing keyword, and it is the only way without a token); a warning only (the pre-flight check catches it before the night starts).

## D53. One night at a time per ledger, and the pull-the-plug test in one command (21 Dec 2026)

**Decision:** `npm run night` takes an exclusive lock before it opens its ledger: `night.lock` in the ledger's directory (`src/lock.ts`), created with `O_EXCL` and holding the pid, the start time, the command line and the host. A live night, `--backtest` and `--fresh --ledger <path>` lock the directory of the ledger they use, so a live night and a backtest on the same ledger share it; `--demo` locks its own state folder. When the lock is held by a pid that is alive and is a night (its `/proc/<pid>/cmdline` names `night.ts` or `night.js`; without `/proc`, alive is enough), the night writes nothing and exits 3 (`EXIT_LOCKED`): `another night is already running on this ledger (pid N, since <time>); not starting a second one`. A lock whose pid is dead, is now another program, or whose file cannot be read is taken over, logging `took over a stale lock from pid N (not running)`. The lock is released on normal exit, on errors, and on SIGINT and SIGTERM (exit 130 and 143); a `kill -9` leaves it, and the next run takes it over, so pull-the-plug keeps working. `npm run report` and `npm run scorecard` take no lock: they only read. `npm run demo:plug` (`src/demo-plug.ts`) runs the pull-the-plug test with no tokens, Tirion or network: a demo night of 3 bugs in a fresh `.omega/demo-plug/<timestamp>/`, started as a child in its own process group (`--demo-dir`, `--demo-step-ms`, new demo-only flags); a second start must exit 3; once bug 1 is done and bug 2 is mid-step, the whole group gets SIGKILL; the night is started again. Its verdict reads the ledger and the journal: each demo step now keeps one journal record per finished run, so each step in a bug's checkpoint at the kill must have exactly one, each bug exactly one open-PR effect, and every bug must end at `pr_open`.

**Why:** In the audit two `npm run night -- --demo 3` processes on one state folder both ran every step of every bug. The journal kept the effects single, but on a real night each step would call Tirion twice and the git worktrees would race. Only the pre-flight checked for another night, and only by process name. The judges will run the pull-the-plug test themselves, so it must be one command whose verdict comes from code, not from reading a log (AGENTS.md rule 4).

**Gave up:** `flock` (not in Node's standard library, and a lock that dies with the process gives no "took over from pid N" evidence); a lock row in the ledger (a refused night would already have opened and written to it); judging demo:plug from the log text; a lock for `report` and `scorecard`. Two nights taking over the same stale lock in the same instant could both win; the journal still keeps their effects single.

## D54. Every pytest run ignores pytest's own deprecations, and a run error is not a backtest verdict (21 Dec 2026)

Follows D49, which gave the flag to the Locator alone.

**Decision:** The generated `hs-test` runs `python -m pytest -W ignore::pytest.PytestDeprecationWarning "$@"` (`PYTEST_ARGS` in `src/target/hs-test.ts`), so baselines, the Verifier, the Fixer's suite, the backtest scorer and the Locator all get it. `LOCATE_PYTEST_ARGS` and the `pytestArgs` parameter of `runTests` are gone. `ensureBaseline` throws a `BaselineError`. In the backtest, a case whose base's suite could not run is stopped as before, but the scorer is not run for it (it needs the same baseline); its score is `cannot score` with the baseline error, and the error is an outside error of a new kind, `baseline`, counted in the morning report (`N baseline error(s)`) and shown in the stopped table as `setup: outside error (baseline)` rather than a step of the bug's own. When the backtest fills a live night, the live night counts it, as it counts mining failures. A new backtest night leaves out the cases earlier nights settled (`src/backtest/settled.ts`): a score with a verdict settles a case; a score that is a run error does not. A run error is `cannot score` with a detail that starts `the full suite could not run at the base` (a baseline error, also as `the scorer failed: ...` from before this decision) or `the maintainers' tests could not run at the base` (`cannot_run`). A case that hit the same run error (its paths left out, since each run's temp dir differs) on 2 earlier nights is left out, and the night logs `backtest: left out: the same run error on 2 earlier nights (<nights>): <error>`. The ledger rows of old nights are read as they are; nothing in them changes. Opening a ledger from before this rebuilds `outside_errors` once, since SQLite cannot widen its `kind` CHECK: every row is copied with its id, and the append-only triggers are put back. Live nights have no such path: their baseline runs once in the night's setup, before any bug is queued, so no live bug can stop on it (a setup that fails ends the setup, D43), and a live bug stopped by any other error already gets a new attempt after 24 hours (D48).

**Why:** On the official night of 21 Dec every one of the 30 backtest cases of night `2026-12-21-backtest-ayushks1ngh-black-3` stopped within a second with `the full suite could not run at the base ...: no test report (exit 3)`. Each case's environment installs today's pytest (9.2.0); black's older `tests/optional.py` reads `config.inicfg`, which pytest 9.2 deprecates with `PytestRemovedIn10Warning`, and black's `filterwarnings = ["error"]` turns that into an INTERNALERROR before any test runs. By hand, with the flag, the same base ran: 627 passed, 3 skipped. D49 had found the same cause for the Locator but fixed it only there. And because a case counted as settled once it had any score, all 30 would never have been tried again.

**Gave up:** An older pytest per base (minutes of installs per case, and the base's own dependencies are meant to resolve as they do); keeping the flag per caller (the next caller would miss it again, as the baseline did); counting a run error as a verdict; retrying run errors without a cap (a base whose suite can never run here would come back every night); rewriting old score rows to a new shape (the ledger is evidence).

## D55. The bug bank: every frozen test is kept and rerun each night, and a test that starts passing names the commit that fixed the bug (22 Dec 2026)

**Decision:** When a live night's Verifier accepts a reproduction, the verify step keeps it in a new append-only ledger table, `test_bank` (`src/ledger/bank.ts`): target, bug id, upstream issue number, the test file's full text, path, node id and sha256, the expected symptom, the short failure gist (the failure's first line, spaces normalized, at most 300 characters; the symptom when no failure was kept), the base commit it failed on, the night, and whether the Verifier held it to the preview rule (a `style` bug, D44). A bug verified again adds a newer row (the newest row per target and bug is the bank's entry); the same test from the same night is kept once. Backtest nights do not bank: their workspaces have no history to bisect (D36). The first live night after this fills the bank once per target from older nights (`src/bank/migrate.ts`): every bug with a frozen test and a `repro` note whose text can still be found with the frozen sha256, in the bug's worktree, on its branch in the clone, or on the fork's branch as fetched; any other bug is skipped and logged (`bank_migrations` records that the fill ran).

At the start of each live night, before the Dispatcher's bugs are queued, `rerunBank` (`src/bank/rerun.ts`), code only, fetches upstream's default branch with the same public, credential-free fetch and controlled environment as `fetchUpstreamTags` (`fetchUpstreamHead`, into `refs/hindsight/upstream-head` in the clone only) and keeps its commit for the night (`bank_heads`), so a restart reruns at the same commit. In a scratch detached worktree at that commit it writes each banked test, checks that `import black` loads the tree's code, and runs the node id through `hs-test` with the Verifier's time limit; a style test that does not turn preview on is not run. Each result is classified by code: `still_broken` (fails, and the failure contains the banked gist), `fixed_upstream` (passes), `changed` (fails otherwise), `cant_tell` (cannot run, timed out, skipped, missing from the report, or a setup error), and checkpointed per test in `bank_results` before the next test starts, so a restart runs only the tests left. Tests go oldest-checked first; after 25 minutes no new test or bisect starts, and the skipped bugs are logged. When upstream cannot be fetched, the night logs it and goes on; an error inside the rerun is logged and the night goes on too.

For each `fixed_upstream` test, `findFixingCommit` (`src/bank/fixing-commit.ts`) runs `git bisect start --term-old broken --term-new fixed <head> <base>` with the Locator's `bisect-step` script and controlled environment; `CommitTestArgs.invert` swaps pass and fail, and a skip stays a skip. The first `fixed` commit is the fixing commit; its sha, subject and date go to `bank_fixes`, once per night and bug. It first checks that the base is in head's history and that the test fails with the symptom at the base in tonight's environment (git would trust the end it is given); when either fails, when the bisect times out, or when only skipped commits are left, the row says `could not tell: ...` and names no commit. A later night reuses a commit found for the same test (same sha256) instead of bisecting again.

When a fix passes the Fixer's checks, `crossFixCheck` (`src/bank/cross-fix.ts`) runs every other banked test against the fixed worktree. A test's result without the fix is its result at the night's base, checkpointed in `bank_results` (run once per night in a scratch worktree at the base). Still broken without the fix and passing with it is "also fixes upstream issue N": kept as the `also_fixes` note, written in the PR body as `**Also fixes:** upstream issue N` (plain text, then `assertNoUpstreamMention` as for all PR text) and in the report's case file. Passing without the fix and failing with it is a regression: the fix is rejected with that reason and goes back to Tirion like any other rejection of the Fixer's checks. Tests that changed or could not tell at the base are not run with the fix. The check stops starting tests after 10 minutes.

The morning report has two new sections: "Already fixed upstream: candidates to close" (issue number as plain text, the fixing commit's short sha, subject and date, or why none was named) and "Bug bank" (counts of still broken, fixed upstream, changed and can't tell at tonight's head).

**Why:** Every frozen test is proof, checked by code, that a reported bug exists, and was used once. Rerun each night it is a regression suite made of real reports, and a test that starts passing upstream answers "which open reports has someone already fixed?", with the commit as evidence.

**Gave up:** Rewriting a bank row in place (the ledger is evidence; a newer row refreshes it); comparing the full failure text (line numbers and paths change between commits, so only the gist is compared); bisecting without checking the broken end first (a base the test no longer fails at would make git name a wrong commit); running the cross-fix check on tests that changed or could not tell (no clean before to compare with); linking the fixing commit (it is upstream's; the report names it as plain text); banking backtest reproductions (no history).

## D56. The Skeptic: a separate agent tries to break each fix, and code decides whether it did (22 Dec 2026)

**Decided:** A new Omega step, `challenge`, runs between `fix` and `publish`. One Tirion turn in its own session writes at most 5 tests next to the fix, in `<reproDir>/skeptic_<bug>.py`, and answers with their ids and a one-line intent each (fenced JSON, one repair turn, as for the other roles). Code (`src/roles/skeptic.ts`, and `challenge` in `src/roles/steps.ts`) then:

- checks the answer: that file is the only change since the fix's commit, the frozen test's sha256 still matches, the file holds only imports and plain `def test_...` functions, and a style bug's tests turn preview on (D44). An answer that breaks a rule, or a turn that fails, is rejected and the worktree is put back at the fix's commit; the fix stands;
- runs each test at the night's base, in a scratch worktree, and with the fix. Pass then fail is a regression; fail then pass is extra proof; fail on both is a gap; everything else, a setup error included, is not informative;
- sends the fix back to the Fixer once for a regression, in the Fixer's session, with the failing tests as findings. The Fixer's usual checks apply; then all the Skeptic's tests are judged again. If one is still a regression, or the second fix is not accepted, the bug stops with `Skeptic found a regression`;
- commits the extra proof beside the frozen test, if it also passes inside the full suite. A later gate round must leave that file as it is and pass it. Gaps are listed in the PR body under "Open questions for the reviewer".

The `skeptic` note in the ledger records each phase, so a kill or a quota pause goes on from there and never spends a second Skeptic turn. If a kill loses the answer after the turn was recorded, the file it left is judged without its intents. `--no-skeptic` skips the step, and the PR and the report say so; like the other flags except the deadline, it must be given again on a restart. The backtest skips it too: it measures the Fixer.

**Choices the task left open, or where the build differs from it:**

- The session id is `hs-<night>-<bug>-skeptic`, not `<night>/<bug>/skeptic`: Tirion accepts only letters, digits, `.`, `_` and `-`.
- The rerun after the Fixer's second fix runs the same tests again by code. It asks the Skeptic for no new ones, so the second fix is judged by what the first one failed.
- No decorators, so no parametrized tests: one would be many tests under one name, past the limit of 5.
- pytest collects `test_*.py`, not `skeptic_*.py`, and pytest 9 drops a file given beside the folder that holds it. So the full-suite run names the file with `-o python_files=...`. The project's own CI does not run a kept Skeptic file unless it is given by path.

**Why:** A fix that makes one frozen test pass can still be wrong next to it, and the agent that wrote it is the worst one to ask. A separate session has no stake in the fix, and since code compares both trees, a wrong Skeptic test costs time but can never pass or fail a fix by opinion.

**Gave up:** Asking a model whether the fix is right (rule 4); stopping a bug for a gap (the fix is still an improvement; the reviewer decides); a new bug state for the step (the ledger's states stay as they are, so older nights still resume); challenging each gate round again (cost).

## D57. A second target, pypa/packaging, for backtests only; black's own checks are asked for by its config (22 Dec 2026)

**Decision:** `ayushks1ngh/packaging` (upstream `pypa/packaging`) is the second entry in `src/target/config.ts`. What used to assume black is now a config field, and a target that leaves it out does not get the check:

- `preview` (already optional) turns on the Verifier's preview check, the Fixer's stable-output check, and now also what the reproduce and fix prompts say about them. Its `howTo` holds the words of the Verifier's rejection.
- `importName` is the package the Locator checks for the commit's own code: `ownBlackProblem` became `ownCodeProblem`. Black and packaging both set it.
- `cacheEnv` names the variables `hs-test` points at a fresh temp dir per run. Only black sets it; for the others `hs-test` just runs pytest.
- `prompts` holds the target's own words: what the project is, the `bug` and `out_of_scope` kinds, the `area` choices and how a test calls the project. Black's words are unchanged, except that three phrases in the shared templates now say "the project" or "the code" for "black".
- The upstream-mention guard covers the upstream of every known target, on every target.
- The bug bank (D55) and the Skeptic (D56) read the same fields: every scratch worktree they test in gets the target's `cacheEnv`, a banked test and the search for its fixing commit check the target's `importName`, and the Skeptic's prompt uses the target's `prompts.about`.

`live: false` marks a target whose fork has no CI workflow or SonarQube project. A live night on it exits 2 before it takes the lock or opens a ledger, with `<target> is set up for backtests only: add the fork's CI workflow and a SonarQube project first (see README)`. `--backtest` and `--demo` run. Pre-flight marks push access, the SonarQube token and the fork's workflows "not needed for backtests"; the backtest miner check must still pass.

`--backtest --mine-only` mines as a new backtest night would, lists each case with its base, and exits: no clone, no environment, no Tirion call, nothing queued. `--fresh` and `--ledger` now work with `--backtest`: `--fresh` queues cases that earlier backtest nights settled, and a scratch ledger gets its own journal and night ids, as in D48. A fresh backtest is allowed on the default ledger, since a backtest opens no pull requests.

**Why:** The crew had only ever run on black, so nothing showed that it works on another project, and several checks would have been wrong on one: a commit of packaging would have been skipped in every bisect because `import black` fails there, and triage would have been told that packaging is a code formatter. Backtests need no writes to the fork, so they come first.

**Checked for real,** without tokens or Tirion, on 22 Dec: `ensureEnvAt` and `ensureBaseline` on a clone of upstream packaging at `6d717f6`, with a temporary ledger. The clone was copied from one already on this machine, and packages came from uv's cache (`UV_OFFLINE=1`), since the sandbox could not reach GitHub.

```
2026-12-21T23:51:58.926Z [night] base 6d717f61c220a9369ecfeb03a18e9d05d88ef8d0
2026-12-21T23:51:58.928Z [night] building the ayushks1ngh/packaging environment at /tmp/hs-pkg/run2/envs/packaging-6d717f61c220 with uv
2026-12-21T23:51:59.601Z [night] environment: /tmp/hs-pkg/run2/envs/packaging-6d717f61c220/bin/python
2026-12-21T23:51:59.656Z [night] running the full suite at the base 6d717f61c220 for the baseline
2026-12-21T23:52:40.926Z [night] baseline at 6d717f61c220: 64241 passed, 0 failed, 3 skipped
```

The environment has pytest 9.2.0, and the empty extras string installs `-e .`. **Not checked yet:** the pre-flight and the miner against GitHub, which need `GITHUB_TOKEN`; a person runs them next. The Locator has not run on packaging: a backtest skips it.

**Gave up:** One `formatterChecks` flag for all of black's checks (the import check is useful to every target, and the cache and preview rules are separate things); a separate set of prompt files per target (the shared rules on untrusted text and frozen tests would drift apart); a live night on packaging that stops before the gate (its pull requests could never be judged).

## D58. The handover: an HTML morning report beside the Markdown one, built by code from the ledger (22 Dec 2026)

**Decision:** `writeMorningReport` also writes `morning-report.html` (`src/report/handover.ts`), so the night's end and `npm run report` both make it. It is one file: inline CSS and SVG, no script, no web font, and a content security policy that lets it load nothing. Sections, in order: the night in one line, what went wrong, a proof card per PR, bugs already fixed upstream, the timeline, the latest backtest scorecard of the same target, and cost.

- **Escaping by construction.** All markup goes through one `html` template tag (`src/report/html.ts`), which escapes every value that is not already its own output. Links go only to the fork, the scorecard under `runs/`, and the Markdown report.
- **A proof line is ✓ only when the ledger shows the check ran and passed**, and "not run" when it holds no result (`src/report/evidence.ts`). CI and the gate count only for the PR's current head, never from an earlier round. "Always broken" is said only when the Locator saw the test fail at the oldest release it tried. The Preview line appears only for a target with a preview style.
- **New-code coverage is now in the ledger.** The gate lane keeps SonarQube's answer for the head in a new `gate_result` note; before, a passed gate's coverage was only in the PR comment. Older nights say it is not in the ledger.
- **A kill has no time of its own.** The ledger shows only the last record before it and the resume, so the red line is "killed after" that record.
- **Every PR of the night gets a card,** the ready ones first, since a PR whose gate failed also needs a person. "Bugs read" leaves out bugs still untouched in the queue and counts them as "not reached"; the Markdown report's "bugs read" is the whole queue.
- **Times are UTC,** like the ledger and the logs.

**Why:** The Markdown report is a complete record but a poor first read. In the morning a person wants to know what went wrong, what needs them, and why to believe it.

**Gave up:** A chart library or any script (the page must work offline, in print and years from now); a model-written summary (rule 4); guessing the results of checks that older nights did not record.

## D59. Crew memory: rejections by code become expiring lessons for later prompts, with `@future-agi/omega-memory` (22 Dec 2026)

**Decision:** Each target has a lesson store at `.omega/memory/<owner>__<repo>.json` (`src/memory/crew-memory.ts`), a `FileMemoryStore` from `@future-agi/omega-memory`, pinned at 1.9.0 (npm's latest; it needs Node 22.18 or later, and so do we). A scratch ledger gets its own stores in `<name>.memory/` beside it, as it has its own journal (D48).

- **What is recorded.** Only work that code rejected: by the Verifier, by the Fixer's checks (the bug bank's cross-fix check included), by the checks on the Skeptic's answer, by a Skeptic test that regresses, and by the SonarQube gate. Each rejection carries facts (`Lesson`, `src/memory/lessons.ts`), and `lessonText` puts them in a fixed sentence that starts with `AVOID:`. `recordOperationalLesson` merges repeats, keeps the count, ranks lessons below taught policy and lets them expire after 14 days.
- **What a lesson may hold.** Fixed words, numbers, SonarQube rule keys with SonarQube's own name for the rule, metric keys, the names of Python's built-in exceptions, and paths that exist in the target at the base commit. Everything else is left out, and a lesson is one line of plain characters, at most 160. A new file's name or a made-up exception class is a model's text, so neither is ever used.
- **Recall.** Each Tirion prompt ends with at most 5 live lessons for its target and role, those seen most first, in a block of at most 800 characters marked as data. What only the same bug taught on the same night is left out: its session already has the rejection. Triage has no check by code, so it has no lessons yet.
- **Report.** The ledger keeps what each night learned and which prompt got what (`lessons_learned`, `lessons_used`, append-only). Both reports have the sections "Lessons learned tonight" and "Lessons used", built from those rows.
- **Safe to run twice.** Each rejection has a name (`<night>/<bug>/fix-1#2`), kept in the ledger and on the stored lesson, so a step that runs again never counts it twice, even after a kill between the two writes.
- **Never in the way.** A store that cannot be read or written is logged, and the night goes on without lessons. Expired lessons are deleted at the start of each live night, and the count is logged.
- **Live nights only.** A backtest neither reads nor writes lessons, so its scores do not depend on what earlier nights happened to learn. Packaging has no live nights (D57), so it has no lessons yet.

**Where the build differs from the task:** The task's example for a Skeptic regression was the one-line intent of the test that found it. The intent is a model's text, written after it read the report, so a hostile report could reach every later prompt through it. The lesson names the changed file and the error class instead.

**Why:** The crew made the same mistakes on every bug, because each session starts knowing nothing of the ones before.

**Not checked yet:** The effect on fix quality; no real night has run with lessons. The rule names come from `api/issues/search` with `additionalFields=rules`, which has not been tried against SonarQube Cloud from here; if that call fails, the lesson has the rule key alone.

**Gave up:** Lessons from a failed CI job (it can be a flaky runner, not the fix); a model that sums up what went wrong (rule 4); lessons in the ledger alone (expiry, merging and ranking are what the package is for); moving `omega-core` to 1.9.0 with it (roadmap P2-2; npm keeps core's own 1.5.0 copy of the memory package beside ours).

## D60. `npm run watch`: a live view that only reads the ledger, the lock and the log (22 Dec 2026)

**Decision:** `npm run watch -- [--night <id>] [--ledger <path>] [--once]` (`src/watch/`) redraws one screen every second with ANSI codes and no new dependency. Each frame opens the ledger with SQLite's read-only flag (`openLedgerReadOnly`), reads everything in one transaction, and closes it.

- **It never writes to the ledger and never takes the lock.** It reads `night.lock` only to say whether the night's process is alive. A read-only reader of a WAL database may leave empty `-wal` and `-shm` files beside it; the ledger file itself does not change.
- **The step in progress comes from the log.** The ledger records a step's end, not its start, so the last `<step> started` line of `night-shift.log` with no end after it names the bug, the step and the time. Without a log, the bug's checkpoint gives the step, and the ledger's state changes stand in for the log events. The log is looked for in `runs/` beside the ledger (the demo), then in `runs/` of the working directory.
- **Which night:** the live night whose last process has not ended it, otherwise the one a process touched last. A backtest that fills a live night is shown in that night's backtest lane.
- **The challenge step** says how far the Skeptic got (D56), and the bug bank has its own lines: rerunning, finding fixing commits, or done, with the counts (D55).
- **A ledger an older version still writes** may lack the newer tables; the view leaves those parts out, since it must not migrate anything.
- **Text from reports and models** loses its control and invisible characters first, so a bug's title cannot send the terminal a command.
- **Exit codes:** 0 after Ctrl-C (npm itself still ends by the signal) or after a frame; 1 when `--once` has no night to show; 2 for wrong flags or a night that is not in the ledger. When the output is not a terminal, it prints one frame, as with `--once`.

**Where it differs from the task:** The gate lane shows PRs waiting for CI, the SonarQube gate, the gate comment or the Fixer. It shows no wait for the proof check, since proof-carrying PRs (task 17) are not built.

**Why:** During a night the only live view was the scrolling log, which does not say how long is left, what waits, or that the night is paused.

**Gave up:** A terminal UI library (one screen of text does not need it); one ledger connection for the whole watch (a ledger that appears later, or is replaced, would be missed); recording each step's start in the ledger for the view's sake (the running crew would have to change for something that only looks).

## D61. A stop by a signal is recorded and is not a kill; the handover shows the backtest lane (22 Dec 2026)

**Decision:** Real use of the handover (D58) on the night `2026-12-21-ayushks1ngh-black-3` showed a deliberate stop as a kill, and a night whose 6 hours of backtest work were invisible.

- **`stopped` is a night event.** On SIGINT or SIGTERM, `releaseOnExit` first tells the running night (`src/stop-signal.ts`), which writes `stopped` with the signal's name to `night_events` while it still holds the lock; then the lock is released and the process exits 130 or 143 as before. If the write fails, the process says so and still exits. A backtest run on its own does the same. `kill -9` cannot be handled, so it leaves no record and is still a kill.
- **Reports.** Both say "stopped by SIGINT, resumed HH:MM". The timeline draws a broken dark line at the recorded time, a kill stays a solid red line at the last record before it, and a stop never counts as a crash. `npm run watch` says "Stopped by" too.
- **Older ledgers** are rebuilt once: `night_events` gains the kind and a `signal` column, with every row kept. It shares its code with the D54 rebuild (`rebuild-table.ts`).
- **The backtest lane is in the timeline, its table and the header.** It holds the past bugs of the same target's backtest nights that have a record between the live night's start and end, with steps cut to that window. The mark is the hidden scorer's answer: ✓ matches, ≠ differs, × stopped, and ? when the scorer could not tell. A score that came after the night's end is not shown.
- **A past bug whose suite could not run at its base is not drawn and not counted as scored,** since no agent worked on it (D54). A line gives the number and the table names them. That night had 30, besides the 12 it scored.
- **The backtest lane's records count as the live night's work** for "killed after" and for how long an unended night ran. Records of a backtest run on its own do not.

**Why:** The report is evidence, so it must not call a person's choice a crash, or a full night empty.

**What it does not fix:** The night that showed the problem has no `stopped` record, so its report still says "killed once". The ledger is append-only evidence, so nothing was added to it afterwards.

**Gave up:** Guessing a stop from the log (the reports read only the ledger); handling SIGHUP or a crash of the night's own code, which still count as kills; one row for each of the 30 bugs that could not run.

## D62. A backtest run on its own waits out the model quota; scorecard folders carry the scratch tag (22 Dec 2026)

**Decision:** The first real backtest of `ayushks1ngh/packaging`, on a scratch ledger, wrote its scorecard to `runs/backtest-2026-12-221ngh-packaging/` and died when the model quota ran out.

- **Folder names.** `nightIdParts` takes a night's id apart by its target's name, not by length. Without a tag the folder is `runs/backtest-<date>[-N]`, as before; a scratch ledger's is `runs/backtest-<date>-<tag>[-N]`. Nothing else cut ids by length: run logs, workspaces and branches use the whole id. The handover's "How far to trust this" accepted only untagged folders, so it now finds tagged ones too, and still takes the newest scorecard of its own target.
- **One pause for both.** The pause of D40 moved from the night runner to `src/quota-pause.ts`, and a backtest run on its own uses it too: the same `quota_pauses` row, log lines, 2-minute margin and wait in short sleeps, the same bug first afterwards, and a restart that goes on with an open pause. It holds the lock all the while (D53), and logs a heartbeat every 10 minutes.
- **`--until` and `--hours` now work with `--backtest`** (they were refused with exit 2), but not with `--mine-only`, which runs no bug. As on a live night, no bug starts in the last 20 minutes. A quota that comes back after that stop time ends the run at once, with a log line, a scorecard of the cases done and exit 0. Without either flag it waits however long the reset is.
- **Which deadline a rerun has.** After a kill or a stop by a signal, the one in the ledger, as on a live night. Once that has passed, or when the last run ended by itself, the new command line decides; otherwise a backtest its deadline had stopped could never be finished.

**Why:** A backtest is long and unattended too. The quota is not a failure, and a person should not have to come back to start it again.

**What it does not fix:** The folder name has no target in it, so backtests of two targets on the same day write to the same folder when both use the default ledger, or scratch ledgers with the same file name in different folders. `night-2.sqlite` and the second night of `night.sqlite` share one too. The later run overwrites the earlier scorecard; give scratch ledgers different names. `npm run scorecard` can rebuild one from its ledger.

**Gave up:** Adding the target to the folder name (existing folders, and links to them, must stay valid); a second copy of the pause in the backtest lane.

## D63. One maintainers' fix counts once in a backtest (22 Dec 2026)

**Decision:** Two past bugs closed by the same upstream PR have the same base and the same hidden tests, so they are one piece of evidence, not two.

- **New nights queue one case per fix.** The miner skips a bug whose fixing PR is already a case's, and logs `backtest: skipping upstream issue N: its fix, PR M, is already a case (issue K)`. It does not count towards the limit. `chooseCases` makes the same check on what a night queues, so a backtest run alone, one that fills a live night, and `--mine-only` all follow it.
- **Only cases of the same night hold a fix.** When an earlier night settled the first bug, a new night leaves it out, and the second bug may be queued.
- **Scorecards of nights that already hold such bugs** gain one totals line (`Distinct maintainers' fixes: 6; matches over distinct fixes: 1 of 2`) and a section naming the bugs that share a fix. The JSON gains `sharesFixWith` on those rows and `totals.distinctFixes`. Every earlier line and field is unchanged, and a night with no such bugs gets nothing new.
- **A fix whose bugs disagree is not a match.** It counts as one only when every one of its bugs that the scorer could grade matches.
- **The handover** counts distinct fixes in "How far to trust this" when scored bugs share one, says so, and gives the count per bug too. It counts from the scorecard's rows, which always had the PR number, so scorecards already in `runs/` need no rebuild.

**Why:** The packaging backtest showed 2 of 3 matches, but issues 766 and 978 were both fixed by upstream PR 1124: over distinct fixes it is 1 of 2.

**What it does not fix:** Scorecards already in `runs/` are evidence and stay as written. `runs/backtest-2026-12-20` holds a pair too (458 matches, 3998 differs, both fixed by upstream PR 5518): its 4 of 7 is 3 of 6 over distinct fixes.

**Gave up:** Marking the bugs inside the per-bug table (its lines must read as before); counting "our test agrees with the real fix" per fix, since each bug has its own frozen test.

## D64. The pre-flight checks the miner on several known fixes, and skips one whose PR is gone (22 Dec 2026)

**Decision:** A target's `knownFix` (D52) becomes `knownFixes`, a list of at least one closed upstream bug with its merged PR. The "Backtest miner" check goes through all of them, through the miner's own code path (`findFixingPr`) as before.

- **Gone is decided first, by HTTP status.** The check reads each pair's PR (`GET /pulls/<n>`). Only a 404 means the PR no longer exists; the pair is then skipped and named in the check's line. Any other error fails the check with its reason, as before, since it says nothing about the PR.
- **A pair whose PR exists must resolve to that PR.** One that resolves to another PR, or to nothing, fails the check, even when other pairs are right.
- **Pass** needs at least one right pair and no wrong one. **When every pair is skipped** the line is a warning (`!`) that asks for a new known fix, and does not fail the pre-flight: nothing was checked, but nothing is known to be broken.
- **The pairs.** Black: upstream issue 458 fixed by PR 5518, 638 by 5660, 3497 by 5558, 5721 by 5748, all resolved through `closedByPullRequestsReferences` on 22 Dec. Packaging keeps its one, issue 928 fixed by PR 931, under the same rule.

**Why:** The only pair for black was upstream issue 5836, fixed by upstream PR 5837. That PR has since been deleted from GitHub (404 as a PR and as an issue, and gone from the issue's timeline), so the check failed for good although the miner worked. A check that always fails gets ignored, and would then hide a real failure like the one in D52.

**What it does not fix:** Packaging has one pair, so if its PR is deleted the check only warns until someone adds another.

**Gave up:** Stopping at the first right pair (a miner that misses some fixes would pass, for the sake of a few read-only calls); keeping the pair 5836 and 5837 (it would be named as skipped every night); skipping any pair the miner finds nothing for (that is the very failure the check is for).

---

## Open decisions

| Question | Options | Decide by |
|---|---|---|
| Which model the Omega agents use | Any supported provider with a key; choose on cost and reliability for a 6-hour night | 19 Dec |
| Which model Tirion uses at night | Must not hit a usage limit mid-run | Before the first rehearsal |
| Where the morning report is delivered | Markdown in `runs/<night-id>/morning-report.md` (done); optionally also a Slack or Discord message | 21 Dec |
| Pivot if too few bugs reproduce | Switch target, or switch to the accessibility crew on the same pipeline | 19 Dec, 18:00 IST |
