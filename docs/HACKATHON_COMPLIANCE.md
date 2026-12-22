# Hackathon compliance: Night Shift (WeMakeDevs × Sonar × Future AGI)

How Hindsight meets each official rule and submission requirement. The rules come from the event's rules and challenge pages, read on 21 Dec 2026.

| # | Rule or requirement | How we meet it | Evidence | Status |
|---|---|---|---|---|
| 1 | Built with Tirion as the main tool | Each feature was a Tirion task: 22 prompts, 24 recorded headless sessions, 13 merged PRs | [`docs/prompts/`](prompts/), [SPONSOR_TECHNOLOGY.md §1](SPONSOR_TECHNOLOGY.md) | ✅ |
| 2 | Other AI tools listed in the README | Claude Code is listed under "Built with" | README | ✅ |
| 3 | Agents run on Omega | Per-bug `defineWorkflow` / `AgentWorkflowRunner`, a durable journal, Tirion supervised by `CommandSubagentRunner` | [SPONSOR_TECHNOLOGY.md §2](SPONSOR_TECHNOLOGY.md) | ✅ |
| 4 | Public repo with an open-source licence | MIT | `LICENSE` | ✅ |
| 5 | README | A product README, plus a quick start that needs no tokens | `README.md` | ✅ |
| 6 | No secrets in the repo | `.env` is git-ignored; we grepped `runs/` for tokens and found 0; Tirion gets no tokens | [AUDIT_REPORT.md §5](AUDIT_REPORT.md) | ✅ |
| 7 | SonarQube gate passes on `main` | `ayushks1ngh_nightshift`: gate OK | SonarQube project link (below) | ✅ |
| 8 | Gate not changed or weakened | We use the default gate; no NOSONAR, no accepted issues, no coverage exclusions added to pass | `sonar-project.properties`, git history | ✅ |
| 9 | Unattended run of 6+ hours, with a log | Official night 21 Dec 21:30 → 22 Dec 07:00 IST | `runs/<official night>/night-shift.log` | ⏳ Running tonight |
| 10 | Pull-the-plug test | Live `kill -9` during a Tirion fix on 21 Dec, then a correct resume; `npm run demo:plug` lets anyone repeat it | EVALUATION.md §5 | ✅ (live); demo:plug ⏳ |
| 11 | Demo video, 3 minutes or less: Tirion building, agents running, pull-the-plug | Shot list in [DEMO_SCRIPT.md](DEMO_SCRIPT.md) | – | ⏳ To record on 22 Dec |
| 12 | Feedback form filled in | – | – | ⏳ User |
| 13 | No employer code, data or secrets | All code was written for this event; the target is public psf/black | git history from 17 Dec | ✅ |
| 14 | No faked logs, staged demos or recycled projects | Logs are written by the crew and never edited by hand (rule 9); the repo was created on 17 Dec; every number in the docs traces back to `runs/` or a PR | `runs/`, EVALUATION.md | ✅ |
| 15 | Never write to the real upstream project | Only the fork is written to; `assertNoUpstreamMention` guards every PR, comment, commit and branch name | AUDIT_REPORT.md §5 | ✅ |
| 16 | Submission: repo, SonarQube link, video, feedback form, social links | [SUBMISSION_CHECKLIST.md](SUBMISSION_CHECKLIST.md) | – | ⏳ By 23 Dec, 18:00 IST |

**Links for the submission form:**
- Repo: https://github.com/ayushks1ngh/nightshift
- SonarQube project: https://sonarcloud.io/project/overview?id=ayushks1ngh_nightshift
- Fork with the fix PRs: https://github.com/ayushks1ngh/black/pulls
- Fork SonarQube project: https://sonarcloud.io/project/overview?id=ayushks1ngh_black
- Demo video: *(add after recording)*
