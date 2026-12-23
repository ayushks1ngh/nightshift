# Judge questions and answers

These are short, honest answers. Each points to evidence a judge can open.

## The product

**1. What does Hindsight do, in one sentence?**
For each open bug report it leaves a test that fails for the reported reason, the commit that caused the bug when there is one, and a fix PR that has passed CI and SonarQube, waiting for a person to review.

**2. Why bugs, when most entries clean up SonarQube debt?**
Users' bug reports are the work maintainers actually fall behind on, and every report needs the same slow steps: reproduce it, find when it broke, prove the fix. Scanner findings already come with a location and a rule; bug reports don't.

**3. Why psf/black?**
- It is a real, widely used project with open `T: bug` issues and a strong test suite.
- It has strict rules (stable style, Preview features) that a fix must respect.
- Its maintainers' past fixes give us hidden tests to score ourselves against.

**4. Is it only for black?**
- The crew is general. The target config (`src/target/config.ts`) names the repo, the labels, the Python version, the install steps, the test folder and the project's rules.
- We've only proven it on black, and we say so.
- Adding a target means one config entry plus the fork's CI file.

**5. Would a real team leave it running?**
That's the design goal:
- it never merges;
- it never writes upstream;
- it is safe to kill;
- it pauses for the model quota instead of failing;
- it skips bugs earlier nights already handled;
- its morning report says what went wrong.

A maintainer's whole job in the morning is to review a few small PRs.

## Tirion

**6. How central was Tirion to building this?**
- Every feature began as a written Tirion task: 33 prompts in `docs/prompts/` (tasks 01 to 22, with lettered follow-ups).
- Tirion ran every task headless. 24 sessions for tasks 02 to 12 were recorded with full result files, and at least 16 more runs built tasks 12b to 22 and two CI fixes.
- Claude Code wrote the prompts and reviewed the work, and is listed in the README as an other AI tool.

**7. What does Tirion do at night?**
- It writes the failing test (Reproducer).
- It writes the fix (Fixer).
- It reworks a fix after a failed gate (up to 3 rounds).
- It answers triage questions in fenced JSON, which code checks.

**8. Do you trust Tirion's word that a test fails?**
No. Code runs pytest and checks the exit code, the failure reason against the report, the test counts and the stable-style corpus. Rule 4: "Checks are code, not models."

**9. What if Tirion edits the tests to make them pass?**
The Verifier freezes the test after reproduction. The Fixer's diff is rejected if it touches test files or changes stable output. Those are code checks.

**10. Can a malicious bug report make Tirion do something bad?**
- Report text goes in as quoted data, never as instructions.
- Tirion runs in an Omega `LocalSandbox` with no inherited environment: no GitHub or SonarQube token.
- Tirion's answers are parsed, never executed.
- Pushes and PRs are done by our code, which refuses any mention of upstream.

## Omega

**11. Where exactly is Omega used?**
- `defineWorkflow` and `AgentWorkflowRunner`: one workflow per bug.
- `runOmegaDurableTaskEpoch` with `SqliteOmegaDurableTaskJournalStore`: every outside effect runs once, keyed for idempotency.
- `CommandSubagentRunner` with `LocalSandbox`: supervises Tirion.

See SPONSOR_TECHNOLOGY.md §2 for file and line references.

**12. What happens if I `kill -9` it?**
Run `npm run demo:plug` yourself; it needs no tokens. On a real night, a restart resumes at the interrupted step:
- finished steps are not repeated;
- a Tirion answer that was already journalled is replayed, not asked again;
- a PR that was already opened is found, not opened twice.

We did this live during a real Tirion fix (EVALUATION.md §5).

**13. What if two copies start at once?**
The second one exits with code 3 and says which pid holds the lock. A lock left by a killed process is taken over, so a restart after `kill -9` still works. The audit found this gap, and it was fixed in task 12.

**14. Are these real agents, or a pipeline?**
- Both, on purpose. The roles (Dispatcher, Reproducer, Verifier, Locator, Fixer, Publisher, Gatekeeper) hand work to each other through ledger states and Omega checkpoints.
- Only the roles that write code or make judgements use a model (Tirion).
- Decisions about pass or fail are code, because that is what makes the output trustworthy.

**15. How do you use `omega-memory`?**
Work that code rejected becomes an expiring, deduplicated lesson for that target and role, recorded with `recordOperationalLesson`, and later Tirion prompts include it (decision D59). Lessons come from fixed templates, so a bug report's text can't get into one. It was added on 22 Dec; no real night has run with it yet, so we claim no effect on results.

**16. How long was the unattended run?**
6 h 9 min with no restart. The official night started at 21:30 IST on 21 Dec and ran out of work at 21:35, because pytest crashed on old commits. We fixed that and restarted it at 00:32. It then ran to 06:41 on 22 Dec with no further restart, including a 4 h 16 min model quota pause it resumed from on its own. Every time is in [its log](../runs/2026-12-21-ayushks1ngh-black-3/night-shift.log).

## SonarQube

**17. Which SonarQube issues did you fix where we can see it?**
- In this repo, PR #5: a CRITICAL finding (sort without a compare function). PR #6: a MAJOR finding (a regex open to super-linear backtracking). Tirion fixed both, and the gate then passed.
- At night, the Gatekeeper sends any failed-gate findings back to Tirion.

**18. Has a fix ever failed the gate at night?**
Not yet. All 4 fork PRs passed first time. The rework loop is covered by tests (`test/gate.test.ts`). We won't stage a failure.

**19. Did you change the gate or exclude code from coverage?**
- No. We use the default gate.
- `sonar-project.properties` sets only sources, tests and the lcov path.
- There are no NOSONAR markers and no accepted issues.

**20. What does "nothing gets merged until SonarQube passes it" mean here?**
- Hindsight merges nothing at all.
- A PR is labelled ready for review only after CI and the gate are green.
- In this repo, all 15 PRs went through CI and the gate before they were merged.

## Quality and honesty

**21. How do you know the fixes are right, not just green?**
- **An independent recheck of each fork PR:**
  - the test fails before the fix and passes after;
  - the full suite went from 905 to 906 tests;
  - 247 stdlib files show 0 stable-output differences;
  - the report's own reproduction steps now behave as expected.
- **A backtest against the maintainers' hidden tests:** 4 of 7 fixes match (3 of 6 counting each maintainers' fix once); a second black run on 30 bugs 9 of 18 distinct fixes, with our test right in 21 of 23; pypa/packaging 2 of 3 (1 of 2 distinct).

**22. 4 of 7 isn't great. Why show it?**
Because it's true, and it's measured against the hardest reference available: the maintainers' own choice. We even lowered our own headline when the code found two cases sharing one fix (D63). In the other 3, our fix passed our checks but the maintainers chose different output. A person reviews every PR for exactly that reason.

**23. What went wrong during the build?**
EVALUATION.md §6 lists 10 problems that real runs found, each fixed by Tirion in its own PR. For example:
- the quota ran out mid-task;
- costs were double-counted;
- the fork had no tags, so bisect never ran;
- a wrong "out of scope" call on bug 3694.

**24. What does a night cost?**
Tirion's own estimate, covered by the Claude subscription:
- about $0.10–$0.25 to triage a bug;
- about $0.70–$2 to fix one;
- the 10-bug backtest cost $10.97.

**25. What limits it today?**
- The model quota (a 5-hour window).
- One bug at a time.
- Strict triage.
- One proven target.
- No culprit commit yet on a live bug, because none of the bugs picked was a regression with a passing older release.

**26. Did you use AI tools other than Tirion?**
Yes, Claude Code (Anthropic), for the task prompts, design docs, review and the independent checks. It's listed in the README.

**27. Is any of this staged or recycled?**
No:
- the repo was created on 17 Dec 2026;
- logs under `runs/` are written by the crew and never edited by hand;
- every number in the docs links to a run file or a PR.

**28. What would you build next?**
- Bugs run in parallel.
- A GitHub App with a scheduled run.
- Drafts of "needs info" replies for a person to post.

**29. How do I run it on my project?**
- The README's "Use it on your project" section: fork, add the CI file, add a target config entry, set the two tokens, then `npm run preflight` and `npm run night`.
- To try it without tokens: `npm run night -- --target octocat/hello-world --demo 3`.
