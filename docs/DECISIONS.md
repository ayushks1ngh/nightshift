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

---

## Open decisions

| Question | Options | Decide by |
|---|---|---|
| Which project to fork as the target | Shortlist by measured reproducibility: an active Python or TypeScript library, tests under about 3 minutes, many bug reports with steps | 19 Dec |
| Which model the Omega agents use | Any supported provider with a key; choose on cost and reliability for a 6-hour night | 19 Dec |
| Which model Tirion uses at night | Must not hit a usage limit mid-run | Before the first rehearsal |
| Where the morning report is delivered | Markdown in `runs/`, plus optionally a Slack or Discord message | 21 Dec |
| Pivot if too few bugs reproduce | Switch target, or switch to the accessibility crew on the same pipeline | 19 Dec, 18:00 IST |
