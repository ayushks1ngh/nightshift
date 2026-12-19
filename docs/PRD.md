# Hindsight: product requirements

Hindsight is a night crew of AI agents that takes a project's open bug reports and, by morning, turns each one into proof. Proof means a failing test that shows the bug, the commit that caused it, and a fix that SonarQube has passed and a person can approve in one click.

Built for the WeMakeDevs Night Shift hackathon (17–23 Dec 2026). Built with Tirion, run on Omega, gated by SonarQube Cloud.

## 1. The end state

When the hackathon closes, this is what exists and works.

**At 22:00 an engineer runs one command and goes to bed:**

```sh
npm run night -- --target <owner>/<repo-fork>
```

**Overnight, with no one touching it, Hindsight:**

1. Syncs our fork with the real project, freezes that commit for the night, then reads the real project's open bug reports (read-only) and picks the ones worth trying.
2. For each one, has Tirion write a test that reproduces the bug, then checks that the test fails for the reason the report describes.
3. When the bug is a regression, runs `git bisect` with that test to find the exact commit that introduced it.
4. Has Tirion write a fix, using the report, the failing test and the culprit commit.
5. Opens a pull request on our fork. SonarQube Cloud analyses it while the crew moves on to the next bug. If the quality gate fails, Tirion fixes what SonarQube found and pushes again, up to 3 times.
6. Leaves every passing fix waiting for a person to approve. Nothing merges without SonarQube passing it, and nothing merges without a person.
7. Saves its progress after every step. If the machine dies at 03:12, running the same command again carries on from the last finished step: no duplicate pull requests, no repeated paid model calls for finished work.
8. Writes a timestamped log of every step to `runs/<night-id>/`.

**At 07:00 the engineer opens the morning report** and sees, for every bug report, how far the crew got:

| Level | What the engineer gets | Why it is useful even if the crew stopped here |
|---|---|---|
| Not reproduced | The exact question to ask the reporter | Saves a round of "can you give more detail?" |
| Reproduced | A failing test that proves the bug is real | Most debugging time is spent getting here |
| Located | The commit that caused it, with its author | Tells you who to ask and what changed |
| Fixed | A pull request that passed SonarQube, waiting for approval | One click to merge |

The report also says what went wrong during the night, what it cost, and what needs a person, plainly and without spin.

**Before anyone trusts it, Hindsight has been backtested.** We ran the same crew on bugs that the maintainers already fixed, hid the maintainers' own tests from the agents, then graded the crew's fixes with those tests. The scorecard is published in the repo: "the crew reproduced X of N past bugs, and Y of its fixes pass the maintainers' own tests". These are placeholders until the backtest runs.

**The hackathon submission includes:**

- this public repo, with a README that explains how to run it and lists every AI tool used;
- the SonarQube Cloud project, with the quality gate passing on `main`;
- a run log of at least 6 unattended hours in `runs/`;
- a demo video of 3 minutes or less, showing Tirion building the project, the crew at work and the pull-the-plug test;
- the backtest scorecard and at least one real morning report.

## 2. Problem

- **Turning a bug report into a failing test is the slow part of fixing a bug.** Reports are vague, steps are missing, and someone has to dig before any fix can start.
- **AI agents are uneven at this on real code.** Google's agent produced plausible reproduction tests for only 28% of real internal bugs ([arXiv 2502.01821](https://arxiv.org/html/2502.01821v2)), while benchmark leaders score far higher ([SWT-bench](https://swtbench.com/)). A team needs the agent's accuracy measured on its own kind of bugs before trusting it.
- **Maintainers are drowning in AI-written pull requests that look right and are not.** A fix with a proven failing test, a culprit commit and a passed quality gate is the opposite of that.

## 3. Users

| User | What they want in the morning |
|---|---|
| Maintainer of an open-source library | Fewer "cannot reproduce" threads, and fixes they can verify in minutes |
| Engineer on a product team with a bug backlog | Bugs triaged to a failing test and a culprit, so the day starts with fixing, not digging |
| Engineering lead | A trustworthy record of what the bot did, what it cost and how often it is right |

## 4. Scope

### Must have (for the official 6-hour run)

- **M1.** Live mode on one target: an active open-source project. Bug reports are read from the real project; fixes go to our fork. The crew never posts to the real project.
- **M2.** Per-bug pipeline: triage → reproduce → verify the test fails for the right reason → bisect (regressions only) → fix → pull request → SonarQube gate → Tirion fixes gate findings (up to 3 rounds) → ready for approval.
- **M3.** Every code change is written by Tirion, running headless.
- **M4.** Nothing is marked ready unless the reproduction test now passes, the full test suite passes, the number of tests did not go down, and the SonarQube quality gate passes.
- **M5.** Crash-safe: progress is saved after every step; a restart resumes without repeating finished steps or opening duplicate pull requests.
- **M6.** A timestamped run log in `runs/<night-id>/`.
- **M7.** A morning report in Markdown, with counts taken from the saved records, not from a model's summary.
- **M8.** A scripted pull-the-plug test that kills the crew mid-step and shows it resuming.
- **M9.** Backtest mode on past bugs of the same target, with a hidden scorer the agents never see. It measures accuracy only: no PRs, no gate.
- **M10.** Bug report text is treated as untrusted input: it cannot give the agents orders, and Tirion never holds our GitHub token.

### Should have (only once the must-haves are green)

- Two or three bugs worked in parallel, in separate git worktrees.
- An HTML version of the morning report with one page per bug.
- A Slack or Discord message pointing to the morning report.
- Omega trace export, for a readable tree of each night.

### Out of scope

- Posting issues, comments or pull requests to the real upstream project.
- Merging without a person.
- Changing the SonarQube quality gate. The rules forbid changing or weakening it.
- Bugs that need a browser, a GPU, paid services or production data to reproduce.

## 5. Success criteria

| Measure | Target for the hackathon |
|---|---|
| Unattended run length | At least 6 hours, logged, during the event |
| Pull-the-plug test | Kill at any step; resume with no duplicate pull request and no repeated finished step |
| Bugs reproduced in live mode | At least 10 in one night *(target, unproven)* |
| Backtest | At least 20 past bugs attempted, results published whatever they are |
| Quality gate on our own repo | Passing on `main` |
| False "fixed" claims | 0: every "fixed" must have a passing reproduction test and a passed gate |

## 6. Risks

| Risk | What we do about it |
|---|---|
| Too few bugs reproduce on the chosen target | Pick the target by measuring reproducibility first; switch target or idea by the pivot deadline in `TASKS.md` |
| A test fails for the wrong reason, such as an import error | Check the failure message against the report's symptom before accepting the test |
| The model has seen the real fix during training | Backtest only on recently fixed bugs, and say so in the scorecard |
| The agent games the checks, for example by deleting tests or editing the reproduction test | Test count may never fall; the reproduction test is frozen once verified; test config and CI files are protected paths |
| A bug report contains instructions aimed at the agent | Report text is passed as data; Tirion's sandbox stays on and holds no GitHub token |
| The run stops in the night (sleep, expired login, usage limit) | Pre-flight checklist in `TASKS.md` before every official run |
